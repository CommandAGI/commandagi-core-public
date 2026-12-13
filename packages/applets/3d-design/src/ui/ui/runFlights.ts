/**
 * A RUN'S AIRCRAFT IN A GEOREFERENCED DOCUMENT'S FRAME (pure; docs/worlds-and-runs.md § a run's aircraft in the Matrix).
 *
 * A simulation scene flies its aircraft in its own tangent frame: x east, y north, z up (metres) from the entry's
 * `home`, the place on the Earth the scene's origin is (`{ lat, lon, alt_m }`; `alt_m` is an ORTHOMETRIC height, above
 * the geoid, NAVD 88 in the United States: the datum of the Matrix's terrain and frame, docs/worlds-and-runs.md §
 * heights and datums; an ellipsoid height is that plus the geoid's undulation). The run's `sim` stream records each
 * aircraft at each frame as `aircraft.<id>.x|y|z` and the quaternion `qx|qy|qz|qw` that turns the body's frame
 * (x forward, y left, z up) into the scene's (world/sim.js simLayout, sim-flight.js AIRCRAFT_FIELDS).
 *
 * The Matrix's frame is another tangent frame (`environment.georeference.origin`). A scene point goes into it exactly,
 * through ECEF: its home frame's basis out, the document's basis in. That is one rotation and one offset per
 * aircraft, so its attitude turns by the same rotation (the two frames' up axes differ by the angle between the two
 * places' plumb lines: 0.16 mrad a kilometre).
 */
import { enuBasis, geodeticToEnu, type GeoReference, type Geodetic } from "@commandagi/geo-core/geodesy";

type V3 = [number, number, number];
type Quat = [number, number, number, number];

/** A scene's aircraft entry, as much of it as places it on the Earth. */
export interface FlightAircraft {
  id: string;
  /** `alt_m`: metres above the geoid (orthometric), the heights of the Matrix's frame. */
  home: { lat: number; lon: number; alt_m: number };
}

/** One aircraft at one frame, in the document's frame. */
export interface FlightPose {
  id: string;
  /** Its centre of mass (mm). */
  position: V3;
  /** Body (x forward, y left, z up) → the document's ENU, `[x, y, z, w]`. */
  quaternion: Quat;
  /** Where it has been over the trail's window, oldest first and ending where it is (mm, xyz triples). */
  trail: number[];
  /** Degrees clockwise from north its nose points, and degrees above the horizon. */
  headingDeg: number;
  pitchDeg: number;
  airspeed: number;
  onGround: boolean;
}

/** How a scene's frame sits in the document's: p_doc = R p_scene + t (metres), and R as a quaternion. */
export interface SceneInFrame {
  R: number[];
  t: V3;
  q: Quat;
}

/** The trail is the last 30 s of the run's clock. */
export const TRAIL_S = 30;
/** At most this many points a trail: a run recorded faster than 10 Hz is thinned. */
const TRAIL_POINTS = 600;

const homeGeodetic = (h: FlightAircraft["home"]): Geodetic => ({ latDeg: h.lat, lonDeg: h.lon, heightM: h.alt_m });

/** The rotation and offset that carry a scene with this home into the frame at `origin` (exact, through ECEF). */
export function sceneInFrame(home: FlightAircraft["home"], origin: Geodetic): SceneInFrame {
  const h = enuBasis(home.lat, home.lon), o = enuBasis(origin.latDeg, origin.lonDeg);
  const from = [h.east, h.north, h.up], to = [o.east, o.north, o.up];
  // R[i][j] = to_i · from_j: the home frame's axis j as seen in the document's frame.
  const R: number[] = [];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R.push(to[i]![0] * from[j]![0] + to[i]![1] * from[j]![1] + to[i]![2] * from[j]![2]);
  const t = geodeticToEnu(homeGeodetic(home), origin) as V3;
  return { R, t: [t[0], t[1], t[2]], q: quatOfMatrix(R) };
}

/**
 * Where the home lies from the document's origin, and whether it is in the region the document's frame is claimed
 * valid over (`extentM`, the horizontal distance): the Matrix shows the runs of the worlds whose aircraft fly there.
 */
export function homeInRegion(home: FlightAircraft["home"], geo: GeoReference): { enu: V3; distanceM: number; inside: boolean } {
  const enu = geodeticToEnu(homeGeodetic(home), geo.origin) as V3;
  const distanceM = Math.hypot(enu[0], enu[1]);
  return { enu: [enu[0], enu[1], enu[2]], distanceM, inside: distanceM <= geo.extentM };
}

/**
 * Each aircraft at frame `index` of a run's `sim` stream (`fields[0]` is `t`, seconds), in the frame at `origin`,
 * with its trail over the last `trailS` seconds of the run's clock. An aircraft the frames carry no pose for is named in
 * `unmapped`, never dropped silently.
 */
