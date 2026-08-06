import { bridgeToBrowser, WS_PATH } from "../shared/messages.js";
import type { CanvasSchema } from "../shared/schema.js";

export type LinkStatus = "connecting" | "open" | "closed";

interface Handlers {
  onDraw(schema: CanvasSchema): void;
  onStatus(status: LinkStatus): void;
}

export interface BridgeLink {
  /** Sends the canvas to the bridge to be staged. False if the link is down. */
  send(schema: CanvasSchema): boolean;
  close(): void;
}

const RECONNECT_DELAY_MS = 1000;

/**
 * Keeps a websocket open to the bridge that served this page.
 *
 * Reconnecting is about surviving a bridge restart — nothing is pushed on its
 * own in either direction. The bridge sends a diagram only when Claude calls
 * `render_canvas`, and this sends one only when the user presses Send.
 */
export function connectToBridge({ onDraw, onStatus }: Handlers): BridgeLink {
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
      if (message?.type === "draw") onDraw(message.schema);
    });

    socket.addEventListener("close", () => {
      if (closed) return;
      onStatus("closed");
      retry = setTimeout(open, RECONNECT_DELAY_MS);
    });
  }

  open();

  return {
    send(schema) {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify({ type: "schema", schema }));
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
