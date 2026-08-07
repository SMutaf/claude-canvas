import { randomUUID } from "node:crypto";
import type { Server } from "node:http";

import { WebSocketServer, type WebSocket } from "ws";

import {
  browserToBridge,
  WS_PATH,
  type BridgeToBrowser,
  type CanvasState,
} from "../shared/messages.js";
import { CANVAS_VERSION, type CanvasSchema } from "../shared/schema.js";

/** How often to ping each canvas; a socket that misses one round is dropped. */
const HEARTBEAT_MS = 15_000;

/** How long to wait for an open canvas to answer a read before giving up. */
const READ_TIMEOUT_MS = 2_000;

/** A canvas snapshot, plus where it came from and when. */
export interface CanvasReading extends CanvasState {
  live: boolean;
  at: Date;
}

/**
 * The live link between the bridge and the open canvas in the browser.
 *
 * The browser owns the canvas. The bridge keeps a last-known copy only so it has
 * something to say when no canvas is open, and it says so plainly when it falls
 * back to it.
 *
 * One session, one project: every connected canvas sees the same diagram, and
 * there is no room concept.
 */
export class CanvasHub {
  private readonly clients = new Set<WebSocket>();

  /** Sockets that were pinged and have not answered yet. */
  private readonly awaitingPong = new Set<WebSocket>();

  /** Reads in flight, keyed by request id. */
  private readonly pendingReads = new Map<string, (state: CanvasState) => void>();

  /**
   * The last diagram Claude asked for. Replayed to a canvas that connects
   * afterwards, so opening the page after a `render_canvas` call still shows the
   * diagram. This is a replay of one explicit render, not continuous sync.
   */
  private lastDrawn: CanvasSchema | undefined;

  /**
   * The most recent canvas we saw, from a live read or from the user pressing
   * Send. Only used when no canvas is open, and always labelled as stale.
   */
  private lastKnown: CanvasReading | undefined;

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
    this.pendingReads.clear();
    this.wss?.close();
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

  /**
   * Asks the open canvas what is on it right now.
   *
   * Falls back to the last thing we saw when no canvas answers, flagged with
   * `live: false` so the caller can say so rather than passing off a stale
   * snapshot as the current state. Returns undefined only when there is nothing
   * to fall back on either.
   */
  async read(): Promise<CanvasReading | undefined> {
    const socket = this.firstOpenCanvas();
    if (!socket) return this.stale();

    const requestId = randomUUID();
    const answered = new Promise<CanvasState | undefined>((resolve) => {
      this.pendingReads.set(requestId, resolve);
      setTimeout(() => {
        if (this.pendingReads.delete(requestId)) resolve(undefined);
      }, READ_TIMEOUT_MS).unref();
    });

    if (!send(socket, { type: "read", requestId })) {
      this.pendingReads.delete(requestId);
      return this.stale();
    }

    const state = await answered;
    if (!state) return this.stale();

    return this.remember(state, true);
  }

  /** The last canvas we saw, without asking the browser. */
  lastKnownCanvas(): CanvasReading | undefined {
    return this.lastKnown;
  }

  private remember(state: CanvasState, live: boolean): CanvasReading {
    this.lastKnown = { ...state, live, at: new Date() };
    return this.lastKnown;
  }

  /**
   * The remembered canvas, marked as no longer live. Handing back the stored
   * reading as-is would keep whatever `live` flag it was recorded with, and a
   * reading taken while the canvas was open would then be passed off as current
   * long after the browser closed.
   */
  private stale(): CanvasReading | undefined {
    return this.lastKnown === undefined ? undefined : { ...this.lastKnown, live: false };
  }

  /** Only one canvas is asked, so two open tabs cannot answer with two revisions. */
  private firstOpenCanvas(): WebSocket | undefined {
    for (const socket of this.clients) {
      if (socket.readyState === socket.OPEN) return socket;
    }
    return undefined;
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
      case "canvas": {
        const { requestId, ...state } = parsed.data;
        this.pendingReads.get(requestId)?.(state);
        this.pendingReads.delete(requestId);
        break;
      }
      case "schema": {
        const { type: _type, ...state } = parsed.data;
        this.remember(state, false);
        console.log(
          `canvas sent by the user (${state.schema.nodes.length} nodes, ` +
            `${state.schema.edges.length} edges, ${state.schema.notes.length} notes)`,
        );
        break;
      }
    }
  }

  private log(what: string): void {
    console.log(`${what} (${this.clients.size} open)`);
  }
}

function send(socket: WebSocket, message: BridgeToBrowser): boolean {
  if (socket.readyState !== socket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}
