/**
 * ThreeDDocument + dynamics  →  MuJoCo MJCF (XML) compiler.
 *
 * PURE, dependency-free, deterministic. No OCC kernel, no three.js, no DOM, no `window` — this
 * module never tessellates geometry itself. The caller supplies each simulated body's collision
 * mesh + centre-of-mass (the web caller meshes via OCC / reads meshBody arrays; a backend caller
 * supplies its own), and this compiler folds the document's {@link DynamicsSpec} over those meshes
 * into a well-formed MJCF string that EXTERNAL MuJoCo tooling can load and step.
 *
 * NOT a backend of ours. This header used to call it "the bridge for the heavy / robotics tier",
 * running "CPU-first (OSMesa), GPU optional" — a tier that was CUT. There is no MuJoCo runtime in this
 * platform: the one engine (runtime/adapters/sim-engine.js: Rapier + PBD + shape-matching) runs every simulation, and
 * MJCF survives solely as an export/interop format for handing a design to somebody else's tools.
 * Rapier does the articulated actuators and the exact contact here. See docs/architecture/platform/SIMULATION.md §3b.
 *
 * UNITS. The 3D document is in MILLIMETRES; MJCF is in METRES. Every length is converted mm → m (× 0.001). MuJoCo quaternions are `w x y z`.
 *
 * SOLVERS. Only `rigid` is MuJoCo-native. A binding on any other solver (soft/cloth/particles/
 * fluid/molecular/field) is NOT dropped: it is emitted as a rigid convex approximation carrying an
 * XML comment that names the intended solver (those run in the JS / other-solver tier, not MuJoCo).
 */

import type {
  ThreeDDocument,
  DynamicsBinding,
  DynamicsJoint,
  DynamicsSolver,
  Vec3,
} from "@commandagi/3d-core/types";
import { environmentForDocument } from "@commandagi/3d-core/environment";

// ============================================================================
// Public API
// ============================================================================

export interface BodyMeshInput {
  /** The feature this body came from. */
  featureId: string;
  /** Rebuild body id. */
  bodyId: string;
  /** Convex-ish collision geometry as a triangle mesh (mm). Vertices interleaved xyz. */
  vertices: number[];
  indices: number[];
  /** World center of mass (mm). */
  center: [number, number, number];
}

export interface MjcfOptions {
  /** Provide each body's collision mesh + com. */
  bodies: BodyMeshInput[];
}

