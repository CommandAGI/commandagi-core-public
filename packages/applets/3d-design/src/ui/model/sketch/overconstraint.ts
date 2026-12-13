/**
 * WOULD THIS CONSTRAINT OVER-CONSTRAIN THE SKETCH? Asked before a constraint is added, so a sketch is never left in a
 * state the solver cannot satisfy: a geometric constraint that conflicts is refused (naming what it conflicts with), a
 * dimension that would is added driven (measured, in parentheses), as every CAD sketcher does.
 *
 * The test is a trial solve of a copy, with the constraint and without it. The constraint over-constrains when the
 * copy with it has a conflicting or redundant constraint the copy without it does not have (the new one, or one of
 * the old ones the diagnosis names in its place). What it conflicts with is those constraints, the new one left out.
 * A sketch that was already in conflict does not make every new constraint a culprit: only what the new one adds counts.
 *
 * Points placed by the model (a pin, a projection's output) are held, as the rebuild holds them.
 */
import type { ConstraintBackend } from "@commandagi/2d-core/sketch";
import { solveSketch } from "@commandagi/2d-core/sketch";
import type { ConstraintKind, Sketch } from "@commandagi/3d-core/sketch/types";

const TRIAL = "__trial__";

const OPPOSITE: Partial<Record<ConstraintKind, ConstraintKind>> = {
  horizontal: "vertical",
  vertical: "horizontal",
  parallel: "perpendicular",
  perpendicular: "parallel",
};

export interface OverConstraint {
  /** The sketch's own constraints the new one conflicts with or repeats. */
  with: string[];
  /** Whether no position satisfies them all (else the new one only repeats what is held). */
  conflicting: boolean;
}

function held(sketch: Sketch): Set<string> {
  const out = new Set<string>();
  for (const id of sketch.pointOrder) {
    const p = sketch.points[id] as { pin?: unknown; from?: string } | undefined;
    if (p?.pin || p?.from !== undefined) out.add(id);
  }
  return out;
}

function diagnose(sketch: Sketch, gcs: ConstraintBackend): { bad: Set<string>; conflicting: Set<string>; solved: Sketch } {
  const copy = structuredClone(sketch);
  const r = solveSketch(copy, gcs, { fixed: held(sketch) });
  return { bad: new Set([...r.conflicting, ...r.redundant]), conflicting: new Set(r.conflicting), solved: copy };
}

/** A curve's size: a line's length, a circle's or an arc's radius. */
function sizeOf(s: Sketch, id: string): number | null {
  const g = s.segments[id];
  if (g?.type === "line") {
    const a = s.points[g.a];
    const b = s.points[g.b];
    return a && b ? Math.hypot(b.x - a.x, b.y - a.y) : null;
  }
  return g?.type === "circle" || g?.type === "arc" ? g.radius : null;
}

/**
 * The curves a solve shrank to nothing: a line of no length, a circle of no radius. A solver satisfies vertical on a
 * horizontal line that way; no person means it, so such a solve is a conflict as much as one with no solution.
 */
function collapsed(before: Sketch, after: Sketch): string[] {
  const span = Math.max(1, ...before.pointOrder.map((id) => Math.hypot(before.points[id]!.x, before.points[id]!.y)));
  return before.segmentOrder.filter((id) => {
    const was = sizeOf(before, id);
    const now = sizeOf(after, id);
    return was !== null && now !== null && was > 1e-6 * span && now < 1e-6 * span;
  });
}

/** Null when the sketch takes the constraint; else what it would conflict with. */
export function overConstraint(
  sketch: Sketch,
  c: { kind: ConstraintKind; entities: readonly string[]; value?: number },
  gcs: ConstraintBackend,
): OverConstraint | null {
  const before = diagnose(sketch, gcs);
  const trial = structuredClone(sketch);
  trial.constraints[TRIAL] = { id: TRIAL, kind: c.kind, entities: [...c.entities], ...(c.value !== undefined ? { value: c.value } : {}) };
  trial.constraintOrder.push(TRIAL);
  const after = diagnose(trial, gcs);
  const shrunk = collapsed(sketch, after.solved);
  if (shrunk.length) after.conflicting.add(TRIAL), after.bad.add(TRIAL);
  const added = [...after.bad].filter((id) => !before.bad.has(id));
  if (!added.length) return null;
  // What it fights: of the constraints on the same entities, those whose removal lets the sketch take it. The solver's
  // own diagnosis names A conflicting set, not the one a person reads (vertical on a horizontal line may come back as
  // "vertical and the width"), so the culprits are found by taking each neighbour away in turn.
  const neighbours = sketch.constraintOrder.filter((id) => sketch.constraints[id]?.entities.some((e) => c.entities.includes(e) || touches(sketch, e, c.entities)));
  const culprits = neighbours.filter((id) => {
    const without = structuredClone(trial);
    delete without.constraints[id];
    without.constraintOrder = without.constraintOrder.filter((x) => x !== id);
    const d = diagnose(without, gcs);
    return ![...d.bad].some((x) => !before.bad.has(x)) && collapsed(sketch, d.solved).length === 0;
  });
  // A removal that leaves the solver unable to converge (it starts from where the geometry is) does not clear its
  // constraint, so the opposites a person reads as the conflict are named too: horizontal against vertical on one line,
  // parallel against perpendicular on one pair.
  const opposite = OPPOSITE[c.kind];
  const opposed = opposite
    ? sketch.constraintOrder.filter((id) => {
        const o = sketch.constraints[id];
        return o?.kind === opposite && o.entities.length === c.entities.length && o.entities.every((e) => c.entities.includes(e));
      })
    : [];
  const diagnosed = [...after.bad].filter((id) => id !== TRIAL && !before.bad.has(id));
  const named = [...new Set([...opposed, ...culprits, ...diagnosed])];
  return { with: named.length ? named : neighbours, conflicting: [...after.conflicting].some((id) => !before.conflicting.has(id)) };
}

/** Whether entity `e` is one of `ids`' points (a segment's end, centre) or a segment through one of them. */
function touches(sketch: Sketch, e: string, ids: readonly string[]): boolean {
  const pointsOf = (id: string): string[] => {
    if (sketch.points[id]) return [id];
    const s = sketch.segments[id] as Record<string, unknown> | undefined;
    if (!s) return [];
    return ["a", "b", "center", "start", "end", "focus"].flatMap((k) => (typeof s[k] === "string" ? [s[k] as string] : []));
  };
  const mine = new Set(ids.flatMap(pointsOf));
  return pointsOf(e).some((p) => mine.has(p));
}
