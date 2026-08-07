import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { WebSocket } from "ws";

import { startBridge, type Bridge } from "../../src/bridge/index.js";
import { bridgeToBrowser, WS_PATH } from "../../src/shared/messages.js";
import type { CanvasSchema } from "../../src/shared/schema.js";

/** A tool as the Anthropic API wants it. */
export interface ApiTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

/**
 * Runs a real bridge with a stand-in canvas attached, so the benchmark measures
 * the tool definitions and the `get_canvas` payload the product actually emits
 * rather than a copy of them that could drift.
 */
export interface BridgeHarness {
  tools: ApiTool[];
  /** Exactly the text blocks Claude Code would receive from `get_canvas`. */
  getCanvasPayload(): Promise<string>;
  close(): Promise<void>;
}

export async function openBridgeHarness(canvas: CanvasSchema): Promise<BridgeHarness> {
  const bridge: Bridge = await startBridge(0);
  const socket = await attachCanvas(bridge, canvas);

  const client = new Client({ name: "claude-canvas-bench", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(bridge.mcpUrl)));

  const { tools } = await client.listTools();

  return {
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      input_schema: tool.inputSchema as Record<string, unknown>,
    })),

    async getCanvasPayload() {
      const result = await client.callTool({ name: "get_canvas", arguments: {} });
      const content = (result.content ?? []) as { type?: string; text?: string }[];
      return content
        .filter((block) => block.type === "text")
        .map((block) => block.text ?? "")
        .join("\n\n");
    },

    async close() {
      await client.close();
      socket.close();
      await bridge.close();
    },
  };
}

/**
 * The browser's side of the link, reduced to what a read needs: answer with the
 * fixture at a fixed revision. Frozen on purpose — a benchmark whose input moves
 * cannot show a regression.
 */
const FIXED_REVISION = 1;

async function attachCanvas(bridge: Bridge, canvas: CanvasSchema): Promise<WebSocket> {
  const socket = new WebSocket(`ws://localhost:${bridge.port}${WS_PATH}`);

  socket.on("message", (raw) => {
    const parsed = bridgeToBrowser.safeParse(JSON.parse(String(raw)));
    if (!parsed.success || parsed.data.type !== "read") return;
    socket.send(
      JSON.stringify({
        type: "canvas",
        requestId: parsed.data.requestId,
        schema: canvas,
        revision: FIXED_REVISION,
        unsent: [],
      }),
    );
  });

  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });

  return socket;
}
