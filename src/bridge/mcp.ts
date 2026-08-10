import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { layOutCanvas, type Position } from "../shared/layout.js";
import {
  canvasIntegrityIssues,
  canvasSchemaShape,
  emptyCanvas,
  HINT_CONTRACT,
  type CanvasSchema,
} from "../shared/schema.js";
import { indexCanvases, type CanvasIndex } from "./canvas-index.js";
import type { CanvasHub, CanvasReading, RenderTarget } from "./canvas-hub.js";
import { SERVER_NAME } from "./mcp-config.js";
import { VERSION } from "./product.js";

/**
 * The bridge exposes exactly two tools. Their descriptions carry the reading
 * contract on purpose: Claude Code may not consume MCP resources/prompts, so
 * everything the model needs to know has to live in the tool descriptions and
 * in the returned payload.
 *
 * `baseVersion` is the tool-facing name for the canvas revision the browser
 * keeps. It is deliberately not called "version": the schema already has one,
 * and that is the format number.
 */
export function createMcpServer(hub: CanvasHub, canvasUrl: string): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: VERSION,
  });

  server.registerTool(
    "get_canvas",
    {
      title: "Read the user's canvas",
      description: [
        "Reads what is on the user's visual canvas right now, along with a `baseVersion` stamp.",
        "Call this when the user refers to their canvas, their diagram, a box they drew,",
        "or something they just sent — and ALWAYS before changing an existing diagram.",
        "Do not call it speculatively at the start of a task, and do not poll it.",
        HINT_CONTRACT,
        "Node ids are stable: keep them when you redraw, so the user's own edits",
        "and notes stay attached to the right boxes.",
        "A diagram can have levels: a box with a `childCanvasId` has a canvas of its own that",
        "the user can step into. With no argument this reads the level the user is looking at,",
        "which is almost always what you want. Pass `canvasId` only to read a different level.",
        "Every reading says which level it came from and where that level sits, so when the user",
        "says \"this\" they mean the level named in the last reading — not the top of the diagram.",
        "ALL LEVELS: every reading also carries `levels`, a map of the whole diagram — each level's",
        "`canvasId`, which box it is inside, and the names of the boxes on it. That is structural",
        "awareness, not contents: to see what is actually on another level, call this again with",
        "its `canvasId`. Use it before you answer anything about the diagram as a whole, and",
        "whenever a level you have not read might be the one the user means. A level you have",
        "never read may have been edited without you: `levels` is how you find out it is there.",
        "The map is abridged on purpose, and says so: `nodes` is always the true count, while",
        "`more` is how many names were left out and a label ending in … was cut short. A name",
        "you cannot see there is not a box that is missing — read the level to see it.",
      ].join(" "),
      inputSchema: {
        canvasId: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Which level to read. Omit for the one the user is looking at. Use a " +
              "`childCanvasId` from a box to read what is inside it without the user having to " +
              "navigate there.",
          ),
      },
    },
    async ({ canvasId }) => {
      const reading = await hub.read(canvasId);
      if (canvasId !== undefined && !hub.canvases.has(canvasId)) {
        return {
          isError: true,
          content: [text(`No canvas with id "${canvasId}". ${hub.knownCanvases()}`)],
        };
      }

      const level = levelOf(hub, canvasId ?? hub.viewingCanvasId);

      // The map of the whole diagram, on every reading. A level Claude has not
      // read is invisible otherwise, and the user does not announce that they
      // stepped into a box and changed something before asking about it.
      const index = indexCanvases(hub.canvases.all());

      if (!reading) {
        return payload(
          emptyCanvas(),
          undefined,
          canvasId === undefined
            ? "No canvas has been open yet, so there is nothing to read — this is empty because " +
                `the user has not opened ${canvasUrl}, not because the canvas failed to load.`
            : `Canvas "${canvasId}" exists but nothing has been drawn in it yet. That is what a ` +
                "box whose inside has not been filled in looks like.",
          level,
          index,
        );
      }

      const counts =
        `${reading.schema.nodes.length} nodes, ${reading.schema.edges.length} edges, ` +
        `${reading.schema.notes.length} notes`;

      // A reading that is not live has two very different causes, and telling the
      // user "no canvas is open" when their canvas is open on another level would
      // send them looking for a problem that is not there.
      const elsewhere = hub.canvasCount > 0 && level.canvasId !== hub.viewingCanvasId;
      const detached = !hub.canvases.isReachable(level.canvasId)
        ? " This level is detached: the box it was inside has been deleted, so the user cannot " +
          "reach it. It is kept in case that box comes back; do not draw here."
        : "";

      const lead = reading.live
        ? `${whereItIs(level)} This is what is on it right now (${counts}).`
        : elsewhere
          ? `${whereItIs(level)} The user is looking at a different level, so nothing here ` +
            `can be changing under you: this is how they left it, at ` +
            `${reading.at.toLocaleTimeString()} (${counts}).`
          : `WARNING: no canvas is open, so this is the last state the bridge saw, ` +
            `at ${reading.at.toLocaleTimeString()} (${counts}). It may not match what the ` +
            `user is looking at. Ask them to open ${canvasUrl} before you rely on it. ` +
            whereItIs(level);

      const notes =
        reading.unsent.length > 0
          ? ` The canvas also holds things this schema cannot carry: ${reading.unsent.join("; ")}.`
          : "";

      return payload(
        reading.schema,
        reading.revision,
        `${lead}${notes}${detached}${elsewhereLevels(index.levels.length)}`,
        level,
        index,
      );
    },
  );

  server.registerTool(
    "render_canvas",
    {
      title: "Draw a diagram on the user's canvas",
      description: [
        "Pushes a diagram to the user's visual canvas so they can see and edit it.",
        "Call this when the user asks to see or draw something on the canvas,",
        "OR when they approve an architecture you proposed.",
        "Never call it on your own initiative — not to illustrate an explanation they",
        "did not ask to see, and not to show work in progress. Propose first, draw once they agree.",
        "To CHANGE a diagram that already exists: call `get_canvas` first, edit exactly the",
        "schema it returned, and pass its `baseVersion` back here. Never render a diagram you",
        "are recalling from earlier in the conversation — the user has almost certainly moved",
        "or edited something since, and rendering stale coordinates wipes that out.",
        "A render whose `baseVersion` is behind the canvas is rejected, and you get the",
        "current canvas back to redo your change against.",
        "Use `directed: true` for flow arrows and `directed: false` for ERD-style relationships,",
        "putting cardinality such as \"bire-çok\" or \"1:N\" in the edge's `label`.",
        "LAYOUT: do not send `x`/`y`. The bridge arranges the diagram from its connections, so a",
        "position you invent is overwritten. Shape the picture through `edges` — what points at",
        "what is what decides the arrangement — and spend the tokens on labels and hints instead.",
        "Boxes already on the level keep exactly where they are, wherever the user dragged them;",
        "only new ones are placed. Pass `relayout: true` to rearrange the whole level, and only",
        "when the user asks for a tidy-up.",
        "Keep a level to a couple of dozen boxes: more than that cannot be read on one screen, and",
        "the answer is another level rather than a bigger picture.",
        "LEVELS: a box can have a canvas of its own. To draw what is INSIDE a box, pass",
        "`parent: { canvasId, nodeId }` — the bridge opens a canvas behind that box, marks the box",
        "as having an inside, and puts your diagram there. Do this when the user asks to open up or",
        "expand a box, not on your own initiative, and draw the box's internals rather than",
        "repeating its surroundings. Work out those internals from the box's `hint.paths` and the",
        "code they point at, reading the files first — an inside invented from the label is worse",
        "than no inside at all. To redraw a level that already exists, pass `canvasId`.",
        "With neither, the diagram goes to the level the user is looking at.",
        "Never invent a `childCanvasId` on a node yourself: the bridge assigns it — but DO carry",
        "an existing one through unchanged when you redraw a level. A box that comes back without",
        "its `childCanvasId` has lost its inside, and everything the user built in there with it.",
      ].join(" "),
      inputSchema: {
        ...canvasSchemaShape,
        canvasId: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Draw into a level that already exists. Omit to draw on the level the user is " +
              "looking at. Cannot be combined with `parent`.",
          ),
        parent: z
          .object({
            canvasId: z.string().min(1).describe("The canvas the box is on."),
            nodeId: z.string().min(1).describe("The box whose inside this diagram is."),
          })
          .optional()
          .describe(
            "Open the inside of a box and draw there. If that box already has an inside, it is " +
              "reused rather than replaced, so nothing the user put in it is stranded.",
          ),
        relayout: z
          .boolean()
          .optional()
          .describe(
            "Rearrange the whole level from scratch. Only when the user asks for it in so many " +
              "words (\"tidy this up\", \"rearrange it\"): it moves boxes they may have placed " +
              "by hand. Without it, boxes that are already on the level stay exactly where they " +
              "are and only new ones are placed.",
          ),
        // Coerced because clients do send `"4"` for a number field, and failing
        // the whole render over a JSON type is a worse outcome than accepting it.
        baseVersion: z.coerce
          .number()
          .int()
          .nonnegative()
          .optional()
          .describe(
            "The `baseVersion` from the `get_canvas` call this diagram is an edit of. " +
              "Required in practice whenever you are changing an existing diagram; omit it " +
              "only when drawing something new.",
          ),
      },
    },
    async ({ baseVersion, canvasId, parent, relayout, ...canvas }) => {
      const issues = canvasIntegrityIssues(canvas);
      if (issues.length > 0) {
        return { isError: true, content: [text(issues.join("\n"))] };
      }

      const target = await hub.targetFor({ canvasId, parent });
      if ("error" in target) {
        return { isError: true, content: [text(`Not drawn: ${target.error}`)] };
      }

      const current = await hub.read(target.canvasId);

      // Staleness is per level: each canvas has its own contents and its own
      // revision, so a reading of one says nothing about another.
      if (baseVersion !== undefined && current !== undefined && current.revision !== baseVersion) {
        return staleRejection(current, baseVersion, levelOf(hub, target.canvasId));
      }

      // Where the boxes go is worked out here, from the connections, rather than
      // guessed upstream — but only for boxes that have no place yet. A box the
      // user has dragged somewhere keeps that spot until they ask for a tidy-up;
      // rearranging their diagram behind their back would be worse than a
      // crooked one.
      const arranged = layOutCanvas(canvas, {
        keep: relayout === true ? undefined : placesAlreadyTaken(current?.schema),
      });

      const reached = hub.draw(arranged, target.canvasId);
      const counts =
        `${canvas.nodes.length} nodes, ${canvas.edges.length} edges, ` +
        `${canvas.notes.length} notes`;

      // Deliberately terse: the user can see the diagram, so echoing it back
      // would only spend tokens on something already on their screen.
      return {
        content: [
          text(
            drawnMessage(target, counts, reached, canvasUrl, hub) + crowding(arranged.nodes.length),
          ),
        ],
      };
    },
  );

  return server;
}

