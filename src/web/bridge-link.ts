import {
  bridgeToBrowser,
  WS_PATH,
  type CanvasState,
  type LevelMessage,
} from "../shared/messages.js";
import type { CanvasSchema } from "../shared/schema.js";

export type LinkStatus = "connecting" | "open" | "closed";

interface Handlers {
  onDraw(schema: CanvasSchema): void;
  /** The level the canvas is on, and what is on it. Also the answer to `enter`. */
  onLevel(level: LevelMessage): void;
  /** Asked when Claude reads the canvas. Must describe the canvas as it is now. */
  onRead(): CanvasState;
  onStatus(status: LinkStatus): void;
}

export interface BridgeLink {
  /** Sends the canvas to the bridge because the user pressed Send. */
  send(state: CanvasState): boolean;
  /**
   * Asks to step into a level. The bridge decides: it records the level being left
   * first, then answers with a `level` message. Nothing changes on screen until it
   * does, so the canvas never shows a level the bridge has not moved to.
   */
  enter(canvasId: string): boolean;
  close(): void;
}

const RECONNECT_DELAY_MS = 1000;

/**
 * Keeps a websocket open to the bridge that served this page.
 *
 * The canvas answers questions; it does not stream. Reconnecting is about
 * surviving a bridge restart — nothing is pushed on its own in either direction.
 */
export function connectToBridge({ onDraw, onLevel, onRead, onStatus }: Handlers): BridgeLink {
  const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${WS_PATH}`;
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let closed = false;

  function open() {
    onStatus("connecting");
    socket = new WebSocket(url);

    socket.addEventListener("open", () => onStatus("open"));

    socket.addEventListener("message", (event) => {
      const message = parse(event.data);
      if (message?.type === "draw") {
        onDraw(message.schema);
      } else if (message?.type === "level") {
        onLevel(message);
      } else if (message?.type === "read") {
        socket?.send(JSON.stringify({ type: "canvas", requestId: message.requestId, ...onRead() }));
      }
    });

    socket.addEventListener("close", () => {
      if (closed) return;
      onStatus("closed");
      retry = setTimeout(open, RECONNECT_DELAY_MS);
    });
  }

  open();

  return {
    send(state) {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify({ type: "schema", ...state }));
      return true;
    },
    enter(canvasId) {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify({ type: "viewing", canvasId }));
      return true;
    },
    close() {
      closed = true;
      if (retry !== undefined) clearTimeout(retry);
      socket?.close();
    },
  };
}

function parse(data: unknown) {
  if (typeof data !== "string") return undefined;
  try {
    const result = bridgeToBrowser.safeParse(JSON.parse(data));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}
