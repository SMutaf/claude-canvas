import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { canvasSchema, type CanvasSchema } from "../../src/shared/schema.js";
import { cardinality, compare } from "./compare.js";

/**
 * The scoring is the part of this benchmark that must be trustworthy: if the diff
 * is wrong, every number it produces is wrong. These tests run against the real
 * answer key, without touching the API.
 */
const ANSWER_KEY = canvasSchema.parse(
  JSON.parse(readFileSync("bench/fixtures/shop.expected.json", "utf8")),
);

function withoutNode(schema: CanvasSchema, label: string): CanvasSchema {
  const node = schema.nodes.find((n) => n.label === label);
  assert.ok(node, `fixture should contain ${label}`);
  return {
    ...schema,
    nodes: schema.nodes.filter((n) => n.id !== node.id),
    edges: schema.edges.filter((e) => e.from !== node.id && e.to !== node.id),
  };
}

function mapEdge(schema: CanvasSchema, id: string, change: Partial<CanvasSchema["edges"][number]>) {
  return {
    ...schema,
    edges: schema.edges.map((edge) => (edge.id === id ? { ...edge, ...change } : edge)),
  };
}

describe("cardinality wording", () => {
  it("folds the ways people write one-to-many", () => {
    for (const label of ["bire-çok", "bire-cok", "1:N", "1:n", "one-to-many", "1 : N"]) {
      assert.equal(cardinality(label), "1:N", label);
    }
  });

  it("keeps one-to-one distinct from one-to-many", () => {
    assert.equal(cardinality("bire-bir"), "1:1");
    assert.equal(cardinality("1:1"), "1:1");
    assert.notEqual(cardinality("1:1"), cardinality("1:N"));
  });

  it("recognises many-to-many, and admits when it cannot tell", () => {
    assert.equal(cardinality("çoka-çok"), "N:M");
    assert.equal(cardinality("belongs to"), "unknown");
    assert.equal(cardinality(undefined), "unknown");
  });
});

describe("a perfect answer", () => {
  it("scores 1.0 on both nodes and edges", () => {
    const result = compare(ANSWER_KEY, ANSWER_KEY);

    assert.equal(result.nodes.f1, 1);
    assert.equal(result.edges.f1, 1);
    assert.deepEqual(result.edges.problems, []);
  });

  it("ignores layout entirely", () => {
    const moved: CanvasSchema = {
      ...ANSWER_KEY,
      nodes: ANSWER_KEY.nodes.map((n) => ({ ...n, x: n.x + 5000, y: -n.y })),
    };

    assert.equal(compare(ANSWER_KEY, moved).nodes.f1, 1);
    assert.equal(compare(ANSWER_KEY, moved).edges.f1, 1);
  });

  it("ignores the ids chosen, scoring the table names instead", () => {
    const renamedIds: CanvasSchema = {
      ...ANSWER_KEY,
      nodes: ANSWER_KEY.nodes.map((n) => ({ ...n, id: `t_${n.id}` })),
      edges: ANSWER_KEY.edges.map((e) => ({ ...e, from: `t_${e.from}`, to: `t_${e.to}` })),
    };

    assert.equal(compare(ANSWER_KEY, renamedIds).edges.f1, 1);
  });
});

describe("the failures this benchmark exists to catch", () => {
  it("counts a dropped junction table against both nodes and edges", () => {
    const result = compare(ANSWER_KEY, withoutNode(ANSWER_KEY, "order_items"));

    assert.deepEqual(result.nodes.missing, ["order_items"]);
    assert.equal(result.nodes.recall, 7 / 8);
    // order_items carried two relationships with it.
    assert.equal(result.edges.matched, 8);
    assert.equal(result.edges.recall, 0.8);
    assert.equal(result.edges.problems.filter((p) => p.kind === "missing").length, 2);
  });

  it("catches a one-to-one reported as one-to-many", () => {
    const wrong = mapEdge(ANSWER_KEY, "orders_payments", { label: "bire-çok" });
    const result = compare(ANSWER_KEY, wrong);

    assert.equal(result.nodes.f1, 1, "the tables are still right");
    assert.equal(result.edges.matched, 9);
    const problem = result.edges.problems.find((p) => p.kind === "cardinality");
    assert.equal(problem?.expected, "1:1");
    assert.match(problem?.produced ?? "", /^1:N/);
  });

  it("reports a flipped relationship separately from a missing one", () => {
    const flipped = mapEdge(ANSWER_KEY, "customers_orders", {
      from: "orders",
      to: "customers",
    });
    const result = compare(ANSWER_KEY, flipped);

    const kinds = result.edges.problems.map((p) => p.kind);
    assert.deepEqual(kinds, ["orientation"]);
    assert.equal(result.edges.matched, 9, "the relationship was found, just backwards");
  });

  it("reports an ERD relationship drawn as a flow arrow", () => {
    const arrow = mapEdge(ANSWER_KEY, "categories_products", { directed: true });
    const result = compare(ANSWER_KEY, arrow);

    assert.deepEqual(
      result.edges.problems.map((p) => p.kind),
      ["drawn-as-arrow"],
    );
  });

  it("penalises invented relationships through precision", () => {
    const invented: CanvasSchema = {
      ...ANSWER_KEY,
      edges: [
        ...ANSWER_KEY.edges,
        { id: "made_up", from: "payments", to: "products", label: "bire-çok", directed: false },
      ],
    };
    const result = compare(ANSWER_KEY, invented);

    assert.equal(result.edges.recall, 1, "nothing real was lost");
    assert.equal(result.edges.precision, 10 / 11);
    assert.deepEqual(
      result.edges.problems.map((p) => p.kind),
      ["extra"],
    );
  });

  it("keeps the self-referential relationship scorable", () => {
    const dropped: CanvasSchema = {
      ...ANSWER_KEY,
      edges: ANSWER_KEY.edges.filter((e) => e.id !== "categories_categories"),
    };
    const result = compare(ANSWER_KEY, dropped);

    assert.equal(result.edges.matched, 9);
    const problem = result.edges.problems.find((p) => p.kind === "missing");
    assert.equal(problem?.pair, "categories ~ categories");
  });

  it("scores an empty answer as zero rather than throwing", () => {
    const result = compare(ANSWER_KEY, { version: 1, nodes: [], edges: [], notes: [] });

    assert.equal(result.nodes.f1, 0);
    assert.equal(result.edges.f1, 0);
    assert.equal(result.nodes.missing.length, 8);
  });
});
