import assert from "node:assert/strict";
import { test } from "node:test";
import { OTHER_VESSEL, SATELLITE, TERRESTRIAL, VESSEL, observation } from "./fixtures.js";
import {
  buildTrack,
  claimsFrom,
  fusePosition,
  fusionSources,
  legBearingDeg,
  legSpeedMps,
  positionAt,
  trackLengthM,
  type FusionPolicy,
} from "./track.js";

const FUSION: FusionPolicy = { sigmaMultiple: 2, minAgreementM: 5, maxTimeSkewMs: 30_000 };

/**
 * THE CENTRAL CASE. Two sources, same vessel, same minute, 4 km apart — far beyond what either one's
 * declared uncertainty (10 m and 300 m) allows. The correct answer is UNRESOLVED with both lineages
 * intact, and the wrong answer is a confident point 2 km from where either instrument said.
 */
test("two sources disagreeing about one entity produce an UNRESOLVED fusion with both lineages", () => {
  const terrestrial = observation({
    id: "t-1",
    source: TERRESTRIAL,
    externalId: "mmsi-244660000",
    at: 1_700_000_000_000,
    lat: 51.95,
    lon: 4.14,
    entity: VESSEL.ref,
  });
  const satellite = observation({
    id: "s-1",
    source: SATELLITE,
    externalId: "sat-77123",
    at: 1_700_000_000_000 + 5_000,
    lat: 51.95,
    lon: 4.2, // ≈4.1 km east
    uncertainty: { horizontalM: 300 },
    entity: VESSEL.ref,
  });

  const fused = fusePosition(claimsFrom([terrestrial, satellite]), FUSION);
  assert.equal(fused.kind, "unresolved", "a 4 km disagreement must not resolve");
  if (fused.kind !== "unresolved") return;

  // Both lineages survive. Nothing was dropped and nothing was averaged.
  assert.equal(fused.claims.length, 2);
  assert.deepEqual(fusionSources(fused), ["ais-terrestrial", "ais-satellite"]);
  assert.deepEqual(
    fused.claims.map((c) => c.observationId).sort(),
    ["s-1", "t-1"],
  );
  assert.deepEqual([...fused.disagreeing].sort(), ["ais-satellite", "ais-terrestrial"]);
  assert.ok(fused.maxSeparationM > 3_500 && fused.maxSeparationM < 4_500, `${fused.maxSeparationM} m`);
  assert.match(fused.reason, /disagree by .* beyond the .* their own stated uncertainties allow/);

  // And there is no field on the result that could be mistaken for a single confident answer.
  assert.equal((fused as { point?: unknown }).point, undefined);
});

test("claims that agree within their stated uncertainty DO resolve, and keep their lineage", () => {
  const a = observation({
    id: "t-2",
    source: TERRESTRIAL,
    externalId: "m",
    at: 1_000,
    lat: 51.95,
    lon: 4.14,
    entity: VESSEL.ref,
  });
  const b = observation({
    id: "s-2",
    source: SATELLITE,
    externalId: "s",
    at: 1_500,
    lat: 51.9501,
    lon: 4.1402,
    uncertainty: { horizontalM: 300 },
    entity: VESSEL.ref,
  });
  const fused = fusePosition(claimsFrom([a, b]), FUSION);
  assert.equal(fused.kind, "resolved");
  if (fused.kind !== "resolved") return;
  assert.equal(fused.lineage.length, 2);
  assert.deepEqual(fusionSources(fused), ["ais-terrestrial", "ais-satellite"]);
  // Inverse-variance weighting: the 10 m source dominates the 300 m one.
  assert.ok(Math.abs(fused.point.lat - 51.95) < 0.00002, `lat ${fused.point.lat}`);
  assert.ok(fused.uncertainty.horizontalM < 10, `combined σ ${fused.uncertainty.horizontalM}`);
});

test("claims too far apart in TIME are not comparable, and say so", () => {
  const a = observation({ id: "a", source: TERRESTRIAL, externalId: "m", at: 0, lat: 51.95, lon: 4.14, entity: VESSEL.ref });
  const b = observation({ id: "b", source: SATELLITE, externalId: "s", at: 600_000, lat: 51.95, lon: 4.14, entity: VESSEL.ref });
  const fused = fusePosition(claimsFrom([a, b]), FUSION);
  assert.equal(fused.kind, "unresolved");
  if (fused.kind === "unresolved") assert.match(fused.reason, /beyond maxTimeSkewMs/);
});

