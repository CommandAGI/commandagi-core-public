/**
 * CLOUDS AS VOLUMES (docs/worlds-and-runs.md § the Matrix's sky: clouds with a form). The hour's cover (clouds.ts
 * `CloudCover`: observed) fills volumes whose shape is synthetic: a low layer of cumulus (flat bases at one level, tops
 * that billow, stratocumulus when the cover closes), a mid layer of altocumulus, and a high sheet of cirrus streaks.
 *
 * One density function says where the cloud is, and everything reads it: the viewer's ray march (3d-design
 * ui/cloudPass.ts runs `CLOUD_GLSL`, the same arithmetic on the same baked noise), the shadow the clouds cast on the
 * ground (`bakeColumns`: each layer's vertical optical depth over the plane, read along the sun's line), and the tests.
 *
 *   weather (2D, tiles every `WEATHER_PERIOD_M`)   where a layer has cloud: a field ranked to a uniform quantile, so the
 *                                                  share of the plane over 1 − cover is the cover
 *   shape (3D, tiles every layer's `shapeM`)       Perlin–Worley billows that carve the cloud out of its cover, and
 *                                                  finer Worley cells that erode its edge (Schneider and Vos 2015,
 *                                                  "The real-time volumetric cloudscapes of Horizon Zero Dawn")
 *   profile (by height in the layer)               a flat base and a rounded top, taller where the cover's core is
 *
 * OBSERVED: the cover. SYNTHETIC: the shape, each layer's base, depth and extinction (typical values, not the hour's).
 *
 * Pure: no DOM, network or GPU.
 */
import type { GroundProvenance } from "@commandagi/geo-core/ground-sources";
import { cloudProvenance, type CloudCover } from "./clouds";

/** The weather map's period on the ground (m) and its side (texels). */
export const WEATHER_PERIOD_M = 48_000;
export const WEATHER_N = 256;
/** The shape noise's side (voxels). */
export const SHAPE_N = 64;
/** The share of the quantile over which a cloud's cover rises from its edge to its core. */
export const COVER_EDGE = 0.32;
/** How much sooner past its edge a cloud is full (the density's ramp is this many times steeper), and the finer erosion's period over the erosion's. */
export const EDGE_GAIN = 3;
export const DETAIL_FINE = 0.37;
/** How far the weather map is read off a point by the shape's cells (m, peak to peak), and those cells' period over the shape's. */
export const WARP_M = 900;
export const WARP_PERIOD = 0.5;
/** A column is counted as cloud (for the cover) past this vertical optical depth. */
export const COVERED_TAU = 0.6;

export interface CloudVolume {
  name: "low" | "mid";
  /** The base above sea level and the layer's depth (m). */
  baseM: number;
  thickM: number;
  /** The cover asked for (the record's), and the quantile cut that gives it (`calibrate`). */
  cover: number;
  threshold: number;
  /** Extinction where the cloud is full (1/m). */
  sigmaPerM: number;
  /** The shape noise's period and the erosion's (m). */
  shapeM: number;
  detailM: number;
  /** The weather map's channel that holds the layer's field: 0 (R) or 2 (B). */
  channel: 0 | 2;
  /** The lowest top, as a share of the layer's depth (the tallest is 1). */
  topMin: number;
}

/** The high sheet: cirrus streaks on one level. */
export interface CirrusSheet {
  heightM: number;
  cover: number;
  threshold: number;
  opticalDepth: number;
}

export interface CloudScene {
  volumes: CloudVolume[];
  cirrus: CirrusSheet | null;
}

/**
 * The typical layers (synthetic). The low layer's base stands `LOW_BASE_OVER_GROUND_M` over the ground at the place
 * (a lifting condensation level of a mild day), so a mountain valley's clouds are over the valley, not under it.
 */
export const LOW_BASE_OVER_GROUND_M = 1_100;
export const MID_BASE_OVER_LOW_M = 2_600;
export const CIRRUS_OVER_GROUND_M = 8_500;

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/**
 * The volumes a cover fills over ground at `groundM`: the record's low, mid and high where it has them, else the total
 * as the low layer. A cumulus field is deeper the more of the sky it fills, until it closes into a stratocumulus deck.
 */
