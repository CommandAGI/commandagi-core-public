/**
 * THE STUDY MODE'S PURE PART (docs/formats.md § studies): the study as the mode edits it, the faces of the built part
 * as the mode picks them, which faces a pick names, the newest sweep beside a study and the colours of a field. No DOM,
 * no network, no three.js, and no code writer: a new study's code is `./new-study`, which only the section that makes
 * the file loads.
 *
 * A face pick (`{ kind: "face", select?, signature? }`) is read by the 3D kernel alone (its `faces` op,
 * `../ui/model/face-picks.ts`): the mode draws the faces it answers, and the study runner sends the same answer to the
 * fea kernel, so the faces the mode highlights are the faces the kernel fixes or loads. A click here only writes a pick
 * (`pickOf`).
 */
import type { TransferableMesh } from "@commandagi/3d-core/mesh-transfer";
import type { TopoQuery } from "@commandagi/3d-core/types";

export type Vec3 = [number, number, number];

/** A study's face pick (`ui/model/face-picks.ts` reads it, in the 3D kernel). */
export interface FacePick {
  kind: "face";
  /** The 3D document's face query: one vocabulary for parts, checks and studies. */
  select?: TopoQuery;
  /** The face nearest to a face's signature (`{ point, normal?, area? }`), as a fillet's picked face is found again. */
  signature?: { point: Vec3; normal?: Vec3; area?: number };
}
export interface Fixture {
  id: string;
  type: "fixed" | "roller" | string;
  faces?: FacePick;
}
export interface ForceLoad {
  type: "force";
  id: string;
  faces?: FacePick;
  total?: Vec3;
}
export interface PressureLoad {
  type: "pressure";
  id: string;
  faces?: FacePick;
  value?: number;
}
export type Load = ForceLoad | PressureLoad;
export interface LoadCase {
  id: string;
  loads?: Load[];
}
export interface Criterion {
  id: string;
  quantity: string;
  limit: number | string;
  region?: unknown;
  loadCase?: string;
  /** A step-response criterion's step (every step when absent). */
  step?: string;
  note?: string;
}
/** Where a flow study's fluid enters: its id names its patch. @unit velocity m/s */
export interface Inlet {
  id: string;
  faces?: FacePick;
  velocity?: number;
}
/** Where a flow study's fluid leaves, at pressure 0. */
export interface Outlet {
  id: string;
  faces?: FacePick;
}
export interface Study {
  kind: string;
  part: string;
  units?: string;
  title?: string;
  material?: { grade?: string; poisson?: number; body?: string };
  fixtures?: Fixture[];
  loadCases?: LoadCase[];
  mesh?: { order?: number; size?: number; refine?: number[] };
  solver?: { kind?: string; analysis?: string };
  criteria?: Criterion[];
  revise?: unknown[];
  /** A flow study's (`kind="flow"`): the fluid, where it enters and leaves (one or more of each), the block's mesh. */
  fluid?: { nu?: number; body?: string };
  inlets?: Inlet[];
  outlets?: Outlet[];
  flowMesh?: { cells?: number[]; levels?: number[]; iterations?: number; wallModel?: string };
  /** A step-response study's (`kind="step-response"`): the joint steps, the gains to try, the window. */
  steps?: Step[];
  gains?: Gains[];
  /** The bounds the validation planner may search a joint's gains in (`<tune>`). */
  tune?: Tune[];
  response?: { duration?: number; dt?: number; band?: number };
  /** An arm-design study's (`kind="arm-design"`): what it varies, the grid the arm must reach, the load, the ranking. */
  vary?: Vary[];
  workspace?: { min?: Vec3; max?: Vec3; step?: number; down?: boolean };
  payload?: { mass?: number; gravity?: Vec3 };
  obstacles?: Obstacle[];
  objectives?: Objective[];
  [field: string]: unknown;
}

/** An arm-design study's kind, and its units: millimetres, kilograms, seconds. */
export const ARM_DESIGN = "arm-design";
export const ARM_DESIGN_UNITS = "mm-kg-s";
/**
 * One `<vary>` of an arm-design study: one component (`axis`) of the vector `field` names, set to each of `values` (mm):
 * `origin_mm` of the link that ends at `joint` (no field), its `offset_mm`, or the tool point's `tip_mm` (no joint).
 */
