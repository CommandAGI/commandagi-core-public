/**
 * The 3D view of a lit interior (docs/formats.md § a lit interior): the interior's light (./interiorStudio.ts) and
 * the camera's modes over it.
 *
 * - **orbit**: the editor's own camera, the room drawn in its light.
 * - **cinematic**: a lens of 35 mm on a full-frame sensor (a 38° vertical view at 16:9; `lens` another), focus on what it looks at,
 *   depth of field, vignette and grain; a camera path of key frames (`path`, `t` from 0 to 1) eased between them.
 * - **engineering**: the studio's even light and the editor's edges, no lens: what is where, read plainly.
 */
import * as THREE from "three";
import { lightingProblem, resolveLighting, type PlacedLighting } from "@commandagi/3d-core/interior-lighting";
import type { GpuBudget } from "../gpuBudget";
import { INTERIOR_BUDGET_HIGH, INTERIOR_BUDGET_LOW, InteriorStudio, LOOK_CINEMATIC, LOOK_PLAIN } from "./interiorStudio";
import { lightingSignature } from "./placedLighting";
import { DetailCulling } from "./detailCulling";
import type { ReadRef } from "../surfaceMaps";

/** Walking in first person is the 3D editor's walk mode (../walk, docs/fpv-walker.md), not a camera of this view. */
export type CameraMode = "orbit" | "cinematic" | "engineering";
type Vec3 = [number, number, number];

export interface InteriorHooks {
  casters: () => THREE.Object3D[];
  bodyMeshes: (id: string) => THREE.Mesh[];
  /** The editor's overlays (grid, axes, backdrop): hidden while the room is drawn lit. */
  overlays: () => THREE.Object3D[];
  /** Copy each body's visibility into its draw batch (../drawBatches `sync`). */
  syncBatches: () => void;
  host: HTMLElement;
  camera: THREE.PerspectiveCamera;
  /** Place the editor's orbit camera at `eye`, looking at `at` (mm). */
  setOrbit: (eye: Vec3, at: Vec3) => void;
  /** The point the orbit camera looks at (mm): the cinematic lens focuses there when it follows no path. */
  orbitCentre?: () => Vec3;
  /** The units' group: a unit a run's frame moves does not bake the room's light again (its count does). */
  units?: () => THREE.Object3D | null;
  /** How the document's refs are read (the daylight's view), or null. */
  readRef?: () => ReadRef | null;
}

const CINE_FOV = 38;

export class InteriorView {
  private readonly studio: InteriorStudio;
  private list: readonly PlacedLighting[] = [];
  private listSig = "";
  private bodiesDirty = true;
  private bodiesSig = "";
  mode: CameraMode = "orbit";
  private path: { eye: Vec3; at: Vec3 }[] = [];
  private pathT = 0;
  private fov0 = 45;
  private hidden: THREE.Object3D[] = [];
  private failed: string | null = null;
  private readonly culling = new DetailCulling();
  private cullDirty = true;

