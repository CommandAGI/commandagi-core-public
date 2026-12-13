/**
 * THE RIDE CAMERA (docs/worlds-and-runs.md § the Matrix's cameras): where a viewer's camera stands when it rides a
 * track, a robot or a unit, flies to a place, or is flown by hand. Pure: positions are east, north, up in metres of the
 * document's tangent frame (the frame `geodeticToEnu` gives), headings are degrees clockwise from north, and nothing
 * here draws, fetches or reads a clock.
 *
 * A ride says what it rides. `rideBadge` is the text the viewer keeps on screen, and it carries the mark of the drawn
 * point: a ride on an extrapolated track says `extrapolated` for as long as it lasts, and nothing hides it.
 */
import type { DrawnMark, TrackKind } from "./kinematics.js";

export type Vec3 = readonly [number, number, number];

/** What a camera rides at one instant: where it is, which way it points, how big it is, and how it was drawn. */
export interface RideSubject {
  readonly id: string;
  /** East, north, up (m). */
  readonly enu: Vec3;
  /** Degrees clockwise from north, or null when nothing says which way it points (a unit at rest). */
  readonly headingDeg: number | null;
  /** Degrees above the horizon the nose points (a climb is positive). */
  readonly pitchDeg?: number;
  /** Its overall size (m): sets the chase distance. */
  readonly sizeM: number;
  /** The mark of the drawn point, for a track. A robot or a unit is a body of the document: no mark. */
  readonly mark?: DrawnMark;
  /** What it is: a track's kind, or a body of the document. */
  readonly kind?: TrackKind | "body";
  /** Its name as its source gives it (a callsign, a vessel's name, a satellite's name). */
  readonly label?: string;
  /** The instant the drawn point is of (unix ms): the picture's clock less its source's delay. */
  readonly atMs?: number;
  /** Who observed it: the source's id (`opensky`, `noaa-ais`, `celestrak`, a run). */
  readonly source?: string;
  /**
   * `live` when the picture's clock is real time and the source is a live feed; `recorded` for a replayed recording, drawn
   * at its own clock; `simulated` for a run's aircraft, which no one observed. A body of the document claims none.
   */
  readonly timing?: "live" | "recorded" | "simulated";
  /** For a satellite: true when its point is propagated from an element set, not lined up between sampled positions. */
  readonly propagated?: boolean;
}

/** chase: behind and above it; cockpit: at it, looking where it points; orbit: circling it at the chase distance. */
export type RideView = "chase" | "cockpit" | "orbit";
export const RIDE_VIEWS: readonly RideView[] = ["chase", "cockpit", "orbit"];

/** A camera's pose: the eye and the point it looks at. The up is always +up: a ride never rolls. */
export interface CameraPose {
  readonly eye: Vec3;
  readonly look: Vec3;
}

/** What a viewer or an agent asks of a camera. */
export type CameraCommand =
  | { readonly mode: "free" }
  | { readonly mode: "fly_to"; readonly to: CameraPlace; readonly jump?: boolean }
  | { readonly mode: "ride"; readonly target: string; readonly view: RideView };

/**
 * A place to fly to: a point on the Earth, or a unit / robot / track by id (a viewer resolves it to a position). A place
 * with a `headingDeg` is a viewpoint: the eye stands there, `eyeM` above the ground (1.7 m, a person's eye, when not
 * given), and looks along the heading and `pitchDeg` (degrees above the horizon), as a photographer stood.
 */
export type CameraPlace =
  | {
      readonly kind: "place"; readonly latDeg: number; readonly lonDeg: number; readonly heightM?: number;
      readonly headingDeg?: number; readonly pitchDeg?: number; readonly eyeM?: number;
    }
  | { readonly kind: "subject"; readonly id: string };

const RAD = Math.PI / 180;
export const MIN_CHASE_M = 30;
const CHASE_SIZES = 8;
const CHASE_LIFT_FRACTION = 0.35;
const LOOK_AHEAD_SIZES = 6;
export const MIN_CLEARANCE_M = 5;

/** The unit vector a heading and a pitch point along (east, north, up). */
export function forward(headingDeg: number | null, pitchDeg = 0): Vec3 {
  const h = (headingDeg ?? 0) * RAD, p = pitchDeg * RAD;
  return [Math.sin(h) * Math.cos(p), Math.cos(h) * Math.cos(p), Math.sin(p)];
}

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];

