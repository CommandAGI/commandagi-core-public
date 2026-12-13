/**
 * **A LAYER IS A PROJECTION OVER STREAMS.** It holds no coordinates, no values, and no state of its
 * own.
 *
 * ## What a layer manifest is allowed to contain
 *
 * Stream references and a declared transform. That is all. A {@link LayerManifest} names the sources
 * it reads and the operations it applies, and {@link projectLayer} produces the values — which means
 * the same manifest over the same streams produces the same {@link LayerProjection}, every time,
 * anywhere. That is the property the whole design is for: **a layer is reproducible from its streams
 * alone**, so "what did this map show on Tuesday" is answerable by replaying Tuesday's `.jsonl`
 * rather than by hoping somebody kept a screenshot.
 *
 * The shape this replaces is a layer that caches its own values — `{ id, values: {US: 4.2, …},
 * updatedAt }`. It renders faster and it is a fork in the road: the cached numbers and the streams
 * they came from diverge the first time a transform changes, and nothing can then say which is
 * right. A layer that recomputes is a layer that cannot be wrong about its own inputs.
 *
 * ## Derived analytics write DERIVED STREAMS
 *
 * A layer never becomes the home of a computed quantity. When an analysis produces something worth
 * keeping — a risk index, a fused density, a model's forecast — it writes a new source (`kind:
 * "derived"` or `"model"`) with its own `.jsonl` integral, its own normalization version, and
 * observations graded `simulated`/`forecast`. A second layer then projects over it. This keeps two
 * things true at once: derived values are auditable exactly like measured ones, and the grade that
 * says "this was computed" travels with the number instead of with the layer that happened to
 * display it.
 *
 * ## A layer that claims to be live must prove it
 *
 * {@link layerAdmitsLive} refuses a `currency: "live"` manifest whose sources are stale or unknown,
 * and names them. `unknown` fails too — see `source.ts`: a source that never declared a TTL has not
 * earned a live badge, and the remedy is for it to declare one, not for the layer to assume.
 */

import type { ValueGrade } from "./observation.js";
import type { GeoObservation } from "./observation.js";
import { attributionOf, isMeasured } from "./observation.js";
import type { RenderPolicyRef } from "./render.js";
import type { Freshness, GeoSource, SourceHealth } from "./source.js";
import { observationFreshness, sourceMayBackLive, worstFreshness } from "./source.js";
import { formatGeoEntityRef } from "./entity.js";

// ─── The manifest ────────────────────────────────────────────────────────────

/** One stream a layer reads. The addresses are the source's; the layer only references them. */
export interface LayerStreamRef {
  readonly sourceId: string;
  /** The `.jsonl` integral this layer replays. Copied from the source so the manifest is self-describing. */
  readonly integral: string;
  /** The `.latest.json` tail, for a layer that follows live. Absent for a historical layer. */
  readonly tail?: string;
}

/**
 * WHAT THE LAYER DOES TO ITS STREAMS.
 *
 * A closed union, applied in the order the manifest lists them. Closed rather than "an expression
 * string" deliberately: an expression language would be a second, untyped programming surface inside
 * a data file, and its evaluator would be the place every future security and reproducibility
 * problem lands. The set grows by adding a variant, which is a code change with a test.
 */
export type LayerTransform =
  /** Keep only observations of these entity kinds. */
  | { readonly kind: "selectEntityKinds"; readonly kinds: readonly string[] }
  /** Keep only observations within `[fromMs, toMs]` by `occurredAt`. */
  | { readonly kind: "window"; readonly fromMs: number; readonly toMs: number }
  /** Reduce to the latest observation per entity. The most common layer, and it is a transform. */
  | { readonly kind: "latestPerEntity" }
  /** Read one named attribute as the layer's value. */
  | { readonly kind: "attribute"; readonly name: string }
  /** Reduce many observations per entity to one number. */
  | { readonly kind: "aggregate"; readonly op: "sum" | "mean" | "min" | "max" | "count" }
  /** Keep only values inside `[min, max]`. */
  | { readonly kind: "threshold"; readonly min?: number; readonly max?: number }
  /** Keep only values of these grades — e.g. measured-only. */
  | { readonly kind: "selectGrades"; readonly grades: readonly ValueGrade[] };

