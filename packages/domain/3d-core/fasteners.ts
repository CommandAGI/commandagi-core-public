/**
 * A FASTENER STACK, AS SOLIDS AND AS A RECORD (`<fastener>`, `./check-elements.ts` FastenerStack).
 *
 * A stack names its screw, washer and nut by their part ids in the fastener library (`mechanical-fasteners`:
 * `iso-4762-m6`, `iso-7089-m6`, `iso-4032-m6`). The library's parts are drawn from the shipped dimension tables
 * (`global/standards/*.csv`); this module reads the same tables (`FASTENER_TABLES`), so a placed screw has the
 * library part's envelope: head diameter and height, shank at the thread's nominal diameter, threads not modelled.
 *
 * The stack's frame: `at` is where it bears on the first part it clamps, `axis` the way the shank runs. A position
 * along the stack is `t`, its distance from `at` along `axis`: the head is at t < 0, the shank and the clamped parts
 * at t > 0. A washer under the head moves the head up by its thickness.
 *
 * A stack as written names a point on its axis; the rebuild seats it (`seatedStack`, with the distance the kernel
 * finds from what `fastenerBearing` describes), so every reader after the rebuild reads the seated `at`.
 *
 * Pure: no kernel. The rebuild makes the solids this module describes (`app-3d-design` `model/rebuild.ts`).
 */
import { HOLE_SIZES, type HoleSize } from "./standards-data";
import { FASTENER_TABLES } from "./fastener-tables";
import type { FastenerFit, FastenerStack } from "./check-elements";
import type { Vec3 } from "./kernel/geom";

/** The screw families a stack places, by the standard their part id starts with. */
const SCREWS = {
  "iso-4762": { family: "socket head cap screw", head: "round" },
  "iso-4017": { family: "hexagon head screw", head: "hex" },
  "iso-4014": { family: "hexagon head bolt", head: "hex" },
  "iso-7380-1": { family: "button head screw", head: "round" },
  "iso-10642": { family: "countersunk screw", head: "countersunk" },
} as const;
const NUTS = { "iso-4032": "hexagon nut", "iso-4035": "thin hexagon nut" } as const;
const WASHERS = { "iso-7089": "plain washer" } as const;

/** One solid of a stack, in model coordinates: a cylinder, a hexagonal prism or a cone (r1 at `start`). */
export type FastenerSolid =
  | { kind: "cylinder"; start: Vec3; axis: Vec3; radius: number; height: number }
  | { kind: "hex"; start: Vec3; axis: Vec3; across: number; height: number; corner: Vec3 }
  | { kind: "cone"; start: Vec3; axis: Vec3; r1: number; r2: number; height: number };

/** A body the stack places: what it is, its solids, and the bore cut through it (a washer's, a nut's). */
export interface FastenerPiece {
  /** The body id: the stack's id, `<id>.washer`, `<id>.nut`. */
  id: string;
  role: "screw" | "washer" | "nut";
  /** The library part id. */
  part: string;
  /** The standard designation, as a bill of materials says it ("ISO 4762 M6×20"). */
  designation: string;
  solids: FastenerSolid[];
  /** A cylinder cut from the solids: a washer's hole, a nut's bore. */
  bore?: FastenerSolid;
}

/** What a stack is: its thread, its numbers and the pieces it places. */
export interface FastenerSpec {
  stack: FastenerStack;
  family: string;
  /** "M6". */
  thread: string;
  /** The nominal diameter. @unit mm */
  d: number;
  /** The coarse pitch. @unit mm */
  pitch: number;
  /** The tap drill of the thread, when the tables have one. @unit mm */
  tap?: number;
  /** The clearance hole of the declared fit. @unit mm */
  clearance: number;
  /** The clearance holes of every fit, and the thread's row. */
  holes: HoleSize;
  fit: FastenerFit;
  /** The unit axis. */
  axis: Vec3;
  /** The unit direction from the axis to a corner of each hexagon, square to the axis ({@link fastenerCorner}). */
  corner: Vec3;
  /** Where the head bears (the top of the washer, when there is one), as t. @unit mm */
  underHead: number;
  /** The shank runs over [shankStart, shankEnd] in t. @unit mm */
  shankStart: number;
  shankEnd: number;
  /** The head's envelope: its diameter (across corners for a hexagon), its height. @unit mm */
  headDiameter: number;
  headHeight: number;
  /** "round", "hex" or "countersunk". */
  head: string;
  /** The nut's bearing face and its far face, as t, when there is a nut. @unit mm */
  nut?: { start: number; end: number };
  pieces: FastenerPiece[];
}

