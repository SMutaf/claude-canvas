import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The name the canvas tools appear under in Claude Code. */
export const SERVER_NAME = "canvas";

export type ConfigOutcome =
  | { kind: "created" | "updated" | "unchanged"; path: string }
  | { kind: "skipped"; path: string; reason: string };

/**
 * Registers the bridge in the project's `.mcp.json`, so setting up is starting
 * the process and nothing else — no `claude mcp add` to remember.
 *
 * `.mcp.json` is a shared project file that may already list other servers, so
 * this merges rather than overwrites, and refuses to touch a file it cannot
 * parse rather than replacing something it does not understand.
 */
export function writeMcpConfig(dir: string, mcpUrl: string): ConfigOutcome {
  const path = join(dir, ".mcp.json");
  const entry = { type: "http", url: mcpUrl };

  if (!existsSync(path)) {
    save(path, { mcpServers: { [SERVER_NAME]: entry } });
    return { kind: "created", path };
  }

  let config: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { kind: "skipped", path, reason: "it is not a JSON object" };
    }
    config = parsed as Record<string, unknown>;
  } catch {
    return { kind: "skipped", path, reason: "it is not valid JSON" };
  }

  const servers = asObject(config["mcpServers"]) ?? {};
  const current = servers[SERVER_NAME];
  if (JSON.stringify(current) === JSON.stringify(entry)) {
    return { kind: "unchanged", path };
  }

  save(path, { ...config, mcpServers: { ...servers, [SERVER_NAME]: entry } });
  return { kind: "updated", path };
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function save(path: string, config: unknown): void {
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}
