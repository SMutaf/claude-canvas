# claude-canvas

A visual canvas for Claude Code. Ask Claude to draw an architecture and it appears
on an infinite canvas in your browser; edit it, annotate it, press **Send**, and
Claude reads it back.

The point is to make it easy to get the diagram in your head into Claude — not to
turn you into a data-entry clerk.

## Install

Two steps, and the second one is usually done for you.

```sh
npx claude-canvas
```

That starts the bridge, prints the canvas URL, and registers itself in this
project's `.mcp.json`. Restart Claude Code (or run `/mcp`) and you will see the
`canvas` server with its two tools.

Leave the bridge running while you work, and open the printed URL — by default
<http://localhost:4571>.

If you would rather register it yourself:

```sh
npx claude-canvas --no-config
claude mcp add --transport http canvas http://localhost:4571/mcp
```

### Options

| Option | Meaning |
| --- | --- |
| `--port <n>` | Listen on another port (or set `CANVAS_PORT`). Default `4571`. |
| `--no-config` | Don't touch `.mcp.json`. |
| `--help`, `--version` | What you'd expect. |

Starting it twice is harmless: the second run notices the first and exits.

## Using it

**Claude → canvas.** Ask for a diagram: *"draw me a basic customer database
schema and show it on the canvas"*. Claude calls `render_canvas` and it appears.
Claude will not draw unprompted — it proposes, and draws once you agree.

**Canvas → Claude.** Draw boxes, arrows and notes with the normal tldraw tools,
or edit what Claude drew. Select a box to open the side panel, where you can say
which repo paths it maps to and leave a remark or a note. Then press **Send to
Claude** and ask about it: *"what's on my canvas?"*.

Send only *stages* the canvas on the bridge. Nothing is pushed into Claude's
context — Claude reads it when your next message makes it call `get_canvas`.

An empty hint is a complete answer. It means "work it out from the label and the
code", and Claude is told exactly that.

## What the tools do

| Tool | When Claude uses it |
| --- | --- |
| `render_canvas` | You asked for a diagram, or approved one it proposed. |
| `get_canvas` | You referred to your canvas or something you just sent. |

## The schema

Everything — the canvas, the bridge and Claude — speaks one shape, defined once
in `src/shared/schema.ts`:

```json
{
  "version": 1,
  "nodes": [{ "id": "n1", "label": "Users", "hint": { "paths": [], "note": "" }, "x": 120, "y": 80 }],
  "edges": [{ "id": "e1", "from": "n1", "to": "n2", "label": "bire-çok", "directed": false }],
  "notes": [{ "id": "note1", "text": "Split this?", "target": "n1", "x": 300, "y": 200 }]
}
```

`directed: true` draws an arrow (flow); `directed: false` draws a plain line (an
ERD-style relationship). Cardinality goes in the edge's `label` — there is no
separate field for it. Ids are stable and reused on the canvas, which is how your
edits stay attached to the boxes Claude drew.

## Development

```sh
npm install
npm run dev          # bridge with reload, serving the last built canvas
npm run build        # bridge + canvas
npm test             # schema, config writing, and the bridge end to end
npm run typecheck
```

`npm test` checks the real thing rather than a mock of it: a bridge on a random
port driven by a real MCP client and a real websocket, and the adapters driven by a
real tldraw editor running headlessly on jsdom — where the property under test is
that a schema comes back from the canvas unchanged. No test framework, just
`node --test`.

The adapter tests run with `--test-force-exit` because a tldraw editor keeps
handles alive that `dispose()` does not release. The rest of the suite runs without
it, so a genuine shutdown hang still shows up as a hang.

`http://localhost:4571/?demo` draws a built-in example, useful for checking the
canvas without Claude in the loop. `GET /health` reports the version and how many
canvases are connected.

## Scope

One session, one project, and no continuous sync in either direction — by design.

Not in this version: drawing from the canvas into new frontend code, reference
image upload, live sync, multiple users, a `type` on boxes (database vs service),
group/container boxes, swimlanes, custom tldraw shapes, and fields inside a box
(ERD columns, PK/FK). The schema is built to grow into those without breaking v1
payloads.

## License

MIT
