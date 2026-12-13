/**
 * A FASTENER STACK BEING PUT IN BY HAND (the checks tab's "Insert fastener"): the screws the library has, where a picked
 * hole puts the stack, how thick the clamped parts are along it, and the shortest preferred length that engages.
 * Pure: the picks come in as numbers (a hole's rim circle, the clamped parts' boxes), the stack goes out as the
 * `<fastener>` element's fields. The fastener check, not this module, says whether the stack is right.
 */
import type { FastenerFit, FastenerStack } from "@commandagi/3d-core/check-elements";
import { fastenerSpec } from "@commandagi/3d-core/fasteners";
import { HOLE_SIZES } from "@commandagi/3d-core/standards-data";
import { FASTENER_TABLES } from "@commandagi/3d-core/fastener-tables";

type Vec3 = [number, number, number];

/** The screw standards a stack places, by the table each is drawn from. */
export const SCREW_STANDARDS = [
  { id: "iso-4762", table: "iso-4762" },
  { id: "iso-4017", table: "iso-4014-4017" },
  { id: "iso-4014", table: "iso-4014-4017" },
  { id: "iso-7380-1", table: "iso-7380-1" },
  { id: "iso-10642", table: "iso-10642" },
] as const;
export type ScrewStandard = (typeof SCREW_STANDARDS)[number]["id"];
export const NUT_STANDARDS = ["iso-4032", "iso-4035"] as const;
export const WASHER_STANDARD = "iso-7089";

/** The threads a standard's table has, which the hole tables have too (a stack needs its clearance hole). */
export function threadsOf(standard: ScrewStandard): string[] {
  const table = SCREW_STANDARDS.find((s) => s.id === standard)!.table;
  return (FASTENER_TABLES[table] ?? []).map((r) => String(r.thread)).filter((t) => HOLE_SIZES[t]);
}

/** A library part id: `iso-4762` and `M2.5` → `iso-4762-m2-5`. */
export const partId = (standard: string, thread: string) => `${standard}-${thread.toLowerCase().replace(".", "-")}`;

/** Whether a table has the thread: a washer or a nut of the screw's thread. */
export const hasThread = (table: string, thread: string) => (FASTENER_TABLES[table] ?? []).some((r) => String(r.thread) === thread);

/** ISO 4762's and ISO 4017's preferred nominal lengths. @unit mm */
export const PREFERRED_LENGTHS = [3, 4, 5, 6, 8, 10, 12, 16, 20, 25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 180, 200];

const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;

/**
 * Where a stack's `at` is and the way its shank runs, from a rim circle of the hole it goes in. The shank runs along the
 * circle's axis the way the person looks (`viewDir`: the head is on the side they see), else into the part (toward
 * the centre of its box). Either rim of a through hole may be picked: `at` is where the axis leaves the part's box on
 * the head side, and the rebuild seats the stack from there (on a counterbore's floor, `fastener-solids.ts`).
 */
export function stackFromRim(
  rim: { center: readonly number[]; normal: readonly number[] },
  partBox: { min: readonly number[]; max: readonly number[] },
  viewDir?: readonly number[],
): { at: Vec3; axis: Vec3 } {
  const l = Math.hypot(rim.normal[0]!, rim.normal[1]!, rim.normal[2]!) || 1;
  let axis = rim.normal.map((c) => c / l) as Vec3;
  const mid = [0, 1, 2].map((k) => (partBox.min[k]! + partBox.max[k]!) / 2);
  const toward = viewDir && Math.abs(dot(viewDir, axis)) > 1e-6 ? viewDir : [mid[0]! - rim.center[0]!, mid[1]! - rim.center[1]!, mid[2]! - rim.center[2]!];
  if (dot(toward, axis) < 0) axis = axis.map((c) => -c) as Vec3;
  // The box's nearest extent along the axis: where the head side's face is.
  let near = Infinity;
  for (const x of [partBox.min[0]!, partBox.max[0]!])
    for (const y of [partBox.min[1]!, partBox.max[1]!]) for (const z of [partBox.min[2]!, partBox.max[2]!]) near = Math.min(near, dot([x, y, z], axis));
  const shift = near - dot(rim.center, axis);
  const at = rim.center.map((c, k) => c + axis[k]! * shift);
  const clean = (v: readonly number[]) => v.map((c) => (Math.abs(c) < 1e-9 ? 0 : Number(c.toFixed(4)))) as Vec3;
  return { at: clean(at), axis: clean(axis) };
}