export function cloudScene(cover: CloudCover | null | undefined, groundM = 0): CloudScene {
  if (!cover) return { volumes: [], cirrus: null };
  const byLayer = typeof cover.low === "number" || typeof cover.mid === "number" || typeof cover.high === "number";
  const low = clamp01(byLayer ? cover.low ?? 0 : cover.total), mid = clamp01(byLayer ? cover.mid ?? 0 : 0), high = clamp01(byLayer ? cover.high ?? 0 : 0);
  const volumes: CloudVolume[] = [];
  const base = groundM + LOW_BASE_OVER_GROUND_M;
  if (low >= 0.01) {
    // Fair-weather cumulus 575 m deep at a tenth of the sky, 1,200 m at six tenths; a closed deck is 450 m.
    const closed = clamp01((low - 0.75) / 0.2);
    const thickM = (450 + 1_250 * Math.min(low, 0.6)) * (1 - closed) + 450 * closed;
    volumes.push({ name: "low", baseM: base, thickM, cover: low, threshold: 1 - low, sigmaPerM: 0.02 + 0.016 * closed, shapeM: 4_400, detailM: 900, channel: 0, topMin: 0.45 + 0.4 * closed });
  }
  if (mid >= 0.01) volumes.push({ name: "mid", baseM: base + MID_BASE_OVER_LOW_M, thickM: 420, cover: mid, threshold: 1 - mid, sigmaPerM: 0.006, shapeM: 2_600, detailM: 620, channel: 2, topMin: 0.7 });
  return { volumes, cirrus: high >= 0.01 ? { heightM: groundM + CIRRUS_OVER_GROUND_M, cover: high, threshold: 1 - high, opticalDepth: 0.35 } : null };
}

/** What the drawn clouds say of themselves: the cover observed, the shape synthetic. */
export function cloudVolumeProvenance(cover: CloudCover): { cover: GroundProvenance; shape: GroundProvenance } {
  return {
    cover: cloudProvenance(cover).cover,
    shape: {
      kind: "synthetic",
      source: "drawn clouds",
      licence: "none",
      attribution: "",
      method:
        "volumes of Perlin–Worley noise cut at the cover's quantile: cumulus with a flat base 1.1 km over the ground, altocumulus 2.6 km over that, " +
        "cirrus streaks at 8.5 km; each layer's base, depth and extinction are typical values, not the hour's",
    },
  };
}

// ── the noise ─────────────────────────────────────────────────────────────────────────

function hash3(ix: number, iy: number, iz: number, seed: number): number {
  let h = (Math.imul(ix, 374_761_393) + Math.imul(iy, 668_265_263) + Math.imul(iz, 1_274_126_177) + Math.imul(seed, 2_246_822_519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1_274_126_177);
  h ^= h >>> 16;
  return (h >>> 0) / 4_294_967_296;
}
const wrap = (i: number, n: number) => ((i % n) + n) % n;
const fade = (t: number) => t * t * (3 - 2 * t);

/** Value noise of `cells` cells a period, tiling, at a point of the unit cube. */
function value3(x: number, y: number, z: number, cells: number, seed: number): number {
  const px = x * cells, py = y * cells, pz = z * cells;
  const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
  const fx = fade(px - ix), fy = fade(py - iy), fz = fade(pz - iz);
  const at = (dx: number, dy: number, dz: number) => hash3(wrap(ix + dx, cells), wrap(iy + dy, cells), wrap(iz + dz, cells), seed);
  const x00 = at(0, 0, 0) + (at(1, 0, 0) - at(0, 0, 0)) * fx, x10 = at(0, 1, 0) + (at(1, 1, 0) - at(0, 1, 0)) * fx;
  const x01 = at(0, 0, 1) + (at(1, 0, 1) - at(0, 0, 1)) * fx, x11 = at(0, 1, 1) + (at(1, 1, 1) - at(0, 1, 1)) * fx;
  const y0 = x00 + (x10 - x00) * fy, y1 = x01 + (x11 - x01) * fy;
  return y0 + (y1 - y0) * fz;
}

/** A tiling Worley field's feature points, one a cell (three numbers each, in cells). */
function worleyPoints(cells: number, seed: number): Float32Array {
  const p = new Float32Array(cells * cells * cells * 3);
  for (let k = 0; k < cells; k++) for (let j = 0; j < cells; j++) for (let i = 0; i < cells; i++) {
    const o = ((k * cells + j) * cells + i) * 3;
    p[o] = i + hash3(i, j, k, seed);
    p[o + 1] = j + hash3(i, j, k, seed + 1);
    p[o + 2] = k + hash3(i, j, k, seed + 2);
  }
  return p;
}

/** Inverted Worley noise (1 at a feature point, 0 a cell away), tiling. */
function worley3(points: Float32Array, cells: number, x: number, y: number, z: number): number {
  const px = x * cells, py = y * cells, pz = z * cells;
  const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
  let best = 9;
  for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    const ci = ix + di, cj = iy + dj, ck = iz + dk;
    const wi = wrap(ci, cells), wj = wrap(cj, cells), wk = wrap(ck, cells);
    const o = ((wk * cells + wj) * cells + wi) * 3;
    const ax = points[o]! + (ci - wi) - px, ay = points[o + 1]! + (cj - wj) - py, az = points[o + 2]! + (ck - wk) - pz;
    const d = ax * ax + ay * ay + az * az;
    if (d < best) best = d;
  }
  return 1 - Math.min(1, Math.sqrt(best));
}

