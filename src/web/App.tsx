import { Tldraw, type Editor } from "tldraw";
import "tldraw/tldraw.css";

import { schemaToCanvas } from "./adapter/schemaToCanvas.js";
import { CUSTOMER_DB_EXAMPLE } from "./example.js";

/**
 * M2: the tldraw canvas, drawing a hardcoded canonical schema through the
 * adapter. Claude and the websocket link arrive in M3.
 */
export function App() {
  function handleMount(editor: Editor) {
    schemaToCanvas(CUSTOMER_DB_EXAMPLE, editor);
  }

  return (
    <div className="canvas">
      <Tldraw onMount={handleMount} />
    </div>
  );
}
