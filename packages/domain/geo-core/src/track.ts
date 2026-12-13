/**
 * **A TRACK — an entity's path over time, as a function of its observations.**
 *
 * ## The two things this module refuses
 *
 * **1. It will not average two sources into one confident point.** {@link fusePosition} takes the
 * competing claims and returns either `resolved` (they agree, within their own stated uncertainty)
 * or `unresolved` (they do not) — and `unresolved` carries every claim with its lineage intact. The
 * shortcut this replaces is an inverse-variance weighted mean, which is correct when the errors are
 * independent and Gaussian and is a fabrication when they are not: two AIS feeds relaying the same
 * transponder are one measurement counted twice, and a spoofed position averaged with a real one
 * produces a point where nothing has ever been. A substrate cannot tell those apart, so it must not
 * pretend to.
 *
 * **2. It will not interpolate silently.** {@link positionAt} answers with a tagged variant —
 * `observed`, `interpolated` or `unknown` — and `unknown` is the answer whenever the gap around the
 * requested time exceeds the caller's declared `maxGapMs`. A track with a nine-hour hole in it is
 * not a smooth line, and drawing one is how a vessel appears to have sailed through an island.
 *
 * ## A track never loses lineage
 *
 * Every {@link TrackPoint} carries its `observationId`, its `sourceId` and its grade. So does every
 * claim inside an `unresolved` fuse. The point of the whole structure is that any pixel on any map
 * can be walked back to the exact frame of the exact stream that produced it.
 */

import type { GeoEntityRef } from "./entity.js";
import { formatGeoEntityRef, sameEntity } from "./entity.js";
import type { GeoObservation, PositionUncertainty, ValueGrade } from "./observation.js";
import type { GeoPoint } from "./wgs84.js";
import { greatCircleDistanceM, initialBearingDeg, interpolateGreatCircle } from "./wgs84.js";

// ─── Points ──────────────────────────────────────────────────────────────────

/** One position on a track, with the observation it came from. Lineage is not optional. */
export interface TrackPoint {
  readonly at: number;
  readonly point: GeoPoint;
  readonly uncertainty: PositionUncertainty;
  readonly observationId: string;
  readonly sourceId: string;
  readonly grade: ValueGrade;
}

/** A stretch of time in which the track has no observations. */
export interface TrackGap {
  readonly from: number;
  readonly to: number;
  readonly durationMs: number;
}

/**
 * AN ENTITY'S PATH.
 *
 * `sources` is every source that contributed a point, in first-seen order, and it is a field rather
 * than a derivation so that a track handed to a renderer can be credited without also handing over
 * the observations.
 */
export interface GeoTrack {
  readonly entity: GeoEntityRef;
  readonly points: readonly TrackPoint[];
  readonly sources: readonly string[];
  /** Gaps longer than the `gapThresholdMs` the track was built with. */
  readonly gaps: readonly TrackGap[];
  /** The threshold those gaps were measured against. Carried so a consumer can see the assumption. */
  readonly gapThresholdMs: number;
}

/**
 * Build a track from observations.
 *
 * Observations for a DIFFERENT entity are a programming error, not a filter: passing them would mean
 * the caller believes they are about this entity, and quietly dropping them produces a track that is
 * missing points nobody can find. So it throws.
 *
 * Positionless observations are skipped without complaint — an AIS frame carrying only a draught
 * update is a legitimate observation of this entity that contributes nothing to its path.
 */
