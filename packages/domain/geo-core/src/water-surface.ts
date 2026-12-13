// WATER SURFACE — what the water at one instant looks like on one terrain tile (docs/worlds-and-runs.md § water): where
// the tide puts the shoreline, how deep it is and so what colour, where the shore breaks into foam, and where the
// orthophoto stays because a boat, a dock or a berth is mapped there. The pure parts; the fetching is the door's.
//
//   shoreline  OBSERVED: the bed under the water is NOAA CUDEM (public domain; 3DEP where CUDEM has no cell), the surface
//              the station's predicted tide (./tide.ts). A cell is wet where the surface stands over its bed: so a low
//              tide dries the flats and a high one floods the low shore, by the bed's own slope.
//   colour     DERIVED: the bay's deep colour is its orthophoto's own water (./water.ts `waterBodyColour`); toward the
//              shore it turns to the shallows' colour, the orthophoto's water where the bed is within 0.8 m, by Beer–Lambert's
//              exp(−2·Kd·depth) per channel (the light goes down and comes up). Kd is pure water's absorption in each
//              channel (Pope and Fry 1997) and an ASSUMED suspended-matter term (`SUSPENDED_KD`), not measured here.
//   foam       SYNTHETIC: where waves of the wind's height break (depth under Hs/γ, γ = 0.78: the breaker index) and where
//              the swash wets the shore. The wave height is the fetch-limited Hs of Sverdrup–Munk–Bretschneider at an
//              assumed fetch, and the lace in the band is drawn noise.
//   berths     OBSERVED: OSM's marinas, berths, moorings, slipways, boatyards and boat buildings (`berthsQuery`): the
//              orthophoto, which shows the boats, stays where it is not water-coloured.

import type { TileCoord } from "./terrain.js";
import { FEATURES_MARGIN, OVERPASS_INTERPRETER, latToMerc, lonToMerc, mercToLat, mercToLon, tileMercatorBounds } from "./ground-sources.js";
import type { GroundProvenance } from "./ground-sources.js";
import type { OsmElement } from "./buildings.js";
import type { LatLon, WaterMask } from "./water.js";

export type Rgb = [number, number, number];

// ── colour ──────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Pure water's absorption (1/m) in the red, green and blue channels, at 620, 550 and 450 nm: Pope and Fry (1997), "Absorption
 * spectrum (380-700 nm) of pure water. II. Integrating cavity measurements", Appl. Opt. 36, 8710-8723 (table at
 * omlc.org/spectra/water/data/pope97.txt, read 2026-11-08: 0.002755, 0.000565 and 0.0000922 per cm).
 */
export const WATER_ABSORPTION_PER_M: Rgb = [2.755e-1, 5.65e-2, 9.22e-3];
/**
 * The attenuation (1/m) that suspended matter adds in every channel: an ASSUMPTION, wavelength-flat. A Secchi depth near a
 * metre (reported for San Francisco Bay: USGS) gives a diffuse attenuation of 1.7/Secchi (Poole and Atkins 1929), 1.7/m,
 * less the green channel's water share. Not measured here.
 */
export const SUSPENDED_KD = 1.64;
/** The diffuse attenuation (1/m) of the bay's water per channel: the water's own absorption and the suspended matter's. */
export const KD_RGB: Rgb = WATER_ABSORPTION_PER_M.map((a) => a + SUSPENDED_KD) as Rgb;
/** The shallows' colour when the orthophoto has none to give: bay mud (an assumption, sRGB 0–255). */
export const MUD_SRGB: Rgb = [118, 104, 78];
/** The breaker index γ: a wave breaks where its height exceeds this fraction of the depth (McCowan 1894, 0.78). */
export const BREAKER_INDEX = 0.78;
/** The fetch (m) a wave height assumes when the wind's is unknown: the bay's width, an assumption. */
export const ASSUMED_FETCH_M = 5000;
/** How far inland a rising tide floods low ground that touches the water (m). */
export const FLOOD_REACH_M = 120;

const toLinear = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (v: number) => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055));

