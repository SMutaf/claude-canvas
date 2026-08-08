import { useEffect, useState } from "react";
import { createShapeId, toRichText, useValue, type Editor, type TLShape } from "tldraw";

import type { Hint } from "../shared/schema.js";
import { fromShapeId } from "./adapter/ids.js";
import { childCanvasIdOf, hintOf, nodeMeta, noteMeta, targetOf } from "./adapter/meta.js";
import { NODE_HEIGHT } from "./adapter/schemaToCanvas.js";

interface Selection {
  shape: TLShape;
  label: string;
  hint: Hint;
  notes: { id: string; text: string }[];
}

/**
 * The side panel for annotating a box: what it maps to in the repo, a remark
 * about it, and notes attached to it.
 *
 * The point of this panel is to let the user say the one or two things Claude
 * cannot work out from a label — not to make them fill in a form. Leaving it
 * all empty is a normal, complete answer.
 */
export function HintPanel({ editor }: { editor: Editor }) {
  const selection = useValue<Selection | null>(
    "annotated selection",
    () => {
      const shape = editor.getOnlySelectedShape();
      if (!shape || shape.type !== "geo") return null;

      const id = fromShapeId(shape.id);
      const notes = editor
        .getCurrentPageShapes()
        .filter((other) => isNote(other) && targetOf(other) === id)
        .map((note) => ({
          id: note.id,
          text: editor.getShapeUtil(note).getText(note)?.trim() ?? "",
        }));

      return {
        shape,
        label: editor.getShapeUtil(shape).getText(shape)?.trim() ?? "",
        hint: hintOf(shape),
        notes,
      };
    },
    [editor],
  );

  const [paths, setPaths] = useState("");
  const [note, setNote] = useState("");

  // Reload the fields when the selection moves to a different box. Keyed on the
  // id rather than the shape so that dragging the box does not reset them.
  const selectedId = selection?.shape.id;
  useEffect(() => {
    if (!selection) return;
    setPaths(selection.hint.paths.join("\n"));
    setNote(selection.hint.note);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  if (!selection) return null;

  function writeHint(hint: Hint) {
    if (!selection) return;
    // `ignore` keeps every keystroke out of the undo stack; the hint is metadata,
    // not a drawing action.
    editor.run(
      () =>
        editor.updateShape({
          id: selection.shape.id,
          type: selection.shape.type,
          // Meta is replaced wholesale, so the box's inside has to be carried over
          // deliberately: typing a hint must not cost the box its drill-down.
          meta: nodeMeta(hint, childCanvasIdOf(selection.shape)),
        }),
      { history: "ignore" },
    );
  }

  function handlePaths(value: string) {
    setPaths(value);
    writeHint({ paths: toPathList(value), note });
  }

  function handleNote(value: string) {
    setNote(value);
    writeHint({ paths: toPathList(paths), note: value });
  }

  function addNote() {
    if (!selection) return;
    const id = createShapeId();
    editor.createShape({
      id,
      type: "note",
      x: selection.shape.x,
      y: selection.shape.y + NODE_HEIGHT + 40,
      meta: noteMeta(fromShapeId(selection.shape.id)),
      props: { richText: toRichText("") },
    });
    editor.select(id);
    editor.setEditingShape(id);
  }

  return (
    <aside className="panel">
      <h2 className="panel__title">{selection.label || "Untitled box"}</h2>

      <label className="panel__field">
        <span>Where is this in the repo?</span>
        <textarea
          rows={3}
          value={paths}
          placeholder={"src/auth\nsrc/session"}
          onChange={(event) => handlePaths(event.target.value)}
        />
        <small>One path per line. Leave empty and Claude works it out.</small>
      </label>

      <label className="panel__field">
        <span>Anything Claude should know?</span>
        <textarea
          rows={3}
          value={note}
          placeholder="owns login and sessions"
          onChange={(event) => handleNote(event.target.value)}
        />
      </label>

      <button type="button" className="panel__add" onClick={addNote}>
        Add a note about this box
      </button>

      {selection.notes.length > 0 && (
        <ul className="panel__notes">
          {selection.notes.map((attached) => (
            <li key={attached.id}>{attached.text || "(empty note)"}</li>
          ))}
        </ul>
      )}
    </aside>
  );
}

function isNote(shape: TLShape): boolean {
  return shape.type === "note" || shape.type === "text";
}

function toPathList(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}
