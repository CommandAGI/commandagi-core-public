// WATER — where the photoreal ground is water, at what height its surface stands, and how rough the wind makes it
// (docs/worlds-and-runs.md § the Matrix's photoreal ground, § water). Also the mapped things that explain LiDAR returns
// that are not trees: water under them, masts, towers, cranes, power lines and bridges.
//
// The mask is OBSERVED: OpenStreetMap's coastline (land on its left, water on its right) and its water areas, cut by its
// piers and breakwaters, and checked against 3DEP's shoreline (a 3DEP DEM is hydro-flattened: its open water is one
// constant height, below which nothing on land lies flat). The surface's height is NOAA's mean sea level at the nearest
// tide station, in the elevation's own datum (NAVD88). The waves are SYNTHETIC: a renderer draws them; their roughness is
// the Cox–Munk slope statistics at the weather stream's wind, a rule, not a measurement of these waves.
//
// Pure: Overpass JSON in, masks and numbers out. The door fetches the features (`osm-features`, ./ground-sources.ts).

import type { TileCoord } from "./terrain.js";
import type { GroundProvenance } from "./ground-sources.js";
import { FEATURES_MARGIN, OSM_FEATURES_SOURCE, latToMerc, lonToMerc, mercToLat, mercToLon, tileMercatorBounds } from "./ground-sources.js";
import type { OsmElement } from "./buildings.js";
import { bridgeDecks, type BridgeDeck } from "./bridges.js";
import { HKO_TIDE_CREDIT, TIDE_CREDIT, TIDE_STATION_RANGE_M, hkoTideLevel, nearestHkoTideStation, nearestTideStation, tideLevel, type TidePoint } from "./tide.js";

export type LatLon = [number, number];

/** What a tree-like LiDAR top may be instead, by the OSM tags that map it. */
export type StructureKind = "mast" | "crane" | "power line" | "power tower" | "aerialway" | "bridge";

/** How far from a mapped structure (m, on the ground) a top is that structure's returns. */
export const STRUCTURE_RADIUS_M: Readonly<Record<StructureKind, number>> = Object.freeze({
  mast: 6,
  crane: 10,
  // A transmission corridor is cleared of trees; a distribution line runs over street trees, so its band is narrow.
  "power line": 4,
  "power tower": 8,
  aerialway: 4,
  bridge: 12,
});

export interface WaterFeatures {
  /** Coastline chains, joined where their ways share a node: land on the left, water on the right. */
  coastlines: LatLon[][];
  /** Water areas (lakes, reservoirs, riverbanks): each the edges of its rings, filled even–odd. */
  areas: LatLon[][][];
  /** Piers, breakwaters and groynes: land over water. A closed way is an area; a line has a width (m). */
  piers: Array<{ points: LatLon[]; area: boolean; widthM: number }>;
  /** Mapped structures that stand above the ground: a node is one point, a way its line. */
  structures: Array<{ kind: StructureKind; points: LatLon[] }>;
  /** The bridges' decks (./bridges.ts): where a return is a deck's, not a crown's. Absent where the answer was not read for them. */
  decks?: BridgeDeck[];
}

const WATER_AREA = (t: Record<string, string>) =>
  t.natural === "water" || t.waterway === "riverbank" || t.landuse === "reservoir" || t.landuse === "basin";
const PIER = /^(pier|breakwater|groyne)$/;

function structureKind(t: Record<string, string>): StructureKind | null {
  const mm = t.man_made;
  if (mm === "crane") return "crane";
  if (mm && /^(mast|tower|communications_tower|flagpole|chimney)$/.test(mm)) return "mast";
  if (t.power === "line" || t.power === "minor_line") return "power line";
  if (t.power === "tower") return "power tower";
  if (t.aerialway && t.aerialway !== "station") return "aerialway";
  if (t.bridge && t.bridge !== "no") return "bridge";
  return null;
}

