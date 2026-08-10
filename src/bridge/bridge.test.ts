import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { WebSocket } from "ws";

import { bridgeToBrowser, WS_PATH, type BridgeToBrowser } from "../shared/messages.js";
import { canvasSchema, CANVAS_VERSION, emptyCanvas, type CanvasSchema } from "../shared/schema.js";
import { startBridge, type Bridge } from "./index.js";
import { PRODUCT } from "./product.js";

/**
 * Drives the bridge the way Claude Code and the browser do — a real MCP client
 * over HTTP and a real websocket — so the paths verified by hand while building
 * this stay verified.
 *
 * Each group gets its own bridge. The hub remembers the last diagram it was
 * given so it can replay it to a canvas that opens later, which means tests
 * sharing one bridge would silently inherit each other's diagrams.
 */
function withBridge() {
  const context = {
    bridge: undefined as unknown as Bridge,
    claude: undefined as unknown as Client,
  };

  before(async () => {
    // Port 0: never clash with a bridge the developer is running.
    context.bridge = await startBridge(0);
    context.claude = new Client({ name: "test", version: "0" });
    await context.claude.connect(
      new StreamableHTTPClientTransport(new URL(context.bridge.mcpUrl)),
    );
  });

  after(async () => {
    await context.claude.close();
    await context.bridge.close();
  });

  return {
    get bridge() {
      return context.bridge;
    },
    /** Tool results are text blocks; tests want the words and the payload. */
    async call(name: string, args: Record<string, unknown> = {}) {
      const result = await context.claude.callTool({ name, arguments: args });
      const blocks = textBlocks(result);
      const parsed = () =>
        JSON.parse(blocks[blocks.length - 1] ?? "") as {
          baseVersion: number | null;
          level?: { canvasId: string; path: string[] };
          levels?: {
            canvasId: string;
            parent: { canvasId: string; nodeId: string } | null;
            nodes: number;
            labels: string[];
            more?: number;
          }[];
          omitted?: number;
          canvas: CanvasSchema;
        };
      return {
        text: blocks.join("\n"),
        isError: result.isError === true,
        canvas: () => parsed().canvas,
        baseVersion: () => parsed().baseVersion,
        level: () => parsed().level,
        levels: () => parsed().levels ?? [],
        omitted: () => parsed().omitted,
      };
    },
    tools() {
      return context.claude.listTools();
    },
  };
}

const DIAGRAM = {
  nodes: [
    { id: "customers", label: "Customers", x: 0, y: 0 },
    { id: "orders", label: "Orders", x: 300, y: 0 },
  ],
  edges: [{ id: "rel", from: "customers", to: "orders", label: "bire-çok", directed: false }],
};

describe("the tools Claude sees", () => {
  const ctx = withBridge();

  it("offers exactly two tools", async () => {
    const { tools } = await ctx.tools();

    assert.deepEqual(tools.map((tool) => tool.name).sort(), ["get_canvas", "render_canvas"]);
  });

  it("carries the empty-hint contract on both tools, each through its own channel", async () => {
    const { tools } = await ctx.tools();
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    // Reading a canvas: the contract is in the description, and repeated in the
    // payload the tool returns (covered separately below).
    assert.match(byName.get("get_canvas")?.description ?? "", /empty `hint` is NOT missing data/);

    // Writing a canvas: it belongs on the `hint` field itself, where Claude reads
    // it while filling the argument in.
    assert.match(
      JSON.stringify(byName.get("render_canvas")?.inputSchema),
      /empty `hint` is NOT missing data/,
    );
  });

  it("gates render_canvas on the user asking, in words", async () => {
    const render = (await ctx.tools()).tools.find((tool) => tool.name === "render_canvas");

    assert.match(render?.description ?? "", /Never call it on your own initiative/);
  });

  it("tells Claude to read before changing, and never to render from memory", async () => {
    const render = (await ctx.tools()).tools.find((tool) => tool.name === "render_canvas");

    assert.match(render?.description ?? "", /call `get_canvas` first/);
    assert.match(render?.description ?? "", /Never render a diagram you\s+are recalling/);
  });

  it("explains an empty result as nobody having opened the canvas", async () => {
    const result = await ctx.call("get_canvas");

    assert.match(result.text, /No canvas has been open yet/);
    assert.deepEqual(result.canvas(), emptyCanvas());
    assert.equal(result.baseVersion(), null);
  });

  it("reports its own identity on /health", async () => {
    const response = await fetch(`${ctx.bridge.url}/health`);
    const body = (await response.json()) as { product: string; canvases: number };

    assert.equal(body.product, PRODUCT);
    assert.equal(body.canvases, 0);
  });

  it("tells Claude to point the user at the canvas when none is open", async () => {
    const { text } = await ctx.call("render_canvas", {
      nodes: [{ id: "a", label: "A", x: 0, y: 0 }],
    });

    assert.match(text, /No canvas is open/);
    assert.ok(text.includes(ctx.bridge.url), `expected the canvas URL in: ${text}`);
  });

  it("arranges a diagram that arrives without any coordinates", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello
    await waitFor(async () => canvas.level);

    await ctx.call("render_canvas", {
      nodes: [
        { id: "gateway", label: "gateway-service" },
        { id: "auth", label: "auth-service" },
        { id: "user", label: "user-service" },
        { id: "db", label: "Veritabanı" },
      ],
      edges: [
        { id: "g-a", from: "gateway", to: "auth", directed: true },
        { id: "g-u", from: "gateway", to: "user", directed: true },
        { id: "a-db", from: "auth", to: "db", directed: false },
        { id: "u-db", from: "user", to: "db", directed: false },
      ],
    });

    // The draw travels over the websocket, so wait for the canvas to have it.
    const drawn = await waitFor(async () =>
      canvas.schema.nodes.length === 4 ? canvas.schema.nodes : undefined,
    );

    // Not a pile at the origin, and nothing on top of anything else.
    assert.equal(new Set(drawn.map((node) => `${node.x},${node.y}`)).size, 4);
    for (const a of drawn) {
      for (const b of drawn) {
        if (a.id === b.id) continue;
        assert.ok(
          Math.abs(a.x - b.x) >= 200 || Math.abs(a.y - b.y) >= 100,
          `${a.id} and ${b.id} are on top of each other`,
        );
      }
    }

    // And the flow reads downwards: what an arrow points at sits below its source.
    const at = (id: string) => drawn.find((node) => node.id === id);
    assert.ok((at("auth")?.y ?? 0) > (at("gateway")?.y ?? 0));
    assert.ok((at("db")?.y ?? 0) > (at("auth")?.y ?? 0));

    canvas.close();
  });

  it("ignores coordinates it is given, because the arrangement is the bridge's", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    await waitFor(async () => canvas.level);

    await ctx.call("render_canvas", {
      nodes: [
        { id: "a", label: "A", x: 9000, y: 9000 },
        { id: "b", label: "B", x: 9000, y: 9000 },
      ],
      edges: [{ id: "e", from: "a", to: "b", directed: true }],
    });

    const drawn = await waitFor(async () =>
      canvas.schema.nodes.length === 2 ? canvas.schema.nodes : undefined,
    );
    for (const node of drawn) {
      assert.notEqual(node.x, 9000, `${node.id} kept a position it should not have`);
    }

    canvas.close();
  });

  it("tells Claude not to send coordinates at all", async () => {
    const render = (await ctx.tools()).tools.find((tool) => tool.name === "render_canvas");

    assert.match(render?.description ?? "", /do not send `x`\/`y`/);
    assert.match(JSON.stringify(render?.inputSchema), /LEAVE THIS OUT/);
  });

  it("rejects a diagram whose edge points at a node that does not exist", async () => {
    const result = await ctx.call("render_canvas", {
      nodes: [{ id: "a", label: "A", x: 0, y: 0 }],
      edges: [{ id: "e", from: "a", to: "ghost", directed: true }],
    });

    assert.ok(result.isError);
    assert.match(result.text, /not a node id/);
  });
});

