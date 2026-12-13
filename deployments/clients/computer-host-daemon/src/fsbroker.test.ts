/**
 * Round-trip smoke test for the daemon's remote-host FILE BROKER control sinks (docs/architecture/platform/NETWORK_FS.md
 * §4b). Where control-sinks.test.ts proves the whole-home `fs_read/fs_write/fs_list` path, this proves the
 * EXPORTS-SCOPED broker the DO's `/internal/fs-*` relays drive: a `control` message (fs_stat / fs_ls /
 * fs_read_range / fs_write_bytes / fs_tail) arriving over the AgentThread WebSocket must reach the
 * LocalFileBroker and echo an `action_result` keyed by the requestId — AND enforce the export allowlist
 * (a path outside every export answers `not_exported`). A REAL HostClient over a fake socket, a REAL
 * LocalFileBroker rooted at a temp export dir.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";

import { HostClient } from "@commandagi/host-core";
import {
  FakeWebSocket,
  delay,
  installFakeWebSocket,
  routedFetch,
} from "@commandagi/host-core/testkit";

import { LocalFileBroker } from "./fsbroker.js";

let root: string;
let broker: LocalFileBroker;

before(() => {
  root = mkdtempSync(join(tmpdir(), "fsbroker-"));
  writeFileSync(join(root, "servo.log"), "l1\nl2\nl3\n");
  broker = new LocalFileBroker([{ name: "logs", path: root, writable: true }]);
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

let restoreWs: (() => void) | null = null;
const liveClients = new Set<HostClient>();
afterEach(() => {
  for (const client of liveClients) client.stop();
  liveClients.clear();
  restoreWs?.();
  restoreWs = null;
});

function registerFetch() {
  return routedFetch({
    "/embodiment-threads": () => ({ threadId: "thr1", projectId: "proj1" }),
    "/connect-embodiment": () => ({
      embodimentId: "dev1",
      containerId: "world1",
      token: "wtoken",
      controlUrl: "https://api.x/rt/run/sess1?embodiment=dev1",
      model: "gpt",
    }),
  });
}

async function liveClient() {
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    embodimentName: "smoke desktop",
    fetchImpl: registerFetch(),
    fileBroker: broker,
  });
  liveClients.add(client);
  await client.start();
  await delay(0);
  return { client, ws: FakeWebSocket.last() };
}

async function roundTrip(
  ws: FakeWebSocket,
  action: string,
  payload: Record<string, unknown>,
  requestId: string,
) {
  const before = ws.sent.length;
  ws.pushMessage({
    type: "control",
    action,
    payload: { ...payload, channelId: "file-broker" },
    requestId,
  });
  let res:
    | { type: string; action?: string; requestId?: string; result?: Record<string, unknown> }
    | undefined;
  // Wait for the reply itself; only a 30 s outer limit fails.
  for (const end = Date.now() + 30_000; !res && Date.now() < end; ) {
    await delay(10);
    res = ws
      .outbound<{
        type: string;
        action?: string;
        requestId?: string;
        result?: Record<string, unknown>;
      }>()
      .slice(before)
      .find((m) => m.type === "action_result" && m.requestId === requestId);
  }
  assert.ok(res, `expected an action_result for ${action} (requestId=${requestId})`);
  assert.equal(res!.action, action);
  return res!.result ?? {};
}

test("fs_ls lists the export root's files with sizes", async () => {
  const { client, ws } = await liveClient();
  const result = await roundTrip(ws, "fs_ls", { path: "logs" }, "rq-ls");
  assert.equal(result.ok, true);
  const entries = result.entries as { name: string; isDir: boolean; size: number }[];
  const servo = entries.find((e) => e.name === "servo.log");
  assert.ok(servo, "servo.log should be listed");
  assert.equal(servo!.isDir, false);
  assert.equal(servo!.size, 9);
  client.stop();
});

test("fs_stat resolves a file under the export; a non-exported path answers not_exported", async () => {
  const { client, ws } = await liveClient();
  const ok = await roundTrip(ws, "fs_stat", { path: "logs/servo.log" }, "rq-stat");
  assert.equal(ok.ok, true);
  assert.equal(ok.exists, true);
  assert.equal(ok.size, 9);
  const denied = await roundTrip(ws, "fs_stat", { path: "secrets/id_rsa" }, "rq-stat2");
  assert.equal(denied.ok, false);
  assert.match(String(denied.error), /not_exported/);
  client.stop();
});

test("fs_read_range returns base64 bytes; a ranged read honors offset+length", async () => {
  const { client, ws } = await liveClient();
  const whole = await roundTrip(ws, "fs_read_range", { path: "logs/servo.log" }, "rq-read");
  assert.equal(whole.ok, true);
  assert.equal(Buffer.from(String(whole.base64), "base64").toString(), "l1\nl2\nl3\n");
  assert.equal(whole.eof, true);
  const slice = await roundTrip(
    ws,
    "fs_read_range",
    { path: "logs/servo.log", offset: 3, length: 2 },
    "rq-read2",
  );
  assert.equal(Buffer.from(String(slice.base64), "base64").toString(), "l2");
  assert.equal(slice.eof, false);
  client.stop();
});

test("fs_tail slices after an offset and reports the next resume point", async () => {
  const { client, ws } = await liveClient();
  const tail = await roundTrip(ws, "fs_tail", { path: "logs/servo.log", after: 6 }, "rq-tail");
  assert.equal(tail.ok, true);
  assert.equal(Buffer.from(String(tail.base64), "base64").toString(), "l3\n");
  assert.equal(tail.next, 9);
  assert.equal(tail.eof, true);
  client.stop();
});

test("fs_write_bytes writes through to the export and reads back", async () => {
  const { client, ws } = await liveClient();
  const w = await roundTrip(
    ws,
    "fs_write_bytes",
    { path: "logs/note.txt", base64: Buffer.from("hi broker").toString("base64") },
    "rq-w",
  );
  assert.equal(w.ok, true);
  assert.equal(w.bytes, 9);
  const back = await roundTrip(ws, "fs_read_range", { path: "logs/note.txt" }, "rq-w-read");
  assert.equal(Buffer.from(String(back.base64), "base64").toString(), "hi broker");
  client.stop();
});
