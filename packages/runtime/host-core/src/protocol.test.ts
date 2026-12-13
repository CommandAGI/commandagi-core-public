import assert from "node:assert/strict";
import { test } from "node:test";
import { dataUrl, type HostOutbound, parseInbound, toRuntimeWsUrl } from "./protocol.js";

test("runtime observation and child-channel envelopes carry exact producer addresses", () => {
  const childChannels = {
    type: "channels",
    embodimentId: "robot-child",
    channels: [{ channelId: "joint-state", label: "Joints", kind: "state" }],
  } satisfies HostOutbound;
  const frame = {
    type: "frame",
    channelId: "camera-left",
    kind: "camera",
    url: "data:image/jpeg;base64,AA==",
    stamp: {
      clock: { id: "host", domain: "monotonic", epoch: "boot" },
      timebase: { num: 1, den: 1_000_000 },
      start: 1,
      duration: 0,
      seq: 0,
    },
  } satisfies HostOutbound;
  assert.equal(childChannels.embodimentId, "robot-child");
  assert.equal(frame.kind, "camera");
});

test("parseInbound accepts known runtime messages", () => {
  assert.deepEqual(parseInbound(JSON.stringify({ type: "pause" })), { type: "pause" });
  assert.deepEqual(
    parseInbound(JSON.stringify({ type: "control", action: "click", payload: { x: 1 } })),
    {
      type: "control",
      action: "click",
      payload: { x: 1 },
    },
  );
  assert.deepEqual(parseInbound(JSON.stringify({ type: "user_message", text: "hi" })), {
    type: "user_message",
    text: "hi",
  });
  assert.deepEqual(parseInbound(JSON.stringify({ type: "describe", requestId: "req-1" })), {
    type: "describe",
    requestId: "req-1",
  });
  const sample = {
    type: "sample",
    requestId: "sample-1",
    embodimentId: "processor",
    sinkId: "frames",
    artifact: {
      source: { embodimentId: "camera", channelId: "rgb" },
      ref: ".commandagi/cameras/camera/rgb.mjpeg#1",
      url: "https://artifacts.test/1.jpg",
      artifactKind: "visual",
      artifactFormat: "image/jpeg",
      capturedAt: 1,
    },
  };
  assert.deepEqual(parseInbound(JSON.stringify(sample)), sample);
});

test("parseInbound rejects unknown / malformed", () => {
  assert.equal(parseInbound("not json"), null);
  assert.equal(parseInbound(JSON.stringify({ type: "frame" })), null); // outbound, not inbound
  assert.equal(parseInbound(JSON.stringify({ nope: 1 })), null);
});

test("toRuntimeWsUrl upgrades scheme and appends runtime params", () => {
  const u = toRuntimeWsUrl("https://api.x/rt/run/sess?embodiment=d1", "tok en");
  assert.match(
    u,
    /^wss:\/\/api\.x\/rt\/run\/sess\?embodiment=d1&runtime=1&role=agent&token=tok%20en$/,
  );
  const u2 = toRuntimeWsUrl("http://localhost/rt/run/s", "t");
  assert.match(u2, /^ws:\/\/localhost\/rt\/run\/s\?runtime=1&role=agent&token=t$/);
});

test("dataUrl builds a data URL with default jpeg mime", () => {
  assert.equal(dataUrl("AAAA"), "data:image/jpeg;base64,AAAA");
  assert.equal(dataUrl("AAAA", "image/png"), "data:image/png;base64,AAAA");
});