/** The OSM features of an Overpass answer (ground-sources `featuresQuery`): water, piers and the structures that stand above ground. */
export function osmFeatures(answer: { elements?: OsmElement[] }): WaterFeatures {
  const nodes = new Map<number, LatLon>();
  const ways = new Map<number, OsmElement>();
  const els = answer.elements ?? [];
  for (const e of els) {
    if (e.type === "node" && e.lat !== undefined && e.lon !== undefined) nodes.set(e.id, [e.lat, e.lon]);
    else if (e.type === "way") ways.set(e.id, e);
  }
  const line = (w: OsmElement | undefined): LatLon[] | null => {
    const pts = w?.nodes?.map((n) => nodes.get(n));
    return pts && pts.length >= 2 && pts.every(Boolean) ? (pts as LatLon[]) : null;
  };
  const out: WaterFeatures = { coastlines: [], areas: [], piers: [], structures: [], decks: bridgeDecks(answer) };
  // Coastline ways are joined end to start by node id, so a vertex between two ways has both its segments.
  const coast = [...ways.values()].filter((w) => w.tags?.natural === "coastline" && w.nodes && w.nodes.length >= 2);
  const byStart = new Map<number, OsmElement>();
  for (const w of coast) byStart.set(w.nodes![0]!, w);
  const used = new Set<number>();
  const hasPredecessor = new Set(coast.map((w) => w.nodes!.at(-1)!));
  const chainFrom = (w: OsmElement): number[] => {
    const ids: number[] = [...w.nodes!];
    used.add(w.id);
    for (let next = byStart.get(ids.at(-1)!); next && !used.has(next.id); next = byStart.get(ids.at(-1)!)) {
      used.add(next.id);
      ids.push(...next.nodes!.slice(1));
    }
    return ids;
  };
  // Chains that start where no way ends first (open chains), then what is left (closed rings).
  for (const w of coast) if (!hasPredecessor.has(w.nodes![0]!) && !used.has(w.id)) pushChain(chainFrom(w));
  for (const w of coast) if (!used.has(w.id)) pushChain(chainFrom(w));
  function pushChain(ids: number[]) {
    const pts = ids.map((n) => nodes.get(n));
    if (pts.length >= 2 && pts.every(Boolean)) out.coastlines.push(pts as LatLon[]);
  }
  const members = new Set<number>();
  for (const e of els) {
    if (e.type !== "relation" || !e.tags || !WATER_AREA(e.tags)) continue;
    const rings: LatLon[][] = [];
    for (const m of e.members ?? []) {
      if (m.type !== "way") continue;
      members.add(m.ref);
      const l = line(ways.get(m.ref));
      if (l) rings.push(l);
    }
    if (rings.length) out.areas.push(rings);
  }
  for (const w of ways.values()) {
    const t = w.tags;
    if (!t) continue;
    const l = line(w);
    if (!l) continue;
    const closed = w.nodes![0] === w.nodes!.at(-1);
    if (WATER_AREA(t) && closed && !members.has(w.id)) out.areas.push([l]);
    else if (t.man_made && PIER.test(t.man_made))
      out.piers.push({ points: l, area: closed && t.area !== "no", widthM: Number.parseFloat(t.width ?? "") || (t.man_made === "pier" ? 3 : 5) });
    const k = structureKind(t);
    if (k) out.structures.push({ kind: k, points: l });
  }
  for (const e of els) {
    if (e.type !== "node" || !e.tags) continue;
    const k = structureKind(e.tags);
    if (k && e.lat !== undefined && e.lon !== undefined) out.structures.push({ kind: k, points: [[e.lat, e.lon]] });
  }
  return out;
}

/**
 * The features tile a terrain tile's water mask reads: its ancestor two zooms up, between zoom 10 and 14. One Overpass
 * query then serves sixteen tiles (the ancestor's margin holds every one's), and a far tile's is one large query rather
 * than none. A trees tile reads its own zoom-16 tile, which also holds the structures.
 */
export function waterFeaturesTile(t: TileCoord): TileCoord {
  const z = Math.max(10, Math.min(14, t.z - 2, t.z));
  return { z, x: t.x >> (t.z - z), y: t.y >> (t.z - z) };
}

