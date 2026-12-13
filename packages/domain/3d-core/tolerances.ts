/**
 * TOLERANCES OF A 3D DOCUMENT (docs/engineering.md § tolerances; docs/formats.md § design checks).
 *
 * A size a design states is a nominal and its tolerance: deviations of its own (`{ upper: 0.1, lower: -0.05 }`), a
 * tolerance class by name (`{ class: "H7" }`: ISO 286 computed from the fundamental deviation and grade tables of
 * `cloud://home/user-commandagi/global/standards/`, ISO 2768-1 and ISO 492 read from theirs), or basic
 * (theoretically exact, boxed on a drawing). Three things carry one:
 *
 *   a dimension (`annotations`: a linear or a radial dimension)   its nominal is what it measures
 *   a parameter (`<parameter name value tolerance>`)             its nominal is its value
 *   a hole (`<hole diameter tolerance>`)                         its nominal is its diameter
 *
 * A check names any of them by its id or name (`resolveToleranced`). This module is pure: no kernel, no DOM. It gives
 *
 *   classDeviations(class, size)   a class's deviations at a size, with the source they were read from
 *   toleranceLimits(nominal, tol)  the smallest and largest size a tolerance allows
 *   fitOf(hole, shaft)             the clearance at both ends and the kind of fit
 *   stackup(contributors, …)       a one-dimensional chain's closing dimension: worst case, RSS and Monte Carlo
 *   toleranceText(…)               what a drawing writes beside a dimension ("Ø35 H7 (+0.025/0)", "12 ±0.05")
 */
import type { Vec3 } from "./kernel/geom";
import { TOLERANCE_TABLES } from "./tolerance-tables";

/** A size's tolerance. Give deviations, or a class, or `basic`: one way, never two. */
export interface DimensionTolerance {
  /** The upper deviation from the nominal, signed (`0.1`, or `-0.02` for a size wholly under it). @unit mm */
  upper?: number;
  /** The lower deviation from the nominal, signed (`-0.1`). @unit mm */
  lower?: number;
  /**
   * A tolerance class by name, its deviations at the nominal size: any ISO 286 class, computed from its fundamental
   * deviation and grade over 0 up to 3150 mm (`H7`, `e8`, `E10`, `H13`, `JS7`, `zc11`: capitals for a hole, small
   * letters for a shaft), a general tolerance of ISO 2768-1 (`ISO 2768-m`) or a radial bearing ring's ISO 492 Normal
   * class (`ISO 492 bore`, `ISO 492 outside`, `ISO 492 width`). @pattern \S
   */
  class?: string;
  /** A basic dimension: theoretically exact, boxed on a drawing; the geometric tolerances that refer to it tolerance it. */
  basic?: boolean;
}

/** What a tolerance allows at a nominal size. */
export interface ToleranceLimits {
  /** @unit mm */
  nominal: number;
  /** @unit mm */
  upper: number;
  /** @unit mm */
  lower: number;
  /** The smallest and the largest size. @unit mm */
  min: number;
  max: number;
  /** The class it was read from, and that row's source. */
  class?: string;
  source?: string;
  sourceUrl?: string;
  basic?: boolean;
}

// ── the tables ──────────────────────────────────────────────────────────────────────────────────────────────────

type Row = Readonly<Record<string, string | number>>;
const BEARING = /^ISO\s*492\s+(bore|outside|width)$/i;
const GENERAL = /^ISO\s*2768(?:-1)?[-\s]*([fmcv])$/i;
/** An ISO 286 class: the fundamental deviation's letters (capital: a hole, small: a shaft) and the grade. */
const ISO286 = /^(A|B|CD|C|D|EF|E|FG|F|G|H|JS|J|K|M|N|P|R|S|T|U|V|X|Y|ZA|ZB|ZC|Z)(01|0|1[0-8]|[1-9])$/;
const ISO286_SOURCE = "ISO 286-1: the fundamental deviation (Tables 2 and 3) and the standard tolerance grade (Table 1)";
/** The shaft letters whose fundamental deviation is the upper one (es); a hole's A to H mirror them (EI = −es). */
const UPPER_LETTERS = ["a", "b", "c", "cd", "d", "e", "ef", "f", "fg", "g", "h"];

