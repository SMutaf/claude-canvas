import dagre from "@dagrejs/dagre";

import { layOutLabel } from "./label.js";
import type { CanvasSchema } from "./schema.js";

/**
 * Works out where the boxes go.
 *
 * Until now Claude guessed the coordinates, and on a dense diagram the guess
 * showed: lines crossing everything, boxes touching, labels with nowhere to sit.
 * Connectivity is already in the schema — `edges` says what points at what — so
 * the arrangement can be computed from it instead of imagined.
 *
 * dagre is kept behind this one function on purpose. Everything above it deals in
 * canonical schemas and knows nothing about layout engines, so swapping in elk
 * later is a change to this file rather than a rewrite.
 *
 * Node placement only. Arrows are routed by tldraw and labels are placed by the
 * adapter; loading a layout engine with those as well buys nothing here.
 */

/** Which way the diagram flows. Top-to-bottom reads like a call stack. */
export type LayoutDirection = "TB" | "LR" | "BT" | "RL";

export interface LayoutOptions {
  direction?: LayoutDirection;
  /** Gap between layers — the direction the diagram flows in. */
  rankGap?: number;
  /** Gap between boxes within a layer. */
  nodeGap?: number;
  /**
   * Boxes that already have a place and must keep it, by id.
   *
   * A layout that moved a box the user had dragged would be worse than no layout
   * at all, so the caller says which ones are settled. They still take part in
   * the graph — new boxes are laid out around them, not on top of them.
   */
  keep?: ReadonlyMap<string, Position>;
}

export interface Position {
  x: number;
  y: number;
}

export interface SizedNode {
  id: string;
  width: number;
  height: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  /** Only its presence matters here: a labelled arrow needs room to be read. */
  label?: string;
}

/**
 * Top to bottom, always.
 *
 * Turning the diagram sideways for wide graphs was tempting and rejected: it
 * would mean a diagram that changes orientation when a box is added, and the
 * gain is illusory anyway — a fan of thirty siblings is thirty boxes across in
 * one direction or thirty down in the other.
 */
const DEFAULTS = {
  direction: "TB" as LayoutDirection,
  rankGap: 120,
  nodeGap: 90,
};

/**
 * Extra room between ranks when the arrows carry labels, which sit in the middle
 * of the arrow. Without it a two-line label fills the gap it is sitting in.
 */
const LABELLED_RANK_GAP = 180;

/**
 * The engine-facing half: sizes and connections in, a position per node out.
 *
 * Positions are the top-left corner, in the same coordinates the canonical schema
 * uses. dagre works in centres, so they are converted on the way out.
 */
export function layOutGraph(
  nodes: readonly SizedNode[],
  edges: readonly GraphEdge[],
  options: LayoutOptions = {},
): Map<string, Position> {
  const positions = new Map<string, Position>();
  if (nodes.length === 0) return positions;

  const labelled = edges.some((edge) => (edge.label ?? "").trim() !== "");
  const { direction, rankGap, nodeGap } = {
    ...DEFAULTS,
    ...(labelled ? { rankGap: LABELLED_RANK_GAP } : {}),
    ...clean(options),
  };
  const keep = options.keep;

  const graph = new dagre.graphlib.Graph({ multigraph: true });
  graph.setGraph({ rankdir: direction, ranksep: rankGap, nodesep: nodeGap, marginx: 40, marginy: 40 });
  graph.setDefaultEdgeLabel(() => ({}));

  for (const node of nodes) graph.setNode(node.id, { width: node.width, height: node.height });

  const known = new Set(nodes.map((node) => node.id));
  for (const [index, edge] of edges.entries()) {
    // An edge to a box that is not here would make dagre invent the box.
    if (!known.has(edge.from) || !known.has(edge.to) || edge.from === edge.to) continue;
    graph.setEdge(edge.from, edge.to, {}, `e${index}`);
  }

  dagre.layout(graph);

  /** What the engine proposed, in schema coordinates. */
  const proposed = new Map<string, Position>();
  for (const node of nodes) {
    const placed = graph.node(node.id) as { x?: number; y?: number } | undefined;
    proposed.set(node.id, {
      x: Math.round((placed?.x ?? 0) - node.width / 2),
      y: Math.round((placed?.y ?? 0) - node.height / 2),
    });
  }

  if (!keep || keep.size === 0) return proposed;

  // Some boxes are staying put, so the fresh arrangement is only a suggestion of
  // where the new ones belong *relative* to the rest. Sliding the whole proposal
  // over the boxes that are staying keeps that relationship, and then each new box
  // is nudged out of anything it would have landed on.
  const shift = alignment(nodes, proposed, keep);
  const taken: Rect[] = [];
  const sizeById = new Map(nodes.map((node) => [node.id, node]));

  for (const node of nodes) {
    const settled = keep.get(node.id);
    if (settled) {
      positions.set(node.id, settled);
      taken.push({ ...settled, width: node.width, height: node.height });
    }
  }

  for (const node of nodes) {
    if (keep.has(node.id)) continue;

    const suggested = proposed.get(node.id) ?? { x: 0, y: 0 };
    const size = sizeById.get(node.id) as SizedNode;
    const free = clearOf(
      { x: suggested.x + shift.x, y: suggested.y + shift.y, width: size.width, height: size.height },
      taken,
    );

    positions.set(node.id, { x: Math.round(free.x), y: Math.round(free.y) });
    taken.push(free);
  }

  return positions;
}

