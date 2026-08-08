import { useValue, type Editor } from "tldraw";

import type { LevelStep } from "../shared/messages.js";
import { childCanvasIdOf } from "./adapter/meta.js";

/**
 * Where the user is in the diagram, and the way back out.
 *
 * Levels are linked, not nested: the trail comes from the bridge, which walks the
 * parent pointers, so the breadcrumb is derived from the tree rather than kept in
 * step with it by hand.
 */
export function Breadcrumb({
  trail,
  onEnter,
}: {
  trail: LevelStep[];
  onEnter(canvasId: string): void;
}) {
  // One level deep is the whole diagram: there is nowhere to go and nothing to say.
  if (trail.length < 2) return null;

  const up = trail[trail.length - 2];
  const shown = shorten(trail);

  return (
    <nav className="crumbs" aria-label="Diagram levels" title={trail.map(nameOf).join(" › ")}>
      {up && (
        <button
          type="button"
          className="crumbs__up"
          onClick={() => onEnter(up.canvasId)}
          title={`Back to ${nameOf(up)}`}
        >
          ↑ Up
        </button>
      )}
      <ol className="crumbs__path">
        {shown.map((step, index) => {
          const here = index === shown.length - 1;
          return (
            <li key={step === GAP ? "gap" : step.canvasId} className="crumbs__step">
              {index > 0 && <span className="crumbs__sep">›</span>}
              {step === GAP ? (
                <span className="crumbs__gap">…</span>
              ) : here ? (
                <span className="crumbs__here" aria-current="page">
                  {nameOf(step)}
                </span>
              ) : (
                <button type="button" onClick={() => onEnter(step.canvasId)}>
                  {nameOf(step)}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/** Stands in for the levels left out of a long path. */
const GAP = "gap" as const;

/**
 * Keeps a deep path readable: the root, an ellipsis, then the last two levels.
 *
 * The middle is what gets dropped because it is the least useful — where you came
 * from and where you are matter, and the whole path is still in the tooltip. Up
 * always works regardless, so nothing becomes unreachable by being hidden.
 */
function shorten(trail: LevelStep[]): (LevelStep | typeof GAP)[] {
  if (trail.length <= 4) return trail;
  return [trail[0] as LevelStep, GAP, ...trail.slice(-2)];
}

/** A box with no label still has to be clickable, so it gets a name. */
function nameOf(step: LevelStep): string {
  return step.label.trim() === "" ? "Untitled box" : step.label;
}

/**
 * The badge on a box that has a canvas of its own, and the way in.
 *
 * An overlay rather than a shape on the canvas: a marker drawn as a tldraw shape
 * would be read back as part of the diagram and sent to Claude as one. It is also
 * why entering is a click on the badge rather than on the box — clicking the box
 * itself belongs to selecting and dragging it, and taking that over would make
 * boxes with an inside harder to edit than the rest.
 */
export function LevelMarkers({
  editor,
  onEnter,
}: {
  editor: Editor;
  onEnter(canvasId: string): void;
}) {
  const markers = useValue(
    "boxes with an inside",
    () =>
      editor.getCurrentPageShapes().flatMap((shape) => {
        const childCanvasId = childCanvasIdOf(shape);
        const bounds = editor.getShapePageBounds(shape);
        if (childCanvasId === undefined || !bounds) return [];

        // Top right corner of the box, in the coordinates of this overlay. Reading
        // the camera through pageToViewport is what makes panning and zooming move
        // the badge with the box.
        const corner = editor.pageToViewport({ x: bounds.maxX, y: bounds.minY });
        return [{ id: shape.id, childCanvasId, left: corner.x, top: corner.y }];
      }),
    [editor],
  );

  if (markers.length === 0) return null;

  return (
    <div className="markers">
      {markers.map((marker) => (
        <button
          key={marker.id}
          type="button"
          className="marker"
          style={{ left: marker.left, top: marker.top }}
          title="Open what is inside this box"
          // tldraw watches its own container for pointer events, but a stray
          // pointerdown reaching it would start a selection behind the badge.
          onPointerDown={(event) => event.stopPropagation()}
          onClick={() => onEnter(marker.childCanvasId)}
        >
          ⤵ Open
        </button>
      ))}
    </div>
  );
}
