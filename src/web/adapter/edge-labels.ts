import { centredAt, overlapArea, type Point, type Rect } from "./geometry.js";
import { textWidth } from "../../shared/label.js";

/**
 * Where along each arrow its label should sit.
 *
 * tldraw puts every label at the middle of its arrow, which is exactly where
 * trouble collects: the middle of a long line is often on top of a third box,
 * and a fan of arrows leaving one box has all its middles in the same place, so
 * the labels land on each other. Both were visible on the first real diagram —
 * "/place-service/**" written across the place-service box, and the gateway's
 * six route labels overlapping into a smudge.
 *
 * The fix is deliberately small: the label slides ALONG its own arrow to a
 * clearer spot. No box moves, no line is rerouted — that is layout work, and a
 * separate job. A label that cannot find a clear spot goes where it collides
 * least, because a label somewhere is better than a label nowhere.
 */

/** tldraw's arrow label face, and the padding it draws around the text. */
const FONT_SIZE = 20;
const LINE_HEIGHT = 26;
const PADDING = 8;

/**
 * How close to the ends tldraw will let a label sit, roughly. Candidates outside
 * this would just be clamped back, so there is no point offering them.
 */
const POSITIONS = [0.5, 0.44, 0.56, 0.38, 0.62, 0.32, 0.68, 0.26, 0.74, 0.21, 0.79];

/**
 * Placing labels one after another is not enough on its own: the first label is
 * put down before the ones it will later be in the way of exist. A few passes
 * over the same labels, each seeing where all the others ended up, settles it.
 */
const PASSES = 4;

/** A crossing is a point, but a label sitting on one is still unreadable. */
const CROSSING_RADIUS = 12;

/** Overlapping another label is worse than overlapping a box: both are unreadable. */
const LABEL_WEIGHT = 1.5;

/** Nudging a label off centre is a small cost, so it only happens for a reason. */
const OFF_CENTRE_COST = 400;

export interface PlacedNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LabelledEdge {
  id: string;
  from: string;
  to: string;
  label: string;
}

/**
 * Returns a position in 0..1 along each labelled arrow. Edges with no label are
 * left out: there is nothing to place.
 */
export function edgeLabelPositions(
  nodes: PlacedNode[],
  edges: LabelledEdge[],
): Map<string, number> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const boxes = nodes.map(rectOf);

  const bodies = new Map<string, [Point, Point]>();
  for (const edge of edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to || from.id === to.id) continue;
    bodies.set(edge.id, body(from, to));
  }

  const crossings = allCrossings(bodies);

  const placing = edges
    .filter((edge) => bodies.has(edge.id) && edge.label.trim() !== "")
    .map((edge) => {
      const line = bodies.get(edge.id) as [Point, Point];
      return { id: edge.id, line, size: labelSize(edge.label, length(line[0], line[1])) };
    });

  const positions = new Map(placing.map((label) => [label.id, 0.5]));

  for (let pass = 0; pass < PASSES; pass += 1) {
    let moved = false;

    for (const label of placing) {
      // Everything except this label, at wherever it currently sits.
      const others = placing
        .filter((other) => other.id !== label.id)
        .map((other) => centredAt(along(other.line, positions.get(other.id) ?? 0.5), other.size));

      let best = 0.5;
      let bestCost = Infinity;
      for (const position of POSITIONS) {
        const rect = centredAt(along(label.line, position), label.size);
        const cost =
          overlap(rect, boxes) +
          LABEL_WEIGHT * overlap(rect, others) +
          crossingCost(rect, crossings) +
          Math.abs(position - 0.5) * OFF_CENTRE_COST;

        if (cost < bestCost) {
          best = position;
          bestCost = cost;
        }
        if (cost === 0) break; // Nothing beats clear, and the centre is tried first.
      }

      if (positions.get(label.id) !== best) moved = true;
      positions.set(label.id, best);
    }

    if (!moved) break; // Settled; further passes would change nothing.
  }

  return positions;
}

