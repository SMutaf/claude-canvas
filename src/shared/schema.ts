import { z } from "zod";

/**
 * The canonical canvas schema (v1) — the single source of truth for the whole
 * system. The canvas, the bridge and Claude all speak exactly this.
 *
 * It is also `render_canvas`'s inputSchema and `get_canvas`'s output shape, so
 * this file is the only place any of it is defined.
 *
 * Extension points kept deliberately open for v2 (do NOT implement now):
 * a `type` on node (database/service), `node.fields[]` (ERD columns, PK/FK),
 * group/container boxes, swimlanes. All of those are additive: new optional
 * fields on the existing objects, so a v1 payload stays valid.
 */
export const CANVAS_VERSION = 1;

/**
 * Read this contract before interpreting a canvas. It is repeated in the
 * `get_canvas` tool description and at the head of its returned payload,
 * because Claude Code may not consume MCP resources/prompts.
 */
export const HINT_CONTRACT =
  "An empty `hint` is NOT missing data and is NOT an error. It means: infer this box's " +
  "meaning from its label and from the codebase. Never ask the user to fill it in.";

/**
 * Ids round-trip through the canvas by a pure `shape:` prefix, so a canvas
 * shape and its schema entry always identify each other with no lookup table
 * on either side. This is the backbone of two-way sync: an edit to a box that
 * came from Claude comes back carrying the same id Claude gave it.
 */
export const ID_NOTE =
  "Stable id, reused verbatim on the canvas (the canvas shape id is this value prefixed with " +
  "\"shape:\"). Keep an existing id when you redraw something, so the user's edits stay attached to it.";

/**
 * Coordinates are the bridge's business now. They stay in the schema because the
 * canvas has to report where things actually are, but nothing upstream needs to
 * invent them: the arrangement is computed from the connections (see `layout`).
 */
export const PLACEMENT_NOTE =
  "Canvas coordinate. LEAVE THIS OUT: the bridge arranges the diagram from its connections, " +
  "and a position you invent will only be overwritten. It is filled in on the way back so you " +
  "can see where things ended up.";

/** Extra context the user can attach to a node. Empty is the normal case. */
export const hintSchema = z.object({
  paths: z
    .array(z.string())
    .default([])
    .describe("Repo paths this box maps to. Empty means: work it out from the label and the code."),
  note: z
    .string()
    .default("")
    .describe("Free-text clarification from the user. Empty means: nothing to add."),
});

/**
 * The canvas palette. Optional everywhere: leaving colour out means "the default",
 * not "no colour", so a diagram that does not care about colour stays untouched by
 * it — and a payload from before this field existed is still valid.
 */
export const colourSchema = z.enum([
  "black",
  "grey",
  "white",
  "blue",
  "light-blue",
  "violet",
  "light-violet",
  "green",
  "light-green",
  "yellow",
  "orange",
  "red",
  "light-red",
]);

/** A labelled box. */
export const nodeSchema = z.object({
  id: z.string().min(1).describe(ID_NOTE),
  label: z.string().describe("What the box says, e.g. \"Users\", \"Orders\", \"API Gateway\"."),
  color: colourSchema
    .optional()
    .describe("Colour of the box and its label. Omit for the default (black)."),
  childCanvasId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Set when this box has a canvas of its own that the user can step into. Assigned by the " +
        "bridge, never invented: to give a box an inside, call `render_canvas` with `parent`. " +
        "Absent means the box has no inside — which is the normal case, not missing data. " +
        "When you redraw a level, keep the value the box already had: leaving it out detaches " +
        "whatever the user built in there.",
    ),
  hint: hintSchema.default({ paths: [], note: "" }).describe(HINT_CONTRACT),
  x: z.number().default(0).describe(PLACEMENT_NOTE),
  y: z.number().default(0).describe(PLACEMENT_NOTE),
});

/** A connection between two nodes. */
export const edgeSchema = z.object({
  id: z.string().min(1).describe(ID_NOTE),
  from: z.string().min(1).describe("Source node id."),
  to: z.string().min(1).describe("Target node id."),
  label: z
    .string()
    .optional()
    .describe(
      "Free text on the connection. Cardinality goes here (e.g. \"bire-çok\", \"1:N\") — there is no separate field for it.",
    ),
  directed: z
    .boolean()
    .describe(
      "true → arrow, meaning flow/direction. false → plain line, meaning an ERD-style relationship.",
    ),
});

/** A sticky note, either attached to a node/edge or floating free. */
export const noteSchema = z.object({
  id: z.string().min(1).describe(ID_NOTE),
  text: z.string().describe("The note's text."),
  target: z
    .string()
    .optional()
    .describe("Id of the node or edge this note is about. Omit for a free-floating note."),
  x: z.number().default(0).describe(PLACEMENT_NOTE),
  y: z.number().default(0).describe(PLACEMENT_NOTE),
});