const norm = (v: readonly number[]): Vec3 => {
  const l = Math.hypot(v[0]!, v[1]!, v[2]!);
  if (!(l > 1e-12)) throw new Error("a fastener's axis is a direction, not [0, 0, 0]");
  return [v[0]! / l, v[1]! / l, v[2]! / l];
};
/**
 * The unit direction from a stack's axis to a corner of its hexagons: `corner` made square to the axis, else the
 * model's X (its Y when the axis is within 26° of X) made square to it. A placed assembly turns it with its placement
 * (`./linked-parts.ts`), so a hexagon head turns with the assembly that holds it.
 */
export function fastenerCorner(axis: readonly number[], corner?: readonly number[]): Vec3 {
  const z = norm(axis);
  const project = (h: readonly number[]): Vec3 | null => {
    const k = h[0]! * z[0] + h[1]! * z[1] + h[2]! * z[2];
    const x: Vec3 = [h[0]! - k * z[0], h[1]! - k * z[1], h[2]! - k * z[2]];
    const l = Math.hypot(...x);
    return l > 1e-6 ? [x[0] / l, x[1] / l, x[2] / l] : null;
  };
  return (corner && project(corner)) ?? project(Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0])!;
}
/** The point at t along the stack's axis. */
export const along = (at: readonly number[], axis: Vec3, t: number): Vec3 => [at[0]! + axis[0] * t, at[1]! + axis[1] * t, at[2]! + axis[2] * t];

/**
 * A library part id read as its standard and its thread: `iso-7380-1-m2.5` → ["iso-7380-1", "M2.5"]. A decimal
 * thread is written as the tables write it (`m2.5`) or as the library's files are named (`m2-5`).
 */
export function libraryPart(id: string): { standard: string; thread: string } {
  const m = /^(iso-[0-9]+(?:-1)?)-m(\d+(?:[.-]\d+)?)$/i.exec(id.trim());
  if (!m) throw new Error(`"${id}" is not a fastener library part id (a standard and a thread: "iso-4762-m6", "iso-7089-m6", "iso-4762-m2.5")`);
  return { standard: m[1]!.toLowerCase(), thread: `M${m[2]!.replace("-", ".")}` };
}
/** A library part's id as the library names its file, however it was written: `iso-4762-m2-5`. */
const partId = (p: { standard: string; thread: string }) => `${p.standard}-m${p.thread.slice(1).replace(".", "-")}`;

function row(table: string, thread: string, what: string): Readonly<Record<string, string | number>> {
  const r = FASTENER_TABLES[table]?.find((x) => String(x.thread) === thread);
  if (!r) throw new Error(`${what}: the table ${table} has no ${thread} (it has ${(FASTENER_TABLES[table] ?? []).map((x) => x.thread).join(", ")})`);
  return r;
}
const num = (r: Readonly<Record<string, string | number>>, k: string): number => {
  const v = Number(r[k]);
  if (!Number.isFinite(v)) throw new Error(`the row ${String(r.thread)} has no ${k}`);
  return v;
};

