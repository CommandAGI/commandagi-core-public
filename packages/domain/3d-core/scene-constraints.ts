/** Authored scene relations over exact source identities. Generated B-rep topology is not an identity. */
import { Vector3 } from "three";
import { getFieldPath, setFieldPath } from "./parameters";
import { sampleChainAtFraction } from "@commandagi/2d-core/geometry/values";
import { traceConductorPlan } from "./conductor";
import { bodyPlacementMatrix } from "./body-placement";
import { documentPlane } from "./datum-planes";
import { minimizePatternSearch } from "./targets/opt-graph";
import type { Feature, MeshBodyFeature, ThreeDDocument, Vec3 } from "./types";
import { v3 } from "./unwrap/surface";

export type SceneTargetRef =
  | { kind: "datum"; plane: string }
  | {
      kind: "route";
      feature: string;
      anchor: "midpoint" | "edgeLeft" | "edgeRight";
      topology: string;
    }
  | { kind: "sketchPoint"; feature: string; point: string }
  | { kind: "sketchLine"; feature: string; segment: string; endpoints: [string, string] }
  | { kind: "mesh"; feature: string; vertices: number[]; topology: string };

export interface SceneConstraint {
  id: string;
  kind: "distance" | "coincident" | "parallel" | "perpendicular" | "angle" | "pointOnPlane";
  a: SceneTargetRef;
  b: SceneTargetRef;
  /** Millimetres for distance, degrees for angle. */
  value?: number;
  /** Absolute millimetres or degrees; never an optimizer-step tolerance. */
  tolerance: number;
}
export interface SceneVariable {
  featureId: string;
  field: string;
  min: number;
  max: number;
}
export interface SceneConstraintSpec {
  version: 1;
  variables: SceneVariable[];
  constraints: SceneConstraint[];
}
export interface SceneTarget {
  point: Vec3;
  direction?: Vec3;
  plane?: boolean;
}
export interface SceneResidual {
  id: string;
  achieved: number;
  target: number;
  error: number;
  satisfied: boolean;
}
export interface SceneSolveResult {
  status: "satisfied" | "unsatisfied" | "refused";
  doc: ThreeDDocument;
  residuals: SceneResidual[];
  evaluations: number;
  error?: string;
}
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
function requireFeature(doc: ThreeDDocument, id: string): Feature {
  const f = Object.hasOwn(doc.features, id) ? doc.features[id] : undefined;
  if (!f || f.suppressed) throw new Error(`Scene target feature ${id} is missing or suppressed`);
  return f;
}
function meshTopology(f: MeshBodyFeature): string {
  if (f.positions.length % 3 || f.positions.length > 3 * 4096 || f.indices.length > 3 * 8192)
    throw new Error(
      "Scene mesh constraints support at most 4096 source vertices and 8192 triangles",
    );
  // Exact canonical connectivity, not a lossy geometry hash or a nearest-coordinate guess. Index is
  // the authored vertex identity; replacing/reordering topology requires explicitly recapturing refs.
  const topology = JSON.stringify([f.positions.length / 3, f.indices, f.polygons ?? null]);
  if (topology.length > 200_000) throw new Error("Scene mesh topology exceeds reference budget");
  return topology;
}
export function captureSceneMeshTarget(
  doc: ThreeDDocument,
  feature: string,
  vertices: number[],
): SceneTargetRef {
  const f = requireFeature(doc, feature);
  if (f.type !== "meshBody")
    throw new Error(
      "Select an authored mesh source; generated B-rep faces and edges have no stable scene identity",
    );
  const ref: SceneTargetRef = {
    kind: "mesh",
    feature,
    vertices: [...vertices],
    topology: meshTopology(f),
  };
  resolveSceneTarget(doc, ref);
  return ref;
}
export function captureSceneRouteTarget(
  doc: ThreeDDocument,
  feature: string,
  anchor: "midpoint" | "edgeLeft" | "edgeRight",
): SceneTargetRef {
  const f = requireFeature(doc, feature);
  if (f.type !== "pcbTrace") throw new Error("Select an authored route source");
  const ref: SceneTargetRef = { kind: "route", feature, anchor, topology: JSON.stringify(f.path) };
  resolveSceneTarget(doc, ref);
  return ref;
}
function planeFrame(doc: ThreeDDocument, id: string) {
  const p = documentPlane(doc, id);
  if (!p) throw new Error(`Scene datum ${id} is missing`);
  if (doc.features[id]?.suppressed) throw new Error(`Scene datum ${id} is suppressed`);
  const n = v3.normalize(p.normal);
  const x = v3.normalize(v3.sub(p.xAxis, v3.scale(n, v3.dot(p.xAxis, n))));
  return { origin: p.origin, x, y: v3.cross(n, x), n };
}
/** Resolve references again from the current source; no saved-position fallback exists. */
export function resolveSceneTarget(doc: ThreeDDocument, ref: SceneTargetRef): SceneTarget {
  let out: SceneTarget;
  if (ref.kind === "datum") {
    const frame = planeFrame(doc, ref.plane);
    out = { point: frame.origin, direction: frame.n, plane: true };
  } else {
    const f = requireFeature(doc, ref.feature);
    if (ref.kind === "sketchPoint" || ref.kind === "sketchLine") {
      if (f.type !== "sketch" || f.plane.type !== "datum")
        throw new Error(
          "Scene sketch targets require an authored datum plane; generated face/atlas targets are unsupported",
        );
      const frame = planeFrame(doc, f.plane.plane);
      const point = (id: string): Vec3 => {
        const p = Object.hasOwn(f.sketch.points, id) ? f.sketch.points[id] : undefined;
        if (!p || !finite(p.x) || !finite(p.y))
          throw new Error(`Scene sketch point ${id} is missing or invalid`);
        return v3.add(frame.origin, v3.add(v3.scale(frame.x, p.x), v3.scale(frame.y, p.y)));
      };
      if (ref.kind === "sketchPoint") out = { point: point(ref.point) };
      else {
        const segment = f.sketch.segments[ref.segment];
        if (
          !segment ||
          segment.type !== "line" ||
          segment.a !== ref.endpoints[0] ||
          segment.b !== ref.endpoints[1]
        )
          throw new Error("Scene sketch line topology changed; recapture the target");
        const a = point(segment.a),
          b = point(segment.b);
        out = { point: v3.scale(v3.add(a, b), 0.5), direction: v3.normalize(v3.sub(b, a)) };
      }
    } else if (ref.kind === "route") {
      if (f.type !== "pcbTrace" || JSON.stringify(f.path) !== ref.topology)
        throw new Error("Scene route source topology changed; recapture the target");
      const plan = traceConductorPlan(doc, f);
      if ("kind" in plan) throw new Error("Scene route source could not be resolved");
      if (plan.mount.kind !== "plane" || plan.centrelines.length !== 1)
        throw new Error("Whole-route scene targets currently require one continuous planar route");
      const sample = sampleChainAtFraction(plan.centrelines[0]!, 0.5);
      if (!sample) throw new Error("Whole-route scene midpoint is undefined");
      const sign =
        ref.anchor === "midpoint"
          ? 0
          : ref.anchor === "edgeLeft"
            ? 1
            : ref.anchor === "edgeRight"
              ? -1
              : NaN;
      const point = {
        x: sample.point.x - (sign * sample.tangent.y * f.width) / 2,
        y: sample.point.y + (sign * sample.tangent.x * f.width) / 2,
      };
      const surface = plan.mount.surface;
      out = {
        point: v3.add(
          surface.origin,
          v3.add(v3.scale(surface.xAxis, point.x), v3.scale(surface.yAxis, point.y)),
        ),
        direction: v3.normalize(
          v3.add(
            v3.scale(surface.xAxis, sample.tangent.x),
            v3.scale(surface.yAxis, sample.tangent.y),
          ),
        ),
      };
    } else if (ref.kind === "mesh") {
      if (f.type !== "meshBody" || meshTopology(f) !== ref.topology)
        throw new Error("Scene mesh topology changed; recapture the target");
      if (
        !Array.isArray(ref.vertices) ||
        ![1, 2, 3].includes(ref.vertices.length) ||
        new Set(ref.vertices).size !== ref.vertices.length
      )
        throw new Error("Scene mesh target must name one vertex, one edge, or one triangle");
      if (
        !ref.vertices.every(
          (i) => Number.isSafeInteger(i) && i >= 0 && 3 * i + 2 < f.positions.length,
        )
      )
        throw new Error("Scene mesh vertex is missing");
      if (ref.vertices.length > 1) {
        let exists = false;
        for (let i = 0; i < f.indices.length; i += 3) {
          const triangle = f.indices.slice(i, i + 3);
          if (ref.vertices.every((v) => triangle.includes(v))) {
            exists = true;
            break;
          }
        }
        if (!exists) throw new Error("Scene mesh edge/triangle is missing");
      }
      const matrix = bodyPlacementMatrix(doc.bodyMeta?.[`mesh_${f.id}`]?.transform);
      const points = ref.vertices.map(
        (i) =>
          new Vector3(f.positions[3 * i], f.positions[3 * i + 1], f.positions[3 * i + 2])
            .applyMatrix4(matrix)
            .toArray() as Vec3,
      );
      const center = v3.scale(
        points.reduce((a, b) => v3.add(a, b), [0, 0, 0] as Vec3),
        1 / points.length,
      );
      out = { point: center };
      if (points.length === 2) out.direction = v3.normalize(v3.sub(points[1]!, points[0]!));
      if (points.length === 3) {
        out.direction = v3.normalize(
          v3.cross(v3.sub(points[1]!, points[0]!), v3.sub(points[2]!, points[0]!)),
        );
        out.plane = true;
      }
    } else
      throw new Error(
        "Unsupported scene target; generated B-rep topology cannot be inferred from a nearby face or edge",
      );
  }
  if (![...out.point, ...(out.direction ?? [])].every(finite))
    throw new Error("Scene target contains nonfinite geometry");
  return out;
}

