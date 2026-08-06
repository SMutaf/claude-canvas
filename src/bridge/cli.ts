#!/usr/bin/env node
import { startBridge } from "./index.js";
import { SERVER_NAME, writeMcpConfig } from "./mcp-config.js";
import { DEFAULT_PORT, PRODUCT, VERSION } from "./product.js";

interface Options {
  port: number;
  writeConfig: boolean;
}

const USAGE = `${PRODUCT} ${VERSION} — a visual canvas for Claude Code

Usage: npx ${PRODUCT} [options]

Options:
  --port <n>    Port to listen on (default ${DEFAULT_PORT}, or $CANVAS_PORT)
  --no-config   Don't register the bridge in this project's .mcp.json
  -h, --help    Show this message

Leave it running while you work. Open the printed URL to see the canvas.`;

function parseArgs(argv: string[]): Options {
  const options: Options = { port: readPort(process.env.CANVAS_PORT), writeConfig: true };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      console.log(USAGE);
      process.exit(0);
    } else if (arg === "--version") {
      console.log(VERSION);
      process.exit(0);
    } else if (arg === "--no-config") {
      options.writeConfig = false;
    } else if (arg === "--port") {
      i += 1;
      options.port = readPort(argv[i], true);
    } else {
      fail(`Unknown option: ${arg}\n\n${USAGE}`);
    }
  }

  return options;
}

function readPort(raw: string | undefined, required = false): number {
  if (raw === undefined || raw === "") {
    if (required) fail("--port needs a number");
    return DEFAULT_PORT;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    fail(`Not a valid port: ${raw}`);
  }
  return port;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Is the thing already on this port our own bridge, or someone else's server? */
async function findExistingBridge(port: number): Promise<string | undefined> {
  try {
    const response = await fetch(`http://localhost:${port}/health`);
    const body = (await response.json()) as { product?: string; version?: string };
    return body.product === PRODUCT ? (body.version ?? "unknown") : undefined;
  } catch {
    return undefined;
  }
}

const options = parseArgs(process.argv.slice(2));

let bridge;
try {
  bridge = await startBridge(options.port);
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;

  // Running `npx claude-canvas` twice is a normal mistake, and it should read as
  // "it's already up" rather than a stack trace.
  const running = await findExistingBridge(options.port);
  if (running) {
    console.log(`${PRODUCT} ${running} is already running on http://localhost:${options.port}`);
    process.exit(0);
  }
  fail(
    `Port ${options.port} is taken by something else. Start on another port with ` +
      `--port <n> (and delete the "${SERVER_NAME}" entry from .mcp.json so it is rewritten).`,
  );
}

console.log(`${PRODUCT} ${VERSION}`);
console.log(`  canvas : ${bridge.url}`);
console.log(`  mcp    : ${bridge.mcpUrl}`);

if (options.writeConfig) {
  const outcome = writeMcpConfig(process.cwd(), bridge.mcpUrl);
  switch (outcome.kind) {
    case "created":
    case "updated":
      console.log(
        `\nRegistered "${SERVER_NAME}" in ${outcome.path}.` +
          `\nRestart Claude Code (or run /mcp) to pick it up.`,
      );
      break;
    case "unchanged":
      console.log(`\n"${SERVER_NAME}" is already registered in ${outcome.path}.`);
      break;
    case "skipped":
      console.log(
        `\nLeft ${outcome.path} alone because ${outcome.reason}. Register the bridge yourself:` +
          `\n  claude mcp add --transport http ${SERVER_NAME} ${bridge.mcpUrl}`,
      );
      break;
  }
} else {
  console.log(`\nRegister it with Claude Code once:`);
  console.log(`  claude mcp add --transport http ${SERVER_NAME} ${bridge.mcpUrl}`);
}

console.log(`\nOpen ${bridge.url} to see the canvas. Leave this running.`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void bridge.close().finally(() => process.exit(0));
  });
}