/** A stack read: refused by name when its parts are not in the library or do not fit one another. */
export function fastenerSpec(stack: FastenerStack): FastenerSpec {
  const where = `<fastener id="${stack.id}">`;
  const screw = libraryPart(stack.part);
  const kind = SCREWS[screw.standard as keyof typeof SCREWS];
  if (!kind) throw new Error(`${where}: ${stack.part} is not a screw of the library (${Object.keys(SCREWS).join(", ")})`);
  const thread = screw.thread;
  const t = row("metric-threads", thread, where);
  const d = num(t, "d"), pitch = num(t, "pitchCoarse");
  const holes = HOLE_SIZES[thread];
  if (!holes) throw new Error(`${where}: the hole tables have no ${thread}`);
  const fit = stack.fit ?? "normal";
  if (!["close", "normal", "loose"].includes(fit)) throw new Error(`${where}: fit is close, normal or loose, not ${JSON.stringify(fit)}`);
  if (!(stack.length > 0)) throw new Error(`${where}: length is a length in millimetres, more than 0`);
  if (!Array.isArray(stack.clamped) || !stack.clamped.length) throw new Error(`${where}: clamped names the parts the screw clamps (one at least)`);
  const axis = norm(stack.axis ?? [0, 0, -1]);
  const corner = fastenerCorner(axis, stack.corner);
  const at = stack.at;

  let head: { diameter: number; height: number; across?: number };
  if (screw.standard === "iso-4762") {
    const r = row("iso-4762", thread, where);
    head = { diameter: num(r, "dkMax"), height: num(r, "kMax") };
  } else if (screw.standard === "iso-7380-1") {
    const r = row("iso-7380-1", thread, where);
    head = { diameter: num(r, "dkMax"), height: num(r, "kMax") };
  } else if (screw.standard === "iso-10642") {
    const r = row("iso-10642", thread, where);
    head = { diameter: num(r, "dkTheoreticalMax"), height: (num(r, "dkTheoreticalMax") - d) / 2 };
  } else {
    const r = row("iso-4014-4017", thread, where);
    head = { diameter: num(r, "eMin"), height: num(r, "kNom"), across: num(r, "sMax") };
  }

  const pieces: FastenerPiece[] = [];
  let underHead = 0;
  if (stack.washer) {
    if (kind.head === "countersunk") throw new Error(`${where}: a countersunk screw takes no washer under its head`);
    const w = libraryPart(stack.washer);
    if (!WASHERS[w.standard as keyof typeof WASHERS]) throw new Error(`${where}: ${stack.washer} is not a washer of the library (${Object.keys(WASHERS).join(", ")})`);
    if (w.thread !== thread) throw new Error(`${where}: the washer ${stack.washer} is for ${w.thread}, the screw is ${thread}`);
    const r = row(w.standard, thread, where);
    const h = num(r, "hNom");
    underHead = -h;
    pieces.push({
      id: `${stack.id}.washer`, role: "washer", part: partId(w), designation: `ISO 7089 ${thread}`,
      solids: [{ kind: "cylinder", start: along(at, axis, -h), axis, radius: num(r, "d2Nom") / 2, height: h }],
      bore: { kind: "cylinder", start: along(at, axis, -h - 0.01), axis, radius: num(r, "d1Nom") / 2, height: h + 0.02 },
    });
  }

  const L = stack.length;
  const solids: FastenerSolid[] = [];
  let shankStart = underHead;
  if (kind.head === "countersunk") {
    // The head's top is flush with `at`; the cone narrows to the shank inside the countersink; the length is overall.
    solids.push({ kind: "cone", start: along(at, axis, 0), axis, r1: head.diameter / 2, r2: d / 2, height: head.height });
    shankStart = head.height;
    if (!(L > head.height)) throw new Error(`${where}: a countersunk ${thread} is longer than its head (${head.height.toFixed(2)} mm)`);
    solids.push({ kind: "cylinder", start: along(at, axis, shankStart), axis, radius: d / 2, height: L - head.height });
  } else {
    const top = underHead - head.height;
    solids.push(head.across ? { kind: "hex", start: along(at, axis, top), axis, across: head.across, height: head.height, corner } : { kind: "cylinder", start: along(at, axis, top), axis, radius: head.diameter / 2, height: head.height });
    solids.push({ kind: "cylinder", start: along(at, axis, underHead), axis, radius: d / 2, height: L });
  }
  const shankEnd = kind.head === "countersunk" ? L : underHead + L;
  const designation = `${screw.standard.toUpperCase().replace("ISO-", "ISO ")} ${thread}×${L}`;
  pieces.unshift({ id: stack.id, role: "screw", part: partId(screw), designation, solids });

  let nut: FastenerSpec["nut"];
  if (stack.nut) {
    const n = libraryPart(stack.nut);
    if (!NUTS[n.standard as keyof typeof NUTS]) throw new Error(`${where}: ${stack.nut} is not a nut of the library (${Object.keys(NUTS).join(", ")})`);
    if (n.thread !== thread) throw new Error(`${where}: the nut ${stack.nut} is for ${n.thread}, the screw is ${thread}`);
    if (!(typeof stack.grip === "number" && stack.grip > 0)) throw new Error(`${where}: a stack with a nut says where the nut bears: grip, the thickness it clamps (mm)`);
    const r = row(n.standard, thread, where);
    const m = num(r, "mMax");
    nut = { start: stack.grip, end: stack.grip + m };
    pieces.push({
      id: `${stack.id}.nut`, role: "nut", part: partId(n), designation: `${n.standard.toUpperCase().replace("ISO-", "ISO ")} ${thread}`,
      solids: [{ kind: "hex", start: along(at, axis, stack.grip), axis, across: num(r, "sMax"), height: m, corner }],
      // The bore is the thread's nominal diameter: the screw and its nut share no volume, and the thread is a record.
      bore: { kind: "cylinder", start: along(at, axis, stack.grip - 0.01), axis, radius: d / 2, height: m + 0.02 },
    });
  }
  if (stack.receiver === undefined && !stack.nut) throw new Error(`${where}: a stack has a receiver (the part it screws into) or a nut`);

  return {
    stack, family: kind.family, thread, d, pitch, ...(holes.tap !== undefined ? { tap: holes.tap } : {}), clearance: holes[fit], holes, fit, axis, corner,
    underHead, shankStart, shankEnd, headDiameter: head.diameter, headHeight: head.height, head: kind.head, ...(nut ? { nut } : {}), pieces,
  };
}

