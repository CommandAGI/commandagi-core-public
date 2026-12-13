// KINEMATIC TRACKS: where to DRAW a moving thing at an instant, and what that drawn point rests on.
//
// `track.ts` answers what a record says (`positionAt`: observed, interpolated or unknown, never extrapolated). A live
// picture needs one more answer: the thing is drawn every frame, between polls and across gaps. This module gives it,
// and marks every drawn point with what it rests on, so an extrapolation is never presented as an observation:
//
//   observed      the drawn instant is a fix's own instant
//   interpolated  between two fixes no further apart than the policy's bracket
//   extrapolated  dead-reckoned past the newest fix it rests on (or, for a satellite, propagated from its elements)
//
// The picture is drawn one poll interval behind real time (`delayMs`), so the newest fix is usually ahead of the drawn
// instant and motion is interpolated. Past the newest fix the thing is dead-reckoned along its reported ground speed,
// track and vertical rate; after `fadeAfterMs` of extrapolation it fades, and after `staleAfterMs` it is not drawn.
// Heights are held to the ground where that applies: a vessel at sea level, an aircraft never below the terrain.
// (docs/worlds-and-runs.md § the Matrix's live tracks.)

import { ecefToGeodetic } from "./geodesy.js";
import type { GeoObservation } from "./observation.js";
import { satelliteEcefAt, type Sgp4 } from "./sgp4.js";
import { greatCircleDistanceM, greatCircleInterpolator, initialBearingDeg, interpolateGreatCircle, normalizeLon, WGS84_MEAN_RADIUS_M } from "./wgs84.js";

/** A mover the Matrix draws as a track. A `vehicle` is a ground vehicle (a car, a bus, a rover): it is held on the ground. */
export type TrackKind = "aircraft" | "vessel" | "satellite" | "vehicle";
export type DrawnMark = "observed" | "interpolated" | "extrapolated";

/** One observed fix of a moving thing, in SI units. `heightM` is above mean sea level (the terrain tiles' datum). */
export interface KinematicFix {
  readonly at: number;
  readonly latDeg: number;
  readonly lonDeg: number;
  readonly heightM?: number;
  readonly onGround?: boolean;
  readonly groundSpeedMps?: number;
  /** Course over ground, degrees clockwise from true north. */
  readonly trackDeg?: number;
  readonly verticalRateMps?: number;
  /** The observation this fix is, so a drawn point can be walked back to its record. */
  readonly observationId: string;
}

/** How a kind of track is drawn. Every bound is in milliseconds. */
export interface MotionPolicy {
  /** How far behind real time the picture is drawn: one poll interval of the source. */
  readonly delayMs: number;
  /** Two fixes further apart than this are a gap: the thing is dead-reckoned from the earlier one, not lined up. */
  readonly maxBracketMs: number;
  /** Extrapolation this long past the newest fix is drawn at full strength. */
  readonly fadeAfterMs: number;
  /** The stale bound: past it the track is not drawn. Between `fadeAfterMs` and this it fades to nothing. */
  readonly staleAfterMs: number;
}

const S = 1000, MIN = 60 * S, DAY = 24 * 60 * MIN;

/**
 * Each kind's policy for a source polled every `pollMs` (a satellite's elements are not polled: `pollMs` is ignored).
 * An airliner covers 7.5 km in 30 s, so extrapolation fades after 30 s and is gone after 90 s. A vessel at 10 kn
 * covers 1.5 km in 5 min. An element set degrades by about a kilometre a day from its epoch.
 */
export function motionPolicy(kind: TrackKind, pollMs: number): MotionPolicy {
  if (!(pollMs > 0) && kind !== "satellite") throw new Error(`motionPolicy: pollMs must be > 0 (got ${pollMs})`);
  switch (kind) {
    case "aircraft":
      return { delayMs: pollMs, maxBracketMs: Math.max(60 * S, 4 * pollMs), fadeAfterMs: 30 * S, staleAfterMs: 90 * S };
    case "vessel":
      return { delayMs: pollMs, maxBracketMs: Math.max(10 * MIN, 4 * pollMs), fadeAfterMs: 5 * MIN, staleAfterMs: 15 * MIN };
    case "vehicle":
      return { delayMs: pollMs, maxBracketMs: Math.max(2 * MIN, 4 * pollMs), fadeAfterMs: 20 * S, staleAfterMs: 60 * S };
    case "satellite":
      return { delayMs: 0, maxBracketMs: 0, fadeAfterMs: 3 * DAY, staleAfterMs: 14 * DAY };
  }
}

