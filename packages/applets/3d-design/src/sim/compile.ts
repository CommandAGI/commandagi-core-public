// A 3D DOCUMENT → THE ONE SIMULATION FORMAT (docs/formats.md § simulations): the document's dynamics and its
// tessellated geometry become a `.sim.json` scene the one engine runs (packages/runtime/adapters/sim-engine.js) —
// in the 3D app's viewport, in the headless 3d-design eval service and in the cloud sim host alike. Wave G replaced
// old commandagi's sim-core multi-solver world with this: one compiler, one format, one engine.
//
// ONE COMPILER, EVERY TIER. `BodyGeom` is supplied by whichever tier calls (the editor reads it off its three.js
// meshes; the headless tier tessellates with the same kernel; a world document arrives already tessellated), so the
// binding resolution below is shared verbatim and the tiers cannot drift.
//
// WHAT MAPS, AND WHAT DOES NOT (said, not dropped):
//   rigid (a solid, or a mesh no stage makes deformable)  → a body: its convex hull (points relative to its centre), or,
//                                                            when it is concave, its convex pieces (`hulls`,
//                                                            world/convex.js; `colliders` states each one's error), or
//                                                            its authored shape; fixed / mass / friction / restitution
//                                                            from its binding, else its grade (`<body engineering>`: a
//                                                            row of the materials tables, its mass the exact volume ×
//                                                            the row's density); water's density otherwise
//   a triangle-mesh body a `cloth` stage governs           → cloth particles, one per vertex, a membrane per triangle;
//                                                            its fabric (SI) from the binding's material, else the
//                                                            body's grade, from a materials table that states a fabric;
//                                                            the binding's pins stay pinned; it collides with the
//                                                            binding's `collide` bodies, else the rigid bodies near it,
//                                                            on their real surfaces (a fixed one as its triangles)
//   a mesh body a `soft` stage governs                     → a soft body (shape matching) of its vertices
//   a mesh body a `particles` stage governs                → granular grains filling its bounding box
//   a `fluid` source                                       → a position-based fluid emitter
//   joints (revolute, prismatic, cylindrical, planar, spherical, universal, fixed) → constraints; an actuator → a motor (position or velocity:
//                                                            a servo; torque: its effort, clamped by maxForce)
//   contacts                                               → the scene's contact pairs: each side the rigid bodies its
//                                                            selector names (no `b`: the floor), with the pair's
//                                                            collide, friction, restitution and report
//   a placed asset's declared physics (`BodyGeom.physics`)  → the body's mass, or its density, its centre of mass and
//                                                            principal inertia, friction and restitution; its collider
//                                                            triangles, as one hull or convex pieces; its joints, as the
//                                                            document's joints. A binding naming the body itself wins;
//                                                            a binding naming the placement fills what the asset leaves
//                                                            unstated, and holds it still when it says `fixed`
//   heat, em, light, wind and reactant sources, and the continuum families that read them, have no 3-D field in the
//   format yet (docs/next.md): `unmapped` lists them, and a caller shows that list.

import type { DynamicsJoint, ThreeDDocument } from "@commandagi/3d-core/types";
import { environmentForDocument } from "@commandagi/3d-core/environment";
import { activeSolvers, type DynPhase } from "@commandagi/3d-core/phase";
import { type StagePlan } from "@commandagi/document/stage";
import { documentStagePlan } from "@commandagi/3d-core/stage-graph";
import { convexDecomposition } from "@commandagi/world/convex.js";
import { ENGINE_DEFAULT_DENSITY, type AssetBodyPhysics } from "./assetPhysics";
import { DEFAULT_FABRIC, MAX_RECORDED_EDGES, clothEdges } from "@commandagi/world/sim-cloth.js";
import { airFromEnvironment } from "@commandagi/world/sim-flight.js";
import { robotTrackCommand, unitRobots } from "@commandagi/world/designs.js";
import { floatingDynamics, placeBodyRobots } from "@commandagi/world/sim-bodies.js";
import { withGrade } from "@commandagi/world/materials.js";
import { humanoidRouteProblems } from "@commandagi/world/sim-humanoid.js";
import { bodyMetaOf, findMaterial } from "@commandagi/3d-core/engineering";
import { namesBody } from "@commandagi/3d-core/body-names";
import { fabricOfRow, type FabricColumns } from "@commandagi/3d-core/fabric";
import type { EngineeringMaterial } from "@commandagi/3d-core/standards-data";
import type { DynamicsBinding, DynamicsState } from "@commandagi/3d-core/dynamics";
import { rodSectionOf, type RodColumns } from "@commandagi/3d-core/rod";
import type { PortFrame, RodGeom } from "../ui/model/rods";
import { transformPoints } from "../ui/model/mesh-instance";

/** A collision shape an author declared for a body (units: mm), instead of the one derived from its triangles. */
export type ColliderShape =
  | { type: "sphere"; radius: number }
  | { type: "box"; half: [number, number, number] }
  | { type: "capsule"; halfHeight: number; radius: number; axis?: [number, number, number] }
  | { type: "cylinder"; halfHeight: number; radius: number; axis?: [number, number, number] }
  /** World-space vertices (mm), like `trimesh`; the scene carries them relative to the body's centre. */
  | { type: "hull"; vertices: Float32Array | number[] }
  | { type: "trimesh"; vertices: Float32Array | number[]; indices: Uint32Array | number[] }
  /** A regular elevation grid (a DEM): nx x ny samples row-major from the south-west corner, heights (mm)
   *  relative to the body's centre, over sizeX x sizeY mm centred on it. */
  | { type: "heightfield"; nx: number; ny: number; heights: Float32Array | number[]; sizeX: number; sizeY: number }
  | { type: "compound"; parts: ColliderShape[] };

/** Tessellated collision geometry for one body — produced by the caller (client OCC / backend mesher). */
export interface BodyGeom {
  /** Binding key: a solid body's id, or a meshBody feature's id. */
  featureId: string;
  /** Every FEATURE that produced this body, when the caller knows (a binding naming any of them matches). */
  featureLineage?: string[];
  bodyId: string;
  /** World center (mm). */
  center: [number, number, number];
  /** Bounding-sphere radius (mm). */
  radius: number;
  /** The mesh vertices (mm, world) and triangle indices. */
  vertices?: Float32Array;
  indices?: Uint32Array;
  /** The mesh's own uv map (a glTF's TEXCOORD_0), [u, v] per vertex. A cloth's u (a knit's course) is its u axis. */
  uv?: Float32Array;
  /**
   * Each vertex's index in the mesh's file, where the mesh is a placed file's: the page draws a file's triangles'
   * corners apart (and splits them again for its paint atlas), so a cloth binding's pins, which name the file's
   * vertices, are read through it. Absent, a pin names a vertex of `vertices`.
   */
  sourceVertex?: ArrayLike<number>;
  /** What this body IS, when the caller already knows (a heightfield, an extruded prism), instead of its triangles. */
  shape?: ColliderShape;
  /** True for a triangle-mesh body (eligible for cloth/soft/particles); false for a B-rep solid (rigid only). */
  isMesh: boolean;
  /** What a placed asset declares of this body (`./assetPhysics.ts`): its mass properties, materials and joints. */
  physics?: AssetBodyPhysics;
  /**
   * A placed model drawn as an instance of its file (`ui/model/mesh-instance.ts`): the file's vertices (its frame),
   * shared by its placements and named by `key`, and the placement's matrix (column-major, a turn, a uniform scale and
   * a move). `vertices` may then be absent: they are the file's, placed. Its convex pieces are made once per file.
   */
  instance?: { key: string; vertices: Float32Array; matrix: readonly number[] };
}

/** The kinds a body becomes in the scene. */
export type SceneBodyKind = "rigid" | "cloth" | "soft" | "particles";

/** Where a document rod went in the scene: its rod set (one per material), and which of the set's nodes are each strand's. */
export interface SceneRodMeta {
  featureId: string;
  sceneId: string;
  /** Per strand of the rod: its first node in the set and how many nodes it has. */
  strands: [number, number][];
  /** The node spacing it was laid at (mm). */
  segment: number;
}

/** Where a document body went in the scene: a body (by its scene id) or a particle set. */
export interface SceneBodyMeta {
  bodyId: string;
  featureId: string;
  kind: SceneBodyKind;
  /** The scene's body id (rigid) or particle-set id (cloth, soft, particles). */
  sceneId: string;
  /** The body's rest centre (mm), which a rigid pose is relative to. */
  center: [number, number, number];
  /** A member of a group (a binding's `group`): the group's rigid body's rest centre (mm), about which the members turn together. */
  pivot?: [number, number, number];
  /** The group a member belongs to (a binding's `group`, the name a track of it names). */
  group?: string;
  /** A feature whose body the declared scene states (a body of the feature's id): that body's starting rotation
   *  ([x, y, z, w]); the feature is drawn turned by the body's rotation since then, about `pivot` (the body's `at`). */
  rest?: [number, number, number, number];
  /** A cloth whose mesh repeats a point (a seam of its uv map, a mesh drawn as loose triangles): each mesh vertex's
   *  particle, the repeats welded into one so the fabric is one piece. Absent: vertex i is particle i. */
  vertexMap?: Int32Array;
}

/** A `.sim.json` scene (world/sim.js validates it). Loosely typed: the format is the file's. */
export type SimScene = Record<string, unknown> & { name: string; hz: number };

/** Where a document joint went in the scene: the constraint (by its scene id) that holds it. */
export interface SceneJointMeta {
  jointId: string;
  sceneId: string;
  /** The design body the joint moves, and the one it moves relative to (none: the world). */
  bodyId: string;
  relativeTo?: string;
}

/** Where a document contact went in the scene: the contact pair (by its scene id) and the design bodies of each side. */
export interface SceneContactMeta {
  contactId: string;
  sceneId: string;
  a: string[];
  /** The design bodies of the other side; empty for the floor. */
  b: string[];
}

/** A concave body's collider as convex pieces: how many, and how far they are from its solid. */
export interface SceneColliderMeta {
  bodyId: string;
  pieces: number;
  /** (the pieces' volume - the solid's) / the solid's. */
  error: number;
  /** The solid's volume: the closed mesh's own, an open mesh's signed volume, or its voxels'. */
  volumeFrom: "mesh" | "open mesh" | "voxels";
  /** The decomposition was found in the cache (the same mesh, relative to its centre). */
  cached: boolean;
}

export interface CompiledScene {
  scene: SimScene;
  bodies: SceneBodyMeta[];
  joints: SceneJointMeta[];
  contacts: SceneContactMeta[];
  /** The bodies that collide as convex pieces. */
  colliders: SceneColliderMeta[];
  /** The rods: their sets and nodes. */
  rods: SceneRodMeta[];
  /** What the document asked for that the format has no counterpart for yet, in words. */
  unmapped: string[];
  /** The document's states of motion as the engine's commands: each state's `track`s (metres, scene body ids). */
  states?: Record<string, (SimTrackCommand | SimRobotTrackCommand)[]>;
  /** The state the simulation starts in, when the document names one of its states. */
  state?: string;
  /** The robots of bodies placed from the declared scene (people): what a view draws each as its skinned model. */
  people?: CompiledPerson[];
  /**
   * The people its routines send where they cannot go (world/sim-humanoid.js humanoidRouteProblems): a goal's place in
   * furniture (`inside`), or no way to it round the furniture (`no way`). What the build warns of, naming each.
   */
  routes?: RouteProblem[];
}

