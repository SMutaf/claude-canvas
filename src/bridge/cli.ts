#!/usr/bin/env node
import { DEFAULT_PORT, startBridge } from "./index.js";

function readPort(argv: string[]): number {
  const flag = argv.indexOf("--port");
  const raw = flag !== -1 ? argv[flag + 1] : process.env.CANVAS_PORT;
  if (!raw) return DEFAULT_PORT;

  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`Invalid port: ${raw}`);
    process.exit(1);
  }
  return port;
}

const bridge = await startBridge(readPort(process.argv.slice(2)));

console.log(`claude-canvas bridge listening on ${bridge.url}`);
console.log(`  canvas : ${bridge.url}`);
console.log(`  mcp    : ${bridge.mcpUrl}`);
console.log("");
console.log("Register it with Claude Code (once per project):");
console.log(`  claude mcp add --transport http canvas ${bridge.mcpUrl}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void bridge.close().finally(() => process.exit(0));
  });
}
