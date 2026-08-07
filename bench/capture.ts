#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";

import { canvasSchema } from "../src/shared/schema.js";
import { openBridgeHarness } from "./src/bridge-harness.js";

/**
 * Writes the `get_canvas` payload for a given diagram, produced by the real
 * bridge.
 *
 * The session path needs the exact bytes a read costs, and transcribing them out
 * of a transcript by hand would be both tedious and untrustworthy. Running the
 * product's own code path gives the real lead text and the real JSON formatting.
 *
 * Usage: npm run bench:capture -- <schema.json> <out.txt>
 */
const [schemaPath, outPath] = process.argv.slice(2);

if (!schemaPath || !outPath) {
  console.error("Usage: npm run bench:capture -- <schema.json> <out.txt>");
  process.exit(1);
}

const schema = canvasSchema.parse(JSON.parse(readFileSync(schemaPath, "utf8")));
const harness = await openBridgeHarness(schema);
try {
  const payload = await harness.getCanvasPayload();
  writeFileSync(outPath, payload, "utf8");
  console.log(`wrote ${outPath} — ${payload.length} characters`);
  console.log(
    "note: baseVersion in this capture is the harness's fixed 1; a live session's value has " +
      "a few more digits, so the size is within a couple of characters of the real read.",
  );
} finally {
  await harness.close();
}