/** The classes an editor suggests: the usual ISO 286-2 classes, ISO 2768-1 and the ISO 492 rings. Every ISO 286 class is read, not only these. */
export function toleranceClasses(): string[] {
  const holes = ["H6", "H7", "H8", "H9", "H10", "H11", "H12", "H13", "G6", "G7", "F7", "F8", "E8", "E9", "E10", "D9", "D10", "C11", "JS6", "JS7", "JS8", "K6", "K7", "M6", "M7", "N6", "N7", "P6", "P7", "R7", "S7", "U7"];
  const shafts = ["h5", "h6", "h7", "h8", "h9", "h10", "h11", "h12", "h13", "g5", "g6", "f6", "f7", "e7", "e8", "e9", "d9", "d10", "c11", "js5", "js6", "js7", "j5", "j6", "k5", "k6", "m5", "m6", "n5", "n6", "p5", "p6", "r6", "s6", "u6"];
  const general = [...new Set((TOLERANCE_TABLES["iso-2768-1"] ?? []).map((r) => `ISO 2768-${r.class}`))];
  const rings = [...new Set((TOLERANCE_TABLES["iso-492-normal"] ?? []).map((r) => `ISO 492 ${r.ring}`))];
  return [...holes, ...shafts, ...general, ...rings];
}

const KNOWN = "an ISO 286 class (a hole's letters A to ZC or a shaft's a to zc, then a grade 01, 0 or 1 to 18: H7, e8, JS9), ISO 2768-f, -m, -c or -v, or ISO 492 bore, outside or width";
const inRange = (r: Row, size: number) => size > Number(r.overMm) && size <= Number(r.uptoMm);
/** The row of a table at a size (over < size <= upto). */
const rowAt = (table: string, size: number, where: (r: Row) => boolean = () => true): Row | undefined =>
  (TOLERANCE_TABLES[table] ?? []).find((r) => where(r) && inRange(r, size));

/**
 * An ISO 286 class at a size, in micrometres: the standard tolerance IT of its grade and its fundamental deviation (the
 * limit nearer the nominal), the other limit one IT away (ISO 286-1). A hole mirrors the shaft letter's deviation
 * (EI = −es for A to H; ES = −ei for K to ZC) and adds Δ where ISO 286-1 Table 3 adds it (K, M and N to grade 8, P to ZC
 * to grade 7, sizes to 500 mm); M6 over 250 up to 315 mm is the standard's special case (ES = −9 µm).
 */
function iso286(letters: string, gradeText: string, size: number): { upper: number; lower: number } | { error: string } {
  const name = `${letters}${gradeText}`;
  const hole = letters !== letters.toLowerCase();
  const l = letters.toLowerCase();
  const grade = gradeText === "01" ? -1 : Number(gradeText);
  if (!(size > 0 && size <= 3150)) return { error: `${name}: ISO 286 gives sizes over 0 up to 3150 mm, not ${fmt(size)} mm` };
  const it = rowAt("iso-286-1-grades", size)?.[gradeText === "01" ? "it01" : `it${gradeText}`];
  if (it === undefined || it === "") return { error: `${name}: the grade IT${gradeText} is not defined at ${fmt(size)} mm (IT01 and IT0 go up to 500 mm)` };
  if (grade >= 14 && size <= 1) return { error: `${name}: the grades IT14 to IT18 are not used at 1 mm and below (ISO 286-1)` };
  if ((l === "a" || l === "b") && size <= 1) return { error: `${name}: the deviations a and b are not used at 1 mm and below (ISO 286-1)` };
  const IT = Number(it);
  if (l === "js") return { upper: IT / 2, lower: -IT / 2 };
  const d = rowAt("iso-286-1-deviations", size)!;
  const has = (k: string) => d[k] !== undefined && d[k] !== "";
  const val = (k: string) => Number(d[k]);
  const none = { error: `${name}: ISO 286-1 gives no fundamental deviation ${letters} at ${fmt(size)} mm` };
  if (UPPER_LETTERS.includes(l)) {
    if (!has(l)) return none;
    return hole ? { upper: -val(l) + IT, lower: -val(l) } : { upper: val(l), lower: val(l) - IT };
  }
  if (l === "j") {
    const k = hole ? `holeJ${grade}` : grade === 5 || grade === 6 ? "j5" : `j${grade}`;
    if (!has(k)) return { error: `${name}: ISO 286-2 gives ${hole ? "J6, J7 and J8" : "j5, j6 and j7 (j8 to 3 mm)"} up to 500 mm, not ${name} at ${fmt(size)} mm` };
    return hole ? { upper: val(k), lower: val(k) - IT } : { upper: val(k) + IT, lower: val(k) };
  }
  if (!hole) {
    const ei = l === "k" ? (grade >= 4 && grade <= 7 ? val("k") : 0) : has(l) ? val(l) : NaN;
    if (Number.isNaN(ei)) return none;
    return { upper: ei + IT, lower: ei };
  }
  const delta = size <= 500 && grade >= 3 && grade <= 8 ? val(`delta${grade}`) : 0;
  let es: number;
  if (l === "k") es = size <= 500 && grade <= 8 ? -val("k") + delta : 0;
  else if (l === "m") es = size > 250 && size <= 315 && grade === 6 ? -9 : -val("m") + (grade <= 8 ? delta : 0);
  else if (l === "n") es = size > 3 && size <= 500 && grade > 8 ? 0 : -val("n") + (grade <= 8 ? delta : 0);
  else {
    if (!has(l)) return none;
    es = -val(l) + (grade <= 7 ? delta : 0);
  }
  return { upper: es, lower: es - IT };
}

