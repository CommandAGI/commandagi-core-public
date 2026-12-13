// A DESIGN AS A ROBOT DESCRIPTION: URDF from a document's bodies and its joints (`dynamics.joints`, `<joint>` in code).
//
// URDF describes a tree of links joined by joints, in metres, each joint's frame placed relative to its parent link's.
// A design draws every body in one space, in millimetres, and names a joint by its anchor and axis in that space. So
// each link's frame stands where the joint that moves it is anchored (the root's at the origin), a joint's origin is
// its link's frame less its parent's, and a link's mesh is drawn back by its own frame. The meshes stay in
// millimetres: each `<mesh>` scales them by 0.001.
//
// What URDF cannot say is refused by name, never written as something else: a joint kind it has no word for, a body
// moved by two joints, a chain that loops. A body no joint moves is fixed to the root.
import type { DynamicsJoint, Vec3 } from "./types";

/** A body as the description writes it: its id in the design, the name a person reads, and its mesh file. */
export interface UrdfBody {
  id: string;
  name: string;
  /** The mesh's path from the URDF file (`meshes/base.stl`), its vertices in millimetres in the design's space. */
  mesh: string;
  /** Its mass and where its centre is (mm, the design's space), when the design gives its material or mass. */
  mass?: { kg: number; centre: Vec3; size: Vec3 };
}

/** The root link every tree hangs from. */
export const URDF_ROOT = "base_link";

const KINDS: Partial<Record<DynamicsJoint["kind"], string>> = { fixed: "fixed", revolute: "revolute", prismatic: "prismatic", planar: "planar" };
const m = (mm: number) => String(Math.round(mm * 1e3) / 1e6);
const xyz = (v: Vec3) => v.map(m).join(" ");
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const xml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
/** A name URDF tools accept as a link or joint name: letters, digits and `_`. */
export const urdfName = (s: string) => s.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "part";

/**
 * The URDF text of `bodies` joined by `joints`. A joint names its bodies by their ids (`a` moves, relative to `b`; no
 * `b`: the root). Throws, naming the joint, what URDF cannot hold.
 */
export function designUrdf(robot: string, bodies: readonly UrdfBody[], joints: readonly DynamicsJoint[]): string {
  const byId = new Map(bodies.map((b) => [b.id, b]));
  const names = new Map<string, string>();
  const used = new Set([URDF_ROOT]);
  for (const b of bodies) {
    let n = urdfName(b.name), k = 2;
    while (used.has(n)) n = `${urdfName(b.name)}_${k++}`;
    used.add(n);
    names.set(b.id, n);
  }
  // Each body's joint: the one that moves it.
  const moving = new Map<string, DynamicsJoint>();
  for (const j of joints) {
    if (!byId.has(j.a)) throw new Error(`joint ${j.id} moves "${j.a}", which is not a body of this design`);
    if (j.b !== undefined && !byId.has(j.b)) throw new Error(`joint ${j.id} moves its body relative to "${j.b}", which is not a body of this design`);
    if (!KINDS[j.kind]) throw new Error(`joint ${j.id} is ${j.kind}: URDF has fixed, revolute, continuous, prismatic and planar joints, and no ${j.kind} joint`);
    if (moving.has(j.a)) throw new Error(`${byId.get(j.a)!.name} is moved by two joints (${moving.get(j.a)!.id} and ${j.id}): a URDF link has one parent`);
    moving.set(j.a, j);
  }
  // Each link's frame in the design's space: where the joint that moves it is anchored; the root's at the origin.
  const frame = new Map<string, Vec3>();
  const frameOf = (id: string, seen: Set<string> = new Set()): Vec3 => {
    const kept = frame.get(id);
    if (kept) return kept;
    if (seen.has(id)) throw new Error(`the joints ${[...seen].map((s) => moving.get(s)!.id).join(", ")} make a loop: URDF is a tree`);
    seen.add(id);
    const j = moving.get(id);
    if (j?.b !== undefined) frameOf(j.b, seen);
    const at: Vec3 = j ? [...j.anchor] as Vec3 : [0, 0, 0];
    frame.set(id, at);
    return at;
  };
  const out = [`<?xml version="1.0"?>`, `<robot name="${xml(urdfName(robot))}">`, `  <link name="${URDF_ROOT}"/>`];
  for (const b of bodies) {
    const own = frameOf(b.id);
    const name = names.get(b.id)!;
    const mesh = `<geometry><mesh filename="${xml(b.mesh)}" scale="0.001 0.001 0.001"/></geometry>`;
    out.push(`  <link name="${name}">`);
    out.push(`    <visual><origin xyz="${xyz(sub([0, 0, 0], own))}" rpy="0 0 0"/>${mesh}</visual>`);
    out.push(`    <collision><origin xyz="${xyz(sub([0, 0, 0], own))}" rpy="0 0 0"/>${mesh}</collision>`);
    if (b.mass) {
      // The inertia is the solid box of the body's size and mass, about its centre: the design gives no tensor.
      const [x, y, z] = b.mass.size.map((v) => v / 1000) as Vec3;
      const k = b.mass.kg / 12;
      const e = (v: number) => v.toExponential(6);
      out.push(`    <!-- inertia: a solid box of the body's size -->`);
      out.push(`    <inertial><origin xyz="${xyz(sub(b.mass.centre, own))}" rpy="0 0 0"/><mass value="${e(b.mass.kg)}"/><inertia ixx="${e(k * (y * y + z * z))}" ixy="0" ixz="0" iyy="${e(k * (x * x + z * z))}" iyz="0" izz="${e(k * (x * x + y * y))}"/></inertial>`);
    }
    out.push(`  </link>`);
  }
  for (const b of bodies) {
    const j = moving.get(b.id);
    const parent = j?.b !== undefined ? j.b : null;
    const origin = sub(frameOf(b.id), parent ? frameOf(parent) : [0, 0, 0]);
    const kind = !j ? "fixed" : j.kind === "revolute" && !j.limits ? "continuous" : KINDS[j.kind]!;
    const name = j ? urdfName(j.id) : `${names.get(b.id)}_fixed`;
    out.push(`  <joint name="${xml(name)}" type="${kind}">`);
    out.push(`    <parent link="${parent ? names.get(parent) : URDF_ROOT}"/><child link="${names.get(b.id)}"/>`);
    out.push(`    <origin xyz="${xyz(origin)}" rpy="0 0 0"/>`);
    if (j && kind !== "fixed") {
      const axis = j.axis ?? [0, 0, 1];
      const len = Math.hypot(...axis) || 1;
      out.push(`    <axis xyz="${axis.map((v) => String(Math.round((v / len) * 1e6) / 1e6)).join(" ")}"/>`);
      if (kind === "revolute") out.push(`    <limit lower="${j.limits![0]}" upper="${j.limits![1]}" effort="0" velocity="0"/>`);
      if (kind === "prismatic") {
        if (!j.limits) throw new Error(`joint ${j.id} slides with no limits: a URDF prismatic joint needs them`);
        out.push(`    <limit lower="${m(j.limits[0])}" upper="${m(j.limits[1])}" effort="0" velocity="0"/>`);
      }
    }
    out.push(`  </joint>`);
  }
  out.push(`</robot>`, "");
  return out.join("\n");
}
