import type { RouteProblem } from "../../sim/compile";
import { create } from "zustand";
import { bodyPlacementMatrix } from "@commandagi/3d-core/body-placement";
import { loadSketchSolver, resetKernel, type Kernel } from "../kernel";
import type { WasmLoadProgress } from "../kernel/progress";
import type { ShapeHandle } from "../kernel/occ/api";
import { newDocument, addFeature, removeFeature, moveFeature } from "@commandagi/3d-core/document";
import { parameterFieldClash } from "@commandagi/3d-core/graph-body";
import { evaluatedParameters, getFieldPath } from "@commandagi/3d-core/parameters";
import { insertionIndex, rollbackOf, rolledBackDocument, withRollback } from "../model/rollback";
import { withStepPmi } from "@commandagi/3d-core/step-pmi";
import {
  DerivedAnnotationLayer,
  type AnnotationProducer,
  type DerivedAnnotation,
  type DerivedRead,
} from "@commandagi/3d-core/derived-annotations";
import type { BooleanMode, ThreeDDocument, Feature, PlaneRef, TopoRef, ExternalPartRef } from "@commandagi/3d-core/types";
import { newId, type Id } from "@commandagi/3d-core/ids";
import { rebuild, type RebuildResult, type LoadedPart } from "../model/rebuild";
import { provisionalOffThread, provisionalResult, warmChains, type ProvisionalDraw } from "../model/provisional";
import { openPreview } from "../model/open-preview";
import { booleansRunner } from "../model/mesh-boolean-thread";
import { editReach } from "../model/ready-groups";
import { assembleFocused, editFocus } from "../model/focus";
import {
  answerResults,
  bodyArrived,
  editResults,
  emptyResults,
  failResults,
  provisionalResults,
  resolveRequest,
  type ProductRequest,
  type RequestAnswer,
  type ResultStates,
} from "@commandagi/3d-core/result-contract";
import { answerOf, draftOf, staleOf } from "./result-ledger";
import { keepStorage } from "../model/keep-storage";
import { coalescedDraw, withStreamed, type StreamedBody } from "./streamed-bodies";
import { listenForUnwraps } from "../model/mesh-off-thread";
import { isRodFileRef, rodFileRef } from "../model/rods";
import { objPolylines } from "@commandagi/3d-core/rod";
import {
  rebuildFromObservation,
  needsServerRebuild,
  rebuildWithoutServer,
  rebuildBeforeServer,
  solveSketchesLocally,
  type ThinRebuildResult,
} from "../model/rebuild-thin";
import { serializeDocument, deserializeDocument } from "@commandagi/3d-core/io";
import type { CheckReport } from "@commandagi/3d-core/design-checks";
import { decodeMesh, type BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { editTags, gestureBegan, gestureExact, gestureShown, measured, now } from "../model/timing";
import type { DesignDiffAnswer } from "@commandagi/appkit-ui/contract";
import { admitOptimizationSolution } from "@commandagi/3d-core/targets/opt-admission";
import { resolveLinkedModel } from "../model/linkedAsset";
import { bounded, isBoard, loadPlacedFiles } from "../model/nested-parts";
import { materialRows } from "../model/search-path";
import { meshFromObservedBodies } from "../model/observedPart";
import { linkedFileKey, linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import { assemblyComponents } from "@commandagi/3d-core/assembly";
import {
  createThreeDPartHostBridge,
  defaultThreeDPartHostBridge,
  type ThreeDPartHost,
  type ThreeDPartHostBridge,
  type ObserveAnswer,
} from "./hostBridge";
/** Where one body stood at an instant a view is showing: a translation delta from its rest centre (mm) and a quaternion (xyzw). */
export interface RunBodyPose {
  bodyId: string;
  position: [number, number, number];
  quaternion: [number, number, number, number];
  /** A deformable body's vertices (mm, in its mesh's order), which the viewport writes into the mesh instead of a matrix. */
  points?: Float32Array;
  /** A granular body's grains (mm, xyz each, as the run recorded them): the viewport draws them in place of the mesh. */
  grains?: Float32Array;
}

/**
 * A digest of the document text, so a client can tell an answer about ITS document from an answer about
 * a different one.
 *
 * SHA-256 via WebCrypto where it exists, and a cheap non-cryptographic hash where it does not (a test
 * runner, an SSR pass). The digest is a STALENESS CHECK, not a security boundary — nothing trusts it to
 * prove authenticity — so a weaker function in an environment without `crypto.subtle` is a real
 * degradation of nothing, and a hard failure there would break tests for no benefit.
 */
async function digestOf(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const bytes = new TextEncoder().encode(text);
    const hash = await subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv1a-${(h >>> 0).toString(16)}`;
}
import { allEdgeRefs, captureEdgeRef, captureFaceRef } from "../model/topology";
import { chamferEdgesFeature, embossDocument, filletEdgesFeature, saveViewDocument } from "../model/editor-operations";
import { clampReplayTime, readTrackRecording, type TrackReplay } from "../model/trackReplay";
import { emptySketch } from "@commandagi/3d-core/sketch/types";
import type {
  Sketch,
  ConstraintKind,
  SketchPin,
  SketchPinAnchor,
  SketchPinTarget,
  SketchProjection,
} from "@commandagi/3d-core/sketch/types";
import { classifySelection, constraintOperands } from "../model/sketch/constraint-defs";
import { constraintKind } from "@commandagi/2d-core/geometry/constraints";
import { measureConstraint } from "@commandagi/2d-core/sketch";
import { loadedPlaneGcs } from "@commandagi/gcs-core";
import { autoConstrainSketch } from "../model/sketch/auto";
import { isPlainNumber } from "@commandagi/3d-core/expressions";
import { drivingParameter, readTyped, withTypedFields } from "../model/typed-values";
import { sketchFreedom } from "../model/sketch/solver";
import { overConstraint } from "../model/sketch/overconstraint";
import type {
  ChamferAllEdgesOptions,
  EmbossTextOptions,
  FilletAllEdgesOptions,
  SaveViewOptions,
  SketchCircularPatternOptions,
  SketchGridPatternOptions,
  SketchMoveOptions,
  SketchOffsetOptions,
  SketchTextOptions,
  SketchScaleOptions,
  SketchEquationOptions,
  SketchInsertDrawingOptions,
} from "../../editor-operation-types";
import {
  offsetEntities,
  mirrorEntities,
  mirrorAboutLine,
  moveEntities,
  patternEntities,
  circularPatternEntities,
  toggleConstruction,
  toggleFixed,
  scaleEntities,
} from "../model/sketch/ops";
import { equationCurvePoints, putEquationCurve } from "../model/sketch/equation";
import { insertDrawingIntoSketch } from "../model/sketch/insert-file";
import { anchorsFor, bodyIsPinnable, pinTargetIsLegal } from "../model/sketch/external";
import {
  bindTraceEndpoint,
  conductorsThrough,
  unbindTracePoint,
} from "@commandagi/3d-core/binding";
import {
  SolveChainCycleError,
  addSketchConstraint as addSketchConstraintToDoc,
} from "@commandagi/3d-core/solve-chain";
import {
  FeatureOrderError,
  featureList,
  presentationBounds,
} from "@commandagi/3d-core/feature-graph";
import { flushMateTranslation } from "../model/assembly";
import { loadedMeshParts, meshesTheBuildReads, placedRequest, placesFiles, type PlacedFiles } from "../model/placed-parts";
import { bodyOfFeatureRow, featureOfBody } from "../model/selection-link";
import { placedBody, withPlacedMove, withPlacedMoveSet } from "../model/placed-move";
import { linkedDocument, placedDocuments } from "@commandagi/3d-core/linked-parts";
import { handOver, handedFor, handedAnswer, handedLinks, handedSame } from "../model/walk-build";
/** The walk file's answer from the handed build, its time measured (`3d:walk-handed`). */
function handedTimed(walked: NonNullable<ReturnType<typeof handedFor>>, doc: ThreeDDocument, digest: string) {
  const began = now(), answer = handedAnswer(walked.build, walked.placement, doc, digest);
  measured("walk-handed", began);
  return answer;
}
import {
  addPlanarMate,
  bodyTransformDelta,
  planarDragTo,
  planarMateOf,
  planarMates,
  projectPoseOntoPlane,
  removePlanarMate,
  setPlanarMateParams,
  applyPlanarMates,
} from "@commandagi/3d-core/planar-mate";
import { documentPlane } from "@commandagi/3d-core/datum-planes";
import { planarDragCommit, projectPadPins } from "@commandagi/3d-core/pad-projection";
import { synthesize } from "../model/targets/synthesize";
import type { TargetSpec, SynthesisReport } from "../model/targets/spec";
import type { OptRunResult } from "../model/targets/opt-run";
import type { OptSpec } from "@commandagi/3d-core/targets/opt-graph";
import type { BodyMeta, MaterialDef, MaterialPreset, BodyTransform } from "@commandagi/3d-core/materials";
import { materialFromPreset } from "@commandagi/3d-core/materials";
import {
  newAnimation,
  sampleDocumentAt,
  sampleArmaturePose,
  ensureTrack,
  addKey,
  type ThreeDAnimation,
} from "@commandagi/3d-core/animation";
import {
  newArmature,
  addBone as addBoneToArm,
  reparentBone as reparentBoneInArm,
  updateBone as updateBoneInArm,
  removeBone as removeBoneFromArm,
  findArmature,
  type Armature,
  type Bone,
  type BonePose,
  type SkinBinding,
} from "@commandagi/3d-core/rig";
import {
  addAnnotation as addAnnotationDoc,
  updateAnnotation as updateAnnotationDoc,
  removeAnnotation as removeAnnotationDoc,
  type Annotation,
} from "@commandagi/3d-core/annotations";
import { type ShadeMode, type FieldConfig, DEFAULT_FIELD } from "../ui/shading";
import { clampPersonPose, type PersonRig } from "../model/personRig";
import {
  physicsOnPatch,
  physicsOffPatch,
  defaultActivation,
  boundsOfPositions,
  boneChainFromBounds,
} from "./dynamicsHelpers";
import { createViewportRegistry } from "../ui/viewportApi";
import {
  buildMakeHumanFeature,
  makeHumanRig,
  makeHumanSkinWeights,
} from "@commandagi/3d-core/makehuman/feature";
import type { CodeParam, CodeRun } from "@commandagi/document/graph";
import { declaredChanges, withCodeInputs, type HostDeclaredBy } from "../model/code-parts";

export type GizmoMode = "translate" | "rotate" | "scale";
export type SculptTool = "grab" | "draw" | "smooth" | "inflate" | "pinch" | "flatten";
export type PaintTool =
  | "move"
  | "brush"
  | "line"
  | "rect"
  | "ellipse"
  | "text"
  | "sticker"
  | "eraser";

export type Mode = "model" | "sketch";
/**
 * The DOMAIN (primitive family) the editor is working in — a distinct axis from the workspace `mode`.
 * Different domains surface different tools/library sections:
 *   • "solid"  — parametric B-rep 3D (sketches, extrude, booleans, fillets…). The default.
 *   • "mesh"   — triangle meshes (import/generate, sculpt, decimate) — non-B-rep surfaces.
 *   • "volume" — captured/volumetric reality: gaussian-splat volumes, scalar voxel volumes, point
 *     clouds, skeletons (SWC). Volumes are a fundamental primitive, not a solid.
 *   • "simulate" — the design run as a simulation: the transport.
 *   • "touch"  — the same live world, touched with a finger (ui/ui/touch.ts): it changes only what a press means.
 */
export type DomainMode = "solid" | "mesh" | "volume" | "simulate" | "touch";

/**
 * Walk mode as the view shows it (docs/fpv-walker.md): `starting` waits for the live world (and, on the Matrix, its
 * ground); `walking` steers `unit` (its harness `harness`), `paused` with the pointer free; `fallen` when its harness says
 * so. `ghost`: shown or hidden, where the document offers the button (the Matrix), else null. `back`: the file the pane
 * goes back to on leave, and its camera then (a walk entered from a walked file); null: leaving stays in this file.
 */
export interface WalkState {
  phase: "starting" | "walking";
  unit: string;
  harness: string | null;
  paused: boolean;
  fallen: boolean;
  ghost: boolean | null;
  /** The Matrix's ground round the walker: loading until its first patch is whole; null off the Matrix. */
  ground: "loading" | "ready" | null;
  back: { address: string; camera: import("../ui/viewportApi").ThreeDCameraState } | null;
  /** The editor's camera as the walk began: where it is put back when the walk ends in this file. */
  camera: import("../ui/viewportApi").ThreeDCameraState | null;
}
export type SimState = "stopped" | "running" | "paused";
export type LeftTab = "tree" | "parts";
// The right inspector collapses to three tabs (the third, Agent, is appended by the shell): "object" —
// everything about the current SELECTION (properties, material, measure); "studio" — the whole SCENE and
// its outputs (bodies, staging, fabrication, simulation, generative synthesis/optimization). Every prior
// tab folded into one of these two rather than being deleted.
export type RightTab = "object" | "studio" | "checks" | "bom" | "drawing" | "changes";

/** Which export flow the modal is showing: a 3D model "export", scoped to the whole scene or just the selected
 *  body. `null` = closed. A drawing is made in the Drawing tab (a `<sheet>` of the document), never here. */
export type ExportModalState =
  | { mode: "model"; scope: "scene" | "selected" }
  /** One SKETCH, as a 2D file (DXF / SVG / PDF) — opened from sketch mode and the 2D sketch view. */
  | { mode: "sketch"; sketchId: string }
  | null;
export type SketchTool =
  | "select"
  | "line"
  | "rectangle"
  | "circle"
  | "arc"
  | "arc3"
  | "ellipse"
  | "polygon"
  | "slot"
  | "spline"
  | "trim"
  | "extend"
  | "split"
  | "fillet"
  | "chamfer"
  | "dimension"
  | "conic"
  | "break"
  | "divide"
  | "blend"
  | "text";

export interface SnapSettings {
  enabled: boolean;
  endpoint: boolean;
  midpoint: boolean;
  center: boolean;
  grid: boolean;
  gridSize: number;
  /**
   * Snap to the MODEL, projected onto the sketch plane: b-rep corners, hole centres, edge midpoints.
   * On by default — a sketch drawn on top of a solid almost always wants the solid's points, and
   * reaching them by eye is how a sketch ends up a fraction of a millimetre off the thing it was
   * drawn against. Distinct from a PIN (model/sketch/external.ts): a snap copies a coordinate once
   * and creates no dependency.
   */
  model: boolean;
  /**
   * Also snap ALONG a projected edge, not only to its named points. Separate because it is the one
   * model snap that competes with free placement everywhere rather than at a handful of spots — near
   * a dense projection every position is within a few pixels of some edge.
   */
  modelEdge: boolean;
}

export type SectionPlane = "XY" | "XZ" | "YZ";
export interface SectionState {
  enabled: boolean;
  plane: SectionPlane;
  position: number;
  flip: boolean;
  /** Ephemeral plane captured from a selected face/datum; overrides `plane`. */
  from?: { origin: [number, number, number]; normal: [number, number, number] } | null;
  /**
   * The cut faces' hatching, as CSS colours: its ground and its 45° lines, drawn untinted. Absent: the editor's grey,
   * tinted as the shade mode tints it. A host with a drawing's look sets it (VibeCAD: graphite on vellum).
   */
  hatch?: { ground: string; line: string } | null;
}
export interface DisplayState {
  showGrid: boolean;
  showEdges: boolean;
  ortho: boolean;
  /** Surface shading mode: material (PBR) / flat / wireframe / field / density. */
  shadeMode: ShadeMode;
  /** Analytic scalar field driving the "field" shade mode. */
  field: FieldConfig;
  section: SectionState;
  explode: number;
  /** Scene backdrop preset (or "custom" with `backgroundImage`). See ui/backgrounds.ts. */
  background: import("../ui/backgrounds").BgId;
  /** Object URL / data URL for a user-uploaded custom backdrop (used when `background === "custom"`). */
  backgroundImage?: string | null;
  /** Top-right orientation nav cube. Undefined/true shows it; embeds that own their own overlay
   *  controls (e.g. the molecular workbench) set this false. */
  showViewCube?: boolean;
  /** In-scene RGB origin axis triad. Undefined/true shows it; set false for object-centric embeds
   *  (a single molecule / asset) where world axes at the origin are meaningless clutter. */
  showAxes?: boolean;
  /**
   * Sketches that are not being edited, drawn over the model. Undefined/true shows them — a sketch is
   * document content and a history modeller's user expects to see what a body was made from without
   * opening it. False is for presentation and for the rare dense document where the overlay competes
   * with the solid.
   */
  showSketches?: boolean;
  /** Idle sketches not drawn, by their features' ids (a browser's eye on one sketch). */
  hiddenSketches?: string[];
  /** Show 3D robot end-effector trajectory ribbons during live & replayed runs. */
  showTrajectories?: boolean;
  /** Coloring mode for 3D robot trajectory ribbons: instantaneous speed or twin-vs-real error severity. */
  trajectoryColorMode?: "velocity" | "error";
  /** A host's own colours for the view (absent: the editor's). */
  ink?: DisplayInk | null;
}

/**
 * The view's colours a host may set, as CSS colours; each one left out is the editor's. A host with a drawing's look
 * sets them (VibeCAD: pale faces with graphite edges, its accent for what is selected). `faces` colours every body in
 * the flat shade mode and lights it mostly by itself, so a face stays pale and reads by its edges, as an illustration.
 */
export interface DisplayInk {
  faces?: string;
  edges?: string;
  selection?: string;
  sketches?: string;
  /** How much a face lights itself, 0 to 1 (default 0.6): less lets the light shade the faces apart. */
  faceGlow?: number;
  /** The opacity of a selected face's fill, 0 to 1 (default the editor's 0.5); its outline is drawn at full colour. */
  selectionFill?: number;
}

/** What a click in the view may select (a CAD tool's selection filter). Every kind is on by default. */
export interface SelectionFilter {
  bodies: boolean;
  faces: boolean;
  edges: boolean;
  sketches: boolean;
}
/**
 * A pin being placed. `kind` is what the next viewport click will be interpreted as, `anchor` is
 * which point of it to take once flattened onto the sketch plane. See model/sketch/external.ts.
 */
export interface PinDraft {
  /** The sketch point that will be driven. */
  point: string;
  kind: SketchPinTarget["kind"];
  anchor: SketchPinAnchor;
}

export interface FaceSel {
  bodyId: string;
  faceIndex: number;
}
export interface EdgeSel {
  bodyId: string;
  edgeIndex: number;
}

/**
 * THE SERVER COULD NOT BUILD THE SOLIDS — which is not the editor being broken.
 *
 * No place of the 3D design service in this environment (`unconfigured`), none answering, a refusal, a dropped
 * connection: none of these says anything about the document or the browser. They used to be recorded
 * as `kernelStatus: "error"`, which is what raises the full-screen kernel card — so a service outage
 * locked the user out of a document whose sketches, meshes and datums never needed the service, and
 * (through init()'s gate) out of the next document they opened too. `kernelStatus: "error"` is now
 * only a kernel that is itself unusable: a poisoned instance, or a solver that failed to load.
 */
export interface RebuildFailure {
  /** The host's own sentence, written for a person, or the store's when the host gave none. */
  message: string;
  /** The b-rep features this is about; each also carries `message` in `rebuildResult.errors`. */
  features: Id[];
  /** False only when the surface has no service at all — a retry there would ask nobody. */
  retryable: boolean;
  /** The banner was closed. The per-feature errors stay until a rebuild succeeds. */
  dismissed: boolean;
  /**
   * The last result a rebuild actually produced. Kept so a second failure measures "what changed"
   * against the real last build, not against the first failure's stand-in for it.
   */
  lastGood: RebuildResult | null;
}

/** A refused animation preview (see `animPreviewRefusal`). A fresh object per refusal. */
export interface AnimPreviewRefusal {
  /** Why, in the model's own words (e.g. the invalid body placement). */
  message: string;
  /** The playhead time (seconds) whose sample was refused. */
  time: number;
}

/** What a click in a viewport hit, for an armed pick: an edge (by the selection's own rule), else the face under it. */
/**
 * What an armed pick takes. A face carries where on it the pointer was and the face's outward normal there, in model
 * coordinates (a point picked on a face: a fastener stack placed at a free point).
 */
export type PickHit =
  | { edge: EdgeSel }
  | { face: FaceSel; point?: [number, number, number]; normal?: [number, number, number] }
  /** A sketch's closed region clicked (`region`: its index among the sketch's profiles), or the sketch. */
  | { sketch: string; region?: number; ref?: string }
  /** Points and segments of the sketch being edited clicked (a segment is a line, an arc, a circle, a spline …). */
  | { entities: string[] }
  | { body: string }
  /** A place clicked (a `point` pick): where the click meets a face that looks up, else the ground (mm, the model's frame). */
  | { stand: [number, number, number] };

/**
 * The parameters after an edit `patch` of feature `id`: each parameter that binds a field the patch gives a number takes
 * it. → undefined when the patch touches no bound field.
 */
export function withBoundEdits(parameters: ThreeDDocument["parameters"], id: string, patch: Partial<Feature>): ThreeDDocument["parameters"] | undefined {
  let next: NonNullable<ThreeDDocument["parameters"]> | undefined;
  for (const p of Object.values(parameters ?? {})) {
    for (const b of p.bindings ?? []) {
      const value = b.target === id ? getFieldPath(patch, b.field) : undefined;
      if (value === undefined || value === (next?.[p.name] ?? p).value) continue;
      next = { ...(next ?? parameters), [p.name]: { ...p, value } };
    }
  }
  return next;
}

/** The id a previewed feature has: the feature Apply writes gets its own. */
export const PREVIEW_FEATURE_ID = "preview";

/** What `previewFeature` drew (`featurePreview`). */
export interface FeaturePreview {
  /** The document it previews over: the viewport draws it only while that is the document. */
  doc: ThreeDDocument;
  /** The triangles of each body the feature changed or made. */
  bodies: { id: string; mesh: import("@commandagi/3d-core/mesh-transfer").TransferableMesh }[];
  /** The committed bodies it hides: the ones it changed, and the ones it consumed. */
  hidden: string[];
  /** The page kernel's time for it: the rebuild from the cached state, and the meshes. */
  ms?: { rebuild: number; mesh: number };
}

/** A corner of a solid clicked for an armed pick: the body, and the vertex as a topology reference. */
export interface VertexHit {
  bodyId: string;
  ref: TopoRef;
}

export interface ArmedPick {
  /**
   * What a click in the view gives it: a face, an edge (else the face under it), a sketch's region, a body, a sketch's
   * points and segments, or a place to stand (`point`: where the click meets a face that looks up, else the ground).
   */
  kind: "face" | "edge" | "sketch" | "body" | "entities" | "point";
  /** What the banner over the view says to click ("Pick an axis…"); absent: the words of its kind. */
  prompt?: string;
  take: (hit: PickHit) => boolean;
  /**
   * A pick that also takes a corner (a dimension's anchor): the viewport shows the solids' vertices as dots while it
   * is armed, and a click near one goes here instead of to `take`. Answers as `take` does.
   */
  takeVertex?: (hit: VertexHit) => boolean;
  end: () => void;
}

interface DocState {
  doc: ThreeDDocument;
  kernel: Kernel | null;
  /** The CLIENT kernel (the sketch solver). "error" = unusable here; see {@link RebuildFailure}. */
  kernelStatus: "idle" | "loading" | "ready" | "error";
  kernelProgress: WasmLoadProgress | null;
  kernelError: string | null;
  /** The last rebuild the SERVER could not do, or null. Never covers the editor. */
  rebuildFailure: RebuildFailure | null;
  /**
   * The last run of the checks the document declares (`<check>`; `@commandagi/3d-core/design-checks`), run by the
   * 3D service after each rebuild (`ui/useDesignChecks.ts`): its report for the document it ran on, or why it could
   * not run. `running` while a run is in flight.
   */
  checks: { report: CheckReport | null; error: string | null; running: boolean; doc: ThreeDDocument | null };
  setChecks: (patch: Partial<DocState["checks"]>) => void;
  /**
   * The goals the scene's people cannot reach, as its live world was last built (`sim/compile.ts` `routes`): each
   * person's goal in furniture or with no way to it. The editor warns of each (`App.tsx`).
   */
  simRoutes: RouteProblem[];
  setSimRoutes: (routes: RouteProblem[]) => void;
  /**
   * The finding of `checks.report` the person points at in the checks tab (`hovered`) and the one they chose
   * (`selected`), by index: the viewport draws it strongly, and the other standing findings lightly
   * (`model/finding-marks.ts`). A new report clears both.
   */
  checkFocus: { hovered: number | null; selected: number | null };
  setCheckFocus: (patch: Partial<DocState["checkFocus"]>) => void;
  /**
   * The tab's linked selection (docs/regions.md § linked selection), as the shell's channel last said it, or as the BOM
   * tab said it where there is no channel: the part keys picked and pointed at, and who said each (`from`). The
   * viewport outlines the bodies they name (`model/linked-parts.ts`); the BOM tab marks its lines.
   */
  linked: { selected: readonly string[]; selectedFrom: string | null; hovered: readonly string[]; hoveredFrom: string | null };
  setLinked: (patch: Partial<DocState["linked"]>) => void;
  /**
   * What the interference report (`ui/InterferencePanel.tsx`) shows in the viewport: the pair a person chose there,
   * its bodies' faces and the clash's centre or the two nearest points. Drawn with the checks' findings.
   */
  interferenceMarks: import("../model/finding-marks").FindingMark[];
  setInterferenceMarks: (marks: import("../model/finding-marks").FindingMark[]) => void;
  /** Whether the interference report is shown, and the clearance typed into it: kept while the checks tab is closed. */
  interferenceAsk: { shown: boolean; clearance: string };
  setInterferenceAsk: (patch: Partial<DocState["interferenceAsk"]>) => void;
  /**
   * What the document's edits do since another version of its file (the changes tab, `ui/ChangesPanel.tsx`): the
   * host's semantic diff (`@commandagi/world/design-diff.js`) for the document it was asked on, or why there is none.
   * The viewport paints its `marks` while the tab is open.
   */
  changes: { answer: DesignDiffAnswer | null; error: string | null; running: boolean; doc: ThreeDDocument | null; against: string };
  setChanges: (patch: Partial<DocState["changes"]>) => void;

  rebuildResult: RebuildResult | null;
  /**
   * What each body and product drawn is (exact, display, provisional, last good, pending, failed) and the revision that
   * made it (`@commandagi/3d-core/result-contract`). `results.revision` is the document's: each edit is the next one.
   */
  results: ResultStates;
  /**
   * Answer a consumer's request from `results`: an export, the checks or a measure asks for an exact result of the
   * document on screen, and a provisional, display or last good result never serves it.
   */
  exactFor: (request: ProductRequest) => RequestAnswer;
  rebuilding: boolean;
  /**
   * The geometry drawn is the last build kept before the document's files changed, while the 3D service builds them as
   * they are (a share link's door: docs/shares.md § the last build while the next one builds). The badge says so.
   */
  buildStale: boolean;

  // undo/redo history
  past: ThreeDDocument[];
  future: ThreeDDocument[];
  lastTag: string | null;

  display: DisplayState;

  mode: Mode;
  /** The active domain/primitive family (solid/mesh/volume/simulate) — drives tool + library surfacing. */
  domainMode: DomainMode;
  setDomainMode: (m: DomainMode) => void;
  /** Simulation transport state (the unified dynamics layer). */
  simState: SimState;
  simPlay: () => void;
  simPause: () => void;
  simStep: () => void;
  simReset: () => void;
  /** Whether the animation timeline is currently PLAYING — lifted out of ThreeDTimeline so the viewport's
   *  dynamics loop can run the "during animation" solver families while the timeline plays. */
  animPlaying: boolean;
  setAnimPlaying: (on: boolean) => void;
  /** Edit the document-level dynamics (gravity/ground/timestep/backend). */
  setDynamics: (patch: Partial<import("@commandagi/3d-core/types").DynamicsSpec>) => void;
  /** Upsert (or with `null`, remove) a per-feature solver binding. */
  setBodyDynamics: (
    feature: string,
    binding: Partial<import("@commandagi/3d-core/types").DynamicsBinding> | null,
  ) => void;
  /** Set a solver family's activation level (the 4-stop slider: off / during animation / during
   *  simulation / always). The runtime derives the active family set per context from these. */
  setSolverActivation: (
    family: import("@commandagi/3d-core/types").DynamicsSolver,
    level: import("@commandagi/3d-core/types").DynamicsActivation,
  ) => void;
  /** One-click "physics on/off" — the consumer default: on = rigid collision live at edit-time + gravity +
   *  ground; off drops rigid back to "during simulation". */
  /** The viewer's physics switch for this session (sessionDynamics): never written into the file. */
  setPhysicsOn: (on: boolean) => void;
  /** The physics switch of this session, null while the file's own dynamics hold. */
  physicsSession: boolean | null;
  /** Writes the session's physics switch into the file (the person asked to keep it), and the session follows the file. */
  savePhysicsSetting: () => void;
  /** The on/off switch of the feature tree's solver nodes, over {@link setSolverActivation}: on sets the
   *  family's default level, off sets "off". */
  toggleSolver: (solver: import("@commandagi/3d-core/types").DynamicsSolver, on: boolean) => void;
  /** LIVE-write an assembly component's placement (a gizmo drag frame) WITHOUT a rebuild or an undo entry —
   *  a cheap `set` the live constraint solver reads each frame so the rest of the assembly relaxes while you
   *  drag. Commit the final pose to history separately on drag end. No-op if the feature isn't a component. */
  movePartLive: (featureId: string, placement: import("@commandagi/3d-core/types").Placement) => void;
  /**
   * MOVE A PLANAR-MATED COMPONENT BY WRITING ITS MATE — the one door for a held footprint.
   *
   * A component held by a planar assembly constraint has exactly three degrees of freedom, and its
   * `placement` is DERIVED from them. So a gesture that writes the placement (or a per-body gizmo
   * transform) is not a move, it is a divergence: the first snaps back on the next rebuild, the
   * second moves the body while `componentPads` stays behind. Both are what
   * `unheldComponents` reports, and both are closed by routing through here.
   *
   * The commit re-projects PAD-PINNED sketch points, which is the kernel-free half of the solve
   * chain (mate → placement → pad → pinned point). The route/offset/extrude half is the rebuild's.
   */
  dragComponentInPlane: (
    component: string,
    params: { u?: number; v?: number; rotationDeg?: number },
  ) => void;
  /** {@link dragComponentInPlane} from a world DELTA — what the transform gizmo produces. */
  dragComponentInPlaneBy: (
    component: string,
    delta: {
      translation: [number, number, number];
      rotation?: [number, number, number, number];
    },
  ) => void;
  /**
   * HOLD A PLACED COMPONENT ON A DATUM PLANE — the gesture that ESTABLISHES the plane of reference.
   *
   * This is "Add Planes, then hold the footprints" arriving in the 3D editor, one component at a
   * time: PCB mode over a whole board is `app-eda`'s `enterPcbMode` (it is the only package that can
   * see a `LayerStack` AND a `ThreeDDocument`), but a 3D document on its own has datum planes and placed
   * parts, and until this existed nothing in the editor could create a mate at all — so every door
   * below it, the gizmo branch included, was unreachable from a surface.
   *
   * The three parameters are READ OFF the component's current pose, so holding it moves nothing.
   */
  holdComponentOnPlane: (component: string, plane: string) => void;
  /** Release a held component. Its placement stays where the mate last put it — a release is not a move. */
  releaseComponent: (component: string) => void;
  /** Add an emitter/source (a water tap, heat/em source…) to the world. */
  addDynamicsSource: (src: import("@commandagi/3d-core/types").DynamicsSource) => void;
  /** Remove an emitter/source by id. */
  removeDynamicsSource: (id: string) => void;
  /** Patch an existing emitter/source in place. */
  updateDynamicsSource: (
    id: string,
    patch: Partial<import("@commandagi/3d-core/types").DynamicsSource>,
  ) => void;
  activeSketch: string | null;
  /** Sculpt-mode brush state — lifted here so its options live in the tool row's options bar (SculptOptions)
   *  and the sculpt canvas reads the same source of truth. */
  sculptTool: SculptTool;
  sculptRadius: number;
  sculptStrength: number;
  sculptInvert: boolean;
  setSculpt: (
    patch: Partial<{ tool: SculptTool; radius: number; strength: number; invert: boolean }>,
  ) => void;

  /** Paint-mode tool state — lifted here for the tool row's options bar (PaintOptions). */
  paintTool: PaintTool;
  paintColor: string;
  paintWidth: number;
  paintFill: boolean;
  paintText: string;
  paintImage: string | null;
  setPaint: (
    patch: Partial<{
      tool: PaintTool;
      color: string;
      width: number;
      fill: boolean;
      text: string;
      image: string | null;
    }>,
  ) => void;

  /** True while the "Sketch" tool is waiting for the user to pick a plane/face to sketch on. */
  pickingSketchPlane: boolean;

  /**
   * THE PIN GESTURE, mid-flight: a sketch point waiting for the model entity that will drive it.
   *
   * Both halves of what the pin will mean — which KIND of thing to look for, and which point OF it —
   * are chosen before the click rather than after. A pick that has to be disambiguated afterwards
   * ("did you mean this face or the whole block?") is the version that guesses, and a pin that
   * silently followed the wrong thing is worse than one that took an extra chip to set up.
   */
  pinDraft: PinDraft | null;
  sketchTool: SketchTool;
  /** Selected sketch entity ids (points/segments) while sketching. */
  sketchSelection: string[];
  /** Side count for the polygon tool. */
  sketchPolygonSides: number;
  /** Round corner: the radius. Cut corner: the distances along the first and the second line. */
  sketchCornerRadius: number;
  sketchCutDistance: number;
  sketchCutDistance2: number;

  selFaces: FaceSel[];
  selEdges: EdgeSel[];
  /** Most recently picked face (kept across sketch entry, for "extrude up to face"). */
  lastFaceRef: TopoRef | null;
  sceneTargetSource: { slot: string; sourceId: string } | null;
  sceneTargetPick: {
    slot: string;
    ref: import("@commandagi/3d-core/scene-constraints").SceneTargetRef;
  } | null;
  sceneConstraintSelection: string | null;
  sceneTargetPreview: import("@commandagi/3d-core/scene-constraints").SceneTargetRef | null;
  selectedFeature: string | null;
  selectedSketchRegions: { sketchId: string; regions: number[] } | null;
  selectSketchRegion: (sketchId: string, region: number, additive: boolean) => void;
  selectedBody: string | null;
  gizmoMode: GizmoMode;

  lastSynthesisReport: SynthesisReport | null;
  /** Last parametric-optimization result (residuals/convergence) for the Optimize panel. */
  lastOptResult: Pick<OptRunResult, "doc" | "residuals" | "converged" | "evaluations"> | null;
  optimizationController: AbortController | null;
  optimizationError: string | null;
  /** Custom field sampler from the Simulate panel: when set + shadeMode "field", the viewport colors
   *  surfaces by this closure (a simulation result) instead of the analytic field. Ephemeral. */
  simSampler: ((x: number, y: number, z: number) => number) | null;
  setSimSampler: (fn: ((x: number, y: number, z: number) => number) | null) => void;

  /**
   * THE DERIVED-ANNOTATION LAYER — session state, and deliberately NOT part of the document.
   *
   * Routing crosshairs and simulation heatmaps are computed, owned by a producer they die with, and
   * never saved. `ThreeDDocument` has no field that could hold one (`model/derived-annotations.ts`
   * states the three ways that is true by shape), so the live set lives here, beside `simSampler`,
   * with the same "ephemeral" contract: `commitDoc` does not touch it, undo does not carry it, and
   * `threeDToDocument(doc)` cannot reach it because nothing in `doc` points at it.
   *
   * It is created ONCE per store, so a producer published early in a session is still answering —
   * `stale` included — later in it. Read it through {@link DocState.derivedReads}, never directly:
   * freshness is re-derived against the CURRENT document on every read, and a cached list of
   * annotations is exactly the stale-shown-as-fresh failure the layer exists to prevent.
   */
  derivedLayer: DerivedAnnotationLayer;
  /**
   * Bumped on every publish/drop. React cannot see a mutation inside the layer, so this is what makes
   * a republish re-render; it is NOT a cache key for the annotations themselves, which are re-read
   * against the document every time.
   */
  derivedNonce: number;
  /** Record what a producer computed. The producer's inputs are digested against the current doc. */
  publishDerived: (producer: AnnotationProducer, annotations: readonly DerivedAnnotation[]) => void;
  /** Forget a producer entirely — its live output AND the tombstone of a dead one. */
  dropDerived: (producerId: string) => void;
  /** Every producer's answer against the CURRENT document. Dead ones report that they died. */
  derivedReads: () => DerivedRead[];
  /** The annotations a viewport draws: every FRESH producer's, in publication order. */
  derivedAnnotations: () => DerivedAnnotation[];

  /**
   * Ephemeral animation scrub time (seconds) — when non-null, the model is rebuilt at
   * `sampleDocumentAt(doc, t)` (NOT persisted, NOT in undo history); when null the authored doc renders
   * as-is. Driven by the shared Timeline's playhead. See docs/architecture/platform/EDITORS.md (pervasive animation).
   */
  animPreview: number | null;
  /**
   * The doc actually fed to the kernel on the last rebuild while scrubbing (== `sampleDocumentAt(doc,
   * animPreview)`), or null when not previewing. The Viewport reads bodyMeta from this when present so
   * animated transforms/materials show live. Never persisted / never in history.
   */
  rebuildSampledDoc: ThreeDDocument | null;
  /**
   * THE LAST ANIMATION PREVIEW THAT WAS REFUSED, or null — said at the timeline, never over the editor.
   *
   * A sample of the timeline that would place a body invalidly (a zero scale, a non-finite key) is a
   * refusal of ONE preview. It used to be recorded as `kernelStatus: "error"`, the one condition that
   * raises the full-screen kernel card, so scrubbing onto a bad key took the whole editor away over a
   * document that was still perfectly editable. Now the preview is dropped (the viewport shows the
   * authored document, nothing half-applied), the reason lands here, and the next preview that
   * samples cleanly — or closing the timeline, or opening another document — clears it.
   * `kernelStatus` is not touched: it means an unusable client kernel and nothing else.
   */
  animPreviewRefusal: AnimPreviewRefusal | null;
  /**
   * THE POSE A RUN WAS OPENED AT — every body's recorded translation delta and orientation at one frame the run
   * recorded, or null when the open document is a design rather than a run. Nothing fills it yet: reading a run's
   * frames into the editor is the replay `docs/next.md` § worlds: option C still lists (the seam is here, its producer
   * is not).
   *
   * Ephemeral in exactly `animPreview`'s sense, and for the same reason: the DOCUMENT is the design,
   * unedited, and the run is an overlay ON it. Writing the pose into `bodyMeta` would make opening a
   * run silently author a change to the design it references, and a save would then persist one
   * instant of a trajectory as though somebody had dragged every body there. Not persisted, not in
   * undo, applied by the Viewport as a matrix per body — the same composition the live sim path uses.
   */
  runPose: RunBodyPose[] | null;
  /**
   * The same run's frame as recorded (its columns and one row) with the run's units' records: the design's units are
   * posed from them (ui/unitLayer.ts `UnitFrame`). An overlay like `runPose`, or null: the units stand in their placed pose.
   */
  runFrame: import("../ui/unitLayer").UnitFrame | null;
  /**
   * The run of a world whose aircraft fly in this georeferenced document's frame that the replay shows, at one frame
   * (ui/flightLayer.ts), or null: the viewport draws only the runs still being written. An overlay like `runPose`.
   */
  flightReplay: { runId: string; index: number } | null;
  /**
   * The recorded track stream (vessels, aircraft or satellites) the viewport replays over this georeferenced
   * document, and the instant of it that is drawn (ui/trackLayer.ts `showReplay`), or null: only live tracks.
   * An overlay like `runPose`: never saved. The shell's time bar moves `at` (the editor links the replay to its pane's clock).
   */
  trackReplay: TrackReplay | null;
  /** Replay a recording (its path beside the document and its text) at `at` (unix ms; its start when absent). Throws a sentence when it is no track stream. */
  pickTrackReplay: (recording: { path: string; text: string }, at?: number) => TrackReplay;
  /** Draw the replay at another instant (held inside the recording). */
  seekTrackReplay: (at: number) => void;
  endTrackReplay: () => void;

  // lifecycle
  init: () => Promise<void>;
  /** Authoritative, synchronous rebuild — runs the full feature tree + tessellation immediately. */
  rebuildNow: (animationSample?: boolean) => Promise<void>;
  /**
   * The banner's Retry: one more rebuild, then the linked parts that did not load are asked for again (a native
   * part is built by the same 3D service, so the answer that failed the rebuild failed them too). Nothing retries
   * on its own.
   */
  retryRebuild: () => Promise<void>;
  /** Close the failure banner; the per-feature errors remain until a rebuild succeeds. */
  dismissRebuildFailure: () => void;
  /**
   * The way back from a POISONED kernel: optionally undo the change that faulted it, then load a fresh
   * solver and rebuild. Explicit and user-initiated, so it can never become a reload loop.
   */
  recoverKernel: (options?: { undo?: boolean }) => Promise<void>;
  /**
   * Every surface calls this when it opens a document, before the document lands. A failure belongs to
   * the document it happened to; carrying it (or a stale kernel error) into the next open is how one
   * outage became "this file cannot be opened".
   */
  resetForOpen: () => void;
  /**
   * Decoded geometry for every LINKED external part, keyed by Drive `fileId`. Populated ASYNC by
   * {@link loadParts} (the fetch is async; the rebuild stays synchronous). Handed to `rebuild(doc, kernel,
   * partGeomCache)` so a placed part tessellates into a first-class, gizmo-selectable, constraint-wired body.
   */
  partGeomCache: Map<string, LoadedPart>;
  /** Exact linked-asset fetch/decode failures and non-fatal fidelity warnings, keyed by feature id. */
  partLoadIssues: Record<string, { severity: "warning" | "error"; message: string }>;
  /**
   * The placed files {@link loadParts} is loading for the document on screen: how many of its placements are drawn, of
   * how many, and the names of those still on their way (the badge says them). Null when none is loading.
   */
  partProgress: { done: number; total: number; building: string[] } | null;
  /**
   * Draw the document again with the parts loaded so far, without asking the 3D service: over its last answer for this
   * document, or, before its first, what the page builds alone (`rebuildBeforeServer`). A build in flight goes on.
   */
  showParts: () => void;
  /**
   * CODE PARTS (docs/wave-h.md §3, `../model/code-parts.ts`). `codeRun` runs a code feature's file in the sandbox
   * (the editor sets it when it opens a part); `codeBlocked` is the last edit `commitDoc` refused because it would
   * have changed features a code part declared (they are edited in the file), shown until dismissed.
   */
  codeRun: (CodeRun & {
    paramsOf?(source: string): Record<string, CodeParam> | undefined;
    droppedParamsOf?(source: string): string[] | undefined;
  }) | null;
  codeBlocked: {
    names: string[];
    sources: string[];
    reason?: string;
    /**
     * The edit writes a number these parts share when the person chooses to change all of them (`confirm`), or moves
     * only the dragged part by a local offset (`offset`), or writes a computed value as a number of its own (`literal`).
     */
    choice?: { parts: string[]; confirm?: () => void; offset?: () => void; literal?: () => void };
  } | null;
  dismissCodeBlocked: () => void;
  /**
   * Show the document the file declares after an edit was written (`../model/code-document.ts` show); `clear` starts the
   * history again. A part of calls names its features itself, so the sketch being drawn stays open under the name it
   * had: the file's run gives it another id.
   */
  showDeclared: (doc: ThreeDDocument, clear: boolean) => void;
  /**
   * CODE AS THE SOURCE OF TRUTH (`../model/code-document.ts`): set while the opened file is code (a `.3d.tsx`), or
   * while a document's code parts can take edits (`declared`: then an edit to what a code part declares is not blocked
   * but written into its file). `refuse` says why the file cannot take an edit (the edit is then not committed:
   * `codeBlocked` carries the reason); `write` writes each committed edit, undo and redo into the file.
   */
  codeSource: {
    refuse(next: ThreeDDocument): string | null;
    /** What must finish before `refuse` can answer: the edit is made again then (`../model/code-document.ts`). */
    undecided?(next: ThreeDDocument): Promise<void> | null;
    /** Why an edit that waited is not made: what the file declares has replaced the document it was made on. */
    staleEdit?(): string;
    /**
     * What the editor may offer for an edit `refuse` refuses: change every part a shared number sets, or a local offset
     * of the dragged part (`../model/code-document.ts`).
     */
    choice?(next: ThreeDDocument): { kind: "changeAll" | "offset"; parts: string[]; offset?: boolean } | null;
    /** The person chose it: the edit, made again, writes that number (or that offset). */
    confirm?(next: ThreeDDocument, how?: "changeAll" | "offset"): void;
    write(next: ThreeDDocument): void;
    declared?: true;
    /** Whether an edit to what code part `source` declares is written into it. */
    writes?(source: string): boolean;
  } | null;
  /** Run a code part again with new inputs (its declared parameters) and put what it declares in its place. */
  setCodeInputs: (codeId: string, inputs: Record<string, unknown>) => Promise<void>;
  /**
   * Fetch + decode geometry for every `externalPart` in the doc whose `fileId` isn't cached yet (via the
   * registered host's `readFileById`), then rebuild so the new parts appear. Async fetch only; idempotent
   * (skips already-cached ids). Re-clearing a cache entry before calling gives live-link (re-fetch) semantics.
   * `again`: each placed 3D document is loaded again although it is cached (the build drawn was a stale one); the cached
   * one stays drawn until its new one lands.
   */
  loadParts: (opts?: { again?: boolean }) => Promise<void>;
  /**
   * Hand this document's build to the walk file that places it by `ref` (`../model/walk-build.ts`): the walk file
   * opened next draws and simulates it without building it again. False when no build of the document on screen is held.
   */
  handOverBuild: (ref: string) => boolean;
  /**
   * Coalesced rebuild: mark the doc dirty and run ONE rebuild on the next animation frame. A burst of
   * high-frequency edits (slider drag, sketch drag, animation scrub) collapses into a single rebuild
   * per frame instead of a blocking synchronous rebuild per tick — so the browser can paint the input
   * and the `rebuilding` indicator between frames. Produces byte-identical geometry to `rebuildNow`;
   * only the scheduling differs. */
  scheduleRebuild: () => void;

  // history
  commitDoc: (next: ThreeDDocument, tag?: string) => void;
  undo: () => void;
  redo: () => void;

  // display
  setDisplay: (
    patch: Partial<Omit<DisplayState, "section" | "field">> & {
      section?: Partial<SectionState>;
      field?: Partial<FieldConfig>;
    },
  ) => void;
  /** Section against the currently selected planar face (ephemeral plane). */
  sectionFromSelectedFace: () => void;
  /** Set the field-shading source point to the center of the selected face (field shade mode). */
  fieldSourceFromSelectedFace: () => void;

  // body metadata (assembly / materials)
  setBodyMeta: (bodyId: string, patch: Partial<BodyMeta>) => void;
  setBodyMaterial: (bodyId: string, material: MaterialDef) => void;
  applyMaterialPreset: (bodyId: string, preset: MaterialPreset) => void;
  toggleBodyVisibility: (bodyId: string) => void;
  renameBody: (bodyId: string, name: string) => void;
  selectBody: (bodyId: string | null) => void;
  /** Duplicate a body (defaults to the selected body) as an offset copy. */
  duplicateBody: (
    bodyId?: string | null,
    opts?: { translate?: import("@commandagi/3d-core/types").Vec3; count?: number },
  ) => void;
  setGizmoMode: (m: GizmoMode) => void;
  setBodyTransform: (bodyId: string, t: BodyTransform) => void;
  /** A body of a placed file given its move in its file's frame as typed (its placement's `moves`); null: none. */
  setPlacedMove: (bodyId: string, move: import("@commandagi/3d-core/types").Placement | null) => void;

  // material mode — decals/text projected onto bodies (persisted in doc.decals)
  setDecals: (
    updater: (decals: import("@commandagi/3d-core/materials").Decal[]) => import("@commandagi/3d-core/materials").Decal[],
  ) => void;

  // annotations — GD&T / dimensions layer (persisted in doc.annotations). Additive; drawn over the model.
  addAnnotation: (ann: Annotation) => void;
  updateAnnotation: (id: string, patch: Partial<Annotation>) => void;
  removeAnnotation: (id: string) => void;

  // pervasive animation (doc.animation) — authoring is persisted; scrubbing is ephemeral.
  /** Edit the persisted animation (history + rebuild), e.g. add/move/delete keyframes or tracks. */
  setAnimationDoc: (
    updater: (
      anim: import("@commandagi/3d-core/animation").ThreeDAnimation,
    ) => import("@commandagi/3d-core/animation").ThreeDAnimation,
    tag?: string,
  ) => void;
  /** Scrub: rebuild the model at the sampled time `t` WITHOUT mutating the authored doc or history. */
  previewAnimAt: (t: number) => boolean;
  /**
   * Refuse the current preview: stop playback, drop the sample, restore the authored geometry if a
   * parameter sample had replaced it, and record why in `animPreviewRefusal`. Never a kernel error.
   * `time` defaults to the preview time being shown.
   */
  refuseAnimPreview: (error: unknown, time?: number) => void;
  /** Stop scrubbing: rebuild the authored (un-sampled) doc. */
  clearAnimPreview: () => void;

  // ── SKELETAL ANIMATION — armatures (bones) + skinning (doc.armatures / doc.skins). Rig EDITS are
  //    persisted + undoable; POSE / pose-mode / ragdoll are ephemeral UI state consumed by the viewport. ──
  /** True while editing bone poses (the gizmo rotates the selected bone about its head). */
  poseMode: boolean;
  setPoseMode: (on: boolean) => void;
  /** The selected bone for posing / gizmo attach. */
  selectedBone: { armatureId: string; boneId: string } | null;
  selectBone: (sel: { armatureId: string; boneId: string } | null) => void;
  /** The selected armature (for the Rig panel / add-bone target). */
  selectedArmature: string | null;
  selectArmature: (id: string | null) => void;
  /** Ephemeral manual pose (bone id → local delta) — set by the pose gizmo, keyed into the timeline. */
  bonePose: Record<string, BonePose>;
  setBonePose: (boneId: string, pose: BonePose | null) => void;
  clearBonePose: () => void;
  /**
   * The rigs of the scene's people (../model/personRig): armatures the rigging tools pose as any other, derived from
   * each person's definition and placement (the viewport sets them once its definitions read), never written.
   */
  personRigs: PersonRig[];
  setPersonRigs: (rigs: PersonRig[]) => void;
  /** A person picked (in the viewport): its rig is the selected armature, its pelvis the selected bone; null: none. */
  selectPerson: (id: string | null) => void;
  /** An armature by id: the document's, else a person's rig. */
  armatureOf: (id: string) => Armature | undefined;
  /** RAGDOLL: drive the armature's bones as rigid bodies + joints through the live dynamics engine. */
  ragdollActive: boolean;
  setRagdoll: (on: boolean) => void;
  /** Create a new (empty) armature; returns its id. */
  addArmature: (name?: string) => string;
  /** One-click auto-rig: build an armature with a bone chain along the selected mesh's longest axis and
   *  bind it (auto envelope weights). Returns the armature id, or null when the feature isn't a mesh. */
  autoRigMesh: (featureId: string) => string | null;
  removeArmature: (id: string) => void;
  /** Add a bone to an armature (parented to the last bone by default). Returns the new bone id. */
  addBone: (armatureId: string, patch?: Partial<Bone>) => string | null;
  updateBone: (armatureId: string, boneId: string, patch: Partial<Bone>) => void;
  reparentBone: (armatureId: string, boneId: string, parent: string | undefined) => void;
  removeBone: (armatureId: string, boneId: string) => void;
  /** Bind a mesh/subdiv/meshBody feature to an armature (auto envelope weights, computed in the viewport). */
  bindSkin: (targetFeature: string, armatureId: string) => void;
  unbindSkin: (targetFeature: string) => void;
  /** Write the CURRENT (manual + sampled) pose of every posed bone into keyframes at time `t`. */
  keyBonePoses: (armatureId: string, t: number) => void;

  // the editor's own operations (editor-operations.ts): what they take is declared in editor-operation-types.ts
  filletAllEdges: (p: FilletAllEdgesOptions) => void;
  /** Keep a camera under a name in the document (`views`); remove the view at `index`. */
  saveView: (p: SaveViewOptions) => void;
  deleteView: (index: number) => void;
  chamferAllEdges: (p: ChamferAllEdgesOptions) => void;
  embossText: (p: EmbossTextOptions) => Promise<void>;

  // document mutation
  setDoc: (updater: (doc: ThreeDDocument) => ThreeDDocument, rebuild?: boolean) => void;
  /** Add a feature and rebuild; `edit` changes the document in the same commit (the parameters its typed values make). */
  addAndRebuild: (feature: Feature, edit?: (doc: ThreeDDocument) => ThreeDDocument) => void;
  updateFeature: (id: string, patch: Partial<Feature>) => void;
  /** Set a document parameter's value → rebuild (parameters drive bound feature fields, see fieldPath). */
  setParameterValue: (name: string, value: number) => void;
  deleteFeature: (id: string) => void;
  reorderFeature: (id: string, toIndex: number) => void;
  /** The last refused presentation move, naming the dependency. Cleared by the next accepted one. */
  featureOrderRefusal: string | null;
  /**
   * The last sketch constraint refused for reaching BACKWARDS along the solve chain, naming the
   * producers. Cleared by the next accepted one. Clause 6's user-visible half.
   */
  sketchConstraintRefusal: string | null;
  /**
   * The last geometric constraint refused because the sketch could not take it (model/sketch/overconstraint.ts): its
   * kind, the entities it named, and the sketch's constraints it conflicts with or repeats. The viewport inks those in
   * the conflict colour until the next edit of the sketch.
   */
  sketchConflict: { kind: ConstraintKind; entities: string[]; with: string[]; conflicting: boolean } | null;
  /** Write one constraint through the guarded door. `false` when it was refused. */
  insertSketchConstraint: (kind: ConstraintKind, entities: string[], value?: number, reference?: boolean) => boolean;
  toggleSuppress: (id: string) => void;
  /** What a click in the view may select. */
  selectionFilter: SelectionFilter;
  setSelectionFilter: (patch: Partial<SelectionFilter>) => void;
  /**
   * Move the rollback marker to after feature `id` (null: to the end), and rebuild. The marker is the file's
   * (`presentation.rollback`, `../model/rollback.ts` rollbackOf): a feature added while it stands goes in after it, and
   * the marker moves to it.
   */
  rollTo: (id: string | null) => void;
  newDoc: () => void;

  // selection
  selectFace: (sel: FaceSel, additive: boolean) => void;
  selectEdge: (sel: EdgeSel, additive: boolean) => void;
  selectFeature: (id: string | null) => void;
  clearSelection: () => void;

  // topo ref capture
  faceRef: (sel: FaceSel) => TopoRef | null;
  edgeRef: (sel: EdgeSel) => TopoRef | null;

  // sketch lifecycle
  startSketch: (plane: PlaneRef) => void;
  startSketchOnSelectedFace: () => void;
  /** Begin (or cancel) the "pick a plane/face to sketch on" interaction. */
  setPickingSketchPlane: (b: boolean) => void;
  /** Re-open an existing sketch feature for editing (e.g. double-click in the tree). */
  editSketch: (id: string) => void;
  exitSketch: () => void;
  /**
   * Leave the sketch without what changed since it was started or opened: a new sketch goes, an edited one is put
   * back as it was. One step, so Undo brings the work back.
   */
  cancelSketch: () => void;
  /** The sketch being edited as it was when it was opened (null: it was started now); what Cancel puts back. */
  sketchEntry: { id: string; before: Feature | null } | null;
  updateActiveSketch: (mutator: (s: Sketch) => void) => void;
  setSketchTool: (t: SketchTool) => void;
  setSketchPolygonSides: (n: number) => void;
  /** Draw new sketch geometry as construction (reference) geometry. */
  sketchConstructionMode: boolean;
  setSketchConstructionMode: (on: boolean) => void;
  /** Each sketch tool's way to draw (its `mode` option: a centre rectangle, a 3-point circle, a tangent arc …). */
  sketchToolModes: Partial<Record<SketchTool, string>>;
  setSketchToolMode: (tool: SketchTool, mode: string) => void;
  /** Each sketch tool's numeric options by `<tool>.<option>` (a conic's rho, a divide's pieces, a chamfer's angle). */
  sketchToolValues: Record<string, number>;
  setSketchToolValue: (key: string, value: number) => void;
  /** Each sketch tool's words options by `<tool>.<option>` (the text tool's words and typeface). */
  sketchToolStrings: Record<string, string>;
  setSketchToolString: (key: string, value: string) => void;
  setSketchCorner: (patch: Partial<{ radius: number; cut: number; cut2: number }>) => void;
  setSketchSelection: (ids: string[]) => void;
  snap: SnapSettings;
  setSnap: (patch: Partial<SnapSettings>) => void;
  autoConstrain: boolean;
  setAutoConstrain: (b: boolean) => void;
  leftTab: LeftTab;
  rightTab: RightTab;
  setLeftTab: (t: LeftTab) => void;
  setRightTab: (t: RightTab) => void;
  exportModal: ExportModalState;
  openExportModal: (mode: "model", scope: "scene" | "selected") => void;
  /** "Create drawing": open the Drawing tab, where a new sheet is made as soon as the rebuild can be drawn. */
  newSheetRequested: boolean;
  requestNewSheet: () => void;
  clearNewSheetRequest: () => void;
  openSketchExportModal: (sketchId: string) => void;
  closeExportModal: () => void;
  /**
   * Whether the 2D SKETCH VIEW is open beside the 3D viewport. It shows the sketch being edited, or the
   * sketch feature selected in the tree; with neither there is nothing to show and it stays closed.
   */
  sketchView2D: boolean;
  setSketchView2D: (open: boolean) => void;
  sketchOffset: (p: SketchOffsetOptions) => void;
  sketchMirror: (axis: "x" | "y") => void;
  sketchMirrorLine: () => void;
  sketchToggleConstruction: () => void;
  /** Fix the selected points where they are, or free them when all are fixed (a selected segment stands for its points). */
  sketchToggleFixed: () => void;
  /** AutoConstrain once: horizontal/vertical on lines drawn so, coincident on points in one place (the selection, or all). */
  sketchAutoConstrain: () => void;
  sketchMove: (p: SketchMoveOptions) => void;
  sketchPattern: (p: SketchGridPatternOptions) => void;
  sketchCircularPattern: (p: SketchCircularPatternOptions) => void;
  /** Add the outlines of a text to the sketch being edited. */
  sketchText: (p: SketchTextOptions) => Promise<void>;
  /** Scale the given geometry about a point (model/sketch/ops `scaleEntities`). */
  sketchScale: (p: SketchScaleOptions) => void;
  /** Add an equation curve (model/sketch/equation.ts). Throws naming a bad expression. */
  sketchEquation: (p: SketchEquationOptions) => void;
  /** Read a DXF or SVG into the sketch being edited (model/sketch/insert-file.ts); what was assumed or skipped, in a sentence. */
  sketchInsertDrawing: (p: SketchInsertDrawingOptions) => { added: number; note: string | null };
  /** What the last drawing read into the sketch assumed or skipped, in a sentence; cleared when the sketch is left. */
  sketchNote: string | null;
  /** Project body edges into the active sketch as LIVE projections that follow the model. */
  projectGeometryToSketch: (opts?: { construction?: boolean }) => void;
  /**
   * INTERSECT: the curves where the selected body (else every body this sketch may follow) crosses the sketch plane,
   * as one live section per body, cut again on every rebuild. Returns how many sections were added.
   */
  intersectModelWithSketch: () => number;
  /** INCLUDE 3D GEOMETRY: the bodies' edges projected as live construction (reference) geometry. */
  includeGeometryInSketch: () => void;
  /**
   * INCLUDE EDGES one by one: while true, each click on a model edge in the viewport adds that edge to the active
   * sketch as a live construction projection (`includeEdgeInSketch`). Escape, another tool or leaving the sketch ends it.
   */
  includeEdgesPicking: boolean;
  setIncludeEdgesPicking: (on: boolean) => void;
  /** One model edge as a live construction projection of the active sketch; false when the edge's body may not be followed. */
  includeEdgeInSketch: (ref: TopoRef, feature: string | undefined, label?: string) => boolean;
  /**
   * INTERSECT FACES one by one: while true, each click on a model face adds the curves where that face crosses the
   * sketch plane, as a live section of that face (`intersectFaceWithSketch`). Escape, another tool or leaving the
   * sketch ends it.
   */
  intersectFacesPicking: boolean;
  setIntersectFacesPicking: (on: boolean) => void;
  /** One model face's section by the sketch plane, live; false when its body may not be followed or no feature built it. */
  intersectFaceWithSketch: (ref: TopoRef, feature: string | undefined, label?: string) => boolean;
  /** Drop one live projection (its generated geometry goes with it). */
  removeSketchProjection: (projectionId: string) => void;
  /** Drop every live projection from the active sketch. */
  clearSketchProjections: () => void;

  /** The latest list index a feature may occupy, given what depends on it. */
  latestFeatureIndex: (id: string) => number;

  /** Start pinning `pointId` to the model; the viewport takes the next click as the target. */
  beginPinSketchPoint: (pointId: string) => void;
  /** Change what the in-flight pin is looking for, or which point of it to take. */
  setPinDraft: (patch: Partial<Omit<PinDraft, "point">>) => void;
  cancelPinDraft: () => void;
  /** The viewport calls this with what the user clicked; completes the in-flight pin. */
  applyPinTarget: (target: SketchPinTarget, label?: string) => void;
  /** Release a pinned point back to the solver. Its last resolved position becomes its seed. */
  unpinSketchPoint: (pointId: string) => void;
  /** Nudge a pinned point off its anchor by a sketch-space offset (mm). */
  setPinOffset: (pointId: string, offset: [number, number] | undefined) => void;
  toggleSketchSelection: (id: string, additive: boolean) => void;
  clearSketchSelection: () => void;
  /** Constrain the selection; a dimension takes the value the geometry has now, then opens for its value. */
  addSketchConstraint: (kind: ConstraintKind) => void;
  /** Constrain these entities (a dimension at its measured value, then open for its value). `false`: refused. */
  constrainSketch: (kind: ConstraintKind, entities: string[]) => boolean;
  /** The operation whose panel is open (its id), or null: the ribbon and the command palette open the same panel. */
  openOperation: string | null;
  setOpenOperation: (id: string | null) => void;
  /**
   * THE WIRE TOOL (a rod laid between two ports): its material (a rods row), and the port its start was clicked at
   * (null: the start is next). The viewport shows the ports while it is on; the second port clicked adds the `<rod>`.
   */
  rodTool: { material: string; from: string | null } | null;
  setRodTool: (tool: { material: string; from: string | null } | null) => void;
  /** A port clicked with the wire tool on: its start, or its end (the rod is added, the tool stays on for the next). */
  rodToolPort: (port: string) => void;
  /**
   * A PICK ARMED BY AN OP PANEL'S FIELD (ticking "Up to face" with no face selected): the next face or edge clicked
   * in a viewport goes to `take` and not into the selection. `take` answers whether it used the hit; a hit it cannot
   * use (a face for a single edge) leaves the pick armed. `end` is called once, when the pick is taken or cancelled.
   */
  armedPick: ArmedPick | null;
  /** Arm a pick (the one armed before it ends). → cancel it. */
  armPick: (pick: ArmedPick) => () => void;
  /**
   * WALK MODE (docs/fpv-walker.md): the view is a person's head camera and the keys, the mouse and a touch steer it.
   * Null: not walking. The mode owns no state of the world: the walker is the session's (ui/ui/walk/).
   */
  walk: WalkState | null;
  setWalk: (walk: WalkState | null) => void;
  /**
   * THE LIVE PREVIEW of an operation's panel before Apply (docs/formats.md § tool first, and a live preview before Apply): what the document would
   * be with the panel's feature, drawn over the committed model as a preview. Null: none. The document is untouched.
   */
  featurePreview: FeaturePreview | null;
  /**
   * Preview the document with `draft` added, on the page's own kernel (`ThreeDPartHost.preview`): the edited feature is
   * built from the cached state before it and only the bodies it changes are meshed. A newer call supersedes an older
   * one. → the preview drawn, or null when this surface has no preview (no page kernel, a document that places files).
   * Throws the feature's failure.
   */
  previewFeature: (draft: Omit<Feature, "id" | "name"> & { id?: string; name?: string }) => Promise<FeaturePreview | null>;
  /** The panel closed (Apply or Cancel): the preview goes. */
  endFeaturePreview: () => void;
  /** Give the armed pick what was clicked in a viewport. */
  takeArmedPick: (hit: PickHit) => void;
  /** Give the armed pick the corner clicked in a viewport (a pick with `takeVertex`). */
  takeArmedVertex: (hit: VertexHit) => void;
  cancelArmedPick: () => void;
  /**
   * The dimension whose value is typed next, in the canvas: a dimension just added opens its label's inline editor
   * (the viewport clears this when it has opened it), as Fusion and Onshape do. Never a dialog.
   */
  dimensionToEdit: string | null;
  /** Set an existing dimensional constraint's value (inline edit of a dimension label). */
  setSketchConstraintValue: (constraintId: string, value: number) => void;
  /**
   * A dimension's value TYPED: a number (`40`, an angle in degrees), a number with a unit (`1.5 in`), a parameter's name,
   * an expression of parameters (`width / 2`) or a new parameter (`slot = 12`). A typed length that names parameters is
   * kept as a binding of the dimension (`../model/typed-values.ts`, field `sketch.constraints.<id>.value`), so the
   * sketch follows the parameter. → a sentence when the text gives no value the dimension can take, else null.
   */
  setSketchDimensionText: (constraintId: string, text: string) => string | null;

  // feature creators
  /** Mate: translate the 2nd selected face's body flush onto the 1st face's plane. */
  mateFlushFaces: () => void;
  importGeometry: (data: string, format: "step" | "iges", name?: string) => void;
  /** Insert a generated/imported triangle-mesh body (decoded GLB → flat arrays) as a `meshBody` feature
   *  and rebuild. Returns the new feature id (for ground-truth outcome capture). */
  addMeshBody: (input: {
    positions: number[];
    indices: number[];
    normals?: number[];
    sourceUv?: number[];
    sourceMaterials?: import("@commandagi/3d-core/source-materials").SourceMaterial[];
    materialGroups?: import("@commandagi/3d-core/source-materials").SourceMaterialGroup[];
    name?: string;
    source?: { prompt?: string; expert?: string; generationId?: string; fileId?: string };
  }) => string;
  /** Insert a decoded captured/volumetric feature (from an importer) + rebuild; switches domain to match. */
  addSciFeature: (feature: Feature) => string;
  /** Insert a point-cloud feature (from an importer / a mesh→points conversion) + rebuild. */
  addPointCloud: (input: {
    positions: number[];
    colors?: number[];
    name?: string;
    pointSize?: number;
  }) => string;
  /** Convert the CURRENT selection (a solid body OR a selected mesh/points/splat feature) into another
   *  representation. Returns a status for a toast (reconstruction directions — points→mesh — aren't
   *  supported and report so). */
  convertSelection: (to: "mesh" | "points" | "splat") => { ok: boolean; message: string };

  // synthesis
  runSynthesis: (spec: TargetSpec) => void;
  /** Set (or clear) the persisted parametric-optimization spec on the document. */
  setOptimization: (spec: OptSpec | undefined) => void;
  /** Run the optimizer now against the current spec + kernel, applying the tuned parameters. */
  runOptimizeNow: () => Promise<void>;
  cancelOptimize: () => void;
}

function freshDoc(): ThreeDDocument {
  return newDocument("Untitled");
}

/**
 * The document with every planar assembly constraint re-derived — or, when one of them DANGLES, the
 * document exactly as written.
 *
 * `applyPlanarMates` refuses a document whose mate names a plane or a component that is gone, and it
 * is right to: there is no pose to derive and guessing one puts the part somewhere nobody placed it.
 * But a refusal at the COMMIT would make the delete that produced the state unperformable, so the
 * refusal is carried forward to where it can be shown — the rebuild records it per component, and
 * the properties panel names it. This never guesses a pose; it declines to correct one it cannot
 * derive.
 */
function heldOrAsWritten(doc: ThreeDDocument): ThreeDDocument {
  try {
    return applyPlanarMates(doc);
  } catch {
    return doc;
  }
}

function hasAnimatedParameters(doc: ThreeDDocument): boolean {
  return !!doc.animation?.tracks.some(
    (track) =>
      track.target.kind === "parameter" &&
      track.channels.some((channel) => channel.keys.length > 0),
  );
}
function animatedParametersDiffer(a: ThreeDDocument, b: ThreeDDocument): boolean {
  return Object.keys({ ...a.parameters, ...b.parameters }).some(
    (name) => a.parameters?.[name]?.value !== b.parameters?.[name]?.value,
  );
}

const scheduleFrame: (cb: () => void) => number =
  typeof requestAnimationFrame !== "undefined"
    ? (cb) => requestAnimationFrame(() => cb())
    : (cb) => setTimeout(cb, 0) as unknown as number;
const cancelFrame: (id: number) => void =
  typeof cancelAnimationFrame !== "undefined"
    ? (id) => cancelAnimationFrame(id)
    : (id) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
/**
 * The host's reader of placed files, telling the host's kernel each STEP or IGES file as soon as it is read
 * (`ThreeDPartHost.prepare`), so its build starts before the whole assembly is read.
 */
function preparingReader(host: ThreeDPartHost): PlacedFiles | undefined {
  const files = host.placedFiles;
  if (!files || !host.prepare) return files;
  const prepare = host.prepare;
  return { ...files, onSolid: (key, part) => prepare({ [key]: part }) };
}

/** True for WASM faults that corrupt the emscripten heap and poison the OpenCASCADE singleton — an
 *  uncatchable C++ exception (the glue references `___cxa_can_catch`), an out-of-bounds/unreachable
 *  trap, an indirect-call signature mismatch, or an emscripten `abort()`. After any of these the
 *  kernel must be torn down and reloaded; a plain per-feature modeling error must NOT match. */
function isFatalKernelFault(msg: string): boolean {
  return /cxa_can_catch|memory access out of bounds|table index is out of bounds|null function or function signature mismatch|unreachable|RuntimeError|\babort\(|out of memory/i.test(
    msg,
  );
}

/** The placed files a host code part declares: its STEP outputs (`../model/code-parts.ts`). */
const hostOutputParts = (doc: ThreeDDocument): ExternalPartRef[] =>
  Object.values(doc.features).filter(
    (f): f is ExternalPartRef & { type: "externalPart" } => f.type === "externalPart" && !!(f.declaredBy as HostDeclaredBy | undefined)?.hostRun,
  );

/**
 * `cache` without the geometry of each host code part's STEP output whose bytes the host answered with another SHA-256
 * than the one `held` has for it (the program wrote that path again); null when nothing changed. Updates `held`.
 */
function withoutRewrittenOutputs(doc: ThreeDDocument, cache: Map<string, LoadedPart>, held: Map<string, string>): Map<string, LoadedPart> | null {
  let next: Map<string, LoadedPart> | null = null;
  for (const f of hostOutputParts(doc)) {
    const sha = f.path ? (f.declaredBy as HostDeclaredBy).hostRun?.outputs?.[f.path]?.sha256 : undefined;
    if (!sha) continue;
    const key = linkedModelCacheKey(f);
    if (held.get(key) === sha) continue;
    held.set(key, sha);
    if (cache.has(key)) (next ??= new Map(cache)).delete(key);
  }
  return next;
}

/**
 * Whether a build of `doc` sent `was` would now be sent more: a placed mesh the build reads (`meshesTheBuildReads`: one a
 * placed document places, or any when a rod may be held on a body one makes) that it lacked. A mesh the document places
 * itself the page draws, and the service's answer is drawn with it (`showParts`).
 */
function sendsMore(doc: ThreeDDocument, loaded: ReadonlyMap<string, LoadedPart>, was: { meshes: Set<string>; placed: Record<string, ThreeDDocument> }): boolean {
  return [...meshesTheBuildReads(doc, loaded, was.placed).keys()].some((k) => !was.meshes.has(k));
}

/** Run `then` once the next frame is painted: what an edit drew is on screen before the work after it starts. */
function afterPaint(then: () => void): void {
  requestAnimationFrame(() => setTimeout(then, 0));
}

export function createDocumentStore(
  hostBridge: ThreeDPartHostBridge = createThreeDPartHostBridge(),
) {
  const getThreeDPartHost = hostBridge.get;
  const viewport = createViewportRegistry();
  const getThreeDViewportApi = viewport.get;
  /** The edit that waits for the code to be able to answer for it (`commitDoc`). */
  let editAwaitingCode: { first: ThreeDDocument; next: ThreeDDocument; tag: string | undefined; on: ThreeDDocument } | null = null;
  let rebuildRaf: number | null = null;
  let rebuildController: AbortController | null = null;
  /** The preview in flight (`previewFeature`): a newer one cancels it. */
  let previewController: AbortController | null = null;
  /** The document text the page last observed, by its sha256: a preview is sent to the worker that built it. */
  let observedText: { doc: ThreeDDocument; digest: string } | null = null;
  /**
   * The load of the placed files in flight (`loadParts`), for its document: a load for another document cancels the
   * builds of placed documents this one asked for. An edit asks again for those it still places, and such a request
   * joins the build in flight (packages/appkit/workbench/page-kernel.js `CANCEL_GRACE_MS`).
   */
  let partsLoad: { host: ThreeDPartHost; controller: AbortController } | null = null;
  /**
   * The placed files being read, by the file's key, and the one gate every read passes (`placedInFlight` opens), shared
   * by every `loadParts` of this page while its part host is the same. On the 1970s office each commit asked for the
   * parts not yet cached, and the document changed again before a part landed, so the load was dropped and asked again:
   * each of its 106 placed models' files and textures was read about twice a commit (775 reads in 150 s, 15 s each), and
   * the page's connections to the host were never free (docs/research/3d-performance.md § the office's textures).
   */
  let partReads: { host: ThreeDPartHost; opening: Map<string, Promise<unknown>>; gate: ReturnType<typeof bounded>; companions: ReturnType<typeof bounded> } | null = null;
  /**
   * The most placed files, and the most of their companion files (a glTF's textures), read at once: 3 and 2, so a
   * browser's 6 connections to one host keep one for the page's other requests.
   */
  const PART_READS = 3, COMPANION_READS = 2;
  function cancelScheduledRebuild(): void {
    if (rebuildRaf != null) {
      cancelFrame(rebuildRaf);
      rebuildRaf = null;
    }
  }
  /**
   * The SHA-256 of each host code part's STEP output as last placed, by its cache key (`linkedModelCacheKey`). A run
   * that writes new bytes at the same path drops the geometry loaded from the bytes before (`../model/code-parts.ts`).
   */
  const hostOutputs = new Map<string, string>();
  /**
   * The 3D service's last answer for the document on screen, and what it was sent: a part the page loads after it is
   * drawn with it (`showParts`), and a part that would change the build (`loadParts` sendsMore) asks for another.
   */
  let lastAnswer: { doc: ThreeDDocument; observation: ThinRebuildResult["observation"]; meshes: BodyMeshTransfer[]; linked?: ThreeDDocument; placed?: Record<string, ThreeDDocument> } | null = null;
  let sent: { doc: ThreeDDocument; meshes: Set<string>; placed: Record<string, ThreeDDocument> } | null = null;
  /** The documents sent since `lastAnswer` (newest last): an executor may hold the bodies of any of them (`editFocus`). */
  let sentSince: ThreeDDocument[] = [];
  /** What the page drew before the service's first answer for its document: the answer replaces it. */
  const drafts = new WeakSet<RebuildResult>();
  /**
   * The last builds drawn, each with the document it is the build of (newest last): an edit is drawn from them before
   * its own build lands (`drawProvisional`), and an undo back to one of them draws it at once.
   */
  const builds: { doc: ThreeDDocument; result: RebuildResult }[] = [];
  const BUILDS_KEPT = 3;
  /** What a provisional draw was made from: the next edit is drawn from that build too. */
  const provisionalOf = new WeakMap<RebuildResult, { doc: ThreeDDocument; result: RebuildResult }>();
  /**
   * What each result drawn before its own build is: a provisional draw (its bodies drawn anew and taken away), or the
   * kept build of the very document (an undo). The ledger reads it when the result is drawn (`results`).
   */
  const drawsOf = new WeakMap<RebuildResult, ProvisionalDraw | { kept: ThreeDDocument }>();
  /** Each draw's edit, counted: a mesh boolean's draw that lands after a newer edit is dropped. */
  let previewGeneration = 0;
  /** `result` as the build of `doc`, kept for the edits drawn from it. */
  const builtOf = (doc: ThreeDDocument, result: RebuildResult): RebuildResult => {
    const at = builds.findIndex((b) => b.doc === doc);
    if (at >= 0) builds.splice(at, 1);
    builds.push({ doc, result });
    while (builds.length > BUILDS_KEPT) builds.shift();
    // The mesh booleans make this build's chains while nothing else is asked: an edit's first frame starts from them.
    if (getThreeDPartHost()?.previewGates?.().meshBoolean)
      setTimeout(() => {
        if (builds[builds.length - 1]?.result !== result) return;
        for (const c of warmChains(doc, result, { gcs: useStore.getState().kernel?.gcs ?? null })) booleansRunner().warm(c.steps, c.body, c.outside ?? undefined, c.rounds);
      }, 0);
    return result;
  };
  /**
   * Draw `doc` at once from a build the page holds (`../model/provisional.ts`): the build of `doc` itself (an undo), or
   * the last build with this edit's bodies gone or moved. True when it was drawn; its own build follows and replaces it.
   */
  const provisionalFor = (doc: ThreeDDocument): RebuildResult | null => {
    const { rebuildResult, animPreview } = useStore.getState();
    if (!rebuildResult || animPreview != null) return null;
    const kept = builds.find((b) => b.doc === doc);
    if (kept) {
      drawsOf.set(kept.result, { kept: doc });
      return kept.result;
    }
    const base = provisionalOf.get(rebuildResult) ?? builds.find((b) => b.result === rebuildResult);
    if (!base) return null;
    // The previews behind their gates. The mesh booleans run off the page's thread (`../model/mesh-boolean-thread.ts`):
    // their draw lands later, and is drawn only while this edit's build has not, and no newer edit was made.
    const gates = getThreeDPartHost()?.previewGates?.() ?? { predict: false, meshBoolean: false };
    const generation = ++previewGeneration;
    const options = { predict: gates.predict, gcs: useStore.getState().kernel?.gcs ?? null };
    let draw: ProvisionalDraw | null;
    if (gates.meshBoolean) {
      const plan = provisionalOffThread(base.doc, doc, base.result, options, booleansRunner(), generation);
      if (!plan) return null;
      if (plan.asks.length) {
        void plan.drawn().then((later) => {
          const now = useStore.getState();
          if (!later || generation !== previewGeneration || now.doc !== doc || now.results.acknowledged >= now.results.revision) return;
          provisionalOf.set(later.result, base);
          drawsOf.set(later.result, later);
          useStore.setState({ rebuildResult: later.result });
        });
        return null;
      }
      draw = plan.finish(new Map());
    } else draw = provisionalResult(base.doc, doc, base.result, options);
    if (!draw) return null;
    if (draw.result !== base.result) {
      provisionalOf.set(draw.result, base);
      drawsOf.set(draw.result, draw);
    }
    return draw.result;
  };
  const drawProvisional = (doc: ThreeDDocument): boolean => {
    const drawn = provisionalFor(doc);
    if (drawn && drawn !== useStore.getState().rebuildResult) useStore.setState({ rebuildResult: drawn });
    return !!drawn;
  };
  /** Resolves once the build of the document on screen is asked of the service, or when none is under way (at most 60 s). */
  /**
   * How many placed files are read, and placed 3D documents built, at once (`loadPlacedFiles` `inFlight`). Each build
   * holds a page-kernel worker of its own beside the build of the whole, and a worker's memory never shrinks: two at
   * once is three workers at most, one on a device of 4 GB or less (`navigator.deviceMemory`). A build that waited for
   * its turn finds the whole's answer holding its bodies, and is not made at all.
   */
  const placedInFlight = (): { opens: number; finishes: number } => {
    const memory = (globalThis.navigator as { deviceMemory?: number } | undefined)?.deviceMemory ?? 8;
    return memory <= 4 ? { opens: 2, finishes: 1 } : { opens: 4, finishes: 2 };
  };

  const wholeAsked = async (get: () => DocState, host: ThreeDPartHost) => {
    const end = Date.now() + 60_000;
    while (Date.now() < end && get().rebuilding && sent?.doc !== get().doc && getThreeDPartHost() === host)
      await new Promise((r) => setTimeout(r, 50));
  };

  const useStore = create<DocState>((set, get) => ({
    doc: freshDoc(),
    kernel: null,
    kernelStatus: "idle",
    kernelProgress: null,
    kernelError: null,
    rebuildFailure: null,
    simRoutes: [],
    setSimRoutes: (routes) => set((s) => (JSON.stringify(s.simRoutes) === JSON.stringify(routes) ? {} : { simRoutes: routes })),
    checks: { report: null, error: null, running: false, doc: null },
    setChecks: (patch) =>
      set((s) => ({
        checks: { ...s.checks, ...patch },
        ...("report" in patch && patch.report !== s.checks.report ? { checkFocus: { hovered: null, selected: null } } : {}),
      })),
    checkFocus: { hovered: null, selected: null },
    setCheckFocus: (patch) => set((s) => ({ checkFocus: { ...s.checkFocus, ...patch } })),
    linked: { selected: [], selectedFrom: null, hovered: [], hoveredFrom: null },
    setLinked: (patch) => set((s) => ({ linked: { ...s.linked, ...patch } })),
    interferenceMarks: [],
    setInterferenceMarks: (marks) => set({ interferenceMarks: marks }),
    interferenceAsk: { shown: false, clearance: "" },
    setInterferenceAsk: (patch) => set((s) => ({ interferenceAsk: { ...s.interferenceAsk, ...patch } })),
    changes: { answer: null, error: null, running: false, doc: null, against: "HEAD" },
    setChanges: (patch) => set((s) => ({ changes: { ...s.changes, ...patch } })),
    rebuildResult: null,
    results: emptyResults(),
    exactFor: (request) => resolveRequest(get().results, request),
    rebuilding: false,
    buildStale: false,
    past: [],
    future: [],
    lastTag: null,
    featureOrderRefusal: null,
    sketchConstraintRefusal: null,
    sketchConflict: null,
    dimensionToEdit: null,
    openOperation: null,
    rodTool: null,
    armedPick: null,
    walk: null,
    featurePreview: null,
    display: {
      showGrid: true,
      showEdges: true,
      ortho: false,
      shadeMode: "material",
      field: DEFAULT_FIELD,
      section: { enabled: false, plane: "XY", position: 0, flip: false },
      explode: 0,
      // A document that names no backdrop stands on the theme's stage: dark in the dark theme, light in the light one.
      background: "none",
      backgroundImage: null,
    },
    mode: "model",
    domainMode: "solid",
    simState: "stopped",
    animPlaying: false,
    activeSketch: null,
    pickingSketchPlane: false,
    pinDraft: null,
    sculptTool: "grab",
    sculptRadius: 12,
    sculptStrength: 0.5,
    sculptInvert: false,
    paintTool: "brush",
    paintColor: "#e23b3b",
    paintWidth: 0.01,
    paintFill: false,
    paintText: "Label",
    paintImage: null,
    sketchTool: "select",
    sketchSelection: [],
    sketchPolygonSides: 6,
    sketchCornerRadius: 5,
    sketchCutDistance: 5,
    sketchCutDistance2: 5,
    snap: {
      enabled: true,
      endpoint: true,
      midpoint: true,
      center: true,
      grid: false,
      gridSize: 5,
      model: true,
      modelEdge: true,
    },
    autoConstrain: true,
    leftTab: "tree",
    rightTab: "object",
    exportModal: null,
    newSheetRequested: false,
    sketchView2D: false,
    selFaces: [],
    selEdges: [],
    lastFaceRef: null,
    sceneTargetSource: null,
    sceneTargetPick: null,
    sceneConstraintSelection: null,
    sceneTargetPreview: null,
    selectedFeature: null,
    selectionFilter: { bodies: true, faces: true, edges: true, sketches: true },
    setSelectionFilter: (patch) => set({ selectionFilter: { ...get().selectionFilter, ...patch } }),
    rollTo: (id) => {
      const doc = get().doc;
      const list = featureList(doc);
      const marker = id && list.length && list[list.length - 1]!.id !== id && doc.features[id] ? id : null;
      if (marker === rollbackOf(doc) && (marker !== null || doc.presentation?.rollback === undefined)) return;
      get().commitDoc(withRollback(doc, marker), "rollback");
    },
    selectedSketchRegions: null,
    selectedBody: null,
    gizmoMode: "translate",
    lastSynthesisReport: null,
    lastOptResult: null,
    optimizationController: null,
    optimizationError: null,
    simSampler: null,
    derivedLayer: new DerivedAnnotationLayer(),
    derivedNonce: 0,
    animPreview: null,
    runPose: null,
    runFrame: null,
    physicsSession: null,
    flightReplay: null,
    trackReplay: null,
    pickTrackReplay: ({ path, text }, at) => {
      const info = readTrackRecording(text);
      const replay: TrackReplay = { ...info, path, integral: text, at: clampReplayTime(info, at ?? info.start) };
      set({ trackReplay: replay });
      return replay;
    },
    seekTrackReplay: (at) => {
      const r = get().trackReplay;
      if (r) set({ trackReplay: { ...r, at: clampReplayTime(r, at) } });
    },
    endTrackReplay: () => set({ trackReplay: null }),
    rebuildSampledDoc: null,
    animPreviewRefusal: null,
    poseMode: false,
    selectedBone: null,
    selectedArmature: null,
    bonePose: {},
    personRigs: [],
    ragdollActive: false,
    partGeomCache: new Map(),
    partLoadIssues: {},
    partProgress: null,
    showParts: () => {
      const { kernel, doc, rebuildResult, rebuildFailure, partGeomCache, animPreview } = get();
      // A playhead over animated parameters builds a sampled document (`rebuildNow`): its answer is the one drawn.
      if (!kernel || (animPreview != null && hasAnimatedParameters(doc))) return;
      if (!needsServerRebuild(doc)) {
        void get().rebuildNow();
        return;
      }
      if (lastAnswer?.doc === doc) {
        const result = builtOf(doc, rebuildFromObservation(doc, lastAnswer.observation, lastAnswer.meshes, kernel.gcs, partGeomCache, lastAnswer.linked, lastAnswer.placed));
        // The answer of this very document, drawn again with the parts that landed: exact at the revision on screen.
        set({ rebuildResult: result, results: answerResults(get().results, get().results.revision, answerOf(doc, result)).states });
        return;
      }
      // The service's answer for an earlier edit stays on screen until it answers this one (and is what a failure keeps):
      // only nothing, or what the page drew itself, gives way to what the page can draw now.
      if (rebuildFailure || (rebuildResult && !drafts.has(rebuildResult))) return;
      let draft = rebuildBeforeServer(doc, kernel.gcs, partGeomCache);
      // Before the document's first build, its first solid drawn at once (`../model/open-preview.ts`), a draft too.
      if (!lastAnswer && !draft.meshes.length) {
        const first = openPreview(doc, draft.sketches);
        if (first) draft = rebuildFromObservation(doc, { documentId: doc.id, digest: "", bodies: [first.body], errors: {}, rebuildMs: 0 }, [first.mesh], kernel.gcs, partGeomCache);
      }
      drafts.add(draft);
      set({ rebuildResult: draft });
    },
    codeRun: null,
    codeBlocked: null,
    dismissCodeBlocked: () => set({ codeBlocked: null }),
    showDeclared: (doc, clear) => {
      const { activeSketch, doc: shown } = get();
      const name = activeSketch && !doc.features[activeSketch] ? shown.features[activeSketch]?.name : undefined;
      const same = name === undefined ? [] : Object.values(doc.features).filter((f) => f.type === "sketch" && f.name === name);
      set({
        doc,
        ...(clear ? { past: [], future: [], lastTag: null } : {}),
        ...(same.length === 1 ? { activeSketch: same[0]!.id } : {}),
      });
      // A host code part's STEP outputs are placed files: each one new, or written again, is read as a placed file is.
      const cache = withoutRewrittenOutputs(doc, get().partGeomCache, hostOutputs);
      if (cache) set({ partGeomCache: cache });
      // Every placement the cache lacks is read, not only a code part's outputs: a load in flight for the document
      // before this one drops what lands (it is not the document on screen), so a file written again while its
      // placements load would never draw them, and the badge would stay at "0 of N".
      const placedKeys = [...assemblyComponents(doc), ...Object.values(doc.features).flatMap((f) => (f.type === "rod" && f.file && !f.suppressed ? [rodFileRef(f)] : []))]
        .filter((c) => !(c.footprint && !c.fileId && !c.fileName))
        .map((c) => linkedModelCacheKey(c));
      if (placedKeys.some((k) => !get().partGeomCache.has(k))) void get().loadParts();
    },
    codeSource: null,
    setCodeInputs: async (codeId, inputs) => {
      const run = get().codeRun;
      if (!run)
        throw new Error("this editor has no code sandbox, so a code part cannot run again here");
      const before = get().doc;
      const { doc } = await withCodeInputs(before, codeId, inputs, run);
      // The part may have changed while the file ran: apply only onto the document it was run from.
      if (get().doc !== before) return;
      get().commitDoc(doc, `code:${codeId}`);
    },

    init: async () => {
      // "error" does NOT block. It used to (anything but "idle" returned), which is how a fault in one
      // document stranded the NEXT open of any document: the gate kept the solver from loading, nothing
      // rebuilt, and the surface reported the stale error as this file's. A poisoned kernel is dropped
      // (`kernel: null`) when it faults, so loading again is the recovery, not a loop — init() runs on an
      // open or on an explicit recoverKernel(), never by itself.
      const status = get().kernelStatus;
      if (status === "loading" || status === "ready") return;
      set({ kernelStatus: "loading", kernelError: null });
      try {
        // Only the SKETCH SOLVER loads here now. The b-rep kernel was 63 MB and ran on commit, not per
        // pointer sample, so it moved to the service that already runs the identical engine; PlaneGCS is
        // 497 KB and constrains how things move WHILE EDITING, which is why it stayed.
        const gcs = await loadSketchSolver((p) => set({ kernelProgress: p }));
        // `occ` is filled in per rebuild from the server's observation (`rebuildFromObservation`). It is
        // deliberately not a stub here: a stub would answer queries about a document nobody has rebuilt
        // yet, and every answer would be a plausible-looking lie about an empty scene.
        set({ kernel: { gcs } as unknown as Kernel, kernelStatus: "ready" });
        await get().rebuildNow();
      } catch (e) {
        set({ kernelStatus: "error", kernelError: e instanceof Error ? e.message : String(e) });
      }
    },

    rebuildNow: async (animationSample = false) => {
      // Clock ticks queue behind the active sample; authored edits still supersede it immediately.
      if (animationSample && get().rebuilding) return;
      // Any pending coalesced rebuild is now subsumed by this authoritative run.
      cancelScheduledRebuild();
      rebuildController?.abort();
      const controller = new AbortController();
      rebuildController = controller;
      const { kernel, doc, animPreview } = get();
      const host = getThreeDPartHost();
      const current = () =>
        !controller.signal.aborted && get().doc === doc && getThreeDPartHost() === host;
      if (!kernel) return;
      // While scrubbing the animation timeline, rebuild the doc SAMPLED at the playhead time (ephemeral —
      // the authored `doc` in state is untouched). bodyMeta transforms + parameters are evaluated; the
      // Viewport reads the sampled bodyMeta via `rebuildSampledDoc`.
      const sampled = animPreview != null ? sampleDocumentAt(doc, animPreview) : null;
      // Rigid placement and bone poses consume existing geometry. Only animated parameters need a
      // fresh feature evaluation; the accepted result keeps the exact document it was built from.
      // The rollback marker leaves out the features after it (`../model/rollback.ts`).
      const buildDoc = rolledBackDocument(sampled && hasAnimatedParameters(doc) ? sampled : doc, rollbackOf(doc));
      // The revision this build answers (`results`): an answer that lands after a newer one was acknowledged is dropped.
      // A build of the document sampled at the playhead is not the document's: it leaves the ledger as it is.
      const revision = get().results.revision;
      const ofDoc = !(sampled && hasAnimatedParameters(doc));
      const acknowledge = (result: RebuildResult, answered = revision) => (ofDoc ? answerResults(get().results, answered, answerOf(buildDoc, result)) : { states: get().results, dropped: false });
      set({ rebuilding: true, rebuildSampledDoc: sampled });
      // The server could not build the solids. The editor stays the user's: what is on screen becomes
      // the last good solids (or this document's kernel-free result), the features the failure is about
      // carry its message, and nothing retries by itself — the observe client's own waiting covers a moment with no place.
      const failServerRebuild = (message: string, retryable: boolean) => {
        const prior = get().rebuildFailure;
        const lastGood = prior ? prior.lastGood : get().rebuildResult;
        const { result, affected } = rebuildWithoutServer(
          buildDoc,
          kernel.gcs,
          lastGood,
          message,
          get().partGeomCache,
        );
        set({
          rebuildResult: result,
          // Every exact product failed at this revision; each body keeps its last good result.
          ...(ofDoc ? { results: failResults(get().results, revision, message).states } : {}),
          rebuilding: false,
          kernelStatus: "ready",
          kernelError: null,
          rebuildFailure: { message, features: affected, retryable, dismissed: false, lastGood },
        });
      };
      try {
        // A document of meshes, splats, scans, molecules and skeletons needs no b-rep kernel at all, so
        // it never leaves the browser. That is not an optimisation bolted on — it is the same condition
        // `ThreeDScene` already fast-paths on, and routing it through a round trip to be told there was
        // nothing to do would be pure latency.
        if (!needsServerRebuild(buildDoc)) {
          const built = builtOf(buildDoc, rebuild(buildDoc, kernel, get().partGeomCache));
          set({
            rebuildResult: built,
            results: acknowledge(built).states,
            rebuilding: false,
            kernelStatus: "ready",
            kernelError: null,
            rebuildFailure: null,
          });
          return;
        }
        if (!host?.observe) {
          // FAIL VISIBLY. This document contains solids and there is nowhere to build them; rendering an
          // empty viewport would read as "your part is gone", which is the one outcome worse than an
          // error message.
          failServerRebuild(
            "This document contains solid geometry, which is built by the 3D service — and no service is configured for this surface.",
            false,
          );
          return;
        }
        // SKETCHES FIRST, IN THE FRAME. The solve needs no kernel, and waiting for the server's merge put
        // every sketch commit on a document with solids behind the round trip (~70 s on a cold pool).
        // Only sketches that evaluated cleanly are swapped in; the rest keep their previous entry until
        // the server's answer replaces the whole result below. Runs before serializing, so the document
        // the server receives is already solved.
        const prevResult = get().rebuildResult;
        if (prevResult) {
          const local = solveSketchesLocally(buildDoc, kernel.gcs, get().partGeomCache);
          if (local.size && current())
            set({
              rebuildResult: {
                ...prevResult,
                sketches: new Map([...prevResult.sketches, ...local]),
              },
            });
        }
        const began = now();
        const text = serializeDocument(buildDoc);
        const digest = await digestOf(text);
        measured("request", began);
        // The files the document places, read from its folder: the service builds them as the document's own bodies,
        // as every other reader of the assembly does (`@commandagi/3d-core/linked-parts`): a placed assembly's parts,
        // each with its file's part data and mass. A file it cannot build (a mesh) or read is left out of the request,
        // and the page draws that file from its own load (`loadParts`), which says why a file was not read; the
        // others are still sent.
        // The kernel starts now, and builds each placed STEP or IGES file as soon as it is read, while the placed
        // documents' code still runs and the other files are read (`ThreeDPartHost.prepare`).
        // Through a share link the platform reads the placed files itself: the page asks for the build at once, and does
        // not read and run every placed part's code first to send what the door does not take (`observeByLink`).
        // A walk file: the walked file's build, handed over as the walk was entered, is its build (../model/walk-build.ts).
        const walked = handedFor(buildDoc), same = walked ? null : handedSame(digest);
        const places = !walked && !same && !!host.placedFiles && placesFiles(buildDoc) && !host.observeByLink;
        if (places) host.prepare?.();
        // While the service builds, the page draws what it has: its placed meshes, and each placed document as it lands.
        // That is seconds of the page's thread for an assembly of many parts: a link's door is asked before it.
        const showNow = () => {
          if (current()) get().showParts();
        };
        if (!host.observeByLink) showNow();
        // A placed file that is not read or does not run is left out of the request and said here; its placement then
        // waits in the build ("not loaded yet") and the page's own load says why.
        const unread: Record<string, string> = {};
        const gathered = places
          ? (await placedRequest(buildDoc, preparingReader(host)!, unread).catch((e: Error) => void console.warn("[3d] the placed files were not gathered:", e?.message ?? e)))?.parts
          : undefined;
        if (Object.keys(unread).length) console.warn("[3d] placed files left out of the build:", JSON.stringify(unread));
        // The placed meshes this page has decoded (`loadParts`) go to the kernel too: without them its build waits for
        // them ("pending"), and so does a rod held on a body one makes. `loadParts` asks again when they arrive.
        const meshes = places ? await loadedMeshParts(buildDoc, get().partGeomCache, placedDocuments(gathered)) : {};
        const parts = gathered || Object.keys(meshes).length ? { ...meshes, ...gathered } : undefined;
        if (!current() || getThreeDPartHost() !== host) return;
        sent = { doc: buildDoc, meshes: new Set(Object.keys(meshes)), placed: placedDocuments(gathered) };
        const asked = now();
        // BODY BY BODY: each body the build made final is drawn as it arrives, exact at this revision
        // (./streamed-bodies.ts), until the whole answer lands.
        const arrived = new Map<string, StreamedBody>();
        const drawing = coalescedDraw(() => {
          if (!current() || getThreeDPartHost() !== host || !arrived.size) return;
          const partial = withStreamed(lastAnswer, arrived, buildDoc.id, digest);
          let results = get().results;
          if (ofDoc) for (const c of arrived.values()) results = bodyArrived(results, revision, { id: c.body.id, featureIds: c.body.featureIds, brep: true });
          set({ rebuildResult: rebuildFromObservation(buildDoc, partial.observation, partial.meshes, kernel.gcs, get().partGeomCache, lastAnswer?.linked, lastAnswer?.placed), results });
        });
        // FOCUSED RESIDENCY (`../model/focus.ts`): only the bodies the edit can reach come back whole; the others are
        // the last answer's, exact at this revision too. Not for placed files (their edits are not the document's).
        const focus = ofDoc && !places && !host.observeByLink && lastAnswer && !lastAnswer.linked ? editFocus([lastAnswer.doc, ...sentSince], buildDoc, get().selectedBody ? [get().selectedBody!] : []) : undefined;
        // `open`: the document's first build here (the page's kernel may split it over its workers: page-kernel.js).
        const ask = ofDoc ? { revision, ...(focus ? { focus: [...focus] } : {}), ...(lastAnswer ? {} : { open: true }) } : {};
        sentSince = [...sentSince, buildDoc].slice(-32);
        const held = lastAnswer;
        // The walked file opened again as the walk ends: its text is the very text built, and that build is its answer.
        const asking = walked ? Promise.resolve<ObserveAnswer | null>(handedTimed(walked, buildDoc, digest)) : same ? Promise.resolve<ObserveAnswer | null>({ observation: { ...same.observation, documentId: buildDoc.id, digest }, meshes: same.meshes }) : host.observe(text, digest, controller.signal, parts, undefined, ask, (c) => {
          if (c.kind !== "body") return;
          arrived.set(c.body.id, c);
          drawing.take();
        }).then(async (a) => {
          if (!a || !focus || a.stale) return a;
          const kept = assembleFocused(a, held);
          // A body out of focus the page does not hold whole is asked for (its own focus), never drawn as its box.
          const more = kept.missing.length ? await host.observe!(text, digest, controller.signal, parts, undefined, { revision, focus: kept.missing }) : a;
          const whole = more === a ? kept : more && assembleFocused(more, kept);
          return whole && !whole.missing.length ? { ...a, observation: whole.observation, meshes: whole.meshes } : host.observe!(text, digest, controller.signal, parts, undefined, { revision });
        });
        if (host.observeByLink) showNow();
        let answer = await asking.finally(() => drawing.stop());
        // `reused`: the features the kernel's feature cache answered (none ran): what tells a cold kernel from a warm one.
        measured("observe", asked, answer ? { rebuildMs: answer.observation.rebuildMs, reused: (answer.observation as { reused?: unknown[] }).reused?.length ?? 0 } : undefined);
        // A share's last build (`stale`) is drawn at once; then the build of the files as they are, when it lands.
        for (let drewStale = false; ; ) {
          if (!current() || getThreeDPartHost() !== host) return;
          if (!answer) {
            failServerRebuild(
              "The 3D service could not rebuild this document. Your work is safe; try again in a moment.",
              true,
            );
            return;
          }
          observedText = { doc: buildDoc, digest };
          sentSince = [];
          lastAnswer = {
            doc: buildDoc,
            observation: answer.observation,
            meshes: answer.meshes,
            ...(walked ? handedLinks(walked, buildDoc) : same ? { ...(same.linked ? { linked: same.linked } : {}), ...(same.placed ? { placed: same.placed } : {}) } : parts ? { linked: linkedDocument(buildDoc, placedDocuments(parts)).doc, placed: placedDocuments(parts) } : {}),
          };
          // The parts the page loaded while the service built are drawn with its answer.
          const rebuilt = now();
          const result = rebuildFromObservation(
            buildDoc,
            lastAnswer.observation,
            lastAnswer.meshes,
            kernel.gcs,
            get().partGeomCache,
            lastAnswer.linked,
            lastAnswer.placed,
          );
          measured("page-rebuild", rebuilt);
          // A share's last build (`stale`) is of the files as they were: it answers no revision. An answer of a revision
          // older than the newest acknowledged is dropped, and what is drawn stays.
          // The revision the answer echoes (`DocumentObservation.revision`), else the one asked for.
          const acked = answer.stale ? null : acknowledge(result, answer.observation.revision ?? revision);
          if (acked?.dropped) return;
          set({
            ...(acked ? { results: acked.states } : ofDoc ? { results: staleOf(get().results, result, answer.observation.revision) } : {}),
            rebuildResult: answer.stale ? result : builtOf(buildDoc, result),
            rebuilding: false,
            buildStale: !!answer.stale,
            kernelStatus: "ready",
            kernelError: null,
            rebuildFailure: null,
          });
          if (!answer.stale) gestureExact({ rev: digest.slice(0, 16), executor: (answer as { ran?: { place?: string } }).ran?.place, reused: (answer.observation as { reused?: unknown[] }).reused?.length ?? 0, kernelMs: answer.observation.rebuildMs });
          if (answer.stale && answer.fresh) {
            drewStale = true;
            answer = await answer.fresh;
            continue;
          }
          // The placed parts drawn with the last build were its own: each is asked for again (one the edit did not
          // reach is its kept build), and stays drawn until its new one lands.
          if (drewStale) void get().loadParts({ again: true });
          break;
        }
      } catch (e) {
        if (!current()) return;
        console.error("[rebuild] failed", e);
        const msg = e instanceof Error ? e.message : String(e);
        if (isFatalKernelFault(msg)) {
          // The WASM heap is corrupted (an uncatchable OpenCASCADE C++ exception or an out-of-bounds
          // access — typically a crude/degenerate boolean build). The singleton kernel is now poisoned:
          // every later op would fault with a different, confusing error. Drop it and surface a clear
          // state instead of silently bricking the session. kernelStatus:"error" (not "idle") keeps
          // initKernel from auto-reloading into the same faulting feature — the user undoes/removes it,
          // then retries — so we never spin in a reload loop.
          // The card App shows for this offers Undo and Reload, both through `recoverKernel`.
          resetKernel();
          set({
            ...(ofDoc ? { results: failResults(get().results, revision, msg).states } : {}),
            rebuilding: false,
            kernel: null,
            kernelStatus: "error",
            kernelError:
              "That part overflowed the 3D modeling kernel and it had to reset. Undo the last change, or reload the editor to try it again.",
            rebuildFailure: null,
          });
        } else {
          // SAY IT — but as what it is. This branch once cleared `rebuilding` and nothing else, so a
          // failure ended the spinner with no geometry and no reason; then it was promoted to a kernel
          // error, which covered the editor. It is neither: the message is the host's, written for a
          // person, and the editor keeps working around it. A refusal of the document itself (`retryable: false`,
          // backend.js observeVia: a share link's 422) gets the same answer again, so it offers no Retry.
          failServerRebuild(msg, (e as { retryable?: unknown } | null)?.retryable !== false);
        }
      } finally {
        if (rebuildController === controller) rebuildController = null;
        // Publish completed geometry even if the playhead advanced during the request. Then evaluate
        // the newest parameter sample, skipping intermediate ticks instead of aborting every result.
        // An older failed sample must also drain a changed latest sample; equal values never retry.
        const latest = get();
        if (current() && latest.animPreview != null && hasAnimatedParameters(doc)) {
          const next = sampleDocumentAt(doc, latest.animPreview);
          if (animatedParametersDiffer(next, buildDoc)) void latest.rebuildNow(true);
        }
      }
    },

    retryRebuild: async () => {
      await get().rebuildNow();
      // Resolves after its own rebuild when a part arrived (`loadParts`), so Retry ends on the final geometry.
      await get().loadParts();
    },

    dismissRebuildFailure: () => {
      const failure = get().rebuildFailure;
      if (failure && !failure.dismissed) set({ rebuildFailure: { ...failure, dismissed: true } });
    },

    recoverKernel: async ({ undo = false } = {}) => {
      cancelScheduledRebuild();
      rebuildController?.abort();
      set((s) => ({
        // Undo exactly as `undo()` does, minus its rebuild: there is no kernel to rebuild with yet, and
        // init() below rebuilds whatever document is current once the solver is back.
        ...(undo && s.past.length > 0
          ? {
              doc: s.past[s.past.length - 1]!,
              past: s.past.slice(0, -1),
              future: [s.doc, ...s.future],
              lastTag: null,
            }
          : {}),
        kernel: null,
        kernelStatus: "idle",
        kernelError: null,
        rebuildFailure: null,
        rebuilding: false,
      }));
      await get().init();
    },

    resetForOpen: () => {
      gestureBegan("open", () => ({ action: "open" }));
      set((s) =>
        s.kernelStatus === "error"
          ? {
              rebuildFailure: null,
              buildStale: false,
              animPreviewRefusal: null,
              kernel: null,
              kernelStatus: "idle",
              kernelError: null,
            }
          : { rebuildFailure: null, buildStale: false, animPreviewRefusal: null },
      );
    },

    handOverBuild: (ref) => {
      if (!lastAnswer || lastAnswer.doc !== get().doc || observedText?.doc !== lastAnswer.doc) return false;
      handOver({ ref, digest: observedText.digest, doc: lastAnswer.doc, observation: lastAnswer.observation, meshes: lastAnswer.meshes, ...(lastAnswer.linked ? { linked: lastAnswer.linked } : {}), ...(lastAnswer.placed ? { placed: lastAnswer.placed } : {}), parts: get().partGeomCache });
      return true;
    },
    loadParts: async ({ again = false } = {}) => {
      const host = getThreeDPartHost();
      const doc = get().doc;
      // A walk file's placed file is the walked file the page has built and handed over: its document and the parts it
      // placed are the page's already, and nothing is read again (../model/walk-build.ts).
      const walked = handedFor(doc);
      if (walked) {
        const next = new Map([...get().partGeomCache, ...walked.build.parts, [linkedModelCacheKey(walked.placement), { kind: "document" as const, doc: walked.build.doc }]]);
        set({ partGeomCache: next, partProgress: null });
        get().showParts();
        return;
      }
      // The placed files, and each rod's strands file (`<rod file>`).
      const comps = [...assemblyComponents(doc), ...Object.values(doc.features).flatMap((f) => (f.type === "rod" && f.file && !f.suppressed ? [rodFileRef(f)] : []))];
      if (comps.length === 0) return;
      // Resolve by the FULL reference. Drive ids are preferred when present, but path/name-only references
      // (notably KiCad model variables) are first-class through host.resolvePart.
      const cache = get().partGeomCache;
      // Again: a placed 3D document's cached build (`3d:` key), at any depth, was the last build's; a mesh file is as read.
      const stale = (key: string) => again && key.startsWith("3d:");
      const issues = { ...get().partLoadIssues };
      const missing = comps.filter((component) => {
        // A footprint-only placement produces terminals, not linked geometry. This is the same
        // valid state the rebuild accepts; asking Drive for it manufactures a missing-model error.
        if (component.footprint && !component.fileId && !component.fileName) {
          delete issues[component.id];
          return false;
        }
        return !cache.has(linkedModelCacheKey(component)) || stale(linkedModelCacheKey(component));
      });
      if (missing.length === 0 || (!host?.resolvePart && !host?.readFileById)) {
        set({ partLoadIssues: issues });
        return;
      }
      // EACH PART IS DRAWN AS IT LANDS, not after the slowest: a placed mesh is read and decoded in a second or two,
      // while a placed document waits for the kernel (bunker's care unit: its GLBs came at 70 to 85 s, after every
      // placed document had built twice). Arrivals are put in the cache together, at most every 100 ms, and drawn
      // without stopping the build in flight (`showParts`).
      // The placements still on their way, by the key of the part they wait for (three bins place one file).
      const waiting = new Map<string, string[]>();
      for (const c of missing) waiting.set(linkedModelCacheKey(c), [...(waiting.get(linkedModelCacheKey(c)) ?? []), c.name ?? c.id]);
      const total = comps.filter((c) => !(c.footprint && !c.fileId && !c.fileName)).length;
      const progress = () => {
        if (get().doc !== doc) return;
        const building = [...waiting.values()].flat();
        set({ partProgress: building.length ? { done: total - building.length, total, building } : null });
      };
      progress();
      // A part is the file's whatever document places it: what lands is kept when the document changed meanwhile, and
      // only another part host (another page's files) drops the loads in flight.
      if (partsLoad?.host !== host) {
        partsLoad?.controller.abort();
        partsLoad = { host, controller: new AbortController() };
      }
      if (partReads?.host !== host) partReads = { host, opening: new Map(), gate: bounded(Math.min(PART_READS, placedInFlight().opens)), companions: bounded(COMPANION_READS) };
      const reads = partReads;
      const { signal } = partsLoad.controller;
      const arrived = new Map<string, LoadedPart>();
      let flushing: ReturnType<typeof setTimeout> | null = null;
      const flush = () => {
        flushing = null;
        if (getThreeDPartHost() !== host || arrived.size === 0) return;
        const next = new Map(get().partGeomCache);
        for (const [key, part] of arrived) next.set(key, part);
        arrived.clear();
        set({ partGeomCache: next });
        progress();
        get().showParts();
      };
      const openPart = async (comp: ExternalPartRef): Promise<{ geometry: LoadedPart; warnings: string[] }> => {
          if (isRodFileRef(comp)) {
            // A rod's strands: the file's polylines (mm), read as text.
            const bytes = await host.resolvePart?.(comp);
            if (!bytes) throw new Error(`Could not read ${comp.path}, the rod's strands.`);
            return { geometry: { kind: "strands" as const, strands: objPolylines(new TextDecoder().decode(bytes)) }, warnings: [] };
          }
          const buf = host.resolvePart
            ? await host.resolvePart(comp)
            : comp.fileId
              ? await host.readFileById?.(comp.fileId)
              : null;
          if (!buf) throw new Error(`Could not read linked model ${comp.fileName ?? comp.fileId ?? comp.id}.`);
          return resolveLinkedModel(buf, comp, {
            decodeDocument: host.decodeDocument,
            ...(host.runCode ? { runCode: host.runCode } : {}),
            readCompanion: host.resolveCompanion
              ? (uri) => reads.companions(() => host.resolveCompanion!(comp, uri))
              : undefined,
            ...(host.maxTextureBytes ? { maxTextureBytes: host.maxTextureBytes } : {}),
          });
        };
      // Each placed file and the files it places, at any depth, each once (`../model/nested-parts.ts`).
      const { part: placed, loaded } = await loadPlacedFiles(missing, {
        inFlight: placedInFlight(),
        landed: (key, part) => {
          arrived.set(key, part);
          waiting.delete(key);
          flushing ??= setTimeout(flush, 100);
        },
        cached: (key) => (stale(key) ? undefined : cache.get(key)),
        // A file a load still reads is joined, not read again; every read passes the page's one gate.
        open: (comp) => {
          const key = linkedFileKey(comp);
          let reading = reads.opening.get(key) as Promise<{ geometry: LoadedPart; warnings: string[] }> | undefined;
          if (!reading) {
            reading = reads.gate(() => openPart(comp));
            reads.opening.set(key, reading);
            void reading.then(
              () => reads.opening.delete(key),
              () => reads.opening.delete(key),
            );
          }
          return reading;
        },
        // A native part with solids is built by the 3D service: observe the part on its own, sent with the files it
        // places (read from the open document's folder: its placements name them so), and place its triangles
        // (model/observedPart.ts). What the service cannot be sent (a mesh) the page draws, as it does here.
        finish: async (comp, placedDoc, nested) => {
          if (!host.observe || !needsServerRebuild(placedDoc)) return { kind: "document", doc: placedDoc };
          // A walk file's placed file is answered whole by the walked file's handed build: none is built alone.
          if (handedFor(get().doc)) return { kind: "document", doc: placedDoc };
          // The build of the whole is asked first, so it takes the kernel's first free worker and never waits behind a
          // placed document's own build (docs/research/3d-performance.md, 2026-11-06).
          await wholeAsked(get, host);
          // The build of the whole has answered with this placement's bodies: its own build would draw nothing more.
          if (lastAnswer?.doc === get().doc && lastAnswer.observation.bodies.some((b) => b.id.startsWith(`${comp.id}/`))) return { kind: "document", doc: placedDoc };
          // A placed assembly (a file that places files: a factory's hall of 600 placed members) is built with the whole
          // only. Built alone as well, it took a second kernel worker that holds as much as the whole's (Factory C: the
          // tab at 11.3 GB with four workers, 6.6 GB with one; 2026-11-21) and drew nothing earlier than the whole did.
          // A board is built on its own, its parts' models with it: the build of the whole leaves a board out.
          if (placesFiles(placedDoc) && !isBoard(comp)) return { kind: "document", doc: placedDoc };
          // A link's door reads the part's file by its path and takes no text (`observeByLink`): none is written for it.
          const text = host.observeByLink ? "" : serializeDocument(placedDoc);
          const parts =
            host.placedFiles && placesFiles(placedDoc) && !host.observeByLink
              ? (await placedRequest(placedDoc, preparingReader(host)!, {})).parts
              : undefined;
          const served = await host.observe(text, host.observeByLink ? "" : await digestOf(text), signal, parts, comp);
          const localMeshes = rebuild(placedDoc, null, new Map([...get().partGeomCache, ...nested])).meshBodies;
          // A rod is the page's to place (`../model/rods.ts`): the service is sent no strands file.
          const drawnHere = (id: string) =>
            placedDoc.features[id]?.type === "rod" ||
            (placedDoc.features[id]?.type === "externalPart" && localMeshes.some((m) => m.featureId === id));
          const failed = Object.entries(served?.observation.errors ?? {}).filter(([id]) => !drawnHere(id));
          if (failed.length) throw new Error(failed.map(([id, error]) => `${id}: ${error}`).join("; "));
          const mesh = served ? meshFromObservedBodies(served.meshes, localMeshes, placedDoc) : null;
          // A placed file of units, or of placed files of units (a factory's zone), has no bodies to draw: its machines
          // are drawn as units (../ui/designUnits.ts), from the document.
          if (!mesh && served && !served.meshes.length && ((placedDoc.placements?.length ?? 0) > 0 || placesFiles(placedDoc))) return { kind: "document", doc: placedDoc };
          if (!mesh) throw new Error(`The 3D service could not build the linked part ${comp.fileName ?? comp.id}.`);
          return mesh;
        },
      });
      const decoded: Array<[string, LoadedPart]> = [...loaded];
      for (const comp of missing) {
        const got = placed.get(comp.id);
        if (!got) continue;
        if ("error" in got) {
          issues[comp.id] = { severity: "error", message: got.error.message };
          if (!signal.aborted) console.warn("[3d] failed to load linked model", comp.fileId ?? comp.fileName ?? comp.id, got.error);
        } else if (got.warnings.length > 0) {
          issues[comp.id] = { severity: "warning", message: got.warnings.join(" ") };
        } else {
          delete issues[comp.id];
        }
      }
      if (flushing) clearTimeout(flushing);
      flushing = null;
      arrived.clear();
      if (getThreeDPartHost() !== host) return;
      // Fresh Map (never mutate the old one — a rebuild may be mid-read) so live-link re-fetches invalidate cleanly.
      const next = new Map(get().partGeomCache);
      for (const [key, part] of decoded) next.set(key, part);
      if (get().doc !== doc) {
        // The document changed while its parts loaded: they are kept, and the one on screen draws those it places.
        if (decoded.length) {
          set({ partGeomCache: next });
          get().showParts();
        }
        return;
      }
      set({ partLoadIssues: issues, partProgress: null });
      if (decoded.length === 0) return;
      set({ partGeomCache: next, partLoadIssues: issues });
      // The build the service was sent for this document is asked again only when a part loaded since would change it;
      // a link's door is sent no part, so never.
      if (needsServerRebuild(doc) && sent?.doc === doc && (host.observeByLink || !sendsMore(doc, next, sent))) {
        if (get().doc === doc) get().showParts();
        return;
      }
      await get().rebuildNow();
    },

    scheduleRebuild: () => {
      rebuildController?.abort();
      if (!get().kernel) return;
      // Surface "rebuilding" eagerly so the (non-blocking) indicator can paint during the coalescing
      // window; the synchronous run only flips it back to false one frame later.
      if (!get().rebuilding) set({ rebuilding: true });
      if (rebuildRaf != null) return; // a rebuild is already queued for the next frame — coalesce into it.
      rebuildRaf = scheduleFrame(() => {
        rebuildRaf = null;
        get().rebuildNow();
      });
    },

    commitDoc: (next0, tag) => {
      // THE ONE PLACE A HELD COMPONENT'S POSE IS RE-DERIVED, and it is here because this is the one
      // door every document write in this editor passes through — `setDoc`, `updateFeature`,
      // `deleteFeature`, `addAndRebuild`, the agent's patch, an import, every gesture in the store.
      //
      // "The component snaps back on the next rebuild" was, until this line, a property of a function
      // only tests called: `applyPlanarMates` had no caller outside `planar-mate.ts` itself and
      // `pcb-mode.ts`, so a placement written behind the mate's back persisted indefinitely — the body
      // sat where it was written, the pads followed the mate, and nothing threw. Closing the two drag
      // doors does not close that, because the paths that write a pose cannot all be enumerated.
      //
      // A DANGLING mate has no pose to derive and `applyPlanarMates` REFUSES the whole document by
      // name. Refusing a commit would make a delete unperformable, so the document is committed as
      // written and the refusal is reported where a refusal belongs — `rebuild.ts` records it against
      // the component in `errors`, and `unheldComponents` names it in the properties panel. Nothing is
      // guessed and nothing is swallowed.
      //
      // A CODE PART'S FEATURES ARE READ-ONLY HERE: an edit that would change one (a field, a suppression, a delete of
      // one of them) is not committed — it is reported (`codeBlocked`) with the file to edit instead, at the moment it
      // is made, rather than standing until a save refuses it (`../model/code-parts.ts` declaredChanges).
      // A parameter written as an expression holds the value its expression gives now, so the file's `value` agrees.
      next0 = evaluatedParameters(next0);
      gestureBegan("edit", () => editTags(get().doc, next0, tag));
      const code = get().codeSource;
      const blocked = declaredChanges(get().doc, next0);
      if (blocked.names.length && !code?.declared) {
        set({ codeBlocked: blocked });
        return;
      }
      // A PARAMETER AND A DOCUMENT FIELD SHARE ONE NAME SPACE, so an edit that gives the document a field named like
      // one of its parameters is refused here — naming the parameter to rename — rather than standing until the save
      // cannot write the graph (`parameterFieldClash`; docs/next.md § 19, wave K).
      const clash = parameterFieldClash(next0);
      if (clash) {
        set({
          codeBlocked: {
            ...blocked,
            reason: `the parameter "${clash.parameter}" is named like the document's ${clash.field}, and a parameter and a document field are one name space; rename the parameter in the file`,
          },
        });
        return;
      }
      // CODE TAKES ONLY WHAT IT CAN SAY: an edit its file cannot (a computed field, an element in a loop, a part through
      // another library) is refused here, with the reason, and the file is left as it is.
      // A number several parts share is offered instead (`choice`): the person may change all of them, and the edit is
      // then made again with that choice.
      // An edit that needs the trace of the file's numbers waits for it, and then is made as it would have been. Of the
      // edits made meanwhile (a drag's ticks) the last one counts, if the document is still the one it was made on.
      const undecided = code?.undecided?.(next0);
      if (undecided) {
        const waited = !!editAwaitingCode;
        editAwaitingCode = { first: editAwaitingCode?.first ?? next0, next: next0, tag, on: get().doc };
        if (!waited)
          void undecided.then(() => {
            const edit = editAwaitingCode;
            editAwaitingCode = null;
            if (!edit) return;
            // A gesture the file refuses is refused for what it first asked, as it is when nothing has to wait.
            const source = get().codeSource;
            const refusedAll = source?.refuse(edit.next) && source.refuse(edit.first);
            if (get().doc === edit.on) get().commitDoc(refusedAll ? edit.first : edit.next, edit.tag);
            else set({ codeBlocked: { names: [], sources: [], reason: source?.staleEdit?.() ?? "" } });
          });
        return;
      }
      // The code's refusal, said where the edit is refused (and offering what the file can take instead).
      const refusedAs = (refused: string) => {
        const choice = code?.choice?.(next0);
        const chosen = (how: "changeAll" | "offset") => () => {
          code!.confirm!(next0, how);
          set({ codeBlocked: null });
          get().commitDoc(next0, tag);
        };
        const offers = choice && code?.confirm
          ? { parts: choice.parts, ...(choice.kind === "changeAll" ? { confirm: chosen("changeAll") } : {}), ...(choice.kind === "offset" || choice.offset ? { offset: chosen("offset") } : {}) }
          : null;
        set({ codeBlocked: { ...blocked, reason: refused, ...(offers ? { choice: offers } : {}) } });
      };
      const next = planarMates(next0).length === 0 ? next0 : heldOrAsWritten(next0);
      const before = { doc: get().doc, past: get().past, future: get().future, lastTag: get().lastTag };
      const take = (drawn?: RebuildResult) =>
        set((s) => {
          const past = [...s.past];
          // Coalesce consecutive edits sharing a tag (e.g. a slider drag) so undo
          // jumps back to before the whole gesture, not each tick.
          if (!(tag && s.lastTag === tag && past.length > 0)) {
            past.push(s.doc);
            if (past.length > 100) past.shift();
          }
          return { doc: next, past, future: [], lastTag: tag ?? null, selectedSketchRegions: null, ...(drawn ? { rebuildResult: drawn } : {}) };
        });
      const written = (asked = false) => {
        code?.write(next);
        // Coalesced: a burst of tagged edits (slider/dimension drag) collapses to one rebuild per frame and
        // keeps the UI painting. Discrete edits just rebuild ~one frame later (imperceptible).
        if (!asked) get().scheduleRebuild();
        // If this edit introduced a new linked part (or a new fileId on one), fetch its geometry — async, and
        // it triggers its own rebuild when it lands. Cheap guard: only when an externalPart fileId is uncached. A host code
        // part run again with new inputs (`setCodeInputs`) may have written its STEP outputs again: those are read again.
        const rewritten = withoutRewrittenOutputs(next, get().partGeomCache, hostOutputs);
        if (rewritten) set({ partGeomCache: rewritten });
        const cache = get().partGeomCache;
        for (const id of Object.keys(next.features)) {
          const f = next.features[id];
          if (f && f.type === "externalPart" && !cache.has(linkedModelCacheKey(f))) {
            void get().loadParts();
            break;
          }
        }
      };
      // A DELETE OR A MOVE OF A BODY NOTHING ELSE READS IS DRAWN FIRST (`../model/provisional.ts`). Asking the code
      // whether it can say the edit writes the whole file's text again: 0.5 s of this thread on the 1970s office, before
      // anything moved (owner, 2026-11-21). So the edit is taken and drawn from the last build in this frame, and the
      // code is asked after it is painted: a refusal then puts the document back as it was, and says why.
      // The exact build is asked in this frame too, before the code is: it reads the document, not the file. Asked after
      // the code's frame and a rebuild's frame, it left the page 63 to 104 ms after the Enter on the 40-feature bracket,
      // against 14 to 18 ms for an edit with no preview (docs/research/3d-performance.md § the exact request first). A
      // refused edit's build is not the document's any more (its answer is dropped), and the document put back is built.
      const drawn = typeof requestAnimationFrame === "function" ? provisionalFor(next) : null;
      if (code && drawn) {
        take(drawn);
        void get().rebuildNow();
        afterPaint(() => {
          const refused = code.refuse(next0);
          if (refused) {
            if (get().doc === next) {
              set({ doc: before.doc, past: before.past, future: before.future, lastTag: before.lastTag });
              drawProvisional(before.doc);
              void get().rebuildNow();
            }
            refusedAs(refused);
            return;
          }
          written(true);
        });
        return;
      }
      const refused = code?.refuse(next0);
      if (refused) {
        refusedAs(refused);
        return;
      }
      take(drawn ?? undefined);
      written();
    },

    undo: () => {
      set((s) => {
        if (s.past.length === 0) return s;
        const prev = s.past[s.past.length - 1];
        return {
          doc: prev,
          past: s.past.slice(0, -1),
          future: [s.doc, ...s.future],
          lastTag: null,
          selectedSketchRegions: null,
        };
      });
      drawProvisional(get().doc);
      // Undo and redo are the file's too.
      get().codeSource?.write(get().doc);
      get().rebuildNow();
    },

    redo: () => {
      set((s) => {
        if (s.future.length === 0) return s;
        const next = s.future[0];
        return {
          doc: next,
          past: [...s.past, s.doc],
          future: s.future.slice(1),
          lastTag: null,
          selectedSketchRegions: null,
        };
      });
      drawProvisional(get().doc);
      get().codeSource?.write(get().doc);
      get().rebuildNow();
    },

    setDisplay: (patch) =>
      set((s) => ({
        display: {
          ...s.display,
          ...patch,
          section: { ...s.display.section, ...(patch.section ?? {}) },
          field: { ...s.display.field, ...(patch.field ?? {}) },
        },
      })),

    sectionFromSelectedFace: () => {
      const r = get().rebuildResult;
      const sel = get().selFaces[0];
      if (!r || !sel) return;
      const body = r.bodies.find((b) => b.id === sel.bodyId);
      if (!body) return;
      const f = r.occ.getFaces(body.shape)[sel.faceIndex];
      if (f == null) return;
      const origin = r.occ.faceCenter(f);
      const normal = r.occ.faceNormal(f);
      get().setDisplay({ section: { enabled: true, from: { origin, normal }, position: 0 } });
    },

    fieldSourceFromSelectedFace: () => {
      const r = get().rebuildResult;
      const sel = get().selFaces[0];
      if (!r || !sel) return;
      const body = r.bodies.find((b) => b.id === sel.bodyId);
      if (!body) return;
      const f = r.occ.getFaces(body.shape)[sel.faceIndex];
      if (f == null) return;
      const origin = r.occ.faceCenter(f);
      get().setDisplay({ shadeMode: "field", field: { source: origin } });
    },

    setParameterValue: (name, value) => {
      const doc = get().doc;
      const p = doc.parameters?.[name];
      if (!p) return;
      get().commitDoc(
        { ...doc, parameters: { ...doc.parameters, [name]: { ...p, value } } },
        `param:${name}`,
      );
    },

    setBodyMeta: (bodyId, patch) =>
      get().commitDoc(withBodyMeta(get().doc, bodyId, patch), `bodymeta:${bodyId}`),
    setBodyMaterial: (bodyId, material) =>
      get().commitDoc(withBodyMeta(get().doc, bodyId, { material }), `mat:${bodyId}`),
    applyMaterialPreset: (bodyId, preset) =>
      get().commitDoc(
        withBodyMeta(get().doc, bodyId, { material: materialFromPreset(preset) }),
        `mat:${bodyId}`,
      ),
    toggleBodyVisibility: (bodyId) => {
      const cur = get().doc.bodyMeta?.[bodyId]?.visible ?? true;
      get().commitDoc(withBodyMeta(get().doc, bodyId, { visible: !cur }));
    },
    renameBody: (bodyId, name) => get().commitDoc(withBodyMeta(get().doc, bodyId, { name })),
    // The Tree's row follows the picked body (`../model/selection-link.ts`): the feature that made it is selected, unless
    // the selected feature is already that body's.
    selectBody: (bodyId) =>
      set((s) => {
        const keep = !bodyId || (!!s.selectedFeature && bodyOfFeatureRow(s.doc, s.rebuildResult, s.selectedFeature, bodyId));
        return { selectedBody: bodyId, selectedSketchRegions: null, ...(keep ? {} : { selectedFeature: featureOfBody(s.doc, s.rebuildResult, bodyId) }) };
      }),
    duplicateBody: (bodyId, opts) => {
      const id = bodyId ?? get().selectedBody;
      if (!id) return;
      get().addAndRebuild({
        id: newId("feat"),
        name: "Copy Body",
        type: "copyBody",
        bodyId: id,
        translate: opts?.translate ?? [15, 0, 0],
        count: opts?.count ?? 1,
      });
    },
    setGizmoMode: (m) => set({ gizmoMode: m }),
    setSculpt: (patch) =>
      set((s) => ({
        sculptTool: patch.tool ?? s.sculptTool,
        sculptRadius: patch.radius ?? s.sculptRadius,
        sculptStrength: patch.strength ?? s.sculptStrength,
        sculptInvert: patch.invert ?? s.sculptInvert,
      })),
    setPaint: (patch) =>
      set((s) => ({
        paintTool: patch.tool ?? s.paintTool,
        paintColor: patch.color ?? s.paintColor,
        paintWidth: patch.width ?? s.paintWidth,
        paintFill: patch.fill ?? s.paintFill,
        paintText: patch.text ?? s.paintText,
        paintImage: "image" in patch ? (patch.image ?? null) : s.paintImage,
      })),
    setBodyTransform: (bodyId, t) => {
      // A PLANAR-MATED COMPONENT NEVER GETS A SECOND POSE. `rebuild.ts` applies a per-body transform
      // to the BODY as a final step and `componentPads` cannot see it, so writing one here would move
      // the part and leave its pads behind — copper and model disagreeing with nothing reporting it,
      // and unlike a stray placement write it does not snap back. The gizmo's `t.position` is where
      // the PIVOT went, so the world delta is `position − pivot` and the rotation is a delta about it;
      // `planarDragBy` projects both onto the plane. See `model/planar-mate.ts`.
      if (planarMateOf(get().doc, bodyId)) {
        get().dragComponentInPlaneBy(bodyId, bodyTransformDelta(t));
        return;
      }
      // A body of a placed file is moved by its placement's `moves`, in its file's frame (`model/placed-move.ts`).
      const placed = placedBody(get().doc, bodyId);
      if (placed) {
        get().commitDoc(withPlacedMove(get().doc, placed, t), `xform:${bodyId}`);
        return;
      }
      get().commitDoc(withBodyMeta(get().doc, bodyId, { transform: t }), `xform:${bodyId}`);
    },
    setPlacedMove: (bodyId, move) => {
      const placed = placedBody(get().doc, bodyId);
      if (placed) get().commitDoc(withPlacedMoveSet(get().doc, placed, move), `xform:${bodyId}`);
    },

    setDecals: (updater) => {
      const doc = get().doc;
      const next = updater(doc.decals ?? []);
      get().commitDoc({ ...doc, decals: next }, "decals");
    },

    addAnnotation: (ann) => {
      // Annotations are presentation metadata (don't change geometry) → update the doc in place with history,
      // no rebuild. They round-trip on the doc and undo like any edit.
      get().commitDoc(addAnnotationDoc(get().doc, ann), undefined);
    },
    updateAnnotation: (id, patch) => {
      get().commitDoc(updateAnnotationDoc(get().doc, id, patch), `annot:${id}`);
    },
    removeAnnotation: (id) => {
      get().commitDoc(removeAnnotationDoc(get().doc, id), undefined);
    },

    setAnimationDoc: (updater, tag) => {
      const doc = get().doc;
      const anim = updater(doc.animation ?? newAnimation());
      get().commitDoc({ ...doc, animation: anim }, tag);
    },

    previewAnimAt: (t) => {
      const { doc, rebuildResult, rebuilding } = get();
      const sampled = sampleDocumentAt(doc, t);
      try {
        for (const track of sampled.animation?.tracks ?? []) {
          if (
            track.target.kind !== "body" ||
            !track.channels.some((channel) => channel.keys.length)
          )
            continue;
          const id = track.target.bodyId;
          bodyPlacementMatrix(rebuildResult?.doc.bodyMeta?.[id]?.transform);
          bodyPlacementMatrix(sampled.bodyMeta?.[id]?.transform);
        }
      } catch (error) {
        get().refuseAnimPreview(error, t);
        return false;
      }
      // A clean sample answers the last refusal: the timeline is previewing again.
      set({ animPreview: t, rebuildSampledDoc: sampled, animPreviewRefusal: null });
      if (
        hasAnimatedParameters(doc) &&
        !rebuilding &&
        (!rebuildResult || animatedParametersDiffer(sampled, rebuildResult.doc))
      )
        void get().rebuildNow(true);
      return true;
    },

    refuseAnimPreview: (error, time) => {
      // A refusal of ONE preview, not a broken kernel: kernelStatus/kernelError stay exactly as they were,
      // so the editor stays up and every tool keeps working. (This set `kernelStatus: "error"` once, which
      // put the full-screen kernel card over the editor for a bad keyframe.)
      cancelScheduledRebuild();
      rebuildController?.abort();
      const { doc, rebuildResult, animPreview } = get();
      set({
        animPlaying: false,
        animPreview: null,
        rebuildSampledDoc: null,
        rebuilding: false,
        animPreviewRefusal: {
          message: error instanceof Error ? error.message : String(error),
          time: time ?? animPreview ?? 0,
        },
      });
      // Nothing half-applied: a parameter sample that had already replaced the geometry is answered by
      // the authored document again, exactly as leaving the timeline does. (A transform-only sample never
      // changed geometry; dropping `rebuildSampledDoc` above already restored its placement.)
      if (rebuildResult && animatedParametersDiffer(doc, rebuildResult.doc))
        void get().rebuildNow();
    },

    clearAnimPreview: () => {
      // Closing the timeline answers its refusal too — there is no preview left to have been refused.
      if (get().animPreviewRefusal) set({ animPreviewRefusal: null });
      if (get().animPreview == null) return;
      const { doc, rebuildResult } = get();
      set({ animPreview: null, rebuildSampledDoc: null });
      // A transform-only preview never changed evaluated geometry. Parameter previews must restore
      // authored geometry and cancel any pending sampled response before leaving the timeline.
      if (
        hasAnimatedParameters(doc) ||
        (rebuildResult && animatedParametersDiffer(doc, rebuildResult.doc))
      )
        void get().rebuildNow();
    },

    // ── Skeletal animation — armatures + skinning ──────────────────────────────────────────────
    setPoseMode: (on) => set({ poseMode: on }),
    selectBone: (sel) =>
      set({ selectedBone: sel, selectedArmature: sel?.armatureId ?? get().selectedArmature }),
    selectArmature: (id) => set({ selectedArmature: id }),
    setBonePose: (boneId, pose) =>
      set((s) => {
        const next = { ...s.bonePose };
        // A person's bone turns only as its joint does (personRig.ts clampPersonPose).
        const rig = s.personRigs.find((r) => boneId in r.turns);
        if (pose === null) delete next[boneId];
        else next[boneId] = rig ? clampPersonPose(rig, boneId, pose) : pose;
        return { bonePose: next };
      }),
    setPersonRigs: (rigs) =>
      set((s) => {
        const ids = new Set(rigs.map((r) => r.id));
        const gone = s.personRigs.some((r) => !ids.has(r.id));
        return {
          personRigs: rigs,
          ...(gone && s.selectedArmature && !ids.has(s.selectedArmature) && s.personRigs.some((r) => r.id === s.selectedArmature)
            ? { selectedArmature: null, selectedBone: null }
            : {}),
        };
      }),
    selectPerson: (id) => {
      const rig = id ? get().personRigs.find((r) => r.id === id) : undefined;
      if (!rig) {
        const s = get();
        if (s.personRigs.some((r) => r.id === s.selectedArmature)) set({ selectedArmature: null, selectedBone: null });
        return;
      }
      const root = rig.armature.bones.find((b) => b.parent == null) ?? rig.armature.bones[0];
      set({ selectedArmature: rig.id, selectedBone: root ? { armatureId: rig.id, boneId: root.id } : null, selectedFeature: null, selectedBody: null, rightTab: "studio" });
    },
    armatureOf: (id) => findArmature(get().doc, id) ?? get().personRigs.find((r) => r.id === id)?.armature,
    clearBonePose: () => set({ bonePose: {} }),
    setRagdoll: (on) => set({ ragdollActive: on }),

    addArmature: (name) => {
      const arm = newArmature(name);
      const doc = get().doc;
      get().commitDoc({ ...doc, armatures: [...(doc.armatures ?? []), arm] });
      set({ selectedArmature: arm.id });
      return arm.id;
    },
    autoRigMesh: (featureId) => {
      const doc = get().doc;
      const feat = doc.features[featureId];
      // `makeHuman` belongs here because it rebuilds INTO a mesh body (`rebuild.ts`'s makeHuman case) —
      // same rendered arrays, same skin path, and for a refined one the cage the weights index travels on
      // `MeshBodyData.refinement`.
      if (
        !feat ||
        (feat.type !== "meshBody" && feat.type !== "subdivBody" && feat.type !== "makeHuman")
      )
        return null;
      // A HUMAN BODY GETS hm08's OWN SKELETON, not a bounding-box chain, and that is a correctness
      // requirement rather than fidelity polish. Three bones down the longest axis have no `spine.3` and no
      // clavicle, so the thorax detail channel — which binds its rib cage to the house spine by name
      // (`makeHumanThoraxSpineFromBones`) — has nothing to ride, and a rib cage that cannot follow a pose
      // renders as relief sliding under the skin. The weights come from MakeHuman's own published file
      // rather than `computeAutoWeights`, and they are cage-indexed, which is exactly what
      // `MeshBodyRefinement.cageRest` carries. `makeHumanRig` / `makeHumanSkinWeights` were built and
      // tested before anything called them; this is the UI action they were waiting for.
      if (feat.type === "makeHuman") {
        const built = buildMakeHumanFeature(feat);
        const rig = makeHumanRig(built);
        const skin: SkinBinding = {
          id: newId("skin"),
          armatureId: rig.armature.id,
          targetFeature: featureId,
          weights: makeHumanSkinWeights(built, rig),
        };
        const skins = [...(doc.skins ?? []).filter((s) => s.targetFeature !== featureId), skin];
        get().commitDoc({ ...doc, armatures: [...(doc.armatures ?? []), rig.armature], skins });
        set({
          selectedArmature: rig.armature.id,
          // The ROOT, found rather than indexed: hm08's bone order follows the `.mhskel` declaration, which
          // lists `breast.L` first and `root` at 95, so `bones[0]` would open the pose UI on a breast.
          selectedBone: {
            armatureId: rig.armature.id,
            boneId: (rig.armature.bones.find((b) => b.parent == null) ?? rig.armature.bones[0]!).id,
          },
        });
        return rig.armature.id;
      }
      // Bounds from the rebuilt mesh geometry (the actual rendered vertices).
      const md = get().rebuildResult?.meshBodies.find((m) => m.featureId === featureId);
      const bounds = boundsOfPositions(md?.positions ?? null);
      if (!bounds) return null;
      // Build the armature + a 3-bone chain along the longest axis in ONE commit (no per-bone undo churn).
      let arm = newArmature(feat.name ? `${feat.name} rig` : "Armature");
      for (const seg of boneChainFromBounds(bounds.min, bounds.max, 3)) {
        arm = addBoneToArm(arm, { head: seg.head, tail: seg.tail }).arm;
      }
      const skin: SkinBinding = {
        id: newId("skin"),
        armatureId: arm.id,
        targetFeature: featureId,
      };
      const skins = [...(doc.skins ?? []).filter((s) => s.targetFeature !== featureId), skin];
      get().commitDoc({ ...doc, armatures: [...(doc.armatures ?? []), arm], skins });
      set({
        selectedArmature: arm.id,
        selectedBone: { armatureId: arm.id, boneId: arm.bones[0]!.id },
      });
      return arm.id;
    },
    removeArmature: (id) => {
      const doc = get().doc;
      get().commitDoc({
        ...doc,
        armatures: (doc.armatures ?? []).filter((a) => a.id !== id),
        skins: (doc.skins ?? []).filter((sk) => sk.armatureId !== id),
      });
      set((s) => ({ selectedArmature: s.selectedArmature === id ? null : s.selectedArmature }));
    },
    addBone: (armatureId, patch) => {
      const doc = get().doc;
      const arm = findArmature(doc, armatureId);
      if (!arm) return null;
      const { arm: nextArm, boneId } = addBoneToArm(arm, patch);
      get().commitDoc(mapArmature(doc, armatureId, () => nextArm));
      set({ selectedBone: { armatureId, boneId } });
      return boneId;
    },
    updateBone: (armatureId, boneId, patch) => {
      const doc = get().doc;
      get().commitDoc(
        mapArmature(doc, armatureId, (a) => updateBoneInArm(a, boneId, patch)),
        `bone:${boneId}`,
      );
    },
    reparentBone: (armatureId, boneId, parent) => {
      const doc = get().doc;
      get().commitDoc(mapArmature(doc, armatureId, (a) => reparentBoneInArm(a, boneId, parent)));
    },
    removeBone: (armatureId, boneId) => {
      const doc = get().doc;
      get().commitDoc(mapArmature(doc, armatureId, (a) => removeBoneFromArm(a, boneId)));
      set((s) => ({ selectedBone: s.selectedBone?.boneId === boneId ? null : s.selectedBone }));
    },
    bindSkin: (targetFeature, armatureId) => {
      const doc = get().doc;
      const binding: SkinBinding = {
        id: newId("skin"),
        armatureId,
        targetFeature,
      };
      const skins = [
        ...(doc.skins ?? []).filter((s) => s.targetFeature !== targetFeature),
        binding,
      ];
      // Skins don't change kernel geometry, but the viewport (re)builds its skin targets in setResult, so we
      // rebuild to (re)bind + auto-compute envelope weights against the fresh mesh.
      get().commitDoc({ ...doc, skins });
    },
    unbindSkin: (targetFeature) => {
      const doc = get().doc;
      get().commitDoc({
        ...doc,
        skins: (doc.skins ?? []).filter((s) => s.targetFeature !== targetFeature),
      });
    },
    keyBonePoses: (armatureId, t) => {
      const doc = get().doc;
      const arm = get().armatureOf(armatureId);
      if (!arm) return;
      // Effective pose per bone = manual edit if present, else the value sampled from existing tracks.
      const sampled = sampleArmaturePose(doc.animation, armatureId, t);
      const manual = get().bonePose;
      get().setAnimationDoc((a0) => {
        let a = a0;
        for (const bone of arm.bones) {
          const p: BonePose | undefined = manual[bone.id] ?? sampled[bone.id];
          // Only key bones that actually have a pose (manual edit or an existing track) — don't spam tracks.
          if (!p && !manual[bone.id]) continue;
          const rot = p?.rot ?? [0, 0, 0];
          const pos = p?.pos ?? [0, 0, 0];
          const target = { kind: "bone" as const, armatureId, boneId: bone.id };
          const { anim: a1, trackId } = ensureTrack(a, target, bone.name);
          a = a1;
          a = addKey(a, trackId, "rx", t, rot[0]);
          a = addKey(a, trackId, "ry", t, rot[1]);
          a = addKey(a, trackId, "rz", t, rot[2]);
          a = addKey(a, trackId, "px", t, pos[0]);
          a = addKey(a, trackId, "py", t, pos[1]);
          a = addKey(a, trackId, "pz", t, pos[2]);
        }
        return a;
      }, `keybone:${armatureId}`);
      // Release the manual pose override for THIS armature's bones: the pose now lives in the timeline, so the
      // sampled track must drive playback (otherwise the manual edit would forever override the scrub — the
      // keyframes would be written but never seen). Other armatures' manual edits are preserved.
      const boneIds = new Set(arm.bones.map((b) => b.id));
      set((s) => {
        const next = { ...s.bonePose };
        let changed = false;
        for (const id of Object.keys(next))
          if (boneIds.has(id)) {
            delete next[id];
            changed = true;
          }
        return changed ? { bonePose: next } : {};
      });
    },

    saveView: (p) => get().commitDoc(saveViewDocument(get().doc, p)),
    deleteView: (index) => {
      const views = (get().doc.views ?? []).filter((_, i) => i !== index);
      const { views: _gone, ...rest } = get().doc;
      get().commitDoc(views.length ? { ...rest, views } : (rest as ThreeDDocument));
    },

    filletAllEdges: (p) => {
      const r = get().rebuildResult;
      const refs = r ? allEdgeRefs(r) : [];
      if (refs.length) get().addAndRebuild(filletEdgesFeature(refs, p));
    },
    chamferAllEdges: (p) => {
      const r = get().rebuildResult;
      const refs = r ? allEdgeRefs(r) : [];
      if (refs.length) get().addAndRebuild(chamferEdgesFeature(refs, p));
    },
    embossText: async (p) => {
      const { loadFont, textToContours, centerContours, textSketch } = await import("../model/sketch/text");
      const contours = centerContours(textToContours(await loadFont(), p.text, p.size));
      if (contours.length === 0) throw new Error(`"${p.text}" has no outlines to ${p.mode}`);
      set({ selFaces: [], selEdges: [] });
      get().commitDoc(embossDocument(get().doc, p, textSketch(contours)));
    },

    setDoc: (updater) => {
      get().commitDoc(updater(get().doc));
    },

    addAndRebuild: (feature, edit) => {
      set({ selFaces: [], selEdges: [] });
      const marker = rollbackOf(get().doc);
      const placed = addFeature(get().doc, feature, insertionIndex(get().doc, marker));
      const added = marker ? withRollback(placed, feature.id) : placed;
      get().commitDoc(edit ? edit(added) : added);
    },

    updateFeature: (id, patch) => {
      const existing = get().doc.features[id];
      if (!existing) return;
      const doc = get().doc;
      // A field a parameter binds is that parameter's: the rebuild writes the parameter's value over the field
      // (`boundDocument`), so an edit of the field alone changes nothing. The edit sets the parameter, in the same
      // commit as the field, and every feature the parameter binds follows.
      const parameters = withBoundEdits(doc.parameters, id, patch);
      const next = {
        ...doc,
        ...(parameters ? { parameters } : {}),
        features: { ...doc.features, [id]: { ...existing, ...patch } as Feature },
      };
      get().commitDoc(next, `feat:${id}:${Object.keys(patch).join(",")}`);
    },

    deleteFeature: (id) => {
      set({ selFaces: [], selEdges: [] });
      get().commitDoc(removeFeature(get().doc, id));
    },

    /**
     * Rearrange the LEFT-HAND LIST. This is a view edit, and it is REFUSED — naming the dependency —
     * when the destination would show a feature on the wrong side of a real edge.
     *
     * It used to CLAMP, which was the honest thing to do while `order` was the model: a clamp there
     * silently produced a document that at least rebuilt. Now the document is untouched either way, and
     * the only thing at stake is whether the list describes the graph, so a refusal is available and a
     * clamp would just be a quieter lie. The refusal message is kept for the caller to show.
     */
    reorderFeature: (id, toIndex) => {
      try {
        get().commitDoc(moveFeature(get().doc, id, toIndex));
        set({ featureOrderRefusal: null });
      } catch (err) {
        if (!(err instanceof FeatureOrderError)) throw err;
        set({ featureOrderRefusal: err.message });
      }
    },

    /** The latest index this feature may occupy given what depends on IT. */
    latestFeatureIndex: (id) => presentationBounds(get().doc, id).max,

    toggleSuppress: (id) => {
      const f = get().doc.features[id];
      if (!f) return;
      get().updateFeature(id, { suppressed: !f.suppressed } as Partial<Feature>);
    },

    newDoc: () => {
      set({
        doc: freshDoc(),
        past: [],
        future: [],
        lastTag: null,
        selFaces: [],
        selEdges: [],
        activeSketch: null,
        mode: "model",
        selectedFeature: null,
        selectedSketchRegions: null,
        selectedBody: null,
        sketchSelection: [],
        sketchTool: "select",
      });
      get().rebuildNow();
    },

    selectFace: (sel, additive) => {
      set({ selectedSketchRegions: null, selectedFeature: null });
      set((s) => {
        const exists = s.selFaces.some(
          (f) => f.bodyId === sel.bodyId && f.faceIndex === sel.faceIndex,
        );
        if (additive) {
          return {
            selFaces: exists
              ? s.selFaces.filter(
                  (f) => !(f.bodyId === sel.bodyId && f.faceIndex === sel.faceIndex),
                )
              : [...s.selFaces, sel],
          };
        }
        return { selFaces: exists && s.selFaces.length === 1 ? [] : [sel], selEdges: [] };
      });
      // Remember the picked face so "extrude up to face" can target it later.
      const ref = get().faceRef(sel);
      if (ref) set({ lastFaceRef: ref });
      // If the Sketch tool is waiting for a plane, a picked face IS a valid sketch plane → enter sketch.
      if (get().pickingSketchPlane && ref) get().startSketch({ type: "face", ref });
    },

    selectEdge: (sel, additive) =>
      set((s) => {
        const exists = s.selEdges.some(
          (e) => e.bodyId === sel.bodyId && e.edgeIndex === sel.edgeIndex,
        );
        if (additive) {
          return {
            selectedSketchRegions: null,
            selectedFeature: null,
            selEdges: exists
              ? s.selEdges.filter(
                  (e) => !(e.bodyId === sel.bodyId && e.edgeIndex === sel.edgeIndex),
                )
              : [...s.selEdges, sel],
          };
        }
        return {
          selectedSketchRegions: null,
          selectedFeature: null,
          selEdges: exists && s.selEdges.length === 1 ? [] : [sel],
          selFaces: [],
        };
      }),

    selectFeature: (id) => set({ selectedFeature: id, selectedSketchRegions: null }),

    selectSketchRegion: (sketchId, region, additive) => {
      const info = get().rebuildResult?.sketches.get(sketchId);
      if (!info?.regions[region]) return;
      const current = get().selectedSketchRegions;
      const regions =
        additive && current?.sketchId === sketchId
          ? current.regions.includes(region)
            ? current.regions.filter((r) => r !== region)
            : [...current.regions, region]
          : [region];
      set({
        selectedSketchRegions: regions.length ? { sketchId, regions } : null,
        selectedFeature: regions.length ? sketchId : null,
        selectedBody: null,
        selFaces: [],
        selEdges: [],
      });
    },

    clearSelection: () =>
      set({
        selFaces: [],
        selEdges: [],
        selectedFeature: null,
        selectedBody: null,
        selectedSketchRegions: null,
      }),

    faceRef: (sel) => {
      const r = get().rebuildResult;
      if (!r) return null;
      const body = r.bodies.find((b) => b.id === sel.bodyId);
      if (!body) return null;
      const faces = r.occ.getFaces(body.shape);
      const f = faces[sel.faceIndex];
      if (f == null) return null;
      return captureFaceRef(r.occ, f);
    },

    edgeRef: (sel) => {
      const r = get().rebuildResult;
      if (!r) return null;
      const body = r.bodies.find((b) => b.id === sel.bodyId);
      if (!body) return null;
      const edges = r.occ.getEdges(body.shape);
      const e = edges[sel.edgeIndex];
      if (e == null) return null;
      return captureEdgeRef(r.occ, e);
    },

    startSketch: (plane) => {
      const id = newId("feat");
      const n = sketchName(get().doc);
      set({
        activeSketch: id,
        sketchEntry: { id, before: null },
        mode: "sketch",
        pickingSketchPlane: false,
        sketchTool: "select",
        sketchSelection: [],
        selFaces: [],
        selEdges: [],
        // The body of a face picked to sketch on stays selected otherwise: after the sketch its move gizmo sits on the
        // middle of that face, over the sketch, and takes the clicks meant for its regions.
        selectedBody: null,
        selectedSketchRegions: null,
      });
      get().commitDoc(
        addFeature(get().doc, { id, name: n, type: "sketch", plane, sketch: emptySketch() }),
      );
    },

    startSketchOnSelectedFace: () => {
      const sel = get().selFaces[0];
      if (!sel) return;
      const ref = get().faceRef(sel);
      if (!ref) return;
      get().startSketch({ type: "face", ref });
    },

    setPickingSketchPlane: (b) => set({ pickingSketchPlane: b }),

    editSketch: (id) => {
      const f = get().doc.features[id];
      if (!f || f.type !== "sketch") return;
      set({
        activeSketch: id,
        sketchEntry: { id, before: f },
        mode: "sketch",
        pickingSketchPlane: false,
        sketchTool: "select",
        sketchSelection: [],
        selFaces: [],
        selEdges: [],
        // The body of a face picked to sketch on stays selected otherwise: after the sketch its move gizmo sits on the
        // middle of that face, over the sketch, and takes the clicks meant for its regions.
        selectedBody: null,
        selectedSketchRegions: null,
      });
    },

    sketchEntry: null,
    cancelSketch: () => {
      const entry = get().sketchEntry;
      get().exitSketch();
      if (!entry) return;
      const doc = get().doc;
      if (!entry.before) {
        if (doc.features[entry.id]) get().deleteFeature(entry.id);
      } else if (doc.features[entry.id] !== entry.before) {
        get().commitDoc({ ...doc, features: { ...doc.features, [entry.id]: entry.before } });
      }
    },
    exitSketch: () =>
      set({
        sketchEntry: null,
        mode: "model",
        activeSketch: null,
        pickingSketchPlane: false,
        sketchSelection: [],
        sketchTool: "select",
        pinDraft: null,
        includeEdgesPicking: false,
        intersectFacesPicking: false,
        sketchConflict: null,
        sketchNote: null,
      }),

    updateActiveSketch: (mutator) => {
      const id = get().activeSketch;
      if (!id) return;
      const f = get().doc.features[id];
      if (!f || f.type !== "sketch") return;
      const sketch: Sketch = structuredClone(f.sketch);
      const had = get().sketchConstructionMode ? new Set(sketch.segmentOrder) : null;
      mutator(sketch);
      // Construction mode: what a tool draws now is reference geometry, outside every profile.
      if (had) for (const sid of sketch.segmentOrder) if (!had.has(sid) && sketch.segments[sid]) sketch.segments[sid]!.construction = true;
      const next = { ...get().doc, features: { ...get().doc.features, [id]: { ...f, sketch } } };
      if (get().sketchConflict) set({ sketchConflict: null });
      get().commitDoc(next);
    },

    setSketchTool: (t) => set({ sketchTool: t, sketchSelection: [], pinDraft: null, sketchConflict: null, includeEdgesPicking: false, intersectFacesPicking: false }),

    setSketchPolygonSides: (n) => set({ sketchPolygonSides: Math.max(3, Math.round(n)) }),
    sketchToolModes: {},
    sketchConstructionMode: false,
    setSketchConstructionMode: (on) => set({ sketchConstructionMode: on }),
    setSketchToolMode: (tool, mode) => set((s) => (s.sketchToolModes[tool] === mode ? s : { sketchToolModes: { ...s.sketchToolModes, [tool]: mode } })),
    sketchToolValues: {},
    sketchToolStrings: {},
    setSketchToolString: (key, value) => set((s) => (s.sketchToolStrings[key] === value ? s : { sketchToolStrings: { ...s.sketchToolStrings, [key]: value } })),
    setSketchToolValue: (key, value) => set((s) => (s.sketchToolValues[key] === value || !Number.isFinite(value) ? s : { sketchToolValues: { ...s.sketchToolValues, [key]: value } })),
    setSketchCorner: (patch) => set((s) => ({ sketchCornerRadius: patch.radius ?? s.sketchCornerRadius, sketchCutDistance: patch.cut ?? s.sketchCutDistance, sketchCutDistance2: patch.cut2 ?? s.sketchCutDistance2 })),

    setSnap: (patch) => set((s) => ({ snap: { ...s.snap, ...patch } })),

    setAutoConstrain: (b) => set({ autoConstrain: b }),


    setLeftTab: (t) => set({ leftTab: t }),
    setRightTab: (t) => set({ rightTab: t }),
    openExportModal: (mode, scope) => set({ exportModal: { mode, scope } }),
    openSketchExportModal: (sketchId) => set({ exportModal: { mode: "sketch", sketchId } }),
    closeExportModal: () => set({ exportModal: null }),
    requestNewSheet: () => set({ rightTab: "drawing", newSheetRequested: true }),
    clearNewSheetRequest: () => set({ newSheetRequested: false }),
    setSketchView2D: (open) => set({ sketchView2D: open }),

    sketchOffset: ({ distance, entities }) => {
      if (entities.length === 0) return;
      get().updateActiveSketch((s) => offsetEntities(s, entities, distance));
      set({ sketchSelection: [] });
    },
    sketchMirror: (axis) => {
      const sel = get().sketchSelection;
      if (sel.length === 0) return;
      get().updateActiveSketch((s) => mirrorEntities(s, sel, axis));
    },
    sketchMirrorLine: () => {
      const sel = get().sketchSelection;
      if (sel.length === 0) return;
      const id = get().activeSketch;
      if (!id) return;
      const feat = get().doc.features[id];
      if (!feat || feat.type !== "sketch") return;
      // Use the LAST selected line as the mirror axis; mirror the other entities.
      const sketch = feat.sketch;
      let lineId: string | null = null;
      for (const eid of sel) {
        const seg = sketch.segments[eid];
        if (seg && seg.type === "line") lineId = eid;
      }
      if (!lineId) return;
      const otherIds = sel.filter((eid) => eid !== lineId);
      if (otherIds.length === 0) return;
      get().updateActiveSketch((s) => mirrorAboutLine(s, otherIds, lineId!, true));
    },
    sketchToggleConstruction: () => {
      const sel = get().sketchSelection;
      if (sel.length === 0) return;
      get().updateActiveSketch((s) => toggleConstruction(s, sel));
    },
    sketchAutoConstrain: () => {
      const sel = get().sketchSelection;
      get().updateActiveSketch((s) => void autoConstrainSketch(s, sel.length ? new Set(sel) : undefined));
    },
    sketchToggleFixed: () => {
      const sel = get().sketchSelection;
      if (sel.length === 0) return;
      get().updateActiveSketch((s) => toggleFixed(s, sel));
    },
    sketchMove: ({ across, up, copy, entities }) => {
      if (entities.length === 0) return;
      get().updateActiveSketch((s) => moveEntities(s, entities, across, up, copy ?? false));
    },
    sketchPattern: ({ across, up, columns, rows, entities }) => {
      if (entities.length === 0) return;
      get().updateActiveSketch((s) => patternEntities(s, entities, across, up, columns, rows));
    },
    sketchText: async ({ text, size, font, x, y, angle }) => {
      if (!get().activeSketch) return;
      const { textToContours, putText } = await import("../model/sketch/text");
      const { loadSketchFont, DEFAULT_SKETCH_FONT } = await import("../model/sketch/fonts");
      const face = font ?? DEFAULT_SKETCH_FONT;
      // A font file is read from the document's folder, through the host.
      const contours = textToContours(await loadSketchFont(face, getThreeDPartHost()?.readRef), text, 1);
      if (contours.length === 0) throw new Error(`"${text}" has no outlines`);
      get().updateActiveSketch((s) => void putText(s, { text, font: face, size, at: [x ?? 0, y ?? 0], angle: angle ?? 0 }, contours));
    },
    sketchScale: ({ entities, factor, centerX, centerY, copy }) => {
      if (entities.length === 0) return;
      get().updateActiveSketch((s) => void scaleEntities(s, entities, factor, [centerX, centerY], copy ?? false));
    },
    sketchEquation: (p) => {
      if (!get().activeSketch) return;
      // Sampled first, so a bad expression throws before the sketch is touched.
      equationCurvePoints(p);
      get().updateActiveSketch((s) => void putEquationCurve(s, p));
    },
    sketchInsertDrawing: ({ format, text, x, y }) => {
      if (!get().activeSketch) return { added: 0, note: null };
      let out: { added: number; note: string | null } = { added: 0, note: null };
      get().updateActiveSketch((s) => void (out = insertDrawingIntoSketch(s, text, format, x !== undefined && y !== undefined ? [x, y] : undefined)));
      set({ sketchNote: out.note });
      return out;
    },
    sketchNote: null,
    sketchCircularPattern: ({ centerX, centerY, count, sweep, entities }) => {
      if (entities.length === 0) return;
      get().updateActiveSketch((s) => circularPatternEntities(s, entities, [centerX, centerY], count, sweep));
    },
    /**
     * Project a body's edges into the active sketch AS LIVE PROJECTIONS.
     *
     * This used to copy the edges in as 2D geometry with `fixed: true` points and a comment claiming
     * they were "driven by the source body" — which nothing did. A projected circle sat frozen wherever
     * the hole was when the button was pressed, unable to follow the model and unable to be dragged
     * back. What is authored now is a RECORD per edge; the geometry is regenerated from it on every
     * rebuild (ui/model/sketch/projections.ts). See
     * docs/records/decisions/2026-08-18-projected-geometry-must-be-driven-or-not-frozen.md.
     */
    projectGeometryToSketch: (opts) => {
      const r = get().rebuildResult;
      const id = get().activeSketch;
      if (!r || !id) return;
      const doc = get().doc;
      const f = doc.features[id];
      if (!f || f.type !== "sketch") return;
      // A projection is a dependency edge exactly as a pin is, so the same and only rule applies: the
      // body's lineage may not include this sketch or anything downstream of it. "Built before this
      // sketch" is not the test any more — there is no before — and projecting a body MAKES it an
      // ancestor, so anything that is not already downstream is legal.
      const selId = get().selectedBody;
      const targets = (selId ? r.bodies.filter((b) => b.id === selId) : r.bodies).filter((b) =>
        bodyIsPinnable(doc, id, b.featureIds),
      );
      if (targets.length === 0) return;
      const created: SketchProjection[] = [];
      for (const body of targets) {
        const feature = body.featureIds[body.featureIds.length - 1];
        const label = (feature ? doc.features[feature]?.name : undefined) ?? body.id;
        for (const e of r.occ.getEdges(body.shape)) {
          created.push({
            id: newId("proj"),
            ref: captureEdgeRef(r.occ, e, feature),
            feature,
            construction: opts?.construction,
            label,
          });
        }
      }
      if (created.length === 0) return;
      get().updateActiveSketch((s) => {
        s.projections = { ...(s.projections ?? {}) };
        s.projectionOrder = [...(s.projectionOrder ?? [])];
        for (const projection of created) {
          s.projections[projection.id] = projection;
          s.projectionOrder.push(projection.id);
        }
      });
    },

    intersectModelWithSketch: () => {
      const r = get().rebuildResult;
      const id = get().activeSketch;
      if (!r || !id) return 0;
      const doc = get().doc;
      const f = doc.features[id];
      if (!f || f.type !== "sketch") return 0;
      // The same legality rule as Project and Pin: a body whose lineage includes this sketch would be a cycle.
      const selId = get().selectedBody;
      const targets = (selId ? r.bodies.filter((b) => b.id === selId) : r.bodies).filter((b) =>
        bodyIsPinnable(doc, id, b.featureIds),
      );
      const created: SketchProjection[] = [];
      for (const body of targets) {
        const feature = body.featureIds[body.featureIds.length - 1];
        if (!feature) continue;
        const label = doc.features[feature]?.name ?? body.id;
        created.push({ id: newId("proj"), feature, section: true, label });
      }
      if (created.length === 0) return 0;
      get().updateActiveSketch((s) => {
        s.projections = { ...(s.projections ?? {}) };
        s.projectionOrder = [...(s.projectionOrder ?? [])];
        for (const projection of created) {
          s.projections[projection.id] = projection;
          s.projectionOrder.push(projection.id);
        }
      });
      return created.length;
    },

    // Include is Project with every curve made reference geometry: live, outside every profile.
    includeGeometryInSketch: () => get().projectGeometryToSketch({ construction: true }),
    includeEdgesPicking: false,
    setIncludeEdgesPicking: (on) => set({ includeEdgesPicking: on, ...(on ? { pinDraft: null, intersectFacesPicking: false } : {}) }),
    intersectFacesPicking: false,
    setIntersectFacesPicking: (on) => set({ intersectFacesPicking: on, ...(on ? { pinDraft: null, includeEdgesPicking: false } : {}) }),
    intersectFaceWithSketch: (ref, feature, label) => {
      const id = get().activeSketch;
      const doc = get().doc;
      const f = id ? doc.features[id] : undefined;
      // A section follows the feature that built the face's body: with none it has nothing to cut again.
      if (!id || f?.type !== "sketch" || !feature) return false;
      const body = get().rebuildResult?.bodies.find((b) => b.featureIds.includes(feature));
      if (body && !bodyIsPinnable(doc, id, body.featureIds)) return false;
      const projection: SketchProjection = { id: newId("proj"), ref, feature, section: true, ...(label ? { label } : {}) };
      get().updateActiveSketch((s) => {
        s.projections = { ...(s.projections ?? {}), [projection.id]: projection };
        s.projectionOrder = [...(s.projectionOrder ?? []), projection.id];
      });
      return true;
    },
    includeEdgeInSketch: (ref, feature, label) => {
      const id = get().activeSketch;
      const doc = get().doc;
      const f = id ? doc.features[id] : undefined;
      if (!id || f?.type !== "sketch") return false;
      // The same rule as Project and a pin: the edge's body may not be built from this sketch or after it.
      const r = get().rebuildResult;
      const body = r?.bodies.find((b) => (feature ? b.featureIds.includes(feature) : false));
      if (body && !bodyIsPinnable(doc, id, body.featureIds)) return false;
      const projection: SketchProjection = { id: newId("proj"), ref, ...(feature ? { feature } : {}), construction: true, ...(label ? { label } : {}) };
      get().updateActiveSketch((s) => {
        s.projections = { ...(s.projections ?? {}), [projection.id]: projection };
        s.projectionOrder = [...(s.projectionOrder ?? []), projection.id];
      });
      return true;
    },

    /** Drop a live projection; its generated geometry disappears on the next rebuild. */
    removeSketchProjection: (projectionId) => {
      get().updateActiveSketch((s) => {
        if (!s.projections?.[projectionId]) return;
        const projections = { ...s.projections };
        delete projections[projectionId];
        s.projections = projections;
        s.projectionOrder = (s.projectionOrder ?? []).filter((p) => p !== projectionId);
      });
    },

    clearSketchProjections: () => {
      get().updateActiveSketch((s) => {
        s.projections = {};
        s.projectionOrder = [];
      });
    },
    // ---- pinning a sketch point to the model ----------------------------------------------------
    //
    // The gesture is: choose the point, choose what to look for, choose which point of it, click. The
    // store holds the whole draft so the viewport needs to know only "am I picking, and for what
    // kind" — it never decides what the pin MEANS.

    beginPinSketchPoint: (pointId) => {
      const id = get().activeSketch;
      if (!id) return;
      const f = get().doc.features[id];
      if (!f || f.type !== "sketch" || !f.sketch.points[pointId]) return;
      set({
        pinDraft: { point: pointId, kind: "vertex", anchor: "vertex" },
        sketchSelection: [pointId],
      });
    },

    setPinDraft: (patch) =>
      set((st) => {
        if (!st.pinDraft) return {};
        const kind = patch.kind ?? st.pinDraft.kind;
        const allowed = anchorsFor(kind);
        // Switching to/from a vertex target changes which anchors even exist, so re-seat the anchor
        // rather than carrying an impossible one into the pick.
        const anchor =
          patch.anchor && allowed.includes(patch.anchor)
            ? patch.anchor
            : allowed.includes(st.pinDraft.anchor)
              ? st.pinDraft.anchor
              : allowed[0]!;
        return { pinDraft: { point: st.pinDraft.point, kind, anchor } };
      }),

    cancelPinDraft: () => set({ pinDraft: null }),

    applyPinTarget: (target, label) => {
      const draft = get().pinDraft;
      const sketchId = get().activeSketch;
      if (!draft || !sketchId) return;
      if (target.kind !== draft.kind) return; // the viewport picked something the draft did not ask for
      // A pin points BACKWARDS along the timeline, and the viewport only offers targets that satisfy
      // that (see `pinCandidateBodies`). This is the invariant restated where the write happens: the
      // store is the only thing that can put a pin in the document, so a caller that reached here by
      // another route must not be able to author a cycle.
      const feature =
        target.kind === "body"
          ? target.feature
          : target.kind === "pad"
            ? target.producer
            : target.ref.feature;
      if (feature && !pinTargetIsLegal(get().doc, sketchId, feature)) {
        set({ pinDraft: null });
        return;
      }
      const anchor = anchorsFor(target.kind).includes(draft.anchor)
        ? draft.anchor
        : anchorsFor(target.kind)[0]!;

      // ── L3, AT THE ONLY PLACE A PIN CAN BE WRITTEN ────────────────────────────────────────────────
      //
      // A `pad` pin on a point some conductor runs through IS half of a binding — the geometric half.
      // Writing it alone is the third state L3 exists to delete: the run sits on the pad, looks
      // connected, and is absent from the netlist. This door used to do exactly that (it gained the
      // `pad` arm and then wrote only `p.pin`), and it was unreachable only because a UI list omitted
      // "pad" — a list, not an invariant, and W7/W8 wire a pad picker into this very door.
      //
      // So a pad target goes through `bindTraceEndpoint`, which writes BOTH halves or refuses with the
      // reason. A pad pin on a point NO conductor runs through is an ordinary construction reference
      // (measure from a pad, place a keepout) and has no electrical half to be missing.
      if (target.kind === "pad") {
        const runs = conductorsThrough(get().doc, sketchId, draft.point);
        if (runs.length > 0) {
          let next = get().doc;
          for (const run of runs) {
            const outcome = bindTraceEndpoint(next, {
              trace: run.id,
              point: draft.point,
              hit: { kind: "pad", pad: target.pad },
            });
            if (outcome.kind === "refused") {
              set({
                pinDraft: null,
                sketchConstraintRefusal: `${outcome.code}: ${outcome.detail}`,
              });
              return;
            }
            next = outcome.doc;
          }
          get().commitDoc(next);
          set({ pinDraft: null, sketchConstraintRefusal: null });
          return;
        }
      }

      const pin: SketchPin = { target, anchor, label };
      get().updateActiveSketch((sk) => {
        const p = sk.points[draft.point];
        if (!p) return;
        p.pin = pin;
        // A pinned point is placed by the model; a leftover `fixed` would say the same thing twice and
        // survive un-pinning as a mystery lock.
        delete p.fixed;
      });
      set({ pinDraft: null });
    },

    /**
     * REMOVE A PIN — and, when it was a pad pin holding a run, its BINDING with it.
     *
     * The two halves are one fact. Removing the pin alone leaves the run in the netlist with nothing
     * holding it to the pad, which is the third state again from the other side.
     */
    unpinSketchPoint: (pointId) => {
      const sketchId = get().activeSketch;
      const doc = get().doc;
      const sketch = sketchId ? doc.features[sketchId] : undefined;
      const pin = sketch?.type === "sketch" ? sketch.sketch.points[pointId]?.pin : undefined;
      if (sketchId && pin?.target.kind === "pad") {
        let next = doc;
        for (const run of conductorsThrough(doc, sketchId, pointId)) {
          next = unbindTracePoint(next, run.id, pointId);
        }
        if (next !== doc) {
          get().commitDoc(next);
          return;
        }
      }
      get().updateActiveSketch((sk) => {
        const p = sk.points[pointId];
        if (p) delete p.pin;
      });
    },

    setPinOffset: (pointId, offset) => {
      get().updateActiveSketch((sk) => {
        const p = sk.points[pointId];
        if (!p?.pin) return;
        if (offset && (offset[0] !== 0 || offset[1] !== 0)) p.pin.offset = offset;
        else delete p.pin.offset;
      });
    },

    setSketchSelection: (ids) => set({ sketchSelection: ids }),
    setOpenOperation: (id) => set({ openOperation: id }),
    setRodTool: (tool) => set({ rodTool: tool }),
    rodToolPort: (port) => {
      const tool = get().rodTool;
      if (!tool) return;
      if (!tool.from || tool.from === port) return set({ rodTool: { ...tool, from: port } });
      const n = Object.values(get().doc.features).filter((f) => f.type === "rod").length + 1;
      const rod = { id: newId("rod"), name: `Wire ${n}`, type: "rod", material: tool.material, from: { port: tool.from }, to: { port }, slack: 0.2 } as Feature;
      set({ rodTool: { ...tool, from: null } });
      get().commitDoc(addFeature(get().doc, rod), `feat:${rod.id}:add`);
    },

    previewFeature: async (draft) => {
      previewController?.abort();
      const controller = new AbortController();
      previewController = controller;
      const { doc, rebuildResult } = get();
      const host = getThreeDPartHost();
      if (!host?.preview || !rebuildResult) return null;
      // A document that places files is previewed against the files of its last observe, which the page's kernel kept
      // with their builds. A draft that places another file has none of them: its preview is after Apply.
      const assembly = placesFiles(doc);
      if (assembly && (observedText?.doc !== doc || draft.type === "externalPart" || draft.type === "rod")) return null;
      const next = addFeature(doc, { ...draft, id: draft.id ?? PREVIEW_FEATURE_ID, name: draft.name ?? PREVIEW_FEATURE_ID } as Feature);
      const of = observedText?.doc === doc ? observedText.digest : undefined;
      let answer: Awaited<ReturnType<NonNullable<typeof host.preview>>>;
      const asked = now();
      try {
        answer = await host.preview(serializeDocument(next), controller.signal, of, assembly);
        measured("preview", asked, answer?.ms);
      } catch (e) {
        if (controller.signal.aborted) return null;
        throw e;
      }
      if (controller.signal.aborted || get().doc !== doc || !answer) return null;
      const failed = answer.errors[draft.id ?? PREVIEW_FEATURE_ID];
      if (failed) {
        set({ featurePreview: null });
        throw new Error(failed);
      }
      const kept = new Set(answer.unchanged);
      const made = new Set(answer.bodies.map((b) => b.id));
      const preview: FeaturePreview = {
        doc,
        bodies: answer.bodies.map((b) => ({ id: b.id, mesh: decodeMesh(b) })),
        hidden: rebuildResult.bodies.map((b) => b.id).filter((id) => made.has(id) || !kept.has(id)),
        ...(answer.ms ? { ms: answer.ms } : {}),
      };
      set({ featurePreview: preview });
      return preview;
    },
    endFeaturePreview: () => {
      previewController?.abort();
      previewController = null;
      if (get().featurePreview) set({ featurePreview: null });
    },

    armPick: (pick) => {
      get().cancelArmedPick();
      set({ armedPick: pick });
      return () => {
        if (get().armedPick === pick) get().cancelArmedPick();
      };
    },
    takeArmedPick: (hit) => {
      const pick = get().armedPick;
      if (!pick || !pick.take(hit)) return;
      if (get().armedPick === pick) set({ armedPick: null });
      pick.end();
    },
    takeArmedVertex: (hit) => {
      const pick = get().armedPick;
      if (!pick?.takeVertex || !pick.takeVertex(hit)) return;
      if (get().armedPick === pick) set({ armedPick: null });
      pick.end();
    },
    cancelArmedPick: () => {
      const pick = get().armedPick;
      if (!pick) return;
      set({ armedPick: null });
      pick.end();
    },

    toggleSketchSelection: (id, additive) =>
      set((s) => {
        if (!additive)
          return {
            sketchSelection:
              s.sketchSelection.includes(id) && s.sketchSelection.length === 1 ? [] : [id],
          };
        return {
          sketchSelection: s.sketchSelection.includes(id)
            ? s.sketchSelection.filter((x) => x !== id)
            : [...s.sketchSelection, id],
        };
      }),

    clearSketchSelection: () => set({ sketchSelection: [] }),

    /**
     * ADD A CONSTRAINT, OR REFUSE NAMING THE CYCLE — the production door for clause 6.
     *
     * `insertConstraint` throws {@link SolveChainCycleError} when the constraint names nothing the 2D
     * solve may move; that is caught here and kept for the panel to show, exactly as
     * `featureOrderRefusal` keeps a refused presentation move. Before this, selecting two pad-pinned
     * points and clicking `distance` inserted the constraint, the sketch still reported `ok`, and the
     * constraint was decoration — the check existed in `model/solve-chain.ts` and was on no path a user
     * could reach.
     */
    insertSketchConstraint: (kind, entities, value, reference) => {
      const sketchId = get().activeSketch;
      if (!sketchId) return false;
      try {
        // The MODEL door, which refuses with feature NAMES rather than producer ids — the one thing it
        // can do that the sketch-level `insertConstraint` cannot, because it has the document.
        get().commitDoc(
          addSketchConstraintToDoc(get().doc, sketchId, { id: newId("c"), kind, entities, value, ...(reference ? { reference: true } : {}) }),
        );
        set({ sketchConstraintRefusal: null });
        return true;
      } catch (err) {
        if (!(err instanceof SolveChainCycleError)) throw err;
        set({ sketchConstraintRefusal: err.message });
        return false;
      }
    },

    addSketchConstraint: (kind) => {
      const id = get().activeSketch;
      if (!id) return;
      const feat = get().doc.features[id];
      if (!feat || feat.type !== "sketch") return;
      const sel = get().sketchSelection;
      const entities = constraintOperands(kind, classifySelection(feat.sketch, sel));
      if (entities && get().constrainSketch(kind, entities)) set({ sketchSelection: [] });
    },

    constrainSketch: (kind, picked) => {
      const id = get().activeSketch;
      const feat = id ? get().doc.features[id] : undefined;
      if (!id || feat?.type !== "sketch") return false;
      // A horizontal or vertical distance is written with the point further along its axis first, so its value is the positive
      // size a person reads and types, and a parameter that drives it never flips the geometry.
      const signedDistance = kind === "horizontalDistance" || kind === "verticalDistance";
      const entities = signedDistance && (measureConstraint(feat.sketch, kind, picked) ?? 0) < 0 ? [picked[1]!, picked[0]!, ...picked.slice(2)] : picked;
      // A dimension holds the geometry where it is; its value is then typed into its label in the canvas.
      const dimensional = (constraintKind(kind)?.value ?? null) !== null;
      const value = dimensional ? (measureConstraint(feat.sketch, kind, entities) ?? undefined) : undefined;
      if (dimensional && (value === undefined || (kind !== "angle" && Math.abs(value) < 1e-9))) return false;
      // A dimension on geometry the sketch already holds would over-constrain it: it is added DRIVEN (a reference,
      // measured and shown in parentheses, never solved), as in every CAD sketcher, rather than breaking the solve.
      const gcs = loadedPlaneGcs();
      const held = dimensional && !!gcs && entities.every((e) => sketchFreedom(feat.sketch, gcs, [e]).free.get(e) === 0);
      // A constraint the sketch cannot take is never added to break the solve: a dimension goes in driven, a geometric
      // constraint is refused, and what it conflicts with is inked in the conflict colour.
      const over = gcs && !held ? overConstraint(feat.sketch, { kind, entities, ...(value !== undefined ? { value } : {}) }, gcs) : null;
      if (over && !dimensional) {
        set({ sketchConflict: { kind, entities, with: over.with, conflicting: over.conflicting } });
        return false;
      }
      const before = new Set(feat.sketch.constraintOrder);
      if (!get().insertSketchConstraint(kind, entities, value, held || !!over)) return false;
      set({ sketchConflict: null });
      if (dimensional) {
        const after = get().doc.features[id];
        const added = after?.type === "sketch" ? after.sketch.constraintOrder.find((c) => !before.has(c)) : undefined;
        if (added) set({ dimensionToEdit: added });
      }
      return true;
    },

    setSketchDimensionText: (constraintId, text) => {
      const sketchId = get().activeSketch;
      const feat = sketchId ? get().doc.features[sketchId] : undefined;
      const c = feat?.type === "sketch" ? feat.sketch.constraints[constraintId] : undefined;
      if (!sketchId || !c || c.value == null) return "no such dimension";
      const read = readTyped(get().doc, text);
      if ("problem" in read) return read.problem;
      const angle = c.kind === "angle" || c.kind === "axisAngle";
      // An angle is typed in degrees; a unit (`0.5 rad`, `30 deg`) says otherwise.
      const value = angle && isPlainNumber(text.trim()) ? (read.value * Math.PI) / 180 : read.value;
      const signed = angle || c.kind === "horizontalDistance" || c.kind === "verticalDistance" || c.kind === "ordinateX" || c.kind === "ordinateY";
      if (!Number.isFinite(value) || (signed ? value === 0 && !angle : value <= 0)) return "a dimension is more than 0";
      if (c.kind === "conicRho" && !(value < 1)) return "rho is between 0 and 1";
      // A signed distance keeps the side its geometry is on; the typed size is its magnitude.
      const v = signed && !angle && Math.sign(value) !== Math.sign(c.value) ? -value : value;
      get().setSketchConstraintValue(constraintId, v);
      const field = `sketch.constraints.${constraintId}.value`;
      const bound = !!drivingParameter(get().doc, sketchId, field);
      if (!angle && (read.expression || bound)) get().commitDoc(withTypedFields(get().doc, sketchId, { [field]: read.expression ? text : null }));
      return null;
    },

    setSketchConstraintValue: (constraintId, value) => {
      if (!Number.isFinite(value)) return;
      get().updateActiveSketch((s) => {
        const c = s.constraints[constraintId];
        if (c && c.value != null) c.value = value;
      });
    },

    mateFlushFaces: () => {
      const r = get().rebuildResult;
      const a = get().selFaces[0];
      const b = get().selFaces[1];
      if (!r || !a || !b || a.bodyId === b.bodyId) return;
      const bodyA = r.bodies.find((x) => x.id === a.bodyId);
      const bodyB = r.bodies.find((x) => x.id === b.bodyId);
      if (!bodyA || !bodyB) return;
      const faceA = r.occ.getFaces(bodyA.shape)[a.faceIndex];
      const faceB = r.occ.getFaces(bodyB.shape)[b.faceIndex];
      if (faceA == null || faceB == null) return;
      const v = flushMateTranslation(r.occ, faceA, faceB);
      if (!v) return; // faces not parallel
      // Compose the world-space translation onto bodyB's placement transform.
      const existing = get().doc.bodyMeta?.[b.bodyId]?.transform;
      if (existing) {
        get().setBodyTransform(b.bodyId, {
          ...existing,
          position: [
            existing.position[0] + v[0],
            existing.position[1] + v[1],
            existing.position[2] + v[2],
          ],
        });
      } else {
        const c = r.occ.getCenterOfMass(bodyB.shape);
        get().setBodyTransform(b.bodyId, {
          position: [c[0] + v[0], c[1] + v[1], c[2] + v[2]],
          quaternion: [0, 0, 0, 1],
          scale: 1,
          pivot: c,
        });
      }
    },
    importGeometry: (data, format, name) => {
      if (!data.trim()) return;
      const feature: Feature = {
        id: newId("feat"),
        name: name ?? (format === "iges" ? "Import IGES" : "Import STEP"),
        type: "import",
        format,
        data,
        operation: "new",
      };
      set({ selFaces: [], selEdges: [] });
      // A STEP file's semantic PMI (AP242: datums, tolerances, dimensions, finishes) comes in as the document's annotations.
      const doc = addFeature(get().doc, feature);
      get().commitDoc(format === "step" ? withStepPmi(doc, data) : doc);
    },
    addMeshBody: (input) => {
      const id = newId("feat");
      get().addAndRebuild({
        id,
        name:
          input.name ??
          (input.source?.prompt
            ? `Generated: ${input.source.prompt.slice(0, 40)}`
            : "Generated model"),
        type: "meshBody",
        positions: input.positions,
        indices: input.indices,
        normals: input.normals,
        sourceUv: input.sourceUv,
        sourceMaterials: input.sourceMaterials,
        materialGroups: input.materialGroups,
        source: input.source,
      });
      return id;
    },
    addPointCloud: (input) => {
      const id = newId("feat");
      get().addAndRebuild({
        id,
        name: input.name ?? "Point cloud",
        type: "pointCloud",
        positions: input.positions,
        ...(input.colors && input.colors.length >= 3 ? { colors: input.colors } : {}),
        pointSize: input.pointSize ?? 2,
      } as Feature);
      return id;
    },
    convertSelection: (to) => {
      const rr = get().rebuildResult;
      const doc = get().doc;
      const selBodyId = get().selectedBody;
      const selFeatId = get().selectedFeature;
      const selFeat = selFeatId ? doc.features[selFeatId] : null;

      // Resolve the SOURCE geometry: positions (+ optional faces + optional per-point rgb) and a name.
      let positions: number[] | null = null;
      let indices: number[] | null = null;
      let normals: number[] | undefined;
      let colors: number[] | undefined;
      let srcName = "Body";
      let hasFaces = false;

      if (selBodyId && rr) {
        const body = rr.bodies.find((b) => b.id === selBodyId);
        if (body) {
          if (get().rebuilding || get().kernelStatus !== "ready")
            return {
              ok: false,
              message: "Wait for the current geometry to finish rebuilding before converting.",
            };
          // A server rebuild failure is no longer a kernel error (it is `rebuildFailure`), so the gate
          // above stopped seeing it. What the viewport shows then is the LAST GOOD build, not this
          // document — converting it would bake stale geometry into a new feature without a word.
          if (get().rebuildFailure)
            return {
              ok: false,
              message:
                "The 3D service could not rebuild this document, so the body on screen is out of date. Retry the rebuild before converting.",
            };
          // The observation already carries this body's exact display tessellation. The browser's
          // payload kernel can answer topology queries, but cannot tessellate a shape handle again.
          const m = rr.meshes.find((entry) => entry.id === body.id)?.mesh;
          if (!m || m.positions.length < 3 || m.indices.length < 3)
            return {
              ok: false,
              message: "The selected body's mesh is unavailable. Rebuild it before converting.",
            };
          positions = Array.from(m.positions);
          indices = Array.from(m.indices);
          normals = Array.from(m.normals);
          hasFaces = true;
          srcName = doc.bodyMeta?.[selBodyId]?.name ?? "Body";
        } else {
          // The selection might be a mesh body / captured primitive (selected by its render id).
          const mb = rr.meshBodies.find((m) => m.id === selBodyId);
          const ex = mb ? null : rr.extras.find((e) => e.id === selBodyId);
          if (mb) {
            positions = Array.from(mb.positions);
            indices = Array.from(mb.indices);
            normals = Array.from(mb.normals);
            hasFaces = mb.indices.length >= 3;
            srcName = doc.features?.[mb.featureId]?.name ?? "Mesh";
          } else if (ex && ex.kind === "pointCloud") {
            positions = Array.from(ex.positions);
            colors = ex.colors ? Array.from(ex.colors) : undefined;
            srcName = doc.features?.[ex.featureId]?.name ?? "Point cloud";
          } else if (ex && ex.kind === "splat") {
            positions = Array.from(ex.positions);
            const c = ex.colors;
            colors = [];
            for (let i = 0; i < ex.count; i++)
              colors.push(c[i * 4] ?? 0.6, c[i * 4 + 1] ?? 0.6, c[i * 4 + 2] ?? 0.6);
            srcName = doc.features?.[ex.featureId]?.name ?? "Splat";
          }
        }
      }
      if (!positions && selFeat) {
        srcName = selFeat.name ?? srcName;
        if (selFeat.type === "meshBody") {
          positions = selFeat.positions;
          indices = selFeat.indices;
          normals = selFeat.normals;
          hasFaces = selFeat.indices.length >= 3;
        } else if (selFeat.type === "pointCloud") {
          positions = selFeat.positions;
          colors = selFeat.colors;
        } else if (selFeat.type === "gaussianSplat") {
          positions = selFeat.positions;
          // rgba → rgb per point for a derived point cloud.
          const c = selFeat.colors;
          colors = [];
          for (let i = 0; i < selFeat.count; i++)
            colors.push(c[i * 4] ?? 0.6, c[i * 4 + 1] ?? 0.6, c[i * 4 + 2] ?? 0.6);
        }
      }

      if (!positions || positions.length < 3)
        return { ok: false, message: "Select a body, mesh, point cloud, or splat first." };

      if (to === "mesh") {
        if (!hasFaces || !indices)
          return {
            ok: false,
            message:
              "Can't rebuild a mesh from a point cloud / splat yet — surface reconstruction isn't available.",
          };
        get().addMeshBody({ positions, indices, normals, name: `${srcName} (mesh)` });
        return { ok: true, message: `Converted “${srcName}” to a mesh.` };
      }
      if (to === "points") {
        get().addPointCloud({ positions, colors, name: `${srcName} (points)` });
        return { ok: true, message: `Converted “${srcName}” to a point cloud.` };
      }
      // to === "splat" — one small isotropic gaussian per source point.
      const n = positions.length / 3;
      let minX = Infinity,
        minY = Infinity,
        minZ = Infinity,
        maxX = -Infinity,
        maxY = -Infinity,
        maxZ = -Infinity;
      for (let i = 0; i < positions.length; i += 3) {
        minX = Math.min(minX, positions[i]!);
        maxX = Math.max(maxX, positions[i]!);
        minY = Math.min(minY, positions[i + 1]!);
        maxY = Math.max(maxY, positions[i + 1]!);
        minZ = Math.min(minZ, positions[i + 2]!);
        maxZ = Math.max(maxZ, positions[i + 2]!);
      }
      const diag = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1;
      const s = Math.max(0.05, (diag / Math.cbrt(Math.max(n, 1))) * 0.6);
      const scales: number[] = [];
      const rotations: number[] = [];
      const rgba: number[] = [];
      for (let i = 0; i < n; i++) {
        scales.push(s, s, s);
        rotations.push(0, 0, 0, 1);
        rgba.push(
          colors?.[i * 3] ?? 0.6,
          colors?.[i * 3 + 1] ?? 0.6,
          colors?.[i * 3 + 2] ?? 0.6,
          1,
        );
      }
      get().addSciFeature({
        id: newId("feat"),
        name: `${srcName} (splat)`,
        type: "gaussianSplat",
        count: n,
        positions,
        scales,
        rotations,
        colors: rgba,
        shDegree: 0,
      } as Feature);
      return { ok: true, message: `Converted “${srcName}” to a gaussian splat.` };
    },

    setDomainMode: (m) => set({ domainMode: m }),
    setWalk: (walk) => set({ walk }),

    // Simulation transport — delegates to the viewport's client rigid-body engine (../sim/rigid). The
    // document's `dynamics` spec (gravity/ground/bindings) parameterizes the world; here we just drive play.
    simPlay: () => {
      getThreeDViewportApi()?.simPlay();
      set({ simState: "running" });
    },
    simPause: () => {
      getThreeDViewportApi()?.simPause();
      set({ simState: "paused" });
    },
    simStep: () => {
      getThreeDViewportApi()?.simStep();
      set({ simState: "paused" });
    },
    simReset: () => {
      getThreeDViewportApi()?.simReset();
      set({ simState: "stopped" });
    },

    setDynamics: (patch) => {
      const doc = get().doc;
      const dyn = { ...(doc.dynamics ?? {}), ...patch };
      // Dynamics is sim config, not geometry, but it IS the document: `commitDoc` is the door that writes it into the
      // `.3d.tsx` (docs/next.md § worlds: option C), so a setting a person makes here survives a reopen. The tag
      // coalesces a slider's burst of edits into one undo step, as every other tagged gesture does.
      get().commitDoc({ ...doc, dynamics: dyn }, "dynamics");
    },
    setBodyDynamics: (feature, binding) => {
      const doc = get().doc;
      const dyn = { ...(doc.dynamics ?? {}) };
      const bindings = [...(dyn.bindings ?? [])];
      const i = bindings.findIndex((b) => b.feature === feature);
      if (binding === null) {
        if (i >= 0) bindings.splice(i, 1);
      } else if (i >= 0) {
        bindings[i] = {
          ...bindings[i],
          ...binding,
          feature,
        } as import("@commandagi/3d-core/types").DynamicsBinding;
      } else {
        bindings.push({
          feature,
          solver: "rigid",
          ...binding,
        } as import("@commandagi/3d-core/types").DynamicsBinding);
      }
      get().commitDoc({ ...doc, dynamics: { ...dyn, bindings } }, `dynamics:${feature}`);
    },

    // Turning physics on or off is viewing: the session holds it, and the file is written only by savePhysicsSetting.
    setPhysicsOn: (on) => set({ physicsSession: on }),
    savePhysicsSetting: () => {
      const { doc, physicsSession } = get();
      if (physicsSession === null) return;
      const patch = physicsSession ? physicsOnPatch(doc.dynamics) : physicsOffPatch(doc.dynamics);
      set({ physicsSession: null });
      get().commitDoc({ ...doc, dynamics: { ...(doc.dynamics ?? {}), ...patch } }, "dynamics:physics");
    },
    setSolverActivation: (family, level) => {
      const doc = get().doc;
      const dyn = { ...(doc.dynamics ?? {}) };
      get().commitDoc(
        { ...doc, dynamics: { ...dyn, activation: { ...(dyn.activation ?? {}), [family]: level } } },
        `dynamics:${family}`,
      );
    },
    toggleSolver: (solver, on) => {
      // The default level: assembly → always, the other families → during simulation.
      get().setSolverActivation(solver, on ? defaultActivation(solver) : "off");
    },
    setAnimPlaying: (on) => set({ animPlaying: on }),
    movePartLive: (featureId, placement) => {
      const doc = get().doc;
      const f = doc.features[featureId];
      if (!f || f.type !== "externalPart") return;
      // A HELD COMPONENT MOVES BY ITS MATE. This action wrote `feature.placement` directly, which for a
      // planar-mated part is discarded by the next `applyPlanarMates` — the drag appears to work and
      // then undoes itself. Routing it through the door keeps the same live-drag semantics (one
      // coalesced undo entry, no blocking rebuild) and keeps the pose derivable.
      if (planarMateOf(doc, featureId)) {
        const held = planarDragTo(doc, featureId, {
          position: placement.position,
          quaternion: placement.quaternion,
        });
        get().commitDoc(projectPadPins(held.doc).doc, `partdrag:${featureId}`);
        return;
      }
      // Coalesced commit (same pattern as a slider/dimension drag): the tag makes the whole gesture ONE undo
      // step, and the rebuild is debounced. The live sim loop hands the updated doc to the constraint solver
      // next frame, which pins this dragged part and relaxes the rest of the assembly toward its mates.
      get().commitDoc(
        { ...doc, features: { ...doc.features, [featureId]: { ...f, placement } } },
        `partdrag:${featureId}`,
      );
    },
    dragComponentInPlane: (component, params) => {
      const doc = get().doc;
      if (!planarMateOf(doc, component)) return;
      const held = setPlanarMateParams(doc, component, params);
      get().commitDoc(projectPadPins(held).doc, `planar:${component}`);
      get().scheduleRebuild();
    },

    /** The gizmo's half of {@link dragComponentInPlane}: a world DELTA rather than parameters. */
    dragComponentInPlaneBy: (component, delta) => {
      const doc = get().doc;
      if (!planarMateOf(doc, component)) return;
      // ONE implementation of what a component drag commits — `model/pad-projection.ts`'s
      // `planarDragCommit`, shared with EDA's 3D board tab, which arms the same gesture on a document
      // this store does not own. Spelling `planarDragBy` + `projectPadPins` out at each call site is
      // how the second one eventually drops the projection and a trace stops following its pad.
      const held = planarDragCommit(doc, component, delta);
      get().commitDoc(held.doc, `planar:${component}`);
      get().scheduleRebuild();
    },

    holdComponentOnPlane: (component, plane) => {
      const doc = get().doc;
      const feature = doc.features[component];
      if (!feature || feature.type !== "externalPart") return;
      // The parameters are the component's CURRENT pose projected onto the plane — the constraint
      // records where the part already is rather than deciding where it goes. `addPlanarMate` derives
      // the placement immediately, so the document is never in a state where the mate exists and the
      // placement still says something else.
      const target = documentPlane(doc, plane);
      if (!target) return;
      const at = projectPoseOntoPlane(target, feature.placement);
      const held = addPlanarMate(doc, {
        id: `planar__${component}`,
        component,
        plane,
        u: at.u,
        v: at.v,
        rotationDeg: at.rotationDeg,
        side: at.side,
      });
      get().commitDoc(projectPadPins(held).doc, undefined);
      get().scheduleRebuild();
    },
    releaseComponent: (component) => {
      const doc = get().doc;
      const mate = planarMateOf(doc, component);
      if (!mate) return;
      get().commitDoc(removePlanarMate(doc, mate.id), undefined);
      get().scheduleRebuild();
    },

    addDynamicsSource: (src) => {
      const doc = get().doc;
      const dyn = { ...(doc.dynamics ?? {}) };
      const sources = [...(dyn.sources ?? []).filter((s) => s.id !== src.id), src];
      get().commitDoc({ ...doc, dynamics: { ...dyn, sources } }, "dynamics:sources");
    },
    removeDynamicsSource: (id) => {
      const doc = get().doc;
      const dyn = { ...(doc.dynamics ?? {}) };
      const sources = (dyn.sources ?? []).filter((s) => s.id !== id);
      get().commitDoc({ ...doc, dynamics: { ...dyn, sources } }, "dynamics:sources");
    },
    updateDynamicsSource: (id, patch) => {
      const doc = get().doc;
      const dyn = { ...(doc.dynamics ?? {}) };
      const sources = (dyn.sources ?? []).map((s) => (s.id === id ? { ...s, ...patch, id } : s));
      get().commitDoc({ ...doc, dynamics: { ...dyn, sources } }, "dynamics:sources");
    },

    /** Append an already-built captured/volumetric feature (pointCloud/gaussianSplat/skeleton/volume/mesh)
     *  — the parsers in app-3d-design produce these — and rebuild. Also switches to the matching domain so
     *  the imported primitive lands in the right toolset. Returns the feature id. */
    addSciFeature: (feature) => {
      const domain: DomainMode | null =
        feature.type === "volume" ||
        feature.type === "gaussianSplat" ||
        feature.type === "pointCloud" ||
        feature.type === "skeleton"
          ? "volume"
          : feature.type === "meshBody" || feature.type === "makeHuman"
            ? "mesh"
            : null;
      if (domain) set({ domainMode: domain });
      get().addAndRebuild(feature);
      return feature.id;
    },

    runSynthesis: (spec) => {
      const kernel = get().kernel;
      if (!kernel) return;
      const { doc, report } = synthesize(spec, kernel);
      set({
        lastSynthesisReport: report,
        selFaces: [],
        selEdges: [],
        mode: "model",
        activeSketch: null,
      });
      get().commitDoc(doc);
    },

    setSimSampler: (fn) => set({ simSampler: fn }),

    publishDerived: (producer, annotations) => {
      // `publish` REFUSES an annotation belonging to another producer or pinned outside the producer's
      // own input closure. That refusal is a defect in the caller, not a user-facing state, so it is
      // deliberately not caught here.
      get().derivedLayer.publish(get().doc, producer, annotations);
      set((s) => ({ derivedNonce: s.derivedNonce + 1 }));
    },

    dropDerived: (producerId) => {
      get().derivedLayer.drop(producerId);
      set((s) => ({ derivedNonce: s.derivedNonce + 1 }));
    },

    derivedReads: () => get().derivedLayer.readAll(get().doc),

    derivedAnnotations: () =>
      get()
        .derivedLayer.readAll(get().doc)
        .flatMap((read) => (read.status === "fresh" ? [...read.annotations] : [])),

    setOptimization: (spec) => {
      // The spec is metadata (doesn't change geometry), so update the doc directly — no rebuild, no undo
      // churn on every keystroke. It still lives on the doc, so it saves + round-trips.
      set((s) => ({ doc: { ...s.doc, optimization: spec } }));
    },

    cancelOptimize: () => get().optimizationController?.abort(),

    runOptimizeNow: async () => {
      get().cancelOptimize();
      const { kernel, doc } = get();
      const spec = doc.optimization;
      if (!spec || !spec.params.length || !spec.objectives.length) return;
      const host = getThreeDPartHost();
      if (!host?.optimize) {
        set({ optimizationError: "Optimization service is unavailable on this surface" });
        return;
      }
      const controller = new AbortController();
      set({ optimizationController: controller, optimizationError: null, lastOptResult: null });
      // The optimiser runs in the 3D service, which cannot read the search path: the rows of its materials tables
      // go with the request, as the `check` op sends them (a folder's grade otherwise weighs nothing there).
      const materials = host.materialTables
        ? materialRows(await host.materialTables().catch(() => [])).rows
        : [];
      // An edit, file switch or kernel replacement invalidates the snapshot being optimized.
      // Subscribe synchronously: even an edit followed by Undo cannot resurrect this run.
      const unsubscribe = useStore.subscribe((state) => {
        if (state.doc !== doc || state.kernel !== kernel) controller.abort();
      });
      try {
        const result = await host.optimize(serializeDocument(doc), controller.signal, materials.length ? materials : undefined);
        controller.signal.throwIfAborted();
        if (getThreeDPartHost() !== host) return;
        const optimized = admitOptimizationSolution(doc, deserializeDocument(result.docText));
        unsubscribe();
        set({ lastOptResult: { ...result, doc: optimized } });
        get().commitDoc(optimized, "optimize");
      } catch (error) {
        if (
          !controller.signal.aborted &&
          getThreeDPartHost() === host &&
          get().optimizationController === controller
        )
          set({ optimizationError: error instanceof Error ? error.message : String(error) });
      } finally {
        unsubscribe();
        if (get().optimizationController === controller) set({ optimizationController: null });
      }
    },
  }));

  // A result with other bodies than the one before is what the next frame draws (`../model/timing.ts` gestureShown).
  useStore.subscribe((s, was) => {
    if (s.rebuildResult?.meshes !== was.rebuildResult?.meshes && s.rebuildResult?.meshes.length) gestureShown();
  });

  // THE LEDGER FOLLOWS THE DOCUMENT AND WHAT IS DRAWN (`results`). Each change of the document is an edit: the next
  // revision, every result pending at it. A result drawn before its build is marked as what it is: a provisional draw's
  // bodies provisional, a kept build of the very document exact. The build's answer acknowledges its revision
  // (`rebuildNow`).
  useStore.subscribe((state, prev) => {
    let results = state.results;
    // A body the edit cannot reach stays exact (`editReach`): the rest of the part is not marked while one branch builds.
    if (state.doc !== prev.doc) results = editResults(results, undefined, editReach(prev.doc, state.doc));
    // An edit after the open: the browser is asked once to keep what the page builds (`../model/keep-storage.ts`).
    if (state.past.length > prev.past.length) void keepStorage();
    const shown = state.rebuildResult;
    if (shown && (shown !== prev.rebuildResult || state.doc !== prev.doc)) {
      const draw = drawsOf.get(shown);
      if (draw && "kept" in draw) {
        if (draw.kept === state.doc) results = answerResults(results, results.revision, answerOf(draw.kept, shown)).states;
      } else if (draw && shown.doc.features === state.doc.features) results = provisionalResults(results, results.revision, draw);
      else if (drafts.has(shown) && shown.doc.features === state.doc.features) results = draftOf(results, shown);
    }
    if (results !== state.results) useStore.setState({ results });
  });

  // A body drawn while its atlas was made off the thread is drawn again with it (`../model/mesh-off-thread.ts`).
  const stopUnwraps = listenForUnwraps(() => {
    if (useStore.getState().kernel) useStore.getState().showParts();
  });

  return Object.assign(useStore, {
    hostBridge,
    viewport,
    dispose() {
      stopUnwraps();
      cancelScheduledRebuild();
      rebuildController?.abort();
      // The placed files still building for this store are no one's now: a pane that opens another file (a walk) would
      // otherwise wait while the page's kernel finishes them and the page decodes their answers.
      partsLoad?.controller.abort();
      useStore.getState().cancelOptimize();
      hostBridge.set(null);
      viewport.clear();
    },
  });
}
export type DocumentStore = ReturnType<typeof createDocumentStore>;
/** Headless callers only. Mounted editors use DocumentStoreProvider. */
export const useStore = createDocumentStore(defaultThreeDPartHostBridge);

function sketchName(doc: ThreeDDocument): string {
  const n = Object.values(doc.features).filter((f) => f.type === "sketch").length + 1;
  return `Sketch${n}`;
}

function withBodyMeta(
  doc: ThreeDDocument,
  bodyId: string,
  patch: Partial<BodyMeta>,
): ThreeDDocument {
  const bodyMeta = { ...(doc.bodyMeta ?? {}) };
  bodyMeta[bodyId] = { ...(bodyMeta[bodyId] ?? {}), ...patch };
  return { ...doc, bodyMeta };
}

/** Replace a single armature in the document via a pure updater (returns a new doc). */
function mapArmature(
  doc: ThreeDDocument,
  armatureId: string,
  fn: (a: import("@commandagi/3d-core/rig").Armature) => import("@commandagi/3d-core/rig").Armature,
): ThreeDDocument {
  return { ...doc, armatures: (doc.armatures ?? []).map((a) => (a.id === armatureId ? fn(a) : a)) };
}