/** A class's deviations at a size, in millimetres, with the source they were read from. */
export function classDeviations(name: string, size: number): { upper: number; lower: number; source?: string; sourceUrl?: string } | { error: string } {
  const text = name.trim();
  const ring = BEARING.exec(text);
  if (ring) {
    const rows = (TOLERANCE_TABLES["iso-492-normal"] ?? []).filter((r) => String(r.ring) === ring[1]!.toLowerCase());
    const r = rows.find((x) => inRange(x, size));
    if (!r) return { error: `${text} is tabled over ${Math.min(...rows.map((x) => Number(x.overMm)))} up to ${Math.max(...rows.map((x) => Number(x.uptoMm)))} mm, not at ${fmt(size)} mm` };
    return { upper: Number(r.upperUm) / 1000, lower: Number(r.lowerUm) / 1000, ...(r.source ? { source: String(r.source) } : {}), ...(r.sourceUrl ? { sourceUrl: String(r.sourceUrl) } : {}) };
  }
  const general = GENERAL.exec(text);
  if (general) {
    const c = general[1]!.toLowerCase();
    const r = rowAt("iso-2768-1", size, (x) => String(x.class) === c);
    if (!r) return { error: `ISO 2768-${c} gives no deviation at ${fmt(size)} mm` };
    return { upper: Number(r.deviationMm), lower: -Number(r.deviationMm), source: String(r.source), ...(r.sourceUrl ? { sourceUrl: String(r.sourceUrl) } : {}) };
  }
  // A shaft's class is all small letters; a hole's all capitals.
  const m = ISO286.exec(text) ?? (text === text.toLowerCase() ? ISO286.exec(text.toUpperCase()) : null);
  if (!m) return { error: `there is no tolerance class ${JSON.stringify(name)}: a class is ${KNOWN}` };
  const um = iso286(text === text.toLowerCase() ? m[1]!.toLowerCase() : m[1]!, m[2]!, size);
  if ("error" in um) return um;
  const g = rowAt("iso-286-1-grades", size)!;
  // + 0: a hole H mirrors h's 0 as -0.
  return { upper: round(um.upper / 1000) + 0, lower: round(um.lower / 1000) + 0, source: ISO286_SOURCE, ...(g.sourceUrl ? { sourceUrl: String(g.sourceUrl) } : {}) };
}

/** What is wrong with a tolerance as written, or null. */
export function toleranceProblem(tol: DimensionTolerance): string | null {
  const devs = tol.upper !== undefined || tol.lower !== undefined;
  if (tol.basic && (devs || tol.class)) return "a basic dimension has no tolerance of its own: clear basic, or clear the tolerance";
  if (devs && tol.class) return `give the class (${tol.class}) or the deviations, not both`;
  if (devs && (tol.upper === undefined || tol.lower === undefined)) return "give both deviations, upper and lower (0 for none)";
  if (devs && !(tol.upper! >= tol.lower!)) return `the upper deviation (${tol.upper}) is below the lower (${tol.lower})`;
  if (!devs && !tol.class && !tol.basic) return "an empty tolerance: give upper and lower, or a class, or basic";
  return null;
}

