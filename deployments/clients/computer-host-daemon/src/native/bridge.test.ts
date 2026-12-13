/**
 * Hermetic tests for the NativeSensorBridge JSON-over-stdio transport. We never depend on a real
 * native binary: the happy path runs a tiny Node helper script (`node -e …`) that speaks the protocol,
 * and the crash/timeout paths inject a fake `spawn` so no process is started at all. Only node: builtins.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";

import { NativeSensorBackend, NativeSensorBridge, parseHelperSpec } from "./bridge.js";

/**
 * A line-delimited JSON helper, expressed as a `node -e` one-liner so tests stay self-contained.
 * It probes `lidar` true / `force` false, and on pull(lidar) returns a cagipcd1-ish sample.
 */
const HELPER_SRC = `
const rl = require('readline').createInterface({ input: process.stdin });
rl.on('line', (line) => {
  line = line.trim(); if (!line) return;
  let req; try { req = JSON.parse(line); } catch { return; }
  const { id, op, sensor } = req;
  if (op === 'probe') {
    process.stdout.write(JSON.stringify({ id, ok: sensor === 'lidar' }) + '\\n');
  } else if (op === 'pull') {
    if (sensor === 'lidar') {
      const blob = Buffer.from('CAGIPCD1');
      process.stdout.write(JSON.stringify({ id, ok: true, sample: { base64: blob.toString('base64'), format: 'cagipcd1' } }) + '\\n');
    } else {
      process.stdout.write(JSON.stringify({ id, ok: true, sample: null }) + '\\n');
    }
  } else {
    process.stdout.write(JSON.stringify({ id, ok: false, error: 'bad op' }) + '\\n');
  }
});
`;

function helperArgv(): string[] {
  return [process.execPath, "-e", HELPER_SRC];
}

test("parseHelperSpec splits an argv spec and rejects empties", () => {
  assert.deepEqual(parseHelperSpec("python3 helper.py --depth"), [
    "python3",
    "helper.py",
    "--depth",
  ]);
  assert.deepEqual(parseHelperSpec("/usr/bin/cagi"), ["/usr/bin/cagi"]);
  assert.equal(parseHelperSpec(""), null);
  assert.equal(parseHelperSpec(undefined), null);
});

test("an unconfigured bridge is never configured and probe/pull are falsy", async () => {
  const bridge = new NativeSensorBridge({ helper: undefined });
  assert.equal(bridge.configured, false);
  assert.equal(await bridge.probe("lidar"), false);
  assert.equal(await bridge.pull("lidar"), null);
  await bridge.dispose();
});

test("probe happy path: helper answers true for lidar, false for force", async () => {
  const bridge = new NativeSensorBridge({ helper: helperArgv() });
  assert.equal(bridge.configured, true);
  assert.equal(await bridge.probe("lidar"), true);
  assert.equal(await bridge.probe("force"), false);
  await bridge.dispose();
});

test("pull happy path: helper returns a sample object; null when none ready", async () => {
  const bridge = new NativeSensorBridge({ helper: helperArgv() });
  const sample = await bridge.pull("lidar");
  assert.ok(sample, "expected a sample");
  assert.equal(sample?.format, "cagipcd1");
  assert.equal(Buffer.from(String(sample?.base64), "base64").toString(), "CAGIPCD1");
  assert.equal(await bridge.pull("force"), null);
  await bridge.dispose();
});

test("NativeSensorBackend adapts the bridge and reuses one helper", async () => {
  const bridge = new NativeSensorBridge({ helper: helperArgv() });
  const lidar = new NativeSensorBackend(bridge, "lidar");
  const force = new NativeSensorBackend(bridge, "force");
  assert.equal(await lidar.probe("lidar"), true);
  assert.equal(await force.probe("force"), false);
  assert.ok(await lidar.pull("lidar"));
  await bridge.dispose();
});

/** A fake child process whose stdin write throws — to exercise the write-failure teardown path. */
function fakeBrokenChild() {
  const child = new EventEmitter() as EventEmitter & {
    stdin: { write: () => never };
    stdout: PassThrough;
    stderr: PassThrough;
    kill: () => void;
  };
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = {
    write() {
      throw new Error("broken pipe");
    },
  };
  child.kill = () => {};
  return child;
}

test("crash path: a child whose write throws yields null, never throwing into the loop", async () => {
  const spawnImpl = (() => fakeBrokenChild()) as unknown as NativeBridgeSpawn;
  const bridge = new NativeSensorBridge({ helper: ["whatever"], spawnImpl });
  assert.equal(await bridge.probe("lidar"), false);
  assert.equal(await bridge.pull("lidar"), null);
  await bridge.dispose();
});

test("crash path: helper that exits immediately rejects in-flight requests as null", async () => {
  // A helper that prints nothing and exits — the request must time out / fail to null, not hang.
  const bridge = new NativeSensorBridge({
    helper: [process.execPath, "-e", "process.exit(0)"],
    requestTimeoutMs: 500,
  });
  assert.equal(await bridge.probe("lidar"), false);
  await bridge.dispose();
});

test("timeout path: a silent helper resolves probe false within the timeout", async () => {
  const bridge = new NativeSensorBridge({
    helper: [process.execPath, "-e", "setInterval(()=>{}, 1000)"],
    requestTimeoutMs: 300,
  });
  const start = Date.now();
  assert.equal(await bridge.probe("lidar"), false);
  assert.ok(Date.now() - start < 2000, "should resolve via timeout, not hang");
  await bridge.dispose();
});

// Local alias so the cast above reads clearly without importing node types we don't need.
type NativeBridgeSpawn = NonNullable<
  ConstructorParameters<typeof NativeSensorBridge>[0]
>["spawnImpl"];
