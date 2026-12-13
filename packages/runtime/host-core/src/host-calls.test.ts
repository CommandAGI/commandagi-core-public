/**
 * The device-network relay on the platform link's one socket (docs/commandagi.md §3): a HostClient given
 * `hostCalls` declares `host_call` on channel `host`, answers each call with the provider's answer (or its refusal),
 * pushes on the streams an answer opened, stops a stream the platform closes, and registers with the workbench host's id
 * so a registration again lands on the same machine.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { HostClient, type HostCallProvider } from "./client.js";
import { FakeWebSocket, delay, installFakeWebSocket, routedFetch } from "./testkit.js";
import { decodePush, fromBase64 } from "../../../domain/world/relay-frames.js";

let restoreWs: (() => void) | null = null;
afterEach(() => {
  restoreWs?.();
  restoreWs = null;
});

test("a linked host serves the relay's host_call on its one socket, and says which host it is when it registers", async () => {
  restoreWs = installFakeWebSocket();
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = routedFetch({
    "/embodiment-threads": (_u, init) => (bodies.push(JSON.parse(String(init?.body))), { threadId: "thr1" }),
    "/connect-embodiment": (_u, init) => (
      bodies.push(JSON.parse(String(init?.body))),
      { embodimentId: "dev1", containerId: "w1", token: "t", controlUrl: "https://api.x/v1/rt/run/thr1?embodiment=dev1" }
    ),
  });
  const closed: string[] = [];
  let push: ((stream: string, data: unknown) => void) | null = null;
  const provider: HostCallProvider = {
    async call(payload, p) {
      push = p;
      if (payload.method === "tree") return { worlds: [] };
      if (payload.method === "follow") return { stream: "stream-0001", from: 0 };
      throw Object.assign(new Error("not paired"), { status: 403 });
    },
    closed: (s) => void closed.push(s),
  };
  const client = new HostClient({ baseUrl: "https://api.x", apiKey: "cagi_x", embodimentName: "shop", hostId: "shop-1a2b", fetchImpl });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  assert.deepEqual(bodies.map((b) => b.hostId), ["shop-1a2b", "shop-1a2b"], "both registration calls name the host");
  assert.equal(client.getThreadId(), "thr1");
  const declared = () =>
    ws.outbound<{ type: string; controls?: Array<{ channelId: string; actions: string[] }> }>().filter((m) => m.type === "controls").at(-1)?.controls ?? [];
  assert.ok(!declared().some((c) => c.channelId === "host"), "no host_call until the relay is on");
  ws.pushMessage({ type: "control", channelId: "host", action: "host_call", payload: { channelId: "host", method: "tree" }, requestId: "r0" });
  await delay(0);
  assert.deepEqual(ws.outbound<{ type: string; requestId?: string; result?: { ok: boolean } }>().find((m) => m.requestId === "r0")?.result?.ok, false, "an undeclared call is refused");

  client.setHostCalls(provider);
  assert.deepEqual(declared().find((c) => c.channelId === "host")?.actions, ["host_call"], "turning it on declares it at once");
  const answer = async (requestId: string, payload: Record<string, unknown>) => {
    ws.pushMessage({ type: "control", channelId: "host", action: "host_call", payload: { channelId: "host", ...payload }, requestId });
    await delay(5);
    return ws.outbound<{ type: string; requestId?: string; result?: unknown }>().find((m) => m.type === "action_result" && m.requestId === requestId)?.result;
  };
  assert.deepEqual(await answer("r1", { method: "tree", from: "laptop-1" }), { ok: true, answer: { worlds: [] } });
  assert.deepEqual(await answer("r2", { method: "read" }), { ok: false, error: "not paired", status: 403 });
  assert.deepEqual(await answer("r3", { method: "follow" }), { ok: true, answer: { stream: "stream-0001", from: 0 } });
  push!("stream-0001", { kind: "bytes", data: "aGk=" });
  assert.deepEqual(ws.outbound<{ type: string }>().filter((m) => m.type === "host_push"), [{ type: "host_push", stream: "stream-0001", data: { kind: "bytes", data: "aGk=" } }]);
  ws.pushMessage({ type: "host_stream_closed", stream: "stream-0001" });
  assert.deepEqual(closed, ["stream-0001"]);

  client.setHostCalls(undefined);
  assert.ok(!declared().some((c) => c.channelId === "host"), "turning it off withdraws the declaration");
  client.stop();
});

test("a push with bytes goes as JSON until the thread says it takes binary frames, then as a frame", async () => {
  restoreWs = installFakeWebSocket();
  const fetchImpl = routedFetch({
    "/embodiment-threads": () => ({ threadId: "thr1" }),
    "/connect-embodiment": () => ({ embodimentId: "dev1", containerId: "w1", token: "t", controlUrl: "https://api.x/v1/rt/run/thr1?embodiment=dev1" }),
  });
  let push: ((stream: string, data: unknown, bytes?: Uint8Array) => void) | null = null;
  const provider: HostCallProvider = {
    async call(_payload, p) {
      push = p;
      return { stream: "hs-abcdefghij" };
    },
  };
  const client = new HostClient({ baseUrl: "https://api.x", apiKey: "cagi_x", embodimentName: "shop", hostId: "shop-1a2b", fetchImpl, hostCalls: provider });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  ws.pushMessage({ type: "control", channelId: "host", action: "host_call", payload: { channelId: "host", method: "follow" }, requestId: "r1" });
  await delay(5);
  push!("hs-abcdefghij", { kind: "bytes", offset: 2 }, new Uint8Array([33]));
  assert.equal(ws.sentBinary.length, 1, "a push that carries bytes is a binary frame");
  const frame = decodePush(ws.sentBinary[0]!)!;
  assert.deepEqual([frame.stream, frame.meta, [...frame.bytes]], ["hs-abcdefghij", { kind: "bytes", offset: 2 }, [33]]);
  assert.equal(ws.outbound<{ type: string }>().filter((m) => m.type === "host_push").length, 0, "and not JSON");
  push!("hs-abcdefghij", { kind: "records", records: [] });
  assert.equal(ws.outbound<{ type: string }>().filter((m) => m.type === "host_push").length, 1, "a push without bytes is always JSON");
  client.stop();
});
