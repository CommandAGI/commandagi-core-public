/**
 * **THE RENDER CONTRACT — a policy, and what a backend must promise.**
 *
 * ## The one rule this module exists to hold
 *
 * **A renderer never defines a domain type.** There is no Cesium type, no MapLibre type, no
 * `deck.gl` layer, no WebGL handle anywhere in `@commandagi/geo-core` — not imported, not
 * structurally mirrored, not "temporarily" aliased. This module declares what a render is ASKED FOR
 * and what it must REPORT; it does not import a backend, and adding one here is the change that
 * turns a substrate back into an application.
 *
 * The failure it prevents is specific and has already happened once in this repo, in 2D: six
 * independent engines under six apps, each with its own idea of what a scene was, and not one of them
 * able to say what it had failed to draw. `packages/domain/2d-core` fixed that with the boundary
 * `domain document ≠ Scene2D ≠ CompositionPlan2D ≠ output surface`. The geo boundary is the same
 * shape:
 *
 * ```
 * observations  ≠  LayerProjection  ≠  RenderPlan  ≠  a backend's pixels
 * ```
 *
 * ## Every render reports what it could not do
 *
 * {@link RenderReport} is `graphics`' `RenderReport` discipline applied to a map: the backend's
 * identity, whether the output is deterministic, what was drawn, what was DROPPED and why, every
 * degradation, and the attribution the frame is obliged to display. *A degradation that is not
 * reported is a lie* — and on a map the degradations are the dangerous part, because dropping 40,000
 * of 41,000 vessels to hit a frame budget produces a picture of an empty ocean that looks exactly
 * like an empty ocean.
 *
 * ## Uncertainty and staleness are render decisions, and they are DECLARED
 *
 * {@link RenderPolicy} makes a page state, in data, how it shows a position that is ±3 km and a
 * source that stopped reporting an hour ago. Neither has a default here. A backend that cannot
 * honour the declared treatment reports a degradation rather than silently drawing a confident dot.
 */

import type { Freshness } from "./source.js";
import { GeoRangeError, assertGeoPoint, assertRing, type GeoPoint, type LinearRing } from "./wgs84.js";

// ─── LOD ─────────────────────────────────────────────────────────────────────

/**
 * WHAT TO DRAW AT WHAT ZOOM. A budget, stated up front, so that exceeding it is a reported drop
 * rather than a dropped frame.
 */
export interface LodPolicy {
  /** Below this zoom the layer is not drawn at all. */
  readonly minZoom: number;
  /** Above this zoom the layer is not drawn at all. */
  readonly maxZoom: number;
  /**
   * The most features this layer may contribute to one frame. Exceeding it produces a
   * {@link RenderDrop} with `kind: "budget"` — never a silent truncation.
   */
  readonly maxFeatures: number;
  /**
   * Douglas-Peucker tolerance for geometry simplification, in METRES on the ground (not pixels), so
   * the same policy means the same thing at every latitude and every projection.
   */
  readonly simplifyToleranceM: number;
  /** Clustering, when the policy wants many points collapsed rather than dropped. */
  readonly cluster?: { readonly radiusPx: number; readonly minPoints: number };
}

/** How a position's uncertainty is shown. No default — see this module's header. */
export type UncertaintyTreatment =
  /** Not shown. Legitimate only where every source's error is far below one pixel. */
  | "hidden"
  /** A circle at the 1σ horizontal radius. */
  | "ring"
  /** The full error ellipse, where the observation declares one. */
  | "ellipse";

/** How a stale or unknown-freshness feature is shown. No default. */
export type StalenessTreatment =
  /** Not drawn at all. The only treatment that cannot mislead, and it hides real information. */
  | "hidden"
  /** Drawn at reduced opacity. */
  | "dim"
  /** Drawn with an explicit marker naming its freshness. */
  | "badge";

/** How a value that is `simulated` or `forecast` rather than measured is distinguished. No default. */
export type GradeTreatment = "hidden" | "hatch" | "badge";

/** A layer's symbology, in domain terms. A backend maps these to its own primitives; this is not a style sheet. */
export interface Symbology {
  /** `fill` a region · `symbol` a scaled disc · `marker` a fixed glyph · `arc` a directed flow · `heat` a density field. */
  readonly mark: "fill" | "symbol" | "marker" | "arc" | "heat" | "track";
  /** Which observed attribute drives the value channel. Absent means presence-only. */
  readonly valueAttribute?: string;
  /** The value→appearance mapping, named. A backend resolves the name; this package ships no colours. */
  readonly rampId?: string;
  readonly opacity: number;
}

/** A named render policy. Layers reference one by id; a backend resolves it. */
export interface RenderPolicyRef {
  readonly policyId: string;
}

