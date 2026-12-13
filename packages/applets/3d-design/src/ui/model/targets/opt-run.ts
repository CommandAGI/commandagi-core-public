/**
 * Driver for the parametric op-graph optimizer: measures objectives against the rebuilt kernel model and
 * tunes the declared parameters to satisfy them. Lives in the web layer because it needs the OCC kernel
 * + the feature rebuild; the pure math (spec types, residual/cost, Hooke–Jeeves, expr eval) is in
 * `@commandagi/app-3d-design/model/targets/opt-graph`.
 */

import type { ThreeDDocument, Feature } from "@commandagi/3d-core/types";
import type { Kernel } from "../../kernel";
import { NativeCleanupError } from "../../kernel/occ/lifetime";
import { rebuild } from "../rebuild";
import { bodyMass, type EngineeringMaterial } from "@commandagi/3d-core/engineering";
import {
  minimizePatternSearchSteps,
  costOf,
  residual,
  isSatisfied,
  evalExpr,
  type OptSpec,
  type OptObjective,
  type OptParam,
  type OptResult,
} from "@commandagi/3d-core/targets/opt-graph";

/**
 * The measurement variables an objective can read. A total that misses a body the kernel could not measure is
 * null (unknown), never the sum of the others: a design that fails to measure must not look lighter or smaller.
 */
export interface Measurements {
  volume: number | null; // mm³
  mass: number | null; // g: each body's weighed mass or volume × its grade's density (the caller's tables, the shipped one after them)
  bboxX: number | null;
  bboxY: number | null;
  bboxZ: number | null;
  surfaceArea: number | null; // mm²
  /** What could not be measured, e.g. "volume of base". */
  unmeasured: string[];
}

/** A failed or unknown evaluation costs this much: worse than any design that measures. */
const FAILED = 1e9;

// ---- feature field access (dot path + array index) --------------------------
// The field getters/setters live in ../fieldPath (shared with rebuild's parameter pass); re-exported here
// so the optimizer's existing importers keep the same surface.
export { getFieldPath, setFieldPath } from "../fieldPath";
import { getFieldPath, setFieldPath } from "../fieldPath";

/** Read the current value of a tunable parameter from the document. */
export function readParam(doc: ThreeDDocument, p: OptParam): number {
  const f = doc.features[p.featureId];
  if (!f) return 0;
  return getFieldPath(f, p.field) ?? 0;
}

/** Return a new document with the given parameter values written into their feature fields. */
export function writeParams(
  doc: ThreeDDocument,
  params: OptParam[],
  values: number[],
): ThreeDDocument {
  const features = { ...doc.features };
  params.forEach((p, i) => {
    const f = features[p.featureId];
    if (f) features[p.featureId] = setFieldPath(f, p.field, values[i]!) as Feature;
  });
  return { ...doc, features };
}

// ---- measurement ------------------------------------------------------------

/** Rebuild the document and measure the aggregate geometry properties objectives can reference. */
export function measure(
  doc: ThreeDDocument,
  kernel: Kernel,
  signal?: AbortSignal,
  materials: readonly EngineeringMaterial[] = [],
): Measurements {
  signal?.throwIfAborted();
  if (!kernel.occ.withTemporaryShapes)
    throw new Error("Optimization requires a native lifetime scope");
  return kernel.occ.withTemporaryShapes(() => measureTemporary(doc, kernel, signal, materials));
}

