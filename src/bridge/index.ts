import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import express from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";

import { CanvasHub } from "./canvas-hub.js";
import { createMcpServer } from "./mcp.js";
import { DEFAULT_PORT, PRODUCT, VERSION } from "./product.js";

/** Built canvas app, relative to this file at runtime (dist/bridge/index.js). */
const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist-web");

export { DEFAULT_PORT } from "./product.js";

export interface Bridge {
  port: number;
  url: string;
  mcpUrl: string;
  close(): Promise<void>;
}

/**
 * @param requestedPort Port to bind. Pass 0 to let the OS pick a free one and
 * read the result from the returned bridge — that is how tests avoid clashing
 * with a bridge the user is running.
 */
export async function startBridge(requestedPort: number = DEFAULT_PORT): Promise<Bridge> {
  const hub = new CanvasHub();
  const app = express();
  app.use(express.json({ limit: "4mb" }));

  const http = createServer(app);

  // Bind the port before attaching the websocket server: `ws` re-emits the HTTP
  // server's errors on itself, and an EADDRINUSE landing there crashes the
  // process with a raw stack trace instead of reaching the caller.
  await listen(http, requestedPort);
  hub.attach(http);

  // Routes are mounted after binding so they can use the real port, which only
  // exists now when the caller asked for 0. Nothing can reach them in between:
  // no request is processed until this function yields again.
  const port = boundPort(http, requestedPort);
  const url = `http://localhost:${port}`;

  mountMcpEndpoint(app, hub, url);

  // Lets a second `npx claude-canvas` tell "my bridge is already up" apart from
  // "something else has that port", and gives the user something to curl.
  app.get("/health", (_req, res) => {
    res.json({ product: PRODUCT, version: VERSION, canvases: hub.canvasCount });
  });

  mountCanvasApp(app);

  return {
    port,
    url,
    mcpUrl: `${url}/mcp`,
    close: () => shutDown(http, hub),
  };
}

function boundPort(server: Server, fallback: number): number {
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : fallback;
}

/**
 * MCP over Streamable HTTP, one transport per session. This is the shape Claude
 * Code's `--transport http` expects: POST to open/drive a session, GET for the
 * server-to-client stream, DELETE to end it.
 */
function mountMcpEndpoint(app: express.Express, hub: CanvasHub, canvasUrl: string): void {
  const transports = new Map<string, StreamableHTTPServerTransport>();

  app.post("/mcp", async (req, res) => {
    const sessionId = req.header("mcp-session-id");

    if (sessionId) {
      const existing = transports.get(sessionId);
      if (!existing) {
        res.status(404).json(jsonRpcError(-32001, "Unknown session"));
        return;
      }
      await existing.handleRequest(req, res, req.body);
      return;
    }

    if (!isInitializeRequest(req.body)) {
      res
        .status(400)
        .json(jsonRpcError(-32000, "Expected an initialize request to start a session"));
      return;
    }

    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        transports.set(id, transport);
      },
      onsessionclosed: (id) => {
        transports.delete(id);
      },
    });
    transport.onclose = () => {
      if (transport.sessionId) transports.delete(transport.sessionId);
    };

    await createMcpServer(hub, canvasUrl).connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  const bySession: express.RequestHandler = async (req, res) => {
    const transport = transports.get(req.header("mcp-session-id") ?? "");
    if (!transport) {
      res.status(404).json(jsonRpcError(-32001, "Unknown session"));
      return;
    }
    await transport.handleRequest(req, res);
  };

  app.get("/mcp", bySession);
  app.delete("/mcp", bySession);
}

function mountCanvasApp(app: express.Express): void {
  if (existsSync(webRoot)) {
    app.use(express.static(webRoot));
    return;
  }

  app.get("/", (_req, res) => {
    res
      .status(200)
      .type("html")
      .send(
        "<h1>claude-canvas</h1><p>Canvas app is not built yet. Run <code>npm run build:web</code>.</p>",
      );
  });
}

function jsonRpcError(code: number, message: string) {
  return { jsonrpc: "2.0" as const, error: { code, message }, id: null };
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((res, rej) => {
    server.once("error", rej);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", rej);
      res();
    });
  });
}

/**
 * Shuts down without waiting on the browser. `server.close()` only completes
 * once every connection has ended, and both a canvas websocket and an MCP event
 * stream stay open indefinitely by design — so drop them first.
 */
function shutDown(server: Server, hub: CanvasHub): Promise<void> {
  hub.close();
  return new Promise((res, rej) => {
    server.close((err) => (err ? rej(err) : res()));
    server.closeAllConnections();
  });
}