/** The sizes a tolerance allows at a nominal, or why it cannot say. */
export function toleranceLimits(nominal: number, tol: DimensionTolerance): ToleranceLimits | { error: string } {
  const problem = toleranceProblem(tol);
  if (problem) return { error: problem };
  if (tol.basic) return { nominal, upper: 0, lower: 0, min: nominal, max: nominal, basic: true };
  if (tol.class) {
    const d = classDeviations(tol.class, nominal);
    if ("error" in d) return d;
    return { nominal, upper: d.upper, lower: d.lower, min: nominal + d.lower, max: nominal + d.upper, class: tol.class.trim(), ...(d.source ? { source: d.source } : {}), ...(d.sourceUrl ? { sourceUrl: d.sourceUrl } : {}) };
  }
  return { nominal, upper: tol.upper!, lower: tol.lower!, min: nominal + tol.lower!, max: nominal + tol.upper! };
}

// ── fits ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type FitKind = "clearance" | "transition" | "interference";

export interface Fit {
  kind: FitKind;
  /** The hole's smallest size less the shaft's largest: negative is the largest interference. @unit mm */
  minClearance: number;
  /** The hole's largest size less the shaft's smallest. @unit mm */
  maxClearance: number;
}

/**
 * The fit of a hole and a shaft: a clearance fit when the smallest hole still takes the largest shaft (a minimum
 * clearance of 0 counts, as ISO 286-1 counts it), an interference fit when the largest hole is still smaller than the
 * smallest shaft, else a transition fit.
 */
export function fitOf(hole: { min: number; max: number }, shaft: { min: number; max: number }): Fit {
  const minClearance = hole.min - shaft.max, maxClearance = hole.max - shaft.min;
  const kind: FitKind = minClearance >= -1e-9 ? "clearance" : maxClearance <= 1e-9 ? "interference" : "transition";
  return { kind, minClearance: round(minClearance), maxClearance: round(maxClearance) };
}

// ── stack-ups ────────────────────────────────────────────────────────────────────────────────────────────────────

/** One term of a chain: `+depth`, `-width`, `-0.5*boreD` (a coefficient times a size). */
export function parseChainTerm(term: string): { coefficient: number; ref: string } | null {
  const m = /^\s*([+-])?\s*(?:(\d+(?:\.\d+)?)\s*\*\s*)?([A-Za-z0-9_.\/-]+)\s*$/.exec(term);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  return { coefficient: sign * (m[2] ? Number(m[2]) : 1), ref: m[3]! };
}

/** A contributor of a chain, its tolerance read. */
export interface StackInput {
  /** The term as the chain writes it. */
  term: string;
  ref: string;
  /** Its sensitivity: how much the closing dimension moves per millimetre of this size (+1, -1, -0.5). */
  coefficient: number;
  limits: ToleranceLimits;
  /** What it is: a dimension, a parameter or a hole. */
  of: ToleratedKind;
  label?: string;
}

export interface StackContributor {
  term: string;
  ref: string;
  of: ToleratedKind;
  label?: string;
  nominal: number;
  upper: number;
  lower: number;
  class?: string;
  source?: string;
  sensitivity: number;
  /** Half its tolerance band times its sensitivity. @unit mm */
  halfBand: number;
  /** Its share of the worst-case band (0 to 1). */
  worstCaseShare: number;
  /** Its share of the RSS variance (0 to 1). */
  rssShare: number;
}

export type StackMethod = "worst-case" | "rss" | "monte-carlo";

export interface StackResult {
  /** The closing dimension at every nominal. @unit mm */
  nominal: number;
  /** Every contributor at its worst end. */
  worstCase: { min: number; max: number };
  /** The mean (each band's middle) ± the root sum of squares of the half bands (each band read as ±3σ). */
  rss: { mean: number; min: number; max: number; sigma: number };
  /** Normal samples, σ = half band / 3, from a fixed seed: the 0.135 % and 99.865 % quantiles (±3σ) and the share outside the limit. */
  monteCarlo?: { samples: number; seed: number; min: number; max: number; mean: number; outside: number | null };
  contributors: StackContributor[];
  /** The method judged, and its ends against the limit. */
  method: StackMethod;
  judged: { min: number; max: number };
  limit?: { min?: number; max?: number };
  /** Whether the judged ends lie within the limit. */
  within: boolean;
}

