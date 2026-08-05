import { createShapeId, type TLShapeId } from "tldraw";

const PREFIX = "shape:";

/**
 * Schema ids and tldraw shape ids are the same value, related by a pure prefix
 * in both directions. No mapping table exists anywhere in the system — that is
 * what lets an edit made on the canvas come back to Claude under the id Claude
 * originally gave it.
 */
export function toShapeId(id: string): TLShapeId {
  return createShapeId(id);
}

export function fromShapeId(id: TLShapeId): string {
  return id.startsWith(PREFIX) ? id.slice(PREFIX.length) : id;
}
