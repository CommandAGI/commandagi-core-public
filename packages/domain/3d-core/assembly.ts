// Pure assembly helpers — constructing assembly documents, adding/placing linked-part components, and
// managing mates. No kernel / DOM, so the agent loop + the web editor share them. The web editor's
// own `cad/model/assembly.ts` (the OCC flush-mate translation) is a different, kernel-bound concern;
// this is the document-level model.
//
// THE ASSEMBLY SOLVER places components from the document's mates AND its joints, in one solve
// (`solveAssembly`). A component is a linked part (`externalPart`, its `placement`) or a body of the
// rebuild (its `bodyMeta` transform).
//
// A MATE is a damped 6-DOF constraint RELAXATION (position + orientation quaternions), not a one-axis
// snap: components ROTATE and translate so every mate is satisfied simultaneously with least motion.
// This is a PBD-style Gauss-Seidel projection (each mate contributes a small, mass-weighted correction;
// iterate), NOT a full DAE / least-squares factorization — it is deterministic, stable, and converges
// gracefully on over-constrained mate sets.
//
// A JOINT is a mate whose free degree sits at the joint's `home` value: at home, a joint holds the whole
// pose of its moving body (`a`) relative to its reference (`b`, or the world). So the same sweep places
// each jointed body exactly, after the mates, in the order of the joint chain (`solve-chain.ts`
// `jointChain`), which also refuses an over-constrained chain by the joint that over-constrains it.
import { addFeature, removeFeature } from "./document";
import { planarMateOf, projectPoseOntoPlane, setPlanarMateParams } from "./planar-mate";
import { documentPlane } from "./datum-planes";
import { featureList } from "./feature-graph";
import { newId, type Id } from "./ids";
import { newDocument } from "./document";
import type {
  AssemblyData,
  ThreeDDocument,
  ExternalPartRef,
  Mate,
  MateKind,
  Placement,
} from "./types";
import { identityPlacement } from "./types";
import type { DynamicsJoint, JointKind } from "./dynamics";
import type { BodyMeta, BodyTransform } from "./materials";
import { namesBody, type NamedBody } from "./body-names";
import { jointChain, SolveChainCycleError } from "./solve-chain";

/** A fresh, empty ASSEMBLY document (no components yet). */
export function newAssemblyDocument(name = "Assembly"): ThreeDDocument {
  const doc = newDocument(name);
  return { ...doc, isAssembly: true, assembly: { mates: [] } };
}


/** Every linked-part component, in timeline order. */
export function assemblyComponents(doc: ThreeDDocument): ExternalPartRef[] {
  const out: ExternalPartRef[] = [];
  for (const f of featureList(doc)) {
    if (f.type === "externalPart") out.push(f);
  }
  return out;
}

/** Add a linked-part component to an assembly (returns the new doc + the created feature). */
export function addExternalPart(
  doc: ThreeDDocument,
  opts: {
    fileId?: string;
    /** The file's path from this document's folder (`parts/Frame.3d.tsx`): what a reader finds it by. */
    path?: string;
    fileName?: string;
    importer?: ExternalPartRef["importer"];
    placement?: Placement;
    name?: string;
  },
): { doc: ThreeDDocument; feature: ExternalPartRef } {
  const feature: ExternalPartRef = {
    id: newId("part"),
    name: opts.name ?? opts.fileName ?? opts.path?.split("/").pop() ?? "Part",
    type: "externalPart",
    ...(opts.fileId ? { fileId: opts.fileId } : {}),
    ...(opts.path ? { path: opts.path } : {}),
    ...(opts.fileName ? { fileName: opts.fileName } : {}),
    importer: opts.importer ?? "3d",
    placement: opts.placement ?? identityPlacement(),
    operation: "new",
  };
  const next: ThreeDDocument = {
    ...addFeature(doc, feature),
    isAssembly: true,
    assembly: doc.assembly ?? { mates: [] },
  };
  return { doc: next, feature };
}

