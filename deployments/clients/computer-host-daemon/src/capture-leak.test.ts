/**
 * Hung capture tools on the platform link. A host once had 12 `arecord` and 6 `xwd` children at once: every
 * reconnect started one more microphone loop beside the one still recording, a cadence change started a second
 * screen capture beside one still running, and each `xwd` blocked on its X server stayed until its timeout. Here
 * the link is the real one (HostManager → HostClient → DesktopComputer → the local host's computer driver) and
 * the tools are fakes that hang and ignore SIGTERM, so only the loops and the kill at the timeout are measured.
 */
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { FakeWebSocket, delay, installFakeWebSocket } from "@commandagi/host-core/testkit";

import { createComputerHost } from "../../../../packages/runtime/local-host/computer-host.mjs";
import { createComputer, runFile } from "../../../../packages/runtime/local-host/drivers/computer.mjs";
import { HostManager } from "./host.js";
import type { HostConfig } from "./config.js";

/** A capture tool that never ends: it notes its pid in `log`, ignores SIGTERM and sleeps (exec keeps the pid; the screen's PATH holds only the fakes). */
async function hangingTool(dir: string, name: string, log: string): Promise<string> {
  const file = join(dir, name);
  await writeFile(file, `#!/bin/sh\necho $$ >> '${log}'\ntrap '' TERM\nexec /bin/sleep 60\n`);
  await chmod(file, 0o755);
  return file;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pids = async (log: string) =>
  (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean).map(Number);

function platformFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    const json = (body: unknown) =>
      ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }) as Response;
    if (url.includes("/embodiment-threads")) return json({ threadId: "thr1" });
    if (url.includes("/connect-embodiment"))
      return json({ embodimentId: "dev1", containerId: "w", token: "tok1", controlUrl: "https://api.x/rt/run/thr1" });
    return { ok: false, status: 404, json: async () => ({}), text: async () => "" } as Response;
  }) as typeof fetch;
}

const config = (over: Partial<HostConfig>): HostConfig => ({
  baseUrl: "https://api.x",
  apiKey: "cagi_test",
  embodimentName: "This computer",
  available: true,
  monetize: false,
  frameIntervalMs: 20,
  scale: 0.5,
  jpegQuality: 60,
  browserBridge: false,
  namedMounts: [],
  ...over,
});

/** The local host's computer link on a fake X display whose only tool is the hanging xwd, killed after 300 ms. */
function screenLink(dir: string, hungPause?: { firstMs: number; capMs: number }) {
  const env = { PATH: dir, DISPLAY: ":99" };
  const driver = createComputer({
    env,
    platform: "linux",
    exec: (file: string, args: string[], opts: Record<string, unknown>) => runFile(file, args, { ...opts, timeout: 300 }),
    ...(hungPause ? { hungPause } : {}),
  });
  return createComputerHost({ env, platform: "linux", driver }).platformLink();
}

test(
  "a hung screen capture and a hung microphone each hold one process, killed at the timeout, across reconnects and cadence changes",
  { skip: process.platform === "win32" && "the fake tools are shell scripts" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "commandagi-capture-leak-"));
    const xwdLog = join(dir, "xwd.pids"), micLog = join(dir, "mic.pids");
    await hangingTool(dir, "xwd", xwdLog);
    const mic = await hangingTool(dir, "mic", micLog);
    const saved = { AUDIO_CMD: process.env.COMMANDAGI_AUDIO_CMD, fetch: globalThis.fetch };
    process.env.COMMANDAGI_AUDIO_CMD = mic;
    globalThis.fetch = platformFetch();
    const restoreWs = installFakeWebSocket();
    // No pause after a hang here: every tick captures again, so the loops are what is measured.
    const link = screenLink(dir, { firstMs: 0, capMs: 0 });
    const manager = new HostManager(config({ audio: true, audioIntervalMs: 100 }), {
      computer: link,
      outputs: { available: () => false, list: () => [] },
    });
    let mostXwd = 0, mostMic = 0;
    const sample = async () => {
      mostXwd = Math.max(mostXwd, (await pids(xwdLog)).filter(alive).length);
      mostMic = Math.max(mostMic, (await pids(micLog)).filter(alive).length);
    };
    // Sample while waiting for a condition: it ends when the condition holds, and fails by name after 30 s.
    const until = async (cond: () => boolean | Promise<boolean>, what: string) => {
      for (const end = Date.now() + 30_000; !(await cond()); ) {
        if (Date.now() > end) assert.fail(`timed out after 30 s waiting for: ${what}`);
        await delay(25);
        await sample();
      }
    };
    try {
      await manager.reconcile();
      await until(async () => (await pids(xwdLog)).length >= 1, "the first screen capture started");
      // The platform asks for a faster cadence while a capture hangs, twice; then the socket drops and comes back.
      FakeWebSocket.last().pushMessage({ type: "config", frameIntervalMs: 16 });
      FakeWebSocket.last().pushMessage({ type: "config", frameIntervalMs: 30 });
      FakeWebSocket.last().close();
      await until(() => FakeWebSocket.instances.length >= 2, "the link reconnected");
      FakeWebSocket.last().close();
      // A socket that drops before it is steady doubles the wait before the next dial (f9f05aa): wait for the dial,
      // sampling all the while.
      await until(() => FakeWebSocket.instances.length >= 3, "the link reconnected twice");
      await until(async () => (await pids(xwdLog)).length >= 3 && (await pids(micLog)).length >= 1, "three screen captures and one microphone capture");
      const xwds = await pids(xwdLog);
      assert.ok(xwds.length >= 3, `the screen share kept capturing (${xwds.length} captures)`);
      assert.equal(mostXwd, 1, "one screen capture at a time");
      assert.ok((await pids(micLog)).length >= 1, "the microphone was captured");
      assert.equal(mostMic, 1, "one microphone capture at a time");
      // Every capture but the newest has been killed at its timeout (the fakes ignore SIGTERM).
      assert.deepEqual(xwds.slice(0, -1).filter(alive), [], "every earlier xwd was killed");
    } finally {
      manager.stop();
      await link.close();
      restoreWs();
      globalThis.fetch = saved.fetch;
      if (saved.AUDIO_CMD === undefined) delete process.env.COMMANDAGI_AUDIO_CMD;
      else process.env.COMMANDAGI_AUDIO_CMD = saved.AUDIO_CMD;
      // The last captures end at their timeouts (300 ms for xwd, the clip and 2 s for the microphone).
      for (let i = 0; i < 40 && [...(await pids(xwdLog)), ...(await pids(micLog))].some(alive); i++) await delay(100);
      const left = [...(await pids(xwdLog)), ...(await pids(micLog))].filter(alive);
      for (const pid of left) process.kill(pid, "SIGKILL");
      await rm(dir, { recursive: true, force: true });
      assert.deepEqual(left, [], "no capture outlived its timeout");
    }
  },
);

