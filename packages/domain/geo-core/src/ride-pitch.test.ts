// A chase camera follows a climb or a descent at its pitch, smoothed and held within limits that keep the ground in view.
// The climb is real: Government Flying Service H175 B-LVE departing Hong Kong on 2026-11-07, 07:06:40 to 07:09:30 UTC,
// the positions adsb.lol's feeders heard (packages/applets/worldview/src/fixtures/adsblol-b-lve-departure-*.jsonl, made by
// scripts/workbench/matrix-adsb-record.mjs --trace). The descent is ANA811's approach in the 14:08 recording.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { geodeticToEnu } from "./geodesy.js";
import { drawTrack, motionPolicy, tracksOfObservations, type KinematicFix } from "./kinematics.js";
import {
  applyCommand, chasePose, initialCamera, MAX_CHASE_PITCH_DEG, stepCamera, type CameraState, type CameraWorld, type RideSubject,
} from "./ride-camera.js";
import { decodeIntegral } from "./stream.js";

const fixture = (name: string) => readFileSync(fileURLToPath(new URL(`../../../applets/worldview/src/fixtures/${name}`, import.meta.url)), "utf8");
const fixesOf = (name: string): KinematicFix[] => tracksOfObservations(decodeIntegral(fixture(name)).flatMap((f) => f.observations))[0]!.fixes as KinematicFix[];
const climb = fixesOf("adsblol-b-lve-departure-2026-11-07-0706-0709.jsonl");
const approach = fixesOf("adsblol-hong-kong-2026-11-07-1408-1411.jsonl");
const policy = motionPolicy("aircraft", 5_000);
const ORIGIN = { latDeg: 22.29, lonDeg: 114.17, heightM: 0 };
const at = (hms: string, day = "2026-11-07") => Date.parse(`${day}T${hms}Z`);
const DEG = 180 / Math.PI;

/** The track as a camera subject at an instant: where the viewer's track layer puts it. */
function subjectAt(fixes: KinematicFix[], ms: number): RideSubject {
  const d = drawTrack("aircraft", fixes, ms, policy);
  assert.ok(d.drawn, `drawn at ${new Date(ms).toISOString()}`);
  const p = d.point;
  return {
    id: "icao24:789209", enu: geodeticToEnu({ latDeg: p.latDeg, lonDeg: p.lonDeg, heightM: p.heightM }, ORIGIN), headingDeg: p.headingDeg, sizeM: 40,
    ...(p.pitchDeg !== undefined ? { pitchDeg: p.pitchDeg } : {}),
  };
}

test("the drawn point of a recorded climb has the pitch of the climb the fixes report", () => {
  for (const t of ["07:06:55", "07:07:10", "07:07:30"]) {
    const ms = at(t);
    const sorted = [...climb].sort((a, b) => a.at - b.at);
    const j = sorted.findIndex((f) => f.at > ms);
    const a = sorted[j - 1]!, b = sorted[j]!;
    const want = Math.atan2((a.verticalRateMps! + b.verticalRateMps!) / 2, (a.groundSpeedMps! + b.groundSpeedMps!) / 2) * DEG;
    const got = subjectAt(climb, ms).pitchDeg!;
    assert.ok(want > 3 && want < 15, `premise: ${t} is a climb of ${want.toFixed(1)} degrees`);
    assert.ok(Math.abs(got - want) < 0.01, `${t}: drawn at ${got.toFixed(2)} degrees, the fixes say ${want.toFixed(2)}`);
  }
});

test("the drawn point of a recorded approach descends", () => {
  const s = subjectAt(approach, at("14:09:35"));
  assert.ok(s.pitchDeg! < -1 && s.pitchDeg! > -6, `${s.pitchDeg} degrees`);
});

test("a chase camera in a climb sinks behind the thing and looks up at it; in a descent it rises", () => {
  const level = chasePose({ ...subjectAt(climb, at("07:07:30")), pitchDeg: 0 });
  const up = chasePose(subjectAt(climb, at("07:07:30")));
  const down = chasePose({ ...subjectAt(climb, at("07:07:30")), pitchDeg: -8 });
  assert.ok(up.eye[2] < level.eye[2] - 5, `climbing eye ${up.eye[2]} under the level ${level.eye[2]}`);
  assert.ok(down.eye[2] > level.eye[2] + 5);
  // Looking at the thing is the same line in every case: the thing stays where it was in the picture.
  const pitchOfLook = (p: { eye: readonly number[]; look: readonly number[] }) => Math.atan2(p.look[2]! - p.eye[2]!, Math.hypot(p.look[0]! - p.eye[0]!, p.look[1]! - p.eye[1]!)) * DEG;
  assert.ok(pitchOfLook(up) > pitchOfLook(level), "a climb is looked at from further below");
});

test("the camera's pitch follows the climb with a lag of about a second and never goes past it", () => {
  const world = (ms: number): CameraWorld => ({ subject: () => subjectAt(climb, ms), place: () => undefined, groundUp: () => 0 });
  const target = subjectAt(climb, at("07:07:30")).pitchDeg!;
  // A camera that has followed level flight meets the climb.
  let state: CameraState = { ...applyCommand(initialCamera({ eye: [0, 0, 500], look: [0, 1, 500] }), { mode: "ride", target: "icao24:789209", view: "chase" }), pitchDeg: 0 };
  const trace: number[] = [];
  for (let i = 0; i < 360; i++) {
    state = stepCamera(state, world(at("07:07:30")), 1 / 60).state;
    trace.push(state.pitchDeg!);
  }
  assert.ok(trace.every((p, i) => p <= target + 1e-9 && (i === 0 || p >= trace[i - 1]! - 1e-9)), "rises toward the climb and stays under it");
  assert.ok(trace[59]! > 0.55 * target && trace[59]! < 0.75 * target, `after 1 s: ${trace[59]!.toFixed(2)} of ${target.toFixed(2)}`);
  assert.ok(Math.abs(trace[359]! - target) < 0.02 * target, `after 6 s: ${trace[359]!.toFixed(2)} of ${target.toFixed(2)}`);
});

test("a steep climb is followed no further than the limit, and the eye keeps its clearance over the ground", () => {
  const steep: RideSubject = { id: "x", enu: [0, 0, 400], headingDeg: 90, sizeM: 40, pitchDeg: 70 };
  const held = chasePose({ ...steep, pitchDeg: MAX_CHASE_PITCH_DEG });
  assert.deepEqual(chasePose(steep), held);
  assert.ok(held.eye[2] > 400 - 320 * Math.sin((MAX_CHASE_PITCH_DEG * Math.PI) / 180) && held.eye[2] > 280, "the eye is still near the thing's height, not far under it");
  const world: CameraWorld = { subject: () => steep, place: () => undefined, groundUp: () => 390 };
  let state = applyCommand(initialCamera({ eye: [0, 0, 500], look: [1, 0, 500] }), { mode: "ride", target: "x", view: "chase" });
  for (let i = 0; i < 240; i++) state = stepCamera(state, world, 1 / 60).state;
  assert.ok(state.pose.eye[2] >= 395 - 1e-6, `the eye ${state.pose.eye[2]} stays 5 m over the ground`);
});
