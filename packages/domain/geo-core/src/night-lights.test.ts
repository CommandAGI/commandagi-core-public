// The night's lights from OSM answers and Black Marble pixels: which lamps each rule places, and how each is marked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { BLACK_MARBLE_FLOOR, blackMarbleLuminance, blackMarbleRadiance, calibrateOrbit, LIGHTS_ON_SUN_DEG, lightsOnShare, LIT_BY_ORBIT_MIN, orbitLumensPerM2, ROAD_LAMPS, streetLamps, windowLight } from "./night-lights.js";

// A street 400 m long due east at 37.9° N, as Overpass's `out geom` gives it.
const street = (id: number, tags: Record<string, string>, lat = 37.9) => ({
  type: "way", id, tags, geometry: [{ lat, lon: -122.5 }, { lat, lon: -122.5 + 400 / (111_320 * Math.cos((lat * Math.PI) / 180)) }],
});

test("a mapped lamp is observed; a lit=yes street gets synthetic lamps a spacing apart, none within half a spacing of the mapped one", () => {
  const answer = {
    elements: [
      { type: "node", id: 1, lat: 37.9, lon: -122.5 + 25 / (111_320 * Math.cos((37.9 * Math.PI) / 180)), tags: { highway: "street_lamp", height: "6" } },
      street(10, { highway: "residential", lit: "yes" }),
    ],
  };
  const { lamps, counts } = streetLamps(answer);
  const observed = lamps.filter((l) => l.origin === "observed");
  assert.equal(observed.length, 1);
  assert.equal(observed[0]!.heightM, 6);
  assert.equal(observed[0]!.rule, "highway=street_lamp");
  // Every 50 m from 25 m: 25, 75, …, 375 is eight places; the one at 25 m stands where the mapped lamp is.
  assert.equal(counts["synthetic lit=yes"], 7);
  assert.ok(lamps.filter((l) => l.origin === "synthetic").every((l) => l.rule === `lit=yes residential every ${ROAD_LAMPS.residential!.spacingM} m` && l.fluxLm === ROAD_LAMPS.residential!.fluxLm));
});

test("lit=no and tunnels place no lamps; an untagged street is lit only where the ground is bright from orbit", () => {
  const answer = { elements: [street(1, { highway: "primary", lit: "no" }), street(2, { highway: "primary", lit: "yes", tunnel: "yes" }), street(3, { highway: "residential" }, 37.95)] };
  assert.equal(streetLamps(answer).lamps.length, 0);
  const dark = streetLamps(answer, () => LIT_BY_ORBIT_MIN / 2);
  assert.equal(dark.lamps.length, 0);
  const bright = streetLamps(answer, () => LIT_BY_ORBIT_MIN);
  assert.equal(bright.counts["synthetic lit by orbit"], 8);
  assert.ok(bright.lamps.every((l) => l.origin === "synthetic" && l.rule.startsWith("lit by orbit")));
});

test("windows: a home's walls glow most in the evening, a garage's never; each value names its rule", () => {
  const evening = windowLight("house", 20.5), night = windowLight("apartments", 3), garage = windowLight("garage", 20);
  assert.ok(evening.luminanceCdM2 > night.luminanceCdM2 && night.luminanceCdM2 > 0);
  assert.equal(garage.luminanceCdM2, 0);
  assert.match(evening.rule, /^home windows: 0.15 of the wall × 0.5 lit at 20:00 × 40 cd\/m²$/);
  assert.ok(windowLight("office", 21).cctK > evening.cctK);
});

test("Black Marble: a VNP46A2 grey level is its radiance bin's middle less the dark floor; the calibration fits lumens to radiance where both are", () => {
  // GIBS's colour map: grey 7 is [0, 0.1), 52 is [1, 1.1), 145 is [7, 7.1), 255 is 38.2 and over (a lower bound).
  assert.equal(blackMarbleRadiance(7), 0);
  assert.equal(blackMarbleRadiance(0), 0);
  assert.ok(Math.abs(blackMarbleRadiance(52) - (1.05 - BLACK_MARBLE_FLOOR)) < 1e-9);
  assert.ok(Math.abs(blackMarbleRadiance(145) - (7.05 - BLACK_MARBLE_FLOOR)) < 1e-9);
  assert.equal(blackMarbleRadiance(255), 38.2 - BLACK_MARBLE_FLOOR);
  for (let g = 8; g <= 255; g++) assert.ok(blackMarbleRadiance(g) >= blackMarbleRadiance(g - 1), `monotone at ${g}`);
  // A lit downtown's 38 nW/cm²/sr is about a tenth of a cd/m² averaged over its 500 m pixel.
  assert.ok(blackMarbleLuminance(38) > 0.08 && blackMarbleLuminance(38) < 0.2);
  // Cells whose lights grow as the square of the radiance: γ 2 and k recovered; the dark and the unlit are left out.
  const cells = Array.from({ length: 12 }, (_, i) => { const r = 2 * (i + 1); return { upwardLm: 3 * r ** 2 * 1e6, radiance: r, areaM2: 1e6 }; });
  const cal = calibrateOrbit([...cells, { upwardLm: 0, radiance: 20, areaM2: 1e6 }, { upwardLm: 50, radiance: 0, areaM2: 1e6 }]);
  assert.equal(cal.cells, 12);
  assert.ok(Math.abs(cal.gamma - 2) < 1e-9 && Math.abs(cal.lmPerM2 - 3) < 1e-9, JSON.stringify(cal));
  assert.ok(Math.abs(orbitLumensPerM2(0.5, cal) - 0.75) < 1e-9);
  assert.equal(calibrateOrbit([{ upwardLm: 4e6, radiance: 20, areaM2: 1e6 }]).gamma, 1);
});

test("the night's lights are blended by the sun's elevation: off by day, half at the photocells' sun, all on by night", () => {
  assert.equal(lightsOnShare(10), 0);
  assert.equal(lightsOnShare(0.1), 0);
  assert.equal(lightsOnShare(LIGHTS_ON_SUN_DEG), 0.5);
  assert.equal(lightsOnShare(-4.1), 1);
  assert.equal(lightsOnShare(-30), 1);
  for (let el = 5; el > -10; el -= 0.25) assert.ok(lightsOnShare(el - 0.25) >= lightsOnShare(el), `rises as the sun sets, at ${el}°`);
});
