/**
 * A viewer that opens the Matrix after a ride began joins that ride where it is now, from the thread's record of it (the
 * `camera` op held as `outputs.<id>.camera`, sent to the viewer that connects), and the chase follows the climb's pitch.
 * The track is real: Government Flying Service H175 B-LVE departing Hong Kong on 2026-11-07, 07:06:40 to 07:09:30 UTC, as
 * adsb.lol's feeders heard it, drawn between its fixes by the same `drawTrack` the track layer uses. jsdom stands in for
 * the page; the layer's host (the Viewport's orbit camera and its tracks) is a plain object.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { geodeticToEnu } from "@commandagi/geo-core/geodesy";
import { drawTrack, motionPolicy, tracksOfObservations, type KinematicFix } from "@commandagi/geo-core/kinematics";
import { chasePose, type RideSubject, type Vec3 } from "@commandagi/geo-core/ride-camera";
import { decodeIntegral } from "@commandagi/geo-core/stream";

const dom = new JSDOM(`<!doctype html><div id="view"></div>`);
Object.assign(globalThis, { window: dom.window, document: dom.window.document, CustomEvent: dom.window.CustomEvent });
const { RideCameraLayer, HELD_CAMERA_KEY } = await import("./rideCameraLayer");

const RECORDING = readFileSync(fileURLToPath(new URL("../../../../worldview/src/fixtures/adsblol-b-lve-departure-2026-11-07-0706-0709.jsonl", import.meta.url)), "utf8");
const track = tracksOfObservations(decodeIntegral(RECORDING).flatMap((f) => f.observations))[0]!;
const ID = track.id;
const ORIGIN = { latDeg: 22.29, lonDeg: 114.17, heightM: 0 };
const geo = { datum: "WGS84", origin: ORIGIN, frame: "ENU" } as never;
const policy = motionPolicy("aircraft", 5_000);
const T0 = Date.UTC(2026, 10, 7, 7, 7, 10);

/** What a viewer opening the Matrix has: a replay clock, the track drawn once its recording has loaded, and an orbit camera. */
function viewer(loadedAtMs: number) {
  const element = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(element);
  let camera = { eye: [0, -3e6, 3e6] as Vec3, look: [0, 0, 0] as Vec3 };
  let clock = T0;
  const subject = (): RideSubject | undefined => {
    if (clock < loadedAtMs) return undefined;
    const d = drawTrack("aircraft", track.fixes as KinematicFix[], clock, policy);
    if (!d.drawn) return undefined;
    const p = d.point;
    return {
      id: ID, label: "BLVE", enu: geodeticToEnu({ latDeg: p.latDeg, lonDeg: p.lonDeg, heightM: p.heightM }, ORIGIN), headingDeg: p.headingDeg, sizeM: 40,
      mark: p.mark, kind: "aircraft", atMs: clock, source: "adsb-lol", timing: "recorded", ...(p.pitchDeg !== undefined ? { pitchDeg: p.pitchDeg } : {}),
    };
  };
  const layer = new RideCameraLayer(geo, element, {
    readCamera: () => camera,
    writeCamera: (eye, look) => void (camera = { eye, look }),
    track: (id) => (id === ID ? subject() : undefined),
    body: () => undefined,
    bodies: () => [],
    groundAt: () => 0,
    hideMarker: () => {},
  });
  // A frame is 1/60 s of the replay's clock.
  const frames = (n: number) => {
    for (let i = 0; i < n; i++) layer.update(((clock += 1000 / 60), clock));
  };
  return {
    layer, element, frames, subject,
    ride: () => JSON.parse(element.dataset.ride ?? "{}"),
    eye: (): Vec3 => [camera.eye[0] / 1000, camera.eye[1] / 1000, camera.eye[2] / 1000],
    close: () => {
      layer.dispose();
      element.remove();
    },
  };
}

