import type { Server } from "node:http";

import { WebSocketServer, type WebSocket } from "ws";

import { browserToBridge, WS_PATH, type BridgeToBrowser } from "../shared/messages.js";
import { CANVAS_VERSION, type CanvasSchema } from "../shared/schema.js";

/**
 * The live link between the bridge and the open canvas in the browser.
 *
 * One session, one project: every connected canvas sees the same diagram, and
 * there is no room concept.
 */
/** How often to ping each canvas; a socket that misses one round is dropped. */
const HEARTBEAT_MS = 15_000;

export class CanvasHub {
  private readonly clients = new Set<WebSocket>();

  /** Sockets that were pinged and have not answered yet. */
  private readonly awaitingPong = new Set<WebSocket>();

  /**
   * The last diagram Claude asked for. Replayed to a canvas that connects
   * afterwards, so opening the page after a `render_canvas` call still shows the
   * diagram. This is a replay of one explicit render, not continuous sync.
   */
  private lastDrawn: CanvasSchema | undefined;

  /**
   * What the user last pressed Send on. Staged here and nowhere else: it is not
   * pushed into Claude's context, and Claude sees it only when the user's next
   * message makes it call `get_canvas`.
   */
  private staged: { schema: CanvasSchema; at: Date } | undefined;

  private wss: WebSocketServer | undefined;
  private heartbeat: NodeJS.Timeout | undefined;

  attach(server: Server): void {
    const wss = new WebSocketServer({ server, path: WS_PATH });
    this.wss = wss;

    // A websocket-level failure should cost us the canvas link, not the whole
    // bridge — Claude can still talk to it over MCP.
    wss.on("error", (error) => console.error(`canvas link error: ${error.message}`));

    wss.on("connection", (socket) => {
      this.clients.add(socket);
      this.log("canvas connected");

      send(socket, { type: "hello", version: CANVAS_VERSION });
      if (this.lastDrawn) send(socket, { type: "draw", schema: this.lastDrawn });

      const drop = () => {
        this.awaitingPong.delete(socket);
        if (this.clients.delete(socket)) this.log("canvas disconnected");
      };
      socket.on("message", (raw) => this.receive(String(raw)));
      socket.on("pong", () => this.awaitingPong.delete(socket));
      socket.on("close", drop);
      socket.on("error", drop);
    });

    // A browser tab can vanish without the socket ever closing cleanly — the
    // machine sleeps, the tab is frozen, the network drops. Without this the hub
    // would keep counting canvases that are no longer there.
    this.heartbeat = setInterval(() => this.pingAll(), HEARTBEAT_MS);
    this.heartbeat.unref();
  }

  /**
   * Drops every canvas link. Without this the HTTP server cannot finish closing —
   * a websocket is a connection that never ends on its own, so shutting down
   * would wait for the browser instead of the other way round.
   */
  close(): void {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const socket of this.clients) socket.terminate();
    this.clients.clear();
    this.awaitingPong.clear();
    this.wss?.close();
  }

  private pingAll(): void {
    for (const socket of this.clients) {
      if (this.awaitingPong.has(socket)) {
        socket.terminate(); // `close` fires, which drops it from the set.
        continue;
      }
      this.awaitingPong.add(socket);
      socket.ping();
    }
  }

  get canvasCount(): number {
    return this.clients.size;
  }

  /** Pushes a diagram to every open canvas. Returns how many it reached. */
  draw(schema: CanvasSchema): number {
    this.lastDrawn = schema;
    let reached = 0;
    for (const socket of this.clients) {
      if (send(socket, { type: "draw", schema })) reached += 1;
    }
    return reached;
  }

  private log(what: string): void {
    console.log(`${what} (${this.clients.size} open)`);
  }

  private receive(raw: string): void {
    let parsed;
    try {
      parsed = browserToBridge.safeParse(JSON.parse(raw));
    } catch {
      return; // Not JSON. Nothing to do but ignore it.
    }
    if (!parsed.success) return;

    switch (parsed.data.type) {
      case "schema": {
        const { schema } = parsed.data;
        this.staged = { schema, at: new Date() };
        console.log(
          `canvas staged by the user (${schema.nodes.length} nodes, ` +
            `${schema.edges.length} edges, ${schema.notes.length} notes)`,
        );
        break;
      }
    }
  }

  /** What `get_canvas` should return, or undefined if the user hasn't sent anything. */
  stagedCanvas(): { schema: CanvasSchema; at: Date } | undefined {
    return this.staged;
  }
}

function send(socket: WebSocket, message: BridgeToBrowser): boolean {
  if (socket.readyState !== socket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}