export function sceneConstraintResiduals(
  doc: ThreeDDocument,
  spec = doc.sceneConstraints,
): SceneResidual[] {
  if (!spec) return [];
  return spec.constraints.map((c) => {
    const a = resolveSceneTarget(doc, c.a),
      b = resolveSceneTarget(doc, c.b);
    let achieved: number,
      target = 0;
    switch (c.kind) {
      case "distance":
      case "coincident":
        target = c.kind === "distance" ? c.value! : 0;
        achieved = v3.dist(a.point, b.point);
        break;
      case "pointOnPlane":
        if (!b.plane || !b.direction)
          throw new Error(
            "The second point-on-plane target must be a datum or authored mesh triangle",
          );
        achieved = v3.dot(v3.sub(a.point, b.point), b.direction);
        break;
      case "parallel":
      case "perpendicular":
      case "angle": {
        if (!a.direction || !b.direction)
          throw new Error("Angular scene constraints require two directed edges or planes");
        achieved =
          (Math.acos(Math.min(1, Math.max(-1, v3.dot(a.direction, b.direction)))) * 180) / Math.PI;
        target = c.kind === "parallel" ? 0 : c.kind === "perpendicular" ? 90 : c.value!;
        break;
      }
      default:
        throw new Error("Unsupported scene constraint kind");
    }
    const error = achieved - target;
    if (!finite(error)) throw new Error("Scene constraint produced a nonfinite measurement");
    return { id: c.id, achieved, target, error, satisfied: Math.abs(error) <= c.tolerance };
  });
}