/** How far under the surface (m) a floor sample must lie to show a floor: the provisional mask's own margin. */
export const MEASURED_UNDER_M = 0.5;
/** The share of a tile's water that must show a floor for the tile's depths to be drawn. */
export const MEASURED_SHARE = 0.5;

/**
 * Whether the terrain tiles measure the floor under a tile's water: `floorM` is their floor (m) under the cells the
 * observed mask calls water, `levelM` the surface. A DEM without bathymetry (SRTM) flattens the sea to its datum's
 * zero, with noise: under Victoria Harbour, 10 to 15 m deep, only 4 to 9 % of the water's samples lie 0.5 m down
 * (47 to 74 % read within 5 cm of zero, 16 to 30 % above it), and the harbour drew as mud flats (2026-11-07). Under
 * San Francisco Bay, from NOAA's bathymetry, 92 to 99.8 % do, and 77 % or more on every zoom-15 tile of the Golden
 * Gate's and Sausalito's shore, one of 4 % water among them. A tile whose floor is not measured has no depth to tint
 * by: it is the deep water's colour.
 */
export function floorMeasured(floorM: ArrayLike<number>, levelM: number): boolean {
  let under = 0;
  for (let k = 0; k < floorM.length; k++) if (floorM[k]! <= levelM - MEASURED_UNDER_M) under++;
  return floorM.length > 0 && under >= MEASURED_SHARE * floorM.length;
}

/**
 * The water's colour over a bed at a depth (sRGB 0-255), per channel in linear light. What the water scatters back is
 * the deep colour `body`; the bed's light (`shallow`) crosses the water twice, down and up, so it is weighed by
 * Beer-Lambert's exp(-2·Kd·depth) (Maritorena, Morel and Gentili 1994: Lw = Linf + (Lbottom - Linf)·exp(-2·Kd·z)).
 * Red dies first (Kd 1.9/m against 1.65/m in blue), so shallows turn warm. An unknown depth is the deep colour.
 */
export function depthColour(depthM: number, body: Rgb, shallow: Rgb = MUD_SRGB, kd: Rgb = KD_RGB): Rgb {
  const d = Number.isFinite(depthM) ? Math.max(0, depthM) : Infinity;
  return [0, 1, 2].map((c) => {
    const t = Math.exp(-2 * kd[c]! * d);
    return toSrgb(toLinear(body[c]!) * (1 - t) + toLinear(shallow[c]!) * t);
  }) as Rgb;
}