/**
 * The policy of a satellite drawn from sampled positions (a recording of where it was, with no element set): lined up
 * between two samples up to 10 minutes apart (a low orbit covers about 4 500 km in that time, on a great circle to
 * within the Earth's turn under it), and dead-reckoned past the newest for one minute at most.
 */
export function sampledSatellitePolicy(pollMs: number): MotionPolicy {
  return { delayMs: 0, maxBracketMs: Math.max(10 * MIN, 4 * pollMs), fadeAfterMs: 20 * S, staleAfterMs: 60 * S };
}

/** The ground's height (m above mean sea level) at a place, or undefined where it is not known. */
export type GroundAt = (latDeg: number, lonDeg: number) => number | undefined;

export interface DrawnPoint {
  readonly latDeg: number;
  readonly lonDeg: number;
  readonly heightM: number;
  /** Degrees clockwise from true north, or null when nothing says which way it points. */
  readonly headingDeg: number | null;
  readonly mark: DrawnMark;
  /** How far the drawn instant is past what it rests on (ms): 0 unless `mark` is `extrapolated`. */
  readonly extrapolatedMs: number;
  /** 1, falling to 0 between the policy's `fadeAfterMs` and `staleAfterMs` of extrapolation. */
  readonly opacity: number;
  /** The fixes it rests on (one or two observation ids; none for a satellite). */
  readonly restsOn: readonly string[];
  /** Set when the height was held to the ground rather than taken from the fix. */
  readonly heightHeld?: "terrain" | "sea-level";
  /**
   * Degrees above the horizon the track climbs along its path (a descent is negative): the vertical rate over the ground
   * speed, from the recorded fixes. Absent while the fixes give no speed or no vertical rate (a satellite, a vessel, a
   * thing on the ground).
   */
  readonly pitchDeg?: number;
}

/** Under this ground speed a thing is taxiing or hovering, and its path says nothing of the way it points. */
const MIN_PITCH_SPEED_MPS = 15;

/** The flight-path angle (degrees above the horizon) of a climb of `verticalRateMps` at `groundSpeedMps`; undefined when too slow to say. */
export function pathPitchDeg(verticalRateMps: number, groundSpeedMps: number): number | undefined {
  if (!(groundSpeedMps >= MIN_PITCH_SPEED_MPS) || !Number.isFinite(verticalRateMps)) return undefined;
  return (Math.atan2(verticalRateMps, groundSpeedMps) * 180) / Math.PI;
}

export type TrackDraw =
  | { readonly drawn: true; readonly point: DrawnPoint }
  | { readonly drawn: false; readonly reason: "no-fixes" | "before-first-fix" | "stale" | "no-height"; readonly detail: string };

/** The point `distanceM` along `bearingDeg` from a place, on the mean sphere (dead reckoning over seconds to minutes). */
export function destinationPoint(latDeg: number, lonDeg: number, bearingDeg: number, distanceM: number): { latDeg: number; lonDeg: number } {
  const δ = distanceM / WGS84_MEAN_RADIUS_M, θ = (bearingDeg * Math.PI) / 180;
  const φ1 = (latDeg * Math.PI) / 180, λ1 = (lonDeg * Math.PI) / 180;
  const sinφ2 = Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ);
  const φ2 = Math.asin(Math.max(-1, Math.min(1, sinφ2)));
  const λ2 = λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * sinφ2);
  return { latDeg: (φ2 * 180) / Math.PI, lonDeg: normalizeLon((λ2 * 180) / Math.PI) };
}

/**
 * Hold a height to the ground. A vessel is at sea level, a ground vehicle on the terrain. An aircraft on the ground is at the terrain's height, and one
 * in the air is never below it. A satellite's height is its own. An aircraft in the air with no height cannot be drawn:
 * null.
 */
export function holdHeight(
  kind: TrackKind,
  heightM: number | undefined,
  onGround: boolean,
  ground: number | undefined,
): { heightM: number; held?: "terrain" | "sea-level" } | null {
  if (kind === "vessel") return { heightM: 0, held: "sea-level" };
  if (kind === "satellite") return heightM === undefined ? null : { heightM };
  // A ground vehicle stands on the ground wherever the ground is known, whatever height its fix says.
  if (kind === "vehicle") return ground !== undefined ? { heightM: ground, held: "terrain" } : heightM === undefined ? null : { heightM };
  if (onGround) {
    if (ground !== undefined) return { heightM: ground, held: "terrain" };
    return heightM === undefined ? null : { heightM };
  }
  if (heightM === undefined) return null;
  if (ground !== undefined && heightM < ground) return { heightM: ground, held: "terrain" };
  return { heightM };
}