/**
 * The cells a side of a tile's water mask by its zoom: a far tile is a few hundred pixels on screen, and over Hong
 * Kong's coastline a zoom-12 tile's 128 × 128 took 130 ms of the page's thread (2026-11-07).
 */
export function maskCells(z: number): number {
  return z >= 15 ? 256 : z >= 14 ? 128 : 64;
}

// ── the water's surface ─────────────────────────────────────────────────────────────────────────────────────────

export interface WaterLevel {
  /** The surface's height in the elevation's datum (NAVD88: the heights 3DEP and the terrain tiles give). */
  heightM: number;
  provenance: GroundProvenance;
}

/**
 * The water's surface at a place: with the tide station's predictions (`tide`, the points CO-OPS gave for the station
 * `nearestTideStation` names) and an instant, the predicted tide at that instant; without them, the station's mean sea
 * level. Past every station in range it is the datum's zero, and says so.
 */
export function waterLevel(latDeg: number, lonDeg: number, tide?: { points: ReadonlyArray<TidePoint>; instantMs: number }): WaterLevel {
  const near = nearestTideStation(latDeg, lonDeg);
  if (near && tide) {
    const lvl = tideLevel(near.station, near.distanceM, tide.points, tide.instantMs);
    if (lvl) return { heightM: lvl.heightM, provenance: lvl.provenance };
  }
  if (near) {
    const { station: best, distanceM: bestD } = near;
    return {
      heightM: best.mslAboveNavd88M,
      provenance: {
        kind: "observed",
        source: `NOAA CO-OPS tide station ${best.id} (${best.name}) datums`,
        licence: "public-domain",
        attribution: TIDE_CREDIT,
        date: best.epoch,
        method: `mean sea level over the ${best.epoch} tidal epoch, ${best.mslAboveNavd88M} m above NAVD88, ${(bestD / 1000).toFixed(0)} km away`,
      },
    };
  }
  const hk = nearestHkoTideStation(latDeg, lonDeg);
  if (hk && tide) {
    const lvl = hkoTideLevel(hk.station, hk.distanceM, tide.points, tide.instantMs);
    if (lvl) return { heightM: lvl.heightM, provenance: lvl.provenance };
  }
  if (hk) {
    return {
      heightM: 0,
      provenance: {
        kind: "observed",
        source: `Hong Kong Observatory tide station ${hk.station.id} (${hk.station.name}) mean sea level`,
        licence: "data.gov.hk terms: free use with the source named",
        attribution: HKO_TIDE_CREDIT,
        date: hk.station.epoch,
        method: `mean sea level over ${hk.station.epoch}: the elevation model's own zero, ${(hk.distanceM / 1000).toFixed(0)} km from the station; no tide predicted for this instant`,
      },
    };
  }
  return {
    heightM: 0,
    provenance: {
      kind: "synthetic",
      source: "no tide station in range",
      licence: "none",
      attribution: "",
      method: `no tide station within ${TIDE_STATION_RANGE_M / 1000} km: the surface is drawn at the elevation datum's zero`,
    },
  };
}

/**
 * The microfacet roughness (three.js and Blender `roughness`, α = roughness²) of a sea under a wind (m/s at 10 m): Cox
 * and Munk's (1954) clean-surface mean square slope σ² = 0.003 + 5.12·10⁻³·U₁₂.₅, with the 10 m wind raised to 12.5 m by
 * the 1/7 power law, taken as the GGX slope α² = σ². A rule from the slope statistics of real seas, not a measurement
 * of these waves.
 */
export function waterRoughness(windMps: number): number {
  const u = Math.max(0, windMps) * (12.5 / 10) ** (1 / 7);
  const sigma2 = 0.003 + 5.12e-3 * u;
  return Math.sqrt(Math.sqrt(sigma2));
}

/** The provenance of drawn waves: synthetic, their roughness from the wind by Cox–Munk. */
export function waveProvenance(windMps: number, windFrom: string): GroundProvenance {
  return {
    kind: "synthetic",
    source: "drawn waves",
    licence: "none",
    attribution: "",
    method: `microfacet roughness ${waterRoughness(windMps).toFixed(3)} from Cox–Munk slope statistics at ${windMps.toFixed(1)} m/s wind (${windFrom}); the wave shapes are drawn, not observed`,
  };
}

