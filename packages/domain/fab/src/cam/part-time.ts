/**
 * HOW LONG A SOLID PART TAKES TO MILL, FROM ITS SECTIONS (docs/maker.md § the instant price). Pure.
 *
 * A machined part is priced by the cut it needs, not by a rate per gram. Its solid is read as 2.5D from +Z: the heights
 * where its faces stand split it into bands, and the kernel's section at the middle of each band is the part there.
 * What a 3-axis mill takes off is the stock minus the part, band by band. Each operation is `planJob`'s (`./job`):
 * the adaptive pocket and the feeds of this package, never a second toolpath. Its cut length at its feed is the
 * machine's time.
 *
 *   face          the stock's top, `facingMm` deep
 *   outside       around the part: the stock's outline, the part's outer loops as islands, one pocket for each run of
 *                 bands with the same outline
 *   hole          inside each inner loop (a hole, a pocket), the loops inside it as islands, the same way
 *   face bottom   the part turned over: the `holdingMm` it stood on, taken off
 *
 * Refused, and named: an undercut (a band wider than the band above it: a mill from +Z cannot reach under it), a
 * section that does not close, a feature the tool does not fit (planJob's own refusal), more heights than
 * `maxLevels` (a curved part: it needs a 3D toolpath, `/fab/cam`). The time is a lower bound: cutting moves at their
 * programmed feed. Rapids, tool changes and acceleration are not in it; the price book's setup minutes are.
 */
import { planJob, type JobLimits, type JobTool } from "./job";
import type { ClearingRegion, Point, Polygon } from "./adaptive";

export interface MillSetup {
  tool: JobTool;
  /** The feeds engine's stock material (`./feeds` STOCK_MATERIALS). */
  materialId: string;
  limits?: JobLimits;
  /** Axial depth per pass; absent: planJob's default (the tool's diameter for a pocket). */
  stepdownMm?: number;
  /** Radial engagement as a fraction of the tool's diameter; absent: planJob's 0.1. */
  engagementFrac?: number;
  /** The engagement raster's pitch, the declared approximation of a price (finer is slower, never safer). */
  resolutionMm?: number;
  /** Stock beyond the part on each side in X and Y. */
  marginMm: number;
  /** Stock above the part, faced off. */
  facingMm: number;
  /** Stock under the part that holds it in the vise, faced off in a second setup. */
  holdingMm: number;
}

/** One band of the part: between two heights where its faces stand, the part's loops at its middle. */
export interface PartBand {
  bottomZMm: number;
  topZMm: number;
  loops: Polygon[];
}

export interface MillOperation {
  name: string;
  topZMm: number;
  depthMm: number;
  passes: number;
  cutLengthMm: number;
  feedMmPerMin: number;
  spindleRpm: number;
  seconds: number;
}

export interface PartMachining {
  /** The stock block, X, Y, Z mm. */
  stockMm: [number, number, number];
  stockCm3: number;
  seconds: number;
  cutLengthMm: number;
  operations: MillOperation[];
  warnings: string[];
}

/** At most this many bands: past it the part is curved, not 2.5D. */
export const MAX_LEVELS = 24;
/** A face pass's radial engagement: the adaptive clearer's widest (`./adaptive` MAX_ENGAGEMENT_FRAC). */
export const FACING_ENGAGEMENT = 0.4;

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

/** The distinct heights of a mesh's vertices, low to high, those nearer than `tolMm` taken as one. */
export function partLevels(zs: Iterable<number>, tolMm = 0.01): number[] {
  const sorted = [...zs].sort((a, b) => a - b);
  const out: number[] = [];
  for (const z of sorted) if (!out.length || z - out[out.length - 1]! > tolMm) out.push(z);
  return out;
}

/**
 * The closed loops a section's edges make: each edge a polyline, joined end to end where their ends are nearer than
 * `tolMm`. An edge whose two ends meet is a loop by itself (a circle). → { loops, open }: `open` counts the chains
 * that do not close.
 */
export function chainLoops(edges: readonly (readonly Point[])[], tolMm = 0.01): { loops: Polygon[]; open: number } {
  const near = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= tolMm;
  const pool = edges.filter((e) => e.length >= 2).map((e) => [...e]);
  const loops: Polygon[] = [];
  let open = 0;
  while (pool.length) {
    let chain = pool.pop()!;
    for (let grown = true; grown && !near(chain[0]!, chain[chain.length - 1]!); ) {
      grown = false;
      const end = chain[chain.length - 1]!;
      for (let i = 0; i < pool.length; i++) {
        const e = pool[i]!;
        const next = near(e[0]!, end) ? e : near(e[e.length - 1]!, end) ? [...e].reverse() : null;
        if (!next) continue;
        chain = [...chain, ...next.slice(1)];
        pool.splice(i, 1);
        grown = true;
        break;
      }
    }
    if (chain.length >= 4 && near(chain[0]!, chain[chain.length - 1]!)) loops.push(chain.slice(0, -1));
    else open++;
  }
  return { loops, open };
}

