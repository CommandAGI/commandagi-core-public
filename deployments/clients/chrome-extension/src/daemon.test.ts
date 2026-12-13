/**
 * The daemon tests are written against the RELAY's behaviour, transcribed from
 * `deployments/clients/computer-host-daemon/src/extension/native-host.ts` — the error string it replies with when the
 * daemon socket is unreachable, and the fact that a live daemon's `ExtensionBridge.handle` DROPS a
 * message whose id it did not originate ("hello / events / unknown — ignore"), so a successful probe
 * is answered by silence. Those are facts about the other process, and asserting on them is what
 * makes these tests evidence rather than a mirror.
 *
 * The RPC vocabulary is likewise the daemon's: every method name below is one
 * `ExtensionTabProvider` / `ExtensionTabSurface` calls, with the parameter names they send.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  decideRole,
  dispatchNativeRequest,
  probeDaemon,
  serveDaemon,
  type DaemonProbe,
} from "./daemon.js";
import { fakeChrome, fakeDebugger, fakeNativePort, fakeRuntime } from "./fakes.js";
import { DebuggerTabSurface } from "./tabs.js";

const NO_DAEMON: DaemonProbe = {
  portOpened: false,
  stillConnected: false,
  pingError: null,
  disconnectReason: null,
};

test("no native host manifest ⇒ this browser is its own machine", () => {
  const d = decideRole(NO_DAEMON);
  assert.equal(d.role, "register");
  assert.match(d.because, /No CommandAGI desktop app/);
});

test("the relay's own 'daemon not running' reply ⇒ register, and it says which case it is", () => {
  // The exact string `native-host.ts` writes back when its socket to the daemon is down.
  const d = decideRole({
    portOpened: true,
    stillConnected: false,
    pingError: "commandagi daemon not running",
    disconnectReason: null,
  });
  assert.equal(d.role, "register");
  assert.match(d.because, /installed but not running/);
});

test("a port that dropped ⇒ register, carrying Chrome's reason", () => {
  const d = decideRole({
    portOpened: true,
    stillConnected: false,
    pingError: null,
    disconnectReason: "Native host has exited.",
  });
  assert.equal(d.role, "register");
  assert.match(d.because, /Native host has exited\./);
});

test("silence on an open port is the POSITIVE signal — the relay dies with the daemon", () => {
  const d = decideRole({
    portOpened: true,
    stillConnected: true,
    pingError: null,
    disconnectReason: null,
  });
  assert.equal(d.role, "defer");
  assert.match(d.because, /it owns this computer/);
});

test("probing sends the ping the relay expects, and reports 'no manifest' as portOpened:false", async () => {
  const missing = fakeRuntime({ port: null });
  const probe = await probeDaemon(missing, 1);
  assert.equal(probe.portOpened, false);
  assert.equal(probe.port, null);
  assert.equal(decideRole(probe).role, "register");

  const live = fakeRuntime();
  const ok = await probeDaemon(live, 5);
  assert.deepEqual(live.port?.sent, [{ id: -1, method: "ping", params: {} }]);
  assert.equal(ok.stillConnected, true);
  assert.equal(ok.port, live.port, "a deferring probe hands the live port to the RPC server");
});

test("an error reply during the probe window closes the port and decides register", async () => {
  const port = fakeNativePort();
  const runtime = fakeRuntime({ port });
  const probing = probeDaemon(runtime, 20);
  port.onMessage.fire({ id: -1, error: "commandagi daemon not running" });
  const probe = await probing;
  assert.equal(probe.pingError, "commandagi daemon not running");
  assert.equal(probe.port, null);
  assert.equal(port.disconnected, true, "a dead relay's port must not be left open");
});

test("a disconnect during the probe window is reported with lastError", async () => {
  const port = fakeNativePort();
  const runtime = fakeRuntime({ port, lastError: { message: "Native host has exited." } });
  const probing = probeDaemon(runtime, 20);
  port.onDisconnect.fire();
  const probe = await probing;
  assert.equal(probe.stillConnected, false);
  assert.equal(probe.disconnectReason, "Native host has exited.");
});

// ─── the RPC the daemon actually calls ───────────────────────────────────────

function rpcDeps() {
  const chrome = fakeChrome([
    { id: 11, url: "https://a.example", title: "A" },
    { id: 12, url: "chrome://settings", title: "Settings" },
  ]);
  const dbg = fakeDebugger();
  dbg.answers.set("Page.getLayoutMetrics", { cssLayoutViewport: { clientWidth: 900, clientHeight: 700 } });
  dbg.answers.set("Page.captureScreenshot", { data: "Rk9P" });
  const surfaces = new Map<number, DebuggerTabSurface>();
  return {
    dbg,
    deps: {
      chrome,
      surface: async (tabId: number) => {
        const existing = surfaces.get(tabId);
        if (existing) return existing;
        const s = new DebuggerTabSurface(dbg, tabId);
        surfaces.set(tabId, s);
        return s;
      },
    },
  };
}

test("ping answers 'pong' — what ExtensionTabProvider.available() checks for", async () => {
  const { deps } = rpcDeps();
  assert.equal(await dispatchNativeRequest(deps, "ping"), "pong");
});

test("tabs.list returns NUMERIC ids, because the daemon stringifies them itself", async () => {
  const { deps } = rpcDeps();
  const tabs = (await dispatchNativeRequest(deps, "tabs.list")) as Array<{ id: unknown }>;
  assert.deepEqual(tabs, [{ id: 11, title: "A", url: "https://a.example" }]);
  assert.equal(typeof tabs[0]?.id, "number");
});

test("tabs.viewport is what ExtensionTabProvider.attach probes with, and it must not throw", async () => {
  const { deps } = rpcDeps();
  assert.deepEqual(await dispatchNativeRequest(deps, "tabs.viewport", { tabId: 11 }), {
    w: 900,
    h: 700,
  });
});

test("tabs.capture wraps the base64 in {data}, and answers null when there is none", async () => {
  const { dbg, deps } = rpcDeps();
  assert.deepEqual(await dispatchNativeRequest(deps, "tabs.capture", { tabId: 11 }), {
    data: "Rk9P",
  });
  dbg.answers.set("Page.captureScreenshot", {});
  assert.equal(await dispatchNativeRequest(deps, "tabs.capture", { tabId: 11 }), null);
});

test("input methods take TAB CSS PIXELS — HostClient.controlTab already rescaled", async () => {
  const { dbg, deps } = rpcDeps();
  await dispatchNativeRequest(deps, "tabs.click", { tabId: 11, x: 123, y: 45 });
  const press = dbg.calls.find((c) => c.params.type === "mousePressed");
  assert.equal(press?.params.x, 123, "the RPC must not rescale a second time");
  assert.equal(press?.params.y, 45);

  await dispatchNativeRequest(deps, "tabs.type", { tabId: 11, text: "abc" });
  assert.ok(dbg.calls.some((c) => c.method === "Input.insertText" && c.params.text === "abc"));

  await dispatchNativeRequest(deps, "tabs.key", { tabId: 11, key: "ctrl+l" });
  assert.ok(dbg.calls.some((c) => c.method === "Input.dispatchKeyEvent"));

  await dispatchNativeRequest(deps, "tabs.scroll", { tabId: 11, x: 1, y: 2, dy: 2 });
  assert.ok(dbg.calls.some((c) => c.params.type === "mouseWheel" && c.params.deltaY === 120));
});

test("a bad tab id is refused with the id in the message", async () => {
  const { deps } = rpcDeps();
  await assert.rejects(() => dispatchNativeRequest(deps, "tabs.click", {}), /bad tab id/);
});

test("provider.status corrects the daemon's assumption: input here is TRUSTED", async () => {
  const { deps } = rpcDeps();
  const status = (await dispatchNativeRequest(deps, "provider.status")) as Record<string, unknown>;
  assert.equal(status.trustedInput, true);
  assert.equal(status.backgroundCapture, true);
});

test("an unimplemented method throws by NAME rather than returning an empty answer", async () => {
  const { deps } = rpcDeps();
  await assert.rejects(
    () => dispatchNativeRequest(deps, "bookmarks.search", { query: "x" }),
    /unsupported_method:bookmarks\.search/,
  );
});

test("every request is answered — ExtensionBridge times out on silence after 10s", async () => {
  const { deps } = rpcDeps();
  const port = fakeNativePort();
  serveDaemon(port, deps);

  port.onMessage.fire({ id: 1, method: "ping", params: {} });
  port.onMessage.fire({ id: 2, method: "nope", params: {} });
  port.onMessage.fire({ id: 3 });
  port.onMessage.fire({ notARequest: true });
  await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(port.sent, [
    { id: 3, error: "missing method" },
    { id: 1, result: "pong" },
    { id: 2, error: "unsupported_method:nope" },
  ]);
});
