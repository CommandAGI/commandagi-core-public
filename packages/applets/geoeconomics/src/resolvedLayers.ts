// FILE state → RENDER state, pure: the enabled `.geolayer.tsx` files and their source `.dataset` (or `.geoformula.tsx`) files,
// evaluated to per-entity values at one timeline date, with a colour scale and a legend. The studio's hook
// (ui/components/useResolvedLayers.ts) reads the files from its store's cache; the headless preview
// (src/preview.ts) reads them once from the project's folder. Both resolve through `resolveLayers`, so a tile
// and the studio draw the same layers from the same files.

import { IMPACT_LAYER, applyLayerTransforms, evalDataset, type EntityValue } from "./layers";
import { evalFormula } from "./formula";
import { geoFileName } from "./code-files";
import { buildLegend, resolveScale, DIVERGING_RAMP, type LegendModel, type ResolvedScale } from "./scales";
import type { DatasetData, FormulaData, GeoFile, LayerData, SimulationData } from "./schemas";

/**
 * The grade a layer carries when its entities DISAGREE about their own grade — a `ValueQuality`
 * sentinel the legend and `lib/series.ts` both switch on, not a word anybody reads.
 */
const MIXED_QUALITY = "mixed";

/** A file as the resolver reads it: parsed, unreadable, or still being read. */
export type LayerFileEntry = { ok: true; file: GeoFile } | { ok: false; error: string } | { loading: true };

export interface ResolvedLayer {
  path: string;
  name: string;
  layer: LayerData;
  dataset: DatasetData | null;
  values: Map<string, EntityValue>;
  scale: ResolvedScale;
  legend: LegendModel;
  units: string;
  loading: boolean;
  /**
   * `metadata.networkRole` on the SOURCE DATASET file — what this data claims to be in a trial's flow
   * network (`lib/network.ts`). Absent means the dataset makes no such claim, which is the default and the
   * reason it takes no part in any simulation: a dataset's ROLE in a model is a statement its author makes,
   * never something inferred from its name or its shape.
   */
  role?: string;
  /** `metadata.ratePeriod` on the source dataset file — the rate's own time denominator. */
  ratePeriod?: string;
  /** `metadata.entityLevel` — which rung of the economic ladder this dataset's entities sit on. */
  entityLevel?: string;
}

export type LayerOverrides = Record<string, { opacity?: number; visible?: boolean }>;

const parsed = (e: LayerFileEntry | undefined): GeoFile | null => (e && "ok" in e && e.ok ? e.file : null);

/**
 * The files `paths` need that `files` does not hold yet: each layer, then its source dataset, its normalizer, its
 * formula and the formula's inputs. Call again after loading them: a layer's own file names the next ones.
 */
export function layerDependencies(paths: readonly string[], files: Readonly<Record<string, LayerFileEntry>>): string[] {
  const want: string[] = [];
  const need = (p: string | undefined) => {
    if (p && !files[p] && !want.includes(p)) want.push(p);
  };
  for (const path of paths) {
    if (path === IMPACT_LAYER) continue; // virtual — derived from a run, it has no file to load
    const entry = files[path];
    if (!entry) {
      need(path);
      continue;
    }
    const file = parsed(entry);
    if (!file) continue;
    const l = file.data as LayerData;
    need(l.sourceDataset);
    need(l.normalizeBy);
    if (l.sourceFormula) {
      const f = parsed(files[l.sourceFormula]);
      if (!files[l.sourceFormula]) need(l.sourceFormula);
      else if (f) for (const p of Object.values((f.data as FormulaData).inputs)) need(p);
    }
  }
  return want;
}

/**
 * Resolve layers (bottom→top draw order) to renderable data at `current`. `impactName` is the virtual impact
 * layer's name, already in the reader's language (a pure builder takes a word, not a translator).
 */
