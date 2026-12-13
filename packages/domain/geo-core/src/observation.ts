/**
 * **AN OBSERVATION — one source's claim about one entity at one time.**
 *
 * Not "where the ship is". "Where AIS receiver X said the ship was at 12:04:11Z, ±40 m, normalized
 * by adapter v3, digest abc…". The difference is the whole package.
 *
 * ## The provenance discipline is `EventSource`'s, copied on purpose
 *
 * {@link ObservationProvenance} carries the same six things `EventSource` carries in
 * `packages/domain/core/src/market-event.ts` — venue, external id, source sequence, the source's own clock,
 * a digest of the raw payload, and the normalization version — and it carries them for the reasons
 * stated there: *without `normalizationVersion` a re-normalized history is indistinguishable from
 * the original; without `rawDigest` there is nothing to check it against.*
 *
 * Two of those are REQUIRED here where `EventSource` has them optional (`rawDigest`,
 * `normalizationVersion`), and one field is added (`licence`). Geo data is redistributed far more
 * aggressively than a market tape — it is fused, resampled, clustered, tiled, screenshotted and
 * handed to a renderer — and an attribution that has to be looked up survives none of that.
 *
 * ## Two clocks, never one
 *
 * `occurredAt` is when the thing happened, per whoever it happened to. `receivedAt` is when we got
 * it. `provenance.sourceTime` is the source's own timestamp for the same moment, kept VERBATIM
 * beside ours rather than replacing it. A relay adds seconds; a satellite pass adds minutes; a
 * statistical table's "2023" is a year. Collapsing these to one number makes the lag invisible
 * exactly when it matters most.
 *
 * ## Correlation is not a merge
 *
 * {@link correlate} answers "which entity is this observation about" and is allowed to answer
 * "several, and here they are" or "none". It never picks. See its own doc.
 */

import type { GeoEntity, GeoEntityRef } from "./entity.js";
import { entityHasAlias, footprintContains, formatGeoEntityRef, sameEntity } from "./entity.js";
import type { Freshness, SourceLicence } from "./source.js";
import { observationFreshness } from "./source.js";
import type { GeoPoint } from "./wgs84.js";
import { assertGeoPoint, greatCircleDistanceM } from "./wgs84.js";

// ─── Grading ─────────────────────────────────────────────────────────────────

/**
 * WHAT KIND OF NUMBER this is. The vocabulary is `packages/applets/geoeconomics`'s `ValueQuality`,
 * verbatim, so the studio's legends keep meaning what they mean when they read from here.
 *
 * `simulated` is in the same list as `observed` and that is deliberate: a simulation's output IS a
 * claim about the world, made by a model instead of an instrument, and it belongs on the same
 * timeline so the two can be compared. What must never happen is the two rendering identically —
 * which is why this is a required field rather than an optional annotation.
 */
export type ValueGrade = "observed" | "estimated" | "interpolated" | "forecast" | "simulated" | "missing";

/** The grades a value is allowed to be, as a value, for a total lookup at a render site. */
export const VALUE_GRADES = [
  "observed",
  "estimated",
  "interpolated",
  "forecast",
  "simulated",
  "missing",
] as const;

/**
 * Is this grade a MEASUREMENT of the world, as opposed to something produced about it?
 *
 * Nearly the coarse distinction `packages/applets/geoeconomics/src/series.ts` calls `GeoProvenance`, and
 * kept coarse for the reason it gives: collapsing "estimated" into "simulated" because both are
 * uncertain would hide the only difference that matters — whether we read this number or produced it.
 *
 * NEARLY, and the gap is load-bearing, so it is written down rather than merged away. The two agree
 * on five grades and part on `missing`: `provenanceOf("missing")` is `"measured"`, because a hole in
 * a published table is something the studio READ, and the series it belongs to is a measured series
 * whichever cells came back empty. `isMeasured("missing")` is `false`, because there is no number and
 * nothing was measured. Both are right about their own question — "who produced this" and "is this a
 * measurement" — and a future merge that keeps one implementation must pick which question it is
 * answering rather than assuming they are the same one.
 */
export function isMeasured(grade: ValueGrade): boolean {
  switch (grade) {
    case "observed":
    case "estimated":
    case "interpolated":
      return true;
    case "forecast":
    case "simulated":
    case "missing":
      return false;
  }
}