const remap = (v: number, lo: number, hi: number) => (hi - lo > 1e-6 ? (v - lo) / (hi - lo) : v >= hi ? 1 : 0);

/**
 * The shape noise, `SHAPE_N`³ voxels of RGBA bytes (x fastest, then y, then z): R the Perlin–Worley billows, G and B
 * two octaves of Worley cells for the erosion. Slices `z0` to `z1` are written, so a caller can spread the work.
 */
export function bakeShape(out: Uint8Array = new Uint8Array(SHAPE_N ** 3 * 4), z0 = 0, z1 = SHAPE_N): Uint8Array {
  const n = SHAPE_N;
  const w4 = (bakeShape.points[4] ??= worleyPoints(4, 11)), w8 = (bakeShape.points[8] ??= worleyPoints(8, 23)), w16 = (bakeShape.points[16] ??= worleyPoints(16, 37));
  for (let k = z0; k < z1; k++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = (i + 0.5) / n, y = (j + 0.5) / n, z = (k + 0.5) / n;
    const a = worley3(w4, 4, x, y, z), b = worley3(w8, 8, x, y, z), c = worley3(w16, 16, x, y, z);
    const billow = 0.625 * a + 0.25 * b + 0.125 * c;
    const perlin = 0.55 * value3(x, y, z, 4, 3) + 0.3 * value3(x, y, z, 8, 5) + 0.15 * value3(x, y, z, 16, 7);
    const o = ((k * n + j) * n + i) * 4;
    out[o] = Math.round(255 * clamp01(remap(perlin, 1 - billow - 0.25, 1) * 1.15));
    out[o + 1] = Math.round(255 * clamp01(0.6 * b + 0.4 * c));
    out[o + 2] = Math.round(255 * c);
    out[o + 3] = 255;
  }
  return out;
}
bakeShape.points = {} as Record<number, Float32Array>;

function value2(x: number, y: number, cells: number, seed: number): number {
  const px = x * cells, py = y * cells;
  const ix = Math.floor(px), iy = Math.floor(py);
  const fx = fade(px - ix), fy = fade(py - iy);
  const at = (dx: number, dy: number) => hash3(wrap(ix + dx, cells), wrap(iy + dy, cells), 0, seed);
  const a = at(0, 0) + (at(1, 0) - at(0, 0)) * fx, b = at(0, 1) + (at(1, 1) - at(0, 1)) * fx;
  return a + (b - a) * fy;
}

/** A field's values as their ranks in [0, 1]: the share of the plane under a value is the value. */
function ranked(field: Float32Array): Uint8Array {
  const order = Array.from(field.keys()).sort((p, q) => field[p]! - field[q]!);
  const out = new Uint8Array(field.length);
  order.forEach((at, rank) => { out[at] = Math.min(255, Math.floor((rank / field.length) * 256)); });
  return out;
}

/**
 * The weather map, `WEATHER_N`² texels of RGBA bytes (rows south to north): R where the low layer has cloud (cells
 * 1.5 to 3 km across, gathered into fields and gaps about 12 km across), G how tall a cloud is there, B the mid
 * layer's field (cells about 2 km), A the cirrus's (streaks drawn out along x). R, B and A are ranks.
 */
