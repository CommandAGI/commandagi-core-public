import { test } from "node:test";
import assert from "node:assert/strict";
import { simEncoding } from "../../../../../domain/world/sim.js";
import { enuToGeodetic, geodeticToEnu, type GeoReference } from "@commandagi/geo-core/geodesy";
import { flightPosesAt, frameAt, homeInRegion, sceneInFrame } from "./runFlights";

// The Matrix's georeference (api-worker data/matrix-document.ts MATRIX_ANCHOR; its frame reaches 4.56 km).
const MATRIX: GeoReference = { datum: "WGS84", origin: { latDeg: 37.9235, lonDeg: -122.5965, heightM: 0 }, frame: "ENU", heightDatum: "orthometric", extentM: 4560 };
const ANCHOR = { lat: 37.9235, lon: -122.5965, alt_m: 783.56 };
// The columns a launch records (world/sim.js simLayout), so a change to the stream's layout fails here.
const scene = { name: "flight", hz: 400, record_hz: 10, aircraft: [{ id: "iris", device: "x/definition.tsx", at: [0, 0, 0], home: ANCHOR }] };
const fields: string[] = simEncoding(scene).fields;
const row = (t: number, a: { p: number[]; q?: number[]; airspeed?: number; on_ground?: number }) => {
  const f = new Array<number>(fields.length).fill(0);
  const set = (k: string, v: number) => (f[fields.indexOf(`aircraft.iris.${k}`)] = v);
  f[0] = t;
  ["x", "y", "z"].forEach((k, i) => set(k, a.p[i]!));
  ["qx", "qy", "qz", "qw"].forEach((k, i) => set(k, (a.q ?? [0, 0, 0, 1])[i]!));
  set("airspeed", a.airspeed ?? 0);
  set("on_ground", a.on_ground ?? 0);
  return f;
};
const close = (a: readonly number[], b: readonly number[], tol: number, what: string) =>
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]!) <= tol, `${what}[${i}]: ${v} vs ${b[i]} (±${tol})`));

test("a scene point lands where geodesy puts it: out of the home's frame to the Earth, into the document's", () => {
  // A home 3 km from the Matrix's anchor, inside its frame; the aircraft 1 km north, 200 m east and 50 m up of it.
  const home = { lat: 37.95, lon: -122.585, alt_m: 400 };
  const frames = [row(0, { p: [200, 1000, 50] })];
  const { poses } = flightPosesAt(fields, frames, 0, [{ id: "iris", home }], MATRIX.origin);
  const truth = geodeticToEnu(enuToGeodetic([200, 1000, 50], { latDeg: home.lat, lonDeg: home.lon, heightM: home.alt_m }), MATRIX.origin);
  close(poses[0]!.position, truth.map((v) => v * 1000), 1, "position (mm)");
});

test("its attitude turns with the frames: the home's up is the document's up tilted by the plumb lines' angle", () => {
  const home = { lat: 37.95, lon: -122.585, alt_m: 400 };
  const h = { latDeg: home.lat, lonDeg: home.lon, heightM: home.alt_m };
  const frame = sceneInFrame(home, MATRIX.origin);
  const at = (p: [number, number, number]) => geodeticToEnu(enuToGeodetic(p, h), MATRIX.origin);
  const o = at([0, 0, 0]);
  for (const axis of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as [number, number, number][]) {
    const tip = at(axis), want = [tip[0] - o[0], tip[1] - o[1], tip[2] - o[2]];
    const R = frame.R, got = [0, 1, 2].map((i) => R[3 * i]! * axis[0] + R[3 * i + 1]! * axis[1] + R[3 * i + 2]! * axis[2]);
    close(got, want, 1e-6, `axis ${axis}`);
  }
  // The tilt is real but small: about 0.47 mrad 3 km out.
  assert.ok(frame.R[8]! < 1 && frame.R[8]! > 0.9999998);
  // The drawn quaternion of a level aircraft turns the body's axes as R turns the home's.
  const [x, y, z, w] = flightPosesAt(fields, [row(0, { p: [0, 0, 0] })], 0, [{ id: "iris", home }], MATRIX.origin).poses[0]!.quaternion;
  const rot = (v: number[]) => {
    const tx = 2 * (y * v[2]! - z * v[1]!), ty = 2 * (z * v[0]! - x * v[2]!), tz = 2 * (x * v[1]! - y * v[0]!);
    return [v[0]! + w * tx + y * tz - z * ty, v[1]! + w * ty + z * tx - x * tz, v[2]! + w * tz + x * ty - y * tx];
  };
  for (let j = 0; j < 3; j++) close(rot([0, 1, 2].map((i) => (i === j ? 1 : 0))), [0, 1, 2].map((i) => frame.R[3 * i + j]!), 1e-9, `q column ${j}`);
});

test("the nose's heading: a level aircraft at rest points east (90); turned a quarter left it points north", () => {
  const level = flightPosesAt(fields, [row(0, { p: [0, 0, 0] })], 0, [{ id: "iris", home: ANCHOR }], MATRIX.origin).poses[0]!;
  assert.ok(Math.abs(level.headingDeg - 90) < 1e-3 && Math.abs(level.pitchDeg) < 1e-3);
  const s = Math.SQRT1_2;
  const north = flightPosesAt(fields, [row(0, { p: [0, 0, 0], q: [0, 0, s, s] })], 0, [{ id: "iris", home: ANCHOR }], MATRIX.origin).poses[0]!;
  assert.ok(Math.min(north.headingDeg, 360 - north.headingDeg) < 1e-3, `heading ${north.headingDeg}`);
  // At the anchor the two frames are one: the home's alt_m is the height in the document.
  close(north.position, [0, 0, 783.56 * 1000], 1, "at home");
});

test("the trail is the last 30 s of the run's clock, ending where the aircraft is", () => {
  const frames = Array.from({ length: 601 }, (_, i) => row(i / 10, { p: [i, 0, 10], airspeed: 18, on_ground: 0 }));
  const { t, poses } = flightPosesAt(fields, frames, 600, [{ id: "iris", home: ANCHOR }], MATRIX.origin);
  const p = poses[0]!;
  assert.equal(t, 60);
  assert.equal(p.trail.length / 3, 301);
  close(p.trail.slice(0, 3), [300 * 1000, 0, (783.56 + 10) * 1000], 50, "the trail's oldest point (30 s ago)");
  close(p.trail.slice(-3), p.position, 0, "the trail's newest point");
  assert.equal(p.airspeed, 18);
  assert.equal(p.onGround, false);
  // A replay's playhead finds its frame by the run's clock.
  assert.equal(frameAt(frames, 12.34), 123);
  assert.equal(frameAt(frames, 99), 600);
});

test("an aircraft the frames do not carry is named, not dropped; a home is in the region its frame is valid over", () => {
  const { poses, unmapped } = flightPosesAt(fields, [row(0, { p: [0, 0, 0] })], 0, [{ id: "iris", home: ANCHOR }, { id: "ghost", home: ANCHOR }], MATRIX.origin);
  assert.deepEqual(poses.map((p) => p.id), ["iris"]);
  assert.deepEqual(unmapped, ["ghost"]);
  assert.equal(homeInRegion(ANCHOR, MATRIX).inside, true);
  // 50 km north (region 13/1306/3149 of docs/worlds-and-runs.md § the Matrix's ground): another region's.
  const far = homeInRegion({ lat: 38.37, lon: -122.5965, alt_m: 254 }, MATRIX);
  assert.equal(far.inside, false);
  assert.ok(far.distanceM > 49_000);
});
