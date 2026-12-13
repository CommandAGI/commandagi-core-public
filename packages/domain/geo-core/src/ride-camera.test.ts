// The chase and cockpit frames hold their geometry whichever way the subject points; a ride on an extrapolated track
// says so; a command that names nothing moves nothing.
import assert from "node:assert/strict";
import { test } from "node:test";
import { geodeticToEnu } from "./geodesy.js";
import {
  chasePose, clearGround, cockpitPose, eyeDistance, flyToPose, forward, freeFrom, freePose, glide, readCameraCommand, rideBadge, stepFree,
  type CameraPose, type RideSubject,
} from "./ride-camera.js";

const jet = (headingDeg: number | null, mark: RideSubject["mark"] = "observed"): RideSubject => ({ id: "adsb:a1b2c3", enu: [1000, 2000, 3000], headingDeg, sizeM: 40, mark });
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test("the chase eye is behind the subject along its heading, lifted, and looks past it", () => {
  for (const h of [0, 45, 90, 180, 270, 333]) {
    const { eye, look } = chasePose(jet(h));
    const f = forward(h);
    near(Math.hypot(eye[0] - 1000, eye[1] - 2000), 320); // 8 sizes
    near(eye[2] - 3000, 320 * 0.35);
    near((eye[0] - 1000) * f[0] + (eye[1] - 2000) * f[1], -320); // behind, on the heading's line
    near((look[0] - 1000) * f[0] + (look[1] - 2000) * f[1], 240); // 6 sizes ahead
  }
});

test("a small subject is chased from no closer than 30 m", () => {
  const { eye } = chasePose({ id: "arm", enu: [0, 0, 0], headingDeg: 90, sizeM: 0.5 });
  near(Math.hypot(eye[0], eye[1]), 30);
});

test("the cockpit eye is at the subject, a quarter of its size above its centre, looking along heading and climb", () => {
  const { eye, look } = cockpitPose({ ...jet(90), pitchDeg: 10 });
  near(eye[0], 1000); near(eye[1], 2000); near(eye[2], 3010);
  const f = forward(90, 10);
  near((look[0] - eye[0]) / 100, f[0]);
  near((look[2] - eye[2]) / 100, f[2]);
  assert.ok(look[2] > eye[2], "a climb looks up");
});

test("a subject with no heading is chased from the south and looked from facing north", () => {
  const c = chasePose(jet(null));
  assert.ok(c.eye[1] < 2000);
  near(c.eye[0], 1000);
  const k = cockpitPose(jet(null));
  assert.ok(k.look[1] > k.eye[1]);
});

test("the eye never sinks below the ground under it", () => {
  const low = { eye: [0, 0, 100] as const, look: [0, 10, 100] as const };
  assert.equal(clearGround(low, 40), low);
  assert.equal(clearGround(low, 98).eye[2], 103);
  assert.equal(clearGround(low, undefined), low);
});

test("fly_to stands south of the point and above it at its standoff, looking at it", () => {
  const p = flyToPose([500, 500, 100], 2000);
  near(Math.hypot(p.eye[0] - 500, p.eye[1] - 500, p.eye[2] - 100), 2000);
  assert.ok(p.eye[1] < 500 && p.eye[2] > 100);
  assert.deepEqual(p.look, [500, 500, 100]);
});

test("a glide approaches a pose and never passes it", () => {
  const a: CameraPose = { eye: [0, 0, 0], look: [0, 1, 0] }, b: CameraPose = { eye: [100, 0, 0], look: [100, 1, 0] };
  let p = a, last = Infinity;
  for (let i = 0; i < 200; i++) {
    p = glide(p, b, 1 / 60);
    const d = eyeDistance(p, b);
    assert.ok(d <= last && p.eye[0] <= 100);
    last = d;
  }
  assert.ok(last < 1);
  assert.equal(glide(a, b, 0).eye[0], 0);
});

test("free flight moves along the look, level to the right, and clamps the pitch", () => {
  const c0 = { eye: [0, 0, 500] as const, yawDeg: 90, pitchDeg: 0 };
  near(stepFree(c0, { forward: 1, right: 0, up: 0 }, 1).eye[0], 120);
  near(stepFree(c0, { forward: 0, right: 1, up: 0 }, 1).eye[1], -120); // facing east, right is south
  near(stepFree(c0, { forward: 1, right: 0, up: 0, fast: true }, 1).eye[0], 960);
  assert.equal(stepFree(c0, { forward: 0, right: 0, up: 0, dPitchDeg: 500 }, 0.1).pitchDeg, 89);
  assert.equal(stepFree({ ...c0, yawDeg: 350 }, { forward: 0, right: 0, up: 0, dYawDeg: 20 }, 0.1).yawDeg, 10);
});