export function bakeWeather(): Uint8Array {
  const n = WEATHER_N, f = [0, 1, 2, 3].map(() => new Float32Array(n * n));
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = (i + 0.5) / n, y = (j + 0.5) / n, o = j * n + i;
    f[0]![o] = 0.24 * value2(x, y, 4, 41) + 0.34 * value2(x, y, 17, 43) + 0.27 * value2(x, y, 31, 47) + 0.15 * value2(x, y, 61, 53);
    f[1]![o] = 0.6 * value2(x, y, 9, 59) + 0.4 * value2(x, y, 21, 61);
    f[2]![o] = 0.3 * value2(x, y, 5, 67) + 0.4 * value2(x, y, 24, 71) + 0.3 * value2(x, y, 48, 73);
    // Streaks: the field is sampled along a line bent by a slow warp, 8 times finer across than along.
    const warp = 0.06 * value2(x, y, 4, 79);
    f[3]![o] = 0.5 * value2(x, y + warp, 3, 83) + 0.3 * value2(x * 0.25 + warp, y, 32, 89) + 0.2 * value2(x * 0.25, y + warp * 2, 64, 97);
  }
  const r = ranked(f[0]!), g = ranked(f[1]!), b = ranked(f[2]!), a = ranked(f[3]!);
  const out = new Uint8Array(n * n * 4);
  for (let o = 0; o < n * n; o++) { out[o * 4] = r[o]!; out[o * 4 + 1] = g[o]!; out[o * 4 + 2] = b[o]!; out[o * 4 + 3] = a[o]!; }
  return out;
}

/** The baked noise a field reads. */
export interface CloudNoise {
  shape: Uint8Array;
  weather: Uint8Array;
}

// ── the density ───────────────────────────────────────────────────────────────────────

/** The weather map at a point of the ground (m east and north), bilinear, tiling: its four channels in [0, 1]. */
export function weatherAt(noise: CloudNoise, xM: number, yM: number, out: number[] = [0, 0, 0, 0]): number[] {
  const n = WEATHER_N;
  const u = (xM / WEATHER_PERIOD_M) * n - 0.5, v = (yM / WEATHER_PERIOD_M) * n - 0.5;
  const i0 = Math.floor(u), j0 = Math.floor(v), fu = u - i0, fv = v - j0;
  const a = (wrap(j0, n) * n + wrap(i0, n)) * 4, b = (wrap(j0, n) * n + wrap(i0 + 1, n)) * 4, c = (wrap(j0 + 1, n) * n + wrap(i0, n)) * 4, d = (wrap(j0 + 1, n) * n + wrap(i0 + 1, n)) * 4;
  const w = noise.weather;
  for (let k = 0; k < 4; k++) out[k] = ((w[a + k]! * (1 - fu) + w[b + k]! * fu) * (1 - fv) + (w[c + k]! * (1 - fu) + w[d + k]! * fu) * fv) / 255;
  return out;
}

/** The shape noise at a point of the unit cube, trilinear, tiling: R, G, B in [0, 1]. */
function shapeAt(noise: CloudNoise, x: number, y: number, z: number, out: number[]): number[] {
  const n = SHAPE_N, s = noise.shape;
  const u = x * n - 0.5, v = y * n - 0.5, w = z * n - 0.5;
  const i0 = Math.floor(u), j0 = Math.floor(v), k0 = Math.floor(w), fu = u - i0, fv = v - j0, fw = w - k0;
  out[0] = out[1] = out[2] = 0;
  for (let dk = 0; dk < 2; dk++) for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
    const o = ((wrap(k0 + dk, n) * n + wrap(j0 + dj, n)) * n + wrap(i0 + di, n)) * 4;
    const wt = (di ? fu : 1 - fu) * (dj ? fv : 1 - fv) * (dk ? fw : 1 - fw);
    out[0]! += s[o]! * wt; out[1]! += s[o + 1]! * wt; out[2]! += s[o + 2]! * wt;
  }
  out[0]! /= 255; out[1]! /= 255; out[2]! /= 255;
  return out;
}

const smooth = (lo: number, hi: number, x: number) => { const t = clamp01((x - lo) / (hi - lo)); return t * t * (3 - 2 * t); };
const scratchW = [0, 0, 0, 0], scratchS = [0, 0, 0];

/**
 * A volume's extinction (1/m) at a point: east and north of the frame's origin (m) and the height above sea level.
 * `CLOUD_GLSL`'s `cloudDensity` is this function line for line.
 */
