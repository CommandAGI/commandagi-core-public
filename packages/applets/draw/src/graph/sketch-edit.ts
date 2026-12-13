// Draw 2D op-graph — editing a SKETCH node from a SPEC: the agent's (and the SDK's) way in.
//
// The editor edits a sketch with pointer gestures (`../ui/sketchTools.ts`); an agent cannot point, so it
// describes entities and constraints by value and by reference, and this turns the description into the
// same graphics edits (`insertPoint`, `insertLine`, …, `deleteEntity`) the editor makes. Pure and
// server-safe: it runs in the api Worker, which has no solver, so it edits STRUCTURE and validates
// against the kind declarations (graphics' `constraintOperandsFor`); the solve that follows runs where
// PlaneGCS is (Draw's eval Lambda, `/solve`).
//
// ANGLES ARE DEGREES at this boundary and radians in the model, and the conversion happens here, once.
// An agent writing `value: 90` for a right angle is the natural reading; a model storing radians is
// graphics' contract. Lengths are sketch units (the node's `unit`, default mm).

import type { OpGraph } from "@commandagi/document/graph/types";
import { constraintKind, type ConstraintKind } from "@commandagi/2d-core/geometry/constraints";
import {
  constraintOperandsFor,
  deleteEntity,
  insertArc,
  insertCircle,
  insertLine,
  insertPoint,
  insertSpline,
  measureConstraint,
  newSketchId,
  sketchProblems,
  type Sketch,
  type SketchId,
} from "@commandagi/2d-core/sketch";
import { setLiterals } from "@commandagi/document/graph/mutate";
import { appendLayer } from "./document.js";
import { cloneSketch, isSketchUnit, readSketch, SKETCH_NODE_TYPE, type SketchUnit } from "./sketch.js";

import { literals } from "@commandagi/document/graph";
/** A point operand: an existing id or `ref`, or coordinates for a new point. */
export type SketchPointRef = string | { x: number; y: number } | readonly [number, number];

interface EntityCommon {
  /** A name later operands in the same edit can use instead of the generated id. */
  ref?: string;
  construction?: boolean;
}

export type SketchEntitySpec =
  | (EntityCommon & { kind: "point"; x: number; y: number; fixed?: boolean })
  | (EntityCommon & { kind: "line"; from: SketchPointRef; to: SketchPointRef })
  /** Consecutive lines sharing endpoints; `closed` joins the last to the first. Refs: `<ref>.p<i>`, `<ref>.l<i>`. */
  | (EntityCommon & { kind: "polyline"; points: SketchPointRef[]; closed?: boolean })
  /**
   * An axis-aligned rectangle as four lines with horizontal/vertical constraints — the sketcher's
   * rectangle. `x, y` is the lower-left corner (Y up). Refs: `<ref>.p0..p3` (CCW from lower-left),
   * `<ref>.l0..l3` (bottom, right, top, left).
   */
  | (EntityCommon & { kind: "rect"; x: number; y: number; w: number; h: number })
  | (EntityCommon & { kind: "circle"; center: SketchPointRef; radius: number })
  /** CCW from `start` to `end` about `center`; the radius is |start - center|. */
  | (EntityCommon & { kind: "arc"; center: SketchPointRef; start: SketchPointRef; end: SketchPointRef })
  | (EntityCommon & { kind: "spline"; points: SketchPointRef[]; closed?: boolean });

export interface SketchConstraintSpec {
  ref?: string;
  kind: ConstraintKind;
  /** Ids or refs, in ANY order — they are matched to the kind's operands. One line suffices for a
   *  point-to-point dimension (its endpoints). */
  entities: string[];
  /** Lengths in sketch units; `angle` in DEGREES. Omitted for a dimension: the current geometry's. */
  value?: number;
  /** A driven (reference) dimension: measured and shown, never solved. */
  reference?: boolean;
}

export interface SketchSetSpec {
  id: string;
  /** For a dimension: lengths in sketch units, `angle` in degrees. */
  value?: number;
  reference?: boolean;
  construction?: boolean;
  /** A point only. */
  fixed?: boolean;
  /** A point only: move it (the solve then settles everything attached). */
  x?: number;
  y?: number;
}

export interface SketchEditSpec {
  add?: SketchEntitySpec[];
  constrain?: SketchConstraintSpec[];
  set?: SketchSetSpec[];
  remove?: string[];
}

