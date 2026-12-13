import { test } from "node:test";
import assert from "node:assert/strict";
import { CONSTRAINT_KINDS } from "../geometry/constraints.js";
import { emptySketch, type Sketch } from "./model.js";
import { sketchFreedom, solveSketch, type ConstraintBackend } from "./solve.js";

/**
 * THE MAPPING, driven through a RECORDING backend. It checks what `solveSketch` SENDS, which is the
 * part that lives in graphics; whether PlaneGCS then satisfies it is app-3d-design's real-solver suite
 * (`pcb-constraints.test.ts`, `pins.test.ts`, `sketchInGraphics.test.ts`), which loads the WASM.
 *
 * The expected primitive for each kind is written from the kind's DEFINITION (which backend method a
 * `pointOnLine` is), not read off a first run.
 */

interface Call {
  method: string;
  args: unknown[];
}

/** A backend that records every call, hands out sequential handles, and "solves" by moving nothing
 *  except the points and radii named in `moves`. */
function recorder(moves: { points?: Record<number, { x: number; y: number }>; radius?: Record<number, number> } = {}) {
  const calls: Call[] = [];
  let next = 1;
  const seeds = new Map<number, { x: number; y: number }>();
  const radii = new Map<number, number>();
  const rec =
    (method: string, ret?: (args: unknown[]) => unknown) =>
    (...args: unknown[]) => {
      calls.push({ method, args });
      return ret ? ret(args) : next++;
    };
  const backend: ConstraintBackend = {
    createGroup: rec("createGroup", () => 0) as never,
    freeGroup: rec("freeGroup", () => undefined) as never,
    addPoint2d: ((g: number, x: number, y: number, fixed?: boolean) => {
      calls.push({ method: "addPoint2d", args: [g, x, y, fixed] });
      const h = next++;
      seeds.set(h, { x, y });
      return h;
    }) as never,
    getPoint2d: ((h: number) => moves.points?.[h] ?? seeds.get(h)!) as never,
    addLine2d: rec("addLine2d") as never,
    addCircle2d: ((g: number, c: number, r: number) => {
      calls.push({ method: "addCircle2d", args: [g, c, r] });
      const h = next++;
      radii.set(h, r);
      return h;
    }) as never,
    addArc2d: rec("addArc2d") as never,
    addEllipse2d: rec("addEllipse2d") as never,
    addArcOfEllipse2d: rec("addArcOfEllipse2d") as never,
    addCoincident: rec("addCoincident") as never,
    addHorizontal: rec("addHorizontal") as never,
    addVertical: rec("addVertical") as never,
    addParallel: rec("addParallel") as never,
    addPerpendicular: rec("addPerpendicular") as never,
    addTangent: rec("addTangent") as never,
    addEqual: rec("addEqual") as never,
    addPointOnLine: rec("addPointOnLine") as never,
    addMidpoint: rec("addMidpoint") as never,
    addPointOnCircle: rec("addPointOnCircle") as never,
    addSymmetric: rec("addSymmetric") as never,
    addDistance: rec("addDistance") as never,
    addHorizontalDistance: rec("addHorizontalDistance") as never,
    addVerticalDistance: rec("addVerticalDistance") as never,
    addAngle: rec("addAngle") as never,
    addRadius: rec("addRadius") as never,
    addMinorRadius: rec("addMinorRadius") as never,
    addPointLineDistance: rec("addPointLineDistance") as never,
    addArcLength: rec("addArcLength") as never,
    addLineAngle: rec("addLineAngle") as never,
    getRadius: ((h: number) => moves.radius?.[h] ?? radii.get(h) ?? NaN) as never,
    getMinorRadius: (() => NaN) as never,
    solve: rec("solve", () => ({ status: "under", dof: 3, conflicting: [], redundant: [] })) as never,
  };
  return { backend, calls };
}

function sketch(): Sketch {
  const s = emptySketch();
  for (const [id, x, y] of [
    ["a", 0, 0],
    ["b", 10, 0],
    ["c", 5, 5],
    ["d", 0, 10],
  ] as const) {
    s.points[id] = { id, x, y };
    s.pointOrder.push(id);
  }
  s.segments.l1 = { id: "l1", type: "line", a: "a", b: "b" };
  s.segments.l2 = { id: "l2", type: "line", a: "a", b: "d" };
  s.segments.k = { id: "k", type: "circle", center: "c", radius: 2 };
  s.segmentOrder.push("l1", "l2", "k");
  return s;
}

