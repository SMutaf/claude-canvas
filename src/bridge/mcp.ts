import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import {
  canvasIntegrityIssues,
  canvasSchemaShape,
  emptyCanvas,
  HINT_CONTRACT,
  type CanvasSchema,
} from "../shared/schema.js";

/**
 * The bridge exposes exactly two tools. Their descriptions carry the reading
 * contract on purpose: Claude Code may not consume MCP resources/prompts, so
 * everything the model needs to know has to live in the tool descriptions and
 * in the returned payload.
 */
export function createMcpServer(): McpServer {
  const server = new McpServer({
    name: "canvas",
    version: "0.1.0",
  });

  server.registerTool(
    "get_canvas",
    {
      title: "Read the user's canvas",
      description: [
        "Returns the diagram the user last sent from their visual canvas, as the canonical schema.",
        "Call this when the user refers to their canvas, their diagram, or something they just sent.",
        HINT_CONTRACT,
      ].join(" "),
    },
    async () => canvasPayload(emptyCanvas(), "Nothing has been sent from the canvas yet."),
  );

  server.registerTool(
    "render_canvas",
    {
      title: "Draw a diagram on the user's canvas",
      description: [
        "Pushes a diagram to the user's visual canvas so they can see and edit it.",
        "Call this when the user wants to see or draw a diagram on the canvas,",
        "OR when they approve an architecture you proposed.",
        "Never call it on your own initiative.",
        "Use `directed: true` for flow arrows and `directed: false` for ERD-style relationships,",
        "putting cardinality such as \"bire-çok\" or \"1:N\" in the edge's `label`.",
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

      return {
        content: [
          {
            type: "text" as const,
            text:
              `[stub] Accepted a valid canvas (${canvas.nodes.length} nodes, ` +
              `${canvas.edges.length} edges, ${canvas.notes.length} notes). ` +
              "Drawing it is wired up in milestone M3.",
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
