import assert from "node:assert/strict";
import { after, describe, it } from "node:test";

import { JSDOM } from "jsdom";

import { CANVAS_VERSION, type CanvasSchema } from "../../shared/schema.js";

/**
 * The adapters are the most intricate code here — id mapping, arrow bindings, and
 * schema fields kept in shape meta — and the property that matters is that a
 * schema survives a trip through the canvas unchanged. That needs a real tldraw
 * editor, so these tests run one headlessly on jsdom.
 *
 * tldraw touches the DOM as it loads, so the globals must exist first. That is
 * why everything below is imported dynamically rather than at the top of the
 * file: static imports would run before this line.
 */
const dom = installDom();
const { Editor, createTLStore, defaultShapeUtils, defaultBindingUtils, defaultTools, ...tldraw } =
  await import("tldraw");
const { schemaToCanvas, NODE_HEIGHT } = await import("./schemaToCanvas.js");
const { canvasToSchema } = await import("./canvasToSchema.js");
const { toShapeId, fromShapeId } = await import("./ids.js");
const { nodeMeta, noteMeta } = await import("./meta.js");
const { layOutLabel } = await import("../../shared/label.js");

/**
 * Editors are disposed and the window closed to free what we can between tests.
 * It is not enough to let the process exit on its own: a tldraw editor keeps
 * handles alive that `dispose()` does not release, which is why this file is run
 * with `--test-force-exit` (see the `test:adapter` script) while the rest of the
 * suite is not — a real shutdown hang elsewhere should still surface as a hang.
 */
const editors: { dispose(): void }[] = [];
after(() => {
  for (const editor of editors) editor.dispose();
  dom.window.close();
});

function newEditor() {
  const editor = new Editor({
    store: createTLStore({ shapeUtils: defaultShapeUtils, bindingUtils: defaultBindingUtils }),
    shapeUtils: defaultShapeUtils,
    bindingUtils: defaultBindingUtils,
    tools: defaultTools,
    getContainer: () => document.getElementById("canvas") as HTMLElement,
    textOptions: {
      tipTapConfig: { extensions: tldraw.tipTapDefaultExtensions },
      addFontsFromNode: tldraw.defaultAddFontsFromNode,
    },
  });
  editors.push(editor);
  return editor;
}

const DIAGRAM: CanvasSchema = {
  version: CANVAS_VERSION,
  nodes: [
    {
      id: "auth",
      label: "Auth Service",
      hint: { paths: ["src/auth", "src/session"], note: "owns login" },
      x: 100,
      y: 120,
    },
    { id: "db", label: "Sessions DB", hint: { paths: [], note: "" }, x: 560, y: 120 },
  ],
  edges: [{ id: "rel", from: "auth", to: "db", label: "bire-çok", directed: false }],
  notes: [{ id: "why", text: "split this?", target: "auth", x: 100, y: 400 }],
};

describe("a schema survives a trip through the canvas", () => {
  it("comes back exactly as it went in", () => {
    const editor = newEditor();
    schemaToCanvas(DIAGRAM, editor);

    assert.deepEqual(canvasToSchema(editor).schema, DIAGRAM);
  });

  it("keeps the ids Claude chose, so the user's edits stay attached", () => {
    const editor = newEditor();
    schemaToCanvas(DIAGRAM, editor);

    const ids = editor.getCurrentPageShapes().map((shape) => shape.id);
    assert.ok(ids.includes(toShapeId("auth")));
    assert.equal(fromShapeId(toShapeId("auth")), "auth");
  });

  it("survives being drawn twice, which is what redrawing a diagram does", () => {
    const editor = newEditor();
    schemaToCanvas(DIAGRAM, editor);
    schemaToCanvas(DIAGRAM, editor);

    assert.deepEqual(canvasToSchema(editor).schema, DIAGRAM);
  });

  it("drops a node that a later render leaves out", () => {
    const editor = newEditor();
    schemaToCanvas(DIAGRAM, editor);

    const smaller: CanvasSchema = {
      version: CANVAS_VERSION,
      nodes: [DIAGRAM.nodes[0]!],
      edges: [],
      notes: [],
    };
    schemaToCanvas(smaller, editor);

    assert.deepEqual(canvasToSchema(editor).schema, smaller);
  });
});