describe("pushing a diagram to the canvas", () => {
  const ctx = withBridge();

  it("greets a canvas and sends it what Claude renders", async () => {
    const canvas = await openCanvas(ctx.bridge);
    assert.deepEqual(await canvas.next(), { type: "hello", version: CANVAS_VERSION });

    const drawn = await ctx.call("render_canvas", DIAGRAM);
    assert.match(drawn.text, /Sent to the canvas/);

    const message = await canvas.next();
    assert.equal(message.type, "draw");
    if (message.type !== "draw") return;
    assert.equal(message.schema.nodes.length, 2);
    assert.equal(message.schema.edges[0]?.label, "bire-çok");
    assert.equal(message.schema.edges[0]?.directed, false);

    canvas.close();
  });

  it("tells a canvas opened afterwards which level it is on, and replays it", async () => {
    const late = await openCanvas(ctx.bridge);

    assert.equal((await late.next()).type, "hello");
    const level = await late.waitForLevel("root");

    assert.deepEqual(level.trail, [{ canvasId: "root", label: "Root" }]);
    assert.equal(late.schema.nodes.length, 2);

    late.close();
  });
});

describe("reading the live canvas", () => {
  const ctx = withBridge();

  it("asks the open canvas rather than serving a snapshot", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello

    canvas.setCanvas(oneBox("first", 10, 20));
    const first = await ctx.call("get_canvas");
    assert.match(first.text, /what is on it right now/);
    assert.equal(first.canvas().nodes[0]?.id, "first");
    assert.equal(first.baseVersion(), canvas.revision);

    // The user moves things. A second read must see the change, not the first answer.
    canvas.setCanvas(oneBox("second", 999, 999));
    const second = await ctx.call("get_canvas");
    assert.equal(second.canvas().nodes[0]?.id, "second");
    assert.equal(second.canvas().nodes[0]?.x, 999);
    assert.notEqual(second.baseVersion(), first.baseVersion());

    assert.equal(canvas.reads, 2, "each get_canvas should ask the canvas exactly once");
    canvas.close();
  });

  it("passes on what the canvas holds but the schema cannot carry", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    canvas.setCanvas(oneBox("a", 0, 0), ["1 arrow is not attached to a box at both ends"]);

    assert.match((await ctx.call("get_canvas")).text, /cannot carry: 1 arrow is not attached/);

    canvas.close();
  });

  it("warns loudly when it is falling back to a canvas that is no longer open", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    canvas.setCanvas(oneBox("remembered", 1, 2));
    await ctx.call("get_canvas");

    await canvas.closeAndWait();

    const stale = await ctx.call("get_canvas");
    assert.match(stale.text, /WARNING: no canvas is open/);
    assert.match(stale.text, /may not match what the user is looking at/);
    assert.equal(stale.canvas().nodes[0]?.id, "remembered");
  });
});

describe("a render built on a stale reading", () => {
  const ctx = withBridge();

  it("is refused, and hands back the canvas as it is now", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    canvas.setCanvas(oneBox("box", 10, 10));

    const read = await ctx.call("get_canvas");
    const baseVersion = read.baseVersion();

    // The user drags the box while Claude is thinking.
    canvas.setCanvas(oneBox("box", 500, 400));

    const rejected = await ctx.call("render_canvas", {
      ...oneBox("box", 10, 10),
      baseVersion,
    });

    assert.ok(rejected.isError);
    assert.match(rejected.text, /canvas "root" has changed since you read it/);
    assert.match(rejected.text, new RegExp(`baseVersion ${baseVersion}`));
    assert.equal(rejected.canvas().nodes[0]?.x, 500, "the current canvas comes back");
    assert.equal(rejected.baseVersion(), canvas.revision);
  });

  it("goes through once it is based on the current reading", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    canvas.setCanvas(oneBox("box", 500, 400));

    const read = await ctx.call("get_canvas");
    const accepted = await ctx.call("render_canvas", {
      ...oneBox("box", 500, 401),
      baseVersion: read.baseVersion(),
    });

    assert.ok(!accepted.isError);
    assert.match(accepted.text, /Sent to the canvas/);

    // Drawing changed the canvas, so the same reading cannot be used twice.
    const reused = await ctx.call("render_canvas", {
      ...oneBox("box", 500, 402),
      baseVersion: read.baseVersion(),
    });
    assert.ok(reused.isError);

    canvas.close();
  });

  it("draws without a baseVersion, which is how a new diagram is made", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();

    const result = await ctx.call("render_canvas", DIAGRAM);

    assert.ok(!result.isError);
    assert.match(result.text, /Sent to the canvas/);

    canvas.close();
  });
});