/** Compile a {@link ThreeDDocument} + its dynamics into an MJCF XML string (lengths converted mm→m). */
export function documentToMjcf(doc: ThreeDDocument, opts: MjcfOptions): string {
  const dyn = doc.dynamics ?? {};
  const bindings = dyn.bindings ?? [];
  const joints = dyn.joints ?? [];

  // --- Which meshes actually simulate -------------------------------------
  const bindingByFeature = new Map<string, DynamicsBinding>();
  for (const b of bindings) bindingByFeature.set(b.feature, b);

  let simMeshes: BodyMeshInput[];
  if (bindings.length > 0) {
    const feats = new Set(bindings.filter((b) => b.enabled !== false).map((b) => b.feature));
    simMeshes = opts.bodies.filter((m) => feats.has(m.featureId));
  } else {
    // No explicit bindings: every body is a rigid dynamic body, iff rigid is enabled (or unspecified).
    const rigidEnabled = !dyn.enabled || dyn.enabled.length === 0 || dyn.enabled.includes("rigid");
    simMeshes = rigidEnabled ? opts.bodies.slice() : [];
  }

  // First mesh per feature — the representative body joints/nesting attach to.
  const firstMeshByFeature = new Map<string, BodyMeshInput>();
  for (const m of simMeshes)
    if (!firstMeshByFeature.has(m.featureId)) firstMeshByFeature.set(m.featureId, m);

  // --- Articulation topology ----------------------------------------------
  // Nested (revolute, prismatic, cylindrical, planar, screw, spherical, universal) joints build a body tree; `fixed` becomes an <equality> weld.
  const parentOfMesh = new Map<string, { joint: DynamicsJoint; parentBodyId: string }>();
  const worldJointOfMesh = new Map<string, DynamicsJoint>();
  const childrenOfMesh = new Map<string, { joint: DynamicsJoint; childBodyId: string }[]>();
  const weldPairs: { a: string; b: string; joint: DynamicsJoint }[] = [];
  const usedJoints: DynamicsJoint[] = [];

  for (const j of joints) {
    const meshA = firstMeshByFeature.get(j.a);
    if (!meshA) continue; // body A must be simulated
    if (j.kind === "fixed") {
      const meshB = j.b ? firstMeshByFeature.get(j.b) : undefined;
      if (meshB) {
        weldPairs.push({ a: bodyName(meshA), b: bodyName(meshB), joint: j });
        usedJoints.push(j);
      }
      continue;
    }
    if (j.b) {
      const meshB = firstMeshByFeature.get(j.b);
      if (!meshB) continue; // both bodies must be simulated to nest them
      // Body B is articulated to (nested under) body A.
      parentOfMesh.set(meshB.bodyId, { joint: j, parentBodyId: meshA.bodyId });
      const kids = childrenOfMesh.get(meshA.bodyId) ?? [];
      kids.push({ joint: j, childBodyId: meshB.bodyId });
      childrenOfMesh.set(meshA.bodyId, kids);
      usedJoints.push(j);
    } else {
      // Jointed to the world — the joint lives on body A directly (replaces its freejoint).
      worldJointOfMesh.set(meshA.bodyId, j);
      usedJoints.push(j);
    }
  }

  // ============================================================================
  // Assemble the document
  // ============================================================================

  const timestep = num(dyn.timestep, 0.004);
  const gravity: Vec3 = environmentForDocument(doc).gravityMps2;

  const out: string[] = [];
  out.push(`<?xml version="1.0" encoding="utf-8"?>`);
  out.push(`<mujoco model="${esc(safeName(doc.name, "design"))}">`);

  // --- <option> -----------------------------------------------------------
  out.push(
    `  <option timestep="${fmt(timestep)}" gravity="${vec(gravity)}" integrator="implicitfast"/>`,
  );
  out.push(`  <compiler angle="radian" autolimits="true"/>`);

  // --- <asset>: one convex mesh per body + a couple of default materials ---
  out.push(`  <asset>`);
  out.push(`    <material name="body" rgba="0.62 0.66 0.72 1" reflectance="0.1"/>`);
  out.push(`    <material name="ground" rgba="0.55 0.56 0.58 1" reflectance="0.05"/>`);
  for (const m of simMeshes) {
    // MuJoCo builds a convex collider from a vertex soup — no faces needed for the convex hull.
    out.push(`    <mesh name="${meshAssetName(m)}" vertex="${vec(m.vertices, MM2M)}"/>`);
  }
  out.push(`  </asset>`);

  // --- <worldbody> --------------------------------------------------------
  out.push(`  <worldbody>`);
  out.push(
    `    <light name="sun" directional="true" pos="0 0 10" dir="-0.3 -0.4 -1" diffuse="0.85 0.85 0.85"/>`,
  );

  if (dyn.ground?.enabled) {
    const gz = num(dyn.ground.z, 0) * MM2M;
    const gf = num(dyn.ground.friction, 1.0);
    out.push(
      `    <geom type="plane" name="ground" pos="0 0 ${fmt(gz)}" size="0 0 1" ` +
        `material="ground" friction="${fmt(gf)} 0.005 0.0001" condim="3"/>`,
    );
  }

  // Roots = simulated meshes that are not nested under another body.
  const roots = simMeshes.filter((m) => !parentOfMesh.has(m.bodyId));
  const ctx: RenderCtx = {
    bindingByFeature,
    parentOfMesh,
    worldJointOfMesh,
    childrenOfMesh,
    meshById: indexById(simMeshes),
  };
  for (const m of roots) renderBody(out, m, undefined, ctx, "    ");

  out.push(`  </worldbody>`);

  // --- <equality>: fixed joints → welds; a screw's slide follows its turn ---
  const screws = usedJoints.filter((j) => j.kind === "screw");
  if (weldPairs.length > 0 || screws.length > 0) {
    out.push(`  <equality>`);
    for (const j of screws) {
      // slide (m) = pitch (mm per turn) × turn (rad) / 2π. A screw with no pitch has no coupling: it is named.
      if (!j.pitch) throw new Error(`joint ${j.id}: a screw joint needs its pitch (mm per turn)`);
      out.push(`    <joint name="screw_${safeName(j.id, "j")}" joint1="${jointName(j)}_slide" joint2="${jointName(j)}_turn" polycoef="0 ${fmt((j.pitch * MM2M) / (2 * Math.PI))} 0 0 0"/>`);
    }
    for (const w of weldPairs) {
      out.push(
        `    <!-- fixed joint ${esc(w.joint.id)} -->` +
          `<weld name="weld_${safeName(w.joint.id, "j")}" body1="${esc(w.a)}" body2="${esc(w.b)}"/>`,
      );
    }
    out.push(`  </equality>`);
  }

  // --- <actuator>: driven joints ------------------------------------------
  const actuators = usedJoints.map(actuatorElement).filter((s) => s.length > 0);
  if (actuators.length > 0) {
    out.push(`  <actuator>`);
    for (const a of actuators) out.push(`    ${a}`);
    out.push(`  </actuator>`);
  }

  out.push(`</mujoco>`);
  return out.join("\n") + "\n";
}

