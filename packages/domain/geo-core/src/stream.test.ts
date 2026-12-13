import assert from "node:assert/strict";
import { test } from "node:test";
import { TERRESTRIAL, VESSEL, observation } from "./fixtures.js";
import { sourceHealth } from "./source.js";
import {
  MAX_RECORDED_AT,
  SEGMENT_TIME_DIGITS,
  SourceStreamError,
  assertSourceFrame,
  carryForward,
  decodeIntegral,
  decodeSourceFrame,
  encodeIntegral,
  encodeSourceFrame,
  integralSegmentKey,
  integralSegmentPrefix,
  sourceFrameRuntime,
  tailLineOf,
  type SourceFrame,
} from "./stream.js";

const T0 = 1_700_000_000_000;

function frameAt(recordedAt: number, extra: Partial<SourceFrame> = {}): SourceFrame {
  return {
    sourceId: TERRESTRIAL.id,
    recordedAt,
    normalizationVersion: TERRESTRIAL.normalizationVersion,
    observations: [
      observation({
        id: `obs-${recordedAt}`,
        source: TERRESTRIAL,
        externalId: "mmsi-244660000",
        at: recordedAt - 1_000,
        lat: 51.95,
        lon: 4.14,
        entity: VESSEL.ref,
      }),
    ],
    warnings: [],
    ...extra,
  };
}

// ─── the tail IS the last line of the integral ───────────────────────────────

test("the tail line is byte-identical to the integral's last line", () => {
  const frames = [frameAt(T0), frameAt(T0 + 10_000), frameAt(T0 + 20_000)];
  const integral = encodeIntegral(frames);
  const lines = integral.split("\n");
  assert.equal(lines.length, 3);
  // Not "equivalent". The same bytes, so no deep walk can be fooled by key order.
  assert.equal(tailLineOf(frames), lines[2]);
  // And the tail decodes to the newest frame, not merely to a frame.
  assert.equal(decodeSourceFrame(tailLineOf(frames)!).recordedAt, T0 + 20_000);
});

test("encoding is canonical: two structurally identical frames written with different key orders produce one line", () => {
  const a = frameAt(T0, { generatedAt: T0 - 500, rawDigest: "sha256:aa" });
  // Rebuild with the keys in a deliberately different insertion order.
  const b: SourceFrame = {
    rawDigest: "sha256:aa",
    generatedAt: T0 - 500,
    warnings: a.warnings,
    observations: a.observations,
    normalizationVersion: a.normalizationVersion,
    recordedAt: a.recordedAt,
    sourceId: a.sourceId,
  };
  assert.equal(encodeSourceFrame(a), encodeSourceFrame(b));
});

test("a frame round-trips through the line codec unchanged", () => {
  const f = frameAt(T0, { generatedAt: T0 - 900, rawDigest: "sha256:body", warnings: ["3 rows had no position"] });
  assert.deepEqual(decodeSourceFrame(encodeSourceFrame(f)), f);
});

// ─── replay reconstructs the recorded history ────────────────────────────────

test("decodeIntegral reconstructs the exact frame sequence that was written", () => {
  const frames = [
    frameAt(T0, { generatedAt: T0 - 1_000 }),
    frameAt(T0 + 10_000, { warnings: ["one row skipped"] }),
    frameAt(T0 + 20_000, { rawDigest: "sha256:c" }),
  ];
  assert.deepEqual(decodeIntegral(encodeIntegral(frames)), frames);
});

test("an empty integral is an empty history, not a throw — a source that has never answered has no frames", () => {
  assert.deepEqual(decodeIntegral(""), []);
  assert.equal(tailLineOf([]), null);
});

test("MUST FAIL — an out-of-order integral is refused, because the last line would not be the newest frame", () => {
  const text = encodeIntegral([frameAt(T0 + 20_000)]) + "\n" + encodeIntegral([frameAt(T0)]);
  assert.throws(() => decodeIntegral(text), (err: unknown) => {
    assert.ok(err instanceof SourceStreamError);
    assert.match((err as Error).message, /out of order/);
    return true;
  });
});

