import { useEffect, useState } from "react";
import { Tldraw, type Editor } from "tldraw";
import "tldraw/tldraw.css";

import { schemaToCanvas } from "./adapter/schemaToCanvas.js";
import { connectToBridge, type LinkStatus } from "./bridge-link.js";
import { CUSTOMER_DB_EXAMPLE } from "./example.js";

const STATUS_LABEL: Record<LinkStatus, string> = {
  connecting: "Connecting to Claude…",
  open: "Connected to Claude",
  closed: "Bridge offline — is it still running?",
};

/**
 * M3: the canvas draws whatever Claude pushes through `render_canvas`.
 * Sending edits back to Claude is M4.
 */
export function App() {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [status, setStatus] = useState<LinkStatus>("connecting");

  useEffect(() => {
    if (!editor) return;
    return connectToBridge({
      onDraw: (schema) => schemaToCanvas(schema, editor),
      onStatus: setStatus,
    });
  }, [editor]);

  // `?demo` draws the built-in fixture, so the adapter can be checked without
  // Claude in the loop.
  useEffect(() => {
    if (editor && new URLSearchParams(location.search).has("demo")) {
      schemaToCanvas(CUSTOMER_DB_EXAMPLE, editor);
    }
  }, [editor]);

  return (
    <div className="canvas">
      <Tldraw onMount={(mounted) => setEditor(mounted)} />
      <div className={`link link--${status}`}>{STATUS_LABEL[status]}</div>
    </div>
  );
}
