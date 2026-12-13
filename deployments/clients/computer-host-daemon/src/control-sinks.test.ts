/**
 * Round-trip smoke test for the daemon's fs/shell CONTROL SINKS. computer.test.ts exercises the
 * DesktopComputer methods directly; this test proves the wiring the DO actually uses: a `control`
 * message (fs_read / fs_write / fs_list / exec) arriving over the AgentThread WebSocket must reach
 * the DesktopComputer's FileProvider/ShellProvider and echo an `action_result` back keyed by the
 * requestId the DO awaits. We drive a REAL HostClient (over a fake socket) with a REAL DesktopComputer
 * rooted at a temp home, so nothing but the display/nut path is stubbed.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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

import { DesktopComputer } from "./computer.js";

let home: string;
let pc: DesktopComputer;

before(() => {
  home = mkdtempSync(join(tmpdir(), "control-sinks-"));
  pc = new DesktopComputer({ home });
});

after(() => {
  rmSync(home, { recursive: true, force: true });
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

/**
 * Boot a live HostClient whose file+shell+process surface IS the DesktopComputer, and hand back its
 * socket. `capabilities` narrows what the host offers, so a test can model a machine that has one and
 * not the other (the whole point of `spawn` being separate from `exec`).
 */
async function liveClient(capabilities: { shell?: boolean; processes?: boolean } = {}) {
  const { shell = true, processes = true } = capabilities;
  restoreWs = installFakeWebSocket();
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    embodimentName: "smoke desktop",
    fetchImpl: registerFetch(),
    files: pc,
    shell: shell ? pc : undefined,
    processes: processes ? pc : undefined,
  });
  liveClients.add(client);
  await client.start();
  await delay(0); // let the socket "open"
  return { client, ws: FakeWebSocket.last() };
}

/** Push a control message + wait for the sink to answer, returning the matching action_result. */
async function roundTrip(
  ws: FakeWebSocket,
  action: string,
  payload: Record<string, unknown>,
  requestId: string,
) {
  const before = ws.sent.length;
  const channelId = action === "spawn" ? "process" : action === "exec" ? "shell" : "files";
  ws.pushMessage({ type: "control", action, payload: { ...payload, channelId }, requestId });
  // Wait for the reply itself (a real subprocess or file write takes longer under load); only a 30 s outer limit fails.
  let res:
    | { type: string; action?: string; requestId?: string; result?: Record<string, unknown> }
    | undefined;
  for (const end = Date.now() + 30_000; !res && Date.now() < end; ) {
    await delay(20);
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

test("fs_write control sink writes through DesktopComputer and echoes a byte-count status", async () => {
  const { client, ws } = await liveClient();
  const result = await roundTrip(
    ws,
    "fs_write",
    { path: "note.txt", text: "round trip" },
    "rq-write",
  );
  assert.equal(result.ok, true);
  assert.equal(result.path, "note.txt");
  assert.match(String(result.status), /^wrote 10 bytes to .*note\.txt$/);
  client.stop();
});

test("fs_read control sink reads back what fs_write wrote", async () => {
  const { client, ws } = await liveClient();
  await roundTrip(ws, "fs_write", { path: "read-me.txt", text: "hello sink" }, "rq-w2");
  const result = await roundTrip(ws, "fs_read", { path: "read-me.txt" }, "rq-read");
  assert.equal(result.ok, true);
  assert.equal(result.content, "hello sink");
  client.stop();
});

test("fs_list control sink lists the home dir through the provider", async () => {
  const { client, ws } = await liveClient();
  await roundTrip(ws, "fs_write", { path: "listed.txt", text: "x" }, "rq-w3");
  const result = await roundTrip(ws, "fs_list", { path: "." }, "rq-list");
  assert.equal(result.ok, true);
  assert.match(String(result.listing), /- listed\.txt/);
  client.stop();
});

test("exec control sink runs a command through the ShellProvider and returns its output", async () => {
  const { client, ws } = await liveClient();
  const result = await roundTrip(ws, "exec", { command: "echo hi" }, "rq-exec");
  assert.equal(result.ok, true);
  assert.match(String(result.output), /\[exit 0\][\s\S]*hi/);
  client.stop();
});

test("exec control sink also accepts `code` (the DO's alternate key)", async () => {
  const { client, ws } = await liveClient();
  const result = await roundTrip(ws, "exec", { code: "echo alt" }, "rq-exec2");
  assert.equal(result.ok, true);
  assert.match(String(result.output), /alt/);
  client.stop();
});

// ── spawn: the SHELL-FREE execution path ──────────────────────────────────────────────────────────

test("spawn control sink runs an argv with the payload on stdin — no shell in the path", async () => {
  const { client, ws } = await liveClient();
  const result = await roundTrip(
    ws,
    "spawn",
    { argv: ["node", "-"], stdin: "console.log('from stdin')" },
    "rq-spawn",
  );
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0);
  assert.match(String(result.output), /from stdin/);
  client.stop();
});

test("spawn passes stdin through VERBATIM — shell metacharacters are just bytes here", async () => {
  const { client, ws } = await liveClient();
  // Every one of these would need escaping (or would break outright) inside a heredoc or a quoted
  // `-c`. On stdin they are inert, which is the reason this path exists.
  const src = `console.log(['$(rm -rf /)', "\`whoami\`", "it's", 'CAGI_PY_EOF', '\u03c0'].join('|'))`;
  const result = await roundTrip(ws, "spawn", { argv: ["node", "-"], stdin: src }, "rq-spawn-meta");
  assert.equal(result.ok, true);
  assert.match(String(result.output), /\$\(rm -rf \/\)\|`whoami`\|it's\|CAGI_PY_EOF\|\u03c0/);
  client.stop();
});

test("spawn reports a non-zero exit code rather than throwing it away", async () => {
  const { client, ws } = await liveClient();
  const result = await roundTrip(
    ws,
    "spawn",
    { argv: ["node", "-e", "console.error('boom'); process.exit(4)"] },
    "rq-spawn-code",
  );
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 4);
  assert.match(String(result.output), /boom/);
  client.stop();
});

test("an empty argv is refused by the declared process schema", async () => {
  const { client, ws } = await liveClient();
  const result = await roundTrip(ws, "spawn", { argv: [] }, "rq-spawn-probe");
  assert.equal(result.ok, false);
  assert.notEqual(result.supported, true);
  assert.match(String(result.error), /invalid payload/);
  client.stop();
});

test("a host with NO process capability answers the probe WITHOUT supported — a usable 'no'", async () => {
  const { client, ws } = await liveClient({ processes: false });
  const result = await roundTrip(ws, "spawn", { argv: [] }, "rq-spawn-none");
  assert.equal(result.ok, false);
  assert.notEqual(result.supported, true);
  assert.match(String(result.error), /not declared/);
  client.stop();
});

test("a shell-LESS host can still spawn — exec is refused, spawn is not", async () => {
  // The case the whole capability split exists for: no `/bin/sh`, but processes start fine, so code
  // still runs. `exec` must say so plainly instead of the caller guessing.
  const { client, ws } = await liveClient({ shell: false });
  const refused = await roundTrip(ws, "exec", { command: "echo hi" }, "rq-noshell-exec");
  assert.equal(refused.ok, false);
  assert.match(String(refused.error), /not declared/);

  const ran = await roundTrip(
    ws,
    "spawn",
    { argv: ["node", "-"], stdin: "console.log('still ran')" },
    "rq-noshell-spawn",
  );
  assert.equal(ran.ok, true);
  assert.match(String(ran.output), /still ran/);
  client.stop();
});
