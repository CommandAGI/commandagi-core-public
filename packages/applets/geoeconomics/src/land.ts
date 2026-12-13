"use client";
// Loads real world vector geometry (Natural Earth via world-atlas) CLIENT-SIDE ONLY — the topojson is
// dynamically imported so it never enters the server/worker bundle. Decoded once and cached per resolution.
// Countries are indexed by alpha-2 so a choropleth can fill a real country's polygon from its dataset.
//
// Two resolutions, both FIRST-PARTY (bundled npm data, no runtime CDN / third-party tile server):
//   • "110m" (~108 KB) — the default; snappy for globe rotation.
//   • "50m"  (~756 KB) — crisper coastlines, loaded lazily for the zoomable mercator map (no raster tiles).

import { feature, mesh, neighbors } from "topojson-client";
import type { Feature, FeatureCollection, Geometry, MultiLineString } from "geojson";
import { NUM_TO_A2 } from "./iso";

export type LandResolution = "110m" | "50m";

/** The decoded topology, as topojson-client's own signature types it (world-atlas ships no types). */
type LandTopology = Parameters<typeof mesh>[0];

export interface LandData {
  /** All country polygons (the basemap). */
  countries: Feature<Geometry>[];
  /** Country polygon by alpha-2 (only those in our ISO table). */
  byIso: Map<string, Feature<Geometry>>;
  /**
   * The country ADJACENCY graph, index-aligned with `countries` — who shares a border with whom.
   *
   * It comes free with the topology: topojson stores shared boundaries as shared ARCS, so two countries
   * are neighbours exactly when their geometries reference the same arc. Deriving it from the decoded
   * polygons instead would mean an O(n²) geometric intersection test against coastline coordinates.
   * This is what the basemap's graph colouring runs over (`territoryColors.ts`).
   */
  neighbors: number[][];
  /** The topology itself, kept so BORDERS can be derived from the shared arcs (see {@link territoryBorders}). */
  topology: LandTopology;
}

/**
 * The borders of a territorial partition, as one line geometry.
 *
 * Borders are shared ARCS, which is why they are derived from the topology rather than from the decoded
 * polygons: `mesh` emits each shared boundary ONCE, so a border is drawn once at its true weight instead of
 * twice at double weight with a seam wherever two coasts disagree in the last decimal place. The filter is
 * where the territorial layer enters — an arc survives only when the two polygons meeting along it belong
 * to DIFFERENT territories, so outlining by region drops every intra-region border, and outlining by nation
 * keeps them all. topojson calls the filter with `(a, a)` for an exterior arc, so coastlines are excluded
 * by construction: the land silhouette is the polygons' own edge, not a border between two territories.
 */
export function territoryBorders(
  land: LandData,
  territoryOf: (numericId: number) => string,
): MultiLineString {
  const countries = (
    land.topology as unknown as { objects: { countries: Parameters<typeof mesh>[1] } }
  ).objects.countries;
  return mesh(
    land.topology,
    countries,
    (a, b) => territoryOf(Number(a.id)) !== territoryOf(Number(b.id)),
  );
}

const cache = new Map<LandResolution, Promise<LandData>>();

export function loadLand(res: LandResolution = "110m"): Promise<LandData> {
  const hit = cache.get(res);
  if (hit) return hit;
  const p = (async () => {
    // Literal import specifiers (the bundler needs them static) — one per resolution.
    const mod = (res === "50m"
      ? await import("world-atlas/countries-50m.json")
      : await import("world-atlas/countries-110m.json")) as unknown as { default?: unknown };
    // topojson topology — typed loosely (world-atlas ships no types); the decoded output is properly typed.
    const topo = (mod.default ?? mod) as Parameters<typeof feature>[0] & {
      objects: { countries: Parameters<typeof feature>[1] };
    };
    const fc = feature(topo, topo.objects.countries) as unknown as FeatureCollection<Geometry>;
    const byIso = new Map<string, Feature<Geometry>>();
    for (const f of fc.features) {
      const a2 = NUM_TO_A2.get(Number(f.id));
      if (a2) byIso.set(a2, f);
    }
    const geometries = (topo.objects.countries as unknown as { geometries: unknown[] }).geometries;
    const adjacency = neighbors(geometries as never) as number[][];
    return {
      countries: fc.features,
      byIso,
      neighbors: adjacency,
      topology: topo as unknown as LandTopology,
    };
  })();
  cache.set(res, p);
  return p;
}
