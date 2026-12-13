import assert from "node:assert/strict";
import { test } from "node:test";
import { incidentMeterScale } from "@commandagi/3d-core/exposure";
import { COMPENSATION_EV, HIGHLIGHT_SRGB, MAX_DOWN_EV, acesFilmicGrey, acesFilmicGreyInverse, lightsScale, meterGround } from "./groundMeter";

const srgb = (lin: number) => Math.round(255 * (lin <= 0.0031308 ? 12.92 * lin : 1.055 * lin ** (1 / 2.4) - 0.055));
/** Ground of these albedos (Lambertian) under `lux` on level ground: its luminance, cd/m². */
const ground = (lux: number, albedos: number[]) => albedos.map((a) => (a * lux) / Math.PI);
const light = (lux: number) => incidentMeterScale(lux) * 2 ** COMPENSATION_EV;
const top = (lum: number[]) => [...lum].sort((a, b) => a - b)[Math.floor(0.98 * lum.length)]!;

test("pale roofs at noon are not blown out: the brightest ground stays at or under sRGB 240", () => {
  // The Golden Gate at 19:10 UTC on 2025-06-11 (sun 70.5°, 116,917 lx on level ground, the ship ride's report): a town
  // of albedo 0.08 to 0.2 with 2 % of it white roofs and a sunlit wall facing the sun (an apparent albedo of 1.2).
  const lux = 116_917;
  const lum = ground(lux, [...Array(980).fill(0).map((_, i) => 0.08 + (0.12 * i) / 980), ...Array(20).fill(1.2)]);
  assert.ok(srgb(acesFilmicGrey(light(lux) * top(lum))) > HIGHLIGHT_SRGB);
  const r = meterGround(lum, lum.length, light(lux))!;
  assert.ok(srgb(acesFilmicGrey(r.scale * top(lum))) <= HIGHLIGHT_SRGB, `at sRGB ${srgb(acesFilmicGrey(r.scale * top(lum)))}`);
  assert.ok(r.ev < 0 && r.ev >= -MAX_DOWN_EV);
});

test("a frame with nothing that clips keeps the light's exposure, and the frame never raises it", () => {
  const lux = 116_917;
  const r = meterGround(ground(lux, Array(500).fill(0.1)), 1000, light(lux))!;
  assert.equal(r.scale, light(lux));
  // A low sun (3° up, about 2,000 lx): the dim ground is exposed by the light, as at noon.
  assert.equal(meterGround(ground(2_000, Array(500).fill(0.02)), 1000, light(2_000))!.scale, light(2_000));
});

test("a view of the sky alone keeps the light's exposure", () => {
  assert.equal(meterGround([5000, 6000], 2304, light(100_000)), null);
});

test("under a low sun the bright air is exposed for, not the dim level ground", () => {
  // Hong Kong at 09:33:45 UTC on 2026-11-07, sun 1.6°, an aircraft's eye 5.6 km up (the replayed ride): the ground under
  // its haze read 791 to 3,551 cd/m² (10th to 98th percentile) while the light on level ground was about 1,000 lux.
  const lux = 1_000;
  const lum = Array.from({ length: 1000 }, (_, i) => 791 + ((3551 - 791) * i) / 999);
  const r = meterGround(lum, 1400, light(lux))!;
  assert.ok(srgb(acesFilmicGrey(r.scale * top(lum))) <= HIGHLIGHT_SRGB, `the haze at sRGB ${srgb(acesFilmicGrey(r.scale * top(lum)))}`);
  assert.ok(r.ev < -1.5, `${r.ev} EV: more than the 1.5 stops that left a cream-white frame`);
});

test("the tone curve's inverse finds the value it maps", () => {
  for (const v of [0.01, 0.18, 1, 4]) assert.ok(Math.abs(acesFilmicGreyInverse(acesFilmicGrey(v)) - v) < 1e-6 * Math.max(1, v));
});

test("at night the exposure holds a lit window at the highlight, far under the night's own light; by day it binds nothing", () => {
  // A work window of 100 cd/m² lands on sRGB 240 through the tone curve.
  const s = lightsScale(100);
  const srgb = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  assert.ok(Math.abs(srgb(acesFilmicGrey(s * 100)) * 255 - 240) < 0.5);
  // A full moon's light (0.25 lux) asks for 12 stops more than the windows allow; the sun's (100,000 lux) for far less.
  assert.ok(light(0.25) / s > 2 ** 10, `${Math.log2(light(0.25) / s)} stops`);
  assert.ok(light(100_000) < s / 50);
  assert.equal(lightsScale(0), Infinity);
});
