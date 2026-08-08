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
          canvas: CanvasSchema;
        };
      return {
        text: blocks.join("\n"),
        isError: result.isError === true,
        canvas: () => parsed().canvas,
        baseVersion: () => parsed().baseVersion,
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

  it("replays that diagram to a canvas opened afterwards", async () => {
    const late = await openCanvas(ctx.bridge);

    assert.equal((await late.next()).type, "hello");
    const message = await late.next();
    assert.equal(message.type, "draw");
    assert.equal(message.type === "draw" ? message.schema.nodes.length : 0, 2);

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
    assert.match(first.text, /the canvas as it is right now/);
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
  };

  socket.on("message", (raw) => {
    const parsed = bridgeToBrowser.safeParse(JSON.parse(String(raw)));
    if (!parsed.success) return;

    if (parsed.data.type === "read") {
      state.reads += 1;
      socket.send(
        JSON.stringify({
          type: "canvas",
          requestId: parsed.data.requestId,
          schema: state.schema,
          revision: state.revision,
          unsent: state.unsent,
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
    /** The user drew, moved or deleted something. */
    setCanvas(partial: unknown, unsent: string[] = []) {
      // Parsed like the real browser's reading would be, so defaults such as an
      // empty hint are filled in rather than asserted against by hand.
      state.schema = canvasSchema.parse(partial);
      state.unsent = unsent;
      state.revision += 1;
    },
    pressSend(schema: CanvasSchema) {
      state.schema = schema;
      socket.send(
        JSON.stringify({ type: "schema", schema, revision: state.revision, unsent: [] }),
      );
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
