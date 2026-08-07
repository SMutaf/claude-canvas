import { canvasSchema, type CanvasSchema } from "../../src/shared/schema.js";
import { compare, type Comparison } from "./compare.js";

/**
 * The second measurement path: run the benchmark through a Claude Code session
 * instead of the API.
 *
 * It exists because the API path needs billing that not every user has. The
 * trade-off is real and worth stating plainly: a session cannot report its own
 * token usage — nothing exposes that to the model driving it — so this path
 * measures payload sizes, which it can measure exactly, and leaves a slot for the
 * token counts the user reads off `/cost` themselves.
 *
 * Sizes are reported in characters and bytes, never in estimated tokens. A local
 * tokeniser would be a different tokeniser than the one doing the billing, and a
 * confidently wrong number is worse than an honest proxy.
 */

export interface Size {
  chars: number;
  bytes: number;
}

export function size(text: string): Size {
  return { chars: text.length, bytes: Buffer.byteLength(text, "utf8") };
}

/** Token counts the user pasted in from `/cost`, if they did. */
export interface ReportedTokens {
  inputTokens?: number;
  outputTokens?: number;
  note?: string;
}

/**
 * What the same edit would have moved as a patch instead of a whole diagram.
 * Measured, not implemented: the bridge still sends whole diagrams.
 */
export interface DeltaMeasurement {
  ops: number;
  /** The patch Claude would send instead of the full diagram. */
  writeChars: number;
  /**
   * What Claude would have to be told before editing. Zero when Claude is acting
   * on a diagram it wrote itself and still has; the size of the user's own patch
   * when the user has been editing since.
   */
  readCharsClaudeInitiated: number;
  readCharsUserInitiated: number;
}

export interface ScenarioCapture {
  id: string;
  title: string;
  changeSize: "small" | "large";
  resultSize: "same" | "larger";
  request: string;
  /** The `get_canvas` result, exactly as it arrived in the session. */
  readPayload: string;
  /** The argument passed to `render_canvas`. */
  produced: CanvasSchema;
  delta?: DeltaMeasurement;
  tokens?: ReportedTokens;
}

export interface AccuracyCapture {
  /** The schema handed to `render_canvas` — the model's actual answer. */
  sent: CanvasSchema;
  /**
   * What `get_canvas` returned afterwards. Scoring this too shows whether the
   * canvas round trip loses anything the answer got right.
   */
  fromCanvas?: CanvasSchema;
}

export interface SessionReport {
  meta: {
    startedAt: string;
    path: "claude-code-session";
    model: string;
    caveat: string;
    fixture: { ddl: string; answerKey: string; nodes: number; edges: number };
  };
  accuracy: {
    sent: Comparison;
    fromCanvas?: Comparison;
    roundTripLoss?: string[];
  };
  scenarios: ScenarioCapture[];
  toolPayloadSizes: { getCanvasSchema: Size; renderCanvasSchema: Size; descriptions: Size };
}

export function parseCapture(raw: unknown): CanvasSchema {
  return canvasSchema.parse(raw);
}

/**
 * What the canvas round trip changed, if anything. Compares the answer against
 * itself after a trip through tldraw, so a difference here is the pipeline's, not
 * the model's.
 */