/** A seeded generator (mulberry32): one chain gives one answer on every surface. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The closing dimension of a one-dimensional chain: Σ sensitivity · size. Worst case puts every contributor at the end
 * that moves the closure most; RSS reads each band as ±3σ of a normal size centred in its band; Monte Carlo samples
 * that same normal distribution (`samples` from `seed`). `method` names the one judged against `limit`.
 */
export function stackup(
  inputs: readonly StackInput[],
  opts: { limit?: { min?: number; max?: number }; method?: StackMethod; samples?: number; seed?: number } = {},
): StackResult {
  const method = opts.method ?? "worst-case";
  let nominal = 0, wcMin = 0, wcMax = 0, mean = 0, variance = 0, worstBand = 0;
  for (const c of inputs) {
    const k = c.coefficient, l = c.limits;
    nominal += k * l.nominal;
    wcMin += k > 0 ? k * l.min : k * l.max;
    wcMax += k > 0 ? k * l.max : k * l.min;
    mean += k * (l.min + l.max) / 2;
    const half = Math.abs(k) * (l.max - l.min) / 2;
    variance += half * half;
    worstBand += half;
  }
  const rssHalf = Math.sqrt(variance);
  const contributors: StackContributor[] = inputs.map((c) => {
    const half = Math.abs(c.coefficient) * (c.limits.max - c.limits.min) / 2;
    return {
      term: c.term, ref: c.ref, of: c.of, ...(c.label ? { label: c.label } : {}),
      nominal: c.limits.nominal, upper: c.limits.upper, lower: c.limits.lower,
      ...(c.limits.class ? { class: c.limits.class } : {}), ...(c.limits.source ? { source: c.limits.source } : {}),
      sensitivity: c.coefficient, halfBand: round(half),
      worstCaseShare: worstBand > 0 ? round(half / worstBand, 4) : 0,
      rssShare: variance > 0 ? round((half * half) / variance, 4) : 0,
    };
  });
  const result: StackResult = {
    nominal: round(nominal),
    worstCase: { min: round(wcMin), max: round(wcMax) },
    rss: { mean: round(mean), min: round(mean - rssHalf), max: round(mean + rssHalf), sigma: round(rssHalf / 3) },
    contributors, method, judged: { min: 0, max: 0 }, within: true,
    ...(opts.limit ? { limit: opts.limit } : {}),
  };
  if (method === "monte-carlo") {
    const samples = Math.max(100, Math.min(1_000_000, Math.round(opts.samples ?? 20000)));
    const seed = opts.seed ?? 1;
    const rand = seeded(seed);
    const normal = () => {
      const u = Math.max(rand(), 1e-12), v = rand();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };
    const values = new Float64Array(samples);
    let outside = 0, sum = 0;
    for (let i = 0; i < samples; i++) {
      let x = 0;
      for (const c of inputs) {
        const mid = (c.limits.min + c.limits.max) / 2, sigma = (c.limits.max - c.limits.min) / 6;
        x += c.coefficient * (mid + sigma * normal());
      }
      values[i] = x;
      sum += x;
      if (opts.limit && ((opts.limit.min !== undefined && x < opts.limit.min) || (opts.limit.max !== undefined && x > opts.limit.max))) outside++;
    }
    values.sort();
    const q = (p: number) => values[Math.min(samples - 1, Math.max(0, Math.floor(p * samples)))]!;
    result.monteCarlo = { samples, seed, min: round(q(0.00135)), max: round(q(0.99865)), mean: round(sum / samples), outside: opts.limit ? round(outside / samples, 6) : null };
  }
  result.judged = method === "worst-case" ? result.worstCase : method === "rss" ? { min: result.rss.min, max: result.rss.max } : { min: result.monteCarlo!.min, max: result.monteCarlo!.max };
  const lim = opts.limit;
  result.within = !lim || ((lim.min === undefined || result.judged.min >= lim.min - 1e-9) && (lim.max === undefined || result.judged.max <= lim.max + 1e-9));
  return result;
}

// ── what in a document carries a tolerance ───────────────────────────────────────────────────────────────────────

export type ToleratedKind = "dimension" | "parameter" | "hole";

