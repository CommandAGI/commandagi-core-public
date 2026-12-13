/**
 * WHAT A SKETCH'S RECORDS MAKE: an equation curve's spline and a text's outlines, made again from their records on every
 * rebuild (types.ts `SketchEquation`, `SketchText`). The file holds the records only (the code writer leaves out every
 * entity whose `from` names a maker); here they become the points and segments the sketch draws, solves around and
 * extrudes. Ids are `<record>.p<i>` and `<record>.s<i>`, stable while the record makes the same shape, so a constraint
 * on a made point keeps it.
 *
 * Made points are held by the solve (they are the record's, not the solver's). A text is placed by two points of the
 * sketch's own (its anchor and along points), which the solve moves: its outlines are made before the solve, from where
 * those points are, and again after it (`remakeTexts`), from where the solve put them.
 */
import type { SketchFixer } from "@commandagi/2d-core/sketch";
import type { Sketch, SketchEquation, SketchText } from "@commandagi/3d-core/sketch/types";
import type { Vec2 } from "../../kernel/geom";
import { equationCurvePoints } from "./equation";

const pointId = (record: string, i: number) => `${record}.p${i}`;
const segmentId = (record: string, i: number) => `${record}.s${i}`;

/** The ids of the records whose made entities this file regenerates: every equation and text. */
function makerIds(s: Sketch): Set<string> {
  return new Set([...(s.equationOrder ?? []), ...(s.textOrder ?? [])]);
}

/** Whether `from` names a record of this file's kinds (or names one that is gone). */
function isMine(s: Sketch, from: string | undefined): boolean {
  if (from == null) return false;
  if (s.equations?.[from] || s.texts?.[from]) return true;
  // A record deleted leaves its entities: they are this file's to drop unless a projection made them.
  return !s.projections?.[from];
}

function putPoint(s: Sketch, id: string, at: Vec2, from: string, construction: boolean | undefined, made: Set<string>): string {
  const p = s.points[id];
  if (p) {
    p.x = at[0];
    p.y = at[1];
  } else {
    s.points[id] = { id, x: at[0], y: at[1], from, fixed: true, ...(construction ? { construction: true } : {}) };
    s.pointOrder.push(id);
  }
  made.add(id);
  return id;
}

function putSegment(s: Sketch, seg: Sketch["segments"][string], made: Set<string>): void {
  if (!s.segments[seg.id]) s.segmentOrder.push(seg.id);
  s.segments[seg.id] = seg;
  made.add(seg.id);
}

function makeEquation(s: Sketch, eq: SketchEquation, made: Set<string>): void {
  const pts = equationCurvePoints(eq);
  const span = Math.max(1, ...pts.map((p) => Math.hypot(p[0] - pts[0]![0], p[1] - pts[0]![1])));
  const last = pts[pts.length - 1]!;
  const closed = Math.hypot(last[0] - pts[0]![0], last[1] - pts[0]![1]) < 1e-6 * span;
  const ids = (closed ? pts.slice(0, -1) : pts).map((p, i) => putPoint(s, pointId(eq.id, i), p, eq.id, eq.construction, made));
  putSegment(s, { id: segmentId(eq.id, 0), type: "spline", points: ids, closed, from: eq.id, ...(eq.construction ? { construction: true } : {}) }, made);
}

/** Where a text's outline point (at a letter height of 1) goes: from its anchor, along the line to its along point. */
export function textFrame(s: Sketch, t: SketchText): ((x: number, y: number) => Vec2) | null {
  const a = s.points[t.anchor];
  const b = s.points[t.along];
  if (!a || !b) return null;
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  if (Math.hypot(ux, uy) < 1e-9) return null;
  // The along point is one letter height from the anchor, so (ux, uy) is the baseline scaled by the height.
  return (x, y) => [a.x + ux * x - uy * y, a.y + uy * x + ux * y];
}

function makeText(s: Sketch, t: SketchText, made: Set<string>): void {
  const at = textFrame(s, t);
  if (!at) throw new Error(`text ${t.id} has no size: its anchor and along points are missing or in one place`);
  let p = 0;
  let k = 0;
  for (const flat of t.contours) {
    const ids: string[] = [];
    for (let i = 0; i + 1 < flat.length; i += 2) ids.push(putPoint(s, pointId(t.id, p++), at(flat[i]!, flat[i + 1]!), t.id, false, made));
    if (ids.length < 3) continue;
    ids.forEach((a, i) => putSegment(s, { id: segmentId(t.id, k++), type: "line", a, b: ids[(i + 1) % ids.length]!, from: t.id }, made));
  }
}

/** Drop what a record of this file's kinds made before and did not make now (or whose record is gone). */
function dropStale(s: Sketch, made: Set<string>): void {
  const goneSeg = s.segmentOrder.filter((id) => isMine(s, s.segments[id]?.from) && !made.has(id));
  for (const id of goneSeg) delete s.segments[id];
  if (goneSeg.length) s.segmentOrder = s.segmentOrder.filter((id) => s.segments[id]);
  const gonePt = s.pointOrder.filter((id) => isMine(s, s.points[id]?.from) && !made.has(id));
  for (const id of gonePt) delete s.points[id];
  if (gonePt.length) s.pointOrder = s.pointOrder.filter((id) => s.points[id]);
}

/** Make every equation curve and text of `s` from its record. Throws naming the first record that cannot be made. */
export function makeSketchRecords(s: Sketch): void {
  const made = new Set<string>();
  const failures: string[] = [];
  for (const id of s.equationOrder ?? []) {
    const eq = s.equations?.[id];
    if (!eq) continue;
    try {
      makeEquation(s, eq, made);
    } catch (err) {
      failures.push(`equation curve ${id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  for (const id of s.textOrder ?? []) {
    const t = s.texts?.[id];
    if (!t) continue;
    try {
      makeText(s, t, made);
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }
  // An entity of a record that failed is kept as it was: the sketch draws it rather than losing it.
  for (const id of [...s.pointOrder, ...s.segmentOrder]) {
    const from = s.points[id]?.from ?? s.segments[id]?.from;
    if (from && failures.some((f) => f.includes(from))) made.add(id);
  }
  dropStale(s, made);
  if (failures.length) throw new Error(failures.join("; "));
}

/** The texts' outlines again, from where the solve put their anchor and along points. */
export function remakeTexts(s: Sketch): void {
  if (!s.textOrder?.length) return;
  const made = new Set<string>();
  for (const id of s.textOrder) {
    const t = s.texts?.[id];
    if (t && textFrame(s, t)) makeText(s, t, made);
  }
}

/** The records as a mount fixer (graphics' `SketchFixer`): made before the solve, and held by it. */
export function sketchRecordFixer<M>(): SketchFixer<M, Sketch> {
  return {
    name: "equation curves and texts",
    declaredIn: (s) => makerIds(s).size > 0 || s.pointOrder.some((id) => isMine(s, s.points[id]?.from)),
    refuses: () => null,
    apply: (s) => makeSketchRecords(s),
    fixedBy: (s) => s.pointOrder.filter((id) => {
      const from = s.points[id]?.from;
      return from != null && (s.equations?.[from] || s.texts?.[from]);
    }),
  };
}
