import { randomBytes } from "node:crypto";

import { canvasRevision, emptyCanvas, type CanvasSchema } from "../shared/schema.js";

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
}

/** Ids are opaque and fixed: nothing about a canvas's place in the tree is in it. */
function mintCanvasId(): string {
  return `cnv_${randomBytes(6).toString("hex")}`;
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
    const record: CanvasRecord = {
      canvasId,
      schema,
      revision: revision ?? canvasRevision(schema),
      parent: existing?.parent ?? null,
      at: new Date(),
    };
    this.canvases.set(canvasId, record);
    return record;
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

  /** Every canvas, root first. Used for reporting and for finding orphans. */
  all(): CanvasRecord[] {
    return [...this.canvases.values()];
  }
}