/**
 * Where those labels end up on the page.
 *
 * Notes are placed after labels and have to keep out of their way — a note is
 * free to go anywhere, a label can only slide along its own arrow, so the label
 * has the stronger claim.
 */
export function edgeLabelRects(
  nodes: PlacedNode[],
  edges: LabelledEdge[],
  positions: Map<string, number>,
): Rect[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));

  return edges.flatMap((edge) => {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    const position = positions.get(edge.id);
    if (!from || !to || from.id === to.id || position === undefined) return [];

    const line = body(from, to);
    return [centredAt(along(line, position), labelSize(edge.label, length(line[0], line[1])))];
  });
}

/**
 * The visible part of the arrow: the line between the two centres, cut where it
 * leaves each box. This is what tldraw draws once the arrow is bound, and what
 * its label position is measured along.
 */
function body(from: PlacedNode, to: PlacedNode): [Point, Point] {
  const start = centre(from);
  const end = centre(to);
  return [exitPoint(rectOf(from), start, end), exitPoint(rectOf(to), end, start)];
}

/** Where the line from `inside` towards `towards` leaves the rectangle. */
function exitPoint(rect: Rect, inside: Point, towards: Point): Point {
  const dx = towards.x - inside.x;
  const dy = towards.y - inside.y;
  if (dx === 0 && dy === 0) return inside;

  // How far along the line the rectangle's own half-width and half-height are
  // reached; the nearer of the two is the side the line goes out through.
  const scaleX = dx === 0 ? Infinity : rect.width / 2 / Math.abs(dx);
  const scaleY = dy === 0 ? Infinity : rect.height / 2 / Math.abs(dy);
  const scale = Math.min(scaleX, scaleY);

  return { x: inside.x + dx * scale, y: inside.y + dy * scale };
}

/**
 * The label's size, including tldraw's habit of squishing a long label to fit a
 * short arrow — which makes it taller, and a taller label collides with more.
 */
function labelSize(label: string, bodyLength: number): { width: number; height: number } {
  const full = textWidth(label, FONT_SIZE);
  const available = Math.max(64, bodyLength - 64);
  const width = Math.min(full, available);
  const lines = Math.max(1, Math.ceil(full / Math.max(width, 1)));

  return { width: width + 2 * PADDING, height: lines * LINE_HEIGHT + 2 * PADDING };
}

function allCrossings(bodies: Map<string, [Point, Point]>): Point[] {
  const lines = [...bodies.values()];
  const points: Point[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    for (let j = i + 1; j < lines.length; j += 1) {
      const point = crossing(lines[i] as [Point, Point], lines[j] as [Point, Point]);
      if (point) points.push(point);
    }
  }

  return points;
}

/** Where two segments cross, if they do. */
function crossing([a, b]: [Point, Point], [c, d]: [Point, Point]): Point | undefined {
  const denominator = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x);
  if (denominator === 0) return undefined; // Parallel, or both degenerate.

  const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / denominator;
  const u = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / denominator;
  if (t < 0 || t > 1 || u < 0 || u > 1) return undefined;

  return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
}

function crossingCost(rect: Rect, crossings: Point[]): number {
  let cost = 0;
  for (const point of crossings) {
    const near: Rect = {
      x: point.x - CROSSING_RADIUS,
      y: point.y - CROSSING_RADIUS,
      width: 2 * CROSSING_RADIUS,
      height: 2 * CROSSING_RADIUS,
    };
    cost += overlapArea(rect, near);
  }
  return cost;
}

function overlap(rect: Rect, others: Rect[]): number {
  let total = 0;
  for (const other of others) total += overlapArea(rect, other);
  return total;
}

function along([start, end]: [Point, Point], position: number): Point {
  return {
    x: start.x + (end.x - start.x) * position,
    y: start.y + (end.y - start.y) * position,
  };
}

function centre(node: PlacedNode): Point {
  return { x: node.x + node.width / 2, y: node.y + node.height / 2 };
}

function rectOf(node: PlacedNode): Rect {
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

function length(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}