function validate(doc: ThreeDDocument, spec: SceneConstraintSpec): void {
  if (
    spec.version !== 1 ||
    !Array.isArray(spec.constraints) ||
    spec.constraints.length < 1 ||
    spec.constraints.length > 32 ||
    !Array.isArray(spec.variables) ||
    spec.variables.length < 1 ||
    spec.variables.length > 12
  )
    throw new Error(
      "Scene constraints require version1, 1..32 relations and 1..12 bounded variables",
    );
  const ids = new Set<string>(),
    fields = new Set<string>();
  for (const c of spec.constraints) {
    if (!c.id || ids.has(c.id) || !finite(c.tolerance) || c.tolerance < 1e-6 || c.tolerance > 1)
      throw new Error("Scene constraints need unique IDs and tolerance 0.000001..1");
    ids.add(c.id);
    if (
      (c.kind === "distance" || c.kind === "angle") &&
      (!finite(c.value) || c.value < 0 || c.value > (c.kind === "angle" ? 180 : 1e6))
    )
      throw new Error("Scene constraint target is out of range");
  }
  for (const p of spec.variables) {
    const key = JSON.stringify([p.featureId, p.field]),
      f = requireFeature(doc, p.featureId);
    if (
      fields.has(key) ||
      !finite(p.min) ||
      !finite(p.max) ||
      p.min >= p.max ||
      Math.max(Math.abs(p.min), Math.abs(p.max)) > 1e6
    )
      throw new Error(
        "Scene variables need unique fields and finite increasing bounds within ±1000000",
      );
    fields.add(key);
    // No arbitrary field paths into IDs, connectivity, enums, prototypes or persisted constraint data.
    const mesh = f.type === "meshBody" && /^positions\.\d+$/.test(p.field);
    const sketch = f.type === "sketch" && /^sketch\.points\.[^.]+\.[xy]$/.test(p.field);
    const datum = f.type === "datumPlane" && p.field === "offset";
    if (!mesh && !sketch && !datum)
      throw new Error(
        "Scene variables currently drive authored mesh coordinates, free sketch point coordinates, or datum offsets",
      );
    const value = getFieldPath(f, p.field);
    if (!finite(value) || value < p.min || value > p.max)
      throw new Error("Scene variable is missing, nonnumeric, or outside its bounds");
    if (
      Object.values(doc.parameters ?? {}).some((param) =>
        param.bindings?.some((b) => b.target === p.featureId && b.field === p.field),
      )
    )
      throw new Error("Scene variable is already owned by a parameter binding");
    if (doc.optimization?.params.some((q) => q.featureId === p.featureId && q.field === p.field))
      throw new Error("Scene variable is already owned by the optimization spec");
    if (sketch && f.type === "sketch") {
      const point = f.sketch.points[p.field.split(".")[2]!];
      if (
        !point ||
        point.fixed ||
        point.pin ||
        point.from ||
        Object.keys(f.sketch.constraints).length
      )
        throw new Error(
          "Scene variable is owned by a sketch constraint, fixed point, pin or projection",
        );
    }
    // Moving a datum supporting an assembly changes poses held by another solver. Explicitly refuse
    // that ownership overlap, including a chain of derived datums, before any trial mutates source.
    if (datum && (doc.assembly?.mates.length || doc.assembly?.planar?.length))
      throw new Error(
        "Scene datum variable is owned by an assembly placement; use its existing mate controls",
      );
  }
}
/** Persist a complete authored spec without running the solver or changing geometry. */
export function authorSceneConstraints(
  doc: ThreeDDocument,
  spec: SceneConstraintSpec | null,
): ThreeDDocument {
  if (spec === null) {
    const next = { ...doc };
    delete next.sceneConstraints;
    return next;
  }
  validate(doc, spec);
  sceneConstraintResiduals(doc, spec);
  return { ...doc, sceneConstraints: structuredClone(spec) };
}
function writeVariables(
  doc: ThreeDDocument,
  variables: SceneVariable[],
  values: number[],
): ThreeDDocument {
  const features = { ...doc.features };
  for (let i = 0; i < variables.length; i++) {
    const p = variables[i]!;
    let feature = setFieldPath(features[p.featureId]!, p.field, values[i]!) as Feature;
    if (feature.type === "meshBody") {
      feature = { ...feature };
      delete feature.normals;
    }
    features[p.featureId] = feature;
  }
  return { ...doc, features };
}
/**
 * `doc` with its declared scene variables set to `values` — the shape a solution has when it is admitted: a solve of
 * another document (the expanded code, a document whose code parts are run) keeps its numbers by writing them into
 * the declared one through here, so `admitSceneSolution` admits them as if they came back for `doc` itself.
 */
