import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CONSTRAINT_KINDS,
  OPERAND_SEGMENT_TYPES,
  constraintKind,
  segmentPairAccepted,
  type ConstraintOperand,
} from "@commandagi/2d-core/geometry/constraints";
import { emptySketch, type Sketch, type SketchSegment } from "@commandagi/3d-core/sketch/types";
import { CONSTRAINT_DEFS, classifySelection } from "./constraint-defs";

/**
 * S1: THE PALETTE AND THE SUBSTRATE AGREE about what each constraint takes.
 *
 * `constraint-defs.ts` is what the editor OFFERS (which selection enables which button, and in what
 * order the operands are stored); graphics' `CONSTRAINT_KINDS` is what the solve mapping and
 * `sketchProblems` ENFORCE. Two tables for one fact drift unless something holds them together — and
 * the drift is invisible in both directions: a palette that offers what the mapping rejects produces a
 * constraint the solver throws on, and a palette narrower than the declaration hides a capability.
 *
 * The check is behavioural, against the palette's own `operands()` function: for every segment TYPE,
 * does the palette accept a selection of that type exactly when graphics' operand class admits it?
 */

const SEGMENT_TYPES: SketchSegment["type"][] = ["line", "circle", "arc", "spline", "ellipse", "ellipseArc"];

/** A sketch with three points and, for the given type, two segments of it (built over those points). */
function sketchWith(type: SketchSegment["type"]): { sketch: Sketch; segs: string[] } {
  const s = emptySketch();
  for (const [id, x, y] of [
    ["p0", 0, 0],
    ["p1", 10, 0],
    ["p2", 5, 5],
    ["p3", 3, 1],
    ["p4", 7, 2],
  ] as const) {
    s.points[id] = { id, x, y };
    s.pointOrder.push(id);
  }
  const segs = ["s0", "s1"];
  for (const id of segs) {
    const seg: SketchSegment =
      type === "line"
        ? { id, type, a: "p3", b: "p4" }
        : type === "circle"
          ? { id, type, center: "p3", radius: 1 }
          : type === "arc"
            ? { id, type, center: "p3", start: "p4", end: "p2", radius: 1 }
            : type === "spline"
              ? { id, type, points: ["p3", "p4", "p2"] }
              : type === "ellipse"
                ? { id, type, center: "p3", focus: "p4", minorRadius: 1 }
                : { id, type, center: "p3", focus: "p4", minorRadius: 1, start: "p2", end: "p1" };
    s.segments[id] = seg;
    s.segmentOrder.push(id);
  }
  return { sketch: s, segs };
}

test("every palette kind is one of graphics' sixteen, and all sixteen are on the palette", () => {
  const palette = CONSTRAINT_DEFS.map((d) => d.kind).sort();
  const substrate = CONSTRAINT_KINDS.map((k) => k.kind).sort();
  assert.deepEqual(palette, substrate);
});

test("the palette's operands have graphics' arity and graphics' per-position types", () => {
  for (const def of CONSTRAINT_DEFS) {
    const kind = constraintKind(def.kind)!;
    const segmentOperands = kind.operands.filter((o) => o !== "point");
    // Every segment position of one kind takes the same class — which is what lets one segment type
    // stand for "the selection" below. Asserted so a future mixed kind fails here rather than slipping.
    assert.ok(new Set(segmentOperands).size <= 1, `${def.kind} mixes segment classes`);
    const cls = segmentOperands[0] as Exclude<ConstraintOperand, "point"> | undefined;

    for (const type of SEGMENT_TYPES) {
      const { sketch, segs } = sketchWith(type);
      const selection = [...sketch.pointOrder, ...segs];
      const ops = def.operands(classifySelection(sketch, selection));
      // A two-segment kind with a pair list (tangent, equal) is admitted for two segments of this type
      // only if that PAIR is one it is defined between — two lines are not tangent.
      const pairOk = segmentOperands.length < 2 || segmentPairAccepted(kind, type, type);
      const admitted = cls === undefined ? true : OPERAND_SEGMENT_TYPES[cls].includes(type) && pairOk;
      if (cls !== undefined) {
        assert.equal(ops !== null, admitted, `${def.kind} with ${type}s: palette ${ops ? "accepts" : "refuses"}, graphics ${admitted ? "admits" : "refuses"}`);
      }
      if (!ops) continue;
      assert.equal(ops.length, kind.arity, `${def.kind} arity`);
      ops.forEach((id, i) => {
        const want = kind.operands[i];
        const isPoint = !!sketch.points[id];
        assert.equal(isPoint, want === "point", `${def.kind} operand ${i + 1} should be ${want}, got ${id}`);
      });
      // And the dimension unit agrees: the palette's mm/deg/ratio against graphics' length/angle/ratio.
      const unit = def.value === "mm" ? "length" : def.value === "deg" ? "angle" : def.value === "ratio" ? "ratio" : null;
      assert.equal(unit, kind.value, `${def.kind} dimension`);
    }
  }
});

test("for a kind defined between PAIRS, the palette offers exactly the pairs graphics lists", () => {
  const types: SketchSegment["type"][] = ["line", "circle", "arc", "ellipse", "ellipseArc"];
  for (const kind of ["tangent", "equal"] as const) {
    const def = CONSTRAINT_DEFS.find((d) => d.kind === kind)!;
    const k = constraintKind(kind)!;
    for (const a of types)
      for (const b of types) {
        const one = sketchWith(a);
        const two = sketchWith(b);
        const s = one.sketch;
        const second = { ...two.sketch.segments.s1!, id: "t1" } as SketchSegment;
        s.segments.t1 = second;
        s.segmentOrder.push("t1");
        const ops = def.operands(classifySelection(s, ["s0", "t1"]));
        assert.equal(ops !== null, segmentPairAccepted(k, a, b), `${kind} ${a}+${b}`);
      }
  }
});