/**
 * Update one component's placement — and for a component HELD BY A PLANAR ASSEMBLY CONSTRAINT, write
 * the three parameters that constraint leaves free instead.
 *
 * This is the third writer of a placed part's pose, and it is TWO gestures: `ConstraintsPanel`'s
 * numeric position/orientation fields, and `solveAssembly`'s write-back for every `externalPart` below.
 * Neither knew about planar mates, so a Solve moved a held footprint off its copper layer and the
 * panel's number fields wrote a pose the next rebuild silently discarded. Projecting here closes both
 * at the one function they already shared — and a mate solver that cannot move a part off its layer
 * plane is the constraint doing its job, not a special case: the planar mate is a CONSTRAINT, and a
 * relaxation is not entitled to violate one because it does not know its name.
 *
 * `projectPoseOntoPlane` reports the out-of-plane residual it discarded; this door has no channel to
 * show it, which is why the DRAG doors return it and this one does not pretend to.
 */
export function setComponentPlacement(
  doc: ThreeDDocument,
  featureId: Id,
  placement: Placement,
): ThreeDDocument {
  const f = doc.features[featureId];
  if (!f || f.type !== "externalPart") return doc;
  const mate = planarMateOf(doc, featureId);
  if (mate) {
    // `documentPlane`, NOT `doc.planes[…]`. A mate may be held on a datum-plane FEATURE that has
    // never been materialised — that is precisely the state W4's generator leaves, it is the plane
    // list `holdComponentOnPlane` offers, and `addPlanarMate`/`applyPlanarMates` resolve it the same
    // way. Reading the raw map here made this door fall through to a RAW placement write for exactly
    // those mates: the pose the next `applyPlanarMates` discards, from the function whose whole
    // purpose is never to write one. Reading `doc.planes` alone is the same defect
    // `model/datum-planes.ts` exists to close, and this was the last place in the model with it.
    const plane = documentPlane(doc, mate.plane);
    // A DANGLING mate is refused by `applyPlanarMates` and named by `unheldComponents`; writing the
    // placement here would be a second answer to a question that already has a refusal.
    if (plane) {
      const projected = projectPoseOntoPlane(plane, placement);
      return setPlanarMateParams(doc, featureId, {
        u: projected.u,
        v: projected.v,
        rotationDeg: projected.rotationDeg,
        side: projected.side,
      });
    }
  }
  return {
    ...doc,
    features: { ...doc.features, [featureId]: { ...f, placement } },
  };
}

/** Remove a component (and any mates that referenced it). */
export function removeComponent(doc: ThreeDDocument, featureId: Id): ThreeDDocument {
  const mates = (doc.assembly?.mates ?? []).filter((m) => m.a !== featureId && m.b !== featureId);
  return {
    ...removeFeature(doc, featureId),
    assembly: { ...(doc.assembly ?? {}), mates },
  };
}

/** Add a mate between two components. */
export function addMate(
  doc: ThreeDDocument,
  opts: {
    kind: MateKind;
    a: Id;
    b: Id;
    axis: Mate["axis"];
    axisB?: Mate["axis"];
    offset?: number;
    distance?: number;
    angle?: number;
  },
): { doc: ThreeDDocument; mate: Mate } {
  const mate: Mate = {
    id: newId("mate"),
    kind: opts.kind,
    a: opts.a,
    b: opts.b,
    axis: opts.axis,
    axisB: opts.axisB,
    offset: opts.kind === "offset" ? (opts.offset ?? 0) : 0,
    distance: opts.kind === "distance" ? (opts.distance ?? 0) : undefined,
    angle: opts.kind === "angle" ? (opts.angle ?? 0) : undefined,
  };
  const assembly: AssemblyData = {
    ...(doc.assembly ?? { mates: [] }),
    mates: [...(doc.assembly?.mates ?? []), mate],
  };
  return { doc: { ...doc, isAssembly: true, assembly }, mate };
}