describe("adding to a diagram the user has arranged", () => {
  const ctx = withBridge();

  const twoBoxes = {
    nodes: [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ],
    edges: [{ id: "a-b", from: "a", to: "b", directed: true }],
  };

  /** A canvas showing two boxes, one of which the user has dragged somewhere. */
  async function withMovedBox() {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello
    await waitFor(async () => canvas.level);

    await ctx.call("render_canvas", twoBoxes);
    await waitFor(async () => (canvas.schema.nodes.length === 2 ? true : undefined));

    // The user drags A off to a corner of their own choosing.
    canvas.setCanvas({
      nodes: canvas.schema.nodes.map((node) =>
        node.id === "a" ? { ...node, x: 1500, y: 900 } : node,
      ),
      edges: canvas.schema.edges,
    });

    return canvas;
  }

  it("leaves a box the user moved exactly where they put it", async () => {
    const canvas = await withMovedBox();
    const before = canvas.schema.nodes.find((node) => node.id === "b");

    await ctx.call("render_canvas", {
      nodes: [...twoBoxes.nodes, { id: "c", label: "C" }],
      edges: [...twoBoxes.edges, { id: "b-c", from: "b", to: "c", directed: true }],
    });

    const drawn = await waitFor(async () =>
      canvas.schema.nodes.length === 3 ? canvas.schema.nodes : undefined,
    );
    const at = (id: string) => drawn.find((node) => node.id === id);

    assert.deepEqual({ x: at("a")?.x, y: at("a")?.y }, { x: 1500, y: 900 }, "the drag survived");
    assert.deepEqual(
      { x: at("b")?.x, y: at("b")?.y },
      { x: before?.x, y: before?.y },
      "and so did the box nobody touched",
    );
    assert.ok(at("c"), "the new box arrived");

    canvas.close();
  });

  it("does not put the new box on top of one that was already there", async () => {
    const canvas = await withMovedBox();

    await ctx.call("render_canvas", {
      nodes: [...twoBoxes.nodes, { id: "c", label: "C" }],
      edges: [...twoBoxes.edges, { id: "b-c", from: "b", to: "c", directed: true }],
    });

    const drawn = await waitFor(async () =>
      canvas.schema.nodes.length === 3 ? canvas.schema.nodes : undefined,
    );

    for (const a of drawn) {
      for (const b of drawn) {
        if (a.id === b.id) continue;
        assert.ok(
          Math.abs(a.x - b.x) >= 200 || Math.abs(a.y - b.y) >= 100,
          `${a.id} and ${b.id} are on top of each other`,
        );
      }
    }

    canvas.close();
  });

  it("rearranges everything only when asked to tidy up", async () => {
    const canvas = await withMovedBox();

    await ctx.call("render_canvas", { ...twoBoxes, relayout: true });

    const drawn = await waitFor(async () =>
      canvas.schema.nodes.find((node) => node.id === "a")?.x !== 1500
        ? canvas.schema.nodes
        : undefined,
    );

    const a = drawn.find((node) => node.id === "a");
    const b = drawn.find((node) => node.id === "b");
    assert.ok(a && b);
    assert.notEqual(a.x, 1500, "the tidy-up moved the box that had been dragged");
    assert.ok(b.y > a.y, "and put the diagram back in order");

    canvas.close();
  });

  it("says a level is too crowded to read, rather than drawing a wall", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    await waitFor(async () => canvas.level);

    const many = Array.from({ length: 30 }, (_, index) => ({
      id: `n${index}`,
      label: `service-${index}`,
    }));
    const crowded = await ctx.call("render_canvas", {
      nodes: many,
      edges: many.slice(1).map((node, index) => ({
        id: `e${index}`,
        from: "n0",
        to: node.id,
        directed: true,
      })),
      relayout: true,
    });

    assert.match(crowded.text, /30 boxes, which is more than fits on a screen/);
    assert.match(crowded.text, /an inside of their own with `parent`/);

    canvas.close();
  });

  it("says in the tool description that a tidy-up moves the user's boxes", async () => {
    const render = (await ctx.tools()).tools.find((tool) => tool.name === "render_canvas");

    assert.match(JSON.stringify(render?.inputSchema), /moves boxes they may have placed/);
  });
});

describe("the map of every level, on every reading", () => {
  const ctx = withBridge();

  it("lists the one level there is, and says nothing about others", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello
    await waitFor(async () => canvas.level);
    canvas.setCanvas(DIAGRAM);

    const read = await ctx.call("get_canvas");

    assert.deepEqual(read.levels(), [
      { canvasId: "root", parent: null, nodes: 2, labels: ["Customers", "Orders"] },
    ]);
    assert.ok(!read.text.includes("levels in all"), "one level is not a tree worth mentioning");

    canvas.close();
  });

  it("shows a level Claude has never read, with what is on it", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    await waitFor(async () => canvas.level);
    canvas.setCanvas(DIAGRAM);

    const opened = await ctx.call("render_canvas", {
      nodes: [
        { id: "lines", label: "Order lines" },
        { id: "shipping", label: "Shipping" },
      ],
      edges: [{ id: "s", from: "lines", to: "shipping", directed: true }],
      parent: { canvasId: "root", nodeId: "orders" },
    });
    const childId = /canvasId "([^"]+)"/.exec(opened.text)?.[1] ?? "";

    // Read the ROOT. The child is not what is being read, and it still shows up.
    const read = await ctx.call("get_canvas", { canvasId: "root" });
    const child = read.levels().find((level) => level.canvasId === childId);

    assert.ok(child, `the child level is missing from ${JSON.stringify(read.levels())}`);
    assert.deepEqual(child.parent, { canvasId: "root", nodeId: "orders" });
    assert.deepEqual(child.labels, ["Order lines", "Shipping"]);
    assert.equal(child.nodes, 2);

    canvas.close();
  });

  it("carries names, not contents, so it stays cheap", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    await waitFor(async () => canvas.level);

    await ctx.call("render_canvas", {
      nodes: [
        {
          id: "auth",
          label: "Auth",
          hint: { paths: ["src/secret-path"], note: "a long remark nobody needs in an index" },
        },
      ],
      edges: [],
    });

    const read = await ctx.call("get_canvas");
    const index = JSON.stringify(read.levels());

    assert.ok(index.includes("Auth"), "the label is the point");
    assert.ok(!index.includes("src/secret-path"), "hints do not travel");
    assert.ok(!index.includes("nobody needs"), "notes do not travel");

    canvas.close();
  });

  it("points at the rest of the diagram in words, not just in the payload", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    await waitFor(async () => canvas.level);
    canvas.setCanvas(DIAGRAM);

    await ctx.call("render_canvas", {
      nodes: [{ id: "lines", label: "Order lines" }],
      edges: [],
      parent: { canvasId: "root", nodeId: "orders" },
    });

    const read = await ctx.call("get_canvas", { canvasId: "root" });

    assert.match(read.text, /diagram has 2 levels in all/);
    assert.match(read.text, /call `get_canvas` with its `canvasId`/);

    canvas.close();
  });

  it("says what the map is for, in the tool description", async () => {
    const get = (await ctx.tools()).tools.find((tool) => tool.name === "get_canvas");

    assert.match(get?.description ?? "", /ALL LEVELS/);
    assert.match(get?.description ?? "", /structural\s+awareness, not contents/);
    assert.match(get?.description ?? "", /call this again with\s+its `canvasId`/);
    // The map is abridged, and a reader who does not know that will draw the
    // wrong conclusion from a name that is not in it.
    assert.match(get?.description ?? "", /abridged on purpose/);
    assert.match(get?.description ?? "", /not a box that is missing/);
  });

  it("writes the map one level to a line, which is how it is read", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    await waitFor(async () => canvas.level);
    canvas.setCanvas(DIAGRAM);

    await ctx.call("render_canvas", {
      nodes: [{ id: "lines", label: "Order lines" }],
      edges: [],
      parent: { canvasId: "root", nodeId: "orders" },
    });

    const read = await ctx.call("get_canvas", { canvasId: "root" });
    const payload = read.text.slice(read.text.indexOf("{"));

    // Both levels on one line each, rather than spread over six lines apiece.
    assert.match(payload, /"levels": \[\n {4}\{"canvasId": ?"root"/);
    assert.equal(read.levels().length, 2, "and it still parses as JSON");

    canvas.close();
  });

});

