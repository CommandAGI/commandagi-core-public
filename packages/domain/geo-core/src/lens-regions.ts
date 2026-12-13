/**
 * THE REGIONS A LENS COLOURS (docs/matrix/lenses.md § regions): a TopoJSON topology decoded into polygons in
 * longitude/latitude, and the lookup that says which region holds a point.
 *
 * Two region sets: `countries` (Natural Earth 1:50m Admin 0 through world-atlas 2.0.2, public domain, keyed by ISO
 * 3166-1 alpha-3 through ./iso-numeric) and `us-states` (the Census Bureau's cartographic boundaries through us-atlas
 * 3.0.1, public domain, keyed `iso3166-2:US-<postal>`). Both files are in CommandAGI's Drive
 * (`cloud://home/user-commandagi/datasets/`), and the lens door serves them as they are; this module only reads them.
 *
 * The decoder is TopoJSON's grammar (https://github.com/topojson/topojson-specification): quantized arcs are
 * delta-coded and the transform maps them to degrees; a negative arc index is the arc reversed (~i). A ring that
 * crosses the antimeridian (Russia's Chukotka, Fiji) is unwrapped so its longitudes run on past ±180; a point is
 * tested at its longitude and a turn either way, so the ring holds what it covers and nothing across the globe.
 */
import { ISO_NUMERIC_TO_ALPHA3, NAMED_ALPHA3 } from "./iso-numeric.js";

/** A ring of [lon, lat] degrees, closed or not. */
export type LonLatRing = [number, number][];

export interface TopoGeometry {
  readonly type: string;
  readonly id?: string | number;
  readonly arcs?: unknown;
  readonly properties?: Record<string, unknown>;
}

export interface Topology {
  readonly type: "Topology";
  readonly transform?: { readonly scale: readonly [number, number]; readonly translate: readonly [number, number] };
  readonly arcs: readonly (readonly (readonly number[])[])[];
  readonly objects: Readonly<Record<string, { readonly type: string; readonly geometries: readonly TopoGeometry[] }>>;
}

/** One region: its id (the key a lens's values use), its name, its polygons (outer ring first, then holes). */
export interface Region {
  readonly id: string;
  readonly name: string;
  readonly polygons: readonly (readonly LonLatRing[])[];
  /** [west, south, east, north] degrees. */
  readonly bbox: readonly [number, number, number, number];
  /** Where a label or a marker for the region goes: the area centroid of its largest polygon, [lat, lon]. */
  readonly label: readonly [number, number];
}

/** The region sets a lens names. */
export type RegionSet = "countries" | "us-states";

/** Decode every arc of a topology into degrees, once. */
function decodeArcs(topo: Topology): LonLatRing[] {
  const t = topo.transform;
  return topo.arcs.map((arc) => {
    const out: LonLatRing = [];
    let x = 0, y = 0;
    for (const p of arc) {
      if (t) {
        x += p[0]!;
        y += p[1]!;
        out.push([x * t.scale[0] + t.translate[0], y * t.scale[1] + t.translate[1]]);
      } else out.push([p[0]!, p[1]!]);
    }
    return out;
  });
}

function ringOf(arcIndexes: readonly number[], arcs: LonLatRing[]): LonLatRing {
  const ring: LonLatRing = [];
  for (const i of arcIndexes) {
    const arc = (i < 0 ? arcs[~i]!.slice().reverse() : arcs[i]) ?? [];
    // Consecutive arcs share their joining point: keep it once.
    for (let k = ring.length ? 1 : 0; k < arc.length; k++) ring.push(arc[k]!);
  }
  // A step of more than 180° of longitude is the antimeridian, not a ring around the world: carry on past it.
  let shift = 0;
  for (let k = 1; k < ring.length; k++) {
    const raw = ring[k]![0] + shift, d = raw - ring[k - 1]![0];
    if (d > 180) shift -= 360;
    else if (d < -180) shift += 360;
    if (shift) ring[k] = [ring[k]![0] + shift, ring[k]![1]];
  }
  return ring;
}

/** Twice the signed area of a ring in degrees² (positive counter-clockwise), and its centroid. */
function ringArea(ring: LonLatRing): { a2: number; cx: number; cy: number } {
  let a2 = 0, cx = 0, cy = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [x0, y0] = ring[j]!, [x1, y1] = ring[i]!;
    const f = x0 * y1 - x1 * y0;
    a2 += f;
    cx += (x0 + x1) * f;
    cy += (y0 + y1) * f;
  }
  return a2 === 0 ? { a2: 0, cx: ring[0]?.[0] ?? 0, cy: ring[0]?.[1] ?? 0 } : { a2, cx: cx / (3 * a2), cy: cy / (3 * a2) };
}

/**
 * The regions of one object of a topology. `idOf` names a geometry's region id, or null for a geometry no lens can
 * colour (it is still returned, with an id of `unnamed:<name>`, so the basemap draws it).
 */
