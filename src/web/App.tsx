import { CANVAS_VERSION, emptyCanvas, type CanvasSchema } from "../shared/schema.js";

/**
 * M0/M1: an empty page served by the bridge, reading the same canonical schema
 * the bridge and Claude use. The tldraw canvas arrives in M2.
 */
const canvas: CanvasSchema = emptyCanvas();

export function App() {
  return (
    <div className="placeholder">
      <h1>claude-canvas</h1>
      <p>
        Canvas is empty (schema v{CANVAS_VERSION}: {canvas.nodes.length} nodes,{" "}
        {canvas.edges.length} edges, {canvas.notes.length} notes).
      </p>
      <p>The tldraw canvas lands in milestone M2.</p>
    </div>
  );
}
