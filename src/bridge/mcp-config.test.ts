import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { SERVER_NAME, writeMcpConfig } from "./mcp-config.js";

const MCP_URL = "http://localhost:4571/mcp";

function project(existing?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "claude-canvas-test-"));
  if (existing !== undefined) writeFileSync(join(dir, ".mcp.json"), existing, "utf8");
  return dir;
}

function read(dir: string): string {
  return readFileSync(join(dir, ".mcp.json"), "utf8");
}

describe("writing .mcp.json", () => {
  it("creates the file in a project that has none", () => {
    const dir = project();

    assert.equal(writeMcpConfig(dir, MCP_URL).kind, "created");
    assert.deepEqual(JSON.parse(read(dir)), {
      mcpServers: { [SERVER_NAME]: { type: "http", url: MCP_URL } },
    });
  });

  it("keeps other servers and unrelated keys when it merges", () => {
    const dir = project(
      JSON.stringify({
        $comment: "keep me",
        mcpServers: { other: { command: "node", args: ["other.js"] } },
      }),
    );

    assert.equal(writeMcpConfig(dir, MCP_URL).kind, "updated");

    const config = JSON.parse(read(dir));
    assert.equal(config.$comment, "keep me");
    assert.deepEqual(config.mcpServers.other, { command: "node", args: ["other.js"] });
    assert.deepEqual(config.mcpServers[SERVER_NAME], { type: "http", url: MCP_URL });
  });

  it("reports no change when the entry is already right, so a restart is quiet", () => {
    const dir = project();
    writeMcpConfig(dir, MCP_URL);

    assert.equal(writeMcpConfig(dir, MCP_URL).kind, "unchanged");
  });

  it("rewrites the entry when the port changed", () => {
    const dir = project();
    writeMcpConfig(dir, MCP_URL);

    const moved = "http://localhost:4600/mcp";
    assert.equal(writeMcpConfig(dir, moved).kind, "updated");
    assert.equal(JSON.parse(read(dir)).mcpServers[SERVER_NAME].url, moved);
  });

  it("refuses to touch a file it cannot parse", () => {
    const broken = "not json {";
    const dir = project(broken);

    const outcome = writeMcpConfig(dir, MCP_URL);
    assert.equal(outcome.kind, "skipped");
    assert.equal(read(dir), broken);
  });

  it("refuses to touch a file that is not a JSON object", () => {
    const dir = project("[1, 2, 3]");

    assert.equal(writeMcpConfig(dir, MCP_URL).kind, "skipped");
    assert.equal(read(dir), "[1, 2, 3]");
  });

  it("copes with a file that has no mcpServers key at all", () => {
    const dir = project(JSON.stringify({ somethingElse: true }));

    assert.equal(writeMcpConfig(dir, MCP_URL).kind, "updated");

    const config = JSON.parse(read(dir));
    assert.equal(config.somethingElse, true);
    assert.deepEqual(config.mcpServers[SERVER_NAME], { type: "http", url: MCP_URL });
  });

  it("ends the file with a newline", () => {
    const dir = project();
    writeMcpConfig(dir, MCP_URL);

    assert.ok(read(dir).endsWith("}\n"));
  });
});