export function regionsOfTopology(topo: Topology, object: string, idOf: (g: TopoGeometry) => string | null): Region[] {
  const coll = topo.objects[object];
  if (!coll) throw new Error(`the topology has no object ${object}`);
  const arcs = decodeArcs(topo);
  const out: Region[] = [];
  for (const g of coll.geometries) {
    const polys: LonLatRing[][] =
      g.type === "Polygon"
        ? [(g.arcs as number[][]).map((r) => ringOf(r, arcs))]
        : g.type === "MultiPolygon"
          ? (g.arcs as number[][][]).map((p) => p.map((r) => ringOf(r, arcs)))
          : [];
    if (!polys.length) continue;
    let w = 180, s = 90, e = -180, n = -90, best = { a: -1, cx: 0, cy: 0 };
    for (const p of polys) {
      for (const [x, y] of p[0]!) {
        if (x < w) w = x;
        if (x > e) e = x;
        if (y < s) s = y;
        if (y > n) n = y;
      }
      const { a2, cx, cy } = ringArea(p[0]!);
      if (Math.abs(a2) > best.a) best = { a: Math.abs(a2), cx, cy };
    }
    const name = String(g.properties?.name ?? g.id ?? "");
    out.push({ id: idOf(g) ?? `unnamed:${name}`, name, polygons: polys, bbox: [w, s, e, n], label: [best.cy, best.cx] });
  }
  return out;
}

/** A country's id from a world-atlas geometry: `iso3:<alpha-3>`, or null where ISO gives it none. */
export function countryIdOf(g: TopoGeometry): string | null {
  const a3 = g.id !== undefined ? ISO_NUMERIC_TO_ALPHA3[String(g.id).padStart(3, "0")] : NAMED_ALPHA3[String(g.properties?.name ?? "")];
  return a3 ? `iso3:${a3}` : null;
}

/** FIPS state code → USPS postal code: us-atlas keys a state by its two-digit FIPS code. Census Bureau's table. */
const STATE_FIPS: Readonly<Record<string, string>> = Object.freeze({
  "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE", "11": "DC", "12": "FL",
  "13": "GA", "15": "HI", "16": "ID", "17": "IL", "18": "IN", "19": "IA", "20": "KS", "21": "KY", "22": "LA", "23": "ME",
  "24": "MD", "25": "MA", "26": "MI", "27": "MN", "28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH",
  "34": "NJ", "35": "NM", "36": "NY", "37": "NC", "38": "ND", "39": "OH", "40": "OK", "41": "OR", "42": "PA", "44": "RI",
  "45": "SC", "46": "SD", "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA", "54": "WV", "55": "WI",
  "56": "WY", "60": "AS", "66": "GU", "69": "MP", "72": "PR", "78": "VI",
});

/** A state's id from a us-atlas geometry: `iso3166-2:US-<postal>`. */
export function usStateIdOf(g: TopoGeometry): string | null {
  const postal = g.id !== undefined ? STATE_FIPS[String(g.id).padStart(2, "0")] : undefined;
  return postal ? `iso3166-2:US-${postal}` : null;
}

/** The postal code of a state id, or null. */
export function usPostalOf(id: string): string | null {
  return /^iso3166-2:US-([A-Z]{2})$/.exec(id)?.[1] ?? null;
}

/** The region set's object name and id rule. */
export const REGION_SETS: Readonly<Record<RegionSet, { readonly object: string; readonly idOf: (g: TopoGeometry) => string | null }>> = {
  countries: { object: "countries", idOf: countryIdOf },
  "us-states": { object: "states", idOf: usStateIdOf },
};

/** Even-odd ray test of [lon, lat] against one ring. */
export function inRing(lon: number, lat: number, ring: LonLatRing): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether a region holds a point: inside an outer ring and outside its holes. */
export function regionHolds(region: Region, lat: number, lon: number): boolean {
  const [w, s, e, n] = region.bbox;
  if (lat < s || lat > n) return false;
  for (const x of [lon, lon + 360, lon - 360]) {
    if (x < w || x > e) continue;
    for (const p of region.polygons) {
      if (!inRing(x, lat, p[0]!)) continue;
      let hole = false;
      for (let h = 1; h < p.length; h++) if (inRing(x, lat, p[h]!)) hole = true;
      if (!hole) return true;
    }
  }
  return false;
}

/** The grid cell size of the lookup, degrees. */
const CELL_DEG = 2;
const COLS = 360 / CELL_DEG;

/**
 * Which region holds a point. A 2° grid names the regions whose bounding box meets each cell, so a lookup tests a
 * few polygons, not 240. A point no polygon holds (the sea, a coast finer than 1:50m) has no region: never the
 * nearest one.
 */
export class RegionLookup {
  private readonly cells = new Map<number, Region[]>();
  readonly byId = new Map<string, Region>();
  constructor(readonly regions: readonly Region[]) {
    for (const r of regions) {
      this.byId.set(r.id, r);
      const [w, s, e, n] = r.bbox;
      const span = Math.min(COLS - 1, Math.floor((e + 180) / CELL_DEG) - Math.floor((w + 180) / CELL_DEG));
      for (let k = 0; k <= span; k++)
        for (let cy = Math.floor((s + 90) / CELL_DEG); cy <= Math.floor((n + 90) / CELL_DEG); cy++) {
          const cx = (((Math.floor((w + 180) / CELL_DEG) + k) % COLS) + COLS) % COLS;
          const key = cy * 1000 + cx;
          const list = this.cells.get(key);
          if (list) list.push(r);
          else this.cells.set(key, [r]);
        }
    }
  }
  regionAt(lat: number, lon: number): Region | null {
    const key = Math.floor((lat + 90) / CELL_DEG) * 1000 + ((Math.floor((lon + 180) / CELL_DEG) % COLS) + COLS) % COLS;
    for (const r of this.cells.get(key) ?? []) if (regionHolds(r, lat, lon)) return r;
    return null;
  }
}