  /** The engineering view's section: the room cut at two thirds of its height, the roof and what hangs high left out. */
  private readonly section = [new THREE.Plane(new THREE.Vector3(0, 0, -1), 0)];
  private sectioned = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    budget: GpuBudget,
    private readonly hooks: InteriorHooks,
  ) {
    this.studio = new InteriorStudio(renderer, budget.tier === "full" ? INTERIOR_BUDGET_HIGH : INTERIOR_BUDGET_LOW, hooks.casters, hooks.bodyMeshes, () => hooks.readRef?.() ?? null);
    this.fov0 = hooks.camera.fov;
  }

  /** Whether the room is drawn in its own light now (the studio's lights stand down). */
  get lit(): boolean {
    return this.mode !== "engineering" && !this.failed;
  }

  setLighting(list: readonly PlacedLighting[]): void {
    this.list = list;
    this.listSig = lightingSignature(list);
  }

  bodiesChanged(): void {
    this.bodiesDirty = true;
    this.cullDirty = true;
  }

  /**
   * Draw the view's own pass with only the bodies it can see at a size (./detailCulling): the bake, the probes and the
   * mirror see every body, so the culling is applied around the main pass alone, and the batches copy it before and after.
   */
  private culled(camera: THREE.PerspectiveCamera, heightPx: number, draw: () => void): void {
    if (this.cullDirty) {
      this.culling.rebuild(this.hooks.casters());
      this.cullDirty = false;
    }
    const undo = this.culling.apply(camera, heightPx);
    this.hooks.syncBatches();
    try {
      draw();
    } finally {
      undo();
      this.hooks.syncBatches();
    }
  }


  /** The bodies' box and a signature of what they are: a rebuild that keeps them keeps the baked light. */
  private bodies(): { box: THREE.Box3; sig: string } {
    return bodiesOf(this.hooks.casters(), this.hooks.units?.() ?? null);
  }

  /** Draw the frame. False: the caller draws its own view (the engineering view, or while the light is first baked). */
  draw(scene: THREE.Scene, active: THREE.Camera, camera: THREE.PerspectiveCamera): boolean {
    if (this.failed || this.mode === "engineering") {
      this.showOverlays();
      // The engineering view looks into the room from above: the roof and its steel are cut away at two thirds of the
      // room's height, so the floor's layout, the services and the guarding read in the studio's even light.
      const box = this.boundsOfLight();
      if (this.mode === "engineering" && box) {
        this.section[0]!.constant = box.min.z + (box.max.z - box.min.z) * 0.62;
        this.renderer.clippingPlanes = this.section;
        this.sectioned = true;
      }
      return false;
    }
    if (this.sectioned) {
      this.renderer.clippingPlanes = [];
      this.sectioned = false;
    }
    if (active !== camera) {
      this.showOverlays();
      return false;
    }
    if (this.bodiesDirty) {
      const b = this.bodies();
      this.bodiesDirty = false;
      this.bodiesSig = b.sig;
      // A lighting slot that cannot be drawn is said, with the placement it came from, and the studio draws the room.
      for (const l of this.list) {
        const problem = lightingProblem(l.lighting);
        if (problem) {
          this.failed = `${l.prefix || "this document"}: ${problem}`;
          console.error(`[interior] ${this.failed}`);
          return false;
        }
      }
      try {
        const inputs = resolveLighting(this.list);
        this.studio.set(inputs, b.box, `${this.listSig}|${this.bodiesSig}`);
      } catch (e) {
        this.failed = (e as Error).message;
        console.error(`[interior] ${this.failed}`);
        return false;
      }
    }
    this.hideOverlays();
    const box = this.boundsOfLight();
    if (box) {
      camera.far = Math.max(camera.far, box.getSize(new THREE.Vector3()).length() * 1.5);
      camera.near = Math.max(camera.near, 30);
      camera.updateProjectionMatrix();
    }
    this.studio.setLook(this.mode === "cinematic" ? LOOK_CINEMATIC : LOOK_PLAIN);
    if (this.mode === "cinematic") (LOOK_CINEMATIC as { focusM: number }).focusM = this.focus(camera);
    return this.studio.render(scene, camera, (cam, draw) => this.culled(cam, this.hooks.host.clientHeight * Math.min(window.devicePixelRatio, 2), draw));
  }

  private boundsOfLight(): THREE.Box3 | null {
    const u = this.studio.uniforms;
    if (u.intBoxMax.value.x <= u.intBoxMin.value.x) return null;
    return new THREE.Box3(u.intBoxMin.value.clone(), u.intBoxMax.value.clone());
  }

  /** The distance (m) to what the cinematic camera looks at: its path's target, else its orbit's centre. */
  private focus(camera: THREE.PerspectiveCamera): number {
    // Until 2026-11-24 a camera set by eye and point, with no path, focused at 10 m: a lab bench 3 m away was drawn
    // out of focus behind a sharp back wall.
    const at = this.path.length ? this.keyAt(this.pathT).at : this.hooks.orbitCentre?.() ?? null;
    if (at) return camera.position.distanceTo(new THREE.Vector3(...at)) / 1000;
    return 10;
  }

  private hideOverlays(): void {
    if (this.hidden.length) return;
    for (const o of this.hooks.overlays())
      if (o.visible) {
        o.visible = false;
        this.hidden.push(o);
      }
  }

  private showOverlays(): void {
    for (const o of this.hidden) o.visible = true;
    this.hidden = [];
  }


  private keyAt(t: number): { eye: Vec3; at: Vec3 } {
    const p = this.path, n = p.length;
    if (n === 1) return p[0]!;
    const x = Math.max(0, Math.min(1, t)) * (n - 1), k = Math.min(n - 2, Math.floor(x)), f = x - k;
    // Ease in and out between key frames: a dolly that starts and stops gently.
    const e = f * f * (3 - 2 * f);
    const lerp = (a: Vec3, b: Vec3): Vec3 => [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e, a[2] + (b[2] - a[2]) * e];
    return { eye: lerp(p[k]!.eye, p[k + 1]!.eye), at: lerp(p[k]!.at, p[k + 1]!.at) };
  }

  /** `__threed.interior(op)`: set the mode, the eye's height, a camera, a path and where along it; says the state. */
  /** The triangles of the bodies, by the kind of thing each is (its id's first part, digits dropped): what a frame costs. */
  census(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const g of this.hooks.casters())
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        const id = m.userData?.bodyId as string | undefined;
        if (!m.isMesh || !id || (m as unknown as THREE.BatchedMesh).isBatchedMesh) return;
        const geo = m.geometry as THREE.BufferGeometry;
        const tris = (geo.index ? geo.index.count : geo.getAttribute("position")?.count ?? 0) / 3;
        const kind = id.split("/")[0]!.replace(/[0-9]+$/, "");
        out[kind] = (out[kind] ?? 0) + Math.round(tris);
      });
    return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
  }

  control(op: { census?: boolean; mode?: CameraMode; eye?: Vec3; at?: Vec3; path?: { eye: Vec3; at: Vec3 }[]; t?: number; lens?: number }): Record<string, unknown> {
    const camera = this.hooks.camera;
    if (op.mode && op.mode !== this.mode) {
      this.mode = op.mode;
      camera.fov = op.mode === "cinematic" ? CINE_FOV : this.fov0;
      camera.updateProjectionMatrix();
      if (op.mode === "engineering") this.showOverlays();
    }
    // A cinematic lens of `lens` mm on a full-frame sensor (24 mm high): a longer one stacks a hall's lines up with depth.
    // A cinematic view that names no lens has the 35 mm one.
    if (this.mode === "cinematic" && (op.lens !== undefined || op.mode)) {
      camera.fov = op.lens && op.lens > 0 ? (2 * Math.atan(12 / op.lens) * 180) / Math.PI : CINE_FOV;
      camera.updateProjectionMatrix();
    }
    if (op.path) this.path = op.path;
    if (op.t !== undefined) this.pathT = op.t;
    if (op.eye && op.at) {
      this.hooks.setOrbit(op.eye, op.at);
    } else if (this.path.length && (op.path || op.t !== undefined)) {
      const k = this.keyAt(this.pathT);
      this.hooks.setOrbit(k.eye, k.at);
    }
    if (op.census) return this.census();
    return { mode: this.mode, failed: this.failed, culling: this.culling.stats, ...this.studio.info() };
  }

  dispose(): void {
    if (this.sectioned) this.renderer.clippingPlanes = [];
    this.showOverlays();
    this.hooks.camera.fov = this.fov0;
    this.hooks.camera.updateProjectionMatrix();
    this.studio.dispose();
  }
}

