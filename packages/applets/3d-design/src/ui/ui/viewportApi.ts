// Camera handles live with the document store so controls cannot target a different editor.

import type { RunBodyPose } from "../store/document";
import type { RunDesign } from "./runPose";
import type { SimCommand, SimRecord, SimRecorder } from "./simCommands";
import type { DeixisRegion, InteractionTarget } from "@commandagi/appkit-ui/editorDeixis";

export type ThreeDViewName = "iso" | "top" | "bottom" | "front" | "back" | "left" | "right";

export interface ThreeDCameraState {
  target: [number, number, number];
  radius: number;
  theta: number;
  phi: number;
}

/** One thing a ride camera can ride, as the ride picker lists it. */
export interface Rideable {
  id: string;
  label?: string;
  /** A track's kind, or `body` for a body or unit of the document. */
  kind: "aircraft" | "vessel" | "satellite" | "vehicle" | "body";
  /** live, recorded or simulated (a run's aircraft); a body of the document claims none. */
  timing?: "live" | "recorded" | "simulated";
  source?: string;
}

/** One thing under the pointer: an edge, a face, a body or a sketch's profile, with what makes it the selection. */
export interface ViewportHit {
  kind: "edge" | "face" | "body" | "sketch";
  label: string;
  select(): void;
}

/** A world layer of a georeferenced view (ThreeDViewportApi.worldLayers). */
export type WorldLayerId = "buildings" | "trees" | "clouds" | "aircraft" | "satellites" | "vessels";
export const WORLD_LAYERS: readonly WorldLayerId[] = ["buildings", "trees", "clouds", "aircraft", "satellites", "vessels"];
/** The kind of track each traffic layer shows (./trackLayer). */
export const WORLD_TRACK_KIND: Partial<Record<WorldLayerId, string>> = { aircraft: "aircraft", satellites: "satellite", vessels: "vessel" };
export interface WorldLayerState {
  id: WorldLayerId;
  on: boolean;
  held: boolean;
}