// ============================================================================
// Body rendering
// ============================================================================

interface RenderCtx {
  bindingByFeature: Map<string, DynamicsBinding>;
  parentOfMesh: Map<string, { joint: DynamicsJoint; parentBodyId: string }>;
  worldJointOfMesh: Map<string, DynamicsJoint>;
  childrenOfMesh: Map<string, { joint: DynamicsJoint; childBodyId: string }[]>;
  meshById: Map<string, BodyMeshInput>;
}

function renderBody(
  out: string[],
  mesh: BodyMeshInput,
  parentCenterMm: [number, number, number] | undefined,
  ctx: RenderCtx,
  indent: string,
): void {
  const binding = ctx.bindingByFeature.get(mesh.featureId);
  const solver: DynamicsSolver = binding?.solver ?? "rigid";
  const fixed = binding?.fixed ?? false;

  // Body pos is relative to its parent's frame (parent origin sits at the parent's com).
  const localPos: Vec3 = parentCenterMm
    ? [
        mesh.center[0] - parentCenterMm[0],
        mesh.center[1] - parentCenterMm[1],
        mesh.center[2] - parentCenterMm[2],
      ]
    : [mesh.center[0], mesh.center[1], mesh.center[2]];

  if (solver !== "rigid") {
    out.push(
      `${indent}<!-- solver "${esc(solver)}" is not MuJoCo-native; emitted as a rigid convex ` +
        `approximation (the real ${esc(solver)} solve runs in the JS/other-solver tier) -->`,
    );
  }

  out.push(`${indent}<body name="${esc(bodyName(mesh))}" pos="${vec(localPos, MM2M)}">`);

  // --- joint / freejoint ---
  const nested = ctx.parentOfMesh.get(mesh.bodyId);
  const worldJoint = ctx.worldJointOfMesh.get(mesh.bodyId);
  if (nested) {
    out.push(`${indent}  ${jointElements(nested.joint, mesh.center)}`);
  } else if (worldJoint) {
    out.push(`${indent}  ${jointElements(worldJoint, mesh.center)}`);
  } else if (!fixed) {
    out.push(`${indent}  <freejoint/>`);
  }
  // fixed & not jointed → no joint element → a static body.

  // --- geom ---
  const massAttr =
    binding?.mass != null
      ? ` mass="${fmt(binding.mass)}"`
      : binding?.density != null
        ? ` density="${fmt(binding.density)}"`
        : "";
  const frAttr =
    binding?.friction != null ? ` friction="${fmt(binding.friction)} 0.005 0.0001"` : "";
  out.push(
    `${indent}  <geom type="mesh" mesh="${meshAssetName(mesh)}" material="body"${massAttr}${frAttr} condim="3"/>`,
  );

  // --- children (articulated sub-bodies) ---
  const kids = ctx.childrenOfMesh.get(mesh.bodyId) ?? [];
  for (const k of kids) {
    const child = ctx.meshById.get(k.childBodyId);
    if (child) renderBody(out, child, mesh.center, ctx, indent + "  ");
  }

  out.push(`${indent}</body>`);
}

