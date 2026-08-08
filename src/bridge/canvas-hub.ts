import { randomUUID } from "node:crypto";
import type { Server } from "node:http";

import { WebSocketServer, type WebSocket } from "ws";

import {
  browserToBridge,
  WS_PATH,
  type BridgeToBrowser,
  type CanvasState,
  type LevelMessage,
  type LevelStep,
} from "../shared/messages.js";
import {
  CANVAS_VERSION,
  canvasHasContent,
  emptyCanvas,
  type CanvasSchema,
} from "../shared/schema.js";
import {
  CanvasStore,
  ROOT_CANVAS_ID,
  ROOT_LABEL,
  type CanvasParent,
  type CanvasRecord,
} from "./canvas-store.js";

/** How often to ping each canvas; a socket that misses one round is dropped. */
const HEARTBEAT_MS = 15_000;

/** How long to wait for an open canvas to answer a read before giving up. */
const READ_TIMEOUT_MS = 2_000;

/** A canvas snapshot, plus where it came from and when. */
export interface CanvasReading extends CanvasState {
  live: boolean;
  at: Date;
}

/** Where a render is going to land. */
export interface RenderTarget {
  canvasId: string;
  /** The label of the box this canvas is the inside of, when it is one. */
  insideOf?: string;
  /** True when the box already had an inside and it was reused rather than opened. */
  reused?: boolean;
}