// ─── Uncertainty ─────────────────────────────────────────────────────────────

/**
 * How well a source knows where something is. One-sigma, metres.
 *
 * `horizontalM` is required whenever a position is given. There is no "exact" position: a GNSS fix
 * has metres of error, an AIS report has the transponder's error plus a quantized encoding, a
 * satellite detection has a pixel footprint, and a statistical centroid is not a location at all.
 * Making it optional produces a system where the uncertainty is present for the sources that
 * bothered and absent for the ones that matter.
 */
export interface PositionUncertainty {
  readonly horizontalM: number;
  readonly verticalM?: number;
  /** Bearing of the error ellipse's major axis, degrees from true north, when the error is anisotropic. */
  readonly majorAxisBearingDeg?: number;
  /** The error ellipse's minor axis, metres. Present only with `majorAxisBearingDeg`. */
  readonly minorAxisM?: number;
}

// ─── Provenance ──────────────────────────────────────────────────────────────

/**
 * WHERE THIS CLAIM CAME FROM. Every field is what an auditable normalized record must carry.
 * See this module's header for which are required and why.
 */
export interface ObservationProvenance {
  /** The {@link "./source".GeoSource} id. */
  readonly sourceId: string;
  /** The upstream's own identity, kept beside the source id so a renamed source stays traceable. */
  readonly venue: string;
  /** The venue's own id for this event. */
  readonly externalId?: string;
  /** The venue's own sequence, VERBATIM — never re-used as ours. */
  readonly sourceSequence?: string;
  /** The venue's timestamp, kept beside `occurredAt` rather than replacing it. */
  readonly sourceTime?: number;
  /** Digest of the raw payload as received. Required — see the module header. */
  readonly rawDigest: string;
  /** Which adapter version produced this normalization. Required — see the module header. */
  readonly normalizationVersion: string;
  /**
   * Which connection/credential it arrived on. PRIVATE: {@link publicObservation} drops it
   * unconditionally, exactly as `publicMarketEvent` does, because it identifies an account's
   * infrastructure rather than its data.
   */
  readonly connectionId?: string;
  /** The licence this datum travels under. Copied from the source, never looked up later. */
  readonly licence: SourceLicence;
}

// ─── The observation ─────────────────────────────────────────────────────────

/** One named quantity a source reported alongside (or instead of) a position. */
export interface ObservedValue {
  readonly value: number | string | boolean | null;
  /** The unit as the source spells it. Free text — normalization is the adapter's job, not this type's. */
  readonly unit?: string;
  readonly grade: ValueGrade;
  /** ± in the value's own units, one sigma. */
  readonly stdev?: number;
}

/**
 * ONE SOURCE'S CLAIM ABOUT ONE ENTITY AT ONE TIME.
 *
 * `entity` may be absent: an observation that has not been correlated yet is a first-class thing,
 * and forcing a correlation at ingest is exactly the coin flip {@link correlate} exists to refuse.
 */
export interface GeoObservation {
  readonly observationId: string;
  /** The entity this is a claim about, once correlation has resolved one. */
  readonly entity?: GeoEntityRef;
  /** When it happened, per whoever it happened to. */
  readonly occurredAt: number;
  /** When we received it. Differs from `occurredAt` for anything relayed. */
  readonly receivedAt: number;
  /** When this observation stops being trustworthy, when the source says. */
  readonly expiresAt?: number;
  /** Where the source says the entity was. */
  readonly position?: {
    readonly point: GeoPoint;
    readonly uncertainty: PositionUncertainty;
  };
  /** Other quantities reported in the same frame — speed, draught, throughput, temperature. */
  readonly attributes?: Readonly<Record<string, ObservedValue>>;
  /** What kind of claim the position/attributes are. */
  readonly grade: ValueGrade;
  readonly provenance: ObservationProvenance;
}

/** How fresh is this observation, given its source's declared TTL? Delegates to `source.ts`. */
export function freshnessOf(o: GeoObservation, now: number, defaultTtlMs?: number): Freshness {
  return observationFreshness(o, now, defaultTtlMs);
}

