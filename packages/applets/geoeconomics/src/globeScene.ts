// What the globe draws, pure: the land polygons as the territory machinery sees them, the territory borders and
// the layers' marks, from one projection. The studio's Globe (ui/components/Globe.tsx) draws these as React SVG
// and keeps each in its own memo; the headless preview (src/preview.ts) draws the same as an SVG file.

import type { GeoPath, GeoProjection } from "d3-geo";
import { getRenderer, type GeoContext, type Mark } from "./layers";
import { territoryBorders, type LandData } from "./land";
import { NUM_TO_A2 } from "./iso";
import { resolveFlow, type ResolvedEntity } from "./world";
import type { TerritoryFeature, TerritoryLayer } from "./territoryColors";
import type { Viewport } from "./projection";
import type { ResolvedLayer } from "./resolvedLayers";

/** The polygons as the territory machinery sees them: a numeric id and the ISO the groupings key on. */
export function landFeatures(land: LandData): TerritoryFeature[] {
  return land.countries.map((f) => ({ id: Number(f.id), iso: NUM_TO_A2.get(Number(f.id)) }));
}

/**
 * The borders: the shared arcs between polygons the OUTLINE layer puts in different territories. Derived from
 * the topology (not the polygons) and projected as one path, so it costs one path element for the whole world.
 */
export function borderPathOf(land: LandData, features: readonly TerritoryFeature[], path: GeoPath, outline: TerritoryLayer): string {
  const byId = new Map(features.map((f) => [f.id, f]));
  const key = (id: number) => outline.territoryOf(byId.get(id) ?? { id });
  return path(territoryBorders(land, key)) ?? "";
}

export interface GlobeMarks {
  regions: Extract<Mark, { kind: "region" }>[];
  polylines: Extract<Mark, { kind: "polyline" }>[];
  arcs: Extract<Mark, { kind: "arc" }>[];
  discs: Extract<Mark, { kind: "disc" }>[];
  markers: Extract<Mark, { kind: "marker" }>[];
}

/** The marks the layers' renderers emit, by kind, in the order the globe stacks them. */
export function globeMarks(layers: readonly ResolvedLayer[], vp: Viewport, proj: GeoProjection, geo: GeoContext | undefined): GlobeMarks {
  const all: Mark[] = [];
  for (const rl of layers) {
    const r = getRenderer(rl.layer.renderer);
    if (!r) continue;
    all.push(...r.render({ values: rl.values, scale: rl.scale, vp, proj, geo, layer: rl.layer, places: rl.dataset?.places }));
  }
  return {
    regions: all.filter((m): m is Extract<Mark, { kind: "region" }> => m.kind === "region"),
    polylines: all.filter((m): m is Extract<Mark, { kind: "polyline" }> => m.kind === "polyline"),
    arcs: all.filter((m): m is Extract<Mark, { kind: "arc" }> => m.kind === "arc"),
    discs: all.filter((m): m is Extract<Mark, { kind: "disc" }> => m.kind === "disc"),
    markers: all.filter((m): m is Extract<Mark, { kind: "marker" }> => m.kind === "marker"),
  };
}

// ── 3-D Globe Flow Network & Solar Ring Eclipse Framing ─────────────────────────────────────────────

const RAD = Math.PI / 180;

/** A `(latDeg, lonDeg)` place as a unit vector in CommandAGI's 3-D globe frame (+Y north, +Z 0°E, +X 90°E). */
export function geoUnitVector(latDeg: number, lonDeg: number): [number, number, number] {
  const lat = latDeg * RAD;
  const lon = lonDeg * RAD;
  const c = Math.cos(lat);
  return [c * Math.sin(lon), Math.sin(lat), c * Math.cos(lon)];
}

/**
 * Unit solar vector placing the Sun directly behind the Earth relative to an observer over `(latDeg, lonDeg)`,
 * offset by `offsetDeg` at tangent-plane `azimuthDeg` (0° = east, 90° = north) so the globe frames an annular
 * ring eclipse with a diamond-ring cusp along that azimuth. Pure.
 */
export function eclipseSunDirection(
  latDeg: number,
  lonDeg: number,
  { azimuthDeg = 38, offsetDeg = 0.32 }: { azimuthDeg?: number; offsetDeg?: number } = {},
): [number, number, number] {
  const u = geoUnitVector(latDeg, lonDeg);
  const back: [number, number, number] = [-u[0], -u[1], -u[2]];
  const lon = lonDeg * RAD;
  const lat = latDeg * RAD;
  const east: [number, number, number] = [Math.cos(lon), 0, -Math.sin(lon)];
  const north: [number, number, number] = [-Math.sin(lat) * Math.sin(lon), Math.cos(lat), -Math.sin(lat) * Math.cos(lon)];
  const az = azimuthDeg * RAD;
  const off = offsetDeg * RAD;
  const c = Math.cos(off);
  const s = Math.sin(off);
  const tx = east[0] * Math.cos(az) + north[0] * Math.sin(az);
  const ty = east[1] * Math.cos(az) + north[1] * Math.sin(az);
  const tz = east[2] * Math.cos(az) + north[2] * Math.sin(az);
  const vx = back[0] * c + tx * s;
  const vy = back[1] * c + ty * s;
  const vz = back[2] * c + tz * s;
  const len = Math.hypot(vx, vy, vz) || 1;
  return [vx / len, vy / len, vz / len];
}

