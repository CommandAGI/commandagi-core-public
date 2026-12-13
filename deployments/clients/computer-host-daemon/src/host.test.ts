import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeWebSocket, delay, installFakeWebSocket } from "@commandagi/host-core/testkit";

import { HostManager } from "./host.js";

/** The platform as the host sees it: registration, and the socket the fake WebSocket stands in for. */
function platformFetch(registered: string[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const key = new Headers(init?.headers).get("authorization") ?? "";
    const json = (body: unknown) =>
      ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }) as Response;
    if (url.includes("/embodiment-threads")) {
      registered.push(key);
      return json({ threadId: `thr${registered.length}` });
    }
    if (url.includes("/connect-embodiment"))
      return json({
        embodimentId: `dev${registered.length}`,
        containerId: "w",
        token: `tok${registered.length}`,
        controlUrl: `https://api.x/rt/run/thr${registered.length}`,
      });
    return { ok: false, status: 404, json: async () => ({}), text: async () => "" } as Response;
  }) as typeof fetch;
}

test("signing out ends this machine's share: its socket says offline and closes (it used to stay live on the old key)", async () => {
  // Never a person's screen: the share's first capture finds no display.
  const display = { DISPLAY: process.env.DISPLAY, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY };
  delete process.env.DISPLAY;
  delete process.env.WAYLAND_DISPLAY;
  const restoreWs = installFakeWebSocket();
  // The socket is up but its open event is not delivered: the share starts no screen capture in a test.
  FakeWebSocket.autoOpen = false;
  const realFetch = globalThis.fetch;
  const registered: string[] = [];
  globalThis.fetch = platformFetch(registered);
  const manager = new HostManager({
    baseUrl: "https://api.x",
    apiKey: "cagi_first",
    embodimentName: "This computer",
    available: true,
    monetize: false,
    frameIntervalMs: 60_000,
    scale: 0.5,
    jpegQuality: 60,
    audio: false,
    browserBridge: false,
    namedMounts: [],
  }, {
    outputs: { available: () => false, list: () => [] },
  });
  try {
    await manager.reconcile();
    await delay(0);
    const first = FakeWebSocket.last();
    first.readyState = 1;
    assert.equal(manager.getState().direct, "connecting");
    assert.deepEqual(registered, ["Bearer cagi_first"]);

    // Sign out: the account's key is gone.
    await manager.apply({ apiKey: undefined });
    assert.equal(first.closed, true, "the share's socket is closed");
    assert.equal(first.outbound<{ type: string; status?: string }>().at(-1)?.status, "offline");
    assert.equal(manager.getState().direct, "error"); // "Not signed in"

    // Signed in as another account: a new share under that account's key.
    await manager.apply({ apiKey: "cagi_second" });
    await delay(0);
    assert.deepEqual(registered, ["Bearer cagi_first", "Bearer cagi_second"]);
    assert.notEqual(FakeWebSocket.last(), first);
    assert.equal(manager.getState().direct, "connecting");

    // The same key again changes nothing (no second registration).
    await manager.apply({ apiKey: "cagi_second" });
    assert.equal(registered.length, 2);
  } finally {
    manager.stop();
    globalThis.fetch = realFetch;
    restoreWs();
    for (const [k, v] of Object.entries(display)) if (v !== undefined) process.env[k] = v;
  }
});