// ── the mask ────────────────────────────────────────────────────────────────────────────────────────────────────

/** A tile's heights as the terrain gives them: `px` × `px` samples, rows from the north; `edge` when the outer ones lie ON the edges. */
export interface MaskHeights {
  data: ArrayLike<number>;
  px: number;
  edge: boolean;
  /** "3dep" turns on the shoreline check (a hydro-flattened DEM); any other source only decides a tile with no coast. */
  source: string;
}

export interface WaterMask {
  tile: TileCoord;
  /** Cells a side; `mask[j * n + i]` is 1 for water, rows from the north. */
  n: number;
  mask: Uint8Array;
  /** Water cells by what made them, and land cells 3DEP took back. */
  counts: { water: number; sea: number; area: number; pier: number; raised: number; lowered: number };
  /** How the open sea was decided: by the coastline, by the heights (no coast near the tile), or not at all. */
  sea: "coastline" | "heights" | "undecided";
  /** 3DEP's hydro-flattened height in this tile (m), when one was found. */
  hydroLevelM: number | null;
  provenance: GroundProvenance;
}

/** A water cell 3DEP shows this far above the surface (m) stands out of the water: a pier, a sea wall, a misdrawn line. */
export const STANDS_OUT_M = 1.5;
/** A hydro-flattened land cell this close to the coastline (m) is water the coastline missed. */
export const SHORE_BAND_M = 30;

type Seg = { ax: number; ay: number; bx: number; by: number; na: [number, number] | null; nb: [number, number] | null };

/**
 * The water of a tile at `n × n` cells. The open sea is the right side of the nearest coastline segment (an exact test:
 * no coastline lies between a cell and its nearest one, and the features reach `FEATURES_MARGIN` past the tile so that
 * one is in them); a tile with no coastline that near is all sea or all land, which its heights decide (their median at
 * or under the surface is sea). Water areas are added, piers taken out. With 3DEP heights, a water cell standing
 * `STANDS_OUT_M` over the surface is land, and a land cell on 3DEP's hydro-flattened level within `SHORE_BAND_M` of the
 * coast is water. `levelM` is the MEAN sea level, never the tide: a tide under 3DEP's flattened water (−0.30 m at
 * Sausalito) would make a coastless tile of open bay land; the tide moves the shoreline through the bed
 * (`waterSurface`, ./water-surface.ts).
 */
