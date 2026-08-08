import { useEffect, useRef, useState } from "react";
import { Tldraw, type Editor } from "tldraw";
import "tldraw/tldraw.css";

import type { CanvasState, LevelStep } from "../shared/messages.js";
import { canvasRevision } from "../shared/schema.js";
import { canvasToSchema } from "./adapter/canvasToSchema.js";
import { schemaToCanvas } from "./adapter/schemaToCanvas.js";
import { connectToBridge, type BridgeLink, type LinkStatus } from "./bridge-link.js";
import { CUSTOMER_DB_EXAMPLE } from "./example.js";
import { HintPanel } from "./HintPanel.js";
import { Breadcrumb, LevelMarkers } from "./Levels.js";

const STATUS_LABEL: Record<LinkStatus, string> = {
  connecting: "Connecting to Claude…",
  open: "Connected to Claude",
  closed: "Bridge offline — is it still running?",
};

const SENT_NOTICE_MS = 2500;

/**
 * The canvas is the authority on what the diagram is. This component answers the
 * bridge's reads from the live editor, and stamps each answer with a revision so
 * a render built on an older reading can be rejected instead of overwriting what
 * the user has since changed.
 */
export function App() {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [status, setStatus] = useState<LinkStatus>("connecting");
  const [sent, setSent] = useState(false);
  const [unsent, setUnsent] = useState<string[]>([]);
  const [trail, setTrail] = useState<LevelStep[]>([]);
  const link = useRef<BridgeLink | null>(null);

  // Which level is on screen, as a ref because the level handler below needs the
  // current value and not the one captured when the socket was opened.
  const viewing = useRef<string | null>(null);

  useEffect(() => {
    if (!editor) return;
    const connection = connectToBridge({
      onDraw: (schema) => schemaToCanvas(schema, editor),
      onLevel: (level) => {
        // Only a real change of place replaces the canvas. The same level arriving
        // again — after a reconnect, or a refused navigation — must not wipe shapes
        // the user has drawn since and not yet sent.
        if (level.canvasId !== viewing.current) {
          viewing.current = level.canvasId;
          schemaToCanvas(level.schema, editor, { replaceEverything: true });
        }
        setTrail(level.trail);
        setUnsent([]);
      },
      onRead: () => readCanvas(editor, viewing.current),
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
    const state = readCanvas(editor, viewing.current);
    if (!link.current?.send(state)) return;
    setSent(true);
    setUnsent(state.unsent);
  }

  function handleEnter(canvasId: string) {
    link.current?.enter(canvasId);
  }

  return (
    <div className="canvas">
      <Tldraw onMount={(mounted) => setEditor(mounted)} />

      {editor && <HintPanel editor={editor} />}
      {editor && <LevelMarkers editor={editor} onEnter={handleEnter} />}

      <Breadcrumb trail={trail} onEnter={handleEnter} />

      <div className="send">
        <button type="button" onClick={handleSend} disabled={status !== "open"}>
          Send to Claude
        </button>
        {/* Send is the user saying "look at this now". Claude can also read the
            canvas when a question needs it — either way, only on a request. */}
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

/**
 * The canvas as it is now, stamped with a revision derived from that same
 * content, so the pair can never disagree with itself, and with the level it was
 * read from, so the bridge files it under the right one even if the two sides
 * disagree for a moment about where the user is.
 */
function readCanvas(editor: Editor, canvasId: string | null): CanvasState {
  const { schema, unsent } = canvasToSchema(editor);
  return {
    schema,
    revision: canvasRevision(schema),
    unsent,
    ...(canvasId === null ? {} : { canvasId }),
  };
}