export function writeSceneVariables(
  doc: ThreeDDocument,
  values: number[],
): ThreeDDocument {
  const spec = doc.sceneConstraints;
  if (!spec) throw new Error("No authored scene constraints");
  if (values.length !== spec.variables.length)
    throw new Error("A value is needed for each declared scene variable");
  return writeVariables(doc, spec.variables, values);
}
/** Admit only declared numeric field changes from a remote solve; preserve all unrelated source. */
export function admitSceneSolution(
  source: ThreeDDocument,
  candidate: ThreeDDocument,
): ThreeDDocument {
  const spec = source.sceneConstraints;
  if (!spec) throw new Error("No authored scene constraints");
  validate(source, spec);
  const expected = writeVariables(
    source,
    spec.variables,
    spec.variables.map(
      (p) => getFieldPath(candidate.features?.[p.featureId] ?? {}, p.field) as number,
    ),
  );
  // JSON source is the actual transport contract. Compare canonically so object insertion order is
  // not a semantic change, while omitted/extra fields, arrays, identities and metadata remain exact.
  const canonical = (value: unknown): string =>
    JSON.stringify(value, (_key, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]]),
          )
        : v,
    );
  if (canonical(expected) !== canonical(candidate))
    throw new Error("Scene response changed source outside declared variables");
  validate(expected, spec);
  const residuals = sceneConstraintResiduals(expected);
  if (!residuals.length || !residuals.every((r) => r.satisfied))
    throw new Error("Scene response does not satisfy the authored constraints");
  return expected;
}
/** Same bounded numerical foundation as parametric optimization; all relations must pass to commit.
 * `evaluate` is the production rebuild consumer. Its input is private, because native sketch solvers
 * update their source objects. It may return the resolved document or throw on any failed feature.
 */