describe("the blind spot: what the user changed while Claude was not looking", () => {
  const ctx = withBridge();

  /** Root with `orders` opened up and a diagram drawn inside it. */
  async function withChild() {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello
    const onOpen = await waitFor(async () => canvas.level);
    if (onOpen.canvasId !== "root") {
      canvas.enter("root");
      await canvas.waitForLevel("root");
    }
    canvas.setCanvas(DIAGRAM);

    const opened = await ctx.call("render_canvas", {
      nodes: [{ id: "lines", label: "Order lines" }],
      edges: [],
      parent: { canvasId: "root", nodeId: "orders" },
    });
    const childId = /canvasId "([^"]+)"/.exec(opened.text)?.[1] ?? "";
    assert.notEqual(childId, "");

    return { canvas, childId };
  }

  it("shows the child as the user left it, not as Claude drew it", async () => {
    const { canvas, childId } = await withChild();

    // The user steps in, adds a box of their own, and comes back out. Claude is
    // told none of this: no Send, no message, nothing.
    canvas.enter(childId);
    await canvas.waitForLevel(childId);
    canvas.setCanvas({
      nodes: [
        { id: "lines", label: "Order lines" },
        { id: "returns", label: "Returns — needs designing" },
      ],
      edges: [],
    });
    canvas.enter("root");
    await canvas.waitForLevel("root");

    // Claude comes back to the ROOT and reads it, as it would to answer any
    // ordinary question about the diagram.
    const read = await ctx.call("get_canvas");
    assert.equal(read.level()?.canvasId, "root", "reading the top level, as before");

    const child = read.levels().find((level) => level.canvasId === childId);
    assert.ok(child, "the child is on the map");
    assert.equal(child.nodes, 2, "and the map has the box the user added");
    assert.deepEqual(child.labels, ["Order lines", "Returns — needs designing"]);

    canvas.close();
  });

  it("lets Claude pull that level in full, once the map says it is worth reading", async () => {
    const { canvas, childId } = await withChild();

    canvas.enter(childId);
    await canvas.waitForLevel(childId);
    canvas.setCanvas({
      nodes: [
        { id: "lines", label: "Order lines" },
        { id: "returns", label: "Returns" },
      ],
      edges: [{ id: "l-r", from: "lines", to: "returns", label: "iade", directed: true }],
    });
    canvas.enter("root");
    await canvas.waitForLevel("root");

    // What the map showed by name, the follow-up read gives in full.
    const inside = await ctx.call("get_canvas", { canvasId: childId });

    assert.deepEqual(
      inside.canvas().nodes.map((node) => node.id),
      ["lines", "returns"],
    );
    assert.equal(inside.canvas().edges[0]?.label, "iade", "edges only come with the real read");
    assert.match(inside.text, /inside of "Orders"/);

    canvas.close();
  });

  it("keeps the map current when the user deletes something down there", async () => {
    const { canvas, childId } = await withChild();

    canvas.enter(childId);
    await canvas.waitForLevel(childId);
    canvas.setCanvas({ nodes: [], edges: [] });
    canvas.enter("root");
    await canvas.waitForLevel("root");

    const child = (await ctx.call("get_canvas")).levels().find((l) => l.canvasId === childId);

    assert.ok(child, "an emptied level is still a level");
    assert.equal(child.nodes, 0);
    assert.deepEqual(child.labels, []);

    canvas.close();
  });

  it("does not need the user to press Send for any of this", async () => {
    const { canvas, childId } = await withChild();

    canvas.enter(childId);
    await canvas.waitForLevel(childId);
    canvas.setCanvas({ nodes: [{ id: "quiet", label: "Nobody sent this" }], edges: [] });
    canvas.enter("root");
    await canvas.waitForLevel("root");

    // Stepping away is what recorded it — the bridge reads the level being left.
    const child = (await ctx.call("get_canvas")).levels().find((l) => l.canvasId === childId);
    assert.deepEqual(child?.labels, ["Nobody sent this"]);

    canvas.close();
  });

  it("still shows the child while the user is standing inside it", async () => {
    const { canvas, childId } = await withChild();

    canvas.enter(childId);
    await canvas.waitForLevel(childId);

    // Reading from inside: the map covers the level above as well as this one.
    const read = await ctx.call("get_canvas");

    assert.equal(read.level()?.canvasId, childId);
    assert.deepEqual(
      read.levels().map((level) => level.canvasId),
      ["root", childId],
      "the map is of the diagram, not of where you happen to be",
    );

    canvas.enter("root");
    await canvas.waitForLevel("root");
    canvas.close();
  });
});

describe("the map of a diagram nobody has drawn", () => {
  // Its own bridge: the group above leaves a diagram behind, and "nothing has
  // been drawn" has to mean nothing.
  const ctx = withBridge();

  it("still comes with a reading, because the map is part of one", async () => {
    const empty = await ctx.call("get_canvas");

    assert.deepEqual(empty.canvas().nodes, []);
    assert.deepEqual(empty.levels(), [
      { canvasId: "root", parent: null, nodes: 0, labels: [] },
    ]);
  });
});