test("a ride handed to the hand carries on from where it was looking", () => {
  const free = freeFrom(cockpitPose({ ...jet(135), pitchDeg: 5 }));
  near(free.yawDeg, 135); near(free.pitchDeg, 5);
  const back = freePose(free);
  near(back.look[0] - back.eye[0], forward(135, 5)[0]);
});

test("a ride on an extrapolated track says so, whichever view; a body of the document claims no mark", () => {
  for (const view of ["chase", "cockpit"] as const) {
    const b = rideBadge(jet(90, "extrapolated"), view);
    assert.equal(b.extrapolated, true);
    assert.match(b.text, /extrapolated/);
    assert.equal(rideBadge(jet(90, "observed"), view).extrapolated, false);
    assert.match(rideBadge(jet(90, "interpolated"), view).text, /interpolated/);
  }
  const robot = rideBadge({ id: "arm-1", enu: [0, 0, 0], headingDeg: 0, sizeM: 1 }, "chase");
  assert.equal(robot.text, "chase · arm-1");
  assert.equal(robot.extrapolated, false);
});

test("a camera command that names nothing is refused, and a good one is read exactly", () => {
  assert.deepEqual(readCameraCommand({ mode: "ride", target: " adsb:a1 ", view: "cockpit" }), { ok: true, command: { mode: "ride", target: "adsb:a1", view: "cockpit" } });
  assert.deepEqual(readCameraCommand({ mode: "free" }), { ok: true, command: { mode: "free" } });
  assert.deepEqual(readCameraCommand({ mode: "fly_to", to: { kind: "place", latDeg: 37.9, lonDeg: -122.6 } }), { ok: true, command: { mode: "fly_to", to: { kind: "place", latDeg: 37.9, lonDeg: -122.6 } } });
  assert.deepEqual(readCameraCommand({ mode: "fly_to", to: { kind: "subject", id: "arm-1" } }), { ok: true, command: { mode: "fly_to", to: { kind: "subject", id: "arm-1" } } });
  for (const bad of [null, "x", {}, { mode: "ride", target: "", view: "chase" }, { mode: "ride", target: "a", view: "side" }, { mode: "fly_to", to: { kind: "place", latDeg: 91, lonDeg: 0 } }, { mode: "fly_to", to: { kind: "place", latDeg: "north", lonDeg: 0 } }, { mode: "fly_to" }]) {
    assert.equal(readCameraCommand(bad).ok, false, JSON.stringify(bad));
  }
});

import { JUMP_SETTLE_S, applyCommand, initialCamera, stepCamera, type CameraWorld } from "./ride-camera.js";

const WORLD = (subjects: Record<string, RideSubject>, groundUp = -Infinity): CameraWorld => ({
  subject: (id) => subjects[id],
  place: (to) => (to.kind === "place" ? [to.lonDeg * 1000, to.latDeg * 1000, to.heightM ?? 0] : undefined),
  groundUp: () => (groundUp === -Infinity ? undefined : groundUp),
});
const run = (s: ReturnType<typeof initialCamera>, w: CameraWorld, seconds: number) => {
  let frame = { state: s, badge: null as ReturnType<typeof rideBadge> | null, notice: null as string | null };
  for (let i = 0; i < seconds * 60; i++) frame = stepCamera(frame.state, w, 1 / 60);
  return frame;
};
const START = initialCamera({ eye: [0, 0, 100], look: [0, 100, 100] });

test("a ride glides onto the chase pose and then stays on it as the subject moves", () => {
  const subjects: Record<string, RideSubject> = { "adsb:a1": { ...jet(90), id: "adsb:a1" } };
  let f = run(applyCommand(START, { mode: "ride", target: "adsb:a1", view: "chase" }), WORLD(subjects), 3);
  near(f.state.pose.eye[0], chasePose(jet(90)).eye[0], 0.5);
  subjects["adsb:a1"] = { ...jet(90), id: "adsb:a1", enu: [6000, 2000, 3000] };
  f = run(f.state, WORLD(subjects), 3);
  near(f.state.pose.eye[0], 6000 - 320, 0.5);
  assert.equal(f.badge?.text, "chase · adsb:a1 · observed");
});