// ============================================================================
// Joints + actuators
// ============================================================================

function jointName(j: DynamicsJoint): string {
  return `jnt_${safeName(j.id, "j")}`;
}

/**
 * The joint name an actuator drives: a universal joint's first hinge, the turn of a cylindrical, planar or screw
 * joint.
 */
function actuatorJointName(j: DynamicsJoint): string {
  if (j.kind === "universal") return `${jointName(j)}_u0`;
  return j.kind === "cylindrical" || j.kind === "planar" || j.kind === "screw" ? `${jointName(j)}_turn` : jointName(j);
}

/** A `range` in metres from limits in millimetres. */
function lengthRange(limits: [number, number] | undefined): string {
  return limits ? ` limited="true" range="${fmt(limits[0] * MM2M)} ${fmt(limits[1] * MM2M)}"` : "";
}

function jointElements(j: DynamicsJoint, bodyCenterMm: [number, number, number]): string {
  const anchor = j.anchor ?? [0, 0, 0];
  const localPos: Vec3 = [
    anchor[0] - bodyCenterMm[0],
    anchor[1] - bodyCenterMm[1],
    anchor[2] - bodyCenterMm[2],
  ];
  const posAttr = ` pos="${vec(localPos, MM2M)}"`;
  const axis = j.axis ?? [0, 0, 1];
  const nm = jointName(j);
  // The bodies are written where the assembly solver placed them, at the joint's `home`: `ref` is that value, so the
  // joint's range and its drive's target stay in the joint's own value.
  const home = j.home ?? 0;
  const turnRef = refAttr(home, 1);

  switch (j.kind) {
    case "revolute":
      return `<joint name="${nm}" type="hinge"${posAttr} axis="${vec(axis)}"${turnRef}${rangeAttr(j, false)}/>`;
    case "prismatic":
      // A prismatic joint's limits are lengths (mm → m).
      return `<joint name="${nm}" type="slide"${posAttr} axis="${vec(axis)}"${refAttr(home, MM2M)}${rangeAttr(j, true)}/>`;
    case "spherical":
      return `<joint name="${nm}" type="ball"${posAttr}${rangeAttr(j, false)}/>`;
    case "cylindrical":
      // A turn about the axis and a slide along it: `limits` bound the turn, `travel` the slide.
      return (
        `<joint name="${nm}_turn" type="hinge"${posAttr} axis="${vec(axis)}"${turnRef}${rangeAttr(j, false)}/>` +
        `<joint name="${nm}_slide" type="slide"${posAttr} axis="${vec(axis)}"${refAttr(j.homeTravel ?? 0, MM2M)}${lengthRange(j.travel)}/>`
      );
    case "screw":
      // A turn and a slide on one axis; an <equality> ties the slide to the turn by the pitch (documentToMjcf).
      return (
        `<joint name="${nm}_turn" type="hinge"${posAttr} axis="${vec(axis)}"${turnRef}${rangeAttr(j, false)}/>` +
        `<joint name="${nm}_slide" type="slide"${posAttr} axis="${vec(axis)}"${refAttr(((j.pitch ?? 0) * home) / (2 * Math.PI), MM2M)}/>`
      );
    case "planar": {
      // Two slides in the plane normal to the axis and a turn about it.
      const n = normalize(axis);
      const u = perpendicular(n);
      const v: Vec3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
      return (
        `<joint name="${nm}_u" type="slide"${posAttr} axis="${vec(u)}"/>` +
        `<joint name="${nm}_v" type="slide"${posAttr} axis="${vec(v)}"/>` +
        `<joint name="${nm}_turn" type="hinge"${posAttr} axis="${vec(n)}"${turnRef}${rangeAttr(j, false)}/>`
      );
    }
    case "universal": {
      const a1 = normalize(axis);
      const a2 = perpendicular(a1);
      return (
        `<joint name="${nm}_u0" type="hinge"${posAttr} axis="${vec(a1)}"${rangeAttr(j, false)}/>` +
        `<joint name="${nm}_u1" type="hinge"${posAttr} axis="${vec(a2)}"${rangeAttr(j, false)}/>`
      );
    }
    case "fixed":
      // Emitted as an <equality> weld elsewhere.
      return "";
  }
}