/** Which backend method each kind maps to — the definition of the mapping, stated once. */
const PRIMITIVE: Record<string, string> = {
  coincident: "addCoincident",
  horizontal: "addHorizontal",
  vertical: "addVertical",
  parallel: "addParallel",
  perpendicular: "addPerpendicular",
  tangent: "addTangent",
  equal: "addEqual",
  pointOnLine: "addPointOnLine",
  midpoint: "addMidpoint",
  pointOnCircle: "addPointOnCircle",
  symmetric: "addSymmetric",
  distance: "addDistance",
  horizontalDistance: "addHorizontalDistance",
  verticalDistance: "addVerticalDistance",
  angle: "addAngle",
  radius: "addRadius",
  pointLineDistance: "addPointLineDistance",
  arcLength: "addArcLength",
  ordinateX: "addHorizontalDistance",
  ordinateY: "addVerticalDistance",
  axisAngle: "addLineAngle",
};

/** The kinds made of other primitives (a composition, not one call each): tested by the case after the loop. */
const COMPOSED = new Set(["concentric", "collinear", "diameter", "conicRho", "chamferDistance"]);

test("every primitive kind reaches its primitive, with its operands in declared order", () => {
  const operandFor = { point: ["a", "b", "c"], line: ["l1", "l2"], circleLike: ["k"], curve: ["l1", "k"], arc: ["ar"], conic: ["cn"] } as const;
  assert.equal(Object.keys(PRIMITIVE).length + COMPOSED.size, CONSTRAINT_KINDS.length);
  for (const def of CONSTRAINT_KINDS.filter((d) => !COMPOSED.has(d.kind))) {
    const s = sketch();
    if (def.operands.includes("arc")) {
      s.segments.ar = { id: "ar", type: "arc", center: "c", start: "b", end: "d", radius: 5 };
      s.segmentOrder.push("ar");
    }
    const used = { point: 0, line: 0, circleLike: 0, curve: 0, arc: 0, conic: 0 };
    const entities = def.operands.map((o) => operandFor[o][used[o]++]!);
    s.constraints.c = { id: "c", kind: def.kind, entities, ...(def.value ? { value: 1.5 } : {}) };
    s.constraintOrder.push("c");
    const { backend, calls } = recorder();
    const r = solveSketch(s, backend);
    assert.deepEqual(r.unresolved, [], def.kind);
    const sent = calls.filter((c) => c.method === PRIMITIVE[def.kind]);
    assert.equal(sent.length, 1, `${def.kind} sent ${sent.length} ${PRIMITIVE[def.kind]}`);
    // Operand arity + (for dimensional kinds) the value, after the group handle.
    assert.equal(sent[0]!.args.length, 1 + def.arity + (def.value ? 1 : 0), def.kind);
    if (def.value) assert.equal(sent[0]!.args.at(-1), 1.5, `${def.kind} carries its value`);
  }
});

test("the composed kinds: concentric joins the centres, collinear is parallel plus a point on the line, diameter is twice the radius", () => {
  const s = sketch();
  s.points.e = { id: "e", x: 6, y: 5 };
  s.pointOrder.push("e");
  s.segments.k2 = { id: "k2", type: "circle", center: "e", radius: 1 };
  s.segmentOrder.push("k2");
  s.constraints.cc = { id: "cc", kind: "concentric", entities: ["k", "k2"] };
  s.constraints.cl = { id: "cl", kind: "collinear", entities: ["l1", "l2"] };
  s.constraints.dd = { id: "dd", kind: "diameter", entities: ["k"], value: 8 };
  s.constraintOrder.push("cc", "cl", "dd");
  const { backend, calls } = recorder();
  const r = solveSketch(s, backend);
  assert.deepEqual(r.unresolved, []);
  const handle = (id: string) => 1 + s.pointOrder.indexOf(id);
  assert.deepEqual(calls.find((c) => c.method === "addCoincident")!.args.slice(1), [handle("c"), handle("e")]);
  assert.equal(calls.filter((c) => c.method === "addParallel").length, 1);
  assert.deepEqual(calls.find((c) => c.method === "addPointOnLine")!.args[1], handle("a"));
  assert.equal(calls.find((c) => c.method === "addRadius")!.args.at(-1), 4);
});