export interface Vary {
  id: string;
  field?: string;
  joint?: string;
  axis: string;
  values: number[];
}
/** What no link of an arm-design variant may meet: a box (mm, the model frame), or with `wall` a bin open at its top. */
export interface Obstacle {
  id: string;
  min: Vec3;
  max: Vec3;
  wall?: number;
}
/** What ranks two arm-design variants that pass the same criteria. */
export interface Objective {
  quantity: string;
  goal: string;
}

/** A step-response study's kind, and its units: radians and seconds. */
export const STEP_RESPONSE = "step-response";
export const STEP_RESPONSE_UNITS = "rad-s";
/** One step of one joint. @unit from rad @unit to rad */
export interface Step {
  id: string;
  joint: string;
  from?: number;
  to?: number;
}
/** The servo gains a study tries on a joint. @unit kp N·m/rad @unit kv N·m·s/rad */
export interface Gains {
  joint: string;
  kp?: number;
  kv?: number;
}
/** The bounds of a joint's gain search, each [low, high]. @unit kp N·m/rad @unit kv N·m·s/rad */
export interface Tune {
  joint: string;
  kp?: [number, number];
  kv?: [number, number];
}
/** The quantities a step-response criterion reads, each with its unit. */
export const STEP_QUANTITY_UNITS: Record<string, string> = { overshoot: "%", riseTime: "s", settlingTime: "s", steadyStateError: "rad" };
/** Whether a study says nothing yet (an empty file): its kind may still be chosen. */
export const isEmptyStudy = (s: Study) =>
  !s.part && !["material", "fixtures", "loadCases", "mesh", "criteria", "fluid", "inlets", "outlets", "flowMesh", "steps", "gains", "tune", "response", "vary", "workspace", "payload", "obstacles", "objectives"].some((k) => s[k] !== undefined);

export const STUDY_UNITS = "mm-N-MPa-t";
/** A flow study's units: metres, kilograms, seconds (its face picks are the part's, in millimetres). */
export const FLOW_UNITS = "m-kg-s";
/** Water at 20 °C: the fluid a new flow study starts with. @unit m²/s */
export const WATER_NU = 1e-6;
/** The quantities a criterion may read (studies.js `studyProblems`). */
export const CRITERION_QUANTITIES = [
  "vonMises.max",
  "displacement.max",
  "displacement.x.max",
  "displacement.x.min",
  "displacement.y.max",
  "displacement.y.min",
  "displacement.z.max",
  "displacement.z.min",
] as const;

/** The study a run declared, read as the mode edits it. Throws what it cannot read. */
export function parseStudy(json: string): Study {
  const d = JSON.parse(json) as Study;
  if (!d || typeof d !== "object" || typeof d.kind !== "string") throw new Error("the file declares no <study kind=…>");
  return d;
}

export const emptyStudy = (): Study => ({ kind: "structural", part: "", units: STUDY_UNITS });

/** A blank study of each kind a blank file may become (the study mode's kind chooser). */
export const studyOfKind = (kind: string): Study =>
  kind === STEP_RESPONSE
    ? { kind, part: "", units: STEP_RESPONSE_UNITS }
    : kind === "flow"
      ? { kind, part: "", units: FLOW_UNITS }
      : kind === ARM_DESIGN
        ? { kind, part: "", units: ARM_DESIGN_UNITS }
        : emptyStudy();

/** The factors of size of `n` mesh levels: [1, 0.7, 0.5] for three (studies.js ASSUMED_MESH), each finer by √2 beyond. */
export function refineFor(n: number): number[] {
  if (n === 3) return [1, 0.7, 0.5];
  return Array.from({ length: Math.max(1, Math.round(n)) }, (_, i) => +(Math.SQRT1_2 ** i).toFixed(2));
}

/** The first id `<prefix>-<n>` that none of `taken` is. */
export function nextId(prefix: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  for (let n = 1; ; n++) if (!used.has(`${prefix}-${n}`)) return `${prefix}-${n}`;
}

/** Every record id of the study (one id names one record: fixtures, load cases, loads, inlets, outlets, criteria). */
export function studyIds(s: Study): string[] {
  return [
    ...(s.fixtures ?? []).map((f) => f.id),
    ...(s.inlets ?? []).map((i) => i.id),
    ...(s.outlets ?? []).map((o) => o.id),
    ...(s.loadCases ?? []).flatMap((c) => [c.id, ...(c.loads ?? []).map((l) => l.id)]),
    ...(s.criteria ?? []).map((c) => c.id),
  ];
}

/** `<stem>.study.tsx` for a 3D document `<stem>.3d.tsx` (or `.py`, `.rs`). */
export function studyNameFor(partName: string): string {
  const base = partName.split("/").pop() ?? partName;
  return `${base.replace(/\.3d\.(?:[jt]sx|py|rs)$/i, "")}.study.tsx`;
}

