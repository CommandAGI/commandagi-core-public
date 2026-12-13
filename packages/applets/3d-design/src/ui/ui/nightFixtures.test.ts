// The night's fixtures (./nightFixtures) and the night's curve (./groundMeter): what an unlit surface may show.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BRIDGE_MODELS } from "@commandagi/geo-core/bridge-models";
import { floodIlluminanceLux } from "@commandagi/geo-core/suspension-bridge";
import { ROAD_LAMPS } from "@commandagi/geo-core/night-lights";
import { lampPool } from "./nightFixtures";
import { NIGHT_TONE_FULL, acesFilmicGrey, lightsScale, nightToneGrey, nightToneShare, pictureToneGrey } from "./groundMeter";

test("a lamp's pool holds its flux, is brightest under it, and a road's is a street's light", () => {
  const { heightM, fluxLm } = ROAD_LAMPS.primary!;
  // The pool over the whole plane is the flux sent down.
  let sum = 0;
  for (let r = 0.05; r < 4000; r += 0.1) sum += lampPool(fluxLm, heightM, r) * 2 * Math.PI * r * 0.1;
  assert.ok(Math.abs(sum / fluxLm - 1) < 0.01, `the pool's light is the lamp's flux (${(sum / fluxLm).toFixed(3)})`);
  const under = lampPool(fluxLm, heightM, 0);
  assert.ok(under > 15 && under < 60, `under a primary road's lamp: ${under.toFixed(1)} lx (a lit road is 10 to 50)`);
  assert.ok(lampPool(fluxLm, heightM, 2 * heightM) < under / 20, "two heights out the pool is a twentieth");
});

test("the Golden Gate's floodlights light its towers, thin toward the top, and light no pylon", () => {
  const gg = BRIDGE_MODELS.find((b) => b.id === "golden-gate")!;
  const floods = gg.floods();
  assert.equal(floods.length, 24, "twelve a tower");
  const members = gg.members();
  const deck = Math.max(...members.filter((m) => m.kind === "chord").map((m) => m.a[2]));
  // A tower's leg stands at station 0, half the cables' spacing to the left; the light on it from every fixture.
  const half = Math.abs(floods[0]!.toward[1]);
  const on = (p: [number, number, number]) => floods.reduce((s, f) => s + floodIlluminanceLux(f, p), 0);
  const low = on([0, half, deck + 20]), mid = on([0, half, deck + 70]), top = on([0, half, deck + 145]);
  assert.ok(low > 50 && low < 1000, `20 m over the roadway: ${low.toFixed(0)} lx`);
  assert.ok(mid < low && top < mid && top > 1, `it thins toward the top: ${low.toFixed(0)}, ${mid.toFixed(0)}, ${top.toFixed(1)} lx`);
  // The pylons stand past the side spans' ends, at the roadway's level; Fort Point under the south approach.
  for (const s of [-343, 1280 + 343]) {
    const pylon = on([s, half, deck + 10]);
    assert.ok(pylon < 0.05, `a pylon ${s} m along has no floodlight: ${pylon.toFixed(4)} lx`);
  }
  // No model lights anything by a rule of its own: a floodlight is a fixture with a place, an aim and a beam.
  for (const b of BRIDGE_MODELS) for (const f of b.floods()) assert.ok(f.cd > 0 && f.beamRad > 0 && f.at.every(Number.isFinite) && f.toward.every(Number.isFinite), `${b.id}: a fixture`);
});

test("the night's curve keeps the order of brightness, draws a glow the day's curve crushed, and leaves the unlit dark", () => {
  // The exposure that holds a lit window two stops over the highlight (the city's exposure at night).
  const scale = lightsScale(100 / 4);
  assert.ok(scale >= NIGHT_TONE_FULL && nightToneShare(scale) === 1, "at a night's exposure the curve is the night's");
  assert.equal(nightToneShare(lightsScale(20_000)), 0, "by day it is ACES Filmic");
  const srgb = (v: number) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));
  // The city's glow near the horizon (0.1 cd/m²), a street between lamps (0.3), a lit window (100), moonlit ground (0.002).
  const glowDay = srgb(acesFilmicGrey(0.1 * scale)), glow = srgb(pictureToneGrey(0.1 * scale, scale));
  assert.ok(glowDay < 14, `ACES drew the glow black: sRGB ${glowDay}`);
  assert.ok(glow >= 22 && glow <= 60, `the night's curve draws it: sRGB ${glow}`);
  const moonlit = srgb(pictureToneGrey(0.002 * scale, scale));
  assert.ok(moonlit <= 4, `unlit ground under a quarter moon stays black beside lit windows: sRGB ${moonlit}`);
  assert.ok(srgb(pictureToneGrey(100 * scale, scale)) >= 240, "a lit window is near white");
  let last = -1;
  for (let v = 0; v < 12; v += 0.01) {
    const y = nightToneGrey(v);
    assert.ok(y >= last && y <= 1, "monotone, within the picture's range");
    last = y;
  }
});