export function waterMask(f: WaterFeatures, tile: TileCoord, opts: { n?: number; heights?: MaskHeights; levelM?: number } = {}): WaterMask {
  const n = opts.n ?? 256;
  const [minX, minY, maxX, maxY] = tileMercatorBounds(tile);
  const sc = n / (maxX - minX);
  // Cell space, y up: X east 0 → n, Y north 0 → n; cell (i, j) has its centre at (i + .5, n − j − .5).
  const P = ([lat, lon]: LatLon): [number, number] => [(lonToMerc(lon) - minX) * sc, (latToMerc(lat) - minY) * sc];
  const latMid = mercToLat((minY + maxY) / 2);
  const cellM = (maxX - minX) / n / (1 / Math.cos((latMid * Math.PI) / 180));
  const level = opts.levelM ?? 0;
  const lo = -FEATURES_MARGIN * n, hi = (1 + FEATURES_MARGIN) * n;
  const segs: Seg[] = [];
  for (const chain of f.coastlines) {
    const pts = chain.map(P);
    const closed = chain.length > 2 && chain[0]![0] === chain.at(-1)![0] && chain[0]![1] === chain.at(-1)![1];
    const m = pts.length - 1;
    const rightNormal = (k: number): [number, number] => {
      const a = pts[k]!, b = pts[k + 1]!;
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
    };
    for (let k = 0; k < m; k++) {
      const c = clip(pts[k]!, pts[k + 1]!, lo, hi);
      if (!c) continue;
      const nk = rightNormal(k);
      const prev = k > 0 ? k - 1 : closed ? m - 1 : -1, next = k < m - 1 ? k + 1 : closed ? 0 : -1;
      // A joint's pseudo-normal (the sum of its two segments' normals) decides a cell whose nearest point is the joint.
      const joint = (o: number): [number, number] | null => {
        if (o < 0) return null;
        const q = rightNormal(o);
        return [nk[0] + q[0], nk[1] + q[1]];
      };
      segs.push({ ax: c[0], ay: c[1], bx: c[2], by: c[3], na: c[4] ? joint(prev) : null, nb: c[5] ? joint(next) : null });
    }
  }
  const mask = new Uint8Array(n * n);
  const dist = new Float32Array(n * n).fill(Infinity);
  const counts = { water: 0, sea: 0, area: 0, pier: 0, raised: 0, lowered: 0 };
  let sea: WaterMask["sea"] = "coastline";
  const heightAt = (i: number, j: number): number | undefined => {
    const h = opts.heights;
    if (!h) return undefined;
    const u = (i + 0.5) / n, v = (j + 0.5) / n;
    const sx = h.edge ? Math.round(u * (h.px - 1)) : Math.min(h.px - 1, Math.floor(u * h.px));
    const sy = h.edge ? Math.round(v * (h.px - 1)) : Math.min(h.px - 1, Math.floor(v * h.px));
    return h.data[sy * h.px + sx];
  };
  if (segs.length) {
    const B = Math.max(1, Math.round(n / 16));
    const nb = Math.ceil(n / B), half = (B * Math.SQRT2) / 2;
    for (let bj = 0; bj < nb; bj++)
      for (let bi = 0; bi < nb; bi++) {
        const cx = (bi + 0.5) * B, cy = (bj + 0.5) * B;
        let dc = Infinity;
        const ds = segs.map((s) => {
          const d = segDist(s, cx, cy).d;
          if (d < dc) dc = d;
          return d;
        });
        const cand = segs.filter((_, k) => ds[k]! <= dc + 2 * half);
        for (let y = bj * B; y < Math.min(n, (bj + 1) * B); y++)
          for (let x = bi * B; x < Math.min(n, (bi + 1) * B); x++) {
            const px = x + 0.5, py = y + 0.5;
            let best = Infinity, water = false;
            for (const s of cand) {
              const r = segDist(s, px, py);
              if (r.d < best) (best = r.d), (water = sideIsWater(s, r.t, px, py));
            }
            // Y up in cell space; the mask's rows run from the north.
            const c = (n - 1 - y) * n + x;
            dist[c] = best;
            if (water) mask[c] = 1;
          }
      }
  } else {
    let below = 0, known = 0;
    for (let j = 0; j < n; j += 4)
      for (let i = 0; i < n; i += 4) {
        const h = heightAt(i, j);
        if (h === undefined || !Number.isFinite(h)) continue;
        known++;
        if (h <= level) below++;
      }
    if (!known) sea = "undecided";
    else {
      sea = "heights";
      if (below * 2 > known) mask.fill(1);
    }
  }
  for (let c = 0; c < n * n; c++) counts.sea += mask[c]!;
  // Water areas, even–odd over all their edges, by scanline.
  for (const area of f.areas) {
    const rings = area.map((r) => r.map(P));
    let ymin = Infinity, ymax = -Infinity, xmin = Infinity, xmax = -Infinity;
    for (const r of rings) for (const [x, y] of r) (ymin = Math.min(ymin, y)), (ymax = Math.max(ymax, y)), (xmin = Math.min(xmin, x)), (xmax = Math.max(xmax, x));
    if (ymax < 0 || ymin > n || xmax < 0 || xmin > n) continue;
    for (let j = 0; j < n; j++) {
      const yc = n - j - 0.5;
      const xs: number[] = [];
      for (const r of rings)
        for (let k = 0; k + 1 < r.length; k++) {
          const a = r[k]!, b = r[k + 1]!;
          if (a[1] > yc !== b[1] > yc) xs.push(a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil(xs[k]! - 0.5)), i1 = Math.min(n - 1, Math.floor(xs[k + 1]! - 0.5));
        for (let i = i0; i <= i1; i++) if (!mask[j * n + i]) (mask[j * n + i] = 1), counts.area++;
      }
    }
  }
  // Piers and breakwaters are land: an area by scanline, a line by its width.
  for (const p of f.piers) {
    const pts = p.points.map(P);
    const halfW = Math.max(0.5, p.widthM / 2 / cellM);
    if (p.area) {
      for (let j = 0; j < n; j++) {
        const yc = n - j - 0.5;
        const xs: number[] = [];
        for (let k = 0; k + 1 < pts.length; k++) {
          const a = pts[k]!, b = pts[k + 1]!;
          if (a[1] > yc !== b[1] > yc) xs.push(a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        }
        xs.sort((a, b) => a - b);
        for (let k = 0; k + 1 < xs.length; k += 2)
          for (let i = Math.max(0, Math.ceil(xs[k]! - 0.5)); i <= Math.min(n - 1, Math.floor(xs[k + 1]! - 0.5)); i++)
            if (mask[j * n + i]) (mask[j * n + i] = 0), counts.pier++;
      }
    }
    for (let k = 0; k + 1 < pts.length; k++) {
      const s: Seg = { ax: pts[k]![0], ay: pts[k]![1], bx: pts[k + 1]![0], by: pts[k + 1]![1], na: null, nb: null };
      const x0 = Math.max(0, Math.floor(Math.min(s.ax, s.bx) - halfW)), x1 = Math.min(n - 1, Math.ceil(Math.max(s.ax, s.bx) + halfW));
      const y0 = Math.max(0, Math.floor(Math.min(s.ay, s.by) - halfW)), y1 = Math.min(n - 1, Math.ceil(Math.max(s.ay, s.by) + halfW));
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const c = (n - 1 - y) * n + x;
          if (mask[c] && segDist(s, x + 0.5, y + 0.5).d <= halfW) (mask[c] = 0), counts.pier++;
        }
    }
  }
  // 3DEP's shoreline: its open water is one flat height, and nothing standing out of the water is water.
  let hydroLevelM: number | null = null;
  if (opts.heights?.source === "3dep") {
    const bins = new Map<number, number>();
    let total = 0;
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const h = heightAt(i, j);
        if (h === undefined || !Number.isFinite(h)) continue;
        total++;
        if (h <= level + 0.5) bins.set(Math.round(h * 100), (bins.get(Math.round(h * 100)) ?? 0) + 1);
      }
    let mode = 0, modeN = 0;
    for (const [b, k] of bins) if (k > modeN) (mode = b), (modeN = k);
    if (total && modeN >= 0.02 * total) hydroLevelM = mode / 100;
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const c = j * n + i;
        const h = heightAt(i, j);
        if (h === undefined || !Number.isFinite(h)) continue;
        if (mask[c] && h > level + STANDS_OUT_M) (mask[c] = 0), counts.raised++;
        else if (!mask[c] && hydroLevelM !== null && Math.abs(h - hydroLevelM) <= 0.015 && dist[c]! * cellM <= SHORE_BAND_M) (mask[c] = 1), counts.lowered++;
      }
  }
  for (let c = 0; c < n * n; c++) counts.water += mask[c]!;
  return {
    tile,
    n,
    mask,
    counts,
    sea,
    hydroLevelM,
    provenance: {
      kind: "observed",
      source: `${OSM_FEATURES_SOURCE.name}${opts.heights?.source === "3dep" ? " and the USGS 3DEP shoreline" : ""}`,
      licence: OSM_FEATURES_SOURCE.licence,
      attribution: OSM_FEATURES_SOURCE.attribution,
      method:
        `sea: the right side of the nearest OSM coastline${sea === "heights" ? " (none near: decided by the median height)" : ""}; ` +
        `OSM water areas added, piers and breakwaters removed` +
        (opts.heights?.source === "3dep" ? `; 3DEP: a cell ${STANDS_OUT_M} m over the surface is land, a hydro-flattened cell within ${SHORE_BAND_M} m of the coast is water` : ""),
    },
  };
}