const held = (command: unknown, at = Date.UTC(2026, 10, 7, 7, 7, 0)) => void ((dom.window as unknown as Record<string, unknown>)[HELD_CAMERA_KEY] = { command, at });
const forget = () => void Reflect.deleteProperty(dom.window, HELD_CAMERA_KEY);
const CHASE = { mode: "ride", target: ID, view: "chase" };

test("a viewer that opens after the ride began joins it where the thing is now, once its recording is drawn, and the chase follows the climb", () => {
  held(CHASE);
  const v = viewer(T0 + 2_000);
  try {
    v.frames(30);
    assert.equal(v.ride().mode, "free", "nothing to ride until the recording is drawn");
    assert.equal(v.element.querySelector<HTMLElement>(".viewport-ride-badge")!.style.display, "none");
    v.frames(120);
    assert.equal(v.layer.mode, "ride");
    assert.equal(v.ride().target, ID);
    assert.equal(v.ride().view, "chase");
    // Then it rides at the moment the clock is at, not where the thing was when the ride began.
    v.frames(180);
    const s = v.subject()!;
    const pose = chasePose({ ...s, pitchDeg: v.ride().pitchDeg });
    assert.ok(Math.hypot(...pose.eye.map((c, i) => c - v.eye()[i]!) as unknown as [number, number, number]) < 15, `the eye is at the chase pose of the moment (${v.eye()} vs ${pose.eye})`);
    assert.ok(s.pitchDeg! > 3 && s.pitchDeg! < 15, `premise: the recorded track climbs at ${s.pitchDeg} degrees`);
    assert.ok(Math.abs(v.ride().pitchDeg - s.pitchDeg!) < 0.5, `the camera's pitch ${v.ride().pitchDeg} follows the climb's ${s.pitchDeg}`);
    assert.match(v.element.querySelector<HTMLElement>(".viewport-ride-badge")!.textContent ?? "", /chase · BLVE \(icao24:789209\) · interpolated · recorded · adsb-lol/);
  } finally {
    v.close();
    forget();
  }
});

test("a viewer already open takes the thread's ride of a recording that has not loaded, when it loads", () => {
  forget();
  const v = viewer(T0 + 1_000);
  try {
    dom.window.dispatchEvent(new dom.window.CustomEvent("commandagi:viewer-camera", { detail: CHASE }));
    v.frames(30);
    assert.equal(v.layer.mode, "free");
    assert.equal(v.ride().notice, null, "waiting, not refused");
    v.frames(60);
    assert.equal(v.layer.mode, "ride");
  } finally {
    v.close();
  }
});

test("a viewer that leaves the ride stays out of it, and a view opened later does not join it again", () => {
  held(CHASE);
  const v = viewer(T0);
  try {
    v.frames(60);
    assert.equal(v.layer.mode, "ride");
    v.layer.release();
    v.frames(10);
    assert.equal(v.layer.mode, "free");
    v.frames(120);
    assert.equal(v.layer.mode, "free", "does not rejoin");
  } finally {
    v.close();
  }
  const later = viewer(T0);
  try {
    later.frames(60);
    assert.equal(later.layer.mode, "free", "the ride was left, so a view opened later is free");
  } finally {
    later.close();
  }
});

test("a viewer whose first gesture comes before the thing is drawn never joins", () => {
  held(CHASE);
  const v = viewer(T0 + 5_000);
  try {
    v.frames(30);
    v.layer.release();
    v.frames(400);
    assert.equal(v.layer.mode, "free");
  } finally {
    v.close();
  }
});

test("a held ride that is not a ride, or names a thing that never appears, moves nothing", () => {
  held({ mode: "fly_to", to: { kind: "place", latDeg: 22.29, lonDeg: 114.17 } });
  const a = viewer(T0);
  try {
    a.frames(60);
    assert.equal(a.layer.mode, "free");
  } finally {
    a.close();
  }
  held({ mode: "ride", target: "icao24:nobody", view: "chase" });
  const b = viewer(T0);
  try {
    b.frames(60);
    assert.equal(b.layer.mode, "free");
    assert.equal(b.ride().notice, null);
  } finally {
    b.close();
    forget();
  }
});