function fade(extrapolatedMs: number, policy: MotionPolicy): number {
  if (extrapolatedMs <= policy.fadeAfterMs) return 1;
  return Math.max(0, 1 - (extrapolatedMs - policy.fadeAfterMs) / (policy.staleAfterMs - policy.fadeAfterMs));
}

const pt = (f: KinematicFix) => ({ lat: f.latDeg, lon: f.lonDeg });

/**
 * The way the great circle from `a` to `b` runs at fraction `f` (degrees clockwise from north): the bearing of a short
 * chord about the point. A chord across a pole keeps a bearing, where the bearing from the pole itself has none.
 */
export function headingAlongArc(a: { lat: number; lon: number }, b: { lat: number; lon: number }, f: number): number {
  const along = greatCircleInterpolator(a, b);
  const h = 1e-4;
  return initialBearingDeg(along(Math.max(0, f - h)), along(Math.min(1, f + h)));
}

/** A fix's velocity: as reported, else from the fix before it (inside the bracket), else none. */
function velocityOf(f: KinematicFix, prev: KinematicFix | undefined, policy: MotionPolicy): { speed: number; track: number | null; vr: number } {
  const derived = prev && f.at > prev.at && f.at - prev.at <= policy.maxBracketMs ? prev : undefined;
  const dt = derived ? (f.at - derived.at) / 1000 : 0;
  const speed = f.groundSpeedMps ?? (derived ? greatCircleDistanceM(pt(derived), pt(f)) / dt : 0);
  const track = f.trackDeg ?? (derived && speed > 0 ? initialBearingDeg(pt(derived), pt(f)) : null);
  const vr =
    f.verticalRateMps ??
    (derived && derived.heightM !== undefined && f.heightM !== undefined ? (f.heightM - derived.heightM) / dt : 0);
  return { speed, track, vr };
}

/**
 * Where to draw a track of `kind` at `drawAt` (unix ms; the caller passes real time minus `policy.delayMs`), from its
 * fixes in any order. `groundAt` gives the terrain under a point, where it is known. A satellite with an element set is
 * `drawSatellite`'s; one known only by sampled positions is drawn here, under `sampledSatellitePolicy`.
 *
 * Between two fixes the point moves on the great circle between them, so across the antimeridian and over a pole it
 * takes the short way, never the way round the map. Its heading is the way that circle runs at the point, not at the
 * first fix: along a satellite's thousands of kilometres between samples the heading turns with the arc.
 */
