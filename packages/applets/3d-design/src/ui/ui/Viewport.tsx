// @raw-canvas-ok: the 3D viewport's 2D OVERLAY — gizmo handles, dimension labels, selection
//   marquee, the measurement HUD. Chrome drawn over a WebGL frame at interaction rate; it is not part
//   of the document and never leaves the screen. The DOCUMENT's 2D content (decals, UV paint) goes through
//   Draw's scene compiler — see `./decals.ts` and `./paintDraw.ts`.
// @ts-nocheck — verbatim cad-x engine/UI; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import { attachTrackpadGestures } from "@commandagi/appkit-ui";
import { AnimationPlacement } from "./animationPlacement";
import { buildSceneConstraintOverlay, pickSceneConstraintOverlay } from "./sceneConstraintOverlay";
import { findingMarks, type FindingMark } from "../model/finding-marks";
import { shownState } from "@commandagi/3d-core/result-contract";

import type { TrackReplay } from "../model/trackReplay";
import type { ChangeMarks } from "@commandagi/world/design-diff.js";
import { captureSceneTargetOption } from "@commandagi/3d-core/scene-authoring";
import { bodyIsPinnable } from "../model/sketch/external";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { keepPositiveTranslateHandles } from "./gizmoHandles";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { useTranslations } from "../../messages";
import { type FaceSel,
  type EdgeSel,
  type SketchTool,
  type DisplayState,
  type SnapSettings, } from "../store/document";
import { useDocumentStore } from "../store/context";
import type { RunBodyPose } from "../store/document";
import type { RunDesign } from "./runPose";
import { assemblyBodies } from "../model/joint-pick";
import { SceneShapes, drawnShapes, type SceneBody } from "./sceneShapes";
import { openOperationPanel } from "./declaredOperations";
import {
  activeSolvers,
  activationOf,
  familyActiveInPhase,
  runtimePhase,
  shouldRunLiveDynamics,
  partsPending,
  partsMissing,
  dynamicsNames,
  sessionDynamics,
  type DynPhase,
} from "../store/dynamicsHelpers";
import { assemblyComponents } from "@commandagi/3d-core/assembly";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import type { TableMaterial } from "../model/search-path";
import type { ReadRef } from "./splatCaptures";
import type { PlacedCaptureRef } from "@commandagi/geo-core/splats";
import type { BodyTransform } from "@commandagi/3d-core/materials";
import type { OccApi, ShapeHandle, EdgeHandle, MeshData } from "../kernel/occ/api";
import type { BodyObservation } from "@commandagi/3d-core/observation";
import { KernelOnlyOperationError } from "../kernel/occ/payload";
import type { MeshBodyData, RebuildResult, SolvedSketchInfo } from "../model/rebuild";
import { edgePolyline2D, regionRefAt } from "../model/sketch/loops";
import { sketchFrameOrNull } from "../model/rebuild";
import { transformNormals, transformPoints, type MeshInstance } from "../model/mesh-instance";
import type { DrawnInstance } from "../model/instances";
import { meshViewInputs, sameInputs, sameTriangles, type BodyTriangles } from "./viewKeep";
import { pointFromPlane, pointToPlane, type Frame, type Vec2, type Vec3 } from "../kernel/geom";
import type { Sketch, ConstraintKind, SketchPinTarget } from "@commandagi/3d-core/sketch/types";
import type { BodyMeta, MaterialDef } from "@commandagi/3d-core/materials";
import { DEFAULT_MATERIAL, resolveMaterial, type BodyMaterial } from "@commandagi/3d-core/materials";

/** A factory hall's key: a high bay nearly overhead, a little behind and to the right. */
const HALL_KEY_DIR = new THREE.Vector3(0.22, 0.38, 1.6).normalize();
/** The hall's distance: what the floor fades into, a dim warm grey. */
const HALL_DISTANCE = new THREE.Color(0x2c2d2e);
/** How long the bodies must stay as they are before their batches are built (each linked part's arrival redraws all). */
const BATCH_SETTLE_MS = 600;
/**
 * A spawn on the Matrix waits this long (ms) for the finest ground under it before it stands on the ground drawn now
 * (../matrixGround: the patch sharpens under the walker), and this much more where no ground at all is held there.
 */
const STAND_FINE_MS = 2500;
const STAND_ANY_MS = 30000;

/** A cloth that states no look: undyed cotton, matte. */
const CLOTH_LOOK: BodyMaterial = { color: "#e8e4da", roughness: 0.9, metalness: 0 };

/**
 * A body's physically based material on three.js's physical material: what the product renderer's Principled BSDF reads
 * too. `photo`: the design stands in the Matrix's photoreal ground, and its surfaces take a photograph's look
 * (./surfaceRelief `surfaceLook`).
 */
function applyPhysical(mat: THREE.MeshStandardMaterial, given: BodyMaterial | undefined, photo = false): void {
  const m = resolveMaterial(given);
  mat.color.set(m.color);
  mat.metalness = m.metalness;
  mat.roughness = m.roughness;
  mat.envMapIntensity = m.envIntensity;
  mat.emissive.set(m.emissive ?? "#000000");
  mat.emissiveIntensity = m.emissiveIntensity ?? 0;
  if (mat instanceof THREE.MeshPhysicalMaterial) {
    mat.ior = m.ior ?? 1.5;
    mat.transmission = m.transmission ?? 0;
    mat.thickness = m.thickness ?? 0;
    mat.clearcoat = m.clearcoat ?? 0;
    mat.clearcoatRoughness = m.clearcoatRoughness ?? 0;
    mat.anisotropy = m.anisotropy ?? 0;
    const cls = surfaceClass(m, Boolean(given?.maps));
    applyRelief(mat, m.roughness, m.texture ?? (cls ? CLASS_RELIEF[cls] : undefined), photo ? surfaceLook(m) : null);
    if (!photo && cls) applySurfaceMottle(mat, cls);
    if (!photo) {
      const bevel = bevelScaleForMaterial(m);
      if (bevel > 0) applyRenderBevel(mat, bevel);
    }
  }
}
import { bodyDensity } from "@commandagi/3d-core/engineering";
import { useClothMaterials, useSearchPathMaterials } from "./useSearchPathMaterials";
import { temperatureColor, sampleField, DEFAULT_FIELD } from "./shading";
import { buildPrimitive, buildRod, type BuiltPrimitive, type RodView } from "./primitives";
import { applyStencil, surfaceStencil, type SurfaceStencil } from "./clothSurface";
import { applyRelief, surfaceLook } from "./surfaceRelief";
import { applySurfaceMaps, meshBodyLook, projectSurfaceUv, restoreSurfaceUv } from "./surfaceMaps";
import { groundContact, type GroundContact } from "./groundContact";
import { UnitLayer, type UnitFrame, type UnitModelSource } from "./unitLayer";
import { TrajectoryLayer } from "./trajectoryLayer";
import { PersonLayer, type PersonModel } from "./personLayer";
import { PeerLayer, walkerFrame as peerWalkerFrame, type Peer } from "./peerLayer";
import type { WalkerFrame } from "@commandagi/world/together.js";
import { WALK_EVENT, WalkController, type WalkReading } from "./walk/walkController";
import { walkedPerson } from "@commandagi/world/walk-file.js";
import { unpackCompiled } from "@commandagi/world/sim-packed.js";
import { personRig, personBodyPoser, clampPersonArmaturePose, type PersonEntry } from "../model/personRig";
import { floatingDynamics, placeBodyRobots } from "@commandagi/world/sim-bodies.js";
import { framePoser } from "@commandagi/world/sim-mesh.js";
import { designUnits, withWorldUnits, type DrawnUnit, type WorldOfModel } from "./designUnits";
import { StudioAO } from "./studioAO";
import { HallEnvironment, StudioStage } from "./studioStage";
import { InteriorView, type CameraMode } from "./interior/interiorView";
import { placedLighting } from "./interior/placedLighting";
import { deviceOf, gpuBudget, type GpuBudget } from "./gpuBudget";
import { CLASS_RELIEF, addRenderBevelAttributes, applyRenderBevel, applySurfaceMottle, bevelScaleForMaterial, drawnMaterials, passesLight, surfaceClass } from "./drawnMaterials";
import { BATCHED_LAYER, DrawBatches, drawCallsOf } from "./drawBatches";
import { disposeAll, disposeReleased, releaseMaterial } from "./released-materials";
import { rodSectionOf } from "@commandagi/3d-core/rod";
import { snapLeads } from "../model/rods";
import { HAND, rigidOf } from "@commandagi/app-3d-design/sim/engine-world";
import { pinClothVertex, rodBendEdit, rodPinEdit } from "@commandagi/app-3d-design/sim/write-back";
// The live simulation is the one engine (docs/formats.md § simulations): the document compiles to a `.sim.json`
// scene (sim/compile) that sim/engine-world steps in the viewport's worker (sim/live-world, sim/design-scene): the page
// draws its frames and sends the hand's target, and a world at rest stops stepping.
import { documentToSimScene, globBinding, sceneRobotDevices, type BodyGeom } from "@commandagi/app-3d-design/sim/compile";
import { EngineWorld, RagdollWorld, clothReadout, ensureRapier, type EngineFrame } from "@commandagi/app-3d-design/sim/engine-world";
import { LiveOps } from "../../sim/live-ops";
import { isPlcRef } from "@commandagi/world/sim-ops.js";
import { policyFileRefs } from "@commandagi/world/sim-policies.js";
import { withPlacedScenes } from "@commandagi/world/placed-scenes.js";
import { LiveSim, type LiveIdentity, type LiveWorld } from "@commandagi/app-3d-design/sim/live-world";
import { TouchController } from "./TouchController";
import {
  skinMatrices,
  posedBoneMatrices,
  boneDeltaFrames,
  computeAutoWeights,
  posedSkinPositions,
  findArmature,
  mat4TransformPoint,
  type Mat4,
  type Armature,
  type SkinWeights,
  type ArmaturePose,
} from "@commandagi/3d-core/rig";
import { sampleArmaturePose } from "@commandagi/3d-core/animation";
import type { DynamicsSource, NamedView, ThreeDDocument, TopoRef } from "@commandagi/3d-core/types";
import type { DynamicsBinding } from "@commandagi/3d-core/dynamics";
import { newId, type Id } from "@commandagi/3d-core/ids";
import { environmentForDocument, type EnvironmentSolar } from "@commandagi/3d-core/environment";
import { cloudCoverOfDocument, type CloudCover } from "@commandagi/3d-core/clouds";
import {
  planarDragTranslation,
  rayPlanePoint,
} from "@commandagi/3d-core/planar-drag-gesture";
import {
  insertPoint,
  insertLine,
  insertCircle,
  insertArc,
  insertEllipse,
  insertSpline,
  insertNurbs,
  nearestPoint,
  nearestSegment,
  followChain,
} from "../model/sketch/edit";
import { insertTangentCircle, lineEnds, threeTangentCircle, twoTangentCircle } from "../model/sketch/tangent-circles";
import { sampleSpline } from "../model/sketch/spline";
import { sampleNurbs } from "../model/sketch/nurbs";
import {
  ellipseFrame,
  ellipsePoint,
  sampleEllipse,
  sampleEllipseArc,
} from "../model/sketch/ellipse";
import {
  splitSegmentAt,
  trimSegment,
  extendSegment,
  filletCorner,
  chamferCorner,
  chamferSecondDistance,
  breakAtCrossings,
  divideSegment,
  endTangent,
  insertBlendCurve,
} from "../model/sketch/ops";
import { sketchGesture, type Gesture } from "../model/sketch/gestures";
import { inferLineConstraints } from "../model/sketch/auto";
import { insertPolygonShape, insertSlotShape, type PolygonMode } from "../model/sketch/shapes";
import { circumcentre, insertCenterRectangle, insertTangentArc, insertThreePointCircle, insertThreePointRectangle, insertTwoPointCircle, tangentArcGeometry } from "../model/sketch/variants";
import { fieldText, readTyped } from "../model/typed-values";
import { DEFAULT_SKETCH_STYLE, onSketchStyle, sketchStyle } from "./sketchStyle";
import { sketchFreedom } from "../model/sketch/solver";
import { loadedPlaneGcs } from "@commandagi/gcs-core";
import { isPlainNumber } from "@commandagi/3d-core/expressions";
import { isTypedTool, typedAxis, typedBoxes, typedDimensions, typedEnd, type TypedBox, type TypedValues } from "../model/sketch/typed-draw";

/** What each value box shows for its size: symbols, no words, as the readout beside the cursor. */
const TYPED_SYMBOL: Record<string, string> = { length: "L", angle: "∠", width: "W", height: "H", diameter: "⌀", sides: "#" };
import { acceptsPick, dimensionFor, dimensionPicksComplete, type DimensionMode, type DimensionPick } from "../model/sketch/dimension-pick";
import {
  measureConstraint,
  sketchConstraintGlyph,
  sketchDimensionLabel,
  sketchSegmentSamples,
  sketchSnapCandidates,
  snapToGrid,
} from "@commandagi/2d-core/sketch";
import {
  buildProjectedSnapIndex,
  ProjectedSnapIndex,
  type ProjectedSnapKind,
} from "../model/sketch/snap-index";
import { FluidSSFR } from "./fluidSSFR";
import { TerrainLayer } from "./terrainLayer";
import { TrackLayer } from "./trackLayer";
import { matrixStatus, statusReality, type MatrixStatus, type StatusCredit } from "./matrixStatus";
import { MatrixStatusBar } from "./MatrixStatusBar";
import { FlightLayer, type FlightReplay, type FlightSource } from "./flightLayer";
import { useThreeDHostIfAny } from "./host";
import { PhotorealGround } from "./photorealGround";
import { MatrixGroundFollower, freeSpot, matrixGroundPatch, type MatrixGroundPatch } from "./matrixGround";
import { RideCameraLayer, VIEWER_CAMERA_EVENT } from "./rideCameraLayer";
import type { RideSubject } from "@commandagi/geo-core/ride-camera";
import type { GeoReference } from "@commandagi/geo-core/geodesy";
import { enuToGeodetic, geodeticToEnu } from "@commandagi/geo-core/geodesy";
import { flightCamera, type FlightPath } from "@commandagi/geo-core/region-prefetch";
import type { SimCommand, SimRecord, SimRecorder } from "./simCommands";
import { stepSimulation } from "./simStepper";
import { createAllSimViz, type SimViz } from "./simViz/types";
import "./simViz"; // side-effect: registers every sim-viz module (molecular / fields / particles)
import { ViewCube } from "./ViewCube";
import { WORLD_LAYERS, WORLD_TRACK_KIND, type Rideable, type ThreeDViewName, type ThreeDViewportApi, type ViewportHit, type WorldLayerId, type WorldLayerState } from "./viewportApi";
import { VIEW_PRESETS, navCubeColumns, orbitOffset, viewOrbit } from "./standardViews";
import { cutAt } from "@commandagi/world/view.js";
import { usePeerSelections } from "@commandagi/appkit-ui/editorPeers";
import { peerOutlines, type PeerOutline } from "./peerOutlines";
import { bodiesNamed, bodyKeys, metaIdOf, renderedMeta } from "../model/linked-parts";
import { linkedName, renderedBodies, sayLinked } from "./useLinkedSelection";
import { isEditableTarget } from "@commandagi/appkit-ui";
import {
  regionHitsRect,
  type DeixisRegion,
  type InteractionTarget,
} from "@commandagi/appkit-ui/editorDeixis";
import { BackdropScene, KEY_LIGHT_DIR, STUDIO_RIG, StudioEnvironment } from "./backdropScene";
import type { BgId } from "./backgrounds";
import { buildDecalMesh, disposeDecalMesh } from "./decals";
import type { DrawingLoader } from "@commandagi/app-draw/renderable";
import { buildAtlasUVs } from "./paintAtlas";
import { sourceMaterialToThree } from "../model/sourceMaterialRuntime";
import {
  type Annotation,
  type Anchor,
  type SupplementalShape,
  anchorPoint as annAnchorPoint,
  annotationText,
  resolveAnchor,
} from "@commandagi/3d-core/annotations";
import {
  derivedAnchorPoint,
  derivedTrust,
  derivedWarnings,
  surfaceFieldSamples,
  type DerivedAnnotation,
} from "@commandagi/3d-core/derived-annotations";
import { fieldRampColor, overlayLegend } from "@commandagi/3d-core/field-overlay";
import {
  captureEdgeRef,
  captureFaceRef,
  captureVertexRef,
  resolveFace,
  resolveEdge,
} from "../model/topology";
import { planarFaceChart, type PlanarFacePick } from "../model/planar-face";
export type { PlanarFacePick } from "../model/planar-face";
import { documentPlaneFrame } from "../model/ops/build";
import {
  arcPreview,
  circlePreview,
  ellipsePreview,
  circumcenter,
  formatDim,
  sketchMeasure,
  slotPreview,
} from "./sketchPreview";
import {
  applySemanticVisibilityToBodyMeta,
  filterMeshTriangles,
  resolveHiddenSemanticSelection,
  resolveSemanticVisibilityQuery,
  type MeshMaterialGroup,
  type ResolvedSemanticSelection,
} from "@commandagi/3d-core/visibility-groups";
import { resolveDocumentBodyMeta } from "@commandagi/3d-core/conductor";
import { withPlacedFiles } from "../model/body-meta";
import { documentStagePlan } from "@commandagi/3d-core/stage-graph";
import { boundsOf, framePose, shouldAutoFrame, unionBounds, wrapLabel, type Bounds, type Vec3 as FrameVec3 } from "./cameraFit";
import { basePlaneMesh, rankPick, sketchPlaneMaterial, sketchRegionMaterial } from "./viewportPick";
import { measured, now } from "../model/timing";
import { declaredExplode, explodeOffset } from "./explode";

/**
 * What a body's tint says of its result. `draft`: the page drew it alone before the document's first answer;
 * `lastGood`: a share's last build, drawn while the build of the files as they are runs.
 */
type ResultMark = "provisional" | "draft" | "lastGood" | "pending" | "failed";
const RESULT_TINTS: Record<ResultMark, { color: number; opacity: number }> = {
  provisional: { color: 0xf59e0b, opacity: 0.22 },
  draft: { color: 0x38bdf8, opacity: 0.16 },
  lastGood: { color: 0x8b5cf6, opacity: 0.14 },
  pending: { color: 0x9ca3af, opacity: 0.12 },
  failed: { color: 0xef4444, opacity: 0.28 },
};

/**
 * The 3D viewport. Renders rebuilt B-rep bodies (tessellated meshes + exact OCC
 * edges) with face/edge picking, and — crucially — hosts *all* direct editing
 * in 3D. When sketching, the mouse ray is projected onto the real sketch plane
 * as it sits in space; geometry is drawn and dragged on that projected plane.
 * Custom Z-up orbit/pan/zoom keeps the dependency surface minimal.
 */

/** The live preview's colour: one hue, apart from the model's materials and the selection's blue. */
const PREVIEW_COLOR = 0xf59e0b;

interface BodyView {
  bodyId: string;
  /** The FEATURES this body was built from — what a document's bindings and joints actually name.
   *  `bodyId` is the rebuild's id: the feature that made the body (`base`, `split:2`). */
  featureIds: string[];
  shape: ShapeHandle;
  mesh: THREE.Mesh;
  faceGroups: { start: number; count: number }[];
  edges: THREE.LineSegments;
  segToEdge: number[];
  center: THREE.Vector3;
  /** The rebuild's triangles this view was made from: a rebuild that gives the same keeps the view (`keptBodyView`). */
  drawnFrom?: BodyTriangles;
}

interface SketchContext {
  active: boolean;
  featureId: string | null;
  frame: Frame | null;
  sketch: Sketch | null;
  tool: SketchTool;
  selection: string[];
  polygonSides?: number;
  snap?: SnapSettings;
  autoConstrain?: boolean;
  /**
   * Non-null while a PIN is being placed: the kind of b-rep entity the next click means. The store
   * decided that; the viewport's whole job here is to turn a click into a `TopoRef` of exactly that
   * kind, or into nothing. See store `pinDraft` and model/sketch/external.ts.
   */
  pinKind: SketchPinTarget["kind"] | null;
  /**
   * A constraint just refused for over-constraining the sketch: the constraints it conflicts with and the entities it
   * named, inked in the conflict colour (with their marks and values) until the sketch is next edited.
   */
  conflict?: { constraints: string[]; entities: string[] } | null;
}

/** The one selection-outline color, shared across every 3D selection so a highlighted atom, bond, body,
 *  or GLB part all read the same. Matches the Human Body / GLB inverted-hull outline. */
const SELECT_OUTLINE_COLOR = 0x3b82f6;
/** A body's drawn edges, unless the display's ink names them. */
const EDGE_COLOR = 0x10131a;

/** Live-simulation playback speed from a dynamics spec — 1 when unset, clamped ≥ 0 (0 = paused). Scales
 *  wall-clock dt in the sim loops, time-dilating every solver without touching any physical parameter. */
function simSpeedOf(dynamics: { speed?: number } | null | undefined): number {
  const s = dynamics?.speed;
  return typeof s === "number" && Number.isFinite(s) && s >= 0 ? s : 1;
}

/** A hovered molecule atom: its LOCAL index in the molecule feature it belongs to, that feature's id
 *  (so a multi-molecule scene resolves the hover to the right molecule), the world position, and the
 *  canvas-relative screen pixel under the cursor (for a tooltip). */
export interface AtomHoverHit {
  index: number;
  /** The feature the hovered atom belongs to (in a workspace the feature id IS the molecule id). */
  featureId?: string;
  x: number;
  y: number;
  z: number;
  sx: number;
  sy: number;
}

/** A clicked molecule entity: an atom (index into the feature's arrays) or a bond (its two atom
 *  indices `a`/`b`). Null means the click missed (deselect). */
export interface MoleculePick {
  kind: "atom" | "bond";
  index: number;
  a?: number;
  b?: number;
  /** The feature the picked atom/bond belongs to — lets a multi-molecule scene resolve a click to the
   *  right molecule (in a workspace the feature id IS the molecule id). */
  featureId?: string;
}

/** The persistent selection the embed asks the viewport to highlight (app-owned state, echoed back). */
export type MoleculeSelection = { kind: "atom" | "bond"; index: number; featureId?: string } | null;

/**
 * A COMPONENT THIS VIEWPORT MAY DRAG IN ITS OWN PLANE, described by the surface that owns the document.
 *
 * `bodies` are the rendered bodies that FOLLOW the component — the ones the preview translates. A
 * body that cannot follow (a mesh baked in world coordinates, say) must be left out of this list
 * rather than included and left behind, because a preview whose picture and whose document disagree
 * is the one thing a drag is not allowed to be.
 *
 * The plane is the component's OWN constraint plane, not a camera-facing one:
 * `model/planar-drag-gesture.ts` states why, and the whole exactness of the write rests on it.
 */
export interface PlanarDragTarget {
  component: string;
  bodies: readonly string[];
  planeOrigin: readonly [number, number, number];
  planeNormal: readonly [number, number, number];
}

/**
 * THE DRAG CONTRACT — the same shape as `onMoleculeSelect`: the viewport reports a gesture and the
 * HOST owns the document.
 *
 * It is NOT gated on `readOnly`. A `readOnly` viewport is one that does not write the editor STORE,
 * and EDA's board tab is exactly that — its document is derived from a `.kicad_pcb` on every render,
 * so a store write would be discarded on the next keystroke. Supplying this surface IS the permission,
 * and the host that supplies it is the one that can persist the result.
 */
export interface PlanarDragSurface {
  /** The draggable component a rendered body belongs to, or `null` when that body is not draggable. */
  targetOf: (bodyId: string) => PlanarDragTarget | null;
  /**
   * The gesture ended. `translation` is a WORLD delta lying in the target's plane.
   *
   * Return `true` when the commit was accepted and a repaint is coming, so the preview is left in
   * place rather than snapping back for the frame before the document arrives. Return `false` (or
   * nothing) on a refusal and the viewport restores the bodies it moved — a preview that outlives a
   * refused commit is a picture of a document nobody has.
   */
  onCommit: (component: string, translation: [number, number, number]) => boolean | void;
}

export function Viewport({
  readOnly = false,
  autoRotate = false,
  onAtomHover,
  onMoleculeSelect,
  onPlanarFaceSelect,
  onPlanarFaceRefusal,
  selectedMolecule = null,
  planarDrag,
  fitNonce = 0,
  paneId,
  initialView,
  derivedAnnotations,
}: {
  readOnly?: boolean;
  onAtomHover?: (hit: AtomHoverHit | null) => void;
  onMoleculeSelect?: (pick: MoleculePick | null) => void;
  onPlanarFaceSelect?: (pick: PlanarFacePick | null) => void;
  onPlanarFaceRefusal?: (reason: string) => void;
  selectedMolecule?: MoleculeSelection;
  /** Arm the in-plane component drag. Absent (the default) and the pointer keeps orbiting. */
  planarDrag?: PlanarDragSurface;
  autoRotate?: boolean;
  /**
   * Bumped by an embedding surface to re-frame THIS viewport's camera. It exists because the module-level
   * `setThreeDViewportApi` registry holds only the last-mounted viewport: an embed that renders several
   * scenes at once (an experiment studio's grid) would otherwise re-frame whichever one mounted last,
   * which is the wrong tile every time but one.
   */
  fitNonce?: number;
  /**
   * This viewport's identity in the split (`@commandagi/appkit-ui/viewport`). The registry is keyed by
   * it, so the nav cube, the export modal and Sculpt/Paint's camera hand-off act on the FOCUSED pane
   * rather than on whichever one mounted last. Omit it and the instance gets a per-mount id, which is
   * exactly right for a standalone embed.
   */
  paneId?: string;
  /** The camera this pane opens at — how a 2x2 becomes iso · top · front · right rather than four isos. */
  initialView?: ThreeDViewName;
  /**
   * DERIVED annotations to draw — routing crosshairs (c) and simulation field overlays (d).
   *
   * A PROP rather than a store read, and that is the persistence guarantee arriving at the renderer:
   * a derived annotation has no home in `ThreeDDocument`, so the only way one can reach a viewport is
   * from a caller holding a live {@link import("@commandagi/3d-core/derived-annotations").DerivedAnnotationLayer}.
   * A viewport that could read them off the document would be evidence they were saveable.
   */
  derivedAnnotations?: readonly DerivedAnnotation[];
} = {}) {
  const useStore = useDocumentStore();
  const fallbackId = useId();
  const viewportId = paneId ?? fallbackId;
  const initialViewRef = useRef(initialView);
  const hostRef = useRef<HTMLDivElement>(null);
  const ctxRef = useRef<ViewportCtx | null>(null);
  // Kept in a ref so changing the handler never recreates the viewport, and ctx re-creation re-registers.
  const onAtomHoverRef = useRef(onAtomHover);
  onAtomHoverRef.current = onAtomHover;
  const onMoleculeSelectRef = useRef(onMoleculeSelect);
  onMoleculeSelectRef.current = onMoleculeSelect;
  // Read through a ref on every gesture rather than captured at mount: the surface is rebuilt whenever
  // the host's document changes, and a ctx that re-created itself for that would drop the camera.
  const planarFaceRef = useRef({ onPlanarFaceSelect, onPlanarFaceRefusal });
  planarFaceRef.current = { onPlanarFaceSelect, onPlanarFaceRefusal };
  const planarDragRef = useRef(planarDrag);
  planarDragRef.current = planarDrag;
  // Inline dimension editor: set when a dimension label is double-clicked (canvas-relative px + value).
  const [dimEdit, setDimEdit] = useState<{
    id: string;
    value: number;
    x: number;
    y: number;
  } | null>(null);

  const views = useStore((s) => s.doc.views) ?? NO_VIEWS;
  // Save view is a declared operation: its panel asks the name, and it keeps the camera of the focused viewport.
  const saveView = () => {
    useStore.viewport.focus(viewportId);
    openOperationPanel(useStore, "saveView");
  };

  const rebuildResult = useStore((s) => s.rebuildResult);
  const runPose = useStore((s) => s.runPose);
  const selectedSketchRegions = useStore((s) => s.selectedSketchRegions);
  const selFaces = useStore((s) => s.selFaces);
  const selEdges = useStore((s) => s.selEdges);
  const mode = useStore((s) => s.mode);
  const activeSketch = useStore((s) => s.activeSketch);
  const sketchTool = useStore((s) => s.sketchTool);
  const sketchSelection = useStore((s) => s.sketchSelection);
  const pinDraft = useStore((s) => s.pinDraft);
  const includeEdgesPicking = useStore((s) => s.includeEdgesPicking);
  const intersectFacesPicking = useStore((s) => s.intersectFacesPicking);
  const sketchConflict = useStore((s) => s.sketchConflict);
  const doc = useStore((s) => s.doc);
  const display = useStore((s) => s.display);
  const snap = useStore((s) => s.snap);
  const autoConstrain = useStore((s) => s.autoConstrain);
  const polygonSides = useStore((s) => s.sketchPolygonSides);
  const selectedBody = useStore((s) => s.selectedBody);
  const gizmoMode = useStore((s) => s.gizmoMode);
  // While scrubbing the animation timeline the sampled doc (transforms/materials at time t) drives the
  // view; otherwise the authored doc does. The Viewport always renders the EFFECTIVE bodyMeta.
  const sampledDoc = useStore((s) => s.rebuildSampledDoc);
  const effectiveDocument = sampledDoc ?? doc;
  const effectiveMeta = useMemo(() => {
    const targets = [
      ...(rebuildResult?.bodies ?? []).map((body) => ({
        bodyId: body.id,
        featureIds: body.featureIds,
      })),
      ...(rebuildResult?.meshBodies ?? []).map((body) => ({
        bodyId: body.id,
        featureIds: [body.featureId],
      })),
      ...(rebuildResult?.extras ?? []).map((primitive) => ({
        bodyId: primitive.featureId,
        featureIds: [primitive.featureId],
      })),
    ];
    // THE CONDUCTOR'S OWN DECLARATION IS PART OF `BodyMeta`, so it is resolved HERE — before
    // visibility, once, for every reader downstream of this memo (the material the renderer picks at
    // :2334/:2419/:2469, the paint atlas, the visibility pass). Reading `doc.bodyMeta` raw rendered a
    // copper trace in the default material while the MeasurePanel beside it reported copper.
    return applySemanticVisibilityToBodyMeta(
      resolveDocumentBodyMeta(
        // A placed file's bodies look as their file says (its `<body material>`), as every panel reads them.
        withPlacedFiles(effectiveDocument, rebuildResult?.linked),
        targets.map((t) => ({ bodyId: t.bodyId, featureIds: t.featureIds })),
      ),
      effectiveDocument.semanticVisibility,
      targets,
    );
  }, [effectiveDocument.bodyMeta, effectiveDocument.semanticVisibility, rebuildResult]);
  // The density shade colours a body by its engineering material's density (the tables along the search path), not
  // by its look: a body with no grade is grey (docs/engineering.md § a material is a grade).
  const materialTables = useSearchPathMaterials(doc.id);
  const densities = useMemo(() => {
    const out: Record<string, number | null> = {};
    for (const b of rebuildResult?.bodies ?? []) {
      const d = bodyDensity(effectiveDocument, { id: b.id, featureIds: b.featureIds }, materialTables);
      out[b.id] = "densityGCm3" in d ? d.densityGCm3 : null;
    }
    return out;
  }, [effectiveDocument, rebuildResult, materialTables]);
  const semanticSelection = useMemo(() => {
    const query = effectiveDocument.semanticVisibility?.query;
    return query?.groupIds.length
      ? resolveSemanticVisibilityQuery(effectiveDocument.semanticVisibility, query)
      : null;
  }, [effectiveDocument.semanticVisibility]);
  const hiddenSemanticSelection = useMemo(
    () => resolveHiddenSemanticSelection(effectiveDocument.semanticVisibility),
    [effectiveDocument.semanticVisibility],
  );

  useEffect(() => {
    if (!hostRef.current) return;
    let ctx: ViewportCtx;
    try {
      ctx = new ViewportCtx(hostRef.current, useStore, readOnly);
    } catch (e) {
      // No WebGL context could be made: said as a view that cannot be drawn does (`commandagi:viewer-failed`).
      hostRef.current.dispatchEvent(
        new CustomEvent("commandagi:viewer-failed", { bubbles: true, detail: { reason: `the view could not be made: ${(e as Error)?.message ?? e}` } }),
      );
      return;
    }
    ctxRef.current = ctx;
    // The live world acts as the page's principal, in a run of this design (sim/live-world.ts LiveIdentity).
    ctx.setLiveIdentity({ live: () => designRunsRef.current?.live?.() ?? null, agents: (session) => sceneAgentsRef.current?.(session), sink: () => designRunsRef.current?.sink?.() ?? null, recordMedia: (run, unit, channel, media) => {
        const record = designRunsRef.current?.recordMedia;
        if (!record) throw Error("this page records no pictures");
        return record(run, unit, channel, media);
      } });
    // Only arm the atom-hover raycast for consumers that asked for it — every other embed keeps a
    // null handler and the hover path returns immediately.
    if (onAtomHoverRef.current) ctx.setAtomHoverHandler((hit) => onAtomHoverRef.current?.(hit));
    // A body under the pointer is said on the tab's linked selection (docs/regions.md § linked selection).
    ctx.setBodyHoverHandler((bodyId) => {
      const s = useStore.getState();
      const body = bodyId ? renderedBodies(s.rebuildResult).find((b) => b.id === bodyId) : null;
      sayLinked(useStore, "hover", "view", body ? bodyKeys(body, renderedMeta(s.doc, s.rebuildResult?.linked)) : null);
    });
    if (onMoleculeSelectRef.current)
      ctx.setMoleculeSelectHandler((pick) => onMoleculeSelectRef.current?.(pick));
    ctx.setPlanarDragSurface(() => planarDragRef.current ?? null);
    ctx.planarFaceHandlers = () => planarFaceRef.current;
    useStore.viewport.register(viewportId, ctx as unknown as ThreeDViewportApi);
    // The pane's opening camera, applied once at mount. NOT an effect on `initialView`: after the first
    // frame the camera belongs to the user, and re-applying a prop they have since orbited away from is
    // the same class of bug as a controlled input that resets itself.
    if (initialViewRef.current) {
      try {
        (ctx as unknown as ThreeDViewportApi).setView(initialViewRef.current);
      } catch {
        /* a camera preset is never worth failing a mount over */
      }
    }
    return () => {
      useStore.viewport.register(viewportId, null);
      ctx.dispose();
    };
  }, [readOnly, viewportId]);

  useEffect(() => {
    ctxRef.current?.setSelectedMolecule(selectedMolecule);
  }, [selectedMolecule]);

  const armedVertices = useStore((s) => !!s.armedPick?.takeVertex);
  useEffect(() => {
    ctxRef.current?.setArmedVertices(armedVertices);
  }, [armedVertices]);

  // Skip the initial mount: the ctx already auto-frames its content, and re-framing on top of that would
  // fight a camera the embed may have restored.
  const fitNonceRef = useRef(fitNonce);
  useEffect(() => {
    if (fitNonce === fitNonceRef.current) return;
    fitNonceRef.current = fitNonce;
    ctxRef.current?.fit();
  }, [fitNonce]);

  // The live preview of an operation's panel, while its document is the one on screen.
  const featurePreview = useStore((s) => (s.featurePreview && s.featurePreview.doc === s.doc ? s.featurePreview : null));
  useEffect(() => {
    ctxRef.current?.setFeaturePreview(featurePreview);
  }, [featurePreview]);

  useEffect(() => {
    ctxRef.current?.setMeta(effectiveMeta);
    ctxRef.current?.setResult(rebuildResult);
    // A sampled pose must not dispose/recreate geometry (or its live simulation) each frame.
    // Authored metadata edits still refresh materials through this normal rebuild projection.
  }, [rebuildResult, doc.bodyMeta, doc.semanticVisibility]);

  // The others' selections in this file (docs/sync.md § multiplayer), outlined after the rebuild above has made the
  // meshes they name.
  const peers = usePeerSelections();
  const outlineBodies = useMemo(
    () => [
      ...(rebuildResult?.bodies ?? []).map((b) => ({ id: b.id, featureIds: b.featureIds })),
      ...(rebuildResult?.meshBodies ?? []).map((b) => ({ id: b.id, featureIds: [b.featureId] })),
    ],
    [rebuildResult],
  );
  useEffect(() => {
    ctxRef.current?.setPeerOutlines(peerOutlines(peers, outlineBodies));
  }, [peers, outlineBodies, doc.bodyMeta, doc.semanticVisibility, readOnly, viewportId]);

  // The tab's linked selection (docs/regions.md § linked selection): the bodies a BOM line or a sheet row names, outlined
  // after the rebuild has made them. What this view picked itself is its own selection outline already.
  const linked = useStore((s) => s.linked);
  useEffect(() => {
    const meta = renderedMeta(doc, rebuildResult?.linked);
    const me = linkedName(useStore);
    const picked = linked.selectedFrom === me ? [] : bodiesNamed(outlineBodies, meta, linked.selected);
    const pointed = linked.hoveredFrom === me ? [] : bodiesNamed(outlineBodies, meta, linked.hovered);
    ctxRef.current?.setLinkedBodies(picked, pointed.filter((id) => !picked.includes(id)));
  }, [linked, outlineBodies, doc.bodyMeta, rebuildResult, useStore]);

  // What each body drawn is (`@commandagi/3d-core/result-contract`): a body drawn before its build (provisional), one
  // whose build has not answered (pending) and one whose build failed are tinted, after the rebuild has made them. In
  // the commit that takes the answer (a layout effect), so the frame that draws the exact build draws no tint: as a
  // passive effect it ran 7 to 23 ms after the answer, and more than 50 ms on a loaded page (2026-11-23).
  const results = useStore((s) => s.results);
  useLayoutEffect(() => {
    const marks: { id: string; state: ResultMark }[] = [];
    for (const { id } of outlineBodies) {
      const { state, how } = shownState(results, id);
      if (state === "provisional" && how === "draft") marks.push({ id, state: "draft" });
      else if (state === "provisional" && how !== "kept") marks.push({ id, state });
      else if (state === "lastGood") marks.push({ id, state });
      else if (state === "pending" || state === "failed") marks.push({ id, state });
      else if (state === "display") marks.push({ id, state: "failed" });
    }
    ctxRef.current?.setResultMarks(marks);
  }, [results, outlineBodies]);

  useEffect(() => {
    ctxRef.current?.setAnimationPreview(sampledDoc);
  }, [sampledDoc, rebuildResult, doc.bodyMeta, doc.semanticVisibility]);

  // A RUN's recorded instant. Keyed on `rebuildResult` as well as the pose, because a rebuild
  // replaces every mesh the pose was applied to — and the pose reaches the viewport through the STORE
  // rather than through a direct call for the same reason `setResult` does: the run is opened by the
  // loader before this component has necessarily mounted, and a call into a viewport that does not
  // exist yet is a run that silently renders at rest.
  useEffect(() => {
    ctxRef.current?.setRunPose(runPose);
  }, [runPose, rebuildResult]);

  useEffect(() => {
    ctxRef.current?.setSemanticSelection(semanticSelection, hiddenSemanticSelection);
  }, [hiddenSemanticSelection, semanticSelection]);

  useEffect(() => {
    ctxRef.current?.setDisplayState(display, effectiveMeta, densities);
  }, [display, effectiveMeta, densities]);
  // A cloth's fabric is a row of the tables along the search path, or of the shipped tables (fabrics.csv).
  const clothMaterials = useClothMaterials(doc.id);
  useEffect(() => {
    ctxRef.current?.setSimMaterials(clothMaterials);
  }, [clothMaterials]);

  // The backdrop is the document's (its code says `<slot name="backdrop" …/>`), else the view's default; an image
  // the person uploaded is a view choice over either.
  const docBackdrop = doc.backdrop;
  useEffect(() => {
    const id = display.background === "custom" ? "custom" : (docBackdrop ?? display.background);
    ctxRef.current?.setBackdrop(id, display.backgroundImage);
  }, [docBackdrop, display.background, display.backgroundImage]);

  useEffect(() => {
    ctxRef.current?.setAutoRotate(autoRotate);
  }, [autoRotate]);

  // A georeferenced document stands on streamed ground (./terrainLayer). Keyed on the place, not the object: a save
  // that rewrites the environment is not a move.
  // A file that places another's scene (a walk file, docs/fpv-walker.md) stands where it stands: the placed scene's
  // environment comes with it (world/placed-scenes.js), read once the placed file has.
  const partGeomCache = useStore((s) => s.partGeomCache);
  const environment = useMemo(() => doc.environment ?? ctxRef.current?.placedEnvironment() ?? undefined, [doc, partGeomCache]);
  const georeference = environment?.georeference ?? null;
  // The instant and the air column (`environment.solar`) decide the sky: a change to either rebuilds it.
  const solar = environment?.solar ?? null;
  // The captured places it draws as splats (`<capture>`), read by refs from the document through the host.
  const captures = doc.captures ?? null;
  const placeKey = georeference ? JSON.stringify([georeference, solar, captures]) : "";
  useEffect(() => {
    const readRef = useStore.hostBridge.get()?.readRef ?? (async () => null);
    ctxRef.current?.setGround(georeference, solar, { captures: captures ?? [], readRef });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeKey, readOnly, viewportId]);
  // The aircraft of the runs beside the document that fly in its frame (./flightLayer), read through the host's
  // `designRuns`. The host hands a new object on each render, so the source reads the latest through a ref.
  const designRuns = useThreeDHostIfAny()?.designRuns;
  const designRunsRef = useRef(designRuns);
  designRunsRef.current = designRuns;
  const sceneAgents = useThreeDHostIfAny()?.sceneAgents;
  const sceneAgentsRef = useRef(sceneAgents);
  sceneAgentsRef.current = sceneAgents;
  const readsFlights = !!(designRuns?.flights && designRuns.model);
  const flightSource = useMemo<FlightSource | null>(
    () =>
      readsFlights
        ? {
            flights: () => designRunsRef.current?.flights?.() ?? Promise.resolve([]),
            load: (id) => designRunsRef.current?.load(id) ?? Promise.resolve(null),
            model: (device) => designRunsRef.current?.model?.(device) ?? Promise.resolve({ problem: "no host reads models here" }),
          }
        : null,
    [readsFlights],
  );
  useEffect(() => {
    ctxRef.current?.setFlightSource(georeference ? flightSource : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flightSource, placeKey, viewportId]);
  const flightReplay = useStore((s) => s.flightReplay);
  useEffect(() => {
    ctxRef.current?.setFlightReplay(flightReplay);
  }, [flightReplay, placeKey, viewportId]);
  // The design's units (./unitLayer): its own and those of the documents it places, their models read through the host,
  // posed by the open run's frame.
  const readsModels = !!designRuns?.model;
  const unitSource = useMemo<UnitModelSource | null>(
    () => (readsModels ? { model: (device, options) => designRunsRef.current?.model?.(device, options) ?? Promise.resolve({ problem: "no host reads models here" }), read: (ref) => designRunsRef.current?.read?.(ref) ?? Promise.resolve(null) } : null),
    [readsModels],
  );
  useEffect(() => {
    ctxRef.current?.setUnitSource(unitSource);
  }, [unitSource, viewportId]);
  const placedFiles = useStore((s) => s.partGeomCache);
  // The world whose model this design is (a world.tsx beside it that names it): its units are drawn where it places
  // them, and a run of the world poses them.
  const readsWorld = !!designRuns?.world;
  const [modelWorld, setModelWorld] = useState<WorldOfModel | null>(null);
  useEffect(() => {
    let live = true;
    if (!readsWorld) setModelWorld(null);
    else designRunsRef.current?.world?.().then((w) => live && setModelWorld(w), () => live && setModelWorld(null));
    return () => {
      live = false;
    };
  }, [readsWorld]);
  const units = useMemo(() => withWorldUnits(designUnits(doc, placedFiles), modelWorld), [doc.placements, doc.features, placedFiles, modelWorld]);
  // The declared scene's people, standing where they are placed until a live world plays them.
  const sceneRobots = (doc as { scene?: { robots?: unknown } }).scene?.robots;
  useEffect(() => {
    ctxRef.current?.syncRestPeople();
  }, [sceneRobots, unitSource, viewportId]);
  useEffect(() => {
    ctxRef.current?.setUnits(units);
  }, [units, unitSource, viewportId]);
  // The light of a lit interior (docs/formats.md § a lit interior): the design's and its placed documents'.
  const lighting = useMemo(() => placedLighting(doc, placedFiles), [doc.lighting, doc.features, placedFiles]);
  useEffect(() => {
    ctxRef.current?.setInteriorLighting(lighting);
  }, [lighting, viewportId]);
  const runFrame = useStore((s) => s.runFrame);
  useEffect(() => {
    ctxRef.current?.setUnitFrame(runFrame);
  }, [runFrame, unitSource, viewportId]);
  const trackReplay = useStore((s) => s.trackReplay);
  useEffect(() => {
    ctxRef.current?.setTrackReplay(trackReplay);
  }, [trackReplay, placeKey, viewportId]);
  // The wind roughens the streamed ground's water: the document's bulk flow, which the weather stream writes.
  const flow = doc.environment?.bulkFlowMps;
  const windMps = flow ? Math.hypot(flow[0], flow[1]) : 0;
  const windFrom = doc.environment?.provenance?.source ?? (flow ? "environment.bulkFlowMps" : "no wind given: a calm sea");
  const [windEast, windNorth] = flow ? [flow[0], flow[1]] : [1, 0];
  useEffect(() => {
    ctxRef.current?.setGroundWind(windMps, windFrom, [windEast, windNorth]);
  }, [windMps, windFrom, windEast, windNorth, placeKey, viewportId]);
  // The sky's clouds: the cover the weather stream writes on the document (`worldObservations`), for the hour it read.
  const clouds = cloudCoverOfDocument(doc as Parameters<typeof cloudCoverOfDocument>[0]);
  const cloudsKey = JSON.stringify(clouds);
  useEffect(() => {
    ctxRef.current?.setGroundClouds(clouds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cloudsKey, placeKey, viewportId]);

  // The wire tool takes the viewport's clicks: the move gizmo is hidden while it is on.
  const wiring = useStore((s) => !!s.rodTool);
  useEffect(() => {
    ctxRef.current?.updateGizmo();
    // selFaces is a dep so picking a face on an untransformed body re-anchors the triad onto that face.
  }, [selectedBody, selFaces, gizmoMode, mode, rebuildResult, snap, wiring]);

  // The design checks' findings: the one hovered or chosen in the checks tab strongly; while the tab is open, every
  // other one lightly. A report of another document draws nothing.
  const checks = useStore((s) => s.checks);
  const checkFocus = useStore((s) => s.checkFocus);
  const rightTab = useStore((s) => s.rightTab);
  const interferenceMarks = useStore((s) => s.interferenceMarks);
  useEffect(() => {
    const report = checks.doc === doc ? checks.report : null;
    const pair = rightTab === "checks" ? interferenceMarks : [];
    ctxRef.current?.setFindingMarks([...findingMarks(report, checkFocus, rightTab === "checks"), ...pair]);
  }, [checks, checkFocus, rightTab, doc, interferenceMarks]);

  // What changed since another version: painted while the changes tab is open, on the document it was asked for.
  const changes = useStore((s) => s.changes);
  useEffect(() => {
    const shown = rightTab === "changes" && changes.doc === doc && changes.answer?.marks;
    ctxRef.current?.setChangeMarks(shown ? changes.answer!.marks! : { faces: [], points: [] });
  }, [changes, rightTab, doc]);

  useEffect(() => {
    ctxRef.current?.setSelection(selFaces, selEdges);
    ctxRef.current?.highlightSketchRegions();
    // `selectedBody` + `mode` drive the whole-body outline; `rebuildResult` re-anchors it after a rebuild.
  }, [selFaces, selEdges, selectedBody, selectedSketchRegions, mode, rebuildResult]);

  // Skeletal animation: re-anchor the pose gizmo when pose mode / the selected bone / ragdoll changes.
  const poseMode = useStore((s) => s.poseMode);
  const selectedBone = useStore((s) => s.selectedBone);
  const ragdollActive = useStore((s) => s.ragdollActive);
  useEffect(() => {
    ctxRef.current?.updateGizmo();
  }, [poseMode, selectedBone, ragdollActive]);

  // While arming a sketch, surface the base datum planes in 3D (pickable); clear them otherwise.
  const pickingSketchPlane = useStore((s) => s.pickingSketchPlane);
  useEffect(() => {
    ctxRef.current?.setSketchPickPlanes(
      // The base planes and the construction planes the last build placed (a datum plane feature's id names both).
      pickingSketchPlane ? [...Object.values(doc.planes ?? {}), ...Object.values(rebuildResult?.datums ?? {}).filter((d) => !doc.planes?.[d.id])] : null,
    );
  }, [pickingSketchPlane, doc.planes, rebuildResult]);

  // Project the document's decals (text / image / vector paint) onto bodies in object mode too.
  const decals = useStore((s) => s.doc.decals);
  useEffect(() => {
    ctxRef.current?.setDecals(decals ?? []);
  }, [decals, rebuildResult]);

  const sceneSource = useStore((s) => s.sceneTargetSource);
  const scenePreview = useStore((s) => s.sceneTargetPreview);
  const sceneSelection = useStore((s) => s.sceneConstraintSelection);
  useEffect(() => {
    ctxRef.current?.setSceneConstraints();
  }, [doc, sceneSource, scenePreview, sceneSelection]);

  // GD&T / dimensions & annotations layer — redraw whenever annotations change or the geometry rebuilds
  // (so a moved face carries its dimension). Anchors re-resolve against the live rebuild.
  const annotations = useStore((s) => s.doc.annotations);
  useEffect(() => {
    ctxRef.current?.setAnnotations(annotations ?? []);
  }, [annotations, rebuildResult]);

  // DERIVED annotations — redrawn whenever the caller's list changes OR the geometry rebuilds, which
  // is what "driven by the diff, not by a manual refresh" means at this end of the wire. The list
  // comes from a producer that recomputes it; nothing here caches one, and nothing here can save one.
  useEffect(() => {
    ctxRef.current?.setDerivedAnnotations(derivedAnnotations ?? []);
  }, [derivedAnnotations, rebuildResult]);

  // Live-edit game loop: reconcile the always-on/animation dynamics + emitter gizmos whenever dynamics
  // config (per-family activation, sources), the geometry (rebuildResult), or the animation-play state
  // changes. The ctx builds/steps the SimWorld every frame while a family is live for the current phase,
  // and refreshes the draggable source handles.
  const dynamics = useStore((s) => s.doc.dynamics);
  // The viewer's physics switch of this session (store physicsSession): a change reconciles the world as an edit would.
  const physicsSession = useStore((s) => s.physicsSession);
  const animPlaying = useStore((s) => s.animPlaying);
  // Touch runs the rods live while it is on (ViewportCtx.liveDynamics): entering or leaving it reconciles the world too.
  const domainMode = useStore((s) => s.domainMode);
  useEffect(() => {
    ctxRef.current?.syncDynamics();
  }, [dynamics, physicsSession, rebuildResult, animPlaying, domainMode]);

  // Bridge the viewport's double-click-a-dimension gesture to the inline editor overlay below.
  useEffect(() => {
    ctxRef.current?.setDimEditHandler((info) => setDimEdit(info));
    return () => ctxRef.current?.setDimEditHandler(null);
  }, []);
  // Any change to the sketch (re-solve) or leaving sketch mode dismisses a stale inline editor.
  useEffect(() => {
    if (mode !== "sketch") setDimEdit(null);
  }, [mode]);

  // Feed the live sketch interaction context to the 3D scene.
  //
  // THE FRAME HAS TWO SOURCES AND THE ORDER MATTERS. The rebuild's entry is preferred: for a sketch
  // mounted on a face it is the live face, not the signature captured when the sketch was placed. But
  // it must not be REQUIRED, and that is the fix for "I pick the line tool, I click, nothing happens".
  // Since OCCT moved off the client the rebuild that produces that entry can be a round trip to the CAD
  // service away — sub-second warm, ~a minute cold — and `startSketch()` commits the feature well before
  // it lands. Gating `active` on the entry meant every click in that window was swallowed in silence,
  // with a viewport that looked completely alive. `documentPlaneFrame` answers from the document itself
  // (a datum plane IS an origin + normal + x-axis; a face reference carries its captured signature), so
  // the sketch is drawable the moment it exists and the rebuild only ever sharpens it.
  useEffect(() => {
    const ctx = ctxRef.current;
    if (!ctx) return;
    const info =
      activeSketch && rebuildResult ? rebuildResult.sketches.get(activeSketch) : undefined;
    const feat = activeSketch ? doc.features[activeSketch] : undefined;
    const sketch = feat && feat.type === "sketch" ? feat.sketch : null;
    // An UNWRAPPED sketch has no single frame, so there is nothing to project the cursor onto and
    // sketching it interactively is not offered — `sketchFrameOrNull` says so instead of handing
    // over one chart's frame, and the pre-rebuild source is only consulted when the rebuild has no
    // entry at all (`documentPlaneFrame` refuses an unwrap by name, so it must not be reached for one).
    const frame = info
      ? sketchFrameOrNull(info)
      : feat && feat.type === "sketch" && feat.plane?.type !== "unwrap"
        ? documentPlaneFrame(doc, feat.plane)
        : null;
    ctx.setSketchContext({
      active: mode === "sketch" && !!frame && !!sketch,
      featureId: activeSketch,
      frame,
      sketch,
      tool: sketchTool,
      selection: sketchSelection,
      polygonSides,
      snap,
      autoConstrain,
      // Including edges one by one is an edge pick as a pin's is: each click on a model edge, to `includeEdgeInSketch`.
      pinKind: pinDraft ? pinDraft.kind : includeEdgesPicking ? "edge" : intersectFacesPicking ? "face" : null,
      conflict: sketchConflict ? { constraints: sketchConflict.with, entities: sketchConflict.entities } : null,
    });
  }, [
    sketchConflict,
    mode,
    activeSketch,
    sketchTool,
    sketchSelection,
    doc,
    rebuildResult,
    snap,
    autoConstrain,
    // A side count changed in the options bar applies to the next polygon, so it re-arms the context.
    polygonSides,
    pinDraft,
    includeEdgesPicking,
    intersectFacesPicking,
  ]);

  return (
    <div ref={hostRef} style={PRESENT ? { position: "fixed", inset: 0, zIndex: 1000 } : { position: "absolute", inset: 0 }}>
      {/* Top-right nav cube (drag to orbit, click a face to snap) + a view dropdown — replaces the old
          row of view buttons. The cube reads the live camera each frame via the viewport API registry. */}
      {display.showViewCube !== false && !PRESENT && (
        <ViewCube
          // THIS pane's cube drives THIS pane's camera. See ViewCube's `viewportId` note: resolved
          // through the focused pane instead, a 2x2 rendered four cubes that all showed and orbited
          // the same camera.
          viewportId={viewportId}
          views={views}
          onSaveView={saveView}
          onApplyView={(v) => applyNamedView(ctxRef.current, v)}
          onDeleteView={(i) => useStore.getState().deleteView(i)}
        />
      )}
      {!PRESENT && dimEdit && <DimensionInput edit={dimEdit} onClose={() => setDimEdit(null)} />}
      {!PRESENT && !readOnly && <CurveHandles ctxRef={ctxRef} />}
      {!PRESENT && <MatrixStatusBar read={() => ctxRef.current?.matrixStatus() ?? null} />}
    </div>
  );
}

/**
 * Presentation (`?present` in the page's address, the workbench's own flag: docs/namespace.md, presentation): the view
 * fills the window over the shell, its panes and its notices, with nothing drawn over it (no view cube, handles or
 * status bar), for pictures of what a design shows (scripts/workbench/capture-factory.mjs). Nothing else changes: the
 * app's tools still work by their elements.
 */
const PRESENT = typeof location !== "undefined" && new URLSearchParams(location.search).has("present");
// A pane is a size container (`container-type: inline-size`, for its container queries) and an app's host contains its
// layout (`contain: layout`); either is the containing block of a fixed element in it, and the view filled only its
// pane, beside the shell's sidebar. Presenting, neither contains.
if (PRESENT && typeof document !== "undefined") {
  const style = document.createElement("style");
  style.textContent = ".pane, .cagi-app { container-type: normal !important; contain: none !important; }";
  document.head.append(style);
}

/**
 * A dragged handle's point on the grid of `size`: each world coordinate rounded to it, except the one the view looks
 * along (the drag plane holds it, so a drag in the Right view keeps x). An oblique view rounds all three.
 */
function snapOnViewPlane(p: Vec3, toViewer: Vec3, size: number): Vec3 {
  const l = Math.hypot(toViewer[0], toViewer[1], toViewer[2]) || 1;
  return p.map((v, i) => (Math.abs(toViewer[i]! / l) > 0.999 ? v : Math.round(v / size) * size)) as Vec3;
}

/** One draggable thing of a curve: a point it passes through, or the end of a spline's end tangent. */
type CurveGrip = { kind: "point"; index: number } | { kind: "startTangent" } | { kind: "endTangent" };

/**
 * THE HANDLES OF A SELECTED CURVE: one per point of a spline or a polyline, and one at the tip of each end tangent a
 * spline has. A handle is dragged on the plane through it that faces the camera; the drag is a preview, and its end
 * is one edit of the feature's fields (`updateFeature`, the properties panel's write), so the code file changes once
 * per gesture. A tangent counts as a direction only, so its tip is drawn at a fixed share of the curve's size.
 */
function CurveHandles({ ctxRef }: { ctxRef: { current: ViewportCtx | null } }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.viewport");
  // While a sketch on a curve's start plane is drawn, that curve's handles stay as marks (they take no pointer): they
  // show where the curve starts and which way it goes.
  const passive = useStore((s) => s.mode === "sketch");
  const curve = useStore((s) => {
    const sketch = s.mode === "sketch" && s.activeSketch ? s.doc.features[s.activeSketch] : undefined;
    const on = sketch?.type === "sketch" && sketch.plane?.type === "datum" ? sketch.plane.plane : undefined;
    const id = s.mode === "sketch" ? on : s.selectedFeature;
    const f = id ? s.doc.features[id] : undefined;
    return f?.type === "curve" && f.kind !== "helix" && Array.isArray(f.points) ? f : null;
  });
  const [drag, setDrag] = useState<{ grip: CurveGrip; at: Vec3; pointer: number } | null>(null);
  // Grid snap is the gizmo's (the view bar's Snap): one setting, one grid size.
  const grid = useStore((s) => (s.snap.enabled && s.snap.grid && s.snap.gridSize > 0 ? s.snap.gridSize : 0));
  const [, setFrame] = useState(0);
  // The camera moves without telling React: the handles follow it each frame while a curve is selected.
  useEffect(() => {
    if (!curve) return;
    let raf = 0;
    const tick = () => {
      setFrame((n) => (n + 1) % 1_000_000);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [curve]);
  const ctx = ctxRef.current;
  if (!curve || !ctx) return null;
  const points = (curve.points ?? []) as Vec3[];
  if (points.length === 0) return null;
  const size = Math.max(1e-6, ...points.flatMap((a) => points.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]))));
  const reach = size * 0.2;
  const tip = (from: Vec3, d: Vec3): Vec3 => {
    const l = Math.hypot(d[0], d[1], d[2]) || 1;
    return [from[0] + (d[0] / l) * reach, from[1] + (d[1] / l) * reach, from[2] + (d[2] / l) * reach];
  };
  const last = points.length - 1;
  const grips: { grip: CurveGrip; at: Vec3; anchor?: Vec3; label: string }[] = points.map((p, index) => ({
    grip: { kind: "point", index },
    at: p,
    label: t("curve.point", { index: index + 1, curve: curve.name }),
  }));
  if (curve.kind !== "polyline" && curve.startTangent && curve.endTangent) {
    grips.push({ grip: { kind: "startTangent" }, at: tip(points[0]!, curve.startTangent), anchor: points[0], label: t("curve.startTangent", { curve: curve.name }) });
    grips.push({ grip: { kind: "endTangent" }, at: tip(points[last]!, curve.endTangent), anchor: points[last], label: t("curve.endTangent", { curve: curve.name }) });
  }
  const same = (a: CurveGrip, b: CurveGrip) => a.kind === b.kind && (a.kind !== "point" || a.index === (b as { index: number }).index);
  const round = (p: Vec3): Vec3 => p.map((v) => Math.round(v * 100) / 100) as Vec3;
  const commit = (grip: CurveGrip, at: Vec3) => {
    const write = useStore.getState().updateFeature;
    if (grip.kind === "point") write(curve.id, { points: points.map((p, i) => (i === grip.index ? round(at) : p)) });
    else {
      const anchor = grip.kind === "startTangent" ? points[0]! : points[last]!;
      const d = round([at[0] - anchor[0], at[1] - anchor[1], at[2] - anchor[2]]);
      if (Math.hypot(...d) > 1e-9) write(curve.id, { [grip.kind]: d });
    }
  };
  const lines: { a: { x: number; y: number }; b: { x: number; y: number } }[] = [];
  const shown = grips.map((g) => {
    const at = drag && same(drag.grip, g.grip) ? drag.at : g.at;
    const s = ctx.screenOf(at);
    const anchor = g.anchor ? ctx.screenOf(g.anchor) : null;
    if (s && anchor) lines.push({ a: anchor, b: s });
    return { ...g, origin: g.at, at, s };
  });
  return (
    <div className={`threed-curve-handles${passive ? " threed-curve-handles-passive" : ""}`} data-curve={curve.id}>
      <svg className="threed-curve-tangents" aria-hidden="true">
        {lines.map((l, i) => (
          <line key={i} x1={l.a.x} y1={l.a.y} x2={l.b.x} y2={l.b.y} />
        ))}
      </svg>
      {shown.map(
        (g) =>
          g.s && (
            <button
              key={g.grip.kind === "point" ? `p${g.grip.index}` : g.grip.kind}
              type="button"
              className={`threed-curve-handle${g.grip.kind === "point" ? "" : " threed-curve-handle-tangent"}`}
              aria-label={g.label}
              title={g.label}
              disabled={passive}
              tabIndex={passive ? -1 : undefined}
              data-curve-grip={g.grip.kind === "point" ? `point-${g.grip.index}` : g.grip.kind}
              data-at={JSON.stringify(round(g.at))}
              style={{ left: g.s.x, top: g.s.y }}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                setDrag({ grip: g.grip, at: g.at, pointer: e.pointerId });
              }}
              onPointerMove={(e) => {
                if (!drag || drag.pointer !== e.pointerId || !same(drag.grip, g.grip)) return;
                const p = ctx.pointOnViewPlane(e.clientX, e.clientY, drag.at);
                if (p) setDrag({ ...drag, at: grid ? snapOnViewPlane(p, ctx.getViewVectors().toViewer, grid) : p });
              }}
              onPointerUp={(e) => {
                if (!drag || drag.pointer !== e.pointerId) return;
                setDrag(null);
                if (Math.hypot(drag.at[0] - g.origin[0], drag.at[1] - g.origin[1], drag.at[2] - g.origin[2]) > 1e-9) commit(drag.grip, drag.at);
              }}
              onPointerCancel={() => setDrag(null)}
            />
          ),
      )}
    </div>
  );
}

/**
 * The inline value editor of a sketch dimension, on its label in the canvas: opened by a double-click on the label, or
 * by adding a dimension. An angle is typed in degrees (stored in radians). A length or a radius is positive; a
 * horizontal or vertical distance and an angle are signed, as they are measured.
 */
function DimensionInput({ edit, onClose }: { edit: { id: string; value: number; x: number; y: number }; onClose: () => void }) {
  const useStore = useDocumentStore();
  const t = useTranslations("editors.3d-design.viewport");
  const kind = useStore((s) => {
    const f = s.activeSketch ? s.doc.features[s.activeSketch] : undefined;
    return f?.type === "sketch" ? f.sketch.constraints[edit.id]?.kind : undefined;
  });
  // What the dimension reads now: the parameter or expression that drives it, else its number.
  const text = useStore((s) => (s.activeSketch ? fieldText(s.doc, s.activeSketch, `sketch.constraints.${edit.id}.value`) : undefined));
  const [problem, setProblem] = useState<string | null>(null);
  const angle = kind === "angle" || kind === "axisAngle";
  const shown = angle ? (edit.value * 180) / Math.PI : Math.abs(edit.value);
  const done = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  // It closes on Enter, Escape or a press anywhere else, never on a blur alone: the press that opened it (a
  // double-click on the label) can move the focus after the box appears, and a box that closes then never opens.
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const el = input.current;
      if (!el || e.target === el || done.current) return;
      done.current = true;
      commit(el);
      onClose();
    };
    addEventListener("pointerdown", away, true);
    return () => removeEventListener("pointerdown", away, true);
  });
  // A value, a unit, a parameter, an expression or `name = value` (`setSketchDimensionText`). A text that gives no
  // value keeps the box open and says why; Escape leaves the dimension as it was.
  const commit = (el: HTMLInputElement): boolean => {
    const typed = el.value.trim();
    if (typed === "" || typed === (text ?? String(Number(shown.toFixed(6))))) return true;
    const why = useStore.getState().setSketchDimensionText(edit.id, typed);
    setProblem(why);
    return why === null;
  };
  return (
    <input
      key={edit.id}
      ref={input}
      autoFocus
      type="text"
      inputMode="decimal"
      spellCheck={false}
      className="threed-dim-input"
      aria-label={angle ? t("dimension.angle") : t("dimension.length")}
      aria-invalid={problem ? true : undefined}
      title={problem ?? undefined}
      data-dimension={edit.id}
      defaultValue={text ?? Number(shown.toFixed(6))}
      style={{ left: edit.x, top: edit.y }}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          if (commit(e.currentTarget)) {
            done.current = true;
            onClose();
          }
        } else if (e.key === "Escape") {
          done.current = true;
          onClose();
        }
      }}
      onBlur={(e) => {
        // A changed value is kept when the focus leaves; the box stays until a press elsewhere closes it.
        if (!done.current) commit(e.currentTarget);
      }}
    />
  );
}

interface CameraState {
  target: [number, number, number];
  radius: number;
  theta: number;
  phi: number;
}

const NO_VIEWS: readonly NamedView[] = [];

/**
 * A saved view applied: a view with no ride frees the camera first (else a ride would move it off the view at once),
 * then takes its camera; a view that keeps a ride takes its camera and rides from there, so the camera glides onto the
 * thing it names. A thing not drawn now is said on the view's screen.
 */
function applyNamedView(vp: { applyCameraState(s: NamedView["camera"]): void } | null | undefined, v: NamedView): void {
  if (!vp) return;
  const send = (detail: unknown) => window.dispatchEvent(new CustomEvent(VIEWER_CAMERA_EVENT, { detail }));
  if (!v.ride) send({ mode: "free" });
  vp.applyCameraState(v.camera);
  if (v.ride) send({ mode: "ride", target: v.ride.target, view: v.ride.view });
}
const SKETCH_PLANE_HALF = 150;
const POINT_PX_TOL = 9;

/** Parameter subdivisions used to draw an edge with no closed form (B-spline, Bezier, conic, offset). */
const FREEFORM_EDGE_SEGMENTS = 48;

/**
 * WHICH SNAP, said in colour and size — the marker carries no words (the readout beside it is numeric
 * on purpose, and tested to stay that way), so the hue IS the message.
 *
 * Seven distinguishable hues rather than a "model" family sharing one. Grouping by provenance is the
 * tidier idea and the wrong one: at the moment of the click what matters is not "did this come from
 * the solid" but WHICH point it is, because landing on a hole's centre when you were reaching for its
 * rim is the error, and four shades of amber under a cursor do not tell you which one you got.
 *
 * `modelEdge` is drawn smaller because it is the weakest claim on screen — a point sliding along an
 * edge is available almost everywhere near the model, where every other snap names one exact place.
 */
const SNAP_COLORS: Record<string, number> = {
  endpoint: 0x4ad48a, // green — the sketch's own points
  midpoint: 0x4adcff, // cyan
  grid: 0xffcc44, // yellow
  modelVertex: 0xff8c42, // orange — a corner of the solid
  modelCenter: 0xe879f9, // magenta — a hole / circular edge centre
  modelMidpoint: 0xa78bfa, // violet
  modelEdge: 0xe2e8f0, // near-white, and smaller
  modelPierce: 0xef4444, // red — where an edge passes THROUGH the plane, not a shadow of one
};
const SNAP_SIZES: Record<string, number> = { modelEdge: 9 };
const SNAP_SIZE_DEFAULT = 12;

/** Tools that EDIT existing geometry rather than place a new point — no snap, no ghost. */
const MODIFY_TOOLS = new Set(["select", "trim", "extend", "split", "break", "divide", "blend"]);
/**
 * Tools whose next click names an EXISTING entity, and which therefore get a hover highlight. A draw
 * tool is deliberately absent: highlighting whatever lies under a point you are about to create claims
 * you are acting on it. Snapping is how a draw tool says it noticed something, in its own colour.
 */
const ENTITY_TOOLS = new Set([
  "select",
  "trim",
  "extend",
  "split",
  "break",
  "divide",
  "blend",
  "fillet",
  "chamfer",
  "dimension",
]);

class ViewportCtx {
  private host: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private orthoCamera: THREE.OrthographicCamera;
  private activeCamera: THREE.Camera;
  private grid: THREE.Object3D;
  private axes: THREE.Object3D;
  private raycaster = new THREE.Raycaster();
  private cameraSubs = new Set<() => void>();
  /** The bodies' draws, batched (./drawBatches); built again once the bodies stop changing for {@link BATCH_SETTLE_MS}. */
  private batches = new DrawBatches();
  private batchesDueAt = 0;
  // Pixel resolution fed to fat (LineMaterial) sketch lines so their pixel widths render correctly; kept
  // in sync with the canvas on resize. `sketchLineMats` are the live fat-line materials to update.
  private lineRes = new THREE.Vector2(1, 1);
  private sketchLineMats: LineMaterial[] = [];
  /**
   * The same, for the PREVIEW group. A separate list because the two are disposed on different clocks:
   * the preview repaints on every pointer move, so its materials would otherwise pile up as dead refs
   * in `sketchLineMats` — a leak the resize handler would then walk on every resize, writing to
   * materials whose objects were disposed thousands of moves ago.
   */
  private previewLineMats: LineMaterial[] = [];
  /**
   * The same again, for the STATIC sketch layer. Third list for the same reason: that layer is rebuilt
   * whenever the document rebuilds or the active sketch changes, on a clock of its own, so sharing
   * `sketchLineMats` would leave the resize handler writing to materials the interact layer had
   * already dropped.
   */
  private staticSketchMats: LineMaterial[] = [];
  private bodyGroup = new THREE.Group();
  // Non-OCC generated/imported triangle-mesh bodies (meshBody features) — drawn straight from rebuild,
  // no B-rep, no edges. Kept in its own group so it clears/rebuilds independently of the B-rep bodies.
  private meshBodyGroup = new THREE.Group();
  // Kernel-free captured/volumetric primitives (point clouds, gaussian-splat volumes, skeletons, scalar
  // volumes). Built via ./primitives; some (splats) need a per-frame camera-sorted update.
  private extraGroup = new THREE.Group();
  private extraBuilts: BuiltPrimitive[] = [];
  private display: DisplayState = {
    showGrid: true,
    showEdges: true,
    ortho: false,
    shadeMode: "material",
    field: DEFAULT_FIELD,
    section: { enabled: false, plane: "XY", position: 0, flip: false },
    explode: 0,
  };
  private bodyMeta: Record<string, BodyMeta> = {};
  /** Each body's engineering density (g/cm³), null with no grade: the density shade's colour. */
  private densities: Record<string, number | null> = {};
  private animationPlacement = new AnimationPlacement();
  private animationPreviewDoc: ThreeDDocument | null = null;
  private semanticSelection: ResolvedSemanticSelection | null = null;
  private hiddenSemanticSelection: ResolvedSemanticSelection | null = null;
  private clipPlane = new THREE.Plane();
  // Section-view solid caps: stencil-filled hatched cross-sections so a cut reads as solid material
  // rather than exposing the hollow back faces.
  private capGroup = new THREE.Group();
  private hatchTexture: THREE.Texture | null = null;
  /** The colours the kept hatch texture was drawn in (`SectionState.hatch`, or the editor's own). */
  private hatchKey = "";
  // Decals (text / image stickers / vector paint) projected onto bodies — authored in Paint mode and
  // shown here in object mode too, so paint persists everywhere.
  private decalGroup = new THREE.Group();
  // GD&T / dimensions & annotations layer (dimension lines + arrows + labels, control frames, datum
  // triangles). Drawn over the model, anchored to (re-resolved) topo points; never alters the B-rep.
  private annotationGroup = new THREE.Group();
  private sceneConstraintGroup = new THREE.Group();
  // DERIVED annotations — routing crosshairs and simulation field overlays. A SEPARATE group from
  // `annotationGroup` on purpose: an authored annotation is in `doc.annotations` and a derived one
  // provably cannot be (`model/derived-annotations.ts`), so drawing them into one group would be the
  // only place in the editor where the two are indistinguishable. Rebuilt from the outside on every
  // change; this class owns no derivation and holds no producer.
  private derivedGroup = new THREE.Group();
  // Per-body surface paint overlays (a transparent textured copy of the body, using the UV atlas).
  private paintGroup = new THREE.Group();
  private paintTexCache = new Map<string, THREE.Texture>();
  private modelCenter = new THREE.Vector3();
  // transform gizmo
  private transformControls!: TransformControls;
  private gizmoProxy = new THREE.Object3D();
  private gizmoBodyId: string | null = null;
  private gizmoPivot: [number, number, number] = [0, 0, 0];
  private gizmoDragging = false;
  private copyKeyDown = false; // Alt held → gizmo drag spawns a duplicate
  private suppressClick = false;
  private pendingGizmo: BodyTransform | null = null;
  /** The placement the gizmo moves when it holds a placed model drawn as an instance (its `placement` is written). */
  private gizmoPlacement: string | null = null;
  private gizmoRAF = 0;
  // Realtime gizmo preview: while a body is being dragged we move its three.js mesh/edges directly by the
  // gizmo delta (NO OCC rebuild — that's what caused the "Rebuilding…" stutter mid-drag) and commit the
  // final transform once on drag end. Captured at drag start: the inverse of the proxy's world matrix
  // (the pivot cancels out of the delta, so this is exact) + the affected body's views.
  private gizmoDragViews: BodyView[] = [];
  private gizmoDragM0inv: THREE.Matrix4 | null = null;
  // Hovered sketch-plane id while arming a sketch (drives the plane hover-highlight).
  private hoverPlaneId: string | null = null;
  // ── Simulation (the unified dynamics layer — client rigid-body tier). Steps the same body meshes the
  // designer authored, in place (no separate scene). See ../sim/rigid. ──
  /** The live world, stepped in this viewport's worker (sim/live-world.ts); the page draws its frames. */
  private simWorld: LiveWorld | null = null;
  private liveSim: LiveSim | null = null;
  /** Who acts in the live world and the run it records into (the host's `designRuns.live`). */
  private liveIdentity: LiveIdentity | null = null;
  setLiveIdentity(identity: LiveIdentity): void {
    this.liveIdentity = identity;
  }

  // ── walk mode (./walk, docs/fpv-walker.md) ──
  private walkCtl: WalkController | null = null;
  /** The Matrix's ground round the walker of this walk (a walk starts its world again, which takes the ground away). */
  private walkGround = new MatrixGroundFollower(() => null);
  private walker(): WalkController {
    return (this.walkCtl ??= new WalkController({
      canvas: this.renderer.domElement,
      camera: this.camera,
      renderer: this.renderer,
      live: () => this.liveSim,
      world: () => this.simWorld,
      people: () => this.personLayer,
      definition: (device) => this.robotDefinitions.get(device) ?? null,
      farMm: () => (this.terrain ? this.terrain.farMm() * 1.5 : 500_000),
      ground: (xy, now) => (this.terrain ? this.walkGround.follow(xy, now) : null),
      groundAnew: () => {
        this.walkGround = new MatrixGroundFollower(() => (this.terrain ? { geo: this.terrain.geo, terrain: this.terrain, photoreal: this.photoreal } : null));
      },
      georeferenced: () => !!this.terrain,
      groundZ: ([x, y]) => this.drawnGroundZ(x!, y!),
      state: () => this.store.getState().walk,
      setState: (next) => this.store.getState().setWalk(next),
      leave: () => window.dispatchEvent(new CustomEvent(WALK_EVENT, { detail: { do: "leave" } })),
      cutAt: (eye) => {
        const cut = cutAt((this.store.getState().doc as { view?: { cut_mm?: number } }).view, eye);
        if (cut === null) {
          if (this.renderer.clippingPlanes.length) this.renderer.clippingPlanes = [];
        } else if (this.renderer.clippingPlanes[0]?.constant !== cut) this.renderer.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, 0, -1), cut)];
      },
      recordMedia: this.liveIdentity?.recordMedia ?? null,
    }));
  }
  /**
   * The people of the live world now and the one the Walk tool steers when none is selected (world/walk-file.js
   * `walkedPerson`): null before the world has compiled.
   */
  walkPeople(): { people: string[]; free: string | null; harness: (unit: string) => string | null; placed: (unit: string) => { at: number[]; yaw: number } | null; matrix: boolean } | null {
    const world = this.simWorld;
    if (!world) return null;
    const scene = world.compiled.scene as { policies?: { id?: string; unit?: string; kind?: string }[]; bodies?: unknown[] };
    const people = (world.compiled.people ?? []).map((p) => p.id);
    return {
      people,
      free: walkedPerson({ policies: scene.policies, bodies: scene.bodies, people: world.compiled.people }),
      harness: (unit) => scene.policies?.find((p) => p.kind === "humanoid" && p.unit === unit)?.id ?? null,
      placed: (unit) => {
        const p = world.compiled.people?.find((x) => x.id === unit);
        return p ? { at: p.at, yaw: p.yaw } : null;
      },
      matrix: !!this.terrain,
    };
  }
  /**
   * The same before the world has compiled: the declared scene's people (with what placed files bring) and the one the
   * Walk tool steers, read from the document, so the spawn click is asked at once while the world starts.
   */
  walkCandidates(): { people: string[]; free: string | null } {
    const scene = (this.restSceneDoc().scene ?? {}) as { robots?: { id?: string; device?: string }[]; policies?: unknown[] };
    const models = this.peopleModels();
    const people = (scene.robots ?? []).filter((r) => r.id && r.device && models.has(r.device)).map((r) => ({ id: r.id! }));
    return { people: people.map((p) => p.id), free: walkedPerson({ policies: scene.policies, people }) };
  }
  /**
   * Where a walker stands for a place asked (mm), on the Matrix: out of every building drawn there (the nearest place
   * `STAND_CLEAR_M` outside its footprint: a building drawn round the walker would hold it), on the ground drawn there
   * as the walker's patch reads it (../matrixGround). The zoom-17 tile there is asked for first and waited for at most
   * `ms`; past that the walker stands on the coarser ground drawn now, and its patch sharpens under it as tiles come.
   * Off the Matrix, the place itself.
   */
  async walkStandAt(at: readonly number[], ms = STAND_FINE_MS): Promise<[number, number, number]> {
    const terrain = this.terrain;
    if (!terrain) return [at[0]!, at[1]!, at[2]!];
    let [x, y] = [at[0]! / 1000, at[1]! / 1000];
    const free = this.photoreal ? freeSpot(terrain.geo, this.photoreal, [x, y]) : null;
    if (free) [x, y] = free;
    for (const end = performance.now() + ms; ; await new Promise((r) => setTimeout(r, 100))) {
      const g = enuToGeodetic([x, y, 0], terrain.geo.origin), e = 1e-5;
      const ground = terrain.groundFor(g.latDeg - e, g.lonDeg - e, g.latDeg + e, g.lonDeg + e);
      const z = this.drawnGroundZ(x, y);
      if (z !== null && (ground.coarse.length === 0 || performance.now() >= end)) return [x * 1000, y * 1000, z * 1000];
      if (z === null && performance.now() >= end + STAND_ANY_MS) return [x * 1000, y * 1000, at[2]!];
    }
  }
  walkMatrix(): boolean {
    return !!this.terrain;
  }

  // ---- the world layers and the eye on the Earth (docs/worlds-and-runs.md § world layers) ----
  /** The world layers a person hid: kept by the view, so a ground built again (a new place, an edit) keeps them hidden. */
  private readonly worldLayersOff = new Set<WorldLayerId>();

  private applyWorldLayer(id: WorldLayerId): void {
    const on = !this.worldLayersOff.has(id), kind = WORLD_TRACK_KIND[id];
    if (kind) this.tracks?.setKindShown(kind, on);
    else this.photoreal?.setLayerShown(id as "buildings" | "trees" | "clouds", on);
  }

  worldLayers(): WorldLayerState[] {
    if (!this.terrain) return [];
    const ground = new Map((this.photoreal?.stats().layers ?? []).map((l) => [l.layer, l.tiles.ready > 0]));
    const kinds = new Set(this.tracks?.kindsHeld() ?? []);
    return WORLD_LAYERS.map((id) => {
      const kind = WORLD_TRACK_KIND[id];
      return { id, on: !this.worldLayersOff.has(id), held: kind ? kinds.has(kind) : id === "clouds" ? this.groundClouds !== null : (ground.get(id) ?? false) };
    });
  }

  setWorldLayer(id: WorldLayerId, on: boolean): boolean {
    if (!this.terrain || !WORLD_LAYERS.includes(id)) return false;
    if (on) this.worldLayersOff.delete(id);
    else this.worldLayersOff.add(id);
    this.applyWorldLayer(id);
    this.host.dataset.worldLayers = JSON.stringify(this.worldLayers());
    return true;
  }

  geoCamera(): { latDeg: number; lonDeg: number; heightM: number; headingDeg: number; pitchDeg: number } | null {
    const geo = this.terrain?.geo;
    if (!geo) return null;
    const cam = this.activeCamera;
    cam.updateMatrixWorld();
    const eye = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld), dir = cam.getWorldDirection(new THREE.Vector3());
    // The scene is in millimetres, east north up; the ground's frame in metres.
    const at = enuToGeodetic([eye.x / 1000, eye.y / 1000, eye.z / 1000], geo.origin);
    return { latDeg: at.latDeg, lonDeg: at.lonDeg, heightM: at.heightM, headingDeg: ((Math.atan2(dir.x, dir.y) * 180) / Math.PI + 360) % 360, pitchDeg: (Math.asin(Math.max(-1, Math.min(1, dir.z))) * 180) / Math.PI };
  }

  geoToScreen(latDeg: number, lonDeg: number, heightM = 0): { x: number; y: number; visible: boolean } | null {
    const geo = this.terrain?.geo;
    if (!geo) return null;
    const enu = geodeticToEnu({ latDeg, lonDeg, heightM }, geo.origin);
    const cam = this.activeCamera;
    cam.updateMatrixWorld();
    const p = new THREE.Vector3(enu[0] * 1000, enu[1] * 1000, enu[2] * 1000);
    const ahead = p.clone().sub(new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld)).dot(cam.getWorldDirection(new THREE.Vector3())) > 0;
    p.project(cam);
    const r = this.renderer.domElement.getBoundingClientRect();
    return { x: r.left + (p.x * 0.5 + 0.5) * r.width, y: r.top + (-p.y * 0.5 + 0.5) * r.height, visible: ahead && Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 };
  }
  /** Walk `unit` of the live world (a person of its compiled scene): false when it is not one. */
  walkStart(unit: string, title: string): boolean {
    const person = this.simWorld?.compiled.people?.find((p) => p.id === unit);
    if (!person || !this.robotDefinitions.get(person.device)) return false;
    this.walker().start(person, title);
    return true;
  }
  walkStop(): void {
    this.walkCtl?.stop();
    this.updateCamera();
  }
  walkHands(): WalkController | null {
    return this.walkCtl?.walking ? this.walkCtl : null;
  }
  walkReading(): WalkReading | null {
    return this.walkCtl?.reading() ?? null;
  }
  /** This page's walker as the frame the others in the place draw (docs/matrix/together.md), or null off a walk of the Matrix. */
  togetherFrame(): WalkerFrame | null {
    const s = this.walkCtl?.steered, geo = this.terrain?.geo, layout = this.liveSim?.sim.layout as { bodies: { id: string; at: number }[] } | null | undefined, raw = this.simWorld?.raw;
    if (!s || !geo || !layout || !raw) return null;
    return peerWalkerFrame(geo, s.unit, layout, raw, s.heading, s.pitch);
  }
  /**
   * Draw the other people in the place (./peerLayer): each the walker's own skinned model, posed by their walker's
   * bodies. A person is drawn only while this page walks the Matrix (the walker's model is what they are drawn as).
   * → the handles not drawn as a body (a flyer, or no walker here to draw them by).
   */
  setPeers(peers: readonly Peer[]): string[] {
    const geo = this.terrain?.geo, unit = this.walkCtl?.steered?.unit;
    const person = unit ? this.compiledPeople.find((p) => p.id === unit) : undefined;
    if (!geo || !person) {
      if (this.peerLayer) this.scene.remove(this.peerLayer.group);
      this.peerLayer?.dispose();
      this.peerLayer = null;
      return peers.map((p) => p.handle);
    }
    if (!this.peerLayer) {
      this.peerLayer = new PeerLayer(geo, person, this.compiledBodies, this.peopleModels());
      this.scene.add(this.peerLayer.group);
    }
    return this.peerLayer.set(peers);
  }
  /** Where each drawn peer's head is on the page now (client px), for their name and their lines over them. */
  peerHeads(): { handle: string; x: number; y: number; visible: boolean }[] {
    const layer = this.peerLayer;
    if (!layer) return [];
    const rect = this.renderer.domElement.getBoundingClientRect();
    return layer.handles.flatMap((handle) => {
      const head = layer.headOf(handle);
      if (!head) return [];
      const v = head.project(this.camera);
      return [{ handle, x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height, visible: v.z > -1 && v.z < 1 && Math.abs(v.x) <= 1.1 && Math.abs(v.y) <= 1.1 }];
    });
  }
  /** Walk after a leader (docs/matrix/together.md § following); null stops. False when not walking. */
  walkFollow(lead: (() => { heading: number; forward: number } | null) | null): boolean {
    if (!this.walkCtl?.steered) return false;
    this.walkCtl.followWith(lead);
    return true;
  }
  /** The page's own time (ms) on the live world: drawing its frames and sending its clock (what a journey measures). */
  private simMainMs = 0;
  private simRunning = false;
  // The phase the current SimWorld was built for — its active solver-family set is derived from each
  // family's activation level against this. Rebuilt when the phase (edit ↔ animation ↔ simulation) changes.
  private builtPhase: DynPhase = "edit";
  private simRigidViews = new Map<string, BodyView>(); // bodyId → view (rigid: matrix-driven)
  /** The rigid bodies the simulation moves (not fixed): the robots the streamed ground is drawn fine around. */
  private simMovers = new Set<string>();
  /** Where they stand now (ENU, m), from the last frame applied. */
  private simRobotsEnu: [number, number, number][] = [];
  private simDeformMeshes = new Map<string, THREE.Mesh>(); // featureId → mesh (cloth/soft: vertex-driven)
  // A deformable mesh's rest vertices, copied before the simulation first writes into it: the next world starts from
  // these, never from where the last one left the mesh.
  private simRest = new WeakMap<THREE.Mesh, Float32Array>();
  /** The materials tables' rows a cloth's fabric is read from (nearest first, then the shipped ones). */
  private simMaterials: TableMaterial[] = [];
  /** The rods drawn, by feature id: the live world moves them. */
  private rodViews = new Map<string, RodView>();
  /** Each rod's rest shape when the world was built: a bend past yield changes it, and only then is it written. */
  private rodBuiltRest = new Map<string, number[][][]>();
  /** A force drag of a cloth's or a rod's point in the live world. */
  private forceDrag: { sceneId: string; index: number; kind: "cloth" | "rod"; featureId: string; plane: THREE.Plane } | null = null;
  private particleFeatureIds = new Set<string>(); // featureIds that are granular particle bodies (viz-owned)
  private liveMoleculeFeatureIds = new Set<string>(); // molecule featureIds rendered LIVE (static primitive hidden)
  private simGroup = new THREE.Group(); // holds particle clouds + fluid/field viz
  // ── Live-edit game loop (doc.dynamics.live): step the world EVERY frame while editing, not just on Play.
  private simLive = false;
  private simFluidCloud: THREE.Points | null = null; // frame.points["fluid"] → point cloud
  // Screen-space fluid rendering: a real refractive water surface (depth+thickness+normal reconstruction,
  // IOR refraction, Beer–Lambert, Fresnel) reconstructed from the raw particles each frame. When active it
  // SUPERSEDES both the raw point cloud and the coarse metaball surface. Lazily built on first fluid frame.
  private fluidSSFR: FluidSSFR | null = null;
  /** A lit interior's view (./interior/interiorView): made when the design or what it places declares its light. */
  private interior: InteriorView | null = null;
  /** The studio view's ambient occlusion (./studioAO), made at the first frame that draws it. */
  private studioAO: StudioAO | null = null;
  private occlusionOn = true;
  /** What the device may spend on the shadow and the occlusion (./gpuBudget). */
  private budget: GpuBudget;
  /** The room's light as a prefiltered environment: a render target, whose texels a lost context takes with it. */
  private studioEnv: THREE.WebGLRenderTarget | null = null;
  /** When the view's context was lost (ms), and whether it is lost now. */
  private readonly contextLosses: number[] = [];
  private contextLost = false;
  private lostTimer: ReturnType<typeof setTimeout> | null = null;
  /** Why the view cannot be drawn, once it cannot: told once (`commandagi:viewer-failed`). */
  private failed: string | null = null;
  /** Frames in a row whose drawing threw. */
  private frameErrors = 0;
  /** The bodies' materials, one per look (lookOf), and the looks the last display pass gave. */
  private readonly looks = new Map<string, THREE.MeshPhysicalMaterial>();
  private readonly looksUsed = new Set<string>();
  /** Every body's edges: one colour, one clip. */
  private readonly edgeLook = Object.assign(new THREE.LineBasicMaterial({ color: EDGE_COLOR }), { userData: { shared: true } });
  /** The display's ink the idle sketches and the selection were last drawn in (`DisplayState.ink`). */
  private inkKey = "null";
  private ssfrEnabled = true;
  // Non-fluid sim viz (molecular / fields / particles) behind the pluggable seam — one of each registered
  // viz, built lazily, updated every frame. Fluid stays special (SSFR takes over the whole render).
  private simVizList: SimViz[] | null = null;
  private liveRebuildTimer: ReturnType<typeof setTimeout> | null = null; // debounced rebuild on edit
  private gizmoGrabbing = false; // current gizmo drag is routed through world.grab (live rigid body)
  // ONE shared AudioContext for contact sounds — created/resumed only inside a user gesture (autoplay policy).
  private audioCtx: AudioContext | null = null;
  // Draggable emitter (source) handles — one small sphere per doc.dynamics.sources entry.
  private sourceGroup = new THREE.Group();
  /** The ports, shown while the wire tool is on: one marker each (a socket's mouth, a pad), its reference in userData. */
  private portGroup = new THREE.Group();
  /** The Touch mode's input (./TouchController.ts) and the marks it draws: made with the canvas. */
  private touchCtl: TouchController | null = null;
  private touchGroup = new THREE.Group();
  private portsShownFor: unknown = null;
  private portsShownList: unknown = null;
  /** Each placement as the last rebuild had it: one that moved has its free leads put in the sockets they reach. */
  private placementsSeen = new Map<string, string>();
  private sourceGizmos = new Map<string, THREE.Mesh>();
  private sourceDragId: string | null = null;
  private sourceDragPlane = new THREE.Plane();
  // ── SKELETAL ANIMATION — armature bone visuals + linear-blend skinning of bound meshes. The rig deforms
  //    the SAME mesh the sim-deformable path drives (position attr + needsUpdate), sourced from the current
  //    bone pose (timeline / manual gizmo) or, in RAGDOLL, from a live rigid-body solve. ──
  private boneGroup = new THREE.Group(); // bone octahedra + head/tail lines (pickable)
  /**
   * featureId → skinning binding: the rendered mesh, the REST positions the weights index, LBS weights,
   * the armature, and — for a refined body only — how a posed cage becomes render positions.
   *
   * `rest` IS THE CAGE for a refined body, not the rendered vertices, and that is the whole subdivision
   * contract in one field. `refine` is then the only way back to the buffer. See `MeshBodyRefinement`.
   * `renderRest` is what un-posing writes back: for a refined body it is not `rest`, so it is captured
   * separately rather than re-derived (restoring rest must not cost a refinement).
   */
  private skinTargets = new Map<
    string,
    {
      mesh: THREE.Mesh;
      rest: Float32Array;
      renderRest: Float32Array;
      weights: SkinWeights;
      armatureId: string;
      refine?: (
        cagePositions: ArrayLike<number>,
        bones?: readonly import("@commandagi/3d-core/rig").PosedBone[],
      ) => Float32Array;
    }
  >();
  private rigActive = false; // whether we wrote a deformed pose last frame (so we can restore rest on exit)
  // Ragdoll: one RigidWorld per armature (bones = rigid bodies + ball joints), stepped by the live loop.
  private ragdollWorlds = new Map<string, RagdollWorld>();
  private ragdollRest = new Map<
    string,
    { boneIds: string[]; centers: [number, number, number][] }
  >();
  private ragdollBuilding = false;
  // Pose gizmo: TransformControls rotates the selected bone about its head (reuses gizmoProxy). Captured on
  // attach: the frame (F_i) the bone's local pose delta rotates within, so a world gizmo rotation maps back
  // to a bone-local Euler delta.
  private poseGizmoBoneId: string | null = null;
  private poseDeltaFrameInv = new THREE.Quaternion();
  private sketchRegionMeshes: THREE.Mesh[] = [];
  private sketchGroup = new THREE.Group(); // static (non-active) sketches
  private interactGroup = new THREE.Group(); // active sketch geometry — the plane, solved entities, points
  /**
   * THE EPHEMERAL HALF of the sketch overlay: the projected cursor, the snap hit, the ghost of the
   * shape being constructed, the highlight under the cursor. Split out of `interactGroup` because it
   * repaints at POINTER RATE while the other repaints when the sketch changes. Rebuilding the solved
   * geometry, every point and every dimension sprite on each mousemove is what a live cursor would have
   * cost otherwise — and the dimension sprites each allocate a canvas and upload a texture.
   */
  private previewGroup = new THREE.Group();
  private highlightGroup = new THREE.Group();
  /**
   * THE LIVE PREVIEW of an operation's panel (the store's `featurePreview`): the bodies the panel's feature would make,
   * drawn translucent in the preview colour with their edges, over the committed bodies it changes, which are hidden.
   */
  private featurePreviewGroup = new THREE.Group();
  private featurePreview: import("../store/document").FeaturePreview | null = null;
  /** The committed body objects the preview hid, and whether each was shown before. */
  private previewHid: [THREE.Object3D, boolean][] = [];
  /** The other people's selections in this file (docs/sync.md § multiplayer), each in that person's colour. */
  private peerGroup = new THREE.Group();
  /** The bodies the tab's linked selection names (`setLinkedBodies`). */
  private linkedGroup = new THREE.Group();
  /** The tints of the bodies drawn before their build, waiting for it, or failed (`setResultMarks`). */
  private resultGroup = new THREE.Group();
  private resultMarks: readonly { id: string; state: ResultMark }[] = [];
  private linkedBodies: { picked: readonly string[]; pointed: readonly string[] } = { picked: [], pointed: [] };
  /** Told the body under the pointer when it changes (the linked selection's hover). */
  private bodyHoverHandler: ((bodyId: string | null) => void) | null = null;
  private hoverBodyId: string | null = null;
  private hoverGroup = new THREE.Group();
  // The design checks' findings (`model/finding-marks.ts`): the face highlight and a point per place. Rebuilt from
  // the outside when the report, the focus or the build changes.
  private checkGroup = new THREE.Group();
  private checkMarks: FindingMark[] = [];
  // What changed since another version of the document (the changes tab, `@commandagi/world/design-diff.js`
  // `changeMarks`): the faces of this version that moved, were reshaped or added, and points where faces went.
  private changeGroup = new THREE.Group();
  private changeMarks: ChangeMarks = { faces: [], points: [] };
  // Base datum planes, shown as pickable translucent quads ONLY while arming a sketch (so the user can
  // click a plane in 3D to sketch on it, instead of a button list).
  private pickPlaneGroup = new THREE.Group();
  // React bridge: double-clicking a dimension label asks the component to show an inline value editor
  // at the label's screen position.
  private dimEditHandler:
    | ((info: { id: string; value: number; x: number; y: number }) => void)
    | null = null;
  // React bridge: hovering an atom of a molecule feature reports the atom index + world/screen position
  // (embeds like the molecular workbench draw a tooltip). `sx`/`sy` are canvas-relative pixels.
  private atomHoverHandler: ((hit: AtomHoverHit | null) => void) | null = null;
  private lastAtomIndex = -1;
  // The feature the last hovered atom belonged to — part of the hover dedupe key, since with one pick
  // mesh per molecule the LOCAL instanceId alone is ambiguous (atom 0 of A vs atom 0 of B).
  private lastAtomFeatureId: string | undefined = undefined;
  // Molecule click-selection (atoms + bonds) + the highlight for the app-owned selection.
  planarFaceHandlers?: () => {
    onPlanarFaceSelect?: (pick: PlanarFacePick | null) => void;
    onPlanarFaceRefusal?: (reason: string) => void;
  };
  private moleculeSelectHandler: ((pick: MoleculePick | null) => void) | null = null;
  /**
   * THE IN-PLANE COMPONENT DRAG (W7/W8 clause 3). Read through a getter, never captured: the surface
   * is rebuilt whenever the host's document changes and the ctx outlives every one of those.
   */
  private planarDragSurface: (() => PlanarDragSurface | null) | null = null;
  /**
   * THE GESTURE IN FLIGHT — and everything in it is a PREVIEW.
   *
   * `base` is where each rendered body sat when the pointer went down, so the whole drag is one
   * `position.copy(base).add(translation)` per body and per frame. No document is written, no store is
   * touched, and the graph is not re-run until the pointer comes up: "interaction previews, commit
   * evaluates". Keeping `base` (rather than accumulating deltas) is also what makes a cancel exact.
   */
  private planarDrag: {
    component: string;
    planeOrigin: [number, number, number];
    planeNormal: [number, number, number];
    grabbedAt: [number, number, number];
    translation: [number, number, number];
    bodies: { object: THREE.Object3D; base: THREE.Vector3 }[];
  } | null = null;
  private selectedMol: MoleculeSelection = null;
  private molHighlight: THREE.Mesh | null = null;
  private hoverFace: { bodyId: string; faceIndex: number } | null = null;
  private bodies: BodyView[] = [];
  private result: RebuildResult | null = null;
  /** The pose a run was opened at, if this viewport is showing one. See {@link setRunPose}. */
  private runPose: RunBodyPose[] | null = null;
  /** The objects a run's pose moved, so showing no run can put them back. */
  private readonly runPosed = new Set<THREE.Object3D>();
  /** The vertices of each deformable mesh a run's pose rewrote, as the rebuild drew them, so showing no run puts them back. */
  private readonly runRestVertices = new Map<THREE.Mesh, Float32Array>();
  /** A granular body's grains at the shown instant, one cloud per body; its mesh is hidden meanwhile. */
  private readonly runGrains = new Map<THREE.Object3D, { cloud: THREE.Points; hidden: THREE.Object3D[] }>();

  private target = new THREE.Vector3(0, 0, 0);
  private spherical = { radius: 200, ...VIEW_PRESETS.iso };
  private dragging: "orbit" | "pan" | null = null;
  private autoRotate = false;
  /** The streamed ground of a georeferenced document (./terrainLayer), or null for a design in an abstract box. */
  private terrain: TerrainLayer | null = null;
  /** The live tracks over that ground (./trackLayer): aircraft moving, one poll behind, held above the terrain. */
  private tracks: TrackLayer | null = null;
  /** The aircraft of the runs beside the document that fly in its frame (./flightLayer), and where it reads them. */
  private flights: FlightLayer | null = null;
  private flightSource: FlightSource | null = null;
  private flightReplay: FlightReplay | null = null;
  /** The design's units, its own and its placed documents' (./unitLayer), what they are and the run's frame that poses them. */
  private unitLayer: UnitLayer | null = null;
  /** 3D robot end-effector trajectory ribbons colored by velocity or twin-vs-real error severity (./trajectoryLayer). */
  private trajectoryLayer: TrajectoryLayer | null = null;
  /** Where the units' (and the people's) models are read (the host's `designRuns.model`). */
  private unitSource: UnitModelSource | null = null;
  /** The definitions and models of the declared scene's robots, by ref: a person's (its base floats) is placed and skinned. */
  private readonly personModels = new Map<string, PersonModel | "loading" | null>();
  /** Every definition the declared scene's robots name that read, by the ref the scene writes (a person's and a G1's, an arm's too). */
  private readonly robotDefinitions = new Map<string, unknown>();
  /** Where each person's pelvis is in the live world's newest frame (m, by person id). */
  private pelvisAt(): Record<string, number[]> {
    const raw = this.simWorld?.raw, layout = this.liveSim?.sim.layout as { bodies: { id: string; at: number }[] } | null | undefined, out: Record<string, number[]> = {};
    if (!raw || !layout) return out;
    for (const b of layout.bodies) if (b.id.endsWith("-pelvis")) out[b.id.slice(0, -7)] = [0, 1, 2].map((k) => Math.round(raw[b.at + k]! * 100) / 100);
    return out;
  }
  /** Every body of the live world's newest frame: where it is (m, to the cm), its speed (m/s) and how upright it is (its up axis's z). */
  private bodiesAt(): Record<string, [number, number, number, number, number]> {
    const raw = this.simWorld?.raw, layout = this.liveSim?.sim.layout as { bodies: { id: string; at: number }[] } | null | undefined, out: Record<string, [number, number, number, number, number]> = {};
    if (!raw || !layout) return out;
    const r = (x: number) => Math.round(x * 100) / 100;
    for (const b of layout.bodies) {
      const o = b.at, [qx, qy] = [raw[o + 3]!, raw[o + 4]!];
      out[b.id] = [r(raw[o]!), r(raw[o + 1]!), r(raw[o + 2]!), r(Math.hypot(raw[o + 7]!, raw[o + 8]!, raw[o + 9]!)), r(1 - 2 * (qx * qx + qy * qy))];
    }
    return out;
  }
  /** The live world's people, drawn as their skinned models (./personLayer). */
  private personLayer: PersonLayer | null = null;
  /** The other people in this place of the Matrix (./peerLayer, docs/matrix/together.md), drawn as the walker is. */
  private peerLayer: PeerLayer | null = null;
  /** The compiled scene's people and bodies: what a peer is drawn as, and where its bodies start. */
  private compiledPeople: import("../../sim/compile").CompiledPerson[] = [];
  private compiledBodies: { id: string; at?: number[]; rot?: number[] }[] = [];
  /** Where the live world started each body, and the robots it drives that the unit layer draws moving (simCompiled). */
  private simStarts = new Map<string, { p: number[]; q: number[] }>();
  private simDriven: ReadonlySet<string> = new Set();
  /** The declared scene's people where they stand while no live world plays them, and the robots they were drawn of. */
  private restPeople: PersonLayer | null = null;
  private restPeopleKey = "";
  /** The design's units that are people (a `<unit>` of a person's definition, not in the scene): drawn dressed, standing. */
  private unitPeople: PersonLayer | null = null;
  private unitPeopleKey = "";
  private syncingPeople = false;
  private unitList: readonly DrawnUnit[] = [];
  private unitFrame: UnitFrame | null = null;
  /** The photoreal layers over that ground (./photorealGround): imagery-roofed buildings, LiDAR trees, the sun and sky. */
  private photoreal: PhotorealGround | null = null;
  /** The mouse over the canvas (client px), or null: the status bar reads the view's centre. */
  private statusPointer: { x: number; y: number } | null = null;
  /** The drawn layers' credits, read at most once a second (the ground's records change by the tile). */
  private statusCredits: { at: number; credits: StatusCredit[] } = { at: -Infinity, credits: [] };
  private groundSolar = "null";
  private groundWind: { speedMps: number; from: string; toward: [number, number] } = { speedMps: 0, from: "no wind given: a calm sea", toward: [1, 0] };
  private groundClouds: CloudCover | null = null;
  private readonly designLights = new THREE.Group();
  /** The studio's key light, the one that casts shadows (fitShadow). */
  private readonly keyLight = new THREE.DirectionalLight(STUDIO_RIG.keyColor, STUDIO_RIG.keyIntensity);
  /** The ride, fly-to and free cameras over that ground (./rideCameraLayer). */
  private ride: RideCameraLayer | null = null;
  /**
   * A recorded flight the camera follows (event `commandagi:viewer-flight`, detail `{ samples: [{ tS, latDeg, lonDeg,
   * heightM }], prefetch }`): the eye moves along it on its own clock, and with `prefetch` the ground layer fetches the
   * region ahead (docs/worlds-and-runs.md § the Matrix's region prefetch). Written on the host as `data-flight`.
   */
  private flightRun: { path: FlightPath; startMs: number; prefetch: boolean } | null = null;
  /**
   * The document's state of motion (event `commandagi:viewer-state`, detail `{ state }`: a name of its
   * `dynamics.states`, or null): its tracks pull the bodies there from where they are (sim/live-world.ts). Each state the
   * world enters is said back as `commandagi:viewer-stated` (detail `{ state, states }`), what an embed tells its page.
   */
  private wantedState: string | null | undefined = undefined;
  private onState = (e: Event): void => {
    const state = (e as CustomEvent).detail?.state;
    if (state !== null && typeof state !== "string") return;
    this.wantedState = state;
    this.liveSim?.setState(state);
  };
  private onFlight = (e: Event): void => {
    const geo = this.terrain?.geo;
    const samples = (e as CustomEvent).detail?.samples;
    if (!geo || !Array.isArray(samples) || samples.length < 2) return;
    const path: FlightPath = samples.map((s: { tS: number; latDeg: number; lonDeg: number; heightM: number }) => ({
      tS: s.tS,
      position: geodeticToEnu({ latDeg: s.latDeg, lonDeg: s.lonDeg, heightM: s.heightM }, geo.origin),
    }));
    const prefetch = (e as CustomEvent).detail?.prefetch === true;
    const startMs = performance.now();
    this.flightRun = { path, startMs, prefetch };
    this.terrain?.setFlight(prefetch ? path : null, startMs);
  };
  /**
   * The recorded track stream the tracks replay and the instant drawn (the store's `trackReplay`), or null: real
   * time. Kept here too, because the track layer is made anew with each georeference (./trackLayer `showReplay`).
   */
  private trackReplay: TrackReplay | null = null;
  setTrackReplay(replay: TrackReplay | null): void {
    this.trackReplay = replay;
    this.tracks?.showReplay(replay);
  }
  private lastX = 0;
  private lastY = 0;
  private raf = 0;
  private firstFit = true;
  /** Signature of the content last auto-framed. A rebuild with the same signature keeps the user's camera. */
  private lastFitSig = "";
  /** The document the content signature belongs to: another document's content is framed whatever was done here. */
  private lastFitDoc: string | null = null;
  /** An orbit, pan or zoom made the camera the person's: new content no longer re-frames it (./cameraFit). Fit clears it. */
  private movedByPerson = false;
  /** Where the annotations draw (anchors, labels, leaders), so Fit frames them with the bodies. */
  private annotationPoints: FrameVec3[] = [];
  /** The annotation ids last framed: annotations that appear (on open, before any body) frame an unmoved camera. */
  private lastAnnotationSig = "";
  /** Signature of the dynamics config (minus playback speed) last synced — lets a speed-only change skip the
   *  world rebuild so pause / slow-mo / fast-forward apply instantly without reseeding the sim. */
  private lastDynSig = "";
  pickingEnabled = true;

  // sketch interaction
  private sketch: SketchContext = {
    active: false,
    featureId: null,
    frame: null,
    sketch: null,
    tool: "select",
    selection: [],
    pinKind: null,
  };
  /**
   * THE MODEL, FLATTENED, for snapping. Built once per (plane, bodies) rather than per pointer move —
   * see model/sketch/snap-index.ts for why the hover cost has to be independent of model size.
   * `snapIndexSig` is what decides it is stale: the active sketch's plane and the rebuild identity.
   */
  private snapIndex: ProjectedSnapIndex | null = null;
  private snapIndexSig = "";
  /** Vertex markers shown while a `pinKind: "vertex"` pick is armed — the only way to click a vertex. */
  private pinVertexGroup = new THREE.Group();
  /** World positions of the markers in `pinVertexGroup`, parallel to their body, for the px hit-test. */
  private pinVertices: { world: THREE.Vector3; body: BodyView }[] = [];
  /** An armed pick takes a corner: the vertex dots show for every solid (`setArmedVertices`). */
  private armedVertices = false;
  private prevActiveFeature: string | null = null;
  private chain: string[] = []; // committed point ids of the in-progress line chain
  private splineChain: string[] = []; // committed control-point ids of the in-progress spline
  private splineSegId: string | null = null;
  private pendingStart: Vec2 | null = null; // first click for rect/circle
  // True when the pointer-down that just happened SEEDED a two-point draw tool's start (so the matching
  // click shouldn't also complete a zero-size shape — it waits for the next click or a drag-release).
  private drawGestureStart = false;
  private arcPts: Vec2[] = [];
  private slotPts: Vec2[] = [];
  /** The value boxes while drawing (model/sketch/typed-draw.ts): open once a digit is typed after a shape's first point. */
  private typedEl: HTMLDivElement | null = null;
  private typedInputs: { box: TypedBox; input: HTMLInputElement }[] = [];
  /** The tangent arc's line and the end of it the arc leaves from, once picked. */
  private tangentFrom: { line: string; point: string } | null = null;
  /** The dimension tool's picks so far (model/sketch/dimension-pick.ts); the next free click places the dimension. */
  private dimPicks: DimensionPick[] = [];
  private dimPicksMode: string = "smart";
  /** The blend tool's first pick: a curve and the end it leaves through. */
  private blendFrom: { segment: string; point: string } | null = null;
  /** The tangent circles' picks so far: each line picked and where it was clicked. */
  private tangentPicks: { line: string; at: Vec2 }[] = [];
  private snapIndicator: { uv: Vec2; type: string } | null = null;
  private boxStart: { x: number; y: number } | null = null;
  private boxEl: HTMLDivElement | null = null;
  private drag: { id: string; moved: boolean; uv: Vec2; locked?: boolean } | null = null;
  private hoverUV: Vec2 | null = null;
  /** The existing entity under the cursor, for the tools that ACT on one (trim, fillet, dimension…). */
  private hoverEntity: { kind: "point" | "segment"; id: string } | null = null;
  /** The numeric chip that follows the cursor. A raw DOM element, like `boxEl` — see syncSketchHud. */
  private hudEl: HTMLDivElement | null = null;
  /** Where the chip goes. Kept so the readout can refresh when the TOOL changes and the pointer has
   *  not moved — picking Rectangle after picking Line changes what the same cursor position means. */
  private hoverClient: { x: number; y: number } | null = null;
  /** The last ray/plane hit, waiting for its frame — see sketchMove. */
  private pendingHit: { world: THREE.Vector3; uv: Vec2 } | null = null;
  private hoverRaf = 0;
  private sketchPointerDownActive = false;
  private pointerMoved = false;
  private leftDown = false;
  /** Shift was held when the left button went down: a click adds to the selection, a drag pans. */
  private shiftDown = false;
  private downX = 0;
  private downY = 0;

  constructor(
    host: HTMLElement,
    private readonly store: import("../store/document").DocumentStore,
    private readonly readOnly = false,
  ) {
    this.host = host;
    window.addEventListener("commandagi:viewer-state", this.onState);
    // preserveDrawingBuffer lets the Drive snapshot the canvas (toBlob) for the file's thumbnail.
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      stencil: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(host.clientWidth, host.clientHeight);
    this.renderer.localClippingEnabled = true;
    // No program's info log is read after its link: reading it waits for the compile on the page's thread (0.9 s of
    // entering a walk in Factory C, 2026-11-25), and the driver says a program that fails in its own console line.
    this.renderer.debug.checkShaderErrors = false;
    // Khronos PBR Neutral: a material's base colour is drawn as it is up to the highlights, which roll off (ACES drew a
    // white part's faces alike, all at its shoulder, and tinted the colours).
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    // White parts lit by the key and the studio environment stay below white, so their faces still differ.
    this.renderer.toneMappingExposure = STUDIO_RIG.exposure;
    // Shadows of the key light, drawn again only when something moved (a rebuild, a frame of the live world): a still
    // design costs no shadow pass a frame.
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.budget = gpuBudget(deviceOf(this.renderer.getContext()));
    this.occlusionOn = this.budget.occlusion;
    // A lost context is told, and given back when the browser restores it (a GPU process that crashed and started
    // again); one that does not come back, or is lost again and again, is a view that cannot be drawn.
    this.renderer.domElement.addEventListener("webglcontextlost", this.onContextLost);
    this.renderer.domElement.addEventListener("webglcontextrestored", this.onContextRestored);
    host.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    const aspect = host.clientWidth / host.clientHeight;
    this.camera = new THREE.PerspectiveCamera(45, aspect, 0.1, 100000);
    this.camera.up.set(0, 0, 1);
    this.orthoCamera = new THREE.OrthographicCamera(-100, 100, 100, -100, -100000, 100000);
    this.orthoCamera.up.set(0, 0, 1);
    this.activeCamera = this.camera;

    // Z-up high-contrast product-studio IBL for crisp metal/plastic specular reflections.
    this.scene.environment = this.makeStudioEnv();

    // A design's studio lights (Z up). A georeferenced document is lit by its own sun and sky instead (./photorealGround).
    // No flat ambient wash: a Z-up hemisphere over a dark floor, a warm key aligned with the environment's key softbox,
    // and a restrained cool fill give ~4:1 key-to-fill separation while the environment's rim strips carve edges.
    const hemi = new THREE.HemisphereLight(STUDIO_RIG.hemiSky, STUDIO_RIG.hemiGround, STUDIO_RIG.hemiIntensity);
    hemi.position.set(0, 0, 1);
    this.designLights.add(hemi);
    const key = this.keyLight;
    key.position.copy(KEY_LIGHT_DIR);
    key.castShadow = true;
    key.shadow.mapSize.set(this.budget.shadowMapSize, this.budget.shadowMapSize);
    key.shadow.bias = -0.0004;
    // One texel: three.js 0.184 turns its PCF taps by a noise per pixel, which a wider radius draws as speckle.
    key.shadow.radius = 1;
    this.designLights.add(key, key.target);
    const fill = new THREE.DirectionalLight(STUDIO_RIG.fillColor, STUDIO_RIG.fillIntensity);
    fill.position.copy(STUDIO_RIG.fillDir);
    this.designLights.add(fill);
    this.scene.add(this.designLights);
    this.stage = new StudioStage(this.renderer);
    this.scene.add(this.stage.group);

    this.grid = this.makeGrid();
    this.scene.add(this.grid);
    this.watchTheme();
    // StudioStage renders a real blurred contact shadow map under the model, so skip the backdrop's fallback blob.
    this.backdrop.contactBlob = false;
    this.scene.add(this.backdrop.root);
    this.axes = this.makeAxes();
    this.axes.visible = !PRESENT;
    this.scene.add(this.axes);

    // Transform gizmo for moving/rotating/scaling bodies.
    this.scene.add(this.gizmoProxy);
    this.transformControls = new TransformControls(this.camera, this.renderer.domElement);
    this.transformControls.setSize(0.8);
    keepPositiveTranslateHandles(this.transformControls);
    this.transformControls.addEventListener("dragging-changed", (e) => {
      const dragging = (e as unknown as { value: boolean }).value;
      // Alt+drag spawns a duplicate at the start of the gesture and moves it,
      // leaving the original in place (copy-on-drag).
      if (dragging && !this.gizmoDragging && this.copyKeyDown) this.beginCopyDrag();
      this.gizmoDragging = dragging;
      if (dragging) {
        this.suppressClick = true;
        // LIVE RIGID DRAG: route the drag through the physics world so Rapier resolves interpenetration
        // (the bolt can't pass through the plate) instead of the free copy-on-matrix preview. The body
        // follows a critically-damped spring to the gizmo target; applySim() writes the resolved pose back
        // onto the mesh each frame, and contacts clink. On release the body keeps its simulated pose.
        if (!this.copyKeyDown && this.gizmoBodyId && this.isLiveRigidBody(this.gizmoBodyId)) {
          this.ensureAudio();
          this.gizmoGrabbing = true;
          const t = new THREE.Vector3();
          this.gizmoProxy.getWorldPosition(t);
          this.simWorld!.grab(this.gizmoBodyId, [t.x, t.y, t.z]);
        } else if (!this.copyKeyDown) {
          // Arm realtime preview — but not for copy-on-drag, whose new body doesn't exist as a view until
          // the (async) duplicate rebuild lands; that gesture keeps the throttled-rebuild path.
          this.gizmoProxy.updateMatrixWorld();
          this.gizmoDragM0inv = this.gizmoProxy.matrixWorld.clone().invert();
          this.gizmoDragViews = this.gizmoPlacement
            ? this.placementViews(this.gizmoPlacement).map((m) => ({ mesh: m, edges: m }) as unknown as BodyView)
            : this.gizmoBodyId
              ? this.bodies.filter((b) => b.bodyId === this.gizmoBodyId)
              : [];
        }
      } else {
        // Drag ended: drop the realtime preview offsets (rebuild will re-bake at the final transform)…
        this.endGizmoPreview();
        if (this.gizmoGrabbing) {
          // Release to the solver; the body settles under physics (no OCC bake, no rebuild that would drop
          // the live world). Discard the pending transform — the sim owns the pose now.
          if (this.gizmoBodyId) this.simWorld?.release(this.gizmoBodyId);
          this.gizmoGrabbing = false;
          this.pendingGizmo = null;
        } else {
          // …and commit the final transform in a SINGLE rebuild.
          this.flushGizmo();
        }
      }
    });
    this.transformControls.addEventListener("objectChange", () => this.onGizmoChange());
    const helper = (
      this.transformControls as unknown as { getHelper?: () => THREE.Object3D }
    ).getHelper?.();
    this.scene.add(helper ?? (this.transformControls as unknown as THREE.Object3D));
    this.scene.add(
      this.sceneConstraintGroup,
      this.bodyGroup,
      this.meshBodyGroup,
      this.extraGroup,
      this.simGroup,
      this.sourceGroup,
      this.portGroup,
      this.touchGroup,
      this.boneGroup,
      this.sketchGroup,
      this.interactGroup,
      this.pinVertexGroup,
      this.featurePreviewGroup,
      this.previewGroup,
      this.highlightGroup,
      this.checkGroup,
      this.changeGroup,
      this.peerGroup,
      this.linkedGroup,
      this.resultGroup,
      this.hoverGroup,
      this.pickPlaneGroup,
      this.capGroup,
      this.decalGroup,
      this.paintGroup,
      this.annotationGroup,
      this.derivedGroup,
      this.batches.group,
    );
    // A batched body's mesh is on a layer no camera draws; picks still find it.
    this.raycaster.layers.enable(BATCHED_LAYER);

    this.bindEvents();
    this.updateCamera();
    this.loop();
  }

  /** A theme token of the viewport's host as a three.js colour; `fallback` when it is unset or not a colour three
   *  reads (a `color-mix()`). */
  private themeColor(name: string, fallback: number): THREE.Color {
    const v = getComputedStyle(this.host).getPropertyValue(name).trim();
    const c = new THREE.Color(fallback);
    if (/^#[0-9a-f]{3,8}$|^rgba?\(|^hsla?\(/i.test(v)) c.setStyle(v);
    return c;
  }

  /** The grid takes its lines from the theme (`--text-soft` for the axes, `--muted` for the rest), so it reads on the
   *  stage in both themes; it is built again when the theme changes (watchTheme). */
  private makeGrid(): THREE.Object3D {
    const grid = new THREE.GridHelper(400, 40, this.themeColor("--text-soft", 0x444452), this.themeColor("--muted", 0x33333c));
    grid.rotation.x = Math.PI / 2;
    (grid.material as THREE.Material).opacity = 0.25;
    (grid.material as THREE.Material).transparent = true;
    return grid;
  }

  private themeObs?: MutationObserver;
  private themeQuery?: MediaQueryList;
  private readonly onThemeChange = () => {
    const visible = this.grid.visible;
    this.scene.remove(this.grid);
    (this.grid as THREE.GridHelper).geometry.dispose();
    ((this.grid as THREE.GridHelper).material as THREE.Material).dispose();
    this.grid = this.makeGrid();
    this.grid.visible = visible;
    this.scene.add(this.grid);
  };
  /** The stage behind the canvas is CSS (theme tokens); the grid is drawn here, so it follows the theme by hand. */
  private watchTheme(): void {
    this.themeObs = new MutationObserver(this.onThemeChange);
    this.themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    this.themeQuery = window.matchMedia?.("(prefers-color-scheme: dark)");
    this.themeQuery?.addEventListener?.("change", this.onThemeChange);
  }

  /** The scene box around the model (./backdropScene.ts): what the document's `backdrop` names. */
  private readonly backdrop = new BackdropScene(() => {
    this.scene.background = this.hallLit ? HALL_DISTANCE : this.backdrop.background;
    // Read by the browser checks: which scene box stands here, and whether it is built.
    this.host.dataset.backdrop = this.backdrop.current ?? "";
    this.host.dataset.backdropReady = String(this.backdrop.ready);
  });
  /** False when the model changed since the box was last stood under it. */
  private backdropFitted = false;
  /** The floor under the model: its contact shadow and the key's shadow (./studioStage). */
  private readonly stage: StudioStage;
  /** A factory hall's light (./studioStage `HallEnvironment`), prefiltered, for the factory and warehouse backdrops. */
  private hallEnv: THREE.WebGLRenderTarget | null = null;
  private hallLit = false;

  /** Show backdrop `id` (the document's, else the view's); `custom` with the uploaded image's URL. */
  setBackdrop(id: BgId | null | undefined, customUrl?: string | null): void {
    // A machine photographed in a factory or a warehouse is lit as one: the hall's environment and an overhead key, on
    // a concrete floor that runs into the hall's dim distance. The panorama is not drawn behind it: its floor's
    // stripes and its camera's height are another scale than the model's.
    const hall = id === "factory" || id === "warehouse";
    this.backdrop.set(hall ? null : id, customUrl);
    this.backdropFitted = false;
    this.stage.setFloor(hall);
    if (hall) {
      this.scene.background = HALL_DISTANCE;
      this.scene.fog = new THREE.Fog(HALL_DISTANCE, 15000, 60000);
    } else if (this.scene.fog) {
      this.scene.fog = null;
      this.scene.background = this.backdrop.background;
    }
    if (hall !== this.hallLit) {
      this.hallLit = hall;
      if (hall && !this.hallEnv) {
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        this.hallEnv = pmrem.fromScene(new HallEnvironment(), 0.02);
        pmrem.dispose();
      }
      if (!this.interior) this.scene.environment = hall ? this.hallEnv!.texture : this.studioEnv?.texture ?? null;
      this.sketchGroup.visible = this.sketchesShown();
      // A photograph has no drawn edges: the bodies' edge lines are not drawn in the hall's light.
      this.edgeLook.visible = !hall;
      // The hall's key is a high bay overhead, stronger than the studio's, over less fill: the shadows a hall's photo
      // shows under a machine's covers and beside its feet.
      this.keyLight.intensity = hall ? 2.6 : STUDIO_RIG.keyIntensity;
      for (const l of this.designLights.children)
        if ((l as THREE.Light).isLight && l !== this.keyLight) (l as THREE.Light).intensity = ((l as THREE.Light).userData.studio ??= (l as THREE.Light).intensity) * (hall ? 0.4 : 1);
      this.fitShadow();
    }
  }

  /** Stand the box on the model: what is drawn of it (solids, mesh bodies, primitives). */
  private fitBackdrop(): void {
    this.backdropFitted = true;
    const box = new THREE.Box3();
    for (const g of [this.bodyGroup, this.meshBodyGroup, this.extraGroup, ...(this.unitLayer ? [this.unitLayer.group] : [])])
      g.traverse((o) => {
        if ((o as THREE.Mesh).isMesh || (o as THREE.Points).isPoints) box.expandByObject(o);
      });
    this.backdrop.fit(box.isEmpty() ? null : box);
  }

  private makeAxes(): THREE.Object3D {
    const g = new THREE.Group();
    const mk = (dir: THREE.Vector3, color: number) => {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        dir.clone().multiplyScalar(60),
      ]);
      return new THREE.Line(geo, new THREE.LineBasicMaterial({ color }));
    };
    // X→red, Y→green, Z→blue (the universal 3D axis convention).
    g.add(mk(new THREE.Vector3(1, 0, 0), 0xff3b30));
    g.add(mk(new THREE.Vector3(0, 1, 0), 0x34c759));
    g.add(mk(new THREE.Vector3(0, 0, 1), 0x0a84ff));
    return g;
  }

  // ---- geometry from rebuild ----
  setResult(result: RebuildResult | null): void {
    const began = now();
    try {
      this.drawResult(result);
    } finally {
      if (result) measured("draw", began);
    }
  }

  private drawResult(result: RebuildResult | null): void {
    this.animationPlacement.clear();
    this.result = result;
    // A rebuild replaces the body meshes the sim was driving — drop the world. A Play goes on: the world is built again
    // from the new meshes once the rebuild is drawn (syncDynamics), as the toolbar still says it plays.
    if (this.simWorld) {
      // The worker keeps its cloths: the world built next goes on from them.
      this.simWorld.dispose();
      this.simWorld = null;
      this.unitLayer?.setLiveBodies(null, () => null, new Set());
    }
    // A world still compiling was asked for the meshes this rebuild replaces.
    this.liveSim?.cancel();
    this.syncRestPeople();
    // Under live mode the world must keep running against the new geometry: schedule a debounced rebuild
    // (once this.bodies is repopulated below). Coalesces a burst of edits into ONE rebuild. A walk keeps the world it
    // walks in (a world built again stands the walker back where its file places it): leave and enter to take an edit.
    if (this.simLive && !this.walkCtl?.walking) this.scheduleLiveRebuild();
    // A BODY THE REBUILD LEFT AS IT WAS KEEPS ITS VIEW (owner, 2026-11-21): deleting the ceiling of an office of 155
    // bodies made every view again (each placed model's materials and textures cloned and uploaded, every geometry
    // uploaded) and built the batches again, about a second of this thread for one body gone. The views are taken off
    // here, put back below where their triangles are the same, and the rest are disposed; the batches keep what stays
    // (`DrawBatches.retain`). A posed run writes into the views' vertices: then every view is made again.
    const keep = !this.runPose;
    const solidsBefore = new Map(this.bodies.map((v) => [v.bodyId, v]));
    const meshesBefore = new Map((this.meshBodyGroup.children as THREE.Mesh[]).map((m) => [String(m.userData.bodyId), m]));
    const drawnBefore = [...this.bodyGroup.children, ...this.meshBodyGroup.children];
    this.bodyGroup.clear();
    this.meshBodyGroup.clear();
    this.bodies = [];
    const disposeUnkept = () => {
      for (const o of drawnBefore) if (!o.parent) disposeObject(o);
    };
    this.clearExtras();
    this.clearGroup(this.sketchGroup);
    this.hoverFace = null;
    this.clearGroup(this.hoverGroup);
    // A finding's face highlight shares its body's vertices: drawn again below on the new bodies.
    this.clearGroup(this.checkGroup);
    this.clearGroup(this.changeGroup);
    if (!result) {
      disposeUnkept();
      this.sweepInstanceShares();
      this.batches.clear();
      return;
    }

    for (const m of result.meshes) {
      const before = keep ? solidsBefore.get(m.id) : undefined;
      // A copy of a source the answer holds once (a factory hall's members) is drawn from the source's triangles with its
      // motion: the same triangles, it keeps its view and stands where its motion puts it.
      const view = m.drawn
        ? before?.mesh.userData.instanced && sameTriangles(before.drawnFrom, m.drawn.mesh)
          ? this.placeSolidInstance(Object.assign(before, { shape: m.shape, featureIds: m.featureIds }), m.drawn.matrix)
          : this.buildInstanceBodyView(result, m.id, m.featureIds, m.shape, m.drawn)
        : before && !before.mesh.userData.instanced && sameTriangles(before.drawnFrom, m.mesh)
          ? Object.assign(before, { shape: m.shape, featureIds: m.featureIds })
          : this.buildBodyView(result.occ, m.id, m.featureIds, m.shape, m.mesh);
      if (view) {
        this.bodies.push(view);
        this.bodyGroup.add(view.mesh, view.edges);
      }
    }
    this.drawFeaturePreview();
    for (const mb of result.meshBodies) {
      const before = keep ? meshesBefore.get(mb.id) : undefined;
      const drawnFrom = this.meshBodyInputs(mb);
      const same = sameInputs(before?.userData.drawnFrom as unknown[] | undefined, drawnFrom);
      // An instance whose placement moved keeps its view: it stands where its new matrix puts it.
      if (same && before!.userData.instanced && mb.instance) placeInstance(before!, mb.instance.matrix);
      this.meshBodyGroup.add(same ? before! : this.buildMeshBodyView(mb));
    }
    disposeUnkept();
    this.sweepInstanceShares();
    this.sweepSolidShares();
    this.applySemanticMeshSelection();
    this.fitShadow();
    // Captured/volumetric primitives (point clouds, gaussian splats, skeletons, scalar volumes).
    this.rodViews.clear();
    // A placement that moved since the last rebuild (the gizmo, the placement panel, the code): its file's free leads
    // go into the sockets they now reach, and a lead pulled far from its socket comes out (`snapLeads`).
    if (result.placed && !this.readOnly) {
      const st = this.store.getState(), seen = new Map<string, string>();
      for (const p of result.placed) {
        if (p.id.includes("/")) continue;
        const f = result.doc.features[p.id], key = f?.type === "externalPart" ? JSON.stringify([f.placement, result.doc.bodyMeta?.[p.id]?.transform ?? null]) : "";
        seen.set(p.id, key);
        const before = this.placementsSeen.get(p.id);
        if (before === undefined || before === key) continue;
        const ends = snapLeads(result.doc, p.id, result.rods, result.ports, p.doc);
        if (ends !== null) queueMicrotask(() => st.updateFeature(p.id, { ends } as never));
      }
      this.placementsSeen = seen;
    }
    for (const ex of result.extras ?? []) {
      try {
        // A rod's radius is its material row's when the rebuild could not say it (the tables are the page's).
        const built = ex.kind === "rod" ? buildRod(ex, ex.radius || this.rodRadius(ex.material), ex.color) : buildPrimitive(ex);
        if (ex.kind === "rod") this.rodViews.set(ex.featureId, built as RodView);
        this.extraBuilts.push(built);
        this.extraGroup.add(built.object);
      } catch (e) {
        console.warn("[viewport] primitive build failed", ex.kind, e);
      }
    }
    this.refreshStaticSketches();
    // Auto-frame only when the CONTENT set changes — a fresh document, a new/removed body or molecule —
    // never on a re-render of the same things (a representation/view/dynamics change rebuilds the doc but
    // keeps the same features, and must not yank the camera back to a fitted zoom). The signature is the
    // stable identity of what's on screen; identical signature ⇒ the user's current camera is preserved.
    const fitSig =
      result.meshes.map((m) => m.id).join(",") +
      "|" +
      result.meshBodies.map((mb) => mb.featureId ?? "").join(",") +
      "|" +
      (result.extras ?? []).map((ex) => `${ex.kind}:${ex.featureId}`).join(",");
    const nonEmpty =
      this.bodies.length > 0 || result.meshBodies.length > 0 || (result.extras?.length ?? 0) > 0;
    // Another document is framed whatever the person did to the last one's camera.
    const docKey = result.doc?.id ?? null;
    if (docKey !== this.lastFitDoc) {
      this.lastFitDoc = docKey;
      this.movedByPerson = false;
    }
    // Linked parts and the service's solids arrive after the open: each arrival re-frames a camera nobody moved.
    if (shouldAutoFrame({ contentChanged: fitSig !== this.lastFitSig, hasContent: nonEmpty, movedByPerson: this.movedByPerson })) {
      // A design that says where its camera stands (its `view` slot) opens there, as the simulation editor opens it: an
      // interior opens inside its room, not outside its closed box.
      if (!this.openOnView()) this.fit();
      this.firstFit = false;
    }
    if (nonEmpty) this.lastFitSig = fitSig;
    // Model center for explode offsets.
    const c = new THREE.Vector3();
    if (this.bodies.length) {
      for (const b of this.bodies) c.add(b.center);
      c.multiplyScalar(1 / this.bodies.length);
    }
    this.modelCenter.copy(c);
    this.backdropFitted = false;
    this.applyDisplay();
    this.terrain?.setContact(this.groundContact());
    this.setSelection(this.store.getState().selFaces, this.store.getState().selEdges);
    this.setFindingMarks(this.checkMarks);
    this.setChangeMarks(this.changeMarks);
    this.setLinkedBodies(this.linkedBodies.picked, this.linkedBodies.pointed);
    this.setResultMarks(this.resultMarks);
    this.refreshSnapIndex();
    this.refreshSketchInteract();
    this.refreshPinTargets();
    // (Re)bind skinning targets against the fresh meshes + (re)build the armature visuals. A rebuild
    // replaced every mesh, so any prior skin caches are stale — rebuild them here.
    this.buildRig();
    this.updateGizmo();
    // A REBUILD REPLACED EVERY MESH, so a run pose applied against the old ones is gone. Re-applying
    // here rather than asking the caller to is the same rule the sim's live rebuild follows: the pose
    // is a property of what this viewport is SHOWING, and a rebuild is not a decision to stop showing
    // it. Without this, opening a run and then touching anything that rebuilds (a display change, a
    // representation switch) silently snapped every body back to the design at rest — which looks
    // exactly like the run never loaded.
    this.applyRunPose();
    // The batches keep the bodies that stayed and hide the ones that went; a body made anew is batched once they settle.
    if (this.batches.retain([this.bodyGroup, this.meshBodyGroup])) this.batchesDueAt = 0;
  }

  /**
   * What a mesh body's view is made from: the rebuild's arrays and materials (a placed model's are kept between
   * rebuilds, `placedMesh`), the look its `<body>` gives it, and whether a cloth binds it. The same, the view is kept.
   */
  private meshBodyInputs(mb: MeshBodyData): unknown[] {
    const explicit = this.bodyMeta[mb.id]?.material ?? this.bodyMeta[mb.featureId]?.material;
    const cloth = (this.sessionDyn()?.bindings ?? []).some((b) => b.solver === "cloth" && b.feature === mb.featureId);
    return meshViewInputs(mb, { explicit, cloth, ownVertices: !!mb.instance && this.ownsVertices(mb) });
  }

  /**
   * SHOW A RUN'S RECORDED INSTANT — every body moved to where the run says it was.
   *
   * The matrix is `translate(centre + delta) · rotate(q) · translate(-centre)`, which is the identical
   * composition `applySim` builds for the LIVE solver, and it has to be: a recorded frame's `position` is a
   * translation DELTA from the body's rest centre and the rest centre is a property of the REBUILT
   * geometry, so only this class has both halves. Treating the delta as a world position — the reading
   * the format's own comment says three writers once had — would place every body at roughly the
   * origin and look like a broken scene rather than a wrong one.
   *
   * Returns what it could NOT do. A body in the run that this design has no mesh for is a real and
   * ordinary state (a run references several designs and the editor opened one of them), and a poser
   * that silently dropped them would make "the run rendered" unfalsifiable.
   */
  setRunPose(pose: RunBodyPose[] | null): { posed: number; missing: string[] } {
    this.runPose = pose;
    this.renderer.shadowMap.needsUpdate = true;
    // Showing no run puts every body back where the design has it.
    if (!pose) this.releasePosed();
    return this.applyRunPose();
  }

  private releasePosed(): void {
    for (const obj of this.runPosed) {
      obj.matrixAutoUpdate = true;
      obj.matrix.identity();
      obj.matrixWorldNeedsUpdate = true;
    }
    this.runPosed.clear();
    for (const [mesh, rest] of this.runRestVertices) writeVertices(mesh, rest);
    this.runRestVertices.clear();
    for (const { cloud, hidden } of this.runGrains.values()) {
      for (const obj of hidden) obj.visible = true;
      this.simGroup.remove(cloud);
      disposeObject(cloud);
    }
    this.runGrains.clear();
  }

  private applyRunPose(): { posed: number; missing: string[] } {
    const pose = this.runPose;
    if (!pose) return { posed: 0, missing: [] };
    const meshes = new Map<string, THREE.Object3D[]>();
    for (const v of this.bodies) {
      meshes.set(v.bodyId, [v.mesh, ...(v.edges ? [v.edges] : [])] as THREE.Object3D[]);
    }
    for (const child of this.meshBodyGroup.children) {
      const id = (child as THREE.Mesh).userData.bodyId as string | undefined;
      if (id) meshes.set(id, [child]);
    }
    const q = new THREE.Quaternion();
    const negPivot = new THREE.Matrix4();
    const rot = new THREE.Matrix4();
    const trans = new THREE.Matrix4();
    let posed = 0;
    const missing: string[] = [];
    // A rebuild replaced the meshes: the rest vertices kept are of meshes no longer drawn.
    for (const mesh of [...this.runRestVertices.keys()]) if (!mesh.parent) this.runRestVertices.delete(mesh);
    for (const body of pose) {
      const objs = meshes.get(body.bodyId);
      if (!objs || objs.length === 0) {
        missing.push(body.bodyId);
        continue;
      }
      const first = objs[0] as THREE.Mesh;
      if (body.grains) {
        // A granular body: its grains where the run recorded them, in place of its mesh.
        let cloud = this.runGrains.get(first)?.cloud;
        const g = cloud?.geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
        if (!cloud || !g || g.array.length !== body.grains.length) {
          if (cloud) {
            this.simGroup.remove(cloud);
            disposeObject(cloud);
          }
          const geo = new THREE.BufferGeometry();
          geo.setAttribute("position", new THREE.BufferAttribute(body.grains.slice(), 3));
          cloud = new THREE.Points(geo, new THREE.PointsMaterial({ size: 3, sizeAttenuation: false, color: 0xc9a46a }));
          cloud.frustumCulled = false;
          this.simGroup.add(cloud);
          this.runGrains.set(first, { cloud, hidden: objs });
        } else {
          (g.array as Float32Array).set(body.grains);
          g.needsUpdate = true;
        }
        for (const obj of objs) obj.visible = false;
        posed += 1;
        continue;
      }
      if (body.points) {
        // A deformable body: its vertices, as the live simulation writes them (applySim).
        if (!this.runRestVertices.has(first)) this.runRestVertices.set(first, Float32Array.from(restPositions(first)));
        writeVertices(first, body.points);
        posed += 1;
        continue;
      }
      // The rest centre in the document's frame (a placed model drawn as an instance rests at its placement).
      const c = (first.geometry ? restSphere(first)?.center : null) ?? new THREE.Vector3();
      q.set(body.quaternion[0], body.quaternion[1], body.quaternion[2], body.quaternion[3]);
      negPivot.makeTranslation(-c.x, -c.y, -c.z);
      rot.makeRotationFromQuaternion(q);
      trans.makeTranslation(c.x + body.position[0], c.y + body.position[1], c.z + body.position[2]);
      const M = trans.multiply(rot).multiply(negPivot);
      for (const obj of objs) {
        setPosed(obj, M);
        this.runPosed.add(obj);
      }
      posed += 1;
    }
    return { posed, missing };
  }

  setAnimationPreview(sampled: ThreeDDocument | null): void {
    this.animationPreviewDoc = sampled;
    if (!sampled || !this.result) {
      this.animationPlacement.clear();
      return;
    }
    const animatedIds = new Set(sampled.animation?.tracks.filter(track =>
      track.target.kind === "body" && track.channels.some(channel => channel.keys.length > 0)
    ).map(track => track.target.bodyId));
    const entries: Array<{object:THREE.Object3D;source?:BodyTransform;target?:BodyTransform}> = [];
    for (const body of this.bodies) {
      if (!animatedIds.has(body.bodyId)) continue;
      const source = this.result.doc.bodyMeta?.[body.bodyId]?.transform;
      const target = sampled.bodyMeta?.[body.bodyId]?.transform;
      entries.push({object:body.mesh,source,target},{object:body.edges,source,target});
    }
    for (const object of this.meshBodyGroup.children) {
      const id = object.userData.bodyId as string;
      if (animatedIds.has(id)) entries.push({object,target:sampled.bodyMeta?.[id]?.transform});
    }
    for (const object of [...this.highlightGroup.children, ...this.paintGroup.children, ...this.hoverGroup.children]) {
      const id = object.userData.bodyId as string;
      if (!animatedIds.has(id)) continue;
      const solid = this.bodies.some(body => body.bodyId === id);
      entries.push({object, source:solid ? this.result.doc.bodyMeta?.[id]?.transform : undefined,
        target:sampled.bodyMeta?.[id]?.transform});
    }
    try {
      this.animationPlacement.apply(entries);
    } catch (error) {
      // The evaluated source can arrive after the store sampled the playhead. Refuse an invalid
      // imported source at this final boundary too, without partially applying its placement.
      this.animationPreviewDoc = null;
      this.store.getState().refuseAnimPreview(error);
    }
  }

  setMeta(meta: Record<string, BodyMeta>): void {
    this.bodyMeta = meta;
  }

  setSemanticSelection(
    selection: ResolvedSemanticSelection | null,
    hiddenSelection: ResolvedSemanticSelection | null,
  ): void {
    this.semanticSelection = selection;
    this.hiddenSemanticSelection = hiddenSelection;
    this.applySemanticMeshSelection();
  }

  /** The materials tables' rows a cloth's fabric is read from; a live world is built again with them. */
  setSimMaterials(rows: TableMaterial[]): void {
    this.simMaterials = rows;
    if (this.simLive) this.scheduleLiveRebuild();
  }
  /** A mesh's rest vertices: copied the first time it is read here, before any simulation writes into it. */
  private restOf(mesh: THREE.Mesh): Float32Array {
    let rest = this.simRest.get(mesh);
    if (!rest) this.simRest.set(mesh, (rest = Float32Array.from(restPositions(mesh))));
    return rest;
  }
  setDisplayState(display: DisplayState, meta: Record<string, BodyMeta>, densities: Record<string, number | null>): void {
    this.display = display;
    this.bodyMeta = meta;
    this.densities = densities;
    this.activeCamera = display.ortho ? this.orthoCamera : this.camera;
    if (this.transformControls) this.transformControls.camera = this.activeCamera;
    this.updateCamera();
    this.applyDisplay();
  }

  /**
   * The placement a mesh body is drawn for, when the gizmo may move it: a body of a placed model (`mesh_<placement>`,
   * `<placement>/<body>`) drawn as an instance of its file, whose placement scales it uniformly.
   */
  private placedModelOf(bodyId: string): Extract<ThreeDDocument["features"][string], { type: "externalPart" }> | null {
    const view = this.meshBodyGroup.children.find((c) => c.userData.bodyId === bodyId);
    if (!view?.userData.instanced) return null;
    const f = this.store.getState().doc.features[view.userData.meshBodyFeatureId as Id];
    if (f?.type !== "externalPart") return null;
    const xyz = f.placement.scaleXYZ ?? [1, 1, 1];
    return Math.max(...xyz) - Math.min(...xyz) > 1e-9 ? null : f;
  }

  /** The drawn bodies of a placement: they move together. */
  private placementViews(placementId: string): THREE.Mesh[] {
    return this.meshBodyGroup.children.filter((c) => c.userData.meshBodyFeatureId === placementId) as THREE.Mesh[];
  }

  /** Attach/position the transform gizmo to the selected body (model mode). */
  updateGizmo(): void {
    if (this.gizmoDragging) return;
    if (this.readOnly) {
      this.transformControls.detach();
      this.gizmoBodyId = null;
      return;
    }
    const st = this.store.getState();
    // Pose mode: the gizmo rotates the selected BONE (not a body). Route there.
    if (st.poseMode) return this.updatePoseGizmo();
    this.poseGizmoBoneId = null;
    const bodyId = st.selectedBody;
    const body = bodyId ? this.bodies.find((b) => b.bodyId === bodyId) : null;
    const placed = !body && bodyId ? this.placedModelOf(bodyId) : null;
    this.gizmoPlacement = null;
    if (!bodyId || !(body || placed) || st.mode !== "model" || st.rodTool) {
      this.transformControls.detach();
      this.gizmoBodyId = null;
      return;
    }
    if (placed) {
      // A placed model (a GLB, a glTF …) drawn as an instance of its file: the gizmo holds its placement.
      (this.transformControls as unknown as { setSpace?: (s: string) => void }).setSpace?.("world");
      this.transformControls.setMode(st.gizmoMode);
      const snapOn = st.snap.enabled && st.snap.grid;
      this.transformControls.setTranslationSnap(snapOn ? st.snap.gridSize : null);
      this.transformControls.setRotationSnap(snapOn ? Math.PI / 12 : null);
      this.transformControls.setScaleSnap(snapOn ? 0.1 : null);
      const p = placed.placement;
      this.gizmoPivot = [p.position[0], p.position[1], p.position[2]];
      this.gizmoProxy.position.set(p.position[0], p.position[1], p.position[2]);
      this.gizmoProxy.quaternion.set(p.quaternion[0], p.quaternion[1], p.quaternion[2], p.quaternion[3]);
      this.gizmoProxy.scale.setScalar(p.scale || 1);
      this.gizmoProxy.updateMatrixWorld();
      this.transformControls.attach(this.gizmoProxy);
      this.gizmoBodyId = bodyId;
      this.gizmoPlacement = placed.id;
      return;
    }
    if (!body) return;
    (this.transformControls as unknown as { setSpace?: (s: string) => void }).setSpace?.("world");
    this.transformControls.setMode(st.gizmoMode);
    // Snap gizmo moves to the grid (and rotations to 15°) when grid snap is on.
    const snapOn = st.snap.enabled && st.snap.grid;
    this.transformControls.setTranslationSnap(snapOn ? st.snap.gridSize : null);
    this.transformControls.setRotationSnap(snapOn ? Math.PI / 12 : null);
    this.transformControls.setScaleSnap(snapOn ? 0.1 : null);
    const meta = st.doc.bodyMeta?.[bodyId]?.transform;
    // A body with no committed transform anchors the triad on the SELECTED FACE's center (if a face on
    // this body is picked) — the user expects the gizmo to sit on the face they clicked, not the body's
    // centroid. Once a transform exists we keep its stored pivot so re-grabs stay coherent (a single
    // baked transform means we can't re-anchor mid-move without losing the prior placement).
    const faceCenter = meta ? null : this.selectedFaceCenter(bodyId);
    const pivot = meta?.pivot ?? faceCenter ?? [body.center.x, body.center.y, body.center.z];
    this.gizmoPivot = pivot;
    const pos = meta?.position ?? pivot;
    const q = meta?.quaternion ?? [0, 0, 0, 1];
    const sc = meta?.scale ?? 1;
    this.gizmoProxy.position.set(pos[0], pos[1], pos[2]);
    this.gizmoProxy.quaternion.set(q[0], q[1], q[2], q[3]);
    this.gizmoProxy.scale.set(sc, sc, sc);
    this.gizmoProxy.updateMatrixWorld();
    this.transformControls.attach(this.gizmoProxy);
    this.gizmoBodyId = bodyId;
  }

  private onGizmoChange(): void {
    // Pose mode drives a bone, not a body.
    if (this.store.getState().poseMode) return this.onPoseGizmoChange();
    if (!this.gizmoBodyId) return;
    const p = this.gizmoProxy;
    this.pendingGizmo = {
      position: [p.position.x, p.position.y, p.position.z],
      quaternion: [p.quaternion.x, p.quaternion.y, p.quaternion.z, p.quaternion.w],
      scale: (p.scale.x + p.scale.y + p.scale.z) / 3,
      pivot: this.gizmoPivot,
    };
    // LIVE RIGID DRAG: feed the world the new kinematic target; the solver moves the body toward it,
    // resolving collisions, and applySim() (in the loop) writes the resolved pose onto the mesh. We do NOT
    // touch the mesh matrix directly here — physics, not the gizmo, drives the body while grabbed.
    if (this.gizmoGrabbing && this.simWorld && this.gizmoBodyId) {
      const t = new THREE.Vector3();
      p.getWorldPosition(t);
      this.simWorld.setKinematicTarget(this.gizmoBodyId, [t.x, t.y, t.z]);
      return;
    }
    // LIVE ASSEMBLY DRAG: if the dragged body is a constraint-participating component (an external part in
    // an assembly), write its placement to the doc EVERY frame so the live constraint solver relaxes the
    // rest of the assembly toward its mates WHILE we drag (positions in → the mated parts follow, rotation
    // included). Composes with the rigid grab path above (which returns first for a live rigid body — a part
    // that is also rigid uses grab). We still fall through to the visual-preview delta so the dragged part's
    // own mesh tracks the gizmo. Gated on a live constraint solve so it's free when assemblies aren't active.
    if (this.gizmoDragging && this.gizmoBodyId && this.isConstraintPart(this.gizmoBodyId)) {
      const g = this.gizmoProxy;
      this.store.getState().movePartLive(this.gizmoBodyId, {
        position: [g.position.x, g.position.y, g.position.z],
        quaternion: [g.quaternion.x, g.quaternion.y, g.quaternion.z, g.quaternion.w],
        scale: (g.scale.x + g.scale.y + g.scale.z) / 3,
      });
    }
    // Realtime path: move the mesh/edges by the world-space delta since drag start (proxyNow · proxy0⁻¹).
    // No OCC rebuild — the geometry is just re-parented under a live matrix, so dragging is instant and the
    // "Rebuilding…" indicator never appears mid-gesture. The authoritative rebuild runs once on drag end.
    if (this.gizmoDragging && this.gizmoDragM0inv && this.gizmoDragViews.length > 0) {
      p.updateMatrixWorld();
      const delta = p.matrixWorld.clone().multiply(this.gizmoDragM0inv);
      const applyDelta = (obj: THREE.Object3D) => setPosed(obj, delta);
      for (const v of this.gizmoDragViews) {
        applyDelta(v.mesh);
        applyDelta(v.edges);
      }
      // Carry the selection highlight (face fill / edge outline) on the dragged body along with it, so it
      // tracks the geometry live instead of dangling at the pre-drag pose.
      for (const h of this.highlightGroup.children) {
        if (h.userData.bodyId === this.gizmoBodyId) applyDelta(h);
      }
      return;
    }
    // Fallback (copy-on-drag, or no view captured): throttle the heavy OCC rebuild to one per frame.
    if (!this.gizmoRAF) {
      this.gizmoRAF = requestAnimationFrame(() => {
        this.gizmoRAF = 0;
        this.flushGizmo();
      });
    }
  }

  /** End the realtime gizmo preview. We deliberately LEAVE the delta matrices in place: the commit on
   *  drag end schedules a rebuild that disposes these meshes and rebuilds fresh geometry baked at the
   *  final transform, so the dragged position holds continuously (no one-frame snap back to origin). Only
   *  the tracking refs are cleared. */
  private endGizmoPreview(): void {
    this.gizmoDragViews = [];
    this.gizmoDragM0inv = null;
  }

  // ── Simulation — the CLIENT preview of the unified dynamics engine. Builds a portable SimWorld from the
  // authored bodies + the doc's DynamicsSpec, steps it (rigid / particles / cloth / soft, all CPU), and
  // applies each frame to the live meshes. The SAME SimWorld runs on the backend authoritatively; here
  // it's an optional instant preview. ────────────────────────────────────────────────────────────────
  /** Build the multi-solver SimWorld: solids → rigid; a meshBody bound to cloth/soft/particles → that
   *  solver on its geometry. Bounding sphere for rigid; vertices for deformables. */
  /** The runtime CONTEXT the world is being built/stepped for — Play beats animation beats edit-time. The
   *  active solver-family set is derived from each family's activation level against this phase. */
  private currentPhase(): DynPhase {
    return runtimePhase(this.simRunning, this.store.getState().animPlaying);
  }

  /** The Touch mode: what a press means in the live world (./touch.ts). */
  private touching(): boolean {
    return this.store.getState().domainMode === "touch";
  }
  /** The document's dynamics, with its rods live while Touch is on: a finger pushes pins only in a running world. */
  /** The dynamics the viewport runs: the file's, with this session's physics switch over it (never written). */
  private sessionDyn(): NonNullable<ThreeDDocument["dynamics"]> {
    const st = this.store.getState();
    return sessionDynamics(st.doc.dynamics, st.physicsSession);
  }

  private liveDynamics(): NonNullable<ThreeDDocument["dynamics"]> {
    const dyn = this.sessionDyn() ?? {};
    if (!this.touching() || !this.store.getState().rebuildResult?.rods?.length) return dyn;
    return { ...dyn, activation: { ...(dyn.activation ?? {}), rod: "always" } };
  }

  private buildSimWorld(): void {
    this.drawCounts.builds++;
    if (this.walkCtl?.walking) this.drawCounts.buildsWalking++;
    // Not before every placed file the world needs is drawn, and never without one that did not read.
    const held = this.partsHeld();
    if (held.pending || held.missing.length) {
      if (held.missing.length) console.warn(`[viewport] not simulated: ${held.missing.join(", ")} did not read, and the world does not run without their bodies`);
      return;
    }
    const authored = this.liveDynamics();
    // Only the families whose activation level is live in the current phase go into the world. `enabled` is
    // the derived, phase-specific set the downstream engine (SimWorld / documentToSimBodies / mjcf) reads.
    this.builtPhase = this.currentPhase();
    const dyn = { ...authored, enabled: activeSolvers(authored, this.builtPhase) };
    this.simWorld?.dispose();
    this.simWorld = null;
    this.unitLayer?.setLiveBodies(null, () => null, new Set());
    this.simRigidViews.clear();
    for (const mesh of this.simDeformMeshes.values()) clearPressure(mesh);
    this.simDeformMeshes.clear();
    this.disposeSimViz();
    this.clearGroup(this.simGroup);
    this.particleFeatureIds.clear();
    this.liveMoleculeFeatureIds.clear();
    this.simFluidCloud = null;

    // Tessellated geometry → BodyGeom[], plus lookups to the three.js meshes (for rendering the result).
    const geoms: BodyGeom[] = [];
    const viewByBody = new Map<string, BodyView>();
    const meshByFeature = new Map<string, THREE.Mesh>();
    const bs = (m: THREE.Mesh) => {
      const geo = m.geometry as THREE.BufferGeometry;
      geo.computeBoundingSphere();
      return geo.boundingSphere;
    };
    for (const v of this.bodies) {
      const m = v.mesh as THREE.Mesh;
      // A copy drawn from its source's triangles rests where its motion puts it: its centre and vertices are placed, and
      // its source's vertices go once, its convex pieces made once per source (`BodyGeom.instance`).
      const sphere = m.userData.instanced ? restSphere(m) : bs(m);
      if (!sphere) continue;
      viewByBody.set(v.bodyId, v);
      const posAttr = (m.geometry as THREE.BufferGeometry).getAttribute("position") as
        | THREE.BufferAttribute
        | undefined;
      geoms.push({
        featureId: v.bodyId,
        // THE LINEAGE, so a document's bindings and joints resolve here as they do headlessly. Without
        // it a robot document compiled in the editor to bodies nothing was bound to and joints pointing
        // at bodies that did not exist, while every headless tier was fine.
        featureLineage: v.featureIds,
        bodyId: v.bodyId,
        center: [sphere.center.x, sphere.center.y, sphere.center.z],
        radius: Math.max(sphere.radius, 1),
        // The OCC tessellation: a hull (or convex pieces) for Rapier; its triangles where a cloth rests on it.
        ...(m.userData.instanced && posAttr
          ? { instance: { key: m.geometry.uuid, vertices: posAttr.array as Float32Array, matrix: restMatrix(m).elements.slice() } }
          : { vertices: posAttr ? new Float32Array(posAttr.array as Float32Array) : undefined }),
        ...(posAttr ? { indices: solidIndices(m.geometry as THREE.BufferGeometry, posAttr.count) } : {}),
        isMesh: false,
      });
    }
    for (const child of this.meshBodyGroup.children) {
      const m = child as THREE.Mesh;
      const sphere = restSphere(m);
      if (!sphere) continue;
      const featureId = m.userData.meshBodyFeatureId ?? m.userData.bodyId;
      const geo = m.geometry as THREE.BufferGeometry;
      const idx = geo.getIndex();
      viewByBody.set(m.userData.bodyId, {
        bodyId: m.userData.bodyId,
        mesh: m,
        edges: m,
      } as unknown as BodyView);
      meshByFeature.set(featureId, m);
      const physics = this.store.getState().rebuildResult?.meshBodies.find((b) => b.id === m.userData.bodyId)?.physics;
      // The mesh's own uv map (an imported file's, on uv1; uv is the paint atlas): a cloth's u is its u axis.
      const sourceUv = geo.getAttribute("uv1") as THREE.BufferAttribute | undefined;
      geoms.push({
        featureId,
        bodyId: m.userData.bodyId,
        ...(physics ? { physics } : {}),
        center: [sphere.center.x, sphere.center.y, sphere.center.z],
        radius: Math.max(sphere.radius, 1),
        // A placed model drawn as an instance goes as its file's vertices and its placement: one copy of a file's arrays
        // reaches the world's worker for all its placements, and its convex pieces are made once per file (`instance`).
        ...(m.userData.instanced
          ? { instance: { key: geo.uuid, vertices: (geo.getAttribute("position") as THREE.BufferAttribute).array as Float32Array, matrix: restMatrix(m).elements.slice() } }
          : { vertices: Float32Array.from(this.restOf(m)) }),
        indices: idx ? (m.userData.instanced ? (idx.array as Uint32Array) : new Uint32Array(idx.array as ArrayLike<number>)) : undefined,
        ...(sourceUv ? { uv: new Float32Array(sourceUv.array as Float32Array) } : {}),
        ...(m.userData.sourceVertex ? { sourceVertex: m.userData.sourceVertex as Uint32Array } : {}),
        isMesh: true,
      });
    }

    if (!this.liveSim) {
      this.liveSim = LiveSim.start(undefined, this.liveIdentity);
      if (this.liveSim) {
        this.liveSim.onStated = (state, states) => window.dispatchEvent(new CustomEvent("commandagi:viewer-stated", { detail: { state, states } }));
        // Where the world runs (a server place while this page falls behind): the domain bar shows it.
        this.liveSim.onPlace = (m) => window.dispatchEvent(new CustomEvent("commandagi:viewer-place", { detail: m }));
        if (this.wantedState !== undefined) this.liveSim.setState(this.wantedState);
      }
    }
    if (!this.liveSim) {
      console.info("[viewport] not simulated: the page has no app bundle to start the simulation's worker from");
      return;
    }
    // The declared scene's robots' definitions, read once through the host: a person's (its base floats) is placed as its
    // bodies by the compile and drawn as its skinned model (./personLayer). The world is built once they have read.
    if (this.readPersonModels()) return;
    // The files the scene names besides definitions, read by their refs from the design first: a plant station's PLC
    // program (its .st file, sim-ops.js readPlcPrograms) and a policy's (a G1's walking network, sim-policies.js policyFileRefs).
    if (this.readSceneFiles()) return;
    // Every definition the scene's robots name that read, by the ref the scene writes: the compile places a person by
    // it, and the host's engine and its policies are given the same (a G1's locomotion reads its joints by name).
    const devices = Object.fromEntries(this.robotDefinitions);
    // THE ONE COMPILER, then the one engine, both in the viewport's worker: the compile makes a hull of each solid, which
    // took the page's thread for half a minute on the exocortex helmet. The page meanwhile draws every mesh at rest.
    // The page's preview gives a cloth at most 16 sub-steps a step: a stiff fabric then acts stiffer than it is (the
    // dynamics panel says so); a recorded run (simRecord) resolves it.
    const placed = this.sceneDoc();
    const doc = this.withPlcTexts(placed.doc);
    const input = { doc: { ...doc, dynamics: { ...dyn, ...(placed.bindings.length ? { bindings: [...(dyn.bindings ?? []), ...placed.bindings] } : {}) } }, geoms, options: { phase: this.builtPhase, linked: this.store.getState().rebuildResult?.linked, materials: this.simMaterials, clothSubsteps: 16, solidsAsHulls: true, rods: this.store.getState().rebuildResult?.rods ?? [], ports: this.store.getState().rebuildResult?.ports ?? [], devices, stated: placed.stated } };
    // A cloth that starts anew in the editor's phase settles in the worker first; the page sees it at rest.
    const files = Object.fromEntries(policyFileRefs((doc as { scene?: { policies?: Record<string, unknown>[] } }).scene).flatMap((ref) => { const b = this.sceneFiles.get(ref); return b instanceof Uint8Array ? [[ref, b]] : []; }));
    this.liveSim.build(input, this.simLive && !this.simRunning, (world) => this.simCompiled(world, viewByBody, meshByFeature), (rest) => {
      this.rodBuiltRest = new Map(Object.entries(rest));
    }, files);
  }

  /** The files the declared scene names by ref (a plant station's `.st`, a policy's network): its bytes, null when it did not read, "loading" while it reads. */
  private sceneFiles = new Map<string, Uint8Array | null | "loading">();
  /** Starts reading every file the declared scene names that has not been read; true while one is still being read. */
  private readSceneFiles(): boolean {
    const scene = (this.sceneDoc().doc as { scene?: { systems?: { kind?: string; stations?: { plc?: unknown }[] }[]; policies?: Record<string, unknown>[] } }).scene;
    const plcs = (scene?.systems ?? []).filter((y) => y.kind === "operations").flatMap((y) => (y.stations ?? []).map((s) => s.plc)).filter((p): p is string => isPlcRef(p));
    const source = this.unitSource;
    for (const ref of new Set([...plcs, ...policyFileRefs(scene)])) {
      if (this.sceneFiles.has(ref)) continue;
      this.sceneFiles.set(ref, "loading");
      void (source?.read?.(ref) ?? Promise.resolve(null)).then((b) => this.sceneFiles.set(ref, b), () => this.sceneFiles.set(ref, null)).finally(() => {
        if (![...this.sceneFiles.values()].includes("loading") && (this.simRunning || this.simLive) && !this.walkCtl?.walking) this.buildSimWorld();
      });
    }
    return [...this.sceneFiles.values()].includes("loading");
  }
  /** The document with each read `.st` ref of its plants' stations replaced by the program's text (one not read stays: the plant refuses it by name). */
  private withPlcTexts<D extends { scene?: unknown }>(doc: D): D {
    const scene = doc.scene as { systems?: { kind?: string; stations?: { plc?: unknown }[] }[] } | undefined;
    if (!scene?.systems?.some((y) => y.kind === "operations" && (y.stations ?? []).some((s) => isPlcRef(s.plc)))) return doc;
    const systems = scene.systems.map((y) => y.kind !== "operations" ? y : { ...y, stations: (y.stations ?? []).map((s) => {
      const bytes = isPlcRef(s.plc) ? this.sceneFiles.get(s.plc as string) : undefined;
      return bytes instanceof Uint8Array ? { ...s, plc: new TextDecoder().decode(bytes) } : s;
    }) });
    return { ...doc, scene: { ...scene, systems } };
  }

  /**
   * Start reading the definitions (and models) the declared scene's robots name that have not been read: true while one
   * is being read (the world is built again once all have). A definition whose base does not float is kept as no person
   * (robotDefinitions keeps every definition that read).
   */
  /** The robots' models that are people's, by their device refs. */
  private peopleModels(): Map<string, PersonModel> {
    return new Map([...this.personModels].flatMap(([ref, m]) => (m && m !== "loading" ? [[ref, m] as [string, PersonModel]] : [])));
  }

  private readPersonModels(): boolean {
    // The declared robots' and the driven units' definitions (compile's sceneRobotDevices): a forklift a policy drives is read as a person is.
    const robots = [...sceneRobotDevices(this.restSceneDoc()), ...(this.unitLayer?.personUnits() ?? []).map((u) => u.device)];
    const source = this.unitSource;
    if (!source) return false;
    for (const ref of new Set(robots)) {
      if (this.personModels.has(ref)) continue;
      this.personModels.set(ref, "loading");
      void source.model(ref, { scenes: "all" }).then((m) => {
        // Every robot's definition goes to the engine (a person, a forklift, an AMR, a G1), its model drawn or not; only
        // a person's is drawn here.
        const definition = (m as { definition?: unknown }).definition ?? null;
        if ("problem" in m) console.warn(`[viewport] the robot ${ref} does not read:`, m.problem);
        if (definition) this.robotDefinitions.set(ref, definition);
        this.personModels.set(ref, definition && "meshes" in m && floatingDynamics(definition) ? { definition, meshes: (m as { meshes: unknown[] }).meshes } : null);
      }).catch((e: unknown) => {
        // A model that does not read leaves its people out; it never holds the world back.
        console.warn(`[viewport] the robot ${ref} does not read:`, (e as Error)?.message ?? e);
        this.personModels.set(ref, null);
      }).finally(() => {
        this.syncRestPeople();
        if (![...this.personModels.values()].includes("loading") && (this.simRunning || this.simLive) && !this.walkCtl?.walking) this.buildSimWorld();
      });
    }
    return [...this.personModels.values()].includes("loading");
  }

  /** The bodies the declared scene gives by their shape alone (a bench top, a cube, its pads): ./sceneShapes. */
  private sceneShapes: SceneShapes | null = null;
  syncSceneShapes(): void {
    const doc = this.restSceneDoc() as { features?: Record<string, unknown>; scene?: { bodies?: SceneBody[]; robots?: { id?: string }[] } };
    const elsewhere = new Set([...Object.keys(doc.features ?? {}), ...(this.unitLayer?.unitIds() ?? []), ...(doc.scene?.robots ?? []).flatMap((r) => (r?.id ? [r.id] : []))]);
    const bodies = drawnShapes(doc.scene?.bodies, elsewhere);
    if (!bodies.length && !this.sceneShapes) return;
    if (!this.sceneShapes) {
      this.sceneShapes = new SceneShapes();
      this.scene.add(this.sceneShapes.group);
    }
    this.sceneShapes.sync(bodies);
  }

  /**
   * The declared scene's people where they stand, while no live world plays them: each drawn skinned (./personLayer)
   * at its bodies' starting poses (world/sim-bodies.js placeBodyRobots), so a person dropped from the Library stands
   * in the view at once, before Play. Hidden while the live world draws its own people; never a feature's mesh, so
   * nothing that batches or instances the document's meshes takes it.
   */
  syncRestPeople(): void {
    this.syncSceneShapes();
    const robots = ((this.restSceneDoc() as { scene?: { robots?: { device?: unknown }[] } }).scene?.robots ?? []).filter((r): r is { device: string } => typeof r?.device === "string");
    const units = this.unitLayer?.personUnits() ?? [];
    if (robots.length || units.length) this.readPersonModels();
    const models = this.peopleModels();
    this.syncUnitPeople(units, new Set(robots.map((r) => (r as { id?: string }).id)), models);
    // A ghost is placed but never drawn (docs/fpv-walker.md § decisions 5).
    const people = robots.filter((r) => models.has(r.device) && !(r as { ghost?: boolean }).ghost);
    const key = JSON.stringify(people);
    if (key !== this.restPeopleKey) {
      this.restPeopleKey = key;
      if (this.restPeople) {
        this.scene.remove(this.restPeople.group);
        this.restPeople.dispose();
        this.restPeople = null;
      }
      if (people.length)
        try {
          const placed = placeBodyRobots({ robots: people }, Object.fromEntries([...models].map(([ref, m]) => [ref, m.definition])));
          const layer = new PersonLayer(placed.people.map((p) => ({ id: p.id, device: p.device, look: p.look, at: p.at, yaw: p.yaw, carried: [...p.carried], cloths: p.cloths, strands: p.strands })), (placed.scene as { bodies?: { id: string; at?: number[]; rot?: number[] }[] }).bodies ?? [], models);
          if (layer.problems.length) console.warn("[viewport] people not drawn:", layer.problems.join("; "));
          this.restPeople = layer;
          this.scene.add(layer.group);
        } catch (e) {
          // A placement its definition refuses (a look out of its bounds) is said by the compile when it is played.
          console.warn("[viewport] people not drawn:", (e as Error)?.message ?? e);
        }
      // Each person's rig, an armature of the rigging tools (../model/personRig), posed again on the layer just built.
      const rigs = people.flatMap((r) => {
        try {
          const rig = personRig(r as PersonEntry, models.get(r.device)!.definition);
          return rig ? [rig] : [];
        } catch {
          return [];
        }
      });
      this.personPoseKey.clear();
      if (rigs.length || this.store.getState().personRigs.length) this.store.getState().setPersonRigs(rigs);
    }
    if (this.restPeople) this.restPeople.group.visible = !(this.simWorld && this.personLayer);
    // A unit drawn as a person (the live world's, or standing here before Play) is not drawn as its model too: a
    // design that places a person both as a `<unit>` and as its scene's robot drew the model's own meshes in the
    // skinned person's place, and the two fought in the depth buffer (white patches over every worker's clothes in
    // Factory C, 2026-11-21).
    this.unitLayer?.setLive(this.peopleIds());
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** The live world compiled in the worker: its scene's bodies mapped to this viewport's meshes. */
  private simCompiled(world: LiveWorld, viewByBody: Map<string, BodyView>, meshByFeature: Map<string, THREE.Mesh>): void {
    // Rigid bodies move their views; cloth and soft bodies write their vertices back into their meshes; a particle
    // body's mesh is replaced by its cloud.
    const compiled = world.compiled;
    // The scene's agents and the run's conversation beside the viewport (the host's sceneAgents).
    this.liveIdentity?.agents?.(((compiled.scene as { agents?: unknown[] }).agents ?? []).length && this.liveSim ? this.liveSim.sim : null);
    const fixedScene = new Set(((compiled.scene.bodies ?? []) as { id: string; type?: string }[]).filter((b) => b.type === "fixed").map((b) => b.id));
    this.simMovers = new Set(compiled.bodies.filter((m) => m.kind === "rigid" && !fixedScene.has(m.sceneId)).map((m) => m.bodyId));
    for (const m of compiled.bodies) {
      if (m.kind === "rigid") {
        const v = viewByBody.get(m.bodyId);
        if (v) this.simRigidViews.set(m.bodyId, v);
      } else if (m.kind === "cloth" || m.kind === "soft") {
        const mesh = meshByFeature.get(m.featureId);
        if (mesh) {
          // The simulation writes into its own copy of the vertices, never into an array the rebuild's cache shares.
          const geo = mesh.geometry as THREE.BufferGeometry;
          geo.setAttribute("position", (geo.getAttribute("position") as THREE.BufferAttribute).clone());
          writeVertices(mesh, this.restOf(mesh));
          this.simDeformMeshes.set(m.featureId, mesh);
        }
      } else {
        const mesh = meshByFeature.get(m.featureId);
        if (mesh) mesh.visible = false;
        this.particleFeatureIds.add(m.featureId);
      }
    }
    if (compiled.unmapped.length) console.info("[viewport] not simulated:", compiled.unmapped.join("; "));
    // The goals its people cannot reach: the editor warns of each (App.tsx).
    this.store.getState().setSimRoutes(compiled.routes ?? []);
    // The people of the scene, drawn as their skinned models; their bodies follow the frames (tickSim).
    this.personLayer?.dispose();
    this.personLayer = null;
    this.compiledPeople = compiled.people ?? [];
    this.compiledBodies = (compiled.scene.bodies ?? []) as { id: string; at?: number[]; rot?: number[] }[];
    if (this.peerLayer) this.scene.remove(this.peerLayer.group);
    this.peerLayer?.dispose();
    this.peerLayer = null;
    if (compiled.people?.length) {
      const models = this.peopleModels();
      this.personLayer = new PersonLayer(compiled.people, (compiled.scene.bodies ?? []) as { id: string; at?: number[]; rot?: number[] }[], models);
      if (this.personLayer.problems.length) console.warn("[viewport] people not drawn:", this.personLayer.problems.join("; "));
      this.simGroup.add(this.personLayer.group);
    }
    // Where the world starts each body (its units' meshes are moved by each body's turn and shift since), and the
    // robots it drives that no skinned model draws (a vehicle, a machine of bodies: the unit layer draws them moving).
    this.simStarts = new Map(((compiled.scene.bodies ?? []) as { id: string; at?: number[]; rot?: number[] }[]).map((b) => [b.id, { p: b.at ?? [0, 0, 0], q: b.rot ?? [0, 0, 0, 1] }]));
    const skinned = this.personLayer?.ids ?? new Set<string>();
    // And a unit the scene gives a body of its own id (a kit cart its AMR carries): drawn where that body is.
    const bodyIds = new Set(((compiled.scene.bodies ?? []) as { id: string }[]).map((b) => b.id));
    this.simDriven = new Set([...((compiled.scene.robots ?? []) as { id: string }[]).map((r) => r.id).filter((id) => !skinned.has(id)), ...(this.unitLayer?.unitIds() ?? []).filter((id) => bodyIds.has(id))]);
    this.simWorld = world;
    this.posedSeq = -1;
    this.syncRestPeople();
    this.rodBuiltRest = new Map();
    clothReadout.set(null);
    // A plant of the scene (its `operations` systems): its machines, the design's units, tinted by their states.
    this.liveOps?.dispose();
    this.liveOps = LiveOps.of(compiled.scene as Record<string, unknown>, (states) => this.unitLayer?.tint(states));
  }

  async simPlay(): Promise<void> {
    // Play enters the "simulation" phase — which activates every family at "during simulation" or higher,
    // a superset of the edit-time set. Rebuild unless a simulation-phase world is already up (so RESUME
    // from pause continues the running sim rather than restarting it).
    this.simRunning = true;
    if (!this.simWorld || this.builtPhase !== "simulation") this.buildSimWorld();
  }
  simPause(): void {
    this.simRunning = false;
  }
  /** One step of `dt` s of scene time (the Step button's 1/60 s), the clock stopped; resolves when its frame is applied. */
  async simStep(dt = 1 / 60): Promise<void> {
    if (!this.simWorld) this.buildSimWorld();
    this.simRunning = false;
    const world = this.simWorld;
    if (!world) return;
    this.liveSim?.clock(0);
    await world.step(dt);
    this.drawCounts.steps++;
    const frame = world.take();
    if (frame) this.drawCounts.stepTaken++;
    if (frame && world === this.simWorld) this.drawFrameOrSay(world, frame);
    else if (world === this.simWorld) this.poseBodies(world);
  }
  simReset(): void {
    this.simRunning = false;
    // Restore rigid views to identity, deformable meshes to their rest geometry, drop particle clouds.
    for (const v of this.simRigidViews.values()) {
      for (const obj of [v.mesh, v.edges]) {
        if (!obj) continue;
        obj.matrixAutoUpdate = true;
        obj.matrix.identity();
        obj.matrixWorldNeedsUpdate = true;
      }
    }
    for (const child of this.meshBodyGroup.children) (child as THREE.Mesh).visible = true;
    for (const mesh of this.simDeformMeshes.values()) {
      const rest = this.simRest.get(mesh);
      if (rest) writeVertices(mesh, rest);
      clearPressure(mesh);
    }
    clothReadout.set(null);
    this.disposeSimViz();
    this.clearGroup(this.simGroup);
    this.particleFeatureIds.clear();
    // Live MD stopped: the static molecule primitives become the on-screen copy again. Clearing this set
    // BEFORE setResult() lets the rebuild's extra-visibility pass re-show them.
    this.liveMoleculeFeatureIds.clear();
    this.simFluidCloud = null;
    this.simRigidViews.clear();
    this.simDeformMeshes.clear();
    // The worker forgets its cloths too: the next world drapes them from rest.
    this.liveSim?.forget();
    this.simWorld = null;
    this.unitLayer?.setLiveBodies(null, () => null, new Set());
    this.sceneShapes?.pose(null);
    this.unitLayer?.setLive(this.peopleIds());
    // The deformable meshes were mutated in place — a rebuild will restore them; force one is overkill, so
    // just re-run the last rebuild's geometry by nudging the store (cheap: the rebuild result is unchanged).
    this.setResult(this.result);
  }

  /** Apply the current sim frame to the meshes: rigid → matrix; cloth/soft → vertex positions; particles → cloud. */
  private applySim(frame: EngineFrame): void {
    this.renderer.shadowMap.needsUpdate = true;
    this.liveOps?.apply(frame.plant, frame.plantEvents, frame.t);
    this.simRobotsEnu = this.poseRigid(frame.rigid);
    // Deformable bodies: write the solver's live vertex positions onto the mesh geometry.
    let maxPa = 0;
    for (const p of Object.values(frame.pressure)) for (const x of p) maxPa = Math.max(maxPa, x);
    // The contact pressure is drawn on a cloth in the Field shading (a scalar over the surface); else it is fabric.
    const asData = this.display.shadeMode === "field";
    for (const [featureId, mesh] of this.simDeformMeshes) {
      const pts = frame.points[featureId];
      if (pts) writeVertices(mesh, pts);
      const pa = frame.pressure[featureId];
      if (pa && asData) drawPressure(mesh, pa, maxPa);
      else clearPressure(mesh);
      showClothSurface(mesh, !(pa && asData));
    }
    if (Object.keys(frame.pressure).length) clothReadout.set({ maxPa, cloth: frame.cloth, limited: frame.limited });
    for (const [featureId, r] of Object.entries(frame.rods)) this.rodViews.get(featureId)?.lay(r.strands);
    // Fluid (SSFR, in the render loop) + the pluggable sim-viz layer (molecular / fields / particles).
    this.updateExtraViz(frame);
  }

  /**
   * The rigid features moved by their bodies' motions (`rigid`, by body id: a turn and the centre's shift, mm): each
   * turned about its rest centre, then shifted. → where the moving ones are (m), for the view's robot markers.
   */
  private poseRigid(rigid: Record<string, { q: number[]; dp: number[] }>): [number, number, number][] {
    const q = new THREE.Quaternion(), negPivot = new THREE.Matrix4(), rot = new THREE.Matrix4(), trans = new THREE.Matrix4();
    const robots: [number, number, number][] = [];
    for (const [bodyId, v] of this.simRigidViews) {
      const x = rigid[bodyId];
      if (!x) continue;
      const c = restSphere(v.mesh as THREE.Mesh)?.center ?? new THREE.Vector3();
      if (this.simMovers.has(bodyId)) robots.push([(c.x + x.dp[0]!) / 1000, (c.y + x.dp[1]!) / 1000, (c.z + x.dp[2]!) / 1000]);
      q.set(x.q[0]!, x.q[1]!, x.q[2]!, x.q[3]!);
      negPivot.makeTranslation(-c.x, -c.y, -c.z);
      rot.makeRotationFromQuaternion(q);
      trans.makeTranslation(c.x + x.dp[0]!, c.y + x.dp[1]!, c.z + x.dp[2]!);
      const M = trans.multiply(rot).multiply(negPivot);
      for (const obj of v.edges && v.edges !== v.mesh ? [v.mesh, v.edges] : [v.mesh]) if (obj) setPosed(obj, M);
    }
    return robots;
  }

  /** Tessellated per-body collision geometry (mm) for compiling a sim launch artifact. */
  simGeometry(): import("./viewportApi").SimBodyGeometry[] {
    const out: import("./viewportApi").SimBodyGeometry[] = [];
    const assets = new Map((this.store.getState().rebuildResult?.meshBodies ?? []).flatMap((b) => (b.physics ? [[b.id, b.physics] as const] : [])));
    const pull = (m: THREE.Mesh, featureId: string, bodyId: string, isMesh: boolean, lineage: readonly string[] = []) => {
      const geo = m.geometry as THREE.BufferGeometry;
      const posAttr = geo.getAttribute("position") as THREE.BufferAttribute | undefined;
      if (!posAttr) return;
      const sphere = restSphere(m);
      const c = sphere?.center ?? new THREE.Vector3();
      const idx = geo.getIndex();
      // Index defaults to a trivial 0..N triangle list when the geometry is non-indexed.
      const indices = idx
        ? Array.from(idx.array as ArrayLike<number>)
        : Array.from({ length: posAttr.count }, (_, i) => i);
      const sourceUv = isMesh ? (geo.getAttribute("uv1") as THREE.BufferAttribute | undefined) : undefined;
      out.push({
        featureId,
        bodyId,
        featureLineage: [...lineage],
        vertices: Array.from(m.userData.instanced ? restPositions(m) : (posAttr.array as Float32Array)),
        indices,
        ...(sourceUv ? { uv: Array.from(sourceUv.array as Float32Array) } : {}),
        ...(isMesh && m.userData.sourceVertex ? { sourceVertex: Array.from(m.userData.sourceVertex as Uint32Array) } : {}),
        center: [c.x, c.y, c.z],
        radius: Math.max(sphere?.radius ?? 1, 1),
        isMesh,
        ...(assets.has(bodyId) ? { physics: assets.get(bodyId)! } : {}),
      });
    };
    for (const v of this.bodies) pull(v.mesh as THREE.Mesh, v.bodyId, v.bodyId, false, v.featureIds);
    for (const child of this.meshBodyGroup.children) {
      const m = child as THREE.Mesh;
      pull(m, m.userData.meshBodyFeatureId ?? m.userData.bodyId, m.userData.bodyId, true);
    }
    return out;
  }

  /**
   * Step the design's own scene for `seconds` of scene time and answer its frames (step 0 first) with the scene that
   * lays them out. The launch records them in the run it opens, so the run says what the simulator did rather than
   * naming a simulator that never ran (docs/worlds-and-runs.md § the 3D document). A world of its own, thrown away
   * after: the preview and the document are untouched.
   */
  async simRecord(seconds: number, commands: readonly SimCommand[], recorder: SimRecorder): Promise<SimRecord | null> {
    const compiled = this.compileSimScene();
    if (!compiled.bodies.length) return null;
    await ensureRapier();
    const world = new EngineWorld(compiled);
    try {
      await recorder.begin(compiled.scene);
      const stepped = await stepSimulation(world.engine, { hz: compiled.scene.hz ?? 240, seconds, commands, recorder });
      return { scene: compiled.scene, ...stepped };
    } finally {
      world.dispose();
    }
  }

  /**
   * The document with the scenes its `<externalPart … scene />` placements bring (world/placed-scenes.js), from the
   * placed documents the page has read (`partGeomCache`): what the world compiles and the rest people stand in. A
   * placement whose scene cannot come (not 3d, a cycle, a field the carrying does not know) is refused by name here.
   */
  private placedScene: { doc: ThreeDDocument; parts: unknown; out: { doc: ThreeDDocument; stated: Record<string, string>; bindings: DynamicsBinding[] } } | null = null;
  /** → the document with what comes, the bodies placed scenes state (the compile's `stated`) and the bindings of the placed files' features. */
  private sceneDoc(): { doc: ThreeDDocument; stated: Record<string, string>; bindings: DynamicsBinding[] } {
    const { doc, partGeomCache } = this.store.getState();
    if (this.placedScene?.doc === doc && this.placedScene.parts === partGeomCache) return this.placedScene.out;
    const read = (f: { path?: string; fileName?: string }) => {
      const got = partGeomCache.get(linkedModelCacheKey(f as never));
      const placedDoc = got?.kind === "document" ? got.doc : got?.kind === "mesh" ? got.document : undefined;
      return placedDoc ? { doc: placedDoc, at: f.path ?? f.fileName ?? "" } : null;
    };
    const placed = withPlacedScenes(doc, { at: null, read }) as { doc: ThreeDDocument; stated: Record<string, string> };
    const out = { ...placed, bindings: (placed.doc.dynamics?.bindings ?? []).slice((doc.dynamics?.bindings ?? []).length) as DynamicsBinding[] };
    this.placedScene = { doc, parts: partGeomCache, out };
    return out;
  }
  /** The environment a placed scene brings (a walk file's place), when the document has none of its own. */
  placedEnvironment(): ThreeDDocument["environment"] | null {
    return this.restSceneDoc().environment ?? null;
  }
  /** The document the view stands its people in before Play: with the placed scenes it can read now (none while one is refused: the build says why). */
  private restSceneDoc(): ThreeDDocument {
    try {
      return this.sceneDoc().doc;
    } catch (e) {
      console.warn("[viewport] a placed file's scene does not come:", (e as Error)?.message ?? e);
      return this.store.getState().doc;
    }
  }

  /** The design compiled at the simulation phase: what Play steps, and what a launch records. */
  private compileSimScene() {
    const geoms: BodyGeom[] = this.simGeometry().map((g) => ({
      ...g,
      vertices: Float32Array.from(g.vertices),
      indices: Uint32Array.from(g.indices),
      ...(g.uv ? { uv: Float32Array.from(g.uv) } : {}),
    }));
    const authored = this.sessionDyn() ?? {};
    const placed = this.sceneDoc();
    return documentToSimScene(
      { ...placed.doc, dynamics: { ...authored, ...(placed.bindings.length ? { bindings: [...(authored.bindings ?? []), ...placed.bindings] } : {}), enabled: activeSolvers(authored, "simulation") } },
      geoms,
      { phase: "simulation", linked: this.store.getState().rebuildResult?.linked, materials: this.simMaterials, stated: placed.stated },
    );
  }

  /**
   * What a run's scene ids mean in this design (the scene's ids are slugs of the bodies' and joints' ids), the
   * deformable bodies' rest vertices, and the design and bodies the assembly solve places the jointed bodies in.
   */
  /**
   * The bodies of a run that move the design's own units (`<unit>-<link>`, or a unit's own id: world/sim-bodies.js
   * bodyId), which the unit layer poses: a replay does not name them as bodies the design lacks.
   */
  unitBodies(ids: readonly string[]): Set<string> {
    const units = this.unitList.filter((u) => u.scene === undefined).map((u) => u.id);
    return new Set(ids.filter((id) => units.some((u) => id === u || id.startsWith(`${u}-`))));
  }

  runDesign(): RunDesign {
    const compiled = this.compileSimScene();
    const vertices = new Map<string, ArrayLike<number>>();
    for (const child of this.meshBodyGroup.children) {
      const id = (child as THREE.Mesh).userData.bodyId as string | undefined;
      if (id) vertices.set(id, this.runRestVertices.get(child as THREE.Mesh) ?? restPositions(child as THREE.Mesh));
    }
    const bodies: RunDesign["bodies"] = {};
    for (const m of compiled.bodies) {
      const v = m.kind === "soft" || m.kind === "cloth" ? vertices.get(m.bodyId) : undefined;
      bodies[m.sceneId] = { bodyId: m.bodyId, kind: m.kind, center: m.center, ...(v ? { vertices: v } : {}) };
    }
    const joints: NonNullable<RunDesign["joints"]> = {};
    for (const j of compiled.joints) joints[j.sceneId] = { jointId: j.jointId, bodyId: j.bodyId, ...(j.relativeTo ? { relativeTo: j.relativeTo } : {}) };
    const state = this.store.getState();
    return { bodies, joints, doc: state.doc, assembly: assemblyBodies(state.rebuildResult as never) };
  }

  /** Draw the live world — called from the render loop. Its worker's clock runs when EITHER Play is active
   *  (this.simRunning) OR always-on live mode is on (this.simLive) — so editing happens inside a running
   *  world. The page only draws the frames the worker sends; it never steps physics. */
  /** What the live world's drawing did (a capture's check): ticks, frames taken and drawn. */
  private readonly drawCounts = { ticks: 0, taken: 0, frames: 0, posedWith: 0, noLayout: 0, noRaw: 0, steps: 0, stepTaken: 0, builds: 0, buildsWalking: 0 };
  private tickSim(): void {
    const world = this.simWorld;
    this.drawCounts.ticks++;
    if (!world) return;
    const t0 = performance.now();
    // Playback SPEED scales the worker's clock, not physics: 0 = paused, 0.5×/1×/2× = slower/faster. Read live
    // from the doc every frame so a speed change is instant (no world rebuild); the worker hears of a change only.
    // Walk mode on the Matrix holds the world still until the ground under the walker has come (./walk).
    this.liveSim?.clock((this.simRunning || this.simLive) && !this.walkCtl?.holdsClock() && this.store.getState().walk?.ground !== "loading" ? simSpeedOf(this.sessionDyn()) : 0);
    // The worker steps; the page draws the newest frame it sent, once. A world asleep sends none.
    const frame = world.take();
    if (frame) {
      this.drawCounts.taken++;
      this.drawFrameOrSay(world, frame);
    } else this.poseBodies(world);
    this.simMainMs += performance.now() - t0;
  }

  /** The kinds of error a frame's drawing threw (by message), each said once. */
  private readonly liveFrameErrors = new Set<string>();
  /**
   * drawLiveFrame, an error it throws said once (by its message, with its stack) and kept as the world's error (the status
   * shows it), never swallowed by the render loop: a frame that is not drawn must be seen.
   */
  private drawFrameOrSay(world: LiveWorld, frame: EngineFrame): void {
    try {
      this.drawLiveFrame(world, frame);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (!this.liveFrameErrors.has(message)) {
        this.liveFrameErrors.add(message);
        console.error(`[viewport] a frame of the live world was not drawn: ${message}`, e instanceof Error ? e.stack : "");
      }
      world.error = `a frame was not drawn: ${message}`;
    }
  }

  /**
   * One frame of the live world into the view: its rigid bodies, cloths and rods (applySim), its people and the robots
   * it drives (their skinned and node models, from the raw frame), and a touch in progress. The render loop's tick and
   * a step (the Step button, a clip's frame) both draw by it: a step that drew only the rigid bodies left every person
   * and vehicle in the pose of the first frame.
   */
  private drawLiveFrame(world: LiveWorld, frame: EngineFrame): void {
    this.drawCounts.frames++;
    this.applySim(frame);
    this.poseBodies(world);
    if (this.touching()) this.touchCtl?.frame(world);
  }

  /** The engine frame the people and the driven robots were last posed by (LiveWorld.rawSeq). */
  private posedSeq = -1;
  /**
   * The people and the robots the world drives, posed by the newest engine frame, once each: a frame of the view alone
   * carries no engine frame (its bodies are where the last one said), and an engine frame may come between two views.
   */
  private poseBodies(world: LiveWorld): void {
    const layout = this.liveSim?.sim.layout ?? null;
    if (!layout) this.drawCounts.noLayout++;
    if (!world.raw) this.drawCounts.noRaw++;
    if (!layout || !world.raw || world.rawSeq === this.posedSeq) return;
    this.posedSeq = world.rawSeq;
    this.drawCounts.posedWith++;
    this.personLayer?.setFrame(world.raw, layout);
    // A ghost is not drawn (docs/fpv-walker.md § decisions 5): the frame says who is one now.
    this.personLayer?.hide(world.ghosts);
    const { poseOf } = framePoser(layout, world.raw);
    if (this.simDriven.size) this.unitLayer?.setLiveBodies(poseOf, (id) => this.simStarts.get(id) ?? null, this.simDriven, { fields: layout.fields, row: world.raw });
    this.sceneShapes?.pose(poseOf);
    // The rigid features that move (a cart on its body), from the engine's frame: a world at a server place sends no
    // view, and a kit cart stood where it started while its AMR carried its body away.
    const rigid: Record<string, { q: number[]; dp: number[] }> = {};
    for (const m of world.compiled.bodies) {
      if (m.kind !== "rigid" || !this.simMovers.has(m.bodyId)) continue;
      const now = poseOf(m.sceneId);
      if (now) rigid[m.bodyId] = rigidOf(m, now.p as [number, number, number], now.q as [number, number, number, number]);
    }
    if (Object.keys(rigid).length) this.simRobotsEnu = this.poseRigid(rigid);
  }

  /** True when a body is a rigid participant in a running live world (so a drag should route through grab). */
  private isLiveRigidBody(bodyId: string): boolean {
    return this.simLive && !!this.simWorld && this.simRigidViews.has(bodyId);
  }

  /** True when the dragged body is an assembly COMPONENT (external part) and a live constraint solve is
   *  running — so a gizmo drag should stream its placement into the doc for the constraint solver to relax
   *  the rest of the assembly live. Cheap guard: only when live + the constraint solver is enabled. */
  private isConstraintPart(bodyId: string): boolean {
    if (!this.simLive) return false;
    const st = this.store.getState();
    const dyn = this.sessionDyn();
    if (!familyActiveInPhase(activationOf(dyn, "constraint"), this.builtPhase)) return false;
    const f = st.doc.features[bodyId];
    return !!f && f.type === "externalPart";
  }

  /** Is there any body/mesh to simulate? Gates the edit-time live loop so opening a static part never
   *  eagerly loads the physics engine (even though assembly defaults to "always"). */
  private hasSimGeometry(): boolean {
    if (this.bodies.length > 0 || this.meshBodyGroup.children.length > 0 || this.rodViews.size > 0) return true;
    // A molecule feature is neither a B-rep body nor a mesh body — it decodes to an ExtraPrimitive in
    // extraGroup — so it would otherwise never count as "geometry to simulate", and the molecular MD
    // solver (the temperature slider's jitter) would stay permanently off. It IS what that solver steps,
    // so a document carrying one has sim geometry. Whether the loop actually RUNS still gates on the
    // molecular family having edit-time work (activation "always" ⇔ live), so a molecule opened at rest
    // (live:false) still never spins up the engine.
    const features = this.store.getState().doc.features;
    for (const id in features) {
      if (features[id]?.type === "molecule") return true;
    }
    // A plant (an `operations` system of the declared scene) is simulated with no body at all.
    return ((this.restSceneDoc().scene as { systems?: { kind?: string }[] } | undefined)?.systems ?? []).some((y) => y.kind === "operations");
  }

  /** Lazily create + resume the ONE shared AudioContext. MUST be called from inside a user gesture
   *  (pointerdown / drag start) — the browser's autoplay policy blocks an AudioContext started otherwise. */
  private ensureAudio(): void {
    try {
      if (!this.audioCtx) {
        const AC = window as unknown as {
          AudioContext?: typeof AudioContext;
          webkitAudioContext?: typeof AudioContext;
        };
        const Ctor = AC.AudioContext ?? AC.webkitAudioContext;
        if (Ctor) this.audioCtx = new Ctor();
      }
      if (this.audioCtx && this.audioCtx.state === "suspended") void this.audioCtx.resume();
    } catch {
      // Non-fatal: a missing/blocked AudioContext just means silent contacts.
    }
  }

  // ── Live-edit game loop: reconcile always-on stepping + source gizmos with the current doc.dynamics. ──
  /** Reconcile the live world with doc.dynamics. Called from the React bridge whenever dynamics config
   *  (the `live` flag, `enabled` solver set, `sources`) or the geometry (rebuildResult) changes. */
  syncDynamics(): void {
    const st = this.store.getState();
    const dyn = this.liveDynamics();
    // Touch: no hover, no page scroll or browser zoom under a finger; the view's own gestures turn and zoom it.
    this.renderer.domElement.style.touchAction = this.touching() ? "none" : "";
    if (!this.touching()) this.touchCtl?.cancel();
    // Emitter handles are an authoring aid — render them whenever sources exist, live or not.
    this.syncSourceGizmos(dyn.sources ?? []);
    // The edit-time live loop runs when an "always" family has actual WORK to do, OR — while the animation
    // timeline plays — when a family is set to "during animation" (or higher). Gated on there being geometry
    // to simulate, so opening a static part never eagerly spins up the physics engine. The constraint family
    // defaults to "always" but is a no-op without mates, so it only counts as work when the doc HAS mates —
    // otherwise a plain part (no assembly) would needlessly load Rapier every time it opens.
    const hasMates = (st.doc.assembly?.mates?.length ?? 0) > 0;
    const parts = this.partsHeld();
    const live = shouldRunLiveDynamics(dyn, {
      partsPending: parts.pending,
      partsMissing: parts.missing,
      hasGeometry: this.hasSimGeometry(),
      hasMates,
      animPlaying: st.animPlaying,
    });
    // Signature of the dynamics config EXCLUDING playback speed. Speed is applied live in tickSim (it just
    // scales dt), so a speed-only change must NOT rebuild the world — a rebuild would reseed velocities and
    // visibly hitch the motion. Geometry changes rebuild via setResult, so gating here on this is safe.
    const { speed: _speed, ...dynSansSpeed } = dyn as Record<string, unknown>;
    const dynSig = JSON.stringify(dynSansSpeed);
    if (live && !this.simLive) {
      // Turning live ON: build the world (loads Rapier once) and start stepping every frame.
      this.simLive = true;
      void this.ensureLiveWorld();
    } else if (!live && this.simLive) {
      // Turning live OFF: stop always-on stepping and restore rest poses (unless Play is running).
      this.simLive = false;
      if (this.liveRebuildTimer) {
        clearTimeout(this.liveRebuildTimer);
        this.liveRebuildTimer = null;
      }
      if (!this.simRunning) this.simReset();
    } else if (live && dynSig !== this.lastDynSig) {
      // Config/geometry/phase changed while already live (solver set, sources, gravity, animation phase) —
      // the SimWorld is built from the phase-derived family set, so a change needs a fresh world. Debounced
      // so a drag/scrub coalesces into one rebuild (rebuildLiveWorld → buildSimWorld picks up currentPhase).
      // Skipped when only `speed` differs (see dynSig) so pause / slow-mo / fast-forward stay instant.
      this.scheduleLiveRebuild();
    }
    this.lastDynSig = dynSig;
    // A Play that waited for its placed files starts once they are all drawn.
    if (this.simRunning && !this.simWorld && !this.simLive && !parts.pending && !parts.missing.length) this.buildSimWorld();
  }

  /**
   * The placed files the live world waits for (still on their way) and those it cannot start without (they did not
   * read): a world built before them would run without their bodies, the stools its people sit on among them (the 2010s
   * office, 2026-11-21: four sitters fell).
   */
  private partsHeld(): { pending: boolean; missing: string[] } {
    const st = this.store.getState(), dyn = this.liveDynamics(), components = assemblyComponents(st.doc), cached = (c: never) => st.partGeomCache.has(linkedModelCacheKey(c));
    return { pending: partsPending(components, cached, st.partLoadIssues, dynamicsNames(dyn)), missing: partsMissing(components, cached, st.partLoadIssues, dynamicsNames(dyn)) };
  }

  /** Build the live world if it isn't up yet (after loading the Rapier WASM). No-op if live toggled off. */
  private async ensureLiveWorld(): Promise<void> {
    if (!this.simLive || this.simWorld) return;
    this.buildSimWorld();
  }

  /** Debounced rebuild of the live world. Strategy: coalesce a burst of edits (geometry rebuild, param
   *  scrub, source drag) into ONE `new SimWorld` after a 220ms settle — cheap CPU solvers, so a full
   *  rebuild is fine and far simpler than incremental patching. */
  private scheduleLiveRebuild(): void {
    if (!this.simLive) return;
    if (this.liveRebuildTimer) clearTimeout(this.liveRebuildTimer);
    this.liveRebuildTimer = setTimeout(() => {
      this.liveRebuildTimer = null;
      if (!this.simLive) return;
      void this.rebuildLiveWorld();
    }, 220);
  }

  private async rebuildLiveWorld(): Promise<void> {
    if (!this.simLive || this.walkCtl?.walking) return;
    this.buildSimWorld(); // disposes the previous world + clouds internally
  }

  /** Render each doc.dynamics.source as a small draggable handle at source.at, refreshing on change. */
  private syncSourceGizmos(sources: DynamicsSource[]): void {
    const seen = new Set<string>();
    for (const s of sources) {
      if (s.enabled === false) continue;
      seen.add(s.id);
      let h = this.sourceGizmos.get(s.id);
      if (!h) {
        h = this.makeSourceHandle(s);
        this.sourceGizmos.set(s.id, h);
        this.sourceGroup.add(h);
      }
      // Don't fight the user's in-progress drag of THIS handle (the store write would snap it back).
      if (this.sourceDragId !== s.id) h.position.set(s.at[0], s.at[1], s.at[2]);
      h.userData.sourceId = s.id;
      (h.material as THREE.MeshBasicMaterial).color.setHex(sourceColor(s.kind));
    }
    for (const [id, h] of [...this.sourceGizmos]) {
      if (seen.has(id)) continue;
      this.sourceGroup.remove(h);
      disposeObject(h);
      this.sourceGizmos.delete(id);
    }
  }

  private makeSourceHandle(s: DynamicsSource): THREE.Mesh {
    const geo = new THREE.SphereGeometry(4, 16, 12);
    const mat = new THREE.MeshBasicMaterial({
      color: sourceColor(s.kind),
      transparent: true,
      opacity: 0.92,
      depthTest: true,
    });
    const m = new THREE.Mesh(geo, mat);
    m.userData.isSourceHandle = true;
    m.renderOrder = 3;
    return m;
  }

  /** Begin dragging an emitter handle under the cursor (returns true if one was hit). Drags on a
   *  camera-facing plane through the handle so it tracks the cursor in view. */
  private beginSourceDrag(clientX: number, clientY: number): boolean {
    if (this.sourceGroup.children.length === 0) return false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const hit = this.raycaster.intersectObjects(this.sourceGroup.children, false)[0];
    if (!hit) return false;
    this.sourceDragId = hit.object.userData.sourceId as string;
    const n = new THREE.Vector3();
    this.activeCamera.getWorldDirection(n);
    this.sourceDragPlane.setFromNormalAndCoplanarPoint(
      n,
      (hit.object as THREE.Object3D).position.clone(),
    );
    this.suppressClick = true;
    this.ensureAudio();
    return true;
  }

  /**
   * The port markers, while the wire tool is on: a small square at each port (a socket's mouth, a pad), the wire's start
   * port in the accent colour. Rebuilt when the tool, its start or the ports change.
   */
  private syncPortMarkers(): void {
    const st = this.store.getState(), tool = st.rodTool, ports = st.rebuildResult?.ports ?? [];
    const key = `${tool ? tool.from : "off"}|${ports.length}|${st.rebuildResult ? st.rebuildResult.doc.id : ""}|${st.rebuildResult?.ports === this.portsShownList}`;
    if (key === this.portsShownFor && st.rebuildResult?.ports === this.portsShownList) return;
    this.portsShownFor = key;
    this.portsShownList = st.rebuildResult?.ports ?? null;
    this.clearGroup(this.portGroup);
    if (!ports.length) return;
    // Without the tool a socket is drawn as its hole (a dark square at its mouth); with it every port is a target.
    const geo = new THREE.BoxGeometry(1.1, 1.1, 0.3), idle = new THREE.MeshBasicMaterial({ color: 0x2563eb, transparent: true, opacity: 0.55, depthTest: false }), start = new THREE.MeshBasicMaterial({ color: 0xf59e0b, depthTest: false }), hole = new THREE.MeshBasicMaterial({ color: 0x23262b });
    const n = new THREE.Vector3(0, 0, 1);
    for (const p of tool ? ports : ports.filter((x) => x.hold === "insert")) {
      const m = new THREE.Mesh(geo, !tool ? hole : p.ref === tool.from ? start : idle);
      m.position.set(p.at[0], p.at[1], p.at[2]);
      m.quaternion.setFromUnitVectors(n, new THREE.Vector3(...p.axis).normalize());
      if (tool) m.renderOrder = 4;
      else m.position.addScaledVector(new THREE.Vector3(...p.axis), -0.14);
      m.userData.port = p.ref;
      this.portGroup.add(m);
    }
  }
  /** The port whose marker is under the cursor, or null. */
  private portAt(clientX: number, clientY: number): string | null {
    if (!this.portGroup.children.length) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const hit = this.raycaster.intersectObjects(this.portGroup.children, false)[0];
    return hit ? (hit.object.userData.port as string) : null;
  }

  /** A rod's drawn radius (mm) from its material's row (the tables along the search path), else a 22 AWG wire's. */
  private rodRadius(material: string | undefined): number {
    try {
      const s = rodSectionOf(material, undefined, this.simMaterials).section as Record<string, unknown>;
      const layers = s.layers as { d: number }[] | undefined;
      return 1000 * (layers ? layers[layers.length - 1]!.d / 2 : s.w !== undefined ? (s.h as number) / 2 : (s.d as number) / 2);
    } catch {
      return 0.725;
    }
  }

  /**
   * Begin a force drag: in a live world, the cloth or rod point nearest where the cursor meets a cloth or a rod is
   * pulled toward the cursor by the editor's hand (a spring, at most its force), on the plane through it that faces
   * the camera, while the rest of it follows. Returns true when one was grabbed.
   */
  private beginForceDrag(clientX: number, clientY: number): boolean {
    const world = this.simWorld;
    if (!world || (!this.simLive && !this.simRunning) || this.store.getState().rodTool) return false;
    const targets: THREE.Object3D[] = [...[...this.rodViews.values()].map((r) => r.object), ...this.simDeformMeshes.values()];
    if (!targets.length) return false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const hit = this.raycaster.intersectObjects(targets, false)[0];
    if (!hit) return false;
    const reach = Math.max(5, hit.distance * 0.02);
    const near = world.nearestParticle([hit.point.x, hit.point.y, hit.point.z], reach);
    if (!near) return false;
    const at = world.particleAt(near.sceneId, near.index)!;
    const n = new THREE.Vector3();
    this.activeCamera.getWorldDirection(n);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, new THREE.Vector3(...at));
    world.grabParticle(near.sceneId, near.index, at, HAND.maxForce, HAND.stiffness);
    this.forceDrag = { sceneId: near.sceneId, index: near.index, kind: near.kind, featureId: near.featureId, plane };
    this.suppressClick = true;
    return true;
  }
  private forceDragMove(clientX: number, clientY: number): void {
    const drag = this.forceDrag, world = this.simWorld;
    if (!drag || !world) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const p = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(drag.plane, p)) world.dragParticle([p.x, p.y, p.z]);
  }
  /**
   * Let go of a force drag (`pin`: held where it is). What it changed for good is written to the code: a rod bent past
   * yield gets its rest shape as its points; a cloth's pinned point becomes a pin of its binding. A deformation that
   * springs back writes nothing.
   */
  private endForceDrag(pin: boolean): void {
    const drag = this.forceDrag, world = this.simWorld;
    this.forceDrag = null;
    if (!drag || !world) return;
    // The worker answers with the world as it was let go: what the code is written from.
    void world.releaseParticle(pin, drag).then((view) => {
      if (this.readOnly) return;
      const st = this.store.getState();
      if (drag.kind === "rod") {
        const built = this.rodBuiltRest.get(drag.featureId);
        // A bend past yield is its points; a point pinned with Shift is a pin of the rod (both one edit).
        const edit = { ...(built ? rodBendEdit(view, drag.featureId, built) : null), ...(pin ? rodPinEdit(view, st.doc, drag.featureId, drag.index) : null) };
        if (Object.keys(edit).length && st.doc.features[drag.featureId]) st.updateFeature(drag.featureId, edit);
      } else if (pin) {
        const at = view.particleAt(drag.sceneId, drag.index);
        const meta = view.compiled.bodies.find((b) => b.sceneId === drag.sceneId);
        // The mesh's vertex this particle is (a welded mesh: its first vertex), as its file numbers it when it is a
        // placed file's (the pins name the file's vertices).
        const drawn = meta?.vertexMap ? Array.from(meta.vertexMap).indexOf(drag.index) : drag.index;
        const fileVertex = meta ? (this.simDeformMeshes.get(meta.featureId)?.userData.sourceVertex as Uint32Array | undefined) : undefined;
        const vertex = fileVertex && drawn >= 0 ? fileVertex[drawn]! : drawn;
        if (at && meta && vertex >= 0) st.setDynamics({ bindings: pinClothVertex(st.doc, meta.featureId, vertex, at)!.bindings });
      }
    });
  }

  /** Move the dragged emitter to the cursor's ray∩plane point and push it to the store (which, under live,
   *  schedules a debounced world rebuild so the solver consumes the source at its new position). */
  private dragSourceMove(clientX: number, clientY: number): void {
    const id = this.sourceDragId;
    if (!id) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const p = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.sourceDragPlane, p)) return;
    const h = this.sourceGizmos.get(id);
    if (h) h.position.copy(p);
    this.store.getState().updateDynamicsSource(id, { at: [p.x, p.y, p.z] });
  }

  /** Refresh the fluid + non-fluid sim visualizations from a frame — reused by both Play and the live loop. */
  private updateExtraViz(frame: SimVizFrame): void {
    // Fluid particles (frame.points["fluid"]) → a THREE.Points cloud, mirroring the sand/particle render.
    const fluid = frame.points?.["fluid"];
    if (fluid && fluid.length) {
      const cur = this.simFluidCloud?.geometry.getAttribute("position") as
        | THREE.BufferAttribute
        | undefined;
      if (!this.simFluidCloud || !cur || cur.array.length !== fluid.length) {
        if (this.simFluidCloud) {
          this.simGroup.remove(this.simFluidCloud);
          disposeObject(this.simFluidCloud);
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(fluid.slice(), 3));
        const mat = new THREE.PointsMaterial({
          size: 3.4,
          sizeAttenuation: false,
          color: 0x3aa0ff,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
        });
        this.simFluidCloud = new THREE.Points(g, mat);
        this.simFluidCloud.frustumCulled = false;
        this.simGroup.add(this.simFluidCloud);
      } else {
        (cur.array as Float32Array).set(fluid);
        cur.needsUpdate = true;
      }
      // The cloud stays visible so the render loop can route it through the screen-space fluid pipeline
      // (real refractive water — it hides the raw dots during its own passes) in every camera projection.
      if (this.simFluidCloud) this.simFluidCloud.visible = true;
    } else if (this.simFluidCloud) {
      this.simGroup.remove(this.simFluidCloud);
      disposeObject(this.simFluidCloud);
      this.simFluidCloud = null;
    }
    // Everything else (molecular atoms, scalar-field volumes, EM field lines, granular particles) flows
    // through the pluggable sim-viz seam — one registered viz per channel, each pulling from the frame.
    if (!this.simVizList) this.simVizList = createAllSimViz();
    const ctx = {
      group: this.simGroup,
      document: this.store.getState().doc,
      frame,
      camera: this.activeCamera,
      renderer: this.renderer,
      particleIds: this.particleFeatureIds as ReadonlySet<string>,
    };
    for (const viz of this.simVizList) viz.update(ctx);
  }

  /** Tear down the sim-viz layer (on world rebuild / reset / dispose). Each viz releases its own GPU state. */
  /** The scene's plants in the live world (sim/live-ops.ts), or null. */
  private liveOps: LiveOps | null = null;
  /** A recorded run's plant, replayed over the design's units (its tints, the dynamics panel's plant), while no live world runs. */
  private replayOps: LiveOps | null = null;
  private runPlant(frame: UnitFrame | null): void {
    if (!frame?.plant || frame.scene || this.liveOps) {
      this.replayOps?.dispose();
      this.replayOps = null;
      return;
    }
    this.replayOps ??= LiveOps.of(((this.restSceneDoc() as { scene?: Record<string, unknown> }).scene ?? {}), (states) => this.unitLayer?.tint(states));
    this.replayOps?.replayed(frame.fields, frame.row, frame.plant);
  }
  private disposeSimViz(): void {
    this.liveOps?.dispose();
    this.liveOps = null;
    if (!this.simVizList) return;
    for (const viz of this.simVizList) viz.dispose();
    this.simVizList = null;
  }

  /** World-space center of the currently-selected face on `bodyId` (via OCC), or null if none. */
  private selectedFaceCenter(bodyId: string): [number, number, number] | null {
    const st = this.store.getState();
    const sel = st.selFaces.find((f) => f.bodyId === bodyId);
    if (!sel || !this.result) return null;
    const body = this.result.bodies.find((b) => b.id === bodyId);
    if (!body) return null;
    const face = this.result.occ.getFaces(body.shape)[sel.faceIndex];
    if (face == null) return null;
    try {
      const c = this.result.occ.faceCenter(face);
      return [c[0], c[1], c[2]];
    } catch {
      return null;
    }
  }

  /** Highlight the datum plane under the cursor while arming a sketch — the affordance feedback the user
   *  expects when the pickable sketch planes appear. Raises the hovered quad's opacity + border. */
  /** Highlight the datum plane under the cursor while arming a sketch. Returns true if a plane was hit,
   *  so the caller can fall back to FACE hover-highlight (model faces are also valid sketch targets and
   *  need the same "this is selectable" affordance). */
  private hoverPlaneUpdate(clientX: number, clientY: number): boolean {
    if (this.pickPlaneGroup.children.length === 0) {
      this.setPlaneHover(null);
      return false;
    }
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const hits = this.raycaster.intersectObjects(this.pickPlaneGroup.children, false);
    const id = hits.length > 0 ? ((hits[0].object.userData.planeId as string) ?? null) : null;
    this.setPlaneHover(id);
    return id != null;
  }

  /** Whether the ray meets a body: then a base plane is not what a click takes (viewportPick.ts). */
  private modelUnderPointer(clientX: number, clientY: number): boolean {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    return this.raycaster.intersectObjects([...this.bodies.map((b) => b.mesh), ...this.meshBodyGroup.children], false).length > 0;
  }

  private setPlaneHover(id: string | null): void {
    if (id === this.hoverPlaneId) return;
    this.hoverPlaneId = id;
    for (const child of this.pickPlaneGroup.children) {
      const mesh = child as THREE.Mesh;
      const hovered = mesh.userData.planeId === id;
      const mat = mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = hovered ? 0.34 : 0.16;
      const edge = mesh.children[0] as THREE.LineSegments | undefined;
      if (edge) (edge.material as THREE.LineBasicMaterial).opacity = hovered ? 1 : 0.7;
    }
    this.host.style.cursor = id ? "pointer" : "";
  }

  /**
   * Start a copy-on-drag gesture: duplicate the selected body in place, then
   * retarget the gizmo to the new copy so the in-progress drag moves the copy.
   */
  private beginCopyDrag(): void {
    const st = this.store.getState();
    const srcId = st.selectedBody;
    if (!srcId || st.mode !== "model") return;
    st.duplicateBody(srcId, { translate: [0, 0, 0] });
    const bodies = this.store.getState().rebuildResult?.bodies;
    if (!bodies || bodies.length === 0) return;
    const copy = bodies[bodies.length - 1];
    this.store.getState().selectBody(copy.id);
    // Keep the current proxy position/pivot — the copy is co-located with the
    // source — but write subsequent gizmo deltas to the copy.
    this.gizmoBodyId = copy.id;
  }

  private flushGizmo(): void {
    if (this.pendingGizmo && this.gizmoBodyId) {
      const id = this.gizmoBodyId;
      const x = this.pendingGizmo;
      this.pendingGizmo = null;
      // A constraint component's final pose was already streamed to the doc (and coalesced into one undo
      // step) by movePartLive during the drag — committing a bodyMeta transform for it would be wrong (it
      // isn't a B-rep body). Everything else commits its gizmo transform normally.
      if (this.isConstraintPart(id)) return;
      // A placed model moves its placement: its file's geometry stands where the gizmo left it.
      const placement = this.gizmoPlacement ? this.store.getState().doc.features[this.gizmoPlacement as Id] : undefined;
      if (placement?.type === "externalPart") {
        const scale = Math.abs(x.scale ?? 1) > 1e-9 ? x.scale ?? 1 : placement.placement.scale;
        this.store.getState().updateFeature(placement.id, { placement: { ...placement.placement, position: x.position, quaternion: x.quaternion, scale } } as never);
        return;
      }
      this.store.getState().setBodyTransform(id, x);
    }
  }

  /**
   * The material of every body that looks the same: its material, the shading, its density tint, whether a section
   * clips it. One per look, not one per body: three.js uploads a material's uniforms again at every change of material,
   * and bunker's care unit drew 1,648 bodies with 1,648 materials that were mostly a few looks.
   */
  private lookOf(material: BodyMaterial, shadeMode: string, tint: [number, number, number] | null, clip: THREE.Plane[]): THREE.MeshPhysicalMaterial {
    const photo = !!this.photoreal;
    const faces = shadeMode === "flat" ? (this.display.ink?.faces ?? null) : null;
    const glow = faces ? (this.display.ink?.faceGlow ?? 0.6) : 0;
    const key = JSON.stringify([shadeMode, tint, clip.length, material, photo, faces, glow]);
    this.looksUsed.add(key);
    const kept = this.looks.get(key);
    if (kept) {
      kept.clippingPlanes = clip;
      return kept;
    }
    const mat = new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide });
    mat.userData.shared = true;
    const opacity = material.opacity == null ? 1 : material.opacity;
    mat.transparent = opacity < 1;
    mat.opacity = opacity;
    mat.wireframe = shadeMode === "wireframe";
    mat.flatShading = shadeMode === "flat";
    switch (shadeMode) {
      case "field": {
        // The colours are the geometry's (applyFieldColors).
        mat.vertexColors = true;
        mat.color.set("#ffffff");
        mat.metalness = 0;
        mat.roughness = 1;
        mat.envMapIntensity = 0;
        break;
      }
      case "density": {
        // One flat "temperature" color per body from its grade's density (heavier = hotter).
        mat.color.setRGB(...(tint ?? [0.55, 0.55, 0.55]));
        mat.metalness = 0;
        mat.roughness = 0.9;
        mat.envMapIntensity = 0.2;
        break;
      }
      case "flat": {
        // Matte faceted shading — material color with no reflections, so form reads by facet alone.
        mat.color.set(faces ?? material.color);
        mat.metalness = 0;
        mat.roughness = 1;
        mat.envMapIntensity = 0;
        // A host's face colour lights itself for the most part: a drawing's faces stay pale, and the edges draw it.
        if (faces) mat.emissive.set(faces).multiplyScalar(glow);
        // A drawing's edges lie on its faces: the faces stand back a step in depth so every edge is drawn over them, as
        // the landing's illustration draws them (no edge lost to the face it bounds).
        if (faces) Object.assign(mat, { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
        break;
      }
      default: {
        // material / wireframe: full PBR from the assigned material.
        // A `<body material>` may name only its colour: what it leaves out is its preset's (resolveMaterial), never
        // undefined, which became NaN in the shader and drew the body black.
        applyPhysical(mat, material, photo);
        // Its photographed maps arrive later: each one, when read, shades the look and is drawn into the shadows.
        applySurfaceMaps(mat, material, this.store.hostBridge.get()?.readRef ?? null, () => {
          this.renderer.shadowMap.needsUpdate = true;
        });
        break;
      }
    }
    mat.clippingPlanes = clip;
    mat.clipIntersection = false;
    this.looks.set(key, mat);
    return mat;
  }

  /** Apply material, visibility, edges, grid, section clipping, and explode. */
  /** A body's density shade: its grade's density over the shown bodies' range; grey with no grade. */
  private densityTint(bodyId: string): [number, number, number] {
    const d = this.densities[bodyId];
    if (d == null) return [0.55, 0.55, 0.55];
    const known = Object.values(this.densities).filter((v): v is number => v != null);
    const lo = Math.min(...known);
    const hi = Math.max(...known);
    return temperatureColor(hi - lo < 1e-6 ? 0.5 : (d - lo) / (hi - lo));
  }

  private applyDisplay(): void {
    this.animationPlacement.clear();
    // A look given here may be another material: the batches are built again from the looks once they settle.
    this.batchesDueAt = performance.now() + BATCH_SETTLE_MS;
    // presenting, no helper or marker is drawn: the origin's axes and the grid stood at a G1's feet in a task's clip
    this.grid.visible = this.display.showGrid && !PRESENT;
    this.axes.visible = this.display.showAxes !== false && !PRESENT;
    if (this.display.showTrajectories) {
      if (!this.trajectoryLayer) {
        this.trajectoryLayer = new TrajectoryLayer();
        this.scene.add(this.trajectoryLayer.group);
      }
      this.trajectoryLayer.setColorMode(this.display.trajectoryColorMode ?? "velocity");
      this.trajectoryLayer.setVisible(true);
    } else if (this.trajectoryLayer) {
      this.trajectoryLayer.setVisible(false);
    }
    this.showHiddenSketches();
    this.sketchGroup.visible = this.sketchesShown();
    const sec = this.display.section;
    let clip: THREE.Plane[] = [];
    let secNormal: THREE.Vector3 | null = null;
    let secBase: THREE.Vector3 | null = null;
    if (sec.enabled) {
      let normal: THREE.Vector3;
      let base: THREE.Vector3;
      if (sec.from) {
        // Ephemeral plane captured from a selected face/datum.
        normal = new THREE.Vector3(
          sec.from.normal[0],
          sec.from.normal[1],
          sec.from.normal[2],
        ).normalize();
        const o = new THREE.Vector3(sec.from.origin[0], sec.from.origin[1], sec.from.origin[2]);
        base = o.clone().addScaledVector(normal, sec.position);
      } else {
        normal =
          sec.plane === "XY"
            ? new THREE.Vector3(0, 0, 1)
            : sec.plane === "XZ"
              ? new THREE.Vector3(0, 1, 0)
              : new THREE.Vector3(1, 0, 0);
        base = normal.clone().multiplyScalar(sec.position);
      }
      if (sec.flip) normal.negate();
      // Cut everything on the +normal side of the plane.
      this.clipPlane.setFromNormalAndCoplanarPoint(normal.clone().negate(), base);
      clip = [this.clipPlane];
      secNormal = normal;
      secBase = base;
    }

    const shadeMode = this.display.shadeMode ?? "material";

    // Model-space bounds + a global density range — needed to normalize the field / density colormaps.
    const bounds = this.computeModelBounds();
    const fieldSrc = this.display.field?.source ?? [
      this.modelCenter.x,
      this.modelCenter.y,
      this.modelCenter.z,
    ];

    this.looksUsed.clear();
    this.edgeLook.clippingPlanes = clip;
    this.edgeLook.color.set(this.display.ink?.edges ?? EDGE_COLOR);
    const inkKey = JSON.stringify(this.display.ink ?? null);
    if (inkKey !== this.inkKey) {
      // The idle sketches and the selection are drawn in the ink's colours: drawn again when it changes.
      this.inkKey = inkKey;
      this.refreshStaticSketches();
      const st = this.store.getState();
      this.setSelection(st.selFaces, st.selEdges);
    }
    for (const b of this.bodies) {
      const meta = this.bodyMeta[b.bodyId];
      const material = meta?.material ?? DEFAULT_MATERIAL;
      // A field's colours and a photographed material's coordinates are written into the body's vertices: a copy drawn
      // from its source's triangles takes vertices of its own first.
      if (shadeMode === "field" || material.maps) this.ownSolidGeometry(b);
      // Per-vertex "temperature" from the analytic field, sampled at each vertex's model point.
      if (shadeMode === "field") this.applyFieldColors(b.mesh.geometry, this.display.field, fieldSrc, bounds);
      // A body with photographed maps carries the coordinates they repeat over (./surfaceMaps).
      if (material.maps) projectSurfaceUv(b.mesh.geometry, material.maps.size);
      else restoreSurfaceUv(b.mesh.geometry);
      b.mesh.material = this.lookOf(material, shadeMode, shadeMode === "density" ? this.densityTint(b.bodyId) : null, clip);
      const visible = meta?.visible !== false;
      b.mesh.visible = visible;
      // Over the Matrix's photoreal ground the view is a photograph: a body has no drawn edges there.
      b.edges.visible = visible && this.display.showEdges && !this.photoreal;

      // Exploded view (./explode): the body's declared line, else away from the middle, at the view's percent.
      const dir = new THREE.Vector3(...explodeOffset(b.center.toArray(), this.modelCenter.toArray(), declaredExplode(b.bodyId, this.bodyMeta), this.display.explode));
      // A copy stands at its motion's place: the offset is added to it.
      b.mesh.position.copy(dir).add(b.mesh.userData.restPosition ?? ZERO);
      b.edges.position.copy(dir).add(b.edges.userData.restPosition ?? ZERO);
    }
    for (const [key, look] of this.looks)
      if (!this.looksUsed.has(key)) {
        releaseMaterial(look);
        this.looks.delete(key);
      }

    // Kernel-free mesh bodies honor bodyMeta.visible and explode too — so hiding a source body after a sculpt commit
    // (or exploding a placed .pcb.tsx board along its declared line) moves and hides every mesh of it together.
    for (const child of this.meshBodyGroup.children) {
      const mesh = child as THREE.Mesh;
      const id = mesh.userData.bodyId as string | undefined;
      const featureId = mesh.userData.meshBodyFeatureId as string | undefined;
      if (id) mesh.visible = this.bodyMeta[metaIdOf({ id, featureIds: featureId ? [featureId] : [] }, this.bodyMeta)]?.visible !== false;
      const lookupId = id ?? featureId;
      if (lookupId) {
        mesh.userData.restPosition ??= mesh.position.clone();
        const declared = declaredExplode(lookupId, this.bodyMeta) ?? (featureId ? declaredExplode(featureId, this.bodyMeta) : null);
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        const center = mesh.geometry.boundingBox ? mesh.geometry.boundingBox.getCenter(new THREE.Vector3()) : new THREE.Vector3();
        if (mesh.userData.instanced) center.applyMatrix4(restMatrix(mesh));
        const dir = new THREE.Vector3(...explodeOffset(center.toArray(), this.modelCenter.toArray(), declared, this.display.explode));
        mesh.position.copy(dir).add(mesh.userData.restPosition as THREE.Vector3);
      }
    }
    for (const child of this.extraGroup.children) {
      const featureId = child.userData.featureId as string | undefined;
      if (!featureId) continue;
      // A molecule rendered live by the MD solver keeps its static primitive hidden (the live simGroup
      // copy is the one on screen), so this rebuild pass must not re-show the frozen ghost under it.
      child.visible =
        this.bodyMeta[featureId]?.visible !== false && !this.liveMoleculeFeatureIds.has(featureId);
    }

    this.renderer.shadowMap.needsUpdate = true;
    this.rebuildSectionCaps(secNormal && secBase ? { normal: secNormal, base: secBase } : null);
    this.rebuildPaintOverlays();
  }

  /** Where the shown bodies meet the Matrix's ground (./groundContact): their pavements' tops, in the scene's frame. */
  private groundContact(): GroundContact | null {
    if (!this.terrain) return null;
    const meshes = [...this.bodies.map((b) => b.mesh), ...(this.meshBodyGroup.children as THREE.Mesh[])].filter((m) => m.visible && m.geometry);
    return groundContact(
      meshes.map((m) => {
        const g = m.geometry as THREE.BufferGeometry;
        // Placed in the scene's frame already (a body's mesh is at its explode offset, none over the Matrix's ground); an
        // instance's are its file's, placed.
        return { positions: restPositions(m), index: (g.getIndex()?.array as ArrayLike<number> | undefined) ?? null };
      }),
    );
  }

  /** Model-space AABB across all visible bodies (used to normalize the gradient fields). */
  private computeModelBounds(): { min: [number, number, number]; max: [number, number, number] } {
    const box = new THREE.Box3();
    let any = false;
    for (const b of this.bodies) {
      if (this.bodyMeta[b.bodyId]?.visible === false) continue;
      // Each geometry's box once (a factory hall's 14,600 bodies were each measured again at every display change), placed.
      if (!b.mesh.geometry.boundingBox) b.mesh.geometry.computeBoundingBox();
      const bb = b.mesh.geometry.boundingBox;
      if (bb) {
        box.union(b.mesh.userData.instanced ? bb.clone().applyMatrix4(restMatrix(b.mesh)) : bb);
        any = true;
      }
    }
    if (!any) return { min: [-1, -1, -1], max: [1, 1, 1] };
    return { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] };
  }

  /**
   * Write a per-vertex "color" attribute onto a body geometry from the analytic field, so field shade
   * mode paints the surface with the red↔violet temperature ramp at each vertex's model-space point.
   */
  private applyFieldColors(geom: THREE.BufferGeometry, field, src, bounds): void {
    const pos = geom.getAttribute("position");
    if (!pos) return;
    const n = pos.count;
    let colorAttr = geom.getAttribute("color");
    if (!colorAttr || colorAttr.count !== n) {
      colorAttr = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
      geom.setAttribute("color", colorAttr);
    }
    const arr = colorAttr.array as Float32Array;
    // If the Simulate panel provided a result sampler, color by it (normalized over this body's range);
    // otherwise use the analytic field. This routes simulation results into the same field shading.
    const sim = this.store.getState().simSampler as
      | ((x: number, y: number, z: number) => number)
      | null;
    if (sim) {
      const raw = new Float32Array(n);
      let mn = Infinity;
      let mx = -Infinity;
      for (let i = 0; i < n; i++) {
        const v = sim(pos.getX(i), pos.getY(i), pos.getZ(i));
        raw[i] = v;
        if (v < mn) mn = v;
        if (v > mx) mx = v;
      }
      const span = mx - mn > 1e-9 ? mx - mn : 1;
      for (let i = 0; i < n; i++) {
        const [r, g, b] = temperatureColor((raw[i] - mn) / span);
        arr[i * 3] = r;
        arr[i * 3 + 1] = g;
        arr[i * 3 + 2] = b;
      }
      colorAttr.needsUpdate = true;
      return;
    }
    for (let i = 0; i < n; i++) {
      const t = sampleField(field, pos.getX(i), pos.getY(i), pos.getZ(i), src, bounds);
      const [r, g, b] = temperatureColor(t);
      arr[i * 3] = r;
      arr[i * 3 + 1] = g;
      arr[i * 3 + 2] = b;
    }
    colorAttr.needsUpdate = true;
  }

  // A transparent textured overlay per painted body (shares the body geometry + its UV atlas). Textures
  // are cached by their data URL, so rebuilding on every display change is cheap (no re-decode).
  private rebuildPaintOverlays(): void {
    for (const child of [...this.paintGroup.children]) {
      this.paintGroup.remove(child);
      ((child as THREE.Mesh).material as THREE.Material)?.dispose?.();
    }
    // B-rep bodies AND kernel-free mesh bodies both carry a paint atlas + persist bodyMeta.paint, so both
    // get an overlay here — otherwise paint applied to an imported/sculpted mesh body would vanish the
    // moment you leave Paint mode.
    const addOverlay = (bodyId: string, mesh: THREE.Mesh) => {
      const paint = this.bodyMeta[bodyId]?.paint;
      if (!paint?.tex || mesh.visible === false) return;
      if (!mesh.geometry.getAttribute("uv")) return;
      let tex = this.paintTexCache.get(paint.tex);
      if (!tex) {
        tex = new THREE.TextureLoader().load(paint.tex);
        tex.colorSpace = THREE.SRGBColorSpace;
        this.paintTexCache.set(paint.tex, tex);
      }
      const overlay = new THREE.Mesh(
        mesh.geometry,
        new THREE.MeshBasicMaterial({
          map: tex,
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          side: THREE.DoubleSide,
        }),
      );
      overlay.position.copy(mesh.position);
      overlay.quaternion.copy(mesh.quaternion);
      overlay.scale.copy(mesh.scale);
      overlay.userData.instanced = mesh.userData.instanced;
      overlay.userData.bodyId = bodyId;
      this.paintGroup.add(overlay);
    };
    for (const b of this.bodies) addOverlay(b.bodyId, b.mesh as THREE.Mesh);
    for (const child of this.meshBodyGroup.children) {
      const mesh = child as THREE.Mesh;
      const id = mesh.userData.bodyId as string | undefined;
      if (id) addOverlay(id, mesh);
    }
    if (this.animationPreviewDoc) this.setAnimationPreview(this.animationPreviewDoc);
  }

  // ── Section-view solid caps (stencil) ───────────────────────────────────────────────
  // Where the clip plane cuts a solid we fill the cross-section with a hatched cap, so the body reads
  // as solid instead of revealing its hollow back faces. Technique: per body, render its (clipped) back
  // faces incrementing and front faces decrementing the stencil buffer (colour off), then draw a plane
  // covering the cut that only paints where the stencil is non-zero (i.e. inside the solid).
  private makeHatchTexture(ground = "#c4c8d0", line = "#5b6270"): THREE.Texture {
    const s = 24;
    const cv = document.createElement("canvas");
    cv.width = cv.height = s;
    const ctx = cv.getContext("2d")!;
    ctx.fillStyle = ground;
    ctx.fillRect(0, 0, s, s);
    ctx.strokeStyle = line;
    ctx.lineWidth = 2;
    // 45° hatch that tiles seamlessly (draw the diagonal plus its two wrapped copies).
    for (const off of [-s, 0, s]) {
      ctx.beginPath();
      ctx.moveTo(off, s);
      ctx.lineTo(off + s, 0);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    return tex;
  }

  private createPlaneStencilGroup(
    geometry: THREE.BufferGeometry,
    plane: THREE.Plane,
    renderOrder: number,
  ): THREE.Group {
    const group = new THREE.Group();
    const base = new THREE.MeshBasicMaterial();
    base.depthWrite = false;
    base.depthTest = false;
    base.colorWrite = false;
    base.stencilWrite = true;
    base.stencilFunc = THREE.AlwaysStencilFunc;

    const backMat = base.clone();
    backMat.side = THREE.BackSide;
    backMat.clippingPlanes = [plane];
    backMat.stencilFail =
      backMat.stencilZFail =
      backMat.stencilZPass =
        THREE.IncrementWrapStencilOp;
    const back = new THREE.Mesh(geometry, backMat);
    back.renderOrder = renderOrder;
    group.add(back);

    const frontMat = base.clone();
    frontMat.side = THREE.FrontSide;
    frontMat.clippingPlanes = [plane];
    frontMat.stencilFail =
      frontMat.stencilZFail =
      frontMat.stencilZPass =
        THREE.DecrementWrapStencilOp;
    const front = new THREE.Mesh(geometry, frontMat);
    front.renderOrder = renderOrder;
    group.add(front);
    return group;
  }

  private rebuildSectionCaps(sec: { normal: THREE.Vector3; base: THREE.Vector3 } | null): void {
    // Tear down the previous caps (dispose only cap-owned geometry/materials, never the shared body geo).
    for (const child of [...this.capGroup.children]) {
      child.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mat = mesh.material as THREE.Material & { map?: THREE.Texture | null };
        mat.map?.dispose?.();
        mat.dispose?.();
        if (mesh.userData.capGeo) mesh.geometry.dispose();
      });
      this.capGroup.remove(child);
    }
    if (!sec) return;

    const box = new THREE.Box3();
    this.bodyGroup.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) box.expandByObject(o);
    });
    if (box.isEmpty()) return;
    const span = Math.max(box.getSize(new THREE.Vector3()).length(), 20) * 1.3;

    // A host's own hatch (`SectionState.hatch`: VibeCAD's graphite on vellum) is drawn as it is, untinted.
    const hatch = this.display.section?.hatch;
    const hatchKey = hatch ? `${hatch.ground} ${hatch.line}` : "";
    if (!this.hatchTexture || this.hatchKey !== hatchKey) {
      this.hatchTexture?.dispose();
      this.hatchTexture = hatch ? this.makeHatchTexture(hatch.ground, hatch.line) : this.makeHatchTexture();
      this.hatchKey = hatchKey;
    }

    // Orientation basis for the cap plane: local +Z aligned to the section normal.
    const z = sec.normal.clone().normalize();
    const ref = Math.abs(z.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const x = ref
      .clone()
      .sub(z.clone().multiplyScalar(ref.dot(z)))
      .normalize();
    const y = new THREE.Vector3().crossVectors(z, x).normalize();
    const basis = new THREE.Matrix4().makeBasis(x, y, z);

    // Cap tint follows the active shade mode, so a section reads the same "material" as the surface:
    // density → per-body temperature, field → temperature at the cut plane, flat → material color.
    const shadeMode = this.display.shadeMode ?? "material";
    const bounds = this.computeModelBounds();
    const fsrc = this.display.field?.source ?? [
      this.modelCenter.x,
      this.modelCenter.y,
      this.modelCenter.z,
    ];
    const capTint = (bodyId: string): [number, number, number] => {
      const material = this.bodyMeta[bodyId]?.material ?? DEFAULT_MATERIAL;
      switch (shadeMode) {
        case "density":
          return this.densityTint(bodyId);
        case "field": {
          const t = sampleField(
            this.display.field,
            sec.base.x,
            sec.base.y,
            sec.base.z,
            fsrc,
            bounds,
          );
          return temperatureColor(t);
        }
        case "flat": {
          const c = new THREE.Color(material.color);
          return [c.r, c.g, c.b];
        }
        default:
          return [1, 1, 1];
      }
    };

    let order = 1;
    for (const b of this.bodies) {
      if (b.mesh.visible === false) continue;
      const grp = this.createPlaneStencilGroup(b.mesh.geometry, this.clipPlane, order);
      grp.position.copy(b.mesh.position); // honour the explode offset
      grp.quaternion.copy(b.mesh.quaternion); // and a copy's motion
      grp.scale.copy(b.mesh.scale);
      this.capGroup.add(grp);

      const tex = this.hatchTexture.clone();
      tex.needsUpdate = true;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(span / 5, span / 5);
      const [tr, tg, tb] = hatch ? [1, 1, 1] : capTint(b.bodyId);
      const planeMat = new THREE.MeshBasicMaterial({
        map: tex,
        color: new THREE.Color(tr, tg, tb),
        side: THREE.DoubleSide,
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ReplaceStencilOp,
        stencilZFail: THREE.ReplaceStencilOp,
        stencilZPass: THREE.ReplaceStencilOp,
      });
      const planeGeo = new THREE.PlaneGeometry(span, span);
      const cap = new THREE.Mesh(planeGeo, planeMat);
      cap.userData.capGeo = true;
      cap.renderOrder = order + 0.1;
      cap.applyMatrix4(basis);
      cap.position.copy(sec.base);
      cap.onAfterRender = () => this.renderer.clearStencil();
      this.capGroup.add(cap);
      order++;
    }
  }

  /**
   * The geometry, edges and face ranges of a source's triangles, shared by every solid drawn as its copy in one answer
   * (`DrawnInstance`): one upload of a factory hall member for its hundreds of placements.
   */
  private solidShares = new Map<MeshData, { geo: THREE.BufferGeometry; lineGeo: THREE.BufferGeometry; segToEdge: number[]; faceGroups: { start: number; count: number }[] }>();

  private solidShare(result: RebuildResult, drawn: DrawnInstance) {
    const had = this.solidShares.get(drawn.mesh);
    if (had) return had;
    const mesh = drawn.mesh;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
    if (mesh.uv) geo.setAttribute("uv", new THREE.BufferAttribute(buildAtlasUVs(mesh), 2));
    geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    addRenderBevelAttributes(geo);
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    geo.userData.shared = true;
    // The source's edges in its own frame, from its observation (the answer's `sources`).
    const source = (result as { observation?: { sources?: Record<string, BodyObservation> } }).observation?.sources?.[drawn.source];
    const positions: number[] = [];
    const segToEdge: number[] = [];
    (source?.edges ?? []).forEach((e, k) => {
      const p = e.polyline;
      for (let i = 0; i + 5 < p.length; i += 3) {
        positions.push(p[i]!, p[i + 1]!, p[i + 2]!, p[i + 3]!, p[i + 4]!, p[i + 5]!);
        segToEdge.push(k);
      }
    });
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    lineGeo.userData.shared = true;
    const made = { geo, lineGeo, segToEdge, faceGroups: mesh.faceGroups ?? [{ start: 0, count: mesh.indices.length }] };
    this.solidShares.set(drawn.mesh, made);
    return made;
  }

  /** Dispose the shared solids no drawn body uses any more. */
  private sweepSolidShares(): void {
    if (!this.solidShares.size) return;
    const used = new Set(this.bodies.map((b) => b.mesh.geometry));
    for (const [key, share] of this.solidShares) {
      if (used.has(share.geo)) continue;
      this.solidShares.delete(key);
      share.geo.dispose();
      share.lineGeo.dispose();
    }
  }

  /** A solid drawn as a copy of its source's triangles, standing where `matrix` (row-major 3 × 4) puts it. */
  private buildInstanceBodyView(result: RebuildResult, bodyId: string, featureIds: string[], shape: ShapeHandle, drawn: DrawnInstance): BodyView | null {
    if (drawn.mesh.positions.length === 0) return null;
    const share = this.solidShare(result, drawn);
    const threeMesh = new THREE.Mesh(share.geo, this.lookOf(this.bodyMeta[bodyId]?.material ?? DEFAULT_MATERIAL, "material", null, []));
    threeMesh.userData.bodyId = bodyId;
    threeMesh.userData.instanced = true;
    const edges = new THREE.LineSegments(share.lineGeo, this.edgeLook);
    edges.userData.bodyId = bodyId;
    edges.userData.instanced = true;
    const view: BodyView = { bodyId, featureIds, shape, mesh: threeMesh, faceGroups: share.faceGroups, edges, segToEdge: share.segToEdge, center: new THREE.Vector3(), drawnFrom: drawn.mesh };
    return this.placeSolidInstance(view, drawn.matrix);
  }

  /** Stand a solid drawn as a copy where `matrix` (row-major 3 × 4) puts it, and its centre there. */
  private placeSolidInstance(view: BodyView, matrix: readonly number[]): BodyView {
    const m = new THREE.Matrix4().set(matrix[0]!, matrix[1]!, matrix[2]!, matrix[3]!, matrix[4]!, matrix[5]!, matrix[6]!, matrix[7]!, matrix[8]!, matrix[9]!, matrix[10]!, matrix[11]!, 0, 0, 0, 1);
    for (const o of [view.mesh, view.edges]) {
      m.decompose(o.position, o.quaternion, o.scale);
      o.userData.restPosition = o.position.clone();
      o.matrixAutoUpdate = true;
      o.updateMatrix();
    }
    const geo = view.mesh.geometry as THREE.BufferGeometry;
    if (!geo.boundingBox) geo.computeBoundingBox();
    geo.boundingBox!.getCenter(view.center).applyMatrix4(m);
    return view;
  }

  /**
   * A solid drawn as a copy, given vertices of its own in the document's frame: a look that writes into its vertices
   * (a field's colours, a photographed material's coordinates) is the body's alone.
   */
  private ownSolidGeometry(b: BodyView): void {
    if (!b.mesh.userData.instanced) return;
    const rest = restMatrix(b.mesh);
    const shared = b.mesh.geometry as THREE.BufferGeometry;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(transformPoints((shared.getAttribute("position") as THREE.BufferAttribute).array, rest.elements), 3));
    const n = shared.getAttribute("normal") as THREE.BufferAttribute | undefined;
    if (n) geo.setAttribute("normal", new THREE.BufferAttribute(transformNormals(n.array, rest.elements), 3));
    const uv = shared.getAttribute("uv") as THREE.BufferAttribute | undefined;
    if (uv) geo.setAttribute("uv", uv);
    // A face's rounded edges are measured in its own frame, which a rigid motion keeps.
    for (const name of ["aFaceUV", "aFaceBox"]) {
      const a = shared.getAttribute(name) as THREE.BufferAttribute | undefined;
      if (a) geo.setAttribute(name, a);
    }
    geo.setIndex(shared.getIndex());
    geo.computeBoundingBox();
    const lines = new THREE.BufferGeometry();
    lines.setAttribute("position", new THREE.BufferAttribute(transformPoints((b.edges.geometry.getAttribute("position") as THREE.BufferAttribute).array, rest.elements), 3));
    b.mesh.geometry = geo;
    b.edges.geometry = lines;
    for (const o of [b.mesh, b.edges]) {
      o.userData.instanced = false;
      delete o.userData.restPosition;
      o.position.set(0, 0, 0);
      o.quaternion.identity();
      o.scale.set(1, 1, 1);
      o.updateMatrix();
    }
  }

  private buildBodyView(
    occ: OccApi,
    bodyId: string,
    /** The features this body came from — see {@link BodyView.featureIds}. */
    featureIds: string[],
    shape: ShapeHandle,
    mesh: {
      positions: Float32Array;
      normals: Float32Array;
      indices: Uint32Array;
      faceGroups?: { start: number; count: number }[];
    },
  ): BodyView | null {
    if (mesh.positions.length === 0) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
    // Per-face UV atlas for surface paint (so a paint overlay can map onto this body). B-rep bodies carry
    // real per-face surface UVs + faceGroups, which buildAtlasUVs packs into the atlas.
    if (mesh.uv) geo.setAttribute("uv", new THREE.BufferAttribute(buildAtlasUVs(mesh), 2));
    geo.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
    addRenderBevelAttributes(geo);
    // Its look is given by applyDisplay, which follows every draw of a result.
    const threeMesh = new THREE.Mesh(geo, this.lookOf(this.bodyMeta[bodyId]?.material ?? DEFAULT_MATERIAL, "material", null, []));
    threeMesh.userData.bodyId = bodyId;

    geo.computeBoundingBox();
    const center = new THREE.Vector3();
    geo.boundingBox?.getCenter(center);

    const faceGroups = mesh.faceGroups ?? [{ start: 0, count: mesh.indices.length }];
    const { lineGeo, segToEdge } = this.buildEdges(occ, shape);
    const edges = new THREE.LineSegments(lineGeo, this.edgeLook);
    edges.userData.bodyId = bodyId;
    return { bodyId, featureIds, shape, mesh: threeMesh, faceGroups, edges, segToEdge, center, drawnFrom: mesh };
  }

  /** A generated/imported triangle-mesh body — direct BufferGeometry, no OCC shape, no edge overlay. */
  /**
   * The geometry and materials a mesh body is drawn with, from `positions` and `normals` (its own, or its file's for an
   * instance): its atlas and texture coordinates, its index and material ranges, and its look (its `<body>`'s, else its
   * file's materials, cloned with their textures so the viewport owns what it uploads).
   */
  private meshBodyLook(mb: MeshBodyData, positions: Float32Array, normals: Float32Array): { geo: THREE.BufferGeometry; material: THREE.Material | THREE.Material[] } {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    // The real unwrapped atlas (from rebuild's meshBodyDataFrom) — same UVs PaintMode paints against, so a
    // paint overlay maps onto this mesh body in object mode too.
    if (mb.uv && mb.uv.length === (positions.length / 3) * 2)
      geo.setAttribute("uv", new THREE.BufferAttribute(mb.uv, 2));
    // Imported textures retain their authored coordinates on uv1. The paint atlas deliberately stays on
    // uv so Paint mode and its overlays keep their existing seam-safe contract.
    if (mb.sourceUv && mb.sourceUv.length === (positions.length / 3) * 2) {
      geo.setAttribute("uv1", new THREE.BufferAttribute(mb.sourceUv, 2));
    }
    geo.setIndex(new THREE.BufferAttribute(mb.indices, 1));
    addRenderBevelAttributes(geo);
    // A placed mesh (`mesh_<placement>`) wears its placement's `<body>`: its colour and its opacity, as a STEP part does.
    // The visibility pass gives every body an entry of its own, with no material: the placement's is the look then.
    const explicit = this.bodyMeta[mb.id]?.material ?? this.bodyMeta[mb.featureId]?.material;
    let material: THREE.Material | THREE.Material[];
    if (!explicit && (mb.sourceMaterials?.length || mb.sourceMaterialDefs?.length)) {
      // Only the materials this body's triangles use (./drawnMaterials): cloning a placed document's whole list for each
      // of its bodies made bodies² materials a draw, and the page's heap rose past 3 GB of its 4 GB.
      const sources = mb.sourceMaterials?.length ? mb.sourceMaterials.length : (mb.sourceMaterialDefs?.length ?? 0);
      const { used, ranges } = drawnMaterials(sources, mb.materialGroups);
      // Clone both materials and texture objects: viewport rebuilds own/dispose their GPU resources while
      // the linked-part cache safely retains the decoded source scene for subsequent rebuilds.
      const textureClones = new Map<THREE.Texture, THREE.Texture>();
      material = mb.sourceMaterials?.length
        ? used.map((index) => {
            const source = mb.sourceMaterials![index]!;
            const clone = source.clone();
            const values = clone as unknown as Record<string, unknown>;
            for (const [key, value] of Object.entries(values)) {
              if (!(value instanceof THREE.Texture)) continue;
              let texture = textureClones.get(value);
              if (!texture) {
                texture = value.clone();
                texture.channel = 1;
                texture.needsUpdate = true;
                textureClones.set(value, texture);
              }
              values[key] = texture;
            }
            if ("side" in clone) clone.side = THREE.DoubleSide;
            clone.needsUpdate = true;
            return clone;
          })
        : used.map((index) => {
            const restored = sourceMaterialToThree(mb.sourceMaterialDefs![index]!, 1);
            if ("side" in restored) restored.side = THREE.DoubleSide;
            restored.needsUpdate = true;
            return restored;
          });
      // An imported model's flat faces get the rounded edges a solid's do (./renderBevel); its organic surfaces fit no face shape.
      for (const m of material as THREE.Material[]) {
        const std = m as THREE.MeshStandardMaterial;
        if (!std.isMeshStandardMaterial) continue;
        const physical = m as THREE.MeshPhysicalMaterial;
        const bevel = bevelScaleForMaterial({ name: m.name, metalness: std.metalness, roughness: std.roughness, transmission: physical.transmission, opacity: std.opacity, emissiveIntensity: std.emissive.getHex() ? std.emissiveIntensity : 0 });
        if (bevel > 0) applyRenderBevel(std, bevel);
      }
      geo.clearGroups();
      for (const group of ranges) geo.addGroup(group.start, group.count, group.materialIndex);
      // A malformed source with no usable ranges should still render with its first authored material.
      if (geo.groups.length === 0) geo.addGroup(0, mb.indices.length, 0);
    } else {
      // An explicit body material always wins over every authored linked-source material.
      // What a <body material> leaves out is its preset's (an undefined metalness drew nothing a shader could read);
      // its photographed maps are drawn as a solid body's are (./surfaceMaps meshBodyLook).
      material = meshBodyLook(geo, explicit ?? mb.sourceMaterial ?? DEFAULT_MATERIAL, this.store.hostBridge.get()?.readRef ?? null, () => {
        this.renderer.shadowMap.needsUpdate = true;
      });
    }
    return { geo, material };
  }

  /**
   * Whether a mesh body is drawn from vertices of its own rather than as an instance of its file: a body a simulation
   * deforms (a cloth, a soft body, particles), or a skin poses, writes into its vertices.
   */
  private ownsVertices(mb: MeshBodyData): boolean {
    const doc = this.store.getState().doc;
    const bindings = this.sessionDyn()?.bindings ?? [];
    const binding = bindings.find((b) => b.feature === mb.id) ?? bindings.find((b) => b.feature === mb.featureId) ?? globBinding(bindings, mb.id);
    if (binding && binding.solver !== "rigid") return true;
    return (doc.skins ?? []).some((skin) => skin.targetFeature === mb.featureId || skin.targetFeature === mb.id);
  }

  /**
   * The views of each placed file's geometry and look, shared by every placement drawn as its instance: one upload of
   * its vertices and one of each texture, however often it is placed (the 1970s office: 86 placements of 20 files).
   */
  private instanceShares = new Map<string, { geo: THREE.BufferGeometry; material: THREE.Material | THREE.Material[] }>();

  /** The shared view of an instance's file with its look: its key is the identity of everything it is made from. */
  private instanceShare(mb: MeshBodyData, instance: MeshInstance): { key: string; geo: THREE.BufferGeometry; material: THREE.Material | THREE.Material[] } {
    const explicit = this.bodyMeta[mb.id]?.material ?? this.bodyMeta[mb.featureId]?.material;
    const key = [instance.positions, instance.normals, mb.indices, mb.uv, mb.sourceUv, mb.sourceMaterial, mb.sourceMaterials, mb.sourceMaterialDefs, mb.materialGroups].map(identityOf).join(":") + `|${explicit ? JSON.stringify(explicit) : ""}`;
    let share = this.instanceShares.get(key);
    if (!share) {
      share = this.meshBodyLook(mb, instance.positions, instance.normals);
      share.geo.userData.shared = true;
      for (const m of Array.isArray(share.material) ? share.material : [share.material]) m.userData.shared = true;
      this.instanceShares.set(key, share);
    }
    return { key, ...share };
  }

  /** Dispose the shared views no drawn body uses any more. */
  private sweepInstanceShares(): void {
    if (!this.instanceShares.size) return;
    const used = new Set<string>();
    for (const child of this.meshBodyGroup.children) if (child.userData.instanceShare) used.add(child.userData.instanceShare as string);
    for (const [key, share] of this.instanceShares) {
      if (used.has(key)) continue;
      this.instanceShares.delete(key);
      share.geo.dispose();
      for (const m of Array.isArray(share.material) ? share.material : [share.material]) {
        for (const value of Object.values(m as unknown as Record<string, unknown>))
          if (value instanceof THREE.Texture && !value.userData?.shared) value.dispose();
        releaseMaterial(m);
      }
    }
  }

  private buildMeshBodyView(mb: MeshBodyData): THREE.Mesh {
    const instance = mb.instance && !this.ownsVertices(mb) ? mb.instance : null;
    const share = instance ? this.instanceShare(mb, instance) : null;
    const { geo, material } = share ?? this.meshBodyLook(mb, mb.positions, mb.normals);
    const explicit = this.bodyMeta[mb.id]?.material ?? this.bodyMeta[mb.featureId]?.material;
    const mesh = new THREE.Mesh(geo, material);
    if (share && instance) {
      // Its file's geometry where its placement puts it: the object's position, turn and scale (`restMatrix`).
      mesh.userData.instanced = true;
      mesh.userData.instanceShare = share.key;
      placeInstance(mesh, instance.matrix);
    }
    mesh.userData.bodyId = mb.id;
    mesh.userData.meshBodyFeatureId = mb.featureId;
    if ((this.sessionDyn()?.bindings ?? []).some((b) => b.solver === "cloth" && b.feature === mb.featureId))
      attachClothSurface(mesh, mb.sourceVertex, explicit ?? mb.sourceMaterial ?? CLOTH_LOOK);
    // A placed file's mesh: each vertex's index in the file (a cloth binding's pins name those).
    if (mb.sourceVertex?.length === (geo.getAttribute("position") as THREE.BufferAttribute).count) mesh.userData.sourceVertex = mb.sourceVertex;
    // A REFINED body carries its own cage → render map on the mesh, because `buildRig` is the only place
    // that needs it and it already resolves meshes by feature id. Skinning reads it below; nothing else
    // does, and a body that is not refined does not have one.
    if (mb.refinement) mesh.userData.cageRefinement = mb.refinement;
    mesh.userData.drawnFrom = this.meshBodyInputs(mb);
    // The body's own indices, which nothing writes: an unfiltered view draws them as they are (no copy a draw).
    mesh.userData.semanticSourceIndices = mb.indices;
    mesh.userData.semanticSourceMaterialGroups = geo.groups.map((group) => ({
      start: group.start,
      count: group.count,
      materialIndex: group.materialIndex ?? 0,
    }));
    return mesh;
  }

  /**
   * Apply only the draw-index projection of a semantic query. The authored positions, indices, UVs,
   * materials, and memberships remain untouched, so clearing the filter restores the exact source mesh.
   */
  private applySemanticMeshSelection(): void {
    for (const child of this.meshBodyGroup.children) {
      const mesh = child as THREE.Mesh;
      let geometry = mesh.geometry as THREE.BufferGeometry;
      const sourceIndices = mesh.userData.semanticSourceIndices as Uint32Array | undefined;
      if (!sourceIndices) continue;
      const sourceGroups =
        (mesh.userData.semanticSourceMaterialGroups as MeshMaterialGroup[] | undefined) ?? [];
      const bodyId = mesh.userData.bodyId as string | undefined;
      const featureId = mesh.userData.meshBodyFeatureId as string | undefined;
      const selection = this.semanticSelection;
      const fullMesh =
        !selection ||
        (!!bodyId && selection.bodyIds.includes(bodyId)) ||
        (!!featureId && selection.featureIds.includes(featureId));
      const triangles = !fullMesh && featureId ? selection?.meshTriangles[featureId] : undefined;
      const excludedTriangles = featureId
        ? (this.hiddenSemanticSelection?.meshTriangles[featureId] ?? [])
        : [];
      const whole = triangles == null && excludedTriangles.length === 0;
      // Drawn whole already (as built, or since the filter was cleared): nothing to upload again.
      if (whole && geometry.getIndex()?.array === sourceIndices) continue;
      const filtered = whole
        ? { indices: sourceIndices, materialGroups: sourceGroups }
        : filterMeshTriangles(sourceIndices, triangles ?? null, sourceGroups, excludedTriangles);
      // A geometry its file's placements share keeps its own index: this body draws its own projection of it, over the
      // same vertices.
      if (geometry.userData.shared) {
        const own = new THREE.BufferGeometry();
        for (const [name, attribute] of Object.entries(geometry.attributes)) own.setAttribute(name, attribute);
        mesh.geometry = geometry = own;
      }
      geometry.setIndex(new THREE.BufferAttribute(filtered.indices, 1));
      geometry.clearGroups();
      if (Array.isArray(mesh.material)) {
        for (const group of filtered.materialGroups) {
          if (
            group.count > 0 &&
            group.materialIndex >= 0 &&
            group.materialIndex < mesh.material.length
          ) {
            geometry.addGroup(group.start, group.count, group.materialIndex);
          }
        }
        if (filtered.indices.length > 0 && geometry.groups.length === 0) {
          geometry.addGroup(0, filtered.indices.length, 0);
        }
      }
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
    }
  }

  private buildEdges(
    occ: OccApi,
    shape: ShapeHandle,
  ): { lineGeo: THREE.BufferGeometry; segToEdge: number[] } {
    const positions: number[] = [];
    const segToEdge: number[] = [];
    let edgeIndex = 0;
    for (const e of occ.getEdges(shape)) {
      const pts = sampleEdge(occ, e);
      for (let i = 0; i + 1 < pts.length; i++) {
        positions.push(
          pts[i][0],
          pts[i][1],
          pts[i][2],
          pts[i + 1][0],
          pts[i + 1][1],
          pts[i + 1][2],
        );
        segToEdge.push(edgeIndex);
      }
      edgeIndex++;
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    return { lineGeo, segToEdge };
  }

  /**
   * A sketch that is NOT the one being edited, drawn so it can actually be seen in model mode.
   *
   * This used to be a 1 px `LineBasicMaterial` at 70% opacity, depth-tested — which is why sketches
   * read as "only visible while sketching". They were always in the scene; they were a hairline lying
   * exactly on the face they had been extruded from, so the solid won every pixel. The active sketch
   * was moved to fat lines for exactly this reason (see `refreshSketchInteract`) and the static half
   * was left behind.
   *
   * Two things fix it, and both matter. Fat lines give the stroke real pixel width at any zoom. And
   * `fatLine` draws with `depthTest: false`, so a sketch coplanar with — or buried inside — a solid
   * still shows, which is the normal case rather than the exception: the sketch a body was made from
   * is on that body's face. The cost is that a sketch behind the model is drawn in front of it; the
   * opacity split below (construction dimmer than real geometry) is what keeps that legible rather
   * than loud, and `display.showSketches` turns the whole layer off for anyone who disagrees.
   */
  private buildSketchLines(info: SolvedSketchInfo): THREE.Object3D {
    const group = new THREE.Group();
    group.userData.sketchFeature = info.feature;
    // A sketch on an unwrapped domain draws nothing in 3D here: its segments are lines in a FLAT
    // domain and their images on the part are curves across several faces, which is the atlas's own
    // lift and not a straight line between two projected endpoints. An empty group is honest;
    // drawing chords through the middle of the part would not be.
    const frame = sketchFrameOrNull(info);
    if (!frame) return group;
    const polygon = (loop) => loop.flatMap(edge => edgePolyline2D(edge).slice(0, -1)).map(p => new THREE.Vector2(...p));
    const ring = (pts) => pts.map(p => new THREE.Vector2(...p));
    for (const [index, region] of info.regions.entries()) {
      // The region's own polygons: an edge of a loop may run against the walk (a side stored backwards, an arc of a cut).
      const shape = new THREE.Shape(region.outline ? ring(region.outline) : polygon(region.outer));
      shape.holes = region.holes.map((loop, i) => new THREE.Path(region.holeOutlines?.[i] ? ring(region.holeOutlines[i]) : polygon(loop)));
      const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), sketchRegionMaterial());
      const basis = new THREE.Matrix4().makeBasis(new THREE.Vector3(...frame.u), new THREE.Vector3(...frame.v), new THREE.Vector3(...frame.n));
      mesh.applyMatrix4(basis);
      mesh.position.set(...frame.origin);
      mesh.userData.sketchRegion = { sketchId: info.feature, region: index, ref: region.ref };
      this.sketchRegionMeshes.push(mesh);
      group.add(mesh);
    }
    const real: number[] = [];
    const construction: number[] = [];
    for (const id of info.sketch.segmentOrder) {
      const seg = info.sketch.segments[id];
      if (!seg) continue;
      segmentToPositions(info.sketch, frame, id, seg.construction ? construction : real);
    }
    if (construction.length)
      group.add(this.fatLine(construction, 0x64748b, 0.5, 1.2, this.staticSketchMats));
    if (real.length) group.add(this.fatLine(real, new THREE.Color(this.display.ink?.sketches ?? 0x38bdf8).getHex(), 0.75, 1.8, this.staticSketchMats));
    // Pinned points get a marker even when the sketch is idle: a sketch that follows the model is a
    // dependency of it, and that is worth seeing from model mode without opening the sketch.
    const pinned: number[] = [];
    for (const id of info.sketch.pointOrder) {
      const pt = info.sketch.points[id];
      if (!pt?.pin) continue;
      const w = pointFromPlane(frame, [pt.x, pt.y]);
      pinned.push(w[0], w[1], w[2]);
    }
    if (pinned.length) group.add(points(pinned, 0xffab40, 7));
    return group;
  }

  /**
   * Whether the sketches not being edited are drawn. Not over the Matrix's photoreal ground: there the view is a
   * photograph, and an idle sketch is drawn through the solids (`fatLine`, no depth test), so TalOS's warehouse showed
   * the rooflights' outlines and their tinted regions through the dock wall, after its edges were turned off
   * (2026-11-07). The sketch being edited is drawn there as anywhere (`interactGroup`).
   */
  private sketchesShown(): boolean {
    // Nor in a factory's or a warehouse's light, nor in a lit interior: those are photographs too. Nor presenting: a
    // design's construction lines are no part of its picture.
    return this.display.showSketches !== false && !this.photoreal && !this.hallLit && !this.interior && !PRESENT;
  }

  /** Each idle sketch drawn unless the display hides it by its feature's id (`DisplayState.hiddenSketches`). */
  private showHiddenSketches(): void {
    const hidden = this.display.hiddenSketches ?? [];
    for (const child of this.sketchGroup.children) child.visible = !hidden.includes(child.userData.sketchFeature as string);
  }

  /** The sketch regions a click may take: those of the sketches drawn. */
  private shownSketchRegions(): THREE.Mesh[] {
    const hidden = this.display.hiddenSketches ?? [];
    return hidden.length ? this.sketchRegionMeshes.filter((m) => !hidden.includes(m.userData.sketchRegion.sketchId)) : this.sketchRegionMeshes;
  }

  /** Rebuild the static (non-active) sketch layer from the current rebuild result. */
  private refreshStaticSketches(): void {
    this.clearGroup(this.sketchGroup);
    this.staticSketchMats = [];
    this.sketchRegionMeshes = [];
    this.sketchGroup.visible = this.sketchesShown();
    if (!this.result) return;
    for (const [, info] of this.result.sketches) {
      if (info.feature === this.sketch.featureId) continue; // active drawn in interactGroup
      this.sketchGroup.add(this.buildSketchLines(info));
    }
    this.showHiddenSketches();
    this.highlightSketchRegions();
  }

  highlightSketchRegions(hovered: THREE.Object3D | null = null): void {
    const selected = this.store.getState().selectedSketchRegions;
    for (const mesh of this.sketchRegionMeshes) {
      const { sketchId, region } = mesh.userData.sketchRegion;
      const active = selected?.sketchId === sketchId && selected.regions.includes(region);
      mesh.material.color.setHex(active ? 0xffc74a : 0x38bdf8);
      mesh.material.opacity = active ? 0.48 : mesh === hovered ? 0.28 : 0.08;
    }
  }

  private sketchRegionPickable(): boolean {
    return this.sketchGroup.visible && !this.sketch.active && !this.store.getState().pickingSketchPlane;
  }

  private sketchRegionHit(solidDistance = Infinity) {
    if (!this.sketchRegionPickable()) return null;
    const hit = this.raycaster.intersectObjects(this.sketchRegionMeshes, false)[0];
    // A hidden profile never takes a nearer solid face; a region on the face it was drawn on does (viewportPick.ts).
    return hit && rankPick({ sketchRegions: [hit], faces: [{ distance: solidDistance } as THREE.Intersection] })?.kind === "sketchRegion" ? hit : null;
  }

  // ---- selection highlight (faces/edges) ----
  private faceHighlightMesh(
    body: BodyView,
    faceIndex: number,
    color: number,
    opacity: number,
  ): THREE.Mesh | null {
    const grp = body.faceGroups[faceIndex];
    const srcIndex = body.mesh.geometry.getIndex();
    if (!grp || !srcIndex) return null;
    const sub = new THREE.BufferGeometry();
    sub.setAttribute("position", body.mesh.geometry.getAttribute("position"));
    const arr = srcIndex.array as ArrayLike<number>;
    const subIdx = new Uint32Array(grp.count);
    for (let i = 0; i < grp.count; i++) subIdx[i] = arr[grp.start + i];
    sub.setIndex(new THREE.BufferAttribute(subIdx, 1));
    const m = new THREE.Mesh(
      sub,
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthTest: true,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      }),
    );
    m.position.copy(body.mesh.position);
    m.quaternion.copy(body.mesh.quaternion);
    m.scale.copy(body.mesh.scale);
    m.userData.instanced = body.mesh.userData.instanced;
    m.userData.bodyId = body.bodyId;
    return m;
  }

  /** Build a bright, always-on-top edge outline for a whole body (solid OR meshy) so a SELECTED object
   *  reads clearly even when no individual face/edge is picked. Geometry is in world coords (identity
   *  transform), matching how body meshes/edges are built — so the gizmo drag-carry (applyDelta over
   *  highlightGroup children with a matching bodyId) moves it live, and a rebuild re-anchors it. */
  private buildBodyOutline(bodyId: string, color = 0xff9d3c): THREE.LineSegments | null {
    const mat = () =>
      new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
      });
    const solid = this.bodies.find((b) => b.bodyId === bodyId);
    if (solid) {
      const ls = new THREE.LineSegments(solid.edges.geometry.clone(), mat());
      ls.renderOrder = 999;
      ls.userData.bodyId = bodyId;
      // Where its body stands: a copy's edges are its source's, at its motion.
      ls.position.copy(solid.edges.position);
      ls.quaternion.copy(solid.edges.quaternion);
      ls.scale.copy(solid.edges.scale);
      if (solid.edges.userData.instanced) ls.userData.instanced = true;
      return ls;
    }
    const mb = this.meshBodyGroup.children.find(
      (c) => (c as THREE.Mesh).userData.bodyId === bodyId,
    ) as THREE.Mesh | undefined;
    if (mb) {
      // The edges of a geometry its placements share are found once (a hover or a pick of each desk of an office).
      const geometry = mb.geometry as THREE.BufferGeometry;
      let eg = outlineEdges.get(geometry);
      if (!eg) {
        outlineEdges.set(geometry, (eg = new THREE.EdgesGeometry(geometry, 30)));
        eg.userData.shared = true;
      }
      const ls = new THREE.LineSegments(eg, mat());
      ls.renderOrder = 999;
      ls.userData.bodyId = bodyId;
      // Where its body stands: an instance's outline is its file's edges at its placement.
      ls.position.copy(mb.position);
      ls.quaternion.copy(mb.quaternion);
      ls.scale.copy(mb.scale);
      if (mb.userData.instanced) ls.userData.instanced = true;
      return ls;
    }
    return null;
  }

  /**
   * Draw the design checks' findings: each named face with the selection's face highlight, each place as a point of a
   * fixed size on the screen, seen through the part (a clash is inside it). Red for an error, amber for a warning,
   * grey for one an `<accept>` or a `<permitted>` covers; the focused finding strongly, the others lightly. Kept, and
   * drawn again on each rebuild (`setResult`), as the selection is. The host element says which faces it fills
   * (`data-finding-faces`: `<body>/<face>:<strength>`), for a person's tools and the journeys.
   */
  setFindingMarks(marks: FindingMark[]): void {
    this.checkMarks = marks;
    this.clearGroup(this.checkGroup);
    const drawn: string[] = [];
    for (const m of marks) {
      const focus = m.strength === "focus";
      const color = m.strength === "covered" ? 0x8a8f98 : m.severity === "error" ? 0xff4d4f : 0xffb020;
      for (const f of m.faces) {
        const body = this.bodies.find((b) => b.bodyId === f.body);
        const hl = body ? this.faceHighlightMesh(body, f.index, color, focus ? 0.6 : m.strength === "covered" ? 0.1 : 0.22) : null;
        if (!hl) continue;
        hl.userData.finding = m.index;
        this.checkGroup.add(hl);
        drawn.push(`${f.body}/${f.index}:${m.strength}`);
      }
      if (!m.points.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(m.points.flat(), 3));
      const dots = new THREE.Points(
        geo,
        new THREE.PointsMaterial({ color, size: focus ? 14 : 7, sizeAttenuation: false, transparent: true, opacity: focus ? 1 : 0.55, depthTest: false }),
      );
      dots.renderOrder = focus ? 1001 : 1000;
      dots.userData.finding = m.index;
      this.checkGroup.add(dots);
    }
    if (drawn.length) this.host.dataset.findingFaces = drawn.join(" ");
    else delete this.host.dataset.findingFaces;
  }

  /**
   * Draw what changed since another version (the changes tab): each moved face blue, each reshaped face teal, each
   * added face green, with the selection's face highlight; each place a face went as a point seen through the part
   * (red where a face was removed, grey where a moved face was). Kept, and drawn again on each rebuild. The host
   * element says what it draws (`data-change-faces`: `<body>/<face>:<change>`), for a person's tools and the journeys.
   */
  setChangeMarks(marks: ChangeMarks): void {
    this.changeMarks = marks;
    this.clearGroup(this.changeGroup);
    const colors = { moved: 0x3b82f6, reshaped: 0x22b8cf, turned: 0xa855f7, added: 0x22c55e, removed: 0xff4d4f, left: 0x8a8f98 } as const;
    const drawn: string[] = [];
    for (const f of marks.faces) {
      const body = this.bodies.find((b) => b.bodyId === f.body);
      const hl = body ? this.faceHighlightMesh(body, f.index, colors[f.change], 0.45) : null;
      if (!hl) continue;
      hl.userData.change = f.change;
      this.changeGroup.add(hl);
      drawn.push(`${f.body}/${f.index}:${f.change}`);
    }
    for (const change of ["removed", "left"] as const) {
      const at = marks.points.filter((p) => p.change === change).map((p) => p.at);
      if (!at.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(at.flat(), 3));
      const dots = new THREE.Points(geo, new THREE.PointsMaterial({ color: colors[change], size: 9, sizeAttenuation: false, transparent: true, opacity: 0.85, depthTest: false }));
      dots.renderOrder = 1000;
      this.changeGroup.add(dots);
    }
    if (drawn.length) this.host.dataset.changeFaces = drawn.join(" ");
    else delete this.host.dataset.changeFaces;
  }

  /** The selection's colour: the display's ink, else the editor's. */
  private selectionColor(editor: number): number {
    const ink = this.display?.ink?.selection;
    return ink ? new THREE.Color(ink).getHex() : editor;
  }

  setSelection(selFaces: FaceSel[], selEdges: EdgeSel[]): void {
    this.clearGroup(this.highlightGroup);
    // Whole-body selection outline — drawn in object/model mode whenever a body is selected (via a face,
    // an edge, or a direct whole-mesh pick). Skipped in sketch mode (its own selection UI owns the canvas).
    const st = this.store.getState();
    if (st.selectedBody && st.mode !== "sketch") {
      const outline = this.buildBodyOutline(st.selectedBody, this.selectionColor(0xff9d3c));
      if (outline) this.highlightGroup.add(outline);
    }
    // The body outlined as picked, readable without pixels as `data-pointed-body` is.
    if (st.selectedBody && st.mode !== "sketch") this.host.dataset.pickedBody = st.selectedBody;
    else delete this.host.dataset.pickedBody;
    for (const sel of selFaces) {
      const body = this.bodies.find((b) => b.bodyId === sel.bodyId);
      if (!body) continue;
      const hl = this.faceHighlightMesh(body, sel.faceIndex, this.selectionColor(0xffb454), this.display?.ink?.selectionFill ?? 0.5);
      // Tag with the owning body so the gizmo drag can carry the highlight along in real time (else it
      // stays baked at the pre-drag pose, dangling in space while the body moves).
      if (hl) {
        hl.userData.bodyId = sel.bodyId;
        this.highlightGroup.add(hl);
      }
    }
    for (const sel of selEdges) {
      const body = this.bodies.find((b) => b.bodyId === sel.bodyId);
      if (!body) continue;
      const positions: number[] = [];
      const posAttr = body.edges.geometry.getAttribute("position");
      for (let s = 0; s < body.segToEdge.length; s++) {
        if (body.segToEdge[s] !== sel.edgeIndex) continue;
        const v0 = s * 2;
        positions.push(
          posAttr.getX(v0),
          posAttr.getY(v0),
          posAttr.getZ(v0),
          posAttr.getX(v0 + 1),
          posAttr.getY(v0 + 1),
          posAttr.getZ(v0 + 1),
        );
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      const hlEdge = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: this.selectionColor(0xffb454) }));
      hlEdge.userData.bodyId = sel.bodyId;
      // Where its body stands (a copy's edges are its source's, at its motion).
      hlEdge.position.copy(body.edges.position);
      hlEdge.quaternion.copy(body.edges.quaternion);
      hlEdge.scale.copy(body.edges.scale);
      hlEdge.userData.instanced = body.edges.userData.instanced;
      this.highlightGroup.add(hlEdge);
    }
    if (this.animationPreviewDoc) this.setAnimationPreview(this.animationPreviewDoc);
  }

  /**
   * Outline what the other people in this file selected (`./peerOutlines.ts`), each in their colour: the body's
   * edges, and a face fill when they selected a face. Called again after each rebuild, which replaces the meshes.
   * The host element's `data-peer-outlines` lists what was drawn (`<user>:<body>[/face/<n>]`), so a journey can
   * check the view without reading pixels.
   */
  /**
   * Outline the bodies the tab's linked selection names (docs/regions.md § linked selection): picked ones strongly,
   * pointed-at ones lightly, seen through the parts in front of them. Drawn again after each rebuild. The host element's
   * `data-linked-bodies` lists them (`<body>:picked|pointed`), so a journey can check the view without reading pixels.
   */
  /** React bridge: the store's `featurePreview` for the document on screen, or null. */
  setFeaturePreview(preview: import("../store/document").FeaturePreview | null): void {
    if (preview === this.featurePreview) return;
    this.featurePreview = preview;
    this.drawFeaturePreview();
  }

  private drawFeaturePreview(): void {
    const began = now();
    try {
      this.drawFeaturePreviewNow();
    } finally {
      if (this.featurePreview) measured("preview-draw", began);
    }
  }

  private drawFeaturePreviewNow(): void {
    this.clearGroup(this.featurePreviewGroup);
    // Only what the preview hid is shown again: a body the document hides stays hidden.
    for (const [o, was] of this.previewHid) o.visible = was;
    this.previewHid = [];
    const preview = this.featurePreview;
    const hidden = new Set(preview?.hidden ?? []);
    for (const b of this.bodies)
      if (hidden.has(b.bodyId))
        for (const o of [b.mesh, b.edges]) {
          this.previewHid.push([o, o.visible]);
          o.visible = false;
        }
    if (!preview) {
      delete this.host.dataset.featurePreview;
      return;
    }
    const face = new THREE.MeshStandardMaterial({ color: PREVIEW_COLOR, transparent: true, opacity: 0.55, roughness: 0.6, side: THREE.DoubleSide, depthWrite: false });
    const line = new THREE.LineBasicMaterial({ color: PREVIEW_COLOR });
    for (const { id, mesh } of preview.bodies) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
      geometry.setAttribute("normal", new THREE.BufferAttribute(mesh.normals, 3));
      geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
      const shown = new THREE.Mesh(geometry, face);
      shown.userData.previewBodyId = id;
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 30), line);
      // A body that was there already is drawn where its committed one is placed.
      const placed = this.bodies.find((b) => b.bodyId === id)?.mesh;
      for (const o of [shown, edges]) {
        if (placed) {
          o.position.copy(placed.position);
          o.quaternion.copy(placed.quaternion);
          o.scale.copy(placed.scale);
        }
        this.featurePreviewGroup.add(o);
      }
    }
    // What the view previews, readable without pixels: each body and its triangles.
    this.host.dataset.featurePreview = preview.bodies.map((b) => `${b.id}:${b.mesh.indices.length / 3}`).join(" ");
  }

  /**
   * Tint each body by what its result is: provisional (drawn before its build) amber, the page's draft before the first
   * answer sky blue, a share's last build violet, pending (its build has not answered) grey, failed red. Readable
   * without pixels as `data-result-states`.
   */
  setResultMarks(marks: readonly { id: string; state: ResultMark }[]): void {
    this.resultMarks = marks;
    this.clearGroup(this.resultGroup);
    const drawn: string[] = [];
    for (const { id, state } of marks) {
      const source = (this.bodies.find((b) => b.bodyId === id)?.mesh ??
        this.meshBodyGroup.children.find((c) => (c as THREE.Mesh).userData.bodyId === id)) as THREE.Mesh | undefined;
      if (!source) continue;
      const tint = new THREE.BufferGeometry();
      tint.setAttribute("position", source.geometry.getAttribute("position"));
      const index = source.geometry.getIndex();
      if (index) tint.setIndex(index);
      const look = RESULT_TINTS[state];
      const mesh = new THREE.Mesh(
        tint,
        new THREE.MeshBasicMaterial({ color: look.color, transparent: true, opacity: look.opacity, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }),
      );
      mesh.renderOrder = 997;
      mesh.position.copy(source.position);
      mesh.quaternion.copy(source.quaternion);
      mesh.scale.copy(source.scale);
      this.resultGroup.add(mesh);
      drawn.push(`${id}:${state}`);
    }
    if (drawn.length) this.host.dataset.resultStates = drawn.join(" ");
    else delete this.host.dataset.resultStates;
  }

  setLinkedBodies(picked: readonly string[], pointed: readonly string[]): void {
    this.linkedBodies = { picked, pointed };
    this.clearGroup(this.linkedGroup);
    const drawn: string[] = [];
    for (const [ids, color, how] of [[picked, 0x2fb7ff, "picked"], [pointed, 0x9fdcff, "pointed"]] as const)
      for (const id of ids) {
        const outline = this.buildBodyOutline(id, color);
        if (!outline) continue;
        this.linkedGroup.add(outline);
        // A tint over the whole body as well: an outline alone is thin on a small part seen from afar.
        const source = (this.bodies.find((b) => b.bodyId === id)?.mesh ??
          this.meshBodyGroup.children.find((c) => (c as THREE.Mesh).userData.bodyId === id)) as THREE.Mesh | undefined;
        if (source) {
          const tint = new THREE.BufferGeometry();
          tint.setAttribute("position", source.geometry.getAttribute("position"));
          const index = source.geometry.getIndex();
          if (index) tint.setIndex(index);
          const mesh = new THREE.Mesh(
            tint,
            new THREE.MeshBasicMaterial({ color, transparent: true, opacity: how === "picked" ? 0.45 : 0.25, side: THREE.DoubleSide, depthTest: false }),
          );
          mesh.renderOrder = 998;
          mesh.position.copy(source.position);
          mesh.quaternion.copy(source.quaternion);
          mesh.scale.copy(source.scale);
          this.linkedGroup.add(mesh);
        }
        drawn.push(`${id}:${how}`);
      }
    if (drawn.length) this.host.dataset.linkedBodies = drawn.join(" ");
    else delete this.host.dataset.linkedBodies;
  }

  /** React bridge: register (or clear) the reporter of the body under the pointer. */
  setBodyHoverHandler(handler: ((bodyId: string | null) => void) | null): void {
    this.bodyHoverHandler = handler;
  }

  /** Tell the hover reporter the body under the pointer, once per change. */
  private reportHoverBody(bodyId: string | null): void {
    if (bodyId === this.hoverBodyId) return;
    this.hoverBodyId = bodyId;
    // What the view says under the pointer, readable without pixels as `data-linked-bodies` is.
    if (bodyId) this.host.dataset.pointedBody = bodyId;
    else delete this.host.dataset.pointedBody;
    this.bodyHoverHandler?.(bodyId);
  }

  setPeerOutlines(list: readonly PeerOutline[]): void {
    this.clearGroup(this.peerGroup);
    const drawn: string[] = [];
    for (const o of list) {
      const color = new THREE.Color().setHSL(o.hue / 360, 0.75, 0.55).getHex();
      const outline = this.buildBodyOutline(o.bodyId, color);
      if (!outline) continue;
      outline.userData.peer = o.user;
      this.peerGroup.add(outline);
      const body = o.faceIndex !== undefined ? this.bodies.find((b) => b.bodyId === o.bodyId) : undefined;
      const face = body ? this.faceHighlightMesh(body, o.faceIndex!, color, 0.35) : null;
      if (face) {
        face.userData.peer = o.user;
        this.peerGroup.add(face);
      }
      drawn.push(`${o.user}:${o.bodyId}${face ? `/face/${o.faceIndex}` : ""}`);
    }
    if (drawn.length) this.host.dataset.peerOutlines = drawn.join(" ");
    else delete this.host.dataset.peerOutlines;
  }

  /**
   * Rebuild the projected decal planes (text / image / vector paint / a live drawing's artboard).
   * Hidden bodies' decals are skipped.
   *
   * Every decal's content render returns a `RenderReport`; a degradation that is not `info` is
   * surfaced on the console rather than swallowed, because a decal that silently drew nothing (a
   * broken document reference, a missing glyph) looks exactly like a decal the user placed wrong.
   */
  setDecals(decals: { id: string; bodyId: string }[], loadDrawing?: DrawingLoader): void {
    for (const child of [...this.decalGroup.children]) {
      this.decalGroup.remove(child);
      disposeDecalMesh(child as THREE.Mesh);
    }
    for (const d of decals) {
      if (this.bodyMeta[d.bodyId]?.visible === false) continue;
      const { mesh, report } = buildDecalMesh(d as any, { loadDrawing });
      for (const degradation of report?.degradations ?? [])
        if (degradation.severity !== "info")
          console.warn(`decal ${d.id}: ${degradation.code} — ${degradation.detail}`);
      this.decalGroup.add(mesh);
    }
  }

  // ── Annotations (GD&T / dimensions layer) ──────────────────────────────────
  //
  // Rebuild the annotation overlay: dimension lines (extension lines + arrowheads + measured value),
  // note leaders, GD&T feature-control frames, datum triangles, surface-finish marks. Anchors are
  // re-resolved against the LIVE rebuild (so a moved face carries its dimension), falling back to the
  // captured signature point. Labels are billboarded sprites (legible at any zoom).

  /** The annotations last drawn: an `of` anchor names one of them. */
  private annList: readonly Annotation[] = [];
  /** The fields of an annotation that hold an anchor. */
  private static readonly ANCHOR_KEYS = ["anchor", "a", "b", "center", "rim", "vertex", "of", "on"];

  /** Where one annotation draws: its anchors and its label or leader end (defaults sit within `gap` of these). */
  private annotationFramePoints(ann: Annotation): FrameVec3[] {
    const a = ann as unknown as Record<string, unknown>;
    const pts: FrameVec3[] = [];
    if (ann.type === "datumTarget" && ann.placed) pts.push([...ann.placed.origin] as FrameVec3);
    for (const key of ViewportCtx.ANCHOR_KEYS) {
      const anchor = a[key] as Anchor | undefined;
      if (anchor && typeof anchor === "object" && "type" in anchor) {
        try {
          pts.push(this.annAnchorWorld(anchor).toArray() as [number, number, number]);
        } catch {
          /* an anchor that does not resolve draws nowhere, so it frames nothing */
        }
      }
    }
    for (const key of ["textAt", "leaderTo"]) {
      const p = a[key];
      if (Array.isArray(p) && p.length === 3) pts.push(p as unknown as FrameVec3);
    }
    return pts;
  }

  private annAnchorWorld(given: Anchor, depth = 0): THREE.Vector3 {
    // The feature another annotation is on (a datum feature, a size) is where that annotation's anchor is.
    const a = resolveAnchor(given, this.annList);
    if (a.type === "group" && depth < 8) {
      const first = a.items?.[0] ?? a.of?.[0];
      if (first) return this.annAnchorWorld(first, depth + 1);
    }
    if (a.type === "topo" && this.result) {
      const occ = this.result.occ;
      // Matching a face by its boundary needs the geometry kernel, which the browser's payload does not have
      // (KernelOnlyOperationError). The anchor then draws at the point it was picked at, as for any anchor not resolved.
      try {
        for (const body of this.result.bodies) {
          if (a.ref.kind === "face") {
            const fh = resolveFace(occ, body.shape, a.ref);
            if (fh != null) {
              const c = occ.faceCenter(fh);
              return new THREE.Vector3(c[0], c[1], c[2]);
            }
          } else if (a.ref.kind === "edge") {
            const eh = resolveEdge(occ, body.shape, a.ref);
            if (eh != null) {
              const m = occ.edgeMidpoint(eh);
              return new THREE.Vector3(m[0], m[1], m[2]);
            }
          }
        }
      } catch (e) {
        if (!(e instanceof KernelOnlyOperationError)) throw e;
      }
    }
    const p = annAnchorPoint(a);
    return new THREE.Vector3(p[0], p[1], p[2]);
  }

  private annLineMat(): THREE.LineBasicMaterial {
    // Neutral gray, drawn over the model (no depth test) so annotations never hide behind geometry.
    return new THREE.LineBasicMaterial({
      color: 0x9aa4b2,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
  }

  /** A small cone arrowhead at `tip` pointing along `dir`. */
  private annArrow(
    tip: THREE.Vector3,
    dir: THREE.Vector3,
    size: number,
    mat: THREE.Material,
  ): THREE.Mesh {
    const geo = new THREE.ConeGeometry(size * 0.35, size, 12);
    const mesh = new THREE.Mesh(geo, mat);
    // Cone points +Y by default; orient +Y → dir, then place the base so the tip sits at `tip`.
    const q = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      dir.clone().normalize(),
    );
    mesh.quaternion.copy(q);
    mesh.position.copy(tip).addScaledVector(dir.clone().normalize(), -size / 2);
    return mesh;
  }

  private annLine(pts: THREE.Vector3[], mat: THREE.Material): THREE.Line {
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    return new THREE.Line(g, mat);
  }

  /** The faces and edges an anchor names: a topo anchor's one, every member of a group, an `of` anchor's target's. */
  private annTopoRefs(given: Anchor, depth = 0): TopoRef[] {
    const a = resolveAnchor(given, this.annList);
    if (a.type === "topo") return [a.ref];
    if (a.type === "group" && depth < 8) return [...(a.items ?? []), ...(a.of ?? [])].flatMap((m) => this.annTopoRefs(m, depth + 1));
    return [];
  }

  /**
   * What an annotation's anchors name, drawn on the model: each face and edge of a group (a bore of two half-cylinders,
   * a pattern of holes) tinted, and supplemental geometry (an axis, a datum target's line) as lines.
   */
  private annAnchorMarks(ann: Annotation, g: THREE.Group, mat: THREE.LineBasicMaterial): void {
    const fields = ann as unknown as Record<string, unknown>;
    for (const key of ViewportCtx.ANCHOR_KEYS) {
      const anchor = fields[key] as Anchor | undefined;
      if (!anchor || typeof anchor !== "object" || !("type" in anchor)) continue;
      const a = resolveAnchor(anchor, this.annList);
      if (a.type === "geometry") this.annShape(a.shape, g, mat);
      if (a.type === "group") for (const ref of this.annTopoRefs(a)) this.annTopoMark(ref, g);
    }
  }

  /** One face or edge a group names, tinted on the body it resolves on (where it was picked when nothing resolves). */
  private annTopoMark(ref: TopoRef, g: THREE.Group): void {
    if (!this.result) return;
    const occ = this.result.occ;
    try {
      for (const body of this.bodies) {
        if (ref.kind === "face") {
          const fh = resolveFace(occ, body.shape, ref);
          const index = fh == null ? -1 : occ.getFaces(body.shape).indexOf(fh);
          const hl = index >= 0 ? this.faceHighlightMesh(body, index, 0x9aa4b2, 0.28) : null;
          if (hl) return void g.add(hl);
        } else if (ref.kind === "edge") {
          const eh = resolveEdge(occ, body.shape, ref);
          const index = eh == null ? -1 : occ.getEdges(body.shape).indexOf(eh);
          if (index < 0) continue;
          const pos = body.edges.geometry.getAttribute("position");
          const points: THREE.Vector3[] = [];
          for (let s = 0; s < body.segToEdge.length; s++)
            if (body.segToEdge[s] === index) points.push(new THREE.Vector3(pos.getX(s * 2), pos.getY(s * 2), pos.getZ(s * 2)), new THREE.Vector3(pos.getX(s * 2 + 1), pos.getY(s * 2 + 1), pos.getZ(s * 2 + 1)));
          const lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: 0x9aa4b2, depthTest: false, transparent: true }));
          lines.position.copy(body.mesh.position);
          lines.quaternion.copy(body.mesh.quaternion);
          lines.scale.copy(body.mesh.scale);
          return void g.add(lines);
        }
      }
    } catch (e) {
      if (!(e instanceof KernelOnlyOperationError)) throw e;
    }
  }

  /** Supplemental geometry (AP242): a point as a small cross, a line, a circle or its arc, curves each in turn. */
  private annShape(s: SupplementalShape, g: THREE.Group, mat: THREE.LineBasicMaterial, depth = 0): void {
    const v = (p: readonly number[]) => new THREE.Vector3(p[0], p[1], p[2]);
    if (s.kind === "point") {
      const c = v(s.at), d = Math.max(this.spherical.radius * 0.01, 0.6);
      for (const axis of [new THREE.Vector3(d, 0, 0), new THREE.Vector3(0, d, 0), new THREE.Vector3(0, 0, d)]) g.add(this.annLine([c.clone().sub(axis), c.clone().add(axis)], mat));
    } else if (s.kind === "line") g.add(this.annLine([v(s.from), v(s.to)], mat));
    else if (s.kind === "circle") {
      const c = v(s.center), n = v(s.normal).normalize();
      // The circle's own frame: `from` gives its start direction when the file names one.
      const u = (s.from ? v(s.from).sub(c) : new THREE.Vector3().crossVectors(n, Math.abs(n.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0))).normalize();
      const w = new THREE.Vector3().crossVectors(n, u);
      let sweep = Math.PI * 2;
      if (s.from && s.to) {
        const t = v(s.to).sub(c);
        sweep = Math.atan2(t.dot(w), t.dot(u));
        if (sweep <= 0) sweep += Math.PI * 2;
      }
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 48; i++) {
        const ang = (sweep * i) / 48;
        pts.push(c.clone().addScaledVector(u, s.radius * Math.cos(ang)).addScaledVector(w, s.radius * Math.sin(ang)));
      }
      g.add(this.annLine(pts, mat));
    } else if (depth < 8) for (const part of s.of) this.annShape(part, g, mat, depth + 1);
  }

  setSceneConstraints(): void {
    this.clearGroup(this.sceneConstraintGroup);
    const state = this.store.getState();
    const built = buildSceneConstraintOverlay(
      state.doc,
      state.sceneTargetSource?.sourceId ?? null,
      state.sceneTargetPreview,
      state.sceneConstraintSelection,
    );
    while (built.children.length) this.sceneConstraintGroup.add(built.children[0]);
  }
  private pickSceneConstraint(clientX: number, clientY: number): boolean {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const hit = pickSceneConstraintOverlay(this.sceneConstraintGroup, this.raycaster);
    if (!hit) return false;
    if ("constraintId" in hit) this.store.setState({ sceneConstraintSelection: hit.constraintId });
    else {
      const state = this.store.getState();
      if (!state.sceneTargetSource) return false;
      try {
        const ref = captureSceneTargetOption(state.doc, hit.sourceId, hit.key);
        this.store.setState({
          sceneTargetPreview: ref,
          sceneTargetPick: { slot: state.sceneTargetSource.slot, ref },
        });
      } catch {
        return false;
      }
    }
    return true;
  }

  /** Rebuild the whole annotation overlay from the document's annotations. */
  setAnnotations(annotations: Annotation[]): void {
    this.clearGroup(this.annotationGroup);
    this.annList = annotations ?? [];
    const shown = (annotations ?? []).filter((ann) => ann.visible !== false);
    this.annotationPoints = shown.flatMap((ann) => this.annotationFramePoints(ann));
    // Annotations are drawn at world sizes taken from the orbit radius, so an unmoved camera is framed
    // around them BEFORE they are drawn (on open they arrive before any linked part has loaded).
    const sig = shown.map((ann) => ann.id).join(",");
    if (
      shouldAutoFrame({
        contentChanged: sig !== this.lastAnnotationSig,
        hasContent: this.annotationPoints.length > 0,
        movedByPerson: this.movedByPerson,
      })
    )
      this.fit();
    if (shown.length > 0) this.lastAnnotationSig = sig;
    if (shown.length === 0) return;
    // A label's size is taken from ITS distance to the camera, not the orbit radius: a label between the camera
    // and the part (Sensor mount's paragraph note) was drawn at the part's size and covered the view.
    const labelScale = (at: THREE.Vector3) =>
      Math.max(this.activeCamera.position.distanceTo(at) * 0.022, 0.05);
    const arrow = Math.max(this.spherical.radius * 0.02, 1.2);
    const gap = Math.max(this.spherical.radius * 0.07, 4);

    for (const ann of annotations) {
      if (ann.visible === false) continue;
      const mat = this.annLineMat();
      const arrowMat = new THREE.MeshBasicMaterial({
        color: 0x9aa4b2,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      });
      const g = new THREE.Group();
      const labelText = annotationText(ann);

      switch (ann.type) {
        case "linearDimension": {
          const a = this.annAnchorWorld(ann.a);
          const b = this.annAnchorWorld(ann.b);
          const dir = new THREE.Vector3().subVectors(b, a);
          const dlen = dir.length() || 1;
          dir.multiplyScalar(1 / dlen);
          // Offset the dimension line off the model along a stable perpendicular (world-Z, else X).
          let perp = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 0, 1));
          if (perp.lengthSq() < 1e-6)
            perp = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(1, 0, 0));
          perp.normalize();
          const oa = a.clone().addScaledVector(perp, gap);
          const ob = b.clone().addScaledVector(perp, gap);
          // Extension lines (anchor → offset dim line) + the dimension line itself.
          g.add(this.annLine([a, oa], mat));
          g.add(this.annLine([b, ob], mat));
          g.add(this.annLine([oa, ob], mat));
          // Arrowheads at each end, pointing outward toward the extension lines.
          g.add(
            this.annArrow(oa, new THREE.Vector3().subVectors(oa, ob).normalize(), arrow, arrowMat),
          );
          g.add(
            this.annArrow(ob, new THREE.Vector3().subVectors(ob, oa).normalize(), arrow, arrowMat),
          );
          const mid = ann.textAt
            ? new THREE.Vector3(...ann.textAt)
            : new THREE.Vector3()
                .addVectors(oa, ob)
                .multiplyScalar(0.5)
                .addScaledVector(perp, gap * 0.25);
          g.add(makeLabelSprite(labelText, mid, labelScale(mid)));
          break;
        }
        case "radialDimension": {
          const c = this.annAnchorWorld(ann.center);
          const rim = ann.rim ? this.annAnchorWorld(ann.rim) : c.clone();
          g.add(this.annLine([c, rim], mat));
          g.add(
            this.annArrow(rim, new THREE.Vector3().subVectors(rim, c).normalize(), arrow, arrowMat),
          );
          const mid = ann.textAt
            ? new THREE.Vector3(...ann.textAt)
            : new THREE.Vector3().addVectors(c, rim).multiplyScalar(0.5);
          g.add(makeLabelSprite(labelText, mid, labelScale(mid)));
          break;
        }
        case "sizeDimension": {
          // A size of a feature (a thickness, a length): the value on a leader from the feature.
          const at = this.annAnchorWorld(ann.of);
          const to = ann.textAt ? new THREE.Vector3(...ann.textAt) : at.clone().addScaledVector(new THREE.Vector3(0, 0, 1), gap);
          g.add(this.annLine([at, to], mat));
          g.add(this.annArrow(at, new THREE.Vector3().subVectors(at, to).normalize(), arrow, arrowMat));
          g.add(makeLabelSprite(labelText, to, labelScale(to)));
          break;
        }
        case "angularDimension": {
          const a = this.annAnchorWorld(ann.a);
          const b = this.annAnchorWorld(ann.b);
          // An angle a file states between two features has no vertex: it is drawn between them.
          const v = ann.vertex ? this.annAnchorWorld(ann.vertex) : new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
          g.add(this.annLine(ann.vertex ? [a, v, b] : [a, b], mat));
          const at = ann.textAt
            ? new THREE.Vector3(...ann.textAt)
            : v
                .clone()
                .addScaledVector(
                  new THREE.Vector3().addVectors(a, b).sub(v.clone().multiplyScalar(2)).normalize(),
                  gap,
                );
          g.add(makeLabelSprite(labelText, at, labelScale(at)));
          break;
        }
        case "note": {
          const anchor = this.annAnchorWorld(ann.anchor);
          const to = ann.leaderTo
            ? new THREE.Vector3(...ann.leaderTo)
            : ann.textAt
              ? new THREE.Vector3(...ann.textAt)
              : anchor.clone().addScaledVector(new THREE.Vector3(0, 0, 1), gap);
          g.add(this.annLine([anchor, to], mat));
          g.add(
            this.annArrow(
              anchor,
              new THREE.Vector3().subVectors(anchor, to).normalize(),
              arrow,
              arrowMat,
            ),
          );
          g.add(makeLabelSprite(labelText, to, labelScale(to)));
          break;
        }
        case "datumFeature": {
          const anchor = this.annAnchorWorld(ann.anchor);
          const to = ann.textAt
            ? new THREE.Vector3(...ann.textAt)
            : anchor.clone().addScaledVector(new THREE.Vector3(0, 0, 1), gap);
          // Datum triangle (filled) at the anchor + a short leader to the boxed letter.
          g.add(this.annLine([anchor, to], mat));
          g.add(
            this.datumTriangle(
              anchor,
              new THREE.Vector3().subVectors(to, anchor).normalize(),
              arrow * 1.4,
              arrowMat,
            ),
          );
          g.add(makeLabelSprite(`[ ${labelText} ]`, to, labelScale(to)));
          break;
        }
        case "datumTarget": {
          // On a face (`anchor`), or placed: its origin, with a circle of its diameter for a circular target.
          const anchor = ann.placed ? new THREE.Vector3(...ann.placed.origin) : ann.anchor ? this.annAnchorWorld(ann.anchor) : new THREE.Vector3();
          const radius = (ann.placed?.sizes?.["target diameter"] ?? 0) / 2;
          if (ann.placed && radius > 0) this.annShape({ kind: "circle", center: ann.placed.origin, normal: ann.placed.axis, radius }, g, mat);
          const to = ann.textAt ? new THREE.Vector3(...ann.textAt) : anchor.clone().addScaledVector(new THREE.Vector3(0, 0, 1), gap);
          g.add(this.annLine([anchor, to], mat));
          g.add(makeLabelSprite(`( ${labelText} )`, to, labelScale(to)));
          break;
        }
        case "featureControlFrame": {
          const anchor = this.annAnchorWorld(ann.anchor);
          const to = ann.textAt
            ? new THREE.Vector3(...ann.textAt)
            : anchor.clone().addScaledVector(new THREE.Vector3(0, 0, 1), gap);
          g.add(this.annLine([anchor, to], mat));
          g.add(
            this.annArrow(
              anchor,
              new THREE.Vector3().subVectors(anchor, to).normalize(),
              arrow,
              arrowMat,
            ),
          );
          // A boxed control frame reads as the pipe-delimited GD&T string in a framed label.
          g.add(makeLabelSprite(`| ${labelText} |`, to, labelScale(to)));
          break;
        }
        case "surfaceFinish": {
          const anchor = this.annAnchorWorld(ann.anchor);
          const to = ann.textAt
            ? new THREE.Vector3(...ann.textAt)
            : anchor.clone().addScaledVector(new THREE.Vector3(0, 0, 1), gap * 0.6);
          g.add(this.annLine([anchor, to], mat));
          g.add(makeLabelSprite(`√ ${labelText}`, to, labelScale(to)));
          break;
        }
      }
      this.annAnchorMarks(ann, g, mat);
      g.userData.annotationId = ann.id;
      this.annotationGroup.add(g);
    }
  }

  // ── DERIVED annotations: routing crosshairs (c) and simulation field overlays (d) ──────────────
  //
  // The two consumers of W11's derived layer, drawn by ONE method because they are one mechanism with
  // two producers. Everything about honesty is decided upstream and only READ here: `derivedTrust` is
  // the single derivation the severity floor already used, so this class cannot draw a diverged solve
  // the way it draws a converged one even by accident — there is no parameter for it to get wrong.

  /** Severity → colour. `unreliable`/`error` is never the same ink as a clean result. */
  private derivedInk(ann: DerivedAnnotation): number {
    switch (derivedTrust(ann)) {
      case "unreliable":
        return 0xff6b5e;
      case "degraded":
        return 0xf2c14e;
      case "trusted":
        return ann.severity === "error"
          ? 0xff6b5e
          : ann.severity === "warning"
            ? 0xf2c14e
            : 0x7fd1ff;
    }
  }

  /** A three-axis crosshair at `p` — the "a route is needed here" mark. */
  private derivedCrosshair(p: THREE.Vector3, size: number, mat: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    for (const axis of [
      new THREE.Vector3(size, 0, 0),
      new THREE.Vector3(0, size, 0),
      new THREE.Vector3(0, 0, size),
    ]) {
      const a = p.clone().sub(axis);
      const b = p.clone().add(axis);
      g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), mat));
    }
    return g;
  }

  /** A diagonal X in the view plane — the "this is wrong" mark, visibly not a crosshair. */
  private derivedCross(p: THREE.Vector3, size: number, mat: THREE.Material): THREE.Group {
    const g = new THREE.Group();
    for (const [dx, dy] of [
      [1, 1],
      [1, -1],
    ] as const) {
      const d = new THREE.Vector3(dx * size, dy * size, 0);
      g.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([p.clone().sub(d), p.clone().add(d)]),
          mat,
        ),
      );
    }
    return g;
  }

  /**
   * Rebuild the derived overlay from a list the CALLER owns.
   *
   * This takes the annotations rather than reading them from the document, and it has to: there is no
   * field of `ThreeDDocument` that can hold one. That is the persistence guarantee arriving at the
   * renderer — a viewport that could read them off the document would be evidence they were saveable.
   */
  setDerivedAnnotations(annotations: readonly DerivedAnnotation[]): void {
    this.clearGroup(this.derivedGroup);
    if (!annotations || annotations.length === 0) return;
    const scale = Math.max(this.spherical.radius * 0.03, 1.6);
    const mark = Math.max(this.spherical.radius * 0.012, 0.6);

    for (const ann of annotations) {
      const ink = this.derivedInk(ann);
      const mat = new THREE.LineBasicMaterial({
        color: ink,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      });
      const g = new THREE.Group();

      if (ann.type === "derivedMarker") {
        // `derivedAnchorPoint` is PARTIAL by design and returns null for a field. A marker always has
        // one, so a null here is a defect upstream and drawing nothing is the right answer.
        const at = derivedAnchorPoint(ann);
        if (!at) continue;
        const p = new THREE.Vector3(at[0], at[1], at[2]);
        g.add(
          ann.glyph === "warning"
            ? this.derivedCross(p, mark, mat)
            : this.derivedCrosshair(p, mark, mat),
        );
        if (ann.glyph === "target") {
          const ring = new THREE.Mesh(
            new THREE.RingGeometry(mark * 0.7, mark, 24),
            new THREE.MeshBasicMaterial({
              color: ink,
              transparent: true,
              opacity: 0.8,
              side: THREE.DoubleSide,
              depthTest: false,
            }),
          );
          ring.position.copy(p);
          g.add(ring);
        }
        g.add(
          makeLabelSprite(
            ann.text,
            p.clone().add(new THREE.Vector3(0, 0, mark * 2.2)),
            scale * 0.8,
          ),
        );
      } else {
        // A FIELD. `surfaceFieldSamples` resolves the declared sampling to world positions; nothing is
        // guessed here, and `t` is the sample's place in the field's own measured range.
        const samples = surfaceFieldSamples(ann.field);
        const positions = new Float32Array(samples.length * 3);
        const colors = new Float32Array(samples.length * 3);
        for (let i = 0; i < samples.length; i++) {
          const s = samples[i]!;
          positions[i * 3] = s.at[0];
          positions[i * 3 + 1] = s.at[1];
          positions[i * 3 + 2] = s.at[2];
          const [r, gg, b] = fieldRampColor(s.t);
          colors[i * 3] = r;
          colors[i * 3 + 1] = gg;
          colors[i * 3 + 2] = b;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        const points = new THREE.Points(
          geo,
          new THREE.PointsMaterial({
            size: Math.max(this.spherical.radius * 0.012, 0.5),
            vertexColors: true,
            sizeAttenuation: true,
            depthTest: false,
            transparent: true,
            opacity: 0.95,
          }),
        );
        g.add(points);

        // THE LEGEND, and it is not decoration: a colour ramp with no quantity, no unit and no range
        // is a picture that cannot be read, and one that does not say the solve diverged is the
        // plausible-wrong-answer class this whole layer exists to close.
        const legend = overlayLegend(ann);
        const centre = samples.length
          ? samples
              .reduce(
                (acc, s) => acc.add(new THREE.Vector3(s.at[0], s.at[1], s.at[2])),
                new THREE.Vector3(),
              )
              .multiplyScalar(1 / samples.length)
          : new THREE.Vector3();
        const lines = [
          `${legend.title}  ${legend.min.toPrecision(3)} … ${legend.max.toPrecision(3)}`,
          ...(legend.trust === "trusted"
            ? []
            : [`${legend.trust.toUpperCase()}: ${derivedWarnings(ann)[0] ?? ""}`]),
        ];
        lines.forEach((line, i) =>
          g.add(
            makeLabelSprite(
              line,
              centre.clone().add(new THREE.Vector3(0, 0, scale * (1.4 + i * 0.6))),
              scale * 0.8,
            ),
          ),
        );
      }

      g.userData.derivedAnnotationId = ann.id;
      g.userData.derivedProducer = ann.producer;
      this.derivedGroup.add(g);
    }
  }

  /** A small filled datum-reference triangle at `base`, pointing along `dir`. */
  private datumTriangle(
    base: THREE.Vector3,
    dir: THREE.Vector3,
    size: number,
    mat: THREE.Material,
  ): THREE.Mesh {
    const geo = new THREE.ConeGeometry(size * 0.55, size, 3);
    const mesh = new THREE.Mesh(geo, mat);
    const q = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      dir.clone().normalize(),
    );
    mesh.quaternion.copy(q);
    mesh.position.copy(base).addScaledVector(dir.clone().normalize(), size / 2);
    return mesh;
  }

  /** Show (or hide) the base datum planes as pickable translucent quads while arming a sketch.
   *  `planes` is the list of {id, origin, normal, xAxis} to render; `null`/empty clears them. */
  setSketchPickPlanes(
    planes:
      | { id: string; origin: number[]; normal: number[]; xAxis: number[]; name?: string }[]
      | null,
  ): void {
    this.clearGroup(this.pickPlaneGroup);
    this.hoverPlaneId = null;
    this.host.style.cursor = "";
    if (!planes || planes.length === 0) return;
    // Size the quads to comfortably span the model (or a sane default for an empty doc).
    const box = new THREE.Box3();
    this.bodyGroup.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) box.expandByObject(o);
    });
    const span = box.isEmpty()
      ? 120
      : Math.max(box.getSize(new THREE.Vector3()).length(), 40) * 1.3;
    for (const p of planes) this.pickPlaneGroup.add(basePlaneMesh(p, span));
  }

  /** Highlight the face under the cursor (model mode) — preselection feedback. */
  private hoverUpdate(clientX: number, clientY: number): void {
    // A pin pick aimed at a face or a whole body wants the same face highlight model mode gives —
    // it is the only feedback that says which solid the click will land on.
    const pinningSolid = this.sketch.pinKind === "face" || this.sketch.pinKind === "body" || !!this.store.getState().armedPick;
    if ((this.sketch.active && !pinningSolid) || this.dragging || (!this.pickingEnabled && !pinningSolid)) {
      this.reportHoverBody(null);
      if (this.hoverFace) {
        this.hoverFace = null;
        this.clearGroup(this.hoverGroup);
      }
      return;
    }
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const meshHits = this.raycaster.intersectObjects(
      this.bodies.map((b) => b.mesh),
      false,
    );
    const sketchHit = this.sketchRegionHit(meshHits[0]?.distance ?? Infinity);
    this.highlightSketchRegions(sketchHit?.object ?? null);
    if (sketchHit) { this.hoverFace = null; this.clearGroup(this.hoverGroup); return; }
    let found: { bodyId: string; faceIndex: number } | null = null;
    if (meshHits.length > 0) {
      const hit = meshHits[0];
      const body = this.bodies.find((b) => b.mesh === hit.object);
      if (body && hit.faceIndex != null) {
        const triStart = hit.faceIndex * 3;
        const fi = body.faceGroups.findIndex(
          (g) => triStart >= g.start && triStart < g.start + g.count,
        );
        if (fi >= 0) found = { bodyId: body.bodyId, faceIndex: fi };
      }
    }
    // A mesh body (a placed STL, GLB or OBJ: `mesh_<placement>`) has no faces to highlight, but it is a body under the
    // pointer as a click takes it (`pick`): whole, when it is in front of the nearest solid.
    const meshBodyHit = this.raycaster.intersectObjects(this.meshBodyGroup.children, false)[0];
    const meshBodyId = meshBodyHit && meshBodyHit.distance < (meshHits[0]?.distance ?? Infinity) + this.spherical.radius * 0.02
      ? (meshBodyHit.object.userData.bodyId as string | undefined) ?? null
      : null;
    this.reportHoverBody(meshBodyId ?? found?.bodyId ?? null);
    if (meshBodyId) found = null;
    if (found?.bodyId === this.hoverFace?.bodyId && found?.faceIndex === this.hoverFace?.faceIndex)
      return;
    this.hoverFace = found;
    this.clearGroup(this.hoverGroup);
    if (found) {
      const body = this.bodies.find((b) => b.bodyId === found.bodyId);
      if (body) {
        // A host's ink pre-highlights in its selection colour, fainter than the selection (a drawing has no blue
        // hover); the editor's own is its blue.
        const ink = this.display?.ink;
        const hl = ink?.selection
          ? this.faceHighlightMesh(body, found.faceIndex, this.selectionColor(0x6fb4ff), (ink.selectionFill ?? 0.5) * 0.5)
          : this.faceHighlightMesh(body, found.faceIndex, 0x6fb4ff, 0.28);
        if (hl) this.hoverGroup.add(hl);
      }
    }
    if (this.animationPreviewDoc) this.setAnimationPreview(this.animationPreviewDoc);
  }

  /** React bridge: register (or clear) the molecule atom-hover reporter. */
  setAtomHoverHandler(handler: ((hit: AtomHoverHit | null) => void) | null): void {
    if (this.atomHoverHandler === handler) return;
    this.atomHoverHandler = handler;
    if (!handler) this.lastAtomIndex = -1;
  }

  /** Raycast the molecule atom instances and report the hovered atom (index + position) — or null. */
  private hoverAtomUpdate(clientX: number, clientY: number): void {
    const handler = this.atomHoverHandler;
    if (!handler) return;
    try {
      // Recurse: the live sim viz adds the atom mesh directly to simGroup, but the static builder nests
      // it under a group inside extraGroup — a flat child scan would miss the static path.
      const meshes: THREE.Object3D[] = [];
      const collect = (node: THREE.Object3D) => {
        if (!node.visible) return;
        if (node.userData?.moleculeAtoms) meshes.push(node);
        for (const child of node.children) collect(child);
      };
      collect(this.simGroup);
      collect(this.extraGroup);
      if (meshes.length === 0) {
        if (this.lastAtomIndex !== -1) {
          this.lastAtomIndex = -1;
          this.lastAtomFeatureId = undefined;
          handler(null);
        }
        return;
      }
      const rect = this.renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.raycaster.setFromCamera(ndc, this.activeCamera);
      const hit = this.raycaster.intersectObjects(meshes, false)[0];
      if (hit && hit.instanceId != null) {
        const featureId = hit.object.userData?.featureId as string | undefined;
        // Re-fire when EITHER the index or the owning molecule changes (local indices repeat per molecule).
        if (hit.instanceId !== this.lastAtomIndex || featureId !== this.lastAtomFeatureId) {
          this.lastAtomIndex = hit.instanceId;
          this.lastAtomFeatureId = featureId;
          handler({
            index: hit.instanceId,
            featureId,
            x: hit.point.x,
            y: hit.point.y,
            z: hit.point.z,
            sx: clientX - rect.left,
            sy: clientY - rect.top,
          });
        }
      } else if (this.lastAtomIndex !== -1) {
        this.lastAtomIndex = -1;
        this.lastAtomFeatureId = undefined;
        handler(null);
      }
    } catch {
      // Hover is best-effort; a transient raycast/frame mismatch must never break pointer handling.
    }
  }

  /** React bridge: register the molecule click-selection reporter (atom / bond, or null on a miss). */
  setMoleculeSelectHandler(handler: ((pick: MoleculePick | null) => void) | null): void {
    this.moleculeSelectHandler = handler;
  }

  /* ── W7/W8 clause 3 — THE IN-PLANE COMPONENT DRAG ─────────────────────────────────────────────── */

  setPlanarDragSurface(get: (() => PlanarDragSurface | null) | null): void {
    this.planarDragSurface = get;
  }

  /**
   * START A DRAG on the component under the cursor. `false` means "not a draggable body" and the
   * pointer goes on to do what it always did (orbit), which is why this is cheap and total.
   *
   * The NEAREST body decides. Walking past it to a draggable one behind would move a component the
   * user cannot see, and "the thing under the cursor" is the only rule a pointer can be given.
   */
  private beginPlanarDrag(clientX: number, clientY: number): boolean {
    const surface = this.planarDragSurface?.();
    if (!surface) return false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const hit = this.raycaster.intersectObjects(
      [...this.bodyGroup.children, ...this.meshBodyGroup.children],
      false,
    )[0];
    const bodyId = hit?.object.userData.bodyId as string | undefined;
    if (!bodyId) return false;
    const target = surface.targetOf(bodyId);
    if (!target) return false;

    // THE DRAG PLANE IS THE COMPONENT'S OWN — see `model/planar-drag-gesture.ts`. A ray that never
    // meets it (the camera edge-on to the board) starts no drag rather than being clamped onto it.
    const planeOrigin: [number, number, number] = [...target.planeOrigin];
    const planeNormal: [number, number, number] = [...target.planeNormal];
    const ray = this.raycaster.ray;
    const grabbedAt = rayPlanePoint(
      [ray.origin.x, ray.origin.y, ray.origin.z],
      [ray.direction.x, ray.direction.y, ray.direction.z],
      planeOrigin,
      planeNormal,
    );
    if (!grabbedAt) return false;

    const follows = new Set(target.bodies);
    const bodies: { object: THREE.Object3D; base: THREE.Vector3 }[] = [];
    for (const group of [this.bodyGroup, this.meshBodyGroup]) {
      for (const child of group.children) {
        const id = child.userData.bodyId as string | undefined;
        if (id && follows.has(id)) bodies.push({ object: child, base: child.position.clone() });
      }
    }
    // A drag with nothing to preview is refused rather than run invisibly: the user would see the
    // board unchanged for the whole gesture and then jump on release.
    if (bodies.length === 0) return false;

    this.planarDrag = {
      component: target.component,
      planeOrigin,
      planeNormal,
      grabbedAt,
      translation: [0, 0, 0],
      bodies,
    };
    this.suppressClick = true;
    return true;
  }

  /**
   * MOVE THE PREVIEW. Rendered bodies only — no store write, no document, no rebuild. If this needed
   * a graph re-run the interaction would be wrong, not the placement.
   */
  private planarDragMove(clientX: number, clientY: number): void {
    const drag = this.planarDrag;
    if (!drag) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const ray = this.raycaster.ray;
    const at = rayPlanePoint(
      [ray.origin.x, ray.origin.y, ray.origin.z],
      [ray.direction.x, ray.direction.y, ray.direction.z],
      drag.planeOrigin,
      drag.planeNormal,
    );
    // The cursor has left the plane's half-space (it happens when a board is dragged near the
    // horizon). Hold the last good translation rather than snapping the part to nowhere.
    if (!at) return;
    drag.translation = planarDragTranslation(drag.grabbedAt, at);
    for (const body of drag.bodies)
      body.object.position.set(
        body.base.x + drag.translation[0],
        body.base.y + drag.translation[1],
        body.base.z + drag.translation[2],
      );
  }

  /**
   * END IT. `commit: false` (Escape, a cancelled pointer) puts every previewed body back exactly
   * where it was; `base` rather than an accumulated delta is what makes that exact.
   *
   * On a commit the host decides whether the preview stays: `true` means a repaint is coming, and
   * anything else restores — a preview that outlives a REFUSED commit is a picture of a document
   * nobody has.
   */
  private endPlanarDrag(commit: boolean): void {
    const drag = this.planarDrag;
    this.planarDrag = null;
    if (!drag) return;
    const restore = (): void => {
      for (const body of drag.bodies) body.object.position.copy(body.base);
    };
    const moved = drag.translation.some((component) => component !== 0);
    if (!commit || !moved) {
      restore();
      return;
    }
    if (this.planarDragSurface?.()?.onCommit(drag.component, drag.translation) !== true) restore();
  }

  /** Set the highlighted selection (app-owned); the highlight tracks the live instance each frame. */
  setSelectedMolecule(sel: MoleculeSelection): void {
    this.selectedMol = sel;
  }

  /** Visible molecule pick meshes tagged with `flag`, across the live sim + static render groups. */
  private collectMoleculeMeshes(flag: "moleculeAtoms" | "moleculeBonds"): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    const walk = (node: THREE.Object3D) => {
      if (!node.visible) return;
      if (node.userData?.[flag]) out.push(node);
      for (const child of node.children) walk(child);
    };
    walk(this.simGroup);
    walk(this.extraGroup);
    return out;
  }

  /** Click-select the atom or bond under the cursor and report it (or null on a miss). */
  private pickMoleculeSelect(clientX: number, clientY: number): void {
    const handler = this.moleculeSelectHandler;
    if (!handler) return;
    try {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.raycaster.setFromCamera(ndc, this.activeCamera);
      const atomHit = this.raycaster.intersectObjects(
        this.collectMoleculeMeshes("moleculeAtoms"),
        false,
      )[0];
      const bondHit = this.raycaster.intersectObjects(
        this.collectMoleculeMeshes("moleculeBonds"),
        false,
      )[0];
      // Nearest wins; an atom breaks ties (you meant the atom, not the stick behind it).
      if (
        atomHit &&
        atomHit.instanceId != null &&
        (!bondHit || atomHit.distance <= bondHit.distance + 1e-4)
      ) {
        handler({
          kind: "atom",
          index: atomHit.instanceId,
          featureId: atomHit.object.userData?.featureId as string | undefined,
        });
      } else if (bondHit && bondHit.instanceId != null) {
        const pairs = bondHit.object.userData?.moleculeBonds as Uint32Array | undefined;
        const i = bondHit.instanceId;
        handler({
          kind: "bond",
          index: i,
          a: pairs?.[i * 2],
          b: pairs?.[i * 2 + 1],
          featureId: bondHit.object.userData?.featureId as string | undefined,
        });
      } else {
        handler(null);
      }
    } catch {
      // Best-effort; never break pointer handling.
    }
  }

  /** Track the wireframe highlight onto the selected atom/bond's live instance each frame. */
  private updateMoleculeHighlight(): void {
    const sel = this.selectedMol;
    if (!sel) {
      if (this.molHighlight) this.molHighlight.visible = false;
      return;
    }
    // In a multi-molecule scene there is one pick mesh per molecule — choose the one the selection names
    // (its featureId), so the outline lands on the right molecule, not always the first.
    const candidates = this.collectMoleculeMeshes(
      sel.kind === "atom" ? "moleculeAtoms" : "moleculeBonds",
    ) as THREE.InstancedMesh[];
    const mesh =
      (sel.featureId && candidates.find((c) => c.userData?.featureId === sel.featureId)) ||
      candidates[0];
    if (!mesh || sel.index >= mesh.count) {
      if (this.molHighlight) this.molHighlight.visible = false;
      return;
    }
    if (!this.molHighlight) {
      // A silhouette MASK OUTLINE — the same inverted-hull technique every 3D selection uses (mirrors the
      // Human Body / GLB outline): the SELECTED instance's own geometry (the atom sphere, or the bond
      // CYLINDER — not a fixed sphere around the stick), grown a touch and drawn back-face so only the rim
      // peeks past the object. Occluded like normal geometry (no depthTest override), so it reads as a
      // clean outline hugging the shape, never a floating overlay.
      this.molHighlight = new THREE.Mesh(
        mesh.geometry,
        new THREE.MeshBasicMaterial({
          color: SELECT_OUTLINE_COLOR,
          side: THREE.BackSide,
          depthWrite: false,
        }),
      );
      this.molHighlight.renderOrder = 5;
      this.molHighlight.matrixAutoUpdate = false;
      this.scene.add(this.molHighlight);
    }
    // Track the selected instance's real geometry + world transform, grown about its own center so the
    // hull becomes a rim. A bond thus outlines the actual stick along its axis.
    if (this.molHighlight.geometry !== mesh.geometry) this.molHighlight.geometry = mesh.geometry;
    const inst = new THREE.Matrix4();
    mesh.getMatrixAt(sel.index, inst);
    const grow = sel.kind === "atom" ? 1.25 : 1.6;
    const growM = new THREE.Matrix4().makeScale(grow, grow, grow);
    this.molHighlight.matrix.copy(mesh.matrixWorld).multiply(inst).multiply(growM);
    this.molHighlight.visible = true;
  }

  /** Frame the selected body (or fall back to fitting everything). */
  fitSelection(): void {
    const id = this.store.getState().selectedBody;
    const body = id ? this.bodies.find((b) => b.bodyId === id) : null;
    if (!body) {
      this.fit();
      return;
    }
    body.mesh.geometry.computeBoundingBox();
    const box = body.mesh.geometry.boundingBox?.clone();
    if (!box) {
      this.fit();
      return;
    }
    box.translate(body.mesh.position);
    box.getCenter(this.target);
    this.spherical.radius = Math.max(box.getSize(new THREE.Vector3()).length() * 1.4, 10);
    // Framing one body is a choice about the camera: new content does not re-frame it away from that body.
    this.movedByPerson = true;
    this.updateCamera();
  }

  // ============================ sketch interaction ============================

  setSketchContext(ctx: SketchContext): void {
    // A part of calls shows its sketch again after each line, under the ids its run gives: the chain follows its points.
    const before = this.sketch.active ? this.sketch.sketch : null;
    const followed = ctx.active && before && ctx.sketch && before !== ctx.sketch && this.chain.length ? followChain(this.chain, before, ctx.sketch) : null;
    if (followed) this.chain = followed;
    const becameActive = ctx.active && this.prevActiveFeature !== ctx.featureId && !followed;
    // Another tool starts its own gesture: what the last one had pending (a first corner, picks) is not its.
    const toolChanged = this.sketch.tool !== ctx.tool;
    this.sketch = ctx;
    if (toolChanged) {
      this.pendingStart = null;
      this.drawGestureStart = false;
      this.arcPts = [];
      this.slotPts = [];
      this.dimPicks = [];
      this.blendFrom = null;
      this.tangentPicks = [];
      this.tangentFrom = null;
      this.closeTyped();
    }
    this.pickingEnabled = !ctx.active;
    if (becameActive) {
      // Don't reorient the camera — keep the user's current view. The cursor is
      // projected onto the sketch plane regardless of viewing angle.
      this.chain = [];
      this.splineChain = [];
      this.splineSegId = null;
      this.pendingStart = null;
      this.arcPts = [];
      this.slotPts = [];
      this.dimPicks = [];
    }
    if (!ctx.active) {
      this.chain = [];
      this.splineChain = [];
      this.splineSegId = null;
      this.pendingStart = null;
      this.arcPts = [];
      this.slotPts = [];
      this.dimPicks = [];
      this.blendFrom = null;
      this.tangentPicks = [];
      this.closeTyped();
      this.drag = null;
      this.boxStart = null;
      this.removeBox();
      // The live layer has no meaning outside a sketch, and a chip left on screen would follow nothing.
      this.hoverUV = null;
      this.hoverClient = null;
      this.pendingHit = null;
      this.snapIndicator = null;
      this.hoverEntity = null;
    }
    this.prevActiveFeature = ctx.active ? ctx.featureId : null;
    this.refreshPinTargets();
    // Active sketch must be re-rendered statically too (skip in setResult), so
    // refresh both groups.
    this.refreshStaticSketches();
    this.refreshSnapIndex();
    this.refreshSketchInteract();
  }

  // ============================ pinning a sketch point to the model ============================

  /**
   * Show the b-rep VERTICES as clickable dots while a vertex pin is armed.
   *
   * Vertices are the one topological entity with nothing on screen to aim at — an edge is a line and
   * a face is a lit triangle, but a corner is where two things happen to meet. So the pick target has
   * to be drawn before it can be picked. They appear only while the pick is armed: permanent corner
   * dots on every solid would be noise in every other mode.
   */
  /**
   * The bodies a pin from the ACTIVE sketch may name: those whose feature lineage contains neither
   * this sketch nor anything downstream of it.
   *
   * The old rule was "runs before that sketch in the timeline", and it carried a second clause — a
   * body that merely gets MODIFIED later was excluded, because the pin would resolve against the
   * earlier shape while the user clicked the final one. Both are gone, and the second one is gone
   * because the model got BETTER rather than because the check was dropped: a pin is a dependency
   * edge, so pinning to a body makes its whole lineage an ancestor of this sketch, which is exactly
   * the statement "the shape the pin resolves against is the one on screen". What remains is the
   * cycle, and that is what `bodyIsPinnable` tests.
   */
  private pinCandidateBodies(): BodyView[] {
    const doc = this.store.getState().doc;
    const sketchId = this.sketch.featureId;
    if (!sketchId) return [];
    return this.bodies.filter((b) => bodyIsPinnable(doc, sketchId, b.featureIds));
  }

  /**
   * An armed pick that takes a corner (a dimension's anchor, the Drawing tab): its dots are every solid's vertices,
   * as a sketch pin's are its candidate bodies'.
   */
  setArmedVertices(on: boolean): void {
    if (this.armedVertices === on) return;
    this.armedVertices = on;
    this.refreshPinTargets();
  }

  private refreshPinTargets(): void {
    this.clearGroup(this.pinVertexGroup);
    this.pinVertices = [];
    const sketchPin = this.sketch.pinKind === "vertex";
    if ((!sketchPin && !this.armedVertices) || !this.result) return;
    const occ = this.result.occ;
    const positions: number[] = [];
    const seen = new Set<string>();
    for (const body of sketchPin ? this.pinCandidateBodies() : this.bodies) {
      let handles: number[];
      try {
        handles = occ.getVertices(body.shape);
      } catch {
        continue; // a kernel that cannot enumerate vertices simply offers none to pick
      }
      for (const h of handles) {
        const p = occ.vertexPosition(h);
        // Dedup: OCC reports a corner once per incident edge, so a box yields 24 handles for 8
        // corners. Keyed on rounded microns rather than compared pairwise — a dense import has tens
        // of thousands of these and the quadratic scan is felt as a freeze when the pin is armed.
        const key = `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)},${Math.round(p[2] * 1e4)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        this.pinVertices.push({ world: new THREE.Vector3(p[0], p[1], p[2]), body });
        positions.push(p[0], p[1], p[2]);
      }
    }
    if (positions.length === 0) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    this.pinVertexGroup.add(
      new THREE.Points(
        geo,
        new THREE.PointsMaterial({
          color: 0xffab40,
          size: 9,
          sizeAttenuation: false,
          depthTest: false,
        }),
      ),
    );
  }

  /** Project a world point to canvas-relative pixels. */
  private worldToPx(world: THREE.Vector3): { x: number; y: number } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const p = world.clone().project(this.activeCamera);
    return {
      x: rect.left + ((p.x + 1) / 2) * rect.width,
      y: rect.top + ((1 - p.y) / 2) * rect.height,
    };
  }

  /** The raycaster, aimed at a client-space pixel. */
  private aimRay(clientX: number, clientY: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(
      new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      ),
      this.activeCamera,
    );
    this.raycaster.params.Line = { threshold: this.spherical.radius * 0.006 };
  }

  /** The vertex dot within 16 px of a click (`pinVertices`), with its body and its kernel handle; else null. */
  private vertexNear(clientX: number, clientY: number): { body: BodyView; handle: number } | null {
    if (!this.result) return null;
    const occ = this.result.occ;
    let best: { world: THREE.Vector3; body: BodyView } | null = null;
    let bestD = 16; // px
    for (const v of this.pinVertices) {
      const px = this.worldToPx(v.world);
      const d = Math.hypot(px.x - clientX, px.y - clientY);
      if (d < bestD) {
        bestD = d;
        best = v;
      }
    }
    if (!best) return null;
    for (const h of occ.getVertices(best.body.shape)) {
      const p = occ.vertexPosition(h);
      if (best.world.distanceToSquared(new THREE.Vector3(p[0], p[1], p[2])) < 1e-8) return { body: best.body, handle: h };
    }
    return null;
  }

  /**
   * Turn a click into the pin target the armed draft asked for, and hand it to the store.
   *
   * ONE kind per click, never a ladder. The draft already said whether this click means a vertex, an
   * edge, a face or a whole body, so a click that finds nothing of that kind resolves to nothing —
   * it does not quietly pin to the next-best thing under the cursor. Picking the wrong entity is the
   * failure mode that makes an associative reference untrustworthy, and it is invisible afterwards.
   */
  private pinPick(clientX: number, clientY: number): void {
    const kind = this.sketch.pinKind;
    if (!kind || !this.result) return;
    const store = this.store.getState();
    const occ = this.result.occ;

    if (kind === "vertex") {
      const corner = this.vertexNear(clientX, clientY);
      if (!corner) return;
      store.applyPinTarget(
        { kind: "vertex", ref: captureVertexRef(occ, corner.handle, corner.body.featureIds.at(-1)) },
        `${this.bodyLabel(corner.body)} vertex`,
      );
      return;
    }

    const candidates = this.pinCandidateBodies();
    this.aimRay(clientX, clientY);
    if (kind === "edge") {
      const hits = this.raycaster.intersectObjects(
        candidates.map((b) => b.edges),
        false,
      );
      const hit = hits[0];
      if (!hit || hit.index == null) return;
      const body = candidates.find((b) => b.edges === hit.object);
      if (!body) return;
      const edgeIndex = body.segToEdge[Math.floor(hit.index / 2)];
      if (edgeIndex == null) return;
      const handle = occ.getEdges(body.shape)[edgeIndex];
      if (handle == null) return;
      if (!store.pinDraft && store.includeEdgesPicking) {
        store.includeEdgeInSketch(captureEdgeRef(occ, handle, body.featureIds.at(-1)), body.featureIds.at(-1), `${this.bodyLabel(body)} edge`);
        return;
      }
      store.applyPinTarget(
        { kind: "edge", ref: captureEdgeRef(occ, handle, body.featureIds.at(-1)) },
        `${this.bodyLabel(body)} edge`,
      );
      return;
    }

    const meshHits = this.raycaster.intersectObjects(
      candidates.map((b) => b.mesh),
      false,
    );
    const hit = meshHits[0];
    if (!hit) return;
    const body = candidates.find((b) => b.mesh === hit.object);
    if (!body) return;
    if (kind === "body") {
      const feature = body.featureIds.at(-1);
      if (!feature) return;
      store.applyPinTarget({ kind: "body", feature }, this.bodyLabel(body));
      return;
    }
    if (hit.faceIndex == null) return;
    const triStart = hit.faceIndex * 3;
    const faceIndex = body.faceGroups.findIndex(
      (g) => triStart >= g.start && triStart < g.start + g.count,
    );
    if (faceIndex < 0) return;
    const handle = occ.getFaces(body.shape)[faceIndex];
    if (handle == null) return;
    if (!store.pinDraft && store.intersectFacesPicking) {
      store.intersectFaceWithSketch(captureFaceRef(occ, handle, body.featureIds.at(-1)), body.featureIds.at(-1), `${this.bodyLabel(body)} face`);
      return;
    }
    store.applyPinTarget(
      { kind: "face", ref: captureFaceRef(occ, handle, body.featureIds.at(-1)) },
      `${this.bodyLabel(body)} face`,
    );
  }

  /** The name a pin should carry for a body — the feature that made it, falling back to nothing. */
  private bodyLabel(body: BodyView): string {
    const featureId = body.featureIds.at(-1);
    const feature = featureId ? this.store.getState().doc.features[featureId] : undefined;
    return feature?.name ?? body.bodyId;
  }

  /** Intersect the pointer ray with the active sketch plane → world + (u,v). */
  private rayToPlane(clientX: number, clientY: number): { world: THREE.Vector3; uv: Vec2 } | null {
    const frame = this.sketch.frame;
    if (!frame) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(
      new THREE.Vector3(frame.n[0], frame.n[1], frame.n[2]),
      new THREE.Vector3(frame.origin[0], frame.origin[1], frame.origin[2]),
    );
    const world = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(plane, world)) return null;
    const uv = pointToPlane(frame, [world.x, world.y, world.z]);
    return { world, uv };
  }

  /**
   * (Re)build the projected-model snap index if the plane or the geometry it flattens has changed.
   *
   * The signature is the ACTIVE SKETCH'S PLANE plus the rebuild's body handles. Handles are fresh on
   * every rebuild, so in practice this says "rebuild the index whenever the document rebuilds" — a
   * conservative reading, and the honest one, since a rebuild is exactly when geometry can have moved.
   * The saving that matters is not per-rebuild, it is per-POINTER-MOVE: hover runs at frame rate and
   * must never pay for projecting the model, which is what the old per-candidate screen-projection
   * loop would have cost at b-rep scale.
   */
  private refreshSnapIndex(): void {
    const frame = this.sketch.frame;
    const cfg = this.sketch.snap;
    if (!this.sketch.active || !frame || !this.result || !cfg?.enabled || !cfg.model) {
      this.snapIndex = null;
      this.snapIndexSig = "";
      return;
    }
    const shapes = this.result.bodies.map((b) => b.shape);
    const sig = [
      frame.origin.join(","),
      frame.u.join(","),
      frame.v.join(","),
      shapes.join(","),
    ].join("|");
    if (sig === this.snapIndexSig && this.snapIndex) return;
    try {
      this.snapIndex = buildProjectedSnapIndex(
        this.result.occ as unknown as Parameters<typeof buildProjectedSnapIndex>[0],
        shapes,
        frame,
      );
      this.snapIndexSig = sig;
    } catch (e) {
      // A kernel that cannot answer the query half offers no model snaps. The sketch's own snaps are
      // unaffected, so this degrades one feature rather than the snapper.
      console.warn("[viewport] projected snap index unavailable", e);
      this.snapIndex = null;
      this.snapIndexSig = "";
    }
  }

  /**
   * Sketch-space units per screen pixel ON THE SKETCH PLANE, in each of its own axes.
   *
   * Not the same as `worldPerPixel`: that measures along the screen, and a sketch plane raked away
   * from the camera is compressed in one direction and not the other. A snap radius derived from the
   * screen-space number would be too small in the compressed direction, so the candidates the user is
   * clearly pointing at would never enter the search. Measured by projecting the frame's own unit
   * vectors, which is the only way to get it right for both cameras and any rake.
   */
  private planeUnitsPerPixel(): number {
    const frame = this.sketch.frame;
    if (!frame) return 0;
    const o = this.projectToScreen(
      new THREE.Vector3(frame.origin[0], frame.origin[1], frame.origin[2]),
    );
    const px = (axis: Vec3) => {
      const q = this.projectToScreen(
        new THREE.Vector3(
          frame.origin[0] + axis[0],
          frame.origin[1] + axis[1],
          frame.origin[2] + axis[2],
        ),
      );
      return Math.hypot(q.x - o.x, q.y - o.y);
    };
    const pu = px(frame.u);
    const pv = px(frame.v);
    const tight = Math.max(pu, pv);
    if (tight < 1e-9) return 0;
    // The compressed axis sets the radius, so nothing in view is excluded — but bounded at 8x the
    // tight axis, because a plane approaching edge-on drives the ratio to infinity and would turn a
    // 9 px search into a search of the whole model.
    const loose = Math.max(Math.min(pu, pv), tight / 8);
    return 1 / loose;
  }

  /** Snap a sketch-space point to endpoints / midpoints / centers / grid / projected model geometry. */
  private snapUV(
    uv: Vec2,
    clientX: number,
    clientY: number,
    /** A sketch point id to ignore — the one being dragged, which is always under its own cursor. */
    exclude?: string | null,
  ): { uv: Vec2; type: string | null } {
    const cfg = this.sketch.snap;
    const sketch = this.sketch.sketch;
    const frame = this.sketch.frame;
    if (!cfg || !cfg.enabled || !sketch || !frame) return { uv, type: null };

    // The sketch's OWN targets are graphics' (`sketchSnapCandidates`, S9); ranking them in pixels is
    // this viewport's, because the tolerance a user feels is a screen distance.
    const candidates: { uv: Vec2; type: string }[] = sketchSnapCandidates(sketch, {
      points: !!(cfg.endpoint || cfg.center),
      midpoints: !!cfg.midpoint,
      exclude: exclude ?? null,
    }).map((c) => ({ uv: [c.at.x, c.at.y] as Vec2, type: c.kind }));
    // THE MODEL'S OWN GEOMETRY, flattened onto this plane. Exact points (corners, hole centres, edge
    // midpoints) compete with the sketch's own on equal terms; the on-edge foot is held back to a
    // second pass, because a corner two pixels further away is still the point the user meant.
    let edgeCandidates: { uv: Vec2; type: string }[] = [];
    if (this.snapIndex) {
      const unitsPerPx = this.planeUnitsPerPixel();
      const radius = unitsPerPx * POINT_PX_TOL;
      if (radius > 0) {
        const allow = (kind: ProjectedSnapKind) =>
          kind === "modelCenter" ? cfg.center : kind === "modelMidpoint" ? cfg.midpoint : true;
        for (const hit of this.snapIndex.pointsWithin(uv, radius, allow)) {
          candidates.push({ uv: hit.uv, type: hit.kind });
        }
        if (cfg.modelEdge !== false) {
          edgeCandidates = this.snapIndex
            .edgeFeetWithin(uv, radius)
            .map((hit) => ({ uv: hit.uv, type: hit.kind }));
        }
      }
    }

    // Ranked in PIXELS, not in millimetres — the tolerance the user experiences is a screen distance,
    // and on a raked plane the two orders disagree.
    const nearestInPx = (list: { uv: Vec2; type: string }[]) => {
      let best: { uv: Vec2; type: string } | null = null;
      let bestD = POINT_PX_TOL;
      for (const c of list) {
        const w = pointFromPlane(frame, c.uv);
        const s = this.projectToScreen(new THREE.Vector3(w[0], w[1], w[2]));
        const d = Math.hypot(s.x - clientX, s.y - clientY);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      return best;
    };

    const exact = nearestInPx(candidates);
    if (exact) return { uv: exact.uv, type: exact.type };
    const onEdge = nearestInPx(edgeCandidates);
    if (onEdge) return { uv: onEdge.uv, type: onEdge.type };
    if (cfg.grid && cfg.gridSize > 0) {
      const g = snapToGrid({ x: uv[0], y: uv[1] }, cfg.gridSize);
      return { uv: [g.x, g.y], type: "grid" };
    }
    return { uv, type: null };
  }

  private projectToScreen(world: THREE.Vector3): { x: number; y: number } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const v = world.clone().project(this.activeCamera);
    return {
      x: (v.x * 0.5 + 0.5) * rect.width + rect.left,
      y: (-v.y * 0.5 + 0.5) * rect.height + rect.top,
    };
  }

  /** Nearest sketch point to the cursor in screen pixels. */
  private nearestSketchPointPx(clientX: number, clientY: number): string | null {
    const { sketch, frame } = this.sketch;
    if (!sketch || !frame) return null;
    let best: string | null = null;
    let bestD = POINT_PX_TOL;
    for (const id of sketch.pointOrder) {
      const p = sketch.points[id];
      if (!p) continue;
      const w = pointFromPlane(frame, [p.x, p.y]);
      const s = this.projectToScreen(new THREE.Vector3(w[0], w[1], w[2]));
      const d = Math.hypot(s.x - clientX, s.y - clientY);
      if (d < bestD) {
        bestD = d;
        best = id;
      }
    }
    return best;
  }

  /** The point, else the segment, of the sketch being edited under the pointer (the select tool's rule); null: none. */
  private sketchEntityAt(clientX: number, clientY: number): string | null {
    const cur = this.sketch.sketch;
    if (!this.sketch.active || !cur) return null;
    const hit = this.rayToPlane(clientX, clientY);
    if (!hit) return null;
    const tol = this.worldTol(hit.world);
    const point = this.nearestSketchPointPx(clientX, clientY) ?? nearestPoint(cur, hit.uv[0], hit.uv[1], tol);
    // A more forgiving radius for line and curve bodies, as in the select tool.
    return point ?? nearestSegment(cur, hit.uv[0], hit.uv[1], tol * 2.4);
  }

  private worldTol(world: THREE.Vector3): number {
    const dist = this.camera.position.distanceTo(world);
    const h = this.host.clientHeight || 1;
    return POINT_PX_TOL * ((2 * Math.tan((this.camera.fov * Math.PI) / 360) * dist) / h);
  }

  private sketchDown(e: PointerEvent): void {
    this.sketchPointerDownActive = true;
    // A pin pick owns the click: it resolves on pointer-UP (a press that turns into a drag is an
    // orbit, not a pick), and no sketch tool may consume it on the way there.
    if (this.sketch.pinKind) return;
    // Left is always for sketching: grabbing a point starts a point-drag, an
    // empty select-tool drag is a box selection, and a click performs the tool
    // action. Orbit is on right-drag; pan on middle/shift-drag.
    const pid =
      this.sketch.tool === "select" ? this.nearestSketchPointPx(e.clientX, e.clientY) : null;
    if (pid) {
      const hit = this.rayToPlane(e.clientX, e.clientY);
      // A PINNED point is grabbed but not draggable: its (u,v) is re-derived from the b-rep on every
      // rebuild, so a drag could only snap back. `locked` keeps the grab — a click still SELECTS it,
      // which is how you reach "unpin" — while refusing the motion, rather than letting the point
      // follow the cursor and then jump home, which reads as a broken viewport.
      const pt = this.sketch.sketch?.points[pid];
      // Pinned OR generated-by-a-projection OR explicitly fixed: all three are placed by something
      // other than the solver, and the commit below already refuses to move them. Without `locked`
      // they would follow the cursor and then jump home, which reads as a broken viewport — the
      // defect fixed for pins, and `fixed` points had it all along.
      const locked = !!pt?.pin || !!pt?.fixed;
      this.drag = { id: pid, moved: false, uv: hit ? hit.uv : [0, 0], locked };
    } else if (this.sketch.tool === "select") {
      this.boxStart = { x: e.clientX, y: e.clientY };
    } else {
      // Two-point draw tools (line / rectangle / circle / polygon) place on DRAG: seed the start point on
      // press so the shape previews live and a press-drag-release completes it. Click-to-place still works
      // (the start persists until the second click). Only seed when nothing is pending yet, so the second
      // click of a click-click sequence doesn't reset the start captured by the first.
      const tool = this.drawTool();
      const hit = this.rayToPlane(e.clientX, e.clientY);
      this.drawGestureStart = false;
      if (hit) {
        const start = this.snapUV(hit.uv, e.clientX, e.clientY).uv;
        if (tool === "line") {
          if (this.chain.length === 0) {
            this.lineClick(start, this.worldTol(hit.world));
            this.drawGestureStart = true;
          }
        } else if (tool === "rectangle" || tool === "circle" || tool === "polygon") {
          if (!this.pendingStart) {
            this.pendingStart = start;
            this.drawGestureStart = true;
          }
        }
      }
    }
    // The click just changed what the pending gesture MEANS — a rectangle now has a corner, a line has
    // a start. Repaint rather than wait for the next move, so the readout is not a frame behind the
    // gesture that produced it.
    this.refreshSketchPreview();
  }

  /**
   * SPLIT ACROSS A FRAME, and the split is where the cost is.
   *
   * The synchronous half is O(1) and everything a CLICK depends on: the ray/plane intersection and the
   * live `drag.uv` that pointer-up commits. Deferring those would let a pointer-up land between a move
   * and its frame and commit the position from the move before.
   *
   * The deferred half is O(sketch): snapping projects every point to screen, and so does the hover
   * hit-test. A pointer can fire at 240 Hz where a frame is 60, so doing that work per EVENT is up to
   * four times the hit-tests, all but one of them for a picture that is never drawn. Both are purely
   * visual — the click paths run their own `snapUV` — so one per frame is exactly right.
   */
  private sketchMove(e: PointerEvent): void {
    if (this.boxStart) {
      this.updateBox(this.boxStart, e.clientX, e.clientY);
      return;
    }
    const hit = this.rayToPlane(e.clientX, e.clientY);
    this.pendingHit = hit;
    this.hoverClient = hit ? { x: e.clientX, y: e.clientY } : null;
    if (hit && this.drag && !this.drag.locked) {
      // The one piece the commit reads. Synchronous, always.
      //
      // AND IT SNAPS. Dragging an existing point used to take the raw ray hit while placing a NEW one
      // snapped — so the same position was reachable by drawing and not by adjusting, and a point
      // moved onto a corner landed a fraction of a millimetre off it. The dragged point excludes
      // itself, or it would snap to where it already is and never move.
      const snapped = this.snapUV(hit.uv, e.clientX, e.clientY, this.drag.id);
      this.drag.uv = snapped.uv;
      this.drag.moved = true;
      this.snapIndicator = snapped.type ? { uv: snapped.uv, type: snapped.type } : null;
    }
    this.scheduleSketchHover();
  }

  private scheduleSketchHover(): void {
    if (this.hoverRaf) return;
    this.hoverRaf = requestAnimationFrame(() => {
      this.hoverRaf = 0;
      this.applySketchHover();
    });
  }

  private applySketchHover(): void {
    const hit = this.pendingHit;
    const at = this.hoverClient;
    if (!hit || !at) {
      // The ray missed the plane — looking at it edge-on, or past its horizon. There is no projected
      // point to show, and the last one is not it.
      this.hoverUV = null;
      this.snapIndicator = null;
      this.hoverEntity = null;
      this.refreshSketchPreview();
      return;
    }
    if (MODIFY_TOOLS.has(this.sketch.tool)) {
      this.hoverUV = hit.uv;
      this.snapIndicator = null;
    } else {
      const snapped = this.snapUV(hit.uv, at.x, at.y);
      this.hoverUV = snapped.uv;
      this.snapIndicator = snapped.type ? { uv: snapped.uv, type: snapped.type } : null;
    }
    // What the cursor is OVER, for the tools whose next click names an existing entity. Same resolution
    // order and the same tolerances the click itself uses (see sketchUp / modifyClick), so what lights
    // up is what would be picked — a preview that disagrees with the action is worse than none.
    this.hoverEntity = this.resolveHoverEntity(at.x, at.y, hit);
    // A point drag moves SOLVED geometry (connected segments track the cursor through `dragOverride`),
    // so it is the one hover that has to repaint the durable layer too. Everything else is preview.
    if (this.drag) this.refreshSketchInteract();
    else this.refreshSketchPreview();
  }

  /**
   * The existing point / segment under the cursor, or null.
   *
   * Only for the tools that consume one. A draw tool is placing a NEW point and highlighting whatever
   * happens to lie under it would say "this is what you are about to act on" when it is not; snapping
   * already tells that story, in the snap indicator's own colour.
   */
  private resolveHoverEntity(
    clientX: number,
    clientY: number,
    hit: { world: THREE.Vector3; uv: Vec2 },
  ): { kind: "point" | "segment"; id: string } | null {
    const tool = this.sketch.tool;
    if (!ENTITY_TOOLS.has(tool)) return null;
    const cur = this.sketch.sketch;
    if (!cur) return null;
    const tol = this.worldTol(hit.world);
    if (tool === "select" || tool === "fillet" || tool === "chamfer" || tool === "dimension") {
      const pid =
        this.nearestSketchPointPx(clientX, clientY) ??
        nearestPoint(cur, hit.uv[0], hit.uv[1], tol * 1.5);
      if (pid) return { kind: "point", id: pid };
    }
    // The forgiving radius for thin geometry, matching the click paths.
    const sid = nearestSegment(cur, hit.uv[0], hit.uv[1], tol * (tool === "select" ? 2.4 : 1.5));
    return sid ? { kind: "segment", id: sid } : null;
  }

  private sketchUp(e: PointerEvent): void {
    this.sketchPointerDownActive = false;
    if (this.sketch.pinKind) {
      if (!this.pointerMoved) this.pinPick(e.clientX, e.clientY);
      return;
    }

    // Box selection (empty-space drag with the Select tool).
    if (this.boxStart) {
      const start = this.boxStart;
      this.boxStart = null;
      this.removeBox();
      if (this.pointerMoved) {
        this.boxSelect(start, e);
        return;
      }
      // a click (no drag) falls through to click-select below
    }

    // A point being dragged: commit the move, or treat a no-move as a select.
    if (this.drag) {
      if (this.drag.moved) {
        const id = this.drag.id;
        const pos = this.drag.uv;
        this.store.getState().updateActiveSketch((s) => {
          const p = s.points[id];
          if (p && !p.fixed && !p.pin) {
            p.x = pos[0];
            p.y = pos[1];
          }
        });
      } else {
        this.store.getState().toggleSketchSelection(this.drag.id, e.shiftKey);
      }
      this.drag = null;
      return;
    }

    // Drag-to-place: a press-drag-release finishes a two-point shape (the start was seeded on press).
    if (this.pointerMoved) {
      const hitD = this.rayToPlane(e.clientX, e.clientY);
      const t = this.drawTool();
      if (hitD && (t === "line" || t === "rectangle" || t === "circle" || t === "polygon")) {
        const end = this.snapUV(hitD.uv, e.clientX, e.clientY).uv;
        if (t === "line") {
          this.lineClick(end, this.worldTol(hitD.world));
          this.chain = []; // a drag draws ONE segment; it doesn't keep chaining
        } else if (t === "rectangle") this.rectClick(end);
        else if (t === "circle") this.circleClick(end);
        else if (t === "polygon") this.polygonClick(end);
        this.drawGestureStart = false;
        this.refreshSketchInteract();
      }
      // Any other tool: a move with no grabbed point is a no-op (LMB doesn't orbit in sketch mode).
      return;
    }

    const hit = this.rayToPlane(e.clientX, e.clientY);
    if (!hit) return;
    const uv = hit.uv;
    const tol = this.worldTol(hit.world);
    const tool = this.drawTool();

    // The click that SEEDED a two-point tool's start just waits for the next click / a drag — completing
    // now would make a zero-size shape.
    if (
      this.drawGestureStart &&
      (tool === "line" || tool === "rectangle" || tool === "circle" || tool === "polygon")
    ) {
      this.drawGestureStart = false;
      this.refreshSketchInteract();
      return;
    }

    if (tool === "select") {
      const cur = this.sketch.sketch;
      if (!cur) return;
      const pid =
        this.nearestSketchPointPx(e.clientX, e.clientY) ?? nearestPoint(cur, uv[0], uv[1], tol);
      // A more forgiving pick radius for line/curve bodies — thin geometry is hard to hit dead-on.
      const sid = pid ? null : nearestSegment(cur, uv[0], uv[1], tol * 2.4);
      if (pid) this.store.getState().toggleSketchSelection(pid, e.shiftKey);
      else if (sid) this.store.getState().toggleSketchSelection(sid, e.shiftKey);
      else if (!e.shiftKey) this.store.getState().clearSketchSelection();
      return;
    }

    const snapped = this.snapUV(uv, e.clientX, e.clientY).uv;
    // The click-by-click tools (an arc slot, an elliptical arc, a conic …): ./model/sketch/gestures.ts.
    const gesture = sketchGesture(this.sketch.tool, this.toolMode(this.sketch.tool));
    if (gesture) {
      this.gestureClick(gesture, snapped);
      this.refreshSketchInteract();
      return;
    }
    if (tool === "line") this.lineClick(snapped, tol);
    else if (tool === "rectangle") this.rectClick(snapped);
    else if (tool === "circle") this.circleClick(snapped);
    else if (tool === "arc") this.arcClick(snapped);
    else if (tool === "arc3") this.arc3Click(snapped);
    else if (tool === "ellipse") this.ellipseClick(snapped);
    else if (tool === "polygon") this.polygonClick(snapped);
    else if (tool === "slot") this.slotClick(snapped);
    else if (tool === "spline") this.splineClick(snapped);
    else if (tool === "trim" || tool === "extend" || tool === "split")
      this.modifyClick(tool, uv, tol);
    else if (tool === "break" || tool === "divide") this.curveClick(tool, uv, tol);
    else if (tool === "blend") this.blendClick(uv, tol);
    else if (tool === "text") this.textClick(snapped);
    else if (tool === "fillet") void this.filletClick(uv, e.clientX, e.clientY, tol);
    else if (tool === "chamfer") void this.chamferClick(uv, e.clientX, e.clientY, tol);
    else if (tool === "dimension") this.dimensionClick(uv, tol, e.clientX, e.clientY);
    else if (tool === "rect3") this.rect3Click(snapped);
    else if (tool === "circle3") this.circle3Click(snapped);
    else if (tool === "arcTangent") this.tangentArcClick(snapped, e.clientX, e.clientY, tol);
    else if (tool === "circle2t" || tool === "circle3t") this.tangentCircleClick(tool === "circle2t" ? 2 : 3, uv, tol);
    this.refreshSketchInteract();
  }

  setDimEditHandler(
    fn: ((info: { id: string; value: number; x: number; y: number }) => void) | null,
  ): void {
    this.dimEditHandler = fn;
  }

  /** Double-click hit-test against the dimension label sprites → open the inline value editor. */
  private tryEditDimension(clientX: number, clientY: number): boolean {
    if (!this.sketch.active || !this.dimEditHandler) return false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    // The clicks of a double-click redraw the sketch (the first selects), so its labels may not have been rendered
    // yet: their world matrices are the identity until they are, and the ray would miss every one.
    this.interactGroup.updateMatrixWorld(true);
    const sprites = this.interactGroup.children.filter(
      (o) => (o as THREE.Sprite).isSprite && o.userData.constraintId,
    );
    const hit = this.raycaster.intersectObjects(sprites, false)[0];
    const obj = hit?.object;
    if (!obj || !obj.userData.constraintId) return false;
    // Project the label's world position to canvas-relative pixels for the input overlay.
    const v = obj.position.clone().project(this.activeCamera);
    const x = (v.x * 0.5 + 0.5) * rect.width;
    const y = (-v.y * 0.5 + 0.5) * rect.height;
    this.dimEditHandler({
      id: obj.userData.constraintId as string,
      value: Number(obj.userData.dimValue) || 0,
      x,
      y,
    });
    return true;
  }

  /**
   * Smart dimension: pick one or two entities, then click where the dimension goes (model/sketch/dimension-pick.ts
   * decides which one: a line's length or extent, a circle's diameter, an arc's radius, an angle, a distance between two
   * points that is horizontal, vertical or aligned by where it is placed). The dimension is added at the value the
   * geometry has now (so nothing moves), and its label opens in the canvas for the value (`dimensionToEdit`).
   */
  private dimensionClick(uv: Vec2, tol: number, px: number, py: number): void {
    const cur = this.sketch.sketch;
    if (!cur) return;
    const pid = this.nearestSketchPointPx(px, py) ?? nearestPoint(cur, uv[0], uv[1], tol * 1.5);
    const sid = pid ? null : nearestSegment(cur, uv[0], uv[1], tol * 1.5);
    const pick: DimensionPick | null = pid ? { kind: "point", id: pid } : sid ? { kind: "segment", id: sid } : null;
    const mode = (this.toolMode("dimension") ?? "smart") as DimensionMode;
    // Picks made in another of the tool's kinds (an ordinate's datum kept) are not this kind's.
    if (mode !== this.dimPicksMode) this.dimPicks = [];
    this.dimPicksMode = mode;
    if (pick && !dimensionPicksComplete(cur, this.dimPicks, mode) && acceptsPick(cur, this.dimPicks, pick, mode)) {
      this.dimPicks = [...this.dimPicks, pick];
      return;
    }
    if (!this.dimPicks.length) return;
    const choice = dimensionFor(cur, this.dimPicks, uv, mode);
    // An ordinate's datum stays picked: the next point picked is measured from it too, as ordinates are.
    this.dimPicks = mode === "ordinate" && choice ? this.dimPicks.slice(0, 1) : [];
    // Through the guarded door: a `distance` between two model-placed points is the 2D→3D reverse edge.
    if (choice) this.store.getState().constrainSketch(choice.kind, choice.entities);
  }

  /** The dimension just added opens its label's inline editor, once its label is drawn. */
  private openPendingDimensionEdit(): void {
    const id = this.store.getState().dimensionToEdit;
    if (!id || !this.dimEditHandler) return;
    const sprite = this.interactGroup.children.find((o) => (o as THREE.Sprite).isSprite && o.userData.constraintId === id);
    if (!sprite) return;
    this.store.setState({ dimensionToEdit: null });
    const rect = this.renderer.domElement.getBoundingClientRect();
    const v = sprite.position.clone().project(this.activeCamera);
    this.dimEditHandler({
      id,
      value: Number(sprite.userData.dimValue) || 0,
      x: (v.x * 0.5 + 0.5) * rect.width,
      y: (-v.y * 0.5 + 0.5) * rect.height,
    });
  }

  private updateBox(start: { x: number; y: number }, x: number, y: number): void {
    if (!this.boxEl) {
      this.boxEl = document.createElement("div");
      this.boxEl.style.cssText =
        "position:fixed;border:1px solid #ffb454;background:#ffb45422;pointer-events:none;z-index:20;";
      document.body.appendChild(this.boxEl);
    }
    const left = Math.min(start.x, x);
    const top = Math.min(start.y, y);
    this.boxEl.style.left = `${left}px`;
    this.boxEl.style.top = `${top}px`;
    this.boxEl.style.width = `${Math.abs(x - start.x)}px`;
    this.boxEl.style.height = `${Math.abs(y - start.y)}px`;
  }

  private removeBox(): void {
    this.boxEl?.remove();
    this.boxEl = null;
  }

  /**
   * THE NUMERIC READOUT that follows the cursor: where the cursor lands on the sketch plane, and the
   * dimension the pending gesture is driving.
   *
   * A raw DOM chip, like `boxEl` above, and that is a decision rather than a shortcut. The in-scene
   * alternative is {@link makeLabelSprite}, which allocates a canvas, rasterises text and uploads a
   * texture per call — fine for the handful of constraint labels that change when the sketch does,
   * ruinous at pointer rate. The React alternative costs a `setState` per pointer move. A `textContent`
   * write costs neither, and the text comes out at device resolution instead of stretched off a texture.
   *
   * **It carries symbols and numbers only — no words.** That is what keeps a live readout out of the
   * message catalogs entirely: `12.5, 40 · 52.3 ∠ 30°` reads the same in every locale, and the SNAP
   * kind is said by the indicator's colour rather than spelled out. (Decimals are `.`-separated, which
   * matches every other dimension this editor draws — see `formatDim`.)
   */
  private syncSketchHud(): void {
    const at = this.hoverClient;
    const text = at ? this.sketchHudText() : null;
    if (!text || !at) {
      this.removeSketchHud();
      return;
    }
    const clientX = at.x;
    const clientY = at.y;
    if (!this.hudEl) {
      this.hudEl = document.createElement("div");
      this.hudEl.className = "threed-sketch-hud";
      const chip = sketchStyle().chip;
      this.hudEl.style.cssText =
        "position:fixed;pointer-events:none;z-index:21;padding:2px 6px;white-space:nowrap;transform:translateZ(0);" +
        (chip
          ? `border-radius:${chip.radius};background:${chip.background};color:${chip.color};border:${chip.border};font:${chip.font};`
          : "border-radius:5px;background:rgba(20,24,32,0.85);color:#e6edf6;font:11px ui-monospace,monospace;");
      document.body.appendChild(this.hudEl);
    }
    this.hudEl.textContent = text;
    this.placeTyped();
    // Below-right of the cursor, flipped when that would run it off the window. Measured from the live
    // element, because the string's width changes with every value it reports.
    const pad = 14;
    const w = this.hudEl.offsetWidth;
    const h = this.hudEl.offsetHeight;
    const left = clientX + pad + w > window.innerWidth ? clientX - pad - w : clientX + pad;
    const top = clientY + pad + h > window.innerHeight ? clientY - pad - h : clientY + pad;
    this.hudEl.style.left = `${Math.max(0, left)}px`;
    this.hudEl.style.top = `${Math.max(0, top)}px`;
  }

  private removeSketchHud(): void {
    this.hudEl?.remove();
    this.hudEl = null;
  }

  /**
   * What the chip says: always the projected point, plus the dimension the pending gesture drives.
   *
   * The second half is the one that matters — it is the difference between dragging a rectangle to a
   * size that looks about right and dragging it to 40 x 25. It reads the SAME pending state the click
   * handlers consume (`chain`, `pendingStart`, `arcPts`, `slotPts`), so the number shown is the number
   * that would be committed.
   */
  private sketchHudText(): string | null {
    const hover = this.hoverUV;
    if (!this.sketch.active || !hover) return null;
    const at = `${formatDim(hover[0])}, ${formatDim(hover[1])}`;
    const tool = this.sketch.tool;
    if (tool === "dimension" && this.dimPicks.length && this.sketch.sketch) {
      const choice = dimensionFor(this.sketch.sketch, this.dimPicks, hover, (this.toolMode("dimension") ?? "smart") as DimensionMode);
      const v = choice ? measureConstraint(this.sketch.sketch, choice.kind, choice.entities) : null;
      if (v == null || !choice) return at;
      return `${at} · ${choice.kind === "angle" || choice.kind === "axisAngle" ? `${formatDim((Math.abs(v) * 180) / Math.PI)}°` : `${choice.kind === "diameter" ? "⌀" : choice.kind === "radius" ? "R" : ""}${formatDim(Math.abs(v))}`}`;
    }
    // `from` is whichever pending anchor THIS tool uses — the chain's last committed point for a line
    // or spline, the first corner/centre for the two-point tools. Reading them here (rather than in
    // sketchMeasure) keeps the pure function unaware of which field a tool happens to park its state in.
    const chain = tool === "line" ? this.chain : tool === "spline" ? this.splineChain : null;
    const last = chain?.length ? this.sketch.sketch?.points[chain[chain.length - 1]!] : null;
    const measure = sketchMeasure({
      tool,
      hover,
      from: last ? [last.x, last.y] : this.pendingStart,
      arcPts: this.arcPts,
      slotPts: this.slotPts,
      polygonSides: this.sketch.polygonSides,
    });
    return measure ? `${at} · ${measure}` : at;
  }

  private boxSelect(start: { x: number; y: number }, e: PointerEvent): void {
    const cur = this.sketch.sketch;
    const frame = this.sketch.frame;
    if (!cur || !frame) return;
    const lo = { x: Math.min(start.x, e.clientX), y: Math.min(start.y, e.clientY) };
    const hi = { x: Math.max(start.x, e.clientX), y: Math.max(start.y, e.clientY) };
    const inBox = (uv: Vec2) => {
      const w = pointFromPlane(frame, uv);
      const s = this.projectToScreen(new THREE.Vector3(w[0], w[1], w[2]));
      return s.x >= lo.x && s.x <= hi.x && s.y >= lo.y && s.y <= hi.y;
    };
    const ids: string[] = [];
    for (const id of cur.pointOrder) {
      const p = cur.points[id];
      if (p && inBox([p.x, p.y])) ids.push(id);
    }
    for (const id of cur.segmentOrder) {
      const seg = cur.segments[id];
      if (!seg) continue;
      let mid: Vec2 | null = null;
      if (seg.type === "line") {
        const a = cur.points[seg.a];
        const b = cur.points[seg.b];
        if (a && b) mid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      } else if (seg.type === "circle" || seg.type === "arc") {
        const c = cur.points[seg.center];
        if (c) mid = [c.x, c.y];
      }
      if (mid && inBox(mid)) ids.push(id);
    }
    this.store.getState().setSketchSelection(ids);
  }

  private splineClick(uv: Vec2): void {
    const controls = this.toolMode("spline") === "controlPoints";
    const pid = newId("pt");
    this.splineChain.push(pid);
    const ids = this.splineChain.slice();
    const segId = this.splineSegId;
    const newSegId = !segId && ids.length >= 2 ? newId("seg") : null;
    this.store.getState().updateActiveSketch((s) => {
      insertPoint(s, uv[0], uv[1], pid);
      const existing = segId ? s.segments[segId] : undefined;
      // Control points: the clicks are the control polygon of a clamped NURBS whose degree grows to 3 with them.
      const nurbs = controls ? { degree: Math.min(3, ids.length - 1) } : null;
      if (existing && existing.type === "spline") {
        existing.points = ids;
        if (nurbs) existing.nurbs = nurbs;
      } else if (newSegId) {
        if (nurbs) insertNurbs(s, ids, nurbs, false, newSegId);
        else insertSpline(s, ids, false, newSegId);
      }
    });
    if (newSegId) this.splineSegId = newSegId;
  }

  /**
   * 2-tangent circle: two lines, then a point (the circle in that angle, centred on its bisector nearest the point).
   * 3-tangent circle: three lines (the tangent circle whose touching points are nearest the clicks).
   */
  private tangentCircleClick(lines: 2 | 3, uv: Vec2, tol: number): void {
    const cur = this.sketch.sketch;
    if (!cur) return;
    if (this.tangentPicks.length < lines) {
      const sid = nearestSegment(cur, uv[0], uv[1], tol * 1.5);
      if (!sid || cur.segments[sid]?.type !== "line" || this.tangentPicks.some((p) => p.line === sid)) return;
      this.tangentPicks = [...this.tangentPicks, { line: sid, at: uv }];
      if (lines === 2 || this.tangentPicks.length < 3) return;
    }
    const picks = this.tangentPicks;
    this.tangentPicks = [];
    const ends = picks.map((p) => lineEnds(cur, p.line));
    if (ends.some((e) => !e)) return;
    const circle =
      lines === 2
        ? twoTangentCircle(ends[0]!, ends[1]!, uv)
        : threeTangentCircle(ends as never, picks.map((p) => p.at));
    if (!circle) return;
    this.store.getState().updateActiveSketch((s) => void insertTangentCircle(s, circle, picks.map((p) => p.line)));
  }

  private modifyClick(tool: "trim" | "extend" | "split", uv: Vec2, tol: number): void {
    const cur = this.sketch.sketch;
    if (!cur) return;
    const segId = nearestSegment(cur, uv[0], uv[1], tol * 1.5);
    if (!segId) return;
    this.store.getState().updateActiveSketch((s) => {
      if (tool === "trim") trimSegment(s, segId, uv);
      else if (tool === "extend") extendSegment(s, segId, uv);
      else splitSegmentAt(s, segId, uv);
    });
  }

  /** Round corner: click the corner where two lines meet; the radius is the tool's option (its options bar). */
  private async filletClick(uv: Vec2, px: number, py: number, tol: number): Promise<void> {
    const cur = this.sketch.sketch;
    if (!cur) return;
    const pid = this.nearestSketchPointPx(px, py) ?? nearestPoint(cur, uv[0], uv[1], tol * 1.5);
    if (!pid) return;
    const r = this.store.getState().sketchCornerRadius;
    if (!Number.isFinite(r) || r <= 0) return;
    this.store.getState().updateActiveSketch((s) => filletCorner(s, pid, r));
  }

  /** Cut corner: click the corner where two lines meet; the two distances are the tool's options. */
  private async chamferClick(uv: Vec2, px: number, py: number, tol: number): Promise<void> {
    const cur = this.sketch.sketch;
    if (!cur) return;
    const pid = this.nearestSketchPointPx(px, py) ?? nearestPoint(cur, uv[0], uv[1], tol * 1.5);
    if (!pid) return;
    const { sketchCutDistance: d1, sketchCutDistance2: cut2, sketchToolValues } = this.store.getState();
    // The chamfer's kind: one distance on both lines, two distances, or a distance and the cut's angle to the first line.
    const mode = this.toolMode("chamfer") ?? "equal";
    const angle = sketchToolValues["chamfer.angle"] ?? Math.PI / 4;
    const d2 = mode === "equal" ? d1 : mode === "distanceAngle" ? chamferSecondDistance(cur, pid, d1, angle) : cut2;
    if (!Number.isFinite(d1) || d1 <= 0 || d2 == null || !Number.isFinite(d2) || d2 <= 0) return;
    this.store.getState().updateActiveSketch((s) => chamferCorner(s, pid, d1, d2));
  }

  /** A click of a click-by-click tool: the shape is made when its last click lands (and only if it makes one). */
  private gestureClick(gesture: Gesture, uv: Vec2): void {
    this.arcPts.push(uv);
    if (this.arcPts.length < gesture.clicks) return;
    const pts = this.arcPts;
    this.arcPts = [];
    const cur = this.sketch.sketch;
    const values = { rho: this.store.getState().sketchToolValues["conic.rho"] };
    if (!cur || !gesture.make(structuredClone(cur), pts, values)) return;
    this.store.getState().updateActiveSketch((s) => void gesture.make(s, pts, values));
  }

  /** Break (at every crossing) or divide (into the tool's number of pieces) the curve clicked. */
  private curveClick(tool: "break" | "divide", uv: Vec2, tol: number): void {
    const cur = this.sketch.sketch;
    if (!cur) return;
    const segId = nearestSegment(cur, uv[0], uv[1], tol * 1.5);
    if (!segId) return;
    const count = this.store.getState().sketchToolValues["divide.count"] ?? 4;
    this.store.getState().updateActiveSketch((s) => void (tool === "break" ? breakAtCrossings(s, segId) : divideSegment(s, segId, count)));
  }

  /**
   * Blend curve: click a curve near the end it should leave through, then another near the end to arrive at. The end
   * is the curve's end nearer the click.
   */
  private blendClick(uv: Vec2, tol: number): void {
    const cur = this.sketch.sketch;
    if (!cur) return;
    const segId = nearestSegment(cur, uv[0], uv[1], tol * 1.5);
    const seg = segId ? cur.segments[segId] : undefined;
    if (!segId || !seg) return;
    const ends = seg.type === "line" ? [seg.a, seg.b] : seg.type === "arc" ? [seg.start, seg.end] : seg.type === "spline" && !seg.closed ? [seg.points[0]!, seg.points[seg.points.length - 1]!] : [];
    const near = ends
      .map((id) => ({ id, d: Math.hypot((cur.points[id]?.x ?? Infinity) - uv[0], (cur.points[id]?.y ?? Infinity) - uv[1]) }))
      .sort((a, b) => a.d - b.d)[0];
    if (!near || !endTangent(cur, segId, near.id)) return;
    const pick = { segment: segId, point: near.id };
    if (!this.blendFrom || this.blendFrom.segment === segId) {
      this.blendFrom = pick;
      return;
    }
    const from = this.blendFrom;
    this.blendFrom = null;
    this.store.getState().updateActiveSketch((s) => void insertBlendCurve(s, from, pick));
  }

  /** Text: its baseline starts where it is clicked, with the tool's words, typeface, height and angle. */
  private textClick(uv: Vec2): void {
    const st = this.store.getState();
    const text = st.sketchToolStrings["text.text"] ?? "Text";
    const font = (st.sketchToolStrings["text.font"] ?? "liberation-sans") as "liberation-sans" | "noto-serif" | "noto-sans-mono";
    const size = st.sketchToolValues["text.size"] ?? 10;
    const angle = st.sketchToolValues["text.angle"] ?? 0;
    void st.sketchText({ text, font, size, x: uv[0], y: uv[1], angle }).catch((e) => this.store.setState({ sketchNote: e instanceof Error ? e.message : String(e) }));
  }

  /** Slot: two centerline endpoints, then a point setting the radius. */
  private slotClick(uv: Vec2): void {
    this.slotPts.push(uv);
    if (this.slotPts.length < 3) return;
    const [a, b, edge] = this.slotPts;
    this.slotPts = [];
    // Radius = perpendicular distance from the centerline to the third click.
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1;
    const r = Math.abs((-dy / len) * (edge[0] - a[0]) + (dx / len) * (edge[1] - a[1]));
    if (r < 1e-4) return;
    this.store.getState().updateActiveSketch((s) => insertSlotShape(s, a, b, r));
  }

  /** Three-point arc: start, a point on the arc, end. */
  private arc3Click(uv: Vec2): void {
    this.arcPts.push(uv);
    if (this.arcPts.length < 3) return;
    // Clicks: start, end, then a point on the arc (defines the bulge).
    const [a, b, c] = this.arcPts;
    this.arcPts = [];
    const center = circumcenter(a, b, c);
    if (!center) return;
    const r = Math.hypot(a[0] - center[0], a[1] - center[1]);
    const cid = newId("pt");
    const sid = newId("pt");
    const eid = newId("pt");
    this.store.getState().updateActiveSketch((s) => {
      insertPoint(s, center[0], center[1], cid);
      insertPoint(s, a[0], a[1], sid);
      insertPoint(s, b[0], b[1], eid);
      insertArc(s, cid, sid, eid, r);
    });
  }

  /** Regular polygon: center then a vertex (radius + orientation). */
  /** A tool's way to draw, from its `mode` option (`SKETCH_TOOLS`); undefined is the first, its default. */
  private toolMode(tool: string): string | undefined {
    return this.store.getState().sketchToolModes?.[tool as SketchTool];
  }

  /**
   * The tool as the pointer handlers dispatch it: a mode that takes three clicks, or picks a line, is its own gesture
   * (`rect3`, `circle3`, `arcTangent`), so the press-drag of the two-point tools never seeds it.
   */
  private drawTool(): string {
    const tool = this.sketch.tool;
    const mode = this.toolMode(tool);
    if (tool === "rectangle" && mode === "threePoint") return "rect3";
    if (tool === "circle" && mode === "threePoint") return "circle3";
    if (tool === "arc" && mode === "tangent") return "arcTangent";
    if (tool === "circle" && mode === "twoTangent") return "circle2t";
    if (tool === "circle" && mode === "threeTangent") return "circle3t";
    return tool;
  }

  /** 3-point rectangle: one side's two ends, then a point its opposite side passes. */
  private rect3Click(uv: Vec2): void {
    this.arcPts.push(uv);
    if (this.arcPts.length < 3) return;
    const [a, b, c] = this.arcPts as [Vec2, Vec2, Vec2];
    this.arcPts = [];
    this.store.getState().updateActiveSketch((s) => void insertThreePointRectangle(s, a, b, c));
  }

  /** 3-point circle: three points it passes through. */
  private circle3Click(uv: Vec2): void {
    this.arcPts.push(uv);
    if (this.arcPts.length < 3) return;
    const [a, b, c] = this.arcPts as [Vec2, Vec2, Vec2];
    this.arcPts = [];
    this.store.getState().updateActiveSketch((s) => void insertThreePointCircle(s, a, b, c));
  }

  /** Tangent arc: click a line's end, then where the arc ends; it leaves the line along its direction. */
  private tangentArcClick(uv: Vec2, px: number, py: number, tol: number): void {
    const cur = this.sketch.sketch;
    if (!cur) return;
    if (!this.tangentFrom) {
      const pid = this.nearestSketchPointPx(px, py) ?? nearestPoint(cur, uv[0], uv[1], tol * 1.5);
      const line = pid ? [...cur.segmentOrder].reverse().find((id) => {
        const s = cur.segments[id];
        return s?.type === "line" && !s.construction && (s.a === pid || s.b === pid);
      }) : undefined;
      if (pid && line) this.tangentFrom = { line, point: pid };
      return;
    }
    const from = this.tangentFrom;
    let made: { end: string } | null = null;
    this.store.getState().updateActiveSketch((s) => {
      made = insertTangentArc(s, from.line, from.point, uv);
    });
    this.tangentFrom = null;
    void made;
  }

  private polygonClick(uv: Vec2, typedSides?: number): void {
    if (!this.pendingStart) {
      this.pendingStart = uv;
      return;
    }
    const c = this.pendingStart;
    this.pendingStart = null;
    const sides = Math.max(3, Math.round(typedSides ?? this.sketch.polygonSides ?? 6));
    if (Math.hypot(uv[0] - c[0], uv[1] - c[1]) < 1e-4) return;
    // A regular polygon held regular: its vertices on a construction circle, its sides equal (model/sketch/shapes.ts).
    const mode = this.toolMode("polygon") as PolygonMode | undefined;
    this.store.getState().updateActiveSketch((s) => void insertPolygonShape(s, c, uv, sides, mode ?? "inscribed"));
  }

  private snapId(uv: Vec2, tol: number): string | null {
    const cur = this.sketch.sketch;
    if (!cur) return null;
    // Prefer pixel snap via projection (more intuitive), fall back to world tol.
    return nearestPoint(cur, uv[0], uv[1], tol);
  }

  private lineClick(uv: Vec2, tol: number): void {
    const prev = this.chain[this.chain.length - 1] ?? null;
    const snap = this.snapId(uv, tol);
    const newPid = snap ? null : newId("pt");
    const targetId = snap ?? (newPid as string);
    const lineId = prev && prev !== targetId ? newId("seg") : null;
    const auto = this.sketch.autoConstrain;
    this.store.getState().updateActiveSketch((s) => {
      if (!snap && newPid) insertPoint(s, uv[0], uv[1], newPid);
      if (lineId && prev) {
        insertLine(s, prev, targetId, lineId);
        if (auto) inferLineConstraints(s, lineId);
      }
    });
    // Close the loop if we snapped back to the chain's first point.
    if (snap && this.chain.length > 0 && snap === this.chain[0]) {
      this.chain = [];
      return;
    }
    this.chain.push(targetId);
  }

  private rectClick(uv: Vec2): void {
    if (!this.pendingStart) {
      this.pendingStart = uv;
      return;
    }
    if (this.toolMode("rectangle") === "center") {
      const c = this.pendingStart;
      this.pendingStart = null;
      this.store.getState().updateActiveSketch((s) => void insertCenterRectangle(s, c, uv));
      return;
    }
    const [x0, y0] = this.pendingStart;
    const [x1, y1] = uv;
    this.pendingStart = null;
    const ids = [newId("pt"), newId("pt"), newId("pt"), newId("pt")];
    const auto = this.sketch.autoConstrain;
    this.store.getState().updateActiveSketch((s) => {
      insertPoint(s, x0, y0, ids[0]);
      insertPoint(s, x1, y0, ids[1]);
      insertPoint(s, x1, y1, ids[2]);
      insertPoint(s, x0, y1, ids[3]);
      const segs = [
        insertLine(s, ids[0], ids[1]),
        insertLine(s, ids[1], ids[2]),
        insertLine(s, ids[2], ids[3]),
        insertLine(s, ids[3], ids[0]),
      ];
      if (auto) for (const sid of segs) inferLineConstraints(s, sid);
    });
  }

  private circleClick(uv: Vec2): void {
    if (!this.pendingStart) {
      this.pendingStart = uv;
      return;
    }
    if (this.toolMode("circle") === "twoPoint") {
      const a = this.pendingStart;
      this.pendingStart = null;
      this.store.getState().updateActiveSketch((s) => void insertTwoPointCircle(s, a, uv));
      return;
    }
    const c = this.pendingStart;
    const r = Math.hypot(uv[0] - c[0], uv[1] - c[1]);
    this.pendingStart = null;
    if (r < 1e-4) return;
    const cid = newId("pt");
    this.store.getState().updateActiveSketch((s) => {
      insertPoint(s, c[0], c[1], cid);
      insertCircle(s, cid, r);
    });
  }

  /**
   * Ellipse: centre, then a point on the MAJOR axis (setting both the semi-major length and the
   * rotation), then a point whose PERPENDICULAR distance to that axis sets the semi-minor length.
   *
   * Three clicks rather than a drag-box because an ellipse has a rotation, and a box-drag ellipse can
   * only ever be axis-aligned — which is the one ellipse you can already get from a circle and a
   * scale. The clicks reuse `arcPts`, which is already cleared on every tool and sketch change.
   */
  private ellipseClick(uv: Vec2): void {
    this.arcPts.push(uv);
    if (this.arcPts.length < 3) return;
    const [c, major, edge] = this.arcPts;
    this.arcPts = [];
    const dx = major[0] - c[0];
    const dy = major[1] - c[1];
    const a = Math.hypot(dx, dy);
    if (a < 1e-4) return;
    // Perpendicular distance from the major axis to the third click.
    const b = Math.abs((-dy / a) * (edge[0] - c[0]) + (dx / a) * (edge[1] - c[1]));
    if (b < 1e-4) return;
    const rotation = Math.atan2(dy, dx);
    const cid = newId("pt");
    this.store.getState().updateActiveSketch((s) => {
      insertPoint(s, c[0], c[1], cid);
      insertEllipse(s, cid, a, b, rotation);
    });
  }

  private arcClick(uv: Vec2): void {
    this.arcPts.push(uv);
    if (this.arcPts.length < 3) return;
    const [c, st, en] = this.arcPts;
    this.arcPts = [];
    const r = Math.hypot(st[0] - c[0], st[1] - c[1]);
    if (r < 1e-4) return;
    const cid = newId("pt");
    const sid = newId("pt");
    const eid = newId("pt");
    this.store.getState().updateActiveSketch((s) => {
      insertPoint(s, c[0], c[1], cid);
      insertPoint(s, st[0], st[1], sid);
      insertPoint(s, en[0], en[1], eid);
      insertArc(s, cid, sid, eid, r);
    });
  }

  finishChain(): void {
    this.chain = [];
    this.splineChain = [];
    this.splineSegId = null;
    this.pendingStart = null;
    this.drawGestureStart = false;
    this.arcPts = [];
    this.slotPts = [];
    this.dimPicks = [];
    this.tangentPicks = [];
    this.tangentFrom = null;
    this.closeTyped();
    this.refreshSketchInteract();
  }

  /** A thick, screen-space-width sketch line (LineSegments2 fat line). Widths are in pixels, so the
   *  overlay reads clearly and is easy to aim at regardless of zoom. Materials are tracked so a canvas
   *  resize can refresh their pixel resolution. */
  private fatLine(
    positions: number[],
    color: number,
    opacity: number,
    linewidth: number,
    /** Which material list keeps this line alive for resize. Defaults to the durable sketch layer. */
    track: LineMaterial[] = this.sketchLineMats,
  ): THREE.Object3D {
    const geo = new LineSegmentsGeometry();
    geo.setPositions(positions);
    this.renderer.getSize(this.lineRes);
    const mat = new LineMaterial({
      color,
      linewidth,
      transparent: opacity < 1,
      opacity,
      worldUnits: false,
      depthTest: false,
    });
    mat.resolution.copy(this.lineRes);
    track.push(mat);
    const line = new LineSegments2(geo, mat);
    line.computeLineDistances();
    return line;
  }

  /**
   * A GHOST STROKE — the shape that is not committed yet.
   *
   * Fat, like everything else on this overlay. It was a 1px `LineDashedMaterial`, which is a hairline
   * on any HiDPI display and disappeared against the model at exactly the moment the ghost exists for:
   * mid-drag, while you are deciding how big the thing is. Reported as not being able to see the
   * rectangle while dragging it out.
   *
   * Dash lengths are derived from the on-screen pixel size rather than fixed in millimetres. Fixed
   * world-unit dashes (the old 2mm/1.5mm) turn into a solid line when you zoom out to a whole part —
   * the dashes fall below a pixel — and into one dash per screen when you zoom into a fillet. Deriving
   * them keeps "dashed" meaning "not committed yet" at every zoom, which is the stroke's only job
   * besides being visible.
   */
  private ghostLine(positions: number[], color = 0x8ecbff, linewidth = 3.2): THREE.Object3D {
    const geo = new LineSegmentsGeometry();
    geo.setPositions(positions);
    this.renderer.getSize(this.lineRes);
    const px = this.previewPixelScale();
    const mat = new LineMaterial({
      color,
      linewidth,
      transparent: true,
      opacity: 0.95,
      worldUnits: false,
      depthTest: false,
      dashed: true,
      dashSize: px * 7,
      gapSize: px * 5,
    });
    mat.resolution.copy(this.lineRes);
    this.previewLineMats.push(mat);
    const line = new LineSegments2(geo, mat);
    // Dashes are cut from these distances — a dashed fat line without them renders solid.
    line.computeLineDistances();
    return line;
  }

  /** World units per screen pixel on the sketch plane, for sizing the preview's screen-space details. */
  private previewPixelScale(): number {
    const frame = this.sketch.frame;
    const origin = frame
      ? new THREE.Vector3(frame.origin[0], frame.origin[1], frame.origin[2])
      : this.target;
    return this.worldPerPixel(origin);
  }

  /** Rebuild the active sketch overlay: geometry, points, selection, preview. */
  /** Per sketch object: what the solver says of each entity (free degrees, conflict), for the solver colours. */
  private solverStates = new WeakMap<object, { free: Map<string, number>; conflict: Set<string> }>();

  private sketchSolverState(sketch: NonNullable<SketchContext["sketch"]>): { free: Map<string, number>; conflict: Set<string> } {
    const known = this.solverStates.get(sketch);
    if (known) return known;
    const conflict = new Set<string>();
    const solved = this.store.getState().rebuildResult?.sketches.get(this.sketch.featureId ?? "")?.solve;
    for (const cid of solved?.conflicting ?? []) for (const e of sketch.constraints[cid]?.entities ?? []) conflict.add(e);
    let free = new Map<string, number>();
    const gcs = loadedPlaneGcs();
    // A sketch with no freedom left is defined everywhere: no solve per entity is needed to say so.
    if (sketch.dof === 0 && sketch.solveStatus === "ok") for (const id of [...sketch.pointOrder, ...sketch.segmentOrder]) free.set(id, 0);
    else if (gcs && !conflict.size) {
      try {
        free = sketchFreedom(sketch, gcs).free;
      } catch {
        free = new Map();
      }
    }
    const state = { free, conflict };
    this.solverStates.set(sketch, state);
    return state;
  }

  private refreshSketchInteract(): void {
    this.clearGroup(this.interactGroup);
    // The old fat-line materials were owned by the interactGroup children just disposed; drop the refs.
    this.sketchLineMats = [];
    const { sketch, frame, active, selection } = this.sketch;
    if (!active || !sketch || !frame) {
      // Still repaint the ephemeral layer — it clears itself when there is no sketch, and returning
      // early without it left the last crosshair and ghost painted over a viewport with no sketch in it.
      this.refreshSketchPreview();
      return;
    }
    const w = (uv: Vec2) => {
      const p = pointFromPlane(frame, uv);
      return new THREE.Vector3(p[0], p[1], p[2]);
    };

    // Plane visual.
    const planeGeo = new THREE.BufferGeometry();
    const c0 = w([-SKETCH_PLANE_HALF, -SKETCH_PLANE_HALF]);
    const c1 = w([SKETCH_PLANE_HALF, -SKETCH_PLANE_HALF]);
    const c2 = w([SKETCH_PLANE_HALF, SKETCH_PLANE_HALF]);
    const c3 = w([-SKETCH_PLANE_HALF, SKETCH_PLANE_HALF]);
    planeGeo.setFromPoints([c0, c1, c2, c0, c2, c3]);
    // Coplanar with the face a sketch is on: the polygon offset keeps the depth test from alternating (z-fighting).
    const planeMesh = new THREE.Mesh(planeGeo, sketchPlaneMaterial());
    this.interactGroup.add(planeMesh);

    const style = sketchStyle();
    // A closed profile, filled under its curves: what an extrude of this sketch would take.
    if (style.fillOpacity > 0) {
      const regions = this.store.getState().rebuildResult?.sketches.get(this.sketch.featureId ?? "")?.regions ?? [];
      const polygon = (loop: Parameters<typeof edgePolyline2D>[0][]) => loop.flatMap((edge) => edgePolyline2D(edge).slice(0, -1)).map((p) => new THREE.Vector2(p[0], p[1]));
      const ring = (pts: readonly (readonly number[])[]) => pts.map((p) => new THREE.Vector2(p[0], p[1]));
      for (const region of regions) {
        const shape = new THREE.Shape(region.outline ? ring(region.outline) : polygon(region.outer));
        shape.holes = region.holes.map((loop, i) => new THREE.Path(region.holeOutlines?.[i] ? ring(region.holeOutlines[i]!) : polygon(loop)));
        const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: style.fill, transparent: true, opacity: style.fillOpacity, depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
        mesh.applyMatrix4(new THREE.Matrix4().makeBasis(new THREE.Vector3(...frame.u), new THREE.Vector3(...frame.v), new THREE.Vector3(...frame.n)));
        mesh.position.set(...(frame.origin as [number, number, number]));
        mesh.renderOrder = 1;
        this.interactGroup.add(mesh);
      }
    }

    // What the solver says of each curve and point, when the style draws by it.
    const state = style.solverColours ? this.sketchSolverState(sketch) : null;
    // A refused constraint's conflict: the entities it named and those of the constraints it fights.
    const marked = new Set<string>(this.sketch.conflict?.entities ?? []);
    for (const cid of this.sketch.conflict?.constraints ?? []) for (const e of sketch.constraints[cid]?.entities ?? []) marked.add(e);
    const markedConstraints = new Set(this.sketch.conflict?.constraints ?? []);
    const tone = (id: string): number | null => {
      if (marked.has(id)) return style.conflict;
      if (!state) return null;
      if (state.conflict.has(id)) return style.conflict;
      const free = state.free.get(id);
      return free === 0 ? style.fullyConstrained : free === undefined ? null : style.underConstrained;
    };
    const toned = new Map<number, number[]>();

    // Solved geometry (selected highlighted).
    const selSet = new Set(selection);
    const baseLines: number[] = [];
    const selLines: number[] = [];
    const constructionLines: number[] = [];
    // Geometry the MODEL drew — a live projection's output. Distinct from both authored geometry and
    // construction geometry, because it is neither: you can constrain to it and it counts towards a
    // profile, but editing it is meaningless since the next rebuild regenerates it.
    const derivedLines: number[] = [];
    // While a point is being dragged, feed its live (u,v) so connected segments track the cursor in real
    // time (the store isn't updated until pointer-up).
    const dragOverride =
      this.drag && this.drag.moved ? { id: this.drag.id, uv: this.drag.uv } : null;
    for (const id of sketch.segmentOrder) {
      const seg = sketch.segments[id];
      if (!seg) continue;
      const c = !selSet.has(id) && !seg.construction && seg.from == null ? tone(id) : null;
      const target =
        c != null
          ? toned.get(c) ?? (toned.set(c, []), toned.get(c)!)
          : selSet.has(id)
            ? selLines
            : seg.construction
              ? constructionLines
              : seg.from != null
                ? derivedLines
                : baseLines;
      segmentToPositions(sketch, frame, id, target, dragOverride);
    }
    // Thick, high-contrast strokes (were 1px LineBasicMaterial — too thin/faint to see or click).
    if (constructionLines.length)
      this.interactGroup.add(this.fatLine(constructionLines, style.construction, style.constructionOpacity, style.constructionWidth));
    if (derivedLines.length) this.interactGroup.add(this.fatLine(derivedLines, style.derived, 1, 2.4));
    if (baseLines.length) this.interactGroup.add(this.fatLine(baseLines, style.profile, 1, style.lineWidth));
    for (const [color, lines] of toned) this.interactGroup.add(this.fatLine(lines, color, 1, style.lineWidth));
    if (selLines.length) this.interactGroup.add(this.fatLine(selLines, style.selected, 1, style.lineWidth + 0.8));

    // Points. A PINNED point gets its own marker: it is not a degree of freedom, it is where the
    // model put it, and dragging it does nothing (see `sketchDown`). Reading that off the drawing is
    // the difference between "the solver moved my rectangle" and "the block moved my rectangle".
    const pts: number[] = [];
    const selPts: number[] = [];
    const pinPts: number[] = [];
    for (const id of sketch.pointOrder) {
      const p = sketch.points[id];
      if (!p) continue;
      const wp = this.drag && this.drag.id === id ? w(this.drag.uv) : w([p.x, p.y]);
      const bucket = p.pin || p.fixed ? pinPts : selSet.has(id) ? selPts : pts;
      bucket.push(wp.x, wp.y, wp.z);
      // A pinned point that is ALSO selected still needs its selection readable, so it lands in both.
      if (p.pin && selSet.has(id)) selPts.push(wp.x, wp.y, wp.z);
    }
    if (pts.length && style.showPoints) this.interactGroup.add(points(pts, style.point, 6));
    if (selPts.length) this.interactGroup.add(points(selPts, style.pointSelected, 8));
    if (pinPts.length) this.interactGroup.add(points(pinPts, style.solverColours ? style.fixed : style.pinned, 10));

    // The cursor, the snap hit and the tool ghost live in `previewGroup` and repaint at pointer rate —
    // see the field. Repainted here too so a rebuild (or entering the sketch) does not leave the last
    // hover behind on a group that was not cleared.
    this.refreshSketchPreview();

    // Dimensional constraint value labels floating on the sketch plane.
    for (const cid of sketch.constraintOrder) {
      const con = sketch.constraints[cid];
      if (!con) continue;
      if (con.value == null) {
        // A geometric constraint's mark beside what it holds (H, V, //, = …), when the style shows them.
        const glyph = style.showGlyphs || markedConstraints.has(cid) ? sketchConstraintGlyph(sketch, con) : null;
        if (glyph) {
          const sprite = makeLabelSprite(glyph.text, w([glyph.at.x, glyph.at.y]), this.spherical.radius * style.labelScale * 0.7, markedConstraints.has(cid) ? "conflict" : "glyph");
          sprite.userData.glyphOf = cid;
          this.interactGroup.add(sprite);
        }
        continue;
      }
      if (!style.showDimensions) continue;
      // Where and what — graphics' `sketchDimensionLabel`, the same placement a 2D scene of this sketch
      // writes its dimensions at.
      const loc = sketchDimensionLabel(sketch, con);
      if (!loc) continue;
      const sprite = makeLabelSprite(loc.text, w([loc.at.x, loc.at.y]), this.spherical.radius * style.labelScale, markedConstraints.has(cid) ? "conflict" : con.reference ? "driven" : "driving");
      // Tag the sprite so a double-click can resolve which dimension to edit inline.
      sprite.userData.constraintId = cid;
      sprite.userData.dimValue = con.value;
      this.interactGroup.add(sprite);
    }
    this.openPendingDimensionEdit();
  }


  /**
   * THE LIVE LAYER — everything that answers "where is my cursor and what am I about to make".
   *
   * Repainted on every pointer move, so it holds only what is cheap to rebuild: line segments and a
   * couple of point sprites. Nothing here allocates a canvas or a texture (the numeric readout is a DOM
   * chip, not a sprite, for exactly that reason — see {@link syncSketchHud}).
   */
  private refreshSketchPreview(): void {
    this.clearGroup(this.previewGroup);
    // Owned by the children just disposed — see the field.
    this.previewLineMats = [];
    // ONE place decides whether the readout is on screen, and it is this one: the chip says what the
    // preview shows, so anything that repaints the preview (a tool change, a committed shape, leaving
    // the sketch) gets a chip that agrees with it, without every caller remembering to.
    this.syncSketchHud();
    const { sketch, frame, active } = this.sketch;
    if (!active || !sketch || !frame) return;
    const w = (uv: Vec2) => {
      const p = pointFromPlane(frame, uv);
      return new THREE.Vector3(p[0], p[1], p[2]);
    };

    // The dimension tool's picks so far, held lit until the dimension is placed.
    for (const pick of this.dimPicks) {
      if (pick.kind === "segment") {
        const positions: number[] = [];
        segmentToPositions(sketch, frame, pick.id, positions, null);
        if (positions.length) this.previewGroup.add(this.fatLine(positions, 0xffab40, 0.9, 4.5, this.previewLineMats));
      } else {
        const p = sketch.points[pick.id];
        if (p) {
          const wp = w([p.x, p.y]);
          this.previewGroup.add(points([wp.x, wp.y, wp.z], 0xffab40, 12));
        }
      }
    }

    // The tangent circle's lines picked so far, and the circle the next click would make.
    for (const pick of this.tangentPicks) {
      const positions: number[] = [];
      segmentToPositions(sketch, frame, pick.line, positions, null);
      if (positions.length) this.previewGroup.add(this.fatLine(positions, 0xffab40, 0.9, 4.5, this.previewLineMats));
    }
    if (this.tangentPicks.length === 2 && this.drawTool() === "circle2t" && this.hoverUV) {
      const [a, b] = this.tangentPicks.map((p) => lineEnds(sketch, p.line));
      const c = a && b ? twoTangentCircle(a, b, this.hoverUV) : null;
      if (c) this.previewGroup.add(this.ghostLine(circlePreview((uv) => w(uv), c.centre, c.radius)));
    }

    // The blend's first curve, held lit until the second is picked.
    if (this.blendFrom) {
      const positions: number[] = [];
      segmentToPositions(sketch, frame, this.blendFrom.segment, positions, null);
      if (positions.length) this.previewGroup.add(this.fatLine(positions, 0xffab40, 0.9, 4.5, this.previewLineMats));
      const p = sketch.points[this.blendFrom.point];
      if (p) {
        const wp = w([p.x, p.y]);
        this.previewGroup.add(points([wp.x, wp.y, wp.z], 0xffab40, 12));
      }
    }

    // The entity the next click would act on, drawn under everything else so the cursor stays readable.
    if (this.hoverEntity) {
      if (this.hoverEntity.kind === "segment") {
        const positions: number[] = [];
        segmentToPositions(sketch, frame, this.hoverEntity.id, positions, null);
        if (positions.length)
          this.previewGroup.add(this.fatLine(positions, 0xffab40, 0.55, 6.5, this.previewLineMats));
      } else {
        const p = sketch.points[this.hoverEntity.id];
        if (p) {
          const wp = w([p.x, p.y]);
          this.previewGroup.add(points([wp.x, wp.y, wp.z], 0xffab40, 13));
        }
      }
    }

    // THE PROJECTED CURSOR. A crosshair rather than a dot, and screen-constant rather than world-sized:
    // it has to read at any zoom, and on a plane seen near edge-on a world-sized marker collapses to
    // nothing exactly when knowing where you are matters most.
    if (this.hoverUV) {
      const centre = w(this.hoverUV);
      const arm = this.worldPerPixel(centre) * 9;
      const u = new THREE.Vector3(frame.u[0], frame.u[1], frame.u[2]).multiplyScalar(arm);
      const v = new THREE.Vector3(frame.v[0], frame.v[1], frame.v[2]).multiplyScalar(arm);
      const a = centre.clone().sub(u);
      const b = centre.clone().add(u);
      const c = centre.clone().sub(v);
      const d = centre.clone().add(v);
      this.previewGroup.add(
        this.fatLine(
          [a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, d.x, d.y, d.z],
          0xdfe7f2,
          0.85,
          2.2,
          this.previewLineMats,
        ),
      );
    }

    // The snap hit, ON TOP of the crosshair and in the colour that says WHICH snap — the colour is the
    // whole message, which is why nothing here spells the kind out in words.
    if (this.snapIndicator) {
      const sp = w(this.snapIndicator.uv);
      this.previewGroup.add(
        points(
          [sp.x, sp.y, sp.z],
          SNAP_COLORS[this.snapIndicator.type] ?? 0xffcc44,
          SNAP_SIZES[this.snapIndicator.type] ?? SNAP_SIZE_DEFAULT,
        ),
      );
    }

    this.addPreview(w);
  }

  /**
   * World units per screen pixel at `world` — for markers that must keep a constant on-screen size.
   *
   * Handles BOTH cameras. `worldTol` (the pick tolerance) derives its answer from the perspective
   * camera's fov unconditionally, which is wrong in ortho mode; it is left alone here because changing
   * it would move every pick radius in the editor, and that is a separate change with its own evidence.
   */
  private worldPerPixel(world: THREE.Vector3): number {
    const h = this.host.clientHeight || 1;
    if (this.activeCamera === this.orthoCamera) {
      return (this.orthoCamera.top - this.orthoCamera.bottom) / h;
    }
    const dist = this.camera.position.distanceTo(world);
    return (2 * Math.tan((this.camera.fov * Math.PI) / 360) * dist) / h;
  }

  private addPreview(w: (uv: Vec2) => THREE.Vector3): void {
    const hover = this.typedHover() ?? this.hoverUV;
    if (!hover) return;
    const tool = this.drawTool();
    const mode = this.toolMode(this.sketch.tool);
    const sketch = this.sketch.sketch;
    // The ghost itself, and — thinner and cooler — the construction lines that only EXPLAIN it (an
    // arc's two radii, a slot's centreline). Keeping those at the ghost's weight made a three-click
    // tool read as four equally important strokes; they are scaffolding, not the shape.
    const dashed = (positions: number[], color?: number) =>
      color === undefined ? this.ghostLine(positions) : this.ghostLine(positions, color, 2);
    const gesture = sketchGesture(this.sketch.tool, mode);
    if (gesture) {
      if (!this.arcPts.length) return;
      const values = { rho: this.store.getState().sketchToolValues["conic.rho"] };
      for (const line of gesture.preview(this.arcPts, hover, values)) {
        const pos: number[] = [];
        for (let i = 1; i < line.length; i++) {
          const a = w(line[i - 1]!);
          const b = w(line[i]!);
          pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
        }
        if (pos.length) this.previewGroup.add(dashed(pos));
      }
      return;
    }
    if (
      (tool === "line" || tool === "spline") &&
      (tool === "line" ? this.chain : this.splineChain).length > 0 &&
      sketch
    ) {
      const chain = tool === "line" ? this.chain : this.splineChain;
      const last = sketch.points[chain[chain.length - 1]];
      if (last) {
        const a = w([last.x, last.y]);
        const b = w(hover);
        this.previewGroup.add(dashed([a.x, a.y, a.z, b.x, b.y, b.z]));
      }
    } else if (tool === "rect3" && this.arcPts.length >= 1) {
      const [a, b] = this.arcPts;
      const pos: number[] = [];
      if (!b) {
        const p = w(a!);
        const q = w(hover);
        pos.push(p.x, p.y, p.z, q.x, q.y, q.z);
      } else {
        const len = Math.hypot(b[0] - a![0], b[1] - a![1]) || 1;
        const n: Vec2 = [-(b[1] - a![1]) / len, (b[0] - a![0]) / len];
        const h = (hover[0] - a![0]) * n[0] + (hover[1] - a![1]) * n[1];
        const cs = [a!, b, [b[0] + n[0] * h, b[1] + n[1] * h] as Vec2, [a![0] + n[0] * h, a![1] + n[1] * h] as Vec2].map(w);
        for (let i = 0; i < 4; i++) pos.push(cs[i]!.x, cs[i]!.y, cs[i]!.z, cs[(i + 1) % 4]!.x, cs[(i + 1) % 4]!.y, cs[(i + 1) % 4]!.z);
      }
      this.previewGroup.add(dashed(pos));
    } else if (tool === "circle3" && this.arcPts.length >= 2) {
      const o = circumcentre(this.arcPts[0]!, this.arcPts[1]!, hover);
      if (o) this.previewGroup.add(dashed(circlePreview((uv) => w(uv), o, Math.hypot(hover[0] - o[0], hover[1] - o[1]))));
    } else if (tool === "arcTangent" && this.tangentFrom && sketch) {
      const g = tangentArcGeometry(sketch, this.tangentFrom.line, this.tangentFrom.point, hover);
      const p = sketch.points[this.tangentFrom.point];
      if (g && p) {
        const a0 = Math.atan2(p.y - g.centre[1], p.x - g.centre[0]);
        let a1 = Math.atan2(hover[1] - g.centre[1], hover[0] - g.centre[0]);
        if (g.ccw) while (a1 <= a0) a1 += Math.PI * 2;
        else while (a1 >= a0) a1 -= Math.PI * 2;
        const pos: number[] = [];
        let prev = w(p ? [p.x, p.y] : hover);
        for (let i = 1; i <= 32; i++) {
          const t = a0 + ((a1 - a0) * i) / 32;
          const q = w([g.centre[0] + Math.cos(t) * g.radius, g.centre[1] + Math.sin(t) * g.radius]);
          pos.push(prev.x, prev.y, prev.z, q.x, q.y, q.z);
          prev = q;
        }
        this.previewGroup.add(dashed(pos));
      }
    } else if (tool === "rectangle" && this.pendingStart) {
      const [x0, y0] = mode === "center" ? ([2 * this.pendingStart[0] - hover[0], 2 * this.pendingStart[1] - hover[1]] as Vec2) : this.pendingStart;
      const [x1, y1] = hover;
      const corners = [w([x0, y0]), w([x1, y0]), w([x1, y1]), w([x0, y1])];
      const pos: number[] = [];
      for (let i = 0; i < 4; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % 4];
        pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
      }
      this.previewGroup.add(dashed(pos));
    } else if (tool === "circle" && this.pendingStart) {
      const two = mode === "twoPoint";
      const c: Vec2 = two ? [(this.pendingStart[0] + hover[0]) / 2, (this.pendingStart[1] + hover[1]) / 2] : this.pendingStart;
      const r = Math.hypot(hover[0] - c[0], hover[1] - c[1]);
      this.previewGroup.add(dashed(circlePreview((uv) => w(uv), c, r)));
    } else if (tool === "arc" && this.arcPts.length >= 1) {
      const c = this.arcPts[0];
      if (this.arcPts.length >= 2) {
        // Centre and start are placed, so the hover is the END and the answer is the SWEEP, not the
        // circle it lies on. The full circle said "a circle of this radius" while the click was about
        // to commit an arc of some particular extent — the one thing the preview existed to show was
        // the one thing it left out.
        const startUv = this.arcPts[1];
        const r = Math.hypot(startUv[0] - c[0], startUv[1] - c[1]);
        const a0 = Math.atan2(startUv[1] - c[1], startUv[0] - c[0]);
        const a1 = Math.atan2(hover[1] - c[1], hover[0] - c[0]);
        this.previewGroup.add(dashed(arcPreview((uv) => w(uv), c, r, a0, a1)));
        // The two radii, fainter: an arc with no legs is hard to place against existing geometry.
        const cw = w(c);
        const sw = w(startUv);
        const ew = w([c[0] + Math.cos(a1) * r, c[1] + Math.sin(a1) * r]);
        this.previewGroup.add(
          dashed(
            [cw.x, cw.y, cw.z, sw.x, sw.y, sw.z, cw.x, cw.y, cw.z, ew.x, ew.y, ew.z],
            0x5f7590,
          ),
        );
      } else {
        const r = Math.hypot(hover[0] - c[0], hover[1] - c[1]);
        this.previewGroup.add(dashed(circlePreview((uv) => w(uv), c, r)));
      }
    } else if (tool === "ellipse" && this.arcPts.length >= 1) {
      const c = this.arcPts[0];
      const major = this.arcPts.length >= 2 ? this.arcPts[1] : hover;
      const dx = major[0] - c[0];
      const dy = major[1] - c[1];
      const a = Math.hypot(dx, dy) || 1e-6;
      const rotation = Math.atan2(dy, dx);
      // Stage two has no minor radius yet, so the ghost shows the major axis as a line. Drawing a
      // circle there would claim a shape the next click is about to contradict.
      if (this.arcPts.length >= 2) {
        const b = Math.abs((-dy / a) * (hover[0] - c[0]) + (dx / a) * (hover[1] - c[1]));
        this.previewGroup.add(
          dashed(ellipsePreview((uv) => w(uv), c, a, Math.max(b, 1e-6), rotation)),
        );
      }
      const cw = w(c);
      const mw = w([c[0] + Math.cos(rotation) * a, c[1] + Math.sin(rotation) * a]);
      this.previewGroup.add(dashed([cw.x, cw.y, cw.z, mw.x, mw.y, mw.z], 0x5f7590));
    } else if (tool === "arc3" && this.arcPts.length >= 2) {
      // After start + end, hover defines the bulge: preview the full circle.
      const cc = circumcenter(this.arcPts[0], this.arcPts[1], hover);
      if (cc) {
        const r = Math.hypot(this.arcPts[0][0] - cc[0], this.arcPts[0][1] - cc[1]);
        this.previewGroup.add(dashed(circlePreview((uv) => w(uv), cc, r)));
      }
    } else if (tool === "polygon" && this.pendingStart) {
      const c = this.pendingStart;
      const sides = Math.max(3, this.sketch.polygonSides ?? 6);
      const r = Math.hypot(hover[0] - c[0], hover[1] - c[1]);
      const a0 = Math.atan2(hover[1] - c[1], hover[0] - c[0]);
      const pos: number[] = [];
      for (let i = 0; i < sides; i++) {
        const a = w([
          c[0] + Math.cos(a0 + (i / sides) * Math.PI * 2) * r,
          c[1] + Math.sin(a0 + (i / sides) * Math.PI * 2) * r,
        ]);
        const b = w([
          c[0] + Math.cos(a0 + ((i + 1) / sides) * Math.PI * 2) * r,
          c[1] + Math.sin(a0 + ((i + 1) / sides) * Math.PI * 2) * r,
        ]);
        pos.push(a.x, a.y, a.z, b.x, b.y, b.z);
      }
      this.previewGroup.add(dashed(pos));
    } else if (tool === "slot" && this.slotPts.length >= 1) {
      // Three clicks: centreline start, centreline end, then a point whose PERPENDICULAR distance sets
      // the radius. Only the third stage has an outline to show, and it was the stage with nothing on
      // screen to aim at — you clicked a distance into empty space and found out afterwards.
      const a = this.slotPts[0];
      const b = this.slotPts.length >= 2 ? this.slotPts[1] : hover;
      const aw = w(a);
      const bw = w(b);
      this.previewGroup.add(dashed([aw.x, aw.y, aw.z, bw.x, bw.y, bw.z], 0x5f7590));
      if (this.slotPts.length >= 2) {
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy) || 1;
        const r = Math.abs((-dy / len) * (hover[0] - a[0]) + (dx / len) * (hover[1] - a[1]));
        if (r > 1e-4) this.previewGroup.add(dashed(slotPreview((uv) => w(uv), a, b, r)));
      }
    }
  }

  private pickPlanarFace(clientX: number, clientY: number): void {
    const handlers = this.planarFaceHandlers?.();
    if (!handlers?.onPlanarFaceSelect) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(
      new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      ),
      this.activeCamera,
    );
    const hit = this.raycaster.intersectObjects(
      this.bodies.filter(b => b.mesh.visible).map(b => b.mesh), false,
    )[0];
    if (!hit) {
      handlers.onPlanarFaceSelect(null);
      return;
    }
    const body = this.bodies.find(b => b.mesh === hit.object);
    if (!body || hit.faceIndex == null || !this.result?.occ) return;
    try {
      const triangle = hit.faceIndex * 3;
      const index = body.faceGroups.findIndex(g => triangle >= g.start && triangle < g.start + g.count);
      const face = this.result.occ.getFaces(body.shape)[index];
      if (face == null) throw new Error("The selected face has no boundary topology.");
      const featureId = body.featureIds.at(-1);
      const { chart, trimLoops, curvedTrim } = planarFaceChart(
        this.result.occ, face, `${body.bodyId}:face:${index}`, featureId,
      );
      handlers.onPlanarFaceSelect({
        bodyId: body.bodyId, featureId, point: hit.point.toArray(), chart, trimLoops, curvedTrim,
      });
    } catch (error) {
      handlers.onPlanarFaceRefusal?.(error instanceof Error ? error.message : String(error));
    }
  }

  // ---- picking (model mode: faces/edges) ----
  /** Select what is under a client point, as a click there does (a context menu selects before it opens). */
  selectAt(clientX: number, clientY: number, additive = false): void {
    this.pick(clientX, clientY, additive);
  }

  /**
   * EVERYTHING UNDER A CLIENT POINT, nearest first ("Select other"): each edge and face the ray meets on every body, not
   * only the first, each body once, and the sketch regions it crosses. `select` makes it the selection, as a click on it
   * would. The selection filter leaves out what it leaves out of a click.
   */
  hitsAt(clientX: number, clientY: number): ViewportHit[] {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return [];
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    this.raycaster.params.Line = { threshold: this.spherical.radius * 0.006 };
    const st = this.store.getState();
    const only = st.selectionFilter;
    const meta = st.doc.bodyMeta ?? {};
    const bodyName = (id: string) => meta[id]?.name ?? st.doc.features[id]?.name ?? id;
    const out: (ViewportHit & { distance: number })[] = [];
    const seen = new Set<string>();
    const push = (key: string, hit: ViewportHit & { distance: number }) => {
      if (seen.has(key)) return;
      seen.add(key);
      out.push(hit);
    };
    if (only.edges)
      for (const hit of this.raycaster.intersectObjects(this.bodies.map((b) => b.edges), false)) {
        const body = this.bodies.find((b) => b.edges === hit.object);
        const edgeIndex = body && hit.index != null ? body.segToEdge[Math.floor(hit.index / 2)] : undefined;
        if (!body || edgeIndex == null) continue;
        push(`edge:${body.bodyId}:${edgeIndex}`, {
          kind: "edge", label: `Edge ${edgeIndex + 1} of ${bodyName(body.bodyId)}`, distance: hit.distance,
          select: () => {
            const s = this.store.getState();
            s.selectBody(body.bodyId);
            s.selectEdge({ bodyId: body.bodyId, edgeIndex }, false);
          },
        });
      }
    for (const hit of this.raycaster.intersectObjects(this.bodies.map((b) => b.mesh), false)) {
      const body = this.bodies.find((b) => b.mesh === hit.object);
      if (!body || hit.faceIndex == null) continue;
      const triStart = hit.faceIndex * 3;
      const faceIndex = body.faceGroups.findIndex((g) => triStart >= g.start && triStart < g.start + g.count);
      if (only.faces && faceIndex >= 0)
        push(`face:${body.bodyId}:${faceIndex}`, {
          kind: "face", label: `Face ${faceIndex + 1} of ${bodyName(body.bodyId)}`, distance: hit.distance,
          select: () => {
            const s = this.store.getState();
            s.selectBody(body.bodyId);
            s.selectFace({ bodyId: body.bodyId, faceIndex }, false);
          },
        });
      if (only.bodies)
        push(`body:${body.bodyId}`, {
          kind: "body", label: bodyName(body.bodyId), distance: hit.distance + 1e-6,
          select: () => {
            this.store.getState().selectBody(body.bodyId);
            this.store.setState({ selFaces: [], selEdges: [] });
          },
        });
    }
    if (only.sketches && this.sketchRegionPickable())
      for (const hit of this.raycaster.intersectObjects(this.shownSketchRegions(), false)) {
        const r = hit.object.userData.sketchRegion as { sketchId: string; region: number } | undefined;
        if (!r) continue;
        push(`sketch:${r.sketchId}:${r.region}`, {
          kind: "sketch", label: `Profile ${r.region + 1} of ${st.doc.features[r.sketchId]?.name ?? r.sketchId}`, distance: hit.distance,
          select: () => this.store.getState().selectSketchRegion(r.sketchId, r.region, false),
        });
      }
    return out.sort((a, b) => a.distance - b.distance).map(({ distance: _, ...h }) => h);
  }

  private pick(clientX: number, clientY: number, additive: boolean): void {
    if (!this.pickingEnabled && !this.store.getState().armedPick) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    this.raycaster.params.Line = { threshold: this.spherical.radius * 0.006 };

    const store = this.store.getState();
    // Pose mode: clicking a bone selects it (bones render over the mesh). Takes priority.
    if (store.poseMode && this.boneGroup.children.length > 0) {
      const boneHits = this.raycaster.intersectObjects(this.boneGroup.children, false);
      const ud = boneHits[0]?.object?.userData as
        | { armatureId?: string; boneId?: string }
        | undefined;
      if (ud?.boneId && ud.armatureId) {
        store.selectBone({ armatureId: ud.armatureId, boneId: ud.boneId });
        return;
      }
    }
    const edgeHits = this.raycaster.intersectObjects(
      this.bodies.map((b) => b.edges),
      false,
    );
    const meshHits = this.raycaster.intersectObjects(
      this.bodies.map((b) => b.mesh),
      false,
    );
    // A person standing in the scene (drawn skinned, ./personLayer) nearer than any body: its rig is the armature the
    // rigging tools pose (../model/personRig). A click elsewhere puts its rig away, unless a bone is being posed.
    if (!store.armedPick) {
      const personHit = this.restPeople?.group.visible ? this.raycaster.intersectObjects(this.restPeople.group.children, false)[0] : undefined;
      const person = personHit?.object.name.split("/")[0];
      if (person && personHit && (!meshHits[0] || personHit.distance < meshHits[0].distance) && store.personRigs.some((r) => r.id === person)) {
        store.selectPerson(person);
        return;
      }
      if (!store.poseMode) store.selectPerson(null);
    }
    // AN ARMED PICK (an op panel's field waiting for a face or an edge) takes the click: the edge the selection would
    // take when it waits for edges, else the face under the pointer. Nothing is selected, and a click on nothing
    // leaves the pick armed.
    if (store.armedPick) {
      // A place to stand (walk mode's spawn, ./walk): where the click meets a face that looks up, else the ground.
      if (store.armedPick.kind === "point") {
        const at = this.surfacePointAt(clientX, clientY);
        if (at) store.takeArmedPick({ stand: at });
        return;
      }
      // A pick of a sketch's entities takes the point, else the segment, under the pointer in the sketch being edited.
      if (store.armedPick.kind === "entities") {
        const id = this.sketchEntityAt(clientX, clientY);
        if (id) store.takeArmedPick({ entities: [id] });
        return;
      }
      // A pick of a sketch takes the sketch region under the pointer, nearer than any solid or not.
      if (store.armedPick.kind === "sketch") {
        const region = this.sketchRegionHit();
        if (region) {
          const { sketchId, region: index, ref: meshRef } = region.object.userData.sketchRegion;
          // The smallest region holding the clicked point, in the sketch's own coordinates (the mesh sits at its origin).
          const at = region.object.worldToLocal(region.point.clone());
          const info = this.result?.sketches.get(sketchId);
          const ref = (info && regionRefAt(info.sketch, at.x, at.y)) ?? meshRef;
          store.takeArmedPick({ sketch: sketchId, region: index, ref });
        }
        return;
      }
      // A pick of a body takes the solid or the mesh body under the pointer.
      if (store.armedPick.kind === "body") {
        const solid = meshHits[0] ? this.bodies.find((b) => b.mesh === meshHits[0]!.object)?.bodyId : undefined;
        const meshBody = this.raycaster.intersectObjects(this.meshBodyGroup.children, false)[0];
        const id = solid && (!meshBody || meshHits[0]!.distance <= meshBody.distance) ? solid : (meshBody?.object.userData.bodyId as string | undefined);
        if (id) store.takeArmedPick({ body: id });
        return;
      }
      // A pick that takes a corner takes the vertex dot under the pointer before the edge or face behind it.
      if (store.armedPick.takeVertex && this.result) {
        const corner = this.vertexNear(clientX, clientY);
        if (corner) return store.takeArmedVertex({ bodyId: corner.body.bodyId, ref: captureVertexRef(this.result.occ, corner.handle) });
      }
      const edgeHit = edgeHits[0];
      const faceHit = meshHits[0];
      if (store.armedPick.kind === "edge" && edgeHit && (!faceHit || edgeHit.distance <= faceHit.distance + this.spherical.radius * 0.02)) {
        const body = this.bodies.find((b) => b.edges === edgeHit.object);
        const edgeIndex = body && edgeHit.index != null ? body.segToEdge[Math.floor(edgeHit.index / 2)] : undefined;
        if (body && edgeIndex != null) return store.takeArmedPick({ edge: { bodyId: body.bodyId, edgeIndex } });
      }
      const body = faceHit ? this.bodies.find((b) => b.mesh === faceHit.object) : undefined;
      if (body && faceHit?.faceIndex != null) {
        const triStart = faceHit.faceIndex * 3;
        const faceIndex = body.faceGroups.findIndex((g) => triStart >= g.start && triStart < g.start + g.count);
        if (faceIndex >= 0) {
          // The triangle's normal, turned into the model's frame (the view is Z-up: world is the model's coordinates).
          const n = faceHit.face ? faceHit.face.normal.clone().transformDirection(faceHit.object.matrixWorld) : null;
          const round = (v: THREE.Vector3) => v.toArray().map((c) => Number(c.toFixed(4))) as [number, number, number];
          store.takeArmedPick({ face: { bodyId: body.bodyId, faceIndex }, point: round(faceHit.point), ...(n ? { normal: round(n) } : {}) });
        }
      }
      return;
    }
    // One ranking for every click (viewportPick.ts): a sketch region on the nearest surface, an edge, a mesh body
    // (picked whole: it has no face topology), a face; a base plane while a sketch is armed only where the ray meets
    // nothing else (a face picked then starts the sketch on it, through selectFace).
    const camDist = this.spherical.radius;
    // The selection filter (`DocumentStore.selectionFilter`) says what a click may take: what it leaves out is not ranked.
    const only = store.selectionFilter;
    const sketchRegions = this.sketchRegionPickable() && only.sketches ? this.raycaster.intersectObjects(this.shownSketchRegions(), false) : [];
    const planes = store.pickingSketchPlane ? this.raycaster.intersectObjects(this.pickPlaneGroup.children, false) : [];
    const meshBodies = only.bodies ? this.raycaster.intersectObjects(this.meshBodyGroup.children, false) : [];
    const choice = rankPick({ sketchRegions, edges: only.edges ? edgeHits : [], faces: only.faces || only.bodies ? meshHits : [], meshBodies, planes }, camDist * 0.02);
    if (choice?.kind === "sketchRegion") {
      const { sketchId, region } = choice.hit.object.userData.sketchRegion;
      return store.selectSketchRegion(sketchId, region, additive);
    }
    if (choice?.kind === "plane") {
      const planeId = choice.hit.object.userData.planeId as string | undefined;
      if (planeId) return store.startSketch({ type: "datum", plane: planeId });
    }
    if (choice?.kind === "meshBody") {
      const m = choice.hit.object as THREE.Mesh;
      const bodyId = m.userData.bodyId as string | undefined;
      const featureId = (m.userData.meshBodyFeatureId ?? m.userData.bodyId) as string | undefined;
      if (bodyId) {
        store.selectBody(bodyId);
        if (featureId) store.selectFeature(featureId);
        this.store.setState({ selFaces: [], selEdges: [] }); // whole-body select — no sub-face highlight
        return;
      }
    }
    if (choice?.kind === "edge") {
      const hit = choice.hit;
      const body = this.bodies.find((b) => b.edges === hit.object);
      if (body && hit.index != null) {
        const edgeIndex = body.segToEdge[Math.floor(hit.index / 2)];
        if (edgeIndex != null) {
          store.selectBody(body.bodyId);
          return store.selectEdge({ bodyId: body.bodyId, edgeIndex }, additive);
        }
      }
    }
    if (choice?.kind === "face" || (choice?.kind === "edge" && meshHits.length > 0)) {
      const hit = meshHits[0];
      const body = this.bodies.find((b) => b.mesh === hit.object);
      if (body && hit.faceIndex != null) {
        const triStart = hit.faceIndex * 3;
        const faceIndex = body.faceGroups.findIndex(
          (g) => triStart >= g.start && triStart < g.start + g.count,
        );
        if (faceIndex >= 0) {
          store.selectBody(body.bodyId);
          // A filter of bodies alone takes the solid whole, as a mesh body is taken.
          if (!only.faces) return void this.store.setState({ selFaces: [], selEdges: [] });
          return store.selectFace({ bodyId: body.bodyId, faceIndex }, additive);
        }
      }
    }
    if (!additive) store.clearSelection();
  }

  /**
   * Where a client point meets the ground (z = 0), through the live camera: a file dropped from the library is placed
   * there. Null when the point is outside this view or its ray never meets the ground (the camera looks up or along it).
   */
  groundPointAt(clientX: number, clientY: number): [number, number, number] | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height || clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const ray = this.raycaster.ray;
    return rayPlanePoint([ray.origin.x, ray.origin.y, ray.origin.z], [ray.direction.x, ray.direction.y, ray.direction.z], [0, 0, 0], [0, 0, 1]);
  }

  /** Raycast any visible 3D solid/mesh surface for spatial annotation pins. */
  pickAnnotationHit(clientX: number, clientY: number): {
    position: [number, number, number];
    normal?: [number, number, number];
    bodyId?: string;
    partName?: string;
    camera: { eye: [number, number, number]; at: [number, number, number] };
  } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height || clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const targets: THREE.Object3D[] = [
      ...this.bodies.map((b) => b.mesh),
      ...this.meshBodyGroup.children,
      ...(this.unitLayer ? [this.unitLayer.group] : []),
    ];
    const hits = this.raycaster.intersectObjects(targets, true);
    const hit = hits.find((h) => h.object.visible);
    const camEye: [number, number, number] = [this.activeCamera.position.x, this.activeCamera.position.y, this.activeCamera.position.z];
    const camAt: [number, number, number] = [this.target.x, this.target.y, this.target.z];
    if (!hit) {
      const ground = this.groundPointAt(clientX, clientY);
      if (!ground) return null;
      return { position: ground, normal: [0, 0, 1], camera: { eye: camEye, at: camAt } };
    }
    let normal: [number, number, number] | undefined;
    if (hit.face) {
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
      normal = [n.x, n.y, n.z];
    }
    const bodyEntry = this.bodies.find((b) => b.mesh === hit.object || b.mesh.children.includes(hit.object));
    let obj: THREE.Object3D | null = hit.object;
    let bodyId = bodyEntry?.id ?? (hit.object.userData?.bodyId as string | undefined);
    let partName: string | undefined;
    while (obj && !bodyId) {
      if (typeof obj.userData?.bodyId === "string") bodyId = obj.userData.bodyId;
      obj = obj.parent;
    }
    const doc = this.store.getState().doc;
    if (bodyId) partName = doc.bodyMeta?.[bodyId]?.name ?? bodyId;
    else if (hit.object.name) partName = hit.object.name;
    return {
      position: [hit.point.x, hit.point.y, hit.point.z],
      ...(normal ? { normal } : {}),
      ...(bodyId ? { bodyId } : {}),
      ...(partName ? { partName } : {}),
      camera: { eye: camEye, at: camAt },
    };
  }

  /** Project a world-space 3D point (mm) into canvas-relative CSS pixels for floating pin badges. */
  projectWorldPoint(position: [number, number, number]): { x: number; y: number; visible: boolean } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const v = new THREE.Vector3(position[0], position[1], position[2]).project(this.activeCamera);
    const visible = v.z >= -1 && v.z <= 1;
    return {
      x: ((v.x + 1) * 0.5) * rect.width,
      y: ((1 - v.y) * 0.5) * rect.height,
      visible,
    };
  }

  /** Restore an orbit camera saved as `{ eye, at }`. */
  lookAtEyeTarget(eye: [number, number, number], at: [number, number, number]): void {
    const dx = eye[0] - at[0], dy = eye[1] - at[1], dz = eye[2] - at[2];
    const radius = Math.max(0.5, Math.hypot(dx, dy, dz));
    const phi = Math.acos(Math.min(1, Math.max(-1, dz / radius)));
    const theta = Math.atan2(dy, dx);
    this.applyCameraState({ target: [at[0], at[1], at[2]], radius, theta, phi });
  }

  subscribeCamera(cb: () => void): () => void {
    this.cameraSubs.add(cb);
    return () => { this.cameraSubs.delete(cb); };
  }

  getCanvasElement(): HTMLCanvasElement | null {
    return this.renderer.domElement ?? null;
  }

  /** Where a client point meets what is drawn there, on a face that looks up (something to stand on), else the ground. */
  surfacePointAt(clientX: number, clientY: number): [number, number, number] | null {
    const ground = this.groundPointAt(clientX, clientY);
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return ground;
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const n = new THREE.Vector3();
    // On the Matrix the buildings are what is drawn there too, and the terrain is met where the ray goes under its
    // drawn height (its tiles are drawn displaced: their triangles are not where a ray meets them).
    const terrainHit = this.terrainPointAt(this.raycaster.ray);
    // The ground there is not loaded yet: no place to stand is said rather than one under it or 40 km beyond it.
    if (terrainHit === "unknown") return null;
    const streamed = this.photoreal ? [this.photoreal.group] : [];
    for (const hit of this.raycaster.intersectObjects([...this.bodies.map((b) => b.mesh), ...this.meshBodyGroup.children, ...streamed], true)) {
      if (!hit.face || !hit.object.visible) continue;
      if (terrainHit && hit.distance > terrainHit.distance) break;
      n.copy(hit.face.normal).transformDirection(hit.object.matrixWorld);
      if (n.z > 0.5) return [hit.point.x, hit.point.y, hit.point.z];
    }
    return terrainHit?.at ?? ground;
  }

  /**
   * The drawn ground's height at `x`, `y` (m, the document's frame), as the walker's ground patch reads it (the zoom-17
   * tile drawn there: ../matrixGround); null off the Matrix or while that tile is not held.
   */
  private drawnGroundZ(x: number, y: number): number | null {
    const terrain = this.terrain;
    if (!terrain) return null;
    const g = enuToGeodetic([x, y, 0], terrain.geo.origin), e = 1e-5;
    const h = terrain.groundFor(g.latDeg - e, g.lonDeg - e, g.latDeg + e, g.lonDeg + e).sample(g.latDeg, g.lonDeg);
    // As a post of the patch: the height less the frame's own height over the ellipsoid there.
    return h === undefined ? null : h - g.heightM;
  }

  /**
   * Where a ray (mm) first goes under the streamed terrain's drawn height, and how far along it; null off the Matrix or
   * where it meets none; "unknown" where it passes below 9 km over ground that no tile holds yet.
   */
  private terrainPointAt(ray: THREE.Ray): { at: [number, number, number]; distance: number } | null | "unknown" {
    const terrain = this.terrain;
    if (!terrain) return null;
    const below = (d: number): boolean | null => {
      const p = ray.at(d, new THREE.Vector3());
      // The finest tile loaded there, however coarse: the view far off is drawn from coarse ones.
      const g = enuToGeodetic([p.x / 1000, p.y / 1000, 0], terrain.geo.origin), h = terrain.heightAt(g.latDeg, g.lonDeg) ?? terrain.heightAt(g.latDeg, g.lonDeg, 0);
      if (h === undefined) return null;
      return p.z <= geodeticToEnu({ latDeg: g.latDeg, lonDeg: g.lonDeg, heightM: h }, terrain.geo.origin)[2]! * 1000;
    };
    // Out from the eye in steps that grow with the distance (a metre near, tens of metres far), then halved to a centimetre.
    const far = terrain.farMm();
    for (let d0 = 0, d = 1000; d < far; d0 = d, d = d * 1.05 + 1000) {
      const under = below(d);
      if (under === null && ray.at(d, new THREE.Vector3()).z < 9_000_000) return "unknown";
      if (!under) continue;
      let lo = d0, hi = d;
      while (hi - lo > 10) {
        const mid = (lo + hi) / 2;
        if (below(mid)) hi = mid;
        else lo = mid;
      }
      const p = ray.at(hi, new THREE.Vector3());
      // Stood on the ground the walker's patch is made of, where it is held (the march reads coarser tiles too).
      const fine = this.drawnGroundZ(p.x / 1000, p.y / 1000);
      return { at: [p.x, p.y, fine === null ? p.z : fine * 1000], distance: hi };
    }
    return null;
  }

  // ---- deixis: "what did the human circle?" (docs/architecture/platform/SERVERLESS_OS.md §2g) ----
  /**
   * The real hit-test, through the LIVE camera — not a selection report. Two gestures, two answers:
   *
   *   • A TAP is a genuine raycast: the same `intersectObjects` a click does, so it reports the thing
   *     actually under the cursor (nearest first, occlusion respected) whether or not it was ever selected.
   *   • A LASSO projects each body's world-space corners through the same camera into CLIENT pixels and
   *     tests that screen rect against the gesture, so circling reports everything you drew around.
   *
   * Bodies are ranked LARGEST screen area first, matching the resolver's region semantics (you mean the
   * thing you drew around, not its smallest child). Returns `[]` when the gesture covers nothing, so the
   * caller falls back to reporting the selection.
   */
  pickRegion(region: DeixisRegion): InteractionTarget[] {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return [];
    const meta = this.store.getState().doc.bodyMeta ?? {};
    const label = (bodyId: string) => meta[bodyId]?.name ?? bodyId;
    // Every pickable object, B-rep solids and kernel-free mesh bodies alike (mirrors `pick()`).
    const meshes: THREE.Mesh[] = [
      ...this.bodies.map((b) => b.mesh),
      ...(this.meshBodyGroup.children.filter((o) => (o as THREE.Mesh).isMesh) as THREE.Mesh[]),
    ];
    const bodyIdOf = (m: THREE.Object3D): string | undefined => {
      const own = m.userData?.bodyId as string | undefined;
      if (own) return own;
      return this.bodies.find((b) => b.mesh === m)?.bodyId;
    };

    // ── A tap: raycast, most specific thing under the cursor ──
    const p = region.clientPoint;
    if (p) {
      const ndc = new THREE.Vector2(
        ((p.x - rect.left) / rect.width) * 2 - 1,
        -((p.y - rect.top) / rect.height) * 2 + 1,
      );
      this.raycaster.setFromCamera(ndc, this.activeCamera);
      const hit = this.raycaster.intersectObjects(meshes, false)[0];
      if (!hit) return [];
      const bodyId = bodyIdOf(hit.object);
      if (!bodyId) return [];
      const out: InteractionTarget[] = [{ node: bodyId, label: label(bodyId), kind: "body" }];
      // A solid also names the FACE that was hit — the most specific handle an agent can act on.
      const body = this.bodies.find((b) => b.mesh === hit.object);
      if (body && hit.faceIndex != null) {
        const triStart = hit.faceIndex * 3;
        const faceIndex = body.faceGroups.findIndex(
          (g) => triStart >= g.start && triStart < g.start + g.count,
        );
        if (faceIndex >= 0)
          out.unshift({
            node: bodyId,
            path: `face/${faceIndex}`,
            label: `Face ${faceIndex} of ${label(bodyId)}`,
            kind: "face",
          });
      }
      return out;
    }

    // ── A lasso: project each body to a screen rect and test it ──
    const box = new THREE.Box3();
    const corner = new THREE.Vector3();
    const hits: { target: InteractionTarget; area: number }[] = [];
    for (const m of meshes) {
      const bodyId = bodyIdOf(m);
      if (!bodyId || !m.visible) continue;
      m.updateWorldMatrix(true, false);
      box.setFromObject(m);
      if (box.isEmpty()) continue;
      // Project all 8 world corners; their screen AABB is the body's on-screen footprint. (A convex hull
      // would be tighter, but the AABB is what `regionHitsRect` speaks and matches every other editor.)
      let minX = Infinity,
        minY = Infinity,
        maxX = -Infinity,
        maxY = -Infinity;
      for (let i = 0; i < 8; i++) {
        corner.set(
          i & 1 ? box.max.x : box.min.x,
          i & 2 ? box.max.y : box.min.y,
          i & 4 ? box.max.z : box.min.z,
        );
        corner.project(this.activeCamera);
        const sx = rect.left + ((corner.x + 1) / 2) * rect.width;
        const sy = rect.top + ((1 - corner.y) / 2) * rect.height;
        minX = Math.min(minX, sx);
        maxX = Math.max(maxX, sx);
        minY = Math.min(minY, sy);
        maxY = Math.max(maxY, sy);
      }
      const screen = { left: minX, top: minY, width: maxX - minX, height: maxY - minY };
      if (!(screen.width > 0) || !(screen.height > 0)) continue;
      if (!regionHitsRect(region, screen)) continue;
      hits.push({
        target: { node: bodyId, label: label(bodyId), kind: "body" },
        area: screen.width * screen.height,
      });
    }
    return hits
      .sort((a, b) => b.area - a.area)
      .slice(0, 32)
      .map((h) => h.target);
  }

  // ---- interaction ----
  private bindEvents(): void {
    const el = this.renderer.domElement;
    // What a recorded journey reads of the 3D scene (as the graph explorer's `__explorer`): where a world point is on
    // the screen (client pixels), the ports, and each rod's strands as the live world draws them.
    Object.defineProperty(el, "__threed", {
      configurable: true,
      enumerable: false,
      value: {
        screenOf: (p: Vec3) => {
          const r = el.getBoundingClientRect(), s = new THREE.Vector3(p[0], p[1], p[2]).project(this.activeCamera);
          return { x: r.left + (s.x * 0.5 + 0.5) * r.width, y: r.top + (-s.y * 0.5 + 0.5) * r.height };
        },
        ports: () => this.store.getState().rebuildResult?.ports ?? [],
        /** Each drawn bone's head where it is posed now (mm): a person's rig is drawn while it is selected. */
        bones: () => Object.fromEntries([...this.boneVisuals].map(([id, v]) => [id, v.head.position.toArray()])),
        rods: () => Object.fromEntries([...this.rodViews].map(([id, r]) => [id, Array.from(((r.object as THREE.Mesh).geometry as THREE.BufferGeometry).getAttribute("position").array as Float32Array)])),
        live: () => !!this.simWorld && (this.simLive || this.simRunning),
        // A clip in scene time (scripts/workbench/capture-factory.mjs, a `clip` view): the clock stopped and stepped `dt` s
        // a frame, each frame drawn before the picture is taken, at the scene's own rate and iterations.
        // Where a unit the live world drives is drawn now (its root mesh's origin, mm): a clip checks it moves with its body.
        drawnRoot: (id: string, node?: string) => this.unitLayer?.drawnRoot(id, node) ?? null,
        // A program played on a unit with no run: its beads and its axes `seconds` into it at its commanded feeds (all
        // of it when not said; null takes it away, undefined keeps the program and moves its time), and what every
        // unit has laid at the frame shown (./depositLayer): a time-lapse of a program, a timing and a check.
        layProgram: (id: string, program: string | null | undefined, seconds?: number) => this.unitLayer?.layProgram(id, program, seconds) ?? null,
        deposit: () => this.unitLayer?.depositStats() ?? null,
        drawnSum: (id: string) => this.personLayer?.drawnSum(id) ?? null,
        // Walk mode (./walk): the unit, paused, ghost, the walker's pelvis and eye (m), its heading and pitch, the Matrix's
        // ground patch, the run it records, the steers sent, their latency and the frames a second; null when not walking.
        walk: () => this.walkReading(),
        // Each buildings tile a walker's ground asked for: its state and when it was asked, its file came and it was drawn.
        buildingsAsked: () => this.photoreal?.askedTimes() ?? [],
        peers: () => this.peerLayer?.handles ?? [],
        togetherFrame: () => this.togetherFrame(),
        // The walk as the editor holds it (its phase before the walker is steered) and the transport's state.
        walkState: () => ({ walk: this.store.getState().walk, sim: this.store.getState().simState, running: this.simRunning, live: this.simLive }),
        // Where a click at a page point would stand a walker (mm), and the camera's eye: what a journey aims a spawn by.
        standAt: (x: number, y: number) => ({ at: this.surfacePointAt(x, y), eye: this.camera.position.toArray() }),
        // The editor's camera as the view keeps it (target, radius, theta, phi): a walk's leave puts it back.
        camera: () => this.getCameraState(),
        // How often a frame posed the people, and the newest frame's step: a capture's check that a step reaches them.
        posed: () => ({ ...this.drawCounts, same: this.simWorld === (this.liveSim as unknown as { current?: unknown })?.current, posed: this.personLayer?.posed ?? null, steps: this.simWorld?.steps ?? null, raw: !!this.simWorld?.raw, layout: !!this.liveSim?.sim.layout, people: this.personLayer ? [...this.personLayer.ids].length : 0 }),
        step: async (dt: number) => {
          await this.simStep(dt);
          return this.simWorld ? { t: this.simWorld.t, steps: this.simWorld.steps } : null;
        },
        // The live world's clock and its people: its scene time (s), the steps taken, and each policy's phase now.
        clock: () => (!this.simWorld ? { waiting: Object.fromEntries([...this.personModels].map(([ref, m]) => [ref, m === "loading" ? "loading" : m ? "read" : "unread"])), running: this.simRunning } : { t: this.simWorld.t, steps: this.simWorld.steps, people: this.personLayer?.group.children.length ?? 0, phases: Object.fromEntries(this.simWorld.phases), stopped: Object.fromEntries(this.simWorld.stopped), refused: this.simWorld.refused, pelvis: this.pelvisAt() }),
        // Every body of the live world's newest frame; the placed models that did not read and those still reading.
        bodies: () => this.bodiesAt(),
        // `placed`: each placed file the page has read, by its key, and what it read as (a document, a mesh …).
        parts: () => ({ issues: this.store.getState().partLoadIssues, progress: this.store.getState().partProgress, held: this.partsHeld(), placed: [...this.store.getState().partGeomCache].map(([k, v]) => [k, (v as { kind?: string }).kind ?? null]), wanted: assemblyComponents(this.store.getState().doc).map((c) => linkedModelCacheKey(c as never)) }),
        // The document's own build: whether a rebuild is running and how many bodies the last one made (a document that
        // places no file has no `parts` progress to wait on).
        // `built`: a build has answered (a scene whose units are its content has none of its own bodies).
        build: () => ({ rebuilding: this.store.getState().rebuilding, bodies: this.store.getState().rebuildResult?.bodies.length ?? 0, built: !!this.store.getState().rebuildResult }),
        // The bodies no feature made (the fastener stacks' pieces), by id: what an edit's marks are read against.
        pieces: () => (this.store.getState().rebuildResult?.bodies ?? []).filter((b) => !b.featureIds.length).map((b) => b.id),
        // Look from `eye` at `at` (mm): the orbit camera placed there, as a drag and a wheel would leave it.
        look: (eye: Vec3, at: Vec3) => {
          this.target.set(at[0], at[1], at[2]);
          const d = new THREE.Vector3(eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]), r = d.length();
          this.spherical = { ...this.spherical, radius: r, theta: Math.atan2(d.y, d.x), phi: Math.acos(Math.max(-1, Math.min(1, d.z / r))) };
          this.updateCamera();
        },
        // The studio view's parts on or off (the occlusion, the key light's shadows): what each costs and what it draws.
        // `exposure` and `environment` (the room's light, scene.environmentIntensity) are for a tone sweep: what a
        // material's colour draws as under other values than the studio's.
        // The exploded view at a percent (./explode), for a capture's `explode` view; the percent now when not given.
        explode: (percent?: number) => {
          if (percent !== undefined) this.store.getState().setDisplay({ explode: percent });
          return this.store.getState().display.explode;
        },
        studio: (parts: { occlusion?: boolean; shadows?: boolean; exposure?: number; environment?: number; edges?: boolean }) => {
          if (parts.occlusion !== undefined) this.occlusionOn = parts.occlusion;
          if (parts.shadows !== undefined) {
            this.keyLight.castShadow = parts.shadows;
            this.renderer.shadowMap.needsUpdate = true;
          }
          if (parts.exposure !== undefined) this.renderer.toneMappingExposure = parts.exposure;
          if (parts.environment !== undefined) this.scene.environmentIntensity = parts.environment;
          if (parts.edges !== undefined) this.store.getState().setDisplay({ showEdges: parts.edges });
          return { occlusion: this.occlusionOn, shadows: this.keyLight.castShadow, exposure: this.renderer.toneMappingExposure, environment: this.scene.environmentIntensity, edges: this.display.showEdges };
        },
        // A lit interior: its bake and frame (`info`), its camera modes (cinematic, engineering) and a camera placed by eye
        // and target, for a picture or a timing. Null when the design has no light.
        interior: (op: { census?: boolean; mode?: CameraMode; eye?: Vec3; at?: Vec3; path?: { eye: Vec3; at: Vec3 }[]; t?: number; lens?: number } = {}) => this.interior?.control(op) ?? null,
        // The Matrix's city light, part by part (./cityLight): the sun's shadows, the walls' sky, the coated panes, the
        // haze's lobe. What each costs (with `frameMs`) and what each draws; null outside the Matrix. And the walls'
        // `cityK`, `groundK` and the exposure's `ev` (stops on the meter's compensation), which a tone sweep tries, and
        // the terms it takes out one at a time (`haze`, `diffuseK`, `specK`, `albedoFlat`, `tone`, `air`).
        matrix: (parts: Parameters<PhotorealGround["setParts"]>[0] = {}) => this.photoreal?.setParts(parts) ?? null,
        // What one frame of the view costs: `n` frames drawn back to back as the loop draws them, each waited for (the
        // GPU's work included): ms each, and the draw calls and triangles of one.
        // `shadowEach`: every frame draws the shadow map again too (what one draw of it costs, against the frames without).
        frameMs: (n = 30, opts: { shadowEach?: boolean } = {}) => {
          const gl = this.renderer.getContext(), px = new Uint8Array(4);
          this.drawFrame();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          const t0 = performance.now();
          for (let k = 0; k < n; k++) {
            if (opts.shadowEach) this.renderer.shadowMap.needsUpdate = true;
            this.drawFrame();
            gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          }
          const ms = (performance.now() - t0) / n, info = this.renderer.info;
          // One frame's work is all its passes' (the occlusion's draw the scene, then their screen passes).
          info.autoReset = false;
          info.reset();
          this.drawFrame();
          const { calls, triangles } = info.render;
          // The shadow pass, drawn only when something moved: its calls on their own.
          info.reset();
          this.renderer.shadowMap.needsUpdate = true;
          this.drawFrame();
          const shadowCalls = info.render.calls - calls;
          info.autoReset = true;
          return { ms, calls, triangles, shadowCalls, occlusion: !!this.studioAO && !this.studioAO.off };
        },
        // What the view holds: the drawn objects of each group (meshes, their material ranges, lines), three.js's
        // counts of what is on the GPU, the device's budget, the occlusion's targets, and the context's state.
        info: () => {
          const groups: Record<string, { meshes: number; ranges: number; lines: number }> = {};
          for (const [name, g] of Object.entries({ bodies: this.bodyGroup, meshBodies: this.meshBodyGroup, extras: this.extraGroup, all: this.scene })) {
            const n = { meshes: 0, ranges: 0, lines: 0 };
            g.traverseVisible((o) => {
              const m = o as THREE.Mesh;
              if (m.isMesh) {
                n.meshes++;
                n.ranges += Math.max(1, (m.geometry as THREE.BufferGeometry).groups.length);
              } else if ((o as THREE.Line).isLine) n.lines++;
            });
            groups[name] = n;
          }
          const i = this.renderer.info;
          return {
            groups,
            batches: this.batches.stats,
            drawCalls: drawCallsOf(this.scene, this.activeCamera),
            memory: { ...i.memory },
            programs: i.programs?.length ?? 0,
            budget: this.budget,
            shadowMapSize: this.keyLight.shadow.mapSize.x,
            occlusion: this.studioAO ? { on: !this.studioAO.off, bytes: this.studioAO.bytes() } : null,
            contextLosses: this.contextLosses.length,
            contextLost: this.contextLost,
            failed: this.failed,
          };
        },
        rodNodes: () => (this.simWorld?.frame() ? Object.fromEntries(Object.entries(this.simWorld.frame()!.rods).map(([id, r]) => [id, r.strands.map((s) => Array.from(s))])) : {}),
        clothPoints: () => (this.simWorld?.frame() ? Object.fromEntries(Object.entries(this.simWorld.frame()!.points).map(([id, a]) => [id, Array.from(a)])) : {}),
        // Each cloth's points in its feature's own vertex order (a mesh body's `positions`, a placed file's vertices),
        // not the drawn mesh's (which the paint atlas reorders and splits): what a drape written back into the code is.
        clothVertices: () => {
          const frame = this.simWorld?.frame(), out: Record<string, number[]> = {};
          if (!frame) return out;
          for (const [id, mesh] of this.simDeformMeshes) {
            const pts = frame.points[id], own = mesh.userData.sourceVertex as Uint32Array | undefined;
            if (!pts || !own) continue;
            const n = own.reduce((m, k) => Math.max(m, k + 1), 0), a = new Array<number>(3 * n).fill(NaN);
            own.forEach((k, i) => { for (let d = 0; d < 3; d++) a[3 * k + d] = pts[3 * i + d]!; });
            out[id] = a;
          }
          return out;
        },
        // What a press at a page point would grab in a force drag: the cloth or rod point, or why none.
        // Touch: when the last press was resolved and its feedback drawn, the last release and its seat (ms, the page's clock).
        touch: () => ({ ...this.touchCtl?.timing }),
        forceTarget: (x: number, y: number) => {
          const world = this.simWorld;
          if (!world) return { none: "no live world" };
          const targets: THREE.Object3D[] = [...[...this.rodViews.values()].map((r) => r.object), ...this.simDeformMeshes.values()];
          const rect = el.getBoundingClientRect();
          this.raycaster.setFromCamera(new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1), this.activeCamera);
          const hit = this.raycaster.intersectObjects(targets, false)[0];
          if (!hit) return { none: `nothing of ${targets.length} deformables under it` };
          return { hit: hit.point.toArray(), near: world.nearestParticle([hit.point.x, hit.point.y, hit.point.z], Math.max(5, hit.distance * 0.02)) };
        },
        // What the live world holds: its bodies (id, fixed or not, shape) and its particle sets (id, kind, what they meet);
        // `settling`: a cloth is settling out of sight (its mesh drawn at rest meanwhile); `grab`: the point a force drag holds;
        // `asleep`: it has come to rest and stopped stepping; `steps`: the steps its worker took (while it settles too);
        // `error`: why its worker stopped, or null; `press`: what its cloths press on the bodies they rest on in the newest
        // frame (N); `mainMs`: the page's own
        // time on the live world since the viewport opened (drawing its frames).
        world: () => {
          const sc = this.simWorld?.compiled.scene as { bodies?: { id: string; type?: string; shape: { type: string } }[]; particles?: { id: string; kind: string; collide?: string[] }[] } | undefined;
          return sc ? { t: this.simWorld!.t, settling: this.simWorld!.settling, asleep: this.simWorld!.asleep, steps: this.simWorld!.steps, error: this.simWorld!.error, press: Math.round(1000 * (this.simWorld!.frame()?.cloth ?? []).reduce((a, c) => a + c.press, 0)) / 1000, mainMs: Math.round(this.simMainMs), phase: this.builtPhase, grab: this.forceDrag ? { kind: this.forceDrag.kind, featureId: this.forceDrag.featureId, index: this.forceDrag.index } : null, bodies: (sc.bodies ?? []).map((b) => [b.id, b.type ?? "dynamic", b.shape.type]), particles: (sc.particles ?? []).map((p) => [p.id, p.kind, p.collide ?? []]) } : null;
        },
        // The live world's compiled scene and what its ids mean, as JSON: the world a journey can step again in Node
        // (sim/engine-world.ts EngineWorld) to compare the page's run with a headless one.
        compiled: () => (this.simWorld ? JSON.stringify(unpackCompiled(this.simWorld.compiled), (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : v)) : null),
        // The live preview drawn now: each body's id, triangles and box (mm), and the committed bodies it hides.
        preview: () => ({
          bodies: this.featurePreviewGroup.children.filter((o): o is THREE.Mesh => (o as THREE.Mesh).isMesh).map((m) => {
            const box = new THREE.Box3().setFromObject(m);
            return { id: String(m.userData.previewBodyId), triangles: (m.geometry.getIndex()?.count ?? 0) / 3, box: [box.min.toArray(), box.max.toArray()] };
          }),
          hidden: this.featurePreview?.hidden ?? [],
        }),
        // Each body as the page draws it: whether it is shown, and its box in the world (mm), or null when it has none
        // (a matrix that is not finite draws nothing).
        drawn: () => [...this.bodies.map((v) => [v.bodyId, v.mesh] as const), ...this.meshBodyGroup.children.map((m) => [String(m.userData.bodyId), m] as const)].map(([id, m]) => {
          let shown = m.visible;
          for (let o = m.parent; o; o = o.parent) shown &&= o.visible;
          m.updateWorldMatrix(true, false);
          const box = new THREE.Box3().setFromObject(m);
          return { id, shown, box: box.isEmpty() || ![...box.min.toArray(), ...box.max.toArray()].every(Number.isFinite) ? null : [box.min.toArray(), box.max.toArray()] };
        }),
      },
    });
    el.addEventListener("contextmenu", (e) => e.preventDefault());
    // Navigation: LMB-DRAG orbits (the primary control users reach for), a plain LMB CLICK selects/interacts,
    // RMB also orbits, MMB or Alt/Meta+LMB pans, Shift+LMB drag pans and Shift+click adds to the selection (the
    // second edge of a fillet), wheel zooms. In sketch mode LMB draws/drags entities
    // (no orbit), and the gizmo owns its own LMB drags (TransformControls intercepts them).
    // TOUCH: the Touch domain takes the pointer (./TouchController.ts): a press is resolved to a pin end, a part or a
    // socket within a finger's reach, two fingers turn and zoom; an armed pick or a sketch keeps its own clicks.
    this.touchCtl = new TouchController({
      canvas: el,
      camera: () => this.activeCamera,
      marks: this.touchGroup,
      world: () => (this.simLive || this.simRunning ? this.simWorld : null),
      editing: () => this.builtPhase === "edit" && !this.simRunning,
      bodies: () => [...this.bodyGroup.children, ...this.meshBodyGroup.children],
      doc: () => this.store.getState().doc,
      rods: () => this.store.getState().rebuildResult?.rods ?? [],
      ports: () => this.store.getState().rebuildResult?.ports ?? [],
      readOnly: () => this.readOnly,
      updateFeature: (id, patch) => this.store.getState().updateFeature(id, patch),
      tapPort: (ref) => {
        const st = this.store.getState();
        if (!st.rodTool) st.setRodTool({ material: "WIRE-22AWG-SOLID-PVC", from: null });
        this.store.getState().rodToolPort(ref);
      },
      orbit: (dx, dy) => {
        this.movedByPerson = true;
        this.spherical.theta -= dx * 0.01;
        this.spherical.phi = Math.max(0.01, Math.min(Math.PI - 0.01, this.spherical.phi - dy * 0.01));
        this.updateCamera();
      },
      zoom: (f) => {
        this.movedByPerson = true;
        this.spherical.radius = Math.max(1, Math.min(this.maxRadius(), this.spherical.radius * f));
        this.updateCamera();
      },
      redraw: () => {},
    });
    const touchTakes = () => this.touching() && !this.store.getState().armedPick && !this.sketch.active;
    el.addEventListener("pointerdown", (e) => {
      if (touchTakes() && (e.button === 0 || e.pointerType !== "mouse")) {
        this.ride?.release();
        this.touchCtl!.down(e);
        return;
      }
      // A hand on the view takes the camera back from a ride; an orbit keeps riding and its drag moves round the thing.
      if (this.ride?.riding()?.view !== "orbit") this.ride?.release();
      el.setPointerCapture(e.pointerId);
      this.pointerMoved = false;
      this.leftDown = false;
      this.lastX = this.downX = e.clientX;
      this.lastY = this.downY = e.clientY;
      this.shiftDown = e.shiftKey;
      const panMod = e.button === 1 || (e.button === 0 && (e.altKey || e.metaKey));
      if (panMod) this.dragging = "pan";
      else if (e.button === 2) this.dragging = "orbit";
      else if (e.button === 0) {
        this.leftDown = true;
        // First user gesture: create/resume the shared AudioContext so contact sounds can play (autoplay).
        this.ensureAudio();
        // Defer: we don't yet know click-vs-drag. A stationary LMB up → pick (pointerup); a LMB that moves
        // past the threshold → promote to orbit (pointermove). Sketch mode handles LMB as drawing instead.
        // An op panel's armed pick takes the click, in sketch mode too (Extrude "up to face" from the sketch).
        if (this.store.getState().armedPick) void 0;
        else if (this.sketch.active) this.sketchDown(e);
        // The wire tool takes the click (on pointerup): nothing under the cursor is dragged.
        else if (this.store.getState().rodTool) void 0;
        // A cloth's or a rod's point under the cursor in a live world: a force drag of that point.
        else if (!this.readOnly && this.beginForceDrag(e.clientX, e.clientY)) this.leftDown = false;
        // A DRAGGABLE COMPONENT under the cursor starts an in-plane drag (takes priority over orbit).
        // NOT gated on `readOnly`: a read-only viewport is one that does not write the editor STORE,
        // and the host that supplied this surface is the one that persists the result.
        else if (this.beginPlanarDrag(e.clientX, e.clientY)) this.leftDown = false;
        // An emitter (source) handle under the cursor starts a source-move drag (takes priority over orbit).
        else if (!this.readOnly && this.beginSourceDrag(e.clientX, e.clientY))
          this.leftDown = false;
      }
    });
    el.addEventListener("pointermove", (e) => {
      if (this.touchCtl?.active) return this.touchCtl.move(e);
      // A mouse's place is the status bar's place; a touch is a gesture, so the bar keeps the view's centre.
      if (e.pointerType === "mouse") this.statusPointer = { x: e.clientX, y: e.clientY };
      if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > 4) this.pointerMoved = true;
      // A component drag owns the pointer — move the PREVIEW and short-circuit orbit/hover.
      if (this.planarDrag) {
        this.planarDragMove(e.clientX, e.clientY);
        return;
      }
      // A source-handle drag owns the pointer — move the emitter and short-circuit orbit/hover.
      if (this.sourceDragId) {
        this.dragSourceMove(e.clientX, e.clientY);
        return;
      }
      if (this.forceDrag) {
        this.forceDragMove(e.clientX, e.clientY);
        return;
      }
      // Promote a plain LMB drag (model mode) into an orbit. Excluded while sketching (LMB draws) and while
      // the gizmo owns the pointer (TransformControls drag). Sync lastX/lastY so this frame's delta is 0.
      if (
        this.pointerMoved &&
        this.dragging === null &&
        this.leftDown &&
        // While a pin pick is armed the LMB is not drawing, so a drag is an orbit again — which is
        // the only way to bring a corner on the far side of the solid into view before clicking it.
        (!this.sketch.active || !!this.sketch.pinKind || !!this.store.getState().armedPick) &&
        !this.gizmoDragging
      ) {
        this.dragging = this.shiftDown ? "pan" : "orbit";
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        return;
      }
      if (this.dragging) {
        const dx = e.clientX - this.lastX;
        const dy = e.clientY - this.lastY;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        if (dx || dy) this.movedByPerson = true;
        if (this.dragging === "orbit" && this.ride?.orbitBy(dx * 0.5, dy * 0.5)) return;
        if (this.dragging !== "orbit") this.ride?.release();
        if (this.dragging === "orbit") {
          this.spherical.theta -= dx * 0.01;
          this.spherical.phi = Math.max(
            0.01,
            Math.min(Math.PI - 0.01, this.spherical.phi - dy * 0.01),
          );
        } else this.panCamera(dx, dy);
        this.updateCamera();
      } else if (this.sketch.active && (this.sketch.pinKind || this.store.getState().armedPick)) {
        // Pin pick: no drawing ghost, no snap chip — just the model hover that tells you what a click
        // would take.
        this.hoverUpdate(e.clientX, e.clientY);
      } else if (this.sketch.active) {
        // NO `&& this.leftDown`. Hover used to be computed only while the button was DOWN, so the
        // projected cursor, the snap hit and the ghost of the shape under construction existed only
        // during a press-drag — and were invisible for the entire click…click flow, which is how a
        // rectangle or a circle is normally drawn. The whole preview layer was written and then only
        // reachable one gesture in two.
        this.sketchMove(e);
      } else {
        // While arming a sketch, BOTH the datum planes and the model's planar faces are valid targets, so
        // give both the same hover-highlight affordance: highlight a plane if one is under the cursor,
        // else fall back to highlighting the face (previously only planes lit up, so faces felt dead).
        if (this.store.getState().pickingSketchPlane) {
          const overPlane = !this.modelUnderPointer(e.clientX, e.clientY) && this.hoverPlaneUpdate(e.clientX, e.clientY);
          if (!overPlane) this.setPlaneHover(null);
          if (overPlane) {
            if (this.hoverFace) {
              this.hoverFace = null;
              this.clearGroup(this.hoverGroup);
            }
          } else {
            this.hoverUpdate(e.clientX, e.clientY);
          }
        } else this.hoverUpdate(e.clientX, e.clientY);
        this.hoverAtomUpdate(e.clientX, e.clientY);
      }
    });
    el.addEventListener("pointerleave", () => {
      // The status bar reads the view's centre again.
      this.statusPointer = null;
      // A pointer that left points at no body: the linked selection's hover clears.
      this.reportHoverBody(null);
      // A cursor that is not over this pane has no projection onto its sketch plane. Leaving the last
      // one painted would show a ghost anchored to wherever the pointer happened to exit — and in a
      // 2x2 that is four stale cursors, one per pane you have passed through.
      if (this.hoverUV || this.snapIndicator || this.pendingHit) {
        this.hoverUV = null;
        this.hoverClient = null;
        this.pendingHit = null;
        this.snapIndicator = null;
        this.hoverEntity = null;
        this.refreshSketchPreview();
      }
      if (this.hoverFace) {
        this.hoverFace = null;
        this.clearGroup(this.hoverGroup);
      }
      if (this.lastAtomIndex !== -1 && this.atomHoverHandler) {
        this.lastAtomIndex = -1;
        this.lastAtomFeatureId = undefined;
        this.atomHoverHandler(null);
      }
    });
    el.addEventListener("pointerup", (e) => {
      if (this.touchCtl?.active) return this.touchCtl.up(e);
      this.dragging = null;
      if (this.leftDown && e.button === 0 && !this.pointerMoved && this.store.getState().rodTool) {
        // The wire tool takes the click: a port under the cursor is the wire's start or its end.
        const port = this.portAt(e.clientX, e.clientY);
        if (port && !this.readOnly) this.store.getState().rodToolPort(port);
        this.leftDown = false;
        this.suppressClick = false;
        return;
      }
      // Finish a component drag: THIS is where the graph runs, once, on the whole gesture.
      if (this.planarDrag) {
        this.endPlanarDrag(true);
        this.suppressClick = false;
        this.leftDown = false;
        return;
      }
      // Finish a force drag: let go (Shift: pinned where it is), and write a permanent change to the code.
      if (this.forceDrag) {
        this.endForceDrag(e.shiftKey);
        this.suppressClick = false;
        this.leftDown = false;
        return;
      }
      // Finish a source-handle drag (the store already holds its final position).
      if (this.sourceDragId) {
        this.sourceDragId = null;
        this.suppressClick = false;
        this.leftDown = false;
        return;
      }
      // A gizmo drag just ended — swallow the click so we don't also pick/deselect.
      if (this.suppressClick) {
        this.suppressClick = false;
        this.leftDown = false;
        return;
      }
      if (this.sketch.active && this.sketchPointerDownActive) {
        this.sketchUp(e);
        this.leftDown = false;
        return;
      }
      // Model-mode left click → pick a face/edge/body (no orbit on left). A molecule click-selects an
      // atom/bond even in a read-only embed (that's the only place molecules render).
      if (this.leftDown && e.button === 0 && !this.pointerMoved) {
        if (!this.readOnly && !this.pickSceneConstraint(e.clientX, e.clientY))
          this.pick(e.clientX, e.clientY, e.shiftKey);
        this.pickMoleculeSelect(e.clientX, e.clientY);
        this.pickPlanarFace(e.clientX, e.clientY);
      }
      this.leftDown = false;
    });
    // A cancelled pointer (the OS taking it, a touch turning into a gesture) is not a commit. Restoring
    // is what keeps the picture honest — the alternative is a component left where no document put it.
    el.addEventListener("pointercancel", (e) => {
      if (this.touchCtl?.active) return this.touchCtl.lift(e);
      if (this.planarDrag) {
        this.endPlanarDrag(false);
        this.suppressClick = false;
        this.leftDown = false;
      }
    });
    el.addEventListener("dblclick", (e) => {
      if (!this.sketch.active) return;
      // A double-click on a dimension label opens its inline editor instead of finishing the chain.
      if (this.tryEditDimension(e.clientX, e.clientY)) return;
      this.finishChain();
    });
    window.addEventListener("keydown", this.onKey);
    window.addEventListener("keydown", this.onModKey);
    window.addEventListener("keyup", this.onModKey);
    this.offSketchStyle = onSketchStyle(() => this.refreshSketchInteract());
    this.detachGestures = attachTrackpadGestures(el, {
      onZoom: (factor) => {
        this.movedByPerson = true;
        this.ride?.release();
        this.spherical.radius = Math.max(
          1,
          Math.min(this.maxRadius(), this.spherical.radius / factor),
        );
        this.updateCamera();
      },
      onPan: (dx, dy, e) => {
        this.movedByPerson = true;
        this.ride?.release();
        // Plain vertical mouse wheel (deltaX === 0, no Shift) keeps classic CAD dolly zoom;
        // two-finger trackpad swipes (with horizontal delta) orbit, and Shift + swipe pans.
        if (e.shiftKey) {
          this.panCamera(dx, dy);
        } else if (e.deltaX !== 0) {
          this.spherical.theta += dx * 0.008;
          this.spherical.phi = Math.max(
            0.01,
            Math.min(Math.PI - 0.01, this.spherical.phi + dy * 0.008),
          );
        } else {
          this.spherical.radius = Math.max(
            1,
            Math.min(this.maxRadius(), this.spherical.radius * Math.pow(1.0015, -dy)),
          );
        }
        this.updateCamera();
      },
    });

    this.resizeObs = new ResizeObserver(() => this.onResize());
    this.resizeObs.observe(this.host);
  }
  private resizeObs: ResizeObserver | null = null;
  private offSketchStyle: (() => void) | null = null;
  private detachGestures: (() => void) | null = null;

  private onKey = (e: KeyboardEvent): void => {
    if (isEditableTarget(e)) return; // don't finish a sketch while the user is typing in the agent composer
    // Escape abandons a component drag in flight, before it ever reaches a document.
    if (e.key === "Escape" && this.planarDrag) {
      this.endPlanarDrag(false);
      this.suppressClick = false;
      this.leftDown = false;
      return;
    }
    if (!this.sketch.active) return;
    // A digit after a shape's first point opens its value boxes, the digit in the first.
    if (!this.typedEl && !e.ctrlKey && !e.metaKey && !e.altKey && /^[0-9.]$/.test(e.key) && this.typedAnchor()) {
      e.preventDefault();
      this.openTyped(e.key);
      return;
    }
    if (e.key === "Escape" && this.store.getState().includeEdgesPicking) this.store.getState().setIncludeEdgesPicking(false);
    if (e.key === "Escape" && this.store.getState().intersectFacesPicking) this.store.getState().setIntersectFacesPicking(false);
    if (e.key === "Escape" || e.key === "Enter") this.finishChain();
  };

  /** The point a draw tool's value boxes measure from: its first point, or a line's last; null when none is down. */
  private typedAnchor(): Vec2 | null {
    const tool = this.sketch.tool;
    if (!isTypedTool(tool)) return null;
    if (tool === "line") {
      const last = this.chain.length ? this.sketch.sketch?.points[this.chain[this.chain.length - 1]!] : null;
      return last ? [last.x, last.y] : null;
    }
    if (tool === "slot") return this.slotPts.length === 1 ? this.slotPts[0]! : null;
    return this.pendingStart;
  }

  private openTyped(first: string): void {
    const tool = this.sketch.tool;
    if (!isTypedTool(tool)) return;
    const el = document.createElement("div");
    el.className = "threed-sketch-values";
    const chip = sketchStyle().chip;
    el.style.cssText =
      "position:fixed;z-index:22;display:flex;gap:4px;padding:3px;" +
      (chip ? `border-radius:${chip.radius};background:${chip.background};border:${chip.border};` : "border-radius:5px;background:rgba(20,24,32,0.92);");
    this.typedInputs = typedBoxes(tool).map((box, i) => {
      const input = document.createElement("input");
      input.type = "text";
      input.inputMode = "decimal";
      input.spellcheck = false;
      input.className = "threed-sketch-value";
      input.dataset.typedBox = box.key;
      // Symbols, not words, like the readout beside the cursor (see syncSketchHud).
      input.placeholder = TYPED_SYMBOL[box.key] ?? box.key;
      input.setAttribute("aria-label", TYPED_SYMBOL[box.key] ?? box.key);
      input.style.cssText = chip
        ? `width:64px;font:${chip.font};color:${chip.color};background:transparent;border:${chip.border};border-radius:${chip.radius};padding:2px 4px;`
        : "width:64px;font:11px ui-monospace,monospace;color:#e6edf6;background:#0d1117;border:1px solid #3b4252;border-radius:3px;padding:2px 4px;";
      if (i === 0) input.value = first;
      input.addEventListener("input", () => this.refreshSketchPreview());
      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Tab") {
          e.preventDefault();
          const n = this.typedInputs.length;
          this.typedInputs[(i + (e.shiftKey ? n - 1 : 1)) % n]!.input.focus();
          this.typedInputs[(i + (e.shiftKey ? n - 1 : 1)) % n]!.input.select();
        } else if (e.key === "Enter") {
          e.preventDefault();
          this.commitTyped();
        } else if (e.key === "Escape") {
          e.preventDefault();
          this.closeTyped();
          this.refreshSketchPreview();
        }
      });
      el.appendChild(input);
      return { box, input };
    });
    document.body.appendChild(el);
    this.typedEl = el;
    this.placeTyped();
    const input = this.typedInputs[0]!.input;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    this.refreshSketchPreview();
  }

  private placeTyped(): void {
    const el = this.typedEl;
    const at = this.hoverClient;
    if (!el) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const x = at?.x ?? rect.left + rect.width / 2;
    const y = at?.y ?? rect.top + rect.height / 2;
    el.style.left = `${Math.min(x + 14, window.innerWidth - el.offsetWidth - 4)}px`;
    el.style.top = `${Math.min(y + 34, window.innerHeight - el.offsetHeight - 4)}px`;
  }

  private closeTyped(): void {
    this.typedEl?.remove();
    this.typedEl = null;
    this.typedInputs = [];
  }

  /** The boxes' values in stored units, with the text of each that is an expression (kept with its dimension). */
  private typedValues(): { values: TypedValues; texts: Record<string, string> } {
    const values: TypedValues = {};
    const texts: Record<string, string> = {};
    const doc = this.store.getState().doc;
    for (const { box, input } of this.typedInputs) {
      const text = input.value.trim();
      if (!text) continue;
      const read = readTyped(doc, text);
      if ("problem" in read) {
        input.setAttribute("aria-invalid", "true");
        input.title = read.problem;
        continue;
      }
      input.removeAttribute("aria-invalid");
      input.title = "";
      let v = read.value;
      if (box.angle && isPlainNumber(text)) v = (v * Math.PI) / 180;
      if (box.count) v = Math.round(v);
      if (!Number.isFinite(v) || (!box.angle && v <= 0) || (box.count && v < 3)) continue;
      values[box.key] = v;
      if (read.expression && !box.angle && !box.count) texts[box.key] = text;
    }
    return { values, texts };
  }

  /** Where the typed values put the shape's second point now; null when no boxes are open. */
  private typedHover(): Vec2 | null {
    const anchor = this.typedEl ? this.typedAnchor() : null;
    const tool = this.sketch.tool;
    if (!anchor || !isTypedTool(tool)) return null;
    return typedEnd(tool, anchor, this.hoverUV ?? [anchor[0] + 1, anchor[1]], this.typedValues().values);
  }

  /** Enter in a box: place the shape at the typed sizes, then hold each typed size with its dimension. */
  private commitTyped(): void {
    const tool = this.sketch.tool;
    const anchor = this.typedAnchor();
    const sketchId = this.store.getState().activeSketch;
    if (!anchor || !isTypedTool(tool) || !sketchId) return;
    const { values, texts } = this.typedValues();
    const end = typedEnd(tool, anchor, this.hoverUV ?? [anchor[0] + 1, anchor[1]], values);
    const current = () => {
      const f = this.store.getState().doc.features[sketchId];
      return f?.type === "sketch" ? f.sketch : null;
    };
    const before = new Set(current()?.segmentOrder ?? []);
    this.closeTyped();
    if (tool === "line") this.lineClick(end, 0);
    else if (tool === "rectangle") this.rectClick(end);
    else if (tool === "circle") this.circleClick(end);
    else if (tool === "polygon") this.polygonClick(end, values.sides);
    else if (values.width != null) {
      const a = this.slotPts[0]!;
      this.slotPts = [];
      this.store.getState().updateActiveSketch((s) => void insertSlotShape(s, a, end, values.width! / 2));
    } else this.slotClick(end);
    const after = current();
    if (after) {
      const added = after.segmentOrder.filter((id) => !before.has(id));
      const store = this.store.getState();
      for (const d of typedDimensions(tool, after, added, values)) {
        const had = new Set(current()?.constraintOrder ?? []);
        if (!store.insertSketchConstraint(d.kind, d.entities, d.value)) continue;
        const cid = current()?.constraintOrder.find((c) => !had.has(c));
        if (cid && texts[d.box]) store.setSketchDimensionText(cid, texts[d.box]!);
      }
      const axis = tool === "line" ? typedAxis(values.angle) : null;
      const line = added.find((id) => after.segments[id]?.type === "line");
      const held = line && Object.values(current()?.constraints ?? {}).some((c) => (c.kind === "horizontal" || c.kind === "vertical") && c.entities[0] === line);
      if (axis && line && !held) store.insertSketchConstraint(axis, [line]);
    }
    this.refreshSketchInteract();
  }

  // Track Alt for copy-on-drag (fires on both keydown and keyup).
  private onModKey = (e: KeyboardEvent): void => {
    this.copyKeyDown = e.altKey;
  };

  private panCamera(dx: number, dy: number): void {
    const panScale = this.spherical.radius * 0.0015;
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    this.activeCamera.matrixWorld.extractBasis(right, up, new THREE.Vector3());
    this.target.addScaledVector(right, -dx * panScale);
    this.target.addScaledVector(up, dy * panScale);
  }

  private updateCamera(): void {
    const { radius, theta, phi } = this.spherical;
    const [x, y, z] = orbitOffset(radius, theta, phi);
    const pos = new THREE.Vector3(this.target.x + x, this.target.y + y, this.target.z + z);
    this.camera.position.copy(pos);
    this.camera.lookAt(this.target);
    // An interior seen from above shows its rooms: what is above the view's cut is not drawn while the eye is above it
    // (`view.cut_mm`, world/view.js cutAt; the simulation editor's scene view cuts by the same rule).
    const cut = cutAt((this.store.getState().doc as { view?: { cut_mm?: number } }).view, [pos.x, pos.y, pos.z]);
    if (cut === null) {
      if (this.renderer.clippingPlanes.length) this.renderer.clippingPlanes = [];
    } else if (this.renderer.clippingPlanes[0]?.constant !== cut) this.renderer.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, 0, -1), cut)];
    // The near plane follows the orbit, so the depth buffer keeps its precision at the target: a near plane of 0.1 mm
    // seen from 3 m left the depth there too coarse for the occlusion's normals (./studioAO), which it drew as speckle.
    this.camera.near = Math.max(0.1, radius * 1e-3);
    // Kilometres of ground: a ridge 40 km away is drawn too.
    if (this.terrain) this.camera.far = this.terrain.farMm() * 1.5;
    this.camera.updateProjectionMatrix();
    // Keep the ortho camera coincident, with a frustum sized to the orbit radius.
    this.orthoCamera.position.copy(pos);
    this.orthoCamera.up.copy(this.camera.up);
    this.orthoCamera.lookAt(this.target);
    const aspect = (this.host.clientWidth || 1) / (this.host.clientHeight || 1);
    const half = radius * 0.55;
    this.orthoCamera.left = -half * aspect;
    this.orthoCamera.right = half * aspect;
    this.orthoCamera.top = half;
    this.orthoCamera.bottom = -half;
    this.orthoCamera.updateProjectionMatrix();
    for (const cb of this.cameraSubs) {
      try { cb(); } catch { /* isolate listener */ }
    }
  }

  setAutoRotate(enabled: boolean): void {
    this.autoRotate = enabled;
  }

  /** How far the camera may orbit out (mm): a design's 50 m, or the streamed ground's range. */
  private maxRadius(): number {
    return this.terrain ? this.terrain.farMm() : 50000;
  }

  /**
   * Stream the ground of a georeferenced document (`environment.georeference`), or stop. A place that changes starts
   * a new layer: tiles are placed in the frame of the origin, so a new origin is new ground. A camera still at a
   * design's scale goes up to see the ground, 3 km out over the origin.
   */
  /** The wind over the streamed ground's water (m/s): its roughness follows it. Kept for the next ground. */
  setGroundWind(speedMps: number, from: string, toward: [number, number]): void {
    this.groundWind = { speedMps, from, toward };
    this.terrain?.setWind(speedMps, from, toward);
    this.photoreal?.setCloudWind(...windVector(speedMps, toward));
  }

  /** The hour's cloud cover over the streamed ground's sky (the weather stream's). Kept for the next ground. */
  setGroundClouds(cover: CloudCover | null): void {
    this.groundClouds = cover;
    this.photoreal?.setClouds(cover);
  }

  setGround(geo: GeoReference | null, solar: EnvironmentSolar | null = null, placed: { captures: readonly PlacedCaptureRef[]; readRef: ReadRef } = { captures: [], readRef: async () => null }): void {
    const same = (a: GeoReference | null | undefined, b: GeoReference | null) => JSON.stringify(a?.origin ?? null) === JSON.stringify(b?.origin ?? null);
    const solarKey = JSON.stringify([solar ?? null, placed.captures]);
    if (same(this.terrain?.geo, geo) && this.groundSolar === solarKey) return;
    this.groundSolar = solarKey;
    if (this.photoreal) {
      this.scene.remove(this.photoreal.group);
      this.photoreal.dispose();
      this.photoreal = null;
    }
    if (this.terrain) {
      this.scene.remove(this.terrain.group);
      this.terrain.dispose();
      this.terrain = null;
    }
    if (this.tracks) {
      this.scene.remove(this.tracks.group);
      this.tracks.dispose();
      this.tracks = null;
    }
    this.dropFlights();
    this.ride?.dispose();
    this.ride = null;
    window.removeEventListener("commandagi:viewer-flight", this.onFlight);
    this.flightRun = null;
    if (geo) {
      window.addEventListener("commandagi:viewer-flight", this.onFlight);
      const terrain = new TerrainLayer(geo, this.host);
      terrain.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
      terrain.setWind(this.groundWind.speedMps, this.groundWind.from, this.groundWind.toward);
      // The water stands at the tide of the document's instant, else now (a replay's clock does not move it: a tile is drawn at one level).
      const named = solar?.instantUtc ? Date.parse(solar.instantUtc) : NaN;
      terrain.setTide(Number.isFinite(named) ? named : Date.now());
      this.terrain = terrain;
      this.scene.add(terrain.group);
      this.tracks = new TrackLayer(geo, this.host, (lat, lon) => terrain.heightAt(lat, lon));
      this.scene.add(this.tracks.group);
      this.tracks.showReplay(this.trackReplay);
      this.startFlights();
      this.photoreal = new PhotorealGround(geo, this.host, terrain, this.scene, this.renderer, solar, placed, { cascades: this.budget.sunCascades, mapSize: this.budget.sunShadowMapSize, footMapSize: this.budget.footMapSize, qualityStep: this.budget.tier === "small" ? 2 : 0, pixelsChanged: () => this.onResize(), treePictureScale: this.budget.treePictureScale, cloudSteps: this.budget.cloudSteps });
      this.photoreal.setClouds(this.groundClouds);
      this.photoreal.setCloudWind(...windVector(this.groundWind.speedMps, this.groundWind.toward));
      this.scene.add(this.photoreal.group);
      for (const id of this.worldLayersOff) this.applyWorldLayer(id);
      this.terrain.setContact(this.groundContact());
      this.ride = new RideCameraLayer(geo, this.host, {
        readCamera: () => {
          const o = orbitOffset(this.spherical.radius, this.spherical.theta, this.spherical.phi);
          return { eye: [this.target.x + o[0], this.target.y + o[1], this.target.z + o[2]], look: [this.target.x, this.target.y, this.target.z] };
        },
        writeCamera: (eye, look) => this.pointCamera(eye, look),
        track: (id) => this.tracks?.subject(id) ?? this.flights?.subject(id),
        pathAhead: (id) => this.tracks?.pathAhead(id) ?? [],
        body: (id) => this.bodySubject(id),
        bodies: () => this.bodyIds(),
        groundAt: (lat, lon) => terrain.heightAt(lat, lon),
        hideMarker: (id) => this.tracks?.hideMarker(id),
        // The frame an agent's ride or fly_to is answered with: a JPEG keeps a tool's answer to a few hundred kB.
        frame: () => {
          this.drawFrame();
          return this.renderer.domElement.toDataURL("image/jpeg", 0.85);
        },
        exposureSettled: () => this.photoreal?.exposureSettled() ?? true,
      });
      if (this.spherical.radius < 1e5) {
        this.target.set(0, 0, 0);
        this.spherical.radius = 3e6;
        this.spherical.phi = 1.0;
      }
    } else {
      this.camera.near = 0.1;
      this.camera.far = 100000;
      this.camera.updateProjectionMatrix();
      this.spherical.radius = Math.min(this.spherical.radius, 50000);
    }
    this.updateCamera();
    // The bodies' looks and edges follow the ground: a photograph over the Matrix, a drawing in the studio.
    this.applyDisplay();
  }

  /**
   * The status bar's values over a georeferenced ground (./matrixStatus), or null for a design in an abstract box. All
   * from what the view holds: the camera, the terrain's tiles and photos, the ground's and the tracks' records.
   */
  matrixStatus(): MatrixStatus | null {
    const terrain = this.terrain;
    if (!terrain) return null;
    const canvas = this.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    const p = this.statusPointer;
    const inside = p && p.x >= rect.left && p.x <= rect.right && p.y >= rect.top && p.y <= rect.bottom;
    const ndc = inside && rect.width > 0 && rect.height > 0 ? new THREE.Vector2(((p.x - rect.left) / rect.width) * 2 - 1, -((p.y - rect.top) / rect.height) * 2 + 1) : new THREE.Vector2(0, 0);
    this.camera.updateMatrixWorld();
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const now = performance.now();
    const imagery = terrain.imageryCredits();
    if (now - this.statusCredits.at > 1000) this.statusCredits = { at: now, credits: this.layerCredits(imagery.by) };
    return matrixStatus({
      geo: terrain.geo,
      // The scene is in millimetres; the ground's frame in metres.
      eye: [ray.ray.origin.x / 1000, ray.ray.origin.y / 1000, ray.ray.origin.z / 1000],
      ray: [ray.ray.direction.x, ray.ray.direction.y, ray.ray.direction.z],
      at: inside ? "pointer" : "centre",
      vfovRad: (this.camera.fov * Math.PI) / 180,
      viewPx: rect.height || this.host.clientHeight || 800,
      heightAt: (lat, lon) => terrain.heightAt(lat, lon),
      imageryAt: (lat, lon) => terrain.imageryAt(lat, lon),
      imageryMixed: imagery.mixed,
      credits: this.statusCredits.credits,
      logos: imagery.logos,
      reality: statusReality({ simulating: this.simWorld !== null, runReality: this.unitFrame?.reality ?? null, replaying: this.tracks?.replayingNow() ?? false }),
    });
  }

  /** Each drawn layer's source, licence and credit: the imagery by source and date, the ground's other layers, the tracks. */
  private layerCredits(imagery: ReadonlyArray<{ source: string; licence: string; attribution: string; date?: string }>): StatusCredit[] {
    const out: StatusCredit[] = imagery.map((r) => ({ layer: "imagery", source: r.source, licence: r.licence, attribution: r.attribution, ...(r.date ? { date: r.date } : {}) }));
    for (const l of this.photoreal?.stats().layers ?? [])
      if (l.layer !== "imagery" && l.tiles.ready > 0) out.push({ layer: l.layer, source: l.source, licence: l.licence, attribution: l.attribution });
    out.push(...(this.tracks?.credits() ?? []));
    return out;
  }

  /** Where the units' models are read (the host's `designRuns.model`), or none: no unit is drawn. */
  setUnitSource(source: UnitModelSource | null): void {
    this.unitSource = source;
    this.unitLayer?.dispose();
    if (this.unitLayer) this.scene.remove(this.unitLayer.group);
    this.unitLayer = source ? new UnitLayer(this.host, source, () => this.unitsDrawn()) : null;
    if (!this.unitLayer) return;
    this.scene.add(this.unitLayer.group);
    this.unitLayer.setUnits(this.unitList);
    this.unitLayer.setFrame(this.unitFrame);
    this.unitLayer.setLive(this.peopleIds());
  }

  /** The units drawn as people (the live world's, else those standing before Play, and the units that are people), which the unit layer leaves out. */
  private peopleIds(): Set<string> {
    const scene = this.simWorld && this.personLayer ? this.personLayer.ids : this.restPeople?.ids ?? new Set<string>();
    return new Set([...scene, ...(this.unitPeople?.ids ?? [])]);
  }

  /**
   * The design's units that are people and that its scene does not place (`unitLayer.personUnits`): each drawn as its
   * definition's skinned model in its look (the definition's palette by its id when the unit gives none: the same
   * person every time), standing where the unit stands. The live world does not move them, so they stay in Play.
   */
  private syncUnitPeople(units: readonly DrawnUnit[], sceneIds: ReadonlySet<string | undefined>, models: Map<string, PersonModel>): void {
    const people = units.filter((u) => !sceneIds.has(u.id) && models.has(u.device)).map((u) => {
      const m = u.matrix;
      return { id: u.id, device: u.device, at: [m[12]! / 1000, m[13]! / 1000, m[14]! / 1000], yaw: Math.atan2(m[1]!, m[0]!) };
    });
    const key = JSON.stringify(people);
    if (key === this.unitPeopleKey) return;
    this.unitPeopleKey = key;
    if (this.unitPeople) {
      this.scene.remove(this.unitPeople.group);
      this.unitPeople.dispose();
      this.unitPeople = null;
    }
    if (!people.length) return;
    try {
      const placed = placeBodyRobots({ robots: people }, Object.fromEntries([...models].map(([ref, m]) => [ref, m.definition])));
      const layer = new PersonLayer(placed.people.map((p) => ({ id: p.id, device: p.device, look: p.look, at: p.at, yaw: p.yaw, carried: [...p.carried], cloths: p.cloths, strands: p.strands })), (placed.scene as { bodies?: { id: string; at?: number[]; rot?: number[] }[] }).bodies ?? [], models);
      if (layer.problems.length) console.warn("[viewport] people not drawn:", layer.problems.join("; "));
      this.unitPeople = layer;
      this.scene.add(layer.group);
    } catch (e) {
      console.warn("[viewport] people not drawn:", (e as Error)?.message ?? e);
    }
  }

  /** The units drawn when the camera was last framed (their names): a unit's arrival frames a camera nobody moved. */
  private lastUnitSig = "";
  /**
   * The unit layer drew a unit, or posed one. A factory is mostly units (the machine library's machines), which read
   * after the document's own bodies: each arrival re-frames a camera nobody moved, as a linked part's does.
   */
  private unitsDrawn(): void {
    this.fitShadow();
    // A unit whose definition turned out to be a person's is drawn as one (syncUnitPeople). syncRestPeople hides the
    // unit's own model (setLive), which tells this method again: once is enough.
    if (!this.syncingPeople && (this.unitLayer?.personUnits().length || this.unitPeople)) {
      this.syncingPeople = true;
      try {
        this.syncRestPeople();
      } finally {
        this.syncingPeople = false;
      }
    }
    const sig = (this.unitLayer?.group.children ?? []).map((c) => c.name).join(",");
    if (shouldAutoFrame({ contentChanged: sig !== this.lastUnitSig, hasContent: sig.length > 0, movedByPerson: this.movedByPerson })) {
      this.lastUnitSig = sig;
      if (!this.openOnView()) this.fit();
    }
  }

  /** The design's units (./designUnits), drawn in their placed pose until a run's frame moves them. */
  /** The light of a lit interior, the design's and its placed documents' (none: the studio's key light). */
  setInteriorLighting(list: readonly import("@commandagi/3d-core/interior-lighting").PlacedLighting[]): void {
    if (!list.length) {
      if (this.interior) {
        this.interior.dispose();
        this.interior = null;
        this.designLights.visible = true;
        this.scene.environment = (this.hallLit ? this.hallEnv?.texture : this.studioEnv?.texture) ?? null;
        this.sketchGroup.visible = this.sketchesShown();
      }
      return;
    }
    this.interior ??= new InteriorView(this.renderer, this.budget, {
      casters: () => [this.bodyGroup, this.meshBodyGroup, this.batches.group, ...(this.unitLayer ? [this.unitLayer.group] : [])],
      bodyMeshes: (id) => this.bodies.filter((b) => b.bodyId === id).map((b) => b.mesh),
      overlays: () => [this.grid, this.axes, this.backdrop.root, this.stage.group],
      syncBatches: () => this.batches.sync(),
      host: this.host,
      camera: this.camera,
      setOrbit: (eye, at) => {
        this.target.set(at[0], at[1], at[2]);
        const d = new THREE.Vector3(eye[0] - at[0], eye[1] - at[1], eye[2] - at[2]), r = d.length();
        this.spherical = { ...this.spherical, radius: r, theta: Math.atan2(d.y, d.x), phi: Math.acos(Math.max(-1, Math.min(1, d.z / r))) };
        this.updateCamera();
      },
      orbitCentre: () => [this.target.x, this.target.y, this.target.z],
      units: () => this.unitLayer?.group ?? null,
      readRef: () => this.store.hostBridge.get()?.readRef ?? null,
    });
    this.interior.setLighting(list);
    this.sketchGroup.visible = this.sketchesShown();
  }

  setUnits(units: readonly DrawnUnit[]): void {
    this.unitList = units;
    this.unitLayer?.setUnits(units);
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** The open run's frame (`runFrame`), or null. */
  setUnitFrame(frame: UnitFrame | null): void {
    this.unitFrame = frame;
    this.unitLayer?.setFrame(frame);
    if (frame) {
      this.trajectoryLayer?.appendLiveFrame(frame.fields, frame.row);
    } else {
      this.trajectoryLayer?.clear();
    }
    this.runPlant(frame);
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** Where the flight layer reads the runs beside the document (the host's `designRuns`), or none. */
  setFlightSource(source: FlightSource | null): void {
    if (source === this.flightSource) return;
    this.flightSource = source;
    this.dropFlights();
    this.startFlights();
  }

  /** The run the replay shows the aircraft of, at one frame; null: only the runs still being written. */
  setFlightReplay(replay: FlightReplay | null): void {
    this.flightReplay = replay;
    this.flights?.setReplay(replay);
  }

  private startFlights(): void {
    const terrain = this.terrain;
    if (!terrain || !this.flightSource || this.flights) return;
    this.flights = new FlightLayer(terrain.geo, this.host, (lat, lon) => terrain.heightAt(lat, lon), this.flightSource);
    this.flights.setReplay(this.flightReplay);
    this.scene.add(this.flights.group);
  }

  private dropFlights(): void {
    if (!this.flights) return;
    this.scene.remove(this.flights.group);
    this.flights.dispose();
    this.flights = null;
  }

  /** Once a frame on a recorded flight: the eye at the flight's clock, looking along its travel; at the end it stops. */
  private stepFlight(nowMs: number): void {
    const run = this.flightRun;
    if (!run) return;
    const tS = (nowMs - run.startMs) / 1000;
    const end = run.path[run.path.length - 1]!.tS;
    const cam = flightCamera(run.path, Math.min(tS, end));
    const eye = cam.position.map((v) => v * 1000) as [number, number, number];
    const look = cam.position.map((v, i) => (v + cam.forward[i]! * 1000) * 1000) as [number, number, number];
    this.pointCamera(eye, look);
    this.host.dataset.flight = JSON.stringify({ tS: Math.round(tS * 100) / 100, endS: end, done: tS >= end });
    if (tS >= end) {
      this.flightRun = null;
      this.terrain?.setFlight(null, nowMs);
    }
  }

  /** Put the orbit camera on an eye and a point to look at (mm): the ride camera's way in. */
  private pointCamera(eye: readonly [number, number, number], look: readonly [number, number, number]): void {
    const dx = eye[0] - look[0], dy = eye[1] - look[1], dz = eye[2] - look[2];
    const radius = Math.hypot(dx, dy, dz) || 1;
    this.target.set(look[0], look[1], look[2]);
    this.spherical.radius = radius;
    this.spherical.theta = Math.atan2(dy, dx);
    this.spherical.phi = Math.acos(Math.max(-1, Math.min(1, dz / radius)));
    this.updateCamera();
  }

  /** The ids of the robots and units a camera can ride: each body group child, by feature id or name. */
  /**
   * The Matrix's ground round a walker (./matrixGround): the drawn terrain and buildings round `centre` (ENU m) as the
   * scene's fixed bodies, for walk mode's `ground` command. Null for a document that is not georeferenced.
   */
  matrixGroundPatch(centre: readonly number[]): MatrixGroundPatch | null {
    return this.terrain ? matrixGroundPatch({ geo: this.terrain.geo, terrain: this.terrain, photoreal: this.photoreal }, centre) : null;
  }
  /** The same, following a walker: `follow(walker, now)` gives the next patch to send when one is due. */
  readonly matrixGround = new MatrixGroundFollower(() => (this.terrain ? { geo: this.terrain.geo, terrain: this.terrain, photoreal: this.photoreal } : null));

  private bodyIds(): string[] {
    const ids = new Set<string>();
    for (const g of [this.bodyGroup, this.meshBodyGroup])
      for (const o of g.children) {
        const id = rideId(o);
        if (id) ids.add(id);
      }
    return [...ids];
  }

  /**
   * A robot or unit of the document as a ride camera sees it, by feature id or name: its centre and size (metres of the
   * document's frame), and the way its +Y axis points as its heading. A body has no mark: it is the document's own.
   */
  private bodySubject(id: string): RideSubject | undefined {
    let found: THREE.Object3D | undefined;
    for (const g of [this.bodyGroup, this.meshBodyGroup]) {
      g.traverse((o) => {
        if (!found && rideId(o) === id) found = o;
      });
    }
    if (!found) return undefined;
    const box = new THREE.Box3().setFromObject(found);
    if (box.isEmpty()) return undefined;
    const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    const fwd = new THREE.Vector3(0, 1, 0).applyQuaternion(found.getWorldQuaternion(new THREE.Quaternion()));
    return { id, enu: [c.x / 1000, c.y / 1000, c.z / 1000], headingDeg: ((Math.atan2(fwd.x, fwd.y) * 180) / Math.PI + 360) % 360, sizeM: Math.max(size.x, size.y, size.z) / 1000 };
  }

  setView(view: ThreeDViewName): void {
    Object.assign(this.spherical, VIEW_PRESETS[view]);
    this.updateCamera();
  }

  lookAtSketch(): void {
    const frame = this.sketch.frame;
    if (!this.sketch.active || !frame) return;
    const [nx, ny, nz] = frame.n;
    // Straight down an axis the orbit's angles are singular: a hair off keeps the view's up direction defined.
    this.spherical.phi = Math.min(Math.PI - 0.01, Math.max(0.01, Math.acos(Math.max(-1, Math.min(1, nz)))));
    this.spherical.theta = Math.hypot(nx, ny) < 1e-9 ? -Math.PI * 0.5 : Math.atan2(ny, nx);
    // The sketch's own extent in the middle, filling about two thirds of the view; an empty sketch, its plane's origin.
    const sk = this.sketch.sketch;
    const pts = sk ? sk.pointOrder.map((id) => sk.points[id]).filter((p): p is NonNullable<typeof p> => !!p) : [];
    if (pts.length) {
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      const c = pointFromPlane(frame, [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]);
      this.target.set(c[0], c[1], c[2]);
      const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 10);
      this.spherical.radius = Math.min(this.maxRadius(), span * 2);
    } else this.target.set(frame.origin[0], frame.origin[1], frame.origin[2]);
    this.movedByPerson = true;
    this.updateCamera();
  }

  getCameraState(): CameraState {
    return {
      target: [this.target.x, this.target.y, this.target.z],
      radius: this.spherical.radius,
      theta: this.spherical.theta,
      phi: this.spherical.phi,
    };
  }

  applyCameraState(s: CameraState): void {
    this.movedByPerson = true;
    // A camera put on a document before its first draw (a file opened again where its camera was) is that document's:
    // its first draw does not frame it away.
    this.lastFitDoc = this.store.getState().rebuildResult?.doc?.id ?? this.store.getState().doc.id ?? this.lastFitDoc;
    this.target.set(s.target[0], s.target[1], s.target[2]);
    this.spherical.radius = s.radius;
    this.spherical.theta = s.theta;
    this.spherical.phi = s.phi;
    this.updateCamera();
  }

  /**
   * Frame everything drawn: solids, mesh bodies (linked STL/GLB parts among them), the design's units, captured/volumetric
   * primitives, static sketches and the annotations (anchors, labels, leaders), from the distance at which
   * all of it fits this pane's field of view (./cameraFit). The camera is the person's again only after
   * they move it: Fit also re-arms re-framing when more geometry arrives.
   */
  fit(): void {
    const box = new THREE.Box3();
    this.bodyGroup.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) box.expandByObject(o);
    });
    // Include mesh bodies + captured/volumetric primitives so an imported splat/volume/skeleton (with no
    // B-rep body) still frames on open.
    // The design's units (its machines, its robots) are drawn as their models: a factory of units frames on them.
    for (const g of [this.meshBodyGroup, this.extraGroup, this.sketchGroup, ...(this.unitLayer ? [this.unitLayer.group] : [])]) {
      g.traverse((o) => {
        const any = o as THREE.Object3D & {
          isMesh?: boolean;
          isPoints?: boolean;
          isLineSegments?: boolean;
          isLine?: boolean;
        };
        if (any.isMesh || any.isPoints || any.isLineSegments || any.isLine) box.expandByObject(o);
      });
    }
    const drawn: Bounds | null = box.isEmpty()
      ? null
      : { min: box.min.toArray() as Bounds["min"], max: box.max.toArray() as Bounds["max"] };
    const pose = framePose(unionBounds(drawn, boundsOf(this.annotationPoints)), {
      fovDeg: this.camera.fov,
      aspect: (this.host.clientWidth || 1) / (this.host.clientHeight || 1),
    });
    this.target.set(...pose.target);
    this.spherical.radius = pose.radius;
    this.movedByPerson = false;
    this.updateCamera();
  }

  /** Stand the camera where the document's `view` camera says (./standardViews viewOrbit); false when it says nowhere. */
  private openOnView(): boolean {
    const orbit = viewOrbit((this.store.getState().doc as { view?: Parameters<typeof viewOrbit>[0] }).view);
    if (!orbit) return false;
    this.target.set(...orbit.target);
    this.spherical = { ...this.spherical, radius: orbit.radius, theta: orbit.theta, phi: orbit.phi };
    this.movedByPerson = false;
    this.updateCamera();
    return true;
  }

  // ── Nav-cube / drawing-export support ────────────────────────────────────────────
  // Orbit by a pixel delta (the nav cube drags the camera exactly like a right-drag in the canvas).
  orbitBy(dxPx: number, dyPx: number): void {
    this.movedByPerson = true;
    this.spherical.theta -= dxPx * 0.01;
    this.spherical.phi = Math.max(0.01, Math.min(Math.PI - 0.01, this.spherical.phi - dyPx * 0.01));
    this.updateCamera();
  }

  // A CSS `matrix3d(...)` that orients a world-axis-labelled cube to match what the camera sees.
  // T = diag(1,-1,1) · R_view : the world→view rotation with the Y row negated (CSS Y points down).
  getNavCubeMatrix(): string {
    this.camera.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(this.camera.matrixWorld).invert();
    const e = inv.elements; // column-major
    return `matrix3d(${e[0]},${-e[1]},${e[2]},0,${e[4]},${-e[5]},${e[6]},0,${e[8]},${-e[9]},${e[10]},0,0,0,0,1)`;
  }

  // The same rotation as a 3×3 (CSS conventions), flat column-major: [c0x,c0y,c0z, c1x,c1y,c1z, ...].
  // Lets the nav cube project a face's outward direction to a screen offset so labels can be drawn as
  // upright billboards (always readable) instead of being baked into — and rotated by — the cube.
  getNavCubeColumns(): number[] {
    this.camera.updateMatrixWorld(true);
    return navCubeColumns(new THREE.Matrix4().copy(this.camera.matrixWorld).invert().elements);
  }

  // The camera's frame in the standard views' sense (toward the camera, and up), for a drawing of the current view.
  getViewVectors(): { toViewer: [number, number, number]; up: [number, number, number] } {
    this.camera.updateMatrixWorld(true);
    const e = this.camera.matrixWorld.elements;
    // The camera looks down its local −Z, so its local +Z points at the camera; up is its local +Y (columns of matrixWorld).
    return { toViewer: [e[8], e[9], e[10]], up: [e[4], e[5], e[6]] };
  }

  /** Where a world point is drawn, in pixels from the viewport's top left; null behind the camera. */
  screenOf(p: Vec3): { x: number; y: number } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const host = this.host.getBoundingClientRect();
    const v = new THREE.Vector3(p[0], p[1], p[2]).project(this.activeCamera);
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || v.z > 1 || v.z < -1) return null;
    return { x: (v.x * 0.5 + 0.5) * rect.width + rect.left - host.left, y: (-v.y * 0.5 + 0.5) * rect.height + rect.top - host.top };
  }

  /** The world point under the cursor on the plane through `through` that faces the camera (a handle's drag plane). */
  pointOnViewPlane(clientX: number, clientY: number, through: Vec3): Vec3 | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.activeCamera);
    const n = new THREE.Vector3();
    this.activeCamera.getWorldDirection(n);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, new THREE.Vector3(through[0], through[1], through[2]));
    const hit = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(plane, hit) ? [hit.x, hit.y, hit.z] : null;
  }

  rideables(): Rideable[] {
    if (!this.ride) return [];
    const flights = (this.flights?.rideables() ?? []).map((s) => ({ id: s.id, kind: "aircraft" as const, timing: "simulated" as const, ...(s.source ? { source: s.source } : {}) }));
    return [...(this.tracks?.rideables() ?? []), ...flights, ...this.bodyIds().map((id) => ({ id, kind: "body" as const }))];
  }

  riding(): { target: string; view: "chase" | "cockpit" | "orbit" } | null {
    return this.ride?.riding() ?? null;
  }

  // Snapshot the current frame as a PNG data URL (preserveDrawingBuffer is on, so this is exact).
  capturePng(): string {
    this.drawFrame();
    return this.renderer.domElement.toDataURL("image/png");
  }

  private onResize(): void {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h);
    this.studioAO?.setSize();
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // Fat sketch lines need the live pixel resolution to keep their widths correct after a resize.
    this.renderer.getSize(this.lineRes);
    for (const m of this.sketchLineMats) m.resolution.copy(this.lineRes);
    for (const m of this.previewLineMats) m.resolution.copy(this.lineRes);
    for (const m of this.staticSketchMats) m.resolution.copy(this.lineRes);
    this.updateCamera();
  }

  // ════════════════════════════ SKELETAL ANIMATION (armature + skinning) ════════════════════════════
  //
  // Bone-visual bookkeeping — octahedron at the head + a head→tail line per bone, rebuilt only when the
  // armature STRUCTURE / bind pose changes (not per frame), then moved each frame by the posed matrices.
  private boneVisuals = new Map<
    string,
    {
      head: THREE.Mesh;
      line: THREE.Line;
      bindHead: [number, number, number];
      bindTail: [number, number, number];
    }
  >();
  private boneVisualSig = "";
  private ragdollLastMs = 0;

  /** (Re)bind skinning targets against the CURRENT meshes + reset the armature visuals. Called from
   *  setResult (a rebuild replaced every mesh, so rest/weight caches are stale). */
  private buildRig(): void {
    this.skinTargets.clear();
    this.rigActive = false;
    this.boneVisualSig = "";
    this.clearGroup(this.boneGroup);
    this.boneVisuals.clear();
    const doc = this.store.getState().doc;
    const skins = doc.skins ?? [];
    if (!skins.length) return;
    // meshBody / subdivBody feature id → its rendered mesh (both land in meshBodyGroup).
    const meshByFeature = new Map<string, THREE.Mesh>();
    for (const child of this.meshBodyGroup.children) {
      const m = child as THREE.Mesh;
      meshByFeature.set(m.userData.meshBodyFeatureId ?? m.userData.bodyId, m);
    }
    for (const skin of skins) {
      const arm = findArmature(doc, skin.armatureId);
      if (!arm || arm.bones.length === 0) continue;
      const mesh = meshByFeature.get(skin.targetFeature);
      if (!mesh) continue; // B-rep bodies aren't skinned yet (unstable vertex order across rebuilds).
      const attr = (mesh.geometry as THREE.BufferGeometry).getAttribute("position") as
        | THREE.BufferAttribute
        | undefined;
      if (!attr) continue;
      const renderRest = new Float32Array(attr.array as Float32Array); // the REST (bind) render buffer
      // A REFINED body is skinned at CAGE resolution and refined afterwards. Capturing `rest` from the
      // geometry — which is what this did unconditionally — would bind the weights to the 218,586-vertex
      // render surface and then low-pass every pose, and stored weights (which are cage-indexed) would
      // not even line up. So the cage rest, when the body has one, is the rest.
      const refinement = mesh.userData.cageRefinement as
        | import("../model/rebuild").MeshBodyRefinement
        | undefined;
      const rest = refinement ? refinement.cageRest : renderRest;
      // Explicit stored weights win; otherwise auto envelope weights against the rest mesh.
      const weights: SkinWeights = skin.weights ?? computeAutoWeights(rest, arm);
      this.skinTargets.set(skin.targetFeature, {
        mesh,
        rest,
        renderRest,
        weights,
        armatureId: skin.armatureId,
        refine: refinement?.refine,
      });
    }
  }

  /** Rebuild the bone octahedra/lines when the armature structure changes; else leave them (moved per frame). */
  private ensureBoneVisuals(arms: Armature[]): void {
    const sig = arms
      .map(
        (a) =>
          a.id +
          "=" +
          a.bones.map((b) => `${b.id}:${b.head.join(",")}>${b.tail.join(",")}`).join(";"),
      )
      .join("|");
    if (sig === this.boneVisualSig) return;
    this.boneVisualSig = sig;
    this.clearGroup(this.boneGroup);
    this.boneVisuals.clear();
    for (const arm of arms) {
      for (const bone of arm.bones) {
        const len =
          Math.hypot(
            bone.tail[0] - bone.head[0],
            bone.tail[1] - bone.head[1],
            bone.tail[2] - bone.head[2],
          ) || 1;
        const r = Math.max(1.5, len * 0.08);
        const headGeo = new THREE.OctahedronGeometry(r);
        const headMat = new THREE.MeshBasicMaterial({
          color: 0x8aa4ff,
          transparent: true,
          opacity: 0.9,
          depthTest: false,
        });
        const head = new THREE.Mesh(headGeo, headMat);
        head.renderOrder = 999;
        head.userData.armatureId = arm.id;
        head.userData.boneId = bone.id;
        const lineGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(bone.head[0], bone.head[1], bone.head[2]),
          new THREE.Vector3(bone.tail[0], bone.tail[1], bone.tail[2]),
        ]);
        const lineMat = new THREE.LineBasicMaterial({
          color: 0x6f8fd6,
          transparent: true,
          opacity: 0.85,
          depthTest: false,
        });
        const line = new THREE.Line(lineGeo, lineMat);
        line.renderOrder = 999;
        line.userData.armatureId = arm.id;
        line.userData.boneId = bone.id;
        this.boneGroup.add(head, line);
        this.boneVisuals.set(bone.id, {
          head,
          line,
          bindHead: [...bone.head],
          bindTail: [...bone.tail],
        });
      }
    }
  }

  /** Move the bone visuals to their POSED positions (M_i · bindHead / bindTail) + highlight the selection. */
  private updateArmatureVisual(
    arm: Armature,
    matrices: Mat4[],
    selectedBoneId: string | null,
  ): void {
    for (let i = 0; i < arm.bones.length; i++) {
      const bone = arm.bones[i];
      const vis = this.boneVisuals.get(bone.id);
      const M = matrices[i];
      if (!vis || !M) continue;
      const h = mat4TransformPoint(M, bone.head);
      const t = mat4TransformPoint(M, bone.tail);
      vis.head.position.set(h[0], h[1], h[2]);
      const lp = (vis.line.geometry as THREE.BufferGeometry).getAttribute(
        "position",
      ) as THREE.BufferAttribute;
      (lp.array as Float32Array).set([h[0], h[1], h[2], t[0], t[1], t[2]]);
      lp.needsUpdate = true;
      const sel = bone.id === selectedBoneId;
      (vis.head.material as THREE.MeshBasicMaterial).color.setHex(sel ? 0xffd34d : 0x8aa4ff);
    }
  }

  /** Per-frame skinning: source the bone pose (ragdoll / timeline / manual) → skin every bound mesh. */
  private tickRig(): void {
    const st = this.store.getState();
    const doc = st.doc;
    this.tickPersonRigs();
    // A person's rig is drawn while it is the selected armature (../model/personRig); the document's always.
    const shownPerson = st.personRigs.find((r) => r.id === st.selectedArmature);
    const arms = [...(doc.armatures ?? []), ...(shownPerson ? [shownPerson.armature] : [])];
    if (arms.length === 0) {
      if (this.rigActive) {
        this.restoreRest();
        this.rigActive = false;
      }
      if (this.boneGroup.children.length) {
        this.clearGroup(this.boneGroup);
        this.boneVisuals.clear();
        this.boneVisualSig = "";
      }
      if (this.ragdollWorlds.size) this.disposeRagdolls();
      return;
    }
    this.ensureBoneVisuals(arms);
    this.boneGroup.visible = true;

    const t = st.animPreview ?? 0;
    const ragdoll = st.ragdollActive;
    const posingAny = ragdoll || st.animPreview != null || Object.keys(st.bonePose).length > 0;
    if (!ragdoll && this.ragdollWorlds.size) this.disposeRagdolls();

    for (const arm of arms) {
      let matrices: Mat4[];
      if (arm === shownPerson?.armature) {
        matrices = this.personMatrices.get(arm.id) ?? skinMatrices(arm, {});
      } else if (ragdoll) {
        matrices = this.stepRagdoll(arm, doc);
      } else {
        const boneIds = new Set(arm.bones.map((b) => b.id));
        const manual: ArmaturePose = {};
        for (const id in st.bonePose) if (boneIds.has(id)) manual[id] = st.bonePose[id];
        const pose: ArmaturePose = { ...sampleArmaturePose(doc.animation, arm.id, t), ...manual };
        matrices = skinMatrices(arm, pose);
      }
      this.updateArmatureVisual(arm, matrices, st.selectedBone?.boneId ?? null);
      if (posingAny) {
        for (const [, tgt] of this.skinTargets) {
          if (tgt.armatureId !== arm.id) continue;
          // SKIN THE CAGE, THEN REFINE — `tgt.rest` is the cage for a refined body, and
          // `posedSkinPositions` is the one place that order is written down. The plan behind `refine` is
          // pure topology built once per (base, level) at rebuild time; this only applies it.
          //
          // `arm` is passed so the refinement can see HOW THE SKELETON MOVED, not just where the skin
          // ended up. A skeleton-anchored detail channel (the makeHuman body's rib cage) needs the same
          // `matrices` that skinned the cage on the line above — hand it any other evaluation of the pose
          // and the relief drifts out from under the surface it belongs to.
          const posed = posedSkinPositions(tgt.rest, tgt.weights, matrices, tgt.refine, arm);
          const attr = (tgt.mesh.geometry as THREE.BufferGeometry).getAttribute(
            "position",
          ) as THREE.BufferAttribute;
          (attr.array as Float32Array).set(posed);
          attr.needsUpdate = true;
          (tgt.mesh.geometry as THREE.BufferGeometry).computeVertexNormals();
        }
      }
    }
    if (posingAny) this.rigActive = true;
    else if (this.rigActive) {
      this.restoreRest();
      this.rigActive = false;
    }
  }

  /** Each person rig's skinning matrices now (`tickPersonRigs`), and the pose they were made of. */
  private personMatrices = new Map<string, Mat4[]>();
  private personPoseKey = new Map<string, string>();

  /**
   * Pose the scene's people standing at rest by their rigs (../model/personRig): each bone's pose (the file's bone
   * tracks at the timeline's time under the manual pose, held to its joint) moves the bodies it carries, and the skin
   * follows them (world/sim-mesh.js poseSkinned). Only a pose that changed is skinned again.
   */
  private tickPersonRigs(): void {
    const st = this.store.getState();
    for (const id of [...this.personMatrices.keys()]) if (!st.personRigs.some((r) => r.id === id)) {
      this.personMatrices.delete(id);
      this.personPoseKey.delete(id);
    }
    for (const rig of st.personRigs) {
      const ids = new Set(rig.armature.bones.map((b) => b.id));
      const manual: ArmaturePose = {};
      for (const id in st.bonePose) if (ids.has(id)) manual[id] = st.bonePose[id]!;
      const pose = clampPersonArmaturePose(rig, { ...sampleArmaturePose(st.doc.animation, rig.id, st.animPreview ?? 0), ...manual });
      const key = JSON.stringify(pose) + (this.restPeople ? this.restPeopleKey : "");
      if (this.personPoseKey.get(rig.id) === key && this.personMatrices.has(rig.id)) continue;
      const matrices = skinMatrices(rig.armature, pose);
      this.personMatrices.set(rig.id, matrices);
      this.personPoseKey.set(rig.id, key);
      if (this.restPeople) {
        const poser = personBodyPoser(rig, matrices);
        this.restPeople.poseOne(rig.id, poser);
        this.renderer.shadowMap.needsUpdate = true;
      }
    }
  }

  /** Restore every skinned mesh to its captured rest (bind) geometry. */
  private restoreRest(): void {
    for (const [, tgt] of this.skinTargets) {
      const attr = (tgt.mesh.geometry as THREE.BufferGeometry).getAttribute(
        "position",
      ) as THREE.BufferAttribute;
      // `renderRest`, not `rest` — for a refined body those differ, and writing the cage into a
      // 218,586-vertex buffer would leave the tail at whatever the last pose left there.
      (attr.array as Float32Array).set(tgt.renderRest);
      attr.needsUpdate = true;
      (tgt.mesh.geometry as THREE.BufferGeometry).computeVertexNormals();
    }
  }

  // ── RAGDOLL DYNAMICS SEAM — drive the armature's bones as rigid bodies linked by ball joints through the
  //    one engine (sim/engine-world RagdollWorld: Rapier, spheres and ball joints), then skin the mesh from the SIMULATED bone poses.
  //    FIDELITY (honest): each bone is a single rigid body (ball collider at its midpoint) joined to its
  //    parent by a ball joint at the shared head — a lightweight articulated ragdoll, NOT a tuned biped with
  //    joint limits / muscle actuators / self-collision. It falls + swings believably under gravity; it is a
  //    preview seam, not a production physics rig. The skinning matrix per bone is exactly the rigid body's
  //    world transform relative to its rest, so M_i skins the same weights the keyframe path uses. ──
  private stepRagdoll(arm: Armature, doc: ThreeDDocument): Mat4[] {
    const identity = arm.bones.map(() => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] as Mat4);
    let world = this.ragdollWorlds.get(arm.id);
    if (!world) {
      this.ensureRagdoll(arm, doc);
      return identity; // Rapier still initializing (async) — show rest until the world lands.
    }
    const rest = this.ragdollRest.get(arm.id);
    if (!rest) return identity;
    const now = typeof performance !== "undefined" ? performance.now() : Date.now();
    if (this.ragdollLastMs === 0) this.ragdollLastMs = now;
    // Same playback-speed dilation as the main sim loop, so one speed control governs the human-body
    // ragdoll too (pause / slow-mo / fast-forward a fall).
    const dt = Math.min(0.05, (now - this.ragdollLastMs) / 1000) * simSpeedOf(doc.dynamics);
    this.ragdollLastMs = now;
    if (dt > 0) world.step(dt);
    const xf = world.transforms();
    // M_i = T(center+dp) · R(q) · T(-center) — the bone's rigid motion from its rest midpoint.
    const m = new THREE.Matrix4();
    const rotM = new THREE.Matrix4();
    const negC = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    return arm.bones.map((bone, i) => {
      const x = xf.get(bone.id);
      const c = rest.centers[i] ?? [0, 0, 0];
      if (!x) return identity[i];
      q.set(x.q[0], x.q[1], x.q[2], x.q[3]);
      negC.makeTranslation(-c[0], -c[1], -c[2]);
      rotM.makeRotationFromQuaternion(q);
      m.makeTranslation(c[0] + x.dp[0], c[1] + x.dp[1], c[2] + x.dp[2])
        .multiply(rotM)
        .multiply(negC);
      return m.toArray() as Mat4;
    });
  }

  private ensureRagdoll(arm: Armature, doc: ThreeDDocument): void {
    if (this.ragdollWorlds.has(arm.id) || this.ragdollBuilding) return;
    this.ragdollBuilding = true;
    const bones = arm.bones;
    const centers = bones.map(
      (b) =>
        [(b.head[0] + b.tail[0]) / 2, (b.head[1] + b.tail[1]) / 2, (b.head[2] + b.tail[2]) / 2] as [
          number,
          number,
          number,
        ],
    );
    const inits = bones.map((b, i) => {
      const len =
        Math.hypot(b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]) || 1;
      return {
        id: b.id,
        center: centers[i],
        radius: Math.max(len / 2, 2),
        mass: Math.max(len * 0.01, 0.05),
      };
    });
    const joints = bones
      .filter((b) => b.parent)
      .map((b) => ({
        id: newId("rj"),
        kind: "spherical" as const,
        a: b.parent as string,
        b: b.id,
        anchor: b.head as [number, number, number],
      }));
    const gravity = environmentForDocument(doc).gravityMps2 as [number, number, number];
    void ensureRapier().then(() => {
      try {
        const w = new RagdollWorld(inits, {
          gravity,
          groundZ: doc.dynamics?.ground?.z ?? 0,
          joints: joints.map((j) => ({ id: j.id, a: j.a, b: j.b, anchor: j.anchor })),
        });
        this.ragdollWorlds.set(arm.id, w);
        this.ragdollRest.set(arm.id, { boneIds: bones.map((b) => b.id), centers });
        this.ragdollLastMs = 0;
      } catch (e) {
        console.warn("[viewport] ragdoll build failed", e);
      } finally {
        this.ragdollBuilding = false;
      }
    });
  }

  private disposeRagdolls(): void {
    for (const [, w] of this.ragdollWorlds) {
      try {
        (w as unknown as { dispose?: () => void }).dispose?.();
      } catch {
        /* ignore */
      }
    }
    this.ragdollWorlds.clear();
    this.ragdollRest.clear();
    this.ragdollLastMs = 0;
  }

  /** Attach the transform gizmo to the SELECTED BONE (rotate-in-local, about its posed head) for posing. */
  private updatePoseGizmo(): void {
    if (this.gizmoDragging) return;
    const st = this.store.getState();
    const sel = st.selectedBone;
    if (!sel || st.ragdollActive) {
      this.transformControls.detach();
      this.poseGizmoBoneId = null;
      this.gizmoBodyId = null;
      return;
    }
    const arm = st.armatureOf(sel.armatureId);
    const idx = arm ? arm.bones.findIndex((b) => b.id === sel.boneId) : -1;
    if (!arm || idx < 0) {
      this.transformControls.detach();
      this.poseGizmoBoneId = null;
      return;
    }
    const boneIds = new Set(arm.bones.map((b) => b.id));
    const manual: ArmaturePose = {};
    for (const id in st.bonePose) if (boneIds.has(id)) manual[id] = st.bonePose[id];
    const unheld: ArmaturePose = {
      ...sampleArmaturePose(st.doc.animation, arm.id, st.animPreview ?? 0),
      ...manual,
    };
    // A person's bones are posed as their joints hold them (../model/personRig).
    const rig = st.personRigs.find((r) => r.id === arm.id);
    const pose = rig ? clampPersonArmaturePose(rig, unheld) : unheld;
    const posed = posedBoneMatrices(arm, pose);
    const frames = boneDeltaFrames(arm, pose);
    const Pi = new THREE.Matrix4().fromArray(posed[idx] as number[]);
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    Pi.decompose(pos, quat, scl);
    this.transformControls.setMode("rotate");
    (this.transformControls as unknown as { setSpace?: (s: string) => void }).setSpace?.("local");
    this.transformControls.setRotationSnap(st.snap.enabled && st.snap.grid ? Math.PI / 12 : null);
    this.gizmoProxy.position.copy(pos);
    this.gizmoProxy.quaternion.copy(quat);
    this.gizmoProxy.scale.set(1, 1, 1);
    this.gizmoProxy.updateMatrixWorld();
    this.transformControls.attach(this.gizmoProxy);
    this.gizmoBodyId = null;
    this.poseGizmoBoneId = sel.boneId;
    // Capture F_i (the frame the local delta rotates within) inverse, for delta extraction on drag.
    const Fq = new THREE.Quaternion();
    new THREE.Matrix4()
      .fromArray(frames[idx] as number[])
      .decompose(new THREE.Vector3(), Fq, new THREE.Vector3());
    this.poseDeltaFrameInv.copy(Fq).invert();
  }

  /** Gizmo moved while posing a bone: map the proxy's world orientation back to a bone-LOCAL Euler delta. */
  private onPoseGizmoChange(): void {
    if (!this.poseGizmoBoneId) return;
    // delta_i = F_i^-1 · P_i'  (P_i' = the gizmo proxy's current world orientation).
    const localDelta = this.poseDeltaFrameInv.clone().multiply(this.gizmoProxy.quaternion);
    const e = new THREE.Euler().setFromQuaternion(localDelta, "XYZ");
    const R2D = 180 / Math.PI;
    const st = this.store.getState();
    const prev = st.bonePose[this.poseGizmoBoneId];
    st.setBonePose(this.poseGizmoBoneId, {
      rot: [e.x * R2D, e.y * R2D, e.z * R2D],
      pos: prev?.pos,
    });
  }

  private loop = (): void => {
    this.raf = requestAnimationFrame(this.loop);
    if (this.autoRotate && this.dragging === null && !this.gizmoDragging && !this.sketch.active) {
      this.spherical.theta += 0.0025;
      this.updateCamera();
    }
    // Step the physics sim (if running) — moves the authored body meshes in place.
    this.tickSim();
    // Walking, the camera is the walker's eyes (./walk): the streamed ground below follows it.
    if (this.walkCtl?.frame(performance.now())) this.activeCamera = this.camera;
    this.syncPortMarkers();
    // Skeletal animation: skin bound meshes from the current bone pose (timeline / manual / ragdoll).
    this.tickRig();
    if (!this.backdropFitted) this.fitBackdrop();
    this.backdrop.follow(this.activeCamera);
    // The streamed ground is fine around the camera, around each robot the simulation moves, under each aircraft of a run
    // and under the thing a ride follows (its camera may stand 8 sizes off it, and a cockpit looks past it).
    this.stepFlight(performance.now());
    const ridden = this.ride?.riddenAt();
    this.terrain?.update(this.camera, performance.now(), [...(this.simWorld ? this.simRobotsEnu : []), ...(this.flights?.positions() ?? []), ...(ridden ? [ridden] : [])]);
    this.photoreal?.setDrawnInstant(this.tracks?.drawnInstant() ?? null);
    this.photoreal?.update(this.camera, this.target, performance.now());
    this.designLights.visible = !this.photoreal;
    // Under a real sky, a studio backdrop would hide it.
    this.backdrop.root.visible = !this.photoreal;
    this.ride?.update(performance.now());
    this.tracks?.update(this.camera, performance.now());
    this.flights?.update(performance.now());
    // Per-frame primitive updates (gaussian-splat depth sorting is camera-dependent).
    for (const b of this.extraBuilts) b.update?.(this.activeCamera);
    // Track the molecule selection highlight onto its live instance (atoms jitter with the sim).
    this.updateMoleculeHighlight();
    // Refractive water: when a live fluid cloud exists, composite it via the screen-space pipeline instead
    // of the plain single pass — it renders the opaque scene + the water in one call, for BOTH the
    // perspective and orthographic cameras.
    if (this.contextLost) return;
    // A frame that throws is one frame lost; frames that keep throwing are a view that cannot be drawn.
    try {
      this.drawFrame();
      this.frameErrors = 0;
    } catch (e) {
      if (++this.frameErrors >= 10) this.fail(`the view could not be drawn: ${(e as Error)?.message ?? e}`);
    }
  };

  /**
   * Fit the key light's shadow to what is drawn: its box seen from the light, and the shadow drawn again. Each body
   * takes shadows, and casts one unless its material passes the light (`passesLight`: a rooflight lets the sun onto
   * the floor under it).
   */
  private fitShadow(): void {
    this.interior?.bodiesChanged();
    const box = new THREE.Box3();
    for (const g of [this.bodyGroup, this.meshBodyGroup, this.extraGroup, ...(this.unitLayer ? [this.unitLayer.group] : [])])
      g.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.receiveShadow = true;
        m.castShadow = !passesLight(m.material);
        const geo = m.geometry as THREE.BufferGeometry;
        if (!geo.boundingBox) geo.computeBoundingBox();
        m.updateWorldMatrix(true, false);
        if (geo.boundingBox && !geo.boundingBox.isEmpty()) box.union(geo.boundingBox.clone().applyMatrix4(m.matrixWorld));
      });
    if (box.isEmpty() || ![box.min.x, box.max.x].every(Number.isFinite)) return;
    const c = box.getCenter(new THREE.Vector3()), r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1);
    const key = this.keyLight, cam = key.shadow.camera;
    const dir = this.hallLit ? HALL_KEY_DIR : KEY_LIGHT_DIR;
    key.target.position.copy(c);
    key.position.copy(c).addScaledVector(dir, 2 * r);
    key.target.updateMatrixWorld();
    key.updateMatrixWorld();
    // Fit the shadow frustum tightly to the box's 8 corners in light space (~1.4–2× sharper texels than a sphere fit).
    cam.position.copy(key.position);
    cam.lookAt(key.target.position);
    cam.updateMatrixWorld(true);
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    const corner = new THREE.Vector3();
    for (let ix = 0; ix < 2; ix++)
      for (let iy = 0; iy < 2; iy++)
        for (let iz = 0; iz < 2; iz++) {
          corner
            .set(ix ? box.max.x : box.min.x, iy ? box.max.y : box.min.y, iz ? box.max.z : box.min.z)
            .applyMatrix4(cam.matrixWorldInverse);
          if (corner.x < minX) minX = corner.x;
          if (corner.x > maxX) maxX = corner.x;
          if (corner.y < minY) minY = corner.y;
          if (corner.y > maxY) maxY = corner.y;
          if (corner.z < minZ) minZ = corner.z;
          if (corner.z > maxZ) maxZ = corner.z;
        }
    // Include each top corner's projection onto the floor plane (z = box.min.z) in the depth range so tall parts'
    // cast shadows on the shadow catcher / hall floor are never clipped by cam.far.
    if (dir.z > 1e-4) {
      const drop = (box.max.z - box.min.z) / dir.z;
      for (const x of [box.min.x, box.max.x])
        for (const y of [box.min.y, box.max.y]) {
          corner.set(x, y, box.max.z).addScaledVector(dir, -drop).applyMatrix4(cam.matrixWorldInverse);
          if (corner.z < minZ) minZ = corner.z;
        }
    }
    const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5;
    const half = Math.max((maxX - minX) * 0.5, (maxY - minY) * 0.5, 1) * 1.04;
    const depthSpan = Math.max(maxZ - minZ, 1);
    const depthPad = Math.max(depthSpan * 0.1, 1);
    cam.left = cx - half;
    cam.right = cx + half;
    cam.bottom = cy - half;
    cam.top = cy + half;
    cam.near = Math.max(0.1, -maxZ - depthPad);
    cam.far = Math.max(cam.near + 1, -minZ + depthPad);
    cam.updateProjectionMatrix();
    const texel = (cam.right - cam.left) / Math.max(key.shadow.mapSize.x, 1);
    const hasCloth = (this.sessionDyn()?.bindings ?? []).some((b) => b.solver === "cloth");
    // 1.5 texels locks shadows tightly to feet and legs without floating; double-sided cloth keeps 3 texels against acne.
    key.shadow.normalBias = texel * (hasCloth ? 3 : 1.5);
    key.shadow.bias = -(0.35 * texel) / Math.max(cam.far - cam.near, 1);
    this.renderer.shadowMap.needsUpdate = true;
    // The floor under the model: laid at its lowest point, its contact shadow drawn again.
    // A georeferenced document stands on its terrain, not on a stage.
    if (this.terrain || this.photoreal) this.stage.group.visible = false;
    else this.stage.update(this.scene, [this.bodyGroup, this.meshBodyGroup, this.batches.group, ...(this.unitLayer ? [this.unitLayer.group] : [])], box);
  }

  /** The studio's light, prefiltered (PMREM) into a target of its own: made at the start and again after a lost context. */
  private makeStudioEnv(): THREE.Texture {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.studioEnv?.dispose();
    const envScene = new StudioEnvironment();
    const envSize = this.budget.shadowMapSize >= 4096 ? 512 : 256;
    this.studioEnv = pmrem.fromScene(envScene, 0.01, 0.1, 100, { size: envSize });
    envScene.dispose();
    pmrem.dispose();
    return this.studioEnv.texture;
  }

  private onContextLost = (e: Event): void => {
    // Without preventDefault the browser never restores the context.
    e.preventDefault();
    this.contextLost = true;
    this.contextLosses.push(performance.now());
    this.tellContext("lost");
    if (this.contextLosses.length >= 3)
      return this.fail(`the GPU dropped the view ${this.contextLosses.length} times (WebGL context lost)`);
    if (this.lostTimer) clearTimeout(this.lostTimer);
    this.lostTimer = setTimeout(() => {
      if (this.contextLost) this.fail("the GPU dropped the view (WebGL context lost) and did not give it back in 10 s");
    }, 10_000);
  };

  /**
   * three.js uploads every geometry, texture and program again by itself; what it cannot remake is what was drawn into
   * a target: the room's light, the occlusion's targets, the shadow. The view is held to the small budget from now on.
   */
  private onContextRestored = (): void => {
    this.contextLost = false;
    // A batch keeps no copy of its vertices once uploaded: it is built again from the bodies.
    this.batches.clear();
    this.batchesDueAt = performance.now();
    if (this.lostTimer) clearTimeout(this.lostTimer);
    this.lostTimer = null;
    if (this.failed) return;
    const studio = this.studioEnv && this.scene.environment === this.studioEnv.texture;
    const hall = this.hallEnv && this.scene.environment === this.hallEnv.texture;
    // Apply the tightened post-loss budget first so the rebuilt PMREM uses the updated tier size.
    this.applyBudget(gpuBudget(deviceOf(this.renderer.getContext(), this.contextLosses.length)));
    const env = this.makeStudioEnv();
    if (studio) this.scene.environment = env;
    if (this.hallEnv) {
      this.hallEnv.dispose();
      this.hallEnv = null;
    }
    if (this.hallLit || hall) {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.hallEnv = pmrem.fromScene(new HallEnvironment(), 0.02);
      pmrem.dispose();
      if (hall && !this.interior) this.scene.environment = this.hallEnv.texture;
    }
    this.tellContext("restored");
  };

  /** Hold the view to a budget: the shadow map's size and the occlusion (made again at its next frame). */
  private applyBudget(budget: GpuBudget): void {
    this.budget = budget;
    this.occlusionOn = budget.occlusion;
    this.studioAO?.dispose();
    this.studioAO = null;
    const shadow = this.keyLight.shadow;
    if (shadow.mapSize.x !== budget.shadowMapSize) {
      shadow.map?.dispose();
      shadow.map = null;
      shadow.mapSize.set(budget.shadowMapSize, budget.shadowMapSize);
      this.fitShadow();
    }
    this.renderer.shadowMap.needsUpdate = true;
  }

  private tellContext(state: "lost" | "restored"): void {
    this.renderer.domElement.dataset.webgl = state;
    this.renderer.domElement.dispatchEvent(
      new CustomEvent("commandagi:viewer-context", { bubbles: true, detail: { state, losses: this.contextLosses.length } }),
    );
  }

  /** The view cannot be drawn: said once, on the canvas (it bubbles to the page), and the loop stops. */
  private fail(reason: string): void {
    if (this.failed) return;
    this.failed = reason;
    cancelAnimationFrame(this.raf);
    this.renderer.domElement.dataset.webgl = "failed";
    this.renderer.domElement.dispatchEvent(new CustomEvent("commandagi:viewer-failed", { bubbles: true, detail: { reason } }));
  }

  /** Draw the view once, as the loop does. */
  private drawFrame(): void {
    this.drawScene();
    // Not while a batch build is pending: the batches' materials are the replacements; a program's last holder is kept
    // for the next equal material (./released-materials.ts).
    disposeReleased(this.renderer, !this.batchesDueAt);
  }

  private drawScene(): void {
    if (this.batchesDueAt && performance.now() >= this.batchesDueAt) {
      this.batchesDueAt = 0;
      // A look that changed nothing the batches copied (a display toggle) builds nothing.
      if (!this.batches.retain([this.bodyGroup, this.meshBodyGroup])) this.batches.build([this.bodyGroup, this.meshBodyGroup]);
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.scene.updateMatrixWorld();
    this.batches.sync();
    if (this.simFluidCloud && this.simFluidCloud.visible && this.ssfrEnabled) {
      if (!this.fluidSSFR) this.fluidSSFR = new FluidSSFR();
      this.fluidSSFR.render(this.renderer, this.scene, this.activeCamera, this.simFluidCloud);
      return;
    }
    // A lit interior draws itself (its baked light, mirror and camera), unless the engineering view or a sketch is up.
    if (this.interior && !this.sketch.active && !this.photoreal && !this.terrain) {
      const drawn = this.interior.draw(this.scene, this.activeCamera, this.camera);
      this.designLights.visible = !this.interior.lit;
      if (drawn) return;
    }
    // The occlusion is the studio's: a perspective view of a design, not a georeferenced ground (kilometres of depth)
    // nor a sketch (lines on a plane).
    if (this.occlusionOn && this.activeCamera === this.camera && !this.photoreal && !this.terrain && !this.sketch.active) {
      this.studioAO ??= new StudioAO(this.renderer, this.scene, this.camera, 120, 40, this.budget.occlusionSamples);
      if (this.studioAO.render(this.scene, this.camera)) return;
    }
    this.renderer.render(this.scene, this.activeCamera);
    this.photoreal?.afterFrame(this.renderer, this.activeCamera);
  }

  private clearGroup(g: THREE.Group): void {
    for (const child of [...g.children]) {
      g.remove(child);
      disposeObject(child);
    }
  }
  private clearBodies(): void {
    this.clearGroup(this.bodyGroup);
    this.bodies = [];
  }
  /** Dispose + detach the captured/volumetric primitives (each owns GPU resources). */
  private clearExtras(): void {
    for (const b of this.extraBuilts) {
      this.extraGroup.remove(b.object);
      b.dispose();
    }
    this.extraBuilts = [];
  }

  dispose(): void {
    this.walkCtl?.stop();
    // Both overlays are appended to document.body, so they outlive this canvas unless taken with it —
    // and in a 2x2 that is one leaked chip per pane the pointer ever entered.
    this.removeSketchHud();
    this.closeTyped();
    this.sceneShapes?.dispose();
    this.offSketchStyle?.();
    this.detachGestures?.();
    this.removeBox();
    cancelAnimationFrame(this.hoverRaf);
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.gizmoRAF);
    this.photoreal?.dispose();
    this.photoreal = null;
    this.liveOps?.dispose();
    this.liveOps = null;
    this.terrain?.dispose();
    this.terrain = null;
    this.tracks?.dispose();
    this.tracks = null;
    this.dropFlights();
    this.unitLayer?.dispose();
    this.unitLayer = null;
    if (this.trajectoryLayer) {
      this.scene.remove(this.trajectoryLayer.group);
      this.trajectoryLayer.dispose();
      this.trajectoryLayer = null;
    }
    this.interior?.dispose();
    this.interior = null;
    this.stage.dispose();
    this.hallEnv?.dispose();
    this.ride?.dispose();
    this.ride = null;
    window.removeEventListener("commandagi:viewer-flight", this.onFlight);
    window.removeEventListener("commandagi:viewer-state", this.onState);
    if (this.liveRebuildTimer) clearTimeout(this.liveRebuildTimer);
    this.liveIdentity?.agents?.(null);
    this.liveSim?.terminate();
    this.liveSim = null;
    this.touchCtl?.dispose();
    this.touchCtl = null;
    this.simWorld = null;
    this.unitLayer?.setLiveBodies(null, () => null, new Set());
    try {
      void this.audioCtx?.close?.();
    } catch {
      /* ignore */
    }
    this.transformControls.detach();
    this.transformControls.dispose();
    this.resizeObs?.disconnect();
    this.themeObs?.disconnect();
    this.themeQuery?.removeEventListener?.("change", this.onThemeChange);
    this.removeBox();
    window.removeEventListener("keydown", this.onKey);
    window.removeEventListener("keydown", this.onModKey);
    window.removeEventListener("keyup", this.onModKey);
    this.disposeRagdolls();
    this.skinTargets.clear();
    this.clearGroup(this.boneGroup);
    this.boneVisuals.clear();
    this.clearBodies();
    this.clearExtras();
    this.clearGroup(this.sceneConstraintGroup);
    this.clearGroup(this.meshBodyGroup);
    this.sweepInstanceShares();
    this.clearGroup(this.sketchGroup);
    this.clearGroup(this.interactGroup);
    this.clearGroup(this.pinVertexGroup);
    this.clearGroup(this.highlightGroup);
    this.clearGroup(this.checkGroup);
    this.clearGroup(this.changeGroup);
    this.clearGroup(this.peerGroup);
    this.clearGroup(this.hoverGroup);
    this.rebuildSectionCaps(null);
    this.setDecals([]);
    for (const child of [...this.paintGroup.children])
      ((child as THREE.Mesh).material as THREE.Material)?.dispose?.();
    for (const t of this.paintTexCache.values()) t.dispose();
    this.paintTexCache.clear();
    this.hatchTexture?.dispose();
    this.disposeSimViz();
    this.fluidSSFR?.dispose();
    this.studioAO?.dispose();
    this.studioEnv?.dispose();
    disposeAll(this.renderer);
    for (const look of this.looks.values()) look.dispose();
    this.edgeLook.dispose();
    if (this.lostTimer) clearTimeout(this.lostTimer);
    this.renderer.domElement.removeEventListener("webglcontextlost", this.onContextLost);
    this.renderer.domElement.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.backdrop.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

// ============================ helpers ============================

function points(positions: number[], color: number, size: number): THREE.Object3D {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.Points(
    g,
    new THREE.PointsMaterial({ color, size, sizeAttenuation: false, depthTest: false }),
  );
}

/** Emitter-handle color by source kind (fluid=blue, heat=orange, em=violet, reactant=green, wind=gray). */
function sourceColor(kind: string): number {
  switch (kind) {
    case "fluid":
      return 0x3aa0ff;
    case "heat":
      return 0xff6a3a;
    case "em":
      return 0x9a5cff;
    case "reactant":
      return 0x34c759;
    case "wind":
      return 0x9aa0aa;
    default:
      return 0xb0b4bc;
  }
}

/** Build a floating text label as a sprite from a 2D canvas texture. */
/**
 * A text label at `world`, each line `scale` world units tall. Long text wraps (`wrapLabel`): a paragraph note
 * drawn as one line was several times wider than the part it annotates and covered the whole view.
 */
function makeLabelSprite(text: string, world: THREE.Vector3, scale: number, dimension?: "driving" | "driven" | "glyph" | "conflict"): THREE.Sprite {
  const style = dimension ? sketchStyle() : DEFAULT_SKETCH_STYLE;
  const font = style.labelFont;
  const dpr = 2;
  const fontPx = 28;
  const padX = 10;
  const padY = 6;
  const lineH = fontPx + padY * 2;
  const lines = wrapLabel(text);
  const measure = document.createElement("canvas").getContext("2d");
  if (measure) measure.font = `${fontPx}px ${font}`;
  const textW = Math.max(
    ...lines.map((line) => (measure ? measure.measureText(line).width : line.length * fontPx * 0.6)),
  );
  const w = Math.ceil(textW + padX * 2);
  const h = Math.ceil(lineH * lines.length);
  const canvas = document.createElement("canvas");
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(dpr, dpr);
  const radius = 5;
  ctx.fillStyle = style.labelPlate ?? "rgba(0,0,0,0)";
  ctx.beginPath();
  ctx.moveTo(radius, 0);
  ctx.lineTo(w - radius, 0);
  ctx.arcTo(w, 0, w, radius, radius);
  ctx.lineTo(w, h - radius);
  ctx.arcTo(w, h, w - radius, h, radius);
  ctx.lineTo(radius, h);
  ctx.arcTo(0, h, 0, h - radius, radius);
  ctx.lineTo(0, radius);
  ctx.arcTo(0, 0, radius, 0, radius);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle =
    dimension === "conflict"
      ? `#${style.conflict.toString(16).padStart(6, "0")}`
      : dimension === "glyph"
        ? style.glyphText
        : dimension === "driven"
          ? style.labelDrivenText
          : style.labelText;
  ctx.font = `${fontPx}px ${font}`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  lines.forEach((line, i) => ctx.fillText(line, w / 2, lineH * i + lineH / 2 + 1));

  const texture = new THREE.CanvasTexture(canvas);
  texture.minFilter = THREE.LinearFilter;
  const material = new THREE.SpriteMaterial({ map: texture, depthTest: false, transparent: true });
  const sprite = new THREE.Sprite(material);
  sprite.position.copy(world);
  const aspect = w / h;
  sprite.scale.set(scale * lines.length * aspect, scale * lines.length, 1);
  return sprite;
}

function sketchSegmentPositions(sketch: Sketch, frame: Frame): number[] {
  const out: number[] = [];
  for (const id of sketch.segmentOrder) segmentToPositions(sketch, frame, id, out);
  return out;
}

// `drag` lets the connected segments follow a point WHILE it's being dragged (before the move is
// committed to the store on pointer-up) — otherwise only the point marker moves and the lines snap into
// place on release. It overrides just the dragged point's (u,v).
function segmentToPositions(
  sketch: Sketch,
  frame: Frame,
  id: string,
  out: number[],
  drag?: { id: string; uv: Vec2 } | null,
): void {
  // THE SAMPLES ARE GRAPHICS' (`sketchSegmentSamples`, S10): the one sampling of a sketch, which the
  // 2D scene builder and every SVG/PDF export draw as well. This only lifts consecutive samples onto the
  // sketch's plane as line pairs.
  const poly = sketchSegmentSamples(
    sketch,
    id,
    drag ? { id: drag.id, at: { x: drag.uv[0], y: drag.uv[1] } } : null,
  );
  for (let i = 0; i + 1 < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[i + 1]!;
    const p = pointFromPlane(frame, [a.x, a.y]);
    const q = pointFromPlane(frame, [b.x, b.y]);
    out.push(p[0], p[1], p[2], q[0], q[1], q[2]);
  }
}


/**
 * A body edge, as a polyline for the wireframe overlay.
 *
 * ANALYTIC WHERE THE FORM IS CLOSED, SAMPLED WHERE IT IS NOT — and the second half used to be
 * missing, in a way that quietly mis-drew every freeform part in the app.
 *
 * A B-spline edge was returned as its POLES: the control polygon, not the curve. Control points are
 * not on the curve (a clamped B-spline touches only its first and last), so a lofted surface's
 * boundary, a swept rail, and every freeform edge in an imported STEP part were drawn as a chain of
 * chords bulging AWAY from where the geometry actually is. And a Bezier / hyperbola / parabola /
 * offset / composite edge reached no branch at all — `getEdgeGeometryData` reported those as
 * `unknown`, so they fell to the two-vertex fallback and were drawn as a straight chord between
 * their endpoints. The `data.type === "bezier"` test above was dead: that value was what
 * `getEdgeType` returned, never what `getEdgeGeometryData` did.
 *
 * `getEdgeGeometryData` now returns a full definition for every one of those types, and they still
 * route through `discretizeEdge` here — DELIBERATELY. Poles are not points on the curve, so the only
 * use for a Bezier's control polygon in a WIREFRAME is to draw the wrong shape; the structured data
 * exists to be inspected, exported and rebuilt, not to be tessellated by hand at each call site.
 *
 * `discretizeEdge` answers for ANY curve type by walking the parameter range, and the payload kernel
 * answers it too, so this is neither a special case nor a kernel-only path. The analytic branches
 * stay because they are exact, allocation-free and hot — a part is thousands of edges, most of them
 * lines — not because sampling would be wrong for them.
 */
function sampleEdge(occ: OccApi, edge: EdgeHandle): [number, number, number][] {
  try {
    const data = occ.getEdgeGeometryData(edge);
    if (data.type === "line") return [data.start, data.end];
    if (data.type === "circle") return sampleCircle3d(data.center, data.normal, data.radius, 64);
    if (data.type === "arc")
      return sampleArc3d(data.center, data.normal, data.start, data.angle, 48);
    if (data.type === "ellipse")
      return sampleEllipse3d(
        data.center,
        data.normal,
        data.majorAxis,
        data.majorRadius,
        data.minorRadius,
        data.first,
        data.last,
      );
  } catch {
    /* fall through to sampling */
  }
  try {
    const pts = occ.discretizeEdge(edge, FREEFORM_EDGE_SEGMENTS);
    if (pts.length >= 2) return pts as [number, number, number][];
  } catch {
    /* fall through to the endpoints */
  }
  try {
    const verts = occ.getVertices(edge);
    if (verts.length >= 2)
      return [occ.vertexPosition(verts[0]), occ.vertexPosition(verts[verts.length - 1])];
  } catch {
    /* ignore */
  }
  return [];
}

function rotateAround(
  v: [number, number, number],
  axis: [number, number, number],
  t: number,
): [number, number, number] {
  const c = Math.cos(t);
  const s = Math.sin(t);
  const dot = v[0] * axis[0] + v[1] * axis[1] + v[2] * axis[2];
  const cross: [number, number, number] = [
    axis[1] * v[2] - axis[2] * v[1],
    axis[2] * v[0] - axis[0] * v[2],
    axis[0] * v[1] - axis[1] * v[0],
  ];
  return [
    v[0] * c + cross[0] * s + axis[0] * dot * (1 - c),
    v[1] * c + cross[1] * s + axis[1] * dot * (1 - c),
    v[2] * c + cross[2] * s + axis[2] * dot * (1 - c),
  ];
}

function normalize3(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function sampleCircle3d(
  center: number[],
  normal: number[],
  radius: number,
  n: number,
): [number, number, number][] {
  const nrm = normalize3(normal as [number, number, number]);
  const ref: [number, number, number] = Math.abs(nrm[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = normalize3([
    ref[1] * nrm[2] - ref[2] * nrm[1],
    ref[2] * nrm[0] - ref[0] * nrm[2],
    ref[0] * nrm[1] - ref[1] * nrm[0],
  ]);
  const start: [number, number, number] = [u[0] * radius, u[1] * radius, u[2] * radius];
  const out: [number, number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const r = rotateAround(start, nrm, (i / n) * Math.PI * 2);
    out.push([center[0] + r[0], center[1] + r[1], center[2] + r[2]]);
  }
  return out;
}

function sampleArc3d(
  center: number[],
  normal: number[],
  start: number[],
  angle: number,
  n: number,
): [number, number, number][] {
  const nrm = normalize3(normal as [number, number, number]);
  const sv: [number, number, number] = [
    start[0] - center[0],
    start[1] - center[1],
    start[2] - center[2],
  ];
  const out: [number, number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const r = rotateAround(sv, nrm, (i / n) * angle);
    out.push([center[0] + r[0], center[1] + r[1], center[2] + r[2]]);
  }
  return out;
}

/**
 * A conic edge in 3D, swept over its OWN parameter range.
 *
 * `first`/`last` default to a full turn. They are not optional in practice: an elliptical arc and the
 * full ellipse it lies on are the same conic, and this used to sweep 0..2pi unconditionally — so every
 * elliptical arc in the wireframe was drawn as a complete ellipse, with most of it running through
 * empty space where no edge exists.
 */
function sampleEllipse3d(
  center: number[],
  normal: number[],
  majorAxis: number[],
  maj: number,
  min: number,
  first = 0,
  last = Math.PI * 2,
  n = 64,
): [number, number, number][] {
  const nrm = normalize3(normal as [number, number, number]);
  const u = normalize3(majorAxis as [number, number, number]);
  const v = normalize3([
    nrm[1] * u[2] - nrm[2] * u[1],
    nrm[2] * u[0] - nrm[0] * u[2],
    nrm[0] * u[1] - nrm[1] * u[0],
  ]);
  const out: [number, number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = first + ((last - first) * i) / n;
    const cx = Math.cos(t) * maj;
    const cy = Math.sin(t) * min;
    out.push([
      center[0] + u[0] * cx + v[0] * cy,
      center[1] + u[1] * cx + v[1] * cy,
      center[2] + u[2] * cx + v[2] * cy,
    ]);
  }
  return out;
}

function disposeObject(o: THREE.Object3D): void {
  o.traverse((c) => {
    const mesh = c as THREE.Mesh;
    // A geometry objects share (a placed file's, drawn per placement) is its owner's to dispose (`InstanceShares`).
    if (mesh.geometry && !mesh.geometry.userData.shared) mesh.geometry.dispose();
    const mat = mesh.material;
    const disposeMat = (m: THREE.Material) => {
      // A material bodies share is its owner's to dispose (ViewportCtx.looks, edgeLook).
      if (m.userData.shared) return;
      const textures = new Set<THREE.Texture>();
      for (const value of Object.values(m as unknown as Record<string, unknown>)) {
        if (value instanceof THREE.Texture && !value.userData?.shared) textures.add(value);
      }
      for (const texture of textures) texture.dispose();
      releaseMaterial(m);
    };
    if (Array.isArray(mat)) mat.forEach((m) => disposeMat(m));
    else if (mat) disposeMat(mat as THREE.Material);
  });
}

/** A name for an object while it lives (an array, a material list): what a shared view's key is made of. */
const identities = new WeakMap<object, number>();
let identityCount = 0;
function identityOf(x: unknown): string {
  if (x === undefined || x === null) return "-";
  if (typeof x !== "object") return String(x);
  return String(identities.get(x) ?? identities.set(x, ++identityCount).get(x)!);
}

/** The outline edges of each mesh geometry, while it lives: the placements of one file share them. */
const outlineEdges = new WeakMap<THREE.BufferGeometry, THREE.EdgesGeometry>();

/** A mesh's vertex positions now (mm, in the document's frame: an instance's are its file's, placed). */
function restPositions(mesh: THREE.Mesh): Float32Array {
  const own = ((mesh.geometry as THREE.BufferGeometry).getAttribute("position") as THREE.BufferAttribute).array as Float32Array;
  return mesh.userData.instanced ? transformPoints(own, restMatrix(mesh).elements) : own;
}

/**
 * The matrix a body's object rests at: a placed model drawn as an instance of its file's geometry stands where its
 * placement puts it (its position, turn and scale); any other body is drawn where its vertices are (identity).
 */
function restMatrix(o: THREE.Object3D, out = new THREE.Matrix4()): THREE.Matrix4 {
  return o.userData.instanced ? out.compose(o.position, o.quaternion, o.scale) : out.identity();
}

/** Pose a body's object by `motion` (in the document's frame) after where it rests: a pose of a run, of the simulation, of a drag. */
function setPosed(o: THREE.Object3D, motion: THREE.Matrix4): void {
  o.matrixAutoUpdate = false;
  o.matrix.copy(motion);
  if (o.userData.instanced) o.matrix.multiply(restMatrix(o, poseRest));
  o.matrixWorldNeedsUpdate = true;
}
const poseRest = new THREE.Matrix4();
const ZERO = new THREE.Vector3();

/** A body's rest centre and radius in the document's frame (its geometry's bounding sphere, placed). */
function restSphere(m: THREE.Mesh): THREE.Sphere | null {
  const geo = m.geometry as THREE.BufferGeometry;
  if (!geo.boundingSphere) geo.computeBoundingSphere();
  return geo.boundingSphere ? geo.boundingSphere.clone().applyMatrix4(restMatrix(m)) : null;
}

/** Stand an instance's object where `matrix` (column-major) puts its file's geometry. */
function placeInstance(o: THREE.Object3D, matrix: readonly number[]): void {
  poseRest.fromArray(matrix as number[]).decompose(o.position, o.quaternion, o.scale);
  o.userData.restPosition = o.position.clone();
  o.matrixAutoUpdate = true;
  o.updateMatrix();
}
/** A solid's triangles: its index, or 0, 1, 2 … for a geometry drawn without one. */
function solidIndices(geo: THREE.BufferGeometry, count: number): Uint32Array {
  const idx = geo.getIndex();
  return idx ? new Uint32Array(idx.array as ArrayLike<number>) : Uint32Array.from({ length: count - (count % 3) }, (_, i) => i);
}
/**
 * A cloth's contact pressure drawn on it: a coat over the mesh (its own geometry, so the body's look is untouched),
 * each vertex coloured from dark blue (no contact) through cyan and yellow to red at the highest pressure now.
 */
function drawPressure(mesh: THREE.Mesh, pa: ArrayLike<number>, maxPa: number): void {
  const geo = mesh.geometry as THREE.BufferGeometry;
  let coat = mesh.userData.pressureCoat as THREE.Mesh | undefined;
  if (!coat) {
    coat = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.92, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
    coat.name = "cloth-pressure";
    coat.raycast = () => undefined;
    mesh.add(coat);
    mesh.userData.pressureCoat = coat;
  }
  const n = (geo.getAttribute("position") as THREE.BufferAttribute).count;
  let colour = geo.getAttribute("pressureColour") as THREE.BufferAttribute | undefined;
  if (!colour || colour.count !== n) {
    colour = new THREE.BufferAttribute(new Float32Array(3 * n), 3);
    geo.setAttribute("pressureColour", colour);
    geo.setAttribute("color", colour);
  }
  const c = colour.array as Float32Array, top = Math.max(maxPa, 1e-6);
  for (let i = 0; i < n; i++) {
    const t = Math.max(0, Math.min(1, (pa[i] ?? 0) / top));
    const [r, g, b] = pa[i]! > 0 ? pressureRamp(t) : [0.12, 0.16, 0.3];
    c[3 * i] = r;
    c[3 * i + 1] = g;
    c[3 * i + 2] = b;
  }
  colour.needsUpdate = true;
}
/** Blue → cyan → yellow → red. */
function pressureRamp(t: number): [number, number, number] {
  if (t < 1 / 3) return [0.1, 0.35 + 1.95 * t, 0.9];
  if (t < 2 / 3) return [3 * (t - 1 / 3), 1, 0.9 - 2.7 * (t - 1 / 3)];
  return [1, 1 - 3 * (t - 2 / 3), 0];
}
function clearPressure(mesh: THREE.Mesh): void {
  const coat = mesh.userData.pressureCoat as THREE.Mesh | undefined;
  if (!coat) return;
  mesh.remove(coat);
  (coat.material as THREE.Material).dispose();
  delete mesh.userData.pressureCoat;
}
/** Write a deformable body's vertices (mm, in its mesh's order) into its mesh: the live simulation's and a run's pose. */
function writeVertices(mesh: THREE.Mesh, pts: ArrayLike<number>): void {
  const geo = mesh.geometry as THREE.BufferGeometry;
  const attr = geo.getAttribute("position") as THREE.BufferAttribute;
  (attr.array as Float32Array).set(pts);
  attr.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  layClothSurface(mesh);
}

/** A cloth's drawn surface (./clothSurface): the stencil from its own vertices, and the child mesh that draws it. */
interface ClothSurface {
  stencil: SurfaceStencil;
  own: Uint32Array;
  coarse: Float32Array;
  surface: THREE.Mesh;
}

/**
 * Draw a mesh body bound to the cloth solver as fabric: the smooth surface through its points (Loop subdivision, two
 * levels below 20,000 points, one below 80,000) in a matte material with a sheen (the fibres' retro-reflection, three.js's
 * Charlie sheen), its colour and roughness the body's. The body's own mesh stays what is simulated, picked and written
 * back, its material unseen. A body whose look is a file's own textures keeps it, drawn as it is.
 */
function attachClothSurface(mesh: THREE.Mesh, own: Uint32Array | undefined, look: MaterialDef): void {
  const geo = mesh.geometry as THREE.BufferGeometry, idx = geo.getIndex();
  if (!own || !idx || Array.isArray(mesh.material) || (mesh.material as THREE.MeshStandardMaterial).map) return;
  const n = own.reduce((m, k) => Math.max(m, k + 1), 0), levels = n < 20000 ? 2 : n < 80000 ? 1 : 0;
  if (!levels) return;
  const tris: number[] = [];
  for (let t = 0; t + 2 < idx.count; t += 3) {
    const a = own[idx.getX(t)]!, b = own[idx.getX(t + 1)]!, c = own[idx.getX(t + 2)]!;
    if (a !== b && b !== c && a !== c) tris.push(a, b, c);
  }
  const stencil = surfaceStencil(n, tris, levels), g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(3 * stencil.count), 3));
  g.setIndex(new THREE.BufferAttribute(stencil.indices, 1));
  const m = resolveMaterial(look), colour = new THREE.Color(m.color);
  const fabric = new THREE.MeshPhysicalMaterial({
    color: colour,
    roughness: Math.max(m.roughness, 0.75),
    metalness: 0,
    sheen: 1,
    sheenRoughness: 0.55,
    sheenColor: colour.clone().lerp(new THREE.Color(1, 1, 1), 0.25),
    envMapIntensity: m.envIntensity,
    side: THREE.DoubleSide,
    transparent: (m.opacity ?? 1) < 1,
    opacity: m.opacity ?? 1,
  });
  const surface = new THREE.Mesh(g, fabric);
  surface.name = "cloth-surface";
  surface.castShadow = surface.receiveShadow = true;
  surface.raycast = () => undefined;
  (mesh.material as THREE.Material).visible = false;
  mesh.add(surface);
  mesh.userData.clothSurface = { stencil, own, coarse: new Float32Array(3 * n), surface } satisfies ClothSurface;
  layClothSurface(mesh);
}

/** Lay a cloth's drawn surface through its mesh's points now. */
function layClothSurface(mesh: THREE.Mesh): void {
  const cs = mesh.userData.clothSurface as ClothSurface | undefined;
  if (!cs) return;
  const P = (mesh.geometry as THREE.BufferGeometry).getAttribute("position").array as Float32Array;
  for (let i = 0; i < cs.own.length; i++) {
    const k = 3 * cs.own[i]!;
    cs.coarse[k] = P[3 * i]!;
    cs.coarse[k + 1] = P[3 * i + 1]!;
    cs.coarse[k + 2] = P[3 * i + 2]!;
  }
  const g = cs.surface.geometry as THREE.BufferGeometry, attr = g.getAttribute("position") as THREE.BufferAttribute;
  applyStencil(cs.stencil, cs.coarse, attr.array as Float32Array);
  attr.needsUpdate = true;
  g.computeVertexNormals();
  g.computeBoundingSphere();
}

/** Show a cloth as data (its particle mesh, for the pressure coat) or as fabric (its drawn surface). */
function showClothSurface(mesh: THREE.Mesh, fabric: boolean): void {
  const cs = mesh.userData.clothSurface as ClothSurface | undefined;
  if (!cs) return;
  cs.surface.visible = fabric;
  (mesh.material as THREE.Material).visible = !fabric;
}

/**
 * The id a ride camera names a body of the view by (`data-ride` `bodies`): a kernel body's `bodyId`, a mesh body's
 * feature, else a feature id or the object's name. Before the body's own ids were read here, a document's box was no
 * body to ride (browser_matrix_ride, 2026-11-03): its mesh carries `bodyId` only.
 */
function rideId(o: THREE.Object3D): string | undefined {
  const id = o.userData?.bodyId ?? o.userData?.meshBodyFeatureId ?? o.userData?.featureId ?? o.name;
  return typeof id === "string" && id ? id : undefined;
}

/** A wind as its vector (m/s toward east and north) from its speed and the direction it blows toward. */
function windVector(speedMps: number, toward: readonly [number, number]): [number, number] {
  const n = Math.hypot(toward[0], toward[1]) || 1;
  return [(toward[0] / n) * speedMps, (toward[1] / n) * speedMps];
}