/**
 * A LAYER MANIFEST. Streams in, transform declared, render policy named. No values.
 *
 * `render` is a {@link RenderPolicyRef} — a NAME. The manifest never carries colours, pixel sizes or
 * a renderer's identity, because a layer that names its renderer cannot be drawn by a second one,
 * and a report, a globe and an eval Lambda are three renderers of the same layer.
 */
export interface LayerManifest {
  readonly id: string;
  readonly label?: string;
  readonly streams: readonly LayerStreamRef[];
  readonly transforms: readonly LayerTransform[];
  /**
   * What the layer CLAIMS about its currency. `live` is a claim that must survive
   * {@link layerAdmitsLive}; `historical` claims nothing and can be built from any streams.
   */
  readonly currency: "live" | "historical";
  readonly render: RenderPolicyRef;
}

// ─── The projection ──────────────────────────────────────────────────────────

/** Where one cell's number came from. The whole chain, not a source name. */
export interface CellLineage {
  readonly observationId: string;
  readonly sourceId: string;
  readonly rawDigest: string;
  readonly normalizationVersion: string;
  readonly occurredAt: number;
}

/**
 * ONE CELL of a layer.
 *
 * Note there is no `point`, no `lon`, no `lat` and no geometry. A layer is `(entity → value)`; where
 * that entity IS comes from its footprint or its track, and duplicating a coordinate here is how the
 * map and the timeline start disagreeing about where something was.
 */
export interface LayerCell {
  readonly entityId: string;
  readonly value: number | null;
  readonly grade: ValueGrade;
  readonly at: number;
  readonly freshness: Freshness;
  readonly lineage: readonly CellLineage[];
}

/** Something `projectLayer` could not do. Same discipline as `render.ts`'s `RenderDegradation`. */
export interface LayerDegradation {
  readonly code: string;
  readonly detail: string;
}

/**
 * THE RESULT of projecting a manifest over observations.
 *
 * `attribution` is computed from the cells' own lineage, so it is exactly the set of credits the
 * data actually shown requires — not the set the manifest's sources would require if every one of
 * them had contributed. A layer that filtered out every observation from a source does not have to
 * credit it, and one that kept a single row does.
 */
export interface LayerProjection {
  readonly layerId: string;
  readonly cells: readonly LayerCell[];
  readonly attribution: readonly string[];
  /** The worst freshness among the cells. See `worstFreshness` for why `stale` beats `unknown`. */
  readonly freshness: Freshness;
  readonly degradations: readonly LayerDegradation[];
  /** The transforms actually applied, in order. Carried so a projection describes its own derivation. */
  readonly applied: readonly LayerTransform[];
}

/** Everything `projectLayer` reads. Pure input — no clock, no I/O, no registry lookup. */
export interface LayerInput {
  readonly observations: readonly GeoObservation[];
  /** The sources named by the manifest, for their TTLs. Keyed by source id. */
  readonly sources: Readonly<Record<string, GeoSource>>;
  readonly now: number;
}