/** Liang–Barsky: the part of a→b inside the square [lo, hi]², and whether each end is the segment's own end. */
function clip(a: [number, number], b: [number, number], lo: number, hi: number): [number, number, number, number, boolean, boolean] | null {
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dy = b[1] - a[1];
  for (const [p, q] of [
    [-dx, a[0] - lo],
    [dx, hi - a[0]],
    [-dy, a[1] - lo],
    [dy, hi - a[1]],
  ] as const) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) return null;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return null;
      if (r < t1) t1 = r;
    }
  }
  return [a[0] + t0 * dx, a[1] + t0 * dy, a[0] + t1 * dx, a[1] + t1 * dy, t0 === 0, t1 === 1];
}

function segDist(s: Seg, px: number, py: number): { d: number; t: number } {
  const dx = s.bx - s.ax, dy = s.by - s.ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.min(1, Math.max(0, ((px - s.ax) * dx + (py - s.ay) * dy) / l2)) : 0;
  return { d: Math.hypot(px - (s.ax + t * dx), py - (s.ay + t * dy)), t };
}

/** Water is on a coastline's right. At a joint, the pseudo-normal decides; inside a segment, its own side. */
function sideIsWater(s: Seg, t: number, px: number, py: number): boolean {
  if (t <= 0 && s.na) return (px - s.ax) * s.na[0] + (py - s.ay) * s.na[1] > 0;
  if (t >= 1 && s.nb) return (px - s.bx) * s.nb[0] + (py - s.by) * s.nb[1] > 0;
  return (s.bx - s.ax) * (py - s.ay) - (s.by - s.ay) * (px - s.ax) < 0;
}

