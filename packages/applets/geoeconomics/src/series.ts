/**
 * **A series, and where it came from** — the one shape every number a geo trial displays travels in.
 *
 * A trial's displayed quantities have exactly two origins: its SIMULATION advanced them, or an INPUT
 * DATASET carried them. Both are first-class — a trial reading a measured trade table is not a lesser
 * trial than one running a Leontief requirements solve — and the two must never be presented as the same
 * kind of thing. A simulated GDP figure and a measured one look identical once they are two numbers in a
 * column, and at that point nothing in the interface can undo the conflation.
 *
 * So provenance is not an annotation applied at the last surface that happens to remember. It is carried in
 * the type, from the solver observation or the dataset row all the way to:
 *
 *   • the **map** and the **legend** — through the existing `ValueQuality` channel every mark already has;
 *   • the **table** and the **chart** — through the same layer shape a `.geolayer.tsx` file resolves to;
 *   • the **readouts** and **Compare** — through a readout id NAMESPACED by provenance, so a simulated and
 *     a measured reading of one quantity are two rows of the comparison matrix and can never collapse into
 *     one; and a label that says which it is, in words, on every row.
 *
 * Pure: no React, no store.
 */
import type { StudioReadout } from "@commandagi/primitives";
import { fmtValue } from "./format";
import type { EntityValue } from "./layers";
import { buildLegend, resolveScale, type LegendModel, type ResolvedScale } from "./scales";
import type { LayerData, ValueQuality } from "./schemas";
import { geoEntityIdOf } from "./flowNetwork";
import type { GeoSignalQuantity, GeoSimFrame } from "./simulation";

/**
 * EVERY WORD this module puts on a series, resolved by the render site and handed in.
 *
 * Same rule, and the same reason, as {@link GeoGraphCopy} in `lib/stageGraph.ts`: this file is pure and
 * must never be given a translator, because the catalog's freshness gate binds a key by following the
 * translator VARIABLE back to its factory call — a `t` arriving as a parameter makes every key it
 * touches read as an orphan, whose remedy is "delete this key". So what crosses the boundary is
 * resolved STRINGS, plus closures for the messages that take arguments.
 *
 * The ids stay ids. A quantity (`inflow`) and a value grade (`interpolated`) are document values; these
 * tables are how each is SAID.
 */
export interface GeoSeriesCopy {
  /** The word for each value grade — `app.geo.series.quality.*`. */
  quality: Readonly<Record<ValueQuality | "mixed", string>>;
  /** What each simulated quantity is called — `app.geo.series.quantities.*`. */
  quantities: Readonly<Record<GeoSignalQuantity, string>>;
  /** Where the run-derived impact layer's numbers came from, in one phrase. */
  latestRun: string;
  /** A readout's whole label — the stat, the series and the grade, in the locale's own order. */
  readout: (a: { stat: GeoSeriesStat; label: string; quality: string }) => string;
  /** The name a table column and a chart row show, carrying the grade. */
  seriesName: (a: { label: string; quality: string }) => string;
}

/**
 * The two origins a trial's series can have.
 *
 * Deliberately coarse. The finer question — observed, estimated, interpolated, forecast — is what
 * {@link GeoSeries.quality} carries to the legend; this is the one distinction every surface must honour,
 * and collapsing "estimated" into "simulated" because both are uncertain would hide the only difference
 * that matters here: whether this app produced the number, or read it.
 */
export type GeoProvenance = "simulated" | "measured";

export interface GeoSeries {
  /** Unique WITHIN a provenance. Namespaced by it before it ever becomes a readout id. */
  id: string;
  label: string;
  provenance: GeoProvenance;
  /** The finer grade, for the legend's quality dot. */
  quality: ValueQuality | "mixed";
  unit: string;
  /** What produced it, in one phrase — a solver stage and its model class, or a dataset. */
  origin: string;
  /** Dataset entity id (`US`, `cp-hormuz`) → value. Keyed the way every renderer is keyed. */
  values: Map<string, number>;
}

/**
 * Which origin a value grade implies. A run-derived layer is simulated no matter which list it sits in.
 *
 * NOT `@commandagi/geo-core`'s `isMeasured`, deliberately, even though the grade vocabulary is now
 * shared with it (`schemas.ts`). The two answer different questions and part company on exactly one
 * grade: `isMeasured("missing")` is `false` — there is no number, so nothing was measured — while
 * this returns `"measured"`, because a hole in a published table is still something the studio READ,
 * and the series it belongs to is a measured series whichever of its cells came back empty. Routing
 * this through `isMeasured` would silently reclassify every dataset gap as simulated output, which is
 * the one conflation this module exists to prevent. It also takes `"mixed"`, which is a LAYER-level
 * answer with no observation-level counterpart.
 */