/** The credit line this observation must carry, or `null` when its licence asks for none. */
export function attributionOf(o: GeoObservation): string | null {
  return o.provenance.licence.requiresAttribution ? o.provenance.licence.attribution : null;
}

/**
 * Strip an observation to what a PUBLIC projection may carry.
 *
 * `connectionId` goes unconditionally — it names an account's infrastructure. Everything else stays,
 * including the licence: a public projection is a redistribution, which is the case where
 * attribution matters most.
 */
export function publicObservation(o: GeoObservation): GeoObservation {
  const { connectionId: _drop, ...provenance } = o.provenance;
  return { ...o, provenance };
}

// ─── Parsing ─────────────────────────────────────────────────────────────────

function req(v: unknown, path: string, kind: "string" | "number"): void {
  if (typeof v !== kind) throw new Error(`parseGeoObservation: ${path} must be a ${kind}, got ${typeof v}`);
  if (kind === "string" && (v as string).length === 0) {
    throw new Error(`parseGeoObservation: ${path} must be non-empty`);
  }
  if (kind === "number" && !Number.isFinite(v as number)) {
    throw new Error(`parseGeoObservation: ${path} must be finite`);
  }
}

/**
 * Parse an untrusted frame off a `.jsonl` tail into a {@link GeoObservation}, or THROW naming the
 * field.
 *
 * Hand-written rather than a schema library, and that is a real trade: no composability, no derived
 * types, more lines. It buys `geo-core` staying a zero-dependency peer foundation next to `units`,
 * `time`, `node-kinds` and `graphics` — which is what lets a renderer, a Worker, an eval Lambda and
 * a robot's host all import it without a transitive tree. The messages name the field and the
 * received type, which is the only property a caller debugging a bad adapter actually needs.
 */
export function parseGeoObservation(u: unknown): GeoObservation {
  if (typeof u !== "object" || u === null) {
    throw new Error(`parseGeoObservation: expected an object, got ${u === null ? "null" : typeof u}`);
  }
  const o = u as Record<string, unknown>;
  req(o.observationId, "observationId", "string");
  req(o.occurredAt, "occurredAt", "number");
  req(o.receivedAt, "receivedAt", "number");
  req(o.grade, "grade", "string");
  if (!(VALUE_GRADES as readonly string[]).includes(o.grade as string)) {
    throw new Error(`parseGeoObservation: grade ${JSON.stringify(o.grade)} is not a ValueGrade`);
  }
  const p = o.provenance;
  if (typeof p !== "object" || p === null) {
    throw new Error("parseGeoObservation: provenance is required");
  }
  const prov = p as Record<string, unknown>;
  req(prov.sourceId, "provenance.sourceId", "string");
  req(prov.venue, "provenance.venue", "string");
  req(prov.rawDigest, "provenance.rawDigest", "string");
  req(prov.normalizationVersion, "provenance.normalizationVersion", "string");
  const lic = prov.licence;
  if (typeof lic !== "object" || lic === null) {
    throw new Error("parseGeoObservation: provenance.licence is required — a datum travels with its terms");
  }
  const licence = lic as Record<string, unknown>;
  req(licence.id, "provenance.licence.id", "string");
  req(licence.attribution, "provenance.licence.attribution", "string");
  if (typeof licence.requiresAttribution !== "boolean") {
    throw new Error("parseGeoObservation: provenance.licence.requiresAttribution must be a boolean — there is no default");
  }
  if (o.position !== undefined) {
    const pos = o.position as Record<string, unknown>;
    const pt = pos.point as GeoPoint | undefined;
    if (!pt) throw new Error("parseGeoObservation: position.point is required when position is present");
    assertGeoPoint(pt, "position.point");
    const unc = pos.uncertainty as Record<string, unknown> | undefined;
    if (!unc) {
      throw new Error("parseGeoObservation: position.uncertainty is required — there is no exact position");
    }
    req(unc.horizontalM, "position.uncertainty.horizontalM", "number");
  }
  return o as unknown as GeoObservation;
}

/**
 * The exact bytes an observation's digest covers: keys sorted, `undefined` omitted.
 *
 * Same construction as `canonicalMarketEvent`, and used for the same reason: it is what makes a
 * layer projection reproducible from its streams rather than merely recomputable — two runs over the
 * same observations produce the same canonical string, so they can be compared for equality without
 * a deep-equality walk that quietly ignores key order.
 */
