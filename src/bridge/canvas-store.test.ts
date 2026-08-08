import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { canvasRevision, canvasSchema, type CanvasSchema } from "../shared/schema.js";
import { CanvasStore, ROOT_CANVAS_ID } from "./canvas-store.js";

function diagram(...labels: string[]): CanvasSchema {
  return canvasSchema.parse({
    nodes: labels.map((label, i) => ({ id: label, label, x: i * 100, y: 0 })),
  });
}

describe("a fresh store", () => {
  it("holds a root canvas and nothing else", () => {
    const store = new CanvasStore();

    assert.equal(store.count, 1);
    assert.ok(store.has(ROOT_CANVAS_ID));
    assert.equal(store.get(ROOT_CANVAS_ID)?.parent, null, "the root came from nowhere");
    assert.deepEqual(store.get(ROOT_CANVAS_ID)?.schema.nodes, []);
  });
});

describe("recording a level", () => {
  it("keeps each level's state separately, which is the whole point", () => {
    const store = new CanvasStore();
    const child = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "core" });

    store.record(ROOT_CANVAS_ID, diagram("core", "web"));
    store.record(child.canvasId, diagram("parser", "resolver", "emitter"));

    assert.equal(store.get(ROOT_CANVAS_ID)?.schema.nodes.length, 2);
    assert.equal(store.get(child.canvasId)?.schema.nodes.length, 3);
  });

  it("gives every level its own revision", () => {
    const store = new CanvasStore();
    const child = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "core" });

    const root = store.record(ROOT_CANVAS_ID, diagram("core"));
    const inner = store.record(child.canvasId, diagram("parser"));

    assert.notEqual(root.revision, inner.revision);
    assert.equal(root.revision, canvasRevision(root.schema));
  });

  it("does not disturb where a level sits when its contents change", () => {
    const store = new CanvasStore();
    const child = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "core" });

    store.record(child.canvasId, diagram("parser"));

    assert.deepEqual(store.get(child.canvasId)?.parent, {
      canvasId: ROOT_CANVAS_ID,
      nodeId: "core",
    });
  });

  it("takes the browser's revision when it reported one, and computes it otherwise", () => {
    const store = new CanvasStore();
    const schema = diagram("core");

    assert.equal(store.record(ROOT_CANVAS_ID, schema, 12345).revision, 12345);
    assert.equal(store.record(ROOT_CANVAS_ID, schema).revision, canvasRevision(schema));
  });
});

describe("canvas ids", () => {
  it("say nothing about where a canvas sits, so moving one would not rename it", () => {
    const store = new CanvasStore();
    const first = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "core" });
    const second = store.createChild({ canvasId: first.canvasId, nodeId: "parser" });

    for (const id of [first.canvasId, second.canvasId]) {
      assert.match(id, /^cnv_[0-9a-f]{12}$/);
      assert.ok(!id.includes("core") && !id.includes(ROOT_CANVAS_ID));
    }
    assert.notEqual(first.canvasId, second.canvasId);
  });
});

describe("the trail to a canvas", () => {
  it("is what a breadcrumb is made of, walked from the parent pointers", () => {
    const store = new CanvasStore();
    const core = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "core" });
    const parser = store.createChild({ canvasId: core.canvasId, nodeId: "parser" });

    assert.deepEqual(
      store.trail(parser.canvasId).map((record) => record.canvasId),
      [ROOT_CANVAS_ID, core.canvasId, parser.canvasId],
    );
    assert.deepEqual(store.trail(ROOT_CANVAS_ID).map((r) => r.canvasId), [ROOT_CANVAS_ID]);
  });

  it("is empty for a canvas the bridge has never heard of", () => {
    assert.deepEqual(new CanvasStore().trail("cnv_made_up"), []);
  });

  it("returns what it could walk when a parent has gone missing", () => {
    const store = new CanvasStore();
    const orphan = store.createChild({ canvasId: "cnv_deleted", nodeId: "gone" });

    // The chain breaks immediately; the canvas itself is still reported.
    assert.deepEqual(store.trail(orphan.canvasId).map((r) => r.canvasId), [orphan.canvasId]);
  });

  it("survives a parent chain that loops instead of hanging", () => {
    const store = new CanvasStore();
    const a = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "a" });
    const b = store.createChild({ canvasId: a.canvasId, nodeId: "b" });
    // Force the loop a store of its own would never build.
    (store.get(a.canvasId) as { parent: unknown }).parent = {
      canvasId: b.canvasId,
      nodeId: "b",
    };

    const trail = store.trail(b.canvasId).map((r) => r.canvasId);
    assert.deepEqual(trail, [a.canvasId, b.canvasId]);
  });
});