/**
 * The top-level shape, kept as a raw Zod shape so it can be handed to
 * `registerTool`'s `inputSchema` directly.
 */
export const canvasSchemaShape = {
  version: z
    .literal(CANVAS_VERSION)
    .default(CANVAS_VERSION)
    .describe("Canonical schema version. Always 1."),
  nodes: z.array(nodeSchema).default([]),
  edges: z.array(edgeSchema).default([]),
  notes: z.array(noteSchema).default([]),
};

export const canvasSchema = z.object(canvasSchemaShape);

export type Colour = z.infer<typeof colourSchema>;
export type Hint = z.infer<typeof hintSchema>;
export type CanvasNode = z.infer<typeof nodeSchema>;
export type CanvasEdge = z.infer<typeof edgeSchema>;
export type CanvasNote = z.infer<typeof noteSchema>;
export type CanvasSchema = z.infer<typeof canvasSchema>;

/** What the canvas looks like before anything has been drawn on it. */
export function emptyCanvas(): CanvasSchema {
  return { version: CANVAS_VERSION, nodes: [], edges: [], notes: [] };
}

/**
 * Whether there is anything on this canvas at all. An empty one is not worth
 * replaying to a browser, not worth offering Claude as "the last state", and not
 * worth keeping once nothing points at it — it says nothing the empty default
 * does not already say.
 */
export function canvasHasContent(canvas: CanvasSchema): boolean {
  return canvas.nodes.length > 0 || canvas.edges.length > 0 || canvas.notes.length > 0;
}

/**
 * A number that identifies *this* canvas content, used to tell whether a render
 * was built on what is currently on screen.
 *
 * Derived from the content rather than counted, for two reasons. A counter fed by
 * the canvas's change events arrives on a scheduled flush, so a reading could
 * report new content with an old count — and a render built on that reading would
 * be accepted while quietly overwriting whatever the user had just done. And a
 * counter of *all* canvas activity moves when someone merely selects a box, which
 * would reject renders for no reason.
 *
 * Equality is the only thing asked of it: two canvases with the same diagram give
 * the same number, and any difference that matters gives a different one. Order is
 * not a difference, so entities are sorted first.
 */
export function canvasRevision(canvas: CanvasSchema): number {
  const parts: string[] = [`v${canvas.version}`];

  for (const node of [...canvas.nodes].sort(byId)) {
    parts.push(
      `n|${node.id}|${node.label}|${node.color ?? ""}|${node.x}|${node.y}` +
        `|${node.hint.note}|${node.hint.paths.join(",")}|${node.childCanvasId ?? ""}`,
    );
  }
  for (const edge of [...canvas.edges].sort(byId)) {
    parts.push(`e|${edge.id}|${edge.from}|${edge.to}|${edge.label ?? ""}|${edge.directed}`);
  }
  for (const note of [...canvas.notes].sort(byId)) {
    parts.push(`t|${note.id}|${note.text}|${note.target ?? ""}|${note.x}|${note.y}`);
  }

  return fnv1a(parts.join("\n"));
}

function byId(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** FNV-1a, 32-bit. Small, dependency-free, and plenty for spotting a difference. */
function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Checks the things a per-field schema cannot: unique ids, edges pointing at
 * nodes that exist, notes targeting something that exists. Returns
 * human-readable problems so a caller can hand them straight back to Claude.
 *
 * Kept separate from `canvasSchema` on purpose: `registerTool` builds its own
 * object from `canvasSchemaShape`, so any refinement attached to `canvasSchema`
 * would be skipped for tool calls. Run this explicitly instead.
 */
export function canvasIntegrityIssues(canvas: CanvasSchema): string[] {
  const issues: string[] = [];
  const seen = new Set<string>();

  for (const [kind, items] of [
    ["node", canvas.nodes],
    ["edge", canvas.edges],
    ["note", canvas.notes],
  ] as const) {
    for (const item of items) {
      if (seen.has(item.id)) issues.push(`Duplicate id "${item.id}" (on ${kind}).`);
      seen.add(item.id);
    }
  }

  const nodeIds = new Set(canvas.nodes.map((n) => n.id));
  for (const edge of canvas.edges) {
    if (!nodeIds.has(edge.from)) {
      issues.push(`Edge "${edge.id}" has from="${edge.from}", which is not a node id.`);
    }
    if (!nodeIds.has(edge.to)) {
      issues.push(`Edge "${edge.id}" has to="${edge.to}", which is not a node id.`);
    }
  }

  const targetable = new Set([...nodeIds, ...canvas.edges.map((e) => e.id)]);
  for (const note of canvas.notes) {
    if (note.target !== undefined && !targetable.has(note.target)) {
      issues.push(`Note "${note.id}" targets "${note.target}", which is not a node or edge id.`);
    }
  }

  return issues;
}
