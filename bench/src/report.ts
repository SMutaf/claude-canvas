import type { Comparison } from "./compare.js";
import type { Usage } from "./measure.js";
import type { Scenario } from "./scenarios.js";

export interface AccuracyRun {
  run: number;
  comparison?: Comparison;
  invalid?: string;
  usage: Usage;
}

export interface TokenRun {
  scenario: Scenario;
  run: number;
  usage: Usage;
  producedShape?: string;
  invalid?: string;
}

export interface Report {
  meta: {
    startedAt: string;
    model: string;
    effort?: string;
    runs: number;
    fixture: { ddl: string; answerKey: string; nodes: number; edges: number };
    note: string;
  };
  toolOverhead: {
    withTools: number;
    withoutTools: number;
    overhead: number;
    perTool: Record<string, number>;
  };
  accuracy: AccuracyRun[];
  tokens: TokenRun[];
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function mean(values: number[]): number {
  return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
}

export function markdown(report: Report): string {
  const lines: string[] = [];
  const { meta } = report;

  lines.push("# claude-canvas benchmark");
  lines.push("");
  lines.push(`Model \`${meta.model}\`${meta.effort ? `, effort \`${meta.effort}\`` : ""} · ${meta.runs} run(s) per case · ${meta.startedAt}`);
  lines.push("");
  lines.push(
    `Fixture: \`${meta.fixture.ddl}\` — ${meta.fixture.nodes} tables, ${meta.fixture.edges} foreign keys, scored against \`${meta.fixture.answerKey}\`.`,
  );
  lines.push("");
  lines.push(meta.note);
  lines.push("");

  // ---- Part 1
  lines.push("## 1. Accuracy");
  lines.push("");
  const scored = report.accuracy.filter((run) => run.comparison);
  if (scored.length === 0) {
    lines.push("No run produced a valid canvas.");
    for (const run of report.accuracy) lines.push(`- run ${run.run}: ${run.invalid}`);
  } else {
    lines.push("| Run | Tables P / R / F1 | Relationships P / R / F1 |");
    lines.push("| --- | --- | --- |");
    for (const run of scored) {
      const c = run.comparison!;
      lines.push(
        `| ${run.run} | ${pct(c.nodes.precision)} / ${pct(c.nodes.recall)} / ${pct(c.nodes.f1)} ` +
          `| ${pct(c.edges.precision)} / ${pct(c.edges.recall)} / ${pct(c.edges.f1)} |`,
      );
    }
    lines.push("");
    lines.push(
      `Mean table F1 **${pct(mean(scored.map((r) => r.comparison!.nodes.f1)))}**, ` +
        `mean relationship F1 **${pct(mean(scored.map((r) => r.comparison!.edges.f1)))}**.`,
    );
    lines.push("");

    const problems = scored.flatMap((run) =>
      (run.comparison?.edges.problems ?? []).map((p) => ({ run: run.run, ...p })),
    );
    const missingNodes = scored.flatMap((run) =>
      (run.comparison?.nodes.missing ?? []).map((label) => ({ run: run.run, label })),
    );
    const extraNodes = scored.flatMap((run) =>
      (run.comparison?.nodes.extra ?? []).map((label) => ({ run: run.run, label })),
    );

    if (problems.length === 0 && missingNodes.length === 0 && extraNodes.length === 0) {
      lines.push("No mismatches: every table and every relationship matched the answer key.");
    } else {
      lines.push("### What did not match");
      lines.push("");
      for (const item of missingNodes) lines.push(`- run ${item.run}: missing table \`${item.label}\``);
      for (const item of extraNodes) lines.push(`- run ${item.run}: invented table \`${item.label}\``);
      for (const p of problems) {
        const detail = [p.expected && `expected ${p.expected}`, p.produced && `got ${p.produced}`]
          .filter(Boolean)
          .join(", ");
        lines.push(`- run ${p.run}: ${p.kind} on \`${p.pair}\`${detail ? ` — ${detail}` : ""}`);
      }
    }
  }
  lines.push("");

  // ---- Part 2
  lines.push("## 2. Token cost of an edit");
  lines.push("");
  lines.push(
    "Each row is one full round trip: `get_canvas` returns the whole diagram, the model " +
      "writes the whole diagram back. Input includes the read payload.",
  );
  lines.push("");
  lines.push("| Scenario | Change | Result size | Input | Output | Total |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const row of report.tokens) {
    const total = row.usage.inputTokens + row.usage.outputTokens;
    lines.push(
      `| ${row.scenario.id}${report.meta.runs > 1 ? `.${row.run}` : ""} ${row.scenario.title} ` +
        `| ${row.scenario.changeSize} | ${row.scenario.resultSize} ` +
        `| ${row.usage.inputTokens} | ${row.usage.outputTokens} | ${total} |`,
    );
  }
  lines.push("");

  const byScenario = (id: string) => report.tokens.filter((row) => row.scenario.id === id);
  const totals = (id: string) =>
    mean(byScenario(id).map((row) => row.usage.inputTokens + row.usage.outputTokens));
  const outputs = (id: string) => mean(byScenario(id).map((row) => row.usage.outputTokens));

  if (byScenario("A").length > 0 && byScenario("B").length > 0) {
    const a = totals("A");
    const b = totals("B");
    lines.push("### A vs B — does the size of the change matter?");
    lines.push("");
    lines.push(
      `A (one table renamed) ${Math.round(a)} tokens, B (everything relabelled) ${Math.round(b)} tokens. ` +
        `Ratio **${(b / a).toFixed(2)}×**.`,
    );
    lines.push("");
    lines.push(
      b / a < 1.15
        ? "A sweeping change costs about the same as a one-word change. The cost is the diagram, " +
            "not the edit — every edit pays for the whole thing twice, once to read it and once to write it back."
        : "The sweeping change costs materially more than the one-word change, so the edit's size " +
            "does show up in the bill; see the output column for where.",
    );
    lines.push("");
  }

  if (byScenario("C").length > 0 && byScenario("A").length > 0) {
    lines.push("### C — what happens when the diagram grows");
    lines.push("");
    lines.push(
      `Adding three tables: ${Math.round(totals("C"))} tokens against A's ${Math.round(totals("A"))}, ` +
        `with output going ${Math.round(outputs("A"))} → ${Math.round(outputs("C"))}.`,
    );
    lines.push("");
  }

  // ---- Fixed overhead
  lines.push("## 3. Fixed per-session overhead");
  lines.push("");
  lines.push(
    `The two tool definitions cost **${report.toolOverhead.overhead} input tokens** on every ` +
      "request (sent once per turn, not once per session — they ride along with each call, " +
      "though prompt caching can absorb them).",
  );
  lines.push("");
  lines.push("| Tool | Tokens |");
  lines.push("| --- | --- |");
  for (const [name, tokens] of Object.entries(report.toolOverhead.perTool)) {
    lines.push(`| \`${name}\` | ${tokens} |`);
  }
  lines.push("");
  lines.push(
    "Subtract this from the per-edit numbers above to see what the diagram itself costs.",
  );
  lines.push("");

  return lines.join("\n");
}
