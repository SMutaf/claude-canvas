import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canvasIntegrityIssues,
  canvasRevision,
  canvasSchema,
  CANVAS_VERSION,
  emptyCanvas,
  type CanvasSchema,
} from "./schema.js";

describe("canonical schema", () => {
  it("accepts a node with no hint, because an empty hint is a legitimate value", () => {
    const parsed = canvasSchema.parse({
      nodes: [{ id: "n1", label: "Users", x: 0, y: 0 }],
    });

    assert.deepEqual(parsed.nodes[0]?.hint, { paths: [], note: "" });
  });

  it("defaults version and the three collections so Claude can send only what it has", () => {
    assert.deepEqual(canvasSchema.parse({}), emptyCanvas());
    assert.equal(emptyCanvas().version, CANVAS_VERSION);
  });

  it("requires directed on an edge, so arrow vs relationship is stated and not guessed", () => {
    const result = canvasSchema.safeParse({
      nodes: [
        { id: "a", label: "A", x: 0, y: 0 },
        { id: "b", label: "B", x: 1, y: 1 },
      ],
      edges: [{ id: "e", from: "a", to: "b" }],
    });

    assert.equal(result.success, false);
    assert.match(JSON.stringify(result.error?.issues), /directed/);
  });

  it("keeps cardinality in the edge label rather than a field of its own", () => {
    const parsed = canvasSchema.parse({
      nodes: [
        { id: "a", label: "A", x: 0, y: 0 },
        { id: "b", label: "B", x: 0, y: 0 },
      ],
      edges: [{ id: "e", from: "a", to: "b", label: "bire-çok", directed: false }],
    });

    assert.equal(parsed.edges[0]?.label, "bire-çok");
    assert.equal(parsed.edges[0]?.directed, false);
  });

  it("rejects an empty id", () => {
    assert.equal(
      canvasSchema.safeParse({ nodes: [{ id: "", label: "A", x: 0, y: 0 }] }).success,
      false,
    );
  });

  it("drops unknown fields instead of failing, so a v2 payload degrades to v1", () => {
    const parsed = canvasSchema.parse({
      nodes: [{ id: "n1", label: "Users", x: 0, y: 0, type: "database", fields: ["id"] }],
    });

    assert.deepEqual(Object.keys(parsed.nodes[0] ?? {}).sort(), [
      "hint",
      "id",
      "label",
      "x",
      "y",
    ]);
  });
});

describe("childCanvasId, added for drill-down", () => {
  it("leaves a v1 payload that predates it perfectly valid", () => {
    const v1 = {
      version: 1,
      nodes: [{ id: "core", label: "core", hint: { paths: [], note: "" }, x: 0, y: 0 }],
      edges: [{ id: "e", from: "core", to: "core", label: "bire-çok", directed: false }],
      notes: [{ id: "n", text: "hmm", x: 0, y: 0 }],
    };

    const parsed = canvasSchema.parse(v1);
    assert.equal(parsed.nodes[0]?.childCanvasId, undefined, "no inside is the normal case");
    assert.deepEqual(canvasIntegrityIssues(parsed), []);
  });

  it("accepts a box that has an inside", () => {
    const parsed = canvasSchema.parse({
      nodes: [{ id: "core", label: "core", x: 0, y: 0, childCanvasId: "cnv_abc123" }],
    });

    assert.equal(parsed.nodes[0]?.childCanvasId, "cnv_abc123");
  });

  it("rejects an empty childCanvasId, which would mean neither yes nor no", () => {
    assert.equal(
      canvasSchema.safeParse({
        nodes: [{ id: "core", label: "core", x: 0, y: 0, childCanvasId: "" }],
      }).success,
      false,
    );
  });

  it("counts as part of the canvas, so giving a box an inside moves its revision", () => {
    const without = canvasSchema.parse({ nodes: [{ id: "core", label: "core", x: 0, y: 0 }] });
    const with_ = canvasSchema.parse({
      nodes: [{ id: "core", label: "core", x: 0, y: 0, childCanvasId: "cnv_abc123" }],
    });

    assert.notEqual(canvasRevision(without), canvasRevision(with_));
  });
});

