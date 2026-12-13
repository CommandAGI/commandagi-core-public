// Sim eval success predicates — a pure evaluator that turns an eval case's `config.success` string into a
// pass/score against a sim `describe()` world snapshot (the ground truth sim exposes: robot EE-site
// world poses + named object world poses). This is what makes the robot-arm evals actually gradeable:
// the harness polls describe() during an attempt and records the predicate result as the acceptance metric.
//
// Predicates (extend as new tasks land):
//   ee_within:<dist>[m|mm]   the robot end-effector site is within <dist> of the `target` object
//   cube_on_pad              the `cube` rests within the `pad` footprint, above it
//   peg_seated               the `peg` is inserted into the `hole` (aligned in XY, sunk below the rim)
//
// Units are MILLIMETRES (sim describe world). All positions are mm.

export interface SimSiteView {
  name: string;
  world: number[]; // [x,y,z] mm
}
export interface SimObjectView {
  name: string;
  world: number[]; // [x,y,z] mm
  fixed?: boolean;
}
export interface SimRobotView {
  id: string;
  sites: SimSiteView[];
}
/** The subset of a sim `describe()` world the predicate evaluator reads. */
export interface DescribeWorld {
  robots: SimRobotView[];
  objects: SimObjectView[];
}

const dist = (a: number[], b: number[]): number =>
  Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0), (a[2] ?? 0) - (b[2] ?? 0));
const distXY = (a: number[], b: number[]): number =>
  Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0));

function eeSite(world: DescribeWorld): number[] | null {
  for (const r of world.robots ?? []) {
    const s =
      r.sites?.find((x) => x.name === "ee") ??
      r.sites?.find((x) => x.name === "tip_world") ??
      r.sites?.[0];
    if (s?.world) return s.world;
  }
  return null;
}
const obj = (world: DescribeWorld, name: string): number[] | null =>
  world.objects?.find((o) => o.name === name)?.world ?? null;

/** Parse a distance token like `0.02m` / `20mm` / `20` (default mm) into millimetres. */
function parseDistMm(tok: string): number {
  const m = tok.trim().match(/^([0-9.]+)\s*(mm|m|cm)?$/i);
  if (!m) return NaN;
  const n = Number(m[1]);
  const unit = (m[2] ?? "mm").toLowerCase();
  return unit === "m" ? n * 1000 : unit === "cm" ? n * 10 : n;
}

/** Evaluate a success predicate against a describe() world → { pass, score∈[0,1] }. Unknown predicate or
 *  missing objects ⇒ not passed (honest floor). `score` is a graded proximity signal for reward shaping. */
export function evaluateSuccess(
  predicate: string,
  world: DescribeWorld,
): { pass: boolean; score: number } {
  const fail = { pass: false, score: 0 };
  if (!predicate || !world) return fail;

  if (predicate.startsWith("ee_within")) {
    const thr = parseDistMm(predicate.split(":")[1] ?? "20mm");
    const ee = eeSite(world);
    const target = obj(world, "target");
    if (!ee || !target || !isFinite(thr)) return fail;
    const d = dist(ee, target);
    return { pass: d <= thr, score: Math.max(0, 1 - d / (thr * 6)) };
  }

  if (predicate === "cube_on_pad") {
    const cube = obj(world, "cube");
    const pad = obj(world, "pad");
    if (!cube || !pad) return fail;
    const xy = distXY(cube, pad);
    const above = (cube[2] ?? 0) >= (pad[2] ?? 0) - 20 && (cube[2] ?? 0) <= (pad[2] ?? 0) + 200;
    const pass = xy <= 90 && above;
    return { pass, score: pass ? 1 : Math.max(0, 1 - xy / 300) };
  }

  if (predicate === "peg_seated") {
    const peg = obj(world, "peg");
    const hole = obj(world, "hole");
    if (!peg || !hole) return fail;
    const xy = distXY(peg, hole);
    const seated = (peg[2] ?? 0) <= (hole[2] ?? 0) + 40; // sunk to/below the hole rim
    const pass = xy <= 40 && seated;
    return { pass, score: pass ? 1 : Math.max(0, 1 - xy / 200) };
  }

  return fail;
}