test("MUST FAIL — an integral mixing two sources is refused, because a replay would interleave two worlds", () => {
  const other = { ...frameAt(T0 + 10_000), sourceId: "ais-satellite" };
  const text = [encodeSourceFrame(frameAt(T0)), encodeSourceFrame(other)].join("\n");
  assert.throws(() => decodeIntegral(text), /mixes sources/);
});

test("MUST FAIL — a blank line is refused rather than skipped: a skipped line is an invisible dropped attempt", () => {
  const text = [encodeSourceFrame(frameAt(T0)), "", encodeSourceFrame(frameAt(T0 + 10_000))].join("\n");
  assert.throws(() => decodeIntegral(text), /empty/);
});

// ─── the carry rule ──────────────────────────────────────────────────────────

test("a failed attempt records the error AND names the frame its observations were read on", () => {
  const good = frameAt(T0, { generatedAt: T0 - 500 });
  const failed = carryForward(good, {
    sourceId: TERRESTRIAL.id,
    recordedAt: T0 + 10_000,
    normalizationVersion: TERRESTRIAL.normalizationVersion,
    error: "upstream 502",
  });
  assert.equal(failed.error, "upstream 502");
  assert.equal(failed.carriedFromRecordedAt, T0);
  assert.deepEqual(failed.observations, good.observations);
  // A SECOND failure carries from the ORIGINAL read, not from the first failure — otherwise a source
  // failing for an hour would report data read a millisecond ago.
  const failedAgain = carryForward(failed, {
    sourceId: TERRESTRIAL.id,
    recordedAt: T0 + 20_000,
    normalizationVersion: TERRESTRIAL.normalizationVersion,
    error: "upstream 502",
  });
  assert.equal(failedAgain.carriedFromRecordedAt, T0);
});

test("a failure with nothing to carry records no observations — the honest record of a source that never answered", () => {
  const f = carryForward(null, {
    sourceId: TERRESTRIAL.id,
    recordedAt: T0,
    normalizationVersion: TERRESTRIAL.normalizationVersion,
    error: "getaddrinfo ENOTFOUND",
  });
  assert.deepEqual(f.observations, []);
  assert.equal(f.carriedFromRecordedAt, undefined);
  assert.equal(sourceFrameRuntime(f).lastObservedAt, undefined);
});

test("MUST FAIL — a frame carrying observations forward without admitting a failure is refused", () => {
  assert.throws(
    () => assertSourceFrame({ ...frameAt(T0 + 10_000), carriedFromRecordedAt: T0 }),
    /carriedFromRecordedAt is set but frame.error is not/,
  );
});

test("MUST FAIL — a failed attempt holding observations it does not declare as carried is refused", () => {
  // The exact shape of "restate the old data under a fresh recordedAt", which makes a stale layer
  // indistinguishable from a live one.
  assert.throws(
    () => assertSourceFrame({ ...frameAt(T0), error: "upstream 502" }),
    /carried from an earlier frame and must say which one/,
  );
});

test("MUST FAIL — a carry that claims to be read AFTER the attempt carrying it is refused", () => {
  assert.throws(
    () => assertSourceFrame({ ...frameAt(T0), observations: [], error: "x", carriedFromRecordedAt: T0 + 1 }),
    /cannot have been read on a later attempt/,
  );
});

// ─── the one derivation ──────────────────────────────────────────────────────

test("a successful frame reports the UPSTREAM's stamp as lastObservedAt, falling back to the attempt's own clock", () => {
  assert.equal(sourceFrameRuntime(frameAt(T0, { generatedAt: T0 - 30_000 })).lastObservedAt, T0 - 30_000);
  assert.equal(sourceFrameRuntime(frameAt(T0)).lastObservedAt, T0);
  assert.equal(sourceFrameRuntime(frameAt(T0)).lastAttemptAt, T0);
  assert.equal(sourceFrameRuntime(frameAt(T0)).lastError, undefined);
});