describe("a box with a canvas of its own", () => {
  const ctx = withBridge();

  const inside = {
    nodes: [
      { id: "order-lines", label: "Order lines", x: 0, y: 0 },
      { id: "shipping", label: "Shipping", x: 300, y: 0 },
    ],
    edges: [{ id: "ships", from: "order-lines", to: "shipping", directed: true }],
  };

  /** The bridge names the level in its answer; that is how Claude learns the id. */
  function canvasIdIn(text: string): string {
    const found = /canvasId "([^"]+)"/.exec(text);
    assert.ok(found, `expected a canvasId in: ${text}`);
    return found[1] ?? "";
  }

  it("opens the inside on request, attaches it to the box, and puts the schema there", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello

    canvas.setCanvas(DIAGRAM);
    const opened = await ctx.call("render_canvas", {
      ...inside,
      parent: { canvasId: "root", nodeId: "orders" },
    });

    assert.ok(!opened.isError);
    assert.match(opened.text, /Opened a canvas inside "Orders" and drew there/);
    const childId = canvasIdIn(opened.text);

    // The box on the parent level now says it has an inside — in the bridge's
    // record and on the user's screen, which is where the click will come from.
    const parent = await ctx.call("get_canvas", { canvasId: "root" });
    const box = parent.canvas().nodes.find((node) => node.id === "orders");
    assert.equal(box?.childCanvasId, childId);
    assert.equal(
      parent.canvas().nodes.find((node) => node.id === "customers")?.childCanvasId,
      undefined,
      "only the box that was opened gets an inside",
    );

    // And the diagram really is in the new level, not on the parent.
    const child = await ctx.call("get_canvas", { canvasId: childId });
    assert.deepEqual(
      child.canvas().nodes.map((node) => node.id),
      ["order-lines", "shipping"],
    );
    assert.equal(parent.canvas().nodes.length, 2, "the parent level is left as it was");

    canvas.close();
  });

  it("reuses the inside a box already has instead of stranding it", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    canvas.setCanvas(DIAGRAM);

    const first = await ctx.call("render_canvas", {
      ...inside,
      parent: { canvasId: "root", nodeId: "customers" },
    });
    const again = await ctx.call("render_canvas", {
      nodes: [{ id: "profiles", label: "Profiles", x: 0, y: 0 }],
      parent: { canvasId: "root", nodeId: "customers" },
    });

    assert.match(again.text, /reusing the canvas it already had/);
    assert.equal(canvasIdIn(again.text), canvasIdIn(first.text));

    canvas.close();
  });

  it("never draws over a level because a box on it claims to contain it", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    canvas.setCanvas(DIAGRAM);

    const opened = await ctx.call("render_canvas", {
      ...inside,
      parent: { canvasId: "root", nodeId: "orders" },
    });
    const childId = canvasIdIn(opened.text);

    // The child arrives holding a box that points at the child itself.
    canvas.enter(childId);
    await canvas.waitForLevel(childId);
    canvas.pressSend(
      canvasSchema.parse({
        nodes: [{ id: "order-lines", label: "Order lines", x: 0, y: 0, childCanvasId: childId }],
      }),
    );

    const child = await waitFor(async () => {
      const result = await ctx.call("get_canvas", { canvasId: childId });
      return result.canvas().nodes.length === 1 ? result : undefined;
    });
    assert.equal(
      child.canvas().nodes[0]?.childCanvasId,
      undefined,
      "the loop is not stored, so no box offers a way into the level it is already on",
    );

    // And asking to open that box gives it a canvas of its own rather than
    // redrawing the level it sits on.
    const reopened = await ctx.call("render_canvas", {
      nodes: [{ id: "column", label: "status", x: 0, y: 0 }],
      parent: { canvasId: childId, nodeId: "order-lines" },
    });
    assert.notEqual(canvasIdIn(reopened.text), childId);
    assert.equal(
      (await ctx.call("get_canvas", { canvasId: childId })).canvas().nodes[0]?.id,
      "order-lines",
      "the level itself was left alone",
    );

    canvas.enter("root");
    await canvas.waitForLevel("root");
    canvas.close();
  });

  it("says a render landed out of sight rather than claiming it appeared", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    canvas.setCanvas(DIAGRAM);

    const opened = await ctx.call("render_canvas", {
      ...inside,
      parent: { canvasId: "root", nodeId: "orders" },
    });
    const redrawn = await ctx.call("render_canvas", {
      nodes: [{ id: "order-lines", label: "Order lines", x: 40, y: 40 }],
      canvasId: canvasIdIn(opened.text),
    });

    assert.ok(!redrawn.isError);
    assert.match(redrawn.text, /not the level the user is looking at/);

    canvas.close();
  });

  it("keeps staleness per level, so a baseVersion from one never passes on another", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    canvas.setCanvas(DIAGRAM);

    const opened = await ctx.call("render_canvas", {
      ...inside,
      parent: { canvasId: "root", nodeId: "orders" },
    });
    const childId = canvasIdIn(opened.text);

    const root = await ctx.call("get_canvas");
    const rejected = await ctx.call("render_canvas", {
      nodes: [{ id: "order-lines", label: "Order lines", x: 0, y: 0 }],
      canvasId: childId,
      baseVersion: root.baseVersion(),
    });

    assert.ok(rejected.isError);
    assert.match(rejected.text, new RegExp(`canvas "${childId}" has changed`));

    // The child's own baseVersion is the one that works.
    const child = await ctx.call("get_canvas", { canvasId: childId });
    const accepted = await ctx.call("render_canvas", {
      nodes: [{ id: "order-lines", label: "Order lines", x: 0, y: 0 }],
      canvasId: childId,
      baseVersion: child.baseVersion(),
    });
    assert.ok(!accepted.isError, accepted.text);

    canvas.close();
  });

  it("refuses a level or a box that does not exist, and names the levels that do", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    canvas.setCanvas(DIAGRAM);

    const unknownRead = await ctx.call("get_canvas", { canvasId: "cnv_made_up" });
    assert.ok(unknownRead.isError);
    assert.match(unknownRead.text, /No canvas with id "cnv_made_up"\. Known canvases: root/);

    const unknownDraw = await ctx.call("render_canvas", {
      ...oneBox("a", 0, 0),
      canvasId: "cnv_made_up",
    });
    assert.ok(unknownDraw.isError);
    assert.match(unknownDraw.text, /Not drawn: No canvas with id "cnv_made_up"/);

    const unknownBox = await ctx.call("render_canvas", {
      ...oneBox("a", 0, 0),
      parent: { canvasId: "root", nodeId: "ghost" },
    });
    assert.ok(unknownBox.isError);
    assert.match(unknownBox.text, /has no node "ghost"/);

    const both = await ctx.call("render_canvas", {
      ...oneBox("a", 0, 0),
      canvasId: "root",
      parent: { canvasId: "root", nodeId: "orders" },
    });
    assert.ok(both.isError);
    assert.match(both.text, /not both/);

    canvas.close();
  });

  it("reads an empty inside as empty on purpose, not as a failure", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next();
    canvas.setCanvas(DIAGRAM);

    const opened = await ctx.call("render_canvas", {
      nodes: [],
      parent: { canvasId: "root", nodeId: "orders" },
    });
    const empty = await ctx.call("get_canvas", { canvasId: canvasIdIn(opened.text) });

    assert.ok(!empty.isError);
    assert.match(empty.text, /nothing has been drawn in it yet/);
    assert.deepEqual(empty.canvas(), emptyCanvas());

    canvas.close();
  });
});