/** A person's goal it cannot reach (world/sim-paths.js routineProblems). */
export interface RouteProblem {
  person: string;
  policy: string;
  /** The goal's index in its routine. */
  goal: number;
  do: string;
  /** Where it was sent (m). */
  at: [number, number];
  why: "inside" | "no way";
}

/** A person (a robot of bodies) as placed (world/sim-bodies.js placeBodyRobots), without its definition. */
export interface CompiledPerson {
  id: string;
  device: string;
  look: Record<string, unknown> | null;
  at: number[];
  yaw: number;
  /** Hidden as the file places it (docs/fpv-walker.md § decisions 5): no view draws it; the frame's `ghosts` say who is now. */
  ghost?: true;
  /** Unposed (rest) body poses when `entry.joints` posed the bodies at start, for sim-mesh.js skinnedLook. */
  rest?: Record<string, { p: number[]; q: number[] }>;
  /** Each link node and the node of the body that carries it. */
  carried: [string, string | null][];
  /** Its loose garments' cloths (a skirt, a jacket's hem): particle sets of the scene a view draws the garment by. */
  cloths: { id: string; garment: string; vertices: number[]; around: number }[];
  /** Its long hair's strands: a rod set of the scene a view draws the hair by. */
  strands: { id: string; garment: string; holds: string; strands: number[][][] }[];
}

/** The engine's `track` command (runtime/adapters/sim-engine.js `trackCommand`), as a state of a document compiles. */
export interface SimTrackCommand {
  verb: "track";
  id: string;
  body: string;
  path: { at: number; to: [number, number, number]; q?: [number, number, number, number] }[];
  loop?: boolean;
  stiffness?: number;
  damping?: number;
  max_force?: number;
  max_speed?: number;
  turn_stiffness?: number;
  turn_damping?: number;
  max_torque?: number;
}

/** The engine's `track` of a robot: its servos' joint targets (radians) along a planned motion (domain/world/trajectories.js). */
export interface SimRobotTrackCommand {
  verb: "track";
  id: string;
  robot: string;
  path: { at: number; targets: Record<string, number> }[];
  loop?: boolean;
}

/**
 * A binding whose feature ends in `*` binds every body whose id starts with what is before it (`gantry_rear/g1__beam*`,
 * `carrier_L_3/*`; `*` alone, every body), the longest such prefix first. It comes after a binding of the body's own id
 * and after one of its feature or lineage, so `{ feature: "*", fixed: true }` holds what nothing else binds.
 */
export function globBinding<B extends { feature: string }>(bindings: readonly B[] | undefined, bodyId: string): B | undefined {
  let best: B | undefined, len = -1;
  for (const b of bindings ?? []) {
    if (!b.feature.endsWith("*")) continue;
    const prefix = b.feature.slice(0, -1);
    if (prefix.length > len && bodyId.startsWith(prefix)) { best = b; len = prefix.length; }
  }
  return best;
}

interface GroupMember { group: string; id: string; g: BodyGeom; contacts: boolean }
/**
 * The bodies of each binding group made one rigid body: its pieces each member's convex hull (about the group's centre,
 * the members' centres weighted by their masses), its mass theirs summed; a member that takes no contacts makes the
 * group take none. Each member's meta names the group's body and its centre (`pivot`), so it is drawn where the group
 * is. Its id is `group-<name>` (the name in the scene's id alphabet).
 */
function mergeGroups(members: GroupMember[], bodies: Record<string, unknown>[], meta: SceneBodyMeta[], sceneOfBody: Map<string, { id: string; center: [number, number, number] }>, used: Set<string>): void {
  const byGroup = new Map<string, GroupMember[]>();
  for (const m of members) byGroup.set(m.group, [...(byGroup.get(m.group) ?? []), m]);
  for (const [name, list] of byGroup) {
    const specs = list.map((m) => bodies.find((b) => b.id === m.id)!);
    const masses = specs.map((b) => Number(b.mass ?? 0) || 1e-6), total = masses.reduce((a, x) => a + x, 0);
    const pivot = [0, 1, 2].map((d) => list.reduce((a, m, i) => a + m.g.center[d]! * masses[i]!, 0) / total) as [number, number, number];
    const own = list.map((m) => (m.g.vertices && m.g.vertices.length >= 12 ? hullPoints(m.g.vertices, pivot, 256) : [[(m.g.center[0] - pivot[0]) * MM, (m.g.center[1] - pivot[1]) * MM, (m.g.center[2] - pivot[2]) * MM]]));
    // A body has at most 64 hull pieces (world/sim.js). A group that takes no contacts is one hull (its pieces only
    // weigh it); one that does joins its members into at most 64 pieces, neighbours in the document's order.
    const contactless = list.some((m) => !m.contacts);
    const per = contactless ? own.length : Math.ceil(own.length / 64);
    const pieces = Array.from({ length: Math.ceil(own.length / per) }, (_, k) => {
      const pts = own.slice(k * per, k * per + per).flat();
      const step = Math.max(1, Math.ceil(pts.length / 1024));
      return pts.filter((_, i) => i % step === 0);
    });
    const id = `group-${name.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`.slice(0, 48);
    if (used.has(id)) throw new Error(`the group ${name} names the scene body ${id}, which another body has`);
    used.add(id);
    for (const b of specs) bodies.splice(bodies.indexOf(b), 1);
    bodies.push({ id, shape: { type: "hulls", pieces }, at: pivot.map((x) => x * MM), mass: total, ...(list.some((m) => !m.contacts) ? { sensor: true } : {}) });
    for (const m of list) {
      const e = meta.find((x) => x.sceneId === m.id);
      if (e) Object.assign(e, { sceneId: id, pivot, group: name });
      sceneOfBody.set(m.g.bodyId, { id, center: pivot });
    }
  }
}

/**
 * A document's states as track commands: a waypoint's `to` (the rest centre's place, mm) or `by` (its offset from the
 * rest place, mm) in metres, on the scene body its feature compiled to. A track of a feature that is not a rigid body
 * of the scene is said in `unmapped`, never dropped silently.
 */
export function compileStates(states: Record<string, DynamicsState> | undefined, meta: readonly SceneBodyMeta[], unmapped: string[], fixed: ReadonlySet<string> = new Set(), robots: ReadonlySet<string> = new Set()): Record<string, (SimTrackCommand | SimRobotTrackCommand)[]> {
  const out: Record<string, (SimTrackCommand | SimRobotTrackCommand)[]> = {};
  // A fixed or kinematic body does not answer a force: only a dynamic rigid body is pulled.
  const rigid = new Map(meta.filter((m) => m.kind === "rigid" && !fixed.has(m.sceneId)).flatMap((m) => [[m.featureId, m], [m.bodyId, m]] as const));
  // A track of a group names it, and pulls the group's one body about its centre.
  for (const m of meta) if (m.group && m.pivot && !fixed.has(m.sceneId)) rigid.set(m.group, { ...m, center: m.pivot });
  for (const [name, st] of Object.entries(states ?? {})) {
    out[name] = [];
    for (const t of st.tracks ?? []) {
      // A robot's track drives its servos (joint targets, radians), when the simulation places the robot.
      if (t.robot !== undefined) {
        if (!robots.has(t.robot)) unmapped.push(`state ${name}: robot ${t.robot} is not placed in this document's simulation (no robot of the scene and no <unit> of that id), so its track does not move it here`);
        else out[name].push(robotTrackCommand(name, t) as SimRobotTrackCommand);
        continue;
      }
      const m = rigid.get(t.feature ?? "");
      if (!m) {
        unmapped.push(`state ${name}: ${t.feature} is not a dynamic rigid body of the simulation, so its track does not pull`);
        continue;
      }
      const path = t.path.map((w) => {
        const c = m.pivot ?? m.center, to = w.to ?? (w.by ? [c[0] + w.by[0], c[1] + w.by[1], c[2] + w.by[2]] : c);
        return { at: w.at, to: to.map((x) => x * MM) as [number, number, number], ...(w.q ? { q: w.q } : {}) };
      });
      out[name].push({
        verb: "track", id: `${name}:${t.feature}`, body: m.sceneId, path,
        ...(t.loop ? { loop: true } : {}),
        ...(t.stiffness !== undefined ? { stiffness: t.stiffness } : {}), ...(t.damping !== undefined ? { damping: t.damping } : {}),
        ...(t.maxForce !== undefined ? { max_force: t.maxForce } : {}), ...(t.maxSpeed !== undefined ? { max_speed: t.maxSpeed } : {}),
        ...(t.turnStiffness !== undefined ? { turn_stiffness: t.turnStiffness } : {}), ...(t.turnDamping !== undefined ? { turn_damping: t.turnDamping } : {}),
        ...(t.maxTorque !== undefined ? { max_torque: t.maxTorque } : {}),
        ...(t.holdWeight ? { hold_weight: true } : {}),
      });
    }
  }
  return out;
}

const DENSITY = 1e-6; // ~water, kg/mm³

/** A body's grade: the row its `<body engineering={{ material }}>` names, or null (none named, or no table has it: said). */
function gradeOf(doc: ThreeDDocument, g: BodyGeom, materials: readonly EngineeringMaterial[], unmapped: string[]): EngineeringMaterial | null {
  const id = bodyMetaOf(doc, { id: g.bodyId, featureIds: g.featureLineage ?? [g.featureId] })?.engineering?.material;
  if (!id) return null;
  const row = findMaterial(id, materials);
  if (!row) unmapped.push(`body ${g.bodyId}: no materials table has the grade ${id}; its density, friction and restitution are the engine's`);
  return row;
}

/** The most particles of a set a frame records (world/sim.js MAX_RECORDED_PARTICLES); a larger mesh records every n-th vertex. */
const MAX_RECORDED_PARTICLES = 1024;
/** How a deformable body of `count` vertices is recorded: every vertex, or every n-th when there are more than a frame holds. */
const deformRecord = (count: number) => (count <= MAX_RECORDED_PARTICLES ? true : { every: Math.ceil(count / MAX_RECORDED_PARTICLES) });
const MM = 1e-3;
/** The native body kinds a stage can make a mesh body. */
const NATIVE_BODY_KIND: Record<string, SceneBodyKind | undefined> = { cloth: "cloth", soft: "soft", particles: "particles", rigid: "rigid" };

/** Which body kind each feature ends up as, read from the compiled stage plan (the LAST stage governing it wins). */
export function stageBodyKinds(plan: StagePlan): Map<string, SceneBodyKind> {
  const kinds = new Map<string, SceneBodyKind>();
  for (const stage of plan.stages) {
    const kind = NATIVE_BODY_KIND[stage.solver];
    if (!kind) continue;
    for (const m of stage.members) kinds.set(m.id, kind);
  }
  return kinds;
}