test(
  "after a capture hangs the screen share waits before it captures again",
  { skip: process.platform === "win32" && "the fake tools are shell scripts" },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "commandagi-capture-leak-"));
    const xwdLog = join(dir, "xwd.pids");
    await hangingTool(dir, "xwd", xwdLog);
    const saved = globalThis.fetch;
    globalThis.fetch = platformFetch();
    const restoreWs = installFakeWebSocket();
    const link = screenLink(dir);
    const manager = new HostManager(config({ audio: false }), { computer: link, outputs: { available: () => false, list: () => [] } });
    try {
      await manager.reconcile();
      // At a 20 ms cadence: one capture hung for 300 ms, then the first pause (5 s) holds the rest.
      const started = Date.now();
      for (; (await pids(xwdLog)).length < 1; await delay(25))
        if (Date.now() - started > 30_000) assert.fail("timed out after 30 s waiting for the first screen capture");
      // The hung capture has been killed at its timeout; the pause must now hold the next one back.
      for (; (await pids(xwdLog)).filter(alive).length > 0; await delay(25))
        if (Date.now() - started > 30_000) assert.fail("timed out after 30 s waiting for the hung xwd to be killed");
      await delay(1000);
      assert.equal((await pids(xwdLog)).length, 1);
    } finally {
      manager.stop();
      await link.close();
      restoreWs();
      globalThis.fetch = saved;
      const left = (await pids(xwdLog)).filter(alive);
      for (const pid of left) process.kill(pid, "SIGKILL");
      await rm(dir, { recursive: true, force: true });
      assert.deepEqual(left, [], "the hung xwd was killed at its timeout");
    }
  },
);

test("a share whose host.json does not ask for the microphone records none", async () => {
  const dir = await mkdtemp(join(tmpdir(), "commandagi-capture-leak-"));
  const micLog = join(dir, "mic.pids");
  const mic = await hangingTool(dir, "mic", micLog);
  const saved = { AUDIO_CMD: process.env.COMMANDAGI_AUDIO_CMD, CONFIG: process.env.COMMANDAGI_CONFIG_DIR, fetch: globalThis.fetch };
  process.env.COMMANDAGI_AUDIO_CMD = mic;
  process.env.COMMANDAGI_CONFIG_DIR = dir;
  globalThis.fetch = platformFetch();
  const restoreWs = installFakeWebSocket();
  const { loadConfig } = await import("./config.js");
  const manager = new HostManager({ ...loadConfig(), ...config({}) }, { outputs: { available: () => false, list: () => [] } });
  try {
    await manager.reconcile();
    await delay(300);
    const announced = FakeWebSocket.last()
      .outbound<{ type: string; channels?: { kind: string }[] }>()
      .filter((m) => m.type === "channels")
      .flatMap((m) => m.channels ?? []);
    assert.ok(!announced.some((c) => c.kind === "audio"), "no microphone channel");
    assert.deepEqual(await pids(micLog), [], "no microphone capture");
  } finally {
    manager.stop();
    restoreWs();
    globalThis.fetch = saved.fetch;
    for (const [k, v] of [["COMMANDAGI_AUDIO_CMD", saved.AUDIO_CMD], ["COMMANDAGI_CONFIG_DIR", saved.CONFIG]] as const)
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    await rm(dir, { recursive: true, force: true });
  }
});