describe("stepping in and out of levels", () => {
  const ctx = withBridge();

  const inside = {
    nodes: [{ id: "order-lines", label: "Order lines", x: 0, y: 0 }],
  };

  /**
   * Sets up a canvas showing the root, with one box that has an inside.
   *
   * The viewed level belongs to the session, not to the socket, so a canvas
   * opening here inherits wherever the previous test left the bridge — which is
   * exactly what a second tab would see. Stepping back to the root is therefore
   * part of the setup rather than something to assume.
   */
  async function withChild() {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello
    const onOpen = await waitFor(async () => canvas.level);
    if (onOpen.canvasId !== "root") {
      canvas.enter("root");
      await canvas.waitForLevel("root");
    }
    canvas.setCanvas(DIAGRAM);

    const opened = await ctx.call("render_canvas", {
      ...inside,
      parent: { canvasId: "root", nodeId: "orders" },
    });
    const childId = /canvasId "([^"]+)"/.exec(opened.text)?.[1] ?? "";
    assert.notEqual(childId, "");

    return { canvas, childId };
  }

  it("swaps the canvas to the level the user steps into, with a breadcrumb", async () => {
    const { canvas, childId } = await withChild();

    canvas.enter(childId);
    const level = await canvas.waitForLevel(childId);

    assert.deepEqual(level.trail, [
      { canvasId: "root", label: "Root" },
      { canvasId: childId, label: "Orders" },
    ]);
    assert.deepEqual(
      canvas.schema.nodes.map((node) => node.id),
      ["order-lines"],
      "the canvas now shows the inside, not the level it came from",
    );

    canvas.close();
  });

  it("says which level a reading came from, so \"this\" is never ambiguous", async () => {
    const { canvas, childId } = await withChild();

    const root = await ctx.call("get_canvas");
    assert.match(root.text, /This is the top level of the diagram/);
    assert.deepEqual(root.level(), { canvasId: "root", path: ["Root"] });

    canvas.enter(childId);
    await canvas.waitForLevel(childId);

    const child = await ctx.call("get_canvas");
    assert.match(child.text, /This is the inside of "Orders" \(Root › Orders\)/);
    assert.deepEqual(child.level(), { canvasId: childId, path: ["Root", "Orders"] });

    // Reading a level the user is not on names that level, not the one on screen.
    const fromAbove = await ctx.call("get_canvas", { canvasId: "root" });
    assert.equal(fromAbove.level()?.canvasId, "root");

    canvas.close();
  });

  it("makes that level the one Claude reads and draws on, with no argument", async () => {
    const { canvas, childId } = await withChild();

    canvas.enter(childId);
    await canvas.waitForLevel(childId);

    const read = await ctx.call("get_canvas");
    assert.match(read.text, /what is on it right now/);
    assert.deepEqual(
      read.canvas().nodes.map((node) => node.id),
      ["order-lines"],
    );

    const drawn = await ctx.call("render_canvas", {
      nodes: [{ id: "order-lines", label: "Order lines" }],
      edges: [],
      baseVersion: read.baseVersion(),
    });
    assert.match(drawn.text, /Sent to the canvas/);
    assert.deepEqual(
      canvas.schema.nodes.map((node) => node.id),
      ["order-lines"],
    );

    // The root is untouched: a render aimed at the level in view stays there.
    const root = await ctx.call("get_canvas", { canvasId: "root" });
    assert.equal(root.canvas().nodes.length, 2);

    canvas.close();
  });

  it("records the level being left, so stepping back finds it as it was", async () => {
    const { canvas, childId } = await withChild();

    // The user drags a box on the root, without pressing Send, then steps inside.
    const moved = {
      ...DIAGRAM,
      nodes: DIAGRAM.nodes.map((node) =>
        node.id === "customers" ? { ...node, x: 777, y: 888 } : node,
      ),
    };
    canvas.setCanvas({
      ...moved,
      nodes: moved.nodes.map((node) =>
        node.id === "orders" ? { ...node, childCanvasId: childId } : node,
      ),
    });

    canvas.enter(childId);
    await canvas.waitForLevel(childId);
    canvas.enter("root");
    await canvas.waitForLevel("root");

    const box = canvas.schema.nodes.find((node) => node.id === "customers");
    assert.equal(box?.x, 777, "the move made before stepping away came back");
    assert.equal(
      canvas.schema.nodes.find((node) => node.id === "orders")?.childCanvasId,
      childId,
      "and the box still has its inside",
    );

    canvas.close();
  });

  it("files a Send under the level the user was looking at", async () => {
    const { canvas, childId } = await withChild();

    canvas.enter(childId);
    await canvas.waitForLevel(childId);

    const byHand = canvasSchema.parse({
      nodes: [{ id: "order-lines", label: "Order lines", x: 5, y: 5 }],
      notes: [{ id: "mine", text: "these are the columns", target: "order-lines", x: 0, y: 200 }],
    });
    canvas.pressSend(byHand);

    const child = await waitFor(async () => {
      const result = await ctx.call("get_canvas", { canvasId: childId });
      return result.canvas().notes.length === 1 ? result : undefined;
    });
    assert.deepEqual(child.canvas(), byHand);

    const root = await ctx.call("get_canvas", { canvasId: "root" });
    assert.equal(root.canvas().nodes.length, 2, "the root did not take the child's diagram");
    assert.deepEqual(root.canvas().notes, []);
    assert.match(
      root.text,
      /looking at a different level, so nothing here can be changing/,
      "a level nobody is on is reported as settled, not as a canvas that failed to answer",
    );
    assert.ok(!root.text.includes("no canvas is open"));

    canvas.close();
  });

  it("keeps a canvas that has moved on out of the level it was asked about", async () => {
    const { canvas, childId } = await withChild();

    // The canvas is on the root as far as the bridge knows, but answers for the
    // child — what a read caught mid-navigation looks like.
    canvas.setCanvas({ nodes: [{ id: "order-lines", label: "Order lines", x: 11, y: 22 }] });
    canvas.pretendShowing(childId);

    const read = await ctx.call("get_canvas");

    assert.match(read.text, /WARNING: no canvas is open/, "not passed off as a live root reading");
    assert.equal(read.canvas().nodes.length, 2, "the root keeps the diagram it had");
    assert.equal(
      (await ctx.call("get_canvas", { canvasId: childId })).canvas().nodes[0]?.x,
      11,
      "and the answer is kept where it actually belongs",
    );

    canvas.pretendShowing("root");
    canvas.close();
  });

  it("ignores a Send stamped with a level that does not exist", async () => {
    const { canvas } = await withChild();

    canvas.pressSend(canvasSchema.parse(oneBox("ghost-level", 0, 0)), "cnv_not_a_level");
    await new Promise((resolve) => setTimeout(resolve, 100));

    const root = await ctx.call("get_canvas", { canvasId: "root" });
    assert.equal(root.canvas().nodes.length, 2, "nothing was filed under the root instead");

    canvas.close();
  });

  it("goes more than one level deep, since levels are linked and not nested", async () => {
    const { canvas, childId } = await withChild();

    canvas.enter(childId);
    await canvas.waitForLevel(childId);

    const deeper = await ctx.call("render_canvas", {
      nodes: [{ id: "column", label: "status column", x: 0, y: 0 }],
      parent: { canvasId: childId, nodeId: "order-lines" },
    });
    const grandChildId = /canvasId "([^"]+)"/.exec(deeper.text)?.[1] ?? "";

    canvas.enter(grandChildId);
    const level = await canvas.waitForLevel(grandChildId);

    assert.deepEqual(
      level.trail.map((step) => step.label),
      ["Root", "Orders", "Order lines"],
    );
    assert.match((await ctx.call("get_canvas")).text, /Root › Orders › Order lines/);

    // And back out, one step at a time.
    canvas.enter(childId);
    await canvas.waitForLevel(childId);
    canvas.enter("root");
    await canvas.waitForLevel("root");
    assert.equal(canvas.schema.nodes.length, 2);

    canvas.close();
  });

  it("refuses a level it does not know and re-states where the canvas actually is", async () => {
    const { canvas } = await withChild();

    canvas.enter("cnv_not_a_level");
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.equal(canvas.level?.canvasId, "root");
    assert.equal(
      (await ctx.call("get_canvas")).canvas().nodes.length,
      2,
      "and the canvas is still reading as the root",
    );

    canvas.close();
  });

  it("names a level after the box it is inside, following a rename", async () => {
    const { canvas, childId } = await withChild();

    canvas.setCanvas({
      nodes: [
        { id: "customers", label: "Customers", x: 0, y: 0 },
        { id: "orders", label: "Sipariş", x: 300, y: 0, childCanvasId: childId },
      ],
    });

    canvas.enter(childId);
    const level = await canvas.waitForLevel(childId);

    assert.equal(level.trail[1]?.label, "Sipariş");

    canvas.close();
  });
});