/** Past this many boxes a level stops fitting on a screen, whatever the layout. */
const CROWDED = 25;

/**
 * A layered layout puts everything on one rank side by side, so a level of forty
 * boxes comes out tens of thousands of pixels wide however it is arranged. No
 * setting fixes that — splitting the level does, and levels are what this product
 * has instead of an unreadable wall.
 */
function crowding(nodes: number): string {
  if (nodes <= CROWDED) return "";

  return (
    ` This level now has ${nodes} boxes, which is more than fits on a screen at a readable size. ` +
    "Consider giving the busiest boxes an inside of their own with `parent`, and leaving this " +
    "level as the overview."
  );
}

/**
 * What to tell Claude after a render. A diagram that landed on a level nobody is
 * looking at has not failed, so the wording has to distinguish "drawn somewhere
 * else" from "drawn nowhere", or Claude will report the wrong thing to the user.
 */
function drawnMessage(
  target: RenderTarget,
  counts: string,
  reached: number,
  canvasUrl: string,
  hub: CanvasHub,
): string {
  if (target.insideOf !== undefined) {
    const opened = target.reused
      ? `Drawn inside "${target.insideOf}", reusing the canvas it already had`
      : `Opened a canvas inside "${target.insideOf}" and drew there`;
    return (
      `${opened} (${counts}). The box is now marked as having an inside; the user can click it ` +
      `to step in. This is canvasId "${target.canvasId}" — pass it as \`canvasId\` to redraw ` +
      `this level, or to \`get_canvas\` to read it.`
    );
  }

  if (reached > 0) return `Sent to the canvas (${counts}).`;

  if (hub.canvasCount === 0) {
    return (
      `No canvas is open, so nothing is on screen yet (${counts}). ` +
      `Tell the user to open ${canvasUrl} — it will appear as soon as they do.`
    );
  }

  return (
    `Drawn into canvas "${target.canvasId}" (${counts}), which is not the level the user is ` +
    `looking at, so nothing changed on their screen. Tell them where it is rather than saying ` +
    `it appeared.`
  );
}

