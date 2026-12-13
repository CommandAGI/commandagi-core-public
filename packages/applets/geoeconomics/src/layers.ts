// The LAYER-RENDERER REGISTRY — the generalized rendering layer. Map components NEVER branch on a
// specific layer; they draw whatever `Mark[]` the active layer's registered renderer emits. Renderers get
// the resolved values, a scale, and the live projection (+ real country geometry for choropleths), and
// return hit-testable marks. Adding a quantitative map style = register one renderer here.

import type { GeoProjection, GeoPath } from "d3-geo";

/**
 * The virtual layer id for a scenario's IMPACT map — the latest complete simulation's per-entity delta.
 *
 * Impact used to be a second overlay mechanism: its own store flag, its own toolbar chip, its own branch
 * in the resolver. It is a layer. It has values per entity, a diverging scale, a legend and an opacity,
 * and the only thing that distinguishes it is that a RUN produces it rather than a file — which is a fact
 * about where its bytes come from, not about what it is. So it lives in `enabledLayers` like everything
 * else and `useResolvedLayers` materialises it when it is on.
 */
export const IMPACT_LAYER = "__impact__";
import type { Feature, Geometry } from "geojson";
import { entityLocation, resolveFlow } from "./world";
import { projectPt, arcPath, type Viewport } from "./projection";
import type { ResolvedScale } from "./scales";
import type { DatasetData, LayerData, ValueQuality } from "./schemas";
import { projectTectonicBoundaries, type TectonicBoundaryKind } from "./tectonics";
import { depthColor } from "./seismic";

export interface EntityValue {
  value: number;
  quality: ValueQuality;
}

/** Real geometry made available to renderers (choropleth fills a country's actual polygon). */
export interface GeoContext {
  byIso: Map<string, Feature<Geometry>>;
  path: GeoPath;
}

/** A drawable mark the globe renders + hit-tests. Screen coords / paths are pre-projected. */
export type Mark =
  | {
      kind: "region";
      path: string;
      color: string;
      opacity: number;
      entityId: string;
      value: number;
      quality: ValueQuality;
    }
  | {
      kind: "disc";
      x: number;
      y: number;
      r: number;
      color: string;
      opacity: number;
      entityId: string;
      value: number;
      quality: ValueQuality;
    }
  | {
      kind: "marker";
      x: number;
      y: number;
      color: string;
      label: string;
      entityId: string;
      value: number;
      quality: ValueQuality;
      symbol: "port" | "chokepoint" | "facility" | "mine" | "place";
    }
  | {
      kind: "arc";
      path: string;
      width: number;
      color: string;
      opacity: number;
      entityId: string;
      value: number;
    }
  | {
      kind: "polyline";
      path: string;
      width: number;
      color: string;
      opacity: number;
      dash?: string;
      entityId: string;
      label?: string;
      boundaryKind?: TectonicBoundaryKind;
      value?: number;
    };

export interface RenderInput {
  values: Map<string, EntityValue>;
  scale: ResolvedScale;
  vp: Viewport;
  proj: GeoProjection;
  geo?: GeoContext;
  layer: LayerData;
  /** Optional dataset places table for `"place"` datasets (earthquakes, weather stations, plants). */
  places?: DatasetData["places"];
}

/** Choropleth: fill each country's REAL polygon with its value color (falls back to a centroid disc for
 *  entities without a polygon — ports, chokepoints, small states). */
const choropleth: LayerRenderer = {
  id: "choropleth",
  geometry: "point",
  render({ values, scale, vp, proj, geo, layer }) {
    const marks: Mark[] = [];
    for (const [entity, { value, quality }] of values) {
      const feat = geo?.byIso.get(entity);
      if (feat && geo) {
        const d = geo.path(feat);
        if (d)
          marks.push({
            kind: "region",
            path: d,
            color: scale.color(value),
            opacity: layer.opacity,
            entityId: entity,
            value,
            quality,
          });
        continue;
      }
      const loc = entityLocation(entity);
      if (!loc) continue;
      const p = projectPt([loc.lng, loc.lat], proj, vp);
      if (!p.visible) continue;
      marks.push({
        kind: "disc",
        x: p.x,
        y: p.y,
        r: 7,
        color: scale.color(value),
        opacity: layer.opacity,
        entityId: entity,
        value,
        quality,
      });
    }
    return marks;
  },
};

