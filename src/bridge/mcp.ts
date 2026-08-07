import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
  canvasIntegrityIssues,
  canvasSchemaShape,
  emptyCanvas,
  HINT_CONTRACT,
  type CanvasSchema,
} from "../shared/schema.js";
import type { CanvasHub, CanvasReading } from "./canvas-hub.js";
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
      ].join(" "),
    },
    async () => {
      const reading = await hub.read();
      if (!reading) {
        return payload(
          emptyCanvas(),
          undefined,
          "No canvas has been open yet, so there is nothing to read — this is empty because " +
            `the user has not opened ${canvasUrl}, not because the canvas failed to load.`,
        );
      }

      const counts =
        `${reading.schema.nodes.length} nodes, ${reading.schema.edges.length} edges, ` +
        `${reading.schema.notes.length} notes`;

      const lead = reading.live
        ? `This is the canvas as it is right now (${counts}).`
        : `WARNING: no canvas is open, so this is the last state the bridge saw, ` +
          `at ${reading.at.toLocaleTimeString()} (${counts}). It may not match what the ` +
          `user is looking at. Ask them to open ${canvasUrl} before you rely on it.`;

      const notes =
        reading.unsent.length > 0
          ? ` The canvas also holds things this schema cannot carry: ${reading.unsent.join("; ")}.`
          : "";

      return payload(reading.schema, reading.revision, `${lead}${notes}`);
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
      ].join(" "),
      inputSchema: {
        ...canvasSchemaShape,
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
    async ({ baseVersion, ...canvas }) => {
      const issues = canvasIntegrityIssues(canvas);
      if (issues.length > 0) {
        return { isError: true, content: [text(issues.join("\n"))] };
      }

      if (baseVersion !== undefined) {
        const current = await hub.read();
        const stale = current !== undefined && current.revision !== baseVersion;
        if (stale) {
          return staleRejection(current, baseVersion);
        }
      }

      const reached = hub.draw(canvas);
      const counts =
        `${canvas.nodes.length} nodes, ${canvas.edges.length} edges, ` +
        `${canvas.notes.length} notes`;

      // Deliberately terse: the user can see the diagram, so echoing it back
      // would only spend tokens on something already on their screen.
      return {
        content: [
          text(
            reached > 0
              ? `Sent to the canvas (${counts}).`
              : `No canvas is open, so nothing is on screen yet (${counts}). ` +
                `Tell the user to open ${canvasUrl} — it will appear as soon as they do.`,
          ),
        ],
      };
    },
  );

  return server;
}

/**
 * A rejected render hands back the current canvas, so the next attempt is an
 * edit of what is actually on screen rather than a second guess.
 */
function staleRejection(current: CanvasReading, baseVersion: number) {
  return {
    isError: true,
    content: [
      text(
        `Not drawn: the canvas has changed since you read it (you sent baseVersion ` +
          `${baseVersion}, it is now ${current.revision}). baseVersion identifies the ` +
          `canvas's contents, so a different value means the diagram is different — the user ` +
          `has edited or moved something. Below is the canvas as it is now: apply your change ` +
          `to THIS and render again with its baseVersion.`,
      ),
      text(stringify(current.schema, current.revision)),
    ],
  };
}

/** Every canvas we hand back leads with the contract, then the schema itself. */
function payload(canvas: CanvasSchema, revision: number | undefined, lead: string) {
  return {
    content: [text(`${lead} ${HINT_CONTRACT}`), text(stringify(canvas, revision))],
  };
}

function stringify(canvas: CanvasSchema, revision: number | undefined): string {
  // Explicit null rather than an absent key: "there is no revision to base a
  // render on" is information, and a missing field reads like an oversight.
  return JSON.stringify({ baseVersion: revision ?? null, canvas }, null, 2);
}

function text(value: string) {
  return { type: "text" as const, text: value };
}
