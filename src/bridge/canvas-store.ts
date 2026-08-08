import { randomBytes } from "node:crypto";

import {
  canvasHasContent,
  canvasRevision,
  emptyCanvas,
  type CanvasSchema,
} from "../shared/schema.js";

/**
 * The bridge's record of the canvases that exist and how they hang together.
 *
 * A drill-down is not a nested diagram. Every level is an ordinary canonical
 * schema, and the levels are *linked*: a node may point at a child canvas, and a
 * canvas points back at the node it came from. Keeping the links here rather than
 * inside the schemas is what keeps each level a plain v1 diagram.
 *
 * The browser still owns the truth about whatever level is on screen. What this
 * holds is the last state the bridge saw of each level, which is what it has to
 * offer when no canvas is open, and the parent pointers, which only it can know
 * because it is the one minting the ids.
 */
export const ROOT_CANVAS_ID = "root";

/** What the top level is called in a breadcrumb; it is the one level with no box. */
export const ROOT_LABEL = "Root";

/** Where a canvas came from: the node, in the canvas, that you stepped into. */
export interface CanvasParent {
  canvasId: string;
  nodeId: string;
}

export interface CanvasRecord {
  canvasId: string;
  schema: CanvasSchema;
  /** Content-addressed, per level — each canvas has its own. */
  revision: number;
  parent: CanvasParent | null;
  /** When the bridge last saw this level. */
  at: Date;
  /**
   * True once the box this level was inside is gone, so there is no way in any
   * more. Kept rather than thrown away: a box is deleted with one keystroke, and
   * whatever the user built inside it should still be there if the box comes back.
   */
  orphaned?: boolean;
}

/** Ids are opaque and fixed: nothing about a canvas's place in the tree is in it. */
function mintCanvasId(): string {
  return `cnv_${randomBytes(6).toString("hex")}`;
}

/**
 * Strips a box that claims the very canvas it sits on as its own inside.
 *
 * Stepping into it would lead back to where you already are, and the trail would
 * loop. The bridge mints every childCanvasId, so it never produces one — but a
 * canvas can arrive holding one anyway (a stray undo once copied a whole level
 * into one of its own children), and a tree that stores it would be lying.
 *
 * Returns the schema unchanged when there is nothing to strip, so callers can tell
 * whether anything happened.
 */
function withoutSelfReference(canvasId: string, schema: CanvasSchema): CanvasSchema {
  if (!schema.nodes.some((node) => node.childCanvasId === canvasId)) return schema;

  return {
    ...schema,
    nodes: schema.nodes.map((node) => {
      if (node.childCanvasId !== canvasId) return node;
      const { childCanvasId: _loop, ...withoutInside } = node;
      return withoutInside;
    }),
  };
}

export class CanvasStore {
  private readonly canvases = new Map<string, CanvasRecord>();

  constructor() {
    this.canvases.set(ROOT_CANVAS_ID, {
      canvasId: ROOT_CANVAS_ID,
      schema: emptyCanvas(),
      revision: canvasRevision(emptyCanvas()),
      parent: null,
      at: new Date(),
    });
  }

  get count(): number {
    return this.canvases.size;
  }

  has(canvasId: string): boolean {
    return this.canvases.has(canvasId);
  }

  get(canvasId: string): CanvasRecord | undefined {
    return this.canvases.get(canvasId);
  }

  /**
   * Records the state of a level, leaving its place in the tree untouched.
   *
   * Pass the revision when the browser reported one: it produced that number from
   * the same content in the same breath, and it is the authority on its own state.
   * Recomputing here would give the same answer — the function is deterministic —
   * but it would make the bridge a second producer of a number that must have
   * exactly one, and a version skew between the two sides would then be silent.
   * Omit it when the bridge itself is the source, as when Claude draws.
   */
  record(canvasId: string, schema: CanvasSchema, revision?: number): CanvasRecord {
    const existing = this.canvases.get(canvasId);
    const cleaned = withoutSelfReference(canvasId, schema);
    if (cleaned !== schema) {
      console.log(`dropped a box on "${canvasId}" claiming that canvas as its own inside`);
    }
    const record: CanvasRecord = {
      canvasId,
      schema: cleaned,
      // The revision the browser reported describes what it sent. If that had to be
      // cleaned, the pair would no longer agree, so it is derived again here.
      revision: cleaned === schema ? (revision ?? canvasRevision(schema)) : canvasRevision(cleaned),
      parent: existing?.parent ?? null,
      at: new Date(),
      ...(existing?.orphaned === true ? { orphaned: true } : {}),
    };
    this.canvases.set(canvasId, record);
    this.reconcileChildren(record);
    return record;
  }

