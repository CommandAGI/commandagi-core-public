/**
 * A STANDARD HOLE BY NAME: `<hole size="M4 close fit">`, `"M4 tap"`, `"1/4-20 normal fit"`.
 *
 * The name is a thread and what the hole is for: a clearance hole of a fit (`close fit`, `normal fit`, `loose fit`:
 * ISO 273 fine, medium and coarse; ASME B18.2.8 close, normal and loose) or the drill before tapping (`tap`). The
 * numbers are the shipped tables' (`./standards-data.ts`, generated from `global/standards/*.csv`, each row
 * with its source). A name the tables do not have is refused with the names they do have: no size is computed.
 *
 * `size` wins: a hole that names a size has that size's diameter, and for a counterbore or a countersink that size's
 * head, whatever its `diameter` and `headDiameter` fields hold. One choice stays the designer's: a counterbore deeper
 * than the size's (`headDepth` more than the table's), which sinks the head below the face. The SDK refuses a file in
 * which another field differs from its `size`, and the editor writes the size's numbers. A hole with a head of its own
 * has no `size`.
 */
import { HOLE_SIZES, type HoleSize } from "./standards-data";
import { FASTENER_TABLES } from "./fastener-tables";

export type { HoleSize } from "./standards-data";

export type HoleFit = "close fit" | "normal fit" | "loose fit" | "tap";
export const HOLE_FITS: readonly HoleFit[] = ["close fit", "normal fit", "loose fit", "tap"];

/** A named hole: its thread's row, what it is for and its diameter. */
export interface NamedHole {
  thread: string;
  fit: HoleFit;
  /** @unit mm */
  diameter: number;
  row: HoleSize;
  /** Where the diameter was read. */
  source: string;
}

/** The hole a name says. Refused by name: a thread or a fit the tables do not have. */
export function holeSize(name: string): NamedHole {
  const text = name.trim().replace(/\s+/g, " ");
  const space = text.indexOf(" ");
  const thread = space < 0 ? text : text.slice(0, space);
  const fit = (space < 0 ? "" : text.slice(space + 1).toLowerCase()) as HoleFit;
  const key = Object.keys(HOLE_SIZES).find((k) => k.toLowerCase() === thread.toLowerCase());
  const row = key ? HOLE_SIZES[key] : undefined;
  if (!row) throw new Error(`"${name}": no hole table has the thread ${thread || "(none)"} (it has ${Object.keys(HOLE_SIZES).join(", ")})`);
  if (!HOLE_FITS.includes(fit)) throw new Error(`"${name}": a hole size is a thread and one of ${HOLE_FITS.join(", ")} ("${row.thread} close fit")`);
  if (fit === "tap") {
    if (row.tap === undefined) throw new Error(`"${name}": the tap drill table has no ${row.thread}`);
    return { thread: row.thread, fit, diameter: row.tap, row, source: row.sources.tap ?? "" };
  }
  const diameter = row[fit.slice(0, -4) as "close" | "normal" | "loose"];
  return { thread: row.thread, fit, diameter, row, source: row.sources.clearance };
}

/**
 * The head a named hole has in a style: a counterbore for a hexagon socket head cap screw of the thread (DIN 974-1),
 * or a countersink for a countersunk screw (DIN 74 form F), where the tables have one. A countersink's depth
 * follows from its diameter and angle: (head diameter − hole diameter) / 2 / tan(angle / 2).
 */
export function holeHead(named: NamedHole, style: string | undefined): { headDiameter: number; headDepth: number } | null {
  if (named.fit === "tap") return null;
  const { counterbore, countersink } = named.row;
  if (style === "counterbore" && counterbore) return { headDiameter: counterbore.diameter, headDepth: counterbore.depth };
  if (style === "countersink" && countersink) {
    const depth = (countersink.diameter - named.diameter) / 2 / Math.tan((countersink.angleDeg * Math.PI) / 360);
    return { headDiameter: countersink.diameter, headDepth: Math.floor(depth * 1e4 + 0.5) / 1e4 };
  }
  return null;
}

interface SizedHole {
  size?: string;
  diameter?: number;
  style?: string;
  headDiameter?: number;
  headDepth?: number;
}

/**
 * A hole with what its `size` says: the diameter, and for a counterbore or a countersink the head the tables give
 * for that thread; a counterbore keeps a `headDepth` deeper than the table's. A hole with no `size` is returned as it is.
 */
