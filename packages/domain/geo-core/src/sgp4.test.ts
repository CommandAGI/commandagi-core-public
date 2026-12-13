// SGP4 against the verification case of Vallado et al. 2006 ("Revisiting Spacetrack Report #3", tcppver.out): satellite
// 00005 at 0, 360 and 720 minutes from epoch, in TEME km and km/s. The numbers come from the paper, not from this code.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ecefToGeodetic } from "./geodesy.js";
import { gmst, julianDate, parseTle, satelliteEcefAt, sgp4 } from "./sgp4.js";

const L1 = "1 00005U 58002B   00179.78495062  .00000023  00000-0  28098-4 0  4753";
const L2 = "2 00005  34.2682 348.7242 1859667 331.7664  19.3264 10.82419157413667";

const VALLADO: [number, [number, number, number], [number, number, number]][] = [
  [0, [7022.46529266, -1400.08296755, 0.03995155], [1.893841015, 6.405893759, 4.53480725]],
  [360, [-7154.03120202, -3783.17682504, -3536.19412294], [4.741887409, -4.151817765, -2.093935425]],
  [720, [-7134.59340119, 6531.68641334, 3260.27186483], [-4.113793027, -2.911922039, -2.557327851]],
];

/** A line with its checksum digit recomputed, so a test can build an element set the parser accepts. */
function withChecksum(line: string): string {
  let sum = 0;
  for (const ch of line.slice(0, 68)) sum += ch === "-" ? 1 : ch >= "0" && ch <= "9" ? Number(ch) : 0;
  return line.slice(0, 68) + String(sum % 10);
}

test("SGP4 reproduces Vallado's verification case to under a metre and a millimetre per second", () => {
  const prop = sgp4(parseTle(L1, L2));
  for (const [t, r, v] of VALLADO) {
    const got = prop.propagate(t);
    for (let k = 0; k < 3; k++) {
      assert.ok(Math.abs(got.position[k]! - r[k]!) < 1e-3, `t=${t} r[${k}] ${got.position[k]} vs ${r[k]}`);
      assert.ok(Math.abs(got.velocity[k]! - v[k]!) < 1e-6, `t=${t} v[${k}] ${got.velocity[k]} vs ${v[k]}`);
    }
  }
});

test("the epoch is the TLE's own: day 179.78495062 of 2000", () => {
  const tle = parseTle(L1, L2);
  assert.equal(new Date(tle.epochMs).toISOString().slice(0, 19), "2000-06-27T18:50:19");
  assert.ok(Math.abs(tle.epochJd - (julianDate(2000, 6, 27, 18, 50, 19.733568))) < 1e-8);
});

test("GMST at J2000.0 is 280.46 degrees", () => {
  assert.ok(Math.abs((gmst(2451545.0) * 180) / Math.PI - 280.46061837) < 1e-6);
});

test("a corrupted digit is refused by the checksum, and a GPS element set is propagated by SDP4 at its orbit's radius", () => {
  assert.throws(() => parseTle(L1.replace("78495062", "78495063"), L2), /checksum/);
  assert.throws(() => parseTle(L1, L2.replace("34.2682", "34.2683")), /checksum/);
  // A GPS satellite: 2 revolutions a day, a 718-minute period, so SDP4.
  const gps1 = withChecksum("1 24876U 97035A   26300.50000000  .00000000  00000-0  00000-0 0  9990");
  const gps2 = withChecksum("2 24876  55.5000 100.0000 0050000 100.0000 260.0000  2.00560000 10000");
  const r = sgp4(parseTle(gps1, gps2)).propagate(0).position;
  assert.ok(Math.abs(Math.hypot(...r) - 26560) < 200, `radius ${Math.hypot(...r)}`);
});

test("the satellite stands where its orbit says: inside its perigee and apogee, above the earth", () => {
  const prop = sgp4(parseTle(L1, L2));
  for (let m = 0; m <= 1440; m += 60) {
    const g = ecefToGeodetic(satelliteEcefAt(prop, prop.tle.epochMs + m * 60_000));
    // a(1 − e) and a(1 + e) for 00005, less the earth's radius, with a margin for the ellipsoid and the periodics.
    assert.ok(g.heightM > 600e3 && g.heightM < 4000e3, `t=${m} min: ${Math.round(g.heightM / 1000)} km`);
    assert.ok(Math.abs(g.latDeg) <= 34.3 + 0.5, `the inclination bounds the latitude: ${g.latDeg}`);
  }
});