export function provenanceOf(quality: ValueQuality | "mixed"): GeoProvenance {
  return quality === "simulated" || quality === "forecast" ? "simulated" : "measured";
}

// ── Simulated ────────────────────────────────────────────────────────────────────────────────────────

/**
 * The series a trial's live simulation is emitting.
 *
 * Member ids become entity ids here and nowhere else: a solver publishes onto `nation:US` because that is
 * the bundle member a stage governs, and every map, legend and table in this applet is keyed on `US`.
 */
export function simulatedSeries(
  frame: GeoSimFrame,
  copy: GeoSeriesCopy,
): Array<GeoSeries & { quality: "simulated" }> {
  const labelOf = new Map(frame.stages.map((s) => [s.id, s.label]));
  return frame.signals.map((signal) => {
    const values = new Map<string, number>();
    for (const [member, value] of Object.entries(signal.values))
      values.set(geoEntityIdOf(member), value);
    return {
      id: signal.id,
      label: copy.quantities[signal.quantity],
      provenance: "simulated" as const,
      quality: "simulated" as const,
      unit: signal.unit,
      origin: `${labelOf.get(signal.stageId) ?? signal.solver} · ${signal.semantics}`,
      values,
    };
  });
}

// ── Measured ─────────────────────────────────────────────────────────────────────────────────────────

/** The minimum of a resolved layer this module reads — structural, so it needs no React types. */
export interface GeoMeasuredSource {
  path: string;
  name: string;
  units: string;
  values: Map<string, EntityValue>;
  legend: { quality: ValueQuality | "mixed" };
  loading: boolean;
}

/**
 * The series a trial is reading off its data source.
 *
 * A layer whose values are graded `simulated` (the virtual "Scenario impact" layer a batch run produces)
 * comes back with `provenance: "simulated"`, because where a number is stored says nothing about what kind
 * of number it is.
 */
export function measuredSeries(
  sources: readonly GeoMeasuredSource[],
  copy: GeoSeriesCopy,
): GeoSeries[] {
  const out: GeoSeries[] = [];
  for (const source of sources) {
    if (source.loading || source.values.size === 0) continue;
    const quality = source.legend.quality;
    const values = new Map<string, number>();
    for (const [entity, v] of source.values) values.set(entity, v.value);
    out.push({
      id: source.path,
      label: source.name,
      provenance: provenanceOf(quality),
      quality,
      unit: source.units,
      origin: source.path === "__impact__" ? copy.latestRun : source.path,
      values,
    });
  }
  return out;
}

// ── Summaries — what survives into `trial.state`, and therefore into Compare ─────────────────────────

/**
 * A whole series reduced to ONE number, with everything needed to say what that number is.
 *
 * The reduction is per-series and not per-cohort, so a trial's readouts stay readable at a glance, and it
 * is stated: a quantity in a unit is summed, a dimensionless one is averaged. Summing an index or a
 * withheld fraction across 40 countries is a number with no referent, and it is exactly the kind of number
 * that gets quoted.
 */
export interface GeoSeriesSummary {
  id: string;
  label: string;
  provenance: GeoProvenance;
  /** The word for {@link GeoSeries.quality} — what the readout label says out loud. */
  qualityWord: string;
  unit: string;
  origin: string;
  stat: GeoSeriesStat;
  value: number;
  /** How many entities contributed. A one-country total and a forty-country total are different facts. */
  count: number;
  /**
   * The readout's whole label, worded when the summary was taken.
   *
   * It is stored rather than assembled by `seriesReadouts`, because that function is called from
   * `lib/studio.ts` — which has no copy bag and must not grow one to word a string this module owns.
   * A summary is only ever produced at a surface that HAS the words, so this is where they land.
   */
  readoutLabel: string;
}

/**
 * The two reductions a series can carry, as {@link GeoSeriesSummary.stat} discriminators.
 *
 * These are the stored values Compare keys on and the readout copy switches on — not the words a
 * readout shows, which are looked up from the discriminator at the surface that prints them.
 */
export type GeoSeriesStat = "total" | "mean";
const MEAN_STAT = "mean";
const TOTAL_STAT = "total";

