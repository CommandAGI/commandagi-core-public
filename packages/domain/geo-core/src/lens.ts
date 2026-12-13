/**
 * LENSES: every layer of the world besides its walkable ground, drawn over the globe (docs/matrix/lenses.md).
 *
 * A lens is a declared view of public data: what it shows, in which unit, over which regions or points, from which
 * sources under which licences, and what it cannot tell (`coverageNote`). Its values are BUILT, not held here: the
 * api worker reads the lens's inputs from CommandAGI's Drive (or the upstream, for a live feed), and writes one
 * {@link LensFile} to R2, which the public lens door serves (deployments/platform/cloudflare/api-worker/src/data/lenses.ts).
 * The browser draws it. This module is the pure part both sides share: the shapes, the equal-area hex grid, the
 * aggregation of points into cells and regions, the legend, the period a slider stands on, the Explorer's table and
 * scatter, the linked selection, and the place card.
 *
 * Nothing here invents a value. A region without a value for a period has none (drawn as "no data"); a point no
 * polygon holds has no region; a cell holds only the points inside it.
 */

// ─── Definitions ─────────────────────────────────────────────────────────────

export type LensGroup = "economy" | "people" | "energy" | "infrastructure" | "hazards" | "climate" | "markets" | "events" | "trade";

/** How a lens is drawn: regions filled by value, points (and their hex cells), or flows between places. */
export type LensGeometry = "choropleth" | "points" | "flows";

/** One source a lens reads, with the licence its values are served under. */
export interface LensSource {
  readonly id: string;
  readonly title: string;
  readonly publisher: string;
  /** The publisher's page for the dataset. */
  readonly url: string;
  /** The licence's short name (`CC BY 4.0`, `public domain`). */
  readonly licence: string;
  readonly licenceUrl: string;
  /** The credit its terms ask to be shown beside the values. */
  readonly attribution: string;
}

/**
 * Where a lens's values come from.
 * - `series`: a statistics series' values file in the commandagi account's Drive (`statistics/<file>`,
 *   docs/statistics.md § the values file), one value per subject per period.
 * - `dataset`: a public file kept in the Drive (`datasets/<file>`), refreshed from `upstream` every `refreshDays`.
 * - `live`: an upstream feed read at most every `everyMinutes` (the feed is the record; the build keeps its hash).
 * - `drive`: other files of the commandagi account's Drive that a reader knows (the world events' day files, the
 *   sanctions lists).
 */
export type LensInput =
  | { readonly kind: "series"; readonly file: string; readonly series: string }
  | { readonly kind: "dataset"; readonly reader: string; readonly file: string; readonly upstream: string; readonly refreshDays: number }
  | { readonly kind: "live"; readonly reader: string; readonly upstream: string; readonly everyMinutes: number }
  | { readonly kind: "drive"; readonly reader: string; readonly files: string; readonly everyMinutes: number };

export interface LensScaleSpec {
  readonly kind: "sequential" | "diverging" | "categorical";
  /** Breaks spaced on a log scale (a quantity spread over orders of magnitude: GDP, population). */
  readonly log?: boolean;
  /** The diverging scale's neutral value (0 for a growth rate). */
  readonly center?: number;
}

export interface LensCategory {
  readonly id: string;
  readonly label: string;
}

export interface LensDefinition {
  readonly id: string;
  readonly group: LensGroup;
  readonly title: string;
  /** One sentence: what the value is. */
  readonly description: string;
  readonly unit: string;
  readonly geometry: LensGeometry;
  /** The regions a choropleth colours, and the regions a points lens rolls up into. */
  readonly regions: "countries" | "us-states";
  readonly scale: LensScaleSpec;
  /** The time a slider moves through: whole years, days, or none (a register of places). */
  readonly time: "year" | "day" | "none";
  /** How points roll up into a cell or a region, and what that number is called. */
  readonly rollup?: { readonly op: "sum" | "count" | "max"; readonly label: string; readonly unit: string };
  /** A points lens's kinds, in the categorical order they are coloured (at most 8; past 3 they carry a label too). */
  readonly categories?: readonly LensCategory[];
  readonly input: LensInput;
  readonly sources: readonly LensSource[];
  /** What this lens cannot tell you. Mandatory, never empty (as `WorldviewSourceEntry.limits`). */
  readonly coverageNote: string;
}