/**
 * A rejected render hands back the current canvas, so the next attempt is an
 * edit of what is actually on screen rather than a second guess.
 */
function staleRejection(current: CanvasReading, baseVersion: number, level: Level) {
  const canvasId = level.canvasId;
  return {
    isError: true,
    content: [
      text(
        `Not drawn: canvas "${canvasId}" has changed since you read it (you sent baseVersion ` +
          `${baseVersion}, it is now ${current.revision}). baseVersion identifies one level's ` +
          `contents, so a different value means that diagram is different — the user has edited ` +
          `or moved something. A baseVersion from another level will never match. Below is the ` +
          `canvas as it is now: apply your change to THIS and render again with its baseVersion.`,
      ),
      text(stringify(current.schema, current.revision, level)),
    ],
  };
}

/**
 * Where the boxes on this level already are, by id.
 *
 * Everything on screen counts as placed, whether the user dragged it there or a
 * layout put it there: from here on it is where that box lives, and only a
 * tidy-up moves it. Boxes and notes alike, since both carry a position.
 */
function placesAlreadyTaken(schema: CanvasSchema | undefined): Map<string, Position> {
  const taken = new Map<string, Position>();
  if (!schema) return taken;

  for (const node of schema.nodes) taken.set(node.id, { x: node.x, y: node.y });
  for (const note of schema.notes) taken.set(note.id, { x: note.x, y: note.y });

  return taken;
}

