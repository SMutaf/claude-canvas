import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { overlapArea, type Rect } from "./geometry.js";
import { notePositions, type PositionedNote } from "./note-placement.js";

function box(x: number, y: number): Rect {
  return { x, y, width: 200, height: 100 };
}

function note(id: string, x: number, y: number, text = "a short remark"): PositionedNote {
  return { id, text, x, y };
}

/** The note as it will be drawn, at whatever position came back. */
function rectFor(positions: Map<string, { x: number; y: number }>, id: string): Rect {
  const at = positions.get(id);
  assert.ok(at, `no position for ${id}`);
  return { x: at.x, y: at.y, width: 200, height: 200 };
}

describe("keeping notes off the boxes", () => {
  it("leaves a note that is in nobody's way exactly where it was put", () => {
    const positions = notePositions([box(0, 0)], [note("n", 400, 400)]);

    assert.deepEqual(positions.get("n"), { x: 400, y: 400 });
  });

  it("moves a note that would cover a box", () => {
    // Placed 200 above the box, which is not far enough: the note is 200 tall.
    const boxes = [box(0, 240)];
    const positions = notePositions(boxes, [note("n", 40, 100)]);

    assert.equal(overlapArea(rectFor(positions, "n"), boxes[0] as Rect), 0);
  });

  it("pushes it the short way, so it stays where the diagram meant to put it", () => {
    const boxes = [box(0, 240)];
    const positions = notePositions(boxes, [note("n", 40, 100)]);
    const moved = positions.get("n");

    assert.ok(moved);
    assert.equal(moved.x, 40, "sideways was the long way out, so it did not go sideways");
    assert.ok(moved.y < 100, "it went up, which was the short way");
    assert.ok(moved.y > -60, `and no further than it had to: ${moved.y}`);
  });

  it("keeps daylight around a note that would land exactly on a box's edge", () => {
    // Arithmetically clear, visually sitting on it: the Eureka note's own case.
    const boxes = [box(0, 240)];
    const positions = notePositions(boxes, [note("n", 0, 40)]);
    const at = positions.get("n");

    assert.ok(at);
    assert.ok(at.y + 200 < 240, `the note still reaches the box: ends at ${at.y + 200}`);
  });

  it("separates two notes dropped on the same spot", () => {
    const positions = notePositions([], [note("a", 0, 0), note("b", 40, 40)]);

    assert.equal(overlapArea(rectFor(positions, "a"), rectFor(positions, "b")), 0);
  });

  it("gets a note out from between two boxes rather than giving up", () => {
    const boxes = [box(0, 0), box(0, 260)];
    const positions = notePositions(boxes, [note("n", 20, 120)]);
    const rect = rectFor(positions, "n");

    for (const [index, obstacle] of boxes.entries()) {
      assert.equal(overlapArea(rect, obstacle), 0, `still on box ${index}`);
    }
  });

  it("treats an edge label as something to keep off, the same as a box", () => {
    // A label is only a rectangle to this code, which is the point: the caller
    // passes in whatever must not be covered.
    const label: Rect = { x: 300, y: 300, width: 160, height: 40 };
    const positions = notePositions([label], [note("n", 320, 260)]);

    assert.equal(overlapArea(rectFor(positions, "n"), label), 0);
  });

  it("settles: laying the same diagram out again moves nothing", () => {
    const boxes = [box(0, 240), box(300, 240)];
    const notes = [note("a", 40, 100), note("b", 320, 140)];

    const first = notePositions(boxes, notes);
    const again = notePositions(
      boxes,
      notes.map((each) => ({ ...each, ...(first.get(each.id) as { x: number; y: number }) })),
    );

    assert.deepEqual([...again], [...first]);
  });

  it("reckons with how tall a long note will turn out, not how tall it looks now", () => {
    const boxes = [box(0, 300)];
    const long = "a".repeat(400);

    // Placed 200 above the box: clear for a short note, nowhere near clear for
    // this one, which will be several hundred pixels tall once its text is in it.
    const positions = notePositions(boxes, [{ id: "n", text: long, x: 0, y: 100 }]);
    const at = positions.get("n");

    assert.ok(at);
    assert.notDeepEqual(at, { x: 0, y: 100 }, "it had to move");
    assert.equal(
      overlapArea({ x: at.x, y: at.y, width: 200, height: 560 }, boxes[0] as Rect),
      0,
      "and it ends up clear of the box at its real height",
    );
  });
});