describe("canvasRevision", () => {
  const base: CanvasSchema = {
    version: CANVAS_VERSION,
    nodes: [
      { id: "a", label: "A", hint: { paths: [], note: "" }, x: 0, y: 0 },
      { id: "b", label: "B", hint: { paths: [], note: "" }, x: 10, y: 10 },
    ],
    edges: [{ id: "e", from: "a", to: "b", label: "bire-çok", directed: false }],
    notes: [{ id: "n", text: "hmm", target: "a", x: 5, y: 5 }],
  };

  it("is the same for the same diagram", () => {
    assert.equal(canvasRevision(base), canvasRevision(structuredClone(base)));
  });

  it("does not treat a reordering as a change", () => {
    const reordered: CanvasSchema = {
      ...base,
      nodes: [...base.nodes].reverse(),
    };

    assert.equal(canvasRevision(reordered), canvasRevision(base));
  });

  it("changes when anything the user would notice changes", () => {
    const cases: Record<string, CanvasSchema> = {
      "a moved box": { ...base, nodes: base.nodes.map((n) => ({ ...n, x: n.x + 1 })) },
      "a renamed box": {
        ...base,
        nodes: base.nodes.map((n) => (n.id === "a" ? { ...n, label: "A2" } : n)),
      },
      "a recoloured box": {
        ...base,
        nodes: base.nodes.map((n) => (n.id === "a" ? { ...n, color: "blue" as const } : n)),
      },
      "an edited hint": {
        ...base,
        nodes: base.nodes.map((n) =>
          n.id === "a" ? { ...n, hint: { paths: ["src/a"], note: "" } } : n,
        ),
      },
      "a relabelled edge": {
        ...base,
        edges: base.edges.map((e) => ({ ...e, label: "1:N" })),
      },
      "an edge turned into an arrow": {
        ...base,
        edges: base.edges.map((e) => ({ ...e, directed: true })),
      },
      "a deleted note": { ...base, notes: [] },
      "a retargeted note": {
        ...base,
        notes: base.notes.map((n) => ({ ...n, target: "b" })),
      },
    };

    for (const [what, changed] of Object.entries(cases)) {
      assert.notEqual(canvasRevision(changed), canvasRevision(base), what);
    }
  });

  it("is a plain non-negative integer, so it survives JSON and the tool schema", () => {
    const revision = canvasRevision(base);

    assert.ok(Number.isInteger(revision));
    assert.ok(revision >= 0);
    assert.equal(JSON.parse(JSON.stringify({ revision })).revision, revision);
  });
});

describe("integrity", () => {
  const twoNodes: CanvasSchema = {
    version: CANVAS_VERSION,
    nodes: [
      { id: "a", label: "A", hint: { paths: [], note: "" }, x: 0, y: 0 },
      { id: "b", label: "B", hint: { paths: [], note: "" }, x: 0, y: 0 },
    ],
    edges: [],
    notes: [],
  };

  it("passes a well-formed canvas", () => {
    assert.deepEqual(canvasIntegrityIssues(twoNodes), []);
  });

  it("reports an edge pointing at a node that does not exist", () => {
    const issues = canvasIntegrityIssues({
      ...twoNodes,
      edges: [{ id: "e", from: "a", to: "ghost", directed: true }],
    });

    assert.equal(issues.length, 1);
    assert.match(issues[0] ?? "", /"e".*ghost/);
  });

  it("reports duplicate ids across every kind of thing", () => {
    const issues = canvasIntegrityIssues({
      ...twoNodes,
      notes: [{ id: "a", text: "clash", x: 0, y: 0 }],
    });

    assert.equal(issues.length, 1);
    assert.match(issues[0] ?? "", /Duplicate id "a"/);
  });

  it("reports a note aimed at nothing, and accepts one aimed at an edge", () => {
    const withEdge: CanvasSchema = {
      ...twoNodes,
      edges: [{ id: "e", from: "a", to: "b", directed: false }],
    };

    assert.deepEqual(
      canvasIntegrityIssues({
        ...withEdge,
        notes: [{ id: "n", text: "about the link", target: "e", x: 0, y: 0 }],
      }),
      [],
    );
    assert.equal(
      canvasIntegrityIssues({
        ...withEdge,
        notes: [{ id: "n", text: "about nothing", target: "nope", x: 0, y: 0 }],
      }).length,
      1,
    );
  });

  it("accepts a free-floating note with no target", () => {
    assert.deepEqual(
      canvasIntegrityIssues({
        ...twoNodes,
        notes: [{ id: "n", text: "just a thought", x: 0, y: 0 }],
      }),
      [],
    );
  });

  it("collects every problem at once instead of stopping at the first", () => {
    const issues = canvasIntegrityIssues({
      version: CANVAS_VERSION,
      nodes: [
        { id: "a", label: "A", hint: { paths: [], note: "" }, x: 0, y: 0 },
        { id: "a", label: "A again", hint: { paths: [], note: "" }, x: 0, y: 0 },
      ],
      edges: [{ id: "e", from: "ghost", to: "other-ghost", directed: true }],
      notes: [{ id: "n", text: "x", target: "nope", x: 0, y: 0 }],
    });

    assert.equal(issues.length, 4);
  });
});