function numeric(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * PROJECT a manifest over observations.
 *
 * Pure and total: same manifest + same observations + same `now` ⇒ same projection, byte for byte.
 * `now` is a PARAMETER rather than a `Date.now()` call for exactly that reason — a function that
 * reads the clock cannot be replayed, and a layer that cannot be replayed cannot be audited.
 *
 * Observations from a source the manifest does not name are DROPPED with a degradation, not silently
 * ignored: a caller that handed over the wrong observation set gets told.
 */
export function projectLayer(manifest: LayerManifest, input: LayerInput): LayerProjection {
  const degradations: LayerDegradation[] = [];
  const declared = new Set(manifest.streams.map((s) => s.sourceId));

  let rows = input.observations.filter((o) => {
    if (declared.has(o.provenance.sourceId)) return true;
    degradations.push({
      code: "observation-from-undeclared-source",
      detail: `observation ${o.observationId} is from ${o.provenance.sourceId}, which layer ${manifest.id} does not reference`,
    });
    return false;
  });

  // Counted HERE, before the transform loop, and not afterwards. `latestPerEntity` skips
  // positionless-entity rows on its way past, so a count taken at the end reports zero for exactly
  // the manifests that have the problem — which is the silent-drop failure this degradation exists
  // to make visible. Caught by `layer.test.ts` ("an uncorrelated observation contributes nothing").
  const uncorrelated = rows.filter((o) => !o.entity).length;
  if (uncorrelated > 0) {
    degradations.push({
      code: "uncorrelated-observations-excluded",
      detail: `${uncorrelated} observation(s) have no entity; a layer is keyed on entities, so they contribute nothing`,
    });
  }

  let attributeName: string | null = null;
  const applied: LayerTransform[] = [];

  for (const t of manifest.transforms) {
    switch (t.kind) {
      case "selectEntityKinds":
        rows = rows.filter((o) => !!o.entity && t.kinds.includes(o.entity.kind));
        break;
      case "window":
        rows = rows.filter((o) => o.occurredAt >= t.fromMs && o.occurredAt <= t.toMs);
        break;
      case "selectGrades":
        rows = rows.filter((o) => t.grades.includes(o.grade));
        break;
      case "attribute":
        attributeName = t.name;
        break;
      case "latestPerEntity": {
        const best = new Map<string, GeoObservation>();
        for (const o of rows) {
          if (!o.entity) continue;
          const key = formatGeoEntityRef(o.entity);
          const prev = best.get(key);
          if (!prev || o.occurredAt > prev.occurredAt) best.set(key, o);
        }
        rows = [...best.values()];
        break;
      }
      case "aggregate":
      case "threshold":
        // Applied below, over cells rather than observations.
        break;
    }
    applied.push(t);
  }

  const byEntity = new Map<string, GeoObservation[]>();
  for (const o of rows) {
    if (!o.entity) continue;
    const key = formatGeoEntityRef(o.entity);
    const list = byEntity.get(key);
    if (list) list.push(o);
    else byEntity.set(key, [o]);
  }

  const aggregate = manifest.transforms.find((t) => t.kind === "aggregate");
  const threshold = manifest.transforms.find((t) => t.kind === "threshold");

  let cells: LayerCell[] = [];
  for (const [entityId, group] of [...byEntity.entries()].sort((a, b) =>
    a[0].localeCompare(b[0]),
  )) {
    const ordered = [...group].sort(
      (a, b) => a.occurredAt - b.occurredAt || a.observationId.localeCompare(b.observationId),
    );
    const values: number[] = [];
    for (const o of ordered) {
      if (attributeName === null) {
        values.push(1);
        continue;
      }
      const av = o.attributes?.[attributeName];
      if (av === undefined) {
        degradations.push({
          code: "attribute-absent",
          detail: `observation ${o.observationId} carries no attribute "${attributeName}"`,
        });
        continue;
      }
      const n = numeric(av.value);
      if (n === null) {
        degradations.push({
          code: "attribute-not-numeric",
          detail: `observation ${o.observationId} attribute "${attributeName}" is ${typeof av.value}, not a finite number`,
        });
        continue;
      }
      values.push(n);
    }

    let value: number | null;
    if (values.length === 0) {
      value = null;
    } else if (aggregate && aggregate.kind === "aggregate") {
      switch (aggregate.op) {
        case "sum":
          value = values.reduce((a, b) => a + b, 0);
          break;
        case "mean":
          value = values.reduce((a, b) => a + b, 0) / values.length;
          break;
        case "min":
          value = Math.min(...values);
          break;
        case "max":
          value = Math.max(...values);
          break;
        case "count":
          value = values.length;
          break;
      }
    } else {
      value = values[values.length - 1]!;
    }

    const last = ordered[ordered.length - 1]!;
    const grades = new Set(ordered.map((o) => o.grade));
    const grade: ValueGrade =
      grades.size === 1 ? last.grade : mixedGrade(ordered.map((o) => o.grade));
    const freshness = worstFreshness(
      ordered.map((o) =>
        observationFreshness(o, input.now, input.sources[o.provenance.sourceId]?.defaultTtlMs),
      ),
    );
    cells.push({
      entityId,
      value,
      grade,
      at: last.occurredAt,
      freshness,
      lineage: ordered.map((o) => ({
        observationId: o.observationId,
        sourceId: o.provenance.sourceId,
        rawDigest: o.provenance.rawDigest,
        normalizationVersion: o.provenance.normalizationVersion,
        occurredAt: o.occurredAt,
      })),
    });
  }

  if (threshold && threshold.kind === "threshold") {
    const { min, max } = threshold;
    cells = cells.filter(
      (c) =>
        c.value !== null &&
        (min === undefined || c.value >= min) &&
        (max === undefined || c.value <= max),
    );
  }

  const attribution = attributionOfCells(cells, input.observations);
  return {
    layerId: manifest.id,
    cells,
    attribution,
    freshness: worstFreshness(cells.map((c) => c.freshness)),
    degradations,
    applied,
  };
}

/**
 * Which grade describes a mixed group?
 *
 * The WEAKEST claim present, in the order `missing < simulated < forecast < interpolated <
 * estimated < observed`. A cell fed by one measured and one simulated observation is not measured,
 * and grading it `observed` because the measured row arrived last is the conflation `series.ts`
 * describes: *a simulated GDP figure and a measured one look identical once they are two numbers in
 * a column, and at that point nothing in the interface can undo it.*
 */
function mixedGrade(grades: readonly ValueGrade[]): ValueGrade {
  const rank: Record<ValueGrade, number> = {
    missing: 0,
    simulated: 1,
    forecast: 2,
    interpolated: 3,
    estimated: 4,
    observed: 5,
  };
  let worst: ValueGrade = "observed";
  for (const g of grades) if (rank[g] < rank[worst]) worst = g;
  return worst;
}

/**
 * The credits the cells' own lineage requires, in stable (source-id) order.
 *
 * Order is by source id rather than first-seen so that two projections of the same data produce the
 * same attribution block regardless of the input array's order — the layer is reproducible, and so
 * is the notice beneath it.
 */
function attributionOfCells(
  cells: readonly LayerCell[],
  observations: readonly GeoObservation[],
): string[] {
  const byId = new Map(observations.map((o) => [o.observationId, o]));
  const bySource = new Map<string, string>();
  for (const c of cells) {
    for (const l of c.lineage) {
      if (bySource.has(l.sourceId)) continue;
      const o = byId.get(l.observationId);
      if (!o) continue;
      const credit = attributionOf(o);
      if (credit) bySource.set(l.sourceId, credit);
    }
  }
  return [...bySource.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, credit]) => credit);
}

