import type { TLShape } from "tldraw";

import { hintSchema, type Hint } from "../../shared/schema.js";

/**
 * Every shape the adapter draws is tagged with what it means in the canonical
 * schema, plus the schema fields tldraw has no place for.
 *
 * Two reasons this matters when reading the canvas back:
 * - A tldraw `geo` shape is only a node because we say so.
 * - `hint` and a note's `target` have no tldraw equivalent, so without keeping
 *   them here they would be lost on the round trip through the canvas.
 */
export const CANVAS_KIND = "canvasKind";

export type CanvasKind = "node" | "edge" | "note";

export function nodeMeta(hint: Hint) {
  return { [CANVAS_KIND]: "node", hint };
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
  const target = shape.meta["target"];
  return typeof target === "string" && target.length > 0 ? target : undefined;
}
