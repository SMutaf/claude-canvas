import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import type { CanvasSchema } from "./src/shared/schema.js";

const claude = new Client({ name: "reply", version: "0" });
await claude.connect(new StreamableHTTPClientTransport(new URL("http://localhost:4571/mcp")));

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = (await claude.callTool({ name, arguments: args })) as {
    content: { text: string }[];
  };
  return result.content.map((block) => block.text);
}

// Read first: the user has been editing, so this has to be an edit of what is
// actually on screen, not of what I remember drawing.
const blocks = await call("get_canvas");
const { baseVersion, canvas } = JSON.parse(blocks[blocks.length - 1] ?? "{}") as {
  baseVersion: number;
  canvas: CanvasSchema;
};

const theirs = canvas.notes.find((note) => note.text.trim().toLowerCase().startsWith("naber"));
if (!theirs) throw new Error("the user's note is not there any more");

const said = await call("render_canvas", {
  nodes: canvas.nodes,
  edges: canvas.edges,
  notes: [
    ...canvas.notes,
    // Same box as their note, so the placement puts it just below.
    { id: "reply", text: "iyim, senden naber?", target: theirs.target },
  ],
  baseVersion,
});

console.log(said[0]);
await claude.close();
