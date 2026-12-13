// A PLACED ASSET'S OWN PHYSICS, from its file to the one simulation format. A SimReady asset (a USD stage with
// UsdPhysics) declares its rigid bodies, their mass properties, colliders and physics materials, and the joints
// between them (`io/usd.ts` `UsdPhysics`). Placed as an `<externalPart>`, each rigid body stays a body of its own
// (`ui/model/rebuild.ts`), carries what its file declares (`AssetBodyPhysics`, in the document's space) and the
// compiler binds it into the scene (`./compile.ts`): mass, centre of mass and inertia, friction and restitution,
// and the joints as constraints. Nothing is invented: a body that declares no mass and no density takes the
// engine's default density, and the import says so.
//
// Pure: no DOM, no engine.

import type { UsdPhysics, UsdRigidBody, UsdPhysicsMaterial } from "../io/usd";

type Vec3 = [number, number, number];
/** A quaternion in the scene's order (x, y, z, w). */
type Quat = [number, number, number, number];

/** The engine's density when a body states no mass and no density (`runtime/adapters/sim-engine.js`). kg/m³ */
export const ENGINE_DEFAULT_DENSITY = 1000;

/** What a placed asset declares of one of its bodies, in the document's space (mm, kg). */
export interface AssetBodyPhysics {
  /** The asset's own name for the body (its USD rigid body prim's path). */
  source: string;
  /** kg */
  mass?: number;
  /** kg/m³: the body's, its collider's or its physics material's, when it declares no mass. */
  density?: number;
  /** The body declares neither a mass nor a density: the engine's default density is used, and the import says so. */
  defaultDensity?: true;
  /** mm, in the document's space. */
  centerOfMass?: Vec3;
  /** The principal moments. kg·mm² */
  inertia?: Vec3;
  /** The principal axes in the document's space (x, y, z, w). */
  principalAxes?: Quat;
  /** The physics material's dynamic friction (its static friction when that is all it states). */
  friction?: number;
  restitution?: number;
  /** A body the file holds still (rigid body disabled, or kinematic), or geometry under no rigid body. */
  fixed?: boolean;
  /** Its collider triangles (mm, document space), when its colliders are not all of its triangles. */
  collider?: { positions: number[]; indices: number[] };
  /** Every collider asks to be its convex hull (`physics:approximation = "convexHull"`): one hull, not convex pieces. */
  convexHull?: true;
  /** The joints that move this body, each relative to another body of the placement (by its id) or the world. */
  joints?: AssetJoint[];
}

/** A joint an asset declares, as the document states a joint (`DynamicsJoint`): it moves the body that holds it. */
export interface AssetJoint {
  id: string;
  kind: "fixed" | "revolute" | "prismatic";
  /** The body the joint moves relative to (a body id of the same placement); absent, the world. */
  relativeTo?: string;
  /** mm, document space */
  anchor: Vec3;
  axis?: Vec3;
  /** Radians for a revolute joint, mm for a prismatic one. */
  limits?: [number, number];
  /** Where the joint sits as the asset is placed: radians or mm. */
  home: number;
}

/** A linked asset's physics in the asset's own space: what `rebuild` splits and places. */
export interface LinkedPhysics {
  bodies: Array<{
    /** A name unique within the asset: the rigid body prim's name. */
    name: string;
    /** Its triangles in the linked mesh's `indices` (start and count, in indices). */
    triangles: Array<{ start: number; count: number }>;
    /** Its collider triangles, when they are not all of `triangles`. */
    colliders?: Array<{ start: number; count: number }>;
    physics: Omit<AssetBodyPhysics, "joints" | "collider">;
  }>;
  joints: Array<Omit<AssetJoint, "relativeTo"> & { body: string; relativeTo?: string }>;
}

const firstDefined = <T>(...values: (T | undefined)[]) => values.find((v) => v !== undefined);

function materialOf(body: UsdRigidBody): UsdPhysicsMaterial | undefined {
  return body.material ?? body.colliders.find((c) => c.material)?.material;
}

const wxyzToXyzw = (q: [number, number, number, number]): Quat => [q[1], q[2], q[3], q[0]];

/** Rotate `v` by the quaternion (x, y, z, w). */
export function rotateVec(q: Quat, v: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q;
  const ix = qw * v[0] + qy * v[2] - qz * v[1];
  const iy = qw * v[1] + qz * v[0] - qx * v[2];
  const iz = qw * v[2] + qx * v[1] - qy * v[0];
  const iw = -qx * v[0] - qy * v[1] - qz * v[2];
  return [ix * qw + iw * -qx + iy * -qz - iz * -qy, iy * qw + iw * -qy + iz * -qx - ix * -qz, iz * qw + iw * -qz + ix * -qy - iy * -qx];
}