/**
 * A line pointing at the rest of the diagram, when there is a rest.
 *
 * The index is in the payload either way, but a payload is easy to skim past.
 * The blind spot this closes is precisely one of not looking, so it is worth
 * saying in words that other levels exist and may have moved on.
 */
function elsewhereLevels(count: number): string {
  if (count <= 1) return "";

  return (
    ` The diagram has ${count} levels in all; \`levels\` below maps them, with the boxes on ` +
    "each by name. The user may have changed one you have not read — call `get_canvas` with " +
    "its `canvasId` before saying anything about what is on it."
  );
}

/** Which level a reading came from, and where that level sits in the diagram. */
interface Level {
  canvasId: string;
  /** Root first, e.g. `["Root", "bridge"]`. One entry means the top level. */
  path: string[];
}

function levelOf(hub: CanvasHub, canvasId: string): Level {
  return { canvasId, path: hub.trailFor(canvasId).map((step) => step.label) };
}

/**
 * A reading of a sub-canvas looks exactly like a reading of the whole diagram —
 * both are plain v1 schemas — so the payload has to say which one it is. Without
 * it, "add a box to this" after the user has stepped into something would land on
 * the top level, wiping a diagram Claude never saw.
 */
function whereItIs(level: Level): string {
  const inside = level.path[level.path.length - 1];
  return level.path.length > 1
    ? `This is the inside of "${inside}" (${level.path.join(" › ")}), canvasId ` +
        `"${level.canvasId}".`
    : "This is the top level of the diagram.";
}

/** Every canvas we hand back leads with the contract, then the schema itself. */
function payload(
  canvas: CanvasSchema,
  revision: number | undefined,
  lead: string,
  level: Level,
  index?: CanvasIndex,
) {
  return {
    content: [
      text(`${lead} ${HINT_CONTRACT}`),
      text(stringify(canvas, revision, level, index)),
    ],
  };
}

/** Stands in for the level list until it is written out a line at a time. */
const LEVELS_SLOT = "__levels__";

function stringify(
  canvas: CanvasSchema,
  revision: number | undefined,
  level?: Level,
  index?: CanvasIndex,
): string {
  // Explicit null rather than an absent key: "there is no revision to base a
  // render on" is information, and a missing field reads like an oversight.
  //
  // `levels` comes before `canvas` so the shape of the whole diagram is read
  // before its contents: knowing a level exists changes what you do with this one.
  const json = JSON.stringify(
    {
      baseVersion: revision ?? null,
      ...(level ? { level } : {}),
      ...(index ? { levels: LEVELS_SLOT, ...(index.omitted ? { omitted: index.omitted } : {}) } : {}),
      canvas,
    },
    null,
    2,
  );
  if (!index) return json;

  // One level per line rather than indented like the rest. The map is scanned,
  // not read, and spreading it over six lines each costs 70% more for nothing.
  const levels =
    index.levels.length === 0
      ? "[]"
      : `[\n${index.levels.map((entry) => `    ${JSON.stringify(entry)}`).join(",\n")}\n  ]`;

  return json.replace(`"${LEVELS_SLOT}"`, levels);
}

function text(value: string) {
  return { type: "text" as const, text: value };
}
