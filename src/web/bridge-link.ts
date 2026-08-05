import { bridgeToBrowser, WS_PATH } from "../shared/messages.js";
import type { CanvasSchema } from "../shared/schema.js";

export type LinkStatus = "connecting" | "open" | "closed";

interface Handlers {
  onDraw(schema: CanvasSchema): void;
  onStatus(status: LinkStatus): void;
}

const RECONNECT_DELAY_MS = 1000;

/**
 * Keeps a websocket open to the bridge that served this page. Returns a
 * teardown function.
 *
 * Reconnecting is about surviving a bridge restart — it does not push anything
 * on its own. The bridge sends a diagram only when Claude calls `render_canvas`.
 */
export function connectToBridge({ onDraw, onStatus }: Handlers): () => void {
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

  return () => {
    closed = true;
    if (retry !== undefined) clearTimeout(retry);
    socket?.close();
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
