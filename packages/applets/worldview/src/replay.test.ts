/**
 * The engine half of the stream migration: what a recorded frame MEANS, and the two product
 * capabilities that fall out of a recording and out of nothing else.
 *
 * The reconstruction-by-equality control lives in `deployments/platform/cloudflare/api-worker/src/data/geo-worldview.test.ts`, where
 * the live path actually exists. What is asserted here is the property that makes it possible — one
 * reader — plus the trail and follow reads over the same observations.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  assessSource,
  encodeIntegral,
  sourceFrameRuntime,
  type GeoObservation,
  type SourceFrame,
} from "@commandagi/geo-core";
import {
  MAX_REPORTED_WARNINGS,
  feedOfFrame,
  followCenter,
  followedView,
  historyBefore,
  replayFeeds,
  replayLatest,
  trailFor,
  trailsFrom,
  warningDegradations,
} from "./replay.js";
import { buildWorldviewSnapshot, WORLDVIEW_TRAIL_POLICIES } from "./snapshot.js";
import { worldviewSource } from "./sources.js";
import { SVG_BACKEND_CAPABILITIES } from "./backend-svg.js";

const NOW = 1_788_130_000_000;
const AIRCRAFT = worldviewSource("adsblol-aircraft")!;

function obs(id: string, at: number, lat: number, lon: number, entityId = "abc123"): GeoObservation {
  return {
    observationId: id,
    entity: { kind: "aircraft", id: entityId },
    occurredAt: at,
    receivedAt: at + 100,
    position: { point: { lat, lon }, uncertainty: { horizontalM: 100 } },
    attributes: { callsign: { value: "TEST1", grade: "observed" } },
    grade: "observed",
    provenance: {
      sourceId: AIRCRAFT.source.id,
      venue: AIRCRAFT.source.venue,
      rawDigest: `sha256:${id}`,
      normalizationVersion: AIRCRAFT.source.normalizationVersion,
      licence: AIRCRAFT.source.licence,
    },
  };
}

function frame(at: number, observations: GeoObservation[], extra: Partial<SourceFrame> = {}): SourceFrame {
  return {
    sourceId: AIRCRAFT.source.id,
    recordedAt: at,
    normalizationVersion: AIRCRAFT.source.normalizationVersion,
    observations,
    warnings: [],
    ...extra,
  };
}

// ─── one reader ──────────────────────────────────────────────────────────────

test("feedOfFrame is the ONE projection: the live path and a replay of the same frame are identical", () => {
  const f = frame(NOW, [obs("o1", NOW - 1_000, 51, -0.5)], { warnings: ["one row skipped"] });
  const live = feedOfFrame(f);
  const replayed = replayFeeds(encodeIntegral([f]));
  assert.equal(replayed.length, 1);
  assert.deepEqual(replayed[0], live);
  // And the runtime came from `geo-core`'s single derivation, not from anything this module invents.
  assert.deepEqual(live.runtime, sourceFrameRuntime(f));
});

test("a replay hands each frame the window BEHIND it — so feed i is what a viewer saw after attempt i", () => {
  const frames = [
    frame(NOW, [obs("o1", NOW - 1_000, 51.0, -0.5)]),
    frame(NOW + 20_000, [obs("o2", NOW + 19_000, 51.1, -0.4)]),
    frame(NOW + 40_000, [obs("o3", NOW + 39_000, 51.2, -0.3)]),
  ];
  const feeds = replayFeeds(encodeIntegral(frames));
  assert.equal(feeds[0]!.history, undefined, "the first frame has nothing behind it");
  assert.equal(feeds[1]!.history!.length, 1);
  assert.equal(feeds[2]!.history!.length, 2);
  // The current frame is the MARKS and the window is the TRAILS: disjoint, so a two-minute-old
  // aircraft never appears as a live contact.
  assert.deepEqual(feeds[2]!.observations.map((o) => o.observationId), ["o3"]);
  assert.deepEqual(feeds[2]!.history!.map((o) => o.observationId), ["o1", "o2"]);
  assert.deepEqual(replayLatest(encodeIntegral(frames)), feeds[2]);
  assert.equal(replayLatest(""), null);
});

test("a CARRIED frame does not double-count: the repeat is not a second sighting", () => {
  const first = frame(NOW, [obs("o1", NOW - 1_000, 51, -0.5)]);
  const carried = frame(NOW + 20_000, [...first.observations], {
    error: "upstream 502",
    carriedFromRecordedAt: NOW,
  });
  assert.deepEqual(historyBefore([first, carried]).map((o) => o.observationId), ["o1"]);
  // MUST-FAIL half: counting it twice would put two identical points on the trail and make a stalled
  // source look like a hovering aircraft.
  const naive = [first, carried].flatMap((f) => f.observations);
  assert.equal(naive.length, 2);
  assert.equal(trailsFrom(historyBefore([first, carried]), { gapThresholdMs: 60_000, minPoints: 2, maxTrails: 10 }).trails.length, 0);
});

test("warning degradations are capped, and the CAP ITSELF is reported", () => {
  const many = Array.from({ length: MAX_REPORTED_WARNINGS + 5 }, (_, i) => `warning ${i}`);
  const out = warningDegradations(many);
  assert.equal(out.length, MAX_REPORTED_WARNINGS + 1);
  assert.equal(out[out.length - 1]!.code, "adapter-warnings-truncated");
  assert.match(out[out.length - 1]!.detail, /5 further/);
});

// ─── trails ──────────────────────────────────────────────────────────────────

test("a trail is buildTrack over the recorded window, grouped by entity and deterministic", () => {
  const window = [
    obs("a1", NOW, 51.0, -0.5, "AAA"),
    obs("b1", NOW, 40.0, -70.0, "BBB"),
    obs("a2", NOW + 20_000, 51.1, -0.4, "AAA"),
    obs("b2", NOW + 20_000, 40.1, -70.1, "BBB"),
  ];
  const set = trailsFrom(window, { gapThresholdMs: 120_000, minPoints: 2, maxTrails: 10 });
  assert.equal(set.trails.length, 2);
  assert.equal(set.droppedForBudget, 0);
  const a = trailFor(set, { kind: "aircraft", id: "AAA" })!;
  assert.deepEqual(a.points.map((p) => p.point.lat), [51.0, 51.1]);
  // Same window, same trails, on every machine — the property `cohort.ts` argues for at length.
  assert.deepEqual(trailsFrom(window, { gapThresholdMs: 120_000, minPoints: 2, maxTrails: 10 }), set);
});

test("a COVERAGE HOLE is recorded as a gap rather than drawn through", () => {
  const window = [obs("a1", NOW, 51.0, -0.5), obs("a2", NOW + 600_000, 51.9, 0.4)];
  const set = trailsFrom(window, { gapThresholdMs: 120_000, minPoints: 2, maxTrails: 10 });
  assert.equal(set.trails[0]!.gaps.length, 1);
  assert.equal(set.trails[0]!.gaps[0]!.durationMs, 600_000);
  // The threshold the gaps were measured against travels with them, so a consumer can see the
  // assumption instead of inheriting it.
  assert.equal(set.trails[0]!.gapThresholdMs, 120_000);
});

test("an uncorrelated or positionless observation contributes no path, and a single point is not a trail", () => {
  const noEntity: GeoObservation = { ...obs("x", NOW, 51, -0.5), entity: undefined };
  const noPosition: GeoObservation = { ...obs("y", NOW, 51, -0.5), position: undefined };
  const lonely = obs("z", NOW, 10, 10, "ZZZ");
  const set = trailsFrom([noEntity, noPosition, lonely], { gapThresholdMs: 120_000, minPoints: 2, maxTrails: 10 });
  assert.deepEqual(set.trails, []);
});

test("the trail budget is a hard ceiling and the surplus is REPORTED, never silently dropped", () => {
  const window = Array.from({ length: 6 }, (_, i) => [
    obs(`p${i}a`, NOW, 10 + i, 10, `E${i}`),
    obs(`p${i}b`, NOW + 10_000, 10.1 + i, 10, `E${i}`),
  ]).flat();
  const set = trailsFrom(window, { gapThresholdMs: 120_000, minPoints: 2, maxTrails: 2 });
  assert.equal(set.trails.length, 2);
  assert.equal(set.droppedForBudget, 4);
  assert.throws(() => trailsFrom(window, { gapThresholdMs: 0, minPoints: 2, maxTrails: 2 }), /gapThresholdMs/);
  assert.throws(() => trailsFrom(window, { gapThresholdMs: 1, minPoints: 2, maxTrails: -1 }), /maxTrails/);
});

test("only layers whose entities PERSIST AND MOVE declare a trail policy", () => {
  // The CRITERION, applied — not a literal list. Three layers qualify: an aeroplane, a robot and a
  // supplier are each one thing that keeps existing somewhere else a moment later.
  assert.deepEqual(Object.keys(WORLDVIEW_TRAIL_POLICIES).sort(), ["aircraft", "fleet", "suppliers"]);

  // ABSENCE IS A CLAIM, not an omission, and every one of these is a different reason:
  //   earthquakes — a second event at the same place is a SECOND earthquake, not the first moving;
  //   fires       — a detection is a pixel that was hot on one satellite overpass;
  //   weather     — an anchor is a fixed sample point;
  //   activity    — a thread's pin is a place its owner NAMED and it does not move;
  //   demand/supply — an order's pin is a market TERM; if it changed it would be a different order;
  //   fulfilment  — a fill HAPPENED; it has no later position to be at;
  //   compute     — a region is a metro area.
  // A line between two of any of these would invent a journey nobody made.
  for (const layerId of [
    "earthquakes",
    "fires",
    "weather",
    "activity",
    "demand",
    "supply",
    "fulfilment",
    "compute",
  ] as const) {
    assert.equal(WORLDVIEW_TRAIL_POLICIES[layerId], undefined, `${layerId} declares a trail and does not move`);
  }

  // A declared policy is a REAL one: a zero threshold throws in `trailsFrom`, and a single-point
  // minimum would draw a "trail" through one fix.
  for (const [layerId, policy] of Object.entries(WORLDVIEW_TRAIL_POLICIES)) {
    assert.ok(policy!.gapThresholdMs > 0, `${layerId} declares a non-positive gap threshold`);
    assert.ok(policy!.minPoints >= 2, `${layerId} would draw a trail through one point`);
    assert.ok(policy!.maxTrails > 0, `${layerId} declares a trail policy that can draw no trails`);
  }
});

test("the SVG backend really can draw a path — the trail pass is not a no-op", () => {
  assert.ok(SVG_BACKEND_CAPABILITIES.geometry.includes("path"));
  const window = [
    obs("a1", NOW - 40_000, 51.0, -0.5),
    obs("a2", NOW - 20_000, 51.1, -0.4),
  ];
  const snap = buildWorldviewSnapshot({
    view: { center: { lat: 51, lon: 0 }, zoom: 5, bearingDeg: 0, pitchDeg: 0 },
    viewportPx: { width: 800, height: 600 },
    projection: "equirectangular",
    layers: ["aircraft"],
    land: [],
    feeds: [
      {
        sourceId: AIRCRAFT.source.id,
        runtime: { lastObservedAt: NOW - 1_000, lastAttemptAt: NOW },
        observations: [obs("a3", NOW - 1_000, 51.2, -0.3)],
        history: window,
      },
    ],
    now: NOW,
    cohortSeed: "seed",
  });
  const layer = snap.layers[0]!;
  assert.equal(layer.report.availability, "live");
  assert.equal(layer.trails!.drawn, 1, "the trail pass drew nothing");
  assert.match(snap.svg, /<path class="wv-trail"/);
  // Three recorded positions become one polyline with three vertices; the newest is also a mark.
  assert.equal(layer.drawn, 1);
});

test("a layer with a trail policy and NO history has no trails, and that is a different fact from having none", () => {
  const snap = buildWorldviewSnapshot({
    view: { center: { lat: 51, lon: 0 }, zoom: 5, bearingDeg: 0, pitchDeg: 0 },
    viewportPx: { width: 800, height: 600 },
    projection: "equirectangular",
    layers: ["aircraft"],
    land: [],
    feeds: [
      {
        sourceId: AIRCRAFT.source.id,
        runtime: { lastObservedAt: NOW - 1_000, lastAttemptAt: NOW },
        observations: [obs("a3", NOW - 1_000, 51.2, -0.3)],
      },
    ],
    now: NOW,
    cohortSeed: "seed",
  });
  assert.equal(snap.layers[0]!.trails, undefined);
  assert.doesNotMatch(snap.svg, /wv-trail/);
  // The source is still serving — "no trails" is not a degradation of the layer.
  assert.equal(assessSource(AIRCRAFT.source, AIRCRAFT.readiness, snap.layers[0]!.report.health, NOW).mayServe, true);
});

// ─── follow ──────────────────────────────────────────────────────────────────

test("follow is the NEWEST recorded position of one entity, and `null` when it left the window", () => {
  const window = [
    obs("a1", NOW, 51.0, -0.5, "AAA"),
    obs("a2", NOW + 20_000, 51.1, -0.4, "AAA"),
    obs("b1", NOW + 30_000, 40.0, -70.0, "BBB"),
  ];
  assert.deepEqual(followCenter(window, { kind: "aircraft", id: "AAA" }), { lat: 51.1, lon: -0.4 });
  assert.equal(followCenter(window, { kind: "aircraft", id: "GONE" }), null);
});

test("a followed view re-centres and leaves the VIEWER's zoom, bearing and pitch alone", () => {
  const view = { center: { lat: 0, lon: 0 }, zoom: 9, bearingDeg: 0, pitchDeg: 0 };
  const window = [obs("a1", NOW, 51.0, -0.5, "AAA")];
  const followed = followedView(view, window, { kind: "aircraft", id: "AAA" })!;
  assert.deepEqual(followed, { center: { lat: 51.0, lon: -0.5 }, zoom: 9, bearingDeg: 0, pitchDeg: 0 });
  // A contact that has left coverage returns `null` so the caller SAYS so, rather than leaving the
  // camera where it was and implying the contact is still under it.
  assert.equal(followedView(view, window, { kind: "aircraft", id: "GONE" }), null);
});
