/**
 * The extension bridge's socket under a long config folder. Every throwaway-HOME desktop run (a long
 * XDG_CONFIG_HOME) reported `lastError: listen EADDRINUSE …/extension.sock`: the path was past the Unix socket limit
 * (108 bytes on Linux), and Linux reports that as "address in use". A path that long now becomes a short one in a
 * per-user /tmp folder, the same for the daemon and the native-host relay.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { defaultSocketPath, ExtensionBridge, shortSocketPath } from "./bridge.js";

test("a socket path past the Unix limit becomes a short, stable, per-folder one", () => {
  const short = "/home/a/.config/commandagi/extension.sock";
  assert.equal(shortSocketPath(short), short, "a path that fits is kept");
  const long = `/tmp/${"x".repeat(120)}/commandagi/extension.sock`;
  const a = shortSocketPath(long, 1000);
  assert.ok(Buffer.byteLength(a) < 104, a);
  assert.match(a, /^\/tmp\/commandagi-1000\/ext-[0-9a-f]{16}\.sock$/);
  assert.equal(shortSocketPath(long, 1000), a, "the daemon and the relay compute the same path");
  assert.notEqual(shortSocketPath(long.replace("x", "y"), 1000), a, "two config folders never share a socket");
});

test("the bridge listens under a config folder too deep for a Unix socket, and a relay reaches it", { skip: process.platform === "win32" && "named pipes on Windows" }, async () => {
  const base = mkdtempSync(join(tmpdir(), "cagi-long-"));
  const dir = join(base, "a-very-long-folder-name-".repeat(5), "commandagi");
  mkdirSync(dir, { recursive: true });
  const before = process.env.COMMANDAGI_CONFIG_DIR;
  process.env.COMMANDAGI_CONFIG_DIR = dir;
  const errors: unknown[] = [];
  const bridge = new ExtensionBridge({ onError: (e) => errors.push(e) });
  try {
    assert.ok(Buffer.byteLength(join(dir, "extension.sock")) >= 108, "the plain path would not fit");
    assert.equal(bridge.socketPath, defaultSocketPath());
    bridge.start();
    await new Promise<void>((resolve, reject) => {
      const sock = connect(bridge.socketPath);
      sock.on("connect", () => {
        sock.destroy();
        resolve();
      });
      sock.on("error", reject);
    });
    assert.deepEqual(errors, []);
  } finally {
    bridge.stop();
    if (before === undefined) delete process.env.COMMANDAGI_CONFIG_DIR;
    else process.env.COMMANDAGI_CONFIG_DIR = before;
    rmSync(base, { recursive: true, force: true });
  }
});