export function resolveLayers(
  paths: readonly string[],
  files: Readonly<Record<string, LayerFileEntry>>,
  current: string,
  overrides: LayerOverrides = {},
  impactName = IMPACT_LAYER,
): ResolvedLayer[] {
  const out: ResolvedLayer[] = [];
  for (const path of paths) {
    if (path === IMPACT_LAYER) {
      // The latest complete simulation's per-entity delta, as a diverging difference map. It is a
      // VIRTUAL layer: no layer file backs it because it is derived from a run — but it enables,
      // orders and draws exactly like every other layer rather than being a second mechanism beside
      // the layer list with its own toggle, its own store field and its own place in the toolbar.
      const impact = latestSimLayer(files, impactName);
      if (impact) out.push(impact);
      continue;
    }
    const entry = files[path];
    // A layer is named by its file's stem (`oil-production` for `oil-production.geolayer.tsx`).
    const name = geoFileName(path);
    const file = parsed(entry);
    if (!file) {
      out.push(emptyLayer(path, name, !entry || "loading" in entry));
      continue;
    }
    const layer = { ...(file.data as LayerData) };
    const ov = overrides[path];
    if (ov?.opacity !== undefined) layer.opacity = ov.opacity;
    if (ov?.visible !== undefined) layer.visible = ov.visible;
    if (!layer.visible) continue;

    // Formula-backed layer: evaluate the derived quantity from its inputs.
    let values: Map<string, EntityValue>;
    let dataset: DatasetData | null = null;
    let units = layer.units ?? "";
    // The source dataset's own declarations about its role in a model. Read off the FILE envelope rather
    // than the `data` payload because that is where a geo file's out-of-band claims live.
    let role: string | undefined;
    let ratePeriod: string | undefined;
    let entityLevel: string | undefined;
    if (layer.sourceFormula) {
      const f = parsed(files[layer.sourceFormula]);
      if (!f) {
        out.push(emptyLayer(path, name, true, layer));
        continue;
      }
      const formula = f.data as FormulaData;
      const inputs: Record<string, Map<string, EntityValue>> = {};
      let ready = true;
      for (const [n, p] of Object.entries(formula.inputs)) {
        const e = parsed(files[p]);
        if (!e) {
          ready = false;
          break;
        }
        inputs[n] = evalDataset(e.data as DatasetData, current);
      }
      if (!ready) {
        out.push(emptyLayer(path, name, true, layer));
        continue;
      }
      values = evalFormula(formula, inputs);
      units = layer.units ?? formula.outputUnit;
    } else {
      const ds = layer.sourceDataset ? parsed(files[layer.sourceDataset]) : null;
      dataset = ds ? (ds.data as DatasetData) : null;
      if (!dataset) {
        out.push(emptyLayer(path, name, true, layer));
        continue;
      }
      const meta = ds?.metadata;
      if (typeof meta?.networkRole === "string") role = meta.networkRole;
      if (typeof meta?.ratePeriod === "string") ratePeriod = meta.ratePeriod;
      if (typeof meta?.entityLevel === "string") entityLevel = meta.entityLevel;
      values = evalDataset(dataset, current);
      const d = layer.normalizeBy ? parsed(files[layer.normalizeBy]) : null;
      const denom = d ? evalDataset(d.data as DatasetData, current) : undefined;
      values = applyLayerTransforms(values, layer, denom);
      units = layer.units ?? dataset.units;
    }

    const scale = resolveScale(
      layer.scale,
      Array.from(values.values()).map((v) => v.value),
    );
    const qualities = new Set(Array.from(values.values()).map((v) => v.quality));
    const quality = qualities.size === 1 ? [...qualities][0]! : MIXED_QUALITY;
    out.push({
      path,
      name,
      layer,
      dataset,
      values,
      scale,
      legend: buildLegend(scale, units, quality),
      units,
      loading: false,
      ...(role ? { role } : {}),
      ...(ratePeriod ? { ratePeriod } : {}),
      ...(entityLevel ? { entityLevel } : {}),
    });
  }
  return out;
}

/** The virtual scenario-impact layer from the latest complete simulation among `files`. */
function latestSimLayer(files: Readonly<Record<string, LayerFileEntry>>, name: string): ResolvedLayer | null {
  let best: { data: SimulationData } | null = null;
  for (const [p, e] of Object.entries(files)) {
    const f = parsed(e);
    if (!p.endsWith(".simulation") || !f) continue;
    const data = f.data as SimulationData;
    if (data.status !== "complete" || !data.output?.deltas.length) continue;
    if (!best || data.startedAt > best.data.startedAt) best = { data };
  }
  if (!best) return null;
  const values = new Map<string, EntityValue>();
  let maxAbs = 1;
  for (const d of best.data.output!.deltas) {
    const pct = d.deltaPct * 100; // show as a percentage delta
    values.set(d.entity, { value: pct, quality: "simulated" });
    maxAbs = Math.max(maxAbs, Math.abs(pct));
  }
  const layer: LayerData = {
    renderer: "choropleth",
    category: "Impact",
    scale: { kind: "diverging", domain: [-maxAbs, maxAbs], ramp: DIVERGING_RAMP },
    opacity: 0.85,
    visible: true,
    units: "% Δ",
  };
  const scale = resolveScale(
    layer.scale,
    Array.from(values.values()).map((v) => v.value),
  );
  return {
    path: IMPACT_LAYER,
    name,
    layer,
    dataset: null,
    values,
    scale,
    legend: buildLegend(scale, "% Δ", "simulated"),
    units: "% Δ",
    loading: false,
  };
}

function emptyLayer(path: string, name: string, loading: boolean, layer?: LayerData): ResolvedLayer {
  const l: LayerData = layer ?? {
    renderer: "choropleth",
    category: "",
    scale: { kind: "linear", ramp: [] },
    opacity: 0.8,
    visible: true,
  };
  const scale = resolveScale(l.scale, []);
  return {
    path,
    name,
    layer: l,
    dataset: null,
    values: new Map(),
    scale,
    legend: buildLegend(scale, l.units ?? "", "missing"),
    units: l.units ?? "",
    loading,
  };
}