// ─── The built file ──────────────────────────────────────────────────────────

/** One read a build made: what it read, when, and the bytes' hash. */
export interface LensRead {
  readonly source: string;
  /** The Drive path (`cloud://home/user-commandagi/…`) or the upstream URL. */
  readonly from: string;
  readonly at: string;
  readonly sha256: string;
  readonly rows: number;
}

export interface LensPoint {
  readonly id: string;
  readonly lat: number;
  readonly lon: number;
  /** The point's value in the lens's unit (a plant's MW, a quake's magnitude); 1 for a place that only counts. */
  readonly v: number;
  readonly name: string;
  /** Index into the definition's categories. */
  readonly c?: number;
  /** The period it belongs to (an ISO day for a day lens, a year for a year lens). */
  readonly t?: string;
  /** The region that holds it, when one does. */
  readonly region?: string;
  /** The source's page for this one point. */
  readonly url?: string;
}

export interface LensFlow {
  readonly from: string;
  readonly to: string;
  readonly v: number;
  readonly t?: string;
}

/** One hex cell's rollup: the cell id, the rolled-up value, the count of points, and the count by category. */
export interface HexCell {
  readonly id: string;
  readonly v: number;
  readonly n: number;
  readonly byCategory?: readonly number[];
}

export interface Legend {
  readonly kind: "sequential" | "diverging" | "categorical";
  readonly unit: string;
  /** Class boundaries: `colors[i]` is for values in [breaks[i-1], breaks[i]); the ends are open. */
  readonly breaks: readonly number[];
  readonly colors: readonly string[];
  readonly colorsDark: readonly string[];
  readonly categories?: readonly { readonly id: string; readonly label: string; readonly color: string; readonly colorDark: string }[];
  readonly log?: boolean;
}

export interface LensCoverage {
  /** Regions with a value at the default period, and the regions of the set. */
  readonly regionsWithValue: number;
  readonly regionsOf: number;
  readonly points?: number;
  /** The first and last period held. */
  readonly from?: string;
  readonly to?: string;
  readonly note: string;
}

export interface LensFile {
  readonly lens: string;
  readonly builtAt: string;
  readonly reads: readonly LensRead[];
  readonly periods: readonly string[];
  /** The period a slider opens on: the newest one at least half as covered as the best covered. */
  readonly defaultPeriod: string | null;
  /** A choropleth's values (and a points lens's rollup): region id → period → value. */
  readonly regions: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly points?: readonly LensPoint[];
  /** Hex rollups by resolution (`"1"`, `"2"`), of every point held. */
  readonly hex?: Readonly<Record<string, readonly HexCell[]>>;
  readonly flows?: readonly LensFlow[];
  readonly legend: Legend;
  readonly coverage: LensCoverage;
}

// ─── The equal-area hex grid ─────────────────────────────────────────────────
//
// Hexagons laid on Lambert's cylindrical equal-area projection (x = longitude in radians, y = sin latitude). That
// projection keeps area exactly, so every cell of a resolution covers the same area of the Earth (a count per cell is
// a density). Shapes stretch toward the poles; the counts stay true. The number of columns divides the 2π of
// longitude exactly, so the grid wraps at the antimeridian without a seam. Pointy-top cells, odd rows shifted half a
// cell east; a cell id is `h<res>:<col>:<row>`.

/** Columns round the equator per resolution: 15°, 5°, 1.67°, 0.56° wide cells. */
export const HEX_COLUMNS: readonly number[] = [24, 72, 216, 648];
const EARTH_AREA_KM2 = 510_065_622;

function hexSize(res: number): number {
  const cols = HEX_COLUMNS[res];
  if (!cols) throw new Error(`hex resolution ${res} is not one of 0..${HEX_COLUMNS.length - 1}`);
  return (2 * Math.PI) / (cols * Math.sqrt(3));
}

