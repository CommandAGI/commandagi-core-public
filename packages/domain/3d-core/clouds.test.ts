/**
 * Clouds over the physical sky (clouds.ts), held to the weather record they draw: the covered fraction of a layer is
 * the hour's cover, an overcast hour turns the whole sky grey and cuts the beam, a clear hour leaves the sky as it
 * was, and what is drawn says the cover is observed and the shape synthetic.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { buildAtmosphere, bandsToLinearSrgb, skyEquirect, sunIrradiance } from "./atmosphere";
import {
  beamTransmission,
  cloudCoverOfDocument,
  cloudLayers,
  cloudMask,
  cloudProvenance,
  coverThreshold,
  drawClouds,
  equirectHorizontalIrradiance,
  type CloudCover,
} from "./clouds";

const sunAt = (azDeg: number, elDeg: number): number[] => {
  const a = (azDeg * Math.PI) / 180, e = (elDeg * Math.PI) / 180;
  return [Math.cos(e) * Math.sin(a), Math.cos(e) * Math.cos(a), Math.sin(e)];
};

// NOAA's Integrated Surface Database, San Francisco airport's METAR of 2011-07-31 20:56 UTC, the hour of photo B1
// (`METAR KSFO 312056Z 20008KT 10SM FEW018 21/13 A2997`): a few low clouds, 2 eighths.
const B1_HOUR: CloudCover = { total: 0.25, low: 0.25, mid: 0, high: 0, observedAt: "2011-07-31T20:56:00Z", source: "NOAA ISD, KSFO METAR" };

test("the covered fraction of a layer's plane is the hour's cover", () => {
  for (const cover of [0.14, 0.5, 0.8]) {
    const [layer] = cloudLayers({ total: cover, source: "test" });
    const thr = coverThreshold(layer!);
    // A wide square off the one the threshold was read from: the cut holds beyond its own samples.
    let n = 0, inCloud = 0;
    for (let j = 0; j < 120; j++) for (let i = 0; i < 120; i++) {
      inCloud += cloudMask(layer!, 1e6 + i * 997, -2e6 + j * 1009, thr) > 0.5 ? 1 : 0;
      n++;
    }
    assert.ok(Math.abs(inCloud / n - cover) < 0.04, `cover ${cover}: ${(inCloud / n).toFixed(3)} of the plane is cloud`);
  }
});

test("the record's layers are drawn as given, the total alone as a low deck, and under 1 % not at all", () => {
  assert.deepEqual(cloudLayers(B1_HOUR).map((l) => [l.name, l.cover]), [["low", 0.25]]);
  assert.deepEqual(cloudLayers({ total: 0.82, low: 0, mid: 0, high: 0.82, source: "B2's hour" }).map((l) => l.name), ["high"]);
  assert.deepEqual(cloudLayers({ total: 0.64, source: "a nowcast" }).map((l) => [l.name, l.cover]), [["low", 0.64]]);
  assert.deepEqual(cloudLayers({ total: 0.005, source: "clear" }), []);
  assert.deepEqual(cloudLayers(null), []);
});

test("an overcast hour greys the whole sky and cuts the beam; a clear hour leaves the sky as it was", () => {
  const atm = buildAtmosphere({}, { bandNm: 40, scatteringSize: [16, 16], scatteringDirections: 24, scatteringSteps: 12 });
  const W = 48, H = 24, eye = 10;
  const sun = sunAt(200, 40);
  const clear = skyEquirect(atm, eye, sun, W, H, { steps: 16 });
  const beam = bandsToLinearSrgb(atm, sunIrradiance(atm, eye, sun));
  const light = { beam, sky: equirectHorizontalIrradiance(clear, W, H) };

  const same = Float32Array.from(clear);
  assert.equal(drawClouds(same, W, H, cloudLayers({ total: 0, source: "clear" }), eye, sun, light), 0);
  assert.deepEqual(same, clear, "a clear hour draws nothing");

  const overcast = cloudLayers({ total: 1, source: "an overcast hour" });
  const grey = Float32Array.from(clear);
  const fraction = drawClouds(grey, W, H, overcast, eye, sun, light);
  assert.ok(fraction > 0.97, `the sky is ${fraction.toFixed(3)} cloud`);
  const at = (img: Float32Array, j: number, i: number) => [0, 1, 2].map((c) => img[(j * W + i) * 3 + c]!);
  const zenithClear = at(clear, H - 1, 0), zenithGrey = at(grey, H - 1, 0);
  const blueness = (c: number[]) => c[2]! / c[0]!;
  assert.ok(blueness(zenithClear) > 1.6, `the clear zenith is blue (B/R ${blueness(zenithClear).toFixed(2)})`);
  assert.ok(blueness(zenithGrey) < 1.25, `the overcast zenith is grey (B/R ${blueness(zenithGrey).toFixed(2)})`);
  const through = beamTransmission(overcast, sun);
  assert.ok(through < 1e-6, `a 12-deep deck lets ${through} of the beam through`);
  // The light on level ground under the deck is what the deck sends down: the two-stream share of what falls on it.
  const E0 = equirectHorizontalIrradiance(clear, W, H)[1] + beam[1]! * sun[2]!;
  const E1 = equirectHorizontalIrradiance(grey, W, H)[1];
  assert.ok(E1 < 0.6 * E0 && E1 > 0.15 * E0, `overcast ${E1.toFixed(0)} against clear ${E0.toFixed(0)} lux`);
});

test("what a cloud layer says of itself: the cover observed with its hour and source, the shape synthetic", () => {
  const p = cloudProvenance(B1_HOUR);
  assert.equal(p.cover.kind, "observed");
  assert.equal(p.cover.date, "2011-07-31T20:56:00Z");
  assert.equal(p.cover.source, "NOAA ISD, KSFO METAR");
  assert.equal(p.shape.kind, "synthetic");
  assert.match(p.shape.method!, /value noise/);
});

test("the cover a world document holds is the weather stream's, at the hour it read", () => {
  const doc = {
    worldObservations: { cloudCoverFraction: 1, observedAt: Date.parse("2026-11-04T09:00:00Z") },
    environment: { provenance: { source: "Weather observations: NOAA National Weather Service, Aviation Weather Center (public domain) @ 37.9,-122.6" } },
  };
  assert.deepEqual(cloudCoverOfDocument(doc), {
    total: 1,
    observedAt: "2026-11-04T09:00:00.000Z",
    source: "Weather observations: NOAA National Weather Service, Aviation Weather Center (public domain) @ 37.9,-122.6",
    licence: "public domain (NOAA)",
  });
  assert.equal(cloudCoverOfDocument({ environment: {} }), null, "no cover: no clouds, not a clear claim");
});

test("a cover a document states as synthetic is not called an observation", () => {
  const cover = cloudCoverOfDocument({
    worldObservations: { cloudCoverFraction: 0.35 },
    environment: { provenance: { source: "synthetic: a third of the sky in cumulus, usual on a summer evening; not an observation of that hour" } },
  })!;
  assert.equal(cover.licence, "none");
  const p = cloudProvenance(cover);
  assert.equal(p.cover.kind, "synthetic");
  assert.match(p.cover.method!, /not an observation/);
});