/** A size of a document a check names: its nominal, its tolerance, where it is. */
export interface Toleranced {
  of: ToleratedKind;
  ref: string;
  label?: string;
  nominal: number;
  tolerance?: DimensionTolerance;
  /** Whether it is a diameter (a radial dimension that measures one, a hole). */
  diameter: boolean;
  /** A radius dimension (a fit is on a diameter). */
  radius?: boolean;
  /** Where to show it. @unit mm */
  at?: Vec3;
}

type AnnotationLike = { id: string; type: string; label?: string; tolerance?: DimensionTolerance; measure?: string };
interface DocLike {
  annotations?: readonly AnnotationLike[];
  parameters?: Readonly<Record<string, { name: string; value: number; tolerance?: DimensionTolerance }>>;
  features?: Readonly<Record<string, { type: string; name?: string; diameter?: number; tolerance?: DimensionTolerance; positions?: Vec3[] }>>;
}

/**
 * A size a check names: a dimension's id, else a parameter's name, else a hole feature's id. `measure` gives a
 * dimension's value and where it is (the annotation module's `measureAnnotation`, `annotationAnchorPoint`).
 */
export function resolveToleranced(
  doc: DocLike,
  ref: string,
  measure: (ann: AnnotationLike) => { value: number | null; at?: Vec3 },
): Toleranced | { error: string } {
  const ann = (doc.annotations ?? []).find((a) => a.id === ref);
  if (ann) {
    if (ann.type !== "linearDimension" && ann.type !== "radialDimension") return { error: `${ref} is a ${ann.type}, not a linear or radial dimension` };
    const m = measure(ann);
    if (m.value == null) return { error: `the dimension ${ref} measures nothing (a radial dimension with no rim and no value)` };
    return {
      of: "dimension", ref, ...(ann.label ? { label: ann.label } : {}), nominal: round(m.value), ...(ann.tolerance ? { tolerance: ann.tolerance } : {}),
      diameter: ann.type === "radialDimension" && ann.measure === "diameter", ...(ann.type === "radialDimension" && ann.measure === "radius" ? { radius: true } : {}),
      ...(m.at ? { at: m.at } : {}),
    };
  }
  const p = doc.parameters?.[ref];
  if (p) return { of: "parameter", ref, nominal: p.value, ...(p.tolerance ? { tolerance: p.tolerance } : {}), diameter: false };
  const f = doc.features?.[ref];
  if (f && f.type === "hole" && typeof f.diameter === "number")
    return { of: "hole", ref, ...(f.name ? { label: f.name } : {}), nominal: f.diameter, ...(f.tolerance ? { tolerance: f.tolerance } : {}), diameter: true, ...(f.positions?.[0] ? { at: f.positions[0] } : {}) };
  if (f) return { error: `${ref} is a ${f.type} feature: a tolerance is on a dimension, a parameter or a hole` };
  return { error: `no dimension, parameter or hole is called ${ref}` };
}

// ── the text a drawing writes ────────────────────────────────────────────────────────────────────────────────────

const fmt = (n: number) => `${Number(n.toFixed(4))}`;
// An ASCII minus: the sheet's PDF font (WinAnsi Helvetica) has no U+2212.
const signed = (n: number) => (Math.abs(n) < 1e-12 ? "0" : n > 0 ? `+${fmt(n)}` : `-${fmt(-n)}`);
function round(n: number, digits = 6): number {
  const k = 10 ** digits;
  return Math.round(n * k) / k;
}

/**
 * The tolerance written after a nominal: `±0.05`, `+0.1/-0.05`, `H7 (+0.025/0)`, or nothing (a basic dimension is
 * boxed, which the drawing does). A class that cannot be read writes the class and `(?)`.
 */
export function toleranceSuffix(nominal: number, tol: DimensionTolerance | undefined): string {
  if (!tol || tol.basic) return "";
  const l = toleranceLimits(nominal, tol);
  if ("error" in l) return tol.class ? ` ${tol.class} (?)` : " (?)";
  const band = Math.abs(l.upper + l.lower) < 1e-12 && l.upper > 0 ? `±${fmt(l.upper)}` : `${signed(l.upper)}/${signed(l.lower)}`;
  return l.class ? ` ${l.class} (${band})` : ` ${band}`;
}