/** The full policy a {@link RenderPolicyRef} names. */
export interface RenderPolicy {
  readonly id: string;
  readonly lod: LodPolicy;
  readonly symbology: Symbology;
  readonly uncertainty: UncertaintyTreatment;
  readonly staleness: StalenessTreatment;
  readonly grade: GradeTreatment;
}

// ─── Capabilities ────────────────────────────────────────────────────────────

/**
 * WHAT A BACKEND CAN ACTUALLY DO. Declared, so that `assertBackendSupports` can turn "this backend
 * has no ellipse primitive" into a reported degradation BEFORE the frame instead of a silently
 * different picture after it.
 */
export interface RenderCapabilities {
  readonly marks: readonly Symbology["mark"][];
  /**
   * Which {@link RenderGeometry} kinds this backend can draw.
   *
   * Declared rather than assumed, and the reason is the same as `marks`': a backend with no fill
   * primitive handed a `region` either draws nothing (a missing country that looks like a country
   * with no data) or draws its outline (a claim the policy never made). Naming the kinds turns that
   * into a `geometry-kind-unsupported` degradation computed BEFORE the frame.
   */
  readonly geometry: readonly RenderGeometry["kind"][];
  readonly uncertainty: readonly UncertaintyTreatment[];
  readonly staleness: readonly StalenessTreatment[];
  readonly grade: readonly GradeTreatment[];
  /** Does this backend produce the same bytes for the same inputs? A CPU reference does; a GPU may not. */
  readonly deterministic: boolean;
  /** The largest feature count this backend will attempt before it drops. */
  readonly maxFeatures: number;
  /** Can it clip and draw geometry that crosses the antimeridian? Most cannot without splitting. */
  readonly antimeridian: boolean;
}

// ─── The request ─────────────────────────────────────────────────────────────

/**
 * WHERE A FEATURE IS, in the datum's own terms.
 *
 * This is `wgs84.ts`'s vocabulary and nothing else — {@link GeoPoint} and {@link LinearRing}, the two
 * shapes that package already defines. There is deliberately no second geometry model here: a
 * substrate that grew a `RenderPoint` beside `GeoPoint` would have two ideas of what a coordinate is
 * within one package, which is the smaller version of the failure this module's header describes.
 *
 * Three kinds, and the third is not a fourth:
 *
 * - `point` — one position. Everything a `symbol`, `marker` or `heat` mark draws.
 * - `path` — an ORDERED sequence of positions. A vessel's track, a flight leg, a cable route. Whether
 *   the segments between them are drawn as straight lines, as great-circle arcs, or as a smoothed
 *   track is {@link Symbology.mark}'s decision (`track` vs `arc`) — the geometry says WHERE the
 *   feature is and the symbology says HOW it is drawn, and encoding "arc" as a geometry kind would
 *   put that choice in two places at once.
 * - `region` — a closed exterior ring, for a `fill`. Validated by `assertRing`, which already refuses
 *   the rings a planar containment test cannot decide.
 */
export type RenderGeometry =
  | { readonly kind: "point"; readonly at: GeoPoint }
  | { readonly kind: "path"; readonly points: readonly GeoPoint[] }
  | { readonly kind: "region"; readonly ring: LinearRing };

/**
 * THROW unless `g` is a geometry a backend could actually draw.
 *
 * Loud, at the boundary, with the offending value named — `wgs84.ts`'s posture, for its reason: a
 * feature whose position is `NaN` reaches a projection as a coordinate that silently produces no
 * pixel, and a mark that is absent because it was never drawable is indistinguishable from a mark
 * that is absent because the thing is not there.
 */
export function assertRenderGeometry(g: RenderGeometry, what = "geometry"): void {
  switch (g.kind) {
    case "point":
      assertGeoPoint(g.at, what);
      return;
    case "path": {
      if (g.points.length < 1) {
        throw new GeoRangeError(`${what}: a path needs at least one point, got ${g.points.length}`);
      }
      for (const p of g.points) assertGeoPoint(p, `${what} vertex`);
      return;
    }
    case "region":
      assertRing(g.ring, what);
      return;
    default: {
      // Not unreachable defensiveness, and the `never` binding is the load-bearing half: this union
      // is the one a new geometry kind gets added to, and a validator that quietly accepted the new
      // kind would pass unvalidated coordinates to every backend at once. Adding a member without a
      // case here fails to COMPILE; reaching it at runtime throws.
      const unhandled: never = g;
      throw new Error(
        `assertRenderGeometry: unhandled geometry kind ${JSON.stringify((unhandled as { kind: string }).kind)}`,
      );
    }
  }
}