export interface SketchEditOutcome {
  sketch: Sketch;
  /** Every `ref` the edit named → the id it resolved to (with `.p<i>`/`.l<i>` for compound entities). */
  ids: Record<string, SketchId>;
  /** What was refused, one sentence each. Everything else was applied. */
  errors: string[];
}

const DEG = Math.PI / 180;
const isAngle = (kind: string): boolean => kind === "angle" || kind === "axisAngle";

/**
 * Apply `spec` to a COPY of `input`, in the order remove → add → constrain → set. Refuses per item (an
 * unknown ref, a constraint the kind does not take, a dimension on degenerate geometry) and applies the
 * rest, so an agent sees every problem at once instead of one per round trip.
 */
export function applySketchEdit(input: Sketch, spec: SketchEditSpec): SketchEditOutcome {
  const sketch = cloneSketch(input);
  const ids: Record<string, SketchId> = {};
  const errors: string[] = [];
  const resolve = (idOrRef: string): SketchId | null => {
    const id = ids[idOrRef] ?? idOrRef;
    return sketch.points[id] || sketch.segments[id] || sketch.constraints[id] ? id : null;
  };
  const name = (ref: string | undefined, id: SketchId) => {
    if (ref) ids[ref] = id;
  };

  for (const r of spec.remove ?? []) {
    const id = resolve(r);
    if (!id) errors.push(`remove: "${r}" is not an entity of this sketch`);
    else deleteEntity(sketch, id);
  }

  const point = (p: SketchPointRef, what: string, construction?: boolean): SketchId | null => {
    if (typeof p === "string") {
      const id = resolve(p);
      if (!id || !sketch.points[id]) {
        errors.push(`${what}: "${p}" is not a point of this sketch`);
        return null;
      }
      return id;
    }
    const [x, y] = Array.isArray(p) ? p : [(p as { x: number }).x, (p as { y: number }).y];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      errors.push(`${what}: a point needs finite x and y`);
      return null;
    }
    const id = insertPoint(sketch, x!, y!);
    if (construction) sketch.points[id]!.construction = true;
    return id;
  };
  const markConstruction = (segId: SketchId, on?: boolean) => {
    if (on) sketch.segments[segId]!.construction = true;
  };

  (spec.add ?? []).forEach((e, i) => {
    const what = `add[${i}] ${e.kind}`;
    switch (e.kind) {
      case "point": {
        const id = point({ x: e.x, y: e.y }, what, e.construction);
        if (id && e.fixed) sketch.points[id]!.fixed = true;
        if (id) name(e.ref, id);
        return;
      }
      case "line": {
        const a = point(e.from, what, e.construction);
        const b = point(e.to, what, e.construction);
        if (!a || !b) return;
        if (a === b) return void errors.push(`${what}: both ends are the same point`);
        const id = insertLine(sketch, a, b);
        markConstruction(id, e.construction);
        name(e.ref, id);
        return;
      }
      case "polyline":
      case "spline": {
        if (e.points.length < 2) return void errors.push(`${what}: needs at least two points`);
        const pts = e.points.map((p, j) => point(p, `${what} point ${j}`, e.construction));
        if (pts.some((p) => !p)) return;
        const pids = pts as SketchId[];
        pids.forEach((p, j) => e.ref && (ids[`${e.ref}.p${j}`] = p));
        if (e.kind === "spline") {
          const id = insertSpline(sketch, pids, !!e.closed);
          markConstruction(id, e.construction);
          name(e.ref, id);
          return;
        }
        const n = e.closed ? pids.length : pids.length - 1;
        for (let j = 0; j < n; j++) {
          const id = insertLine(sketch, pids[j]!, pids[(j + 1) % pids.length]!);
          markConstruction(id, e.construction);
          if (e.ref) ids[`${e.ref}.l${j}`] = id;
        }
        return;
      }
      case "rect": {
        if (!(e.w > 0 && e.h > 0)) return void errors.push(`${what}: w and h must be positive`);
        const corners = [
          [e.x, e.y],
          [e.x + e.w, e.y],
          [e.x + e.w, e.y + e.h],
          [e.x, e.y + e.h],
        ] as const;
        const pids = corners.map(([x, y]) => point({ x, y }, what, e.construction)!);
        const lines = pids.map((a, j) => insertLine(sketch, a, pids[(j + 1) % 4]!));
        lines.forEach((l, j) => {
          markConstruction(l, e.construction);
          const cid = newSketchId("c");
          sketch.constraints[cid] = { id: cid, kind: j % 2 === 0 ? "horizontal" : "vertical", entities: [l] };
          sketch.constraintOrder.push(cid);
        });
        if (e.ref) {
          pids.forEach((p, j) => (ids[`${e.ref}.p${j}`] = p));
          lines.forEach((l, j) => (ids[`${e.ref}.l${j}`] = l));
        }
        return;
      }
      case "circle": {
        if (!(e.radius > 0)) return void errors.push(`${what}: radius must be positive`);
        const c = point(e.center, what, true);
        if (!c) return;
        const id = insertCircle(sketch, c, e.radius);
        markConstruction(id, e.construction);
        name(e.ref, id);
        if (e.ref) ids[`${e.ref}.center`] = c;
        return;
      }
      case "arc": {
        const c = point(e.center, what, true);
        const a = point(e.start, what, e.construction);
        const b = point(e.end, what, e.construction);
        if (!c || !a || !b) return;
        const pc = sketch.points[c]!;
        const pa = sketch.points[a]!;
        const r = Math.hypot(pa.x - pc.x, pa.y - pc.y);
        if (!(r > 0)) return void errors.push(`${what}: start coincides with the centre`);
        const id = insertArc(sketch, c, a, b, r);
        markConstruction(id, e.construction);
        name(e.ref, id);
        if (e.ref) Object.assign(ids, { [`${e.ref}.center`]: c, [`${e.ref}.start`]: a, [`${e.ref}.end`]: b });
        return;
      }
      default:
        errors.push(`add[${i}]: unknown entity kind "${String((e as { kind?: unknown }).kind)}"`);
    }
  });

  (spec.constrain ?? []).forEach((c, i) => {
    const what = `constrain[${i}] ${c.kind}`;
    const def = constraintKind(c.kind);
    if (!def) return void errors.push(`${what}: unknown constraint kind`);
    const resolved: SketchId[] = [];
    for (const e of c.entities) {
      const id = resolve(e);
      if (!id || sketch.constraints[id]) return void errors.push(`${what}: "${e}" is not a point or segment of this sketch`);
      resolved.push(id);
    }
    const operands = constraintOperandsFor(sketch, c.kind, resolved);
    if (!operands) {
      const kinds = resolved.map((id) => (sketch.points[id] ? "point" : sketch.segments[id]!.type)).join(", ");
      return void errors.push(`${what}: takes ${def.operands.join(", ")}, and was given ${kinds || "nothing"}`);
    }
    let value: number | undefined;
    if (def.value !== null) {
      value = c.value !== undefined ? (isAngle(c.kind) ? c.value * DEG : c.value) : (measureConstraint(sketch, c.kind, operands) ?? undefined);
      if (value === undefined || !Number.isFinite(value)) return void errors.push(`${what}: needs a value, and the geometry gives none to measure`);
    } else if (c.value !== undefined || c.reference) {
      return void errors.push(`${what}: a geometric constraint carries no value and cannot be a reference`);
    }
    const id = newSketchId("c");
    sketch.constraints[id] = {
      id,
      kind: c.kind,
      entities: operands,
      ...(value !== undefined ? { value } : {}),
      ...(c.reference ? { reference: true } : {}),
    };
    sketch.constraintOrder.push(id);
    name(c.ref, id);
  });

  (spec.set ?? []).forEach((s, i) => {
    const id = resolve(s.id);
    const what = `set[${i}] "${s.id}"`;
    if (!id) return void errors.push(`${what}: not an entity of this sketch`);
    const c = sketch.constraints[id];
    const p = sketch.points[id];
    const seg = sketch.segments[id];
    if (s.value !== undefined || s.reference !== undefined) {
      const def = c ? constraintKind(c.kind) : null;
      if (!c || !def || def.value === null) errors.push(`${what}: value/reference apply to a dimension only`);
      else {
        if (s.value !== undefined) c.value = isAngle(c.kind) ? s.value * DEG : s.value;
        if (s.reference !== undefined) {
          if (s.reference) c.reference = true;
          else delete c.reference;
        }
      }
    }
    if (s.construction !== undefined) {
      const target = seg ?? p;
      if (!target) errors.push(`${what}: construction applies to a point or segment`);
      else if (s.construction) target.construction = true;
      else delete target.construction;
    }
    if (s.fixed !== undefined || s.x !== undefined || s.y !== undefined) {
      if (!p) errors.push(`${what}: fixed/x/y apply to a point only`);
      else {
        if (s.fixed !== undefined) p.fixed = s.fixed;
        if (s.x !== undefined) p.x = s.x;
        if (s.y !== undefined) p.y = s.y;
      }
    }
  });

  return { sketch, ids, errors };
}

