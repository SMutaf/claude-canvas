import { useEffect, useRef, useState } from "react";
import { Tldraw, type Editor } from "tldraw";
import "tldraw/tldraw.css";

import { canvasToSchema } from "./adapter/canvasToSchema.js";
import { schemaToCanvas } from "./adapter/schemaToCanvas.js";
import { connectToBridge, type BridgeLink, type LinkStatus } from "./bridge-link.js";
import { CUSTOMER_DB_EXAMPLE } from "./example.js";
import { HintPanel } from "./HintPanel.js";

const STATUS_LABEL: Record<LinkStatus, string> = {
  connecting: "Connecting to Claude…",
  open: "Connected to Claude",
  closed: "Bridge offline — is it still running?",
};

const SENT_NOTICE_MS = 2500;

/**
 * M4: Claude draws through `render_canvas`, and the user sends the canvas back
 * with the Send button. Hints and note annotations get their own panel in M5.
 */
export function App() {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [status, setStatus] = useState<LinkStatus>("connecting");
  const [sent, setSent] = useState(false);
  const [unsent, setUnsent] = useState<string[]>([]);
  const link = useRef<BridgeLink | null>(null);

  useEffect(() => {
    if (!editor) return;
    const connection = connectToBridge({
      onDraw: (schema) => schemaToCanvas(schema, editor),
      onStatus: setStatus,
    });
    link.current = connection;
    return () => {
      link.current = null;
      connection.close();
    };
  }, [editor]);

  // `?demo` draws the built-in fixture, so the adapter can be checked without
  // Claude in the loop.
  useEffect(() => {
    if (editor && new URLSearchParams(location.search).has("demo")) {
      schemaToCanvas(CUSTOMER_DB_EXAMPLE, editor);
    }
  }, [editor]);

  useEffect(() => {
    if (!sent) return;
    const timer = setTimeout(() => setSent(false), SENT_NOTICE_MS);
    return () => clearTimeout(timer);
  }, [sent]);

  function handleSend() {
    if (!editor) return;
    const reading = canvasToSchema(editor);
    if (!link.current?.send(reading.schema)) return;
    setSent(true);
    setUnsent(reading.unsent);
  }

  return (
    <div className="canvas">
      <Tldraw onMount={(mounted) => setEditor(mounted)} />

      {editor && <HintPanel editor={editor} />}

      <div className="send">
        <button type="button" onClick={handleSend} disabled={status !== "open"}>
          Send to Claude
        </button>
        {/* Pressing Send stages the canvas on the bridge. Claude reads it when
            the user's next message asks about it, not before. */}
        <span className="send__hint">
          {sent ? "Sent — ask Claude about it" : "Claude reads it when you ask"}
        </span>
        {sent && unsent.length > 0 && (
          <span className="send__unsent">Not sent: {unsent.join("; ")}</span>
        )}
      </div>

      <div className={`link link--${status}`}>{STATUS_LABEL[status]}</div>
    </div>
  );
}