describe("directed and undirected edges stay distinguishable", () => {
  it("draws an arrowhead only for a directed edge", () => {
    const editor = newEditor();
    schemaToCanvas(
      {
        version: CANVAS_VERSION,
        nodes: [
          { id: "a", label: "A", hint: { paths: [], note: "" }, x: 0, y: 0 },
          { id: "b", label: "B", hint: { paths: [], note: "" }, x: 400, y: 0 },
          { id: "c", label: "C", hint: { paths: [], note: "" }, x: 800, y: 0 },
        ],
        edges: [
          { id: "flow", from: "a", to: "b", directed: true },
          { id: "relation", from: "b", to: "c", directed: false },
        ],
        notes: [],
      },
      editor,
    );

    const arrowhead = (id: string) => {
      const shape = editor.getShape(toShapeId(id));
      assert.equal(shape?.type, "arrow");
      return (shape as { props: { arrowheadEnd: string } }).props.arrowheadEnd;
    };

    assert.equal(arrowhead("flow"), "arrow");
    assert.equal(arrowhead("relation"), "none");
  });
});

describe("reading a canvas the user drew on", () => {
  it("treats a plain rectangle as a node, tag or no tag", () => {
    const editor = newEditor();
    editor.createShape({ id: toShapeId("mine"), type: "geo", x: 5, y: 7 });

    const { schema } = canvasToSchema(editor);
    assert.equal(schema.nodes.length, 1);
    assert.deepEqual(schema.nodes[0]?.hint, { paths: [], note: "" });
    assert.equal(schema.nodes[0]?.id, "mine");
  });

  it("leaves the user's own shapes alone when Claude redraws", () => {
    const editor = newEditor();
    editor.createShape({ id: toShapeId("mine"), type: "geo", x: 5, y: 7 });
    schemaToCanvas(DIAGRAM, editor);

    assert.ok(editor.getShape(toShapeId("mine")), "the user's box should still be there");
    assert.equal(canvasToSchema(editor).schema.nodes.length, DIAGRAM.nodes.length + 1);
  });

  it("reports an arrow that is not attached to two boxes instead of dropping it silently", () => {
    const editor = newEditor();
    schemaToCanvas(DIAGRAM, editor);
    // An arrow drawn between two empty points, as happens when the user misses.
    editor.createShape({
      id: toShapeId("loose"),
      type: "arrow",
      props: { start: { x: 0, y: 0 }, end: { x: 50, y: 50 } },
    });

    const { schema, unsent } = canvasToSchema(editor);
    assert.deepEqual(schema.edges, DIAGRAM.edges);
    assert.equal(unsent.length, 1);
    assert.match(unsent[0] ?? "", /arrow is not attached to a box at both ends/);
  });

  it("reports shapes the schema has no way to express", () => {
    const editor = newEditor();
    editor.createShape({ id: toShapeId("scribble"), type: "draw" });

    const { schema, unsent } = canvasToSchema(editor);
    assert.deepEqual(schema.nodes, []);
    assert.equal(unsent.length, 1);
    assert.match(unsent[0] ?? "", /not a box, arrow or note/);
  });

  it("reads a note the user typed with the text tool as a note", () => {
    const editor = newEditor();
    editor.createShape({ id: toShapeId("loose-text"), type: "text", x: 1, y: 2 });

    assert.equal(canvasToSchema(editor).schema.notes.length, 1);
    assert.deepEqual(canvasToSchema(editor).unsent, []);
  });
});