/** A mesh body's volume (mm³): its AABB scaled by the ~0.5 solidity a typical hull has within its box. */
function geomVolumeMm3(g: BodyGeom): number {
  const v = g.vertices;
  if (!v || v.length < 12) return (4 / 3) * Math.PI * g.radius ** 3;
  // A closed triangle mesh has its exact volume (the divergence theorem), so a grade's density gives the body's mass.
  if (g.indices && g.indices.length >= 12) {
    let six = 0;
    const ix = g.indices;
    for (let t = 0; t + 2 < ix.length; t += 3) {
      const a = ix[t]! * 3, b = ix[t + 1]! * 3, c = ix[t + 2]! * 3;
      six += v[a]! * (v[b + 1]! * v[c + 2]! - v[b + 2]! * v[c + 1]!) - v[a + 1]! * (v[b]! * v[c + 2]! - v[b + 2]! * v[c]!) + v[a + 2]! * (v[b]! * v[c + 1]! - v[b + 1]! * v[c]!);
    }
    if (six > 0) return six / 6;
  }
  const [lo, hi] = aabb(v);
  return Math.max(0, (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2])) * 0.5;
}
function aabb(v: ArrayLike<number>): [[number, number, number], [number, number, number]] {
  const lo: [number, number, number] = [Infinity, Infinity, Infinity], hi: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < v.length; i += 3)
    for (let d = 0; d < 3; d++) {
      lo[d] = Math.min(lo[d]!, v[i + d]!);
      hi[d] = Math.max(hi[d]!, v[i + d]!);
    }
  return [lo, hi];
}
/** The volume of an authored shape (mm³); a heightfield or trimesh has no interior. */
export function shapeVolumeMm3(s: ColliderShape): number {
  switch (s.type) {
    case "sphere": return (4 / 3) * Math.PI * s.radius ** 3;
    case "box": return 8 * s.half[0] * s.half[1] * s.half[2];
    case "capsule": return Math.PI * s.radius ** 2 * (2 * s.halfHeight) + (4 / 3) * Math.PI * s.radius ** 3;
    case "cylinder": return Math.PI * s.radius ** 2 * 2 * s.halfHeight;
    case "hull": { const [lo, hi] = aabb(s.vertices); return (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]) * 0.5; }
    case "compound": return s.parts.reduce((n, p) => n + shapeVolumeMm3(p), 0);
    default: return 0;
  }
}
/**
 * A placed asset's body's mass as the scene states it: its declared mass with its centre of mass and principal
 * inertia (body frame, metres), or its declared density, or the engine's default density, stated in the scene so a
 * reader of the scene sees it (the import's warnings say the asset declares none).
 */
function assetMass(p: AssetBodyPhysics, center: [number, number, number]): Record<string, unknown> {
  if (p.mass === undefined) return { density: p.density ?? ENGINE_DEFAULT_DENSITY };
  if (!p.inertia) return { mass: p.mass };
  const com = p.centerOfMass ?? center;
  return {
    mass: p.mass,
    inertia: {
      com: com.map((x, d) => (x - center[d]!) * MM),
      principal: p.inertia.map((x) => x * MM * MM),
      ...(p.principalAxes ? { frame: p.principalAxes } : {}),
    },
  };
}

/** A scene id from anything: lowercase letters, digits and dashes, unique within `used`. */
function sceneId(raw: string, used: Set<string>): string {
  let base = raw.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "body";
  if (!/^[a-z0-9]/.test(base)) base = `b${base}`;
  let id = base, n = 1;
  while (used.has(id)) id = `${base}-${++n}`;
  used.add(id);
  return id;
}
/** At most `max` points of a mesh (every k-th vertex), relative to `c`, in metres. */
function hullPoints(v: ArrayLike<number>, c: [number, number, number], max = 1024): number[][] {
  const n = v.length / 3, step = Math.max(1, Math.ceil(n / max)), out: number[][] = [];
  for (let i = 0; i < n; i += step) out.push([(v[3 * i]! - c[0]) * MM, (v[3 * i + 1]! - c[1]) * MM, (v[3 * i + 2]! - c[2]) * MM]);
  return out;
}
/**
 * A body's triangles (mm, world) as the format's shape (m, relative to `c`): one hull when they are convex, or when the
 * file asks for one (`hullOnly`), else their convex pieces. Decomposed relative to the centre, so the cache holds across
 * a move. A placed model drawn as an instance (`instance`) is decomposed in its file's frame, once per file however
 * often and at whatever angle it is placed, and its pieces are placed.
 */
function meshShape(v: ArrayLike<number>, idx: ArrayLike<number>, c: [number, number, number], hullOnly: boolean, instance?: BodyGeom["instance"]): { shape: Record<string, unknown>; meta?: Omit<SceneColliderMeta, "bodyId"> } {
  if (hullOnly) return { shape: { type: "hull", points: hullPoints(v, c) } };
  const d = instance ? fileDecomposition(instance.key, instance.vertices, idx) : convexDecomposition(Float32Array.from(v, (x, i) => x - c[i % 3]!), idx);
  if (d.pieces.length < 2) return { shape: { type: "hull", points: hullPoints(v, c) } };
  const pieces = d.pieces.map((p) => hullPoints(instance ? transformPoints(p.flat(), instance.matrix) : p.flat(), instance ? c : [0, 0, 0]));
  return { shape: { type: "hulls", pieces }, meta: { pieces: pieces.length, error: d.error, volumeFrom: d.volumeFrom, cached: d.cached } };
}

/** The convex pieces of a placed file, in its frame, by the file's key: made when a world first needs them. */
const fileDecompositions = new Map<string, ReturnType<typeof convexDecomposition>>();
const FILE_DECOMPOSITIONS_KEPT = 256;
function fileDecomposition(key: string, vertices: Float32Array, idx: ArrayLike<number>): ReturnType<typeof convexDecomposition> {
  const had = fileDecompositions.get(key);
  if (had) return { ...had, cached: true };
  const made = convexDecomposition(vertices, idx);
  fileDecompositions.set(key, made);
  if (fileDecompositions.size > FILE_DECOMPOSITIONS_KEPT) fileDecompositions.delete(fileDecompositions.keys().next().value!);
  return made;
}


/** An authored shape (mm, body frame) as the format's shape (m), or null when it has no counterpart. */
function formatShape(s: ColliderShape, center: [number, number, number]): Record<string, unknown> | null {
  switch (s.type) {
    case "sphere": return { type: "sphere", r: s.radius * MM };
    case "box": return { type: "box", hx: s.half[0] * MM, hy: s.half[1] * MM, hz: s.half[2] * MM };
    case "capsule": return s.axis && (s.axis[0] || s.axis[1]) ? null : { type: "capsule", r: s.radius * MM, half: s.halfHeight * MM };
    case "cylinder": return s.axis && (s.axis[0] || s.axis[1]) ? null : { type: "cylinder", r: s.radius * MM, half: s.halfHeight * MM };
    case "hull": return { type: "hull", points: hullPoints(s.vertices, center) };
    case "trimesh": return { type: "mesh", vertices: Array.from(s.vertices, (x, i) => (x - center[i % 3]!) * MM), indices: Array.from(s.indices) };
    case "heightfield":
      // The engine's own heightfield (fixed, as a heightfield must be): one height per sample, a fifth of the bytes of
      // the same grid as triangles, so a zoom-15 tile fits a launch.
      return { type: "heightfield", nx: s.nx, ny: s.ny, sx: s.sizeX * MM, sy: s.sizeY * MM, heights: Array.from(s.heights, (h) => h * MM) };
    case "compound": {
      // Each hull or triangle part is a convex piece of its own.
      const pieces = s.parts.filter((p) => (p.type === "hull" || p.type === "trimesh") && p.vertices.length >= 12).map((p) => hullPoints((p as { vertices: ArrayLike<number> }).vertices, center));
      return pieces.length === 1 ? { type: "hull", points: pieces[0] } : pieces.length ? { type: "hulls", pieces: pieces.slice(0, 64) } : null;
    }
  }
}

/**
 * A cloth's fabric in the format's terms (SI): the binding's material, else the body's engineering grade, read from the
 * materials tables (a row that states a fabric: ./fabric.ts in 3d-core), with the binding's own numbers over it. A grade
 * no table has, or a row with no fabric, is said in `unmapped`; the cloth is then plain-woven cotton.
 */
function clothFabric(doc: ThreeDDocument, g: BodyGeom, binding: DynamicsBinding | undefined, materials: readonly (EngineeringMaterial & Partial<FabricColumns>)[], unmapped: string[]): Record<string, unknown> {
  const grade = binding?.material ?? bodyMetaOf(doc, { id: g.bodyId, featureIds: g.featureLineage ?? [g.featureId] })?.engineering?.material;
  let base: Record<string, unknown> = { ...DEFAULT_FABRIC, stretch: [...(DEFAULT_FABRIC.stretch as number[])] };
  if (grade) {
    const row = findMaterial(grade, materials as EngineeringMaterial[]) as (EngineeringMaterial & Partial<FabricColumns>) | null;
    const f = row ? fabricOfRow(row) : { error: `no materials table has ${grade}` };
    if ("error" in f) unmapped.push(`cloth ${g.bodyId}: ${f.error}; its fabric is plain-woven cotton's`);
    else base = { ...f };
  }
  const own = binding?.fabric ?? {};
  if (binding?.mass !== undefined && own.density === undefined && g.vertices && g.indices) base.density = binding.mass / meshAreaM2(g.vertices, g.indices);
  return {
    ...base,
    ...(own.density !== undefined ? { density: own.density } : {}),
    ...(own.stretch !== undefined ? { stretch: own.stretch } : {}),
    ...(own.shear !== undefined ? { shear: own.shear } : {}),
    ...(own.bend !== undefined ? { bend: own.bend } : {}),
  };
}
/**
 * A mesh's vertices with the points it repeats welded (within 1 µm): the vertices (mm, flat), the triangles over them, and
 * each mesh vertex's welded index. A uv seam or a mesh of loose triangles would otherwise be cloth in pieces. Given the
 * mesh's uv (per vertex), `uv` is each kept triangle's corners' uv (six numbers a triangle), read before the weld: a
 * welded point on a seam, or a pole repeated with a u per triangle, has more than one uv, and each triangle keeps its own.
 */
export function weldVertices(v: ArrayLike<number>, idx: ArrayLike<number>, uv?: ArrayLike<number>): { vertices: number[]; indices: number[]; uv?: number[]; map: Int32Array; welded: boolean } {
  const n = v.length / 3, map = new Int32Array(n), seen = new Map<string, number>(), vertices: number[] = [];
  for (let i = 0; i < n; i++) {
    const key = `${Math.round(v[3 * i]! * 1000)},${Math.round(v[3 * i + 1]! * 1000)},${Math.round(v[3 * i + 2]! * 1000)}`;
    let k = seen.get(key);
    if (k === undefined) {
      k = vertices.length / 3;
      seen.set(key, k);
      vertices.push(v[3 * i]!, v[3 * i + 1]!, v[3 * i + 2]!);
    }
    map[i] = k;
  }
  const indices: number[] = [], corners: number[] = [];
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = map[idx[t]!]!, b = map[idx[t + 1]!]!, c = map[idx[t + 2]!]!;
    if (a === b || b === c || a === c) continue;
    indices.push(a, b, c);
    if (uv) for (let k = 0; k < 3; k++) corners.push(uv[2 * idx[t + k]!]!, uv[2 * idx[t + k]! + 1]!);
  }
  return { vertices, indices, ...(uv ? { uv: corners } : {}), map, welded: vertices.length / 3 !== n };
}
/**
 * A cloth's mesh joined to no finer than `spacing` (mm): its edges shorter than that collapsed, shortest first, each
 * group of joined points no wider than `spacing` (so a ring of short edges joins in pieces, not into one point), a group
 * with a pin held where the pin is. The triangles left with two corners in one group are dropped, and so is a second
 * triangle on the same three points; the rest keep their uv. `map` takes each point of the mesh to its particle.
 *
 * Why: a mesh's needle triangles (the fan at a sphere's pole: a beanie's crown, edges of 0.3 mm against 6 mm) have
 * points of a twentieth of the cloth's mass and hinges no sub-step can hold; a fold there turns a needle inside out and
 * its hinge throws its points at tens of metres a second, for ever (the exocortex beanie's crown, 2026-11-04).
 */