function measureTemporary(
  doc: ThreeDDocument,
  kernel: Kernel,
  signal?: AbortSignal,
  materials: readonly EngineeringMaterial[] = [],
): Measurements {
  const result = rebuild(doc, kernel);
  signal?.throwIfAborted();
  const occ = result.occ;
  const unmeasured: string[] = [];
  /** The kernel's number, or null (and a note of what) when it throws or answers a non-finite value. */
  const read = <T>(what: string, body: string, f: () => T, finite: (x: T) => boolean): T | null => {
    try {
      const x = f();
      if (finite(x)) return x;
    } catch {
      /* recorded below */
    }
    unmeasured.push(`${what} of ${body}`);
    return null;
  };
  let volume: number | null = 0;
  let mass: number | null = 0;
  let surfaceArea: number | null = 0;
  let bounded = true;
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (const b of result.bodies) {
    const v = read<number>("volume", b.id, () => occ.getVolume(b.shape), Number.isFinite);
    // The body's engineering mass, as the measure panel reads it: a body with no grade leaves the mass unknown
    // (an objective that names its own `density` still reads volume × that density).
    const w = v === null ? null : bodyMass(doc, { id: b.id, featureIds: b.featureIds ?? [], mass: { volume: v } }, materials);
    volume = v === null || volume === null ? null : volume + v;
    mass = w === null || mass === null || !("grams" in w) ? null : mass + w.grams;
    const a = read<number>("surface area", b.id, () => occ.getSurfaceArea(b.shape), Number.isFinite);
    surfaceArea = a === null || surfaceArea === null ? null : surfaceArea + a;
    const bb = read("bounds", b.id, () => occ.getBoundingBox(b.shape), (x) => [...x.min, ...x.max].every(Number.isFinite));
    if (bb === null) {
      bounded = false;
      continue;
    }
    minX = Math.min(minX, bb.min[0]);
    minY = Math.min(minY, bb.min[1]);
    minZ = Math.min(minZ, bb.min[2]);
    maxX = Math.max(maxX, bb.max[0]);
    maxY = Math.max(maxY, bb.max[1]);
    maxZ = Math.max(maxZ, bb.max[2]);
  }
  // No body at all has no extent; a body that could not be bounded leaves the extent unknown.
  const extent = (lo: number, hi: number) => (!bounded ? null : isFinite(lo) ? hi - lo : 0);
  signal?.throwIfAborted();
  return {
    volume,
    mass,
    bboxX: extent(minX, maxX),
    bboxY: extent(minY, maxY),
    bboxZ: extent(minZ, maxZ),
    surfaceArea,
    unmeasured,
  };
}

/**
 * Evaluate one objective's achieved value from the measurements (+ live param values for expr). Null when it reads
 * a measurement the kernel could not make.
 */
export function objectiveValue(
  obj: OptObjective,
  m: Measurements,
  paramVars: Record<string, number>,
): number | null {
  switch (obj.kind) {
    case "volume":
      return m.volume;
    case "mass":
      // If a density override is given, recompute mass from volume; else use the per-body mass.
      return obj.density != null ? (m.volume === null ? null : (m.volume / 1000) * obj.density) : m.mass;
    case "bboxX":
      return m.bboxX;
    case "bboxY":
      return m.bboxY;
    case "bboxZ":
      return m.bboxZ;
    case "surfaceArea":
      return m.surfaceArea;
    case "expr": {
      const { unmeasured, ...vars } = m;
      // An expression may read any measurement; one that is unknown leaves the expression unknown.
      if (unmeasured.length || (m.mass === null && /\bmass\b/.test(obj.expr ?? ""))) return null;
      return evalExpr(obj.expr ?? "0", { ...(vars as Record<string, number>), ...paramVars });
    }
  }
}

// ---- driver -----------------------------------------------------------------

export interface OptRunResult extends OptResult {
  /** The optimized document (params written), ready to commit. */
  doc: ThreeDDocument;
}

/**
 * Tune the spec's parameters so its objectives are satisfied, minimizing Σ weight·(normalized residual)²
 * via Hooke–Jeeves (each evaluation is a rebuild + measure). Returns the optimized document + residuals.
 */