/** A cell's area on the Earth, km² (the same for every cell of a resolution). */
export function hexAreaKm2(res: number): number {
  const s = hexSize(res);
  return ((3 * Math.sqrt(3)) / 2) * s * s * (EARTH_AREA_KM2 / (4 * Math.PI));
}

function rowsOf(res: number): number {
  return Math.ceil(2 / (1.5 * hexSize(res))) + 2;
}

/** The cell that holds a point. */
export function hexCellOf(lat: number, lon: number, res: number): string {
  const s = hexSize(res), cols = HEX_COLUMNS[res]!;
  const x = ((((lon + 180) % 360) + 360) % 360) * (Math.PI / 180); // 0..2π east of the antimeridian
  const y = Math.sin(Math.max(-90, Math.min(90, lat)) * (Math.PI / 180)) + 1; // 0..2 north of the south pole
  // Pixel to axial (pointy-top), then cube rounding.
  const q = ((Math.sqrt(3) / 3) * x - (1 / 3) * y) / s;
  const r = ((2 / 3) * y) / s;
  let rx = Math.round(q), rz = Math.round(r), ry = Math.round(-q - r);
  const dx = Math.abs(rx - q), dz = Math.abs(rz - r), dy = Math.abs(ry - (-q - r));
  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dy <= dz) rz = -rx - ry;
  const row = rz;
  const col = rx + (row - (row & 1)) / 2;
  return `h${res}:${((col % cols) + cols) % cols}:${row}`;
}

function parseCell(id: string): { res: number; col: number; row: number } {
  const m = /^h(\d):(\d+):(-?\d+)$/.exec(id);
  if (!m) throw new Error(`${id} is no hex cell id`);
  return { res: Number(m[1]), col: Number(m[2]), row: Number(m[3]) };
}

function cellCentreXY(col: number, row: number, s: number): [number, number] {
  return [Math.sqrt(3) * s * (col + 0.5 * (row & 1)), 1.5 * s * row];
}

function xyToLatLon(x: number, y: number): [number, number] {
  const lat = Math.asin(Math.max(-1, Math.min(1, y - 1))) * (180 / Math.PI);
  return [lat, x * (180 / Math.PI) - 180];
}

/** A cell's centre, [lat, lon]. */
export function hexCentre(id: string): [number, number] {
  const { res, col, row } = parseCell(id);
  const [x, y] = cellCentreXY(col, row, hexSize(res));
  return xyToLatLon(x, y);
}

/**
 * A cell's outline as [lat, lon] vertices (six, or fewer where the cell meets a pole: the projection ends there).
 * Longitudes run continuously round the cell (a cell on the antimeridian has some past 180): a drawer wraps them.
 */
export function hexOutline(id: string): [number, number][] {
  const { res, col, row } = parseCell(id);
  const s = hexSize(res);
  const [cx, cy] = cellCentreXY(col, row, s);
  const out: [number, number][] = [];
  for (let k = 0; k < 6; k++) {
    const a = (Math.PI / 180) * (60 * k - 30);
    const y = Math.max(0, Math.min(2, cy + s * Math.sin(a)));
    out.push(xyToLatLon(cx + s * Math.cos(a), y));
  }
  return out;
}

/** Whether a cell id belongs to the grid (its row lies within the projection). */
export function hexRowsOf(res: number): number {
  return rowsOf(res);
}

