// A GPS satellite's SDP4 orbit against a published precise ephemeris. The element set is CelesTrak's current GP data for
// GPS BIIR-11 (PRN 19, catalogue 28190), retrieved 2026-11-06 17:10 UTC, epoch 2026-11-05 02:16 UTC. The ephemeris is the
// IGS rapid combination for 2026-11-05 (GPS week 2443, day 309; IGS0OPSRAP_20263090000_01D_15M_ORB.SP3, retrieved the same
// day from igs.bkg.bund.de), trimmed to this satellite: ECEF (IGS20, weighted mean pole), km, every 15 minutes, in GPS time.
//
// The two are put in one frame the way the product's weaknesses allow:
//  - SP3 times are GPS time, which is 18 s ahead of UTC (no leap second since 2017-01-01); the TLE epoch and SGP4's clock
//    are UTC. Skipping this shift is a 70 km error at GPS speed.
//  - SGP4 gives TEME; `temeToEcef` turns it by GMST, taking UTC as UT1 (UT1-UTC is under 0.9 s: up to 1.7 km at GPS height)
//    and ignoring polar motion (under 20 m). The SP3's "mean pole" frame is the same ground frame.
// A mean element set is fitted to a day or two of tracking: it is expected to be within a few km of the precise orbit near
// its epoch and to drift along-track after.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseTle, satelliteEcefAt, sgp4 } from "./sgp4.js";

const here = new URL("./fixtures/", import.meta.url);
const TLE_LINES = readFileSync(new URL("celestrak-gps-prn19-gp-retrieved-2026-11-06T1710Z.tle", here), "utf8")
  .split("\n")
  .filter((l) => l.startsWith("1 ") || l.startsWith("2 "));
const SP3 = readFileSync(new URL("igs-rapid-2026-doy309-G19-retrieved-2026-11-06.sp3", here), "utf8");

const GPS_MINUS_UTC_S = 18;

interface Sp3Point { readonly utcMs: number; readonly ecefM: [number, number, number] }

/** The G19 positions of the trimmed SP3-c file, in metres, with their instants in UTC. */
function sp3Points(): Sp3Point[] {
  const points: Sp3Point[] = [];
  let utcMs = NaN;
  for (const line of SP3.split("\n")) {
    if (line.startsWith("* ")) {
      const [y, mo, d, h, mi, s] = line.slice(1).trim().split(/\s+/).map(Number);
      utcMs = Date.UTC(y!, mo! - 1, d!, h, mi, 0) + s! * 1000 - GPS_MINUS_UTC_S * 1000;
    } else if (line.startsWith("PG19")) {
      const [x, y, z] = line.slice(4, 46).trim().split(/\s+/).map((v) => Number(v) * 1000);
      points.push({ utcMs, ecefM: [x!, y!, z!] });
    }
  }
  return points;
}

/** Distance in metres between where the element set puts the satellite and the precise orbit, for each SP3 epoch. */
function errorsM(lunarSolar: boolean): { hoursFromEpoch: number; km: number }[] {
  const tle = parseTle(TLE_LINES[0]!, TLE_LINES[1]!, "GPS BIIR-11");
  const prop = sgp4(tle, { lunarSolar });
  return sp3Points().map((p) => {
    const e = satelliteEcefAt(prop, p.utcMs);
    return { hoursFromEpoch: (p.utcMs - tle.epochMs) / 3.6e6, km: Math.hypot(e[0] - p.ecefM[0], e[1] - p.ecefM[1], e[2] - p.ecefM[2]) / 1000 };
  });
}

// Measured 2026-11-06 over the 96 epochs of the day (2.3 h before the element set's epoch to 21.7 h after it): worst 1.14 km, at 18 h;
// 0.2 km near the epoch. Without the lunar-solar terms: 21.2 km. The 2 km bound sits above the 1.7 km that UT1-UTC alone may add.
const TOLERANCE_KM = 2;

test("GPS PRN 19: SDP4 from CelesTrak's element set stays within 2 km of the IGS rapid orbit for the day around its epoch (1.14 km measured)", () => {
  const e = errorsM(true);
  assert.equal(e.length, 96);
  const worst = Math.max(...e.map((x) => x.km));
  if (process.env.VERBOSE) console.log(`GPS PRN 19 vs IGS rapid: worst ${worst.toFixed(3)} km; ${e.filter((x) => x.hoursFromEpoch >= 0).map((x) => `${x.hoursFromEpoch.toFixed(1)}h ${x.km.toFixed(2)}`).join(", ")}`);
  assert.ok(worst < TOLERANCE_KM, `worst ${worst} km`);
});

test("control: with the lunar-solar terms left out the same comparison is outside the tolerance", () => {
  const e = errorsM(false);
  const worst = Math.max(...e.map((x) => x.km));
  if (process.env.VERBOSE) console.log(`GPS PRN 19 without lunar-solar terms: worst ${worst.toFixed(3)} km`);
  assert.ok(worst > TOLERANCE_KM, `worst ${worst} km`);
});

test("control: a clock that forgets the 18 leap seconds of GPS time is outside the tolerance", () => {
  const tle = parseTle(TLE_LINES[0]!, TLE_LINES[1]!);
  const prop = sgp4(tle);
  const worst = Math.max(
    ...sp3Points().map((p) => {
      const e = satelliteEcefAt(prop, p.utcMs + GPS_MINUS_UTC_S * 1000);
      return Math.hypot(e[0] - p.ecefM[0], e[1] - p.ecefM[1], e[2] - p.ecefM[2]) / 1000;
    }),
  );
  assert.ok(worst > TOLERANCE_KM, `worst ${worst} km`);
});