export function drawTrack(
  kind: TrackKind,
  fixes: readonly KinematicFix[],
  drawAt: number,
  policy: MotionPolicy,
  groundAt?: GroundAt,
): TrackDraw {
  if (fixes.length === 0) return { drawn: false, reason: "no-fixes", detail: "no fixes" };
  const sorted = [...fixes].sort((a, b) => a.at - b.at);
  const first = sorted[0]!;
  if (drawAt < first.at)
    return { drawn: false, reason: "before-first-fix", detail: `the first fix is at ${first.at}, after ${drawAt}` };
  // The newest fix at or before the drawn instant, and the one after it.
  let i = 0;
  while (i + 1 < sorted.length && sorted[i + 1]!.at <= drawAt) i++;
  const a = sorted[i]!, b = sorted[i + 1];

  const place = (latDeg: number, lonDeg: number, heightM: number | undefined, onGround: boolean) =>
    holdHeight(kind, heightM, onGround, groundAt?.(latDeg, lonDeg));

  if (a.at === drawAt) {
    const held = place(a.latDeg, a.lonDeg, a.heightM, a.onGround === true);
    if (!held) return { drawn: false, reason: "no-height", detail: `${a.observationId} reports no height` };
    const v = a.onGround === true ? undefined : velocityOf(a, sorted[i - 1], policy);
    const pitch = v && pathPitchDeg(v.vr, v.speed);
    return {
      drawn: true,
      point: {
        latDeg: a.latDeg, lonDeg: a.lonDeg, heightM: held.heightM, headingDeg: a.trackDeg ?? null, mark: "observed",
        extrapolatedMs: 0, opacity: 1, restsOn: [a.observationId], ...(held.held ? { heightHeld: held.held } : {}),
        ...(pitch !== undefined ? { pitchDeg: pitch } : {}),
      },
    };
  }

  if (b && b.at - a.at <= policy.maxBracketMs) {
    const f = (drawAt - a.at) / (b.at - a.at);
    const p = interpolateGreatCircle(pt(a), pt(b), f);
    const h = a.heightM !== undefined && b.heightM !== undefined ? a.heightM + (b.heightM - a.heightM) * f : (a.heightM ?? b.heightM);
    const held = place(p.lat, p.lon, h, a.onGround === true && b.onGround === true);
    if (!held) return { drawn: false, reason: "no-height", detail: `${a.observationId} and ${b.observationId} report no height` };
    const span = greatCircleDistanceM(pt(a), pt(b));
    const moved = span > 1;
    // The rates the fixes report (their heights are quantised to 25 ft), else the height gained over the time between them.
    const dtS = (b.at - a.at) / 1000;
    const reported = a.verticalRateMps !== undefined && b.verticalRateMps !== undefined ? (a.verticalRateMps + b.verticalRateMps) / 2 : (a.verticalRateMps ?? b.verticalRateMps);
    const climbing = a.onGround === true && b.onGround === true ? undefined
      : reported ?? (a.heightM !== undefined && b.heightM !== undefined ? (b.heightM - a.heightM) / dtS : undefined);
    const pitch = climbing === undefined ? undefined : pathPitchDeg(climbing, a.groundSpeedMps !== undefined && b.groundSpeedMps !== undefined ? (a.groundSpeedMps + b.groundSpeedMps) / 2 : span / dtS);
    return {
      drawn: true,
      point: {
        latDeg: p.lat, lonDeg: p.lon, heightM: held.heightM,
        headingDeg: moved ? headingAlongArc(pt(a), pt(b), f) : (a.trackDeg ?? null), mark: "interpolated",
        extrapolatedMs: 0, opacity: 1, restsOn: [a.observationId, b.observationId], ...(held.held ? { heightHeld: held.held } : {}),
        ...(pitch !== undefined ? { pitchDeg: pitch } : {}),
      },
    };
  }

  // Past the newest fix, or inside a gap wider than the bracket: dead reckoning from `a`, bounded.
  const extrapolatedMs = drawAt - a.at;
  if (extrapolatedMs > policy.staleAfterMs)
    return {
      drawn: false,
      reason: "stale",
      detail: `${extrapolatedMs} ms past its newest fix ${a.observationId}, beyond the ${policy.staleAfterMs} ms bound`,
    };
  const v = velocityOf(a, sorted[i - 1], policy);
  const dt = extrapolatedMs / 1000;
  const p = v.track === null || v.speed === 0 ? { latDeg: a.latDeg, lonDeg: a.lonDeg } : destinationPoint(a.latDeg, a.lonDeg, v.track, v.speed * dt);
  const held = place(p.latDeg, p.lonDeg, a.heightM === undefined ? undefined : a.heightM + v.vr * dt, a.onGround === true);
  if (!held) return { drawn: false, reason: "no-height", detail: `${a.observationId} reports no height` };
  const pitch = a.onGround === true ? undefined : pathPitchDeg(v.vr, v.speed);
  return {
    drawn: true,
    point: {
      latDeg: p.latDeg, lonDeg: p.lonDeg, heightM: held.heightM, headingDeg: v.track, mark: "extrapolated",
      extrapolatedMs, opacity: fade(extrapolatedMs, policy), restsOn: [a.observationId], ...(held.held ? { heightHeld: held.held } : {}),
      ...(pitch !== undefined ? { pitchDeg: pitch } : {}),
    },
  };
}

/**
 * Where to draw a satellite at `drawAt`: propagated by SGP4 from its element set, so always `extrapolated`, by the
 * distance in time from the elements' epoch. Past the stale bound (or when SGP4 refuses) it is not drawn.
 */
export function drawSatellite(prop: Sgp4, drawAt: number, policy: MotionPolicy): TrackDraw {
  const extrapolatedMs = Math.abs(drawAt - prop.tle.epochMs);
  if (extrapolatedMs > policy.staleAfterMs)
    return {
      drawn: false,
      reason: "stale",
      detail: `element set ${prop.tle.catalogNumber} is ${Math.round(extrapolatedMs / DAY)} days from its epoch, beyond the ${policy.staleAfterMs / DAY}-day bound`,
    };
  let here, ahead;
  try {
    here = ecefToGeodetic(satelliteEcefAt(prop, drawAt));
    ahead = ecefToGeodetic(satelliteEcefAt(prop, drawAt + 1000));
  } catch (e) {
    return { drawn: false, reason: "stale", detail: e instanceof Error ? e.message : String(e) };
  }
  return {
    drawn: true,
    point: {
      latDeg: here.latDeg, lonDeg: here.lonDeg, heightM: here.heightM,
      headingDeg: initialBearingDeg({ lat: here.latDeg, lon: here.lonDeg }, { lat: ahead.latDeg, lon: ahead.lonDeg }),
      mark: "extrapolated", extrapolatedMs, opacity: fade(extrapolatedMs, policy), restsOn: [],
    },
  };
}