/** The bodies' box and a signature of what they are: a rebuild that keeps them keeps the baked light. */
export function bodiesOf(casters: readonly THREE.Object3D[], units: THREE.Object3D | null): { box: THREE.Box3; sig: string } {
  const box = new THREE.Box3(), tmp = new THREE.Box3();
  let n = 0, h = 0;
  // A unit's pose is not in the signature: a replay moves the arm every frame, and each frame baked the room's light
  // again (2026-11-24: the lab's replay drew half baked, washed out). What is placed, and how many, is.
  for (const g of casters)
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.geometry) return;
      // A draw batch is counted by what it holds: a placed room drawn in batches after the light was first baked was
      // otherwise no change, and its probes stayed as captured over an empty floor (2026-11-24: the wet lab under a
      // bench design, its ceiling black). Its box is the bodies' own meshes' (it keeps no vertices once uploaded).
      const batch = m as unknown as THREE.BatchedMesh;
      if (batch.isBatchedMesh) {
        n++;
        h = (h * 31 + batch.instanceCount * 7) | 0;
        return;
      }
      const geo = m.geometry as THREE.BufferGeometry;
      if (!geo.boundingBox) geo.computeBoundingBox();
      if (!geo.boundingBox || geo.boundingBox.isEmpty()) return;
      m.updateWorldMatrix(true, false);
      tmp.copy(geo.boundingBox).applyMatrix4(m.matrixWorld);
      box.union(tmp);
      n++;
      if (g !== units) h = (h * 31 + Math.round(tmp.min.x + tmp.max.y * 3 + tmp.max.z * 7)) | 0;
    });
  return { box, sig: `${n}:${h}` };
}
