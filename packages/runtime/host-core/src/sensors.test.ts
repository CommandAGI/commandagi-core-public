/**
 * Capability-gated audio + lidar (point-cloud) sensor streams. Verifies that:
 *  - an *absent* / unavailable source is never announced as a channel;
 *  - a *present* source is announced with the right `kind`;
 *  - a pulled sample produces a correct non-visual `data` message.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { AudioSource, PointCloudSource } from "./adapters.js";
import { HostClient } from "./client.js";
import { FakeWebSocket, delay, installFakeWebSocket, routedFetch } from "./testkit.js";

let restoreWs: (() => void) | null = null;
afterEach(() => {
  restoreWs?.();
  restoreWs = null;
});

function registerFetch() {
  return routedFetch({
    "/embodiment-threads": () => ({ threadId: "thr1" }),
    "/connect-embodiment": () => ({
      embodimentId: "dev1",
      containerId: "world1",
      token: "wtoken",
      controlUrl: "https://api.x/rt/run/sess1?embodiment=dev1",
    }),
  });
}

interface ChannelsMsg {
  type: string;
  channels?: { channelId: string; kind: string }[];
}
interface DataMsg {
  type: string;
  channelId?: string;
  kind?: string;
  url?: string;
  format?: string;
}

function lastChannels(ws: FakeWebSocket): ChannelsMsg["channels"] {
  const announces = ws.outbound<ChannelsMsg>().filter((m) => m.type === "channels");
  return announces.at(-1)?.channels ?? [];
}

test("an unavailable audio/lidar source is not announced as a channel", async () => {
  restoreWs = installFakeWebSocket();
  const audio: AudioSource = { available: () => false, pull: async () => null };
  const lidar: PointCloudSource = { available: async () => false, pull: async () => null };
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    audio,
    lidar,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  await delay(0); // let availability probe + re-announce settle
  const kinds = lastChannels(ws)?.map((c) => c.kind) ?? [];
  assert.ok(!kinds.includes("audio"), "audio must not be announced when unavailable");
  assert.ok(!kinds.includes("lidar"), "lidar must not be announced when unavailable");
  client.stop();
});

test("an available audio source is announced with kind 'audio' and streams a data message", async () => {
  restoreWs = installFakeWebSocket();
  let pulls = 0;
  const audio: AudioSource = {
    available: () => true,
    pull: async () => {
      pulls++;
      return { base64: "QUJD", mime: "audio/webm", format: "opus" };
    },
  };
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    audio,
    audioIntervalMs: 5,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  await delay(20);
  const audioChan = lastChannels(ws)?.find((c) => c.kind === "audio");
  assert.ok(audioChan, "audio channel should be announced");
  assert.equal(audioChan?.channelId, "audio");
  const data = ws.outbound<DataMsg>().find((m) => m.type === "data" && m.kind === "audio");
  assert.ok(data, "an audio data message should be sent");
  assert.equal(data?.channelId, "audio");
  assert.equal(data?.format, "opus");
  assert.equal(data?.url, "data:audio/webm;base64,QUJD");
  assert.ok(pulls >= 1);
  client.stop();
});

test("slow sensor pulls schedule against start-to-start cadence without hot-looping instant or disabled sources", async () => {
  let now = 10_000;
  let pullElapsedMs = 70;
  let pulls = 0;
  const scheduledDelays: number[] = [];
  const audio: AudioSource = {
    available: () => true,
    pull: async () => {
      pulls++;
      now += pullElapsedMs;
      return null;
    },
  };
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    audio,
  });
  const clock = Date.now;
  const schedule = globalThis.setTimeout;
  Date.now = () => now;
  globalThis.setTimeout = ((_: TimerHandler, delay?: number) => {
    scheduledDelays.push(delay ?? 0);
    return 1 as unknown as ReturnType<typeof setTimeout>;
  }) as unknown as typeof setTimeout;
  const sensorLoop = client as unknown as {
    pullSensorOnce(which: "audio", interval: number): Promise<void>;
    sensorDisabled: Set<string>;
    live: boolean;
  };
  sensorLoop.live = true; // the loops reschedule only while the socket is open

  try {
    await sensorLoop.pullSensorOnce("audio", 100);
    assert.equal(scheduledDelays.at(-1), 30, "70ms pull should leave 30ms in a 100ms cadence");

    pullElapsedMs = 0;
    await sensorLoop.pullSensorOnce("audio", 100);
    assert.equal(scheduledDelays.at(-1), 100, "an instant source still waits the full interval");

    sensorLoop.sensorDisabled.add("audio");
    await sensorLoop.pullSensorOnce("audio", 100);
    assert.equal(pulls, 2, "a disabled channel is not pulled");
    assert.equal(scheduledDelays.at(-1), 100, "a disabled channel still waits the full interval");
  } finally {
    Date.now = clock;
    globalThis.setTimeout = schedule;
    client.stop();
  }
});

test("an available lidar source is announced with kind 'lidar' and streams cagipcd1 data", async () => {
  restoreWs = installFakeWebSocket();
  const lidar: PointCloudSource = {
    available: () => true,
    pull: async () => ({ base64: "Q0FHSVBDRDE", format: "cagipcd1" }),
  };
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    lidar,
    lidarIntervalMs: 5,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  await delay(20);
  const lidarChan = lastChannels(ws)?.find((c) => c.kind === "lidar");
  assert.ok(lidarChan, "lidar channel should be announced");
  const data = ws.outbound<DataMsg>().find((m) => m.type === "data" && m.kind === "lidar");
  assert.ok(data, "a lidar data message should be sent");
  assert.equal(data?.format, "cagipcd1");
  assert.equal(data?.url, "data:application/octet-stream;base64,Q0FHSVBDRDE");
  client.stop();
});

test("a custom lidar channel kind (pointcloud) and a url sample are forwarded verbatim", async () => {
  restoreWs = installFakeWebSocket();
  const lidar: PointCloudSource = {
    available: () => true,
    pull: async () => ({ url: "https://cdn.x/pc.bin", format: "cagipcd1" }),
  };
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    lidar,
    lidarChannel: { channelId: "pc", label: "Point cloud", kind: "pointcloud" },
    lidarIntervalMs: 5,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  await delay(20);
  const chan = lastChannels(ws)?.find((c) => c.channelId === "pc");
  assert.equal(chan?.kind, "pointcloud");
  const data = ws.outbound<DataMsg>().find((m) => m.type === "data" && m.channelId === "pc");
  assert.equal(data?.kind, "pointcloud");
  assert.equal(data?.url, "https://cdn.x/pc.bin");
  client.stop();
});

test("an available force source is announced with kind 'force' and streams a force-v1 JSON data message", async () => {
  restoreWs = installFakeWebSocket();
  const force = {
    available: () => true,
    pull: async () => ({
      readings: [{ id: "thumb.tip", n: 2.5, unit: "N" }],
      frame: "right-glove",
    }),
  };
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    force,
    forceIntervalMs: 5,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  await delay(20);
  const chan = lastChannels(ws)?.find((c) => c.kind === "force");
  assert.ok(chan, "force channel should be announced");
  assert.equal(chan?.channelId, "force");
  const data = ws.outbound<DataMsg>().find((m) => m.type === "data" && m.kind === "force");
  assert.ok(data, "a force data message should be sent");
  assert.equal(data?.format, "force-v1");
  assert.ok(
    data?.url?.startsWith("data:application/json;base64,"),
    "force ships as a JSON data: URL",
  );
  // decode the inline JSON and check the sparse readings survived
  const json = JSON.parse(Buffer.from(data!.url!.split(",")[1]!, "base64").toString("utf8"));
  assert.equal(json.readings[0].id, "thumb.tip");
  assert.equal(json.frame, "right-glove");
  client.stop();
});

test("an unavailable force source is not announced", async () => {
  restoreWs = installFakeWebSocket();
  const force = { available: () => false, pull: async () => null };
  const client = new HostClient({
    baseUrl: "https://api.x",
    apiKey: "cagi_test",
    fetchImpl: registerFetch(),
    force,
  });
  await client.start();
  await delay(0);
  const ws = FakeWebSocket.last();
  await delay(0);
  const kinds = lastChannels(ws)?.map((c) => c.kind) ?? [];
  assert.ok(!kinds.includes("force"), "force must not be announced when unavailable");
  client.stop();
});
