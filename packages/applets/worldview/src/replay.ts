/**
 * **ONE READER FOR THE LIVE MAP, THE REPLAY AND THE AGENT.**
 *
 * `geo-core/stream.ts` says what a recorded frame IS and how a history is encoded. This module says
 * what a frame MEANS to this surface, and it is deliberately the only place that answer exists.
 *
 * Before it, the poller in `deployments/platform/cloudflare/api-worker/src/data/geo-worldview.ts` built a `SourceFeed` inline in two
 * places on two subtly different rules and nothing else could build one at all. So the live map read
 * one projection of a cache and a replay read — nothing, because there was no replay. Two readers of
 * one source that can disagree is the defect; one reader that both paths go through is the fix, and
 * `replay.test.ts` asserts it by EQUALITY rather than by inspection:
 *
 * ```
 * replayFeeds(recorded .jsonl)  ===  the feeds the live path returned, in order
 * ```
 *
 * ## Trails and follow are replay, not a second mechanism
 *
 * A trail is the recorded history of one entity — {@link trailsFrom} is `buildTrack` over the
 * observations the integral already holds, deduplicated by `observationId` because a carried frame
 * legitimately repeats the frame it carried from. Following is {@link followCenter}: the newest
 * position of one entity, which is a `positionAt` question over the same track. Neither needs a
 * store, a subscription or a per-entity poll, and that is the whole argument for doing G2.1 first.
 */
import {
  buildTrack,
  formatGeoEntityRef,
  decodeIntegral,
  sourceFrameRuntime,
  type GeoEntityRef,
  type GeoObservation,
  type GeoPoint,
  type GeoTrack,
  type SourceDegradation,
  type SourceFrame,
  type ViewState,
} from "@commandagi/geo-core";
import type { SourceFeed } from "./snapshot.js";

/**
 * How many adapter warnings a feed reports before it starts counting instead.
 *
 * Capped, and the cap is itself reported: a feed where every one of 4 000 aircraft lacks a position
 * would otherwise produce a degradation list longer than the data, and a report nobody can read is
 * as good as no report.
 */
export const MAX_REPORTED_WARNINGS = 8;

/** An adapter's warnings, as `SourceDegradation`s. Shared by the live path and the replay. */
export function warningDegradations(warnings: readonly string[]): SourceDegradation[] {
  const out: SourceDegradation[] = warnings
    .slice(0, MAX_REPORTED_WARNINGS)
    .map((detail) => ({ code: "adapter-warning", detail }));
  if (warnings.length > MAX_REPORTED_WARNINGS) {
    out.push({
      code: "adapter-warnings-truncated",
      detail: `${warnings.length - MAX_REPORTED_WARNINGS} further adapter warning(s) not listed`,
    });
  }
  return out;
}

/**
 * ONE RECORDED FRAME → WHAT THE SURFACE CONSUMES.
 *
 * The whole of the live path's answer for one source, and the whole of a replay's answer for the
 * same frame. `history` is the recorded window BEHIND this frame, already deduplicated, and it is
 * what {@link trailsFrom} draws from; it is separate from `observations` because the current frame
 * is what a layer's marks are and the window is what its trails are, and conflating them would put
 * a two-minute-old aircraft on the map as a live contact.
 */
export function feedOfFrame(frame: SourceFrame, history: readonly GeoObservation[] = []): SourceFeed {
  return {
    sourceId: frame.sourceId,
    runtime: sourceFrameRuntime(frame),
    observations: frame.observations,
    degradations: warningDegradations(frame.warnings),
    ...(history.length > 0 ? { history } : {}),
  };
}

/**
 * REPLAY A RECORDED HISTORY into the sequence of feeds the live surface showed.
 *
 * Each frame is projected on its own, with the window BEHIND it as its history — so feed `i` is
 * exactly what a viewer looking at the map immediately after attempt `i` saw, including the trails.
 * That is what makes the reconstruction assertable against the live path rather than merely
 * plausible.
 */
export function replayFeeds(integral: string): SourceFeed[] {
  const frames = decodeIntegral(integral);
  return frames.map((f, i) => feedOfFrame(f, historyBefore(frames.slice(0, i))));
}

/** The final state a recorded history replays to, or `null` when nothing was ever recorded. */
export function replayLatest(integral: string): SourceFeed | null {
  const feeds = replayFeeds(integral);
  return feeds[feeds.length - 1] ?? null;
}

/**
 * The distinct observations a run of frames recorded, oldest first.
 *
 * Deduplicated by `observationId`, keeping the FIRST occurrence, because a carried frame repeats the
 * observations of the frame it carried from — legitimately, and the repeat is not a second sighting.
 * Counting it twice would put two identical points on a trail and make a stalled source look like a
 * hovering aircraft.
 */
