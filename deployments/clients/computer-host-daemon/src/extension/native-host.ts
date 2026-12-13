/**
 * com.commandagi.host — the native-messaging relay Chrome spawns when the companion extension
 * calls `chrome.runtime.connectNative()`. It is deliberately tiny and stateless: it bridges the
 * extension's length-prefixed stdio frames to the RUNNING daemon over the local socket that
 * {@link ExtensionBridge} listens on. The daemon process itself is never spawned by Chrome — this
 * relay just finds it (the clean split: Chrome owns this process's lifetime, we own the daemon's).
 *
 *   extension ⇄ stdio frames (this process) ⇄ ndjson on the local socket ⇄ daemon
 *
 * Direction of requests is daemon → extension (`{id, method, params}` out, `{id, result|error}`
 * back). The only extension-initiated message we answer ourselves is `ping` (the connectivity
 * probe the background worker sends on connect) — and only when the daemon is unreachable, so the
 * extension can tell "daemon down" apart from "all good".
 *
 * Run via the launcher script that `install.ts` registers as the manifest `path`
 * (ELECTRON_RUN_AS_NODE-safe: the desktop app's binary doubles as node for this entry).
 */
import { connect } from "node:net";

import { defaultSocketPath } from "./bridge.js";
import { encodeFrame, FrameDecoder } from "./framing.js";

const socketPath = process.env.COMMANDAGI_EXT_SOCKET || defaultSocketPath();

function writeToExtension(msg: unknown): void {
  try {
    process.stdout.write(encodeFrame(msg));
  } catch {
    // Oversized or stdout gone — nothing useful to do; Chrome will reap us.
  }
}

const sock = connect(socketPath);
let daemonUp = false;

sock.on("connect", () => {
  daemonUp = true;
});
sock.on("error", () => {
  daemonUp = false;
});
sock.on("close", () => {
  daemonUp = false;
  // The daemon went away; Chrome should see the channel die so the extension reconnects later.
  process.exit(0);
});

// daemon → extension: ndjson lines become stdio frames.
let carry = "";
sock.on("data", (chunk) => {
  carry += chunk.toString("utf8");
  for (;;) {
    const nl = carry.indexOf("\n");
    if (nl < 0) break;
    const line = carry.slice(0, nl);
    carry = carry.slice(nl + 1);
    if (!line.trim()) continue;
    try {
      writeToExtension(JSON.parse(line));
    } catch {
      // Skip a malformed line rather than dying.
    }
  }
});

// extension → daemon: stdio frames become ndjson lines.
const decoder = new FrameDecoder((msg) => {
  const m = msg as { id?: unknown; method?: unknown };
  if (!daemonUp) {
    // Answer pings honestly so the extension can surface "daemon not running".
    if (m && typeof m === "object" && m.method === "ping") {
      writeToExtension({ id: m.id, error: "commandagi daemon not running" });
    }
    return;
  }
  sock.write(JSON.stringify(msg) + "\n");
});

process.stdin.on("data", (chunk: Buffer) => decoder.feed(chunk));
process.stdin.on("end", () => process.exit(0));
