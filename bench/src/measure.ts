import Anthropic from "@anthropic-ai/sdk";

import { canvasSchema, type CanvasSchema } from "../../src/shared/schema.js";
import type { ApiTool } from "./bridge-harness.js";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
}

export interface ToolCallResult {
  usage: Usage;
  stopReason: string | null;
  /** The render_canvas argument, parsed against the canonical schema. */
  schema?: CanvasSchema;
  /** Set when the model produced something that is not a valid canvas. */
  invalid?: string;
}

export interface MeasureOptions {
  model: string;
  maxTokens: number;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

export function createClient(): Anthropic {
  // Zero-arg construction on purpose: it resolves ANTHROPIC_API_KEY, an
  // ANTHROPIC_AUTH_TOKEN, or an `ant auth login` profile, in that order.
  try {
    return new Anthropic();
  } catch {
    throw new MissingCredentials();
  }
}

/**
 * The first thing anyone meets when running this without credentials, so it says
 * what to do rather than where the SDK threw.
 */
export class MissingCredentials extends Error {
  constructor() {
    super(
      [
        "No Anthropic credentials found, so nothing can be measured.",
        "",
        "Set one of these and run again:",
        "  export ANTHROPIC_API_KEY=sk-ant-...",
        "  ant auth login            # stores a profile the SDK picks up",
        "",
        "Everything except the API calls works without them:",
        "  npm run test:core         # includes the scoring tests",
      ].join("\n"),
    );
    this.name = "MissingCredentials";
  }
}

/** True when a failure is the credentials being absent rather than a real error. */
export function isMissingCredentials(error: unknown): boolean {
  return (
    error instanceof MissingCredentials ||
    (error instanceof Error && /Could not resolve authentication method/.test(error.message))
  );
}

function usageOf(message: Anthropic.Message): Usage {
  return {
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
    cacheCreationTokens: message.usage.cache_creation_input_tokens ?? 0,
  };
}

/**
 * Runs one turn that must answer with `render_canvas`, and reports both the
 * diagram and what the turn cost.
 *
 * `render_canvas` is forced rather than left to the model's judgement: the
 * measurement is of the diagram it writes and what writing it costs, not of
 * whether it decides to draw. Leaving the choice open would mean some runs
 * produce prose and cannot be scored at all.
 */
export async function measureRender(
  client: Anthropic,
  tools: ApiTool[],
  messages: Anthropic.MessageParam[],
  options: MeasureOptions,
): Promise<ToolCallResult> {
  const message = await client.messages.create({
    model: options.model,
    max_tokens: options.maxTokens,
    tools: tools as unknown as Anthropic.Tool[],
    tool_choice: { type: "tool", name: "render_canvas" },
    ...(options.effort ? { output_config: { effort: options.effort } } : {}),
    messages,
  });

  const usage = usageOf(message);
  const call = message.content.find((block) => block.type === "tool_use");

  if (!call || call.type !== "tool_use") {
    return { usage, stopReason: message.stop_reason, invalid: "no render_canvas call" };
  }

  // baseVersion is not part of the diagram; drop it before validating.
  const { baseVersion: _baseVersion, ...args } = call.input as Record<string, unknown>;
  const parsed = canvasSchema.safeParse(args);
  if (!parsed.success) {
    return {
      usage,
      stopReason: message.stop_reason,
      invalid: `render_canvas arguments failed validation: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("; ")}`,
    };
  }

  return { usage, stopReason: message.stop_reason, schema: parsed.data };
}

/**
 * The tool definitions are sent on every request but written once per session, so
 * their cost belongs in its own line of the report rather than smeared across the
 * per-edit numbers. Measured by counting the same request with and without them.
 */
export async function measureToolOverhead(
  client: Anthropic,
  tools: ApiTool[],
  model: string,
): Promise<{ withTools: number; withoutTools: number; overhead: number; perTool: Record<string, number> }> {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: "." }];

  const count = async (subset: ApiTool[]) => {
    const result = await client.messages.countTokens({
      model,
      messages,
      ...(subset.length > 0 ? { tools: subset as unknown as Anthropic.Tool[] } : {}),
    });
    return result.input_tokens;
  };

  const withoutTools = await count([]);
  const withTools = await count(tools);

  const perTool: Record<string, number> = {};
  for (const tool of tools) {
    perTool[tool.name] = (await count([tool])) - withoutTools;
  }

  return { withTools, withoutTools, overhead: withTools - withoutTools, perTool };
}

/**
 * Builds the conversation an edit really happens in: the user asks, Claude reads
 * the canvas, the bridge answers, and the turn being measured is the one that
 * writes the diagram back. The read's payload is in the input, which is the whole
 * point — that is the cost of having to resend everything.
 */
export function editConversation(
  opening: string,
  getCanvasPayload: string,
  request: string,
): Anthropic.MessageParam[] {
  return [
    { role: "user", content: opening },
    {
      role: "assistant",
      content: [
        { type: "tool_use", id: "toolu_bench_get_canvas", name: "get_canvas", input: {} },
      ],
    },
    {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_bench_get_canvas",
          content: [{ type: "text", text: getCanvasPayload }],
        },
        { type: "text", text: request },
      ],
    },
  ];
}