/**
 * How far a chase camera follows a climb or a descent (degrees). Past 20 degrees up the eye would sink under the thing
 * it follows and look at its belly with the ground out of the picture; past 20 down it would look straight at the sky
 * behind a dive.
 */
export const MAX_CHASE_PITCH_DEG = 20;
/** The chase camera's pitch closes 1 - e^-1 of its way to the thing's pitch each second (a time constant of one second). */
export const PITCH_RATE_PER_S = 1;

/** A pitch held to what a chase camera follows. A thing that says nothing of its pitch is level. */
export const chasePitch = (pitchDeg: number | undefined): number =>
  pitchDeg === undefined || !Number.isFinite(pitchDeg) ? 0 : Math.max(-MAX_CHASE_PITCH_DEG, Math.min(MAX_CHASE_PITCH_DEG, pitchDeg));

/** One frame of the camera's pitch toward a thing's pitch: exponential, never past it. */
export function smoothPitch(fromDeg: number, toDeg: number, dtS: number, ratePerS = PITCH_RATE_PER_S): number {
  return fromDeg + (toDeg - fromDeg) * (1 - Math.exp(-Math.max(0, ratePerS) * Math.max(0, dtS)));
}

/**
 * The chase camera: behind the subject along its path (its heading and its pitch), lifted, looking at a point ahead of
 * it. The distance follows the size (8 sizes, never under 30 m), so an airliner and a gripper both fill the same share
 * of the view. In a climb the camera drops behind the thing and in a descent it rises, so the thing stays in the same
 * place in the picture and the ground stays in view. A subject with no heading is chased from the south.
 */
export function chasePose(s: RideSubject): CameraPose {
  const back = Math.max(MIN_CHASE_M, s.sizeM * CHASE_SIZES);
  const pitch = chasePitch(s.pitchDeg);
  const dir = forward(s.headingDeg, pitch);
  const eye = add(add(s.enu, scale(dir, -back)), [0, 0, back * CHASE_LIFT_FRACTION]);
  const look = add(s.enu, scale(forward(s.headingDeg, pitch), Math.max(s.sizeM, 1) * LOOK_AHEAD_SIZES));
  return { eye, look };
}

/**
 * The cockpit camera: at the subject, a quarter of its size above its centre, looking along its heading and pitch. A
 * subject that points nowhere is looked from facing north.
 */
export function cockpitPose(s: RideSubject): CameraPose {
  const eye = add(s.enu, [0, 0, Math.max(s.sizeM, 1) * 0.25]);
  return { eye, look: add(eye, scale(forward(s.headingDeg, s.pitchDeg ?? 0), 100)) };
}

/** Where an orbit stands round its subject: degrees clockwise from north of the eye seen from it, and up from level. */
export interface OrbitAngles {
  readonly azDeg: number;
  readonly elDeg: number;
  /** False once a person's hand has set the angles: the orbit then holds them and stops turning by itself. */
  readonly turning: boolean;
}

/** An orbit turns once a minute by itself, and stays between 5 and 85 degrees above its subject. */
export const ORBIT_DEG_PER_S = 6;
export const ORBIT_EL_DEG = 25;
const ORBIT_MIN_EL = 5, ORBIT_MAX_EL = 85;

/** The first angles of an orbit: behind the subject (opposite its heading, or south of it), 25 degrees up. */
export const startOrbit = (s: RideSubject): OrbitAngles => ({ azDeg: (((s.headingDeg ?? 0) + 180) % 360 + 360) % 360, elDeg: ORBIT_EL_DEG, turning: true });

/**
 * The orbit camera: at the chase distance from the subject (8 sizes, never under 30 m), at `azDeg` round it and `elDeg`
 * above it, looking at its centre. It does not depend on the subject's heading, so a turn of the thing does not swing it.
 */
export function orbitPose(s: RideSubject, o: Pick<OrbitAngles, "azDeg" | "elDeg">): CameraPose {
  const r = Math.max(MIN_CHASE_M, s.sizeM * CHASE_SIZES);
  const az = o.azDeg * RAD, el = o.elDeg * RAD;
  return { eye: add(s.enu, [Math.sin(az) * Math.cos(el) * r, Math.cos(az) * Math.cos(el) * r, Math.sin(el) * r]), look: s.enu };
}

