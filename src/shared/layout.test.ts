import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { layOutCanvas, layOutGraph, type GraphEdge, type SizedNode } from "./layout.js";
import { canvasSchema, type CanvasSchema } from "./schema.js";

function sized(...ids: string[]): SizedNode[] {
  return ids.map((id) => ({ id, width: 200, height: 100 }));
}

function edge(from: string, to: string): GraphEdge {
  return { from, to };
}

/** Do these two boxes share any space? Nothing laid out should. */
function overlaps(
  a: { x: number; y: number },
  b: { x: number; y: number },
  size = { width: 200, height: 100 },
): boolean {
  return (
    Math.abs(a.x - b.x) < size.width && Math.abs(a.y - b.y) < size.height
  );
}

describe("laying out a graph", () => {
  it("has nothing to say about an empty diagram", () => {
    assert.equal(layOutGraph([], []).size, 0);
  });

  it("gives every box a place", () => {
    const positions = layOutGraph(sized("a", "b", "c"), [edge("a", "b"), edge("b", "c")]);

    assert.deepEqual([...positions.keys()].sort(), ["a", "b", "c"]);
    for (const [id, at] of positions) {
      assert.ok(Number.isFinite(at.x) && Number.isFinite(at.y), `${id} is nowhere`);
    }
  });

  it("keeps boxes apart, which is the whole point", () => {
    const nodes = sized("a", "b", "c", "d", "e");
    const positions = layOutGraph(nodes, [
      edge("a", "b"),
      edge("a", "c"),
      edge("b", "d"),
      edge("c", "d"),
      edge("d", "e"),
    ]);

    const placed = [...positions.values()];
    for (let i = 0; i < placed.length; i += 1) {
      for (let j = i + 1; j < placed.length; j += 1) {
        assert.ok(
          !overlaps(placed[i] as { x: number; y: number }, placed[j] as { x: number; y: number }),
          `boxes ${i} and ${j} are on top of each other`,
        );
      }
    }
  });

  it("puts what an arrow points at below what it comes from", () => {
    const positions = layOutGraph(sized("top", "bottom"), [edge("top", "bottom")]);
    const top = positions.get("top");
    const bottom = positions.get("bottom");

    assert.ok(top && bottom);
    assert.ok(bottom.y > top.y, "top to bottom is the default flow");
  });

  it("flows sideways when asked to", () => {
    const positions = layOutGraph(sized("left", "right"), [edge("left", "right")], {
      direction: "LR",
    });
    const left = positions.get("left");
    const right = positions.get("right");

    assert.ok(left && right);
    assert.ok(right.x > left.x);
    assert.equal(right.y, left.y, "same rank, same line");
  });

  it("leaves a box that is already settled exactly where it is", () => {
    const keep = new Map([["b", { x: 4242, y: -17 }]]);
    const positions = layOutGraph(sized("a", "b", "c"), [edge("a", "b"), edge("b", "c")], { keep });

    assert.deepEqual(positions.get("b"), { x: 4242, y: -17 });
    assert.notDeepEqual(positions.get("a"), { x: 4242, y: -17 });
  });

  it("adds a new box without moving the ones that are already placed", () => {
    const keep = new Map([
      ["a", { x: 0, y: 0 }],
      ["b", { x: 0, y: 400 }],
    ]);
    const positions = layOutGraph(sized("a", "b", "new"), [edge("a", "b"), edge("b", "new")], {
      keep,
    });

    assert.deepEqual(positions.get("a"), { x: 0, y: 0 });
    assert.deepEqual(positions.get("b"), { x: 0, y: 400 });
    assert.ok(positions.get("new"), "the new box was placed");
  });

  it("does not drop a new box on top of one that is staying", () => {
    // Three boxes already spread down the page, and a new one joining them.
    const keep = new Map([
      ["a", { x: 0, y: 0 }],
      ["b", { x: 0, y: 300 }],
      ["c", { x: 0, y: 600 }],
    ]);
    const positions = layOutGraph(
      sized("a", "b", "c", "new"),
      [edge("a", "b"), edge("b", "c"), edge("a", "new")],
      { keep },
    );

    const placed = positions.get("new");
    assert.ok(placed);
    for (const [id, at] of keep) {
      assert.ok(!overlaps(placed, at), `the new box landed on ${id}`);
    }
  });

  it("puts a new box near where it belongs, not out in the wilderness", () => {
    const keep = new Map([
      ["a", { x: 1000, y: 1000 }],
      ["b", { x: 1000, y: 1400 }],
    ]);
    const positions = layOutGraph(sized("a", "b", "new"), [edge("a", "b"), edge("b", "new")], {
      keep,
    });

    const placed = positions.get("new");
    assert.ok(placed);
    // The kept boxes are a thousand pixels from the origin; a fresh arrangement
    // starts near it, so without aligning the two the new box would land there.
    assert.ok(placed.y > 800, `too far from its neighbours: ${JSON.stringify(placed)}`);
    assert.ok(Math.abs(placed.x - 1000) < 600, `too far sideways: ${JSON.stringify(placed)}`);
  });

  it("ignores an edge pointing at a box that is not in the diagram", () => {
    const positions = layOutGraph(sized("a"), [edge("a", "ghost"), edge("a", "a")]);

    assert.deepEqual([...positions.keys()], ["a"], "no box was invented for the ghost");
  });

  it("leaves more room between ranks when the arrows carry labels", () => {
    const nodes = sized("a", "b");
    const bare = layOutGraph(nodes, [edge("a", "b")]);
    const labelled = layOutGraph(nodes, [{ ...edge("a", "b"), label: "bire-çok — USER_ID" }]);

    const gap = (positions: Map<string, { x: number; y: number }>) =>
      (positions.get("b")?.y ?? 0) - (positions.get("a")?.y ?? 0);

    assert.ok(gap(labelled) > gap(bare), "a label needs somewhere to sit");
  });

  it("lays out a large diagram quickly, even though it comes out wide", () => {
    const nodes = sized(...Array.from({ length: 200 }, (_, index) => `n${index}`));
    const edges = nodes.slice(1).map((node, index) => edge(`n${Math.floor(index / 3)}`, node.id));

    const started = Date.now();
    const positions = layOutGraph(nodes, edges);

    assert.equal(positions.size, 200);
    assert.ok(Date.now() - started < 5000, "layout should not take seconds");
  });

  it("gives the same diagram the same layout every time", () => {
    const nodes = sized("a", "b", "c", "d");
    const edges = [edge("a", "b"), edge("a", "c"), edge("b", "d")];

    assert.deepEqual([...layOutGraph(nodes, edges)], [...layOutGraph(nodes, edges)]);
  });

  it("gives a wide box the room it needs, rather than a fixed slot", () => {
    const positions = layOutGraph(
      [
        { id: "narrow", width: 200, height: 100 },
        { id: "wide", width: 900, height: 100 },
      ],
      [],
      { direction: "LR" },
    );
    const narrow = positions.get("narrow");
    const wide = positions.get("wide");

    assert.ok(narrow && wide);
    // Two unconnected boxes share a rank; the gap has to clear the wide one.
    assert.ok(Math.abs(narrow.y - wide.y) >= 100, "they are not on top of each other");
  });
});