interface Rect extends Position {
  width: number;
  height: number;
}

/** How far the fresh arrangement has to move to sit over the boxes that are staying. */
function alignment(
  nodes: readonly SizedNode[],
  proposed: ReadonlyMap<string, Position>,
  keep: ReadonlyMap<string, Position>,
): Position {
  let dx = 0;
  let dy = 0;
  let counted = 0;

  for (const node of nodes) {
    const settled = keep.get(node.id);
    const suggestion = proposed.get(node.id);
    if (!settled || !suggestion) continue;
    dx += settled.x - suggestion.x;
    dy += settled.y - suggestion.y;
    counted += 1;
  }

  return counted === 0 ? { x: 0, y: 0 } : { x: dx / counted, y: dy / counted };
}

/**
 * Moves a box down until it is clear of everything already placed. Downwards
 * because that is where a diagram has room to grow: sideways would push it into
 * the next column of an arrangement that is otherwise settled.
 */
function clearOf(rect: Rect, taken: readonly Rect[]): Rect {
  const placed = { ...rect };

  for (let attempt = 0; attempt < 50; attempt += 1) {
    const hit = taken.find((other) => overlaps(placed, other));
    if (!hit) break;
    placed.y = hit.y + hit.height + PLACEMENT_GAP;
  }

  return placed;
}

function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/** Room left between a box that had to move and the one it moved away from. */
const PLACEMENT_GAP = 60;

/**
 * The schema-facing half: a diagram in, the same diagram with everything placed.
 *
 * Box sizes come from the labels, the same way the canvas will draw them, so the
 * gaps the engine leaves are the gaps that end up on screen.
 *
 * Notes are put under the box they are about, or in a row beneath the diagram if
 * they are about nothing in particular. Rough on purpose: the adapter nudges a
 * note that lands on something when it draws, so this only has to be close.
 */
export function layOutCanvas(schema: CanvasSchema, options: LayoutOptions = {}): CanvasSchema {
  if (schema.nodes.length === 0 && schema.notes.length === 0) return schema;

  const sized = schema.nodes.map((node) => ({ id: node.id, ...layOutLabel(node.label) }));
  const positions = layOutGraph(sized, schema.edges, options);
  const sizeById = new Map(sized.map((node) => [node.id, node]));

  const nodes = schema.nodes.map((node) => ({ ...node, ...(positions.get(node.id) ?? {}) }));
  const below = nodes.reduce(
    (lowest, node) => Math.max(lowest, node.y + (sizeById.get(node.id)?.height ?? 0)),
    0,
  );

  let loose = 0;
  const notes = schema.notes.map((note) => {
    const settled = options.keep?.get(note.id);
    if (settled) return { ...note, ...settled };

    const target = note.target === undefined ? undefined : positions.get(note.target);
    if (target) {
      const height = sizeById.get(note.target as string)?.height ?? 0;
      return { ...note, x: target.x, y: target.y + height + NOTE_GAP };
    }

    const at = { x: loose * NOTE_STRIDE, y: below + NOTE_GAP };
    loose += 1;
    return { ...note, ...at };
  });

  return { ...schema, nodes, notes };
}

/** Room left between a note and whatever it is about. */
const NOTE_GAP = 40;

/** How far apart free-floating notes start out, before the adapter tidies them. */
const NOTE_STRIDE = 240;

/** Drops undefined values so they do not overwrite the defaults. */
function clean(options: LayoutOptions): Partial<typeof DEFAULTS> {
  return {
    ...(options.direction === undefined ? {} : { direction: options.direction }),
    ...(options.rankGap === undefined ? {} : { rankGap: options.rankGap }),
    ...(options.nodeGap === undefined ? {} : { nodeGap: options.nodeGap }),
  };
}