export function roundTripLoss(sent: CanvasSchema, fromCanvas: CanvasSchema): string[] {
  const notes: string[] = [];
  const sentEdges = new Set(sent.edges.map((e) => `${e.from}->${e.to}`));
  const backEdges = new Set(fromCanvas.edges.map((e) => `${e.from}->${e.to}`));

  for (const edge of sentEdges) {
    if (!backEdges.has(edge)) notes.push(`relationship ${edge} did not come back from the canvas`);
  }
  for (const edge of backEdges) {
    if (!sentEdges.has(edge)) notes.push(`canvas reported a relationship that was not sent: ${edge}`);
  }

  const sentNodes = new Set(sent.nodes.map((n) => n.label));
  for (const node of fromCanvas.nodes) {
    if (!sentNodes.has(node.label)) notes.push(`canvas reported an unexpected box: ${node.label}`);
  }
  for (const label of sentNodes) {
    if (!fromCanvas.nodes.some((n) => n.label === label)) {
      notes.push(`box ${label} did not come back from the canvas`);
    }
  }

  return notes;
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function scoreRow(label: string, comparison: Comparison): string[] {
  return [
    `| ${label} tables | ${pct(comparison.nodes.precision)} | ${pct(comparison.nodes.recall)} | ${pct(comparison.nodes.f1)} |`,
    `| ${label} relationships | ${pct(comparison.edges.precision)} | ${pct(comparison.edges.recall)} | ${pct(comparison.edges.f1)} |`,
  ];
}

export function sessionMarkdown(report: SessionReport): string {
  const lines: string[] = [];
  const { meta } = report;

  lines.push("# claude-canvas benchmark — Claude Code session path");
  lines.push("");
  lines.push(`Model \`${meta.model}\` · ${meta.startedAt}`);
  lines.push("");
  lines.push(`> ${meta.caveat}`);
  lines.push("");
  lines.push("**Two limits to read these numbers against.**");
  lines.push("");
  lines.push(
    "1. **Characters, not tokens.** A session cannot read its own usage counter, and a local " +
      "tokeniser would be the wrong one. Everything below is measured exactly, in characters; " +
      "nothing here is a token estimate.",
  );
  lines.push(
    "2. **One edit's round trip, not a session's total.** Each figure is a single read plus a " +
      "single write. It does not account for the diagram accumulating in the conversation and " +
      "being re-counted on every later turn, which is where the real bill comes from in a long " +
      "session. That is a separate question and a v2 one.",
  );
  lines.push("");
  lines.push(
    `Fixture: \`${meta.fixture.ddl}\` — ${meta.fixture.nodes} tables, ${meta.fixture.edges} foreign keys.`,
  );
  lines.push("");

  lines.push("## 1. Accuracy");
  lines.push("");
  lines.push("| | Precision | Recall | F1 |");
  lines.push("| --- | --- | --- | --- |");
  lines.push(...scoreRow("as sent", report.accuracy.sent));
  if (report.accuracy.fromCanvas) {
    lines.push(...scoreRow("after canvas round trip", report.accuracy.fromCanvas));
  }
  lines.push("");

  const problems = report.accuracy.sent.edges.problems;
  const missing = report.accuracy.sent.nodes.missing;
  const extra = report.accuracy.sent.nodes.extra;
  if (problems.length === 0 && missing.length === 0 && extra.length === 0) {
    lines.push("Every table and every relationship matched the answer key.");
  } else {
    lines.push("### What did not match");
    lines.push("");
    for (const label of missing) lines.push(`- missing table \`${label}\``);
    for (const label of extra) lines.push(`- invented table \`${label}\``);
    for (const p of problems) {
      const detail = [p.expected && `expected ${p.expected}`, p.produced && `got ${p.produced}`]
        .filter(Boolean)
        .join(", ");
      lines.push(`- ${p.kind} on \`${p.pair}\`${detail ? ` — ${detail}` : ""}`);
    }
  }
  lines.push("");

  if (report.accuracy.roundTripLoss && report.accuracy.roundTripLoss.length > 0) {
    lines.push("### Lost in the canvas round trip");
    lines.push("");
    lines.push("These differ between what was sent and what `get_canvas` returned, so they are the");
    lines.push("pipeline's doing rather than the model's:");
    lines.push("");
    for (const note of report.accuracy.roundTripLoss) lines.push(`- ${note}`);
    lines.push("");
  }

  lines.push("## 2. Cost of an edit");
  lines.push("");
  lines.push(
    "Each scenario is a real round trip run in the session: `get_canvas` returned the whole " +
      "diagram, then `render_canvas` wrote the whole diagram back.",
  );
  lines.push("");
  lines.push(
    "**Sizes, not tokens.** A session cannot read its own usage counter, and an estimate from " +
      "a local tokeniser would be the wrong tokeniser. The read payload and the written diagram " +
      "are measured exactly; token columns are filled only if they were pasted in from `/cost`.",
  );
  lines.push("");
  lines.push("| Scenario | Change | Result size | Read payload | Written diagram | Round trip | Tokens |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const scenario of report.scenarios) {
    const read = size(scenario.readPayload);
    const written = size(JSON.stringify(scenario.produced));
    const tokens = scenario.tokens
      ? `in ${scenario.tokens.inputTokens ?? "?"} / out ${scenario.tokens.outputTokens ?? "?"}`
      : "not reported";
    lines.push(
      `| ${scenario.id} ${scenario.title} | ${scenario.changeSize} | ${scenario.resultSize} ` +
        `| ${read.chars} chars | ${written.chars} chars | ${read.chars + written.chars} chars | ${tokens} |`,
    );
  }
  lines.push("");

  const find = (id: string) => report.scenarios.find((s) => s.id === id);
  const roundTrip = (id: string) => {
    const scenario = find(id);
    if (!scenario) return undefined;
    return size(scenario.readPayload).chars + size(JSON.stringify(scenario.produced)).chars;
  };

  const a = roundTrip("A");
  const b = roundTrip("B");
  const c = roundTrip("C");

  if (a !== undefined && b !== undefined) {
    lines.push("### A vs B — does the size of the change matter?");
    lines.push("");
    lines.push(
      `A (one table renamed) moves ${a} characters, B (everything relabelled) ${b}. ` +
        `Ratio **${(b / a).toFixed(2)}×**.`,
    );
    lines.push("");
    lines.push(
      b / a < 1.15
        ? "Renaming one table moves as much material as rewriting every label, because both " +
            "resend the whole diagram. What is paid for is the diagram's size, not the edit's."
        : "The sweeping change moves materially more than the one-word change.",
    );
    lines.push("");
  }

  if (a !== undefined && c !== undefined) {
    lines.push("### C — what happens when the diagram grows");
    lines.push("");
    lines.push(`Adding three tables moves ${c} characters against A's ${a} (${(c / a).toFixed(2)}×).`);
    lines.push("");
  }

  const withDelta = report.scenarios.filter((s) => s.delta);
  if (withDelta.length > 0) {
    lines.push("## 3. What a delta would have cost");
    lines.push("");
    lines.push(
      "Measured, not built. The bridge sends whole diagrams; this is the minimal patch a diff " +
        "of before and after produces, priced the same way, to find out whether a delta protocol " +
        "is worth designing.",
    );
    lines.push("");
    lines.push("| Scenario | Ops | FULL round trip | DELTA round trip | delta / full |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const scenario of withDelta) {
      const delta = scenario.delta!;
      const full =
        size(scenario.readPayload).chars + size(JSON.stringify(scenario.produced)).chars;
      const deltaTotal = delta.readCharsClaudeInitiated + delta.writeChars;
      lines.push(
        `| ${scenario.id} ${scenario.title} | ${delta.ops} | ${full} chars ` +
          `| ${deltaTotal} chars | **${((deltaTotal / full) * 100).toFixed(1)}%** |`,
      );
    }
    lines.push("");

    const ratio = (id: string) => {
      const scenario = withDelta.find((s) => s.id === id);
      if (!scenario?.delta) return undefined;
      const full = size(scenario.readPayload).chars + size(JSON.stringify(scenario.produced)).chars;
      return (scenario.delta.readCharsClaudeInitiated + scenario.delta.writeChars) / full;
    };

    const ra = ratio("A");
    const rb = ratio("B");
    const rc = ratio("C");
    if (ra !== undefined && rb !== undefined && rc !== undefined) {
      lines.push(
        `A local edit is where a delta pays: **${(ra * 100).toFixed(1)}%** of the full round trip ` +
          `for renaming one table. Spreading the edit across the diagram erodes that — ` +
          `**${(rb * 100).toFixed(1)}%** when every label changes, because the patch grows with the ` +
          `edit. Adding tables sits in between at **${(rc * 100).toFixed(1)}%**: new entities have ` +
          "to carry themselves, but the untouched ones do not.",
      );
      lines.push("");
      lines.push(
        "So the saving is real but conditional: it tracks how *local* the edit is, not how large " +
          "the diagram is. A delta protocol helps most in the case that is also the most common — " +
          "nudging one thing — and helps least when the whole diagram is being rewritten, where " +
          "sending it whole is barely worse.",
      );
      lines.push("");
    }

    lines.push(
      "The read side is priced twice because it depends on who edited. When Claude is changing a " +
        "diagram it wrote and still has in context, it needs to be told nothing: 0 characters. " +
        "When the user has been moving things since, Claude needs their patch — a one-box move " +
        `measures ${withDelta[0]?.delta?.readCharsUserInitiated ?? 0} characters, against ` +
        `${size(withDelta[0]?.readPayload ?? "").chars} for re-reading the whole diagram. The ` +
        "table above uses the Claude-initiated figure.",
    );
    lines.push("");
  }

  lines.push("## 4. Fixed overhead of the tool definitions");
  lines.push("");
  lines.push(
    `The two tool schemas are ${report.toolPayloadSizes.getCanvasSchema.chars} and ` +
      `${report.toolPayloadSizes.renderCanvasSchema.chars} characters, with ` +
      `${report.toolPayloadSizes.descriptions.chars} characters of description. These ride along ` +
      "with every request in the session.",
  );
  lines.push("");

  return lines.join("\n");
}