export function cloudDensity(noise: CloudNoise, v: CloudVolume, xM: number, yM: number, altM: number): number {
  const h = (altM - v.baseM) / v.thickM;
  if (h <= 0 || h >= 1) return 0;
  // The weather map is read a little off the point, by the shape's own cells at this height: a cloud's outline and
  // its top are then the billows', not the map's 190 m texels (straight sides and stepped tops, seen from far).
  const g = shapeAt(noise, xM / (v.shapeM * WARP_PERIOD), yM / (v.shapeM * WARP_PERIOD), altM / (v.shapeM * WARP_PERIOD), scratchS);
  const w = weatherAt(noise, xM + (g[1]! - 0.5) * WARP_M, yM + (g[2]! - 0.5) * WARP_M, scratchW);
  // Past 1 the cover is more than a core: at 2 the shape carves nothing and the layer is closed.
  const c = Math.min(2, Math.max(0, (w[v.channel]! - v.threshold) / COVER_EDGE));
  if (c <= 0) return 0;
  // A flat base, and a top that is higher where the cover is at its core and where the map says tall.
  const top = v.topMin + (1 - v.topMin) * w[1]! * Math.min(1, c);
  const profile = smooth(0, 0.07, h) * (1 - smooth(0.55 * top, top, h));
  const cp = c * profile;
  if (cp <= 0.001) return 0;
  const s = shapeAt(noise, xM / v.shapeM, yM / v.shapeM, altM / v.shapeM, scratchS);
  // The cloud is full `EDGE_GAIN` times sooner past its edge: a cumulus has a hard outline, not a haze round it.
  let d = clamp01((EDGE_GAIN * (s[0]! - (1 - cp))) / Math.min(1, cp));
  if (d <= 0) return 0;
  // The fine cells eat the edge, more at the top (wisps) than at the base; finer cells still cut it into lobes.
  const coarse = shapeAt(noise, xM / v.detailM, yM / v.detailM, altM / v.detailM, scratchS)[1]!;
  const fineM = v.detailM * DETAIL_FINE;
  const erode = (0.34 + 0.3 * h) * (0.65 * coarse + 0.35 * shapeAt(noise, xM / fineM, yM / fineM, altM / fineM, scratchS)[2]!);
  d = clamp01((d - erode) / (1 - erode));
  return d * v.sigmaPerM;
}

/** The side of the column maps (texels over one `WEATHER_PERIOD_M`). */
export const COLUMN_N = 256;
const COLUMN_STEPS = 14;

/**
 * Each volume's vertical optical depth over the plane (`COLUMN_N`² floats, rows south to north, tiling every
 * `WEATHER_PERIOD_M`): what the sun's beam crosses to reach the ground, and what the cover is counted from.
 */
export function bakeColumn(noise: CloudNoise, v: CloudVolume, n = COLUMN_N): Float32Array {
  const out = new Float32Array(n * n), dz = v.thickM / COLUMN_STEPS;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = ((i + 0.5) / n) * WEATHER_PERIOD_M, y = ((j + 0.5) / n) * WEATHER_PERIOD_M;
    let tau = 0;
    for (let k = 0; k < COLUMN_STEPS; k++) tau += cloudDensity(noise, v, x, y, v.baseM + (k + 0.5) * dz) * dz;
    out[j * n + i] = tau;
  }
  return out;
}

/** The share of a column map that is cloud. */
export function coveredShare(column: Float32Array): number {
  let n = 0;
  for (let i = 0; i < column.length; i++) if (column[i]! > COVERED_TAU) n++;
  return n / column.length;
}

/**
 * Sets a volume's quantile cut so that the share of the plane under cloud is its cover: the shape carves each cloud
 * smaller than its patch of the weather map, so the cut is lower than 1 − cover (by bisection on a coarse column map).
 */
export function calibrate(noise: CloudNoise, v: CloudVolume): CloudVolume {
  if (v.cover >= 0.995) return { ...v, threshold: -2.5 * COVER_EDGE };
  let lo = -2.5 * COVER_EDGE, hi = 1;
  for (let it = 0; it < 9; it++) {
    const mid = (lo + hi) / 2;
    if (coveredShare(bakeColumn(noise, { ...v, threshold: mid }, 48)) > v.cover) lo = mid; else hi = mid;
  }
  return { ...v, threshold: (lo + hi) / 2 };
}

