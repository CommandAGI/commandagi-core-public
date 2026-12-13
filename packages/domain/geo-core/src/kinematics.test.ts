// The marks and the stale bound of a drawn track. An aircraft over the Bay Area, polled every 10 s, is drawn through
// its fixes and past them: every drawn point says what it rests on, an extrapolation is never marked observed, it fades
// after 30 s and is gone after 90 s, and its height is held to the ground. A vessel is at sea level; a satellite is
// propagated from its elements and always marked extrapolated.
import assert from "node:assert/strict";
import { test } from "node:test";
import { greatCircleDistanceM, initialBearingDeg } from "./wgs84.js";
import { destinationPoint, drawSatellite, drawTrack, holdHeight, motionPolicy, sampledSatellitePolicy, type KinematicFix } from "./kinematics.js";
import { ecefToGeodetic } from "./geodesy.js";
import { parseTle, satelliteEcefAt, sgp4 } from "./sgp4.js";

const T0 = Date.UTC(2026, 10, 2, 18, 0, 0);
const POLICY = motionPolicy("aircraft", 10_000);
const KT = 0.514444;

/** An aircraft heading 090 at 250 kt and 3,000 m, a fix every 10 s, starting over San Francisco Bay. */
function eastbound(n: number, start = { latDeg: 37.7, lonDeg: -122.4 }): KinematicFix[] {
  const speed = 250 * KT;
  return Array.from({ length: n }, (_, k) => {
    const p = destinationPoint(start.latDeg, start.lonDeg, 90, speed * 10 * k);
    return { at: T0 + 10_000 * k, ...p, heightM: 3000, groundSpeedMps: speed, trackDeg: 90, verticalRateMps: 0, observationId: `adsblol-aircraft:a1b2c3:${T0 + 10_000 * k}` };
  });
}
const fixAt = (fixes: KinematicFix[], at: number) => fixes.find((f) => f.at === at);

test("every drawn point is marked by what it rests on, and only a fix's own instant is observed", () => {
  const fixes = eastbound(4);
  const last = fixes.at(-1)!.at;
  const seen = new Set<string>();
  for (let t = T0 - 2_000; t <= last + 120_000; t += 500) {
    const d = drawTrack("aircraft", fixes, t, POLICY);
    if (!d.drawn) {
      assert.ok(t < T0 ? d.reason === "before-first-fix" : d.reason === "stale", `t=${t - T0}: ${d.reason}`);
      continue;
    }
    const p = d.point;
    seen.add(p.mark);
    assert.equal(p.mark === "observed", fixAt(fixes, t) !== undefined, `t=${t - T0}: observed iff at a fix`);
    assert.equal(p.mark === "extrapolated", t > last, `t=${t - T0}: extrapolated iff past the newest fix`);
    assert.equal(p.extrapolatedMs > 0, p.mark === "extrapolated", "only an extrapolation has an age past its fix");
    assert.equal(p.restsOn.length, p.mark === "interpolated" ? 2 : 1);
    if (p.mark !== "extrapolated") assert.equal(p.opacity, 1);
  }
  assert.deepEqual([...seen].sort(), ["extrapolated", "interpolated", "observed"]);
});

test("interpolation lies on the line between two fixes; dead reckoning continues along the reported track", () => {
  const fixes = eastbound(3);
  const mid = drawTrack("aircraft", fixes, T0 + 5_000, POLICY);
  assert.ok(mid.drawn && mid.point.mark === "interpolated");
  const a = { lat: fixes[0]!.latDeg, lon: fixes[0]!.lonDeg }, b = { lat: fixes[1]!.latDeg, lon: fixes[1]!.lonDeg };
  const m = { lat: mid.point.latDeg, lon: mid.point.lonDeg };
  assert.ok(Math.abs(greatCircleDistanceM(a, m) - greatCircleDistanceM(a, b) / 2) < 0.5, "halfway in time is halfway along");
  const ahead = drawTrack("aircraft", fixes, fixes[2]!.at + 20_000, POLICY);
  assert.ok(ahead.drawn && ahead.point.mark === "extrapolated");
  const last = { lat: fixes[2]!.latDeg, lon: fixes[2]!.lonDeg }, p = { lat: ahead.point.latDeg, lon: ahead.point.lonDeg };
  assert.ok(Math.abs(greatCircleDistanceM(last, p) - 250 * KT * 20) < 1, "20 s at 250 kt past the last fix");
  assert.ok(Math.abs(initialBearingDeg(last, p) - 90) < 0.1, "along the reported track");
  assert.equal(ahead.point.extrapolatedMs, 20_000);
});

test("the stale bound: full for 30 s past the newest fix, fading to nothing at 90 s, then not drawn", () => {
  const fixes = eastbound(2);
  const last = fixes[1]!.at;
  const at = (dt: number) => drawTrack("aircraft", fixes, last + dt, POLICY);
  const full = at(POLICY.fadeAfterMs);
  assert.ok(full.drawn && full.point.opacity === 1);
  const fading = at((POLICY.fadeAfterMs + POLICY.staleAfterMs) / 2);
  assert.ok(fading.drawn && Math.abs(fading.point.opacity - 0.5) < 1e-9 && fading.point.mark === "extrapolated");
  const edge = at(POLICY.staleAfterMs);
  assert.ok(edge.drawn && edge.point.opacity === 0);
  const gone = at(POLICY.staleAfterMs + 1);
  assert.ok(!gone.drawn && gone.reason === "stale");
  assert.equal(POLICY.fadeAfterMs, 30_000);
  assert.equal(POLICY.staleAfterMs, 90_000);
  assert.equal(POLICY.delayMs, 10_000, "drawn one poll interval behind");
});