export function flightPosesAt(
  fields: readonly string[],
  frames: readonly (readonly number[])[],
  index: number,
  aircraft: readonly FlightAircraft[],
  origin: Geodetic,
  { trailS = TRAIL_S }: { trailS?: number } = {},
): { t: number; poses: FlightPose[]; unmapped: string[] } {
  const at = Math.min(Math.max(0, Math.floor(index)), frames.length - 1);
  const now = frames[at];
  if (!now) return { t: 0, poses: [], unmapped: aircraft.map((a) => a.id) };
  const column = new Map(fields.map((f, i) => [f, i]));
  const t = now[0] ?? 0;
  let first = at;
  while (first > 0 && (frames[first - 1]![0] ?? -Infinity) >= t - trailS) first--;
  const stride = Math.max(1, Math.ceil((at - first + 1) / TRAIL_POINTS));
  const poses: FlightPose[] = [], unmapped: string[] = [];
  for (const a of aircraft) {
    const c = (k: string) => column.get(`aircraft.${a.id}.${k}`);
    const cols = ["x", "y", "z", "qx", "qy", "qz", "qw"].map(c);
    if (cols.some((i) => i === undefined)) {
      unmapped.push(a.id);
      continue;
    }
    const [x, y, z, qx, qy, qz, qw] = cols as number[];
    const frame = sceneInFrame(a.home, origin);
    const place = (row: readonly number[]): V3 => {
      const p = mul(frame.R, [row[x!]!, row[y!]!, row[z!]!]);
      return [(p[0] + frame.t[0]) * 1000, (p[1] + frame.t[1]) * 1000, (p[2] + frame.t[2]) * 1000];
    };
    const trail: number[] = [];
    for (let i = first; i < at; i += stride) trail.push(...place(frames[i]!));
    const position = place(now);
    trail.push(...position);
    const quaternion = normalised(qMul(frame.q, [now[qx!]!, now[qy!]!, now[qz!]!, now[qw!]!]));
    const nose = qRot(quaternion, [1, 0, 0]);
    const col = (k: string) => {
      const i = c(k);
      return i === undefined ? NaN : now[i]!;
    };
    poses.push({
      id: a.id,
      position,
      quaternion,
      trail,
      headingDeg: ((Math.atan2(nose[0], nose[1]) * 180) / Math.PI + 360) % 360,
      pitchDeg: (Math.asin(Math.max(-1, Math.min(1, nose[2]))) * 180) / Math.PI,
      airspeed: col("airspeed"),
      onGround: col("on_ground") > 0.5,
    });
  }
  return { t, poses, unmapped };
}

/** The frame at or before scene time `t` (s): a replay's playhead. */
export function frameAt(frames: readonly (readonly number[])[], t: number): number {
  let lo = 0, hi = frames.length - 1;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((frames[mid]![0] ?? 0) <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const mul = (R: number[], v: V3): V3 => [
  R[0]! * v[0] + R[1]! * v[1] + R[2]! * v[2],
  R[3]! * v[0] + R[4]! * v[1] + R[5]! * v[2],
  R[6]! * v[0] + R[7]! * v[1] + R[8]! * v[2],
];
const qMul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
function qRot(q: Quat, v: V3): V3 {
  const [x, y, z] = v;
  const tx = 2 * (q[1] * z - q[2] * y), ty = 2 * (q[2] * x - q[0] * z), tz = 2 * (q[0] * y - q[1] * x);
  return [x + q[3] * tx + q[1] * tz - q[2] * ty, y + q[3] * ty + q[2] * tx - q[0] * tz, z + q[3] * tz + q[0] * ty - q[1] * tx];
}
const normalised = (q: Quat): Quat => {
  const n = Math.hypot(...q) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
};
/** A rotation matrix (row-major) as a quaternion (Shepperd's method). */
function quatOfMatrix(m: number[]): Quat {
  const [a, b, c, d, e, f, g, h, k] = m as [number, number, number, number, number, number, number, number, number];
  const tr = a + e + k;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    return normalised([(h - f) / s, (c - g) / s, (d - b) / s, s / 4]);
  }
  if (a > e && a > k) {
    const s = Math.sqrt(1 + a - e - k) * 2;
    return normalised([s / 4, (b + d) / s, (c + g) / s, (h - f) / s]);
  }
  if (e > k) {
    const s = Math.sqrt(1 + e - a - k) * 2;
    return normalised([(b + d) / s, s / 4, (f + h) / s, (c - g) / s]);
  }
  const s = Math.sqrt(1 + k - a - e) * 2;
  return normalised([(c + g) / s, (f + h) / s, s / 4, (d - b) / s]);
}
