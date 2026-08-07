import type {
  CanvasEdge,
  CanvasNode,
  CanvasNote,
  CanvasSchema,
  Colour,
  Hint,
} from "../../src/shared/schema.js";

/**
 * A mechanical diff between two canonical schemas, used to measure what a delta
 * protocol *would* cost.
 *
 * This is measurement only. The bridge sends whole diagrams and nothing here
 * changes that — the point is to find out whether a delta protocol is worth
 * designing before designing one.
 *
 * "Minimal" means each operation carries only what changed: a rename is an id and
 * a label, a move is an id and a position, a removal is an id alone. Added
 * entities are the exception and carry themselves, because there is nothing
 * smaller that would let the other side draw them.
 */

export type Patch =
  | { op: "node.add"; node: CanvasNode }
  | { op: "node.remove"; id: string }
  | { op: "node.label"; id: string; label: string }
  | { op: "node.move"; id: string; x: number; y: number }
  | { op: "node.color"; id: string; color?: Colour }
  | { op: "node.hint"; id: string; hint: Hint }
  | { op: "edge.add"; edge: CanvasEdge }
  | { op: "edge.remove"; id: string }
  | { op: "edge.label"; id: string; label?: string }
  | { op: "edge.directed"; id: string; directed: boolean }
  | { op: "edge.ends"; id: string; from: string; to: string }
  | { op: "note.add"; note: CanvasNote }
  | { op: "note.remove"; id: string }
  | { op: "note.text"; id: string; text: string }
  | { op: "note.move"; id: string; x: number; y: number }
  | { op: "note.target"; id: string; target?: string };

function byId<T extends { id: string }>(items: T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

function sameHint(a: Hint, b: Hint): boolean {
  return a.note === b.note && a.paths.length === b.paths.length && a.paths.every((p, i) => p === b.paths[i]);
}

export function diffCanvas(before: CanvasSchema, after: CanvasSchema): Patch[] {
  const patch: Patch[] = [];

  const beforeNodes = byId(before.nodes);
  const afterNodes = byId(after.nodes);
  for (const [id, node] of afterNodes) {
    const was = beforeNodes.get(id);
    if (!was) {
      patch.push({ op: "node.add", node });
      continue;
    }
    if (was.label !== node.label) patch.push({ op: "node.label", id, label: node.label });
    if (was.x !== node.x || was.y !== node.y) patch.push({ op: "node.move", id, x: node.x, y: node.y });
    if (was.color !== node.color) {
      patch.push(node.color === undefined ? { op: "node.color", id } : { op: "node.color", id, color: node.color });
    }
    if (!sameHint(was.hint, node.hint)) patch.push({ op: "node.hint", id, hint: node.hint });
  }
  for (const id of beforeNodes.keys()) {
    if (!afterNodes.has(id)) patch.push({ op: "node.remove", id });
  }

  const beforeEdges = byId(before.edges);
  const afterEdges = byId(after.edges);
  for (const [id, edge] of afterEdges) {
    const was = beforeEdges.get(id);
    if (!was) {
      patch.push({ op: "edge.add", edge });
      continue;
    }
    if (was.from !== edge.from || was.to !== edge.to) {
      patch.push({ op: "edge.ends", id, from: edge.from, to: edge.to });
    }
    if (was.label !== edge.label) {
      patch.push(edge.label === undefined ? { op: "edge.label", id } : { op: "edge.label", id, label: edge.label });
    }
    if (was.directed !== edge.directed) patch.push({ op: "edge.directed", id, directed: edge.directed });
  }
  for (const id of beforeEdges.keys()) {
    if (!afterEdges.has(id)) patch.push({ op: "edge.remove", id });
  }

  const beforeNotes = byId(before.notes);
  const afterNotes = byId(after.notes);
  for (const [id, note] of afterNotes) {
    const was = beforeNotes.get(id);
    if (!was) {
      patch.push({ op: "note.add", note });
      continue;
    }
    if (was.text !== note.text) patch.push({ op: "note.text", id, text: note.text });
    if (was.x !== note.x || was.y !== note.y) patch.push({ op: "note.move", id, x: note.x, y: note.y });
    if (was.target !== note.target) {
      patch.push(note.target === undefined ? { op: "note.target", id } : { op: "note.target", id, target: note.target });
    }
  }
  for (const id of beforeNotes.keys()) {
    if (!afterNotes.has(id)) patch.push({ op: "note.remove", id });
  }

  return patch;
}

/** Serialised size of a patch, in the same terms the full payloads are measured. */
export function patchSize(patch: Patch[]): { chars: number; ops: number } {
  return { chars: JSON.stringify(patch).length, ops: patch.length };
}

/**
 * A one-box move, which is the cheapest realistic thing a user does between
 * Claude reading the canvas and Claude writing to it. Used to price the read side
 * of a delta protocol for a user-initiated edit, where Claude has to be told what
 * changed rather than already knowing.
 */
export function userMovedOneBox(canvas: CanvasSchema): Patch[] {
  const first = canvas.nodes[0];
  if (!first) return [];
  return diffCanvas(canvas, {
    ...canvas,
    nodes: canvas.nodes.map((node) =>
      node.id === first.id ? { ...node, x: node.x + 37, y: node.y + 21 } : node,
    ),
  });
}