export type GeoFlowCategory = "energy" | "semiconductor" | "maritime" | "minerals";

export interface GeoFlowInput {
  /** `"ORIGIN>DEST"` over the studio's entity vocabulary (`COUNTRIES`, `POINTS`, or `geo:` URIs). */
  route: string;
  /** Relative flow magnitude (drives arc altitude, thickness, and luminance). */
  value: number;
  category: GeoFlowCategory;
}

export interface GeoFlowArc3D {
  route: string;
  category: GeoFlowCategory;
  value: number;
  /** Normalized `[0, 1]` magnitude across the network. */
  weight: number;
  opacity: number;
  points: [number, number, number][];
}

export interface GeoFlowNode3D {
  entity: ResolvedEntity;
  position: [number, number, number];
  /** Normalized `[0, 1]` hub throughput weight. */
  weight: number;
}

/**
 * Resolve `"ORIGIN>DEST"` geoeconomics routes through `resolveFlow` into elevated 3-D spherical great-circle
 * filament polylines and weighted hub nodes on the unit sphere (matching `packages/applets/matrix/src/globe`).
 */
export function buildGeoFlowNetwork3D(
  flows: readonly GeoFlowInput[],
  { segments = 56, minAltitude = 0.032, maxAltitude = 0.24 }: { segments?: number; minAltitude?: number; maxAltitude?: number } = {},
): { arcs: GeoFlowArc3D[]; nodes: GeoFlowNode3D[] } {
  const resolved: { flow: GeoFlowInput; from: ResolvedEntity; to: ResolvedEntity }[] = [];
  let maxVal = 0;
  for (const flow of flows) {
    const pair = resolveFlow(flow.route);
    if (!pair) continue;
    resolved.push({ flow, from: pair.from, to: pair.to });
    if (flow.value > maxVal) maxVal = flow.value;
  }
  const denom = maxVal > 0 ? maxVal : 1;
  const nodeSums = new Map<string, { entity: ResolvedEntity; total: number }>();
  const arcs: GeoFlowArc3D[] = [];

  for (const { flow, from, to } of resolved) {
    const a = geoUnitVector(from.lat, from.lng);
    const b = geoUnitVector(to.lat, to.lng);
    const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    const omega = Math.acos(dot);
    if (omega < 1e-4) continue;
    const weight = Math.max(0, Math.min(1, flow.value / denom));
    const spanNorm = Math.min(1, omega / Math.PI);
    const peakAlt = minAltitude + (maxAltitude - minAltitude) * (0.35 * spanNorm + 0.65 * Math.pow(spanNorm, 0.85)) * (0.68 + 0.32 * weight);
    const sinOmega = Math.sin(omega);
    const points: [number, number, number][] = [];
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const w0 = Math.sin((1 - t) * omega) / sinOmega;
      const w1 = Math.sin(t * omega) / sinOmega;
      const x = a[0] * w0 + b[0] * w1;
      const y = a[1] * w0 + b[1] * w1;
      const z = a[2] * w0 + b[2] * w1;
      const len = Math.hypot(x, y, z) || 1;
      const r = 1.003 + peakAlt * Math.sin(Math.PI * t);
      points.push([(x / len) * r, (y / len) * r, (z / len) * r]);
    }
    arcs.push({
      route: flow.route,
      category: flow.category,
      value: flow.value,
      weight,
      opacity: 0.28 + 0.62 * Math.pow(weight, 0.65),
      points,
    });
    for (const entity of [from, to]) {
      const cur = nodeSums.get(entity.id);
      if (cur) cur.total += flow.value;
      else nodeSums.set(entity.id, { entity, total: flow.value });
    }
  }

  let maxNode = 0;
  for (const n of nodeSums.values()) if (n.total > maxNode) maxNode = n.total;
  const nodeDenom = maxNode > 0 ? maxNode : 1;
  const nodes: GeoFlowNode3D[] = [...nodeSums.values()].map(({ entity, total }) => {
    const u = geoUnitVector(entity.lat, entity.lng);
    return {
      entity,
      position: [u[0] * 1.005, u[1] * 1.005, u[2] * 1.005],
      weight: total / nodeDenom,
    };
  });
  return { arcs, nodes };
}