test("the badge of a ride follows the mark of the point it rests on, extrapolated included", () => {
  const subjects: Record<string, RideSubject> = { "adsb:a1": { ...jet(90, "interpolated"), id: "adsb:a1" } };
  let f = run(applyCommand(START, { mode: "ride", target: "adsb:a1", view: "cockpit" }), WORLD(subjects), 1);
  assert.equal(f.badge?.extrapolated, false);
  subjects["adsb:a1"] = { ...jet(90, "extrapolated"), id: "adsb:a1" };
  f = run(f.state, WORLD(subjects), 1 / 60);
  assert.equal(f.badge?.extrapolated, true);
  assert.match(f.badge!.text, /cockpit · adsb:a1 · extrapolated/);
});

test("a ride on a thing that is not drawn says so and holds the camera where it is", () => {
  const f = run(applyCommand(START, { mode: "ride", target: "ghost", view: "chase" }), WORLD({}), 1);
  assert.match(f.notice!, /cannot ride ghost/);
  assert.deepEqual(f.state.pose, START.pose);
  assert.equal(f.badge, null);
});

test("fly_to arrives, then the camera is the hand's again; a place the frame cannot hold is said", () => {
  const f = run(applyCommand(START, { mode: "fly_to", to: { kind: "place", latDeg: 2, lonDeg: 3, heightM: 50 } }), WORLD({}), 10);
  assert.equal(f.state.mode, "free");
  near(f.state.pose.look[0], 3000); near(f.state.pose.look[1], 2000);
  const lost = run(applyCommand(START, { mode: "fly_to", to: { kind: "subject", id: "nope" } }), WORLD({}), 1);
  assert.match(lost.notice!, /cannot fly to nope/);
});

test("fly_to a viewpoint stands its eye above the ground there and looks along its heading and pitch", () => {
  const read = readCameraCommand({ mode: "fly_to", to: { kind: "place", latDeg: 2, lonDeg: 3, headingDeg: 133, pitchDeg: 6 } });
  assert.ok(read.ok);
  const f = run(applyCommand(START, read.command), WORLD({}, 784.6), 15);
  assert.equal(f.state.mode, "free");
  near(f.state.pose.eye[0], 3000, 1); near(f.state.pose.eye[1], 2000, 1);
  near(f.state.pose.eye[2], 784.6 + 1.7, 0.1); // not lifted to the 5 m a standoff keeps
  const d = [0, 1, 2].map((i) => f.state.pose.look[i]! - f.state.pose.eye[i]!);
  const along = forward(133, 6);
  near(d[0]! * along[0] + d[1]! * along[1] + d[2]! * along[2], Math.hypot(...d), 1e-3);
  for (const bad of [{ headingDeg: "south" }, { headingDeg: 10, pitchDeg: 95 }, { headingDeg: 10, eyeM: 0 }, { pitchDeg: 5 }])
    assert.equal(readCameraCommand({ mode: "fly_to", to: { kind: "place", latDeg: 2, lonDeg: 3, ...bad } }).ok, false, JSON.stringify(bad));
});

test("a fly_to that jumps stands at its viewpoint on the first frame, follows the ground as it comes, then is free", () => {
  const read = readCameraCommand({ mode: "fly_to", to: { kind: "place", latDeg: 2, lonDeg: 3, headingDeg: 125, pitchDeg: -24, eyeM: 300 }, jump: true });
  assert.ok(read.ok);
  assert.equal(readCameraCommand({ mode: "fly_to", to: { kind: "place", latDeg: 2, lonDeg: 3 }, jump: "yes" }).ok, false);
  // No ground held yet: the eye is at the place's height plus its eye, at once, and the jump waits for the ground.
  let ground: number | undefined;
  const world: CameraWorld = { ...WORLD({}), groundUp: () => ground };
  let f = stepCamera(applyCommand(START, read.command), world, 1 / 60);
  near(f.state.pose.eye[0], 3000, 1e-6); near(f.state.pose.eye[1], 2000, 1e-6); near(f.state.pose.eye[2], 300, 1e-6);
  f = run(f.state, world, 5);
  assert.equal(f.state.mode, "fly_to", "no ground: still standing on the place");
  // The coarse ground comes, then a finer one higher up: the eye follows it, with no glide, and is free after JUMP_SETTLE_S.
  ground = 700;
  f = run(f.state, world, 1);
  near(f.state.pose.eye[2], 1000, 1e-6);
  ground = 784;
  f = stepCamera(f.state, world, 1 / 60);
  near(f.state.pose.eye[2], 1084, 1e-6);
  assert.equal(f.state.mode, "fly_to");
  f = run(f.state, world, JUMP_SETTLE_S);
  assert.equal(f.state.mode, "free");
  near(f.state.pose.eye[2], 1084, 1e-6);
});

