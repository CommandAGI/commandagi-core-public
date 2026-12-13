import assert from "node:assert/strict";
import test from "node:test";
import { executeSampleSinkRequest, normalizeSampleSinkSpecs } from "./sample-sink-contract.js";

const declarations = [
  {
    sinkId: "frames",
    accepts: [{ artifactKind: "visual", artifactFormat: "image/jpeg" }],
    maxArtifactBytes: 1_000,
    maxInFlight: 2,
  },
];

const request = {
  type: "sample",
  requestId: "r-1",
  embodimentId: "processor",
  sinkId: "frames",
  artifact: {
    source: { embodimentId: "camera", channelId: "rgb" },
    ref: ".commandagi/cameras/camera/rgb.mjpeg#1",
    url: "https://artifacts.test/1.jpg",
    artifactKind: "visual",
    artifactFormat: "image/jpeg",
    capturedAt: 1,
    seq: 1,
    sizeBytes: 900,
  },
};

test("producer normalization rejects wildcard, malformed, and duplicate sink addresses", () => {
  assert.deepEqual(
    normalizeSampleSinkSpecs([
      ...declarations,
      { ...declarations[0] },
      { sinkId: "wild", accepts: [{ artifactKind: "*", artifactFormat: null }] },
      { sinkId: "events", accepts: [{ artifactKind: "events", artifactFormat: null }] },
    ]),
    [
      {
        sinkId: "events",
        accepts: [{ artifactKind: "events", artifactFormat: null }],
        maxInFlight: 1,
      },
    ],
  );
});

test("producer normalization rejects oversized declarations instead of authorizing a prefix", () => {
  assert.deepEqual(
    normalizeSampleSinkSpecs(
      Array.from({ length: 65 }, (_, index) => ({
        sinkId: `sink-${index}`,
        accepts: [{ artifactKind: "event", artifactFormat: null }],
      })),
    ),
    [],
  );
  assert.deepEqual(
    normalizeSampleSinkSpecs([
      {
        sinkId: "too-many-formats",
        accepts: Array.from({ length: 65 }, (_, index) => ({
          artifactKind: `event-${index}`,
          artifactFormat: null,
        })),
      },
    ]),
    [],
  );
});

test("successful and backpressured executions preserve exact correlation and address", async () => {
  let executed = 0;
  assert.deepEqual(
    await executeSampleSinkRequest(request, "processor", declarations, async (sinkId, artifact) => {
      executed++;
      assert.equal(sinkId, "frames");
      assert.equal(artifact.ref, request.artifact.ref);
      return { ok: true };
    }),
    {
      type: "sample_result",
      requestId: "r-1",
      embodimentId: "processor",
      sinkId: "frames",
      result: { ok: true },
    },
  );
  assert.deepEqual(
    await executeSampleSinkRequest(request, "processor", declarations, () => ({
      ok: false,
      code: "backpressure",
      retryAfterMs: 25,
    })),
    {
      type: "sample_result",
      requestId: "r-1",
      embodimentId: "processor",
      sinkId: "frames",
      result: { ok: false, code: "backpressure", retryAfterMs: 25 },
    },
  );
  assert.equal(executed, 1);
});

test("invalid target/artifact, absent executor, throw, and implicit success are explicit refusals", async () => {
  let executed = 0;
  for (const [candidate, expectedEmbodimentId, executor] of [
    [{ ...request, embodimentId: "other" }, "processor", () => ({ ok: true })],
    [
      { ...request, artifact: { ...request.artifact, artifactFormat: "image/png" } },
      "processor",
      () => {
        executed++;
        return { ok: true };
      },
    ],
    [request, "processor", undefined],
    [{ ...request, unboundedExtension: "not in the contract" }, "processor", () => ({ ok: true })],
    [
      request,
      "processor",
      () => {
        throw new Error("offline");
      },
    ],
    [request, "processor", () => undefined],
  ] as const) {
    const result = await executeSampleSinkRequest(
      candidate,
      expectedEmbodimentId,
      declarations,
      executor as never,
    );
    assert.equal(result?.result.ok, false);
    if (result && !result.result.ok) assert.equal(result.result.code, "refused");
  }
  assert.equal(executed, 0, "incompatible input is refused before the executor");
});

test("an unaddressable request cannot fabricate a correlated receipt", async () => {
  assert.equal(
    await executeSampleSinkRequest({ ...request, requestId: "" }, "processor", declarations),
    null,
  );
});