describe("laying out a canvas", () => {
  // Everything at the origin: what a diagram looks like when nobody has said
  // where anything goes. (Making x and y optional in the schema is L1's job.)
  const diagram: CanvasSchema = canvasSchema.parse({
    nodes: [
      { id: "gateway", label: "gateway-service", x: 0, y: 0 },
      { id: "auth", label: "auth-service", x: 0, y: 0 },
      { id: "db", label: "MUSIC_SPOTIFY_OAUTH_STATES", x: 0, y: 0 },
    ],
    edges: [
      { id: "e1", from: "gateway", to: "auth", directed: true },
      { id: "e2", from: "auth", to: "db", directed: true },
    ],
    notes: [{ id: "n", text: "a remark", x: 10, y: 20 }],
  });

  it("places boxes that arrived without coordinates", () => {
    const laid = layOutCanvas(diagram);

    // The schema defaults x and y to 0, so an unplaced diagram is a pile at the
    // origin; a laid out one is not.
    const distinct = new Set(laid.nodes.map((node) => `${node.x},${node.y}`));
    assert.equal(distinct.size, 3);
  });

  it("changes nothing about a box except where it is", () => {
    const laid = layOutCanvas(diagram);

    for (const [index, node] of laid.nodes.entries()) {
      const original = diagram.nodes[index];
      assert.ok(original);
      assert.deepEqual({ ...node, x: 0, y: 0 }, { ...original, x: 0, y: 0 });
    }
    assert.deepEqual(laid.edges, diagram.edges, "edges are not a layout concern");
  });

  it("puts a note under the box it is about", () => {
    const withNote = canvasSchema.parse({
      ...diagram,
      notes: [{ id: "n", text: "about the gateway", target: "gateway" }],
    });
    const laid = layOutCanvas(withNote);

    const gateway = laid.nodes.find((node) => node.id === "gateway");
    const note = laid.notes[0];
    assert.ok(gateway && note);
    assert.equal(note.x, gateway.x, "lined up with the box");
    assert.ok(note.y > gateway.y, "and below it");
  });

  it("puts a note about nothing in particular under the diagram", () => {
    const laid = layOutCanvas(
      canvasSchema.parse({ ...diagram, notes: [{ id: "n", text: "a stray thought" }] }),
    );

    const lowest = Math.max(...laid.nodes.map((node) => node.y));
    assert.ok((laid.notes[0]?.y ?? 0) > lowest, "out of the way of the boxes");
  });

  it("takes the box's real size into account, not one size for all", () => {
    const laid = layOutCanvas(diagram, { direction: "LR" });
    const auth = laid.nodes.find((node) => node.id === "auth");
    const db = laid.nodes.find((node) => node.id === "db");

    assert.ok(auth && db);
    // The long table name is a much wider box, so the next rank starts further out.
    assert.ok(db.x - auth.x > 200, `ranks too close: ${auth.x} → ${db.x}`);
  });

  it("leaves an empty diagram alone", () => {
    const empty = canvasSchema.parse({});

    assert.equal(layOutCanvas(empty), empty);
  });
});
