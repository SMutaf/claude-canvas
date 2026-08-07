#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { canvasSchema } from "../src/shared/schema.js";
import { compare } from "./src/compare.js";
import { openBridgeHarness } from "./src/bridge-harness.js";
import {
  createClient,
  editConversation,
  isMissingCredentials,
  measureRender,
  measureToolOverhead,
  MissingCredentials,
  type MeasureOptions,
} from "./src/measure.js";
import { markdown, type AccuracyRun, type Report, type TokenRun } from "./src/report.js";
import { accuracyPrompt, OPENING_TURN, SCENARIOS, shape } from "./src/scenarios.js";

const DDL_PATH = "bench/fixtures/shop.sql";
const KEY_PATH = "bench/fixtures/shop.expected.json";
const RESULTS_DIR = "bench/results";

interface Options extends MeasureOptions {
  runs: number;
  only: "all" | "accuracy" | "tokens" | "overhead";
}

function parseArgs(argv: string[]): Options {
  const options: Options = {
    model: process.env["BENCH_MODEL"] ?? "claude-opus-5",
    maxTokens: 16000,
    runs: 1,
    only: "all",
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--model") options.model = next(argv, (i += 1));
    else if (arg === "--runs") options.runs = Number(next(argv, (i += 1)));
    else if (arg === "--effort") options.effort = next(argv, (i += 1)) as Options["effort"];
    else if (arg === "--only") options.only = next(argv, (i += 1)) as Options["only"];
    else if (arg === "-h" || arg === "--help") {
      console.log(
        [
          "Usage: npm run bench -- [options]",
          "",
          "  --model <id>    Model to measure (default claude-opus-5, or $BENCH_MODEL)",
          "  --runs <n>      Repeat each case n times (default 1)",
          "  --effort <l>    low | medium | high | xhigh | max",
          "  --only <part>   all | accuracy | tokens | overhead",
          "",
          "Needs credentials: ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, or `ant auth login`.",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(1);
    }
  }

  if (!Number.isInteger(options.runs) || options.runs < 1) {
    console.error("--runs must be a positive integer");
    process.exit(1);
  }
  return options;
}

function next(argv: string[], index: number): string {
  const value = argv[index];
  if (value === undefined) {
    console.error("Missing value for the last option");
    process.exit(1);
  }
  return value;
}

const options = parseArgs(process.argv.slice(2));
const ddl = readFileSync(DDL_PATH, "utf8");
const answerKey = canvasSchema.parse(JSON.parse(readFileSync(KEY_PATH, "utf8")));

const client = createClient();
const harness = await openBridgeHarness(answerKey);

try {
  const report: Report = {
    meta: {
      startedAt: new Date().toISOString(),
      model: options.model,
      ...(options.effort ? { effort: options.effort } : {}),
      runs: options.runs,
      fixture: {
        ddl: DDL_PATH,
        answerKey: KEY_PATH,
        nodes: answerKey.nodes.length,
        edges: answerKey.edges.length,
      },
      note:
        "Measured against the Anthropic API directly, using the tool definitions the bridge " +
        "actually serves. Real cost in Claude Code is this plus that harness's own overhead. " +
        "`render_canvas` is forced so every run yields a scorable diagram.",
    },
    toolOverhead: { withTools: 0, withoutTools: 0, overhead: 0, perTool: {} },
    accuracy: [],
    tokens: [],
  };

  console.log(`tools from the live bridge: ${harness.tools.map((t) => t.name).join(", ")}`);

  if (options.only === "all" || options.only === "overhead") {
    report.toolOverhead = await measureToolOverhead(client, harness.tools, options.model);
    console.log(`tool schema overhead: ${report.toolOverhead.overhead} input tokens`);
  }

  if (options.only === "all" || options.only === "accuracy") {
    for (let run = 1; run <= options.runs; run += 1) {
      process.stdout.write(`accuracy run ${run}/${options.runs}… `);
      const result = await measureRender(
        client,
        harness.tools,
        [{ role: "user", content: accuracyPrompt(ddl) }],
        options,
      );

      const entry: AccuracyRun = { run, usage: result.usage };
      if (result.schema) {
        entry.comparison = compare(answerKey, result.schema);
        console.log(
          `tables F1 ${(entry.comparison.nodes.f1 * 100).toFixed(0)}%, ` +
            `relationships F1 ${(entry.comparison.edges.f1 * 100).toFixed(0)}%`,
        );
      } else {
        entry.invalid = result.invalid;
        console.log(`unscorable: ${result.invalid}`);
      }
      report.accuracy.push(entry);
    }
  }

  if (options.only === "all" || options.only === "tokens") {
    const payload = await harness.getCanvasPayload();
    console.log(`get_canvas payload: ${payload.length} characters`);

    for (const scenario of SCENARIOS) {
      for (let run = 1; run <= options.runs; run += 1) {
        process.stdout.write(`scenario ${scenario.id} run ${run}/${options.runs}… `);
        const result = await measureRender(
          client,
          harness.tools,
          editConversation(OPENING_TURN, payload, scenario.request),
          options,
        );

        const entry: TokenRun = { scenario, run, usage: result.usage };
        if (result.schema) entry.producedShape = shape(result.schema);
        else entry.invalid = result.invalid;
        report.tokens.push(entry);

        console.log(
          `in ${result.usage.inputTokens}, out ${result.usage.outputTokens}` +
            (result.invalid ? ` (${result.invalid})` : ""),
        );
      }
    }
  }

  mkdirSync(RESULTS_DIR, { recursive: true });
  const stamp = report.meta.startedAt.replace(/[:.]/g, "-");
  const jsonPath = join(RESULTS_DIR, `${stamp}.json`);
  const summaryPath = join(RESULTS_DIR, "latest.md");
  writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  writeFileSync(summaryPath, markdown(report), "utf8");

  console.log(`\nwrote ${jsonPath}`);
  console.log(`wrote ${summaryPath}`);
} catch (error) {
  if (isMissingCredentials(error)) {
    console.error(`\n${new MissingCredentials().message}`);
    await harness.close();
    process.exit(2);
  }
  throw error;
} finally {
  await harness.close();
}
