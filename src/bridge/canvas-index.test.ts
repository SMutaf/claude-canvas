import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { canvasRevision, canvasSchema, type CanvasSchema } from "../shared/schema.js";
import { indexCanvases, MAX_LABELS, MAX_LABEL_LENGTH, MAX_LEVELS } from "./canvas-index.js";
import { ROOT_CANVAS_ID, type CanvasParent, type CanvasRecord } from "./canvas-store.js";

function diagram(...labels: string[]): CanvasSchema {
  return canvasSchema.parse({
    nodes: labels.map((label, index) => ({ id: `n${index}`, label })),
  });
}

function record(
  canvasId: string,
  parent: CanvasParent | null,
  schema: CanvasSchema,
  extra: { orphaned?: boolean } = {},
): CanvasRecord {
  return {
    canvasId,
    schema,
    revision: canvasRevision(schema),
    parent,
    at: new Date(0),
    ...(extra.orphaned === true ? { orphaned: true } : {}),
  };
}

/** A root with one box opened up, and something drawn inside it. */
function twoLevels(): CanvasRecord[] {
  return [
    record(ROOT_CANVAS_ID, null, diagram("gateway", "core", "db")),
    record("cnv_core", { canvasId: ROOT_CANVAS_ID, nodeId: "n1" }, diagram("parser", "emitter")),
  ];
}

describe("the index of every level", () => {
  it("says what exists and how it hangs together", () => {
    const { levels } = indexCanvases(twoLevels());

    assert.deepEqual(levels, [
      {
        canvasId: ROOT_CANVAS_ID,
        parent: null,
        nodes: 3,
        labels: ["gateway", "core", "db"],
      },
      {
        canvasId: "cnv_core",
        parent: { canvasId: ROOT_CANVAS_ID, nodeId: "n1" },
        nodes: 2,
        labels: ["parser", "emitter"],
      },
    ]);
  });

  it("carries labels and nothing else, so it stays cheap to send", () => {
    const rich = canvasSchema.parse({
      nodes: [
        {
          id: "a",
          label: "Auth",
          x: 900,
          y: 700,
          color: "violet",
          hint: { paths: ["src/auth"], note: "owns sessions" },
        },
      ],
      edges: [{ id: "e", from: "a", to: "a", label: "self", directed: true }],
      notes: [{ id: "n", text: "a long remark", x: 1, y: 2 }],
    });

    const [level] = indexCanvases([record(ROOT_CANVAS_ID, null, rich)]).levels;

    assert.deepEqual(level?.labels, ["Auth"]);
    assert.deepEqual(Object.keys(level ?? {}).sort(), ["canvasId", "labels", "nodes", "parent"]);
    assert.ok(!JSON.stringify(level).includes("src/auth"), "hints do not travel");
    assert.ok(!JSON.stringify(level).includes("900"), "coordinates do not travel");
  });

  it("lists the root first, then each level's children before their grandchildren", () => {
    const records = [
      // Deliberately out of order: the index does the ordering, not the store.
      record("cnv_deep", { canvasId: "cnv_b", nodeId: "n0" }, diagram("deepest")),
      record("cnv_b", { canvasId: ROOT_CANVAS_ID, nodeId: "n1" }, diagram("b")),
      record(ROOT_CANVAS_ID, null, diagram("a", "b")),
      record("cnv_a", { canvasId: ROOT_CANVAS_ID, nodeId: "n0" }, diagram("a")),
    ];

    assert.deepEqual(
      indexCanvases(records).levels.map((level) => level.canvasId),
      [ROOT_CANVAS_ID, "cnv_a", "cnv_b", "cnv_deep"],
    );
  });

  it("leaves out a level the user cannot reach any more", () => {
    const records = [
      ...twoLevels(),
      record("cnv_gone", { canvasId: ROOT_CANVAS_ID, nodeId: "deleted" }, diagram("stranded"), {
        orphaned: true,
      }),
    ];

    const ids = indexCanvases(records).levels.map((level) => level.canvasId);
    assert.ok(!ids.includes("cnv_gone"), "a detached level is not part of the diagram");
  });

  it("still lists a level whose parent has gone missing, rather than losing it", () => {
    const records = [
      record(ROOT_CANVAS_ID, null, diagram("a")),
      record("cnv_orphan", { canvasId: "cnv_vanished", nodeId: "n0" }, diagram("still here")),
    ];

    assert.deepEqual(
      indexCanvases(records).levels.map((level) => level.canvasId),
      [ROOT_CANVAS_ID, "cnv_orphan"],
    );
  });

  it("survives a parent chain that loops instead of hanging", () => {
    const records = [
      record(ROOT_CANVAS_ID, null, diagram("a")),
      record("cnv_a", { canvasId: "cnv_b", nodeId: "n0" }, diagram("a")),
      record("cnv_b", { canvasId: "cnv_a", nodeId: "n0" }, diagram("b")),
    ];

    assert.equal(indexCanvases(records).levels.length, 3);
  });

  it("has nothing to say about a store with nothing in it", () => {
    assert.deepEqual(indexCanvases([]), { levels: [] });
  });
});