/** Proportional symbols — disc AREA encodes the value (supports gazetteer entities and dataset places). */
const proportionalSymbol: LayerRenderer = {
  id: "proportional-symbol",
  geometry: "point",
  render({ values, scale, vp, proj, layer, places }) {
    const marks: Mark[] = [];
    const maxR = Math.max(10, vp.scale * 0.28);
    for (const [entity, { value, quality }] of values) {
      const loc = entityLocation(entity) ?? places?.[entity];
      if (!loc) continue;
      const p = projectPt([loc.lng, loc.lat], proj, vp);
      if (!p.visible) continue;
      const r = 3 + Math.sqrt(scale.norm(value)) * maxR;
      marks.push({
        kind: "disc",
        x: p.x,
        y: p.y,
        r,
        color: scale.color(value),
        opacity: layer.opacity,
        entityId: entity,
        value,
        quality,
      });
    }
    return marks;
  },
};

/** Point markers (ports/chokepoints/fabs/mines) — fixed glyph, value-colored. */
const pointMarkers: LayerRenderer = {
  id: "point",
  geometry: "point",
  render({ values, scale, vp, proj }) {
    const marks: Mark[] = [];
    for (const [entity, { value, quality }] of values) {
      const loc = entityLocation(entity);
      if (!loc || loc.kind === "country") continue;
      const p = projectPt([loc.lng, loc.lat], proj, vp);
      if (!p.visible) continue;
      marks.push({
        kind: "marker",
        x: p.x,
        y: p.y,
        color: scale.color(value),
        label: loc.name,
        entityId: entity,
        value,
        quality,
        symbol: loc.kind,
      });
    }
    return marks;
  },
};

/** Directional flow arcs — fine great-circle filaments whose thickness and opacity encode flow magnitude. */
const flowArcs: LayerRenderer = {
  id: "arc",
  geometry: "flow",
  render({ values, scale, vp, proj, layer }) {
    const marks: Mark[] = [];
    for (const [entity, { value }] of values) {
      const flow = resolveFlow(entity);
      if (!flow) continue;
      const path = arcPath([flow.from.lng, flow.from.lat], [flow.to.lng, flow.to.lat], proj, vp);
      if (!path) continue;
      const norm = Math.max(0, Math.min(1, scale.norm(value)));
      const mag = Math.pow(norm, 0.72);
      const width = 0.45 + mag * 1.9;
      marks.push({
        kind: "arc",
        path,
        width,
        color: scale.color(value),
        opacity: layer.opacity * (0.16 + 0.78 * mag),
        entityId: entity,
        value,
      });
    }
    return marks;
  },
};

/** Tectonic plate boundaries & fault lines — projected GeoJSON LineStrings styled by boundary kinematics. */
const tectonicBoundaries: LayerRenderer = {
  id: "polyline",
  geometry: "line",
  render({ proj, geo, layer }) {
    return projectTectonicBoundaries(proj, geo?.path).map((b) => ({
      kind: "polyline" as const,
      path: b.path,
      width: b.width,
      color: b.color,
      opacity: layer.opacity,
      dash: b.dash,
      entityId: b.id,
      label: b.name,
      boundaryKind: b.kind,
    }));
  },
};

const tectonicAlias: LayerRenderer = {
  ...tectonicBoundaries,
  id: "tectonic-boundaries",
};

/** Seismic catalog events — magnitude-scaled epicentral discs colored by hypocenter depth. */
const seismicEvents: LayerRenderer = {
  id: "seismic-events",
  geometry: "point",
  render({ values, scale, vp, proj, layer, places }) {
    const marks: Mark[] = [];
    for (const [entity, { value, quality }] of values) {
      const place = places?.[entity];
      const loc = place ?? entityLocation(entity);
      if (!loc) continue;
      const p = projectPt([loc.lng, loc.lat], proj, vp);
      if (!p.visible) continue;
      const depthRaw = place?.attributes?.depthKm;
      const depthKm = typeof depthRaw === "number" ? depthRaw : 15;
      // Exponential magnitude radius: M4.5 -> ~3.5px, M6.0 -> ~8px, M7.5+ -> ~16px
      const r = Math.max(2.5, Math.min(20, 2.2 * Math.pow(1.65, Math.max(0, value - 4.0))));
      marks.push({
        kind: "disc",
        x: p.x,
        y: p.y,
        r,
        color: place?.attributes?.depthKm !== undefined ? depthColor(depthKm) : scale.color(value),
        opacity: layer.opacity,
        entityId: entity,
        value,
        quality,
      });
    }
    return marks;
  },
};