/** The mask's value at a place (nearest cell), or false outside the tile. */
export function isWater(m: WaterMask, latDeg: number, lonDeg: number): boolean {
  const [minX, minY, maxX, maxY] = tileMercatorBounds(m.tile);
  const i = Math.floor(((lonToMerc(lonDeg) - minX) / (maxX - minX)) * m.n);
  const j = Math.floor(((maxY - latToMerc(latDeg)) / (maxY - minY)) * m.n);
  return i >= 0 && j >= 0 && i < m.n && j < m.n && m.mask[j * m.n + i] === 1;
}

// ── what explains a top that is not a tree ──────────────────────────────────────────────────────────────────────

/** The mapped structure within its radius of a place, or null. */
export function structureNear(f: WaterFeatures, latDeg: number, lonDeg: number): StructureKind | null {
  const k = 111_320, kx = k * Math.cos((latDeg * Math.PI) / 180);
  for (const s of f.structures) {
    const r = STRUCTURE_RADIUS_M[s.kind];
    const pts = s.points.map(([la, lo]) => [(lo - lonDeg) * kx, (la - latDeg) * k] as [number, number]);
    if (pts.length === 1) {
      if (Math.hypot(pts[0]![0], pts[0]![1]) <= r) return s.kind;
      continue;
    }
    for (let i = 0; i + 1 < pts.length; i++) {
      const seg: Seg = { ax: pts[i]![0], ay: pts[i]![1], bx: pts[i + 1]![0], by: pts[i + 1]![1], na: null, nb: null };
      if (segDist(seg, 0, 0).d <= r) return s.kind;
    }
  }
  return null;
}

/** Structures mapped as lines: their band also holds real crowns (a trail's bridge, a line through chaparral). */
const LINE_KINDS: ReadonlySet<StructureKind> = new Set(["power line", "aerialway", "bridge"]);
/**
 * A line structure explains only a top whose returns fill less than this of a crown (`crownFill`): a conductor or a
 * deck edge fills a line of cells, a crown beside the line fills its disc. Measured 2026-11-03 on Mt Tamalpais: the
 * tops within 4 m of its power lines on four summit tiles were 75 full crowns (fill 0.9 or more) and no thin one.
 */
export const LINE_MAX_FILL = 0.6;