export function solveSceneConstraints(
  doc: ThreeDDocument,
  evaluate?: (trial: ThreeDDocument) => ThreeDDocument,
  maxEvaluations = 256,
): SceneSolveResult {
  let evaluations = 0;
  try {
    const spec = doc.sceneConstraints;
    if (!spec) throw new Error("Document has no authored scene constraints");
    validate(doc, spec);
    const budget = Math.min(256, Math.max(1, Math.floor(maxEvaluations)));
    if (!finite(budget)) throw new Error("Scene solve evaluation budget is invalid");
    const cache = new Map<string, SceneResidual[]>();
    let initial: SceneResidual[] | undefined;
    const cost = (values: number[]): number => {
      evaluations++;
      const trial = writeVariables(doc, spec.variables, values);
      try {
        const actual = evaluate ? evaluate(structuredClone(trial)) : trial;
        const residuals = sceneConstraintResiduals(actual, spec);
        if (!initial) initial = residuals;
        cache.set(JSON.stringify(values), residuals);
        return residuals.reduce(
          (sum, r, i) => sum + (r.error / spec.constraints[i]!.tolerance) ** 2,
          0,
        );
      } catch (e) {
        if (evaluations === 1) throw e;
        return Infinity;
      }
    };
    const start = spec.variables.map(
      (p) => getFieldPath(doc.features[p.featureId]!, p.field) as number,
    );
    const result = minimizePatternSearch(
      start,
      spec.variables.map((p) => p.min),
      spec.variables.map((p) => p.max),
      cost,
      { maxEvaluations: budget, tol: 1e-10 },
    );
    const residuals = cache.get(JSON.stringify(result.x)) ?? initial ?? [];
    const satisfied =
      residuals.length === spec.constraints.length && residuals.every((r) => r.satisfied);
    return {
      status: satisfied ? "satisfied" : "unsatisfied",
      doc: satisfied ? writeVariables(doc, spec.variables, result.x) : doc,
      residuals,
      evaluations,
    };
  } catch (error) {
    return {
      status: "refused",
      doc,
      residuals: [],
      evaluations,
      error: error instanceof Error ? error.message : "Scene constraint solve refused",
    };
  }
}