export interface ThreeDViewportApi {
  setView(v: ThreeDViewName): void;
  /** Turn the camera to look straight at the sketch being edited, its plane's centre in the middle. */
  lookAtSketch(): void;
  /**
   * DEIXIS (docs/architecture/platform/SERVERLESS_OS.md §2g) — "what did the human circle?", answered through the LIVE
   * camera. This lives on the viewport because the viewport is the only thing that owns the camera: a tap
   * is a real raycast (the same one a click does), and a lasso projects each body's world geometry to
   * screen pixels. Anything outside the viewport would have to re-derive the projection and get it wrong.
   */
  pickRegion(region: DeixisRegion): InteractionTarget[];
  /** Everything under a client point, nearest first: what "Select other" lists (`ViewportHit`). */
  hitsAt?(clientX: number, clientY: number): ViewportHit[];
  /** Where a client point meets the ground (z = 0) in this view, or null (outside it, or a ray that never meets it). */
  groundPointAt(clientX: number, clientY: number): [number, number, number] | null;
  /** Where a client point meets what is drawn there on a face that looks up, else the ground (`groundPointAt`). */
  surfacePointAt(clientX: number, clientY: number): [number, number, number] | null;
  /** Raycast any visible 3D mesh/body surface for spatial annotation pins (`position`, `normal`, `bodyId`, `partName`, `camera`). */
  pickAnnotationHit?(clientX: number, clientY: number): {
    position: [number, number, number];
    normal?: [number, number, number];
    bodyId?: string;
    partName?: string;
    camera: { eye: [number, number, number]; at: [number, number, number] };
  } | null;
  /** Project a 3D world point (mm) into viewport canvas-relative CSS pixels (`{ x, y, visible }`). */
  projectWorldPoint?(position: [number, number, number]): { x: number; y: number; visible: boolean } | null;
  /** Smoothly position the orbit camera from an `eye` looking at `at`. */
  lookAtEyeTarget?(eye: [number, number, number], at: [number, number, number]): void;
  /** Subscribe to camera movement so projected 3D annotation pins stay locked while orbiting. */
  subscribeCamera?(cb: () => void): () => void;
  /** The WebGL canvas element of this viewport. */
  getCanvasElement?(): HTMLCanvasElement | null;
  fit(): void;
  fitSelection(): void;
  /** Orbit the camera by a pixel delta (nav-cube drag). */
  orbitBy(dxPx: number, dyPx: number): void;
  /** A CSS matrix3d that orients a world-axis cube to match the camera. */
  getNavCubeMatrix(): string;
  /** The cube rotation as a flat column-major 3×3 (CSS conventions) for projecting face directions. */
  getNavCubeColumns(): number[];
  /** The camera's frame: from the target toward the camera, and up (the sense of `@commandagi/3d-core/drawing-render` VIEW_FRAMES). */
  getViewVectors(): { toViewer: [number, number, number]; up: [number, number, number] };
  getCameraState(): ThreeDCameraState;
  /** Walk mode (./walk, docs/fpv-walker.md): the live world's people and the one the Walk tool steers when none is selected. */
  walkPeople?(): { people: string[]; free: string | null; harness(unit: string): string | null; placed(unit: string): { at: number[]; yaw: number } | null; matrix: boolean } | null;
  /** Where a walker stands for a place asked (mm): on the Matrix, out of any building and on the drawn ground there. */
  walkStandAt?(at: readonly number[], ms?: number): Promise<[number, number, number]>;
  /** Whether the view stands on the Matrix's streamed ground (a georeferenced document, or one that places one). */
  walkMatrix?(): boolean;
  /** The declared people and the free one, before the world has compiled. */
  walkCandidates?(): { people: string[]; free: string | null };
  /** Walk a person of the live world, its run recorded and titled `title`: false when it is none. */
  walkStart?(unit: string, title: string): boolean;
  walkStop?(): void;
  /** The hands of the walk now (the thumbpad and the crouch button give them), or null when not walking. */
  walkHands?(): import("./walk/walkController").WalkController | null;
  walkReading?(): import("./walk/walkController").WalkReading | null;
  /** Together (docs/matrix/together.md): this page's walker as the frame the others draw, or null off a walk of the Matrix. */
  togetherFrame?(): import("@commandagi/world/together.js").WalkerFrame | null;
  /** Draw the other people in the place, each as the walker's skinned model; → the handles not drawn as a body. */
  setPeers?(peers: readonly import("./peerLayer").Peer[]): string[];
  /** Where each drawn peer's head is on the page (client px). */
  peerHeads?(): { handle: string; x: number; y: number; visible: boolean }[];
  /** Walk after a leader; null stops. False when not walking. */
  walkFollow?(lead: (() => { heading: number; forward: number } | null) | null): boolean;
  applyCameraState(s: ThreeDCameraState): void;
  /**
   * A georeferenced view's eye on the Earth: over `latDeg`, `lonDeg`, `heightM` above the ground's datum, looking
   * `headingDeg` clockwise from north and `pitchDeg` up from level (the walker's eyes while it walks). Null where the
   * document has no georeference.
   */
  geoCamera?(): { latDeg: number; lonDeg: number; heightM: number; headingDeg: number; pitchDeg: number } | null;
  /** Where a point of the Earth is on the page now (client pixels), and whether it is in front of the eye; null with no georeference. */
  geoToScreen?(latDeg: number, lonDeg: number, heightM?: number): { x: number; y: number; visible: boolean } | null;
  /**
   * The world layers a georeferenced view draws and a person may hide (docs/worlds-and-runs.md § world layers):
   * `buildings`, `trees`, `clouds`, `aircraft`, `satellites`, `vessels`. `held`: the layer has something to draw here
   * now. Empty where the document has no georeference.
   */
  worldLayers?(): WorldLayerState[];
  /** Show or hide one world layer; false when the view has no such layer. */
  setWorldLayer?(id: WorldLayerId, on: boolean): boolean;
  /** Current frame as a PNG data URL. */
  capturePng(): string;
  /**
   * What a ride camera can ride now (docs/worlds-and-runs.md § the Matrix's cameras): every drawn track, each aircraft of
   * a run, and the document's bodies and units. Empty on a document that stands on no ground.
   */
  rideables(): Rideable[];
  /** What the camera rides now and how, or null. */
  riding(): { target: string; view: "chase" | "cockpit" | "orbit" } | null;

