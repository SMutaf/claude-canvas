import type { TLShape } from "tldraw";

import { hintSchema, type Hint } from "../../shared/schema.js";

/**
 * Every shape the adapter draws is tagged with what it means in the canonical
 * schema, plus the schema fields tldraw has no place for.
 *
 * Two reasons this matters when reading the canvas back:
 * - A tldraw `geo` shape is only a node because we say so.
 * - `hint`, a note's `target` and a box's `childCanvasId` have no tldraw
 *   equivalent, so without keeping them here they would be lost on the round trip
 *   through the canvas. Losing childCanvasId would sever a drill-down: the box
 *   would come back looking like it never had an inside.
 */
export const CANVAS_KIND = "canvasKind";

export type CanvasKind = "node" | "edge" | "note";

export function nodeMeta(hint: Hint, childCanvasId?: string) {
  return childCanvasId === undefined
    ? { [CANVAS_KIND]: "node", hint }
    : { [CANVAS_KIND]: "node", hint, childCanvasId };
}

export function edgeMeta() {
  return { [CANVAS_KIND]: "edge" };
}

export function noteMeta(target: string | undefined) {
  return target === undefined
    ? { [CANVAS_KIND]: "note" }
    : { [CANVAS_KIND]: "note", target };
}

export function kindOf(shape: TLShape): CanvasKind | undefined {
  const kind = shape.meta[CANVAS_KIND];
  return kind === "node" || kind === "edge" || kind === "note" ? kind : undefined;
}

/**
 * A shape the user drew themselves carries no hint, and that is a legitimate
 * value rather than missing data — see HINT_CONTRACT.
 */
export function hintOf(shape: TLShape): Hint {
  const parsed = hintSchema.safeParse(shape.meta["hint"]);
  return parsed.success ? parsed.data : { paths: [], note: "" };
}

export function targetOf(shape: TLShape): string | undefined {
  return nonEmptyString(shape.meta["target"]);
}

/** The canvas behind this box, if it has one. */
export function childCanvasIdOf(shape: TLShape): string | undefined {
  return nonEmptyString(shape.meta["childCanvasId"]);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