describe("a box sized to its label", () => {
  const longNames: CanvasSchema = {
    version: CANVAS_VERSION,
    nodes: [
      {
        id: "states",
        label: "MUSIC_SPOTIFY_OAUTH_STATES",
        hint: { paths: [], note: "" },
        x: 0,
        y: 0,
      },
      { id: "db", label: "db", hint: { paths: [], note: "" }, x: 600, y: 0 },
    ],
    edges: [],
    notes: [],
  };

  it("comes back as the label that was drawn, line breaks and all undone", () => {
    const editor = newEditor();
    schemaToCanvas(longNames, editor);

    assert.deepEqual(canvasToSchema(editor).schema, longNames);
  });

  it("is wider and taller than a short one, instead of one size for everything", () => {
    const editor = newEditor();
    schemaToCanvas(longNames, editor);

    const box = (id: string) =>
      editor.getShape(toShapeId(id)) as { props: { w: number; h: number } };

    assert.ok(box("states").props.w > box("db").props.w);
    assert.ok(box("states").props.h >= box("db").props.h);
  });

  it("holds the whole label, so tldraw never has to break a word to fit it", () => {
    const editor = newEditor();
    schemaToCanvas(longNames, editor);

    const shape = editor.getShape(toShapeId("states")) as { props: { w: number } };
    const longest = Math.max(
      ...layOutLabel("MUSIC_SPOTIFY_OAUTH_STATES")
        .text.split("\n")
        .map((line) => line.length),
    );

    assert.ok(shape.props.w >= longest * 14, "the box fits its longest line");
  });
});

describe("changing level", () => {
  const inside: CanvasSchema = {
    version: CANVAS_VERSION,
    nodes: [{ id: "inner", label: "Inner", hint: { paths: [], note: "" }, x: 0, y: 0 }],
    edges: [],
    notes: [],
  };

  it("replaces everything, the user's own shapes included", () => {
    const editor = newEditor();
    schemaToCanvas(DIAGRAM, editor);
    editor.createShape({ id: toShapeId("mine"), type: "geo", x: 5, y: 7 });

    schemaToCanvas(inside, editor, { replaceEverything: true });

    assert.deepEqual(canvasToSchema(editor).schema, inside);
    assert.equal(
      editor.getShape(toShapeId("mine")),
      undefined,
      "a shape drawn on the level being left does not follow the user into the next one",
    );
  });

  it("is not an edit, so undo cannot pull the level behind it into this one", () => {
    const editor = newEditor();
    schemaToCanvas(DIAGRAM, editor);
    // The user moves something on this level before stepping into a box.
    editor.updateShape({ id: toShapeId("auth"), type: "geo", x: 999 });

    schemaToCanvas(inside, editor, { replaceEverything: true });
    editor.undo();
    editor.undo();

    assert.deepEqual(
      canvasToSchema(editor).schema,
      inside,
      "the level on screen is untouched by undo, and the previous level is not restored into it",
    );
    assert.equal(editor.getShape(toShapeId("auth")), undefined);
  });

  it("leaves an empty level empty rather than half-cleared", () => {
    const editor = newEditor();
    schemaToCanvas(DIAGRAM, editor);
    editor.createShape({ id: toShapeId("mine"), type: "geo", x: 5, y: 7 });

    schemaToCanvas({ version: CANVAS_VERSION, nodes: [], edges: [], notes: [] }, editor, {
      replaceEverything: true,
    });

    assert.deepEqual(editor.getCurrentPageShapes(), []);
  });
});

