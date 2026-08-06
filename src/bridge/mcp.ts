import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  canvasIntegrityIssues,
  canvasSchemaShape,
  emptyCanvas,
  HINT_CONTRACT,
  type CanvasSchema,
} from "../shared/schema.js";
import type { CanvasHub } from "./canvas-hub.js";
import { SERVER_NAME } from "./mcp-config.js";
import { VERSION } from "./product.js";

/**
 * The bridge exposes exactly two tools. Their descriptions carry the reading
 * contract on purpose: Claude Code may not consume MCP resources/prompts, so
 * everything the model needs to know has to live in the tool descriptions and
 * in the returned payload.
 */
export function createMcpServer(hub: CanvasHub, canvasUrl: string): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: VERSION,
  });

  server.registerTool(
    "get_canvas",
    {
      title: "Read the user's canvas",
      description: [
        "Returns the diagram the user last sent from their visual canvas, as the canonical schema.",
        "Call this when the user refers to their canvas, their diagram, a box they drew,",
        "or something they just sent. Do not call it speculatively at the start of a task,",
        "and do not poll it — it returns whatever the user last pressed Send on, nothing newer.",
        HINT_CONTRACT,
        "Node ids are stable: reuse them if you later redraw the diagram, so the user's",
        "own edits and notes stay attached to the right boxes.",
      ].join(" "),
    },
    async () => {
      const staged = hub.stagedCanvas();
      if (!staged) {
        return canvasPayload(
          emptyCanvas(),
          "The user has not sent anything from the canvas yet — this is empty because " +
            "they have not pressed Send, not because the canvas failed to load.",
        );
      }

      const { schema, at } = staged;
      return canvasPayload(
        schema,
        `The user sent this from their canvas at ${at.toLocaleTimeString()} ` +
          `(${schema.nodes.length} nodes, ${schema.edges.length} edges, ` +
          `${schema.notes.length} notes).`,
      );
    },
  );

  server.registerTool(
    "render_canvas",
    {
      title: "Draw a diagram on the user's canvas",
      description: [
        "Pushes a diagram to the user's visual canvas so they can see and edit it.",
        "Call this when the user asks to see or draw something on the canvas,",
        "OR when they approve an architecture you proposed.",
        "Never call it on your own initiative — not to illustrate an explanation they",
        "did not ask to see, and not to show work in progress. Propose first, draw once they agree.",
        "Use `directed: true` for flow arrows and `directed: false` for ERD-style relationships,",
        "putting cardinality such as \"bire-çok\" or \"1:N\" in the edge's `label`.",
        "When redrawing a diagram that already exists, reuse the ids it came back with,",
        "so the user's edits and notes stay attached instead of being replaced by new boxes.",
      ].join(" "),
      inputSchema: canvasSchemaShape,
    },
    async (canvas) => {
      const issues = canvasIntegrityIssues(canvas);
      if (issues.length > 0) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: issues.join("\n") }],
        };
      }

      const reached = hub.draw(canvas);
      const drawn =
        `${canvas.nodes.length} nodes, ${canvas.edges.length} edges, ` +
        `${canvas.notes.length} notes`;

      // Deliberately terse: the user can see the diagram, so echoing it back
      // would only spend tokens on something already on their screen.
      return {
        content: [
          {
            type: "text" as const,
            text:
              reached > 0
                ? `Sent to the canvas (${drawn}).`
                : `No canvas is open, so nothing is on screen yet (${drawn}). ` +
                  `Tell the user to open ${canvasUrl} — it will appear as soon as they do.`,
          },
        ],
      };
    },
  );

  return server;
}

/** Every canvas we hand back leads with the contract, then the schema itself. */
function canvasPayload(canvas: CanvasSchema, lead: string) {
  return {
    content: [
      { type: "text" as const, text: `${lead} ${HINT_CONTRACT}` },
      { type: "text" as const, text: JSON.stringify(canvas, null, 2) },
    ],
  };
}