export function coarsenMesh(v: ArrayLike<number>, idx: ArrayLike<number>, uv: ArrayLike<number> | undefined, pins: readonly number[], spacing: number): { vertices: number[]; indices: number[]; uv?: number[]; map: Int32Array; joined: boolean } {
  const n = v.length / 3, parent = Int32Array.from({ length: n }, (_, i) => i), count = new Float64Array(n).fill(1), at = Float64Array.from(v), span = new Float64Array(n), pinned = new Uint8Array(n);
  for (const p of pins) if (p < n) pinned[p] = 1;
  const root = (i: number) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const edges: [number, number, number][] = [], seen = new Set<number>();
  for (let t = 0; t + 2 < idx.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = idx[t + k]!, b = idx[t + ((k + 1) % 3)]!, key = a < b ? a * n + b : b * n + a;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push([Math.hypot(v[3 * a]! - v[3 * b]!, v[3 * a + 1]! - v[3 * b + 1]!, v[3 * a + 2]! - v[3 * b + 2]!), a, b]);
    }
  edges.sort((x, y) => x[0] - y[0]);
  let joined = false;
  for (const [len, a0, b0] of edges) {
    if (len >= spacing) break;
    const a = root(a0), b = root(b0);
    if (a === b || (pinned[a] && pinned[b])) continue;
    const w = count[a]! + count[b]!, c = [0, 1, 2].map((d) => (at[3 * a + d]! * count[a]! + at[3 * b + d]! * count[b]!) / w);
    // The joined group's place: its points' mean, or its pin's.
    const keep = pinned[b] ? b : a, drop = keep === a ? b : a, place = pinned[keep] ? [0, 1, 2].map((d) => at[3 * keep + d]!) : c;
    const reach = (g: number) => span[g]! + Math.hypot(at[3 * g]! - place[0]!, at[3 * g + 1]! - place[1]!, at[3 * g + 2]! - place[2]!);
    const wide = Math.max(reach(a), reach(b));
    if (wide > spacing / 2) continue;
    parent[drop] = keep;
    count[keep] = w;
    span[keep] = wide;
    for (let d = 0; d < 3; d++) at[3 * keep + d] = place[d]!;
    joined = true;
  }
  if (!joined) return { vertices: Array.from(v), indices: Array.from(idx), ...(uv ? { uv: Array.from(uv) } : {}), map: Int32Array.from({ length: n }, (_, i) => i), joined };
  const id = new Int32Array(n).fill(-1), vertices: number[] = [];
  for (let i = 0; i < n; i++) {
    const g = root(i);
    if (id[g] === -1) {
      id[g] = vertices.length / 3;
      vertices.push(at[3 * g]!, at[3 * g + 1]!, at[3 * g + 2]!);
    }
  }
  const map = Int32Array.from({ length: n }, (_, i) => id[root(i)]!);
  const indices: number[] = [], corners: number[] = [], kept = new Set<string>();
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = map[idx[t]!]!, b = map[idx[t + 1]!]!, c = map[idx[t + 2]!]!;
    if (a === b || b === c || a === c) continue;
    const key = [a, b, c].sort((x, y) => x - y).join(",");
    if (kept.has(key)) continue;
    kept.add(key);
    indices.push(a, b, c);
    if (uv) for (let k = 0; k < 6; k++) corners.push(uv[2 * t + k]!);
  }
  return { vertices, indices, ...(uv ? { uv: corners } : {}), map, joined };
}
/**
 * Each vertex a pin may name, with the vertices of the drawn mesh that are it: through a placed file's `sourceVertex`
 * (a file's vertex drawn once per triangle corner), or each drawn vertex itself.
 */
function drawnVertices(sourceVertex: ArrayLike<number> | undefined, n: number): Map<number, number[]> {
  const out = new Map<number, number[]>();
  const source = sourceVertex && sourceVertex.length === n ? sourceVertex : null;
  for (let i = 0; i < n; i++) {
    const k = source ? source[i]! : i, list = out.get(k);
    if (list) list.push(i);
    else out.set(k, [i]);
  }
  return out;
}
/** A triangle mesh's area (m², from mm). */
function meshAreaM2(v: ArrayLike<number>, idx: ArrayLike<number>): number {
  let a = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const i = 3 * idx[t]!, j = 3 * idx[t + 1]!, k = 3 * idx[t + 2]!;
    const ux = v[j]! - v[i]!, uy = v[j + 1]! - v[i + 1]!, uz = v[j + 2]! - v[i + 2]!, wx = v[k]! - v[i]!, wy = v[k + 1]! - v[i + 1]!, wz = v[k + 2]! - v[i + 2]!;
    a += 0.5 * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx);
  }
  return a * MM * MM || 1;
}

/** How `documentToSimScene` compiles: plain data, so the session's host compiles from what the page sends (design-scene.ts). */
export interface SimSceneOptions {
  phase?: DynPhase;
  plan?: StagePlan;
  name?: string;
  linked?: ThreeDDocument;
  /** The rows of the materials tables along the document's search path, nearest first (a cloth's fabric is read there). */
  materials?: readonly (EngineeringMaterial & Partial<FabricColumns> & Partial<RodColumns>)[];
  /** The document's rods where they are, ends resolved (the rebuild's `rods`; `../ui/model/rods.ts`). */
  rods?: readonly RodGeom[];
  /** The document's ports where they are (the rebuild's `ports`): its sockets become each rod set's `sockets`. */
  ports?: readonly PortFrame[];
  /** The most sub-steps a cloth takes per engine step (a live preview's budget; absent, the kernel's). */
  clothSubsteps?: number;
  /** A solid no cloth rests on collides as one hull (the live preview: no convex decomposition, a quick world). */
  solidsAsHulls?: boolean;
  /**
   * The device definitions the declared scene's robots name, by the ref it names them by: a robot whose base floats (a
   * person, world/sim-bodies.js) is placed as its bodies and constraints (`people`). Absent: none is read here.
   */
  devices?: Readonly<Record<string, unknown>>;
  /**
   * The bodies of placed files whose scenes come with them (`<externalPart … scene />`) that their scenes state in a
   * feature's place, by the body's path here (`place/kit-cart-1` → `place-kit-cart-1`): world/placed-scenes.js
   * withPlacedScenes. A placed body under such a path is drawn where that scene body is, as it is in its own file.
   */
  stated?: Readonly<Record<string, string>>;
}

/** What a scene is compiled from: the document, its tessellated bodies and the options (`documentToSimScene`). */
export interface SimSceneInput {
  doc: ThreeDDocument;
  geoms: BodyGeom[];
  options: SimSceneOptions;
}

/**
 * The definitions the document's simulation places robots of (each by its ref): its declared scene's robots and the
 * `<unit>`s its scene drives (world/designs.js unitRobots: a state's track, a policy, an agent). What a page or a run
 * reads before it compiles (`SimSceneOptions.devices`), so a robot of bodies (a person, a forklift) is placed as its bodies.
 */
export function sceneRobotDevices(doc: Pick<ThreeDDocument, "placements" | "dynamics"> & { scene?: Record<string, unknown> }): string[] {
  const scene = (doc.scene ?? {}) as { robots?: { id?: string; device?: unknown }[] };
  const declared = (scene.robots ?? []).filter((r) => typeof r?.device === "string");
  const ids = new Set(Object.values(scene).flatMap((v) => (Array.isArray(v) ? v.flatMap((x) => (x && typeof x === "object" && "id" in x ? [String((x as { id: unknown }).id)] : [])) : [])));
  const placed = unitRobots(doc.placements, doc.dynamics?.states, doc.dynamics?.state, new Set(declared.map((r) => String(r.id))), ids, [], scene);
  return [...new Set([...declared.map((r) => r.device as string), ...placed.map((r) => r.device)])];
}

/**
 * Compile a document + its tessellated geometry into a `.sim.json` scene. `phase` collapses the document's
 * per-family activation into the families live then (default `simulation`: what running a design means).
 */
