import {
  toRichText,
  type Editor,
  type TLArrowBinding,
  type TLArrowShape,
  type TLBindingCreate,
  type TLShapeId,
  type TLGeoShape,
  type TLNoteShape,
  type TLShapePartial,
} from "tldraw";

import type { CanvasEdge, CanvasNode, CanvasNote, CanvasSchema } from "../../shared/schema.js";
import { edgeLabelPositions, edgeLabelRects } from "./edge-labels.js";
import { toShapeId } from "./ids.js";
import { layOutLabel, MIN_HEIGHT, MIN_WIDTH } from "../../shared/label.js";
import { notePositions } from "./note-placement.js";
import { edgeMeta, kindOf, nodeMeta, noteMeta } from "./meta.js";

/**
 * Boxes have no size in the canonical schema, so the adapter picks one — per box,
 * from its label (see `layOutLabel`). These are the smallest it will pick, and
 * what everything that has to guess at a box's size before it exists falls back to.
 */
export const NODE_WIDTH = MIN_WIDTH;
export const NODE_HEIGHT = MIN_HEIGHT;

/** What a box looks like when the schema says nothing about colour. */
export const DEFAULT_COLOUR = "black";

export interface DrawOptions {
  /**
   * Clear the page completely first, the user's own shapes included.
   *
   * Only for a change of level. Those shapes belong to the level being left, which
   * the bridge has already recorded, and carrying them into the next level would
   * put the user's work somewhere it does not belong.
   *
   * A change of level is also kept out of the undo history: stepping into a box is
   * navigation, not an edit. Undoing it would pull the previous level's shapes into
   * the level now on screen, and the next read would file them there — which is
   * exactly how a child canvas ended up holding a copy of its own parent.
   */
  replaceEverything?: boolean;
}

/**
 * Draws a canonical schema onto the canvas: node → labelled rectangle,
 * edge → arrow (directed) or plain line (undirected) bound to both ends,
 * note → sticky note.
 *
 * The schema is authoritative: shapes the adapter previously drew are replaced,
 * while anything the user drew with the plain tldraw tools is left alone.
 */
export function schemaToCanvas(
  schema: CanvasSchema,
  editor: Editor,
  { replaceEverything = false }: DrawOptions = {},
): void {
  const nodesById = new Map(schema.nodes.map((node) => [node.id, node]));
  const drawable = schema.edges.filter(
    (edge) => nodesById.has(edge.from) && nodesById.has(edge.to),
  );

  // Worked out before anything is drawn, from the same sizes the boxes will have,
  // so a label lands somewhere readable rather than on top of a box.
  const placedNodes = schema.nodes.map((node) => ({
    id: node.id,
    x: node.x,
    y: node.y,
    ...layOutLabel(node.label),
  }));
  const labelled = drawable.map((edge) => ({
    id: edge.id,
    from: edge.from,
    to: edge.to,
    label: edge.label ?? "",
  }));
  const labelPositions = edgeLabelPositions(placedNodes, labelled);

  // Notes keep out of the way of the boxes and of the labels alike: a note can go
  // anywhere, while a label is stuck on its own arrow, so the label goes first.
  const notePlacements = notePositions(
    [...placedNodes, ...edgeLabelRects(placedNodes, labelled, labelPositions)],
    schema.notes,
  );

  editor.run(
    () => {
      const previouslyDrawn = editor
        .getCurrentPageShapes()
        .filter((shape) => replaceEverything || kindOf(shape) !== undefined)
        .map((shape) => shape.id);
      if (previouslyDrawn.length > 0) editor.deleteShapes(previouslyDrawn);

      // Nodes first: the arrows below bind to them.
      editor.createShapes(schema.nodes.map(nodeShape));
      editor.createShapes(
        drawable.map((edge) => edgeShape(edge, nodesById, labelPositions.get(edge.id) ?? 0.5)),
      );
      editor.createShapes(
        schema.notes.map((note) => noteShape(note, notePlacements.get(note.id))),
      );

      editor.createBindings(drawable.flatMap(edgeBindings));
    },
    // A change of level is navigation, not something to undo. Claude's ordinary
    // renders stay undoable, because those the user may well want to take back.
    replaceEverything ? { history: "ignore" } : {},
  );

  if (replaceEverything) {
    // Undo must not reach across a level boundary either. Keeping the swap out of
    // the history is not enough on its own: the marks already in the stack describe
    // shapes that belong to the level just left, and undoing one would recreate
    // them here, on a level they were never part of.
    editor.clearHistory();
  }

  if (schema.nodes.length > 0 || schema.notes.length > 0) {
    // A note grows taller once its text has been measured, which happens after
    // this frame. Fitting immediately would crop the note out of view.
    requestAnimationFrame(() => editor.zoomToFit({ animation: { duration: 0 } }));
  } else if (replaceEverything) {
    // An empty level with the old level's camera still on it would leave the user
    // looking at nothing in particular, and drawing at odd coordinates.
    editor.setCamera({ x: 0, y: 0, z: 1 });
  }
}

