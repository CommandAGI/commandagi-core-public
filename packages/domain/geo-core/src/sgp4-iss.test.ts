// SGP4 against a published position of a real satellite: the ISS from CelesTrak's element set of 2026-11-05 20:28 UTC
// (fixtures/celestrak-iss-2026-11-06.tle, read 2026-11-06 16:27 UTC), propagated to the instants of NASA JSC's
// published ephemeris (fixtures/nasa-iss-oem-2026-11-06.txt: TOPO's ISS.OEM_J2K_EPH.txt, created 2026-11-06 15:13 UTC,
// EME2000, km). The ephemeris is the flight operators' own trajectory, not SGP4's: the two agree only as far as a mean
// element set can (docs/research/matrix-sources.md § the ISS check).
//
// SGP4 gives TEME (true equator, mean equinox of date). The ephemeris is EME2000 (the mean equator and equinox of
// J2000.0). Between them stand 26.85 years of precession (about 0.37°, 45 km at the ISS) and the nutation (up to 17″,
// 0.6 km): IAU 1976 precession (Lieske 1977) and the four largest IAU 1980 nutation terms (the rest are under 0.1″,
// 3 m), as Vallado ("Fundamentals of Astrodynamics", §3.7) turns TEME to J2000.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseTle, sgp4 } from "./sgp4.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

const AS = Math.PI / (180 * 3600);
const DEG = Math.PI / 180;
type V = [number, number, number];
type M = [V, V, V];
const mul = (a: M, b: M): M => a.map((r) => [0, 1, 2].map((j) => r[0] * b[0][j]! + r[1] * b[1][j]! + r[2] * b[2][j]!)) as M;
const apply = (a: M, v: V): V => a.map((r) => r[0] * v[0] + r[1] * v[1] + r[2] * v[2]) as V;
const transpose = (a: M): M => [0, 1, 2].map((i) => [a[0][i]!, a[1][i]!, a[2][i]!]) as M;
// Frame rotations (a turn of the axes by `t`), the convention of sgp4.ts `temeToEcef`.
const r1 = (t: number): M => [[1, 0, 0], [0, Math.cos(t), Math.sin(t)], [0, -Math.sin(t), Math.cos(t)]];
const r2 = (t: number): M => [[Math.cos(t), 0, -Math.sin(t)], [0, 1, 0], [Math.sin(t), 0, Math.cos(t)]];
const r3 = (t: number): M => [[Math.cos(t), Math.sin(t), 0], [-Math.sin(t), Math.cos(t), 0], [0, 0, 1]];

/** TEME → EME2000 at a unix instant (UTC; TT − UTC is 69 s, which moves precession by 2 mm at the ISS). */
function temeToJ2000(teme: V, ms: number): V {
  const T = (ms / 86_400_000 + 2440587.5 - 2451545.0) / 36525;
  const zeta = (2306.2181 * T + 0.30188 * T * T + 0.017998 * T ** 3) * AS;
  const z = (2306.2181 * T + 1.09468 * T * T + 0.018203 * T ** 3) * AS;
  const theta = (2004.3109 * T - 0.42665 * T * T - 0.041833 * T ** 3) * AS;
  const P = mul(r3(-z), mul(r2(theta), r3(-zeta))); // J2000 → mean of date
  const eps = (84381.448 - 46.815 * T) * AS;
  const om = (125.04452 - 1934.136261 * T) * DEG;
  const L = (280.4665 + 36000.7698 * T) * DEG;
  const Lm = (218.3165 + 481267.8813 * T) * DEG;
  const dpsi = (-17.2 * Math.sin(om) - 1.32 * Math.sin(2 * L) - 0.23 * Math.sin(2 * Lm) + 0.21 * Math.sin(2 * om)) * AS;
  const deps = (9.2 * Math.cos(om) + 0.57 * Math.cos(2 * L) + 0.1 * Math.cos(2 * Lm) - 0.09 * Math.cos(2 * om)) * AS;
  const N = mul(r1(-(eps + deps)), mul(r3(-dpsi), r1(eps))); // mean of date → true of date
  const E = r3(dpsi * Math.cos(eps)); // true of date → TEME: the equation of the equinoxes
  return apply(transpose(mul(E, mul(N, P))), teme);
}

function oemStates(text: string): { ms: number; r: V }[] {
  return text
    .split("\n")
    .filter((l) => /^\d{4}-\d\d-\d\dT/.test(l))
    .map((l) => {
      const [t, x, y, zz] = l.trim().split(/\s+/);
      return { ms: Date.parse(`${t}Z`), r: [Number(x), Number(y), Number(zz)] as V };
    });
}

const [name, l1, l2] = fixture("celestrak-iss-2026-11-06.tle").split("\n");
const oem = oemStates(fixture("nasa-iss-oem-2026-11-06.txt"));

test("the ISS from CelesTrak's element set stands within 4 km of NASA's published ephemeris within a day of epoch, and within 6 km at 27 h", () => {
  const tle = parseTle(l1!, l2!, name!.trim());
  assert.equal(tle.catalogNumber, "25544");
  assert.equal(new Date(tle.epochMs).toISOString(), "2026-11-05T20:28:36.809Z");
  assert.equal(oem.length, 180, "the 4-minute states of 2026-11-06 12:00 to 23:56 UTC");
  const prop = sgp4(tle);
  let worst = 0;
  for (const s of oem) {
    const r = temeToJ2000(prop.propagate((s.ms - tle.epochMs) / 60_000).position, s.ms);
    const d = Math.hypot(r[0] - s.r[0], r[1] - s.r[1], r[2] - s.r[2]);
    worst = Math.max(worst, d);
    // Measured 2026-11-06: 2.2 to 2.8 km from 15.5 to 22.5 h after epoch, 5.1 km at 26.5 h (the drag the mean
    // elements do not follow). A wrong frame turn, epoch or constant is tens of km.
    const bound = s.ms - tle.epochMs <= 24 * 3_600_000 ? 4 : 6;
    assert.ok(d < bound, `${new Date(s.ms).toISOString()}: ${d.toFixed(2)} km from NASA's state (bound ${bound} km)`);
  }
  // Without the turn between the frames the two disagree by the precession: the turn is what the bound tests.
  const s = oem[0]!;
  const raw = prop.propagate((s.ms - tle.epochMs) / 60_000).position;
  assert.ok(Math.hypot(raw[0] - s.r[0], raw[1] - s.r[1], raw[2] - s.r[2]) > 30, "TEME and EME2000 differ by tens of km");
  assert.ok(worst > 0.01, "a mean element set never matches the operators' trajectory exactly");
});