  // ── Simulation (the unified dynamics engine — client preview of the same code the backend runs) ──
  /** Build the sim world (if needed; loads the Rapier WASM on first play) and run it. */
  simPlay(): void | Promise<void>;
  /** Pause stepping (keeps the current simulated pose). */
  simPause(): void;
  /** Advance a single fixed step while paused. */
  simStep(): void | Promise<void>;
  /** Stop + restore every body to its authored rest pose. */
  simReset(): void;
  /** Tessellated per-body collision geometry (mm) for compiling a sim launch artifact
   *  (WorldManifest / SimSpec). One entry per solid + mesh body. */
  simGeometry(): SimBodyGeometry[];
  /**
   * Step the design's own scene — the one Play builds, at the simulation phase — for `seconds` of scene time, and
   * answer the frames it recorded (step 0 first, laid out by the scene, mm/s) with that scene. The launch asks for
   * this so the run it opens records what the simulator did (docs/worlds-and-runs.md § the 3D document). It writes
   * neither the document nor the preview: the design stays where its author left it. Null when the document has no
   * body to step. `commands` are given to the engine between steps, each at its `at` second; the `recorder` writes each
   * command before the engine gets it, then its outcome, and the frames in the order they were stepped.
   */
  simRecord(seconds: number, commands: readonly SimCommand[], recorder: SimRecorder): Promise<SimRecord | null>;
  /** Show every body at the pose a run recorded (null: at rest). Answers the bodies the run names that this design has no mesh for. */
  setRunPose(pose: RunBodyPose[] | null): { posed: number; missing: string[] };
  /** What a run's scene ids mean in this design, and the design its jointed bodies are solved in, for posing a run over it. */
  runDesign(): RunDesign;
  /** Of a run's body ids, those that move the design's own units (the unit layer poses them, not the design's bodies). */
  unitBodies(ids: readonly string[]): Set<string>;
}

/** A body's collision mesh + center for the sim compilers (documentToWorldManifest / documentToSimBodies). */
export interface SimBodyGeometry {
  featureId: string;
  bodyId: string;
  /** The features that made this body (its rebuild lineage): a document's bindings and joints name the FEATURE, and
   *  the compiler resolves them through this (`sim/compile.ts` `bodyIdForFeature`), so a joint the editor authors
   *  binds here as it does headlessly. */
  featureLineage?: string[];
  vertices: number[];
  indices: number[];
  /** A mesh's own uv map (an imported file's), [u, v] per vertex: a cloth's u direction. */
  uv?: number[];
  /** A placed file's mesh: each vertex's index in the file (what a cloth binding's pins name). */
  sourceVertex?: number[];
  center: [number, number, number];
  /** Bounding-sphere radius (mm). */
  radius: number;
  /** Triangle mesh (import) vs B-rep solid — solids are rigid-only. */
  isMesh: boolean;
  /** What a placed asset declares of this body for a simulation (`sim/assetPhysics.ts`). */
  physics?: import("../../sim/assetPhysics").AssetBodyPhysics;
}

/** Each document owns its camera registry, including split viewports. */
export function createViewportRegistry() {
  const viewports = new Map<string, ThreeDViewportApi>();
  let focusedId: string | null = null;
  let lastId: string | null = null;

  /** Register (or, with `null`, withdraw) one viewport under a stable id. */
  function registerCadViewport(id: string, next: ThreeDViewportApi | null): void {
    if (next) {
      viewports.set(id, next);
      lastId = id;
      // First one in owns focus, so a single-pane editor and a standalone embed both work with no caller
      // ever having to focus anything.
      if (focusedId === null) focusedId = id;
      return;
    }
    viewports.delete(id);
    if (lastId === id) lastId = viewports.size ? [...viewports.keys()].pop()! : null;
    // A focused pane that unmounts must hand focus on, or every consumer silently answers null while a
    // perfectly good viewport is on screen.
    if (focusedId === id) focusedId = viewports.size ? (lastId ?? null) : null;
  }

  /** Ignore unknown ids because focus can arrive before a split viewport mounts. */
  function focusThreeDViewport(id: string): void {
    if (viewports.has(id)) focusedId = id;
  }

  function getThreeDViewportApi(id?: string): ThreeDViewportApi | null {
    // A PANE-SCOPED consumer passes its own id. The nav cube is the one that matters: it is rendered
    // INSIDE every pane and both reads (the live camera, once per frame) and writes (drag to orbit,
    // click a face to snap). Resolved through the focused pane it made all four cubes show the focused
    // camera and drive it too — four gizmos wired to one camera, which reads as the panes being locked
    // together. A control that lives in a pane must address that pane, never "the pane in general".
    if (id !== undefined) return viewports.get(id) ?? null;
    if (focusedId !== null) return viewports.get(focusedId) ?? null;
    return lastId !== null ? (viewports.get(lastId) ?? null) : null;
  }

  return {
    register: registerCadViewport,
    focus: focusThreeDViewport,
    get: getThreeDViewportApi,
    /** Every view, the focused first (a split's panes): a drop asks each where its point meets the ground. */
    all: (): ThreeDViewportApi[] => [...new Set([getThreeDViewportApi(), ...viewports.values()].filter((v): v is ThreeDViewportApi => !!v))],
    clear: () => {
      viewports.clear();
      focusedId = null;
      lastId = null;
    },
  };
}