function lab(c: Rgb): Rgb {
  const [r, g, b] = c.map(toLinear) as Rgb;
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, y = 0.2126 * r + 0.7152 * g + 0.0722 * b, z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (v: number) => (v > 216 / 24389 ? Math.cbrt(v) : (24389 / 27 * v + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** The CIE76 colour difference of two sRGB colours. */
export function deltaE(a: Rgb, b: Rgb): number {
  const p = lab(a), q = lab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

// ── foam ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Significant wave height (m) of a wind (m/s at 10 m) over a fetch (m): fetch-limited Sverdrup–Munk–Bretschneider, capped at the fully developed sea 0.21·U²/g. */
export function waveHeightM(windMps: number, fetchM: number = ASSUMED_FETCH_M): number {
  const u = Math.max(0, windMps), g = 9.80665;
  return Math.min(0.0016 * u * Math.sqrt(fetchM / g), (0.21 * u * u) / g);
}

/** The depth (m) under which waves of height `hsM` break, and under which the swash wets the shore (never under 12 cm). */
export function breakingDepthM(hsM: number): number {
  return Math.max(0.12, hsM / BREAKER_INDEX);
}

/** A repeatable value noise in 0–1 at a cell (no randomness: the same cell is the same lace in every render). */
export function lace(i: number, j: number, seed = 0): number {
  const h = (x: number, y: number) => {
    let v = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 1442695041)) | 0;
    v = Math.imul(v ^ (v >>> 13), 1274126177);
    return ((v ^ (v >>> 16)) >>> 0) / 4294967295;
  };
  const x = i / 1.7, y = j / 1.7, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  return (h(x0, y0) * (1 - sx) + h(x0 + 1, y0) * sx) * (1 - sy) + (h(x0, y0 + 1) * (1 - sx) + h(x0 + 1, y0 + 1) * sx) * sy;
}

/** The foam (0–1) at a depth: full at the waterline, falling to nothing at the breaking depth, broken up by `lace` (0–1). */
export function foamAt(depthM: number, breakM: number, laceValue: number): number {
  if (!(depthM >= 0) || depthM >= breakM) return 0;
  const edge = (1 - depthM / breakM) ** 1.5;
  return Math.min(1, Math.max(0, edge * (0.45 + 0.9 * laceValue) - 0.1 * (1 - edge)));
}

// ── berths ──────────────────────────────────────────────────────────────────────────────────────────────────────

export interface BerthFeatures {
  /** Marinas, boatyards and boat buildings: rings, filled. */
  areas: LatLon[][];
  /** Berths, moorings and slipways: lines with a width (m); a node is a line of one point. */
  lines: Array<{ points: LatLon[]; widthM: number }>;
}

/**
 * The Overpass QL of a tile's mapped boats, docks and berths (the water and piers are `featuresQuery`'s): marina areas
 * and boatyards, buildings tagged boat, houseboat or ship, slipways, seamark berths and moorings, and ways with a
 * `mooring` tag. The same margin as the features.
 */
export function berthsQuery(t: TileCoord): string {
  const [minX, minY, maxX, maxY] = tileMercatorBounds(t);
  const m = (maxX - minX) * FEATURES_MARGIN;
  const bb = [mercToLat(minY - m), mercToLon(minX - m), mercToLat(maxY + m), mercToLon(maxX + m)].map((v) => v.toFixed(6)).join(",");
  return (
    `[out:json][timeout:60];(way["leisure"~"^(marina|slipway)$"](${bb});way["waterway"="boatyard"](${bb});` +
    `way["building"~"^(boat|houseboat|ship)$"](${bb});way["seamark:type"~"^(berth|mooring)$"](${bb});` +
    `node["seamark:type"~"^(berth|mooring)$"](${bb});way["mooring"]["mooring"!="no"](${bb}););out body;>;out skel qt;`
  );
}

export function berthsTileUrl(t: TileCoord): string {
  return `${OVERPASS_INTERPRETER}?data=${encodeURIComponent(berthsQuery(t))}`;
}

/** The berths of an Overpass answer (`berthsQuery`). */
export function osmBerths(answer: { elements?: OsmElement[] }): BerthFeatures {
  const nodes = new Map<number, LatLon>();
  const els = answer.elements ?? [];
  for (const e of els) if (e.type === "node" && e.lat !== undefined && e.lon !== undefined) nodes.set(e.id, [e.lat, e.lon]);
  const out: BerthFeatures = { areas: [], lines: [] };
  for (const e of els) {
    const t = e.tags;
    if (!t) continue;
    const berthTagged = t.leisure === "slipway" || /^(berth|mooring)$/.test(t["seamark:type"] ?? "") || (t.mooring !== undefined && t.mooring !== "no");
    if (e.type === "node") {
      if (berthTagged && e.lat !== undefined && e.lon !== undefined) out.lines.push({ points: [[e.lat, e.lon]], widthM: 6 });
      continue;
    }
    if (e.type !== "way") continue;
    const pts = (e.nodes ?? []).map((n) => nodes.get(n));
    if (pts.length < 2 || !pts.every(Boolean)) continue;
    const ring = pts as LatLon[];
    const closed = e.nodes![0] === e.nodes!.at(-1) && ring.length >= 4;
    const isArea = t.leisure === "marina" || t.waterway === "boatyard" || /^(boat|houseboat|ship)$/.test(t.building ?? "");
    if (isArea && closed) out.areas.push(ring);
    else if (berthTagged) out.lines.push({ points: ring, widthM: Number.parseFloat(t.width ?? "") || (t.leisure === "slipway" ? 6 : 4) });
  }
  return out;
}

/** The cells (n × n, rows from the north) where a boat, dock or berth is mapped: 1 inside an area, and within a line's width. */
export function berthZone(f: BerthFeatures, tile: TileCoord, n: number): Uint8Array {
  const [minX, minY, maxX, maxY] = tileMercatorBounds(tile);
  const sc = n / (maxX - minX);
  const P = ([lat, lon]: LatLon): [number, number] => [(lonToMerc(lon) - minX) * sc, (latToMerc(lat) - minY) * sc];
  const cellM = (maxX - minX) / n / (1 / Math.cos((mercToLat((minY + maxY) / 2) * Math.PI) / 180));
  const zone = new Uint8Array(n * n);
  for (const ring of f.areas) {
    const pts = ring.map(P);
    for (let j = 0; j < n; j++) {
      const yc = n - j - 0.5;
      const xs: number[] = [];
      for (let k = 0; k + 1 < pts.length; k++) {
        const a = pts[k]!, b = pts[k + 1]!;
        if (a[1] > yc !== b[1] > yc) xs.push(a[0] + ((yc - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) for (let i = Math.max(0, Math.ceil(xs[k]! - 0.5)); i <= Math.min(n - 1, Math.floor(xs[k + 1]! - 0.5)); i++) zone[j * n + i] = 1;
    }
  }
  for (const l of f.lines) {
    const pts = l.points.map(P);
    const halfW = Math.max(0.75, l.widthM / 2 / cellM);
    const segs = pts.length === 1 ? [[pts[0]!, pts[0]!] as const] : pts.slice(0, -1).map((p, k) => [p, pts[k + 1]!] as const);
    for (const [a, b] of segs) {
      const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - halfW)), x1 = Math.min(n - 1, Math.ceil(Math.max(a[0], b[0]) + halfW));
      const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - halfW)), y1 = Math.min(n - 1, Math.ceil(Math.max(a[1], b[1]) + halfW));
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      for (let y = y0; y <= y1; y++)
        for (let x = x0; x <= x1; x++) {
          const px = x + 0.5, py = y + 0.5;
          const t = l2 ? Math.min(1, Math.max(0, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
          if (Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy)) <= halfW) zone[(n - 1 - y) * n + x] = 1;
        }
    }
  }
  return zone;
}

// ── the surface ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface SurfaceOptions {
  /** The tile's bed and ground heights (m, NAVD88), n × n like the mask, NaN where unknown: CUDEM, else 3DEP. */
  bedM?: ArrayLike<number>;
  /** The water's surface (m, NAVD88). */
  levelM: number;
  /** Significant wave height (m); sets the breaking depth. */
  hsM: number;
  /** `berthZone`'s cells. */
  berths?: Uint8Array;
  /** An orthophoto pixel (sRGB) at a cell, for the berths' boats; and the deep water's colour they are told apart from. */
  ortho?: (i: number, j: number) => Rgb;
  body?: Rgb;
}