/** Global surface wind vectors — directional arrow shafts projected at each weather grid point. */
const windVectors: LayerRenderer = {
  id: "wind-vector",
  geometry: "line",
  render({ values, scale, vp, proj, layer, places }) {
    const marks: Mark[] = [];
    for (const [entity, { value }] of values) {
      const place = places?.[entity];
      const loc = place ?? entityLocation(entity);
      if (!loc) continue;
      const p = projectPt([loc.lng, loc.lat], proj, vp);
      if (!p.visible) continue;
      // Meteorological wind direction is "blowing FROM"; vector points downwind (+180 deg)
      const fromDeg =
        typeof place?.attributes?.windDirectionDeg === "number"
          ? place.attributes.windDirectionDeg
          : 270;
      const toRad = ((fromDeg + 180) * Math.PI) / 180;
      const norm = Math.max(0.15, Math.min(1, scale.norm(value)));
      const len = 8 + norm * 16;
      const dx = Math.sin(toRad) * len;
      const dy = -Math.cos(toRad) * len;
      const x2 = p.x + dx;
      const y2 = p.y + dy;
      // Arrowhead wings
      const headLen = Math.min(5, len * 0.35);
      const wing1 = toRad + (150 * Math.PI) / 180;
      const wing2 = toRad - (150 * Math.PI) / 180;
      const path =
        `M${p.x.toFixed(1)} ${p.y.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}` +
        `M${(x2 + Math.sin(wing1) * headLen).toFixed(1)} ${(y2 - Math.cos(wing1) * headLen).toFixed(1)}` +
        `L${x2.toFixed(1)} ${y2.toFixed(1)}` +
        `L${(x2 + Math.sin(wing2) * headLen).toFixed(1)} ${(y2 - Math.cos(wing2) * headLen).toFixed(1)}`;
      marks.push({
        kind: "polyline",
        path,
        width: 1.2 + norm * 0.9,
        color: scale.color(value),
        opacity: layer.opacity,
        entityId: entity,
        label: place?.name,
        value,
      });
    }
    return marks;
  },
};

export interface LayerRenderer {
  id: string;
  geometry: "point" | "flow" | "line";
  render(input: RenderInput): Mark[];
}

const RENDERERS = new Map<string, LayerRenderer>(
  [
    choropleth,
    proportionalSymbol,
    pointMarkers,
    flowArcs,
    tectonicBoundaries,
    tectonicAlias,
    seismicEvents,
    windVectors,
  ].map((r) => [r.id, r]),
);

export function getRenderer(id: string): LayerRenderer | undefined {
  return RENDERERS.get(id);
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────
// Dataset evaluation — resolve a dataset to per-entity values at a given date (nearest ≤ date)
// ─────────────────────────────────────────────────────────────────────────────────────────────────

export function evalDataset(ds: DatasetData, date: string): Map<string, EntityValue> {
  const out = new Map<string, EntityValue>();
  const byEntity = new Map<string, DatasetData["observations"]>();
  for (const o of ds.observations) {
    if (o.value === null) continue;
    const arr = byEntity.get(o.entity) ?? [];
    arr.push(o);
    byEntity.set(o.entity, arr);
  }
  for (const [entity, obs] of byEntity) {
    let chosen = obs[0]!;
    if (ds.temporalResolution !== "none") {
      const eligible = obs
        .filter((o) => !o.date || o.date <= date)
        .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
      chosen =
        eligible.at(-1) ?? obs.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))[0]!;
    }
    out.set(entity, { value: chosen.value ?? 0, quality: chosen.quality ?? "observed" });
  }
  return out;
}

export function applyLayerTransforms(
  values: Map<string, EntityValue>,
  layer: LayerData,
  denominator?: Map<string, EntityValue>,
): Map<string, EntityValue> {
  let out = values;
  if (denominator) {
    out = new Map();
    for (const [entity, v] of values) {
      const d = denominator.get(entity)?.value;
      if (d && d !== 0) out.set(entity, { value: v.value / d, quality: v.quality });
    }
  }
  if (layer.filter) {
    const [lo, hi] = layer.filter;
    const filtered = new Map<string, EntityValue>();
    for (const [entity, v] of out) if (v.value >= lo && v.value <= hi) filtered.set(entity, v);
    out = filtered;
  }
  return out;
}
