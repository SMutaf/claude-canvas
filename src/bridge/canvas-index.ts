import type { CanvasParent, CanvasRecord } from "./canvas-store.js";
import { ROOT_CANVAS_ID } from "./canvas-store.js";

/**
 * A map of every level in the diagram, small enough to send on every reading.
 *
 * `get_canvas` returns one level: the one the user is looking at. That leaves a
 * blind spot with teeth — the user opens a box, edits what is inside, steps back
 * out, and asks about the diagram. Claude answers from the top level and never
 * learns the child changed, or in some cases that it exists at all.
 *
 * Sending the whole tree would close the blind spot and wreck the token
 * discipline: a dozen levels of full schemas on every read. So this sends the
 * *shape* of the tree instead — what levels exist, how they hang together, and
 * what is on each one by name. Enough to know a level is worth reading; never a
 * substitute for reading it.
 *
 * Derived from the store on the spot rather than kept alongside it. A second copy
 * of the truth would need syncing, and an index that lags is worse than none:
 * Claude would act on a level that has since changed.
 */

/** How many labels a level contributes before the rest become a count. */
export const MAX_LABELS = 12;

/** How many levels the index lists before it starts summarising. */
export const MAX_LEVELS = 40;

/**
 * How long a label may be before it is cut short.
 *
 * A label here is for recognising a box, not for reading it. Column definitions
 * like "COLUMN_NAME_3 — varchar(50), NOT NULL" are recognisable long before the
 * end, and a level of eleven of them was most of what the index cost.
 */
export const MAX_LABEL_LENGTH = 36;

/**
 * The whole index's budget for labels, in characters.
 *
 * Structure is never rationed — which levels exist and how they hang together is
 * the point, and it is cheap. Labels are the part that grows without bound, so
 * they are spent in index order (root and its children first) until the budget
 * runs out; after that a level reports how many boxes it has and no names.
 *
 * This is a ceiling, not a target. Most diagrams never reach it.
 */
export const LABEL_BUDGET = 1200;

export interface IndexedLevel {
  canvasId: string;
  /** Null for the root; every other level is inside a box on another one. */
  parent: CanvasParent | null;
  nodes: number;
  /** Labels only. No coordinates, no edges, no hints — this is a map, not a copy. */
  labels: string[];
  /** How many labels were left out of `labels`, when the level is a long one. */
  more?: number;
}

export interface CanvasIndex {
  levels: IndexedLevel[];
  /** Set when the tree itself was too big to list, so nothing is silently missing. */
  omitted?: number;
}

/**
 * The tree as it stands, root first, then everything reachable from it.
 *
 * Detached levels are left out: the box they were inside is gone, so the user
 * cannot reach them and Claude has no business drawing there. They stay in the
 * store in case that box comes back — see `CanvasStore.detach` — but they are not
 * part of the diagram.
 */
export function indexCanvases(records: readonly CanvasRecord[]): CanvasIndex {
  const reachable = records.filter((record) => record.orphaned !== true);
  const ordered = breadthFirst(reachable);

  const listed = ordered.slice(0, MAX_LEVELS);
  const omitted = ordered.length - listed.length;

  let budget = LABEL_BUDGET;
  const levels = listed.map((record) => {
    const level = describe(record, budget);
    budget -= level.labels.reduce((spent, label) => spent + label.length + 3, 0);
    return level;
  });

  return {
    levels,
    ...(omitted > 0 ? { omitted } : {}),
  };
}

function describe(record: CanvasRecord, budget: number): IndexedLevel {
  const labels = record.schema.nodes.map((node) => shorten(node.label.trim() || "(untitled)"));

  const shown: string[] = [];
  let spent = 0;
  for (const label of labels.slice(0, MAX_LABELS)) {
    spent += label.length + 3; // The quotes and comma this label costs as JSON.
    if (spent > budget) break;
    shown.push(label);
  }

  return {
    canvasId: record.canvasId,
    parent: record.parent,
    nodes: labels.length,
    labels: shown,
    ...(labels.length > shown.length ? { more: labels.length - shown.length } : {}),
  };
}

function shorten(label: string): string {
  return label.length <= MAX_LABEL_LENGTH ? label : `${label.slice(0, MAX_LABEL_LENGTH - 1)}…`;
}

/**
 * Root first, then each level's children before their grandchildren, so reading
 * the list top to bottom walks the diagram outside-in. A level whose parent is
 * missing still gets listed, at the end: an unreachable-looking entry is more
 * useful than a level that quietly vanishes.
 *
 * Siblings follow the order of the boxes they are inside, so the index reads in
 * the same order as the level above it. Insertion order would do neither: it
 * depends on which box was opened first, which nobody can see.
 */
function breadthFirst(records: readonly CanvasRecord[]): CanvasRecord[] {
  const byId = new Map(records.map((record) => [record.canvasId, record]));
  const childrenOf = new Map<string, CanvasRecord[]>();

  for (const record of records) {
    const parent = record.parent?.canvasId;
    if (parent === undefined) continue;
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), record]);
  }

  for (const [parentId, children] of childrenOf) {
    const boxes = byId.get(parentId)?.schema.nodes.map((node) => node.id) ?? [];
    const rank = (record: CanvasRecord) => {
      const at = boxes.indexOf(record.parent?.nodeId ?? "");
      // A child whose box is gone sorts last rather than first.
      return at === -1 ? Number.MAX_SAFE_INTEGER : at;
    };
    children.sort((a, b) => rank(a) - rank(b) || a.canvasId.localeCompare(b.canvasId));
  }

  const ordered: CanvasRecord[] = [];
  const seen = new Set<string>();
  const queue = [byId.get(ROOT_CANVAS_ID)].filter((record): record is CanvasRecord => !!record);

  while (queue.length > 0) {
    const record = queue.shift() as CanvasRecord;
    if (seen.has(record.canvasId)) continue; // A looping parent chain ends here.
    seen.add(record.canvasId);
    ordered.push(record);
    queue.push(...(childrenOf.get(record.canvasId) ?? []));
  }

  for (const record of records) {
    if (!seen.has(record.canvasId)) ordered.push(record);
  }

  return ordered;
}