test("a gap wider than the bracket is dead-reckoned from its earlier fix, never lined up across", () => {
  const fixes = eastbound(2);
  // The second fix moved 5 minutes later: a gap.
  const gapped = [fixes[0]!, { ...fixes[1]!, at: T0 + 300_000, observationId: "adsblol-aircraft:a1b2c3:late" }];
  const inGap = drawTrack("aircraft", gapped, T0 + 20_000, POLICY);
  assert.ok(inGap.drawn && inGap.point.mark === "extrapolated" && inGap.point.restsOn[0] === fixes[0]!.observationId);
  const lost = drawTrack("aircraft", gapped, T0 + 200_000, POLICY);
  assert.ok(!lost.drawn && lost.reason === "stale", "inside the gap, past the bound, nothing is drawn");
  const back = drawTrack("aircraft", gapped, T0 + 300_000, POLICY);
  assert.ok(back.drawn && back.point.mark === "observed");
});

test("heights are held to the ground: an aircraft never below the terrain, a vessel at sea level", () => {
  const ridge = () => 784; // Mt Tamalpais, m
  const low = eastbound(2).map((f) => ({ ...f, heightM: 300 }));
  const held = drawTrack("aircraft", low, T0 + 5_000, POLICY, ridge);
  assert.ok(held.drawn && held.point.heightM === 784 && held.point.heightHeld === "terrain");
  const high = drawTrack("aircraft", eastbound(2), T0 + 5_000, POLICY, ridge);
  assert.ok(high.drawn && high.point.heightM === 3000 && high.point.heightHeld === undefined);
  // Descending through the ground while dead-reckoned: still on it.
  const sinking = eastbound(2).map((f) => ({ ...f, heightM: 900, verticalRateMps: -20 }));
  const dr = drawTrack("aircraft", sinking, sinking[1]!.at + 20_000, POLICY, ridge);
  assert.ok(dr.drawn && dr.point.heightM === 784);
  const parked = [{ at: T0, latDeg: 37.6213, lonDeg: -122.379, onGround: true, observationId: "sfo" }];
  const apron = drawTrack("aircraft", parked, T0, POLICY, () => 4);
  assert.ok(apron.drawn && apron.point.heightM === 4 && apron.point.heightHeld === "terrain");
  const noHeight = drawTrack("aircraft", [{ at: T0, latDeg: 37.7, lonDeg: -122.4, observationId: "x" }], T0, POLICY);
  assert.ok(!noHeight.drawn && noHeight.reason === "no-height");

  const ship = [{ at: T0, latDeg: 37.8, lonDeg: -122.45, heightM: 25, groundSpeedMps: 5, trackDeg: 270, observationId: "mmsi:1" }];
  const sea = drawTrack("vessel", ship, T0 + 60_000, motionPolicy("vessel", 60_000));
  assert.ok(sea.drawn && sea.point.heightM === 0 && sea.point.heightHeld === "sea-level" && sea.point.mark === "extrapolated");
  assert.deepEqual(holdHeight("vessel", 12, false, 40), { heightM: 0, held: "sea-level" });
});

test("a satellite is propagated from its elements: always extrapolated, gone past 14 days from its epoch", () => {
  const prop = sgp4(
    parseTle(
      "1 00005U 58002B   00179.78495062  .00000023  00000-0  28098-4 0  4753",
      "2 00005  34.2682 348.7242 1859667 331.7664  19.3264 10.82419157413667",
    ),
  );
  const policy = motionPolicy("satellite", 0);
  const d = drawSatellite(prop, prop.tle.epochMs + 3_600_000, policy);
  assert.ok(d.drawn && d.point.mark === "extrapolated" && d.point.extrapolatedMs === 3_600_000 && d.point.opacity === 1);
  assert.ok(d.point.heightM > 600e3, "in orbit");
  const old = drawSatellite(prop, prop.tle.epochMs + 15 * 86_400_000, policy);
  assert.ok(!old.drawn && old.reason === "stale");
});

