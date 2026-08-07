import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { canvasSchema, type CanvasSchema } from "../../src/shared/schema.js";
import { diffCanvas, patchSize, userMovedOneBox } from "./delta.js";

/**
 * The delta figures in the report are only worth reading if the diff really is
 * minimal, so that is what these tests check: one change, one operation, carrying
 * nothing it does not need.
 */
const BASE = canvasSchema.parse(
  JSON.parse(readFileSync("bench/session/captures/accuracy.sent.json", "utf8")),
);

function load(name: string): CanvasSchema {
  return canvasSchema.parse(
    JSON.parse(readFileSync(`bench/session/captures/${name}`, "utf8")),
  );
}

describe("a diff of nothing", () => {
  it("is empty", () => {
    assert.deepEqual(diffCanvas(BASE, BASE), []);
    assert.deepEqual(diffCanvas(BASE, structuredClone(BASE)), []);
  });

  it("ignores reordering, which is not a change", () => {
    const reordered: CanvasSchema = { ...BASE, nodes: [...BASE.nodes].reverse() };

    assert.deepEqual(diffCanvas(BASE, reordered), []);
  });
});

describe("one change, one operation", () => {
  it("renames a table with an id and a label, and nothing else", () => {
    const patch = diffCanvas(BASE, load("A.produced.json"));

    assert.deepEqual(patch, [{ op: "node.label", id: "reviews", label: "product_reviews" }]);
    assert.ok(patchSize(patch).chars < 80, "a rename should be tiny");
  });

  it("moves a box with a position and no label", () => {
    const patch = userMovedOneBox(BASE);

    assert.equal(patch.length, 1);
    assert.equal(patch[0]?.op, "node.move");
    assert.ok(!JSON.stringify(patch).includes("label"));
  });

  it("removes an entity by id alone", () => {
    const withoutPayments: CanvasSchema = {
      ...BASE,
      nodes: BASE.nodes.filter((n) => n.id !== "payments"),
      edges: BASE.edges.filter((e) => e.id !== "orders_payments"),
    };
    const patch = diffCanvas(BASE, withoutPayments);

    assert.deepEqual(patch.map((p) => p.op).sort(), ["edge.remove", "node.remove"]);
    assert.ok(!JSON.stringify(patch).includes("payments\",\"label"));
  });

  it("carries a whole entity only when it is new", () => {
    const patch = diffCanvas(BASE, load("C.produced.json"));

    assert.equal(patch.filter((p) => p.op === "node.add").length, 3);
    assert.equal(patch.filter((p) => p.op === "edge.add").length, 3);
    assert.equal(patch.length, 6, "nothing that already existed should appear");
  });

  it("reports a relabelled relationship without repeating its endpoints", () => {
    const relabelled: CanvasSchema = {
      ...BASE,
      edges: BASE.edges.map((e) => (e.id === "customers_orders" ? { ...e, label: "1:N" } : e)),
    };
    const patch = diffCanvas(BASE, relabelled);

    assert.deepEqual(patch, [{ op: "edge.label", id: "customers_orders", label: "1:N" }]);
  });

  it("separates a colour change from a rename", () => {
    const recoloured: CanvasSchema = {
      ...BASE,
      nodes: BASE.nodes.map((n) => (n.id === "orders" ? { ...n, color: "blue" as const } : n)),
    };

    assert.deepEqual(diffCanvas(BASE, recoloured), [
      { op: "node.color", id: "orders", color: "blue" },
    ]);
  });

  it("expresses a cleared colour as an operation with no colour", () => {
    const coloured: CanvasSchema = {
      ...BASE,
      nodes: BASE.nodes.map((n) => (n.id === "orders" ? { ...n, color: "red" as const } : n)),
    };

    assert.deepEqual(diffCanvas(coloured, BASE), [{ op: "node.color", id: "orders" }]);
  });
});

describe("the scale of each scenario's patch", () => {
  it("grows with how much of the diagram differs, which is the point of the measurement", () => {
    const a = patchSize(diffCanvas(BASE, load("A.produced.json")));
    const b = patchSize(diffCanvas(BASE, load("B.produced.json")));
    const c = patchSize(diffCanvas(BASE, load("C.produced.json")));

    assert.equal(a.ops, 1);
    assert.equal(b.ops, 18, "eight tables plus ten relationships relabelled");
    assert.equal(c.ops, 6);
    assert.ok(a.chars < c.chars && c.chars < b.chars, `${a.chars} < ${c.chars} < ${b.chars}`);
  });
});