/** One frame of an orbit: it turns by itself until a hand sets it. */
export function stepOrbit(o: OrbitAngles, dtS: number): OrbitAngles {
  return o.turning ? { ...o, azDeg: (o.azDeg + ORBIT_DEG_PER_S * Math.max(0, dtS)) % 360 } : o;
}

/** A person's drag on an orbit: it moves round and up by the drag, and holds there. */
export function orbitBy(o: OrbitAngles, dAzDeg: number, dElDeg: number): OrbitAngles {
  return {
    azDeg: (((o.azDeg + dAzDeg) % 360) + 360) % 360,
    elDeg: Math.max(ORBIT_MIN_EL, Math.min(ORBIT_MAX_EL, o.elDeg + dElDeg)),
    turning: false,
  };
}

export function ridePose(s: RideSubject, view: RideView, orbit?: OrbitAngles): CameraPose {
  if (view === "orbit") return orbitPose(s, orbit ?? startOrbit(s));
  return view === "chase" ? chasePose(s) : cockpitPose(s);
}

/** The pose lifted so its eye stands at least `MIN_CLEARANCE_M` above the ground under it (`groundUp`, in the frame's up). */
export function clearGround(pose: CameraPose, groundUp: number | undefined, clearanceM = MIN_CLEARANCE_M): CameraPose {
  if (groundUp === undefined || pose.eye[2] >= groundUp + clearanceM) return pose;
  return { eye: [pose.eye[0], pose.eye[1], groundUp + clearanceM], look: pose.look };
}

/** A person's eye above the ground (m): where a viewpoint stands when it names no height. */
export const STANDING_EYE_M = 1.7;

/** The pose of a viewpoint: the eye `eyeM` above the ground point `at`, looking along a heading and a pitch. */
export function standPose(at: Vec3, headingDeg: number, pitchDeg = 0, eyeM = STANDING_EYE_M): CameraPose {
  const eye: Vec3 = [at[0], at[1], at[2] + eyeM];
  return { eye, look: add(eye, scale(forward(headingDeg, pitchDeg), 100)) };
}

/**
 * The pose that looks at a point from a standoff: south of it and above it at 30 degrees, so north is away from the
 * viewer and the point sits in the middle. `standoffM` is the distance from the eye to the point.
 */
export function flyToPose(at: Vec3, standoffM = 1500): CameraPose {
  const el = 30 * RAD;
  return { eye: add(at, [0, -Math.cos(el) * standoffM, Math.sin(el) * standoffM]), look: at };
}

/** One step toward a pose: the share of the way covered in `dtS` at `ratePerS` (an exponential approach, never past it). */
export function glide(from: CameraPose, to: CameraPose, dtS: number, ratePerS = 3): CameraPose {
  const k = 1 - Math.exp(-Math.max(0, ratePerS) * Math.max(0, dtS));
  const mix = (a: Vec3, b: Vec3): Vec3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  return { eye: mix(from.eye, to.eye), look: mix(from.look, to.look) };
}

/** The distance between two poses' eyes (m): a glide that is under a metre away has arrived. */
export const eyeDistance = (a: CameraPose, b: CameraPose): number => Math.hypot(a.eye[0] - b.eye[0], a.eye[1] - b.eye[1], a.eye[2] - b.eye[2]);

/** A hand-flown camera: where it is and where it points. Yaw is clockwise from north; pitch is up from the horizon. */
export interface FreeCamera {
  readonly eye: Vec3;
  readonly yawDeg: number;
  readonly pitchDeg: number;
}

/** What the viewer holds down in the flight controls this frame: -1, 0 or 1 on each axis, and a mouse look in degrees. */
export interface FreeInput {
  readonly forward: number;
  readonly right: number;
  readonly up: number;
  readonly fast?: boolean;
  readonly dYawDeg?: number;
  readonly dPitchDeg?: number;
}

export const FREE_SPEED_MPS = 120;
export const FREE_FAST_FACTOR = 8;

/** One frame of free flight: look, then move along the new look (forward follows the pitch; right stays level). */
export function stepFree(c: FreeCamera, input: FreeInput, dtS: number): FreeCamera {
  const pitchDeg = Math.max(-89, Math.min(89, c.pitchDeg + (input.dPitchDeg ?? 0)));
  const yawDeg = (((c.yawDeg + (input.dYawDeg ?? 0)) % 360) + 360) % 360;
  const speed = FREE_SPEED_MPS * (input.fast ? FREE_FAST_FACTOR : 1) * Math.max(0, dtS);
  const f = forward(yawDeg, pitchDeg), r = forward(yawDeg + 90, 0);
  let eye = add(c.eye, scale(f, input.forward * speed));
  eye = add(eye, scale(r, input.right * speed));
  eye = add(eye, [0, 0, input.up * speed]);
  return { eye, yawDeg, pitchDeg };
}

