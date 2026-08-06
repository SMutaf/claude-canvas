import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { WebSocket } from "ws";

import { bridgeToBrowser, WS_PATH, type BridgeToBrowser } from "../shared/messages.js";
import { CANVAS_VERSION, type CanvasSchema } from "../shared/schema.js";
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
  const context = { bridge: undefined as unknown as Bridge, claude: undefined as unknown as Client };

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
    /** Tool results are text blocks; tests want the words and the schema payload. */
    async call(name: string, args: Record<string, unknown> = {}) {
      const result = await context.claude.callTool({ name, arguments: args });
      const blocks = textBlocks(result);
      return {
        text: blocks.join("\n"),
        isError: result.isError === true,
        canvas: () => JSON.parse(blocks[blocks.length - 1] ?? "") as CanvasSchema,
      };
    },
    tools() {
      return context.claude.listTools();
    },
  };
}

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
    const { tools } = await ctx.tools();
    const render = tools.find((tool) => tool.name === "render_canvas");

    assert.match(render?.description ?? "", /Never call it on your own initiative/);
  });

  it("says nothing is staged before the user has pressed Send, and why", async () => {
    const result = await ctx.call("get_canvas");

    assert.match(result.text, /has not sent anything/);
    assert.match(result.text, /empty `hint` is NOT missing data/);
    assert.deepEqual(result.canvas(), {
      version: CANVAS_VERSION,
      nodes: [],
      edges: [],
      notes: [],
    });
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

    const drawn = await ctx.call("render_canvas", {
      nodes: [
        { id: "customers", label: "Customers", x: 0, y: 0 },
        { id: "orders", label: "Orders", x: 300, y: 0 },
      ],
      edges: [{ id: "rel", from: "customers", to: "orders", label: "bire-çok", directed: false }],
    });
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

describe("reading the canvas back", () => {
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

  it("stages what the canvas sends and hands it to get_canvas untouched", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello; nothing has been rendered, so no replay follows

    canvas.send({ type: "schema", schema: sent });

    const staged = await waitFor(async () => {
      const parsed = (await ctx.call("get_canvas")).canvas();
      return parsed.nodes.length === 1 ? parsed : undefined;
    });

    assert.deepEqual(staged, sent);
    assert.match((await ctx.call("get_canvas")).text, /sent this from their canvas/);

    canvas.close();
  });

  it("ignores websocket noise instead of falling over", async () => {
    const canvas = await openCanvas(ctx.bridge);
    await canvas.next(); // hello

    canvas.raw("not json at all");
    canvas.raw(JSON.stringify({ type: "nonsense" }));
    canvas.raw(JSON.stringify({ type: "schema", schema: { nodes: "wrong" } }));

    // Still alive, and still serving what was legitimately staged.
    assert.equal((await ctx.call("get_canvas")).canvas().nodes[0]?.id, "auth");

    canvas.close();
  });
});

function textBlocks(result: unknown): string[] {
  const content = (result as { content?: { type?: string; text?: string }[] }).content ?? [];
  return content.filter((block) => block.type === "text").map((block) => block.text ?? "");
}

/** A stand-in for the browser: reads messages one at a time, in order. */
async function openCanvas(bridge: Bridge) {
  const socket = new WebSocket(`ws://localhost:${bridge.port}${WS_PATH}`);
  const queue: BridgeToBrowser[] = [];
  let notify: (() => void) | undefined;

  socket.on("message", (raw) => {
    const parsed = bridgeToBrowser.safeParse(JSON.parse(String(raw)));
    if (parsed.success) {
      queue.push(parsed.data);
      notify?.();
    }
  });

  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });

  return {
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
    send(message: unknown) {
      socket.send(JSON.stringify(message));
    },
    raw(text: string) {
      socket.send(text);
    },
    close() {
      socket.close();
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