function area(p: Polygon): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i]!;
    const [x2, y2] = p[(i + 1) % p.length]!;
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

function inside(pt: Point, poly: Polygon): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

function nearBoundary(pt: Point, loops: readonly Polygon[], tol: number): boolean {
  for (const p of loops)
    for (let i = 0; i < p.length; i++) {
      const a = p[i]!;
      const b = p[(i + 1) % p.length]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * dx + (pt[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(pt[0] - a[0] - t * dx, pt[1] - a[1] - t * dy) <= tol) return true;
    }
  return false;
}

/** Each loop's depth: how many of the others hold it. Even is material's outline, odd a hole's. */
function depths(loops: readonly Polygon[]): number[] {
  return loops.map((l, i) => loops.filter((o, j) => j !== i && Math.abs(area(o)) > Math.abs(area(l)) && inside(l[0]!, o)).length);
}

/** Whether a point is in the part's material at a band: inside an odd number of its loops. */
const inMaterial = (pt: Point, loops: readonly Polygon[]) => loops.filter((l) => inside(pt, l)).length % 2 === 1;

/** A loop set's key, so bands with the same outline are one operation. */
const keyOf = (loops: readonly Polygon[]) =>
  loops.map((l) => `${round(Math.abs(area(l)), 1)}@${round(l.reduce((a, p) => a + p[0], 0) / l.length, 1)},${round(l.reduce((a, p) => a + p[1], 0) / l.length, 1)}`).sort().join("|");

/**
 * The machining of a part: `bounds` its solid's box, `bands` top to bottom or in any order. Throws why it cannot be
 * milled from +Z in one setup and a facing.
 */
export function partMachining(part: { min: readonly [number, number, number]; max: readonly [number, number, number]; bands: PartBand[] }, setup: MillSetup): PartMachining {
  const bands = [...part.bands].sort((a, b) => b.topZMm - a.topZMm);
  if (!bands.length) throw new Error("the part has no bands: its solid has no height");
  if (bands.length > MAX_LEVELS)
    throw new Error(`its faces stand at ${bands.length + 1} heights, more than the ${MAX_LEVELS + 1} a 2.5D part has: a curved part needs a 3D toolpath (/fab/cam)`);
  const tol = Math.max(0.05, setup.tool.diameterMm * 0.01);
  for (const b of bands) if (!b.loops.length) throw new Error(`its section at z ${round((b.bottomZMm + b.topZMm) / 2)} mm has no closed loop`);
  for (let i = 0; i + 1 < bands.length; i++) {
    const upper = bands[i]!;
    const lower = bands[i + 1]!;
    // A 3-axis mill from +Z reaches only what nothing above it hides: each band's material must stand on the band below.
    // Its outline stands on the band below, and no opening below is wider than the opening above it.
    const hidden = upper.loops.flat().find((p) => !inMaterial(p, lower.loops) && !nearBoundary(p, lower.loops, tol));
    const opened = lower.loops.flat().find((p) => inMaterial(p, upper.loops) && !nearBoundary(p, upper.loops, tol));
    if (hidden || opened)
      throw new Error(`an undercut at z ${round(lower.topZMm)} mm (the part is wider at ${round((upper.bottomZMm + upper.topZMm) / 2)} mm than below it): a mill from +Z cannot reach under it`);
  }
  const [x0, y0, z0] = part.min;
  const [x1, y1, z1] = part.max;
  const m = setup.marginMm;
  const stockMm: [number, number, number] = [x1 - x0 + 2 * m, y1 - y0 + 2 * m, z1 - z0 + setup.facingMm + setup.holdingMm];
  // The tool's centre goes past the stock's edge by a little over its radius, so the whole edge is cut.
  const out = setup.tool.diameterMm * 0.6;
  const rect: Polygon = [
    [x0 - m - out, y0 - m - out],
    [x1 + m + out, y0 - m - out],
    [x1 + m + out, y1 + m + out],
    [x0 - m - out, y1 + m + out],
  ];
  // A face pass has no walls to keep the engagement for: it takes the adaptive clearer's widest engagement.
  const ops: { name: string; region: ClearingRegion; topZMm: number; depthMm: number; engagementFrac?: number }[] = [];
  if (setup.facingMm > 0) ops.push({ name: "face the top", region: { boundary: rect }, topZMm: z1 + setup.facingMm, depthMm: setup.facingMm, engagementFrac: FACING_ENGAGEMENT });
  // Runs of bands whose region is the same are one pocket each: one for the outside, one for each hole.
  const open = new Map<string, { name: string; region: ClearingRegion; topZMm: number; bottomZMm: number }>();
  const close = (keep: Set<string>) => {
    for (const [k, o] of open)
      if (!keep.has(k)) {
        ops.push({ name: o.name, region: o.region, topZMm: o.topZMm, depthMm: o.topZMm - o.bottomZMm });
        open.delete(k);
      }
  };
  for (const b of bands) {
    const d = depths(b.loops);
    const outer = b.loops.filter((_, i) => d[i] === 0);
    const regions: [string, string, ClearingRegion][] = [[`outside ${keyOf(outer)}`, "around the part", { boundary: rect, islands: outer }]];
    b.loops.forEach((l, i) => {
      if (d[i]! % 2 !== 1) return;
      const islands = b.loops.filter((o, j) => d[j] === d[i]! + 1 && inside(o[0]!, l));
      const xs = l.map((p) => p[0]);
      const ys = l.map((p) => p[1]);
      const size = `${round(Math.max(...xs) - Math.min(...xs), 1)} x ${round(Math.max(...ys) - Math.min(...ys), 1)} mm`;
      regions.push([`hole ${keyOf([l])} ${keyOf(islands)}`, `inside a ${size} opening`, { boundary: l, ...(islands.length ? { islands } : {}) }]);
    });
    const keep = new Set(regions.map(([k]) => k));
    close(keep);
    for (const [k, name, region] of regions) {
      const o = open.get(k);
      if (o) o.bottomZMm = b.bottomZMm;
      else open.set(k, { name, region, topZMm: b.topZMm, bottomZMm: b.bottomZMm });
    }
  }
  close(new Set());
  if (setup.holdingMm > 0) ops.push({ name: "face the bottom (turned over)", region: { boundary: rect }, topZMm: z0, depthMm: setup.holdingMm, engagementFrac: FACING_ENGAGEMENT });
  const operations: MillOperation[] = [];
  const warnings = new Set<string>();
  for (const o of ops) {
    if (!(o.depthMm > 1e-6)) continue;
    let r;
    try {
      r = planJob({
        op: "pocket",
        region: o.region,
        tool: setup.tool,
        stock: { materialId: setup.materialId, topZMm: o.topZMm, thicknessMm: o.depthMm },
        depthMm: o.depthMm,
        ...(o.engagementFrac ?? setup.engagementFrac ? { engagementFrac: o.engagementFrac ?? setup.engagementFrac } : {}),
        ...(setup.limits ? { limits: { ...setup.limits, travelMm: undefined } } : {}),
        ...(setup.stepdownMm ? { overrides: { stepdownMm: setup.stepdownMm } } : {}),
        ...(setup.resolutionMm ? { resolutionMm: setup.resolutionMm } : {}),
      });
    } catch (e) {
      throw new Error(`${o.name} at z ${round(o.topZMm)} mm: ${e instanceof Error ? e.message : String(e)}`);
    }
    for (const w of r.warnings) warnings.add(w);
    operations.push({
      name: o.name,
      topZMm: round(o.topZMm),
      depthMm: round(o.depthMm),
      passes: r.passes,
      cutLengthMm: round(r.cutLengthMm, 1),
      feedMmPerMin: round(r.machining.feedMmPerMin, 1),
      spindleRpm: Math.round(r.machining.spindleRpm),
      seconds: round((r.cutLengthMm / r.machining.feedMmPerMin) * 60, 1),
    });
  }
  const travel = setup.limits?.travelMm;
  if (travel) {
    const axis = stockMm.findIndex((s, i) => s > travel[i]!);
    if (axis >= 0) throw new Error(`its stock is ${round(stockMm[axis]!, 1)} mm in ${"XYZ"[axis]}, past the machine's ${travel[axis]} mm of travel`);
  }
  return {
    stockMm: stockMm.map((s) => round(s, 2)) as [number, number, number],
    stockCm3: round((stockMm[0] * stockMm[1] * stockMm[2]) / 1000, 3),
    seconds: round(operations.reduce((a, o) => a + o.seconds, 0), 1),
    cutLengthMm: round(operations.reduce((a, o) => a + o.cutLengthMm, 0), 1),
    operations,
    warnings: [...warnings],
  };
}