function nodeShape(node: CanvasNode): TLShapePartial<TLGeoShape> {
  const label = layOutLabel(node.label);
  return {
    id: toShapeId(node.id),
    type: "geo",
    x: node.x,
    y: node.y,
    meta: nodeMeta(node.hint, node.childCanvasId),
    props: {
      geo: "rectangle",
      w: label.width,
      h: label.height,
      fill: "none",
      align: "middle",
      verticalAlign: "middle",
      // Broken into lines here rather than by tldraw, which would cut words in
      // half to fit the box. `unwrapLabel` puts it back when the canvas is read.
      richText: toRichText(label.text),
      // Set explicitly rather than left out, so removing a colour from the schema
      // actually returns the box to black instead of keeping the old one.
      color: node.color ?? DEFAULT_COLOUR,
      labelColor: node.color ?? DEFAULT_COLOUR,
    },
  };
}

/**
 * The arrow sits at the origin so its `start`/`end` points can be written in
 * page coordinates. Those are only a starting position — once the bindings
 * below exist, tldraw recomputes both terminals from the bound shapes.
 */
function edgeShape(
  edge: CanvasEdge,
  nodesById: Map<string, CanvasNode>,
  labelPosition: number,
): TLShapePartial<TLArrowShape> {
  return {
    id: toShapeId(edge.id),
    type: "arrow",
    x: 0,
    y: 0,
    meta: edgeMeta(),
    props: {
      text: edge.label ?? "",
      // Where along the arrow the label sits; see `edgeLabelPositions`.
      labelPosition,
      arrowheadStart: "none",
      // Undirected means an ERD-style relationship: a plain line, no arrowhead.
      arrowheadEnd: edge.directed ? "arrow" : "none",
      start: centerOf(nodesById.get(edge.from)),
      end: centerOf(nodesById.get(edge.to)),
    },
  };
}

function edgeBindings(edge: CanvasEdge): TLBindingCreate<TLArrowBinding>[] {
  const arrowId = toShapeId(edge.id);
  return [arrowBinding(arrowId, edge.from, "start"), arrowBinding(arrowId, edge.to, "end")];
}

function arrowBinding(
  arrowId: TLShapeId,
  nodeId: string,
  terminal: "start" | "end",
): TLBindingCreate<TLArrowBinding> {
  return {
    type: "arrow",
    fromId: arrowId,
    toId: toShapeId(nodeId),
    props: {
      terminal,
      // Anchor loosely to the middle so tldraw routes the line to the nearest
      // edge of the box instead of driving it into the centre.
      normalizedAnchor: { x: 0.5, y: 0.5 },
      isExact: false,
      isPrecise: false,
    },
  };
}

function noteShape(
  note: CanvasNote,
  at: { x: number; y: number } | undefined,
): TLShapePartial<TLNoteShape> {
  return {
    id: toShapeId(note.id),
    type: "note",
    // Where the note asked to be, unless that would have covered a box.
    x: at?.x ?? note.x,
    y: at?.y ?? note.y,
    meta: noteMeta(note.target),
    props: { richText: toRichText(note.text) },
  };
}

function centerOf(node: CanvasNode | undefined) {
  if (!node) return { x: 0, y: 0 };
  const { width, height } = layOutLabel(node.label);
  return { x: node.x + width / 2, y: node.y + height / 2 };
}