export function buildTrack(
  entity: GeoEntityRef,
  observations: readonly GeoObservation[],
  gapThresholdMs: number,
): GeoTrack {
  if (!(gapThresholdMs > 0)) {
    throw new Error(`buildTrack: gapThresholdMs must be > 0 (got ${gapThresholdMs})`);
  }
  const points: TrackPoint[] = [];
  const sources: string[] = [];
  const seenSources = new Set<string>();
  for (const o of observations) {
    if (!o.entity || !sameEntity(o.entity, entity)) {
      throw new Error(
        `buildTrack: observation ${o.observationId} is correlated to ` +
          `${o.entity ? formatGeoEntityRef(o.entity) : "nothing"}, not ${formatGeoEntityRef(entity)}`,
      );
    }
    if (!o.position) continue;
    points.push({
      at: o.occurredAt,
      point: o.position.point,
      uncertainty: o.position.uncertainty,
      observationId: o.observationId,
      sourceId: o.provenance.sourceId,
      grade: o.grade,
    });
    if (!seenSources.has(o.provenance.sourceId)) {
      seenSources.add(o.provenance.sourceId);
      sources.push(o.provenance.sourceId);
    }
  }
  points.sort((a, b) => a.at - b.at || a.observationId.localeCompare(b.observationId));

  const gaps: TrackGap[] = [];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const cur = points[i]!;
    const d = cur.at - prev.at;
    if (d > gapThresholdMs) gaps.push({ from: prev.at, to: cur.at, durationMs: d });
  }
  return { entity, points, sources, gaps, gapThresholdMs };
}

// ─── Reading a position off a track ──────────────────────────────────────────

/**
 * WHERE WAS IT AT TIME `t`?
 *
 * `unknown` is a real answer with a stated reason, never an empty track or a nearest-point guess.
 */
export type PositionAnswer =
  | {
      readonly kind: "observed";
      readonly point: GeoPoint;
      readonly uncertainty: PositionUncertainty;
      readonly from: TrackPoint;
    }
  | {
      readonly kind: "interpolated";
      readonly point: GeoPoint;
      /** Inflated by half the bracket's span — an interpolated point is less certain than either end. */
      readonly uncertainty: PositionUncertainty;
      readonly between: readonly [TrackPoint, TrackPoint];
    }
  | { readonly kind: "unknown"; readonly reason: string };

/**
 * Read a position off a track at an instant.
 *
 * An exact timestamp match answers `observed`. A time bracketed by two points closer together than
 * `maxGapMs` answers `interpolated` along the great circle, with the uncertainty INFLATED by half
 * the bracket's ground distance — because an interpolated point is a guess whose error grows with
 * the span it spans, and reporting the endpoint's uncertainty would claim precision the
 * interpolation does not have.
 *
 * Everything else — before the first point, after the last, or inside a gap — answers `unknown`.
 * Extrapolation is not offered at any tolerance: a stale last-known position rendered at the current
 * time is the single most common way a geo display lies, and there is no parameter that makes it
 * honest.
 */
export function positionAt(track: GeoTrack, at: number, maxGapMs: number): PositionAnswer {
  if (!(maxGapMs > 0)) throw new Error(`positionAt: maxGapMs must be > 0 (got ${maxGapMs})`);
  const pts = track.points;
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) return { kind: "unknown", reason: "track has no positioned observations" };
  if (at < first.at) {
    return { kind: "unknown", reason: `t=${at} precedes the first observation at ${first.at}; no extrapolation` };
  }
  if (at > last.at) {
    return { kind: "unknown", reason: `t=${at} follows the last observation at ${last.at}; no extrapolation` };
  }
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    if (p.at === at) return { kind: "observed", point: p.point, uncertainty: p.uncertainty, from: p };
    if (p.at > at) {
      const prev = pts[i - 1]!;
      const span = p.at - prev.at;
      if (span > maxGapMs) {
        return {
          kind: "unknown",
          reason: `t=${at} falls in a ${span} ms gap between ${prev.at} and ${p.at}, wider than maxGapMs=${maxGapMs}`,
        };
      }
      const f = (at - prev.at) / span;
      const groundM = greatCircleDistanceM(prev.point, p.point);
      const inflation = groundM / 2;
      return {
        kind: "interpolated",
        point: interpolateGreatCircle(prev.point, p.point, f),
        uncertainty: {
          horizontalM: Math.max(prev.uncertainty.horizontalM, p.uncertainty.horizontalM) + inflation,
        },
        between: [prev, p],
      };
    }
  }
  return { kind: "unknown", reason: "unreachable: t is within bounds but no bracket was found" };
}