test("the camera stays above the ground under it in every mode", () => {
  const f = run(applyCommand(START, { mode: "ride", target: "arm", view: "cockpit" }), WORLD({ arm: { id: "arm", enu: [0, 0, 10], headingDeg: 0, sizeM: 1 } }, 200), 3);
  assert.ok(f.state.pose.eye[2] >= 204.99);
});

test("free flight from the hand moves the pose; a ride handed to the hand keeps where it was", () => {
  let s = applyCommand(applyCommand(START, { mode: "ride", target: "adsb:a1", view: "chase" }), { mode: "free" });
  const before = s.pose.eye;
  s = stepCamera(s, WORLD({}), 1, { forward: 1, right: 0, up: 0 }).state;
  assert.notDeepEqual(s.pose.eye, before);
  assert.equal(s.mode, "free");
});

// A heading is degrees CLOCKWISE FROM NORTH in the tangent frame (x east, y north, z up), as the viewer applies it and as
// photographers and the site's Matrix places state it. A math angle from east would turn 125 into north-north-east.
test("a viewpoint at a known heading looks at a known place: north, east, south and the bay from East Peak", () => {
  const origin = { latDeg: 37.92907, lonDeg: -122.577769, heightM: 0 };
  const lookAt = (headingDeg: number) => {
    const read = readCameraCommand({ mode: "fly_to", to: { kind: "place", latDeg: origin.latDeg, lonDeg: origin.lonDeg, heightM: 0, headingDeg, pitchDeg: 0 } });
    assert.ok(read.ok);
    const world: CameraWorld = { subject: () => undefined, place: () => [0, 0, 0], groundUp: () => 0 };
    const f = run(applyCommand(START, read.command), world, 15);
    const p = f.state.pose;
    return [p.look[0] - p.eye[0], p.look[1] - p.eye[1]] as const;
  };
  const bearingTo = (latDeg: number, lonDeg: number) => {
    const [e, n] = geodeticToEnu({ latDeg, lonDeg, heightM: 0 }, origin);
    return (Math.atan2(e, n) * 180) / Math.PI;
  };
  for (const [heading, place, name] of [[0, [38.1, -122.577769], "due north"], [90, [37.92907, -122.3], "due east"], [180, [37.7, -122.577769], "due south"], [270, [37.92907, -122.8], "due west"]] as const) {
    const [de, dn] = lookAt(heading);
    const [e, n] = geodeticToEnu({ latDeg: place[0], lonDeg: place[1], heightM: 0 }, origin);
    assert.ok(de * e + dn * n > 0.999 * Math.hypot(de, dn) * Math.hypot(e, n), `heading ${heading} looks ${name}`);
  }
  // East Peak at 125: southeast, toward Mill Valley (132) and San Francisco (141); Lake Lagunitas lies at 322, the other way.
  const [de, dn] = lookAt(125);
  const heading = ((Math.atan2(de, dn) * 180) / Math.PI + 360) % 360;
  near(heading, 125, 1e-6);
  assert.ok(Math.abs(bearingTo(37.906, -122.545) - 132) < 1, "Mill Valley is at about 132 degrees");
  assert.ok(Math.abs(bearingTo(37.9617, -122.6097) - -38) < 1, "Lake Lagunitas is at about 322 (-38) degrees");
});

import { orbitByHand, orbitPose, ORBIT_DEG_PER_S, startOrbit } from "./ride-camera.js";

