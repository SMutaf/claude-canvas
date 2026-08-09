import type { Editor, TLArrowBinding, TLArrowShape, TLShape } from "tldraw";

import {
  CANVAS_VERSION,
  colourSchema,
  type CanvasEdge,
  type CanvasNode,
  type CanvasNote,
  type CanvasSchema,
  type Colour,
} from "../../shared/schema.js";
import { fromShapeId } from "./ids.js";
import { unwrapLabel } from "../../shared/label.js";
import { childCanvasIdOf, hintOf, targetOf } from "./meta.js";
import { DEFAULT_COLOUR } from "./schemaToCanvas.js";

export interface CanvasReading {
  schema: CanvasSchema;
  /**
   * What was on the canvas but could not be expressed in the schema, phrased for
   * the user. Dropping their work silently is worse than saying so: a labelled
   * arrow that missed a box by a few pixels looks connected but cannot be sent.
   */
  unsent: string[];
}

/**
 * Reads the canvas back into the canonical schema.
 *
 * Interpretation is by tldraw shape type, not by our own tag, because most of
 * what the user sends will be shapes they drew with the plain tldraw tools —
 * those carry no tag at all. A rectangle is a node whether Claude drew it or the
 * user did.
 */
export function canvasToSchema(editor: Editor): CanvasReading {
  const nodes: CanvasNode[] = [];
  const notes: CanvasNote[] = [];
  const arrows: TLArrowShape[] = [];
  let otherShapes = 0;

  for (const shape of editor.getCurrentPageShapes()) {
    switch (shape.type) {
      case "geo":
        nodes.push({
          id: fromShapeId(shape.id),
          label: textOf(editor, shape),
          ...colourOf(shape),
          ...childOf(shape),
          hint: hintOf(shape),
          x: round(shape.x),
          y: round(shape.y),
        });
        break;
      // A sticky note and a loose bit of text are both free-floating remarks,
      // which is what a note is in the schema.
      case "note":
      case "text":
        notes.push({
          id: fromShapeId(shape.id),
          text: textOf(editor, shape),
          ...(targetOf(shape) === undefined ? {} : { target: targetOf(shape) }),
          x: round(shape.x),
          y: round(shape.y),
        });
        break;
      case "arrow":
        arrows.push(shape as TLArrowShape);
        break;
      default:
        // Pen strokes, images, embeds, frames: nothing v1 can express.
        otherShapes += 1;
        break;
    }
  }

  const nodeIds = new Set(nodes.map((node) => node.id));
  const edges: CanvasEdge[] = [];
  let looseArrows = 0;
  for (const arrow of arrows) {
    const edge = edgeOf(editor, arrow, nodeIds);
    if (edge) edges.push(edge);
    else looseArrows += 1;
  }

  const unsent: string[] = [];
  if (looseArrows > 0) {
    unsent.push(
      `${count(looseArrows, "arrow")} not attached to a box at both ends — ` +
        "drag each end onto a box so it snaps",
    );
  }
  if (otherShapes > 0) {
    unsent.push(`${count(otherShapes, "drawing")} not a box, arrow or note`);
  }

  return { schema: { version: CANVAS_VERSION, nodes, edges, notes }, unsent };
}

function count(n: number, noun: string): string {
  return n === 1 ? `1 ${noun} is` : `${n} ${noun}s are`;
}

/**
 * An arrow becomes an edge only when both of its ends are bound to boxes. A
 * dangling arrow, or one pointing at a freehand scribble, has no `from`/`to` to
 * report and is left out rather than invented.
 */
function edgeOf(
  editor: Editor,
  arrow: TLArrowShape,
  nodeIds: Set<string>,
): CanvasEdge | undefined {
  const bindings = editor.getBindingsFromShape<TLArrowBinding>(arrow, "arrow");
  const start = bindings.find((binding) => binding.props.terminal === "start");
  const end = bindings.find((binding) => binding.props.terminal === "end");
  if (!start || !end) return undefined;

  const from = fromShapeId(start.toId);
  const to = fromShapeId(end.toId);
  if (!nodeIds.has(from) || !nodeIds.has(to)) return undefined;

  const label = arrow.props.text.trim();
  return {
    id: fromShapeId(arrow.id),
    from,
    to,
    ...(label === "" ? {} : { label }),
    directed: arrow.props.arrowheadEnd !== "none" || arrow.props.arrowheadStart !== "none",
  };
}

/** Reported only when the box actually has an inside. */
function childOf(shape: TLShape): { childCanvasId?: string } {
  const childCanvasId = childCanvasIdOf(shape);
  return childCanvasId === undefined ? {} : { childCanvasId };
}

/**
 * Colour is reported only when it is not the default, so a diagram nobody has
 * coloured keeps a payload free of noise — and `color` in the schema always means
 * "somebody chose this".
 */
function colourOf(shape: TLShape): { color?: Colour } {
  const parsed = colourSchema.safeParse((shape as { props?: { color?: unknown } }).props?.color);
  if (!parsed.success || parsed.data === DEFAULT_COLOUR) return {};
  return { color: parsed.data };
}

/**
 * Shape labels are rich text on the canvas; the schema carries plain text.
 *
 * The line breaks that made a long label readable are undone here, so what goes
 * back to Claude is the label as it was written rather than as it was laid out.
 */
function textOf(editor: Editor, shape: TLShape): string {
  return unwrapLabel(editor.getShapeUtil(shape).getText(shape)?.trim() ?? "");
}

/** Whole pixels keep the payload readable; sub-pixel precision means nothing here. */
function round(value: number): number {
  return Math.round(value);
}