/** a · b, both (x, y, z, w). */
export function mulQuat(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx, aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz];
}

/** A range list's offsets within the concatenation of `within` (both in indices). */
function rangesWithin(ranges: Array<{ start: number; count: number }>, within: Array<{ start: number; count: number }>) {
  const out: Array<{ start: number; count: number }> = [];
  let offset = 0;
  for (const w of within) {
    for (const r of ranges) if (r.start >= w.start && r.start + r.count <= w.start + w.count) out.push({ start: offset + r.start - w.start, count: r.count });
    offset += w.count;
  }
  return out;
}

/**
 * The physics a composed USD stage declares, as a placed part carries it. Mass follows UsdPhysics: the body's own
 * mass, else the sum of its colliders' when each states one, else a density (the body's, a collider's, then the
 * physics material's), which the engine applies to the collider's volume. A body with none of these takes the
 * engine's default density, and `warnings` says so. `undefined` when the stage declares no rigid body.
 */
export function linkedPhysicsOf(usd: UsdPhysics, warnings: string[]): LinkedPhysics | undefined {
  if (!usd.bodies.length) return undefined;
  const names = new Map<string, string>(), used = new Set<string>();
  for (const body of usd.bodies) {
    const base = body.path.split("/").pop() || "body";
    let name = base, n = 1;
    while (used.has(name)) name = `${base}-${++n}`;
    used.add(name);
    names.set(body.path, name);
  }
  const bodies: LinkedPhysics["bodies"] = [];
  const unmassed: string[] = [];
  let sdf = false;
  for (const body of usd.bodies) {
    const material = materialOf(body);
    const colliders = body.colliders.filter((c) => c.collisionEnabled !== false);
    if (colliders.some((c) => c.approximation && !["none", "convexHull"].includes(c.approximation))) sdf = true;
    const hullOnly = colliders.length > 0 && colliders.every((c) => c.approximation === "convexHull");
    const colliderMass = colliders.length && colliders.every((c) => c.mass !== undefined && c.mass > 0) ? colliders.reduce((m, c) => m + c.mass!, 0) : undefined;
    const mass = body.mass !== undefined && body.mass > 0 ? body.mass : colliderMass;
    const density = mass === undefined
      ? firstDefined(body.density, ...colliders.map((c) => c.density), ...colliders.map((c) => c.material?.density), body.material?.density)
      : undefined;
    const physics: LinkedPhysics["bodies"][number]["physics"] = { source: body.path };
    if (mass !== undefined) physics.mass = mass;
    else if (density !== undefined && density > 0) physics.density = density;
    else {
      physics.defaultDensity = true;
      unmassed.push(body.path);
    }
    // The centre of mass and inertia a body states go with its own mass (a collider's are its own).
    if (physics.mass !== undefined && body.mass !== undefined && body.diagonalInertia && body.diagonalInertia.every((x) => x > 0)) {
      const frame = wxyzToXyzw(body.frame.orientation);
      const com = body.centerOfMass ?? [0, 0, 0];
      const r = rotateVec(frame, com);
      physics.centerOfMass = [body.frame.position[0] + r[0], body.frame.position[1] + r[1], body.frame.position[2] + r[2]];
      physics.inertia = body.diagonalInertia;
      physics.principalAxes = mulQuat(frame, wxyzToXyzw(body.principalAxes ?? [1, 0, 0, 0]));
    }
    const friction = firstDefined(material?.dynamicFriction, material?.staticFriction);
    if (friction !== undefined) physics.friction = friction;
    if (material?.restitution !== undefined) physics.restitution = material.restitution;
    if (body.rigidBodyEnabled === false || body.kinematicEnabled === true) physics.fixed = true;
    if (hullOnly) physics.convexHull = true;
    const entry: LinkedPhysics["bodies"][number] = { name: names.get(body.path)!, triangles: body.triangles, physics };
    const colliderRanges = colliders.flatMap((c) => (c.triangles ? [c.triangles] : []));
    const total = body.triangles.reduce((n, r) => n + r.count, 0);
    const covered = colliderRanges.reduce((n, r) => n + r.count, 0);
    if (colliderRanges.length && covered < total) entry.colliders = rangesWithin(colliderRanges, body.triangles);
    if (!colliderRanges.length)
      warnings.push(`USD: rigid body ${body.path} has no collider of drawn triangles; the simulation collides its drawn triangles.`);
    bodies.push(entry);
  }
  if (unmassed.length)
    warnings.push(
      `USD: ${unmassed.join(", ")} declare${unmassed.length === 1 ? "s" : ""} no mass and no density; the simulation uses the engine's default density, ${ENGINE_DEFAULT_DENSITY} kg/m³, over the collider's volume.`,
    );
  if (sdf)
    warnings.push("USD: the asset's colliders ask for an SDF or a convex decomposition; the simulation collides each body as convex pieces of its collider triangles (one hull when they are convex).");
  const joints: LinkedPhysics["joints"] = [];
  for (const j of usd.joints) {
    if (j.jointEnabled === false) continue;
    const b0 = j.body0 ? names.get(j.body0) : undefined, b1 = j.body1 ? names.get(j.body1) : undefined;
    // The document's joint moves its body relative to another, or to the world; UsdPhysics moves body1 relative to body0.
    const flip = !b1;
    const body = (b1 ?? b0)!, relativeTo = flip ? undefined : b0;
    const toDoc = (v: number) => (j.kind === "revolute" ? (v * Math.PI) / 180 : v);
    let limits = j.limits ? ([toDoc(j.limits[0]), toDoc(j.limits[1])] as [number, number]) : undefined;
    let home = toDoc(j.value);
    if (flip) {
      if (limits) limits = [-limits[1], -limits[0]];
      home = -home;
    }
    const id = j.path.split("/").pop() || "joint";
    joints.push({ id, kind: j.kind, body, ...(relativeTo ? { relativeTo } : {}), anchor: j.anchor, ...(j.axis ? { axis: j.axis } : {}), ...(limits ? { limits } : {}), home });
  }
  return { bodies, joints };
}