export function canonicalObservation(o: GeoObservation): string {
  return JSON.stringify(sortKeys(o));
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const src = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(src).sort()) {
      if (src[k] !== undefined) out[k] = sortKeys(src[k]);
    }
    return out;
  }
  return v;
}

// ─── Correlation ─────────────────────────────────────────────────────────────

/** Why a candidate matched, and how strongly. Several may apply to one candidate. */
export type CorrelationEvidence =
  | { readonly kind: "alias"; readonly sourceId: string; readonly externalId: string; readonly assertedBy: string }
  | { readonly kind: "footprint"; readonly entity: string }
  | { readonly kind: "proximity"; readonly distanceM: number; readonly toleranceM: number }
  | { readonly kind: "attribute"; readonly name: string; readonly value: string };

/** One candidate entity, with everything that argues for it. */
export interface CorrelationCandidate {
  readonly entity: GeoEntityRef;
  /** `0..1`. A ranking, not a probability — see {@link correlate}. */
  readonly confidence: number;
  readonly evidence: readonly CorrelationEvidence[];
}

/**
 * THE ANSWER TO "WHICH ENTITY IS THIS ABOUT".
 *
 * `ambiguous` is a first-class state, not an error and not a tie to be broken. A caller that reaches
 * it has a real decision to make — merge the entities, split the observation, ask an operator, or
 * carry the observation uncorrelated — and every one of those is better than the system picking.
 */
export type Correlation =
  | { readonly kind: "unmatched"; readonly reason: string }
  | { readonly kind: "matched"; readonly candidate: CorrelationCandidate }
  | { readonly kind: "ambiguous"; readonly candidates: readonly CorrelationCandidate[] };

/** How {@link correlate} is allowed to match. Every threshold is explicit; none has a default. */
export interface CorrelationPolicy {
  /**
   * How close a position must be to a candidate's footprint centre (or point footprint) to count as
   * proximity evidence, metres. A proximity match is always WEAKER than an alias match.
   */
  readonly proximityToleranceM: number;
  /**
   * The confidence below which no candidate is returned at all.
   */
  readonly minConfidence: number;
  /**
   * How much the best candidate must beat the second to be `matched` rather than `ambiguous`.
   *
   * There is no default and it must be > 0. A margin of zero makes every near-tie resolve to
   * whichever candidate the input array happened to list first, which is the coin flip this whole
   * function exists to refuse — so {@link correlate} throws on it rather than accepting a value that
   * looks like a setting and behaves like a bug.
   */
  readonly decisiveMargin: number;
}

const ALIAS_CONFIDENCE = 0.95;
const FOOTPRINT_CONFIDENCE = 0.6;

/**
 * WHICH ENTITY IS THIS OBSERVATION ABOUT?
 *
 * Returns candidates and their evidence. **It never fuses, never merges, and never breaks a tie.**
 *
 * The scoring is deliberately crude and deliberately ORDERED rather than summed: an alias asserted
 * by a source outranks a footprint containment, which outranks a proximity match. A weighted sum
 * would let three weak signals out-vote an explicit identity assertion, which is how a barge ends up
 * correlated to the port it is moored at.
 *
 * `confidence` is a RANKING in `0..1`, not a probability. Nothing here is calibrated against
 * ground truth, and a number that looks like a probability while being an unvalidated heuristic is
 * worse than a number that admits what it is. Calibrating it means a labelled corpus of
 * source-pair correlations and a measured precision curve — until that exists, this is a sort order.
 */