/** Roll points up into a resolution's cells. */
export function hexRollup(points: readonly LensPoint[], res: number, op: "sum" | "count" | "max", categories = 0): HexCell[] {
  const cells = new Map<string, { v: number; n: number; by: number[] | null }>();
  for (const p of points) {
    const id = hexCellOf(p.lat, p.lon, res);
    let c = cells.get(id);
    if (!c) cells.set(id, (c = { v: op === "max" ? -Infinity : 0, n: 0, by: categories ? new Array(categories).fill(0) : null }));
    c.n++;
    c.v = op === "sum" ? c.v + p.v : op === "max" ? Math.max(c.v, p.v) : c.v + 1;
    if (c.by && p.c !== undefined && p.c < c.by.length) c.by[p.c] = (c.by[p.c] ?? 0) + 1;
  }
  return [...cells].map(([id, c]) => ({ id, v: round6(c.v), n: c.n, ...(c.by ? { byCategory: c.by } : {}) })).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Roll points up into the regions that hold them, period by period (points without a period roll into `all`). */
export function regionRollup(points: readonly LensPoint[], op: "sum" | "count" | "max", periodOf: (p: LensPoint) => string = (p) => p.t ?? "all"): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const p of points) {
    if (!p.region) continue;
    const t = periodOf(p);
    const by = (out[p.region] ??= {});
    const was = by[t];
    by[t] = op === "sum" ? (was ?? 0) + p.v : op === "max" ? Math.max(was ?? -Infinity, p.v) : (was ?? 0) + 1;
  }
  for (const by of Object.values(out)) for (const t of Object.keys(by)) by[t] = round6(by[t]!);
  return out;
}

function round6(v: number): number {
  return Number.isFinite(v) ? Number(v.toPrecision(6)) : v;
}

// ─── Periods ─────────────────────────────────────────────────────────────────

/** Every period the regions hold, oldest first (years and days sort as text). */
export function periodsOfRegions(regions: Readonly<Record<string, Readonly<Record<string, number>>>>): string[] {
  const set = new Set<string>();
  for (const by of Object.values(regions)) for (const t of Object.keys(by)) set.add(t);
  return [...set].sort();
}

/** The newest period held by at least half as many regions as the best-held period. */
export function defaultPeriodOf(regions: Readonly<Record<string, Readonly<Record<string, number>>>>): string | null {
  const counts = new Map<string, number>();
  for (const by of Object.values(regions)) for (const t of Object.keys(by)) counts.set(t, (counts.get(t) ?? 0) + 1);
  if (!counts.size) return null;
  const best = Math.max(...counts.values());
  return [...counts].filter(([, n]) => n * 2 >= best).map(([t]) => t).sort().at(-1) ?? null;
}

/** Each region's value at exactly one period: a region without one is left out, never carried from another year. */
export function valuesAt(file: Pick<LensFile, "regions">, period: string | null): Map<string, number> {
  const out = new Map<string, number>();
  if (period === null) return out;
  for (const [id, by] of Object.entries(file.regions)) {
    const v = by[period];
    if (v !== undefined && Number.isFinite(v)) out.set(id, v);
  }
  return out;
}

/** The points of a period (all of them for a lens without time, or with `period` null). */
export function pointsAt(file: Pick<LensFile, "points">, period: string | null): LensPoint[] {
  const pts = file.points ?? [];
  return period === null ? pts.slice() : pts.filter((p) => p.t === undefined || p.t === period || (period.length === 4 && p.t.startsWith(period)));
}

// ─── The legend ──────────────────────────────────────────────────────────────
//
// The colours are the data-viz method's reference palette (one hue light → dark for magnitude; blue ↔ red through a
// grey for polarity; the categorical slots in their fixed order), each with its own dark-mode step.

const SEQ_LIGHT = ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"];
const SEQ_DARK = ["#0e3d7e", "#1757ac", "#2370cd", "#257de0", "#338ced", "#6aabf1", "#b6d5f8"];
const DIV_LIGHT = ["#0e3d7e", "#2370cd", "#84b9f3", "#efefef", "#f4a3a3", "#ec4647", "#a32526"];
const DIV_DARK = ["#6aabf1", "#2370cd", "#1b4f8f", "#383838", "#8f2a2b", "#eb6263", "#f6b0b0"];
const CAT_LIGHT = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"];
const CAT_DARK = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef", "#eb6263"];
/** The colour of a region or cell with no value, light and dark. */
export const NO_DATA = { light: "#d9d9d9", dark: "#2e2e2e" } as const;