// A satellite known only by sampled positions (a recording with no element set). The samples are a real polar orbit's:
// CBERS 2 (98.4°, AIAA 2006-6753's verification set) propagated by SGP4 once a minute for two revolutions. Between two
// samples the drawn point is on the great circle, so it crosses the antimeridian and passes the pole's region the short
// way; it is checked against SGP4's own place at each half minute, and its heading against SGP4's direction of travel.
test("a sampled satellite is lined up between samples across the antimeridian and near the pole, within 600 m of SGP4 (431 m measured)", () => {
  const prop = sgp4(
    parseTle(
      "1 28057U 03049A   06177.78615833  .00000060  00000-0  35940-4 0  1836",
      "2 28057  98.4283 247.6961 0000884  88.1964 271.9322 14.35478080140550",
    ),
  );
  const at0 = prop.tle.epochMs, policy = sampledSatellitePolicy(60_000);
  const where = (ms: number) => ecefToGeodetic(satelliteEcefAt(prop, ms));
  const fixes: KinematicFix[] = Array.from({ length: 201 }, (_, k) => {
    const g = where(at0 + 60_000 * k);
    return { at: at0 + 60_000 * k, latDeg: g.latDeg, lonDeg: g.lonDeg, heightM: g.heightM, observationId: `norad:28057:${k}` };
  });
  let worst = 0, worstHeading = 0, antimeridian = 0, polar = 0;
  for (let k = 0; k < 200; k++) {
    const a = fixes[k]!, b = fixes[k + 1]!;
    if (Math.abs(a.lonDeg - b.lonDeg) > 180) antimeridian++;
    if (Math.max(Math.abs(a.latDeg), Math.abs(b.latDeg)) > 80) polar++;
    const t = a.at + 30_000, d = drawTrack("satellite", fixes, t, policy);
    assert.ok(d.drawn && d.point.mark === "interpolated", `sample ${k}`);
    const truth = where(t), ahead = where(t + 1000);
    worst = Math.max(worst, greatCircleDistanceM({ lat: truth.latDeg, lon: truth.lonDeg }, { lat: d.point.latDeg, lon: d.point.lonDeg }));
    const course = initialBearingDeg({ lat: truth.latDeg, lon: truth.lonDeg }, { lat: ahead.latDeg, lon: ahead.lonDeg });
    worstHeading = Math.max(worstHeading, Math.abs(((d.point.headingDeg! - course + 540) % 360) - 180));
    assert.ok(Math.abs(d.point.heightM - truth.heightM) < 2000, `height at sample ${k}`);
  }
  assert.ok(antimeridian >= 2 && polar >= 4, `the samples cross the antimeridian (${antimeridian}) and the polar caps (${polar})`);
  assert.ok(worst < 600, `worst place ${worst.toFixed(0)} m`);
  assert.ok(worstHeading < 0.1, `worst heading ${worstHeading.toFixed(2)}°`);
  // Past the newest sample it is dead-reckoned for a minute, then not drawn.
  const last = fixes.at(-1)!.at;
  assert.ok(drawTrack("satellite", fixes, last + 30_000, policy).drawn);
  assert.equal(drawTrack("satellite", fixes, last + 61_000, policy).drawn, false);
});

test("between samples on either side of a pole or the antimeridian the point goes the short way, and its heading turns there", () => {
  const policy = sampledSatellitePolicy(60_000);
  const fix = (at: number, latDeg: number, lonDeg: number): KinematicFix => ({ at: T0 + at, latDeg, lonDeg, heightM: 500e3, observationId: `s:${at}` });
  // Over the north pole: up the meridian of 0°, down the meridian of 180°.
  const pole = [fix(0, 88, 0), fix(60_000, 88, 180)];
  const top = drawTrack("satellite", pole, T0 + 30_000, policy);
  assert.ok(top.drawn && top.point.latDeg > 89.99, `at the pole (${top.drawn && top.point.latDeg})`);
  const up = drawTrack("satellite", pole, T0 + 15_000, policy), down = drawTrack("satellite", pole, T0 + 45_000, policy);
  assert.ok(up.drawn && down.drawn);
  near(up.point.lonDeg, 0, 1e-6); near(up.point.headingDeg!, 0, 1e-3);
  near(Math.abs(down.point.lonDeg), 180, 1e-6); near(down.point.headingDeg!, 180, 1e-3);
  // Across the antimeridian on the equator: through ±180°, never through 0°.
  const dateline = [fix(0, 0, 179), fix(60_000, 0, -179)];
  const mid = drawTrack("satellite", dateline, T0 + 30_000, policy);
  assert.ok(mid.drawn && Math.abs(Math.abs(mid.point.lonDeg) - 180) < 1e-6 && Math.abs(mid.point.latDeg) < 1e-6);
  near(mid.point.headingDeg!, 90, 1e-3);
});

test("a ground vehicle stands on the terrain whatever its fix says, and is not drawn a minute past its last fix", () => {
  const policy = motionPolicy("vehicle", 5_000);
  const car: KinematicFix[] = [
    { at: T0, latDeg: 37.85, lonDeg: -122.48, heightM: 300, observationId: "car:0" },
    { at: T0 + 5_000, latDeg: 37.8503, lonDeg: -122.48, heightM: 300, observationId: "car:1" },
  ];
  const d = drawTrack("vehicle", car, T0 + 2_500, policy, () => 12);
  assert.ok(d.drawn && d.point.heightM === 12 && d.point.heightHeld === "terrain" && d.point.mark === "interpolated");
  near(d.point.headingDeg!, 0, 0.01);
  assert.equal(drawTrack("vehicle", car, T0 + 5_000 + 61_000, policy, () => 12).drawn, false);
});

function near(a: number, b: number, eps: number) {
  assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
}