export function documentToSimScene(doc: ThreeDDocument, geoms: BodyGeom[], opts: SimSceneOptions = {}): CompiledScene {
  // An instance's vertices, placed, for the reads below that take them as they are (bounds, a hull, a cloth's group):
  // made here for this compile, not kept.
  geoms = geoms.map((g) => (g.instance && !g.vertices ? { ...g, vertices: transformPoints(g.instance.vertices, g.instance.matrix) } : g));
  // The rebuild already placed the joints with their bodies; the authored document remains the editing source.
  if (opts.linked) doc = { ...opts.linked, dynamics: { ...doc.dynamics, joints: opts.linked.dynamics?.joints } };
  const dyn = doc.dynamics ?? {};
  const plan = opts.plan ?? documentStagePlan(doc);
  const live = new Set(activeSolvers(dyn, opts.phase ?? "simulation"));
  const kinds = stageBodyKinds(plan);
  const env = environmentForDocument(doc as never);
  const air = airFromEnvironment(env);
  const used = new Set<string>(), bodies: Record<string, unknown>[] = [], particles: Record<string, unknown>[] = [], constraints: Record<string, unknown>[] = [];
  const meta: SceneBodyMeta[] = [], jointMeta: SceneJointMeta[] = [], colliders: SceneColliderMeta[] = [], unmapped: string[] = [];
  const grouped: GroupMember[] = [];
  const bodyIdForFeature = new Map<string, string>(), sceneOfBody = new Map<string, { id: string; center: [number, number, number] }>();
  for (const g of geoms) {
    bodyIdForFeature.set(g.featureId, g.bodyId);
    for (const f of g.featureLineage ?? []) if (!bodyIdForFeature.has(f)) bodyIdForFeature.set(f, g.bodyId);
  }
  // A cloth's collision group: the bodies its binding names, else the rigid bodies whose bounds come near it. Found
  // first, so a fixed body a cloth rests on is given its own triangles (its real surface), not a hull.
  const bindingOf = (g: BodyGeom) => {
    // A binding may name one body by its id (a placed part's `gantry_rear/g1__beam`), ahead of its feature's.
    const own = dyn.bindings?.find((b) => b.feature === g.bodyId);
    return own ?? dyn.bindings?.find((b) => b.feature === g.featureId || g.featureLineage?.includes(b.feature)) ?? globBinding(dyn.bindings, g.bodyId);
  };
  const clothGroups = new Map<string, Set<string>>();
  if (live.has("cloth"))
    for (const g of geoms) {
      if (!(g.isMesh && (kinds.get(g.featureId) ?? "rigid") === "cloth" && g.vertices && g.indices)) continue;
      const named = bindingOf(g)?.collide;
      const group = new Set<string>();
      if (named) for (const f of named) group.add(bodyIdForFeature.get(f) ?? f);
      else {
        const [lo, hi] = aabb(g.vertices), pad = Math.max(20, 0.25 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]));
        for (const o of geoms) {
          if (o === g || (o.isMesh && (kinds.get(o.featureId) ?? "rigid") !== "rigid")) continue;
          if (o.center.every((c, d) => c + o.radius >= lo[d]! - pad && c - o.radius <= hi[d]! + pad)) group.add(o.bodyId);
        }
      }
      clothGroups.set(g.bodyId, group);
    }
  // A rod's collision group: its binding's, else the bodies near it (as a cloth's).
  const rodGroups = new Map<string, Set<string>>();
  if (live.has("rod"))
    for (const r of opts.rods ?? []) {
      const named = dyn.bindings?.find((b) => b.feature === r.featureId && b.solver === "rod")?.collide;
      const group = new Set<string>();
      if (named) for (const f of named) group.add(bodyIdForFeature.get(f) ?? f);
      else {
        const pts = r.strands.flat(), [lo, hi] = aabb(pts.flat()), pad = 20;
        for (const o of geoms) {
          if (o.isMesh && (kinds.get(o.featureId) ?? "rigid") !== "rigid") continue;
          if (o.center.every((c, d) => c + o.radius >= lo[d]! - pad && c - o.radius <= hi[d]! + pad)) group.add(o.bodyId);
        }
      }
      rodGroups.set(r.featureId, group);
    }
  const clothTargets = new Set([...clothGroups.values(), ...rodGroups.values()].flatMap((s) => [...s]));
  const clothSets: { set: Record<string, unknown>; group: Set<string> }[] = [];
  // The floor: everything stands on the ground plane z = 0.
  const groundId = sceneId("ground", used);
  bodies.push({ id: groundId, shape: { type: "box", hx: 1000, hy: 1000, hz: 0.5 }, at: [0, 0, -0.5], type: "fixed", color: [0.35, 0.37, 0.36] });
  // The bodies a rod's end is soldered or crimped to (a part's leads): while editing they are kinematic, not fixed, so
  // a person or an agent moves the part in the live world (`move`) and its leads bend with it into the sockets.
  const leadBodies = new Set((opts.rods ?? []).flatMap((r) => [r.from, r.to]).filter((e) => e && e.body !== undefined && (e.hold === "solder" || e.hold === "crimp")).map((e) => e!.body!));
  // A body the declared scene states under a feature's id is that feature's body: one name, one thing. The feature
  // makes no body of its own; it is drawn where the declared body is (a placed model and the colliders its author gave
  // it: a pallet, a tote, a trailer of a factory floor, which the floor's policies name by that id).
  // A placed file's body its scene states (`place/kit-cart-1/tube` under `place/kit-cart-1`): the longest path that is stated.
  const placedStated = (bodyId: string) => {
    if (!opts.stated) return undefined;
    for (let path = bodyId; path; path = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "") {
      const id = opts.stated[path];
      if (id !== undefined) return declaredBodies.get(id);
    }
    return undefined;
  };
  const declaredBodies = new Map(((Array.isArray(doc.scene?.bodies) ? doc.scene.bodies : []) as { id?: unknown; at?: number[]; rot?: number[] }[]).filter((b) => typeof b?.id === "string").map((b) => [b.id as string, b]));
  for (const g of geoms) {
    // A binding may name one body by its id (a placed part's `gantry_rear/g1__beam`), ahead of its feature's.
    const own = dyn.bindings?.find((b) => b.feature === g.bodyId);
    const binding = own ?? dyn.bindings?.find((b) => b.feature === g.featureId || g.featureLineage?.includes(b.feature)) ?? globBinding(dyn.bindings, g.bodyId);
    const kind: SceneBodyKind = g.isMesh ? (kinds.get(g.featureId) ?? "rigid") : "rigid";
    // The feature itself, or the placed file it is part of (a part of several features: each of them is drawn where
    // the body is; a kit cart's tubes each made a fixed body of their own, and the AMR stood stuck against them).
    const stated = kind === "rigid" ? (declaredBodies.get(g.featureId) ?? (g.featureLineage ?? []).map((f) => declaredBodies.get(f)).find(Boolean) ?? placedStated(g.bodyId)) : undefined;
    if (stated) {
      const pivot = [0, 1, 2].map((d) => (stated.at?.[d] ?? 0) / MM) as [number, number, number];
      meta.push({ bodyId: g.bodyId, featureId: g.featureId, kind: "rigid", sceneId: stated.id as string, center: g.center, pivot, ...(stated.rot ? { rest: stated.rot as [number, number, number, number] } : {}) });
      sceneOfBody.set(g.bodyId, { id: stated.id as string, center: pivot });
      continue;
    }
    const id = sceneId(g.bodyId, used);
    const at = g.center.map((x) => x * MM);
    if (kind === "cloth" && g.vertices && g.indices && live.has("cloth")) {
      const welded = weldVertices(g.vertices, g.indices, g.uv && g.uv.length === (2 * g.vertices.length) / 3 ? g.uv : undefined);
      // A pin is a vertex held where it is drawn, or held at a point of its own (where a force drag let it go): the
      // vertex starts there and its rest stays the mesh's.
      // A pin of a placed file's mesh names the file's vertex: every vertex drawn of it (welded below into one particle).
      const drawn = drawnVertices(g.sourceVertex, welded.map.length);
      const pins = (binding?.pins ?? []).map((pin) => (typeof pin === "number" ? { vertex: pin } : pin)).flatMap((pin) => (drawn.get(pin.vertex) ?? []).map((vertex) => ({ ...pin, vertex })));
      // The cloth is stepped at no finer than its radius (coarsenMesh): points nearer than that are within one another's
      // contact anyway. Joined at half of it, the exocortex beanie (its hem pinned) cycled at its crown at 0.8 m/s for ever
      // under a ribbon across it, at 16 sub-steps; at its radius it rests. Each drawn point takes its particle's place.
      const radius = Math.max(0.002, g.radius * MM * 0.02);
      const weld = coarsenMesh(welded.vertices, welded.indices, welded.uv, pins.map((pin) => welded.map[pin.vertex]!), radius / MM);
      const map = weld.joined ? Int32Array.from(welded.map, (k) => weld.map[k]!) : welded.map;
      const indices = weld.indices, edges = clothEdges(indices).n;
      const start = weld.vertices.map((x) => x * MM), moved = pins.some((pin) => "at" in pin);
      for (const pin of pins) if ("at" in pin && pin.at) for (let d = 0; d < 3; d++) start[3 * map[pin.vertex]! + d] = pin.at[d]! * MM;
      const set: Record<string, unknown> = {
        // Damped as a rod is (2 /s): the still air and the fabric's own friction take a drape's motion. Undamped, a sheet
        // dropped on a person never came to rest (bunker's top sheet still moved 10 to 40 mm a second after 20 s), so
        // the live world never slept and its folds were the frozen waves of the fall.
        id, kind: "cloth", radius, damping: 2, record: deformRecord(weld.vertices.length / 3),
        ...(binding?.friction !== undefined ? { friction: binding.friction } : {}),
        cloth: {
          mesh: { vertices: start, indices, ...(weld.uv ? { uv: weld.uv } : {}), ...(moved ? { rest: weld.vertices.map((x) => x * MM) } : {}) },
          pin: pins.length ? [...new Set(pins.map((pin) => map[pin.vertex]!))] : "none",
          fabric: clothFabric(doc, g, binding, opts.materials ?? [], unmapped),
          ...(binding?.restScale ? { rest_scale: binding.restScale } : {}),
          ...(binding?.direction ? { direction: binding.direction } : {}),
          forces: edges > MAX_RECORDED_EDGES ? { edges: false } : true,
          ...(opts.clothSubsteps ? { max_substeps: opts.clothSubsteps } : {}),
        },
      };
      for (const k of ["stiffness", "bend"]) if (binding?.params?.[k] !== undefined) unmapped.push(`cloth ${g.bodyId}: params.${k} is unitless and not read; a cloth's ${k === "bend" ? "bending (N·m)" : "stretch (N/m)"} is its fabric's`);
      particles.push(set);
      clothSets.push({ set, group: clothGroups.get(g.bodyId) ?? new Set() });
      meta.push({ bodyId: g.bodyId, featureId: g.featureId, kind, sceneId: id, center: g.center, ...(welded.welded || weld.joined ? { vertexMap: map } : {}) });
      continue;
    }
    if (kind === "soft" && g.vertices && live.has("soft")) {
      const pts: number[][] = [];
      for (let i = 0; i < g.vertices.length; i += 3) pts.push([g.vertices[i]! * MM, g.vertices[i + 1]! * MM, g.vertices[i + 2]! * MM]);
      particles.push({ id, kind: "soft", radius: Math.max(0.002, g.radius * MM * 0.03), record: deformRecord(pts.length), stiffness: Number(binding?.params?.stiffness ?? 0.4), init: { points: pts } });
      meta.push({ bodyId: g.bodyId, featureId: g.featureId, kind, sceneId: id, center: g.center });
      continue;
    }
    if (kind === "particles" && g.vertices && live.has("particles")) {
      const [lo, hi] = aabb(g.vertices), r = Number(binding?.params?.radius ?? 3) * MM, vol = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]) * MM ** 3;
      const count = Math.max(1, Math.min(4096, Math.floor(vol / (2 * r) ** 3)));
      particles.push({ id, kind: "granular", max: count, radius: r, record: deformRecord(count), init: { box: [lo.map((x) => x * MM), hi.map((x) => x * MM)], count } });
      meta.push({ bodyId: g.bodyId, featureId: g.featureId, kind, sceneId: id, center: g.center });
      continue;
    }
    const asset = g.physics;
    const tris = asset?.collider && asset.collider.indices.length >= 3 ? { v: asset.collider.positions, i: asset.collider.indices } : g.vertices && g.indices && g.indices.length >= 3 ? { v: g.vertices, i: g.indices } : undefined;
    let shape: Record<string, unknown> | null;
    const held = binding?.fixed === true || asset?.fixed === true || !live.has("rigid");
    const leadsMove = !live.has("rigid") && binding?.fixed !== true && asset?.fixed !== true && leadBodies.has(g.bodyId);
    // A body that takes no contacts, or that its group's hulls stand in for, needs no collider of its own: no
    // decomposition is made of it (an assembly of a thousand such bodies would stall the page's thread).
    const shapeless = (binding?.contacts === false || (binding?.group !== undefined && binding.fixed !== true)) && !clothTargets.has(g.bodyId);
    if (shapeless) shape = { type: "sphere", r: Math.max(g.radius, 1) * MM };
    else if (g.shape) shape = formatShape(g.shape, g.center);
    else if (held && !leadsMove && tris && tris.v.length >= 9 && clothTargets.has(g.bodyId))
      // A fixed body a cloth rests on: its triangles, so the cloth meets its real surface (and no decomposition is made).
      shape = { type: "mesh", vertices: Array.from(tris.v, (x, i) => (x - g.center[i % 3]!) * MM), indices: Array.from(tris.i) };
    else if (opts.solidsAsHulls && !g.isMesh && g.vertices && g.vertices.length >= 12) shape = { type: "hull", points: hullPoints(g.vertices, g.center) };
    else if (tris && tris.v.length >= 12) {
      const made = meshShape(tris.v, tris.i, g.center, asset?.convexHull === true, asset?.collider ? undefined : g.instance);
      shape = made.shape;
      if (made.meta) colliders.push({ bodyId: g.bodyId, ...made.meta });
    } else shape = g.vertices && g.vertices.length >= 12 ? { type: "hull", points: hullPoints(g.vertices, g.center) } : { type: "sphere", r: Math.max(g.radius, 1) * MM };
    if (!shape) {
      unmapped.push(`body ${g.bodyId}: its authored ${g.shape!.type} shape (an axis off Z) has no counterpart; drawn as its bounding sphere`);
    }
    // Outside the phases where Collision is live (editing), a body is held where it is drawn.
    const fixed = binding?.fixed === true || asset?.fixed === true || shape?.type === "mesh" || shape?.type === "heightfield" || !live.has("rigid");
    const moved = fixed && leadsMove && shape?.type !== "mesh" && shape?.type !== "heightfield";
    // What the body is made of (its `<body engineering>` grade, a row of the materials tables) gives its density,
    // friction and restitution where nothing nearer states them: a binding of the body, then the placed asset's own
    // physics, then the grade, then a binding of its feature (docs/engineering.md § a material is a grade).
    const grade = gradeOf(doc, g, opts.materials ?? [], unmapped);
    const friction = own?.friction ?? asset?.friction ?? grade?.friction ?? binding?.friction;
    const restitution = own?.restitution ?? asset?.restitution ?? grade?.restitution ?? binding?.restitution;
    const density = grade ? grade.densityGCm3 * 1e-6 : DENSITY;
    bodies.push({
      id, shape: shape ?? { type: "sphere", r: Math.max(g.radius, 1) * MM }, at,
      ...(moved ? { type: "kinematic" } : fixed ? { type: "fixed" } : asset && own?.mass === undefined ? assetMass(asset, g.center) : { mass: Math.max(binding?.mass ?? (g.shape ? shapeVolumeMm3(g.shape) : geomVolumeMm3(g)) * density, 1e-6) }),
      ...(friction !== undefined ? { friction } : {}),
      ...(restitution !== undefined ? { restitution } : {}),
      ...(grade ? { grade: grade.id } : {}),
    });
    meta.push({ bodyId: g.bodyId, featureId: g.featureId, kind: "rigid", sceneId: id, center: g.center });
    sceneOfBody.set(g.bodyId, { id, center: g.center });
    if (binding?.contacts === false) bodies[bodies.length - 1]!.sensor = true;
    if (binding?.group && !fixed) grouped.push({ group: binding.group, id, g, contacts: binding.contacts !== false });
  }
  mergeGroups(grouped, bodies, meta, sceneOfBody, used);
  // What each rod's binding names to collide with (absent: the bodies near it, and every other rod and cloth).
  const rodNamed = new Map((opts.rods ?? []).map((r) => [r.featureId, dyn.bindings?.find((b) => b.feature === r.featureId && b.solver === "rod")?.collide] as const));
  const clothOfFeature = new Map(meta.filter((m) => m.kind === "cloth").flatMap((m) => [[m.featureId, m.sceneId], [m.bodyId, m.sceneId]] as const));
  const rodMeta = live.has("rod") ? rodSets(opts.rods ?? [], rodGroups, rodNamed, clothOfFeature, sceneOfBody, opts.materials ?? [], used, particles, unmapped, opts.ports ?? []) : [];
  for (const c of clothSets) {
    const ids = [...c.group].map((b) => sceneOfBody.get(b)?.id).filter((x): x is string => !!x);
    for (const b of c.group) if (!sceneOfBody.has(b)) unmapped.push(`cloth ${String(c.set.id)}: it collides with ${b}, which is not a rigid body of the scene`);
    // The bodies first (a cloth's force record is per body, in this order), then the rod sets rodSets added.
    if (ids.length) c.set.collide = [...ids, ...((c.set.collide as string[] | undefined) ?? [])];
  }
  // Joints name features; the scene names bodies. Resolved through the lineage. A placed asset's joints name its
  // bodies by their ids.
  const assetJoints: DynamicsJoint[] = geoms.flatMap((g) =>
    (g.physics?.joints ?? []).map((j) => ({ id: j.id, kind: j.kind, a: g.bodyId, ...(j.relativeTo ? { b: j.relativeTo } : {}), anchor: j.anchor, ...(j.axis ? { axis: j.axis } : {}), ...(j.limits ? { limits: j.limits } : {}), home: j.home })),
  );
  for (const j of [...(dyn.joints ?? []), ...assetJoints]) {
    const a = sceneOfBody.get(bodyIdForFeature.get(j.a) ?? j.a);
    let b = j.b === undefined ? undefined : sceneOfBody.get(bodyIdForFeature.get(j.b) ?? j.b);
    if (!a || (j.b !== undefined && !b)) {
      unmapped.push(`joint ${j.id}: it names a body that is not in the scene`);
      continue;
    }
    if (!b) {
      // A joint to the world: a fixed anchor body at the joint's anchor.
      const anchorId = sceneId(`anchor-${j.id}`, used);
      bodies.push({ id: anchorId, shape: { type: "sphere", r: 0.001 }, at: j.anchor.map((x) => x * MM), type: "fixed" });
      b = { id: anchorId, center: j.anchor as [number, number, number] };
    }
    if (j.kind === "screw" && !(typeof j.pitch === "number" && j.pitch !== 0)) {
      unmapped.push(`joint ${j.id}: a screw joint needs its pitch (mm per turn); the joint is not in the scene`);
      continue;
    }
    const type = j.kind;
    // Limits are radians where a joint turns and millimetres where it slides, as the document states them; the
    // slide is the scene's unit (metres). A cylindrical joint's `limits` bound its turn and its `travel` its slide;
    // a planar joint's `limits` bound its turn about the plane's normal; a screw's `limits` bound its turn, and so its slide.
    // The bodies start where the assembly solver placed them, with the joint at its `home` (`3d-core/assembly.ts`), and
    // the engine counts a joint's motion from where it starts; so its limits and a position drive's target, stated in
    // the joint's own value, are counted from home here.
    const home = j.home ?? 0;
    const homeTravel = j.homeTravel ?? 0;
    const turnLimits = j.limits && (type === "revolute" || type === "cylindrical" || type === "screw" || type === "planar")
      ? ([j.limits[0] - home, j.limits[1] - home] as [number, number])
      : undefined;
    const slideLimits = type === "prismatic" && j.limits ? [(j.limits[0] - home) * MM, (j.limits[1] - home) * MM] as [number, number] : undefined;
    const travel = type === "cylindrical" && j.travel
      ? (j.travel.map((x) => (x - homeTravel) * MM) as [number, number])
      : undefined;
    const rel = (c: [number, number, number]) => j.anchor.map((x, d) => (x - c[d]!) * MM);
    // The engine counts a joint's value as its `b`'s motion relative to its `a` (its motor, its limits, a screw's tie);
    // the document as its `a`'s relative to its `b`. So the scene's `a` is the body the joint is relative to, and its
    // `b` the body that moves: a target, a limit and a recorded value mean the same number in both.
    const act = j.actuator && j.actuator.mode === "position" && j.actuator.target !== undefined && (type === "revolute" || type === "prismatic" || type === "screw")
      ? { ...j.actuator, target: j.actuator.target - home }
      : j.actuator;
    const cid = sceneId(`joint-${j.id}`, used);
    const bodyB = j.b === undefined ? undefined : (bodyIdForFeature.get(j.b) ?? j.b);
    jointMeta.push({ jointId: j.id, sceneId: cid, bodyId: bodyIdForFeature.get(j.a) ?? j.a, ...(bodyB ? { relativeTo: bodyB } : {}) });
    constraints.push({
      id: cid, type, a: b.id, b: a.id, anchor_a: rel(b.center), anchor_b: rel(a.center),
      ...(type === "revolute" || type === "prismatic" || type === "universal" || type === "cylindrical" || type === "screw" || type === "planar" ? { axis: j.axis ?? [0, 0, 1] } : {}),
      ...((turnLimits ?? slideLimits) ? { limits: turnLimits ?? slideLimits } : {}),
      ...(travel ? { travel } : {}),
      ...(type === "screw" ? { pitch: j.pitch! * MM, ...(j.efficiency !== undefined ? { efficiency: j.efficiency } : {}) } : {}),
      ...(act && (type === "revolute" || type === "prismatic" || type === "screw")
        ? { motor: act.mode === "torque" ? { torque: act.target ?? 0, ...(act.maxForce !== undefined && act.maxForce > 0 ? { max: act.maxForce } : {}) } : { ...(act.mode === "velocity" ? { velocity: act.target ?? 0 } : { target: act.target ?? 0 }), stiffness: act.gain ?? 50, damping: (act.gain ?? 50) * 0.1 } }
        : {}),
    });
  }
  // Contacts name bodies as a check does (id, name, part number, `*`); the scene names the rigid bodies they are.
  const contacts: Record<string, unknown>[] = [], contactMeta: SceneContactMeta[] = [];
  const rigidOf = (selector: string) => geoms.filter((g) => sceneOfBody.has(g.bodyId) && namesBody(selector, doc, { id: g.bodyId, featureIds: [g.featureId, ...(g.featureLineage ?? [])] })).map((g) => g.bodyId);
  const paired = new Map<string, string>();
  for (const c of dyn.contacts ?? []) {
    const a = rigidOf(c.a), b = c.b === undefined ? [] : rigidOf(c.b);
    if (!a.length || (c.b !== undefined && !b.length)) {
      unmapped.push(`contact ${c.id}: ${!a.length ? c.a : c.b} names no rigid body of the scene; the contact is not in the scene`);
      continue;
    }
    const sa = a.map((x) => sceneOfBody.get(x)!.id), sb = c.b === undefined ? [groundId] : b.map((x) => sceneOfBody.get(x)!.id);
    const clash = sa.flatMap((x) => sb.map((y) => (x === y ? `${x} is on both sides` : paired.has(x < y ? `${x} ${y}` : `${y} ${x}`) ? `${x} and ${y} are already contact ${paired.get(x < y ? `${x} ${y}` : `${y} ${x}`)}` : ""))).find(Boolean);
    if (clash) {
      unmapped.push(`contact ${c.id}: ${clash}; the contact is not in the scene`);
      continue;
    }
    for (const x of sa) for (const y of sb) paired.set(x < y ? `${x} ${y}` : `${y} ${x}`, c.id);
    const cid = sceneId(`contact-${c.id}`, used);
    contactMeta.push({ contactId: c.id, sceneId: cid, a, b });
    contacts.push({
      id: cid, a: sa, b: sb,
      ...(c.collide !== undefined ? { collide: c.collide } : {}),
      ...(c.friction !== undefined ? { friction: c.friction } : {}),
      ...(c.restitution !== undefined ? { restitution: c.restitution } : {}),
      ...(c.report ? { report: c.report } : {}),
    });
  }
  // Sources: a fluid source is a fluid emitter; the rest have no 3-D field yet.
  const fluidSources = (dyn.sources ?? []).filter((s) => s.kind === "fluid" && s.enabled !== false);
  if (fluidSources.length && live.has("fluid")) {
    const r = Number(fluidSources[0]!.params?.radius ?? 10) * MM;
    particles.push({
      id: sceneId("fluid", used), kind: "fluid", max: 4096, radius: r, record: false,
      sources: fluidSources.map((s) => ({ at: s.at.map((x) => x * MM), ...(s.dir ? { dir: s.dir } : {}), rate: s.rate ?? 200, speed: Number(s.params?.velocity ?? 300) * MM })),
      collide: meta.filter((m) => m.kind === "rigid").map((m) => m.sceneId).slice(0, 32),
    });
  }
  for (const s of dyn.sources ?? []) if (s.kind !== "fluid" && s.enabled !== false) unmapped.push(`source ${s.id} (${s.kind}): the format has no 3-D ${s.kind} field yet`);
  // A family counts as ASKED when a stage of the plan runs it or a binding names it (not merely live by default).
  const asked = new Set<string>([...plan.stages.map((st) => st.solver), ...(dyn.bindings ?? []).map((b) => b.solver)]);
  for (const f of live) if (asked.has(f) && !["rigid", "constraint", "cloth", "rod", "soft", "particles", "fluid"].includes(f)) unmapped.push(`the ${f} family: not in the format yet`);
  // A fixed solid wholly under the ground plane with its top on it (a room's floor slab) holds up nothing the ground
  // does not: its collider only doubles the ground's contacts, and two coplanar floors under one foot threw a person
  // who stepped on both. It stays a body (drawn, measured) and becomes a sensor; a joint or contact rule keeps it solid.
  const named = new Set([...constraints.flatMap((c) => [c.a, c.b]), ...contacts.flatMap((c) => [c.a, c.b].flat())].filter((x): x is string => typeof x === "string"));
  for (const b of bodies) {
    if (b.type !== "fixed" || b.id === groundId || named.has(b.id as string)) continue;
    const zs = bodyZs(b);
    if (zs && Math.abs(zs[1]) < 1e-6 && zs[0] < -1e-6) b.sensor = true;
  }
  const hz = dyn.timestep ? Math.max(30, Math.min(2000, Math.round(1 / dyn.timestep))) : 240;
  const scene: SimScene = {
    name: opts.name ?? doc.name ?? "design",
    description: `compiled from the 3D document ${doc.name ?? ""} (wave G: the one simulation format)`.trim(),
    hz,
    record_hz: Math.min(hz, 30),
    gravity: env.gravityMps2,
    // The air an aircraft flies in (world/sim-flight.js): the document's own wind, temperature and pressure, when it
    // states a wind (the Matrix's weather stream writes it); a document that states none compiles to a scene with no air.
    ...(doc.environment?.bulkFlowMps && air ? { air } : {}),
    bodies,
    ...(constraints.length ? { constraints } : {}),
    ...(contacts.length ? { contacts } : {}),
    ...(particles.length ? { particles } : {}),
  };
  const graded = doc.scene && Array.isArray(doc.scene.bodies) ? { ...doc.scene, bodies: (doc.scene.bodies as Record<string, unknown>[]).map((b) => withGrade(b, (id) => findMaterial(id, opts.materials ?? []))) } : doc.scene;
  // A person declared in a document that has nothing else to stand on (no features, no declared bodies: a blank file
  // the Library dropped a person into) stands on the compiled floor.
  const personOnNothing = !!graded && !Array.isArray(graded.bodies) && ((graded.robots ?? []) as { device?: string }[]).some((r) => !!floatingDynamics((opts.devices as Record<string, unknown> | undefined)?.[r.device ?? ""]));
  const declared = graded ? mergeDeclaredScene(scene, graded, { fromFeatures: meta.length > 0 || particles.length > 0 || personOnNothing, floor: groundId }) : scene;
  const declaredRobots = new Set(((declared as { robots?: { id: string }[] }).robots ?? []).map((r) => r.id));
  const ids = new Set(Object.values(declared).flatMap((v) => (Array.isArray(v) ? v.flatMap((x) => (x && typeof x === "object" && "id" in x ? [String((x as { id: unknown }).id)] : [])) : [])));
  const placed = unitRobots(doc.placements, dyn.states, dyn.state, declaredRobots, ids, unmapped, declared as Record<string, unknown>);
  const withRobots: SimScene = placed.length ? { ...declared, robots: [...(((declared as { robots?: unknown[] }).robots) ?? []), ...placed] } : declared;
  // A robot whose base floats (a person) is its bodies and constraints from here on: the engine, the policies and the
  // view all read the scene as placed.
  const persons = opts.devices ? placeBodyRobots(withRobots, opts.devices as Record<string, unknown>) : null;
  const merged = (persons?.scene ?? withRobots) as SimScene;
  const people: CompiledPerson[] = (persons?.people ?? []).map((p) => ({ id: p.id, device: p.device, look: p.look, at: p.at, yaw: p.yaw, carried: [...p.carried], cloths: p.cloths, strands: p.strands, ...(p.ghost ? { ghost: true as const } : {}), ...(p.rest ? { rest: p.rest } : {}) }));
  const fixedBodies = new Set(((merged.bodies ?? []) as Record<string, unknown>[]).filter((b) => b.type === "fixed" || b.type === "kinematic").map((b) => String(b.id)));
  const states = compileStates(dyn.states, meta, unmapped, fixedBodies, new Set([...declaredRobots, ...placed.map((r) => r.id)]));
  if (dyn.state !== undefined && !(dyn.state in states)) unmapped.push(`the starting state ${dyn.state} is not one of the document's states`);
  // Each person's routine walked on the floor's map: a goal it cannot reach is named, at the build.
  const routes = people.length ? (humanoidRouteProblems(merged) as RouteProblem[]) : [];
  return { scene: merged, bodies: meta, joints: jointMeta, contacts: contactMeta, colliders, rods: rodMeta, unmapped, states, ...(dyn.state !== undefined && dyn.state in states ? { state: dyn.state } : {}), ...(people.length ? { people } : {}), ...(routes.length ? { routes } : {}) };
}