/**
 * What a top in a trees tile is, when a mapped thing explains it: "water" over the mask (no tree stands in the bay: a
 * mast, a cable span or a bird), else a mast, tower or crane within its radius, else a line structure within its band
 * when the top's returns do not fill a crown (`LINE_MAX_FILL`). For `treesForTile`'s `explain`.
 */
export function explainTop(f: WaterFeatures | null, mask: WaterMask | null): (latDeg: number, lonDeg: number, top?: { fill: number }) => string | null {
  return (latDeg, lonDeg, top) => {
    if (mask && isWater(mask, latDeg, lonDeg)) return "water";
    const k = f ? structureNear(f, latDeg, lonDeg) : null;
    return k && (!LINE_KINDS.has(k) || (top !== undefined && top.fill < LINE_MAX_FILL)) ? k : null;
  };
}

/**
 * A water body's colour in an orthophoto (sRGB 0–255), or null with too few water pixels: the mean of the water pixels
 * between the 15th and 35th percentiles of luminance. Sun glint and white caps are the bright tail an orthophoto of
 * water has; the dark quarter is the water itself.
 */
export function waterBodyColour(rgba: ArrayLike<number>, width: number, height: number, m: WaterMask, channels = 4): [number, number, number] | null {
  const lum: Array<[number, number, number, number]> = [];
  for (let y = 0; y < height; y += 2)
    for (let x = 0; x < width; x += 2) {
      const i = Math.floor((x / width) * m.n), j = Math.floor((y / height) * m.n);
      if (!m.mask[j * m.n + i]) continue;
      const o = (y * width + x) * channels;
      const r = rgba[o]!, g = rgba[o + 1]!, b = rgba[o + 2]!;
      lum.push([0.2126 * r + 0.7152 * g + 0.0722 * b, r, g, b]);
    }
  if (lum.length < 64) return null;
  lum.sort((a, b) => a[0] - b[0]);
  const a = Math.floor(lum.length * 0.15), b = Math.max(a + 1, Math.floor(lum.length * 0.35));
  const s = [0, 0, 0];
  for (let k = a; k < b; k++) for (let c = 0; c < 3; c++) s[c]! += lum[k]![c + 1]!;
  return s.map((v) => Math.round(v / (b - a))) as [number, number, number];
}

/** How far under mean sea level (m) the sea floor must lie for a provisional mask to call a cell water. */
export const FLOOR_UNDER_M = 0.5;

/**
 * A tile's water before OSM's features have come: the cells whose sea floor (the terrain tiles' bathymetry; `bedAt`
 * answers it in metres on the elevation's datum, or undefined where none is held) lies `FLOOR_UNDER_M` or more under
 * the mean sea level `levelM`. It is provisional: the floor is tens of metres a sample, so its shoreline is soft, and
 * land kept dry under the sea's level (a polder, a levee's lee) reads as water until the observed mask replaces it.
 * Without it the viewer drew the orthophoto over the sea, with the sun's glint baked into it, until Overpass answered:
 * minutes on the ship's ride (2026-11-07).
 */
export function seaFloorMask(
  tile: TileCoord,
  n: number,
  levelM: number,
  bedAt: (latDeg: number, lonDeg: number) => number | undefined,
  provenance: GroundProvenance,
): WaterMask {
  const mask = new Uint8Array(n * n);
  const [minX, minY, maxX, maxY] = tileMercatorBounds(tile);
  let water = 0;
  for (let j = 0; j < n; j++) {
    const latDeg = mercToLat(maxY - ((j + 0.5) / n) * (maxY - minY));
    for (let i = 0; i < n; i++) {
      const bed = bedAt(latDeg, mercToLon(minX + ((i + 0.5) / n) * (maxX - minX)));
      if (bed !== undefined && bed <= levelM - FLOOR_UNDER_M) {
        mask[j * n + i] = 1;
        water++;
      }
    }
  }
  return { tile, n, mask, counts: { water, sea: water, area: 0, pier: 0, raised: 0, lowered: 0 }, sea: "heights", hydroLevelM: null, provenance };
}