function quantile(sorted: readonly number[], q: number): number {
  const i = (sorted.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo);
}

/** Round a break to two significant figures, so a legend reads 1,200 and not 1,187.33. */
export function niceBreak(v: number): number {
  if (v === 0 || !Number.isFinite(v)) return v;
  const p = 10 ** (Math.floor(Math.log10(Math.abs(v))) - 1);
  return Math.round(v / p) * p;
}

/**
 * The legend of a lens over every value it holds (every period, so a colour means the same in each year of the
 * slider): quantile classes for a sequential scale (on logs when `log`), equal classes either side of the centre for
 * a diverging one, the categories' slots for a categorical one.
 */
export function legendOf(def: Pick<LensDefinition, "scale" | "unit" | "categories" | "rollup">, values: readonly number[]): Legend {
  const unit = def.rollup?.unit ?? def.unit;
  if (def.scale.kind === "categorical") {
    const cats = (def.categories ?? []).slice(0, 8);
    return {
      kind: "categorical",
      unit,
      breaks: [],
      colors: [],
      colorsDark: [],
      categories: cats.map((c, i) => ({ id: c.id, label: c.label, color: CAT_LIGHT[i]!, colorDark: CAT_DARK[i]! })),
    };
  }
  const finite = values.filter((v) => Number.isFinite(v));
  if (def.scale.kind === "diverging") {
    const c = def.scale.center ?? 0;
    const dev = finite.map((v) => Math.abs(v - c)).sort((a, b) => a - b);
    const m = dev.length ? quantile(dev, 0.95) : 1;
    const step = m / 3;
    const breaks = [-2.5, -1.5, -0.5, 0.5, 1.5, 2.5].map((k) => niceBreak(c + k * step * (2 / 2.5)));
    return { kind: "diverging", unit, breaks, colors: DIV_LIGHT, colorsDark: DIV_DARK };
  }
  const log = !!def.scale.log;
  const xs = finite.filter((v) => !log || v > 0).map((v) => (log ? Math.log10(v) : v)).sort((a, b) => a - b);
  const breaks: number[] = [];
  if (xs.length) {
    for (let k = 1; k < SEQ_LIGHT.length; k++) {
      const b = niceBreak(log ? 10 ** quantile(xs, k / SEQ_LIGHT.length) : quantile(xs, k / SEQ_LIGHT.length));
      if (!breaks.length || b > breaks[breaks.length - 1]!) breaks.push(b);
    }
  }
  const n = breaks.length + 1;
  const pick = (ramp: readonly string[]): string[] => (n >= ramp.length ? ramp.slice() : Array.from({ length: n }, (_, i) => ramp[Math.round((i * (ramp.length - 1)) / Math.max(1, n - 1))]!));
  return { kind: "sequential", unit, breaks, colors: pick(SEQ_LIGHT), colorsDark: pick(SEQ_DARK), ...(log ? { log } : {}) };
}

/** The class a value falls in. */
export function classOf(legend: Legend, v: number): number {
  let i = 0;
  while (i < legend.breaks.length && v >= legend.breaks[i]!) i++;
  return i;
}

/** The colour of a value (or of a category index, on a categorical legend). */
export function colorOf(legend: Legend, v: number, dark = false): string {
  if (legend.kind === "categorical") {
    const c = legend.categories?.[v];
    return c ? (dark ? c.colorDark : c.color) : dark ? NO_DATA.dark : NO_DATA.light;
  }
  if (!Number.isFinite(v)) return dark ? NO_DATA.dark : NO_DATA.light;
  return (dark ? legend.colorsDark : legend.colors)[classOf(legend, v)] ?? (dark ? NO_DATA.dark : NO_DATA.light);
}