export interface WaterSurface {
  n: number;
  /** 1 where the surface covers the cell at this instant. */
  wet: Uint8Array;
  /** 1 where a boat, deck or the like in a mapped berth floats on the water: the orthophoto shows, at the surface's height. */
  kept: Uint8Array;
  /** Depth (m) of the wet cells; NaN where dry or where the bed is unknown. */
  depthM: Float32Array;
  /** Foam, 0–255, in the wet cells. */
  foam: Uint8Array;
  counts: { wet: number; dried: number; flooded: number; kept: number; foam: number; bedKnown: number };
}

/** A cell the orthophoto keeps in a berth: its colour is this far (ΔE76) from the deep water's. */
export const BERTH_KEEP_DE = 16;

/**
 * The water on a tile at a tide. The mask is the water at mean sea level (OSM's coastline checked by 3DEP); the bed moves
 * it: a masked cell whose bed stands at or over the surface is dry (a flat the low tide bares), and a cell off the
 * mask whose ground lies under the surface is wet when water touches it within `FLOOD_REACH_M` (the high tide floods it).
 * A berth cell that the orthophoto shows as something other than water (a hull, a deck) is dry.
 */
export function waterSurface(mask: WaterMask, tileExtentM: number, o: SurfaceOptions): WaterSurface {
  const n = mask.n, cellM = tileExtentM / n;
  const bed = o.bedM;
  const wet = Uint8Array.from(mask.mask);
  const depthM = new Float32Array(n * n).fill(NaN);
  const counts = { wet: 0, dried: 0, flooded: 0, kept: 0, foam: 0, bedKnown: 0 };
  const bedAt = (c: number) => (bed ? Number(bed[c]) : NaN);
  for (let c = 0; c < n * n; c++) if (wet[c] && Number.isFinite(bedAt(c)) && bedAt(c) >= o.levelM) (wet[c] = 0), counts.dried++;
  // The flood: low ground touching the water, grown a cell at a time up to the reach.
  if (bed) {
    const reach = Math.max(1, Math.round(FLOOD_REACH_M / cellM));
    const dist = new Int16Array(n * n).fill(-1);
    const queue: number[] = [];
    for (let c = 0; c < n * n; c++) if (wet[c]) (dist[c] = 0), queue.push(c);
    for (let q = 0; q < queue.length; q++) {
      const c = queue[q]!, d = dist[c]!;
      if (d >= reach) continue;
      const i = c % n, j = (c / n) | 0;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= n || nj >= n) continue;
        const nc = nj * n + ni;
        if (dist[nc]! >= 0) continue;
        const h = bedAt(nc);
        if (!Number.isFinite(h) || h >= o.levelM || mask.mask[nc]) continue;
        dist[nc] = d + 1;
        wet[nc] = 1;
        counts.flooded++;
        queue.push(nc);
      }
    }
  }
  // Boats, decks and the like in a berth stay the orthophoto.
  const kept = new Uint8Array(n * n);
  if (o.berths && o.ortho && o.body) {
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++) {
        const c = j * n + i;
        if (wet[c] && o.berths[c] && deltaE(o.ortho(i, j), o.body) > BERTH_KEEP_DE) (wet[c] = 0), (kept[c] = 1), counts.kept++;
      }
  }
  const breakM = breakingDepthM(o.hsM);
  const foam = new Uint8Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const c = j * n + i;
      if (!wet[c]) continue;
      counts.wet++;
      const h = bedAt(c);
      if (Number.isFinite(h)) {
        counts.bedKnown++;
        const d = Math.max(0, o.levelM - h);
        depthM[c] = d;
        const f = foamAt(d, breakM, lace(i, j, mask.tile.x * 31 + mask.tile.y));
        if (f > 0) (foam[c] = Math.round(f * 255)), counts.foam++;
      }
    }
  return { n, wet, kept, depthM, foam, counts };
}