test("an orbit circles its subject at the chase distance, starts behind it, turns once a minute and does not swing with it", () => {
  const subjects: Record<string, RideSubject> = { "adsb:a1": { ...jet(90), id: "adsb:a1" } };
  const w = WORLD(subjects);
  let f = stepCamera(applyCommand(START, { mode: "ride", target: "adsb:a1", view: "orbit" }), w, 0);
  assert.deepEqual(f.state.orbit, startOrbit(subjects["adsb:a1"]!));
  near(f.state.orbit!.azDeg, 270); // behind an eastbound jet: west of it
  f = run(f.state, w, 2);
  near(f.state.orbit!.azDeg, 270 + 2 * ORBIT_DEG_PER_S, 0.2);
  const goal = orbitPose(subjects["adsb:a1"]!, f.state.orbit!);
  near(Math.hypot(goal.eye[0] - 1000, goal.eye[1] - 2000, goal.eye[2] - 3000), 320);
  near(Math.atan2(goal.eye[2] - 3000, Math.hypot(goal.eye[0] - 1000, goal.eye[1] - 2000)) * (180 / Math.PI), 25);
  assert.deepEqual(goal.look, [1000, 2000, 3000]);
  // A turn of the subject does not move the orbit's angle.
  const before = f.state.orbit!.azDeg;
  subjects["adsb:a1"] = { ...subjects["adsb:a1"]!, headingDeg: 0 };
  f = stepCamera(f.state, w, 1 / 60);
  near(f.state.orbit!.azDeg, before + ORBIT_DEG_PER_S / 60, 1e-6);
});

test("a hand on an orbit moves it round and up, holds it there, and keeps riding; on any other ride it is no orbit", () => {
  const subjects: Record<string, RideSubject> = { "adsb:a1": { ...jet(90), id: "adsb:a1" } };
  const w = WORLD(subjects);
  const f = stepCamera(applyCommand(START, { mode: "ride", target: "adsb:a1", view: "orbit" }), w, 0);
  const held = orbitByHand(f.state, 30, 100)!;
  assert.equal(held.mode, "ride");
  assert.deepEqual(held.orbit, { azDeg: 300, elDeg: 85, turning: false });
  const later = run(held, w, 3);
  assert.deepEqual(later.state.orbit, held.orbit);
  const chase = stepCamera(applyCommand(START, { mode: "ride", target: "adsb:a1", view: "chase" }), w, 0);
  assert.equal(orbitByHand(chase.state, 30, 0), null);
});

test("the ride's line names the track's time and source and says live only for a live feed at real time", () => {
  const at = Date.UTC(2026, 10, 6, 18, 4, 12);
  const live = rideBadge({ ...jet(90, "interpolated"), label: "UAL123", kind: "aircraft", atMs: at, source: "adsb-lol", timing: "live" }, "chase");
  assert.equal(live.text, "chase · UAL123 (adsb:a1b2c3) · interpolated · live · adsb-lol · 18:04:12 UTC");
  assert.equal(live.live, true);
  assert.equal(live.caveat, null);
  const ship = rideBadge({ id: "mmsi:366985270", enu: [0, 0, 0], headingDeg: 270, sizeM: 100, mark: "interpolated", kind: "vessel", atMs: Date.UTC(2025, 5, 11, 19, 10), source: "noaa-ais", timing: "recorded" }, "orbit");
  assert.equal(ship.text, "orbit · mmsi:366985270 · interpolated · recorded · noaa-ais · 2025-06-11 19:10:00 UTC");
  assert.equal(ship.live, false);
  // A subject that claims no timing is never called live.
  const body = rideBadge(jet(90), "chase");
  assert.equal(body.live, false);
  assert.ok(!body.text.includes("live") && !body.text.includes("recorded"), body.text);
  // A guess says which guess it is.
  assert.equal(rideBadge(jet(90, "extrapolated"), "cockpit").caveat, "the position is a guess from the last fix");
  assert.equal(rideBadge({ ...jet(90, "extrapolated"), kind: "satellite", propagated: true }, "chase").caveat, "the position is propagated from its element set");
});

test("a ride in orbit view is read; a view that is none of the three is refused", () => {
  assert.deepEqual(readCameraCommand({ mode: "ride", target: "mmsi:1", view: "orbit" }), { ok: true, command: { mode: "ride", target: "mmsi:1", view: "orbit" } });
  const bad = readCameraCommand({ mode: "ride", target: "mmsi:1", view: "sideways" });
  assert.ok(!bad.ok && bad.reason.includes("chase, cockpit or orbit"));
});