/** The legend's classes as labelled rows ("under 1,000", "1,000 – 5,000", "50,000 and over"). */
export function legendRows(legend: Legend, dark = false): { label: string; color: string }[] {
  if (legend.kind === "categorical") return (legend.categories ?? []).map((c) => ({ label: c.label, color: dark ? c.colorDark : c.color }));
  const b = legend.breaks, cols = dark ? legend.colorsDark : legend.colors;
  return cols.map((color, i) => ({
    color,
    label: i === 0 ? `under ${formatNumber(b[0]!)}` : i === b.length ? `${formatNumber(b[b.length - 1]!)} and over` : `${formatNumber(b[i - 1]!)} – ${formatNumber(b[i]!)}`,
  }));
}

/** A number as a person reads it on a map: 1.2 K, 3.4 M, 5.6 B, 7.8 T; small numbers to three figures. */
export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return "–";
  const a = Math.abs(v);
  // [from, divisor, suffix]: thousands are written whole up to 9,999.
  const units: [number, number, string][] = [[1e12, 1e12, " T"], [1e9, 1e9, " B"], [1e6, 1e6, " M"], [1e4, 1e3, " K"]];
  for (const [from, d, s] of units) if (a >= from) return `${trim(v / d)}${s}`;
  // Grouped by thousands the English way, by hand: the lenses speak English (owner, until 2026-12-01).
  if (a >= 100) return Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return trim(v);
}