/** The lowest and highest z of a body's shape where it is placed (turned by its `rot`), or null for a shape it cannot read. */
function bodyZs(b: { at?: number[]; rot?: number[]; shape?: unknown }): [number, number] | null {
  const sh = b.shape as { type?: string; hx?: number; hy?: number; hz?: number; points?: number[][]; pieces?: number[][][] } | undefined, z0 = b.at?.[2] ?? 0;
  const pts = sh?.type === "box" && typeof sh.hx === "number" && typeof sh.hy === "number" && typeof sh.hz === "number"
    ? [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => [x * sh.hx!, y * sh.hy!, z * sh.hz!])))
    : sh?.points ?? sh?.pieces?.flat();
  if (!pts?.length) return null;
  // The z of q·p·q⁻¹ for q = [x, y, z, w]: 2(xz − wy)·px + 2(yz + wx)·py + (1 − 2(x² + y²))·pz.
  const [x, y, z, w] = b.rot ?? [0, 0, 0, 1];
  const r = [2 * (x! * z! - w! * y!), 2 * (y! * z! + w! * x!), 1 - 2 * (x! * x! + y! * y!)];
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) {
    const pz = r[0]! * p[0]! + r[1]! * p[1]! + r[2]! * p[2]!;
    (lo = Math.min(lo, pz)), (hi = Math.max(hi, pz));
  }
  return [z0 + lo, z0 + hi];
}