/**
 * One feature offered to a backend. Domain terms only — no screen coordinates, no paths, no colours.
 *
 * `geometry` is REQUIRED and has no default. Until 2026-08-30 this type carried provenance, grade,
 * freshness and uncertainty and no position at all, on the reading that a backend could be handed
 * geometry separately — and the one backend in the tree duly grew a `FeaturePlacement` side-table
 * keyed by `featureId`, looked its features up in it, and reported a `budget` drop with `limit: 0`
 * for every feature the table happened to miss. That is three failures at once: a second place where
 * a feature's identity lives, a drop reason that names the wrong cause, and a `RenderFeature` that
 * cannot answer the only question a renderer asks it. **A feature that cannot say where it is is not
 * renderable**, so the type now says so.
 */
export interface RenderFeature {
  readonly featureId: string;
  readonly entityId: string;
  /** WHERE IT IS. Required — see this interface's doc. */
  readonly geometry: RenderGeometry;
  readonly value?: number;
  /** The grade of the value/position — drives {@link GradeTreatment}. */
  readonly grade: string;
  /** The freshness of the observation behind it — drives {@link StalenessTreatment}. */
  readonly freshness: Freshness;
  /** 1σ horizontal error, metres. Drives {@link UncertaintyTreatment}. */
  readonly uncertaintyM?: number;
  /**
   * A short human name for this feature, in the SOURCE'S OWN WORDS — a callsign, a registration, a
   * place name. It is what a backend puts in a `<title>` and what a screen reader announces, so it is
   * as much a part of "what is being drawn" as the position is. Absent means the source published
   * none; a backend must not invent one.
   */
  readonly label?: string;
  /** The observation ids this feature was derived from. Lineage survives all the way to the frame. */
  readonly lineage: readonly string[];
}

/** What the caller wants drawn. `viewportPx` is the only pixel quantity this package handles. */
export interface RenderRequest {
  readonly policy: RenderPolicy;
  readonly zoom: number;
  readonly viewportPx: { readonly width: number; readonly height: number };
  readonly features: readonly RenderFeature[];
  /** Credit lines the frame is obliged to display. Carried into the report unchanged. */
  readonly attribution: readonly string[];
}

// ─── Degradation ─────────────────────────────────────────────────────────────

/** Why a feature was not drawn. Every drop is counted and every reason is named. */
export type RenderDrop =
  | { readonly kind: "budget"; readonly featureId: string; readonly limit: number }
  | { readonly kind: "zoom"; readonly featureId: string; readonly zoom: number }
  | { readonly kind: "staleness"; readonly featureId: string; readonly freshness: Freshness }
  | { readonly kind: "grade"; readonly featureId: string; readonly grade: string }
  /**
   * The backend has no primitive for this feature's geometry — a `region` handed to a backend that
   * draws only points. Distinct from `budget`, which is the drop the SVG backend used to report for
   * a feature whose geometry it had simply not been given: an operator reading "over budget" tunes
   * `maxFeatures` and nothing changes.
   */
  | { readonly kind: "geometry"; readonly featureId: string; readonly geometry: RenderGeometry["kind"] }
  /**
   * The feature is off this projection entirely — behind an orthographic globe, outside a clipped
   * extent. Also distinct: it is a property of the VIEW, not of the zoom band the policy declared,
   * and reporting it as `zoom` sends a reader to `LodPolicy` for a fact that is not there.
   */
  | { readonly kind: "projection"; readonly featureId: string; readonly detail: string };

/** Something the backend could not do as asked, but did anyway in a lesser form. */
export interface RenderDegradation {
  /** A stable machine code — `uncertainty-treatment-unsupported`, `antimeridian-not-split`. */
  readonly code: string;
  /** What was asked for, and what happened instead. */
  readonly detail: string;
}

/**
 * WHAT A RENDER ACTUALLY DID.
 *
 * `attribution` is carried through unchanged and is never optional: a frame that displays licensed
 * data and cannot say whose it is has been produced in violation of its own inputs' terms.
 */
export interface RenderReport {
  readonly backend: string;
  readonly deterministic: boolean;
  readonly drawn: number;
  readonly dropped: readonly RenderDrop[];
  readonly degradations: readonly RenderDegradation[];
  readonly attribution: readonly string[];
}

/**
 * THE CONTRACT A BACKEND IMPLEMENTS. Declared here; implemented anywhere else.
 *
 * A Cesium backend, a MapLibre backend, an SVG backend for a report, a headless CPU backend for an
 * eval Lambda — each satisfies this. None of them is named in this package, and none of their types
 * appears in a `RenderRequest`.
 */
export interface GeoRenderBackend {
  readonly id: string;
  readonly capabilities: RenderCapabilities;
  render(request: RenderRequest, plan: RenderPlan): RenderReport;
}