/**
 * Where a stack's `at` is and the way its shank runs, from a point picked on a face (a stack at a free point, where no
 * hole is drawn yet): `at` is the point, and the shank runs into the face, against its outward normal. The fastener
 * check then says what the part lacks there (`missing-hole`, `no-tapped-hole`).
 */
export function stackFromPoint(point: readonly number[], normal: readonly number[]): { at: Vec3; axis: Vec3 } {
  const l = Math.hypot(normal[0]!, normal[1]!, normal[2]!) || 1;
  // A click is not finer than a tenth of a millimetre: the code says the point as a person would type it.
  const round = (v: readonly number[], digits: number) => v.map((c) => (Math.abs(c) < 1e-9 ? 0 : Number(c.toFixed(digits))) || 0) as Vec3;
  return { at: round(point, 1), axis: round(normal.map((c) => -c / l), 4) };
}

/** How far along the axis from `at` the parts' boxes reach: the clamped parts' thickness under the head. @unit mm */
export function depthAlong(at: readonly number[], axis: readonly number[], boxes: readonly { min: readonly number[]; max: readonly number[] }[]): number {
  let far = 0;
  for (const b of boxes)
    for (const x of [b.min[0]!, b.max[0]!])
      for (const y of [b.min[1]!, b.max[1]!])
        for (const z of [b.min[2]!, b.max[2]!]) far = Math.max(far, dot([x - at[0]!, y - at[1]!, z - at[2]!], axis));
  return Number(far.toFixed(4));
}

/** What a stack being drafted holds, before it is an element. */
export interface FastenerDraft {
  id: string;
  standard: ScrewStandard;
  thread: string;
  length?: number;
  at?: Vec3;
  axis?: Vec3;
  clamped: string[];
  receiver?: string;
  washer: boolean;
  /** A nut on the far side instead of a tapped receiver. */
  nut?: (typeof NUT_STANDARDS)[number];
  grip?: number;
  fit: FastenerFit;
}

/** The `<fastener>` a draft writes, or the first thing it still needs. */
export function stackOf(d: FastenerDraft): { stack: FastenerStack } | { needs: "hole" | "receiver" | "length" } {
  if (!d.at || !d.clamped.length) return { needs: "hole" };
  if (!d.nut && !d.receiver) return { needs: "receiver" };
  if (!(d.length && d.length > 0)) return { needs: "length" };
  const stack: FastenerStack = {
    id: d.id,
    part: partId(d.standard, d.thread),
    length: d.length,
    at: d.at,
    ...(d.axis && !(d.axis[0] === 0 && d.axis[1] === 0 && d.axis[2] === -1) ? { axis: d.axis } : {}),
    clamped: d.clamped,
    ...(d.nut ? { nut: partId(d.nut, d.thread), ...(d.grip ? { grip: d.grip } : {}) } : { receiver: d.receiver }),
    ...(d.washer ? { washer: partId(WASHER_STANDARD, d.thread) } : {}),
    ...(d.fit !== "normal" ? { fit: d.fit } : {}),
  };
  return { stack };
}

/**
 * The shortest preferred length that engages: through the clamped parts (`clampDepth`) and at least 1.5 d into a
 * tapped receiver, or through the nut and two pitches beyond it. Undefined when no preferred length is long enough.
 */
export function suggestLength(d: FastenerDraft, clampDepth: number): number | undefined {
  for (const L of PREFERRED_LENGTHS) {
    const probe = stackOf({ ...d, length: L, receiver: d.receiver ?? "receiver" });
    if (!("stack" in probe)) return undefined;
    let spec;
    try {
      spec = fastenerSpec(probe.stack);
    } catch {
      return undefined;
    }
    const enough = spec.nut ? spec.shankEnd >= spec.nut.end + 2 * spec.pitch : spec.shankEnd >= clampDepth + 1.5 * spec.d;
    if (enough) return L;
  }
  return undefined;
}

/** A stack id the document does not use yet: f1, f2, … */
export function nextStackId(used: readonly string[]): string {
  const taken = new Set(used);
  let n = 1;
  while (taken.has(`f${n}`)) n++;
  return `f${n}`;
}