test("a point is fixed when it says so OR when the caller's fixed set names it — and only then", () => {
  const s = sketch();
  s.points.b!.fixed = true;
  const { backend, calls } = recorder();
  solveSketch(s, backend, { fixed: new Set(["d"]) });
  const fixedFlags = calls.filter((c) => c.method === "addPoint2d").map((c) => c.args[3]);
  assert.deepEqual(fixedFlags, [false, true, false, true]);
});

test("a reference dimension is measured, never solved: nothing is sent and it is listed as driven", () => {
  const s = sketch();
  s.constraints.r = { id: "r", kind: "distance", entities: ["a", "b"], value: 99, reference: true };
  s.constraintOrder.push("r");
  const { backend, calls } = recorder();
  const res = solveSketch(s, backend);
  assert.equal(calls.filter((c) => c.method === "addDistance").length, 0);
  assert.deepEqual(res.driven, ["r"]);
  assert.deepEqual(res.unresolved, []);
});

test("what used to be skipped silently is still skipped — and now named", () => {
  const s = sketch();
  s.pointOrder.push("ghost");
  s.segments.bad = { id: "bad", type: "line", a: "a", b: "nowhere" };
  s.segmentOrder.push("bad");
  s.constraints.c1 = { id: "c1", kind: "horizontal", entities: ["missingLine"] };
  s.constraints.c2 = { id: "c2", kind: "radius", entities: ["k"] };
  s.constraintOrder.push("c1", "c2");
  const { backend, calls } = recorder();
  const res = solveSketch(s, backend);
  assert.equal(calls.filter((c) => c.method === "addHorizontal" || c.method === "addRadius").length, 0);
  assert.equal(calls.filter((c) => c.method === "addLine2d").length, 2, "only the two resolvable lines");
  assert.deepEqual(
    res.unresolved.map((u) => [u.entity, u.id]),
    [
      ["point", "ghost"],
      ["segment", "bad"],
      ["constraint", "c1"],
      ["constraint", "c2"],
    ],
  );
  assert.match(res.unresolved[3]!.reason, /no value/);
});

test("splines are not constrained and say so; their points still reach the solver", () => {
  const s = sketch();
  s.segments.sp = { id: "sp", type: "spline", points: ["a", "c", "b"] };
  s.segmentOrder.push("sp");
  const { backend, calls } = recorder();
  const res = solveSketch(s, backend);
  assert.deepEqual(res.unconstrainedSplines, ["sp"]);
  assert.equal(calls.filter((c) => c.method === "addPoint2d").length, 4);
});

test("the solve is written back: points, radii, status, dof — and changed says whether anything moved", () => {
  const s = sketch();
  // Handles are sequential: points a,b,c,d = 1..4, lines 5,6, circle 7.
  const { backend } = recorder({ points: { 2: { x: 12, y: 0 } }, radius: { 7: 3 } });
  const res = solveSketch(s, backend);
  assert.equal(s.points.b!.x, 12);
  assert.equal((s.segments.k as { radius: number }).radius, 3);
  assert.equal(s.solveStatus, "under");
  assert.equal(s.dof, 3);
  assert.equal(res.changed, true);

  const still = sketch();
  assert.equal(solveSketch(still, recorder().backend).changed, false);
});

test("the group is freed even when the backend throws, and the throw is not swallowed", () => {
  const s = sketch();
  s.constraints.t = { id: "t", kind: "tangent", entities: ["l1", "l2"] };
  s.constraintOrder.push("t");
  const { backend, calls } = recorder();
  backend.addTangent = () => {
    throw new Error("Tangent is not defined between line and line");
  };
  assert.throws(() => solveSketch(s, backend), /not defined between line and line/);
  assert.equal(calls.at(-1)!.method, "freeGroup");
});

