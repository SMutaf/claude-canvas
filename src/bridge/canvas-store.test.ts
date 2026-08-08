import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { canvasRevision, canvasSchema, type CanvasSchema } from "../shared/schema.js";
import { CanvasStore, ROOT_CANVAS_ID } from "./canvas-store.js";

function diagram(...labels: string[]): CanvasSchema {
  return canvasSchema.parse({
    nodes: labels.map((label, i) => ({ id: label, label, x: i * 100, y: 0 })),
  });
}

/** What the parent looks like once a box has been given an inside. */
function withInside(schema: CanvasSchema, nodeId: string, childCanvasId: string): CanvasSchema {
  return {
    ...schema,
    nodes: schema.nodes.map((node) => (node.id === nodeId ? { ...node, childCanvasId } : node)),
  };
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

    store.record(ROOT_CANVAS_ID, withInside(diagram("core", "web"), "core", child.canvasId));
    store.record(child.canvasId, diagram("parser", "resolver", "emitter"));

    assert.equal(store.get(ROOT_CANVAS_ID)?.schema.nodes.length, 2);
    assert.equal(store.get(child.canvasId)?.schema.nodes.length, 3);
  });

  it("gives every level its own revision", () => {
    const store = new CanvasStore();
    const child = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "core" });

    const root = store.record(ROOT_CANVAS_ID, withInside(diagram("core"), "core", child.canvasId));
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

describe("a box with an inside being deleted", () => {
  /** Root with `core` opened up, and something drawn in there. */
  function withOpenedCore() {
    const store = new CanvasStore();
    const child = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "core" });
    store.record(ROOT_CANVAS_ID, withInside(diagram("core", "web"), "core", child.canvasId));
    store.record(child.canvasId, diagram("parser", "resolver"));
    return { store, childId: child.canvasId };
  }

  it("takes the way in with it, without throwing the contents away", () => {
    const { store, childId } = withOpenedCore();

    // The user deletes the `core` box, and the canvas is sent back without it.
    store.record(ROOT_CANVAS_ID, diagram("web"));

    assert.equal(store.isReachable(childId), false);
    assert.equal(
      store.get(childId)?.schema.nodes.length,
      2,
      "what the user drew in there is still held",
    );
    assert.deepEqual(
      store.reachable().map((record) => record.canvasId),
      [ROOT_CANVAS_ID],
      "and it is no longer offered as somewhere to draw",
    );
  });

  it("drops an inside that was never filled in, rather than leaving litter", () => {
    const store = new CanvasStore();
    const child = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "core" });
    store.record(ROOT_CANVAS_ID, withInside(diagram("core"), "core", child.canvasId));

    store.record(ROOT_CANVAS_ID, diagram("core"));

    assert.equal(store.get(child.canvasId), undefined);
    assert.equal(store.count, 1);
  });

  it("brings the canvas back when the box comes back, as an undo would", () => {
    const { store, childId } = withOpenedCore();
    store.record(ROOT_CANVAS_ID, diagram("web"));

    store.record(ROOT_CANVAS_ID, withInside(diagram("core", "web"), "core", childId));

    assert.equal(store.isReachable(childId), true);
    assert.deepEqual(
      store.get(childId)?.schema.nodes.map((node) => node.id),
      ["parser", "resolver"],
      "with everything that was inside it",
    );
  });

  it("takes everything below it too, and gives it all back together", () => {
    const { store, childId } = withOpenedCore();
    const grandChild = store.createChild({ canvasId: childId, nodeId: "parser" });
    store.record(childId, withInside(diagram("parser", "resolver"), "parser", grandChild.canvasId));
    store.record(grandChild.canvasId, diagram("tokens"));

    store.record(ROOT_CANVAS_ID, diagram("web"));
    assert.equal(store.isReachable(grandChild.canvasId), false, "a level deeper is no nearer");

    store.record(ROOT_CANVAS_ID, withInside(diagram("core", "web"), "core", childId));
    assert.equal(store.isReachable(grandChild.canvasId), true);
    assert.equal(store.get(grandChild.canvasId)?.schema.nodes[0]?.id, "tokens");
  });

  it("sends a canvas standing on a detached level back to the nearest one that exists", () => {
    const { store, childId } = withOpenedCore();
    const grandChild = store.createChild({ canvasId: childId, nodeId: "parser" });
    store.record(childId, withInside(diagram("parser"), "parser", grandChild.canvasId));
    store.record(grandChild.canvasId, diagram("tokens"));

    store.record(ROOT_CANVAS_ID, diagram("web"));

    assert.equal(store.nearestReachable(grandChild.canvasId), ROOT_CANVAS_ID);
    assert.equal(store.nearestReachable("cnv_never_existed"), ROOT_CANVAS_ID);
  });
});

describe("a box claiming its own canvas as its inside", () => {
  it("is not stored, because stepping in would lead back to where you are", () => {
    const store = new CanvasStore();
    const child = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "core" });

    // What a stray undo produced once: a level holding a copy of itself.
    const recorded = store.record(
      child.canvasId,
      withInside(diagram("core", "web"), "core", child.canvasId),
    );

    assert.equal(recorded.schema.nodes.find((node) => node.id === "core")?.childCanvasId, undefined);
    assert.deepEqual(
      store.trail(child.canvasId).map((r) => r.canvasId),
      [ROOT_CANVAS_ID, child.canvasId],
      "and the trail still leads back to the root",
    );
  });

  it("leaves the rest of the diagram, and the revision, describing what was kept", () => {
    const store = new CanvasStore();
    const child = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "core" });
    const looping = withInside(diagram("core", "web"), "core", child.canvasId);

    // The browser reported a revision for the schema it sent, loop included.
    const recorded = store.record(child.canvasId, looping, 999);

    assert.equal(recorded.schema.nodes.length, 2, "nothing else was dropped");
    assert.equal(recorded.revision, canvasRevision(recorded.schema));
    assert.notEqual(recorded.revision, 999, "a revision for a schema we did not keep is not kept");
  });

  it("does not disturb a real inside on another box", () => {
    const store = new CanvasStore();
    const child = store.createChild({ canvasId: ROOT_CANVAS_ID, nodeId: "core" });
    const grandChild = store.createChild({ canvasId: child.canvasId, nodeId: "web" });

    const recorded = store.record(
      child.canvasId,
      withInside(
        withInside(diagram("core", "web"), "core", child.canvasId),
        "web",
        grandChild.canvasId,
      ),
    );

    assert.equal(recorded.schema.nodes.find((n) => n.id === "core")?.childCanvasId, undefined);
    assert.equal(recorded.schema.nodes.find((n) => n.id === "web")?.childCanvasId, grandChild.canvasId);
    assert.equal(store.isReachable(grandChild.canvasId), true);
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