// ─── The live claim ──────────────────────────────────────────────────────────

/** Why a layer may not claim to be live. Names the sources, so the answer is actionable. */
export type LiveVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string; readonly offending: readonly SourceHealth[] };

/**
 * MAY THIS LAYER CLAIM TO BE LIVE?
 *
 * A `historical` layer always may not (it never claimed to be). A `live` layer may only when EVERY
 * source it reads is `fresh` — `stale` and `unknown` both fail, and both are named in the verdict.
 *
 * A source the manifest references with no health entry fails too. "We have no health record for
 * this source" is not evidence of health; it is the `unknown` case with an extra step.
 */
export function layerAdmitsLive(
  manifest: LayerManifest,
  health: readonly SourceHealth[],
): LiveVerdict {
  if (manifest.currency !== "live") {
    return {
      ok: false,
      reason: `layer ${manifest.id} declares currency "${manifest.currency}" and makes no live claim`,
      offending: [],
    };
  }
  const byId = new Map(health.map((h) => [h.sourceId, h]));
  const offending: SourceHealth[] = [];
  for (const s of manifest.streams) {
    const h = byId.get(s.sourceId);
    if (!h) {
      offending.push({ sourceId: s.sourceId, freshness: "unknown" });
      continue;
    }
    if (!sourceMayBackLive(h)) offending.push(h);
  }
  if (offending.length === 0) return { ok: true };
  return {
    ok: false,
    reason:
      `layer ${manifest.id} claims to be live but ` +
      offending.map((h) => `${h.sourceId} is ${h.freshness}`).join(", "),
    offending,
  };
}

/** True iff every cell in this projection is a measurement rather than a model's output. */
export function projectionIsMeasured(p: LayerProjection): boolean {
  return p.cells.every((c) => isMeasured(c.grade));
}

/** Every distinct source id that contributed a cell, in stable order. */
export function projectionSources(p: LayerProjection): string[] {
  const seen = new Set<string>();
  for (const c of p.cells) for (const l of c.lineage) seen.add(l.sourceId);
  return [...seen].sort();
}
