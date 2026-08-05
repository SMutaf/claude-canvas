import type { TLShape } from "tldraw";

/**
 * Every shape the adapter draws is tagged with what it means in the canonical
 * schema. Reading the canvas back (M4) needs this: a tldraw `geo` shape is only
 * a node because we say so, and shapes the user drew with the plain tldraw
 * tools carry no tag until they are interpreted.
 */
export const CANVAS_KIND = "canvasKind";

export type CanvasKind = "node" | "edge" | "note";

export function kindMeta(kind: CanvasKind) {
  return { [CANVAS_KIND]: kind };
}

export function kindOf(shape: TLShape): CanvasKind | undefined {
  const kind = shape.meta[CANVAS_KIND];
  return kind === "node" || kind === "edge" || kind === "note" ? kind : undefined;
}
