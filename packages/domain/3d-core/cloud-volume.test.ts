/**
 * Clouds as volumes (cloud-volume.ts), held to the weather record they fill and to a cloud's form: the share of the
 * plane under cloud is the hour's cover, a cloud has a flat base at one level and a top that varies, an overcast hour
 * closes the sky and a clear one draws nothing, and the ground's light under the clouds falls as the cover rises.
 */
import test from "node:test";
import assert from "node:assert/strict";

import type { CloudCover } from "./clouds";
import { bakeColumn, bakeShape, bakeWeather, calibrate, cloudDensity, cloudScene, coveredShare, groundLightUnderClouds, meanBeamThrough, WEATHER_PERIOD_M, type CloudNoise } from "./cloud-volume";

const noise: CloudNoise = { shape: bakeShape(), weather: bakeWeather() };
const cover = (total: number): CloudCover => ({ total, source: "a test's record" });

test("the share of the plane under cloud is the record's cover", () => {
  for (const c of [0.125, 0.25, 0.5, 0.75]) {
    const v = calibrate(noise, cloudScene(cover(c)).volumes[0]!);
    const share = coveredShare(bakeColumn(noise, v, 128));
    assert.ok(Math.abs(share - c) < 0.04, `cover ${c}: ${share.toFixed(3)} of the plane is cloud`);
  }
});

test("a clear hour draws nothing, an overcast hour closes the sky", () => {
  assert.deepEqual(cloudScene(null), { volumes: [], cirrus: null });
  assert.equal(cloudScene(cover(0)).volumes.length, 0);
  const v = calibrate(noise, cloudScene(cover(1)).volumes[0]!);
  assert.ok(coveredShare(bakeColumn(noise, v, 96)) > 0.97);
});

test("a record with layers fills each layer, and the low base stands over the ground", () => {
  const s = cloudScene({ total: 0.6, low: 0.3, mid: 0.4, high: 0.5, source: "a test's record" }, 1_600);
  assert.deepEqual(s.volumes.map((v) => v.name), ["low", "mid"]);
  assert.equal(s.volumes[0]!.baseM, 2_700);
  assert.ok(s.volumes[1]!.baseM > s.volumes[0]!.baseM + s.volumes[0]!.thickM, "the mid layer is clear of the low one's tops");
  assert.ok(s.cirrus && s.cirrus.heightM > s.volumes[1]!.baseM);
});

test("a cumulus has a flat base and a top that varies", () => {
  const v = calibrate(noise, cloudScene(cover(0.4)).volumes[0]!);
  const bases: number[] = [], tops: number[] = [];
  for (let j = 0; j < 60; j++) for (let i = 0; i < 60; i++) {
    const x = (i / 60) * WEATHER_PERIOD_M, y = (j / 60) * WEATHER_PERIOD_M;
    let lo = NaN, hi = NaN, tau = 0;
    for (let k = 0; k < 60; k++) {
      const z = v.baseM + ((k + 0.5) / 60) * v.thickM, d = cloudDensity(noise, v, x, y, z);
      tau += d * (v.thickM / 60);
      if (d > 0.25 * v.sigmaPerM) { if (Number.isNaN(lo)) lo = z; hi = z; }
    }
    // The cores of clouds: a thin edge's base is ragged.
    if (tau > 4 && !Number.isNaN(lo)) { bases.push(lo - v.baseM); tops.push(hi - v.baseM); }
  }
  assert.ok(bases.length > 50, `${bases.length} cloud cores`);
  const sd = (a: number[]) => { const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length); };
  const median = (a: number[]) => [...a].sort((p, q) => p - q)[a.length >> 1]!;
  assert.ok(median(bases) < 0.2 * v.thickM, `the cores' bases are low in the layer: median ${median(bases).toFixed(0)} m of ${v.thickM.toFixed(0)}`);
  assert.ok(sd(tops) > 1.5 * sd(bases) || sd(tops) > 0.1 * v.thickM, `the tops vary more than the bases: ${sd(tops).toFixed(0)} m against ${sd(bases).toFixed(0)} m`);
});

test("the beam and the ground's light fall as the cover rises", () => {
  const beam = [100, 100, 100], sky = [20, 22, 30];
  let last = Infinity, lastE = Infinity;
  for (const c of [0.1, 0.4, 0.8, 1]) {
    const v = calibrate(noise, cloudScene(cover(c)).volumes[0]!);
    const col = [bakeColumn(noise, v, 96)];
    const through = meanBeamThrough(col, 0.7), under = groundLightUnderClouds(col, beam, sky, 0.7);
    assert.ok(through < last, `cover ${c}: ${through.toFixed(3)} of the beam`);
    assert.ok(under.E[1]! < lastE && under.E[1]! > 0);
    // In a gap the beam is whole: what arrives is never less than the gaps' share.
    assert.ok(through > 0.9 * (1 - c) - 0.02, `cover ${c}: the gaps pass the beam (${through.toFixed(3)})`);
    last = through;
    lastE = under.E[1]!;
  }
  assert.equal(meanBeamThrough([], 0.5), 1);
});