describe("keeping the index small", () => {
  it("trims a long level's labels to a count", () => {
    const many = Array.from({ length: MAX_LABELS + 8 }, (_, index) => `box-${index}`);
    const [level] = indexCanvases([record(ROOT_CANVAS_ID, null, diagram(...many))]).levels;

    assert.equal(level?.nodes, MAX_LABELS + 8, "the real count is still reported");
    assert.equal(level?.labels.length, MAX_LABELS);
    assert.equal(level?.more, 8);
    assert.equal(level?.labels[0], "box-0", "the ones it keeps are the first ones");
  });

  it("says nothing about trimming when there was nothing to trim", () => {
    const [level] = indexCanvases([record(ROOT_CANVAS_ID, null, diagram("a", "b"))]).levels;

    assert.ok(!("more" in (level ?? {})));
  });

  it("caps how many levels it lists, and says how many it left out", () => {
    const records = [
      record(ROOT_CANVAS_ID, null, diagram("root")),
      ...Array.from({ length: MAX_LEVELS + 5 }, (_, index) =>
        record(`cnv_${index}`, { canvasId: ROOT_CANVAS_ID, nodeId: "n0" }, diagram(`level ${index}`)),
      ),
    ];

    const index = indexCanvases(records);
    assert.equal(index.levels.length, MAX_LEVELS);
    assert.equal(index.omitted, 6, "nothing goes missing quietly");
  });

  it("cuts a label that is a definition rather than a name", () => {
    const long = "COLUMN_NAME_3 — varchar(50), NOT NULL, FK → ORDERS";
    const [level] = indexCanvases([record(ROOT_CANVAS_ID, null, diagram(long))]).levels;

    const shown = level?.labels[0] ?? "";
    assert.ok(shown.length <= MAX_LABEL_LENGTH, `still ${shown.length} characters`);
    assert.ok(shown.endsWith("…"), "and it says it was cut");
    assert.ok(long.startsWith(shown.slice(0, -1)), "the part it keeps is the front");
  });

  it("leaves a label that is already a name alone", () => {
    const [level] = indexCanvases([record(ROOT_CANVAS_ID, null, diagram("gateway-service"))]).levels;

    assert.deepEqual(level?.labels, ["gateway-service"]);
  });

  it("spends its label budget from the top, and counts the rest", () => {
    // Thirty levels of long names: far more labels than the budget can carry.
    const records = [
      record(ROOT_CANVAS_ID, null, diagram("root")),
      ...Array.from({ length: 30 }, (_, index) =>
        record(
          `cnv_${index}`,
          { canvasId: ROOT_CANVAS_ID, nodeId: "n0" },
          diagram(...Array.from({ length: 10 }, (_, box) => `A_FAIRLY_LONG_BOX_NAME_${box}`)),
        ),
      ),
    ];

    const { levels } = indexCanvases(records);
    const named = levels.filter((level) => level.labels.length > 0);
    const counted = levels.filter((level) => level.labels.length === 0);

    assert.ok(named.length > 0, "the levels nearest the root keep their names");
    assert.ok(counted.length > 0, "the ones past the budget do not");
    assert.ok(
      counted.every((level) => level.nodes === 10 && level.more === 10),
      "a level with no names still says how many boxes it has, and that they are missing",
    );
    assert.deepEqual(
      levels.map((level) => level.canvasId),
      [...new Set(levels.map((level) => level.canvasId))],
      "every level is still listed; only the names are rationed",
    );
  });

  it("keeps a small diagram whole, budget or no budget", () => {
    const records = [
      record(ROOT_CANVAS_ID, null, diagram("API", "Worker", "Veritabanı")),
      record("cnv_w", { canvasId: ROOT_CANVAS_ID, nodeId: "n1" }, diagram("Job queue", "Runner")),
    ];

    const { levels } = indexCanvases(records);
    assert.deepEqual(levels[0]?.labels, ["API", "Worker", "Veritabanı"]);
    assert.deepEqual(levels[1]?.labels, ["Job queue", "Runner"]);
    assert.ok(levels.every((level) => level.more === undefined), "nothing was trimmed");
  });

  it("stays within a size a reading can afford, however big the diagram", () => {
    const monstrous = [
      record(ROOT_CANVAS_ID, null, diagram(...Array.from({ length: 60 }, (_, i) => `service-${i}`))),
      ...Array.from({ length: 80 }, (_, level) =>
        record(
          `cnv_${level}`,
          { canvasId: ROOT_CANVAS_ID, nodeId: `n${level % 60}` },
          diagram(...Array.from({ length: 20 }, (_, i) => `BOX_WITH_A_FAIRLY_LONG_NAME_${i}`)),
        ),
      ),
    ];

    const size = JSON.stringify(indexCanvases(monstrous)).length;
    assert.ok(size < 6000, `${size} characters is too much to send on every read`);
  });

  it("stays small enough to send on every reading", () => {
    // Ten levels of a dozen boxes each, with the long names real diagrams have.
    const records = [
      record(ROOT_CANVAS_ID, null, diagram(...Array.from({ length: 12 }, (_, i) => `service-${i}`))),
      ...Array.from({ length: 9 }, (_, level) =>
        record(
          `cnv_${level}`,
          { canvasId: ROOT_CANVAS_ID, nodeId: `n${level}` },
          diagram(...Array.from({ length: 12 }, (_, i) => `MUSIC_SPOTIFY_OAUTH_STATES_${i}`)),
        ),
      ),
    ];

    const size = JSON.stringify(indexCanvases(records)).length;
    assert.ok(size < 6000, `the index is ${size} characters, which is not cheap any more`);
  });

  it("gives an empty level a place in the index all the same", () => {
    const records = [
      record(ROOT_CANVAS_ID, null, diagram("core")),
      record("cnv_empty", { canvasId: ROOT_CANVAS_ID, nodeId: "n0" }, canvasSchema.parse({})),
    ];

    const empty = indexCanvases(records).levels.find((level) => level.canvasId === "cnv_empty");
    assert.deepEqual(empty?.labels, [], "an inside nobody has filled in is still an inside");
    assert.equal(empty?.nodes, 0);
  });
});