describe("deleting a box that has an inside", () => {
  const ctx = withBridge();

  /** Root showing two boxes, with `orders` opened up and drawn in. */
  async function withOpenedBox() {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello
    const onOpen = await waitFor(async () => canvas.level);
    if (onOpen.canvasId !== "root") {
      canvas.enter("root");
      await canvas.waitForLevel("root");
    }
    canvas.setCanvas(DIAGRAM);

    const opened = await ctx.call("render_canvas", {
      nodes: [{ id: "order-lines", label: "Order lines", x: 0, y: 0 }],
      parent: { canvasId: "root", nodeId: "orders" },
    });
    const childId = /canvasId "([^"]+)"/.exec(opened.text)?.[1] ?? "";

    // The canvas comes back carrying the id the bridge attached, as the real one does.
    canvas.setCanvas({
      ...DIAGRAM,
      nodes: DIAGRAM.nodes.map((node) =>
        node.id === "orders" ? { ...node, childCanvasId: childId } : node,
      ),
    });

    return { canvas, childId };
  }

  it("keeps what was inside, but stops offering a level nobody can reach", async () => {
    const { canvas, childId } = await withOpenedBox();

    // The user deletes the box and sends the canvas without it.
    canvas.pressSend(canvasSchema.parse(oneBox("customers", 0, 0)));
    await waitFor(async () =>
      (await ctx.call("get_canvas")).canvas().nodes.length === 1 ? true : undefined,
    );

    const detached = await ctx.call("get_canvas", { canvasId: childId });
    assert.ok(!detached.isError, "it is still readable, so nothing has been thrown away");
    assert.match(detached.text, /This level is detached/);
    assert.equal(detached.canvas().nodes[0]?.id, "order-lines");

    const refused = await ctx.call("render_canvas", {
      ...oneBox("nope", 0, 0),
      canvasId: childId,
    });
    assert.ok(refused.isError);
    assert.match(refused.text, /is detached: the box it was inside has been deleted/);

    // And it is not offered as somewhere to go.
    const listing = await ctx.call("render_canvas", {
      ...oneBox("a", 0, 0),
      canvasId: "cnv_made_up",
    });
    assert.ok(!listing.text.includes(childId), `detached level offered in: ${listing.text}`);

    canvas.close();
  });

  it("walks the canvas back up when the level it is standing on is deleted", async () => {
    const { canvas, childId } = await withOpenedBox();

    canvas.enter(childId);
    await canvas.waitForLevel(childId);

    // Claude redraws the level above without that box — the way back in is gone
    // while the user is standing inside it.
    await ctx.call("render_canvas", { ...oneBox("customers", 0, 0), canvasId: "root" });

    const back = await canvas.waitForLevel("root");
    assert.deepEqual(back.trail, [{ canvasId: "root", label: "Root" }]);

    canvas.close();
  });

  it("refuses to step into a level that has been detached", async () => {
    const { canvas, childId } = await withOpenedBox();

    canvas.pressSend(canvasSchema.parse(oneBox("customers", 0, 0)));
    await waitFor(async () =>
      (await ctx.call("get_canvas")).canvas().nodes.length === 1 ? true : undefined,
    );

    canvas.enter(childId);
    await new Promise((resolve) => setTimeout(resolve, 100));

    assert.equal(canvas.level?.canvasId, "root", "the canvas stays where it can get back from");

    canvas.close();
  });
});