export function sizedHole<T extends SizedHole>(hole: T): T {
  if (!hole.size) return hole;
  const named = holeSize(hole.size);
  const out: T = { ...hole, diameter: named.diameter };
  const head = holeHead(named, hole.style);
  if (!head) return out;
  const deeper = hole.style === "counterbore" && typeof hole.headDepth === "number" && hole.headDepth > head.headDepth;
  return { ...out, ...head, ...(deeper ? { headDepth: hole.headDepth } : {}) };
}

/** A tapped hole's thread: what it is called, its tap drill, its major diameter and its pitch, in millimetres. */
export interface TappedThread {
  thread: string;
  /** "metric" (ISO 261 coarse) or "unified" (UNC / UNF). */
  series: "metric" | "unified";
  /** The drill before tapping. @unit mm */
  tapDrill: number;
  /** The thread's major (nominal) diameter. @unit mm */
  major: number;
  /** @unit mm */
  pitch: number;
  /** How the thread is called out on a drawing: "M6x1", "1/4-20 UNC". */
  callout: string;
}

const INCH = 25.4;

/**
 * A Unified thread's major diameter and threads per inch, from its name as ASME B1.1 defines it: a fraction of an inch
 * ("1/4-20": 1/4 in, 20 per inch) or a number size ("#10-24": 0.060 + 0.013 × 10 in, 24 per inch). Null: not a Unified name.
 */
function unifiedThread(name: string): { majorIn: number; tpi: number } | null {
  const m = /^(#\d+|\d+\/\d+|\d+)-(\d+)$/.exec(name);
  if (!m) return null;
  const size = m[1]!;
  const majorIn = size.startsWith("#") ? 0.06 + 0.013 * Number(size.slice(1)) : size.includes("/") ? Number(size.split("/")[0]) / Number(size.split("/")[1]) : Number(size);
  return { majorIn, tpi: Number(m[2]) };
}

/**
 * The thread a tapped hole names ("M6", "1/4-20", "#10-24"), from the shipped tables: the tap drill (ISO 2306 for metric,
 * the 75 % thread table for Unified), and the major diameter and coarse pitch (ISO 261 for metric; a Unified name
 * states both). Refused by name: a thread the tables do not have.
 */
export function tappedThread(name: string): TappedThread {
  const text = name.trim().replace(/\s+(UNC|UNF)$/i, "");
  const key = Object.keys(HOLE_SIZES).find((k) => k.toLowerCase() === text.toLowerCase());
  const row = key ? HOLE_SIZES[key] : undefined;
  const tapped = Object.keys(HOLE_SIZES).filter((k) => HOLE_SIZES[k]!.tap !== undefined);
  if (!row || row.tap === undefined) throw new Error(`"${name}": no tap drill table has the thread ${text || "(none)"} (it has ${tapped.join(", ")})`);
  const unified = unifiedThread(row.thread);
  if (unified) {
    const series = /-(56|40|32|24|20|18|16|13)$/.test(row.thread) && !/^#10-32$/.test(row.thread) ? "UNC" : "UNF";
    return { thread: row.thread, series: "unified", tapDrill: row.tap, major: round4(unified.majorIn * INCH), pitch: round4(INCH / unified.tpi), callout: `${row.thread} ${series}` };
  }
  const metric = FASTENER_TABLES["metric-threads"]?.find((r) => r.thread === row.thread);
  if (!metric) throw new Error(`"${name}": the metric thread table (ISO 261) has no ${row.thread}`);
  const major = Number(metric.d), pitch = Number(metric.pitchCoarse);
  return { thread: row.thread, series: "metric", tapDrill: row.tap, major, pitch, callout: `${row.thread}x${pitch}` };
}

const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

/** Every thread a tapped hole may name: the tables' threads that have a tap drill, in the tables' order. */
export const TAPPED_THREADS: readonly string[] = Object.keys(HOLE_SIZES).filter((k) => HOLE_SIZES[k]!.tap !== undefined);

/** A tapped hole with its thread's tap drill as its diameter; any other hole as it is. */
export function tappedHole<T extends { style?: string; thread?: string; diameter?: number }>(hole: T): T {
  if (hole.style !== "tapped" || !hole.thread) return hole;
  return { ...hole, diameter: tappedThread(hole.thread).tapDrill };
}
