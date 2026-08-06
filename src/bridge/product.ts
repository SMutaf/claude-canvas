import { createRequire } from "node:module";

/** Identifies this process on /health, so a second start can recognise the first. */
export const PRODUCT = "claude-canvas";

/** Single source for the version: read it from the manifest, don't restate it. */
export const VERSION: string = (
  createRequire(import.meta.url)("../../package.json") as { version: string }
).version;

export const DEFAULT_PORT = 4571;