/** Remove a mate by id. */
export function removeMate(doc: ThreeDDocument, mateId: Id): ThreeDDocument {
  const mates = (doc.assembly?.mates ?? []).filter((m) => m.id !== mateId);
  return { ...doc, assembly: { ...(doc.assembly ?? {}), mates } };
}

// ── 6-DOF constraint relaxation ────────────────────────────────────────────────────────────────────
// Each component is a rigid placement (position + orientation quaternion). A mate contributes a scalar/
// vector positional error and/or a rotational error between the components' chosen local axes; we project
// a small, mass-weighted, damped correction per mate and iterate (Gauss-Seidel). "Least effort": splitting
// each correction by inverse mass minimizes the displacement; damping (`stiffness` < 1) keeps it stable.

type V3 = [number, number, number];
type Quat = [number, number, number, number]; // [x, y, z, w]

/** A component's live pose during a relaxation solve. */
export interface MateSolveState {
  p: V3;
  q: Quat;
}

const EPS = 1e-9;

function localAxis(axis: "X" | "Y" | "Z"): V3 {
  switch (axis) {
    case "X":
      return [1, 0, 0];
    case "Y":
      return [0, 1, 0];
    case "Z":
      return [0, 0, 1];
  }
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const len = (a: V3): number => Math.hypot(a[0], a[1], a[2]);
function normV(a: V3): V3 {
  const l = len(a);
  return l < EPS ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
}

/** Rotate a vector by a quaternion (v' = v + 2w(u×v) + 2u×(u×v), u = q.xyz). */
function qRotate(q: Quat, v: V3): V3 {
  const u: V3 = [q[0], q[1], q[2]];
  const t = cross(u, v);
  const t2: V3 = [2 * t[0], 2 * t[1], 2 * t[2]];
  const c = cross(u, t2);
  return [v[0] + q[3] * t2[0] + c[0], v[1] + q[3] * t2[1] + c[1], v[2] + q[3] * t2[2] + c[2]];
}

/** Hamilton product a·b (both [x,y,z,w]). */
function qMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function qNorm(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return l < EPS ? [0, 0, 0, 1] : [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** Quaternion for a rotation of `angle` rad about a (near-)unit axis. */
function qAxisAngle(axis: V3, angle: number): Quat {
  const k = normV(axis);
  const h = angle / 2;
  const s = Math.sin(h);
  return [k[0] * s, k[1] * s, k[2] * s, Math.cos(h)];
}

/** Any unit vector perpendicular to `d` (for the degenerate anti-parallel rotation case). */
function anyPerp(d: V3): V3 {
  const a: V3 = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return normV(cross(d, a));
}

/** The least rotation that turns unit `from` onto unit `to` (half a turn about a perpendicular when they oppose). */
function qBetween(from: V3, to: V3): Quat {
  const f = normV(from);
  const t = normV(to);
  const c = Math.max(-1, Math.min(1, dot(f, t)));
  const k = cross(f, t);
  if (len(k) < 1e-9) return c > 0 ? [0, 0, 0, 1] : qAxisAngle(anyPerp(f), Math.PI);
  return qAxisAngle(k, Math.acos(c));
}

/** Rotate a body about its own origin by `angle` rad about world axis `k` (position unchanged). */
function rotateBody(s: MateSolveState, k: V3, angle: number): void {
  if (Math.abs(angle) < EPS) return;
  s.q = qNorm(qMul(qAxisAngle(k, angle), s.q));
}

export interface RelaxOptions {
  /** Gauss-Seidel sweeps over all mates (more = closer to convergence). Default 24. */
  iterations?: number;
  /** Per-correction damping in (0, 1]. Lower = gentler/steadier, higher = faster/riskier. Default 0.25. */
  stiffness?: number;
  /** Components pinned immovable this solve (e.g. the part the user is actively dragging). */
  pinned?: Set<Id>;
  /**
   * The joints, resolved to components and in chain order (`jointChain`): each places its moving component after
   * the mates in every sweep, exactly, from the pose of its reference.
   */
  joints?: JointConstraint[];
}

/**
 * A joint as the solver reads it: two frames, one in each component's own space, held together with the joint's free
 * degree at its home value. A frame is a point and a unit direction; the direction of `a`'s frame is turned onto
 * `b`'s, `a` turns `turn` rad about it and slides `slide` mm along it.
 */
export interface JointConstraint {
  id: Id;
  /** The component that moves. */
  a: Id;
  /** The component it moves relative to; absent: the world. */
  b?: Id;
  /** `a`'s frame, in `a`'s own space with its scale applied. */
  pointA: V3;
  dirA: V3;
  /** `b`'s frame, in `b`'s own space with its scale applied (the world's, when there is no `b`). */
  pointB: V3;
  dirB: V3;
  turn: number;
  slide: number;
}

/**
 * Relax component poses toward simultaneous mate satisfaction, mutating `states` in place. Grounding:
 * a component that is only ever a mate's reference (`a`, never `b`) is treated as fixed; components that
 * appear as a dependent (`b`) are movable; anything in `pinned` is fixed for this solve. Returns the ids
 * of mates that could not be applied (a referenced component is absent from `states`).
 */
export function relaxAssembly(
  states: Map<Id, MateSolveState>,
  mates: Mate[],
  opts?: RelaxOptions,
): Id[] {
  const iterations = Math.max(1, opts?.iterations ?? 24);
  const stiffness = Math.min(1, Math.max(0, opts?.stiffness ?? 0.25));
  const pinned = opts?.pinned;

  // Grounding heuristic: only components that are some mate's dependent (`b`) may move.
  const movable = new Set<Id>();
  for (const m of mates) movable.add(m.b);
  const invMass = (id: Id): number => (pinned?.has(id) ? 0 : movable.has(id) ? 1 : 0);

  const unsatisfied = new Set<Id>();

  // Positional projection: drive (pB − pA)·n toward `target` along unit `n`.
  const projScalarAxis = (
    a: MateSolveState,
    b: MateSolveState,
    wa: number,
    wb: number,
    n: V3,
    C: number,
  ) => {
    const wsum = wa + wb;
    if (wsum < EPS || len(n) < EPS) return;
    const corr = (stiffness * C) / wsum;
    b.p = [b.p[0] - wb * corr * n[0], b.p[1] - wb * corr * n[1], b.p[2] - wb * corr * n[2]];
    a.p = [a.p[0] + wa * corr * n[0], a.p[1] + wa * corr * n[1], a.p[2] + wa * corr * n[2]];
  };

  // Vector positional projection: drive an error vector `e` (in world mm) toward zero.
  const projVec = (a: MateSolveState, b: MateSolveState, wa: number, wb: number, e: V3) => {
    const wsum = wa + wb;
    if (wsum < EPS) return;
    const corr = stiffness / wsum;
    b.p = [b.p[0] - wb * corr * e[0], b.p[1] - wb * corr * e[1], b.p[2] - wb * corr * e[2]];
    a.p = [a.p[0] + wa * corr * e[0], a.p[1] + wa * corr * e[1], a.p[2] + wa * corr * e[2]];
  };

  // Rotational projection: drive the angle between B's axis dB and A's axis dA toward `targetAngle`.
  const projAngle = (
    a: MateSolveState,
    b: MateSolveState,
    wa: number,
    wb: number,
    dA: V3,
    dB: V3,
    targetAngle: number,
  ) => {
    const wsum = wa + wb;
    if (wsum < EPS) return;
    const c = Math.max(-1, Math.min(1, dot(dA, dB)));
    const phi = Math.acos(c);
    const cr = cross(dB, dA);
    const s = len(cr);
    const k = s < EPS ? anyPerp(dB) : ([cr[0] / s, cr[1] / s, cr[2] / s] as V3);
    const delta = phi - targetAngle; // rotating dB by +delta about k drives phi → targetAngle
    if (Math.abs(delta) < EPS) return;
    rotateBody(b, k, (stiffness * delta * wb) / wsum);
    rotateBody(a, k, (-stiffness * delta * wa) / wsum);
  };

  const world: MateSolveState = { p: [0, 0, 0], q: [0, 0, 0, 1] };
  const placeByJoint = (j: JointConstraint) => {
    const a = states.get(j.a);
    const b = j.b === undefined ? world : states.get(j.b);
    if (!a || !b || pinned?.has(j.a)) return;
    const axis = normV(qRotate(b.q, j.dirB));
    const origin = add(qRotate(b.q, j.pointB), b.p);
    // At turn 0, `a` keeps its own orientation as drawn relative to `b`, but for the least rotation that brings its
    // frame's direction onto `b`'s; the turn is about `b`'s direction.
    a.q = qNorm(qMul(b.q, qMul(qAxisAngle(j.dirB, j.turn), qBetween(j.dirA, j.dirB))));
    const arm = qRotate(a.q, j.pointA);
    a.p = [origin[0] + j.slide * axis[0] - arm[0], origin[1] + j.slide * axis[1] - arm[1], origin[2] + j.slide * axis[2] - arm[2]];
  };
  for (const j of opts?.joints ?? []) {
    if (!states.has(j.a) || (j.b !== undefined && !states.has(j.b))) unsatisfied.add(j.id);
  }

  for (let it = 0; it < iterations; it++) {
    for (const m of mates) {
      const a = states.get(m.a);
      const b = states.get(m.b);
      if (!a || !b) {
        if (it === 0) unsatisfied.add(m.id);
        continue;
      }
      const wa = invMass(m.a);
      const wb = invMass(m.b);
      if (wa + wb < EPS) continue; // both fixed — nothing to move

      const dA = normV(qRotate(a.q, localAxis(m.axis)));
      const dB = normV(qRotate(b.q, localAxis(m.axisB ?? m.axis)));

      switch (m.kind) {
        case "coincident":
        case "offset": {
          const target = m.kind === "offset" ? (m.offset ?? 0) : 0;
          const C = dot(sub(b.p, a.p), dA) - target;
          projScalarAxis(a, b, wa, wb, dA, C);
          break;
        }
        case "distance": {
          const d = sub(b.p, a.p);
          const L = len(d);
          const n = L < EPS ? dA : ([d[0] / L, d[1] / L, d[2] / L] as V3);
          projScalarAxis(a, b, wa, wb, n, L - (m.distance ?? 0));
          break;
        }
        case "parallel":
          projAngle(a, b, wa, wb, dA, dB, 0);
          break;
        case "perpendicular":
          projAngle(a, b, wa, wb, dA, dB, Math.PI / 2);
          break;
        case "angle":
          projAngle(a, b, wa, wb, dA, dB, m.angle ?? 0);
          break;
        case "concentric": {
          // Rotationally align the axes, then translate B onto A's centerline (remove perpendicular offset).
          projAngle(a, b, wa, wb, dA, dB, 0);
          const r = sub(b.p, a.p);
          const along = dot(r, dA);
          const perp: V3 = [r[0] - along * dA[0], r[1] - along * dA[1], r[2] - along * dA[2]];
          projVec(a, b, wa, wb, perp);
          break;
        }
      }
    }
    for (const j of opts?.joints ?? []) placeByJoint(j);
  }

  return [...unsatisfied];
}


// ── the assembly solve: mates and joints, one solver ────────────────────────────────────────────────

/** A body of a rebuild, as the assembly solver places it: how the document names it, and where it is drawn. */
export interface AssemblyBody extends NamedBody {
  /** The body's centre as drawn: the pivot of the transform the solver gives a body that has none. @unit mm */
  centre?: V3;
}

export interface AssemblySolveOptions extends Omit<RelaxOptions, "joints"> {
  /**
   * The rebuild's bodies, so a joint can name a body that a feature makes (its `<body id>`, a feature of its lineage,
   * its name or its part number, as a check names one). A body is placed by its `bodyMeta` transform. Without them
   * the solver places linked parts only, and a joint that names a body is unsatisfied.
   */
  bodies?: readonly AssemblyBody[];
}

export interface AssemblySolve {
  doc: ThreeDDocument;
  /** The mates and joints that name a component this solve does not have. */
  unsatisfied: Id[];
  /** Why nothing was placed: an over-constrained chain or a joint that cannot be placed, by the joint. */
  refused?: { joint: Id; message: string };
}

/** A component's own space: what scales a point of it before its rotation and translation. */
interface Component {
  kind: "part" | "body";
  scale: V3;
  /** A body's transform pivot, in its own space (unscaled). */
  pivot: V3;
}

/** A joint's turn (rad) and slide (mm) at its home value. */
function homeMotion(j: DynamicsJoint): { turn: number; slide: number } {
  const home = j.home ?? 0;
  switch (j.kind) {
    // A spherical or universal joint has no one value to sit at: it holds `a` as drawn about its anchor.
    case "fixed":
    case "spherical":
    case "universal":
      return { turn: 0, slide: 0 };
    case "prismatic":
      return { turn: 0, slide: home };
    case "cylindrical":
      return { turn: home, slide: j.homeTravel ?? 0 };
    case "screw":
      return { turn: home, slide: ((j.pitch ?? 0) * home) / (2 * Math.PI) };
    default:
      return { turn: home, slide: 0 };
  }
}

/** Why a joint cannot be placed at its home value, or `null`. */
function unplaceable(j: DynamicsJoint): string | null {
  if (j.kind === "screw" && !(typeof j.pitch === "number" && j.pitch > 0)) {
    return `joint "${j.id}" is a screw with no pitch (mm per turn), so its slide at home is not known.`;
  }
  const home = j.home ?? 0;
  const LIMITED: readonly JointKind[] = ["revolute", "prismatic", "cylindrical", "screw", "planar"];
  if (j.limits && LIMITED.includes(j.kind) && (home < j.limits[0] || home > j.limits[1])) {
    return `joint "${j.id}" has its home ${home} outside its limits [${j.limits[0]}, ${j.limits[1]}].`;
  }
  const travel = j.homeTravel ?? 0;
  if (j.kind === "cylindrical" && j.travel && (travel < j.travel[0] || travel > j.travel[1])) {
    return `joint "${j.id}" has its home slide ${travel} mm outside its travel [${j.travel[0]}, ${j.travel[1]}].`;
  }
  return null;
}

const mulV = (a: V3, b: V3): V3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const conj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
const round4 = (v: V3): V3 => v.map((c) => Number(c.toFixed(4)) + 0) as V3;
const samePose = (a: MateSolveState, b: MateSolveState) =>
  a.p.every((c, i) => Math.abs(c - b.p[i]!) < 1e-9) && a.q.every((c, i) => Math.abs(c - b.q[i]!) < 1e-12);

/** The pose and own space of every component the document and the rebuild's bodies hold. */
function assemblyComponentsOf(
  doc: ThreeDDocument,
  bodies: readonly AssemblyBody[],
): { states: Map<Id, MateSolveState>; components: Map<Id, Component> } {
  const states = new Map<Id, MateSolveState>();
  const components = new Map<Id, Component>();
  for (const f of featureList(doc)) {
    if (f.type !== "externalPart") continue;
    const s = f.placement.scale || 1;
    const xyz = f.placement.scaleXYZ ?? [1, 1, 1];
    states.set(f.id, { p: [...f.placement.position] as V3, q: [...f.placement.quaternion] as Quat });
    components.set(f.id, { kind: "part", scale: [s * xyz[0], s * xyz[1], s * xyz[2]], pivot: [0, 0, 0] });
  }
  for (const body of bodies) {
    if (components.has(body.id)) continue;
    const t = doc.bodyMeta?.[body.id]?.transform;
    const s = t?.scale || 1;
    const pivot: V3 = t ? [...t.pivot] : body.centre ? [...body.centre] : [0, 0, 0];
    const q: Quat = t ? [...t.quaternion] : [0, 0, 0, 1];
    // The transform is `R(s(x − pivot)) + position`: as a pose, `R(s x) + p` with p = position − R(s pivot).
    const at: V3 = t ? [...t.position] : pivot;
    const turned = qRotate(q, [s * pivot[0], s * pivot[1], s * pivot[2]]);
    states.set(body.id, { p: sub(at, turned), q });
    components.set(body.id, { kind: "body", scale: [s, s, s], pivot });
  }
  return { states, components };
}

/**
 * The component a joint's name means: a linked part by its id, else the one rebuilt body the document names so
 * (`body-names.ts` `namesBody`). A name that means no body, or several, means none.
 */
function componentNamed(
  name: string,
  doc: ThreeDDocument,
  components: Map<Id, Component>,
  bodies: readonly AssemblyBody[],
): Id | undefined {
  if (components.has(name)) return name;
  const named = bodies.filter((b) => components.get(b.id)?.kind === "body" && namesBody(name, doc, b));
  return named.length === 1 ? named[0]!.id : undefined;
}

/**
 * A point and a direction of the world, in a component's own space (as its features draw it, before its placement).
 * A joint's references are recorded so, which is what lets the solver move the body and the reference move with it.
 */
export function toComponentSpace(
  doc: ThreeDDocument,
  componentId: Id,
  point: V3,
  direction: V3,
): { point: V3; direction: V3 } {
  const part = doc.features[componentId];
  let p: V3 = [0, 0, 0];
  let q: Quat = [0, 0, 0, 1];
  let scale: V3 = [1, 1, 1];
  if (part?.type === "externalPart") {
    const s = part.placement.scale || 1;
    const xyz = part.placement.scaleXYZ ?? [1, 1, 1];
    p = [...part.placement.position];
    q = [...part.placement.quaternion];
    scale = [s * xyz[0], s * xyz[1], s * xyz[2]];
  } else {
    const t = doc.bodyMeta?.[componentId]?.transform;
    if (!t) return { point: [...point], direction: normV(direction) };
    const s = t.scale || 1;
    q = [...t.quaternion];
    p = sub(t.position, qRotate(q, [s * t.pivot[0], s * t.pivot[1], s * t.pivot[2]]));
    scale = [s, s, s];
  }
  const local = qRotate(conj(q), sub(point, p));
  return {
    point: [local[0] / scale[0], local[1] / scale[1], local[2] / scale[2]],
    direction: normV(qRotate(conj(q), direction)),
  };
}

/**
 * SOLVE THE ASSEMBLY: place every component the mates and the joints move, and write the placements back.
 *
 * Mates relax (above). Each joint is a mate whose free degree sits at its `home`: its two frames are held together,
 * `a` turned `home` about the axis (a revolute, cylindrical, screw or planar joint) or slid `home` along it (a
 * prismatic joint); a cylindrical joint also slides `homeTravel`, a screw `pitch` × home / 2π; a fixed, spherical or
 * universal joint holds `a` as drawn about the anchor. A side's frame is its reference (`refA`, `refB`) in that body's own space;
 * when both sides have a face, the two faces meet (`a`'s direction is turned against `b`'s), as two picked faces of
 * an assembly do. A side with no reference binds the joint's `anchor` and `axis` in that body as drawn.
 *
 * A joint with both references gets its `anchor` and `axis` written where the solve puts them, so the simulation
 * (`sim/compile.ts`) and the checks read the joint where its bodies are.
 *
 * Refused, with the document unchanged and the joint named: an over-constrained chain (`jointChain`), a screw with
 * no pitch, a home outside the joint's limits. A mate or joint naming a component the solve does not have is listed
 * in `unsatisfied`, never silent.
 */
export function solveAssembly(doc: ThreeDDocument, opts?: AssemblySolveOptions): AssemblySolve {
  const mates = doc.assembly?.mates ?? [];
  const joints = doc.dynamics?.joints ?? [];
  if (!mates.length && !joints.length) return { doc, unsatisfied: [] };
  const bodies = opts?.bodies ?? [];
  const { states, components } = assemblyComponentsOf(doc, bodies);

  const unsatisfied: Id[] = [];
  const constraints: (JointConstraint & { joint: DynamicsJoint })[] = [];
  for (const j of joints) {
    const why = unplaceable(j);
    if (why) return { doc, unsatisfied: [], refused: { joint: j.id, message: why } };
    const a = componentNamed(j.a, doc, components, bodies);
    const b = j.b === undefined ? undefined : componentNamed(j.b, doc, components, bodies);
    if (!a || (j.b !== undefined && !b)) {
      unsatisfied.push(j.id);
      continue;
    }
    const scaleA = components.get(a)!.scale;
    const scaleB = b ? components.get(b)!.scale : ([1, 1, 1] as V3);
    const axis = normV((j.axis ?? [0, 0, 1]) as V3);
    const meet = !!(j.refA && j.refB);
    const dirA = normV((j.refA?.direction ?? axis) as V3);
    constraints.push({
      id: j.id,
      a,
      ...(b ? { b } : {}),
      pointA: mulV(scaleA, (j.refA?.point ?? j.anchor) as V3),
      dirA: meet ? [-dirA[0], -dirA[1], -dirA[2]] : dirA,
      pointB: mulV(scaleB, (j.refB?.point ?? j.anchor) as V3),
      dirB: normV((j.refB?.direction ?? axis) as V3),
      ...homeMotion(j),
      joint: j,
    });
  }

  let chain: typeof constraints;
  try {
    chain = jointChain(constraints, mates);
  } catch (e) {
    if (e instanceof SolveChainCycleError) return { doc, unsatisfied: [], refused: { joint: e.path[0]!, message: e.message } };
    throw e;
  }

  const before = new Map([...states].map(([id, s]) => [id, { p: [...s.p] as V3, q: [...s.q] as Quat }]));
  unsatisfied.push(
    ...relaxAssembly(states, mates, {
      iterations: opts?.iterations ?? 24,
      stiffness: opts?.stiffness ?? 0.3,
      pinned: opts?.pinned,
      joints: chain,
    }).filter((id) => !unsatisfied.includes(id)),
  );

  let cur = doc;
  for (const [id, st] of states) {
    if (samePose(st, before.get(id)!)) continue;
    const c = components.get(id)!;
    const f = cur.features[id];
    if (c.kind === "part" && f?.type === "externalPart") {
      cur = setComponentPlacement(cur, id, { ...f.placement, position: st.p, quaternion: st.q });
      continue;
    }
    const s = c.scale[0];
    const transform: BodyTransform = {
      position: add(st.p, qRotate(st.q, [s * c.pivot[0], s * c.pivot[1], s * c.pivot[2]])),
      quaternion: st.q,
      scale: s,
      pivot: c.pivot,
    };
    const meta: BodyMeta = { ...cur.bodyMeta?.[id], transform };
    cur = { ...cur, bodyMeta: { ...cur.bodyMeta, [id]: meta } };
  }

  // Where two faces meet is where the joint is: its anchor and axis follow the bodies.
  let moved = false;
  const placedJoints = joints.map((j) => {
    const c = chain.find((x) => x.id === j.id);
    if (!c || !j.refA || !j.refB) return j;
    const ref = c.b === undefined ? { p: [0, 0, 0] as V3, q: [0, 0, 0, 1] as Quat } : states.get(c.b)!;
    const anchor = round4(add(qRotate(ref.q, c.pointB), ref.p));
    const axis = round4(normV(qRotate(ref.q, c.dirB)));
    if (anchor.every((v, i) => v === j.anchor[i]) && j.axis && axis.every((v, i) => v === j.axis![i])) return j;
    moved = true;
    return { ...j, anchor, axis };
  });
  if (moved) cur = { ...cur, dynamics: { ...cur.dynamics, joints: placedJoints } };
  return { doc: cur, unsatisfied };
}