/** `<stem>-flow.study.tsx`: the flow study of a 3D document `<stem>.3d.tsx` (local-host/flow-study.mjs names it so too). */
export function flowStudyNameFor(partName: string): string {
  const base = partName.split("/").pop() ?? partName;
  return `${base.replace(/\.3d\.(?:[jt]sx|py|rs)$/i, "")}-flow.study.tsx`;
}

/**
 * The id of a new inlet (`what` "inlet") or outlet: the first is `inlet`, the next `inlet2`, `inlet3` … (as `commandagi
 * study new` names them), never an id the study holds.
 */
export function nextEndId(what: "inlet" | "outlet", s: Study): string {
  const used = new Set(studyIds(s));
  if (!used.has(what)) return what;
  for (let n = 2; ; n++) if (!used.has(`${what}${n}`)) return `${what}${n}`;
}

/** The STL file of one patch of a flow study, beside it: `<study stem>.<patch>.stl`. */
export function surfaceFileOf(studyName: string, patch: string): string {
  return `${(studyName.split("/").pop() ?? studyName).replace(/\.study\.(?:[jt]sx|py|rs)$/i, "")}.${patch}.stl`;
}

/** The background block's cells at the coarsest level: three across its narrowest side, cubes elsewhere (as `commandagi study new`). */
export function coarseCells(bounds: [Vec3, Vec3]): number[] {
  const ext = [0, 1, 2].map((i) => bounds[1][i]! - bounds[0][i]!);
  const h = Math.min(...ext) / 3;
  return ext.map((e) => Math.max(1, Math.round(e / h)));
}

// ── the part's faces ────────────────────────────────────────────────────────────────────────────────────────────

/** One b-rep face of a built body, as its tessellation shows it. */
export interface PartFace {
  body: string;
  index: number;
  /** Its triangles: `mesh.indices[start … start + count)`. */
  start: number;
  count: number;
  /** All its triangles within 0.5° of one plane. */
  planar: boolean;
  /** Area-weighted outward normal (unit). */
  normal: Vec3;
  /** Area-weighted centroid of its triangles (may lie off a non-convex face). */
  centroid: Vec3;
  area: number;
}
export interface PartBody {
  id: string;
  mesh: TransferableMesh;
  faces: PartFace[];
}

const sub = (a: ArrayLike<number>, i: number, b: ArrayLike<number>, j: number): Vec3 => [a[i]! - b[j]!, a[i + 1]! - b[j + 1]!, a[i + 2]! - b[j + 2]!];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: readonly number[]): Vec3 => {
  const l = Math.hypot(a[0]!, a[1]!, a[2]!) || 1;
  return [a[0]! / l, a[1]! / l, a[2]! / l];
};

/**
 * The faces of one body's tessellation (its `faceGroups`). The outward side is the side the shading normals face: a
 * triangle wound the other way is turned, so a face's normal never depends on the tessellator's winding.
 */
export function bodyFaces(id: string, mesh: TransferableMesh): PartFace[] {
  const { positions: p, normals: vn, indices: ix } = mesh;
  const groups = mesh.faceGroups ?? [{ start: 0, count: ix.length }];
  return groups.map((g, index) => {
    const tris: { n: Vec3; a: number; c: Vec3 }[] = [];
    for (let k = g.start; k + 2 < g.start + g.count; k += 3) {
      const i0 = ix[k]! * 3, i1 = ix[k + 1]! * 3, i2 = ix[k + 2]! * 3;
      let n = cross(sub(p, i1, p, i0), sub(p, i2, p, i0));
      const shade = [vn[i0]! + vn[i1]! + vn[i2]!, vn[i0 + 1]! + vn[i1 + 1]! + vn[i2 + 1]!, vn[i0 + 2]! + vn[i1 + 2]! + vn[i2 + 2]!];
      if (dot(n, shade) < 0) n = [-n[0], -n[1], -n[2]];
      const a = len(n) / 2;
      const c: Vec3 = [(p[i0]! + p[i1]! + p[i2]!) / 3, (p[i0 + 1]! + p[i1 + 1]! + p[i2 + 1]!) / 3, (p[i0 + 2]! + p[i1 + 2]! + p[i2 + 2]!) / 3];
      tris.push({ n, a, c });
    }
    const area = tris.reduce((s, t) => s + t.a, 0) || 1;
    const sum = tris.reduce<Vec3>((s, t) => [s[0] + t.n[0], s[1] + t.n[1], s[2] + t.n[2]], [0, 0, 0]);
    const normal = unit(sum);
    const centroid = tris.reduce<Vec3>((s, t) => [s[0] + (t.c[0] * t.a) / area, s[1] + (t.c[1] * t.a) / area, s[2] + (t.c[2] * t.a) / area], [0, 0, 0]);
    const cos = Math.cos((0.5 * Math.PI) / 180);
    const planar = tris.every((t) => t.a < 1e-12 || dot(unit(t.n), normal) >= cos);
    return { body: id, index, start: g.start, count: g.count, planar, normal, centroid, area: tris.reduce((s, t) => s + t.a, 0) };
  });
}