/** A hinge's or a slide's `ref` (its value in the written pose), in the scene's unit; none at 0. */
function refAttr(value: number, scale: number): string {
  return value ? ` ref="${fmt(value * scale)}"` : "";
}

function rangeAttr(j: DynamicsJoint, isLength: boolean): string {
  if (!j.limits) return "";
  const s = isLength ? MM2M : 1;
  return ` limited="true" range="${fmt(j.limits[0] * s)} ${fmt(j.limits[1] * s)}"`;
}

function actuatorElement(j: DynamicsJoint): string {
  const act = j.actuator;
  if (!act) return "";
  const jn = actuatorJointName(j);
  const name = `act_${safeName(j.id, "a")}`;
  const fr =
    act.maxForce != null
      ? ` forcerange="${fmt(-Math.abs(act.maxForce))} ${fmt(Math.abs(act.maxForce))}"`
      : "";
  switch (act.mode) {
    case "position": {
      const kp = act.gain != null ? ` kp="${fmt(act.gain)}"` : "";
      const ctrl = act.target != null ? ` ctrlrange="${fmt(act.target)} ${fmt(act.target)}"` : "";
      return `<position name="${name}" joint="${jn}"${kp}${fr}${ctrl}/>`;
    }
    case "velocity": {
      const kv = act.gain != null ? ` kv="${fmt(act.gain)}"` : "";
      return `<velocity name="${name}" joint="${jn}"${kv}${fr}/>`;
    }
    case "torque": {
      const gear = act.gain != null ? ` gear="${fmt(act.gain)}"` : "";
      return `<motor name="${name}" joint="${jn}"${gear}${fr}/>`;
    }
  }
}

// ============================================================================
// Helpers — naming, formatting, vector math, XML
// ============================================================================

const MM2M = 0.001;

function bodyName(m: BodyMeshInput): string {
  return `body_${safeName(m.bodyId, "b")}`;
}

function meshAssetName(m: BodyMeshInput): string {
  return `mesh_${safeName(m.bodyId, "b")}`;
}

function indexById(meshes: BodyMeshInput[]): Map<string, BodyMeshInput> {
  const map = new Map<string, BodyMeshInput>();
  for (const m of meshes) map.set(m.bodyId, m);
  return map;
}

/** MJCF element names must be simple identifiers — sanitize an id into one. */
function safeName(raw: string, fallback: string): string {
  const s = String(raw ?? "")
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, 60);
  return s.length > 0 ? s : fallback;
}

function num(v: number | undefined, dflt: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : dflt;
}

/** Deterministic, compact number formatting (6 dp, no -0, no scientific noise). */
function fmt(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const r = Number(n.toFixed(6));
  return Object.is(r, -0) ? "0" : String(r);
}

function vec(v: readonly number[], scale = 1): string {
  const parts: string[] = [];
  for (const x of v) parts.push(fmt(x * scale));
  return parts.join(" ");
}

function normalize(v: readonly number[]): Vec3 {
  const x = v[0] ?? 0;
  const y = v[1] ?? 0;
  const z = v[2] ?? 0;
  const len = Math.hypot(x, y, z);
  if (len < 1e-9) return [0, 0, 1];
  return [x / len, y / len, z / len];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** A unit vector perpendicular to `a` (for the second hinge of a universal joint). */
function perpendicular(a: Vec3): Vec3 {
  const ax = Math.abs(a[0]);
  const ay = Math.abs(a[1]);
  const az = Math.abs(a[2]);
  const ref: Vec3 = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
  return normalize(cross(a, ref));
}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&apos;";
    }
  });
}