export async function runOptimization(
  doc: ThreeDDocument,
  kernel: Kernel,
  spec: OptSpec,
  maxEvaluations = 120,
  signal?: AbortSignal,
  materials: readonly EngineeringMaterial[] = [],
): Promise<OptRunResult> {
  const steps = optimizationSteps(doc, kernel, spec, maxEvaluations, signal, materials);
  try {
    for (;;) {
      signal?.throwIfAborted();
      const step = steps.next();
      if (step.done) return step.value;
      // A microtask does not dispatch browser input or HTTP close events. Yield a task after
      // measurement has exited its native scope, before allocating the next trial.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    steps.return(undefined as never);
  }
}

function* optimizationSteps(
  doc: ThreeDDocument,
  kernel: Kernel,
  spec: OptSpec,
  maxEvaluations = 120,
  signal?: AbortSignal,
  materials: readonly EngineeringMaterial[] = [],
): Generator<void, OptRunResult, void> {
  signal?.throwIfAborted();
  const { params, objectives } = spec;
  if (!params.length || !objectives.length) {
    return {
      doc,
      values: [],
      residuals: [],
      iterations: 0,
      evaluations: 0,
      converged: true,
      cost: 0,
    };
  }
  const x0 = params.map((p) => readParam(doc, p));
  const lo = params.map((p, i) => (p.min != null ? p.min : Math.min(x0[i]! * 0.1, 0)));
  const hi = params.map((p, i) => (p.max != null ? p.max : Math.max(x0[i]! * 3, x0[i]! + 10)));

  const paramVarsFor = (values: number[]): Record<string, number> => {
    const vars: Record<string, number> = {};
    params.forEach((p, i) => {
      const key = p.label || `${p.featureId}.${p.field}`;
      vars[key] = values[i]!;
    });
    return vars;
  };

  // The last point measured, and whether its objectives hold. The search asks the second on the point it just
  // measured, so the caller's own tolerances end the run: the step floor alone stops short of them.
  let measuredAt: number[] | null = null;
  let measuredSatisfied = false;
  const cost = (values: number[]): number => {
    measuredAt = values.slice();
    measuredSatisfied = false;
    const d = writeParams(doc, params, values);
    let m: Measurements;
    try {
      m = measure(d, kernel, signal, materials);
    } catch (error) {
      if (error instanceof NativeCleanupError) throw error;
      signal?.throwIfAborted();
      return FAILED; // an unbuildable configuration is maximally bad
    }
    const achieved = objectives.map((o) => objectiveValue(o, m, paramVarsFor(values)));
    // A configuration the kernel could not measure is a failed evaluation, as an unbuildable one is.
    if (achieved.some((a) => a === null)) return FAILED;
    measuredSatisfied = objectives.every((o, i) => isSatisfied(o, achieved[i]!));
    return costOf(objectives, achieved as number[]);
  };
  const stopWhen = (x: number[]): boolean =>
    measuredSatisfied && !!measuredAt && measuredAt.every((v, i) => v === x[i]);

  // The step floor is far finer than the search's own default (1e-3 of the range): a target's tolerance is unrelated
  // to the parameter's range, so a coarse floor ends the run short of it. `stopWhen` ends it as soon as the objective
  // holds, which is where the finer floor rarely matters.
  const res = yield* minimizePatternSearchSteps(x0, lo, hi, cost, { maxEvaluations, stopWhen, tol: 1e-5 });
  const finalDoc = writeParams(doc, params, res.x);
  const m = measure(finalDoc, kernel, signal, materials);
  const vars = paramVarsFor(res.x);
  const residuals = objectives.map((o) => {
    const achieved = objectiveValue(o, m, vars);
    if (achieved === null)
      throw new Error(`optimisation: no design it tried could be measured (the kernel could not measure the ${m.unmeasured.join(", ")})`);
    return {
      id: o.id,
      label: o.label || o.kind,
      achieved,
      target: o.target,
      comparator: o.comparator,
      satisfied: isSatisfied(o, achieved),
    };
  });
  // Recompute residual magnitudes for reporting cost consistency.
  void residual;
  return {
    doc: finalDoc,
    values: res.x,
    residuals,
    iterations: res.evaluations,
    evaluations: res.evaluations,
    converged: res.converged && residuals.every((r) => r.satisfied),
    cost: res.cost,
  };
}
