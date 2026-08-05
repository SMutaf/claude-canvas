import { z } from "zod";

import { canvasSchema, CANVAS_VERSION } from "./schema.js";

/**
 * The websocket vocabulary between the bridge and the browser — a handful of
 * messages, defined once here so both ends validate against the same thing.
 *
 * Note what is NOT here: there is no "sync" or "subscribe" message. The bridge
 * pushes a diagram only when Claude calls `render_canvas`, and the browser sends
 * one only when the user presses Send.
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

/** Browser → bridge: the user pressed Send; here is what is on the canvas. */
export const schemaMessage = z.object({
  type: z.literal("schema"),
  schema: canvasSchema,
});

export const bridgeToBrowser = z.discriminatedUnion("type", [helloMessage, drawMessage]);
export const browserToBridge = z.discriminatedUnion("type", [schemaMessage]);

export type HelloMessage = z.infer<typeof helloMessage>;
export type DrawMessage = z.infer<typeof drawMessage>;
export type SchemaMessage = z.infer<typeof schemaMessage>;
export type BridgeToBrowser = z.infer<typeof bridgeToBrowser>;
export type BrowserToBridge = z.infer<typeof browserToBridge>;

/** Websocket path the bridge listens on. */
export const WS_PATH = "/ws";