/**
 * One scene from what the features compile to and what the document declares (`<slot name="scene">`, the scene format
 * of world/sim.js; docs/formats.md § a 3D document's units). Each list of the declared scene joins the compiled list of
 * its name, and every id is one name in one namespace: an id both sides use is refused by name, never renamed. A
 * setting the declared scene states (hz, gravity, air, seed …) is the author's and stands over the compiled default.
 * The compiled floor (`floor`, the ground plane every compiled body stands on) is a default too: a declared body of
 * its id stands over it. A document whose features compile to no body (`fromFeatures` false) steps its declared scene
 * unchanged, field for field, so a scene moved from a world into a document steps the same frames.
 */
export function mergeDeclaredScene(compiled: SimScene, declared: Record<string, unknown>, { fromFeatures = true, floor = "ground" }: { fromFeatures?: boolean; floor?: string } = {}): SimScene {
  if (!fromFeatures) return { name: compiled.name, ...declared } as SimScene;
  const isList = (v: unknown): v is Record<string, unknown>[] => Array.isArray(v) && v.length > 0 && v.every((x) => x && typeof x === "object" && !Array.isArray(x));
  const lists = (s: Record<string, unknown>) => Object.entries(s).filter(([, v]) => isList(v)) as [string, Record<string, unknown>[]][];
  if (isList(declared.bodies) && declared.bodies.some((b) => b.id === floor)) compiled = { ...compiled, bodies: (compiled.bodies as Record<string, unknown>[]).filter((b) => b.id !== floor) };
  const ids = new Map<string, string>();
  for (const [field, list] of [...lists(compiled), ...lists(declared)])
    for (const x of list) {
      if (typeof x?.id !== "string") continue;
      const at = ids.get(x.id);
      if (at) throw Error(`the declared scene's ${field} ${x.id}: the id is already one of the ${at} of this document's simulation; one name, two things`);
      ids.set(x.id, field);
    }
  const out: Record<string, unknown> = { ...compiled };
  for (const [k, v] of Object.entries(declared)) out[k] = isList(v) && isList(compiled[k]) ? [...compiled[k], ...v] : v;
  return out as SimScene;
}

/** A polyline resampled at `step` along its length (its ends kept), at least 3 points. */
export function resample(pts: readonly (readonly number[])[], step: number): number[][] {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0]! - pts[i - 1]![0]!, pts[i]![1]! - pts[i - 1]![1]!, pts[i]![2]! - pts[i - 1]![2]!));
  const L = cum[cum.length - 1]!, n = Math.max(2, Math.round(L / step)), out: number[][] = [];
  let k = 0;
  for (let j = 0; j <= n; j++) {
    const s = (L * j) / n;
    while (k < pts.length - 2 && cum[k + 1]! < s) k++;
    const t = cum[k + 1]! > cum[k]! ? (s - cum[k]!) / (cum[k + 1]! - cum[k]!) : 0;
    out.push([0, 1, 2].map((d) => pts[k]![d]! + (pts[k + 1]![d]! - pts[k]![d]!) * t));
  }
  return out;
}

/**
 * The document's rods as rod sets: one set per material and section, so rods of one kind (a breadboard's jumpers, a
 * head's 71 ribbon cables) meet each other both ways and cost one set's contact, not one per rod; each strand keeps its
 * own `up` (the set's `up` per strand). Each strand is laid at its node spacing, its ends held where they are (a body's
 * ends on the scene body, in its frame), colliding with its group's bodies and the other cloth and rod sets: all of
 * them, or, when every rod of the set has a binding that names what it collides with, the rods and cloths named there
 * (the helmet's hair and its cables, on two sides of the shell, never meet and are not tested against each other).
 */