test("a source failing for an hour AGES by an hour: lastObservedAt follows the carry, never the attempt", () => {
  const HOUR = 3_600_000;
  const good = frameAt(T0);
  const failed = carryForward(good, {
    sourceId: TERRESTRIAL.id,
    recordedAt: T0 + HOUR,
    normalizationVersion: TERRESTRIAL.normalizationVersion,
    error: "upstream 502",
  });
  const runtime = sourceFrameRuntime(failed);
  assert.equal(runtime.lastAttemptAt, T0 + HOUR);
  assert.equal(runtime.lastObservedAt, T0);
  // The failure is what makes it stale; the age is what says how stale. Both, independently.
  const health = sourceHealth(TERRESTRIAL, runtime, T0 + HOUR);
  assert.equal(health.freshness, "stale");
  assert.equal(health.lastObservedAt, T0);
  // MUST FAIL control: had the carry reported the ATTEMPT time, the same source would look one
  // millisecond old. The published TTL is 60 s, so a reader taking `recordedAt` grades it `fresh`.
  const dishonest = sourceHealth(TERRESTRIAL, { lastObservedAt: failed.recordedAt }, T0 + HOUR);
  assert.equal(dishonest.freshness, "fresh");
});

// ─── segment addressing ──────────────────────────────────────────────────────

test("segment keys sort chronologically as STRINGS, which is the only ordering a store's list gives", () => {
  const early = integralSegmentKey("worlds/x/src.jsonl", frameAt(999_999_999_999));
  const late = integralSegmentKey("worlds/x/src.jsonl", frameAt(T0));
  assert.ok(early < late, `${early} should sort before ${late}`);
  // Anchored on the digit count, not on what the function happens to return: 999 999 999 999 is 12
  // digits and 1 700 000 000 000 is 13, so an UNPADDED key would sort the later frame first.
  assert.ok("999999999999" > "1700000000000", "unpadded decimal strings really do mis-sort here");
  assert.equal(early.split("/").pop()!.split("-")[0]!.length, SEGMENT_TIME_DIGITS);
});

test("re-recording an identical frame lands on the SAME key, so a retry is idempotent", () => {
  const f = frameAt(T0, { rawDigest: "sha256:same" });
  assert.equal(integralSegmentKey("worlds/x/src.jsonl", f), integralSegmentKey("worlds/x/src.jsonl", { ...f }));
});

test("two DIFFERENT frames inside one millisecond are two segments, not one overwriting the other", () => {
  const a = integralSegmentKey("worlds/x/src.jsonl", frameAt(T0, { rawDigest: "sha256:a" }));
  const b = integralSegmentKey("worlds/x/src.jsonl", frameAt(T0, { rawDigest: "sha256:b" }));
  assert.notEqual(a, b);
});

test("every segment key is under the integral's own prefix", () => {
  const prefix = integralSegmentPrefix("worlds/x/src.jsonl");
  assert.ok(integralSegmentKey("worlds/x/src.jsonl", frameAt(T0)).startsWith(prefix));
  assert.throws(() => integralSegmentPrefix("worlds/x/"), /trailing slash/);
  assert.throws(() => integralSegmentKey("", frameAt(T0)), /non-empty path/);
});

test("a recordedAt beyond the padding width is refused rather than silently mis-sorted", () => {
  assert.throws(() => assertSourceFrame({ ...frameAt(T0), recordedAt: MAX_RECORDED_AT + 1 }), /recordedAt/);
  assert.throws(() => assertSourceFrame({ ...frameAt(T0), recordedAt: -1 }), /recordedAt/);
  assert.throws(() => assertSourceFrame({ ...frameAt(T0), recordedAt: T0 + 0.5 }), /recordedAt/);
});

// ─── untrusted bytes ─────────────────────────────────────────────────────────

test("a frame off a store is validated, and a bad observation is named by FIELD", () => {
  const bad = { ...frameAt(T0), observations: [{ observationId: "x" }] };
  assert.throws(() => assertSourceFrame(bad), /occurredAt must be a number/);
});

test("a line that is not JSON is a SourceStreamError, not a raw SyntaxError", () => {
  assert.throws(() => decodeSourceFrame("{not json"), (err: unknown) => {
    assert.ok(err instanceof SourceStreamError);
    return true;
  });
});