test("a zero sigma is refused — it would make one claim infinitely authoritative", () => {
  const a = observation({ id: "a", source: TERRESTRIAL, externalId: "m", at: 0, lat: 51.95, lon: 4.14, uncertainty: { horizontalM: 0 }, entity: VESSEL.ref });
  const b = observation({ id: "b", source: SATELLITE, externalId: "s", at: 0, lat: 51.95, lon: 4.14, uncertainty: { horizontalM: 0 }, entity: VESSEL.ref });
  assert.throws(() => fusePosition(claimsFrom([a, b]), FUSION), /no exact position/);
});

test("buildTrack refuses observations belonging to a different entity", () => {
  const wrong = observation({ id: "w", source: TERRESTRIAL, externalId: "m", at: 1, lat: 0, lon: 0, entity: OTHER_VESSEL.ref });
  assert.throws(() => buildTrack(VESSEL.ref, [wrong], 60_000), /is correlated to/);
  const uncorrelated = observation({ id: "u", source: TERRESTRIAL, externalId: "m", at: 1, lat: 0, lon: 0 });
  assert.throws(() => buildTrack(VESSEL.ref, [uncorrelated], 60_000), /not geo:vessel:imo-9321483/);
});

function trackFixture() {
  const at = (t: number, lat: number, lon: number, id: string) =>
    observation({ id, source: TERRESTRIAL, externalId: "m", at: t, lat, lon, entity: VESSEL.ref });
  // Two points a minute apart, then a nine-hour gap, then two more.
  return buildTrack(
    VESSEL.ref,
    [
      at(0, 51.95, 4.14, "p0"),
      at(60_000, 51.95, 4.24, "p1"),
      at(60_000 + 9 * 3_600_000, 52.0, 5.0, "p2"),
      at(60_000 + 9 * 3_600_000 + 60_000, 52.0, 5.1, "p3"),
    ],
    120_000,
  );
}

test("a track keeps lineage on every point and names its gaps", () => {
  const t = trackFixture();
  assert.equal(t.points.length, 4);
  for (const p of t.points) {
    assert.ok(p.observationId.length > 0);
    assert.equal(p.sourceId, "ais-terrestrial");
    assert.equal(p.grade, "observed");
  }
  assert.equal(t.gaps.length, 1);
  assert.equal(t.gaps[0]?.durationMs, 9 * 3_600_000);
  assert.equal(t.gapThresholdMs, 120_000);
  assert.deepEqual([...t.sources], ["ais-terrestrial"]);
});

test("positionAt: observed, interpolated and UNKNOWN are three different answers", () => {
  const t = trackFixture();

  const exact = positionAt(t, 0, 120_000);
  assert.equal(exact.kind, "observed");
  if (exact.kind === "observed") assert.equal(exact.from.observationId, "p0");

  const between = positionAt(t, 30_000, 120_000);
  assert.equal(between.kind, "interpolated");
  if (between.kind === "interpolated") {
    assert.ok(between.point.lon > 4.14 && between.point.lon < 4.24);
    // The uncertainty is INFLATED — an interpolated point is less certain than either endpoint.
    assert.ok(between.uncertainty.horizontalM > 10, `${between.uncertainty.horizontalM}`);
    assert.deepEqual(between.between.map((p) => p.observationId), ["p0", "p1"]);
  }

  const inGap = positionAt(t, 60_000 + 4 * 3_600_000, 120_000);
  assert.equal(inGap.kind, "unknown", "a nine-hour hole is not a smooth line");
  if (inGap.kind === "unknown") assert.match(inGap.reason, /gap between/);

  // No extrapolation at any tolerance, in either direction.
  const before = positionAt(t, -1, 10_000_000_000);
  assert.equal(before.kind, "unknown");
  if (before.kind === "unknown") assert.match(before.reason, /no extrapolation/);
  const after = positionAt(t, 1e15, 10_000_000_000);
  assert.equal(after.kind, "unknown");
});

test("track measurements: length, leg speed and bearing, with null where undefined", () => {
  const t = trackFixture();
  assert.ok(trackLengthM(t) > 0);
  const speed = legSpeedMps(t, 0);
  assert.ok(speed !== null && speed > 100 && speed < 130, `${speed} m/s over 0.1° lon in 60 s`);
  assert.equal(legSpeedMps(t, 99), null, "no such leg");
  const bearing = legBearingDeg(t, 0);
  assert.ok(bearing !== null && Math.abs(bearing - 90) < 1, `due east, got ${bearing}`);
});

test("an empty track answers unknown rather than pretending", () => {
  const t = buildTrack(VESSEL.ref, [], 60_000);
  const answer = positionAt(t, 0, 60_000);
  assert.equal(answer.kind, "unknown");
  if (answer.kind === "unknown") assert.match(answer.reason, /no positioned observations/);
  assert.equal(trackLengthM(t), 0);
});