function rodSets(
  rods: readonly RodGeom[],
  groups: Map<string, Set<string>>,
  named: Map<string, readonly string[] | undefined>,
  clothOfFeature: Map<string, string>,
  sceneOfBody: Map<string, { id: string; center: [number, number, number] }>,
  materials: readonly (EngineeringMaterial & Partial<FabricColumns> & Partial<RodColumns>)[],
  used: Set<string>,
  particles: Record<string, unknown>[],
  unmapped: string[],
  ports: readonly PortFrame[] = [],
): SceneRodMeta[] {
  // The document's sockets, each where its body is (metres, in that body's frame, as an end's `at`), by its port's
  // reference: where a free end of any set can be seated (`seat { socket }`), and the socket an end at a port is in.
  const sockets = ports.filter((p) => p.hold === "insert").map((p) => {
    const body = p.body !== undefined ? sceneOfBody.get(p.body) : undefined, l = Math.hypot(...p.axis) || 1;
    return { id: p.ref, ...(body ? { body: body.id } : {}), at: p.at.map((x, d) => (x - (body ? body.center[d]! : 0)) * MM), axis: p.axis.map((v) => v / l), depth: (p.depth ?? 5) * MM, retention: p.retention ?? 1 };
  });
  const socketIds = new Set(sockets.map((k) => k.id));
  const sets = new Map<string, { set: Record<string, unknown>; strands: number[][][]; ups: (number[] | null)[]; attach: Record<string, unknown>[]; pins: { node: number; at: number[] }[]; collide: Set<string>; deformables: Set<string> | null; rods: string[]; nodes: number }>();
  const meta: SceneRodMeta[] = [];
  for (const r of rods) {
    const law = rodSectionOf(r.material, r.section, materials);
    if (law.problem) unmapped.push(`rod ${r.featureId}: ${law.problem}`);
    const key = JSON.stringify([law.section, law.material ?? null, !!r.guides]);
    let entry = sets.get(key);
    if (!entry) {
      const id = sceneId(`rods-${r.material ?? "rod"}`, used);
      entry = { set: { id, kind: "rod", damping: 2, friction: 0.4, record: false, rod: { strands: [], section: law.section, ...(law.material ? { material: law.material } : {}), forces: true, ...(r.guides ? GUIDES : {}) }, ...(r.guides ? { iterations: 1 } : {}) }, strands: [], ups: [], attach: [], pins: [], collide: new Set(), deformables: new Set(), rods: [], nodes: 0 };
      sets.set(key, entry);
    }
    // Its node spacing: its own, else its length over 24 but at most ROD_SEGMENT_MM (a count alone leaves a long ribbon
    // one straight segment through a bend near a held end), at least two of its diameters.
    const outer = outerDiameterMm(law.section as Record<string, unknown>);
    const strandsHere: [number, number][] = [];
    let segment = 0;
    for (const [k, s] of r.strands.entries()) {
      const L = s.slice(1).reduce((a, p, i) => a + Math.hypot(p[0] - s[i]![0], p[1] - s[i]![1], p[2] - s[i]![2]), 0);
      segment = r.segment ?? Math.max(Math.min(L / 24, ROD_SEGMENT_MM), 2 * outer);
      // Guide strands are stepped at their own points (a head of hair's 8 a strand), not laid again at a spacing.
      const pts = (r.guides && r.segment === undefined ? s : resample(s, segment)).map((p) => p.map((x) => x * MM));
      if (r.guides && r.segment === undefined) segment = L / Math.max(1, s.length - 1);
      if (!(r.guides && r.segment === undefined)) {
        for (const [end, at] of [[r.from, 0], [r.to, 1]] as const) {
          if (!end) continue;
          const radius = bendRadiusNearEnd(s, at === 0, segment);
          if (radius < segment) unmapped.push(`rod ${r.featureId}: its segment (${+segment.toFixed(2)} mm) is longer than its bend radius (${+radius.toFixed(2)} mm) near its held ${at === 0 ? "start" : "end"}; a segment cannot follow that bend, so the end can read a force a shorter segment does not: state \`segment\` at most ${+Math.max(radius / 2, 2 * outer).toFixed(2)}`);
        }
      }
      const first = entry.nodes;
      entry.strands.push(pts);
      entry.ups.push(r.up ? [...r.up] : null);
      entry.nodes += pts.length;
      strandsHere.push([first, pts.length]);
      // A pinned point: the node nearest its distance along the strand, held at its point.
      for (const pin of r.pins ?? []) {
        if ((pin.strand ?? 0) !== k) continue;
        let along = 0, node = 0, best = Infinity;
        for (let i = 0; i < pts.length; i++) {
          if (i) along += Math.hypot(pts[i]![0]! - pts[i - 1]![0]!, pts[i]![1]! - pts[i - 1]![1]!, pts[i]![2]! - pts[i - 1]![2]!) / MM;
          if (Math.abs(along - pin.along) < best) [best, node] = [Math.abs(along - pin.along), i];
        }
        // The strand starts through the pin: the pinned node's offset spread over it, falling to none at its two ends,
        // so it starts in the shape it was let go in, not with one node pulled out of line.
        const off = pin.at.map((x, d) => x * MM - pts[node]![d]!);
        for (let i = 0; i < pts.length; i++) {
          const w = i <= node ? (node ? i / node : 1) : (pts.length - 1 - i) / (pts.length - 1 - node);
          for (let d = 0; d < 3; d++) pts[i]![d]! += w * off[d]!;
        }
        entry.pins.push({ node: first + node, at: pin.at.map((x) => x * MM) });
      }
      for (const [end, node] of [[r.from, first], [r.to, first + pts.length - 1]] as const) {
        if (!end) continue;
        const body = end.body !== undefined ? sceneOfBody.get(end.body) : undefined;
        if (end.body !== undefined && !body) {
          unmapped.push(`rod ${r.featureId}: its end is held on ${end.body}, which is not a body of the scene; the end is held in place`);
        }
        // An end held on a body where it is drawn is each strand's own end (a head of hair: each root where it grows);
        // an end at a port is the port's.
        const own = end.port === undefined, tip = node === first ? s[0]! : s[s.length - 1]!;
        const at = (own ? tip : end.at).map((x, d) => (x - (body ? body.center[d]! : 0)) * MM);
        entry.attach.push({
          node, hold: end.hold, at, ...(body ? { body: body.id } : {}),
          ...(end.hold !== "pin" ? { axis: end.hold === "insert" ? end.axis : leavingAxis(own ? { axis: [0, 0, 0] } : end, node === first ? pts : [...pts].reverse()) } : {}),
          ...(end.hold === "insert" ? { depth: (end.depth ?? 5) * MM, retention: end.retention ?? 1 } : {}),
          ...(end.hold === "insert" && end.port && socketIds.has(end.port) ? { socket: end.port } : {}),
        });
      }
    }
    for (const b of groups.get(r.featureId) ?? []) entry.collide.add(b);
    entry.rods.push(r.featureId);
    // The deformables it meets: those its binding names, else all (null).
    const list = named.get(r.featureId);
    if (!list) entry.deformables = null;
    else if (entry.deformables) for (const f of list) entry.deformables.add(f);
    meta.push({ featureId: r.featureId, sceneId: String(entry.set.id), strands: strandsHere, segment });
  }
  const ids = [...sets.values()].map((e) => String(e.set.id));
  const setOfRod = new Map([...sets.values()].flatMap((e) => e.rods.map((f) => [f, String(e.set.id)] as const)));
  for (const e of sets.values()) {
    const rod = e.set.rod as Record<string, unknown>;
    rod.strands = e.strands;
    // One `up` for every strand when they agree, else one per strand.
    if (e.ups.some((u) => u)) rod.up = e.ups.every((u) => JSON.stringify(u) === JSON.stringify(e.ups[0])) ? e.ups[0] : e.ups;
    if (e.attach.length) rod.attach = e.attach;
    if (sockets.length) rod.sockets = sockets;
    if (e.pins.length) rod.pins = e.pins;
    const bodies = [...e.collide].map((b) => sceneOfBody.get(b)?.id).filter((x): x is string => !!x);
    // The other rod sets and every cloth of the scene: contact between deformables.
    const all = [...ids.filter((i) => i !== e.set.id), ...particles.filter((p) => p.kind === "cloth").map((p) => String(p.id))];
    const chosen = e.deformables && new Set([...e.deformables].map((f) => setOfRod.get(f) ?? clothOfFeature.get(f)).filter((x): x is string => !!x));
    const others = chosen ? all.filter((i) => chosen.has(i)) : all;
    if (bodies.length || others.length) e.set.collide = [...bodies, ...others];
    particles.push(e.set);
  }
  // A cloth meets the rods too.
  for (const p of particles) if (p.kind === "cloth" && ids.length) p.collide = [...((p.collide as string[] | undefined) ?? []), ...ids];
  return meta;
}
/**
 * Guide strands (a head of hair): stepped at their own points, they pass through each other, one sub-step and one
 * iteration a step (up to 4 when a node would move more than half its spacing: a falling head of hair is then slower
 * than real time, `limited`, not costlier). Measured on the exocortex helmet's 800 guides of 8 points (2026-11-03): the
 * tips rest within 0.01 mm of 8 sub-steps and 2 iterations, at about 5 ms a 240 Hz step in Node against 86 ms.
 */
const GUIDES = { substeps: 1, max_substeps: 4, strand_contact: false };
/** A section's outer diameter (mm), as the format states it (m). */
function outerDiameterMm(s: Record<string, unknown>): number {
  const layers = s.layers as { d: number }[] | undefined;
  if (layers) return layers[layers.length - 1]!.d / MM;
  if (s.w !== undefined) return Math.min(s.w as number, s.h as number) / MM;
  return (s.d as number) / MM;
}
/** The farthest a default node spacing goes (mm): a long ribbon is laid at this, not in 24 straight pieces. */
export const ROD_SEGMENT_MM = 2;
/**
 * The tightest bend (mm, the circle through three points in a row) within four segments of a strand's start (or end):
 * Infinity where it runs straight. A segment longer than this cannot follow the bend.
 */
export function bendRadiusNearEnd(pts: readonly (readonly number[])[], atStart: boolean, segment: number): number {
  const p = atStart ? pts : [...pts].reverse();
  let along = 0, best = Infinity;
  for (let i = 1; i + 1 < p.length && along < 4 * segment; i++) {
    const a = p[i - 1]!, b = p[i]!, c = p[i + 1]!;
    const ab = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!), bc = Math.hypot(c[0]! - b[0]!, c[1]! - b[1]!, c[2]! - b[2]!), ac = Math.hypot(c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!);
    along += ab;
    if (ab < 1e-9 || bc < 1e-9 || ac < 1e-9) continue;
    const u = [b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!], v = [c[0]! - a[0]!, c[1]! - a[1]!, c[2]! - a[2]!];
    const cross = Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!);
    if (cross > 1e-12) best = Math.min(best, (ab * bc * ac) / (2 * cross));
  }
  return best;
}
/** The direction a rod leaves a held end: the end's axis, or along the strand's first edge. */
function leavingAxis(end: { axis: readonly number[] }, pts: number[][]): number[] {
  const a = end.axis;
  if (Math.hypot(a[0]!, a[1]!, a[2]!) > 0) return [...a];
  const d = pts[1]!.map((x, k) => x - pts[0]![k]!);
  return d;
}

/**
 * Bounding sphere over a flat xyz position array — center at the bounding-box center, radius the max vertex
 * distance from it (as three.js computes it, so every tier gets the same numbers). Throws on an empty mesh: an
 * empty tessellation is a geometry-kernel failure, never a phantom body at the origin.
 */
export function boundingSphere(positions: ArrayLike<number>): {
  center: [number, number, number];
  radius: number;
} {
  if (!positions.length) {
    throw new Error(
      "boundingSphere: no vertices. An empty mesh means the geometry kernel produced nothing for this " +
        "body — a phantom 1 mm sphere at the world origin used to stand in for it, which turned a " +
        "tessellation failure into a body that silently existed somewhere else.",
    );
  }
  const [min, max] = aabb(positions);
  const center: [number, number, number] = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
  let r2 = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const dx = positions[i]! - center[0], dy = positions[i + 1]! - center[1], dz = positions[i + 2]! - center[2];
    r2 = Math.max(r2, dx * dx + dy * dy + dz * dz);
  }
  return { center, radius: Math.sqrt(r2) };
}