export function historyBefore(frames: readonly SourceFrame[]): GeoObservation[] {
  const seen = new Set<string>();
  const out: GeoObservation[] = [];
  for (const f of frames) {
    for (const o of f.observations) {
      if (seen.has(o.observationId)) continue;
      seen.add(o.observationId);
      out.push(o);
    }
  }
  return out;
}

// ─── Trails ──────────────────────────────────────────────────────────────────

/**
 * How long a break in an entity's observations is a GAP rather than a leg.
 *
 * Per layer, because the answer is a property of the source: an aircraft reporting every ten seconds
 * that goes quiet for two minutes has left receiver coverage, while an earthquake feed has no notion
 * of an entity persisting at all. A trail drawn straight through a coverage hole is the specific lie
 * this exists to prevent — `GeoTrack.gaps` records each one and a renderer may break the line.
 */
export interface TrailPolicy {
  readonly gapThresholdMs: number;
  /** A track with fewer points than this is a dot, not a trail, and is not emitted. */
  readonly minPoints: number;
  /** The most trails to build. A hard ceiling; the surplus is reported, never silently dropped. */
  readonly maxTrails: number;
}

export interface TrailSet {
  readonly trails: readonly GeoTrack[];
  /** Entities with enough points for a trail that the ceiling excluded. */
  readonly droppedForBudget: number;
}

/**
 * BUILD EVERY ENTITY'S TRAIL from a recorded window.
 *
 * Grouped by entity ref first, because `buildTrack` THROWS on an observation correlated to a
 * different entity — deliberately, so a caller cannot hand it a mixed bag and get a track that is
 * quietly missing points. Uncorrelated observations (no `entity`) contribute nothing: a position
 * with no subject has no path.
 *
 * Deterministic: entities are visited in first-seen order and the ceiling takes the first N, so the
 * same window produces the same trails on every machine — the property `cohort.ts` argues for at
 * length and for the same reason.
 */
export function trailsFrom(
  observations: readonly GeoObservation[],
  policy: TrailPolicy,
): TrailSet {
  if (!(policy.gapThresholdMs > 0)) {
    throw new Error(`trailsFrom: gapThresholdMs must be > 0 (got ${policy.gapThresholdMs})`);
  }
  if (!Number.isInteger(policy.maxTrails) || policy.maxTrails < 0) {
    throw new Error(`trailsFrom: maxTrails must be a non-negative integer (got ${policy.maxTrails})`);
  }
  const byEntity = new Map<string, { ref: GeoEntityRef; obs: GeoObservation[] }>();
  for (const o of observations) {
    if (!o.entity || !o.position) continue;
    const key = formatGeoEntityRef(o.entity);
    const bucket = byEntity.get(key);
    if (bucket) bucket.obs.push(o);
    else byEntity.set(key, { ref: o.entity, obs: [o] });
  }
  const eligible = [...byEntity.values()].filter((b) => b.obs.length >= policy.minPoints);
  const kept = eligible.slice(0, policy.maxTrails);
  return {
    trails: kept.map((b) => buildTrack(b.ref, b.obs, policy.gapThresholdMs)),
    droppedForBudget: eligible.length - kept.length,
  };
}

/** One entity's trail out of a set, or `undefined`. */
export function trailFor(set: TrailSet, ref: GeoEntityRef): GeoTrack | undefined {
  const key = formatGeoEntityRef(ref);
  return set.trails.find((t) => formatGeoEntityRef(t.entity) === key);
}

// ─── Follow ──────────────────────────────────────────────────────────────────

/**
 * WHERE IS THIS ENTITY NOW — the newest recorded position, or `null`.
 *
 * A read over the same observations everything else reads, which is the point: following an aircraft
 * costs no subscription, no per-entity poll and no second store. `null` is a real answer with a real
 * cause (the entity has left coverage, or was never in this window) and a caller must show it rather
 * than leave the camera where it was and imply the contact is still there.
 */
export function followCenter(
  observations: readonly GeoObservation[],
  ref: GeoEntityRef,
): GeoPoint | null {
  const key = formatGeoEntityRef(ref);
  let best: GeoObservation | null = null;
  for (const o of observations) {
    if (!o.entity || !o.position || formatGeoEntityRef(o.entity) !== key) continue;
    if (best === null || o.occurredAt > best.occurredAt) best = o;
  }
  return best?.position?.point ?? null;
}

/**
 * The view a follow implies: the caller's own view, re-centred on the entity.
 *
 * ZOOM, BEARING AND PITCH ARE THE VIEWER'S and are left alone. A follow that also chose a zoom would
 * be a camera mode rather than a constraint on the centre, and the viewer would lose the ability to
 * watch a contact at whatever scale they were already using. `null` when the entity has no recorded
 * position — the caller says so, rather than silently rendering an unfollowed view.
 */
export function followedView(
  view: ViewState,
  observations: readonly GeoObservation[],
  ref: GeoEntityRef,
): ViewState | null {
  const center = followCenter(observations, ref);
  return center === null ? null : { ...view, center };
}