/** Total ground distance along the track, metres. Gaps are included — they are still travelled. */
export function trackLengthM(track: GeoTrack): number {
  let total = 0;
  for (let i = 1; i < track.points.length; i++) {
    total += greatCircleDistanceM(track.points[i - 1]!.point, track.points[i]!.point);
  }
  return total;
}

/**
 * Ground speed between two consecutive points, m/s, or `null` when it is not defined.
 *
 * `null` rather than `Infinity` or `0` for a zero-duration leg: two observations sharing a timestamp
 * do not describe a movement, and any number returned there is invented.
 */
export function legSpeedMps(track: GeoTrack, i: number): number | null {
  const a = track.points[i];
  const b = track.points[i + 1];
  if (!a || !b) return null;
  const dt = (b.at - a.at) / 1000;
  if (dt <= 0) return null;
  return greatCircleDistanceM(a.point, b.point) / dt;
}

/** Course over ground for a leg, degrees from true north, or `null` when the two points coincide. */
export function legBearingDeg(track: GeoTrack, i: number): number | null {
  const a = track.points[i];
  const b = track.points[i + 1];
  if (!a || !b) return null;
  if (a.point.lat === b.point.lat && a.point.lon === b.point.lon) return null;
  return initialBearingDeg(a.point, b.point);
}

// ─── Fusion, and its refusal ─────────────────────────────────────────────────

/** One source's claim about where an entity was, as fusion sees it. */
export interface PositionClaim {
  readonly sourceId: string;
  readonly observationId: string;
  readonly at: number;
  readonly point: GeoPoint;
  readonly uncertainty: PositionUncertainty;
  readonly grade: ValueGrade;
}

/**
 * THE RESULT OF ASKING SEVERAL SOURCES WHERE SOMETHING IS.
 *
 * `unresolved` is not an error. It is the correct description of a world in which two instruments
 * disagree, and it carries every claim so a caller can render both, escalate, or wait.
 */
export type PositionFusion =
  | {
      readonly kind: "resolved";
      readonly point: GeoPoint;
      readonly uncertainty: PositionUncertainty;
      /** Every claim that agreed, in the order given. Lineage survives the fuse. */
      readonly lineage: readonly PositionClaim[];
    }
  | {
      readonly kind: "unresolved";
      readonly reason: string;
      /** Every competing claim, intact. Nothing was dropped and nothing was averaged. */
      readonly claims: readonly PositionClaim[];
      /** The worst pairwise separation, metres, and the pair that produced it. */
      readonly maxSeparationM: number;
      readonly disagreeing: readonly [string, string];
    };

/** How {@link fusePosition} decides whether claims agree. Explicit; no defaults. */
export interface FusionPolicy {
  /**
   * Claims agree when their separation is within `sigmaMultiple` combined sigmas of each other.
   * `2` is the conventional 95% two-sided reading; it is a caller's choice, not this module's.
   */
  readonly sigmaMultiple: number;
  /** An absolute floor added to the combined sigma, for sources that understate their error. */
  readonly minAgreementM: number;
  /** Claims further apart in time than this are not comparable at all. */
  readonly maxTimeSkewMs: number;
}

/**
 * DO THESE CLAIMS DESCRIBE ONE POSITION?
 *
 * Agreement is pairwise and total: every pair must be within `sigmaMultiple × √(σᵢ² + σⱼ²) +
 * minAgreementM` of each other. One disagreeing pair makes the whole set `unresolved` — a
 * majority-vote variant was considered and rejected, because three feeds relaying one spoofed
 * transponder out-vote one honest receiver, and the substrate has no way to know which is which.
 *
 * When they DO agree, the fused point is the inverse-variance weighted mean — which is the correct
 * estimator precisely because agreement within stated uncertainty is the condition under which the
 * independence assumption is not being violated in a way this function can detect. The lineage rides
 * along either way.
 */