/** Units that name a ratio or an index rather than a quantity — averaged, never summed. */
function isDimensionless(unit: string): boolean {
  const u = unit.trim().toLowerCase();
  return (
    u === "" ||
    u === "fraction" ||
    u === "index" ||
    u.startsWith("index") ||
    u.startsWith("%") ||
    u.includes("share")
  );
}

export function summarizeSeries(series: GeoSeries, copy: GeoSeriesCopy): GeoSeriesSummary {
  const values = [...series.values.values()].filter((v) => Number.isFinite(v));
  const total = values.reduce((a, b) => a + b, 0);
  const stat = isDimensionless(series.unit) ? MEAN_STAT : TOTAL_STAT;
  const word = copy.quality[series.quality];
  return {
    id: series.id,
    label: series.label,
    provenance: series.provenance,
    qualityWord: word,
    unit: series.unit,
    origin: series.origin,
    stat,
    value: stat === MEAN_STAT ? (values.length ? total / values.length : 0) : total,
    count: values.length,
    readoutLabel: copy.readout({ stat, label: series.label, quality: word }),
  };
}

export function summarizeAll(
  series: readonly GeoSeries[],
  copy: GeoSeriesCopy,
): GeoSeriesSummary[] {
  return series.map((s) => summarizeSeries(s, copy));
}

/**
 * The readouts a cohort is scanned by — the Trial pane's tiles AND the Compare matrix read this one list.
 *
 * TWO INVARIANTS, both about the same failure:
 *
 *   1. The id is namespaced by provenance (`sim:` / `data:`). `compareMatrix` keys its rows on the readout
 *      id, so an un-namespaced id would put a simulated output requirement and a measured output figure on
 *      ONE row of the comparison — the two would be read as the same quantity for different trials, which
 *      is the precise mistake this module exists to make impossible.
 *   2. The label ends in the provenance word. An id is invisible; a reader compares labels.
 */
export function seriesReadouts(summaries: readonly GeoSeriesSummary[]): StudioReadout[] {
  return summaries.map((s) => ({
    id: `${s.provenance === "simulated" ? "sim" : "data"}:${s.id}`,
    label: s.readoutLabel,
    value: fmtValue(s.value, s.unit),
    numeric: s.value,
    ...(s.unit ? { unit: s.unit } : {}),
  }));
}

// ── Drawing a series ─────────────────────────────────────────────────────────────────────────────────

/**
 * A series as a drawable layer — the same shape a `.geolayer.tsx` file resolves to, so a simulated quantity
 * reaches the globe, the chart and the table through the code that already draws data rather than through
 * a second rendering path that would have to be kept in step with it.
 *
 * The value grade travels with every mark, which is what makes the legend's quality dot and the table's
 * provenance correct without either of them knowing this function exists.
 *
 * The series must carry ONE grade. A `mixed` series is mixed because its entities disagree, and flattening
 * that disagreement onto every mark would state a grade for entities that do not have it — so the type
 * refuses it, and a mixed source stays the resolved layer it already is.
 */
export function geoSeriesLayer(
  series: GeoSeries & { quality: ValueQuality },
  copy: GeoSeriesCopy,
): {
  path: string;
  name: string;
  layer: LayerData;
  dataset: null;
  values: Map<string, EntityValue>;
  scale: ResolvedScale;
  legend: LegendModel;
  units: string;
  loading: false;
} {
  const values = new Map<string, EntityValue>();
  for (const [entity, value] of series.values)
    values.set(entity, { value, quality: series.quality });
  const layer: LayerData = {
    renderer: "choropleth",
    // The PROVENANCE, verbatim. A `.geolayer.tsx`'s `category` is a grouping token an author writes into the
    // file, not a word any surface renders — nothing in `app/geo` reads it — so the two ids this series
    // can carry are already spelled by {@link GeoProvenance}, and a second pair of literals here would
    // be a copy of that union with nothing keeping it in step.
    category: series.provenance,
    scale: { kind: "linear", ramp: [] },
    opacity: 0.85,
    visible: true,
    units: series.unit,
  };
  const scale = resolveScale(layer.scale, [...series.values.values()]);
  return {
    path: `${series.provenance}:${series.id}`,
    // The name a table column and a chart row show. It carries the provenance word because those two
    // surfaces have no other place to put it.
    name: copy.seriesName({ label: series.label, quality: copy.quality[series.quality] }),
    layer,
    dataset: null,
    values,
    scale,
    legend: buildLegend(scale, series.unit, series.quality),
    units: series.unit,
    loading: false,
  };
}