// ─── Planning ────────────────────────────────────────────────────────────────

/** What SHOULD be drawn, decided without a backend. Pure, and testable with no renderer present. */
export interface RenderPlan {
  readonly draw: readonly RenderFeature[];
  readonly dropped: readonly RenderDrop[];
}

/**
 * Decide what to draw, from the policy alone.
 *
 * Order of elimination is fixed and stated: zoom range, then staleness, then grade, then budget.
 * Budget is LAST so that the features a policy has already chosen to hide do not consume it — a
 * budget applied first would drop live vessels to make room for stale ones the policy was going to
 * discard anyway.
 *
 * Within the budget, features are kept in the order given. This function does not rank by value,
 * because "most important" is a domain judgement and inventing one here would silently decide which
 * ships a naval display shows.
 */
export function planRender(request: RenderRequest): RenderPlan {
  const { policy, zoom } = request;
  const draw: RenderFeature[] = [];
  const dropped: RenderDrop[] = [];
  for (const f of request.features) {
    if (zoom < policy.lod.minZoom || zoom > policy.lod.maxZoom) {
      dropped.push({ kind: "zoom", featureId: f.featureId, zoom });
      continue;
    }
    if (policy.staleness === "hidden" && f.freshness !== "fresh") {
      dropped.push({ kind: "staleness", featureId: f.featureId, freshness: f.freshness });
      continue;
    }
    if (policy.grade === "hidden" && f.grade !== "observed") {
      dropped.push({ kind: "grade", featureId: f.featureId, grade: f.grade });
      continue;
    }
    if (draw.length >= policy.lod.maxFeatures) {
      dropped.push({ kind: "budget", featureId: f.featureId, limit: policy.lod.maxFeatures });
      continue;
    }
    draw.push(f);
  }
  return { draw, dropped };
}

/**
 * What will this backend fail to honour about this policy? Computed BEFORE the frame.
 *
 * Returns the degradations a conforming backend must report. An empty array means the backend can do
 * exactly what was asked — which is the only case in which a frame's appearance can be trusted to
 * mean what the policy says it means.
 */
export function backendDegradations(
  caps: RenderCapabilities,
  request: RenderRequest,
): RenderDegradation[] {
  const out: RenderDegradation[] = [];
  const { policy } = request;
  if (!caps.marks.includes(policy.symbology.mark)) {
    out.push({
      code: "mark-unsupported",
      detail: `policy asks for mark "${policy.symbology.mark}"; backend supports ${caps.marks.join(", ") || "none"}`,
    });
  }
  if (!caps.uncertainty.includes(policy.uncertainty)) {
    out.push({
      code: "uncertainty-treatment-unsupported",
      detail: `policy asks for uncertainty "${policy.uncertainty}"; backend supports ${caps.uncertainty.join(", ") || "none"}`,
    });
  }
  if (!caps.staleness.includes(policy.staleness)) {
    out.push({
      code: "staleness-treatment-unsupported",
      detail: `policy asks for staleness "${policy.staleness}"; backend supports ${caps.staleness.join(", ") || "none"}`,
    });
  }
  if (!caps.grade.includes(policy.grade)) {
    out.push({
      code: "grade-treatment-unsupported",
      detail: `policy asks for grade "${policy.grade}"; backend supports ${caps.grade.join(", ") || "none"}`,
    });
  }
  // Per-FEATURE rather than per-policy, because geometry is a property of the data and not of the
  // policy: a layer whose symbology is `fill` can still be handed a point, and a layer of points can
  // acquire one region the day a source starts publishing footprints. Reported once per kind.
  const unsupportedKinds = new Set<RenderGeometry["kind"]>();
  for (const f of request.features) {
    if (!caps.geometry.includes(f.geometry.kind)) unsupportedKinds.add(f.geometry.kind);
  }
  for (const kind of [...unsupportedKinds].sort()) {
    out.push({
      code: "geometry-kind-unsupported",
      detail: `request contains "${kind}" geometry; backend draws ${caps.geometry.join(", ") || "none"}`,
    });
  }
  if (policy.lod.maxFeatures > caps.maxFeatures) {
    out.push({
      code: "feature-budget-exceeds-backend",
      detail: `policy budget ${policy.lod.maxFeatures} exceeds backend maximum ${caps.maxFeatures}`,
    });
  }
  return out;
}

/**
 * True iff this report describes a frame that did exactly what was asked.
 *
 * A consumer showing a "live and complete" badge calls this. Nothing else in this package decides
 * what a badge means, but this is the question it has to be asking: no drops, no degradations.
 */
export function renderWasFaithful(report: RenderReport): boolean {
  return report.dropped.length === 0 && report.degradations.length === 0;
}