/** A placement: scale (uniform, then per axis), rotate (x, y, z, w), translate (mm). */
export interface PhysicsPlacement {
  position: Vec3;
  quaternion: Quat;
  scale: number;
  scaleXYZ?: Vec3;
}

/**
 * One body's physics moved by a placement. A scaled placement scales the body as a solid of the same density: its
 * mass by the volume's factor and, under a uniform scale, its inertia by the fifth power; under a scale that is not
 * uniform the engine takes the inertia from the collider's shape.
 */
export function placeBodyPhysics(physics: LinkedPhysics["bodies"][number]["physics"], p: PhysicsPlacement): AssetBodyPhysics {
  const s = p.scale || 1, [sx, sy, sz] = p.scaleXYZ ?? [1, 1, 1];
  const k: Vec3 = [s * sx, s * sy, s * sz];
  const point = (v: Vec3): Vec3 => {
    const r = rotateVec(p.quaternion, [v[0] * k[0], v[1] * k[1], v[2] * k[2]]);
    return [r[0] + p.position[0], r[1] + p.position[1], r[2] + p.position[2]];
  };
  const out: AssetBodyPhysics = { ...physics };
  const volume = k[0] * k[1] * k[2];
  const uniform = Math.abs(k[0] - k[1]) < 1e-12 && Math.abs(k[1] - k[2]) < 1e-12;
  if (out.mass !== undefined) out.mass *= volume;
  if (out.centerOfMass) out.centerOfMass = point(out.centerOfMass);
  if (out.inertia && uniform) {
    const f = volume * k[0] * k[0];
    out.inertia = out.inertia.map((x) => x * f) as Vec3;
    if (out.principalAxes) out.principalAxes = mulQuat(p.quaternion, out.principalAxes);
  } else {
    delete out.inertia;
    delete out.principalAxes;
  }
  return out;
}

/** A joint moved by a placement; `idOf` names a body of the asset by its body id in the document. */
export function placeJoint(j: LinkedPhysics["joints"][number], p: PhysicsPlacement, idOf: (name: string) => string, placementId: string): AssetJoint {
  const s = p.scale || 1, [sx, sy, sz] = p.scaleXYZ ?? [1, 1, 1];
  const k: Vec3 = [s * sx, s * sy, s * sz];
  const r = rotateVec(p.quaternion, [j.anchor[0] * k[0], j.anchor[1] * k[1], j.anchor[2] * k[2]]);
  const out: AssetJoint = { id: `${placementId}/${j.id}`, kind: j.kind, anchor: [r[0] + p.position[0], r[1] + p.position[1], r[2] + p.position[2]], home: j.home };
  if (j.relativeTo) out.relativeTo = idOf(j.relativeTo);
  if (j.axis) {
    const a = rotateVec(p.quaternion, [j.axis[0] * k[0], j.axis[1] * k[1], j.axis[2] * k[2]]);
    const n = Math.hypot(...a) || 1;
    out.axis = [a[0] / n, a[1] / n, a[2] / n];
  }
  // A slide's length scales with the placement along its axis; a turn does not.
  const along = j.axis ? Math.hypot(j.axis[0] * k[0], j.axis[1] * k[1], j.axis[2] * k[2]) / (Math.hypot(...j.axis) || 1) : 1;
  if (j.limits) out.limits = j.kind === "prismatic" ? [j.limits[0] * along, j.limits[1] * along] : j.limits;
  if (j.kind === "prismatic") out.home = j.home * along;
  return out;
}