/** Placement for a NEW sketch node, all optional. */
export interface SketchNodePlacementSpec {
  x?: number;
  y?: number;
  unit?: SketchUnit;
  drawingScale?: number;
  strokeColor?: string;
  strokeWidth?: number;
  fill?: string | null;
  annotations?: boolean;
  name?: string;
}

/**
 * Edit a sketch NODE in a Draw graph: an existing one (`nodeId`), or a new one appended to a page
 * (`create`, wired into the page's composite exactly as `appendLayer` wires every agent-made node).
 * Structural only — the caller solves (`solveSketchNode`) where a backend exists.
 */
export function editSketchNode(
  graph: OpGraph,
  args: { nodeId?: string; create?: SketchNodePlacementSpec; targetCompositeId?: string; edit: SketchEditSpec },
): { graph: OpGraph; nodeId: string; ids: Record<string, SketchId>; errors: string[] } {
  let g = graph;
  let nodeId = args.nodeId;
  if (nodeId) {
    const node = g.nodes[nodeId];
    if (!node || node.type !== SKETCH_NODE_TYPE) {
      return { graph, nodeId, ids: {}, errors: [`"${nodeId}" is not a sketch node`] };
    }
  } else {
    const c = args.create ?? {};
    const params: Record<string, unknown> = {
      ...(typeof c.x === "number" ? { x: c.x } : {}),
      ...(typeof c.y === "number" ? { y: c.y } : {}),
      ...(isSketchUnit(c.unit) ? { unit: c.unit } : {}),
      ...(typeof c.drawingScale === "number" && c.drawingScale > 0 ? { drawingScale: c.drawingScale } : {}),
      ...(typeof c.strokeColor === "string" ? { strokeColor: c.strokeColor } : {}),
      ...(typeof c.strokeWidth === "number" ? { strokeWidth: c.strokeWidth } : {}),
      ...(typeof c.fill === "string" || c.fill === null ? { fill: c.fill ?? "" } : {}),
      ...(typeof c.annotations === "boolean" ? { annotations: c.annotations } : {}),
    };
    const added = appendLayer(g, SKETCH_NODE_TYPE, params, undefined, args.targetCompositeId);
    g = added.graph;
    nodeId = added.id;
    if (c.name) g = { ...g, nodes: { ...g.nodes, [nodeId]: { ...g.nodes[nodeId]!, label: c.name } } };
  }
  const out = applySketchEdit(readSketch(literals(g.nodes[nodeId]).sketch), args.edit);
  return { graph: setLiterals(g, nodeId, { sketch: out.sketch }), nodeId, ids: out.ids, errors: out.errors };
}