export function fusePosition(claims: readonly PositionClaim[], policy: FusionPolicy): PositionFusion {
  if (!(policy.sigmaMultiple > 0)) throw new Error("fusePosition: sigmaMultiple must be > 0");
  if (policy.minAgreementM < 0) throw new Error("fusePosition: minAgreementM must be >= 0");
  if (!(policy.maxTimeSkewMs >= 0)) throw new Error("fusePosition: maxTimeSkewMs must be >= 0");
  const first = claims[0];
  if (!first) {
    return {
      kind: "unresolved",
      reason: "no claims",
      claims,
      maxSeparationM: 0,
      disagreeing: ["", ""],
    };
  }
  if (claims.length === 1) {
    return { kind: "resolved", point: first.point, uncertainty: first.uncertainty, lineage: claims };
  }

  let maxSeparationM = 0;
  let disagreeing: [string, string] = ["", ""];
  let reason = "";
  for (let i = 0; i < claims.length; i++) {
    for (let j = i + 1; j < claims.length; j++) {
      const a = claims[i]!;
      const b = claims[j]!;
      const skew = Math.abs(a.at - b.at);
      if (skew > policy.maxTimeSkewMs) {
        return {
          kind: "unresolved",
          reason: `${a.sourceId} and ${b.sourceId} are ${skew} ms apart, beyond maxTimeSkewMs=${policy.maxTimeSkewMs}; not comparable`,
          claims,
          maxSeparationM: greatCircleDistanceM(a.point, b.point),
          disagreeing: [a.sourceId, b.sourceId],
        };
      }
      const d = greatCircleDistanceM(a.point, b.point);
      const tolerance =
        policy.sigmaMultiple *
          Math.hypot(a.uncertainty.horizontalM, b.uncertainty.horizontalM) +
        policy.minAgreementM;
      if (d > maxSeparationM) {
        maxSeparationM = d;
        disagreeing = [a.sourceId, b.sourceId];
        if (d > tolerance) {
          reason =
            `${a.sourceId} and ${b.sourceId} disagree by ${d.toFixed(1)} m, ` +
            `beyond the ${tolerance.toFixed(1)} m their own stated uncertainties allow`;
        }
      }
    }
  }
  if (reason) {
    return { kind: "unresolved", reason, claims, maxSeparationM, disagreeing };
  }

  let wsum = 0;
  let lon = 0;
  let lat = 0;
  for (const c of claims) {
    const σ = c.uncertainty.horizontalM;
    if (!(σ > 0)) {
      throw new Error(
        `fusePosition: claim ${c.observationId} declares horizontalM=${σ}; there is no exact position, and a zero sigma makes it infinitely authoritative`,
      );
    }
    const w = 1 / (σ * σ);
    wsum += w;
    lon += w * c.point.lon;
    lat += w * c.point.lat;
  }
  return {
    kind: "resolved",
    point: { lon: lon / wsum, lat: lat / wsum },
    uncertainty: { horizontalM: Math.sqrt(1 / wsum) },
    lineage: claims,
  };
}

/** The claims a set of observations makes about one instant. Positionless observations are skipped. */
export function claimsFrom(observations: readonly GeoObservation[]): PositionClaim[] {
  const out: PositionClaim[] = [];
  for (const o of observations) {
    if (!o.position) continue;
    out.push({
      sourceId: o.provenance.sourceId,
      observationId: o.observationId,
      at: o.occurredAt,
      point: o.position.point,
      uncertainty: o.position.uncertainty,
      grade: o.grade,
    });
  }
  return out;
}

/** Every source id represented in a fusion result, resolved or not. Lineage, either way. */
export function fusionSources(f: PositionFusion): string[] {
  const claims = f.kind === "resolved" ? f.lineage : f.claims;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of claims) {
    if (!seen.has(c.sourceId)) {
      seen.add(c.sourceId);
      out.push(c.sourceId);
    }
  }
  return out;
}