describe("fields tldraw has no place for", () => {
  it("carries a hint through the canvas in shape meta", () => {
    const editor = newEditor();
    const hint = { paths: ["src/x"], note: "remember this" };
    editor.createShape({ id: toShapeId("n"), type: "geo", meta: nodeMeta(hint) });

    assert.deepEqual(canvasToSchema(editor).schema.nodes[0]?.hint, hint);
  });

  it("carries a note's target the same way, and omits it when there is none", () => {
    const editor = newEditor();
    editor.createShape({ id: toShapeId("attached"), type: "note", meta: noteMeta("n") });
    editor.createShape({ id: toShapeId("floating"), type: "note", meta: noteMeta(undefined) });

    const notes = canvasToSchema(editor).schema.notes;
    assert.equal(notes.find((note) => note.id === "attached")?.target, "n");
    assert.ok(!("target" in (notes.find((note) => note.id === "floating") ?? {})));
  });

  it("treats nonsense in meta as no hint rather than failing", () => {
    const editor = newEditor();
    editor.createShape({
      id: toShapeId("n"),
      type: "geo",
      meta: { canvasKind: "node", hint: "not a hint at all" },
    });

    assert.deepEqual(canvasToSchema(editor).schema.nodes[0]?.hint, { paths: [], note: "" });
  });
});

describe("colour", () => {
  it("round-trips a coloured box", () => {
    const editor = newEditor();
    const coloured: CanvasSchema = {
      version: CANVAS_VERSION,
      nodes: [
        { id: "n", label: "Worker", color: "blue", hint: { paths: [], note: "" }, x: 0, y: 0 },
      ],
      edges: [],
      notes: [],
    };

    schemaToCanvas(coloured, editor);

    const shape = editor.getShape(toShapeId("n")) as
      | { props: { color: string; labelColor: string } }
      | undefined;
    assert.equal(shape?.props.color, "blue");
    assert.equal(shape?.props.labelColor, "blue", "the label is what the user asked to colour");
    assert.deepEqual(canvasToSchema(editor).schema, coloured);
  });

  it("leaves colour out when nobody chose one, keeping payloads free of noise", () => {
    const editor = newEditor();
    schemaToCanvas(DIAGRAM, editor);

    const node = canvasToSchema(editor).schema.nodes[0];
    assert.ok(node && !("color" in node));
  });

  it("returns a box to black when a later render drops its colour", () => {
    const editor = newEditor();
    const node = { id: "n", label: "W", hint: { paths: [], note: "" }, x: 0, y: 0 };
    schemaToCanvas(
      { version: CANVAS_VERSION, nodes: [{ ...node, color: "red" }], edges: [], notes: [] },
      editor,
    );
    schemaToCanvas({ version: CANVAS_VERSION, nodes: [node], edges: [], notes: [] }, editor);

    assert.ok(!("color" in (canvasToSchema(editor).schema.nodes[0] ?? {})));
  });
});

describe("placement", () => {
  it("puts a node where the schema says", () => {
    const editor = newEditor();
    schemaToCanvas(DIAGRAM, editor);

    const node = editor.getShape(toShapeId("auth"));
    assert.equal(node?.x, 100);
    assert.equal(node?.y, 120);
    assert.ok(NODE_HEIGHT > 0);
  });
});

/** Enough of a browser for tldraw to run in. */
function installDom(): JSDOM {
  const dom = new JSDOM(
    "<!doctype html><html><body><div id='canvas'></div></body></html>",
    { pretendToBeVisual: true },
  );
  const globals = globalThis as Record<string, unknown>;

  globals["window"] = dom.window;
  globals["document"] = dom.window.document;
  globals["HTMLElement"] = dom.window.HTMLElement;
  globals["Element"] = dom.window.Element;
  globals["Node"] = dom.window.Node;
  globals["DOMRect"] = dom.window.DOMRect;
  globals["requestAnimationFrame"] = dom.window.requestAnimationFrame.bind(dom.window);
  globals["cancelAnimationFrame"] = dom.window.cancelAnimationFrame.bind(dom.window);
  globals["matchMedia"] = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  });
  globals["ResizeObserver"] = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

  // `navigator` is getter-only on globalThis, so it needs defining rather than assigning.
  Object.defineProperty(globalThis, "navigator", {
    value: dom.window.navigator,
    configurable: true,
  });

  return dom;
}
