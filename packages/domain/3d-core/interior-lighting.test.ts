import { test } from "node:test";
import assert from "node:assert/strict";
import {
  candelaAt,
  cctToLinearRgb,
  interiorExposure,
  lightingProblem,
  openingLight,
  parseIes,
  resolveLighting,
  sampleDistribution,
  type Luminaire,
} from "./interior-lighting";

// A type C file as LM-63-2002 lays it out: one lamp of 1000 lm, 5 vertical angles, one horizontal plane.
const IES = `IESNA:LM-63-2002
[TEST] a cosine high bay
[MANUFAC] none
TILT=NONE
1 1000 1 5 1 1 2 0.3 0.3 0.05
1 1 150
0 22.5 45 67.5 90
0
318.3 294.1 225.1 121.8 0
`;

test("a distribution's sphere integral is one lumen per lumen, whatever its shape", () => {
  for (const d of [
    { kind: "lambertian" as const },
    { kind: "cosine" as const, exponent: 2, cutoffDeg: 75 },
    { kind: "table" as const, verticalDeg: [0, 30, 60, 90], candelaPerKlm: [400, 380, 200, 0] },
    { kind: "ies" as const, text: IES },
  ]) {
    const s = sampleDistribution(d, 721);
    let flux = 0;
    for (let k = 0; k < 720; k++) {
      const t0 = (Math.PI * k) / 720, t1 = (Math.PI * (k + 1)) / 720;
      flux += 0.5 * (s.cdPerLm[k]! * Math.sin(t0) + s.cdPerLm[k + 1]! * Math.sin(t1)) * (t1 - t0);
    }
    assert.ok(Math.abs(2 * Math.PI * flux - 1) < 2e-3, `${d.kind}: ${2 * Math.PI * flux}`);
  }
  // A Lambertian emitter's peak is Φ/π.
  const lam = sampleDistribution({ kind: "lambertian" });
  assert.ok(Math.abs(candelaAt({ lumens: 1000 }, lam, 0) - 1000 / Math.PI) < 0.5);
});

test("an IES file is read as LM-63 lays it out, and a wrong one is refused by what is wrong", () => {
  const p = parseIes(IES);
  assert.deepEqual(p.verticalDeg, [0, 22.5, 45, 67.5, 90]);
  assert.equal(p.meanCandela[0], 318.3);
  assert.deepEqual(p.opening, [0.3, 0.3, 0.05]);
  assert.throws(() => parseIes(IES.replace("TILT=NONE", "TILT=INCLUDE")), /TILT=INCLUDE/);
  assert.throws(() => parseIes(IES.replace("1 1 2 0.3", "1 2 2 0.3")), /type 2/);
  assert.throws(() => parseIes(IES.replace("318.3 294.1", "318.3")), /ends early/);
});

test("a luminaire's intensity is its flux times its distribution: a Lambertian 20 000 lm one is 6 366 cd below, cosθ off", () => {
  const lum: Luminaire = { id: "hb", at: [0, 0, 10000], lumens: 20000, cctK: 5000, distribution: { kind: "lambertian" } };
  const s = sampleDistribution(lum.distribution);
  assert.ok(Math.abs(candelaAt(lum, s, 0) - 20000 / Math.PI) < 1, `${candelaAt(lum, s, 0)}`);
  assert.ok(Math.abs(candelaAt(lum, s, Math.PI / 4) - (20000 / Math.PI) * Math.SQRT1_2) < 2);
  assert.equal(candelaAt(lum, s, Math.PI * 0.75), 0);
});

test("a colour temperature is a blackbody's colour at luminance 1: warm is red, cool is blue", () => {
  const warm = cctToLinearRgb(2700), cool = cctToLinearRgb(6500);
  assert.ok(warm[0] > warm[2] * 2, `2700 K ${warm}`);
  assert.ok(Math.abs(cool[0] - cool[2]) < 0.15, `6500 K ${cool}`);
  for (const c of [warm, cool]) assert.ok(Math.abs(0.2126729 * c[0] + 0.7151522 * c[1] + 0.072175 * c[2] - 1) < 0.02);
});

test("the exposure is the camera's EV100 or an incident meter's reading", () => {
  // EV 7 at ISO 100: f/1 at 1/128 s.
  assert.ok(Math.abs(interiorExposure({ exposure: { ev100: 7 } }, 500) - (0.018 * 0.65 * 100) / 128) < 1e-9);
  // A meter on 500 lx: an 18 % grey card it lights (L = E·ρ/π) is drawn near mid grey.
  const s = interiorExposure({}, 500), card = s * ((500 * 0.18) / Math.PI);
  assert.ok(Math.abs(s - (0.018 * 0.65 * 250) / 500) < 1e-12);
  assert.ok(card > 0.12 && card < 0.24, `${card}`);
  assert.ok(s > 0 && interiorExposure({ exposure: { meterLux: 1000 } }, 500) < s);
});