// ─── Observations → tracks ───────────────────────────────────────────────────

/** A satellite's element set, as its source published it (two lines and the name line). */
export interface ElementSet {
  readonly name?: string;
  readonly line1: string;
  readonly line2: string;
}

/** One entity's fixes, oldest first, with its label and (for a satellite) its newest element set. */
export interface ObservedTrack {
  /** The entity, as the source names it (`icao24:a1b2c3`, `mmsi:366985270`, `norad:25544`). */
  readonly id: string;
  readonly label?: string;
  readonly fixes: readonly KinematicFix[];
  readonly elements?: ElementSet;
}

const FT = 0.3048;
const KT = 1852 / 3600;

const numAttr = (o: GeoObservation, key: string): number | undefined => {
  const v = o.attributes?.[key]?.value;
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
};
const strAttr = (o: GeoObservation, key: string): string | undefined => {
  const v = o.attributes?.[key]?.value;
  return typeof v === "string" && v.length > 0 ? v : undefined;
};

/**
 * One observation as a fix in SI units. An aircraft's height is its GNSS height when it broadcasts one, else its
 * pressure altitude: both are within tens of metres of a height above mean sea level at the Matrix's scale, and the
 * viewer holds either above the terrain. A vessel reports no height (it is held at sea level).
 */
export function fixOfObservation(o: GeoObservation): KinematicFix | null {
  if (!o.position) return null;
  const ft = numAttr(o, "geometricAltitudeFt") ?? numAttr(o, "pressureAltitudeFt");
  const kt = numAttr(o, "groundSpeedKt");
  const track = numAttr(o, "trackDeg");
  const fpm = numAttr(o, "verticalRateFpm");
  return {
    at: o.occurredAt,
    latDeg: o.position.point.lat,
    lonDeg: o.position.point.lon,
    ...(ft !== undefined ? { heightM: ft * FT } : {}),
    ...(o.attributes?.onGround?.value === true ? { onGround: true } : {}),
    ...(kt !== undefined ? { groundSpeedMps: kt * KT } : {}),
    ...(track !== undefined ? { trackDeg: track } : {}),
    ...(fpm !== undefined ? { verticalRateMps: (fpm * FT) / 60 } : {}),
    observationId: o.observationId,
  };
}

/**
 * Observations (in any order, repeats allowed: a carried frame repeats the frame it carried from) as one track per
 * entity, sorted by id. A fix is kept from `since` on (unix ms; all when absent), and a track with none left is dropped.
 * The label is the newest callsign, vessel name or satellite name; a satellite's elements are its newest observation's.
 */
export function tracksOfObservations(observations: readonly GeoObservation[], since = -Infinity): ObservedTrack[] {
  const byEntity = new Map<string, { label?: string; newest: number; elements?: ElementSet; fixes: Map<string, KinematicFix> }>();
  for (const o of observations) {
    if (!o.entity) continue;
    const fix = fixOfObservation(o);
    if (!fix) continue;
    const t = byEntity.get(o.entity.id) ?? { newest: -Infinity, fixes: new Map<string, KinematicFix>() };
    t.fixes.set(fix.observationId, fix);
    if (fix.at >= t.newest) {
      t.newest = fix.at;
      const label = strAttr(o, "callsign") ?? strAttr(o, "vesselName") ?? strAttr(o, "name");
      if (label) t.label = label;
      const line1 = strAttr(o, "tleLine1"), line2 = strAttr(o, "tleLine2");
      if (line1 && line2) t.elements = { ...(strAttr(o, "name") ? { name: strAttr(o, "name")! } : {}), line1, line2 };
    }
    byEntity.set(o.entity.id, t);
  }
  const out: ObservedTrack[] = [];
  for (const [id, t] of byEntity) {
    if (t.newest < since) continue;
    const fixes = [...t.fixes.values()].filter((f) => f.at >= since).sort((a, b) => a.at - b.at);
    out.push({ id, ...(t.label ? { label: t.label } : {}), fixes, ...(t.elements ? { elements: t.elements } : {}) });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}