  /**
   * Keeps the tree honest about a level that has just changed: a box that is gone
   * takes the way into its canvas with it, and a box that comes back — an undo, a
   * redraw that kept its `childCanvasId` — brings that canvas back with it.
   *
   * This is the only place a level becomes unreachable, and it happens as a
   * consequence of what is on the parent rather than from a delete of its own, so
   * the schema on screen and the tree cannot drift apart.
   */
  private reconcileChildren(parent: CanvasRecord): void {
    const claimed = new Set(
      parent.schema.nodes
        .map((node) => node.childCanvasId)
        .filter((id): id is string => id !== undefined),
    );

    for (const child of this.childrenOf(parent.canvasId)) {
      if (claimed.has(child.canvasId)) this.reattach(child.canvasId);
      else this.detach(child.canvasId);
    }
  }

  /**
   * Marks a level unreachable, and everything below it with it — a canvas you
   * cannot get to does not become reachable by being deeper.
   *
   * An empty level is dropped outright instead: there is nothing in it to keep,
   * so keeping it would only leave litter in the tree.
   */
  private detach(canvasId: string): void {
    const record = this.canvases.get(canvasId);
    if (!record || record.orphaned === true) return;

    if (canvasHasContent(record.schema)) {
      this.canvases.set(canvasId, { ...record, orphaned: true });
    } else {
      this.canvases.delete(canvasId);
    }

    for (const child of this.childrenOf(canvasId)) this.detach(child.canvasId);
  }

  /** The box is back, so its canvas is too — with whatever was inside it. */
  private reattach(canvasId: string): void {
    const record = this.canvases.get(canvasId);
    if (!record || record.orphaned !== true) return;

    const { orphaned: _orphaned, ...attached } = record;
    this.canvases.set(canvasId, attached);

    // Its own children were only unreachable because it was.
    this.reconcileChildren(attached);
  }

  childrenOf(canvasId: string): CanvasRecord[] {
    return [...this.canvases.values()].filter((record) => record.parent?.canvasId === canvasId);
  }

  /** Whether this level can still be reached from the root by stepping into boxes. */
  isReachable(canvasId: string): boolean {
    const record = this.canvases.get(canvasId);
    return record !== undefined && record.orphaned !== true;
  }

  /**
   * The nearest level at or above this one that can still be reached, so a canvas
   * left standing on a level whose box was deleted has somewhere to go.
   */
  nearestReachable(canvasId: string): string {
    const seen = new Set<string>();
    let current = this.canvases.get(canvasId);

    while (current && !seen.has(current.canvasId)) {
      if (current.orphaned !== true) return current.canvasId;
      seen.add(current.canvasId);
      current = current.parent ? this.canvases.get(current.parent.canvasId) : undefined;
    }

    return ROOT_CANVAS_ID;
  }

  /**
   * Opens a canvas behind a node. Lazily: a child exists only once something asks
   * for one, so a box marked as having an inside costs nothing until entered.
   */
  createChild(parent: CanvasParent): CanvasRecord {
    const canvasId = mintCanvasId();
    const record: CanvasRecord = {
      canvasId,
      schema: emptyCanvas(),
      revision: canvasRevision(emptyCanvas()),
      parent,
      at: new Date(),
    };
    this.canvases.set(canvasId, record);
    return record;
  }

  /**
   * The path from the root down to this canvas, which is what a breadcrumb is made
   * of. Walks parent pointers, so nothing has to be stored twice.
   *
   * Returns an empty array for a canvas it does not know. A broken chain — a parent
   * that no longer exists, or one that loops — yields what could be walked rather
   * than throwing: a bad link should cost the breadcrumb, not the session.
   */
  trail(canvasId: string): CanvasRecord[] {
    const path: CanvasRecord[] = [];
    const seen = new Set<string>();
    let current = this.canvases.get(canvasId);

    while (current && !seen.has(current.canvasId)) {
      seen.add(current.canvasId);
      path.unshift(current);
      current = current.parent ? this.canvases.get(current.parent.canvasId) : undefined;
    }

    return path;
  }

  /** Every canvas, root first, orphans included. Used for reporting. */
  all(): CanvasRecord[] {
    return [...this.canvases.values()];
  }

  /** Only the levels that can still be reached — what is worth offering Claude. */
  reachable(): CanvasRecord[] {
    return this.all().filter((record) => record.orphaned !== true);
  }
}
