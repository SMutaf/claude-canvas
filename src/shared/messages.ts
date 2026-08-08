import { z } from "zod";

import { canvasSchema, CANVAS_VERSION } from "./schema.js";

/**
 * The websocket vocabulary between the bridge and the browser — a handful of
 * messages, defined once here so both ends validate against the same thing.
 *
 * The open canvas owns the truth. The bridge holds no authoritative copy: when
 * Claude wants to read the diagram, the bridge asks the browser for it.
 *
 * Note what is NOT here: there is no "subscribe" or continuous sync. The bridge
 * pushes a diagram only when Claude calls `render_canvas`, and it asks for one
 * only when Claude calls `get_canvas`.
 */

/** Bridge → browser, on connect. Lets the canvas confirm it speaks this version. */
export const helloMessage = z.object({
  type: z.literal("hello"),
  version: z.literal(CANVAS_VERSION),
});

/** Bridge → browser: draw this diagram. */
export const drawMessage = z.object({
  type: z.literal("draw"),
  schema: canvasSchema,
});

/** One step of the path from the root canvas down to the level being viewed. */
export const levelStep = z.object({
  canvasId: z.string().min(1),
  /** The box this level is the inside of; the root level has no box, so it is named. */
  label: z.string(),
});

/**
 * Bridge → browser: this is the level you are on, and this is what is on it.
 *
 * Deliberately not a `draw`. A draw adds Claude's diagram to the level already on
 * screen and leaves the user's own shapes alone; a level is a change of place, so
 * the canvas is cleared and replaced. The bridge is the authority on which level
 * is current: the browser asks with `viewing` and waits for this to come back.
 */
export const levelMessage = z.object({
  type: z.literal("level"),
  canvasId: z.string().min(1),
  schema: canvasSchema,
  /** Root first, the level itself last — everything a breadcrumb needs. */
  trail: z.array(levelStep),
});

/** Bridge → browser: what is on the canvas right now? Answered with `canvas`. */
export const readMessage = z.object({
  type: z.literal("read"),
  requestId: z.string(),
});

/**
 * `revision` identifies the canvas's contents (see `canvasRevision`) and is
 * produced by the browser alongside the schema it describes. It is how a render
 * can tell whether it was built on what is currently on screen — unrelated to the
 * schema's own `version`, which is the format number.
 */
const canvasState = {
  schema: canvasSchema,
  revision: z.number().int().nonnegative(),
  /** What the canvas holds but the schema cannot express, phrased for a human. */
  unsent: z.array(z.string()).default([]),
  /**
   * The level this state belongs to. The canvas stamps every answer with where it
   * came from, so a diagram cannot be filed under the wrong level when the two
   * sides disagree for a moment about which one is on screen.
   *
   * Optional because a canvas that predates levels cannot say; the bridge then
   * falls back to the level it believes is being viewed.
   */
  canvasId: z.string().min(1).optional(),
};

/** Browser → bridge: the answer to a `read`. */
export const canvasMessage = z.object({
  type: z.literal("canvas"),
  requestId: z.string(),
  ...canvasState,
});

/** Browser → bridge: the user pressed Send. */
export const schemaMessage = z.object({
  type: z.literal("schema"),
  ...canvasState,
});

/**
 * Browser → bridge: the user stepped into a box, or back out of one.
 *
 * A request, not a statement of fact — the bridge records the level being left
 * before it answers, so navigating away cannot lose what the user just moved.
 */
export const viewingMessage = z.object({
  type: z.literal("viewing"),
  canvasId: z.string().min(1),
});

export const bridgeToBrowser = z.discriminatedUnion("type", [
  helloMessage,
  drawMessage,
  readMessage,
  levelMessage,
]);
export const browserToBridge = z.discriminatedUnion("type", [
  canvasMessage,
  schemaMessage,
  viewingMessage,
]);

export type HelloMessage = z.infer<typeof helloMessage>;
export type DrawMessage = z.infer<typeof drawMessage>;
export type ReadMessage = z.infer<typeof readMessage>;
export type LevelStep = z.infer<typeof levelStep>;
export type LevelMessage = z.infer<typeof levelMessage>;
export type CanvasMessage = z.infer<typeof canvasMessage>;
export type SchemaMessage = z.infer<typeof schemaMessage>;
export type ViewingMessage = z.infer<typeof viewingMessage>;
export type BridgeToBrowser = z.infer<typeof bridgeToBrowser>;
export type BrowserToBridge = z.infer<typeof browserToBridge>;

/** A snapshot of one level of the canvas plus the revision it was taken at. */
export interface CanvasState {
  schema: z.infer<typeof canvasSchema>;
  revision: number;
  unsent: string[];
  canvasId?: string;
}

/** Websocket path the bridge listens on. */
export const WS_PATH = "/ws";