describe("what the user sends by hand", () => {
  const ctx = withBridge();

  const sent: CanvasSchema = {
    version: CANVAS_VERSION,
    nodes: [
      {
        id: "auth",
        label: "Auth Service",
        hint: { paths: ["src/auth"], note: "owns sessions" },
        x: 10,
        y: 20,
      },
    ],
    edges: [],
    notes: [{ id: "note1", text: "split this?", target: "auth", x: 30, y: 40 }],
  };

  it("becomes the last known canvas, kept byte for byte", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello

    canvas.pressSend(sent);
    await canvas.closeAndWait();

    const remembered = await waitFor(async () => {
      const result = await ctx.call("get_canvas");
      return result.canvas().nodes.length === 1 ? result : undefined;
    });

    assert.deepEqual(remembered.canvas(), sent);
    assert.match(remembered.text, /WARNING: no canvas is open/);
  });

  it("ignores websocket noise instead of falling over", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello
    canvas.setCanvas(oneBox("alive", 0, 0));

    canvas.raw("not json at all");
    canvas.raw(JSON.stringify({ type: "nonsense" }));
    canvas.raw(JSON.stringify({ type: "schema", schema: { nodes: "wrong" } }));
    canvas.raw(JSON.stringify({ type: "canvas", requestId: "made-up" }));

    // Still alive, and still answering reads.
    assert.equal((await ctx.call("get_canvas")).canvas().nodes[0]?.id, "alive");

    canvas.close();
  });
});

function oneBox(id: string, x: number, y: number) {
  return { nodes: [{ id, label: id, x, y }] };
}

function textBlocks(result: unknown): string[] {
  const content = (result as { content?: { type?: string; text?: string }[] }).content ?? [];
  return content.filter((block) => block.type === "text").map((block) => block.text ?? "");
}

/**
 * A stand-in for the browser. Like the real canvas it owns its state, answers
 * reads with what it holds now, and moves its revision on whenever that state
 * changes — including when Claude draws on it.
 */
async function openCanvas(bridge: Bridge) {
  const socket = new WebSocket(`ws://localhost:${bridge.port}${WS_PATH}`);
  const queue: BridgeToBrowser[] = [];
  let notify: (() => void) | undefined;

  const state = {
    schema: emptyCanvas(),
    revision: 0,
    unsent: [] as string[],
    reads: 0,
    level: undefined as
      | { canvasId: string; trail: { canvasId: string; label: string }[] }
      | undefined,
    /** The level this canvas says it is on. Normally the level it was given. */
    showing: undefined as string | undefined,
  };

  socket.on("message", (raw) => {
    const parsed = bridgeToBrowser.safeParse(JSON.parse(String(raw)));
    if (!parsed.success) return;

    // A level is a change of place: the real canvas is cleared and replaced with
    // what the bridge sent, which is what this stand-in does to its own state.
    if (parsed.data.type === "level") {
      const { canvasId, trail, schema } = parsed.data;
      state.level = { canvasId, trail };
      state.showing = canvasId;
      state.schema = schema;
      state.revision += 1;
      state.unsent = [];
      return; // Navigation plumbing, like `read`.
    }

    if (parsed.data.type === "read") {
      state.reads += 1;
      socket.send(
        JSON.stringify({
          type: "canvas",
          requestId: parsed.data.requestId,
          schema: state.schema,
          revision: state.revision,
          unsent: state.unsent,
          // Like the real canvas: every answer says which level it came from.
          ...(state.showing === undefined ? {} : { canvasId: state.showing }),
        }),
      );
      return; // Plumbing, not something a test waits for.
    }

    if (parsed.data.type === "draw") {
      state.schema = parsed.data.schema;
      state.revision += 1;
    }

    queue.push(parsed.data);
    notify?.();
  });

  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });

  return {
    get revision() {
      return state.revision;
    },
    get reads() {
      return state.reads;
    },
    /** The level the bridge last put this canvas on. */
    get level() {
      return state.level;
    },
    get schema() {
      return state.schema;
    },
    /** The user clicked a box's badge, or a step of the breadcrumb. */
    enter(canvasId: string) {
      socket.send(JSON.stringify({ type: "viewing", canvasId }));
    },
    /** Navigation is a round trip through the bridge, so wait for its answer. */
    waitForLevel(canvasId: string) {
      return waitFor(async () => (state.level?.canvasId === canvasId ? state.level : undefined));
    },
    /** The user drew, moved or deleted something. */
    setCanvas(partial: unknown, unsent: string[] = []) {
      // Parsed like the real browser's reading would be, so defaults such as an
      // empty hint are filled in rather than asserted against by hand.
      state.schema = canvasSchema.parse(partial);
      state.unsent = unsent;
      state.revision += 1;
    },
    pressSend(schema: CanvasSchema, canvasId: string | undefined = state.showing) {
      // A Send describes what this canvas is showing, so its own state moves with
      // it — unless a test is deliberately sending a stamp from somewhere else.
      if (canvasId === state.showing) state.schema = schema;
      socket.send(
        JSON.stringify({
          type: "schema",
          schema,
          revision: state.revision,
          unsent: [],
          ...(canvasId === undefined ? {} : { canvasId }),
        }),
      );
    },
    /**
     * Makes the canvas claim it is on a different level than the bridge put it on,
     * which is what a canvas that has moved on looks like from the bridge's side.
     */
    pretendShowing(canvasId: string | undefined) {
      state.showing = canvasId;
    },
    async next(): Promise<BridgeToBrowser> {
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          notify = resolve;
        });
        notify = undefined;
      }
      const message = queue.shift();
      assert.ok(message, "expected a message from the bridge");
      return message;
    },
    raw(text: string) {
      socket.send(text);
    },
    close() {
      socket.close();
    },
    /** Waits for the bridge to notice, so the next read really has no canvas. */
    closeAndWait() {
      return new Promise<void>((resolve) => {
        socket.once("close", () => setTimeout(resolve, 50));
        socket.close();
      });
    },
  };
}

/** The bridge stages asynchronously, so poll briefly rather than sleeping blind. */
async function waitFor<T>(attempt: () => Promise<T | undefined>): Promise<T> {
  for (let i = 0; i < 40; i += 1) {
    const result = await attempt();
    if (result !== undefined) return result;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("timed out waiting for the bridge");
}