/**
 * What of a stack bears on the first part it clamps, at t = 0: a flat ring (a washer's underside, a head's) of this
 * radius, or a countersunk head's cone from its top. The rebuild moves it along the axis until it meets that part.
 */
export type FastenerBearing =
  | { kind: "flat"; piece: "washer" | "head"; radius: number }
  | { kind: "cone"; piece: "head"; r1: number; r2: number; height: number };

export function fastenerBearing(spec: FastenerSpec): FastenerBearing {
  if (spec.head === "countersunk") return { kind: "cone", piece: "head", r1: spec.headDiameter / 2, r2: spec.d / 2, height: spec.headHeight };
  const washer = spec.pieces.find((p) => p.role === "washer")?.solids[0];
  if (washer?.kind === "cylinder") return { kind: "flat", piece: "washer", radius: washer.radius };
  // A hexagon bears on the circle its flats touch, not its corners.
  const head = spec.pieces[0]!.solids[0]!;
  return { kind: "flat", piece: "head", radius: (head.kind === "hex" ? head.across : spec.headDiameter) / 2 };
}

/** The stack moved `t` along its axis: where the rebuild seats it. */
export const seatedStack = (spec: FastenerSpec, t: number): FastenerStack => (t === 0 ? spec.stack : { ...spec.stack, at: along(spec.stack.at, spec.axis, t) });

/** The stacks of a document, each read or refused: a refusal is a message the rebuild records on the stack. */
export function fastenerSpecs(stacks: readonly FastenerStack[] | undefined): { specs: FastenerSpec[]; refused: { id: string; message: string }[] } {
  const specs: FastenerSpec[] = [], refused: { id: string; message: string }[] = [];
  const seen = new Set<string>();
  for (const s of stacks ?? []) {
    try {
      if (seen.has(s.id)) throw new Error(`two <fastener> elements are called ${s.id}`);
      seen.add(s.id);
      specs.push(fastenerSpec(s));
    } catch (e) {
      refused.push({ id: s.id, message: e instanceof Error ? e.message : String(e) });
    }
  }
  return { specs, refused };
}