test("the diagnosis names constraints by SKETCH id, and only the ones that came from the sketch", () => {
  const s = sketch();
  s.constraints.h = { id: "h", kind: "horizontal", entities: ["l1"] };
  s.constraints.v = { id: "v", kind: "vertical", entities: ["l1"] };
  s.constraints.r = { id: "r", kind: "radius", entities: ["k"], value: 2 };
  s.constraintOrder.push("h", "v", "r");
  const { backend } = recorder();
  // The backend reports the handles it returned for h and v as conflicting, r's as redundant, plus a
  // handle nobody was given (a backend's own internal constraint), which must not surface as an id.
  backend.solve = () => ({ status: "inconsistent", dof: -1, conflicting: [hH, hV, 9999], redundant: [hR] });
  let hH = -1;
  let hV = -1;
  let hR = -1;
  const add = backend.addHorizontal;
  backend.addHorizontal = (...a) => (hH = add(...a));
  const addV = backend.addVertical;
  backend.addVertical = (...a) => (hV = addV(...a));
  const addR = backend.addRadius;
  backend.addRadius = (...a) => (hR = addR(...a));
  const res = solveSketch(s, backend);
  assert.deepEqual(res.conflicting, ["h", "v"]);
  assert.deepEqual(res.redundant, ["r"]);
});

/**
 * `sketchFreedom` against a backend whose DOF is a known function of what is held: every point
 * carries 2 free parameters and the circle's radius 1, unless held (fixed / addRadius). The rule under
 * test is the subtraction and WHAT a hold of each entity kind consists of — whether PlaneGCS computes
 * `dof` correctly is app-3d-design's real-solver suite (`sketchDiagnostics.test.ts`).
 */
function dofBackend() {
  const { backend, calls } = recorder();
  const fixedPoints = new Set<number>();
  let radiusHeld = 0;
  const addPoint = backend.addPoint2d;
  backend.createGroup = () => {
    fixedPoints.clear();
    radiusHeld = 0;
    return 0;
  };
  backend.addPoint2d = (g, x, y, fixed) => {
    const h = addPoint(g, x, y, fixed);
    if (fixed) fixedPoints.add(h);
    return h;
  };
  backend.addRadius = () => {
    radiusHeld++;
    return 0;
  };
  backend.solve = () => {
    const dof = 4 * 2 - fixedPoints.size * 2 + 1 - radiusHeld;
    return { status: dof > 0 ? "under" : "ok", dof, conflicting: [], redundant: [] };
  };
  return { backend, calls };
}

test("an entity's free DOF is dof minus dof-with-it-held: points hold x,y; a circle holds its centre and radius", () => {
  const s = sketch();
  const { backend } = dofBackend();
  const f = sketchFreedom(s, backend);
  assert.equal(f.dof, 9);
  assert.equal(f.free.get("a"), 2);
  assert.equal(f.free.get("l1"), 4, "a line holds both endpoints");
  assert.equal(f.free.get("k"), 3, "a circle holds its centre (2) and its radius (1)");
  assert.equal(s.points.a!.x, 0, "freedom does not move the sketch");
  const pinned = sketchFreedom(s, backend, { fixed: new Set(["a"]), entities: ["a", "l1"] });
  assert.equal(pinned.free.get("a"), 0, "a point already fixed has nothing left to hold");
  assert.equal(pinned.free.get("l1"), 2);
  assert.deepEqual([...pinned.free.keys()], ["a", "l1"], "only the entities asked for");
});

test("an inconsistent sketch has no per-entity freedom to report — its conflicts are the answer", () => {
  const s = sketch();
  const { backend } = recorder();
  backend.solve = () => ({ status: "inconsistent", dof: -1, conflicting: [], redundant: [] });
  const f = sketchFreedom(s, backend);
  assert.equal(f.status, "inconsistent");
  assert.equal(f.free.size, 0);
});

test("a conic's rho is written as its middle weight and sends nothing to the solver", () => {
  const s = sketch();
  s.segments.cn = { id: "cn", type: "spline", points: ["a", "c", "b"], nurbs: { degree: 2, weights: [1, 1, 1], knots: [0, 1], mults: [3, 3] } };
  s.segmentOrder.push("cn");
  s.constraints.r = { id: "r", kind: "conicRho", entities: ["cn"], value: 0.25 };
  s.constraintOrder.push("r");
  const { backend } = recorder();
  const r = solveSketch(s, backend);
  assert.deepEqual(r.unresolved, []);
  const w = (s.segments.cn as { nurbs: { weights: number[] } }).nurbs.weights[1]!;
  assert.ok(Math.abs(w - 1 / 3) < 1e-12, `weight ${w}`);
});