test("a placed document's luminaires light the document that places it, where the placement puts them", () => {
  // Placed at x = 6 m, turned 90° about z.
  const m = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 6000, 0, 0, 1];
  const r = resolveLighting([
    { lighting: { luminaires: [{ id: "led", at: [100, 0, -50], aim: [1, 0, 0], lumens: 1, cctK: 4000, distribution: { kind: "lambertian" }, lens: ["lens"] }], floor: { z: 0 } }, matrix: m, prefix: "bay1/lamp/" },
    { lighting: { floor: { z: 5 } }, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], prefix: "" },
  ]);
  assert.equal(r.luminaires[0]!.id, "bay1/lamp/led");
  assert.deepEqual(r.luminaires[0]!.at.map((v) => Math.round(v)), [6000, 100, -50]);
  assert.deepEqual(r.luminaires[0]!.aim.map((v) => Math.round(v)), [0, 1, 0]);
  assert.deepEqual(r.luminaires[0]!.lens, ["bay1/lamp/lens"]);
  assert.equal(r.lighting.floor?.z, 0);
});

// 2026-11-24: the wet lab placed at (250, 130) under a bench design lit and reflected its box as written, 250 mm west of
// its walls: the east wall and the ceiling drew black. Its box, probes, floor and worn lanes are where the placement puts them.
test("a placed room's box, probes, floor and worn lanes are where the placement puts them", () => {
  // Placed at (250, 130, 20), turned 90° about z.
  const m = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 250, 130, 20, 1];
  const room = { bounds: { min: [-3300, -4200, 0], max: [3300, 4200, 2700] }, probes: [[0, -2000, 1500]], floor: { z: 0, reflect: true }, wear: { dust: 0.1, traffic: [[2200, -3900, 0, -1200, 1200]] } };
  const { lighting } = resolveLighting([{ lighting: room, matrix: m, prefix: "room/" }]);
  assert.deepEqual(lighting.bounds, { min: [250 - 4200, 130 - 3300, 20], max: [250 + 4200, 130 + 3300, 2720] });
  assert.deepEqual(lighting.probes, [[2250, 130, 1520]]);
  assert.deepEqual(lighting.floor, { z: 20, reflect: true });
  assert.deepEqual(lighting.wear, { dust: 0.1, traffic: [[4150, 2330, 1450, 130, 1200]] });
});

test("a lighting slot that cannot be drawn says which field is wrong", () => {
  assert.equal(lightingProblem({ luminaires: [{ id: "a", at: [0, 0, 0], lumens: 1, cctK: 4000, distribution: { kind: "lambertian" } }] }), null);
  assert.match(lightingProblem({ luminaires: [{ id: "a", at: [0, 0, 0], lumens: 1, cctK: 400, distribution: { kind: "lambertian" } }] })!, /cctK/);
  assert.match(lightingProblem({ luminaires: [{ id: "a", at: [0, 0, 0], lumens: 1, cctK: 4000, distribution: { kind: "table", verticalDeg: [0, 0], candelaPerKlm: [1, 1] } }] })!, /must rise/);
  assert.match(lightingProblem({ openings: [{ id: "s", at: [0, 0, 0], size: [1, 1], inward: [0, 0, -1], transmission: 2 }] })!, /transmission/);
  assert.match(lightingProblem({ wear: { dust: 1.5 } })!, /wear.dust/);
  assert.match(lightingProblem({ wear: { traffic: [[0, 0, 1000, 0]] } })!, /wear.traffic/);
  assert.equal(lightingProblem({ wear: { dust: 0.5, traffic: [[0, 0, 1000, 0, 1800]] } }), null);
});

test("a wall's window sends the sky's light down and the ground's up; a roof light sends the whole sky down", () => {
  const day = { sunAzimuthDeg: 180, sunElevationDeg: 30, sunLux: 20000, skyLux: 10000 };
  const lum = (c: number[]) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
  const wall = openingLight({ inward: [0, -1, 0], size: [2000, 1000], transmission: 0.5 }, day);
  // Down: half a Lambertian emitter of T·skyLux·A carries T·(skyLux / 2)·A, the vertical illuminance of half the sky.
  assert.ok(Math.abs(lum(wall.down) / (0.5 * 10000 * 2) - 1) < 1e-3, `down ${lum(wall.down)}`);
  // Up: the ground's reflectance (0.2 by default) of the sky and the sun on a horizontal plane, warmer than the sky.
  assert.ok(Math.abs(lum(wall.up) / (0.5 * 0.2 * (10000 + 20000 * 0.5) * 2) - 1) < 1e-3, `up ${lum(wall.up)}`);
  assert.ok(wall.up[2]! / wall.up[0]! < wall.down[2]! / wall.down[0]!, "the ground's light is less blue than the sky's");
  // The 1970s office's ceiling drew violet: what reached it from a window was the sky's own blue at half its luminance.
  assert.ok(lum(wall.up) < 0.5 * lum(wall.down), "less goes up onto a ceiling than comes down onto the floor");
  const roof = openingLight({ inward: [0, 0, -1], size: [2000, 1000], transmission: 0.5 }, day);
  assert.ok(Math.abs(lum(roof.down) / (0.5 * 10000 * 2) - 1) < 1e-3 && lum(roof.up) === 0, JSON.stringify(roof));
  const snow = openingLight({ inward: [0, -1, 0], size: [2000, 1000], transmission: 0.5 }, { ...day, groundReflectance: 0.8 });
  assert.ok(lum(snow.up) > 3.9 * lum(wall.up), "snow outside sends four times as much up");
  assert.match(String(lightingProblem({ daylight: { ...day, groundReflectance: 1.2 } })), /groundReflectance must be 0 to 1/);
});