/** The share of the sun's beam that reaches the ground through a column map, averaged over the plane, at a sun `mu` high. */
export function meanBeamThrough(columns: readonly Float32Array[], mu: number): number {
  const m = Math.max(0.08, mu);
  let sum = 0;
  const n = columns[0]?.length ?? 0;
  if (!n) return 1;
  for (let i = 0; i < n; i++) {
    let tau = 0;
    for (const c of columns) tau += c[i]!;
    sum += Math.exp(-tau / m);
  }
  return sum / n;
}

/**
 * The light on level ground under the clouds, averaged over the plane (per channel, the beam's unit): the light on the
 * clouds' tops (the beam and the clear sky's) passed down by a two-stream conservative layer, 1 / (1 + ¾(1 − g)τ) with
 * g 0.85, which is 1 in a gap. `beamThrough` is the share of the beam itself that arrives unscattered.
 */
export function groundLightUnderClouds(columns: readonly Float32Array[], beam: readonly number[], skyE: readonly number[], mu: number): { E: number[]; beamThrough: number; pass: number } {
  const m = Math.max(0, mu), n = columns[0]?.length ?? 0;
  let pass = 0;
  for (let i = 0; i < n; i++) {
    let tau = 0;
    for (const c of columns) tau += c[i]!;
    pass += 1 / (1 + 0.1125 * tau);
  }
  pass = n ? pass / n : 1;
  return { E: [0, 1, 2].map((c) => (beam[c]! * m + skyE[c]!) * pass), beamThrough: meanBeamThrough(columns, m), pass };
}

// ── the same field on a GPU ───────────────────────────────────────────────────────────

/**
 * GLSL (ES 3.0) of the field: `cloudDensity` as above over `cloudShape` (the shape noise, a 3D texture that repeats)
 * and `cloudWeather` (the weather map, repeating). A volume is two vec4: (base, depth, cut, extinction) and
 * (shape period, erosion period, channel, lowest top).
 */
export const CLOUD_GLSL = /* glsl */ `
precision highp sampler3D;
uniform sampler3D cloudShape;
uniform sampler2D cloudWeather;
const float CLOUD_WEATHER_M = ${WEATHER_PERIOD_M.toFixed(1)};
const float CLOUD_EDGE = ${COVER_EDGE.toFixed(3)};
// Where the weather map and the profile say a layer has cloud at a point (0: none): one lookup, before the shape's.
float cloudCover(vec3 p, vec4 a, vec4 b) {
  float h = (p.z - a.x) / a.y;
  if (h <= 0.0 || h >= 1.0) return 0.0;
  vec2 warp = (textureLod(cloudShape, p / (b.x * ${WARP_PERIOD.toFixed(2)}), 0.0).gb - 0.5) * ${WARP_M.toFixed(1)};
  vec4 w = textureLod(cloudWeather, (p.xy + warp) / CLOUD_WEATHER_M, 0.0);
  float c = clamp(((b.z < 1.0 ? w.r : w.b) - a.z) / CLOUD_EDGE, 0.0, 2.0);
  if (c <= 0.0) return 0.0;
  float top = b.w + (1.0 - b.w) * w.g * min(1.0, c);
  float cp = c * smoothstep(0.0, 0.07, h) * (1.0 - smoothstep(0.55 * top, top, h));
  return cp <= 0.001 ? 0.0 : cp;
}
// The density where the cover is cp (what cloudCover gives).
float cloudDensityAt(vec3 p, vec4 a, vec4 b, float cp, bool fine) {
  if (cp <= 0.0) return 0.0;
  float d = clamp(${EDGE_GAIN.toFixed(1)} * (textureLod(cloudShape, p / b.x, 0.0).r - (1.0 - cp)) / min(1.0, cp), 0.0, 1.0);
  if (d <= 0.0 || !fine) return d * a.w;
  float h = (p.z - a.x) / a.y;
  float erode = (0.34 + 0.3 * h) * (0.65 * textureLod(cloudShape, p / b.y, 0.0).g + 0.35 * textureLod(cloudShape, p / (b.y * ${DETAIL_FINE.toFixed(2)}), 0.0).b);
  return clamp((d - erode) / (1.0 - erode), 0.0, 1.0) * a.w;
}
float cloudDensity(vec3 p, vec4 a, vec4 b, bool fine) {
  return cloudDensityAt(p, a, b, cloudCover(p, a, b), fine);
}
`;