export function correlate(
  o: GeoObservation,
  candidates: readonly GeoEntity[],
  policy: CorrelationPolicy,
): Correlation {
  if (!(policy.decisiveMargin > 0)) {
    throw new Error(
      "correlate: decisiveMargin must be > 0; a margin of zero resolves every tie by input order, which is a coin flip",
    );
  }
  const scored: CorrelationCandidate[] = [];
  for (const e of candidates) {
    const evidence: CorrelationEvidence[] = [];
    let confidence = 0;

    const alias = o.provenance.externalId
      ? e.aliases.find(
          (a) => a.sourceId === o.provenance.sourceId && a.externalId === o.provenance.externalId,
        )
      : undefined;
    if (alias) {
      evidence.push({
        kind: "alias",
        sourceId: alias.sourceId,
        externalId: alias.externalId,
        assertedBy: alias.assertedBy,
      });
      confidence = Math.max(confidence, ALIAS_CONFIDENCE);
    }

    if (o.position && e.footprint) {
      if (footprintContains(e.footprint, o.position.point)) {
        evidence.push({ kind: "footprint", entity: formatGeoEntityRef(e.ref) });
        confidence = Math.max(confidence, FOOTPRINT_CONFIDENCE);
      } else if (e.footprint.kind === "point" || e.footprint.kind === "circle") {
        const centre = e.footprint.kind === "point" ? e.footprint.point : e.footprint.center;
        const d = greatCircleDistanceM(centre, o.position.point);
        if (d <= policy.proximityToleranceM) {
          evidence.push({ kind: "proximity", distanceM: d, toleranceM: policy.proximityToleranceM });
          // Linear falloff over the tolerance, capped below the footprint score so containment always wins.
          confidence = Math.max(confidence, (1 - d / policy.proximityToleranceM) * (FOOTPRINT_CONFIDENCE - 0.05));
        }
      }
    }

    if (confidence >= policy.minConfidence && evidence.length > 0) {
      scored.push({ entity: e.ref, confidence, evidence });
    }
  }

  if (scored.length === 0) {
    return {
      kind: "unmatched",
      reason: o.provenance.externalId
        ? `no candidate carries alias (${o.provenance.sourceId}, ${o.provenance.externalId}) and none matched geometrically`
        : "observation carries no external id and no candidate matched geometrically",
    };
  }

  scored.sort((a, b) => b.confidence - a.confidence);
  const best = scored[0]!;
  const second = scored[1];
  if (!second || best.confidence - second.confidence >= policy.decisiveMargin) {
    return { kind: "matched", candidate: best };
  }
  return { kind: "ambiguous", candidates: scored };
}

/** Was this correlation decided? `ambiguous` and `unmatched` are both "no". */
export function isResolved(c: Correlation): c is Extract<Correlation, { kind: "matched" }> {
  return c.kind === "matched";
}

/** Apply a RESOLVED correlation to an observation. Throws on anything else — see {@link correlate}. */
export function applyCorrelation(o: GeoObservation, c: Correlation): GeoObservation {
  if (c.kind !== "matched") {
    throw new Error(
      `applyCorrelation: correlation is ${c.kind}; an unresolved correlation must be carried as unresolved, not decided here`,
    );
  }
  if (o.entity && !sameEntity(o.entity, c.candidate.entity)) {
    throw new Error(
      `applyCorrelation: observation ${o.observationId} is already correlated to ` +
        `${formatGeoEntityRef(o.entity)}; refusing to re-point it at ${formatGeoEntityRef(c.candidate.entity)}`,
    );
  }
  return { ...o, entity: c.candidate.entity };
}

/** Every observation naming this entity, in `occurredAt` order. Stable for equal timestamps. */
export function observationsFor(
  entity: GeoEntityRef,
  all: readonly GeoObservation[],
): GeoObservation[] {
  return all
    .filter((o) => o.entity && sameEntity(o.entity, entity))
    .sort((a, b) => a.occurredAt - b.occurredAt || a.observationId.localeCompare(b.observationId));
}

/** Every distinct source id represented in a set of observations, in first-seen order. */
export function observationSources(all: readonly GeoObservation[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const o of all) {
    if (!seen.has(o.provenance.sourceId)) {
      seen.add(o.provenance.sourceId);
      out.push(o.provenance.sourceId);
    }
  }
  return out;
}

/** Every distinct credit line a set of observations requires, in first-seen order. */
export function observationAttribution(all: readonly GeoObservation[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const o of all) {
    const credit = attributionOf(o);
    if (credit && !seen.has(credit)) {
      seen.add(credit);
      out.push(credit);
    }
  }
  return out;
}

/** `entityHasAlias`, re-exported here because correlation is where callers reach for it. */
export { entityHasAlias };
