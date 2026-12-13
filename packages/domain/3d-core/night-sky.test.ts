// The night sky against published worked examples (Meeus, Astronomical Algorithms, 2nd ed.), and the glow's invariants.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  GARSTANG, cityGlowAlong, equatorialJ2000ToEnuMatrix, equatorialToEnu, garstangIntensity, glowAir, moonGeocentric,
  moonIlluminanceLux, moonPosition, parseBsc5Tdat, planetEquatorial, precess, starIlluminanceLux, upwardIlluminance,
} from "./night-sky";
import { buildAtmosphere } from "./atmosphere";
import { julianDay, solarPosition } from "./solar";
import { cloudLayers, drawClouds } from "./clouds";

const close = (a: number, b: number, tol: number, what: string) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b} (±${tol})`);

test("the moon of Meeus's example 47.a (1992-04-12 0h TD): λ 133.167265° apparent, β −3.229126°, Δ 368409.7 km", () => {
  // The example's instant is TD; julianDay reads UT, so step back ΔT (the series adds it).
  const m = moonGeocentric(julianDay(new Date(Date.parse("1992-04-12T00:00:00Z") - 69_000)));
  close(m.lonDeg, 133.167265, 0.01, "apparent longitude");
  close(m.latDeg, -3.229126, 0.01, "latitude");
  // The distance terms under 2 km each are left out: 19 km here, 0.005 %, which moves the parallax by 0.0002°.
  close(m.distanceKm, 368409.7, 30, "distance");
});

/**
 * JPL Horizons (an ephemeris, not our code): the Moon's (301) topocentric airless apparent azimuth and elevation, its
 * illuminated fraction and its phase angle, fetched 2026-11-07 (`SITE_COORD` geodetic, height 0;
 * `QUANTITIES='4,10,20,24'`, `APPARENT=AIRLESS`): both hemispheres, new to full, under and over the horizon.
 * [lon, lat, UTC, azimuth, elevation, illuminated %, phase angle °]
 */
const HORIZONS_MOON: readonly [number, number, string, number, number, number, number][] = [
  [-0.13, 51.5, "2026-11-17T16:00Z", 145.63897, 19.337583, 51.86039, 87.8675],
  [114.17, 22.3, "2026-11-17T11:00Z", 194.212897, 52.840827, 49.54749, 90.5186],
  [-122.49, 37.82, "2026-11-08T14:30Z", 116.013315, 1.366678, 0.57565, 171.2928],
  [-122.49, 37.82, "2026-11-28T13:00Z", 225.867391, 68.387812, 79.076, 54.4459],
  [-122.49, 37.82, "2026-11-07T06:00Z", 350.978558, -64.375282, 4.32634, 155.9846],
  [-122.49, 37.82, "2026-11-07T12:00Z", 96.65421, -14.329759, 3.12772, 159.6217],
  [114.17, 22.3, "2026-11-07T14:00Z", 307.227346, -76.762437, 3.12837, 159.6195],
  [114.17, 22.3, "2026-11-07T20:00Z", 99.328678, -18.997584, 2.07557, 163.428],
  [151.21, -33.87, "2026-11-24T12:00Z", 22.986102, 26.331899, 99.74041, 5.8398],
  [-0.13, 51.5, "2026-11-17T06:00Z", 2.458983, -53.376655, 47.64521, 92.6998],
  [-122.49, 37.82, "2026-11-24T08:00Z", 203.748314, 75.47911, 99.69528, 6.325],
];

test("the moon's place in the sky and its phase match JPL Horizons", () => {
  const r = Math.PI / 180;
  for (const [lon, lat, at, az, el, lit, phase] of HORIZONS_MOON) {
    const eye = { latDeg: lat, lonDeg: lon, elevationM: 0 };
    const m = moonPosition(eye, new Date(at), solarPosition(eye, new Date(at)).directionEnu);
    const c = Math.sin(el * r) * Math.sin(m.trueElevationDeg * r) + Math.cos(el * r) * Math.cos(m.trueElevationDeg * r) * Math.cos((az - m.azimuthDeg) * r);
    const sep = Math.acos(Math.min(1, c)) / r;
    // The brief asks 0.5°; measured 2026-11-07 the worst is 0.011°, so 0.05° fails a wrong digit in the tables.
    assert.ok(sep < 0.05, `${at} at ${lat}, ${lon}: ${sep.toFixed(4)}° from Horizons (az ${m.azimuthDeg} vs ${az}, el ${m.trueElevationDeg} vs ${el})`);
    close(m.illuminatedFraction * 100, lit, 0.5, `${at} lit %`);
    close(m.phaseAngleDeg, phase, 0.3, `${at} phase angle`);
  }
});

test("the moon's lit fraction of Meeus's example 48.a (0.6786) from the eye's own sun", () => {
  const at = new Date("1992-04-12T00:00:00Z");
  const eye = { latDeg: 0, lonDeg: 0, elevationM: 0 };
  const m = moonPosition(eye, at, solarPosition(eye, at).directionEnu);
  // Meeus's fraction is geocentric; this is the eye's on the equator, where the parallax moves it by about 0.007.
  close(m.illuminatedFraction, 0.6786, 0.012, "lit fraction");
});

test("a full moon at its mean distance lights a surface facing it to about 0.3 lx; a half moon to a tenth of that", () => {
  close(moonIlluminanceLux(0), 0.31, 0.02, "full");
  const half = moonIlluminanceLux(90) / moonIlluminanceLux(0);
  assert.ok(half > 0.06 && half < 0.12, `half/full ${half}`);
});

test("Venus of Meeus's example 33.a (1992-12-20 0h TD: RA 316.17°, Dec −18.89°) within 0.1°", () => {
  const q = planetEquatorial("venus", julianDay(new Date("1992-12-20T00:00:00Z")));
  close(q.raDeg, 316.1727, 0.1, "RA");
  close(q.decDeg, -18.8880, 0.1, "Dec");
});

test("HEASARC's bright star table: Sirius's row parses, and V = −1.46 gives about 10 µlx", () => {
  const text = "line[1] = name ra dec vmag bv_color\n<DATA>\nHR 2491|101.28708|-16.71611|-1.46|0.0|\nbad|x|y|z|w|\n<END>\n";
  const [s] = parseBsc5Tdat(text);
  assert.deepEqual(s, { raDeg: 101.28708, decDeg: -16.71611, v: -1.46, bv: 0 });
  close(starIlluminanceLux(-1.46), 9.75e-6, 0.2e-6, "Sirius");
});

test("Garstang's emission function sends G(1 − F) + F of each lumen up", () => {
  let sum = 0;
  const n = 2000;
  for (let i = 0; i < n; i++) {
    const psi = ((i + 0.5) / n) * (Math.PI / 2);
    sum += garstangIntensity(psi) * 2 * Math.PI * Math.sin(psi) * (Math.PI / 2 / n);
  }
  close(sum, GARSTANG.G * (1 - GARSTANG.F) + GARSTANG.F, 0.01, "upward share");
});

test("a city's glow: toward it brighter than away, in proportion to its lumens, none without it; it lights a cloud's base", () => {
  const air = glowAir(buildAtmosphere());
  const city = [{ x: 20_000, y: 0, z: 0, lumens: 1e9, colour: [1, 1, 1] }];
  const L = (src: typeof city, dir: number[]) => cityGlowAlong(air, 600, dir, src, [120_000], 40)[0]![1]!;
  const toward = L(city, [0.999, 0, 0.0436]), away = L(city, [-0.999, 0, 0.0436]);
  assert.ok(toward > 3 * away && away > 0, `toward ${toward}, away ${away}`);
  close(L([{ ...city[0]!, lumens: 2e9 }], [0.999, 0, 0.0436]) / toward, 2, 1e-9, "linear in lumens");
  assert.equal(L([], [0.999, 0, 0.0436]), 0);
  // A city of a billion lumens 20 km off brightens the low sky toward it far past a dark site's zenith (2e-4 cd/m²).
  assert.ok(toward > 2e-4 && toward < 1, `toward ${toward} cd/m²`);
  const layer = cloudLayers({ total: 1, low: 1, source: "test" })[0]!;
  const E = upwardIlluminance(air, city, 20_000, 0, layer.heightM)[1]!;
  const W = 64, H = 32, dark = new Float32Array(W * H * 3), lit = new Float32Array(W * H * 3);
  const light = { beam: [0, 0, 0], sky: [0, 0, 0] };
  drawClouds(dark, W, H, [layer], 600, [0, 0, -1], light);
  drawClouds(lit, W, H, [layer], 600, [0, 0, -1], { ...light, under: () => [E, E, E] });
  assert.ok(lit.reduce((s, x) => s + x, 0) > dark.reduce((s, x) => s + x, 0), "a base lit from below is brighter");
});

// ── the stars ──────────────────────────────────────────────────────────────────────────────────────────────────

test("the shipped Bright Star Catalogue: its stars to V 6.5, Sirius and Polaris at their J2000 places", async () => {
  const { brightStars } = await import("./bright-stars");
  const stars = brightStars();
  assert.equal(stars.length, 8404, "the catalogue written 2026-11-07 holds 8,404 stars to V 6.5");
  assert.ok(stars.length > 8000 && stars.every((s) => s.v <= 6.5), `${stars.length} stars`);
  // HEASARC's bsc5p rows: Sirius HR 2491 (101.28716°, −16.71612°, V −1.46), Polaris HR 424 (37.95292°, +89.26417°, V 2.02).
  const sirius = stars.find((s) => s.hr === 2491)!, polaris = stars.find((s) => s.hr === 424)!;
  close(sirius.raDeg, 101.28716, 0.001, "Sirius RA");
  close(sirius.decDeg, -16.71612, 0.001, "Sirius Dec");
  close(sirius.v, -1.46, 0.006, "Sirius V");
  close(polaris.raDeg, 37.95292, 0.001, "Polaris RA");
  close(polaris.decDeg, 89.26417, 0.001, "Polaris Dec");
  close(polaris.v, 2.02, 0.006, "Polaris V");
});

test("the precession of Meeus's example 21.b: θ Persei carried to 2028 Nov 13.19 TD (α 2h46m11.331s, δ +49°20′54.54″)", () => {
  // The example's place includes its proper motion (+0.03425 s and −0.0895″ a year), which the catalogue does not
  // carry: it is added here, so the test measures the precession alone.
  const jd = 2462088.69, years = (jd - 2451545.0) / 365.25;
  const [ra, dec] = precess((2 + 44 / 60 + (11.986 + 0.03425 * years) / 3600) * 15, 49 + 13 / 60 + (42.48 - 0.0895 * years) / 3600, jd);
  const raE = (2 + 46 / 60 + 11.331 / 3600) * 15, decE = 49 + 20 / 60 + 54.54 / 3600;
  close((ra - raE) * Math.cos((decE * Math.PI) / 180), 0, 0.0005, "RA on the sky (°)");
  close(dec, decE, 0.0005, "Dec (°)");
});

test("equatorial to horizontal by Meeus's example 13.b: Venus from the USNO, 1987-04-10 19:21 UT", () => {
  const ra = (23 + 9 / 60 + 16.641 / 3600) * 15, dec = -(6 + 43 / 60 + 11.61 / 3600);
  const lat = 38 + 55 / 60 + 17 / 3600, lon = -(77 + 3 / 60 + 56 / 3600);
  const e = equatorialToEnu(ra, dec, lat, lon, julianDay(new Date("1987-04-10T19:21:00Z")));
  const alt = (Math.asin(e[2]) * 180) / Math.PI, az = ((Math.atan2(e[0], e[1]) * 180) / Math.PI + 360) % 360;
  // Meeus: A = 68.0337° west of south (248.0337° east of north), h = 15.1249°. His sidereal time is apparent, ours
  // mean: the equation of the equinoxes is under 0.0003° here.
  close(az, 248.0337, 0.01, "azimuth");
  close(alt, 15.1249, 0.01, "altitude");
});

test("the GPU's J2000-to-ENU matrix turns the catalogue's stars where starsAt puts them", async () => {
  const { brightStars } = await import("./bright-stars");
  const stars = brightStars().filter((s) => s.v < 1.5);
  const eyes = [
    [{ latDeg: 37.82, lonDeg: -122.49, elevationM: 0 }, "2026-11-07T10:00Z"],
    [{ latDeg: 22.3, lonDeg: 114.17, elevationM: 0 }, "2026-11-07T14:00Z"],
  ] as const;
  const r = Math.PI / 180;
  for (const [eye, at] of eyes) {
    const M = equatorialJ2000ToEnuMatrix(eye, new Date(at)), jd = julianDay(new Date(at));
    for (const s of stars) {
      const v = [Math.cos(s.decDeg * r) * Math.cos(s.raDeg * r), Math.cos(s.decDeg * r) * Math.sin(s.raDeg * r), Math.sin(s.decDeg * r)];
      const m = [0, 1, 2].map((i) => M[i * 3]! * v[0]! + M[i * 3 + 1]! * v[1]! + M[i * 3 + 2]! * v[2]!);
      const [pra, pdec] = precess(s.raDeg, s.decDeg, jd);
      const want = equatorialToEnu(pra, pdec, eye.latDeg, eye.lonDeg, jd);
      const sep = Math.acos(Math.min(1, m[0]! * want[0] + m[1]! * want[1] + m[2]! * want[2])) / r;
      assert.ok(sep < 0.001, `HR ${s.hr} at ${at}: ${sep}°`);
    }
  }
});
