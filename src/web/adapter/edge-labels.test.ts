import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  edgeLabelPositions,
  edgeLabelRects,
  type LabelledEdge,
  type PlacedNode,
} from "./edge-labels.js";

function node(id: string, x: number, y: number): PlacedNode {
  return { id, x, y, width: 200, height: 100 };
}

function edge(id: string, from: string, to: string, label: string): LabelledEdge {
  return { id, from, to, label };
}

describe("where an arrow's label goes", () => {
  it("stays in the middle when the middle is clear", () => {
    const positions = edgeLabelPositions(
      [node("a", 0, 0), node("b", 800, 0)],
      [edge("e", "a", "b", "calls")],
    );

    assert.equal(positions.get("e"), 0.5);
  });

  it("has nothing to say about an arrow with no label", () => {
    const positions = edgeLabelPositions(
      [node("a", 0, 0), node("b", 800, 0)],
      [edge("e", "a", "b", "   ")],
    );

    assert.equal(positions.has("e"), false);
  });

  it("moves off a box the arrow passes straight over", () => {
    // `middle` sits exactly where the a→b label would land.
    const positions = edgeLabelPositions(
      [node("a", 0, 0), node("middle", 500, 0), node("b", 1000, 0)],
      [edge("e", "a", "b", "goes right past")],
    );

    assert.notEqual(positions.get("e"), 0.5, "the label cannot stay on the box");
  });

  it("separates labels that would otherwise land on top of each other", () => {
    // Two arrows from the same box to two boxes side by side: their middles are
    // close enough that centred labels would overlap.
    const positions = edgeLabelPositions(
      [node("hub", 400, 0), node("left", 300, 400), node("right", 520, 400)],
      [
        edge("e1", "hub", "left", "/left-service/**"),
        edge("e2", "hub", "right", "/right-service/**"),
      ],
    );

    assert.notEqual(
      positions.get("e1"),
      positions.get("e2"),
      "two labels in the same place have to be pulled apart",
    );
  });

  it("moves a label as little as it has to, so the diagram is not reshuffled", () => {
    const positions = edgeLabelPositions(
      [node("hub", 400, 0), node("left", 300, 400), node("right", 520, 400)],
      [
        edge("e1", "hub", "left", "/left-service/**"),
        edge("e2", "hub", "right", "/right-service/**"),
      ],
    );

    // One of the two can stay put, and neither is flung towards an arrowhead.
    assert.ok([...positions.values()].includes(0.5), "the pair is separated by moving one of them");
    for (const [id, position] of positions) {
      assert.ok(Math.abs(position - 0.5) <= 0.2, `${id} wandered too far: ${position}`);
    }
  });

  it("gives the same answer every time, so a redraw does not shuffle the diagram", () => {
    const nodes = [node("a", 0, 0), node("middle", 500, 0), node("b", 1000, 0)];
    const edges = [edge("e", "a", "b", "goes right past")];

    assert.deepEqual(
      [...edgeLabelPositions(nodes, edges)],
      [...edgeLabelPositions(nodes, edges)],
    );
  });

  it("reports where the labels ended up, so notes can keep out of their way", () => {
    const nodes = [node("a", 0, 0), node("b", 800, 0)];
    const edges = [edge("e", "a", "b", "calls")];
    const rects = edgeLabelRects(nodes, edges, edgeLabelPositions(nodes, edges));

    assert.equal(rects.length, 1);
    const [rect] = rects;
    assert.ok(rect);
    // Centred on the line between the two boxes, which run along y = 0..100.
    assert.ok(rect.x > 200 && rect.x + rect.width < 800, `off the line: ${JSON.stringify(rect)}`);
    assert.ok(rect.y < 50 && rect.y + rect.height > 50);
  });

  it("leaves an edge pointing at a box that is not there alone", () => {
    const positions = edgeLabelPositions([node("a", 0, 0)], [edge("e", "a", "ghost", "nowhere")]);

    assert.equal(positions.size, 0);
  });

  it("does not try to place a label on an arrow from a box to itself", () => {
    const positions = edgeLabelPositions([node("a", 0, 0)], [edge("e", "a", "a", "itself")]);

    assert.equal(positions.size, 0);
  });
});