export const freePose = (c: FreeCamera): CameraPose => ({ eye: c.eye, look: add(c.eye, forward(c.yawDeg, c.pitchDeg)) });

/** The free camera that looks along a pose (a ride the viewer takes over by hand carries on from where it was). */
export function freeFrom(pose: CameraPose): FreeCamera {
  const dx = pose.look[0] - pose.eye[0], dy = pose.look[1] - pose.eye[1], dz = pose.look[2] - pose.eye[2];
  return { eye: pose.eye, yawDeg: (Math.atan2(dx, dy) / RAD + 360) % 360, pitchDeg: Math.atan2(dz, Math.hypot(dx, dy)) / RAD };
}

/**
 * The line a ride keeps on screen. The mark is always in it for a track: `observed`, `interpolated` or `extrapolated`.
 * A body of the document has no mark and the badge claims none. `extrapolated` is true when the picture rests on a
 * guess, so the viewer draws the badge as a warning.
 */
export function rideBadge(s: RideSubject, view: RideView): RideBadge {
  const parts = [view, s.label && s.label !== s.id ? `${s.label} (${s.id})` : s.id];
  if (s.mark) parts.push(s.mark);
  if (s.timing) parts.push(s.timing);
  if (s.source) parts.push(s.source);
  if (s.atMs !== undefined && Number.isFinite(s.atMs)) parts.push(timeOf(s.atMs, s.timing === "live"));
  const extrapolated = s.mark === "extrapolated";
  const caveat = !extrapolated ? null : s.propagated ? "the position is propagated from its element set" : "the position is a guess from the last fix";
  return { text: parts.join(" · "), extrapolated, caveat, live: s.timing === "live" };
}

/** What a ride keeps on screen: the line, and whether it rests on a guess (drawn as a warning, with its caveat). */
export interface RideBadge {
  readonly text: string;
  readonly extrapolated: boolean;
  /** The sentence after the line while the point is extrapolated; null when it is not. */
  readonly caveat: string | null;
  /** True only when the badge says `live`: the clock is real time and the source a live feed. */
  readonly live: boolean;
}

