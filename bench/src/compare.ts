import type { CanvasEdge, CanvasSchema } from "../../src/shared/schema.js";

/**
 * Structural comparison of a produced diagram against the answer key.
 *
 * Nothing about layout is scored. Two diagrams are the same answer if they name
 * the same tables and describe the same relationships, wherever the boxes sit.
 */

export interface Score {
  expected: number;
  produced: number;
  matched: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface EdgeProblem {
  pair: string;
  kind: "missing" | "extra" | "cardinality" | "orientation" | "drawn-as-arrow";
  expected?: string;
  produced?: string;
}

export interface Comparison {
  nodes: Score & { missing: string[]; extra: string[] };
  edges: Score & { problems: EdgeProblem[] };
}

/** Table names are compared case-insensitively; nothing else is normalised. */
function nodeKey(label: string): string {
  return label.trim().toLowerCase();
}

/**
 * Cardinality is written by humans in several ways and they all mean the same
 * relationship, so the wording is folded down before comparing. Getting
 * one-to-many right is the claim being scored, not spelling it "bire-çok".
 */
export function cardinality(label: string | undefined): "1:N" | "1:1" | "N:M" | "unknown" {
  const text = (label ?? "").toLowerCase().replace(/\s+/g, "");
  if (/(^|[^0-9])1:1|bire-?bir|one-?to-?one/.test(text)) return "1:1";
  if (/1:n|1:m|bire-?çok|bire-?cok|one-?to-?many/.test(text)) return "1:N";
  if (/n:m|n:n|m:n|çoka-?çok|coka-?cok|many-?to-?many/.test(text)) return "N:M";
  return "unknown";
}

/** An edge is identified by the pair of tables it joins, in either order. */
function pairKey(edge: CanvasEdge, labelOf: Map<string, string>): string {
  const from = labelOf.get(edge.from) ?? edge.from;
  const to = labelOf.get(edge.to) ?? edge.to;
  return [nodeKey(from), nodeKey(to)].sort().join(" ~ ");
}

function orientedKey(edge: CanvasEdge, labelOf: Map<string, string>): string {
  const from = labelOf.get(edge.from) ?? edge.from;
  const to = labelOf.get(edge.to) ?? edge.to;
  return `${nodeKey(from)} -> ${nodeKey(to)}`;
}

function score(expected: number, produced: number, matched: number): Score {
  const precision = produced === 0 ? 0 : matched / produced;
  const recall = expected === 0 ? 0 : matched / expected;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { expected, produced, matched, precision, recall, f1 };
}

export function compare(expected: CanvasSchema, produced: CanvasSchema): Comparison {
  const expectedLabels = new Map(expected.nodes.map((n) => [n.id, n.label]));
  const producedLabels = new Map(produced.nodes.map((n) => [n.id, n.label]));

  const expectedNodes = new Set(expected.nodes.map((n) => nodeKey(n.label)));
  const producedNodes = new Set(produced.nodes.map((n) => nodeKey(n.label)));

  const missingNodes = [...expectedNodes].filter((n) => !producedNodes.has(n));
  const extraNodes = [...producedNodes].filter((n) => !expectedNodes.has(n));
  const matchedNodes = expectedNodes.size - missingNodes.length;

  // Edges are grouped by pair because two tables can legitimately be joined once
  // per relationship, and a produced diagram may list them in either direction.
  const expectedByPair = new Map<string, CanvasEdge[]>();
  for (const edge of expected.edges) {
    const key = pairKey(edge, expectedLabels);
    expectedByPair.set(key, [...(expectedByPair.get(key) ?? []), edge]);
  }
  const producedByPair = new Map<string, CanvasEdge[]>();
  for (const edge of produced.edges) {
    const key = pairKey(edge, producedLabels);
    producedByPair.set(key, [...(producedByPair.get(key) ?? []), edge]);
  }

  const problems: EdgeProblem[] = [];
  let matchedEdges = 0;

  for (const [pair, expectedEdges] of expectedByPair) {
    const producedEdges = producedByPair.get(pair) ?? [];

    for (let i = 0; i < expectedEdges.length; i += 1) {
      const want = expectedEdges[i];
      const got = producedEdges[i];
      if (!want) continue;

      if (!got) {
        problems.push({ pair, kind: "missing", expected: cardinality(want.label) });
        continue;
      }

      // The relationship exists. Whether it is described correctly is scored
      // separately from whether it was found at all.
      let correct = true;

      if (cardinality(got.label) !== cardinality(want.label)) {
        problems.push({
          pair,
          kind: "cardinality",
          expected: cardinality(want.label),
          produced: `${cardinality(got.label)} (${got.label ?? "no label"})`,
        });
        correct = false;
      }

      if (orientedKey(got, producedLabels) !== orientedKey(want, expectedLabels)) {
        problems.push({
          pair,
          kind: "orientation",
          expected: orientedKey(want, expectedLabels),
          produced: orientedKey(got, producedLabels),
        });
        correct = false;
      }

      // An ERD relationship is a plain line; an arrow claims flow instead.
      if (got.directed !== want.directed) {
        problems.push({
          pair,
          kind: "drawn-as-arrow",
          expected: `directed: ${want.directed}`,
          produced: `directed: ${got.directed}`,
        });
        correct = false;
      }

      if (correct) matchedEdges += 1;
    }
  }

  for (const [pair, producedEdges] of producedByPair) {
    const surplus = producedEdges.length - (expectedByPair.get(pair)?.length ?? 0);
    for (let i = 0; i < surplus; i += 1) problems.push({ pair, kind: "extra" });
  }

  return {
    nodes: {
      ...score(expectedNodes.size, producedNodes.size, matchedNodes),
      missing: missingNodes,
      extra: extraNodes,
    },
    edges: {
      ...score(expected.edges.length, produced.edges.length, matchedEdges),
      problems,
    },
  };
}
