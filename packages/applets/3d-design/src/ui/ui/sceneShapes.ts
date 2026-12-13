/**
 * The bodies a design's scene declares by their shape alone (`<slot name="scene">` `bodies`: a box, a sphere, a cylinder
 * or a capsule with its `color`: a bench top, a cube, a pad), drawn in the 3D view as the simulation editor draws them,
 * where they stand, and moved with their bodies while the world plays. Before this layer the 3D app drew only a
 * design's features, units and people, so so101-cube opened in it as an arm over nothing (2026-11-23): no bench, no
 * cube, no pads, though the simulation editor showed them and the physics stepped them.
 *
 * Not drawn here: what something else draws (a body of a feature's id, a unit's, a robot's, a person's) and a floor
 * (a fixed box at least 2 m wide whose top is the ground plane: the view's own ground and backdrop stand there).
 * Positions are the scene's metres; the view is in millimetres.
 */
import * as THREE from "three";

type Shape = { type: string; hx?: number; hy?: number; hz?: number; r?: number; half?: number };
export type SceneBody = { id: string; shape?: Shape; at?: number[]; rot?: number[]; type?: string; color?: number[] };
type Pose = { p: number[]; q: number[] };

const MM = 1000;

/** Whether a declared body is a floor (pure): fixed, a box at least 2 m on a side, its top on z = 0. */
export function isFloor(b: SceneBody): boolean {
  const s = b.shape;
  return b.type === "fixed" && s?.type === "box" && (s.hx ?? 0) >= 1 && (s.hy ?? 0) >= 1 && Math.abs((b.at?.[2] ?? 0) + (s.hz ?? 0)) < 1e-3;
}

/** The declared bodies this layer draws (pure): a shape it knows, not a floor, and no other layer's id. */
export function drawnShapes(bodies: readonly SceneBody[] | undefined, drawnElsewhere: ReadonlySet<string>): SceneBody[] {
  return (bodies ?? []).filter((b) => b && typeof b.id === "string" && !drawnElsewhere.has(b.id) && !isFloor(b) && ["box", "sphere", "cylinder", "capsule"].includes(b.shape?.type ?? ""));
}

function geometryOf(s: Shape): THREE.BufferGeometry {
  if (s.type === "box") return new THREE.BoxGeometry(2 * (s.hx ?? 0) * MM, 2 * (s.hy ?? 0) * MM, 2 * (s.hz ?? 0) * MM);
  if (s.type === "sphere") return new THREE.SphereGeometry((s.r ?? 0) * MM, 32, 16);
  // A cylinder or a capsule stands along z, as the engine's (world/sim.js): three.js's stand along y.
  const g = s.type === "capsule" ? new THREE.CapsuleGeometry((s.r ?? 0) * MM, 2 * (s.half ?? 0) * MM, 8, 24) : new THREE.CylinderGeometry((s.r ?? 0) * MM, (s.r ?? 0) * MM, 2 * (s.half ?? 0) * MM, 32);
  g.rotateX(Math.PI / 2);
  return g;
}

export class SceneShapes {
  readonly group = new THREE.Group();
  private key = "";
  private readonly meshes = new Map<string, { mesh: THREE.Mesh; rest: Pose }>();

  constructor() {
    this.group.name = "scene-shapes";
  }

  /** Draw these bodies at their declared places; nothing is rebuilt while they are the same. */
  sync(bodies: readonly SceneBody[]): void {
    const key = JSON.stringify(bodies.map((b) => [b.id, b.shape, b.at, b.rot, b.color]));
    if (key === this.key) return;
    this.key = key;
    this.dispose();
    for (const b of bodies) {
      const c = b.color ?? [0.6, 0.6, 0.6];
      const mesh = new THREE.Mesh(geometryOf(b.shape!), new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(c[0] ?? 0.6, c[1] ?? 0.6, c[2] ?? 0.6, THREE.SRGBColorSpace), roughness: 0.62, metalness: 0.02 }));
      mesh.name = `scene-body:${b.id}`;
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.userData.sceneBody = b.id;
      const rest = { p: b.at ?? [0, 0, 0], q: b.rot ?? [0, 0, 0, 1] };
      this.place(mesh, rest);
      this.group.add(mesh);
      this.meshes.set(b.id, { mesh, rest });
    }
  }

  /** Each body where the world's newest frame puts it (`poseOf(id)`: metres and a quaternion), else where it was declared. */
  pose(poseOf: ((id: string) => Pose | null) | null): void {
    for (const [id, { mesh, rest }] of this.meshes) this.place(mesh, poseOf?.(id) ?? rest);
  }

  ids(): string[] {
    return [...this.meshes.keys()];
  }

  private place(mesh: THREE.Mesh, { p, q }: Pose): void {
    mesh.position.set((p[0] ?? 0) * MM, (p[1] ?? 0) * MM, (p[2] ?? 0) * MM);
    mesh.quaternion.set(q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 1);
  }

  dispose(): void {
    for (const { mesh } of this.meshes.values()) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      this.group.remove(mesh);
    }
    this.meshes.clear();
  }
}