/** The instant in UTC: the time of day for a live picture, the date and time for a recorded one. */
function timeOf(ms: number, live: boolean): string {
  const iso = new Date(ms).toISOString();
  return live ? `${iso.slice(11, 19)} UTC` : `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;
}

/** A command as an agent's tool call states it, checked. Anything else is refused with the reason (nothing moves). */
export function readCameraCommand(raw: unknown): { ok: true; command: CameraCommand } | { ok: false; reason: string } {
  const o = raw as Record<string, unknown> | null;
  if (!o || typeof o !== "object") return { ok: false, reason: "a camera command is an object" };
  if (o.mode === "free") return { ok: true, command: { mode: "free" } };
  if (o.mode === "ride") {
    if (typeof o.target !== "string" || !o.target.trim()) return { ok: false, reason: "ride: target must name a track id or a unit" };
    if (!RIDE_VIEWS.includes(o.view as RideView)) return { ok: false, reason: "ride: view must be chase, cockpit or orbit" };
    return { ok: true, command: { mode: "ride", target: o.target.trim(), view: o.view as RideView } };
  }
  if (o.mode === "fly_to") {
    const to = o.to as Record<string, unknown> | null;
    if (o.jump !== undefined && typeof o.jump !== "boolean") return { ok: false, reason: "fly_to: jump must be true or false" };
    // `jump`: stand there at once, with no glide (a view that opens at its place: an embed's camera).
    const jump = o.jump === true ? { jump: true } : {};
    if (to && to.kind === "subject" && typeof to.id === "string" && to.id.trim()) return { ok: true, command: { mode: "fly_to", to: { kind: "subject", id: to.id.trim() }, ...jump } };
    if (to && to.kind === "place") {
      const { latDeg, lonDeg, heightM, headingDeg, pitchDeg, eyeM } = to;
      if (typeof latDeg !== "number" || !(latDeg >= -90 && latDeg <= 90)) return { ok: false, reason: "fly_to: latDeg must be a number from -90 to 90" };
      if (typeof lonDeg !== "number" || !(lonDeg >= -180 && lonDeg <= 180)) return { ok: false, reason: "fly_to: lonDeg must be a number from -180 to 180" };
      if (heightM !== undefined && typeof heightM !== "number") return { ok: false, reason: "fly_to: heightM must be a number" };
      if (headingDeg !== undefined && !(typeof headingDeg === "number" && Number.isFinite(headingDeg))) return { ok: false, reason: "fly_to: headingDeg must be a number (degrees clockwise from north)" };
      if (pitchDeg !== undefined && !(typeof pitchDeg === "number" && pitchDeg >= -90 && pitchDeg <= 90)) return { ok: false, reason: "fly_to: pitchDeg must be a number from -90 to 90" };
      if (eyeM !== undefined && !(typeof eyeM === "number" && eyeM > 0)) return { ok: false, reason: "fly_to: eyeM must be a height above the ground in metres, more than 0" };
      if ((pitchDeg !== undefined || eyeM !== undefined) && headingDeg === undefined) return { ok: false, reason: "fly_to: pitchDeg and eyeM stand at a viewpoint, which needs a headingDeg" };
      const view = headingDeg === undefined ? {} : { headingDeg, ...(pitchDeg === undefined ? {} : { pitchDeg }), ...(eyeM === undefined ? {} : { eyeM }) };
      return { ok: true, command: { mode: "fly_to", to: { kind: "place", latDeg, lonDeg, ...(heightM === undefined ? {} : { heightM }), ...view }, ...jump } };
    }
    return { ok: false, reason: "fly_to: to must be a place (latDeg, lonDeg) or a subject (a unit or track id)" };
  }
  return { ok: false, reason: "mode must be free, fly_to or ride" };
}

/**
 * THE CAMERA'S STATE across frames. A viewer applies each command it receives (`applyCommand`) and steps once a frame
 * (`stepCamera`); the Viewport only reads subjects and ground in and the pose out.
 */
export interface CameraState {
  readonly mode: "free" | "ride" | "fly_to";
  readonly pose: CameraPose;
  readonly free: FreeCamera;
  readonly target?: string;
  readonly view?: RideView;
  /** An orbit's angles, from its first frame on. */
  readonly orbit?: OrbitAngles;
  readonly to?: CameraPlace;
  /** A ride's pitch as the camera follows it (degrees, smoothed): unset until the first frame of a ride. */
  readonly pitchDeg?: number;
  /** A fly-to that jumps: seconds the ground under its place has been held (unset: the fly-to glides). */
  readonly jumpS?: number;
}

/** The subject as the camera sees it: with the smoothed pitch the camera has followed, not the instant one. */
export const followed = (s: RideSubject, state: Pick<CameraState, "pitchDeg">): RideSubject =>
  state.pitchDeg === undefined ? s : { ...s, pitchDeg: state.pitchDeg };

export function initialCamera(pose: CameraPose): CameraState {
  return { mode: "free", pose, free: freeFrom(pose) };
}

export function applyCommand(s: CameraState, c: CameraCommand): CameraState {
  if (c.mode === "free") return { mode: "free", pose: s.pose, free: freeFrom(s.pose) };
  if (c.mode === "ride") return { mode: "ride", pose: s.pose, free: s.free, target: c.target, view: c.view };
  return { mode: "fly_to", pose: s.pose, free: s.free, to: c.to, ...(c.jump ? { jumpS: 0 } : {}) };
}

/**
 * A person's drag while the camera orbits a ridden thing: the orbit moves by it and keeps riding, so a person can look
 * round a moving aircraft. Any other camera state is not an orbit: null, and the drag ends the ride as before.
 */
export function orbitByHand(s: CameraState, dAzDeg: number, dElDeg: number): CameraState | null {
  if (s.mode !== "ride" || s.view !== "orbit" || !s.orbit) return null;
  return { ...s, orbit: orbitBy(s.orbit, dAzDeg, dElDeg) };
}

/** What a frame needs to know of the world: who a subject is, where a place is, and the ground under the eye. */
export interface CameraWorld {
  subject(id: string): RideSubject | undefined;
  place(to: CameraPlace): Vec3 | undefined;
  /** The ground's height (the frame's up, m) under an east, north position, or undefined where it is not loaded. */
  groundUp(east: number, north: number): number | undefined;
}

export interface CameraFrame {
  readonly state: CameraState;
  /** The line kept on screen while a ride lasts, with the mark of the point it rests on; null when not riding. */
  readonly badge: RideBadge | null;
  /** Why the camera is not where it was told, said on screen (an unknown id, a place not in the frame), or null. */
  readonly notice: string | null;
}

const RIDE_RATE = 6;
const FLY_RATE = 1.5;
const ARRIVED_M = 1;
/**
 * A jump stands on the ground under its place for this long after the ground there is first held: the coarse tile that
 * comes first sets a summit lower than the finer ones after it, and the eye follows them up before the camera is free.
 */
export const JUMP_SETTLE_S = 2;

export function stepCamera(s: CameraState, world: CameraWorld, dtS: number, input?: FreeInput): CameraFrame {
  if (s.mode === "free") {
    if (!input) return { state: s, badge: null, notice: null };
    const free = stepFree(s.free, input, dtS);
    return { state: { ...s, free, pose: clearGround(freePose(free), world.groundUp(free.eye[0], free.eye[1])) }, badge: null, notice: null };
  }
  if (s.mode === "ride") {
    const subject = s.target ? world.subject(s.target) : undefined;
    if (!subject || !s.view) return { state: s, badge: null, notice: `cannot ride ${s.target ?? "nothing"}: it is not drawn now` };
    const orbit = s.view === "orbit" ? stepOrbit(s.orbit ?? startOrbit(subject), s.orbit ? dtS : 0) : undefined;
    // The first frame of a ride takes the thing's pitch whole; after it the camera follows with a lag.
    const want = subject.pitchDeg !== undefined && Number.isFinite(subject.pitchDeg) ? subject.pitchDeg : 0;
    const pitchDeg = s.pitchDeg === undefined ? want : smoothPitch(s.pitchDeg, want, dtS);
    const goal = ridePose(followed(subject, { pitchDeg }), s.view, orbit);
    const clear = clearGround(goal, world.groundUp(goal.eye[0], goal.eye[1]));
    const pose = glide(s.pose, clear, dtS, RIDE_RATE);
    return { state: { ...s, pose, free: freeFrom(pose), pitchDeg, ...(orbit ? { orbit } : {}) }, badge: rideBadge(subject, s.view), notice: null };
  }
  const at = s.to ? (s.to.kind === "subject" ? world.subject(s.to.id)?.enu : world.place(s.to)) : undefined;
  if (!at) return { state: s, badge: null, notice: `cannot fly to ${s.to?.kind === "subject" ? s.to.id : "that place"}: it is not in this view` };
  // A viewpoint stands at its place, as low as its eye; any other place is looked at from a standoff.
  // A viewpoint stands on the ground under it when the place is below it, so its look keeps its heading and pitch.
  const stand = s.to?.kind === "place" && s.to.headingDeg !== undefined ? s.to : null;
  const under = stand ? world.groundUp(at[0], at[1]) : undefined;
  const base: Vec3 = under !== undefined && under > at[2] ? [at[0], at[1], under] : at;
  const goal = stand ? standPose(base, stand.headingDeg!, stand.pitchDeg, stand.eyeM) : flyToPose(at);
  const clearance = stand ? Math.min(stand.eyeM ?? STANDING_EYE_M, MIN_CLEARANCE_M) : MIN_CLEARANCE_M;
  const clear = clearGround(goal, world.groundUp(goal.eye[0], goal.eye[1]), clearance);
  if (s.jumpS !== undefined) {
    // No glide: the eye is where the place puts it on the ground held now, and free once that ground has been held a while.
    const jumpS = s.jumpS + (!stand || under !== undefined ? dtS : 0);
    return { state: jumpS >= JUMP_SETTLE_S ? { mode: "free", pose: clear, free: freeFrom(clear) } : { ...s, pose: clear, free: freeFrom(clear), jumpS }, badge: null, notice: null };
  }
  const pose = glide(s.pose, clear, dtS, FLY_RATE);
  const arrived = eyeDistance(pose, clear) < ARRIVED_M;
  return { state: arrived ? { mode: "free", pose: clear, free: freeFrom(clear) } : { ...s, pose, free: freeFrom(pose) }, badge: null, notice: null };
}
