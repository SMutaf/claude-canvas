#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { canvasSchema } from "../src/shared/schema.js";
import { openBridgeHarness } from "./src/bridge-harness.js";
import { compare } from "./src/compare.js";
import { diffCanvas, patchSize, userMovedOneBox } from "./src/delta.js";
import {
  parseCapture,
  roundTripLoss,
  sessionMarkdown,
  size,
  type ScenarioCapture,
  type SessionReport,
} from "./src/session.js";
import { SCENARIOS } from "./src/scenarios.js";

/**
 * Scores captures taken during a Claude Code session and writes the report.
 *
 * The session itself does the work — running the tools, producing the diagrams —
 * and drops the results in the capture directory. This script only measures, so it
 * is reproducible: run it again on the same captures and you get the same report.
 */
const DDL_PATH = "bench/fixtures/shop.sql";
const KEY_PATH = "bench/fixtures/shop.expected.json";
const CAPTURES = "bench/session/captures";
const RESULTS_DIR = "bench/results";

const answerKey = canvasSchema.parse(JSON.parse(readFileSync(KEY_PATH, "utf8")));
const model = process.env["BENCH_MODEL"] ?? "claude-opus-5 (via Claude Code)";

function readJson(name: string): unknown {
  const path = join(CAPTURES, name);
  if (!existsSync(path)) {
    console.error(`Missing capture: ${path}`);
    console.error("The session writes these; see bench/session/README.md.");
    process.exit(1);
  }
  return JSON.parse(readFileSync(path, "utf8"));
}

function readTextIfPresent(name: string): string | undefined {
  const path = join(CAPTURES, name);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

const sent = parseCapture(readJson("accuracy.sent.json"));
const fromCanvasRaw = existsSync(join(CAPTURES, "accuracy.from-canvas.json"))
  ? parseCapture(readJson("accuracy.from-canvas.json"))
  : undefined;

const scenarios: ScenarioCapture[] = [];
for (const scenario of SCENARIOS) {
  const producedPath = `${scenario.id}.produced.json`;
  const readPath = `${scenario.id}.read.txt`;
  if (!existsSync(join(CAPTURES, producedPath))) continue;

  const readPayload = readTextIfPresent(readPath);
  if (readPayload === undefined) {
    console.error(`Missing ${readPath} for scenario ${scenario.id}`);
    process.exit(1);
  }

  const tokensPath = join(CAPTURES, `${scenario.id}.tokens.json`);
  scenarios.push({
    id: scenario.id,
    title: scenario.title,
    changeSize: scenario.changeSize,
    resultSize: scenario.resultSize,
    request: scenario.request,
    readPayload,
    produced: parseCapture(readJson(producedPath)),
    ...(existsSync(tokensPath)
      ? { tokens: JSON.parse(readFileSync(tokensPath, "utf8")) as ScenarioCapture["tokens"] }
      : {}),
  });
}

// The delta each scenario would have sent, diffed mechanically against the state
// the canvas was in before the edit. Nothing is sent this way; it is priced only.
for (const scenario of scenarios) {
  const patch = diffCanvas(sent, scenario.produced);
  const measured = patchSize(patch);
  scenario.delta = {
    ops: measured.ops,
    writeChars: measured.chars,
    readCharsClaudeInitiated: 0,
    readCharsUserInitiated: patchSize(userMovedOneBox(sent)).chars,
  };
}

// Tool sizes come from the live bridge, same as the API path, so the two reports
// are talking about the same tool definitions.
const harness = await openBridgeHarness(answerKey);
const getCanvas = harness.tools.find((t) => t.name === "get_canvas");
const renderCanvas = harness.tools.find((t) => t.name === "render_canvas");
await harness.close();

const report: SessionReport = {
  meta: {
    startedAt: new Date().toISOString(),
    path: "claude-code-session",
    model,
    caveat:
      "Measured inside a Claude Code session, so anything token-related also carries that " +
      "session's own overhead — its system prompt, its other tools, its history. These numbers " +
      "are an upper bound on what the bridge costs, not the bridge's cost in isolation. The API " +
      "path (npm run bench) isolates it, and needs billing this path does not.",
    fixture: {
      ddl: DDL_PATH,
      answerKey: KEY_PATH,
      nodes: answerKey.nodes.length,
      edges: answerKey.edges.length,
    },
  },
  accuracy: {
    sent: compare(answerKey, sent),
    ...(fromCanvasRaw
      ? {
          fromCanvas: compare(answerKey, fromCanvasRaw),
          roundTripLoss: roundTripLoss(sent, fromCanvasRaw),
        }
      : {}),
  },
  scenarios,
  toolPayloadSizes: {
    getCanvasSchema: size(JSON.stringify(getCanvas?.input_schema ?? {})),
    renderCanvasSchema: size(JSON.stringify(renderCanvas?.input_schema ?? {})),
    descriptions: size(`${getCanvas?.description ?? ""}${renderCanvas?.description ?? ""}`),
  },
};

mkdirSync(RESULTS_DIR, { recursive: true });
const stamp = report.meta.startedAt.replace(/[:.]/g, "-");
writeFileSync(join(RESULTS_DIR, `session-${stamp}.json`), `${JSON.stringify(report, null, 2)}\n`);
writeFileSync(join(RESULTS_DIR, "session-latest.md"), sessionMarkdown(report));

console.log(sessionMarkdown(report));
console.log(`\nwrote bench/results/session-${stamp}.json`);
console.log("wrote bench/results/session-latest.md");