function trim(v: number): string {
  const a = Math.abs(v);
  const s = a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : a >= 1 ? v.toFixed(2) : a === 0 ? "0" : v.toPrecision(2);
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

// ─── The build's common steps ────────────────────────────────────────────────

/**
 * A lens file from its regions, points and flows: the periods, the default period, the legend over every value, the
 * hex rollups (resolutions 1 and 2) and the coverage. `regionsOf` is the size of the region set.
 */
export function lensFileOf(
  def: LensDefinition,
  parts: { regions?: Record<string, Record<string, number>>; points?: LensPoint[]; flows?: LensFlow[]; reads: LensRead[]; builtAt: string; regionsOf: number; regionIds?: ReadonlySet<string> },
): LensFile {
  // A region the set does not draw (an aggregate such as the World Bank's `EUU`) is not on the map, and not counted.
  const regions: Record<string, Record<string, number>> = {};
  for (const [id, by] of Object.entries(parts.regions ?? {})) if (!parts.regionIds || parts.regionIds.has(id)) regions[id] = by;
  const points = parts.points;
  if (points && def.rollup) {
    const rolled = regionRollup(points, def.rollup.op, def.time === "year" ? (p) => (p.t ?? "all").slice(0, 4) : def.time === "day" ? () => "all" : () => "all");
    for (const [id, by] of Object.entries(rolled)) if (!parts.regionIds || parts.regionIds.has(id)) regions[id] = { ...(regions[id] ?? {}), ...by };
  }
  const values: number[] = [];
  if (def.geometry === "choropleth") for (const by of Object.values(regions)) values.push(...Object.values(by));
  else if (points) values.push(...points.map((p) => p.v));
  else if (parts.flows) values.push(...parts.flows.map((f) => f.v));
  const legend = legendOf(def, values);
  const pointPeriods = points && def.time !== "none" ? [...new Set(points.map((p) => p.t).filter((t): t is string => !!t))].sort() : [];
  const periods = def.geometry === "choropleth" ? periodsOfRegions(regions) : def.geometry === "flows" ? [...new Set((parts.flows ?? []).map((f) => f.t).filter((t): t is string => !!t))].sort() : pointPeriods;
  const defaultPeriod = def.geometry === "choropleth" ? defaultPeriodOf(regions) : (periods.at(-1) ?? null);
  const atDefault = def.geometry === "choropleth" ? valuesAt({ regions }, defaultPeriod).size : Object.keys(regions).length;
  const hex = points && def.rollup ? { "1": hexRollup(points, 1, def.rollup.op, def.categories?.length ?? 0), "2": hexRollup(points, 2, def.rollup.op, def.categories?.length ?? 0) } : undefined;
  return {
    lens: def.id,
    builtAt: parts.builtAt,
    reads: parts.reads,
    periods,
    defaultPeriod,
    regions,
    ...(points ? { points } : {}),
    ...(hex ? { hex } : {}),
    ...(parts.flows ? { flows: parts.flows } : {}),
    legend,
    coverage: {
      regionsWithValue: atDefault,
      regionsOf: parts.regionsOf,
      ...(points ? { points: points.length } : {}),
      ...(periods.length ? { from: periods[0], to: periods.at(-1) } : {}),
      note: def.coverageNote,
    },
  };
}

// ─── The region index: every lens's numbers per region ───────────────────────

export interface RegionIndexLens {
  readonly id: string;
  readonly title: string;
  readonly unit: string;
  readonly group: LensGroup;
  readonly log?: boolean;
}

/** Each region's newest value of every lens: what the Explorer tabulates and a place card shows. */
export interface RegionIndex {
  readonly builtAt: string;
  readonly lenses: readonly RegionIndexLens[];
  readonly regions: Readonly<Record<string, { readonly name: string; readonly values: Readonly<Record<string, { readonly v: number; readonly t: string }>> }>>;
}

/** The newest value of each region in a lens file (a points lens: its rollup). */
export function newestByRegion(file: Pick<LensFile, "regions">): Map<string, { v: number; t: string }> {
  const out = new Map<string, { v: number; t: string }>();
  for (const [id, by] of Object.entries(file.regions)) {
    const t = Object.keys(by).sort().at(-1);
    if (t !== undefined) out.set(id, { v: by[t]!, t });
  }
  return out;
}

/** The region index over built lens files. */
export function regionIndexOf(builtAt: string, entries: readonly { def: LensDefinition; file: Pick<LensFile, "regions"> }[], names: ReadonlyMap<string, string>): RegionIndex {
  const regions: Record<string, { name: string; values: Record<string, { v: number; t: string }> }> = {};
  const lenses: RegionIndexLens[] = [];
  for (const { def, file } of entries) {
    lenses.push({ id: def.id, title: def.rollup ? `${def.title}: ${def.rollup.label}` : def.title, unit: def.rollup?.unit ?? def.unit, group: def.group, ...(def.scale.log ? { log: true } : {}) });
    for (const [id, nv] of newestByRegion(file)) {
      const name = names.get(id);
      if (!name) continue;
      (regions[id] ??= { name, values: {} }).values[def.id] = nv;
    }
  }
  return { builtAt, lenses, regions };
}

// ─── The Explorer ────────────────────────────────────────────────────────────

export interface ExplorerRow {
  readonly region: string;
  readonly name: string;
  readonly values: readonly (number | null)[];
}

/** The Explorer's table: one row per region that has a value of at least one of the lenses, sorted by a column. */
export function explorerTable(index: RegionIndex, lensIds: readonly string[], sort: { by: number; desc: boolean } = { by: 0, desc: true }): ExplorerRow[] {
  const rows: ExplorerRow[] = [];
  for (const [region, r] of Object.entries(index.regions)) {
    const values = lensIds.map((id) => r.values[id]?.v ?? null);
    if (values.some((v) => v !== null)) rows.push({ region, name: r.name, values });
  }
  const k = sort.by;
  return rows.sort((a, b) => {
    const x = a.values[k] ?? null, y = b.values[k] ?? null;
    if (x === null && y === null) return a.name.localeCompare(b.name);
    if (x === null) return 1;
    if (y === null) return -1;
    return sort.desc ? y - x : x - y;
  });
}

export interface ScatterPoint {
  readonly region: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
}

/** The scatter of two lenses: the regions that have both values (and positive ones on a log axis). */
export function explorerScatter(index: RegionIndex, xLens: string, yLens: string): { points: ScatterPoint[]; xLog: boolean; yLog: boolean; r: number | null } {
  const lx = index.lenses.find((l) => l.id === xLens), ly = index.lenses.find((l) => l.id === yLens);
  const xLog = !!lx?.log, yLog = !!ly?.log;
  const points: ScatterPoint[] = [];
  for (const [region, r] of Object.entries(index.regions)) {
    const x = r.values[xLens]?.v, y = r.values[yLens]?.v;
    if (x === undefined || y === undefined) continue;
    if ((xLog && x <= 0) || (yLog && y <= 0)) continue;
    points.push({ region, name: r.name, x, y });
  }
  return { points, xLog, yLog, r: pearson(points.map((p) => (xLog ? Math.log10(p.x) : p.x)), points.map((p) => (yLog ? Math.log10(p.y) : p.y))) };
}

/** Pearson's r of two equal-length samples (on the axes as drawn), or null under three points. */
export function pearson(xs: readonly number[], ys: readonly number[]): number | null {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx, dy = ys[i]! - my;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null;
}

// ─── The linked selection ────────────────────────────────────────────────────

/** What the map, the table and the scatter share: the regions selected, and the one under the pointer. */
export interface LensSelection {
  readonly selected: readonly string[];
  readonly hovered: string | null;
}

export const EMPTY_SELECTION: LensSelection = { selected: [], hovered: null };

/** A click: alone it selects only that region (or clears it, when it was the only one); with `add` it toggles it. */
export function selectRegion(sel: LensSelection, region: string | null, add = false): LensSelection {
  if (region === null) return { ...sel, selected: [] };
  if (add) return { ...sel, selected: sel.selected.includes(region) ? sel.selected.filter((r) => r !== region) : [...sel.selected, region] };
  return { ...sel, selected: sel.selected.length === 1 && sel.selected[0] === region ? [] : [region] };
}

export function hoverRegion(sel: LensSelection, region: string | null): LensSelection {
  return sel.hovered === region ? sel : { ...sel, hovered: region };
}

/** Whether a region is lit: selected or hovered. With nothing selected nothing is dimmed. */
export function emphasisOf(sel: LensSelection, region: string): "lit" | "dim" | "plain" {
  if (sel.hovered === region || sel.selected.includes(region)) return "lit";
  return sel.selected.length ? "dim" : "plain";
}

// ─── The place card ──────────────────────────────────────────────────────────

export interface PlaceCardRow {
  readonly lens: string;
  readonly title: string;
  readonly group: LensGroup;
  readonly value: number;
  readonly unit: string;
  readonly period: string;
  /** The region's rank among the regions with a value (1 is the highest), and how many have one. */
  readonly rank: number;
  readonly of: number;
}

export interface PlaceCard {
  readonly region: string;
  readonly name: string;
  readonly rows: readonly PlaceCardRow[];
  /** The lenses with no value for this region: named, so a gap is never read as zero. */
  readonly missing: readonly string[];
}

/** "What is here": a region's numbers across every lens, grouped in the lens groups' order, with each rank. */
export function placeCard(index: RegionIndex, region: string): PlaceCard | null {
  const r = index.regions[region];
  if (!r) return null;
  const rows: PlaceCardRow[] = [], missing: string[] = [];
  for (const l of index.lenses) {
    const nv = r.values[l.id];
    if (!nv) {
      missing.push(l.title);
      continue;
    }
    let rank = 1, of = 0;
    for (const other of Object.values(index.regions)) {
      const o = other.values[l.id];
      if (!o) continue;
      of++;
      if (o.v > nv.v) rank++;
    }
    rows.push({ lens: l.id, title: l.title, group: l.group, value: nv.v, unit: l.unit, period: nv.t, rank, of });
  }
  const order: LensGroup[] = ["economy", "people", "energy", "infrastructure", "hazards", "climate", "markets", "events", "trade"];
  rows.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  return { region, name: r.name, rows, missing };
}

/** The points of a lens within `km` of a place, nearest first (great-circle distance). */
export function pointsNear(points: readonly LensPoint[], lat: number, lon: number, km: number, limit = 10): (LensPoint & { km: number })[] {
  const out: (LensPoint & { km: number })[] = [];
  for (const p of points) {
    const d = greatCircleKm(lat, lon, p.lat, p.lon);
    if (d <= km) out.push({ ...p, km: d });
  }
  return out.sort((a, b) => a.km - b.km).slice(0, limit);
}

/** Haversine distance on the mean Earth sphere (6371.0088 km). */
export function greatCircleKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
}