/** The bodies' bounds (mm): the part's box, or null when no body has a triangle. The study's checks read a region with it. */
export function partBounds(bodies: PartBody[]): { min: Vec3; max: Vec3 } | null {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const b of bodies)
    for (let i = 0; i < b.mesh.positions.length; i += 3)
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a]!, b.mesh.positions[i + a]!);
        hi[a] = Math.max(hi[a]!, b.mesh.positions[i + a]!);
      }
  return Number.isFinite(lo[0]!) ? { min: [lo[0]!, lo[1]!, lo[2]!], max: [hi[0]!, hi[1]!, hi[2]!] } : null;
}

/** The diagonal of the bodies' bounds (mm). */
export function partDiagonal(bodies: PartBody[]): number {
  const b = partBounds(bodies);
  return b ? Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) : 0;
}

/** The distance from `q` to the triangle `a b c`. */
function pointTriangle(q: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  // Ericson, Real-Time Collision Detection §5.1.5: the closest point by the Voronoi region of the triangle q is in.
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]], ap = [q[0] - a[0], q[1] - a[1], q[2] - a[2]];
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  const at = (x: readonly number[]) => Math.hypot(q[0] - x[0]!, q[1] - x[1]!, q[2] - x[2]!);
  if (d1 <= 0 && d2 <= 0) return at(a);
  const bp = [q[0] - b[0], q[1] - b[1], q[2] - b[2]], d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return at(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return at([a[0] + v * ab[0]!, a[1] + v * ab[1]!, a[2] + v * ab[2]!]); }
  const cp = [q[0] - c[0], q[1] - c[1], q[2] - c[2]], d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return at(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return at([a[0] + w * ac[0]!, a[1] + w * ac[1]!, a[2] + w * ac[2]!]); }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6)); return at([b[0] + w * (c[0] - b[0]), b[1] + w * (c[1] - b[1]), b[2] + w * (c[2] - b[2])]); }
  const denom = 1 / (va + vb + vc), v = vb * denom, w = vc * denom;
  return at([a[0] + ab[0]! * v + ac[0]! * w, a[1] + ab[1]! * v + ac[1]! * w, a[2] + ab[2]! * v + ac[2]! * w]);
}

/** The distance from `q` to a face (to the nearest of its triangles). */
export function faceDistance(body: PartBody, face: PartFace, q: Vec3): number {
  const { positions: p, indices: ix } = body.mesh;
  const v = (k: number): Vec3 => [p[ix[k]! * 3]!, p[ix[k]! * 3 + 1]!, p[ix[k]! * 3 + 2]!];
  let best = Infinity;
  for (let k = face.start; k + 2 < face.start + face.count; k += 3) best = Math.min(best, pointTriangle(q, v(k), v(k + 1), v(k + 2)));
  return best;
}

const round = (x: number, digits = 4) => {
  const r = +x.toFixed(digits);
  return Object.is(r, -0) ? 0 : r;
};
const roundVec = (v: readonly number[], digits?: number): Vec3 => [round(v[0]!, digits), round(v[1]!, digits), round(v[2]!, digits)];

/**
 * The pick that names one face: its signature — a point on it (its centroid, or the point clicked when the centroid is
 * off the face), the area of its triangles, and a planar face's outward normal. A signature follows its face through
 * an edit that moves it, as a fillet's pick does: a hole 1 mm wider, a wall 0.5 mm thicker. The point query this
 * replaces (`at`) held only while that point was still on the face, so an edit that re-cut the face lost the pick.
 * A curved face leaves the normal out: its triangles' normals cancel, and a normal of nothing is not a direction.
 */
export function pickOf(body: PartBody, face: PartFace, clicked: Vec3, diagonal: number): FacePick {
  const on = faceDistance(body, face, face.centroid) <= 1e-4 * diagonal ? face.centroid : clicked;
  const point = roundVec(on), area = round(face.area);
  return face.planar ? { kind: "face", signature: { point, normal: roundVec(face.normal, 6), area } } : { kind: "face", signature: { point, area } };
}

