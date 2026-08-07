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

export const bridgeToBrowser = z.discriminatedUnion("type", [
  helloMessage,
  drawMessage,
  readMessage,
]);
export const browserToBridge = z.discriminatedUnion("type", [canvasMessage, schemaMessage]);

export type HelloMessage = z.infer<typeof helloMessage>;
export type DrawMessage = z.infer<typeof drawMessage>;
export type ReadMessage = z.infer<typeof readMessage>;
export type CanvasMessage = z.infer<typeof canvasMessage>;
export type SchemaMessage = z.infer<typeof schemaMessage>;
export type BridgeToBrowser = z.infer<typeof bridgeToBrowser>;
export type BrowserToBridge = z.infer<typeof browserToBridge>;

/** A snapshot of the canvas plus the revision it was taken at. */
export interface CanvasState {
  schema: z.infer<typeof canvasSchema>;
  revision: number;
  unsent: string[];
}

/** Websocket path the bridge listens on. */
export const WS_PATH = "/ws";