/**
 * The live link between the bridge and the open canvas in the browser.
 *
 * The browser owns whatever level is on screen. The bridge keeps a record of each
 * level it has seen — see CanvasStore — only so it has something to say when no
 * canvas is open, and it says so plainly when it falls back to that.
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
   * Every level the bridge knows about, and how they link together. One record per
   * canvas, holding the last state seen of it — whether that came from Claude
   * drawing, from a live read, or from the user pressing Send.
   */
  readonly canvases = new CanvasStore();

  /**
   * The level the browser is looking at. Until the canvas starts reporting this
   * (D2), everything is the root.
   */
  private viewing = ROOT_CANVAS_ID;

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
      // Which level it is on comes first, and comes always: a canvas that does not
      // know where it is cannot draw a breadcrumb, and an empty level is a place
      // too. This also replays whatever is on that level to a tab opening late.
      send(socket, this.levelOf(this.viewing));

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

  /**
   * Records a diagram against a level, and puts it on screen if that level is the
   * one being viewed. Returns how many canvases it reached — zero when the render
   * landed on a level nobody is looking at, which is not a failure: the diagram is
   * there, waiting behind the box.
   */
  draw(schema: CanvasSchema, canvasId: string = this.viewing): number {
    this.canvases.record(canvasId, schema);
    const reached = canvasId === this.viewing ? this.broadcast({ type: "draw", schema }) : 0;
    this.ensureViewable();
    return reached;
  }

  /** Returns how many canvases took the message, which is how "on screen" is known. */
  private broadcast(message: BridgeToBrowser): number {
    let reached = 0;
    for (const socket of this.clients) {
      if (send(socket, message)) reached += 1;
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
  async read(canvasId: string = this.viewing): Promise<CanvasReading | undefined> {
    // Only the level on screen can be read live; any other level is whatever the
    // bridge last recorded, and is reported as not live.
    if (canvasId !== this.viewing) return asReading(this.canvases.get(canvasId), false);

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

    // The canvas answers for the level it is showing, which is not necessarily the
    // one asked about: the user can step into a box while the read is in flight.
    // Filing that answer under the requested level would put one level's diagram
    // inside another, so it is recorded where it actually belongs and the caller
    // is told this is not a live reading of what it asked for.
    if (state.canvasId !== undefined && state.canvasId !== canvasId) {
      console.log(`canvas answered for "${state.canvasId}", not "${canvasId}"`);
      if (this.canvases.has(state.canvasId)) {
        this.canvases.record(state.canvasId, state.schema, state.revision);
      }
      return asReading(this.canvases.get(canvasId), false);
    }

    return this.remember(canvasId, state, true);
  }

  /** The level the browser is looking at. */
  get viewingCanvasId(): string {
    return this.viewing;
  }

  /**
   * Moves the browser to another level, because the user stepped into a box or
   * back out of one.
   *
   * The level being left is read first, so anything the user moved or added on it
   * is recorded before the canvas is cleared for the new one — stepping away is
   * never a way to lose work.
   *
   * An id the bridge does not know is refused, and the browser is told where it
   * actually is instead: a canvas showing a level that does not exist would answer
   * reads with contents belonging to nowhere.
   */
  private async enter(canvasId: string): Promise<void> {
    if (canvasId === this.viewing) return;

    // A detached level is refused as firmly as one that never existed: there would
    // be no way back out of it.
    if (!this.canvases.isReachable(canvasId)) {
      console.log(`ignoring a request to view unreachable canvas "${canvasId}"`);
      this.broadcast(this.levelOf(this.viewing));
      return;
    }

    await this.read();
    this.viewing = canvasId;
    console.log(`canvas now viewing "${canvasId}"`);
    this.broadcast(this.levelOf(canvasId));
  }

  /** A level and its contents, as the browser needs them to show it. */
  private levelOf(canvasId: string): LevelMessage {
    const record = this.canvases.get(canvasId);
    return {
      type: "level",
      canvasId,
      schema: record?.schema ?? emptyCanvas(),
      trail: this.trailFor(canvasId),
    };
  }

  /**
   * The path from the root down to a level, labelled by the boxes it passes
   * through. The labels are read from the parent diagrams rather than stored, so a
   * box the user renames is renamed in the breadcrumb too.
   */
  trailFor(canvasId: string): LevelStep[] {
    return this.canvases.trail(canvasId).map((record) => ({
      canvasId: record.canvasId,
      label: record.parent ? this.labelOf(record.parent) : ROOT_LABEL,
    }));
  }

  private labelOf(parent: CanvasParent): string {
    const node = this.canvases
      .get(parent.canvasId)
      ?.schema.nodes.find((candidate) => candidate.id === parent.nodeId);
    const label = node?.label.trim();
    return label !== undefined && label !== "" ? label : "Untitled box";
  }

  /**
   * Works out which level a render should land on, opening a child canvas when one
   * is asked for.
   *
   * A child is opened lazily and at most once: if the node already has an inside,
   * that same canvas is reused, so asking twice does not strand the first one and
   * whatever the user put in it survives.
   */
  async targetFor(request: {
    canvasId?: string;
    parent?: CanvasParent;
  }): Promise<RenderTarget | { error: string }> {
    const { canvasId, parent } = request;

    if (canvasId !== undefined && parent !== undefined) {
      return {
        error:
          "Pass either canvasId (draw into a level that exists) or parent (open the inside of a " +
          "box), not both — they say different things about where the diagram goes.",
      };
    }

    if (canvasId !== undefined) {
      if (!this.canvases.has(canvasId)) {
        return { error: `No canvas with id "${canvasId}". ${this.knownCanvasesHint()}` };
      }
      if (!this.canvases.isReachable(canvasId)) {
        return {
          error:
            `Canvas "${canvasId}" is detached: the box it was inside has been deleted, so ` +
            "nobody can reach it. Draw on a level that exists, or open a new inside with " +
            "`parent`.",
        };
      }
      return { canvasId };
    }

    if (parent === undefined) return { canvasId: this.viewing };

    // Opening the inside of a box: the box has to exist, on a canvas that exists.
    const parentState = await this.stateOf(parent.canvasId);
    if (!parentState) {
      return { error: `No canvas with id "${parent.canvasId}". ${this.knownCanvasesHint()}` };
    }

    const node = parentState.schema.nodes.find((candidate) => candidate.id === parent.nodeId);
    if (!node) {
      return {
        error:
          `Canvas "${parent.canvasId}" has no node "${parent.nodeId}". Call get_canvas and use ` +
          "an id from the diagram it returns.",
      };
    }

    // A box claiming its own canvas as its inside is never reused: "drawing inside
    // it" would mean drawing over the level the box is on, which would destroy the
    // diagram the user is looking at. It gets a real inside instead.
    const inside = node.childCanvasId === parent.canvasId ? undefined : node.childCanvasId;

    if (inside && this.canvases.has(inside)) {
      return { canvasId: inside, insideOf: node.label, reused: true };
    }

    const child = this.canvases.createChild(parent);
    await this.attachChild(parent, parentState, child.canvasId);
    return { canvasId: child.canvasId, insideOf: node.label, reused: false };
  }

  /**
   * Writes the new child's id onto the parent's node, so the box is known to have
   * an inside from then on — in the bridge's record, and on screen if that level is
   * the one being viewed.
   *
   * Built on the state that was just read rather than on the stored record: if the
   * user is looking at the parent and has moved things around, attaching must not
   * hand them back an older diagram.
   */
  private async attachChild(
    parent: CanvasParent,
    parentState: CanvasState,
    childCanvasId: string,
  ): Promise<void> {
    const updated: CanvasSchema = {
      ...parentState.schema,
      nodes: parentState.schema.nodes.map((node) =>
        node.id === parent.nodeId ? { ...node, childCanvasId } : node,
      ),
    };

    this.canvases.record(parent.canvasId, updated);
    if (parent.canvasId === this.viewing) this.broadcast({ type: "draw", schema: updated });
  }

  /** The live state of a level if it is the one on screen, otherwise what we recorded. */
  private async stateOf(canvasId: string): Promise<CanvasState | undefined> {
    if (canvasId === this.viewing) {
      const live = await this.read();
      if (live) return live;
    }
    const record = this.canvases.get(canvasId);
    return record ? { schema: record.schema, revision: record.revision, unsent: [] } : undefined;
  }

  /** For error messages: which levels exist, so a wrong id is recoverable. */
  knownCanvases(): string {
    return `Known canvases: ${this.canvases
      .reachable()
      .map((record) => record.canvasId)
      .join(", ")}.`;
  }

  private knownCanvasesHint(): string {
    return this.knownCanvases();
  }

  /** The last state recorded for a level, without asking the browser. */
  lastKnownCanvas(canvasId: string = this.viewing): CanvasReading | undefined {
    return asReading(this.canvases.get(canvasId), false);
  }

  private remember(canvasId: string, state: CanvasState, live: boolean): CanvasReading {
    const record = this.canvases.record(canvasId, state.schema, state.revision);

    // What the store kept is the answer, not what arrived: it drops a box claiming
    // the very canvas it sits on, and handing back the raw reading would put that
    // loop in front of Claude anyway. If the canvas on screen sent it, it is drawn
    // again without it, so the next read does not bring it straight back.
    if (record.schema !== state.schema && canvasId === this.viewing) {
      this.broadcast({ type: "draw", schema: record.schema });
    }

    this.ensureViewable();
    return { ...state, schema: record.schema, revision: record.revision, live, at: record.at };
  }

  /**
   * Moves the canvas out of a level that can no longer be reached.
   *
   * Deleting a box takes the way into its canvas with it, and that can happen while
   * the user is standing inside — Claude redraws the level above, or a second tab
   * deletes the box. A canvas left showing a level with no way back is a trap, so
   * it is walked up to the nearest level that still exists.
   */
  private ensureViewable(): void {
    if (this.canvases.isReachable(this.viewing)) return;

    const fallback = this.canvases.nearestReachable(this.viewing);
    console.log(`level "${this.viewing}" is no longer reachable; going up to "${fallback}"`);
    this.viewing = fallback;
    this.broadcast(this.levelOf(fallback));
  }

  /**
   * The recorded state of the viewed level, marked as no longer live, so a reading
   * taken while the canvas was open is never passed off as current after the
   * browser has gone. Undefined when the level has nothing recorded worth offering.
   */
  private stale(): CanvasReading | undefined {
    return asReading(this.canvases.get(this.viewing), false);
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
        // Send belongs to the level the user was looking at when they pressed it.
        const canvasId = state.canvasId ?? this.viewing;
        if (!this.canvases.has(canvasId)) {
          console.log(`ignoring a canvas sent for unknown level "${canvasId}"`);
          break;
        }
        this.remember(canvasId, state, false);
        console.log(
          `canvas sent by the user on "${canvasId}" (${state.schema.nodes.length} nodes, ` +
            `${state.schema.edges.length} edges, ${state.schema.notes.length} notes)`,
        );
        break;
      }
      case "viewing": {
        // Fire and forget: the browser is waiting for the level message, not for
        // this handler, and a failed navigation must not take the socket with it.
        void this.enter(parsed.data.canvasId).catch((error: unknown) =>
          console.error(`could not enter a level: ${String(error)}`),
        );
        break;
      }
    }
  }

  private log(what: string): void {
    console.log(`${what} (${this.clients.size} open)`);
  }
}

function asReading(record: CanvasRecord | undefined, live: boolean): CanvasReading | undefined {
  if (!record || !canvasHasContent(record.schema)) return undefined;
  return {
    schema: record.schema,
    revision: record.revision,
    unsent: [],
    live,
    at: record.at,
  };
}

function send(socket: WebSocket, message: BridgeToBrowser): boolean {
  if (socket.readyState !== socket.OPEN) return false;
  socket.send(JSON.stringify(message));
  return true;
}
