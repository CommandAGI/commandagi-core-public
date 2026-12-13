// Sim-viz seam — one pluggable renderer per non-fluid dynamics channel (molecular atoms, EM field lines,
// scalar-field volumes, …), mirroring the solver seam (`registerSolver`) on the physics side. Each viz
// module self-registers a factory at import; `Viewport` builds one of each and calls `update(ctx)` every
// frame, letting the viz pull whatever it needs from the live frame and add/remove its own Object3D on the
// shared sim group. Fluid stays special (its screen-space pass takes over the whole render in the loop) and
// is NOT routed through here.
//
// The whole point of this seam: new sim-kind renderers land as their own file with ZERO Viewport edits, so
// they can be built in parallel without stepping on each other or on the viewport.

import type * as THREE from "three";

/** A live sim frame as the viewport hands it to the viz layer (structural subset of SimStateFrame). */
export interface SimVizFrame {
  points?: Record<string, Float32Array>;
  fields?: Record<
    string,
    {
      dims: [number, number, number];
      origin: [number, number, number];
      spacing: [number, number, number];
      /** Scalar magnitude, one per cell. */
      data: number[];
      /** Optional raw vector field, 3 per cell (xyz). Present for direction-aware solvers (EM). */
      vec?: number[];
    }
  >;
}

export interface SimVizContext {
  document: import("@commandagi/3d-core/types").ThreeDDocument;
  /** The sim group — add/remove your Object3D here. Cleared by the viewport on sim teardown. */
  group: THREE.Group;
  /** The current live frame. */
  frame: SimVizFrame;
  /** The active camera (perspective or orthographic). */
  camera: THREE.Camera;
  /** The renderer (for viz that need render targets / capabilities). */
  renderer: THREE.WebGLRenderer;
  /** point-keys in `frame.points` that are granular PARTICLE bodies (rendered as grains, not deformable
   *  meshes). A viz that owns particles reads these; others ignore them. */
  particleIds: ReadonlySet<string>;
}

export interface SimViz {
  /** Called every frame the sim is live. Reconcile your Object3D to `ctx.frame`; no-op if your data is absent. */
  update(ctx: SimVizContext): void;
  /** Release GPU resources + detach from the group. */
  dispose(): void;
}

export type SimVizFactory = () => SimViz;

const factories: SimVizFactory[] = [];

/** Register a viz factory. Called at module load by each viz file; `simViz/index.ts` imports them all. */
export function registerSimViz(factory: SimVizFactory): void {
  factories.push(factory);
}

/** Instantiate one of every registered viz (call once per viewport, after the side-effect imports ran). */
export function createAllSimViz(): SimViz[] {
  return factories.map((f) => f());
}