/** What the 3D kernel's `faces` op answered for one pick: the faces it finds (each with its box, for a fixture's region), or why it refuses it. */
export type PickAnswer = { faces: { body: string; index: number; bbox: { min: Vec3; max: Vec3 } }[] } | { refused: string };
/** A pick's answer as the panel shows it: how many faces, or the refusal; null while it is asked. */
export type Picked = { count: number } | { refused: string } | null;

/** One pick's key among a study's picks (the same pick in two records is asked once). */
export const pickKey = (pick: FacePick | undefined): string => JSON.stringify(pick ?? null);

// ── runs and fields ─────────────────────────────────────────────────────────────────────────────────────────────

export interface RunJson {
  id: string;
  of?: string;
  started?: string;
  simulator?: { driver?: string; settings?: Record<string, unknown> };
  result?: { summary?: string };
  ended?: string;
}

/** Whether a run is a study's sweep: the fea or the flow sweep (it names `levels`), or a step-response sweep (it names `steps`). */
const isSweep = (r: RunJson) =>
  ((r.simulator?.driver === "fea" || r.simulator?.driver === "flow") && r.simulator.settings?.levels !== undefined) || (r.simulator?.driver === STEP_RESPONSE && r.simulator.settings?.steps !== undefined);

/** The newest sweep of a study among the run.json of its folder: a run `of` it that is its sweep (`isSweep`). */
export function newestSweep(runs: RunJson[], studyName: string): RunJson | null {
  return (
    runs
      .filter((r) => typeof r.of === "string" && r.of.split("/").pop() === studyName && isSweep(r))
      .sort((a, b) => String(b.started).localeCompare(String(a.started)))[0] ?? null
  );
}

/**
 * A field a run wrote: a structural level's on the meshed surface (`evidence/<load case>/field.json`: von Mises and
 * displacement), or a flow sweep's on its plane (`evidence/field.json`: kinematic pressure and velocity). Positions in
 * the part's millimetres.
 */
export interface Field {
  units?: string;
  positions: number[];
  triangles: number[];
  displacement?: number[];
  vonMises?: number[];
  pressure?: number[];
  velocity?: number[];
}
export type FieldQuantity = "vonMises" | "displacement" | "pressure" | "speed";
/** The quantities a structural field shows, then a flow field's. */
export const STRUCTURAL_QUANTITIES: FieldQuantity[] = ["vonMises", "displacement"];
export const FLOW_QUANTITIES: FieldQuantity[] = ["pressure", "speed"];
/** Each quantity's unit, as the legend writes it. */
export const QUANTITY_UNITS: Record<FieldQuantity, string> = { vonMises: "MPa", displacement: "mm", pressure: "m²/s²", speed: "m/s" };

const magnitudes = (v: number[] | undefined) => {
  const out: number[] = [];
  for (let i = 0; i + 2 < (v?.length ?? 0); i += 3) out.push(Math.hypot(v![i]!, v![i + 1]!, v![i + 2]!));
  return out;
};
/** One value per node of `quantity` (MPa, mm of displacement, m²/s² of kinematic pressure, m/s of speed). */
export function fieldValues(field: Field, quantity: FieldQuantity): number[] {
  if (quantity === "vonMises") return field.vonMises ?? [];
  if (quantity === "pressure") return field.pressure ?? [];
  return magnitudes(quantity === "speed" ? field.velocity : field.displacement);
}

/** The range a legend shows. */
export function fieldRange(values: number[]): { min: number; max: number } {
  let min = Infinity, max = -Infinity;
  for (const v of values) if (Number.isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v); }
  return Number.isFinite(min) ? { min, max } : { min: 0, max: 0 };
}

/** Perceptual high-contrast engineering stress scale (deep indigo → cyan → emerald → amber → incandescent crimson) at t ∈ [0, 1], linear RGB. */
export function heat(t: number): Vec3 {
  const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * 5;
  const stops: Vec3[] = [
    [0.06, 0.11, 0.42],
    [0.02, 0.56, 0.84],
    [0.10, 0.78, 0.44],
    [0.95, 0.80, 0.10],
    [0.96, 0.34, 0.05],
    [0.78, 0.03, 0.14],
  ];
  const i = Math.min(4, Math.floor(x)), f = x - i, a = stops[i]!, b = stops[i + 1]!;
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}