/**
 * A sketch as an agent reads it: entities, constraints (angles in degrees), the last solve's state, and
 * `problems` — graphics' `sketchProblems`, the structural defects found without a solver.
 */
export function describeSketch(sketch: Sketch): {
  points: { id: string; x: number; y: number; fixed?: boolean; construction?: boolean }[];
  segments: Record<string, unknown>[];
  constraints: { id: string; kind: string; entities: string[]; value?: number; reference?: boolean }[];
  solveStatus?: string;
  dof?: number;
  problems: string[];
} {
  return {
    problems: sketchProblems(sketch),
    points: sketch.pointOrder.flatMap((id) => {
      const p = sketch.points[id];
      return p ? [{ id, x: p.x, y: p.y, ...(p.fixed ? { fixed: true } : {}), ...(p.construction ? { construction: true } : {}) }] : [];
    }),
    segments: sketch.segmentOrder.flatMap((id) => {
      const s = sketch.segments[id];
      return s ? [{ ...s }] : [];
    }),
    constraints: sketch.constraintOrder.flatMap((id) => {
      const c = sketch.constraints[id];
      if (!c) return [];
      const value = c.value === undefined ? undefined : isAngle(c.kind) ? c.value / DEG : c.value;
      return [{ id, kind: c.kind, entities: [...c.entities], ...(value !== undefined ? { value } : {}), ...(c.reference ? { reference: true } : {}) }];
    }),
    ...(sketch.solveStatus ? { solveStatus: sketch.solveStatus } : {}),
    ...(sketch.dof !== undefined ? { dof: sketch.dof } : {}),
  };
}