export function surfaceProvenance(parts: { tide: GroundProvenance; bed: GroundProvenance | null; hsM: number; windMps: number; windFrom: string }): { shoreline: GroundProvenance; colour: GroundProvenance; foam: GroundProvenance } {
  return {
    shoreline: parts.bed
      ? { ...parts.bed, method: `the cell is wet where the predicted tide (${parts.tide.source}) stands over this bed: ${parts.bed.method}` }
      : parts.tide,
    colour: {
      kind: "derived",
      source: "orthophoto water colour by depth",
      licence: "see the orthophoto",
      attribution: "",
      method: `deep colour and shallows' colour from the orthophoto's own water; mixed per channel by Beer-Lambert exp(-2·Kd·depth), Kd = pure water's absorption (Pope and Fry 1997, at 620, 550 and 450 nm) + an assumed ${SUSPENDED_KD}/m of suspended matter (a Secchi depth near a metre); depth from the bed`,
    },
    foam: {
      kind: "synthetic",
      source: "drawn surf",
      licence: "none",
      attribution: "",
      method: `foam where depth is under Hs/${BREAKER_INDEX} (at least 12 cm), Hs ${parts.hsM.toFixed(2)} m from the ${parts.windMps.toFixed(1)} m/s wind (${parts.windFrom}) over an assumed ${ASSUMED_FETCH_M / 1000} km fetch (Sverdrup–Munk–Bretschneider); the lace is drawn noise`,
    },
  };
}
