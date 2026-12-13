// @ts-nocheck — verbatim cad-x engine/UI; predates our stricter tsconfig (noUncheckedIndexedAccess/noImplicitOverride). Preserve as-is per port rules.
import type { Kernel } from "../kernel";
import type { OccApi, ShapeHandle, MeshData } from "../kernel/occ/api";
import { V, pointFromPlane, type Frame, type Vec3 } from "../kernel/geom";
import type { Id } from "@commandagi/3d-core/ids";
import type { BooleanMode, ThreeDDocument, Feature, ProfileRef, RodFeature } from "@commandagi/3d-core/types";
import { boundDocument } from "./fieldPath";
import { consumesBodyState, evaluationOrder, featureDependencies } from "@commandagi/3d-core/feature-graph";
import { sizedHole, tappedHole, tappedThread } from "@commandagi/3d-core/hole-sizes";
import { ConstructionUnresolved, axisSegment, placeDatumAxis, placeDatumPlane, placeDatumPoint } from "@commandagi/3d-core/construction-features";
import { bodiesReader } from "./construction-reader";
import { extendEdges, fillOpenings, oneShape, replaceFace, surfaceWires, trimByPlane, trimBySurface, untrim } from "./surfaces";
import { cosmeticThreadRings } from "./cosmetic-threads";
import { solveSketch, type SketchSolveResult } from "./sketch/solver";
import { sketchPinFixer } from "./sketch/external";
import { remakeTexts, sketchRecordFixer } from "./sketch/makers";
import { prepareMountedSketch } from "@commandagi/2d-core/sketch";
import { padIndex } from "@commandagi/3d-core/terminals";
import { conductorPlan, viaPlan, resolveBodyMeta } from "@commandagi/3d-core/conductor";
import {
  buildBarrelSolids,
  buildTraceSolid,
  fuseConductorSolids,
} from "@commandagi/3d-core/conductor-build";
import { sketchProjectionFixer } from "./sketch/projections";
import { detectRegions, profileRegions, sketchRegions, type Loop2D, type Region2D } from "./sketch/loops";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import { datumPlaneFrom } from "@commandagi/3d-core/datum-planes";
import {
  applyPlanarMates,
  dropPlanarMates,
  unheldComponents,
  type UnheldComponent,
} from "@commandagi/3d-core/planar-mate";
import {
  buildRegionFace,
  buildWire,
  datumPlaneToFrame,
  resolveAxis,
  resolvePlaneFrame,
  resolveSketchMount,
  type SketchMount,
} from "./ops/build";
import { resolveEdgesAcross, resolveFacesAcross, type AmbiguousRef } from "./topology";
import { describeQuery, selectEdges, selectFaces, type FeatureSnapshot, type SelectContext } from "./select";
import { isTopoSelector, type TopoTarget } from "@commandagi/3d-core/types";
import { moveHoleCut, moveThreadZone, type ThreadZone } from "@commandagi/3d-core/interference";
import type { HoleObservation } from "@commandagi/3d-core/observation";
import { fastenerBodies, type SeatKeeper } from "./fastener-solids";
import { samplePath, sketchToLoop } from "./path";
import { wrapRegionsToCylinder } from "./wrap";
import { DEFAULT_K_FACTOR as K_FACTOR } from "./sheetmetal";
import { developedOf, flangeBendLine, recognizeSheet, type CornerCut, type FlatBend } from "./sheet-unfold";
import { sheetRules } from "@commandagi/3d-core/sheet-metal";
import { sectionOutline, sectionSize, type FrameMemberCut } from "@commandagi/3d-core/weldment";
import type { DatumPlane } from "@commandagi/3d-core/types";
import { modifyMesh, meshInModifierSpace } from "@commandagi/3d-core/mesh-modifiers";
import { subdivide, type PolyMesh } from "@commandagi/3d-core/subdiv";
import { unwrapMesh, type UnwrappedMesh } from "./meshUnwrap";
import { placeBodyPhysics, placeJoint, type AssetBodyPhysics, type LinkedPhysics } from "../../sim/assetPhysics";
import { linkedModelCacheKey, placementInputs, unknownInputs } from "@commandagi/3d-core/linked-assets";
import { declaredBodyId, namesBody } from "@commandagi/3d-core/body-names";
import type { MaterialDef } from "@commandagi/3d-core/materials";
import type { Material as ThreeMaterial } from "three";
import type { SourceMaterial } from "@commandagi/3d-core/source-materials";
import { makeHumanCorpus } from "@commandagi/3d-core/makehuman/corpus";
import {
  makeHumanBodyMesh,
  makeHumanRenderMesh,
  makeHumanRenderPositions,
  makeHumanThoraxSpineFromBones,
} from "@commandagi/3d-core/makehuman/feature";
import { bindThoraxSpine } from "@commandagi/3d-core/makehuman/ribs";
import type { PosedBone } from "@commandagi/3d-core/rig";
import {
  isRefusal,
  type Body as GeometryBody,
  type Geometry,
  type Op,
  type PlanarPath,
  type Profile,
  type Refusal,
  type SpacePath,
  type SweepFrame,
} from "./geometry";
import { curveStartPlane, curveStations, curveWire, frameTurn, sampleCurve, spaceCurveOf } from "./space-curve";
import { OccGeometry } from "./geometry-occ";
import { threadGroove } from "./thread-profile";
import { arrayBytes, keyText, sha256Hex, type FeatureCache } from "./feature-cache";
import type { Frontier, FrontierDelta } from "./frontier";
import { composeRigid, movedMesh, rigidOf, type BodyInstance, type DrawnInstance } from "./instances";
import { composeMatrices, instancedMeshBody, placementMatrix, type MeshInstance } from "./mesh-instance";
import { bodiesById, bodyMoves, documentPorts, documentRods, rodFileRef, turn, type PlacedDocument, type PortFrame, type RodGeom } from "./rods";
import { MESH_DEFLECTION, sourceShape, type BuiltSource } from "./sources";
import { restoredPlaced, type PlacedBuilds, type PlacedResult } from "./placed-builds";


export interface Body {
  /** Unique id for this body within the rebuild (stable per-rebuild only). */
  id: string;
  shape: ShapeHandle;
  /** Feature lineage used by non-destructive semantic visibility filters. */
  featureIds: Id[];
  /** A placed copy of a shape, moved rigidly (`./instances.ts`): meshed and observed once per source. */
  instance?: BodyInstance;
  /** A fastener's piece (no feature made it): the bodies its stack bears on (`./focus.ts` reads it). */
  bearsOn?: string[];
}

/**
 * What one request's rebuilds share, by its `parts` map (the same map at every depth): each placed solid file imported
 * once, and each placed 3D document rebuilt once, however often they are placed.
 */
const placedOnce = new WeakMap<Map<string, LoadedPart>, { solids: Map<LoadedPart, ShapeHandle>; documents: Map<LoadedPart, PlacedResult> }>();

/** A flange's bend line on the face it rises from, and the sheet there. */
interface BendLine {
  A: Vec3;
  B: Vec3;
  D: Vec3;
  N: Vec3;
  W: Vec3;
  t: number;
  r: number;
}

/** A flat pattern's bends, in the flat body's coordinates, and the normal of the face the pattern is drawn from. */
export interface FlatPatternInfo {
  bends: FlatBend[];
  normal: Vec3;
}

export interface SolvedSketchInfo {
  feature: Id;
  /**
   * WHAT THIS SKETCH IS DRAWN ON — a datum plane's frame, or an UNWRAPPED DOMAIN.
   *
   * This was `frame: Frame`, and that type was the reason a conductor on a moulded surface could not
   * be built at all: `resolvePlaneFrame` refuses an unwrap by name (correctly — an atlas has no
   * single origin, normal or x-axis), so the sketch feature threw, no entry was registered, and the
   * conductor arm reported "sketch did not evaluate" two stages before the geometry it was about.
   * The SOLVE was never the obstacle: PlaneGCS works in an abstract 2D domain and an unwrapped
   * surface is one.
   *
   * Consumers that genuinely need one plane call {@link sketchFrame}, which REFUSES an unwrap
   * naming the sketch — rather than being handed one chart's frame, which would place their geometry
   * somewhere nobody drew it.
   */
  mount: SketchMount;
  sketch: Sketch;
  /** Every region a profile can name: the outer regions first, then each hole as a region of its own. */
  regions: Region2D[];
  /** How many of `regions` are outer regions: what a profile that names no region takes. */
  primary: number;
  /**
   * The solve's own report — which constraints CONFLICT or are REDUNDANT, what was skipped, what is
   * driven — by sketch id. Absent when the solve threw (the feature's error says why). `sketch.dof` and
   * `sketch.solveStatus` are the persisted half; this is the half that only exists after a solve.
   */
  solve?: SketchSolveResult;
}

/**
 * THE ONE PLANE a consumer needs, or the refusal saying there is not one.
 *
 * Everything that projects through a single plane — an extrude's direction, a revolve's axis check,
 * a swept profile, the viewport's cursor ray — is a plane-only operation, and an atlas of curved
 * charts is not a plane. Answering with the first chart's frame would be the nearest fit this repo
 * forbids; answering `null` would let each caller invent its own recovery. So it throws, once, with
 * the sketch named.
 */
export function sketchFrame(info: SolvedSketchInfo): Frame {
  if (info.mount.kind !== "plane")
    throw new Error(
      `sketch "${info.feature}" is mounted on the UNWRAPPED domain "${info.mount.domain.id}", an ` +
        `atlas of ${info.mount.domain.charts.length} flattened face(s). It has no single origin, ` +
        `normal or x-axis, and this operation projects through one plane. Conductors on an ` +
        `unwrapped surface go through model/conductor's patches instead`,
    );
  return info.mount.frame;
}

/** The same, for a caller that has something else to draw when there is no plane. */
export function sketchFrameOrNull(info: SolvedSketchInfo): Frame | null {
  return info.mount.kind === "plane" ? info.mount.frame : null;
}

export interface FeatureResult {
  /** Tool solid before boolean combination (patternable features only). */
  tool: ShapeHandle | null;
  operation: BooleanMode;
  /** Snapshot of body shapes that exist immediately after this feature ran. */
  bodiesAfter: ShapeHandle[];
}

/** A kernel-free triangle-mesh body (from a `meshBody` feature — generated/imported mesh). Rendered
 *  directly by the viewport; never an OCC shape. */
export interface MeshBodyData {
  id: string;
  featureId: Id;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Packed 0..1 atlas UVs (from {@link unwrapMesh}, or baked on the feature) so the body is paintable —
   *  parallel to `positions`. Every mesh body carries a real unwrap; there is no runtime fallback. */
  uv: Float32Array;
  /** Appearance carried by a linked WRL/glTF/OBJ asset when the source provided one. */
  sourceMaterial?: MaterialDef;
  /** Authored texture UVs, kept separate from `uv` (which remains the document's paint atlas). */
  sourceUv?: Float32Array;
  /** Each vertex's index in its linked file (the file's own vertex, which a cloth binding's pins name), parallel to `positions`. */
  sourceVertex?: Uint32Array;
  /** Runtime-only authored Three materials retained by a linked triangle asset. */
  sourceMaterials?: ThreeMaterial[];
  /** Serializable authored materials retained by a direct meshBody import. */
  sourceMaterialDefs?: SourceMaterial[];
  /** Contiguous index ranges selecting entries in `sourceMaterials`. */
  materialGroups?: MeshMaterialGroup[];
  /** How a CAGE-resolution pose becomes these render positions. Absent unless the body is refined. */
  refinement?: MeshBodyRefinement;
  /** What a placed asset declares of this body for a simulation (`sim/assetPhysics.ts`). */
  physics?: AssetBodyPhysics;
  /**
   * A placed model drawn as an instance of its file (`./mesh-instance.ts`): the file's arrays, shared by its
   * placements, and the placement's matrix. `positions` and `normals` are then made from them when read.
   */
  instance?: MeshInstance;
}

/**
 * A body whose RENDER surface is a refinement of a coarser CONTROL CAGE.
 *
 * THE ORDER IS SKIN THE CAGE, THEN REFINE, and this interface is the shape that makes the other order
 * unreachable rather than merely discouraged. `cageRest` is the vertex set the skin weights index, so the
 * viewport's `deform()` is handed THAT and never `MeshBodyData.positions`; `refine` is the only way from a
 * posed cage to the render buffer, and it takes a cage. Refining first and skinning after would low-pass
 * the pose along with the shape — a bent elbow would lose its crease — and would also skin 218,586
 * vertices per frame instead of 14,517.
 *
 * This is also the reason `SkinBinding.space` was DELETED rather than implemented. It declared the same
 * fact as a free-form document string that nothing read, so a document could claim `"mesh"` for a body
 * whose weights are cage-indexed and no code would disagree. The resolution a weight set belongs to is a
 * property of the MESH DATA, not a choice a document gets to record: here it travels with the arrays it
 * describes and cannot be set to a value that is false.
 */
export interface MeshBodyRefinement {
  /** The cage-resolution REST surface, interleaved xyz — what the skin weights index. */
  readonly cageRest: Float32Array;
  /**
   * Posed cage positions → render positions, in the same vertex order as `MeshBodyData.positions`.
   *
   * `bones` is the posed armature that produced `cagePositions`, and it is not decoration. A refinement
   * may carry a DETAIL CHANNEL anchored to the skeleton rather than to the skin — the makeHuman body's
   * thorax rib cage is one — and such a channel has to be told how the skeleton moved or its relief stays
   * where the rest skeleton was while the skin walks off it. On screen that is not "the detail did not
   * follow": it is relief SLIDING UNDER THE SURFACE, which is worse than having none. A refinement that
   * needs the chain and is not given it must throw rather than render the rest field onto a posed body.
   */
  readonly refine: (cagePositions: ArrayLike<number>, bones?: readonly PosedBone[]) => Float32Array;
}

export interface MeshMaterialGroup {
  start: number;
  count: number;
  materialIndex: number;
}

/** Gather interleaved xyz through a vertex remap (the unwrap's split). */
function gatherVec3(source: ArrayLike<number>, map: Uint32Array): Float32Array {
  const out = new Float32Array(map.length * 3);
  for (let i = 0; i < map.length; i++) {
    const s = map[i]! * 3;
    out[i * 3] = source[s]!;
    out[i * 3 + 1] = source[s + 1]!;
    out[i * 3 + 2] = source[s + 2]!;
  }
  return out;
}

// A mesh body's unwrap is deterministic + immutable once created, so memoize it across rebuilds (keyed by
// feature id + vertex count) — unwrapping a 24k-tri sculpt on every edit would be wasteful. Bounded: the oldest
// goes first (never all at once: a worker's answers arriving into a cleared cache would each ask again).
//
// WHAT IS CACHED IS THE ATLAS, NOT THE GEOMETRY, and that distinction was a live defect: the key is
// `feature:vertexCount:indexCount`, which a morph does not change, so returning `uw.positions` handed back
// the geometry of whatever body was built FIRST. Drag a `makeHuman` slider and the shape stopped moving.
// Positions and normals are therefore re-gathered from the CURRENT arrays through the unwrap's own split
// map on every call, while the atlas (uv, indices, split) is reused — which is what you want anyway: a
// paint atlas that re-packed itself on every slider drag would slide the painting across the body.
const unwrapCache = new Map<string, UnwrappedMesh>();
const atlasIds = new WeakMap<object, string>();
let atlasCount = 0;
/** A name for one mesh object, while it lives: the key of the atlas its placements share. */
const atlasId = (mesh: object): string => atlasIds.get(mesh) ?? atlasIds.set(mesh, `atlas#${++atlasCount}`).get(mesh)!;
const UNWRAPS_KEPT = 1024;

/**
 * Where an unwrap runs when it is not here: the page's mesh worker (`./mesh-off-thread.ts`). It is given the body's
 * arrays and answers into this cache (`keepUnwrap`); until then the body is drawn unsplit with an empty atlas. A shared
 * assembly's placed meshes held the page's thread 1.4 s here (docs/verification.md, 2026-11-07). Null: unwrapped here.
 */
let unwrapAway: ((key: string, positions: Float32Array, normals: Float32Array, indices: Uint32Array) => void) | null = null;
export function unwrapOffThread(away: typeof unwrapAway): void {
  unwrapAway = away;
}
/** An unwrap made elsewhere for `key`: the next rebuild draws its body with it. */
export function keepUnwrap(key: string, uw: UnwrappedMesh): void {
  if (unwrapCache.size >= UNWRAPS_KEPT) unwrapCache.delete(unwrapCache.keys().next().value!);
  // Only the atlas is read (the split gathers each body's own arrays): the unwrap's copy of the split geometry is not
  // kept. Kept, it was 300 MB of the 1970s office's 665 MB of arrays on the page (owner, 2026-11-21).
  unwrapCache.set(key, { ...uw, positions: NO_FLOATS, normals: NO_FLOATS });
}
const NO_FLOATS = new Float32Array(0);
function meshBodyDataFrom(
  id: string,
  featureId: Id,
  positions: Float32Array,
  normals: Float32Array,
  indices: Uint32Array,
  bakedUv?: Float32Array,
  sourceMaterial?: MaterialDef,
  sourceUv?: Float32Array,
  sourceMaterials?: ThreeMaterial[],
  materialGroups?: MeshMaterialGroup[],
  sourceMaterialDefs?: SourceMaterial[],
  // In the vertex order of `positions` as passed in — this function composes it with the atlas split below.
  cageRefinement?: MeshBodyRefinement,
  sourceVertex?: Uint32Array,
  /** The arrays are a placed file's, kept between draws (`placedMesh`), and never written: their gather is kept too. */
  placed = false,
  /**
   * The placed file's own mesh, when the placement moves and scales it uniformly: its atlas is the same in every such
   * placement (the unwrap is normalised to the unit square), so it is unwrapped once per file, not once per placement.
   * The 1970s office places 20 files 86 times: 86 unwraps took 3.5 s of a kernel worker's first build (2026-11-21).
   */
  atlasOf?: object,
): MeshBodyData {
  // A baked unwrap (sculpt commit / a reopened document) travels with matching geometry — use it verbatim.
  if (bakedUv && bakedUv.length === (positions.length / 3) * 2) {
    return {
      id,
      featureId,
      positions,
      normals,
      indices,
      uv: bakedUv,
      sourceMaterial,
      sourceUv,
      ...(sourceVertex ? { sourceVertex } : {}),
      sourceMaterials,
      materialGroups,
      sourceMaterialDefs,
      refinement: cageRefinement,
    };
  }
  const key = `${atlasOf ? atlasId(atlasOf) : featureId}:${positions.length}:${indices.length}`;
  let uw = unwrapCache.get(key);
  // A body that refines a cage is being edited: its atlas is made here, so a stroke never lands on an empty one.
  if (!uw && unwrapAway && !cageRefinement) {
    unwrapAway(key, positions, normals, indices);
    return {
      id,
      featureId,
      positions,
      normals,
      indices,
      uv: new Float32Array((positions.length / 3) * 2),
      sourceMaterial,
      sourceUv,
      ...(sourceVertex ? { sourceVertex } : {}),
      sourceMaterials,
      materialGroups,
      sourceMaterialDefs,
    };
  }
  if (!uw) {
    uw = unwrapMesh(positions, normals, indices);
    keepUnwrap(key, uw);
  }
  // The same arrays through the same split gather the same: a placed file's arrays are kept between draws
  // (`placedMesh`), and gathering them again on each draw was 0.7 s of a shared assembly's open (2026-11-08).
  const keep = placed && !cageRefinement;
  const had = keep ? splitGathered.get(positions) : undefined;
  const gathered =
    had && had.uw === uw && had.normals === normals && had.sourceUv === sourceUv && had.sourceVertex === sourceVertex
      ? had
      : splitGather(uw, positions, normals, sourceUv, sourceVertex);
  if (keep && gathered !== had) splitGathered.set(positions, gathered);
  return {
    id,
    featureId,
    positions: gathered.drawnPositions,
    normals: gathered.drawnNormals,
    indices: uw.indices,
    uv: uw.uv,
    refinement: cageRefinement && {
      cageRest: cageRefinement.cageRest,
      // The atlas split sits BETWEEN the refined surface and the GPU buffer, so a posed refinement has to
      // travel through it too or the render positions would be a permutation of the right answer. The
      // posed bone chain passes straight through: it describes the POSE, not the vertex order.
      refine: (cage, bones) => gatherVec3(cageRefinement.refine(cage, bones), uw.sourceVertexIndices),
    },
    sourceMaterial,
    sourceUv: gathered.drawnSourceUv,
    ...(gathered.drawnSourceVertex ? { sourceVertex: gathered.drawnSourceVertex } : {}),
    sourceMaterials,
    materialGroups,
    sourceMaterialDefs,
  };
}

/**
 * A placed file's mesh through its atlas's split, once for all its placements that move and scale it uniformly (they
 * share its atlas, `meshBodyDataFrom`'s `atlasOf`): the atlas, the split vertices, and the file's texture coordinates
 * and vertex indices through the split. Each placement is then an instance of them with its own matrix
 * (`./mesh-instance.ts`): no placement keeps vertices of its own (they were about 180 MB of the 1970s office's arrays,
 * owner 2026-11-21).
 */
interface SharedSplit {
  uw: UnwrappedMesh;
  positions: Float32Array;
  normals: Float32Array;
  sourceUv?: Float32Array;
  sourceVertex?: Uint32Array;
}
const sharedSplits = new WeakMap<object, SharedSplit>();
function sharedSplit(mesh: LinkedMeshPart): SharedSplit | null {
  const key = `${atlasId(mesh)}:${mesh.positions.length}:${mesh.indices.length}`;
  let uw = unwrapCache.get(key);
  // Unwrapped here when no worker unwraps it (the kernel's own workers, a test); else the worker's answer comes back.
  if (!uw && !unwrapAway) {
    keepUnwrap(key, unwrapMesh(mesh.positions, mesh.normals, mesh.indices));
    uw = unwrapCache.get(key);
  }
  if (!uw) return null;
  const had = sharedSplits.get(mesh);
  if (had?.uw === uw) return had;
  const g = splitGather(uw, mesh.positions, mesh.normals, mesh.sourceUv, mesh.sourceVertex);
  const made: SharedSplit = { uw, positions: g.drawnPositions, normals: g.drawnNormals, ...(g.drawnSourceUv ? { sourceUv: g.drawnSourceUv } : {}), ...(g.drawnSourceVertex ? { sourceVertex: g.drawnSourceVertex } : {}) };
  sharedSplits.set(mesh, made);
  return made;
}
/**
 * A placed file's own arrays while its atlas is made elsewhere (`unwrapAway`, which asks once per file): the file as it
 * was read, with an empty atlas shared by its placements like its split (`sharedSplit`).
 */
const emptyAtlas = new WeakMap<object, Float32Array>();
function unsplitAtlas(mesh: LinkedMeshPart): Float32Array {
  unwrapAway?.(`${atlasId(mesh)}:${mesh.positions.length}:${mesh.indices.length}`, mesh.positions, mesh.normals, mesh.indices);
  return emptyAtlas.get(mesh) ?? emptyAtlas.set(mesh, new Float32Array((mesh.positions.length / 3) * 2)).get(mesh)!;
}

interface SplitGathered {
  uw: UnwrappedMesh;
  normals: Float32Array;
  sourceUv?: Float32Array;
  sourceVertex?: Uint32Array;
  drawnPositions: Float32Array;
  drawnNormals: Float32Array;
  drawnSourceUv?: Float32Array;
  drawnSourceVertex?: Uint32Array;
}
const splitGathered = new WeakMap<Float32Array, SplitGathered>();

/** A mesh's arrays through its unwrap's split: each split vertex takes its source vertex's values. */
function splitGather(uw: UnwrappedMesh, positions: Float32Array, normals: Float32Array, sourceUv?: Float32Array, sourceVertex?: Uint32Array): SplitGathered {
  const split = uw.sourceVertexIndices;
  let remappedSourceUv: Float32Array | undefined;
  if (sourceUv && sourceUv.length === (positions.length / 3) * 2) {
    remappedSourceUv = new Float32Array(split.length * 2);
    for (let i = 0; i < split.length; i++) {
      const source = split[i]!;
      remappedSourceUv[i * 2] = sourceUv[source * 2]!;
      remappedSourceUv[i * 2 + 1] = sourceUv[source * 2 + 1]!;
    }
  }
  return {
    uw,
    normals,
    sourceUv,
    sourceVertex,
    drawnPositions: gatherVec3(positions, split),
    drawnNormals: gatherVec3(normals, split),
    drawnSourceUv: remappedSourceUv,
    ...(sourceVertex && sourceVertex.length === positions.length / 3 ? { drawnSourceVertex: Uint32Array.from(split, (i) => sourceVertex[i]!) } : {}),
  };
}

/**
 * Decoded geometry for a LINKED external part (`externalPart` feature), keyed by Drive `fileId` in the
 * store's `partGeomCache`. The store fetches + decodes the foreign file once (async), then hands this map
 * to {@link rebuild} so the placed part is tessellated into a first-class viewport body (id === feature.id
 * → pickable, gizmo-attachable, sim/constraint-wired). Three flavors:
 *   • `document` — a 3D document in code, run (re-rebuilt against the same kernel; nested parts resolve
 *               through the same `parts` map).
 *   • `solid` — foreign STEP/IGES text (imported via the OCC kernel, same as the `import` feature).
 *   • `mesh`  — triangle soup (GLB/glTF/OBJ/STL); rendered as a mesh body (see route-D note in the
 *               externalPart case for its selectability gap).
 */
export type LoadedPart =
  | { kind: "document"; doc: ThreeDDocument }
  /** A rod's strands file (`<rod file>`): its polylines (mm, each root first). */
  | { kind: "strands"; strands: Vec3[][] }
  | {
      kind: "solid";
      format: "step" | "iges";
      /** The file: its bytes as read (the kernel takes them without a string being made of them), or its text. */
      data: string | Uint8Array;
      /** `./sources.ts` sourceKey, when the file's sha256 is known. */
      key?: string;
    }
  | {
      kind: "mesh";
      positions: Float32Array;
      normals: Float32Array;
      indices: Uint32Array;
      /** Dominant source appearance used by non-material-aware consumers. */
      sourceMaterial?: MaterialDef;
      /** Authored texture UVs; the rebuild remaps these across paint-atlas seam splits. */
      sourceUv?: Float32Array;
      /** Each vertex's index in the file (the loader draws each triangle's corners apart); remapped as `sourceUv` is. */
      sourceVertex?: Uint32Array;
      /** Runtime-only linked source materials (including decoded texture maps). */
      sourceMaterials?: ThreeMaterial[];
      /** Index ranges preserving per-mesh / multi-material assignments. */
      materialGroups?: MeshMaterialGroup[];
      /** The rigid bodies, mass properties, materials and joints the asset declares (a SimReady USD stage). */
      physics?: LinkedPhysics;
      /**
       * A placed 3D document the service built alone (`./observedPart.ts`): each of its bodies' triangles (in indices),
       * drawn as the body `<placement>/<id>`, so what the assembly states of that body applies to it.
       */
      bodies?: Array<{ id: string; start: number; count: number }>;
      /**
       * Each of `bodies` as a mesh of its own, parallel to it: the arrays the service sent for it. A draw cut each body
       * out of the joined mesh again (`cutSubMesh`: 0.6 s of a shared assembly's open, 2026-11-08).
       */
      bodyMeshes?: Array<{ positions: Float32Array; normals: Float32Array; indices: Uint32Array; atlasUv?: Float32Array; materialGroups: MeshMaterialGroup[] }>;
      /**
       * Each body's paint atlas (0..1 per body), parallel to `positions`: a placed document's bodies are the service's
       * B-rep faces, atlased per face as the document's own bodies are (`../ui/paintAtlas.ts`), so the page does not
       * unwrap them (`./meshUnwrap.ts` took 4 s of a shared assembly's open, docs/verification.md 2026-11-07).
       */
      atlasUv?: Float32Array;
      /** That placed 3D document itself: what it places that is not its geometry (its units, ../ui/designUnits.ts). */
      document?: ThreeDDocument;
    };

/**
 * A decoded kernel-free "reality"/captured primitive (point cloud, gaussian-splat volume, skeleton, or
 * scalar volume). Rebuild decodes the feature's plain-number arrays into typed arrays once; the viewport
 * renders each `kind` directly. Never an OCC shape. See the corresponding *Feature types in app-3d-design.
 */
export type ExtraPrimitive =
  | {
      kind: "pointCloud";
      id: string;
      featureId: Id;
      positions: Float32Array;
      colors: Float32Array | null;
      pointSize: number;
    }
  | {
      kind: "splat";
      id: string;
      featureId: Id;
      count: number;
      positions: Float32Array;
      scales: Float32Array;
      rotations: Float32Array;
      colors: Float32Array;
      /** SH degree of the source (0 = DC only). */
      shDegree: number;
      /** Higher-band SH coefficients (interleaved per-splat, per-coeff RGB) or null. */
      sh: Float32Array | null;
    }
  | {
      kind: "molecule";
      id: string;
      featureId: Id;
      positions: Float32Array;
      elements: Int32Array;
      bonds: Int32Array;
      chains: Int32Array | null;
      /** Composable view layers (bonds/electron/nucleus). Undefined → classic ball-and-stick. */
      representation?: {
        bonds?: "none" | "wire" | "ball-stick" | "spacefill";
        electron?: "none" | "cloud";
        nucleus?: "none" | "nuclei";
      };
    }
  | {
      kind: "graph";
      id: string;
      featureId: Id;
      nodePositions: Float32Array;
      nodeSizes: Float32Array | null;
      nodeColors: Float32Array | null;
      nodeGroups: Int32Array | null;
      edges: Int32Array;
      directed: boolean;
    }
  | {
      /** A `rod` feature: its strands as polylines (mm) and the radius it is drawn at (it makes no body). */
      kind: "rod";
      id: string;
      featureId: Id;
      strands: Float32Array[];
      /** 0: its material's row gives it (`material`). */
      radius: number;
      material?: string;
      /** Its colour, from its body data (`<body id=<rod id> material={{ color }}>`). */
      color?: string;
      /** A ribbon: its width and the direction of its width at its start. */
      ribbon?: { width: number; up?: Vec3 };
    }
  | {
      /** A `curve` feature: its centre line as a polyline (it makes no body). */
      kind: "curve";
      id: string;
      featureId: Id;
      positions: Float32Array;
      closed: boolean;
    }
  | {
      kind: "skeleton";
      id: string;
      featureId: Id;
      positions: Float32Array;
      radii: Float32Array | null;
      parents: Int32Array;
      nodeTypes: Int32Array | null;
    }
  | {
      kind: "volume";
      id: string;
      featureId: Id;
      dims: [number, number, number];
      spacing: [number, number, number];
      origin: [number, number, number];
      data: Float32Array;
      render: "slices" | "iso";
      iso: number;
      colormap: string;
    };

/** Per-vertex normals by accumulating face normals — used for mesh bodies whose source omitted them. */
function computeVertexNormals(positions: Float32Array, indices: Uint32Array): Float32Array {
  const normals = new Float32Array(positions.length);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i] * 3;
    const b = indices[i + 1] * 3;
    const c = indices[i + 2] * 3;
    const ux = positions[b] - positions[a];
    const uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a];
    const vy = positions[c + 1] - positions[a + 1];
    const vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const vi of [a, b, c]) {
      normals[vi] += nx;
      normals[vi + 1] += ny;
      normals[vi + 2] += nz;
    }
  }
  for (let i = 0; i < normals.length; i += 3) {
    const len = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    normals[i] /= len;
    normals[i + 1] /= len;
    normals[i + 2] /= len;
  }
  return normals;
}

export interface RebuildResult {
  occ: OccApi;
  /**
   * THE DOCUMENT THIS REBUILD ACTUALLY EVALUATED — the one handed in, with every planar assembly
   * constraint re-derived, every parameter binding written through and every fastener stack seated.
   *
   * It is returned rather than kept private because the correction is not a rendering detail: a
   * component whose placement was written behind its mate's back has its BODY built here at the pose
   * the mate holds while `documentPads` — which reads the document — answers from the stale one. The
   * two would then disagree, which is the exact failure this constraint exists to make impossible.
   * So the caller can see, and assert on, what was built.
   */
  doc: ThreeDDocument;
  /**
   * The document as the service built it when it was sent the files the document places: what each placed file states
   * of itself resolved into it (`@commandagi/3d-core/linked-parts`), so a placed part's name, data and mass are read
   * as the checks and the bill read them (`./rebuild-thin.ts`). Absent for a build of the document alone.
   */
  linked?: ThreeDDocument;
  bodies: Body[];
  /** `featureIds` is the body's FEATURE LINEAGE, carried so the viewport can tell the sim compiler
   *  which features produced each body — see sim/compile.ts `BodyGeom.featureLineage`. */
  meshes: { id: string; shape: ShapeHandle; mesh: MeshData; featureIds: Id[]; instance?: BodyInstance & { mesh: MeshData }; /** Drawn as a copy of a source's triangles (`./instances.ts` instanceMeshOf). */ drawn?: DrawnInstance }[];
  /** Non-OCC mesh bodies (generative/imported triangle soup) drawn directly by the viewport. */
  meshBodies: MeshBodyData[];
  /** Non-OCC captured/volumetric primitives (point clouds, gaussian splats, skeletons, scalar volumes). */
  extras: ExtraPrimitive[];
  /** Where rods' ends can be held: the document's ports, its placed files' and its components' pads (`./rods.ts`). */
  ports: PortFrame[];
  /** The rods of the document and of its placed files, where they are, with their ends resolved (`./rods.ts`). */
  rods: RodGeom[];
  /** The 3D documents it places, each with its placement and the ids its bodies have here. */
  placed: PlacedDocument[];
  sketches: Map<Id, SolvedSketchInfo>;
  /** Datum planes created by features, keyed by feature id. */
  datums: Record<string, DatumPlane>;
  /** Each flat pattern's bends and the normal of the face it is drawn from, by its `unfold` feature's id. */
  flatPatterns: Record<Id, FlatPatternInfo>;
  /** Each frame member as its feature cut it (length, end cuts, body), by the `frameMember` feature's id. */
  frames: Record<Id, FrameMemberCut[]>;
  errors: Record<Id, string>;
  /**
   * The ids of `errors` that wait for a placed file the caller has not loaded yet (a placement whose file is not in
   * `parts`, a rod held on a body such a placement makes, a rod whose strands file is not read): not failures, since the
   * same document builds once the file arrives (`@commandagi/3d-core/build-status` `pending`). Absent when none waits.
   */
  pending?: Id[];
  /** Why a fastener stack found no seat, by its id: it stands where its `at` says (`./fastener-solids.ts`). */
  unseated?: Record<string, string>;
  results: Map<Id, FeatureResult>;
  /**
   * Where each `thread` feature cut, in model coordinates, by the body it cut: what tells a screw engaged in a tapped
   * hole from two parts that clash (`@commandagi/3d-core/interference`). A placed part's threads are here too, moved
   * with it.
   */
  threads: ThreadZone[];
  /** Where each hole feature drilled, by the body it drilled, moved as threads are: what a drawing calls out. */
  holes: HoleObservation[];
  /**
   * The bodies before and after each feature that ran without an error, before any body was placed by its
   * `bodyMeta` transform: what a face pick's `createdBy` reads after the rebuild (`./face-picks.ts`). Absent on a
   * result that no kernel rebuilt here (an observation's).
   */
  snapshots?: ReadonlyMap<Id, FeatureSnapshot>;
  /** Wall-clock rebuild time in ms. */
  timeMs: number;
  /** Each feature's own share of it, ms, by feature id. Absent on a result that no kernel rebuilt here. */
  featureMs?: Record<string, number>;
  /**
   * The features whose state came from the feature cache (`RebuildOptions.cache`): they did not run in this rebuild,
   * so `featureMs` has none of them. A placed document's features are `<placement>/<feature>`: from the cache, or
   * from its kept build (`RebuildOptions.placedBuilds`). Absent when neither was given.
   */
  reused?: Id[];
  /**
   * The kept state of the feature cache that each body's shape stands for, by shape. A body resumed from the cache is
   * a twin of the kept shape (`Geometry.keep`), a new handle, so two rebuilds' bodies are the same state when their
   * numbers are equal, not their handles: the preview meshes only the bodies it changed by this (`eval/src/engine.ts`).
   * A shape made after the last step (a body's placement transform, a fastener) has none. Absent with no cache.
   */
  keptAs?: ReadonlyMap<ShapeHandle, number>;
  /**
   * Each body's version after the last step: the key of the step that last wrote it (and its id). Two rebuilds in any
   * kernel that give a body one version made it from the same reads, so one observation of it serves both (a split
   * build's join takes the observations its groups' workers made: eval/src/engine.ts). Absent with no cache.
   */
  versions?: ReadonlyMap<string, string>;
  /** How long each body's tessellation took, ms, by body id: filled when a body's mesh is first read. */
  meshMs?: Record<string, number>;
}

/** The numbers of `RebuildResult.keptAs`: one count for every rebuild, so two rebuilds' kept states never share one. */
let keptStates = 0;

/**
 * Rebuild the entire document into B-rep bodies. Walks the timeline order,
 * evaluating each feature against the OCC kernel. Errors are captured per
 * feature and do not abort the rebuild — downstream features still run where
 * they can, exactly like a history-based parametric modeler.
 */
const KERNEL_FREE_SENTINEL = {
  occ: new Proxy(
    {},
    {
      get() {
        throw new Error(
          "This feature requires the 3D geometry kernel, but the document was rebuilt in kernel-free mode.",
        );
      },
    },
  ),
  gcs: new Proxy(
    {},
    {
      get() {
        throw new Error(
          "This feature requires the 3D constraint kernel, but the document was rebuilt in kernel-free mode.",
        );
      },
    },
  ),
} as Kernel;

/**
 * What a boolean says when every feature it names left no body. Its operands are the bodies it named, so none means
 * it has nothing to act on — and `combine`'s "no bodies" rule (the one that lets a part's first feature make a body)
 * would otherwise make the TOOL the body: a cut that named an observed linked part, drawn from triangles with no
 * b-rep, appeared as its own solid. A named operand that produced nothing is a fact to report, never a new body.
 */
function noOperand(feature: Feature): string {
  const what = feature.type === "combine" ? "combine" : String(feature.operation);
  return (
    `${feature.name ?? feature.id}: this ${what} names ${(feature.consumes ?? []).join(", ")}, and none of them left a body. ` +
    `An observed linked part is drawn from its triangles and is not a solid to combine with, and a feature that failed ` +
    `left none either. Name a feature that made a body, or remove this one.`
  );
}

/**
 * `kernel` may be omitted for documents made entirely from viewport-native scientific primitives
 * (`molecule`, `graph`, point/volume data, and triangle meshes). The sentinel keeps the result shape
 * stable for the viewport while turning an accidentally kernel-bound feature into a clear per-feature
 * rebuild error instead of a null-destructuring crash.
 */
export interface RebuildOptions {
  /**
   * What each step changed, by the hash of what it read (`./feature-cache.ts`, `StepEntry`): a step found here is not
   * run, and its change is applied on the bodies that stand. It serves one kernel alone.
   */
  cache?: FeatureCache<StepEntry>;
  /**
   * The hash of each placed file `parts` holds, by its key (`linkedModelCacheKey`). A step's key holds the hashes of the
   * files it places, at any depth, and "none" for a file `parts` lacks, so a file that arrives (or changes) rebuilds
   * from the first step that places it. Without it a rebuild with placed files does not use the cache.
   */
  partDigests?: ReadonlyMap<string, string>;
  /**
   * Placed files already built (`./sources.ts`), by their `key`: such a file is read from its BRep text, and its bodies'
   * triangles and observation are moved from the source's.
   */
  sources?: ReadonlyMap<string, BuiltSource>;
  /**
   * Placed 3D documents built before, kept outside the kernel (`./placed-builds.ts`), by `placedBuildKey`: such a
   * document's bodies are read from their BRep text instead of built, and each one this rebuild builds is given to
   * `built`. Needs `partDigests`: a key is the hash of the placed file and of what it places.
   */
  placedBuilds?: PlacedBuilds;
  /**
   * The placements the 3D service built (`./rebuild-thin.ts`): their bodies are the observation's, so this pass makes
   * none for them. A shared assembly's 43 placements cost the page's thread 9 s each time it drew them here only for the
   * merge to drop them (docs/verification.md, 2026-11-07).
   */
  served?: (featureId: Id) => boolean;
  /**
   * The bodies the 3D service built, for a pass that builds none (`./rebuild-thin.ts`): what a construction plane, axis
   * or point reads its edges, faces and corners from there.
   */
  observed?: ShapeHandle[];
  /**
   * The steps of this document kept as binary BRep (`./frontier.ts`), by the feature cache's keys: a step the cache
   * does not hold and the frontier does is read from its bytes, not run, and each step that runs is queued for the
   * frontier to write when its owner is idle (`Frontier.settle`). What lets a fresh kernel (a page worker started again, a second worker) continue a document. Needs `cache`.
   */
  frontier?: Frontier;
  /**
   * BODY BY BODY (docs/local-platform.md § the document session, body by body): told each body once the rebuild has made
   * it final, while the rebuild goes on. A body is final after a step when no later step may read it (`finalSteps`):
   * none is a barrier or reads every body, and none names a feature of its lineage. `shape` is the shape the answer
   * holds for it (its `bodyMeta` transform applied), and `kept` the feature cache's kept state that shape is
   * (`RebuildResult.keptAs`), and `version` its version (`RebuildResult.versions`). A body made after the last step (a fastener) is not told: its caller reads it from the answer.
   */
  final?: (body: Body, shape: ShapeHandle, kept: number | undefined, version: string | undefined) => void;
}

/**
 * For each step, which may read bodies it does not name: the last step that reads every body (a barrier, a run of cuts,
 * a feature that names no body but reads them), and the last step that names each feature. Static, before any step
 * runs, and at least as wide as what a step reads when it runs (`scopeOf`): a body is final after step `s` when
 * `s >= lastAll` and no feature of its lineage is named after `s`.
 */
function finalSteps(doc: ThreeDDocument, steps: readonly Id[][], parts: ReadonlyMap<string, LoadedPart> | undefined, served: RebuildOptions["served"]): { lastAll: number; lastNamed: Map<Id, number> } {
  let lastAll = -1;
  const lastNamed = new Map<Id, number>();
  steps.forEach((ids, s) => {
    const f = ids.length === 1 ? doc.features[ids[0]!] : undefined;
    if (!f || !narrowStep(f, parts, served)) return void (lastAll = s);
    const pattern = f.type === "linearPattern" || f.type === "circularPattern" || f.type === "pathPattern";
    const consumes = pattern ? (f.consumes?.length ? f.consumes : doc.features[(f as { seedFeature?: Id }).seedFeature ?? ""]?.consumes) : f.consumes;
    const boolean = f.type === "combine" || ["add", "cut", "intersect"].includes((f as { operation?: string }).operation ?? "") || pattern;
    if (consumes?.length && (boolean || PICKED_TYPES.has(f.type))) for (const id of consumes) lastNamed.set(id, s);
    else if (pattern || readsBodies(f)) lastAll = s;
  });
  return { lastAll, lastNamed };
}

/** Each feature cache's kept seats (`SeatKeeper`), the most recent last: what a stack's seat read is in its key. */
const keptSeats = new WeakMap<FeatureCache<StepEntry>, Map<string, { t: number } | { why: string }>>();
const SEATS_KEPT = 4096;

/**
 * A stack's seat kept by the hash of the stack and of each body it may bear on: its id, its name, its version (the key
 * of the step that last wrote it) and its place (`bodyMeta`'s transform, applied after the steps).
 */
function seatKeeper(cache: FeatureCache<StepEntry>, header: string, versions: ReadonlyMap<string, string>, doc: ThreeDDocument): SeatKeeper {
  const kept = keptSeats.get(cache) ?? keptSeats.set(cache, new Map()).get(cache)!;
  return {
    key(stack, targets) {
      const read: unknown[] = [];
      for (const { body, name } of targets) {
        const version = versions.get(body.id);
        if (version == null) return null;
        read.push([body.id, name, version, doc.bodyMeta?.[body.id]?.transform ?? null]);
      }
      return sha256Hex(`seat 1\n${header}\n${keyText(stack)}\n${keyText(read)}`);
    },
    get(key) {
      const seat = kept.get(key);
      if (seat) {
        kept.delete(key);
        kept.set(key, seat);
      }
      return seat;
    },
    set(key, seat) {
      kept.set(key, seat);
      while (kept.size > SEATS_KEPT) kept.delete(kept.keys().next().value!);
    },
  };
}

/**
 * The scope of a document's frontier (`RebuildOptions.frontier`): the hash of the kernel's engine and build and of
 * everything in the document but its features, parameters, presentation and body rows. An edit of a feature keeps it.
 */
export function frontierScope(doc: ThreeDDocument, kernel: Kernel): string {
  const geo: Geometry = kernel.geometry ?? new OccGeometry(kernel.occ);
  return stepHeader(doc, `${geo.engine} ${geo.build}`);
}

/**
 * The key of the build of the 3D document `parts` holds under `key`, as it is placed (`RebuildOptions.placedBuilds`):
 * the hash of the kernel's engine and build, the file's hash and the hashes of the files it places, at any depth. Null
 * when one of them has no hash (a file not sent, or one that no caller hashed): its build is not kept.
 */
export function placedBuildKey(kernel: Kernel, parts: ReadonlyMap<string, LoadedPart>, digests: ReadonlyMap<string, string>, key: string): string | null {
  if (parts.get(key)?.kind !== "document") return null;
  const chain = placedChain(parts, digests).ofKey(key, []);
  if (/=(none|unhashed)$/m.test(chain)) return null;
  const geo: Geometry = kernel.geometry ?? new OccGeometry(kernel.occ);
  return sha256Hex(`placed 1\n${geo.engine} ${geo.build}\n${chain}`);
}

/**
 * Rebuild `doc0` on `kernel`, at once. The one implementation is {@link rebuildSteps}; this runs its steps without a pause.
 */
export function rebuild(doc0: ThreeDDocument, kernel: Kernel | null, parts?: Map<string, LoadedPart>, options: RebuildOptions = {}): RebuildResult {
  const steps = rebuildSteps(doc0, kernel, parts, options);
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * The same rebuild, giving its event loop a turn between steps: after a step that told a body final
 * (`RebuildOptions.final`), and at least every `everyMs` of building. An isolate that answers in lines (the 3D kernel's
 * Durable Object) sends each body while the rebuild goes on; run at once, its lines left together at the end. The
 * caller holds the kernel for the whole rebuild: nothing else may use it or its feature cache between the steps.
 */
export async function rebuildYielding(
  doc0: ThreeDDocument,
  kernel: Kernel | null,
  parts?: Map<string, LoadedPart>,
  options: RebuildOptions = {},
  { everyMs = 50, pause = () => new Promise<void>((r) => setTimeout(r, 0)) }: { everyMs?: number; pause?: () => Promise<void> } = {},
): Promise<RebuildResult> {
  let told = false;
  const final = options.final;
  const steps = rebuildSteps(doc0, kernel, parts, final ? { ...options, final: (...a) => ((told = true), final(...a)) } : options);
  let since = performance.now();
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (told || performance.now() - since >= everyMs) {
      told = false;
      await pause();
      since = performance.now();
    }
  }
}

/**
 * THE REBUILD, step by step: a generator that yields after each step of the document's evaluation (the step's index)
 * and returns the result. {@link rebuild} runs it at once; {@link rebuildYielding} pauses between steps.
 */
function* rebuildSteps(
  doc0: ThreeDDocument,
  kernel: Kernel | null,
  parts?: Map<string, LoadedPart>,
  options: RebuildOptions = {},
): Generator<number, RebuildResult, void> {
  const activeKernel = kernel ?? KERNEL_FREE_SENTINEL;
  // The page's kernel is its sketch solver alone (the store's `{ gcs }`: the b-rep kernel is the service's), so a
  // document that needs no b-rep is built here with no `occ`: a feature that asks for one is told so, as kernel-free.
  const { gcs } = activeKernel;
  const kernelOcc = activeKernel.occ ?? KERNEL_FREE_SENTINEL.occ;
  /**
   * The feature cache's twin of each body, by its shape, made once and kept in every state after it while the body is
   * that shape (`captureState`). A twin of every body after every step is quadratic in a document's bodies: the pallet
   * rack at three bays (69 bodies, 365 steps) made 27,057 twins and at six bays filled the kernel's 4 GiB (now 697 twins,
   * 69 MB), and the exocortex helmet's 600 placements passed it at its 200th step. A kernel call may change its arguments in place, so every
   * handle one takes is forgotten: `runOp`'s inputs, and every call on `occ` below.
   */
  const keptShapes = new Map<ShapeHandle, ShapeHandle>();
  const forget = (v: unknown, depth = 0): void => {
    if (typeof v === "number") keptShapes.delete(v);
    else if (depth < 2 && Array.isArray(v)) for (const x of v) forget(x, depth + 1);
    else if (depth < 2 && v && typeof v === "object" && !ArrayBuffer.isView(v)) for (const x of Object.values(v)) forget(x, depth + 1);
  };
  const occ: OccApi = kernel?.occ
    ? new Proxy(kernelOcc, {
        get(target, key) {
          const value = Reflect.get(target, key);
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            if (keptShapes.size) for (const a of args) forget(a);
            return value.apply(target, args);
          };
        },
      })
    : kernelOcc;
  const start = performance.now();
  // EVERY SOLID IS MADE THROUGH THE GEOMETRY BOUNDARY (`./geometry.ts`), so any engine behind it builds this document.
  // `occ` stays for what reads a body (picks, selectors, sketch mounts) and for the features not behind it yet.
  const geo: Geometry = activeKernel.geometry ?? new OccGeometry(occ);
  const asBody = (h: ShapeHandle): GeometryBody => ({ engine: geo.engine, handle: h });
  const refusalError = (r: Refusal, op: Op): unknown =>
    // The kernel's own error, so a kernel failure is reported in the kernel's words (the catch below).
    r.cause !== undefined ? r.cause : new Error(`${op.op}: ${r.message} (${r.code})`);
  /** `make()`, with a refusal it throws reported in the feature's words: `<what>: <why> (<code>)`. */
  const refusalsAsErrors = <T,>(what: string, make: () => T): T => {
    try {
      return make();
    } catch (e) {
      if (isRefusal(e)) throw new Error(`${what}: ${e.message} (${e.code})`);
      throw e;
    }
  };
  /** One operation; a refusal throws, and `empty` answers a result with no solid in it (a body cut away). */
  function runOp(op: Op, inputs: Record<string, ShapeHandle> = {}, empty?: () => null): ShapeHandle {
    for (const h of Object.values(inputs)) keptShapes.delete(h);
    const a = geo.run(op, Object.fromEntries(Object.entries(inputs).map(([k, h]) => [k, asBody(h)])));
    if (isRefusal(a)) {
      if (empty && a.code === "invalid_result") return empty() as never;
      throw refusalError(a, op);
    }
    return a.body.handle as ShapeHandle;
  }
  const entities = (ids: ShapeHandle[]) => ({ by: "entities" as const, ids });
  const move = {
    translate: (s: ShapeHandle, by: Vec3) => runOp({ op: "translate", body: "s", by }, { s }),
    rotate: (s: ShapeHandle, origin: Vec3, dir: Vec3, angle: number) =>
      runOp({ op: "rotate", body: "s", axisOrigin: origin, axisDir: dir, angle }, { s }),
    scale: (s: ShapeHandle, center: Vec3, factor: number) => runOp({ op: "scale", body: "s", center, factor }, { s }),
  };

  // Parameter pass: write each parameter's value into its bound feature fields BEFORE evaluating geometry,
  // so a parametric document (box width/height/depth, cylinder radius/height, …) actually reshapes. No-op for
  // docs without parameter bindings. Everything below reads the param-driven `doc`.
  // THE PLANAR ASSEMBLY CONSTRAINT IS RE-DERIVED FIRST — this is "the next rebuild" in W7/W8's
  // must-fail control, and it has to be HERE rather than in a function the tests call by hand.
  //
  // A held component's pose is DERIVED from (u, v, θ, side) on its layer plane. Anything that wrote
  // `feature.placement` or `bodyMeta[id].transform` behind the mate's back — an agent tool merging a
  // `placement` patch, an undo to a state authored before the mate existed, an import, a path nobody
  // has written yet — is discarded here, so the body the user sees is where the mate says it is and
  // the pads it terminates are the same answer. Before this call the snap-back was a property of
  // `applyPlanarMates` alone, and NOTHING in the editor called it outside the mate's own doors: a
  // placement written by any other route persisted indefinitely with the pads left behind.
  //
  // Parameters run after, because a parameter binding can drive a datum plane's offset and the mates
  // are re-derived from the planes the rest of this pass computes anyway.
  //
  // A DANGLING mate (its plane or its component gone) has no pose to derive at all, and
  // `applyPlanarMates` refuses the whole document by name. A refusal that stops the entire rebuild
  // would take the other forty features down with it, so the guard is asked the same question FIRST,
  // the dangling mates are DROPPED for this pass, and every other component is still held. Each
  // dangling answer is recorded against its own component in `errors` — the channel this rebuild
  // already uses to say "this one feature could not be built, and here is why". The refusal is
  // reported, never swallowed and never guessed past, and it no longer takes the snap-back of the
  // other forty components with it.
  let danglingPlanar: UnheldComponent[] = [];
  let heldDoc = doc0;
  try {
    danglingPlanar = unheldComponents(doc0).filter(
      (u) => u.kind === "dangling" || u.kind === "dangling-body",
    );
    // THE DANGLING ONES ARE DROPPED; THE REST ARE STILL HELD. This line used to read
    // `if (danglingPlanar.length === 0) heldDoc = applyPlanarMates(doc0)`, so a single mate whose
    // plane had been deleted turned the snap-back OFF for every other component on the board — a
    // placement written behind any other mate's back then persisted indefinitely, with nothing
    // reporting it, while the comment above claimed each answer was recorded against its own
    // component. That is the acceptance bar's must-fail control silently disabled board-wide by
    // deleting one datum plane.
    heldDoc = applyPlanarMates(
      dropPlanarMates(
        doc0,
        new Set(danglingPlanar.filter((u) => u.kind === "dangling").map((u) => u.mate)),
      ),
    );
  } catch (error) {
    // A refusal from the constraint itself or from the datum-plane chain beneath it (a base that is
    // gone, a cycle). Every mated component carries the sentence, because the chain is what they share.
    const message = error instanceof Error ? error.message : String(error);
    danglingPlanar = (doc0.assembly?.planar ?? []).map((m) => ({
      component: m.component,
      mate: m.id,
      kind: "dangling" as const,
      driftMm: 0,
      detail: message,
    }));
  }
  const doc = boundDocument(heldDoc);

  let bodies: Body[] = [];
  let activeFeatureId: Id | null = null;
  // A BODY IS NAMED BY THE FEATURE THAT MADE IT: its first body by the feature's id, the next ones `<id>:2`, `<id>:3`
  // (docs/formats.md § bodies). A body keeps its id while later features change it. A placement, a material or a
  // copy written under that id stays on that body when a feature is added before it in the timeline: a count over
  // the whole rebuild (`body_N`) renumbered every later body, and its placement moved to another body.
  const madeBy = new Map<Id, number>();
  const lineage = (...sets: readonly (readonly Id[])[]): Id[] => [
    ...new Set([...sets.flat(), ...(activeFeatureId ? [activeFeatureId] : [])]),
  ];
  const newBody = (shape: ShapeHandle, inherited: readonly Id[] = []): Body => {
    const by = activeFeatureId ?? "body";
    const n = (madeBy.get(by) ?? 0) + 1;
    madeBy.set(by, n);
    return { id: n === 1 ? by : `${by}:${n}`, shape, featureIds: lineage(inherited) };
  };
  const touchBody = (body: Body): void => {
    body.featureIds = lineage(body.featureIds);
  };

  // Non-OCC triangle-mesh bodies (generated/imported meshes) — collected alongside the B-rep bodies and
  // drawn directly by the viewport. Independent of the kernel.
  const meshBodies: MeshBodyData[] = [];
  // Preserve authored topology separately from render UV seam splits. Modifiers consume this graph.
  const meshSources = new Map<
    Id,
    Pick<
      import("@commandagi/3d-core/types").MeshBodyFeature,
      | "positions"
      | "indices"
      | "polygons"
      | "uv"
      | "sourceUv"
      | "sourceMaterials"
      | "materialGroups"
    >
  >();
  const consumedMeshes = new Set<Id>();
  // Non-OCC captured/volumetric primitives (point cloud / gaussian splat / skeleton / scalar volume).
  const extras: ExtraPrimitive[] = [];

  const sketches = new Map<Id, SolvedSketchInfo>();
  // Computed once per rebuild and only if something asks: a document with no terminal producers pays
  // nothing, and one with them does not recompute the index per pinned point.
  let padsMemo = null;
  const padsForRebuild = () => (padsMemo ??= padIndex(doc));
  const datums: Record<string, DatumPlane> = {};
  const flatPatterns: Record<Id, FlatPatternInfo> = {};
  const frames: Record<Id, FrameMemberCut[]> = {};
  /** Each flange's bend line as it was built (plain numbers), in build order: where two meet is a corner. */
  const bendLines: Record<Id, BendLine> = {};
  // Construction axes and points placed so far, by feature id (`datumAxis`, `datumPoint`).
  const datumAxes: Record<string, { origin: Vec3; dir: Vec3 }> = {};
  const datumPoints: Record<string, Vec3> = {};
  const errors: Record<Id, string> = {};
  const pending = new Set<Id>();
  const results = new Map<Id, FeatureResult>();
  // The bodies before and after each feature that ran without an error: what a selector's `createdBy` reads.
  const snapshots = new Map<Id, FeatureSnapshot>();
  // Each thread cut with the body it cut (the body's id is read at the end: a body keeps its id, its shape changes).
  const threadCuts = [];
  // Each hole feature's cut with the body it drilled, the same way: what a drawing calls the hole out from.
  const holeCuts = [];

  const ctx = {
    doc,
    occ,
    get bodyShapes() {
      return bodies.map((b) => b.shape);
    },
  };

  // What the feature being evaluated queued through `patternInstance`, for `combinePattern`.
  // `target`: the body the instances join, when their seed made a body of its own (`seedBodies`); else the first.
  let patternTools: { tool: ShapeHandle; op: BooleanMode; target?: Body }[] = [];

  // ---- boolean combination helper ----
  function combine(tool: ShapeHandle, op: BooleanMode): void {
    if (op === "new" || bodies.length === 0) {
      bodies.push(newBody(tool));
      return;
    }
    if (op === "add") {
      // Merge into the primary body.
      const primary = bodies[0];
      primary.shape = runOp({ op: "fuse", bodies: ["a", "t"] }, { a: primary.shape, t: tool });
      touchBody(primary);
      return;
    }
    if (op === "cut") {
      const next: Body[] = [];
      for (const b of bodies) {
        const cut = runOp({ op: "cut", body: "a", tools: ["t"] }, { a: b.shape, t: tool }, () => null);
        if (cut === null) continue; // body fully removed
        b.shape = cut;
        touchBody(b);
        next.push(b);
      }
      bodies = next;
      return;
    }
    if (op === "intersect") {
      const next: Body[] = [];
      for (const b of bodies) {
        const x = runOp({ op: "intersect", bodies: ["a", "t"] }, { a: b.shape, t: tool }, () => null);
        if (x === null) continue;
        b.shape = x;
        touchBody(b);
        next.push(b);
      }
      bodies = next;
    }
  }

  /** The regions a profile reference names, on its sketch's plane: what extrude, revolve and sweep take. */
  function profileOf(profile: ProfileRef): Profile | null {
    const info = sketches.get(profile.sketch);
    if (!info) return null;
    const regions = profileRegions(info, profile.regions);
    return { frame: sketchFrame(info), regions };
  }

  /** The same regions as OCCT faces, for the features that are not behind the boundary yet (coil). */
  function profileFaces(profile: ProfileRef): { frame: Frame; faces: ShapeHandle[] } | null {
    const info = sketches.get(profile.sketch);
    if (!info) return null;
    const regions = profileRegions(info, profile.regions);
    const frame = sketchFrame(info);
    const faces = regions.map((r) => buildRegionFace(occ, frame, r));
    return { frame, faces };
  }

  /** A flange's or a hem's kernel op from its feature and the part's rules. */
  function flangeOf(f: Extract<Feature, { type: "sheetFlange" | "sheetHem" }>, rules: ReturnType<typeof sheetRules>, corners: CornerCut[] = []) {
    const thickness = f.thickness ?? rules?.thickness;
    if (f.type === "sheetHem") return { length: f.length, angle: Math.PI, thickness, bendRadius: f.gap / 2 };
    const t = thickness ?? 0;
    const relief = rules && rules.relief !== "none" ? { kind: rules.relief, width: rules.reliefWidth ?? (t || rules.thickness), depth: rules.reliefDepth ?? (t || rules.thickness) } : undefined;
    return {
      length: f.length, angle: f.angle, thickness, bendRadius: f.bendRadius ?? rules?.bendRadius,
      ...(f.position ? { position: f.position } : {}),
      ...(f.startOffset ? { startOffset: f.startOffset } : {}),
      ...(f.endOffset ? { endOffset: f.endOffset } : {}),
      ...(relief ? { relief } : {}),
      ...(corners.length ? { corners } : {}),
    };
  }
  /**
   * The corner reliefs of flange `f` (its bend line `line`): where its bend meets the bend of a flange built before it
   * on the same face, end to end, the relief its `<sheetCorner>` sets for the two, else the rules'.
   */
  function cornersOf(f: Extract<Feature, { type: "sheetFlange" }>, line: BendLine, rules: ReturnType<typeof sheetRules>): CornerCut[] {
    const order = evalOrder.indexOf(f.id);
    const out: CornerCut[] = [];
    for (const [id, other] of Object.entries(bendLines)) {
      if (id === f.id || evalOrder.indexOf(id) > order || doc.features[id]?.suppressed) continue;
      if (Math.abs(V.dot(other.N, line.N)) < 0.9999 || Math.abs(V.dot(V.sub(other.A, line.A), line.N)) > 1e-4) continue;
      const denom = V.dot(V.cross(line.D, other.D), line.N);
      if (Math.abs(denom) < 1e-4) continue;
      const s = V.dot(V.cross(V.sub(other.A, line.A), other.D), line.N) / denom;
      const corner = V.add(line.A, V.scale(line.D, s));
      const lenOf = (l: BendLine) => V.dist(l.A, l.B);
      const u = V.dot(V.sub(corner, other.A), other.D);
      const tol = line.r + line.t + 1e-3;
      const nearEnd = (x: number, l: BendLine) => Math.abs(x) <= tol || Math.abs(x - lenOf(l)) <= tol;
      if (!nearEnd(s, line) || !nearEnd(u, other)) continue;
      const set = Object.values(doc.features).find((c): c is Extract<Feature, { type: "sheetCorner" }> =>
        !!c && c.type === "sheetCorner" && !c.suppressed && c.flanges.includes(f.id) && c.flanges.includes(id));
      const kind = set ? set.relief : (rules?.cornerRelief ?? "none");
      if (kind === "none") continue;
      const size = set?.size ?? rules?.cornerReliefSize ?? line.r + line.t;
      // Into the sheet from the corner: away from each flange's edge, along the other's bend line.
      out.push({ kind, point: corner, inward: [V.negate(line.W), V.negate(other.W)], size });
    }
    return out;
  }
  /** A flange feature's kernel op on `shape` at `edge`, its bend line recorded and its corners found. */
  function flangeOn(f: Extract<Feature, { type: "sheetFlange" | "sheetHem" }>, shape: ShapeHandle, edge: ShapeHandle, rules: ReturnType<typeof sheetRules>) {
    const plain = flangeOf(f, rules);
    if (f.type !== "sheetFlange") return plain;
    const line = flangeBendLine(occ, shape, edge, plain);
    bendLines[f.id] = line;
    return flangeOf(f, rules, cornersOf(f, line, rules));
  }
  /** A convert's recipe on the bodies `shapes`: the body it converts, its plate and its flanges. */
  function convertRecipe(f: Extract<Feature, { type: "sheetConvert" }>, shapes?: ShapeHandle[]) {
    const rules = sheetRules(doc);
    const [found] = [...resolveTargets("face", "convert: the base face", [f.face], shapes)];
    if (!found || !found[1].length) throw new Error("convert: the base face is not found");
    return { shape: found[0], ...recognizeSheet(occ, found[0], found[1][0]!, f.bendRadius ?? rules?.bendRadius) };
  }
  /** A fold's line, in space: the line of its sketch it names, or the sketch's first line. */
  function foldLine(f: Extract<Feature, { type: "sheetFold" | "sheetForm" }>): [Vec3, Vec3] {
    const info = sketches.get(f.sketch);
    if (!info) throw new Error(`fold ${f.name}: its sketch did not build`);
    const id = f.line ?? Object.entries(info.sketch.segments).find(([, sg]) => sg.type === "line" && !sg.construction)?.[0];
    const ends = id ? sketchSegEndpoints(f.sketch)(id) : null;
    if (!ends) throw new Error(`fold ${f.name}: ${f.line ? `its sketch has no line ${f.line}` : "its sketch has no line"}`);
    return ends;
  }
  function foldOf(f: Extract<Feature, { type: "sheetFold" }>, line: [Vec3, Vec3], rules: ReturnType<typeof sheetRules>) {
    const bendRadius = f.bendRadius ?? rules?.bendRadius ?? rules?.thickness ?? 1;
    return { line, angle: f.angle, bendRadius, ...(rules ? { thickness: rules.thickness } : {}), ...(f.flip ? { flip: true } : {}), ...(f.reverse ? { reverse: true } : {}) };
  }
  /**
   * A bead or a louvre pressed into the sheet `shape` along `line` (`SheetFormFeature`). Its section is an arc of chord
   * `width` and height `depth`, `thickness` thick along it: the sheet less the inner capsule (radius R − t) above its
   * far face, with the outer capsule (radius R) above the face added; both closed by spheres at the line's ends. A
   * louvre keeps one side of the line only, so the hood is open along the line.
   */
  function formOn(f: Extract<Feature, { type: "sheetForm" }>, shape: ShapeHandle, line: [Vec3, Vec3], frame: Frame, t: number): ShapeHandle {
    const w = f.width, d = f.depth, what = `${f.kind === "louvre" ? "louvre" : "bead"} ${f.name}`;
    if (!(d > t)) throw new Error(`${what}: its depth ${d} mm must be more than the sheet's thickness ${t} mm`);
    if (d > w / 2) throw new Error(`${what}: its depth ${d} mm is more than half its width ${w} mm, which no die forms`);
    const R = (w * w / 4 + d * d) / (2 * d), zc = d - R;
    // The inner surface must come through the sheet's far face, or the form is a bump on a solid plate.
    if ((R - t) ** 2 - (zc + t) ** 2 <= 1e-9) throw new Error(`${what}: the sheet (${t} mm) is too thick for a form ${d} mm deep and ${w} mm wide`);
    const N = f.reverse ? V.negate(frame.n) : frame.n;
    const [a, b] = line, L = V.dist(a, b), dir = L > 1e-9 ? V.normalize(V.sub(b, a)) : frame.u, mid = V.scale(V.add(a, b), 0.5);
    const A = V.add(a, V.scale(N, zc)), B = V.add(b, V.scale(N, zc)), reach = L / 2 + R + 2;
    const capsule = (r: number) => {
      const ends = { s0: runOp({ op: "sphere", radius: r, at: A }), s1: runOp({ op: "sphere", radius: r, at: B }) };
      if (L <= 1e-9) return ends.s0;
      return runOp({ op: "fuse", bodies: ["c", "s0", "s1"] }, { c: runOp({ op: "cylinder", radius: r, height: L, at: A, axis: dir }), ...ends });
    };
    // Above a plane parallel to the face: a disc as wide as the form, `from` along N.
    const above = (from: number) => runOp({ op: "cylinder", radius: reach, height: R + d + 2 * t + 2, at: V.add(mid, V.scale(N, from)), axis: N });
    const side = f.kind === "louvre" ? runOp({ op: "cylinder", radius: L / 2 + 2 * R + 4, height: R + 2, at: mid, axis: V.scale(V.cross(N, dir), f.flip ? -1 : 1) }) : null;
    // A louvre's side: the half-space on one side of the plane through the line and N, as a disc standing on it.
    const keep = (body: ShapeHandle, plane: ShapeHandle) => {
      let out = runOp({ op: "intersect", bodies: ["a", "p"] }, { a: body, p: plane });
      if (side) out = runOp({ op: "intersect", bodies: ["a", "s"] }, { a: out, s: side });
      return out;
    };
    const outer = keep(capsule(R), above(0)), inner = keep(capsule(R - t), above(-t));
    const grown = runOp({ op: "fuse", bodies: ["s", "o"] }, { s: shape, o: outer });
    return runOp({ op: "cut", body: "s", tools: ["i"] }, { s: grown, i: inner });
  }
  /** The body a line lies on. */
  function bodyUnder(line: [Vec3, Vec3], what: string, shapes: ShapeHandle[] = bodies.map((b) => b.shape)): ShapeHandle {
    const probe = occ.makeLineEdge(line[0], line[1]);
    const found = shapes.find((s) => occ.measureDistance(probe, s) <= 1e-4);
    if (!found) throw new Error(`${what}: its line lies on no body`);
    return found;
  }

  /** The members of a frame: one body per line, its section swept along it, its ends trimmed where two lines meet. */
  function buildFrame(f: Extract<Feature, { type: "frameMember" }>): FrameMemberCut[] {
    const info = sketches.get(f.sketch);
    if (!info) throw new Error(`frame ${f.name}: its sketch did not build`);
    const plane = sketchFrame(info);
    const size = sectionSize(f.section, f.size);
    const outline = sectionOutline(f.section, size);
    const ids = f.segments?.length
      ? f.segments
      : Object.entries(info.sketch.segments).filter(([, sg]) => sg.type === "line" && !sg.construction).map(([id]) => id);
    if (!ids.length) throw new Error(`frame ${f.name}: its sketch has no lines`);
    const ends = sketchSegEndpoints(f.sketch);
    const lines = ids.map((id) => {
      const e = ends(id);
      if (!e) throw new Error(`frame ${f.name}: its sketch has no line ${id}`);
      const d = V.normalize(V.sub(e[1], e[0]));
      // The section's axes: across (in the sketch's plane) and up (its normal), turned by `rotate` about the member.
      const c = Math.cos(f.rotate ?? 0), sn = Math.sin(f.rotate ?? 0);
      const across0 = V.normalize(V.cross(plane.n, d));
      const across = V.add(V.scale(across0, c), V.scale(plane.n, sn));
      const up = V.add(V.scale(plane.n, c), V.scale(across0, -sn));
      return { id, P: e[0], Q: e[1], d, length: V.dist(e[0], e[1]), across, up, across0 };
    });
    // How far the section reaches across the plane, each side of the line: a butt cut stops at the other's face.
    const pts: [number, number][] = "circle" in outline ? [[outline.circle, 0], [-outline.circle, 0], [0, outline.circle], [0, -outline.circle]] : outline.outer;
    const c = Math.cos(f.rotate ?? 0), sn = Math.sin(f.rotate ?? 0);
    const halfAcross = Math.max(...pts.map(([x, y]) => Math.abs(x * c - y * sn)));
    const reach = 2 * (size.width + size.height) + 10;
    // Each end's meeting: the members whose ends are at the same point, and a member whose side it lies on (a T).
    const key = (p: Vec3) => p.map((x) => Math.round(x * 1e4)).join(",");
    const at = new Map<string, { i: number; end: 0 | 1 }[]>();
    lines.forEach((l, i) => ([l.P, l.Q] as const).forEach((p, end) => at.set(key(p), [...(at.get(key(p)) ?? []), { i, end: end as 0 | 1 }])));
    const onSide = (p: Vec3, self: number) =>
      lines.findIndex((o, j) => {
        if (j === self) return false;
        const u = V.dot(V.sub(p, o.P), o.d);
        return u > 1e-4 && u < o.length - 1e-4 && V.len(V.sub(V.sub(p, o.P), V.scale(o.d, u))) < 1e-4;
      });
    const inLine = (a: Vec3, b: Vec3) => Math.abs(V.dot(a, b)) > 0.9999;
    const perp = (dd: Vec3, toward: Vec3) => {
      const p = V.normalize(V.cross(plane.n, dd));
      return V.dot(p, toward) >= 0 ? p : V.negate(p);
    };
    /** A member's outer shape swept along its whole line and past both ends: what a cope cuts out of another. */
    const envelope = (o: (typeof lines)[number]) => {
      const start = V.sub(o.P, V.scale(o.d, reach));
      const on = (x: number, y: number): Vec3 => V.add(V.add(start, V.scale(o.across, x)), V.scale(o.up, y));
      const face = "circle" in outline ? occ.makeFace(occ.makeCircleWire(start, o.d, outline.circle)) : occ.makeFace(occ.makePolygon(outline.outer.map(([x, y]) => on(x, y))));
      return occ.extrude(face, o.d, o.length + 2 * reach);
    };
    const out: FrameMemberCut[] = [];
    lines.forEach((l, i) => {
      const cuts: { point: Vec3; away: Vec3 }[] = [];
      const copes: ShapeHandle[] = [];
      const extend: [number, number] = [0, 0];
      const angles: [number, number] = [0, 0];
      const coped: [boolean, boolean] = [false, false];
      ([0, 1] as const).forEach((end) => {
        const corner = end === 0 ? l.P : l.Q;
        const into = end === 0 ? l.d : V.negate(l.d); // from the corner into this member
        const here = (at.get(key(corner)) ?? []).filter((h) => h.i !== i);
        // This end against a member that runs through the point: trimmed to it, coped by it, butted on it, or left.
        const joinTo = (j: number) => {
          const o = lines[j]!;
          const joint = f.joint ?? "trim";
          if (joint === "none") return;
          const m = perp(o.d, into);
          const sinA = Math.abs(V.dot(V.cross(o.d, l.d), plane.n));
          extend[end] = reach;
          if (joint === "cope") {
            cuts.push({ point: corner, away: V.negate(m) });
            copes.push(envelope(o));
            coped[end] = true;
            return;
          }
          if (joint === "trim") {
            cuts.push({ point: V.add(corner, V.scale(m, halfAcross)), away: V.negate(m) });
            angles[end] = 90 - (Math.asin(Math.min(1, sinA)) * 180) / Math.PI;
            return;
          }
          // Butt: a square end, where its farthest corner touches the other's near face.
          const s = halfAcross / sinA + halfAcross * Math.abs(V.dot(o.d, l.d)) / sinA;
          cuts.push({ point: V.add(corner, V.scale(into, s)), away: V.negate(into) });
        };
        if (!here.length) {
          const j = onSide(corner, i);
          if (j >= 0 && !inLine(lines[j]!.d, l.d)) joinTo(j);
          return;
        }
        if (here.length >= 2) {
          // Three or more meet: the first member and any in line with it run through; the others join to them.
          const all = [{ i, end }, ...here].sort((a, b) => a.i - b.i);
          const first = lines[all[0]!.i]!;
          const through = all.filter((h) => h.i === all[0]!.i || inLine(lines[h.i]!.d, first.d)).map((h) => h.i);
          if (through.includes(i)) {
            // A through member alone at the point runs on past it to cover the corner; two in line meet there.
            if (through.length === 1) extend[end] = halfAcross;
            return;
          }
          for (const j of through) joinTo(j);
          return;
        }
        const other = here[0]!;
        if (f.corner === "none") return;
        const o = lines[other.i]!;
        const intoOther = other.end === 0 ? o.d : V.negate(o.d);
        const cos = V.dot(into, intoOther);
        if (Math.abs(cos) > 0.9999) return;
        extend[end] = reach;
        if (f.corner === "miter") {
          const bisector = V.normalize(V.add(into, intoOther));
          const m = V.normalize(V.cross(bisector, plane.n));
          const side = V.dot(into, m) >= 0 ? 1 : -1;
          cuts.push({ point: corner, away: V.scale(m, -side) });
          angles[end] = 90 - (Math.acos(Math.max(-1, Math.min(1, cos))) * 90) / Math.PI;
          return;
        }
        // Butt: the first of the two runs through to the other's outer face; the second stops at the first's face.
        const m2 = perp(o.d, into);
        if (i < other.i) cuts.push({ point: V.sub(corner, V.scale(m2, halfAcross)), away: V.negate(m2) });
        else cuts.push({ point: V.add(corner, V.scale(m2, halfAcross)), away: V.negate(m2) });
      });
      const start = V.sub(l.P, V.scale(l.d, extend[0]));
      const on = (x: number, y: number): Vec3 => V.add(V.add(start, V.scale(l.across, x)), V.scale(l.up, y));
      let face: ShapeHandle;
      if ("circle" in outline) {
        face = occ.makeFaceWithHoles(occ.makeCircleWire(start, l.d, outline.circle), [occ.makeCircleWire(start, l.d, outline.bore)]);
      } else {
        const wire = (loop: [number, number][]) => occ.makePolygon(loop.map(([x, y]) => on(x, y)));
        face = outline.holes.length ? occ.makeFaceWithHoles(wire(outline.outer), outline.holes.map(wire)) : occ.makeFace(wire(outline.outer));
      }
      let solid = occ.extrude(face, l.d, l.length + extend[0] + extend[1]);
      for (const cut of cuts) solid = occ.cut(solid, halfSpace(cut.point, cut.away, reach * 4));
      for (const cope of copes) solid = occ.cut(solid, cope);
      combine(solid, "new");
      const body = bodies[bodies.length - 1]!;
      const along = occ.getVertices(solid).map((v) => V.dot(occ.vertexPosition(v), l.d));
      out.push({
        feature: f.id, segment: l.id, body: body.id, profile: f.section, size: f.size,
        length: along.length ? Math.max(...along) - Math.min(...along) : l.length, startAngle: angles[0], endAngle: angles[1],
        ...(coped[0] || coped[1] ? { coped } : {}),
      });
    });
    return out;
  }
  /** Everything on one side of a plane through `point` (the side `away` points to), as far as `size` reaches. */
  function halfSpace(point: Vec3, away: Vec3, size: number): ShapeHandle {
    const n = V.normalize(away);
    const ref: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const a = V.normalize(V.cross(ref, n)), b = V.cross(n, a);
    const c = (x: number, y: number) => V.add(V.add(point, V.scale(a, x * size)), V.scale(b, y * size));
    return occ.extrude(occ.makeFace(occ.makePolygon([c(-1, -1), c(1, -1), c(1, 1), c(-1, 1)])), n, size);
  }
  /** A plate on (or, `inside`, in) a member's open end: the end face's outer loop (or its openings), `thickness` thick. */
  function endCapSolid(shape: ShapeHandle, face: ShapeHandle, thickness: number, inside: boolean): ShapeHandle {
    const data = occ.getFaceGeometryData(face);
    if (data.type !== "plane") throw new Error("end cap: the face is not flat; pick a member's end face");
    const n = V.normalize(occ.faceNormal(face));
    // The face's edges in loops: edges that share an end are one loop.
    const edges = occ.getEdges(face);
    const ends = edges.map((e) => occ.getVertices(e).map((v) => occ.vertexPosition(v)));
    const loopOf = edges.map((_, i) => i);
    const find = (i: number): number => (loopOf[i] === i ? i : (loopOf[i] = find(loopOf[i]!)));
    for (let i = 0; i < edges.length; i++)
      for (let j = i + 1; j < edges.length; j++)
        if (ends[i]!.some((p) => ends[j]!.some((q) => V.dist(p, q) < 1e-6))) loopOf[find(i)] = find(j);
    const loops = new Map<number, ShapeHandle[]>();
    edges.forEach((e, i) => loops.set(find(i), [...(loops.get(find(i)) ?? []), e]));
    const ranked = [...loops.values()].map((l) => ({ l, size: l.reduce((s, e) => s + occ.edgeLength(e), 0) })).sort((a, b) => b.size - a.size);
    if (!inside) return occ.extrude(occ.makeFace(occ.makeWire(ranked[0]!.l)), n, thickness);
    const openings = ranked.slice(1);
    if (!openings.length) throw new Error("end cap: this end has no opening to set a plate into; place it on the end instead");
    const plates = openings.map((o) => occ.extrude(occ.makeFace(occ.makeWire(o.l)), V.negate(n), thickness));
    void shape;
    return plates.reduce((a, b) => occ.fuse(a, b));
  }

  function sketchSegEndpoints(sketchId: Id) {
    const info = sketches.get(sketchId);
    return (segId: string): [Vec3, Vec3] | null => {
      if (!info) return null;
      const seg = info.sketch.segments[segId];
      if (!seg || seg.type !== "line") return null;
      const a = info.sketch.points[seg.a];
      const b = info.sketch.points[seg.b];
      if (!a || !b) return null;
      return [
        pointFromPlane(sketchFrame(info), [a.x, a.y]),
        pointFromPlane(sketchFrame(info), [b.x, b.y]),
      ];
    };
  }

  // THE EVALUATION ORDER IS DERIVED FROM THE GRAPH, NOT FROM A STORED LIST.
  //
  // `evaluationOrder` reads `doc.features` and nothing else — in particular it never touches
  // `doc.presentation`. That is the whole of L1: the left-hand feature list is a projection of this
  // graph, and a rebuild that could see where a UI gesture put something would make the list the
  // model again under a new name. Two features with no dependency between them are ordered by their
  // ids, which are intrinsic to the document; moving one in the list changes nothing here.
  const evalOrder = evaluationOrder(doc);
  const cutRuns = primitiveCutRuns(doc, evalOrder);
  const ranInRun = new Set<Id>();
  const featureMs: Record<string, number> = {};
  const steps = stepsOf(doc, evalOrder, cutRuns);
  // THE FEATURE CACHE (`./feature-cache.ts`). Each step is kept by the hash of what it reads (`planStep`): its own
  // fields, the keys of the steps it names, and the versions of the bodies it acts on. What it keeps is what the step
  // changed (`StepDelta`), applied again on the bodies that stand now: an edit of one branch runs that branch and what
  // reads it, and an independent branch is not run again. A step whose reads are not stated (`narrowStep`) is a
  // barrier: its key is the hash of every step before it, and it keeps the whole state after it (`StepState`).
  // A kept body is the engine's `keep` of it: OCCT's next boolean or fillet changes its argument's topology in place,
  // and a rebuild resumed from it would build on what a later step of another rebuild left (Pengu's flipper, 2026-11-08).
  const keepShape = geo.keep && ((h: ShapeHandle) => geo.keep!(asBody(h)).handle as ShapeHandle);
  const cache = kernel && keepShape && options.cache?.serves(kernelOcc) && (!parts?.size || options.partDigests !== undefined) ? options.cache : null;
  const keyer = cache ? stepKeyer(doc, `${geo.engine} ${geo.build}`, placedChain(parts, options.partDigests).of) : null;
  /** Each body's version: the key of the step that last wrote it, and its id. What a later step's key reads. */
  const versions = new Map<string, string>();
  /** The key of the step each feature ran in: what a step that names it reads. */
  const featureKeys = new Map<Id, string>();
  /** The features whose step came from the cache: `RebuildResult.reused`. */
  let reusedIds: Id[] = [];
  /** The kept state each shape stands for (`RebuildResult.keptAs`): a twin made from an entry takes the entry's. */
  const keptAs = new Map<ShapeHandle, number>();
  /**
   * The shapes of cache entries that bodies hold now. A step found in the cache lends its kept shapes to the bodies; a
   * run of found steps that rewrite one body so copies it once, not once a step. Before a step runs (its boolean changes
   * its arguments in place), and before the rebuild answers, each borrowed shape is replaced by a copy (`ownShapes`).
   */
  const borrowed = new Set<ShapeHandle>();
  /** Each body that holds an entry's shape takes a copy of it: what runs next, and what the rebuild answers, may change it. */
  function ownShapes(): void {
    if (!borrowed.size) return;
    for (const b of bodies) {
      if (!borrowed.has(b.shape)) continue;
      const shape = keepShape!(b.shape);
      keptAs.set(shape, keptAs.get(b.shape)!);
      b.shape = shape;
    }
    borrowed.clear();
  }
  /** The features of placed documents that did not run here: `<placement>/<feature>` (`RebuildResult.reused`). */
  const placedReused: Id[] = [];
  /** The rebuilds whose shapes a kept whole state holds (`StepState`): the ones it was restored from, and this one. */
  let generations: ReadonlySet<number> = new Set(cache ? [cache.generation] : []);
  let chain = keyer?.header ?? "";
  /**
   * The steps this rebuild ran, kept once it has found every step it can: a step kept as it ran evicted the least recent
   * entries, which were the steps after it, and a cache smaller than the document found none of them.
   */
  const toKeep: [string, StepEntry, number, ReadonlySet<number>][] = [];
  const frontier = cache ? options.frontier : undefined;
  /** The keys of the steps this rebuild ran and kept as deltas: what it adds to the frontier. */
  const ran = new Set<string>();
  /** The arrays a whole state counted when it was last kept: one counts what was added since. */
  let lastCapture = { meshBodies: 0, extras: 0, meshSources: 0 };
  const finals = options.final ? finalSteps(doc, steps, parts, options.served) : null;
  /** The bodies told final (`RebuildOptions.final`), by id, and each one's placed shape: the answer holds it. */
  const toldFinal = new Map<string, { from: ShapeHandle; to: ShapeHandle }>();
  function tellFinal(s: number): void {
    if (!finals || s < finals.lastAll) return;
    for (const b of bodies) {
      if (toldFinal.has(b.id) || b.featureIds.some((id) => (finals.lastNamed.get(id) ?? -1) > s)) continue;
      // The answer's own copy of a shape lent by the cache, as `ownShapes` makes it.
      if (borrowed.has(b.shape)) {
        const shape = keepShape!(b.shape);
        keptAs.set(shape, keptAs.get(b.shape)!);
        b.shape = shape;
      }
      const t = doc.bodyMeta?.[b.id]?.transform;
      let to = b.shape;
      try {
        if (t) to = applyBodyTransform(move, b.shape, t);
      } catch {
        continue;
      }
      toldFinal.set(b.id, { from: b.shape, to });
      options.final!(b, to, keptAs.get(to), versions.get(b.id));
    }
  }
  for (let s = 0; s < steps.length; s++) {
    tellFinal(s - 1);
    if (s > 0) yield s - 1;
    const ids = steps[s]!;
    const plan = keyer ? planStep(ids) : null;
    if (plan) {
      chain = sha256Hex(`${chain}\n${plan.key}`);
      if (!plan.narrow) plan.key = chain;
      for (const id of ids) featureKeys.set(id, plan.key);
      const hit = cache!.has(plan.key) ? cache!.get(plan.key)! : undefined;
      if (hit?.state.kind === "delta" && applyDelta(plan, hit.state, hit.generations)) {
        reusedIds.push(...ids);
        continue;
      }
      if (hit?.state.kind === "state") {
        restoreState(hit.state);
        generations = new Set([...generations, ...hit.generations]);
        reusedIds = steps.slice(0, s + 1).flat();
        barrier(plan.key);
        continue;
      }
      if (!hit) cache!.misses++;
      const far = plan.narrow ? frontier?.get(plan.key) : undefined;
      if (far && applyFrontier(plan, far)) {
        reusedIds.push(...ids);
        continue;
      }
    }
    ownShapes();
    const before = plan?.narrow ? beforeStep() : null;
    for (const fid of ids) evalStep(fid);
    if (!plan) continue;
    if (!plan.narrow) {
      barrier(plan.key);
      const { state, bytes } = captureState();
      toKeep.push([plan.key, state, bytes, generations]);
    } else if (keepDelta(plan, before!)) ran.add(plan.key);
    else barrier(chain);
  }
  tellFinal(steps.length - 1);
  ownShapes();
  for (const [key, entry, bytes, gens] of toKeep) {
    cache!.set(key, entry, bytes, gens);
    if (frontier && ran.has(key) && entry.kind === "delta") frontier.queue(key);
  }

  /** What a step reads and where its bodies stand after it (`planStep`). */
  interface StepPlan {
    key: string;
    ids: Id[];
    /** Whether its reads are stated: else it is a barrier, keyed by every step before it. */
    narrow: boolean;
    /** The bodies it reads, in the order it reads them. */
    read: Body[];
    /**
     * Where its output stands among the bodies it does not read: `none`, it reads none and adds its own after them;
     * `all`, it reads every body and its output is the bodies; `after`, a boolean of the bodies it names, its output
     * after the others (`evalStep`); `inPlace`, a feature of the bodies it names, its output in their places.
     */
    arrange: "none" | "all" | "after" | "inPlace";
  }
  /** The bodies a feature acts on when it names them, and how its output stands (`StepPlan.arrange`). Null: every body. */
  function scopeOf(feature: Feature): { consumes: Id[]; arrange: "after" | "inPlace" } | null {
    const pattern = patternScope(feature);
    const consumes: Id[] | undefined = pattern ? pattern.consumes : feature.consumes;
    if (!consumes?.length) return null;
    const boolean = feature.type === "combine" || ["add", "cut", "intersect"].includes(feature.operation) || pattern !== null;
    if (boolean) return { consumes, arrange: "after" };
    return PICKED_TYPES.has(feature.type) ? { consumes, arrange: "inPlace" } : null;
  }
  /** The bodies `consumes` names, in its order (a body made by an earlier name first), and the others. */
  function operands(consumes: readonly Id[]): { named: Body[]; others: Body[] } {
    const rank = (b: Body) => consumes.findIndex((id) => b.featureIds.includes(id));
    return { named: bodies.filter((b) => rank(b) >= 0).sort((a, b) => rank(a) - rank(b)), others: bodies.filter((b) => rank(b) < 0) };
  }
  /** Where `out` stands in place of `read` among the bodies `input` (`StepPlan.arrange`). */
  function arranged(input: readonly Body[], read: readonly Body[], out: readonly Body[], arrange: StepPlan["arrange"]): Body[] {
    if (arrange === "all") return [...out];
    const reads = new Set(read);
    if (arrange === "none") return [...input, ...out];
    if (arrange === "after") return [...input.filter((b) => !reads.has(b)), ...out];
    const res: Body[] = [];
    let i = 0;
    for (const b of input) {
      if (!reads.has(b)) res.push(b);
      else if (i < out.length) res.push(out[i++]!);
    }
    while (i < out.length) res.push(out[i++]!);
    return res;
  }
  /** The bodies a feature's snapshot holds as `before`: the scoped boolean's operands after the others, as it reads them. */
  function beforeShapes(input: readonly Body[], read: readonly Body[], arrange: StepPlan["arrange"]): ShapeHandle[] {
    if (arrange !== "after") return input.map((b) => b.shape);
    const reads = new Set(read);
    return [...input.filter((b) => !reads.has(b)), ...read].map((b) => b.shape);
  }
  function planStep(ids: Id[]): StepPlan {
    const f = ids.length === 1 ? doc.features[ids[0]!] : undefined;
    const distinct = new Set(bodies.map((b) => b.id)).size === bodies.length;
    const narrow = !!f && distinct && !cutRuns.has(f.id) && narrowStep(f, parts, options.served);
    let read: Body[] = bodies.slice();
    let arrange: StepPlan["arrange"] = "all";
    if (narrow) {
      const scope = scopeOf(f!);
      if (scope) {
        read = operands(scope.consumes).named;
        arrange = scope.arrange;
      } else if (!readsBodies(f!)) {
        read = [];
        arrange = "none";
      }
    }
    const key = keyer!.of(ids, featureKeys, read.map((b) => [b.id, versions.get(b.id) ?? "", b.featureIds]), narrow ? arrange : "barrier");
    return { key, ids, narrow, read, arrange };
  }
  /** A step that is a barrier: every body after it is its version, so every step after it reads the steps before it. */
  function barrier(key: string): void {
    versions.clear();
    for (const b of bodies) versions.set(b.id, `${key}#${b.id}`);
  }

  /** The state a step's change is read against (`keepDelta`): the bodies as they stand, and what the step may add to. */
  interface Before {
    input: Body[];
    shapes: Map<Body, string>;
    records: Map<string, Map<unknown, unknown>>;
    sets: Map<string, Set<unknown>>;
    arrays: Map<string, unknown[]>;
  }
  function bodyText(b: Body): string {
    return `${b.shape}\u0000${b.featureIds.join("\u0000")}`;
  }
  /** The states a step adds to by its features' ids (`keepDelta`). */
  function recordsOf(): [string, Map<unknown, unknown>][] {
    return [
    ["datums", new Map(Object.entries(datums))],
    ["flatPatterns", new Map(Object.entries(flatPatterns))],
    ["frames", new Map(Object.entries(frames))],
    ["bendLines", new Map(Object.entries(bendLines))],
    ["datumAxes", new Map(Object.entries(datumAxes))],
    ["datumPoints", new Map(Object.entries(datumPoints))],
    ["errors", new Map(Object.entries(errors))],
    ["sketches", new Map(sketches)],
    ["madeBy", new Map(madeBy)],
    ["meshSources", new Map(meshSources)],
    ["results", new Map(results)],
  ];
  }
  function setsOf(): [string, Set<unknown>][] {
    return [["pending", new Set(pending)], ["consumedMeshes", new Set(consumedMeshes)], ["ranInRun", new Set(ranInRun)]];
  }
  function arraysOf(): [string, unknown[]][] {
    return [["meshBodies", [...meshBodies]], ["extras", [...extras]], ["threadCuts", [...threadCuts]], ["holeCuts", [...holeCuts]]];
  }
  function beforeStep(): Before {
    return { input: bodies.slice(), shapes: new Map(bodies.map((b) => [b, bodyText(b)])), records: new Map(recordsOf()), sets: new Map(setsOf()), arrays: new Map(arraysOf()) };
  }
  /**
   * Keep what the step `plan` changed, by its key. False when its change is not one a delta states (a state it changed
   * that is not its own features', a body it does not read that changed): the step is then a barrier, and is not kept.
   */
  function keepDelta(plan: StepPlan, before: Before): boolean {
    const own = new Set<unknown>(plan.ids);
    const reads = new Set(plan.read);
    const now = new Set(bodies);
    for (const b of before.input) if (!reads.has(b) && (before.shapes.get(b) !== bodyText(b) || !now.has(b))) return false;
    if (new Set(bodies.map((b) => b.id)).size !== bodies.length) return false;
    const out = plan.arrange === "none" ? bodies.slice(before.input.length) : plan.arrange === "all" ? bodies.slice() : bodies.filter((b) => !before.shapes.has(b) || reads.has(b));
    if (keyText(arranged(before.input, plan.read, out, plan.arrange).map((b) => b.id)) !== keyText(bodies.map((b) => b.id))) return false;
    const changed: Record<string, [unknown, unknown][]> = {};
    for (const [name, now] of recordsOf()) {
      const was = before.records.get(name)!;
      for (const k of was.keys()) if (!now.has(k)) return false;
      const diff: [unknown, unknown][] = [];
      for (const [k, v] of now) if (was.get(k) !== v || !was.has(k)) {
        if (!own.has(k)) return false;
        diff.push([k, v]);
      }
      changed[name] = diff;
    }
    const added: Record<string, unknown[]> = {};
    for (const [name, now] of setsOf()) {
      const was = before.sets.get(name)!;
      for (const k of was) if (!now.has(k)) return false;
      added[name] = [...now].filter((k) => !was.has(k));
    }
    const appended: Record<string, unknown[]> = {};
    for (const [name, now] of arraysOf()) {
      const was = before.arrays.get(name)!;
      if (now.length < was.length || was.some((v, i) => now[i] !== v)) return false;
      appended[name] = now.slice(was.length);
    }
    const ids = new Map(bodies.map((b) => [b, b.id]));
    const ownerOf = (cut: { owner: Body }) => ids.get(cut.owner);
    if ([...appended.threadCuts!, ...appended.holeCuts!].some((c) => ownerOf(c as { owner: Body }) === undefined)) return false;
    const written: Body[] = [];
    const delta: StepDelta = {
      kind: "delta",
      out: out.map((b) => {
        if (before.shapes.get(b) === bodyText(b)) return { pass: b.id };
        written.push(b);
        const shape = keptShapes.get(b.shape) ?? keptShapes.set(b.shape, keepShape!(b.shape)).get(b.shape)!;
        return { body: { ...b, featureIds: [...b.featureIds], shape }, keptAs: keptAs.get(b.shape) ?? keptAs.set(b.shape, ++keptStates).get(b.shape)!, same: before.shapes.has(b) };
      }),
      // A tool is kept as the step made it, as a whole state keeps it: no later step takes it as the shape it changes.
      results: (changed.results as [Id, FeatureResult][]).map(([k, r]) => [k, { tool: r.tool ?? null, operation: r.operation }]),
      records: Object.fromEntries(Object.entries(changed).filter(([k]) => k !== "results")),
      sets: added,
      meshBodies: appended.meshBodies as MeshBodyData[],
      extras: appended.extras as ExtraPrimitive[],
      threadCuts: (appended.threadCuts as { owner: Body }[]).map((c) => ({ cut: c, owner: ownerOf(c)! })),
      holeCuts: (appended.holeCuts as { owner: Body }[]).map((c) => ({ cut: c, owner: ownerOf(c)! })),
      snapshotted: plan.ids.filter((id) => snapshots.has(id) && errors[id] === undefined),
    };
    for (const b of written) versions.set(b.id, `${plan.key}#${b.id}`);
    for (const b of before.input) if (!now.has(b)) versions.delete(b.id);
    const holdsShapes = written.length > 0 || delta.results.some(([, r]) => r.tool != null);
    const bytes = 1024 + 256 * (delta.out.length + Object.values(delta.records).reduce((n, d) => n + d.length, 0)) +
      arrayBytes(delta.meshBodies.filter((m) => doc.features[m.featureId]?.type !== "externalPart")) + arrayBytes(delta.extras) +
      arrayBytes((delta.records.meshSources ?? []).map(([, m]) => m));
    toKeep.push([plan.key, delta, bytes, new Set(holdsShapes ? [cache!.generation] : [])]);
    return true;
  }
  /**
   * A kept step's change applied on the bodies that stand now: each body it wrote as a twin of the kept one, in the place
   * the step put it (`arranged`). The step's key holds the versions of the bodies it read, so they are the ones it read.
   */
  function applyDelta(plan: StepPlan, d: StepDelta, kept: ReadonlySet<number>): boolean {
    const byId = new Map(plan.read.map((b) => [b.id, b]));
    if (d.out.some((t) => "pass" in t && !byId.has(t.pass))) return false;
    const input = bodies;
    if (d.out.some((t) => "body" in t && t.same && !byId.has(t.body.id))) return false;
    const before = beforeShapes(bodies, plan.read, plan.arrange);
    const out = d.out.map((t): Body => {
      if ("pass" in t) return byId.get(t.pass)!;
      const shape = t.body.shape;
      borrowed.add(shape);
      keptAs.set(shape, t.keptAs);
      const body = { ...t.body, featureIds: [...t.body.featureIds], shape };
      // A body the step changed in place is the same body after it: a hole's or a thread's record names it.
      if (!t.same) return body;
      const kept = byId.get(t.body.id)!;
      for (const k of Object.keys(kept)) if (!(k in body)) delete (kept as unknown as Record<string, unknown>)[k];
      return Object.assign(kept, body);
    });
    bodies = arranged(input, plan.read, out, plan.arrange);
    const recordsByName: Record<string, Record<string, unknown> | Map<unknown, unknown>> = { datums, flatPatterns, frames, bendLines, datumAxes, datumPoints, errors, madeBy, meshSources };
    for (const [name, diff] of Object.entries(d.records)) {
      if (name === "sketches") for (const [k, v] of diff) sketches.set(k as Id, solvedInto(k as Id, v as SolvedSketchInfo));
      else {
        const into = recordsByName[name]!;
        for (const [k, v] of diff) {
          if (into instanceof Map) into.set(k, v);
          else (into as Record<string, unknown>)[k as string] = v;
        }
      }
    }
    const setsByName: Record<string, Set<unknown>> = { pending, consumedMeshes, ranInRun };
    for (const [name, add] of Object.entries(d.sets)) for (const v of add) setsByName[name]!.add(v);
    meshBodies.push(...d.meshBodies);
    extras.push(...d.extras);
    const byNewId = new Map(bodies.map((b) => [b.id, b]));
    for (const { cut, owner } of d.threadCuts) threadCuts.push({ ...(cut as object), owner: byNewId.get(owner) });
    for (const { cut, owner } of d.holeCuts) holeCuts.push({ ...(cut as object), owner: byNewId.get(owner) });
    const after = bodies.map((b) => b.shape);
    for (const [k, r] of d.results) results.set(k, { tool: r.tool, operation: r.operation, bodiesAfter: after });
    for (const id of d.snapshotted) snapshots.set(id, { before, after });
    const now = new Set(bodies);
    for (const b of input) if (!now.has(b)) versions.delete(b.id);
    for (const t of d.out) if (!("pass" in t)) versions.set(t.body.id, `${plan.key}#${t.body.id}`);
    // Kept again with this rebuild's copies, so the entry lives as long as the rebuilds that use it. The bodies borrow
    // the copies: the shapes of the rebuild that made the entry may be released after this one.
    if (kept.size && !kept.has(cache!.generation)) {
      const again: StepDelta = {
        ...d,
        out: d.out.map((t) => ("pass" in t ? t : { ...t, body: { ...t.body, shape: keepShape!(t.body.shape) } })),
        results: d.results.map(([k, r]) => [k, { ...r, tool: r.tool == null ? null : keepShape!(r.tool) }]),
      };
      again.out.forEach((t, i) => {
        if ("pass" in t) return;
        borrowed.delete(out[i]!.shape);
        out[i]!.shape = t.body.shape;
        borrowed.add(t.body.shape);
        keptAs.set(t.body.shape, t.keptAs);
      });
      cache!.set(plan.key, again, cache!.bytesOf(plan.key) ?? 1024, new Set([cache!.generation]));
    }
    return true;
  }
  /**
   * A step kept as binary BRep (`./frontier.ts`) applied as a delta: each body and tool it wrote read from its bytes. The
   * shapes read are kept in the cache too, so the next rebuild in this kernel finds the step there.
   */
  function applyFrontier(plan: StepPlan, far: FrontierDelta): boolean {
    const read = (bytes: Uint8Array) => {
      const got = occ.importBREPBinary?.(bytes) ?? [];
      return got.length === 1 ? got[0]! : null;
    };
    const out: StepDelta["out"] = [];
    for (const t of far.out) {
      if ("pass" in t) {
        out.push(t);
        continue;
      }
      const shape = read(t.brep);
      if (shape == null) return false;
      out.push({ body: { ...t.body, featureIds: [...t.body.featureIds], shape }, keptAs: ++keptStates, same: t.same });
    }
    const results: StepDelta["results"] = [];
    for (const [k, r] of far.results) {
      const tool = r.tool == null ? null : read(r.tool);
      if (r.tool != null && tool == null) return false;
      results.push([k, { tool, operation: r.operation }]);
    }
    const delta: StepDelta = { ...far, kind: "delta", out, results };
    if (!applyDelta(plan, delta, new Set())) return false;
    toKeep.push([plan.key, delta, 1024 + 256 * out.length + arrayBytes(delta.meshBodies) + arrayBytes(delta.extras), new Set([cache!.generation])]);
    return true;
  }
  function patternScope(feature: Feature): { consumes: Id[] | undefined; operation: BooleanMode } | null {
    if (feature.type !== "linearPattern" && feature.type !== "circularPattern" && feature.type !== "pathPattern") return null;
    const seed = results.get(feature.seedFeature);
    if (seed?.tool == null) return null;
    const operation: BooleanMode = feature.operation ?? seed.operation;
    if (operation !== "add" && operation !== "cut" && operation !== "intersect") return null;
    const consumes = feature.consumes?.length ? feature.consumes : doc.features[feature.seedFeature]?.consumes;
    return { consumes, operation };
  }
  function evalStep(fid: Id): void {
    const feature = doc.features[fid];
    if (!feature || feature.suppressed || ranInRun.has(fid)) return;
    const run = cutRuns.get(fid);
    const runStart = performance.now();
    if (run && cutRun(run)) {
      // One boolean cut the whole run: its time is the run's first feature's.
      for (const id of run) ranInRun.add(id);
      featureMs[fid] = Math.round((performance.now() - runStart) * 10) / 10;
      return;
    }
    activeFeatureId = fid;
    // Body-state edges select the operands as well as their evaluation order: a feature that names its bodies sees only
    // them (`scopeOf`). Independent SDK branches must not become operands merely because they ran first.
    const input = bodies;
    const scope = scopeOf(feature);
    let read: Body[] = [];
    if (scope) {
      read = operands(scope.consumes).named;
      bodies = read.slice();
    }
    const before = scope ? beforeShapes(input, read, scope.arrange) : input.map((b) => b.shape);
    const featureStart = performance.now();
    try {
      if (scope?.arrange === "after" && bodies.length === 0) throw new Error(noOperand(feature));
      evalFeature(feature);
      combinePattern();
    } catch (err) {
      // OCCT's refusal (an OcctError) says so and gives the kernel's words; any other error is our own and keeps its
      // message. The kernel-free sentinel throws on any read, and nothing it runs throws an OcctError.
      const occt = err instanceof Error && err.name === "OcctError" ? occ.describeError?.(err) ?? null : null;
      errors[fid] = occt
        ? `the kernel could not make this ${feature.type} (OCCT: ${occt})`
        : err instanceof Error ? err.message : String(err);
      if (err instanceof LinkedPartPending) pending.add(fid);
    } finally {
      patternTools = [];
      if (scope) bodies = arranged(input, read, bodies, scope.arrange);
      activeFeatureId = null;
      featureMs[fid] = Math.round((performance.now() - featureStart) * 10) / 10;
    }
    if (errors[fid] === undefined) snapshots.set(fid, { before, after: bodies.map((b) => b.shape) });
    // Snapshot for downstream patterns / references.
    const prev = results.get(fid);
    results.set(fid, {
      tool: prev?.tool ?? null,
      operation: prev?.operation ?? "new",
      bodiesAfter: bodies.map((b) => b.shape),
    });
  }

  /**
   * The state the steps so far left, as copies no later step changes: a step changes a body in place (`b.shape =`),
   * and the kernel's next boolean changes the body's shape in place, so the kept bodies are copies with kept shapes
   * (`keepShape`), and a thread's or a hole's owner is kept as its body's index. `bytes`: the arrays the steps added
   * (mesh, point and volume data), and a share for each entry.
   */
  function captureState(): { state: StepState; bytes: number } {
    const at = new Map(bodies.map((b, i) => [b, i]));
    const state: StepState = {
      kind: "state",
      bodies: bodies.map((b) => ({
        ...b,
        shape: keptShapes.get(b.shape) ?? keptShapes.set(b.shape, keepShape!(b.shape)).get(b.shape)!,
      })),
      keptAs: bodies.map((b) => keptAs.get(b.shape) ?? keptAs.set(b.shape, ++keptStates).get(b.shape)!),
      madeBy: [...madeBy],
      meshBodies: [...meshBodies],
      meshSources: [...meshSources],
      consumedMeshes: [...consumedMeshes],
      extras: [...extras],
      sketches: [...sketches],
      datums: { ...datums },
      flatPatterns: { ...flatPatterns },
      frames: { ...frames },
      bendLines: { ...bendLines },
      datumAxes: { ...datumAxes },
      datumPoints: { ...datumPoints },
      errors: { ...errors },
      pending: [...pending],
      results: [...results],
      snapshots: [...snapshots],
      threadCuts: threadCuts.map((cut) => ({ cut, owner: at.get(cut.owner) ?? -1 })),
      holeCuts: holeCuts.map((cut) => ({ cut, owner: at.get(cut.owner) ?? -1 })),
      ranInRun: [...ranInRun],
    };
    // A placed mesh's arrays are its file's (an instance, `./mesh-instance.ts`, or `placedMesh`), held whether or not a
    // state is: counted, the 1970s office's 86 placed models made the state after its last step weigh more than the
    // cache's bound, and keeping it evicted what each placement had added.
    const added =
      arrayBytes(meshBodies.slice(lastCapture.meshBodies).filter((m) => doc.features[m.featureId]?.type !== "externalPart")) +
      arrayBytes(extras.slice(lastCapture.extras)) +
      arrayBytes(state.meshSources.slice(lastCapture.meshSources).map(([, m]) => m));
    lastCapture = { meshBodies: meshBodies.length, extras: extras.length, meshSources: meshSources.size };
    const entries = state.bodies.length + state.sketches.length + state.results.length + state.snapshots.length + threadCuts.length + holeCuts.length;
    return { state, bytes: 1024 + 256 * entries + added };
  }
  function restoreState(s: StepState): void {
    // The entry's shapes, borrowed until a step runs (`ownShapes`): the next step's boolean changes its arguments.
    borrowed.clear();
    bodies = s.bodies.map((b, i) => {
      borrowed.add(b.shape);
      keptAs.set(b.shape, s.keptAs[i]!);
      return { ...b };
    });
    madeBy.clear();
    for (const [k, v] of s.madeBy) madeBy.set(k, v);
    meshBodies.length = 0;
    meshBodies.push(...s.meshBodies);
    meshSources.clear();
    for (const [k, v] of s.meshSources) meshSources.set(k, v);
    consumedMeshes.clear();
    for (const id of s.consumedMeshes) consumedMeshes.add(id);
    extras.length = 0;
    extras.push(...s.extras);
    sketches.clear();
    for (const [k, v] of s.sketches) sketches.set(k, solvedInto(k, v));
    for (const r of [datums, flatPatterns, frames, bendLines, datumAxes, datumPoints, errors] as Record<string, unknown>[]) for (const k of Object.keys(r)) delete r[k];
    Object.assign(datums, s.datums);
    Object.assign(flatPatterns, s.flatPatterns);
    Object.assign(frames, s.frames);
    Object.assign(bendLines, s.bendLines ?? {});
    Object.assign(datumAxes, s.datumAxes ?? {});
    Object.assign(datumPoints, s.datumPoints ?? {});
    Object.assign(errors, s.errors);
    pending.clear();
    for (const id of s.pending) pending.add(id);
    results.clear();
    for (const [k, v] of s.results) results.set(k, v);
    snapshots.clear();
    for (const [k, v] of s.snapshots) snapshots.set(k, v);
    threadCuts.length = 0;
    for (const { cut, owner } of s.threadCuts) threadCuts.push({ ...cut, owner: owner >= 0 ? bodies[owner] : cut.owner });
    holeCuts.length = 0;
    for (const { cut, owner } of s.holeCuts) holeCuts.push({ ...cut, owner: owner >= 0 ? bodies[owner] : cut.owner });
    ranInRun.clear();
    for (const id of s.ranInRun) ranInRun.add(id);
    lastCapture = { meshBodies: meshBodies.length, extras: extras.length, meshSources: meshSources.size };
  }
  /**
   * A kept sketch, written into this rebuild's document as its solve writes it (`solveSketch` changes `feature.sketch`
   * in place: points, radii, `solveStatus`, `dof`). A sketch a parameter binds is a new copy at each rebuild
   * (`applyParameters`), so without this a resumed rebuild returned it unsolved. The entry then names the document's
   * sketch, as the full rebuild's does; the copy keeps the cache's sketch out of the caller's hands.
   */
  function solvedInto(id: Id, kept: SolvedSketchInfo): SolvedSketchInfo {
    const feature = doc.features[id];
    if (feature?.type !== "sketch" || feature.sketch === kept.sketch) return kept;
    Object.assign(feature.sketch, structuredClone(kept.sketch));
    return { ...kept, sketch: feature.sketch };
  }

  // THE PLANAR REFUSAL IS RECORDED AFTER THE FEATURE LOOP, ON PURPOSE.
  //
  // A component whose mate dangles also fails to evaluate for the ordinary reason ("linked part
  // geometry not loaded yet"), and that message is the SYMPTOM. The constraint refusal is the cause
  // and is what the user can act on, so it is written last and wins the slot.
  for (const u of danglingPlanar) errors[u.component] = u.detail;

  // Apply per-body placement transforms (from the gizmo) as a final step.
  const placeBody = (b: Body) => {
    const told = toldFinal.get(b.id);
    if (told?.from === b.shape) return void (b.shape = told.to);
    const t = doc.bodyMeta?.[b.id]?.transform;
    if (t) {
      try {
        b.shape = applyBodyTransform(move, b.shape, t);
      } catch (e) {
        console.warn("[rebuild] body transform failed", e);
      }
    }
  };
  for (const b of bodies) placeBody(b);

  // The fastener stacks (`<fastener>`): each library screw, washer and nut is a body of its own, under its id. Each
  // stack is seated on the bodies where they stand, and the document this rebuild returns carries the seated stacks,
  // so the checks, the bill and a STEP file read the screws where they are built.
  let builtDoc = doc;
  const unseated: Record<string, string> = {};
  if (doc.fasteners?.length) {
    const placed = fastenerBodies(occ, doc, bodies, cache ? seatKeeper(cache, keyer!.header, versions, doc) : undefined);
    Object.assign(errors, placed.errors);
    Object.assign(unseated, placed.unseated);
    builtDoc = { ...doc, fasteners: placed.stacks };
    for (const b of placed.bodies) {
      const piece: Body = { id: b.id, shape: b.shape, featureIds: [], bearsOn: b.bearsOn };
      placeBody(piece);
      bodies.push(piece);
    }
  }

  // Tessellate final bodies, when a body's mesh is first read: the checks, measures and exports read the exact B-rep,
  // and the tessellation of a plate with a large hole field costs more than its rebuild (a 1136-hole plate: 31 s of
  // tessellation, 2 s of rebuild; docs/research/cad-kernels.md § 2026-10-21).
  // A body that is still its instance is its source's triangles, moved: each source is meshed once (`./instances.ts`).
  const meshMs: Record<string, number> = {};
  const sourceMeshes = new Map<ShapeHandle, MeshData>();
  const sourceMesh = (instance: BodyInstance): MeshData => instance.built?.mesh ?? sourceMeshes.get(instance.source) ?? sourceMeshes.set(instance.source, occ.mesh(instance.source, MESH_DEFLECTION)).get(instance.source)!;
  const meshes = bodies.map((b) => {
    let mesh: MeshData | undefined;
    const instance = b.instance?.placed === b.shape ? b.instance : undefined;
    return {
      id: b.id,
      shape: b.shape,
      get mesh(): MeshData {
        if (!mesh) {
          const started = performance.now();
          mesh = instance ? movedMesh(sourceMesh(instance), instance.matrix) : occ.mesh(b.shape, MESH_DEFLECTION);
          meshMs[b.id] = Math.round((performance.now() - started) * 10) / 10;
        }
        return mesh;
      },
      ...(instance ? { instance: { ...instance, get mesh(): MeshData { return sourceMesh(instance); } } } : {}),
      featureIds: b.featureIds,
      ...(b.bearsOn ? { bearsOn: b.bearsOn } : {}),
    };
  });

  // The placed 3D documents, the ports and the rods: after every feature, since a rod's end may be a port of any.
  const held = rodsAndPorts(builtDoc, doc, parts, [...bodies, ...meshBodies.map((m) => ({ id: m.id, featureIds: [m.featureId] }))], [...pending]);
  Object.assign(errors, held.errors);
  for (const id of held.pending) pending.add(id);
  // A refusal written over a waiting placement (a dangling mate, above) is a failure of its own.
  for (const u of danglingPlanar) pending.delete(u.component as Id);
  extras.push(...held.extras);
  const { placed, ports } = held, rodsHere = held;
  const holes = holeCuts
    .filter((h) => bodies.includes(h.owner))
    .map(({ owner, copy: _, ...hole }): HoleObservation => {
      const moved = doc.bodyMeta?.[owner.id]?.transform;
      return moved ? moveHoleCut({ ...hole, body: owner.id }, moved) : { ...hole, body: owner.id };
    });
  // A cosmetic thread is drawn from its hole's record: the same drawing the page makes from the service's holes.
  extras.push(...cosmeticThreadRings(holes));
  return {
    occ: kernelOcc,
    doc: builtDoc,
    bodies,
    meshes,
    meshBodies: meshBodies.filter((body) => !consumedMeshes.has(body.featureId)),
    extras,
    ports,
    rods: rodsHere.rods,
    placed,
    sketches,
    datums,
    flatPatterns,
    frames,
    errors,
    ...(pending.size ? { pending: [...pending] } : {}),
    unseated,
    results,
    threads: threadCuts
      .filter((t) => bodies.includes(t.owner))
      .map(({ owner, ...zone }): ThreadZone => {
        const moved = doc.bodyMeta?.[owner.id]?.transform;
        return moved ? moveThreadZone({ ...zone, body: owner.id }, moved) : { ...zone, body: owner.id };
      }),
    holes,
    snapshots,
    timeMs: performance.now() - start,
    featureMs,
    meshMs,
    ...(cache || placedReused.length ? { reused: [...reusedIds, ...placedReused] } : {}),
    ...(cache ? { keptAs, versions: new Map(versions) } : {}),
  };

  /**
   * The build of the 3D document a placement places, once per request (`placedOnce`): its kept build when there is one
   * (`RebuildOptions.placedBuilds`), else rebuilt with the same feature cache, so a placed file that did not change is
   * not built again when the assembly around it is.
   */
  function placedDocument(feature: Feature, geom: Extract<LoadedPart, { kind: "document" }>): PlacedResult {
    const store = options.placedBuilds && options.partDigests && parts ? options.placedBuilds : null;
    const key = store ? placedBuildKey(activeKernel, parts!, options.partDigests!, linkedModelCacheKey(feature)) : null;
    const kept = key ? store!.get(key) : undefined;
    if (kept) {
      for (const id of Object.keys(geom.doc.features)) placedReused.push(`${feature.id}/${id}` as Id);
      return restoredPlaced(occ, kept);
    }
    const sub = rebuild(geom.doc, activeKernel, parts, {
      ...(options.cache ? { cache: options.cache } : {}),
      ...(options.partDigests ? { partDigests: options.partDigests } : {}),
      ...(options.sources ? { sources: options.sources } : {}),
      ...(options.placedBuilds ? { placedBuilds: options.placedBuilds } : {}),
    });
    for (const id of sub.reused ?? []) placedReused.push(`${feature.id}/${id}` as Id);
    if (key) store!.built?.(key, sub);
    return sub;
  }

  /**
   * A run of primitive cuts (`primitiveCutRuns`) as one boolean of all their tools, each feature recorded as if it had
   * run alone. False, and nothing changed, when any of it fails: the features then run one by one, so an error lands
   * on the feature that made it.
   */
  function cutRun(ids: Id[]): boolean {
    const first = doc.features[ids[0]!]!;
    let untouched: Body[] = [];
    let scoped = bodies;
    if (first.consumes?.length) {
      const rank = (b: Body) => first.consumes!.findIndex((id) => b.featureIds.includes(id));
      untouched = bodies.filter((b) => rank(b) < 0);
      scoped = bodies.filter((b) => rank(b) >= 0).sort((a, b) => rank(a) - rank(b));
    }
    if (!scoped.length) return false;
    const before = [...untouched, ...scoped].map((b) => b.shape);
    let cut: { body: Body; shape: ShapeHandle | null }[];
    let tools: ShapeHandle[];
    try {
      tools = ids.map((id) => runOp(primitiveOp(doc.features[id]!)));
      const named = Object.fromEntries(tools.map((t, i) => [`t${i}`, t]));
      cut = scoped.map((body) => ({ body, shape: runOp({ op: "cut", body: "s", tools: Object.keys(named) }, { s: body.shape, ...named }, () => null) }));
    } catch {
      return false;
    }
    const kept: Body[] = [];
    for (const { body, shape } of cut) {
      if (shape === null) continue; // body fully removed
      body.shape = shape;
      body.featureIds = [...new Set([...body.featureIds, ...ids])];
      kept.push(body);
    }
    bodies = [...untouched, ...kept];
    const after = bodies.map((b) => b.shape);
    ids.forEach((id, i) => {
      snapshots.set(id, { before, after });
      results.set(id, { tool: tools[i]!, operation: "cut", bodiesAfter: after });
    });
    return true;
  }

  // ---- faces and edges a feature names ----
  //
  // A pick (`TopoRef`) is matched to the nearest face or edge; a selector (`TopoSelector`, `./select.ts`) chooses every
  // one that passes its query. EVERY target must find something. A fillet of four picked edges that found three used
  // to round the three and report success, which is partial geometry with no error.
  function selectContext(shapes: ShapeHandle[]): SelectContext {
    return { occ, bodies: shapes, snapshot: (id) => snapshots.get(id) ?? null };
  }
  /**
   * The bodies a feature's picks are read on: the ones it consumes, when it names them (a hole in an assembly drills
   * the plate it names, and the coplanar top of another part is no candidate), else every body.
   */
  function pickBodies(): ShapeHandle[] {
    const named = activeFeatureId ? doc.features[activeFeatureId]?.consumes : undefined;
    if (!named?.length) return ctx.bodyShapes;
    return bodies.filter((b) => named.some((id) => b.featureIds.includes(id))).map((b) => b.shape);
  }
  /** A face in words, to tell it from another: its kind, centre, area, sense and body. */
  function faceWords(body: ShapeHandle, face: ShapeHandle): string {
    const r = (v: Vec3) => `(${v.map((c) => +c.toFixed(3)).join(", ")})`;
    const owner = bodies.find((b) => b.shape === body);
    const type = String(occ.getFaceType(face));
    return `${type === "plane" ? `a plane facing ${r(V.normalize(occ.faceNormal(face)))}` : `a ${type}`} centred ${r(occ.faceCenter(face))}, ${+occ.faceArea(face).toFixed(3)} mm², on ${owner ? `the body of ${owner.featureIds[0] ?? owner.id}` : "a body"}`;
  }
  function resolveTargets(
    kind: "face" | "edge",
    what: string,
    targets: readonly TopoTarget[],
    shapes: ShapeHandle[] = pickBodies(),
  ): Map<ShapeHandle, ShapeHandle[]> {
    if (shapes.length === 0) {
      const named = doc.features[activeFeatureId]?.consumes;
      throw new Error(
        `${what} not found: no body exists when this feature runs. A feature acts on the bodies made before it: ` +
          `write it after them in the file, or name them in consumes` +
          (named?.length ? ` (it names ${named.join(", ")}, and none of them left a body)` : ""),
      );
    }
    const out = new Map<ShapeHandle, ShapeHandle[]>();
    const taken = new Set<string>();
    const centre = (h: ShapeHandle) => (kind === "face" ? occ.faceCenter(h) : occ.edgeMidpoint(h));
    const size = (h: ShapeHandle) => (kind === "face" ? occ.faceArea(h) : occ.edgeLength(h));
    const add = (body: ShapeHandle, found: Map<ShapeHandle, ShapeHandle[]>) => {
      for (const h of found.get(body) ?? []) {
        // Two targets may name one face or edge (a pick inside a selector's choice); it is taken once.
        const key = `${body}:${[...centre(h), size(h)].map((n) => Math.round(n * 1e5)).join(",")}`;
        if (taken.has(key)) continue;
        taken.add(key);
        if (!out.has(body)) out.set(body, []);
        out.get(body).push(h);
      }
    };
    const missing: string[] = [];
    targets.forEach((target, i) => {
      const where = targets.length > 1 ? `${what} ${i + 1}` : what;
      let found: Map<ShapeHandle, ShapeHandle[]>;
      if (isTopoSelector(target)) {
        found = kind === "face" ? selectFaces(selectContext(shapes), target, where) : selectEdges(selectContext(shapes), target, where);
        if (found.size === 0) missing.push(`no ${kind} is ${describeQuery(target.select)}`);
      } else {
        if (!target?.signature?.point)
          throw new Error(`${where} is a pick ({ kind, signature: { point } }) or a selector ({ kind, select: { … } })`);
        const refused: AmbiguousRef[] = [];
        found = kind === "face" ? resolveFacesAcross(occ, shapes, [target], refused) : resolveEdgesAcross(occ, shapes, [target], refused);
        const at = `(${target.signature.point.map((c) => +Number(c).toFixed(3)).join(", ")})`;
        if (refused.length)
          missing.push(
            `the ${kind} pick at ${at} is ambiguous: two ${kind}s match it about equally (scores ${refused[0].bestScore.toFixed(3)} and ${refused[0].secondScore.toFixed(3)})` +
              (kind === "face" ? `: ${refused[0].matches.map((m) => faceWords(m.body, m.entity as ShapeHandle)).join("; and ")}; give the normal it faces, or name it with a selector` : "; pick again, or name it with a selector"),
          );
        else if (found.size === 0) missing.push(`no ${kind} near ${at}`);
      }
      for (const body of found.keys()) add(body, found);
    });
    if (missing.length) {
      const shown = missing.slice(0, 4).join("; ") + (missing.length > 4 ? `; and ${missing.length - 4} more` : "");
      throw new Error(`${what} not found: ${shown} (${missing.length} of ${targets.length}, on ${shapes.length} ${shapes.length === 1 ? "body" : "bodies"})`);
    }
    return out;
  }
  function facesFor(what: string, targets: readonly TopoTarget[]) {
    return resolveTargets("face", what, targets);
  }
  function edgesFor(what: string, targets: readonly TopoTarget[]) {
    return resolveTargets("edge", what, targets);
  }
  /** Several faces in words: the first four, and how many more. */
  function facesInWords(found: readonly { body: ShapeHandle; face: ShapeHandle }[]): string {
    return found.slice(0, 4).map((f) => faceWords(f.body, f.face)).join("; ") + (found.length > 4 ? `; and ${found.length - 4} more` : "");
  }
  /** The one face a single-face field names. A selector that chooses several is refused: the feature takes one. */
  function oneFace(what: string, target: TopoTarget): { body: ShapeHandle; face: ShapeHandle } {
    const found = [...facesFor(what, [target])].flatMap(([body, faces]) => faces.map((face) => ({ body, face })));
    if (found.length !== 1)
      throw new Error(`${what}: this takes one face, and ${found.length} are chosen${isTopoSelector(target) ? ` by ${describeQuery(target.select)}` : ""} (${facesInWords(found)}); add a test (at, farthest, inBox, area)`);
    return found[0];
  }

  // ---- per-feature evaluation ----
  /**
   * What a construction feature reads: the bodies as they stand (else the service's, in a pass that builds none), the
   * planes, axes and points placed so far. A reference it cannot read in a pass that builds none waits for the service.
   */
  function construction() {
    const observed = options.observed;
    const read = () => (bodies.length || !observed ? ctx.bodyShapes : observed);
    return bodiesReader(occ, read, (id) => datums[id] ?? doc.planes[id] ?? null, datumAxes, datumPoints, (sketch, segment) => {
      const pts = sketchSegEndpoints(sketch)?.(segment);
      return pts ? { origin: pts[0], dir: V.normalize(V.sub(pts[1], pts[0])) } : null;
    });
  }
  function constructed<T>(place: () => T): T {
    try {
      return place();
    } catch (e) {
      if (e instanceof ConstructionUnresolved && options.observed)
        throw new Error(`${e.message} (this pass needs the geometry kernel's bodies; the 3D service places it)`);
      throw e;
    }
  }
  /** A construction axis or point as the view draws it: a line through the axis, a small cross at the point. */
  function drawConstruction(id: Id, positions: number[]) {
    extras.push({ kind: "curve", id: `construction_${id}`, featureId: id, positions: new Float32Array(positions), closed: false });
  }
  /** The size of the view's construction marks: a tenth of the bodies' diagonal, at least 10 mm. */
  function markSize(): number {
    const shapes = ctx.bodyShapes.length ? ctx.bodyShapes : options.observed ?? [];
    let size = 100;
    if (shapes.length) {
      try {
        const bb = shapes.map((sh) => occ.getBounds(sh));
        const min = [0, 1, 2].map((k) => Math.min(...bb.map((b) => b.min[k])));
        const max = [0, 1, 2].map((k) => Math.max(...bb.map((b) => b.max[k])));
        size = V.dist(min as Vec3, max as Vec3);
      } catch {
        // The kernel-free pass has no bounds to read: the marks keep their default size.
      }
    }
    return Math.max(10, size / 10);
  }
  /** An axis reference resolved: a construction axis by id, else the editor's own (`./ops/build.ts` resolveAxis). */
  function axisOf(ref, sketchFrame?, segs?) {
    if (ref?.type === "datum") {
      const a = datumAxes[ref.axis];
      if (!a) throw new Error(`the construction axis "${ref.axis}" is not placed`);
      return a;
    }
    return resolveAxis(doc, ref, occ, ctx.bodyShapes, sketchFrame, segs);
  }
  /** The body a surface feature names, by its id (or the feature that made it). */
  function bodyNamed(what: string, id: string): Body {
    const b = bodies.find((x) => x.id === id) ?? bodies.find((x) => x.featureIds[0] === id);
    // A pass that builds no bodies leaves the surface to the service that builds it.
    if (!b && options.observed) throw new Error(`${what}: the body "${id}" needs the geometry kernel (the 3D service builds it)`);
    if (!b) throw new Error(`${what}: there is no body "${id}"`);
    return b;
  }
  /** The wires of a profile that a surface feature moves (its regions' outer edges, or its sketch's open chain). */
  function surfaceProfile(profile: ProfileRef) {
    const info = sketches.get(profile.sketch);
    if (!info) throw new Error(`the sketch ${profile.sketch} did not evaluate`);
    const frame = sketchFrame(info);
    const regions = profileRegions(info, profile.regions);
    return { frame, wires: surfaceWires(occ, frame, regions, () => sketchToLoop(info.sketch)) };
  }
  /** A surface body made by a feature: always a body of its own. */
  function addSurface(feature: Feature, shapes: ShapeHandle[]) {
    const tool = oneShape(occ, shapes);
    results.set(feature.id, { tool, operation: "new", bodiesAfter: [] });
    bodies.push(newBody(tool));
  }

  /** A tapped hole's thread as the drawing and the view show it: its callout, major diameter, length and kind. */
  function holeThread(feature, drilled: number) {
    const t = tappedThread(feature.thread);
    const length = feature.threadDepth !== undefined ? Math.min(drilled, feature.threadDepth) : feature.through ? undefined : drilled;
    return { callout: t.callout, major: t.major, ...(length !== undefined ? { length } : {}), kind: feature.threadKind ?? "cosmetic" };
  }
  /**
   * A modelled tapped hole: the ISO 68-1 groove screwed into the wall at each place drilled, as a `thread` feature cuts
   * it. A cosmetic one is drawn from the hole's record (`./cosmetic-threads.ts`).
   */
  function tapHoles(feature, here: { at: Vec3; n: Vec3 }[], drilled: number, owner?: Body) {
    if ((feature.threadKind ?? "cosmetic") !== "modeled" || !owner) return;
    const t = tappedThread(feature.thread);
    const length = holeThread(feature, drilled).length ?? drilled;
    for (const { at, n } of here) {
      const inward = V.negate(n);
      const ref: Vec3 = Math.abs(inward[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
      const out = V.normalize(V.cross(ref, inward));
      const radius = t.tapDrill / 2;
      const groove = threadGroove(t.pitch, (t.major - t.tapDrill) / 2, true).outline;
      const frame = { origin: V.add(at, V.scale(out, radius)), u: inward, v: out, n: V.cross(inward, out) };
      threadCuts.push({ owner, feature: feature.id, axisPoint: at, axisDir: inward, radius, depth: (t.major - t.tapDrill) / 2, pitch: t.pitch, length, internal: true });
      owner.shape = runOp({
        op: "screwCut",
        body: "s",
        profile: { frame, regions: [{ outer: groove.map((a, i) => ({ type: "line" as const, a, b: groove[(i + 1) % groove.length]! })), holes: [] }] },
        axisOrigin: at,
        axisDir: inward,
        pitch: t.pitch,
        height: Math.max(t.pitch, length),
        rightHanded: true,
      }, { s: owner.shape });
    }
  }

  function evalFeature(feature: Feature): void {
    // A hole that names a standard size (`size: "M4 close fit"`) has that size's diameter and head.
    if (feature.type === "hole" && feature.size) feature = sizedHole(feature);
    // A tapped hole is drilled at its thread's tap drill (`thread: "M6"`).
    if (feature.type === "hole" && feature.style === "tapped") {
      if (!feature.thread) throw new Error('hole: a tapped hole names its thread ("M6", "1/4-20")');
      feature = tappedHole(feature);
    }
    switch (feature.type) {
      case "code":
        // A code part the editor could not run (`./code-parts.ts` put its file's features in its place
        // otherwise): it builds nothing, and says why.
        throw new Error(feature.error ?? `${feature.source} has not been run`);
      case "datumPlane": {
        const base = datums[feature.base] ?? doc.planes[feature.base];
        if (!base && (feature.method ?? "offset") === "offset") throw new Error("datum base plane not found");
        // ONE implementation of `origin + n·offset`, in the model, because it never needed a kernel.
        // `model/datum-planes.ts` is what lets a headless consumer — `documentPads`, the planar
        // assembly constraint, the autoplacer, an agent tool — see the planes this rebuild sees.
        const method = feature.method ?? "offset";
        datums[feature.id] = method === "offset" ? datumPlaneFrom(base, feature) : constructed(() => placeDatumPlane(feature, construction()));
        return;
      }
      case "datumAxis": {
        const line = constructed(() => placeDatumAxis(feature, construction()));
        datumAxes[feature.id] = line;
        const [a, b] = axisSegment(line, markSize() * 3);
        drawConstruction(feature.id, [...a, ...b]);
        return;
      }
      case "datumPoint": {
        const p = constructed(() => placeDatumPoint(feature, construction()));
        datumPoints[feature.id] = p;
        const r = markSize() / 4;
        const pts: number[] = [];
        for (const k of [0, 1, 2]) {
          const d = [0, 0, 0];
          d[k] = r;
          pts.push(p[0] - d[0], p[1] - d[1], p[2] - d[2], p[0] + d[0], p[1] + d[1], p[2] + d[2], ...p);
        }
        drawConstruction(feature.id, pts);
        return;
      }
      case "sketch": {
        const mount = resolveSketchMount(doc, feature.plane, occ, ctx.bodyShapes, datums);
        if (!mount) throw new Error("could not resolve sketch plane");
        // THE ENTRY IS REGISTERED WHETHER OR NOT THE SOLVE SUCCEEDS, and the order is the point.
        //
        // `solveSketch` used to run first, so a throw from it left this feature out of `sketches`
        // entirely — and absent from that map does not mean "this sketch failed", it means "there is
        // no such sketch". The viewport reads it for the plane to project the cursor onto, so a
        // solver hiccup did not degrade sketching, it turned every click into a no-op with nothing on
        // screen to say why. (Reproduced: a `gcs` missing one method → `sketch entries: []`.)
        //
        // The solve writes back INTO `feature.sketch`, so registering around it stores the same object
        // either way — solved if it worked, as authored if it did not. The error is still thrown, so
        // the feature is still marked failed and still reported; it just no longer takes the sketch's
        // existence down with it.
        //
        // PINS RESOLVE FIRST, and against the bodies as they stand RIGHT NOW — which is what
        // makes a pin follow the model. The timeline is the dependency order: a pin can only name a
        // feature that has already run, so by the time this sketch evaluates, the solid it follows is
        // final for this rebuild. Resolving here (rather than inside the solver) is what keeps
        // PlaneGCS a pure 2D solver — see model/sketch/external.ts.
        //
        // A pin failure is recorded like a solve failure: reported against this feature, but not
        // allowed to erase the sketch from `sketches` below.
        // PROJECTIONS regenerate before pins, and both before the solve. Order matters only in that
        // a projection can create the geometry a pin's own sketch constrains against; neither reads
        // the other's output, because both read the MODEL.
        // THE MOUNT BOUNDARY (graphics' `prepareMountedSketch`, S8): each fixer writes what the model
        // derives into the sketch and names the points it placed; the union is the solve's `fixed` set.
        // PROJECTIONS AND PINS PROJECT THROUGH ONE PLANE, so on an unwrapped domain a sketch that
        // DECLARES either is refused by name — a pin that quietly stops following the model is the
        // failure this whole band exists to prevent — and a sketch with neither passes through
        // untouched, which is what lets a conductor be drawn on an atlas. Whether a sketch declares
        // pins is asked of its POINTS: this guard used to read `sketch.pins`, which no sketch has, and
        // so never fired.
        //
        // PADS ARE RESOLVED WITHOUT THE KERNEL. A terminal producer DECLARES its pads, so a pad pin
        // needs the document rather than a b-rep — and that is what lets a trace endpoint follow a
        // component's placement through the one-directional solve chain.
        const sketchLabel = `sketch "${feature.id}"`;
        const prepared = prepareMountedSketch(feature.sketch, mount, [
          sketchProjectionFixer(sketchLabel, occ, bodies),
          sketchRecordFixer(),
          sketchPinFixer(sketchLabel, occ, bodies, padsForRebuild),
        ]);
        let solveError: unknown = prepared.failures[0] ?? null;
        let solve: SketchSolveResult | undefined;
        try {
          solve = solveSketch(feature.sketch, gcs, prepared.fixed);
          // A text is placed by points the solve moves: its outlines follow them.
          remakeTexts(feature.sketch);
        } catch (err) {
          solveError ??= err;
        }
        const { regions, primary } = sketchRegions(feature.sketch);
        sketches.set(feature.id, {
          feature: feature.id,
          mount,
          sketch: feature.sketch,
          regions,
          primary,
          ...(solve ? { solve } : {}),
        });
        if (solveError) throw solveError;
        return;
      }
      case "extrude": {
        if (feature.surface) {
          const { frame, wires } = surfaceProfile(feature.profile);
          const n = feature.reverse ? V.negate(frame.n) : frame.n;
          const back = feature.symmetric ? feature.distance / 2 : feature.distance2 && feature.distance2 > 0 ? feature.distance2 : 0;
          const length = feature.symmetric ? feature.distance : feature.distance + back;
          addSurface(feature, wires.map((w) => occ.extrude(back ? occ.translate(w, V.scale(n, -back)) : w, n, length)));
          return;
        }
        const pf = profileOf(feature.profile);
        if (!pf || pf.regions.length === 0) throw new Error("no closed profile to extrude");
        const n = pf.frame.n;
        const dir: Vec3 = feature.reverse ? V.negate(n) : n;
        // "Up to face": derive the extrude direction/distance from the target
        // face's plane so the profile lands exactly on it.
        let upTo: { dir: Vec3; dist: number } | null = null;
        if (feature.upToFace) {
          const target = oneFace("extrude up-to: target face", feature.upToFace).face;
          const P = occ.faceCenter(target);
          const m = V.normalize(occ.faceNormal(target));
          const denom = V.dot(n, m);
          if (Math.abs(denom) < 1e-6)
            throw new Error("extrude up-to: target plane parallel to extrude axis");
          const t = V.dot(V.sub(P, pf.frame.origin), m) / denom;
          if (Math.abs(t) < 1e-9) throw new Error("extrude up-to: zero distance to target");
          upTo = { dir: t >= 0 ? n : V.negate(n), dist: Math.abs(t) };
        }
        let extrusion: Op;
        if (upTo) {
          extrusion = { op: "extrude", profile: pf, direction: upTo.dir, distance: upTo.dist };
        } else if (feature.through) {
          // Through all: a slab spanning every existing body along ±dir.
          const span = throughExtent(occ, ctx.bodyShapes, pf.frame.origin, dir);
          extrusion = { op: "extrude", profile: pf, direction: dir, distance: span.hi - span.lo + 2 * span.margin, offset: span.lo - span.margin };
        } else if (feature.symmetric) {
          extrusion = { op: "extrude", profile: pf, direction: dir, distance: feature.distance, offset: -feature.distance / 2 };
        } else {
          extrusion = {
            op: "extrude", profile: pf, direction: dir, distance: feature.distance,
            ...(feature.distance2 && feature.distance2 > 0 ? { back: feature.distance2 } : {}),
          };
        }
        let tool = runOp(extrusion);
        // Tapered (drafted) extrude: angle the side faces about the sketch plane.
        // Skip for through-all / up-to-face extrudes (out of scope).
        if (
          feature.draftAngle &&
          Math.abs(feature.draftAngle) > 1e-9 &&
          !feature.through &&
          !feature.upToFace
        ) {
          const faces = occ.getFaces(tool);
          const sideFaces: ShapeHandle[] = [];
          for (const f of faces) {
            const fn = V.normalize(occ.faceNormal(f));
            // Caps are (anti)parallel to the extrude axis; everything else is a side.
            if (Math.abs(V.dot(fn, pf.frame.n)) > 0.9) continue;
            sideFaces.push(f);
          }
          if (sideFaces.length > 0) {
            tool = runOp(
              { op: "draft", body: "t", faces: entities(sideFaces), pull: dir, neutral: pf.frame.origin, angle: feature.draftAngle },
              { t: tool },
            );
          }
        }
        results.set(feature.id, { tool, operation: feature.operation, bodiesAfter: [] });
        combine(tool, feature.operation);
        return;
      }
      case "revolve": {
        if (feature.surface) {
          const { frame, wires } = surfaceProfile(feature.profile);
          const axis = axisOf(feature.axis, frame, sketchSegEndpoints(feature.profile.sketch));
          if (!axis) throw new Error("could not resolve revolve axis");
          const angle = feature.reverse ? -feature.angle : feature.angle;
          addSurface(feature, wires.map((w) => occ.revolve(w, axis.origin, axis.dir, angle)));
          return;
        }
        const pf = profileOf(feature.profile);
        if (!pf || pf.regions.length === 0) throw new Error("no closed profile to revolve");
        const axis = axisOf(feature.axis, pf.frame, sketchSegEndpoints(feature.profile.sketch));
        if (!axis) throw new Error("could not resolve revolve axis");
        const angle = feature.reverse ? -feature.angle : feature.angle;
        const tool = runOp({ op: "revolve", profile: pf, axisOrigin: axis.origin, axisDir: axis.dir, angle });
        results.set(feature.id, { tool, operation: feature.operation, bodiesAfter: [] });
        combine(tool, feature.operation);
        return;
      }
      case "rod":
        // A rod makes no body: it is drawn, and simulated, from where its ends are (after every feature: `./rods.ts`).
        return;
      case "curve": {
        // A curve makes no body. Its start plane is a datum under its id, so a profile can be drawn where it starts.
        const curve = refusalsAsErrors("curve", () => spaceCurveOf(feature));
        const plane = refusalsAsErrors("curve", () => curveStartPlane(curve, feature.xAxis));
        datums[feature.id] = { id: feature.id, name: feature.name, ...plane };
        const shown = refusalsAsErrors("curve", () => sampleCurve(curve, 0, 64, 2000));
        extras.push({
          kind: "curve",
          id: `curve_${feature.id}`,
          featureId: feature.id,
          positions: new Float32Array(shown.pieces.flatMap((piece, k) => (k === 0 ? piece : piece.slice(1)).flatMap((x) => x.point))),
          closed: shown.closed,
        });
        return;
      }
      case "sweep": {
        if (feature.surface) {
          const { wires } = surfaceProfile(feature.profile);
          let spine: ShapeHandle;
          if ("curve" in feature.path) {
            const c = doc.features[feature.path.curve];
            if (c?.type !== "curve") throw new Error(`the sweep's path "${feature.path.curve}" is not a curve feature of this part`);
            spine = curveWire(occ, refusalsAsErrors("sweep", () => spaceCurveOf(c)));
          } else {
            const pathInfo = sketches.get(feature.path.sketch);
            if (!pathInfo) throw new Error("sweep path has no geometry");
            spine = buildWire(occ, sketchFrame(pathInfo), pathLoop(pathInfo));
          }
          if (!occ.pipeSurface) throw new Error("sweep: this kernel cannot sweep a surface");
          addSurface(feature, wires.map((w) => occ.pipeSurface(w, spine)));
          return;
        }
        const pf = profileOf(feature.profile);
        if (!pf || pf.regions.length === 0) throw new Error("no profile to sweep");
        const curveOf = (id: string, what: string) => {
          const c = doc.features[id];
          if (c?.type !== "curve") throw new Error(`the sweep's ${what} "${id}" is not a curve feature of this part`);
          if (errors[id] !== undefined) throw new Error(`the sweep's ${what} "${id}" did not build: ${errors[id]}`);
          return refusalsAsErrors("sweep", () => spaceCurveOf(c));
        };
        let path: PlanarPath | SpacePath;
        if ("curve" in feature.path) path = { curve: curveOf(feature.path.curve, "path") };
        else {
          const pathInfo = sketches.get(feature.path.sketch);
          // NOT `regions.length === 0` — that demanded a CLOSED path. See pathLoop.
          if (!pathInfo) throw new Error("sweep path has no geometry");
          path = { frame: sketchFrame(pathInfo), loop: pathLoop(pathInfo) };
        }
        const mode = feature.frame ?? "minimal";
        if (mode === "guide" && !feature.guide) throw new Error('a sweep with frame "guide" names its guide curve');
        const frame: SweepFrame =
          mode === "up" ? { up: feature.up ?? [0, 0, 1] } : mode === "guide" ? { guide: curveOf(feature.guide!, "guide") } : mode;
        const tool = runOp({ op: "sweep", profile: pf, path, frame, ...(feature.twist ? { twist: feature.twist } : {}) });
        results.set(feature.id, { tool, operation: feature.operation, bodiesAfter: [] });
        combine(tool, feature.operation);
        return;
      }
      case "loft": {
        if (feature.surface) {
          const wires = feature.profiles.map((p) => surfaceProfile(p).wires[0]);
          if (wires.length < 2) throw new Error("loft needs at least two profiles");
          addSurface(feature, [occ.loftWithOptions(wires, { solid: false, ruled: feature.ruled, closed: feature.closed })]);
          return;
        }
        const sections: { frame: Frame; region: Region2D }[] = [];
        for (const p of feature.profiles) {
          const info = sketches.get(p.sketch);
          if (!info || info.regions.length === 0) continue;
          sections.push({ frame: sketchFrame(info), region: info.regions[0] });
        }
        if (sections.length < 2) throw new Error("loft needs at least two profiles");
        const tool = runOp({ op: "loft", sections, ruled: feature.ruled, closed: feature.closed });
        results.set(feature.id, { tool, operation: feature.operation, bodiesAfter: [] });
        combine(tool, feature.operation);
        return;
      }
      case "import": {
        const shapes =
          feature.format === "iges" ? occ.importIGES(feature.data) : feature.format === "brep" ? occ.importBREP(feature.data) : occ.importSTEP(feature.data);
        if (shapes.length === 0) throw new Error("import produced no geometry");
        const tool = shapes.length === 1 ? shapes[0] : occ.makeCompound(shapes);
        results.set(feature.id, { tool, operation: feature.operation, bodiesAfter: [] });
        if (feature.operation === "new") {
          // One body per imported solid.
          for (const sh of shapes) combine(sh, "new");
        } else {
          combine(tool, feature.operation);
        }
        return;
      }
      case "externalPart": {
        // A LINKED part (another Drive file), placed numerically via `feature.placement`. The store's
        // `partGeomCache` (keyed by fileId) supplies the decoded geometry; we tessellate it into a
        // FIRST-CLASS body whose id === feature.id, so it is pickable, gizmo-attachable, and wired to the
        // live constraint solver (isConstraintPart/movePartLive → frame.rigid[featureId]) with NO viewport
        // change. A missing fileId or uncached/undecodable geometry surfaces as a per-feature error (thrown
        // → captured in `errors[feature.id]`), never a silent drop.
        if (!feature.fileId && !feature.fileName && !feature.path) {
          // A PLACEMENT THAT PRODUCES PADS AND NO BODY is a real state, not a broken link.
          //
          // `ExternalPartRef.footprint` is "the pads this placement produces"; `fileId`/`fileName` are
          // where its mechanical model lives. A board knows where a resistor's copper is long before
          // anybody attaches a STEP file to it, and `app-eda`'s KiCad projection emits exactly that —
          // one placement per footprint, carrying the pads and the declared schematic part, beside
          // whatever linked or generated body the footprint also has. Erroring here would put "linked
          // model has neither a file id nor a path/name to resolve" on every component of every board.
          //
          // A placement with NEITHER a file NOR a footprint is still a dangling link and still throws.
          if (feature.footprint) {
            results.set(feature.id, {
              tool: null,
              operation: feature.operation,
              bodiesAfter: bodies.map((b) => b.shape),
            });
            return;
          }
          throw new Error("linked model has neither a file id nor a path/name to resolve");
        }
        if (options.served?.(feature.id)) {
          // The service answers with the placed file's b-rep bodies only (`observeRebuild`): the meshes it places (a
          // scene's GLB racks, pallets and forklift) are still the page's to draw, kernel-free, where the file puts them.
          // The page holds it as the document, or as its triangles from a build of its own with the document beside them.
          const held = parts?.get(linkedModelCacheKey(feature));
          const placedDoc = held?.kind === "document" ? held.doc : held?.kind === "mesh" ? held.document : undefined;
          if (held?.kind === "mesh") forgetPlaced(held, feature.id);
          if (placedDoc)
            for (const mesh of rebuild(placedDoc, null, parts).meshBodies)
              meshBodies.push(placedMeshBody(mesh, feature.placement, {
                sourceMaterial: placedDoc.bodyMeta[mesh.id]?.material ?? placedDoc.bodyMeta[mesh.featureId]?.material ?? mesh.sourceMaterial,
                id: `${feature.id}/${mesh.id}`,
                featureId: feature.id,
              }));
          results.set(feature.id, { tool: null, operation: feature.operation, bodiesAfter: bodies.map((b) => b.shape) });
          return;
        }
        const geom = parts?.get(linkedModelCacheKey(feature));
        if (!geom) throw new LinkedPartPending();
        const inputs = placementInputs(feature);
        if (inputs && geom.kind !== "document") throw new Error("inputs set the parameters of a placed 3D document; this file has none");
        if (feature.scene && (feature.importer !== "3d" || geom.kind !== "document")) throw new Error(`scene brings a placed 3D document's scene; this placement's importer is ${feature.importer ?? "none"}, not 3d`);
        const unknown = inputs && geom.kind === "document" ? unknownInputs(geom.doc, inputs) : [];
        if (unknown.length)
          throw new Error(`inputs names ${unknown.join(", ")}, which the placed file does not declare (its parameters: ${Object.keys(geom.kind === "document" ? geom.doc.parameters ?? {} : {}).join(", ") || "none"})`);
        const p = feature.placement;
        const xyz = p.scaleXYZ ?? [1, 1, 1];
        const anisotropic = Math.max(...xyz) - Math.min(...xyz) > 1e-9;
        if (geom.kind !== "mesh" && anisotropic) {
          throw new Error(
            "non-uniform XYZ scale requires a mesh-linked model; exact solids support uniform scale",
          );
        }
        // A placement at scale 1 moves its file rigidly: its bodies are instances of the file's (`./instances.ts`).
        const rigid = Math.abs(p.scale * xyz[0] - 1) < 1e-9;
        const motionOf = rigidOf(p.position, p.quaternion);
        // A rigid placement is a location over the file's own topology: a rotate and a translate each copied the whole
        // file (the exocortex helmet's 622 placed bodies: a 450 MB heap with copies, 125 MB with locations).
        // The kernel is read only when a shape is placed: a mesh placement, and a placed document that holds only meshes,
        // make no shape, and in a rebuild without a kernel (kernel-free) `occ` throws on every read. Reading `located`
        // up front failed every placed GLB there, then every placed document of meshes (a nested assembly of STLs).
        const place = (shape: ShapeHandle): ShapeHandle => rigid && !activeKernel.geometry && occ.located ? occ.located(shape, motionOf) :
          applyBodyTransform(move, shape, {
            position: p.position,
            quaternion: p.quaternion,
            scale: p.scale * xyz[0],
            pivot: [0, 0, 0],
          });
        if (geom.kind === "mesh") {
          // Mesh-only linked part (GLB/glTF/OBJ/STL): no OCC shape, so it renders as a mesh body with the
          // placement baked into its vertices. It is VISIBLE but not yet gizmo-selectable via the OCC pick
          // path (route-D gap: mesh-body raycasting keyed by feature id). Solid/STEP/IGES/3D-document parts all
          // take the OCC branch below and ARE selectable.
          // An asset that declares rigid bodies (a SimReady USD stage) keeps each as a body of its own, with what
          // it declares of it for a simulation; its triangles under no rigid body stay one body, held still.
          for (const part of linkedMeshBodies(geom, feature.id, p)) {
            // A placement that moves and scales its file uniformly is an instance of the file's arrays (`./mesh-instance.ts`).
            if (!anisotropic) {
              const matrix = placementMatrix(p.position, p.quaternion, p.scale * xyz[0]);
              const shared = part.mesh.atlasUv ? null : sharedSplit(part.mesh);
              const drawn: Omit<MeshInstance, "matrix"> & { indices: Uint32Array; uv: Float32Array; sourceUv?: Float32Array; sourceVertex?: Uint32Array } = shared
                ? { positions: shared.positions, normals: shared.normals, indices: shared.uw.indices, uv: shared.uw.uv, ...(shared.sourceUv ? { sourceUv: shared.sourceUv } : {}), ...(shared.sourceVertex ? { sourceVertex: shared.sourceVertex } : {}) }
                : {
                    positions: part.mesh.positions,
                    normals: part.mesh.normals,
                    indices: part.mesh.indices,
                    // A baked atlas travels with the file; else the file's atlas is on its way (`unwrapAway`).
                    uv: part.mesh.atlasUv ?? unsplitAtlas(part.mesh),
                    ...(part.mesh.sourceUv ? { sourceUv: part.mesh.sourceUv } : {}),
                    ...(part.mesh.sourceVertex ? { sourceVertex: part.mesh.sourceVertex } : {}),
                  };
              placedMeshes.get(part.mesh)?.delete(part.id);
              meshBodies.push(
                instancedMeshBody(
                  {
                    id: part.id,
                    featureId: feature.id,
                    indices: drawn.indices,
                    uv: drawn.uv,
                    sourceMaterial: geom.sourceMaterial,
                    ...(drawn.sourceUv ? { sourceUv: drawn.sourceUv } : {}),
                    ...(drawn.sourceVertex ? { sourceVertex: drawn.sourceVertex } : {}),
                    sourceMaterials: geom.sourceMaterials,
                    materialGroups: part.mesh.materialGroups,
                    ...(part.physics ? { physics: part.physics } : {}),
                  },
                  { positions: drawn.positions, normals: drawn.normals, matrix },
                ),
              );
              continue;
            }
            const { positions, normals } = placedMesh(part.mesh, part.id, p);
            const body = meshBodyDataFrom(
              part.id,
              feature.id,
              positions,
              normals,
              part.mesh.indices,
              part.mesh.atlasUv,
              geom.sourceMaterial,
              part.mesh.sourceUv,
              geom.sourceMaterials,
              part.mesh.materialGroups,
              undefined,
              undefined,
              part.mesh.sourceVertex,
              true,
              anisotropic ? undefined : part.mesh,
            );
            if (part.physics) body.physics = part.physics;
            meshBodies.push(body);
          }
          results.set(feature.id, {
            tool: null,
            operation: feature.operation,
            bodiesAfter: bodies.map((b) => b.shape),
          });
          return;
        }
        if (geom.kind === "document") {
          // Re-rebuild the sub-document against the same kernel; nested externalParts resolve through the
          // same `parts` map.
          const once = placedOnce.get(parts!) ?? placedOnce.set(parts!, { solids: new Map(), documents: new Map() }).get(parts!)!;
          const sub = once.documents.get(geom) ?? once.documents.set(geom, placedDocument(feature, geom)).get(geom)!;
          const failures = Object.entries(sub.errors);
          if (failures.length) {
            const message = failures.map(([id, error]) => `${id}: ${error}`).join("; ");
            // A placed document that only waits for its own placed files waits with them.
            throw failures.every(([id]) => sub.pending?.includes(id as Id)) ? new LinkedPartPending(message) : new Error(message);
          }
          for (const mesh of sub.meshBodies)
            meshBodies.push(placedMeshBody(mesh, p, {
              sourceMaterial: geom.doc.bodyMeta[mesh.id]?.material ??
                geom.doc.bodyMeta[mesh.featureId]?.material ?? mesh.sourceMaterial,
              id: `${feature.id}/${mesh.id}`,
              featureId: feature.id,
            }));
          if (sub.bodies.length === 0) {
            // A placed file of units, or of placed files of units (a factory's cell, line or zone), draws its machines as
            // units, not bodies: it is no geometry, and no error.
            const placesUnits = (geom.doc.placements?.length ?? 0) > 0 || Object.values(geom.doc.features ?? {}).some((f) => f.type === "externalPart");
            // A placement that brings its file's scene or environment (`scene`: a walk in the Matrix) is not empty either.
            const bringsScene = !!feature.scene && ((geom.doc as { scene?: unknown }).scene !== undefined || geom.doc.environment !== undefined);
            if (sub.meshBodies.length === 0 && !placesUnits && !bringsScene) throw new Error("linked part produced no geometry");
            results.set(feature.id, {
              tool: null, operation: feature.operation, bodiesAfter: bodies.map((b) => b.shape),
            });
            return;
          }
          // A placed file that is one part (one body, or the part its file or this document states for the placement:
          // `bodyMeta[<placement id>]`) is one body under the placement's id. A file of several bodies that are not one
          // part keeps each, under `<placement>/<the id its file gives it>` (the rebuild's id when two share one), as a
          // placed assembly keeps each of its parts. Each carries the ids its file gives it, under the placement, so what
          // the file says of a body names it here too (`@commandagi/3d-core/linked-parts`, design-checks `selects`). The
          // placement leaves out what it omits and moves what it moves, in the file's frame (`omit`, `moves`).
          const declared = sub.bodies.map((b) => declaredBodyId(geom.doc, b));
          const shared = (id: string) => declared.filter((d) => d === id).length > 1;
          const motion = { position: p.position, quaternion: p.quaternion, scale: p.scale * xyz[0], pivot: [0, 0, 0] as Vec3 };
          const kept = sub.bodies.flatMap((b, i) => {
            if (feature.omit?.some((o) => namesBody(o, geom.doc, b))) return [];
            const shift = feature.moves?.find((m) => namesBody(m.body, geom.doc, b))?.placement;
            const local = shift ? { position: shift.position, quaternion: shift.quaternion, scale: shift.scale ?? 1, pivot: [0, 0, 0] as Vec3 } : null;
            const own = shared(declared[i]!) ? b.id : declared[i]!;
            return [{ b, local, own, shape: local ? applyBodyTransform(move, b.shape, local) : b.shape, ids: [...b.featureIds.map((id) => `${feature.id}/${id}`), `${feature.id}/${own}`] }];
          });
          const onePart = sub.bodies.length === 1 || !!doc.bodyMeta?.[feature.id]?.engineering;
          // A body the placement does not move apart (`moves`) is its source moved rigidly, at any depth.
          const instanceOf = (k: (typeof kept)[number], shape: ShapeHandle): { instance?: BodyInstance } => {
            if (!rigid || k.local) return {};
            const inner = k.b.instance?.placed === k.b.shape ? k.b.instance : null;
            return { instance: { source: inner ? inner.source : k.b.shape, matrix: inner ? composeRigid(motionOf, inner.matrix) : motionOf, placed: shape, ...(inner?.built ? { built: inner.built } : {}) } };
          };
          const made = onePart
            ? kept.length === 1
              ? [(() => { const shape = place(kept[0]!.shape); return { id: feature.id, shape, featureIds: [feature.id, ...kept[0]!.ids], of: kept, ...instanceOf(kept[0]!, shape) }; })()]
              : kept.length ? [{ id: feature.id, shape: place(occ.makeCompound(kept.map((k) => k.shape))), featureIds: [feature.id, ...kept.flatMap((k) => k.ids)], of: kept }] : []
            : kept.map((k) => {
                const shape = place(k.shape);
                return { id: `${feature.id}/${k.own}`, shape, featureIds: [feature.id, ...k.ids], of: [k], ...instanceOf(k, shape) };
              });
          for (const { of, ...body } of made) {
            bodies.push(body);
            for (const k of of) {
              for (const zone of sub.threads.filter((z) => z.body === k.b.id))
                threadCuts.push({ ...moveThreadZone(k.local ? moveThreadZone(zone, k.local) : zone, motion), owner: body, feature: `${feature.id}/${zone.feature}` });
              for (const { body: _, ...hole } of sub.holes.filter((h) => h.body === k.b.id))
                holeCuts.push({ ...moveHoleCut(k.local ? moveHoleCut(hole, k.local) : hole, motion), owner: body, feature: `${feature.id}/${hole.feature}` });
            }
          }
          results.set(feature.id, {
            tool: made.length === 1 ? made[0]!.shape : made.length ? occ.makeCompound(made.map((m) => m.shape)) : null,
            operation: feature.operation,
            bodiesAfter: bodies.map((b) => b.shape),
          });
          return;
        }
        // Each file imported once per request, however often it is placed (`placedOnce`).
        const once = placedOnce.get(parts!) ?? placedOnce.set(parts!, { solids: new Map(), documents: new Map() }).get(parts!)!;
        // A file built already (`options.sources`) is read from its BRep text, and its source is kept on its bodies.
        const built = geom.key ? options.sources?.get(geom.key) : undefined;
        let shape = once.solids.get(geom);
        if (shape === undefined) {
          if (built) shape = sourceShape(occ, built.breps);
          else {
            const shapes = geom.format === "iges" ? occ.importIGES(geom.data) : occ.importSTEP(geom.data);
            if (shapes.length === 0) throw new Error("linked part import produced no geometry");
            shape = shapes.length === 1 ? shapes[0]! : occ.makeCompound(shapes);
          }
          once.solids.set(geom, shape);
        }
        // CRITICAL: body id === feature.id so bodyId matches the feature end-to-end (pick / gizmo /
        // simRigidViews / frame.rigid). Placed parts are always their own body (never boolean-combined).
        const placed = place(shape);
        const placedBody: Body = { id: feature.id, shape: placed, featureIds: [feature.id], ...(rigid ? { instance: { source: shape, matrix: motionOf, placed, ...(built ? { built } : {}) } } : {}) };
        bodies.push(placedBody);
        results.set(feature.id, {
          tool: placed,
          operation: feature.operation,
          bodiesAfter: bodies.map((b) => b.shape),
        });
        return;
      }
      case "box": {
        const tool = runOp(primitiveOp(feature));
        results.set(feature.id, { tool, operation: feature.operation, bodiesAfter: [] });
        combine(tool, feature.operation);
        return;
      }
      case "subdivBody": {
        // Subdivision surface (sculpt mode). Refine the control cage with Catmull-Clark, then build an
        // OCC solid from the resulting quad faces (one planar face per quad, sewn into a shell) so the
        // body is a first-class B-rep — visible in every mode and exportable. Kernel-free subdivision.
        const refined: PolyMesh = subdivide(
          { points: feature.controlPoints, faces: feature.faces },
          feature.level ?? 0,
        );
        const faceShapes: ShapeHandle[] = [];
        for (const f of refined.faces) {
          if (f.length < 3) continue;
          const pts = f.map((vi) => refined.points[vi]).filter(Boolean);
          if (pts.length < 3) continue;
          try {
            const wire = occ.makePolygon(pts);
            faceShapes.push(occ.makeFace(wire));
          } catch {
            // a degenerate/non-planar quad — split into two triangles
            for (let i = 1; i < pts.length - 1; i++) {
              try {
                const w = occ.makePolygon([pts[0], pts[i], pts[i + 1]]);
                faceShapes.push(occ.makeFace(w));
              } catch {
                /* skip */
              }
            }
          }
        }
        if (faceShapes.length === 0) throw new Error("subdiv body produced no faces");
        // A bag of quads is not a body until it is SEWN. `sewShapes` was declared optional and
        // implemented nowhere, so this branch never ran and every sculpt body fell through to a
        // compound of loose faces — a face soup with no volume, which renders exactly like the solid
        // it is not.
        const tool = occ.sewShapes(faceShapes, 0.01);
        if (tool == null)
          throw new Error("subdiv body: the refined cage would not sew into a shell");
        results.set(feature.id, { tool, operation: feature.operation ?? "new", bodiesAfter: [] });
        combine(tool, feature.operation ?? "new");
        return;
      }
      case "meshBody": {
        // Generated/imported triangle soup — bypasses the kernel entirely (no OCC shape). Decode the
        // stored flat arrays into typed arrays and hand straight to the viewport. Normals recomputed
        // from faces when the source omitted them.
        if (feature.positions.length < 9 || feature.indices.length < 3)
          throw new Error("mesh body has no geometry");
        meshSources.set(feature.id, feature);
        const positions = new Float32Array(feature.positions);
        const indices = new Uint32Array(feature.indices);
        const normals =
          feature.normals && feature.normals.length === feature.positions.length
            ? new Float32Array(feature.normals)
            : computeVertexNormals(positions, indices);
        // Paintable ⇒ needs a real UV atlas. A sculpt commit bakes `feature.uv` (with matching split
        // geometry); imported/generated soup has none, so meshBodyDataFrom unwraps it (cached).
        const bakedUv =
          feature.uv && feature.uv.length === (feature.positions.length / 3) * 2
            ? new Float32Array(feature.uv)
            : undefined;
        const sourceUv =
          feature.sourceUv?.length === (feature.positions.length / 3) * 2
            ? new Float32Array(feature.sourceUv)
            : undefined;
        meshBodies.push(
          meshBodyDataFrom(
            `mesh_${feature.id}`,
            feature.id,
            positions,
            normals,
            indices,
            bakedUv,
            undefined,
            sourceUv,
            undefined,
            feature.materialGroups,
            feature.sourceMaterials,
            undefined,
            // Each drawn vertex's own vertex of the feature: the atlas split reorders and repeats them, and a cloth's
            // pins and its drawn points name the feature's vertices.
            Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
          ),
        );
        return;
      }
      case "meshModifier": {
        const input = meshSources.get(feature.input);
        if (!input) throw new Error("mesh modifier: input mesh is missing or did not evaluate");
        if (
          doc.skins?.some((skin) => skin.targetFeature === feature.input) ||
          doc.decals?.some((decal) => decal.bodyId === `mesh_${feature.input}`)
        )
          throw new Error(
            "mesh modifier: skin bindings and decals require remapping before modification",
          );
        const inputMeta = resolveBodyMeta(doc, `mesh_${feature.id}`, [feature.id]);
        const targetMeta = feature.target
          ? resolveBodyMeta(doc, `mesh_${feature.target}`, [feature.target])
          : undefined;
        const target = feature.target ? meshSources.get(feature.target) : undefined;
        const targetLocal = target
          ? meshInModifierSpace(target, targetMeta?.transform, inputMeta?.transform)
          : undefined;
        const output = modifyMesh(input, feature.modifier, targetLocal);
        if (inputMeta?.paint && (output.topologyChanged || !input.uv))
          throw new Error(
            "mesh modifier: painted topology or implicit atlas changes require a paint remap",
          );
        if (
          output.topologyChanged &&
          (input.sourceUv ||
            input.sourceMaterials?.some(
              (material) => Object.keys(material.textures ?? {}).length,
            ) ||
            input.materialGroups?.length > 1)
        ) {
          throw new Error("mesh modifier: textured topology changes are not supported");
        }
        const appearance = output.topologyChanged
          ? {
              sourceMaterials: input.sourceMaterials,
              materialGroups: input.materialGroups?.length
                ? [{ ...input.materialGroups[0], start: 0, count: output.indices.length }]
                : undefined,
            }
          : {
              uv: input.uv,
              sourceUv: input.sourceUv,
              sourceMaterials: input.sourceMaterials,
              materialGroups: input.materialGroups,
            };
        meshSources.set(feature.id, { ...output, ...appearance });
        const rendered = meshBodyDataFrom(
          `mesh_${feature.id}`,
          feature.id,
          output.positions,
          output.normals,
          output.indices,
          appearance.uv ? new Float32Array(appearance.uv) : undefined,
          undefined,
          appearance.sourceUv ? new Float32Array(appearance.sourceUv) : undefined,
          undefined,
          appearance.materialGroups,
          appearance.sourceMaterials,
        );
        meshBodies.push(rendered);
        consumedMeshes.add(feature.input);
        return;
      }
      case "makeHuman": {
        // A MESH BODY, not a B-rep, and not negotiable: `Viewport.tsx` resolves skin weights by
        // `meshBodyFeatureId` and explicitly skips B-rep bodies (unstable vertex order across rebuilds),
        // so anything else here cannot be posed at all — which is the entire point of the port.
        //
        // The corpus is fetched, and this is synchronous, so an unresolved corpus THROWS (captured per
        // feature in `errors[feature.id]`) exactly the way `externalPart` does for an unloaded linked
        // part. Nothing is drawn in its place: a stand-in body is how a second generator gets re-created.
        const generated = makeHumanBodyMesh(feature);
        if (generated.positions.length < 9 || generated.indices.length < 3) {
          throw new Error("makeHuman produced no geometry");
        }
        // THE RENDER SURFACE, WHICH IS NOT THE CAGE when the feature declares `subdivision`. `generated`
        // is always the 13,378-quad control cage — that is what carries `sourceVertex`, what the shipped
        // skin weights bind to and what a pose deforms. `makeHumanRenderMesh` is the projection of it that
        // the GPU gets: at level 0 the cage itself (returned by identity, not copied), at level 2 the
        // 214,048-quad refinement. Uploading `generated.positions` here is exactly the defect this
        // replaces: the plan was built, cached and thrown away, and `subdivision: 2` rendered the cage.
        //
        // THE THORAX DETAIL CHANNEL RIDES ALONG WITH IT, and only on a refined body. Subdivision alone
        // ends in a null — Catmull-Clark is a low-pass, so it can make a rib REPRESENTABLE and can never
        // make one appear — and the rib model is the information that comes from outside (a CT, see
        // `makehuman/ribs.ts`). Withheld at level 0 rather than defaulted: the corrugation has a 30 mm
        // pitch against a 14.67 mm cage, and `makeHumanRenderPositions` refuses that combination outright
        // rather than aliasing a measurement away on the path to the screen.
        const ribs = generated.subdivision ? makeHumanCorpus().thoraxRibs : undefined;
        const render = makeHumanRenderMesh(generated, generated.positions, ribs);
        meshBodies.push(
          meshBodyDataFrom(
            `makehuman_${feature.id}`,
            feature.id,
            render.positions,
            render.normals,
            render.indices,
            // No baked atlas: the UVs MakeHuman authors are texture UVs, so they travel as `sourceUv`
            // and the document's paint atlas is unwrapped by `meshBodyDataFrom` like any other imported mesh.
            undefined,
            undefined,
            render.sourceUv,
            undefined,
            undefined,
            undefined,
            // Only a refined body carries a refinement. An unrefined one renders the very array its
            // weights index, so there is nothing between the pose and the buffer to describe.
            generated.subdivision && {
              cageRest: generated.positions,
              // `makeHumanRenderPositions` rather than `makeHumanRenderMesh` here, and the difference is
              // per-frame normals: the render mesh recomputes them over 428k triangles, which the viewport
              // then throws away because it calls `computeVertexNormals()` on the live geometry after
              // writing positions. It is the SAME function the rest surface above went through, one layer
              // down — so the posed body cannot acquire a different refinement, a different rib model or a
              // different refusal from the one it renders at rest.
              //
              // THE SPINE BINDING IS THE POINT OF THE `bones` ARGUMENT. The rib model lives in the body's
              // REST frame (it is twelve ribs folded through `|x|`, and a twisted thorax is not foldable),
              // so a posed query is carried BACK into that frame through the chain that posed it. Without
              // this the relief would stay on the rest skeleton while the skin moves — ribs sliding under
              // skin. The whole posed armature arrives here and the house spine is selected out of it by
              // name; an armature that has no spine throws rather than binding the cage to other bones.
              refine: (cage, bones) =>
                makeHumanRenderPositions(
                  generated,
                  cage,
                  ribs,
                  bones ? bindThoraxSpine(makeHumanThoraxSpineFromBones(bones)) : undefined,
                ),
            },
          ),
        );
        return;
      }
      case "pointCloud": {
        if (feature.positions.length < 3) throw new Error("point cloud has no points");
        extras.push({
          kind: "pointCloud",
          id: `pc_${feature.id}`,
          featureId: feature.id,
          positions: new Float32Array(feature.positions),
          colors:
            feature.colors && feature.colors.length >= 3 ? new Float32Array(feature.colors) : null,
          pointSize: feature.pointSize ?? 2,
        });
        return;
      }
      case "gaussianSplat": {
        if (feature.count < 1 || feature.positions.length < 3)
          throw new Error("splat volume is empty");
        extras.push({
          kind: "splat",
          id: `gs_${feature.id}`,
          featureId: feature.id,
          count: feature.count,
          positions: new Float32Array(feature.positions),
          scales: new Float32Array(feature.scales),
          rotations: new Float32Array(feature.rotations),
          colors: new Float32Array(feature.colors),
          shDegree: feature.shDegree ?? 0,
          sh: feature.sh && feature.sh.length > 0 ? new Float32Array(feature.sh) : null,
        });
        return;
      }
      case "molecule": {
        if (feature.positions.length < 3 || feature.elements.length < 1)
          throw new Error("molecule has no atoms");
        extras.push({
          kind: "molecule",
          id: `mol_${feature.id}`,
          featureId: feature.id,
          positions: new Float32Array(feature.positions),
          elements: Int32Array.from(feature.elements),
          bonds:
            feature.bonds && feature.bonds.length > 0
              ? Int32Array.from(feature.bonds)
              : new Int32Array(0),
          chains:
            feature.chains && feature.chains.length > 0 ? Int32Array.from(feature.chains) : null,
          representation: feature.representation,
        });
        return;
      }
      case "graph": {
        if (feature.nodePositions.length < 3) throw new Error("graph has no nodes");
        extras.push({
          kind: "graph",
          id: `graph_${feature.id}`,
          featureId: feature.id,
          nodePositions: new Float32Array(feature.nodePositions),
          nodeSizes:
            feature.nodeSizes && feature.nodeSizes.length > 0
              ? new Float32Array(feature.nodeSizes)
              : null,
          nodeColors:
            feature.nodeColors && feature.nodeColors.length > 0
              ? new Float32Array(feature.nodeColors)
              : null,
          nodeGroups:
            feature.nodeGroups && feature.nodeGroups.length > 0
              ? Int32Array.from(feature.nodeGroups)
              : null,
          edges:
            feature.edges && feature.edges.length > 0
              ? Int32Array.from(feature.edges)
              : new Int32Array(0),
          directed: !!feature.directed,
        });
        return;
      }
      case "skeleton": {
        if (feature.positions.length < 3 || feature.parents.length < 1)
          throw new Error("skeleton has no nodes");
        extras.push({
          kind: "skeleton",
          id: `sk_${feature.id}`,
          featureId: feature.id,
          positions: new Float32Array(feature.positions),
          radii: feature.radii && feature.radii.length > 0 ? new Float32Array(feature.radii) : null,
          parents: Int32Array.from(feature.parents),
          nodeTypes:
            feature.nodeTypes && feature.nodeTypes.length > 0
              ? Int32Array.from(feature.nodeTypes)
              : null,
        });
        return;
      }
      case "volume": {
        const [nx, ny, nz] = feature.dims;
        if (nx < 1 || ny < 1 || nz < 1 || feature.data.length < nx * ny * nz)
          throw new Error("volume grid is malformed");
        extras.push({
          kind: "volume",
          id: `vol_${feature.id}`,
          featureId: feature.id,
          dims: [nx, ny, nz],
          spacing: feature.spacing,
          origin: feature.origin,
          data: new Float32Array(feature.data),
          render: feature.render ?? "slices",
          iso: feature.iso ?? 0.5,
          colormap: feature.colormap ?? "gray",
        });
        return;
      }
      case "cylinder": {
        const tool = runOp(primitiveOp(feature));
        results.set(feature.id, { tool, operation: feature.operation, bodiesAfter: [] });
        combine(tool, feature.operation);
        return;
      }
      case "sphere": {
        const tool = runOp(primitiveOp(feature));
        results.set(feature.id, { tool, operation: feature.operation, bodiesAfter: [] });
        combine(tool, feature.operation);
        return;
      }
      case "cone": {
        const tool = runOp(primitiveOp(feature));
        results.set(feature.id, { tool, operation: feature.operation, bodiesAfter: [] });
        combine(tool, feature.operation);
        return;
      }
      case "fillet": {
        const matches = edgesFor("fillet edges", feature.edges);
        const variable =
          feature.radius2 != null && Math.abs(feature.radius2 - feature.radius) > 1e-9;
        for (const [shape, edges] of matches) {
          const filleted = runOp(
            { op: "fillet", body: "s", edges: entities(edges), radius: feature.radius, ...(variable ? { radius2: feature.radius2! } : {}) },
            { s: shape },
          );
          replaceBody(shape, filleted);
        }
        return;
      }
      case "chamfer": {
        const matches = edgesFor("chamfer edges", feature.edges);
        const two = feature.distance2 != null && feature.distance2 !== feature.distance;
        for (const [shape, edges] of matches) {
          const chamfered = runOp(
            { op: "chamfer", body: "s", edges: entities(edges), distance: feature.distance, ...(two ? { distance2: feature.distance2 } : {}) },
            { s: shape },
          );
          replaceBody(shape, chamfered);
        }
        return;
      }
      case "shell": {
        const matches = facesFor("shell faces", feature.faces);
        const t = feature.outward ? -feature.thickness : feature.thickness;
        for (const [shape, faces] of matches) {
          const shelled = runOp({ op: "shell", body: "s", thickness: t, openings: entities(faces) }, { s: shape });
          replaceBody(shape, shelled);
        }
        return;
      }
      case "draft": {
        const matches = facesFor("draft faces", feature.faces);
        const pull = V.normalize(feature.pullDirection);
        for (const [shape, faces] of matches) {
          const bb = occ.getBounds(shape);
          const origin: Vec3 = [
            (bb.min[0] + bb.max[0]) / 2,
            (bb.min[1] + bb.max[1]) / 2,
            (bb.min[2] + bb.max[2]) / 2,
          ];
          replaceBody(shape, runOp({ op: "draft", body: "s", faces: entities(faces), pull, neutral: origin, angle: feature.angle }, { s: shape }));
        }
        return;
      }
      case "sheetMetal":
        // The rules make no geometry: each sheet-metal feature reads them (`sheetRules`), and refuses two.
        sheetRules(doc);
        return;
      case "sheetCorner":
        // One corner's relief makes no geometry: the later flange of the two cuts it.
        for (const id of feature.flanges) if (doc.features[id]?.type !== "sheetFlange") throw new Error(`corner relief: ${id} is no edge flange of the part`);
        return;
      case "sheetConvert": {
        const recipe = convertRecipe(feature);
        let made = recipe.plate;
        for (const fl of recipe.flanges) made = runOp({ op: "flange", body: "s", edge: { by: "near", point: fl.at }, ...fl.spec }, { s: made });
        replaceBody(recipe.shape, made);
        return;
      }
      case "sheetRefold": {
        const info = flatPatterns[feature.unfold];
        if (!info) throw new Error(`refold: ${feature.unfold} is no unfold of the part, or it did not build`);
        const target = bodies.find((b) => b.featureIds.includes(feature.unfold)) ?? bodies[0];
        if (!target) throw new Error("refold: no body to bend");
        replaceBody(target.shape, runOp({ op: "refold", body: "s", bends: info.bends }, { s: target.shape }));
        return;
      }
      case "sheetBase": {
        const rules = sheetRules(doc);
        const t = feature.thickness ?? rules?.thickness;
        if (!t) throw new Error("base flange: no thickness: state the sheet-metal rules, or the flange's own thickness");
        const pf = profileOf(feature.profile);
        if (!pf || pf.regions.length === 0) throw new Error("base flange: no closed profile in its sketch");
        const tool = runOp({ op: "extrude", profile: pf, direction: feature.reverse ? V.negate(pf.frame.n) : pf.frame.n, distance: t });
        results.set(feature.id, { tool, operation: "new", bodiesAfter: [] });
        combine(tool, "new");
        return;
      }
      case "sheetFlange":
      case "sheetHem": {
        const rules = sheetRules(doc);
        const matches = edgesFor(feature.type === "sheetHem" ? "hem edge" : "flange edge", [feature.edge]);
        for (const [shape, edges] of matches) {
          if (edges.length === 0) continue;
          replaceBody(shape, runOp({ op: "flange", body: "s", edge: entities([edges[0]]), ...flangeOn(feature, shape, edges[0], rules) }, { s: shape }));
        }
        return;
      }
      case "sheetFold": {
        const rules = sheetRules(doc);
        const line = foldLine(feature);
        const shape = bodyUnder(line, `fold ${feature.name}`);
        replaceBody(shape, runOp({ op: "fold", body: "s", ...foldOf(feature, line, rules), kFactor: rules?.kFactor ?? K_FACTOR }, { s: shape }));
        return;
      }
      case "sheetForm": {
        const rules = sheetRules(doc);
        const t = feature.thickness ?? rules?.thickness;
        if (!t) throw new Error(`${feature.name}: no thickness: state the sheet-metal rules, or the form's own thickness`);
        const line = foldLine(feature);
        const shape = bodyUnder(line, `${feature.kind === "louvre" ? "louvre" : "bead"} ${feature.name}`);
        replaceBody(shape, formOn(feature, shape, line, sketchFrame(sketches.get(feature.sketch)!), t));
        return;
      }
      case "unfold": {
        // The flat pattern: the flat sheet, then each convert, flange, hem and fold developed in the order they were built
        // (only the bends named, when it names some; the others stay bent).
        const rules = sheetRules(doc);
        const steps = evalOrder
          .map((id) => doc.features[id])
          .filter((f): f is Extract<Feature, { type: "sheetFlange" | "sheetHem" | "sheetFold" | "sheetConvert" }> =>
            !!f && !f.suppressed && (f.type === "sheetFlange" || f.type === "sheetHem" || f.type === "sheetFold" || f.type === "sheetConvert"));
        if (steps.length === 0) throw new Error("unfold: no flanges, hems, folds or converted walls to unfold");
        // A bead or a louvre is pressed in the flat, before the bends: the flat pattern carries it from the sheet it
        // starts from. One formed after a bend is in no flat sheet.
        const firstBend = evalOrder.indexOf(steps[0]!.id);
        const late = evalOrder.map((id) => doc.features[id]).find((f, i) => i > firstBend && f?.type === "sheetForm" && !f.suppressed && i < evalOrder.indexOf(feature.id));
        if (late) throw new Error(`unfold: ${late.name} is formed after the bend ${steps[0]!.name}; form it before the part's first bend, as a press forms it in the flat`);
        const chosen = feature.bends?.length ? new Set(feature.bends) : null;
        for (const id of feature.bends ?? []) if (!steps.some((st) => st.id === id)) throw new Error(`unfold: ${id} is no bend of the part`);
        const flat = (id: Id) => (chosen ? { flat: chosen.has(id) } : {});
        // Each step's edge is resolved on the folded bodies it was built on (the snapshot before it), as the step
        // itself resolved it. Resolving it on the flat sheet refused a flange on a flange, and could match a chained
        // edge to a base-sheet edge a few millimetres away.
        const on: Record<string, ShapeHandle> = {};
        let base: ShapeHandle | null = null;
        const folded: Extract<Op, { op: "unfold" }>["flanges"] = [];
        steps.forEach((st, i) => {
          const before = snapshots.get(st.id)?.before;
          if (!before) throw new Error(`unfold: ${st.name} did not build (${errors[st.id] ?? "no body before it"})`);
          if (st.type === "sheetConvert") {
            // A convert is its plate and its flanges: the plate is the flat sheet, so it comes first.
            if (i !== 0) throw new Error(`unfold: ${st.name} converts a part, so it must be the part's first sheet-metal feature`);
            const recipe = convertRecipe(st, before);
            base = recipe.plate;
            let made = recipe.plate;
            recipe.flanges.forEach((fl, j) => {
              on[`c${j}`] = made;
              folded.push({ name: `${st.name} wall ${j + 1}`, on: `c${j}`, edge: { by: "near", point: fl.at }, ...fl.spec, ...flat(st.id) });
              made = runOp({ op: "flange", body: "s", edge: { by: "near", point: fl.at }, ...fl.spec }, { s: made });
            });
            return;
          }
          if (st.type === "sheetFold") {
            const line = foldLine(st);
            on[`f${i}`] = bodyUnder(line, `unfold: the line of ${st.name}`, before);
            base ??= on[`f${i}`]!;
            folded.push({ name: st.name, on: `f${i}`, ...foldOf(st, line, rules), ...flat(st.id) });
            return;
          }
          const [found] = [...resolveTargets("edge", `unfold: the edge of ${st.name}`, [st.edge], before)];
          on[`f${i}`] = found[0];
          base ??= found[0];
          const corners = st.type === "sheetFlange" && bendLines[st.id] ? cornersOf(st, bendLines[st.id]!, rules) : [];
          folded.push({ name: st.name, on: `f${i}`, edge: entities([found[1][0]]), ...flangeOf(st, rules, corners), ...flat(st.id) });
        });
        const developedShape = runOp({ op: "unfold", body: "base", flanges: folded, kFactor: feature.kFactor ?? rules?.kFactor ?? K_FACTOR }, { ...on, base: base! });
        const developed = developedOf(developedShape);
        if (developed) flatPatterns[feature.id] = { bends: developed.bends, normal: developed.normal };
        bodies = [newBody(developedShape)];
        return;
      }
      case "frameMember": {
        frames[feature.id] = buildFrame(feature);
        return;
      }
      case "endCap": {
        const ends: [ShapeHandle, ShapeHandle][] = [];
        if (feature.face) {
          for (const [shape, faces] of facesFor("end cap: the member's end face", [feature.face])) for (const face of faces) ends.push([shape, face]);
        } else if (feature.member) {
          const rows = frames[feature.member];
          if (!rows) throw new Error(`end cap: ${feature.member} is no frame member of the part, or it did not build`);
          const sketchOf = sketchSegEndpoints((doc.features[feature.member] as Extract<Feature, { type: "frameMember" }>).sketch);
          const lineOf = (segment: string) => {
            const l = sketchOf(segment);
            if (!l) throw new Error(`end cap: the frame's line ${segment} is gone`);
            return l;
          };
          // Without a line named, every free end of the frame: an end no other member's line reaches.
          const free = (p: Vec3, self: string) =>
            !rows.some((o) => {
              if (o.segment === self) return false;
              const [a, b] = lineOf(o.segment);
              const d = V.normalize(V.sub(b, a)), u = Math.max(0, Math.min(V.dist(a, b), V.dot(V.sub(p, a), d)));
              return V.dist(V.add(a, V.scale(d, u)), p) < 1e-4;
            });
          const which = feature.end ?? "end";
          const picks: { row: (typeof rows)[number]; sign: 1 | -1 }[] = [];
          if (feature.segment) {
            const row = rows.find((r) => r.segment === feature.segment);
            if (!row) throw new Error(`end cap: the frame ${feature.member} has no member on line ${feature.segment}`);
            for (const sign of which === "both" ? ([-1, 1] as const) : which === "start" ? ([-1] as const) : ([1] as const)) picks.push({ row, sign });
          } else {
            for (const row of rows) {
              const [a, b] = lineOf(row.segment);
              if (free(a, row.segment)) picks.push({ row, sign: -1 });
              if (free(b, row.segment)) picks.push({ row, sign: 1 });
            }
            if (!picks.length) throw new Error(`end cap: the frame ${feature.member} has no free end: every end meets another member`);
          }
          for (const { row, sign } of picks) {
            const body = bodies.find((b) => b.id === row.body);
            if (!body) throw new Error(`end cap: the member on line ${row.segment} is no body any more`);
            const line = lineOf(row.segment);
            const d = V.normalize(V.sub(line[1], line[0]));
            // The member's end faces: its flat faces facing along its line, the farthest that way.
            const face = occ.getFaces(body.shape)
              .filter((f) => occ.getFaceGeometryData(f).type === "plane" && V.dot(V.normalize(occ.faceNormal(f)), d) * sign > 0.5)
              .sort((x, y) => sign * (V.dot(occ.faceCenter(y), d) - V.dot(occ.faceCenter(x), d)))[0];
            if (face === undefined) throw new Error(`end cap: the member has no flat face at its ${sign > 0 ? "end" : "start"}`);
            ends.push([body.shape, face]);
          }
        } else throw new Error("end cap: pick a member's end face, or name the frame member");
        for (const [shape, face] of ends) {
          const cap = endCapSolid(shape, face, feature.thickness, !!feature.inside);
          results.set(feature.id, { tool: cap, operation: "new", bodiesAfter: [] });
          combine(cap, "new");
        }
        return;
      }
      case "wrapText": {
        const matches = facesFor("wrap: face", [feature.face]);
        const regions = detectRegions(feature.sketch);
        for (const [shape, faces] of matches) {
          if (faces.length === 0) continue;
          const data = occ.getFaceGeometryData(faces[0]);
          if (data.type !== "cylinder") throw new Error("wrap requires a cylindrical face");
          const center = occ.faceCenter(faces[0]);
          const tool = wrapRegionsToCylinder(
            occ,
            regions,
            { axisPoint: data.axisPoint, axisDir: data.axisDirection, radius: data.radius },
            center,
            feature.depth,
            feature.mode,
          );
          if (!tool) continue;
          replaceBody(
            shape,
            feature.mode === "engrave" ? occ.cut(shape, tool) : occ.fuse(shape, tool),
          );
        }
        return;
      }
      case "fullRound": {
        const matches = facesFor("full-round: face", [feature.face]);
        for (const [shape, faces] of matches) {
          if (faces.length === 0) continue;
          replaceBody(shape, occ.fullRoundFillet(shape, faces[0]));
        }
        return;
      }
      case "deleteFace": {
        const matches = facesFor("delete-face: faces", feature.faces);
        for (const [shape, faces] of matches) {
          if (faces.length === 0) continue;
          replaceBody(shape, runOp({ op: "removeFaces", body: "s", faces: entities(faces) }, { s: shape }));
        }
        return;
      }
      case "dome": {
        const matches = facesFor("dome face", [feature.face]);
        for (const [shape, faces] of matches) {
          if (faces.length === 0) continue;
          const d = occ.dome(faces[0], feature.height, feature.rings ?? 6);
          replaceBody(shape, occ.fuse(shape, d));
        }
        return;
      }
      // ── BAND ④: A CONDUCTOR IS AN ORDINARY BODY FROM AN ORDINARY EXTRUDE ──────────────────────
      //
      // The 0D→1D→2D rungs are the geometry registry's (`@commandagi/2d-core/geometry`), consumed
      // through `conductorPlan` and never re-implemented here. What is left for the kernel is
      // one face and one extrude — which is the whole claim the decomposition makes: there is no
      // copper geometry type and no special copper op.
      //
      // A POUR TAKES THIS SAME ARM. `pourConductorPlan` returns the same `ConductorPlan` and
      // `buildTraceSolid` builds it with no knowledge of which produced it — which is exactly the
      // claim "a zone is a region swept on a plane, not a special entity", stated as code that would
      // not compile if it were false.
      case "pcbTrace":
      case "copperPour": {
        const plan = conductorPlan(doc, feature);
        if ("kind" in plan) throw new Error(`${plan.code}: ${plan.detail}`);
        const info = sketches.get(feature.path.sketch);
        if (!info)
          throw new Error(`${feature.type}: sketch ${feature.path.sketch} did not evaluate`);
        // The patches and the thickening live in `model/conductor-build.ts`, which `tsc` and the
        // suite both reach — this file does not (`@ts-nocheck`, line 1), and a mutation of the
        // extrude distance written HERE survived the whole acceptance suite.
        //
        // NO FRAME IS PASSED. The plan carries the SURFACES its copper lies on — one for a datum
        // plane, several for a moulded corner — so this arm is identical for a flat trace and a
        // conformal one, which is W6's clause stated as code rather than argued in a comment. The
        // sketch entry is still required: it is the evidence that the sketch SOLVED.
        const solid = buildTraceSolid(occ, plan);
        results.set(feature.id, { tool: solid, operation: feature.operation, bodiesAfter: [] });
        combine(solid, feature.operation);
        return;
      }
      // ── BAND ②: A VIA IS A BODY JOINING TWO PLANES, AND A PLATED HOLE ALSO DRILLS THE BOARD ────
      case "generateVia":
      case "platedHole": {
        const plan = viaPlan(doc, feature);
        if ("kind" in plan) throw new Error(`${plan.code}: ${plan.detail}`);
        const info = sketches.get(feature.at.sketch);
        if (!info) throw new Error(`${feature.type}: sketch ${feature.at.sketch} did not evaluate`);
        const built = buildBarrelSolids(occ, sketchFrame(info), plan);
        // ONE drill, plating and board alike: a plated hole is a hole in the board that happens to be
        // lined with copper, so the barrel's bore and the board's hole are the same cylinder.
        if (feature.type === "platedHole") {
          for (const { drill } of built) {
            for (const b of [...bodies]) replaceBody(b.shape, occ.cut(b.shape, drill));
          }
        }
        const tool = fuseConductorSolids(
          occ,
          built.map((b) => b.barrel),
        );
        results.set(feature.id, { tool, operation: feature.operation, bodiesAfter: [] });
        combine(tool, feature.operation);
        return;
      }
      case "hole": {
        // THE FACE IT IS DRILLED IN: what `face` chooses. A pick or a selector may choose several faces (a top split
        // in two by a pocket, a floor of coplanar strips): then each place says which, as the one it lies on.
        const chosen = [...facesFor("hole face", [feature.face])].flatMap(([body, faces]) => faces.map((face) => ({ body, face })));
        for (const c of chosen) if (String(occ.getFaceType(c.face)) !== "plane") throw new Error(`hole: the face it is placed on is flat, and ${chosen.length > 1 ? "one it chose" : "this one"} is not (${faceWords(c.body, c.face)})`);
        if (feature.positions && feature.sketch) throw new Error("hole: positions and sketch both say where the holes are; name one");
        let places: Vec3[] | null = null;
        if (feature.positions) places = feature.positions;
        else if (feature.sketch) {
          const info = sketches.get(feature.sketch);
          if (!info) throw new Error(`hole: its sketch ${feature.sketch} did not evaluate`);
          const used = new Set<string>();
          for (const seg of Object.values(info.sketch.segments))
            for (const k of ["a", "b", "center", "start", "end", "focus"]) if (typeof seg[k] === "string") used.add(seg[k]);
          const ids = info.sketch.pointOrder.filter((id) => !used.has(id));
          if (ids.length === 0) throw new Error(`hole: the sketch ${feature.sketch} has no point that stands alone (a point no segment uses is a hole's place)`);
          places = ids.map((id) => pointFromPlane(sketchFrame(info), [info.sketch.points[id].x, info.sketch.points[id].y]));
        }
        if (chosen.length > 1 && !places)
          throw new Error(`hole face: this takes one face, or a place for each hole (positions or sketch) on the faces it chooses, and ${chosen.length} are chosen (${facesInWords(chosen)}); add a test (at, farthest, inBox, area), or name the places`);
        const planes = chosen.map((c) => ({ ...c, c: occ.faceCenter(c.face), n: V.normalize(occ.faceNormal(c.face)) }));
        // WHERE THE HOLES ARE: each place moved onto its face along the face's normal; with no place, the face's centre.
        // The centre is the face's centroid, which moves when the face is cut, so a hole that must stay where it is
        // names its place.
        const onPlane = (p: Vec3, f: (typeof planes)[number]): Vec3 => V.sub(p, V.scale(f.n, V.dot(V.sub(p, f.c), f.n)));
        const faceOf = (p: Vec3) => {
          if (planes.length === 1) return planes[0];
          // The face the place lies on: the one its point, moved onto the face's plane, is on (within a micrometre);
          // of several (stacked faces), the one whose plane is nearest the point.
          const on = planes.filter((f) => occ.distanceToBoundary(f.face, onPlane(p, f)) <= 1e-3);
          if (on.length === 0)
            throw new Error(`hole: the place (${p.map((v) => +v.toFixed(3)).join(", ")}) lies on none of the ${planes.length} faces it chose (${facesInWords(planes)})`);
          return on.reduce((a, b) => (Math.abs(V.dot(V.sub(p, b.c), b.n)) < Math.abs(V.dot(V.sub(p, a.c), a.n)) ? b : a));
        };
        const eps = 0.1;
        const cuts = new Map<ShapeHandle, { at: Vec3; n: Vec3 }[]>();
        for (const p of places ?? [planes[0].c]) {
          const f = faceOf(p);
          if (!cuts.has(f.body)) cuts.set(f.body, []);
          cuts.get(f.body).push({ at: onPlane(p, f), n: f.n });
        }
        const compound = (tools: ShapeHandle[]) =>
          tools.length === 1 ? tools[0] : runOp({ op: "compound", bodies: tools.map((_, i) => `t${i}`) }, Object.fromEntries(tools.map((t, i) => [`t${i}`, t])));
        const allTools: ShapeHandle[] = [];
        for (const [shape, here] of cuts) {
          const bb = occ.getBounds(shape);
          // Through: longer than the body is in any direction, from just above the face.
          const depth = feature.through ? V.dist(bb.min, bb.max) + 2 * eps : feature.depth + eps;
          const tools = here.map(({ at, n }) => {
            const inward = V.negate(n);
            const base = V.add(at, V.scale(n, eps));
            let tool = runOp({ op: "cylinder", at: base, axis: inward, radius: feature.diameter / 2, height: depth });
            if (feature.style === "counterbore" && feature.headDiameter && feature.headDepth) {
              const head = runOp({ op: "cylinder", at: base, axis: inward, radius: feature.headDiameter / 2, height: feature.headDepth + eps });
              tool = runOp({ op: "fuse", bodies: ["a", "b"] }, { a: tool, b: head });
            } else if (feature.style === "countersink" && feature.headDiameter && feature.headDepth) {
              const head = runOp({
                op: "cone", at: base, axis: inward, radius1: feature.headDiameter / 2, radius2: feature.diameter / 2, height: feature.headDepth,
              });
              tool = runOp({ op: "fuse", bodies: ["a", "b"] }, { a: tool, b: head });
            }
            return tool;
          });
          const volume = occ.getVolume(shape);
          const drilled = runOp({ op: "cut", body: "s", tools: ["t"] }, { s: shape, t: compound(tools) });
          // A hole placed off the body cuts nothing, and nothing else would say so.
          if (!(occ.getVolume(drilled) < volume - 1e-9))
            throw new Error(`hole: it removes nothing from the body; ${here.length === 1 ? "its place is" : "its places are"} not on the face (${here.slice(0, 3).map(({ at }) => `(${at.map((v) => +v.toFixed(3)).join(", ")})`).join(", ")})`);
          // What the drawing calls out: the places drilled in this body, one record per face direction.
          const owner = bodies.find((x) => x.shape === shape);
          for (const n of here.map((h) => h.n).filter((n, i, all) => all.findIndex((m) => V.dot(m, n) > 1 - 1e-9) === i))
            holeCuts.push({
              owner, feature: feature.id, centres: here.filter((h) => V.dot(h.n, n) > 1 - 1e-9).map((h) => h.at), axis: V.negate(n),
              diameter: feature.diameter, through: !!feature.through, ...(feature.through ? {} : { depth: feature.depth }), style: feature.style ?? "simple",
              ...(feature.style !== "simple" && feature.headDiameter && feature.headDepth ? { headDiameter: feature.headDiameter, headDepth: feature.headDepth } : {}),
              ...(feature.size ? { size: feature.size } : {}), ...(feature.tolerance ? { tolerance: feature.tolerance } : {}),
              ...(feature.style === "tapped" ? { thread: holeThread(feature, depth - eps) } : {}),
            });
          replaceBody(shape, drilled);
          allTools.push(...tools);
          if (feature.style === "tapped") tapHoles(feature, here, depth - eps, owner);
        }
        // The tool is kept so a pattern of the hole repeats the cut.
        results.set(feature.id, { tool: compound(allTools), operation: "cut", bodiesAfter: [] });
        return;
      }
      case "thread": {
        const matches = facesFor("thread face", [feature.face]);
        for (const [shape, faces] of matches) {
          const data = occ.getFaceGeometryData(faces[0]);
          if (data.type !== "cylinder") throw new Error("thread requires a cylindrical face");
          // The thread starts at the face's end nearer the surface's own origin and runs along the face. The
          // surface's axis may point away from the face (an extruded circle's points down): a helix along it left
          // the part, and the cut removed half a turn.
          const surfaceDir = V.normalize(data.axisDirection);
          const along = occ.getVertices(faces[0]).map((v) => V.dot(V.sub(occ.vertexPosition(v), data.axisPoint), surfaceDir));
          const lo = along.length ? Math.min(...along) : 0;
          const hi = along.length ? Math.max(...along) : 0;
          const fromLo = Math.abs(lo) <= Math.abs(hi);
          const axisPt = V.add(data.axisPoint, V.scale(surfaceDir, fromLo ? lo : hi));
          const axisDir = fromLo ? surfaceDir : V.negate(surfaceDir);
          const radius = data.radius;
          threadCuts.push({ owner: bodies.find((x) => x.shape === shape), feature: feature.id, axisPoint: axisPt, axisDir, radius, depth: feature.depth, pitch: feature.pitch, length: Math.max(feature.pitch, feature.length), internal: !!feature.internal });
          // The groove is the ISO 68-1 profile's space between two teeth (`thread-profile.ts`), in the plane through
          // the axis at angle 0, screwed along the thread and cut (the Geometry op `screwCut`).
          const ref: Vec3 = Math.abs(axisDir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
          const out = V.normalize(V.cross(ref, axisDir)); // angle 0, where the helix starts
          const groove = threadGroove(feature.pitch, feature.depth, !!feature.internal).outline;
          const frame = { origin: V.add(axisPt, V.scale(out, radius)), u: axisDir, v: out, n: V.cross(axisDir, out) };
          replaceBody(shape, runOp({
            op: "screwCut",
            body: "s",
            profile: { frame, regions: [{ outer: groove.map((a, i) => ({ type: "line" as const, a, b: groove[(i + 1) % groove.length]! })), holes: [] }] },
            axisOrigin: axisPt,
            axisDir,
            pitch: feature.pitch,
            height: Math.max(feature.pitch, feature.length),
            rightHanded: feature.rightHanded !== false,
          }, { s: shape }));
        }
        return;
      }
      case "rib": {
        const info = sketches.get(feature.sketch);
        if (!info) throw new Error("rib sketch not found");
        const chain = orderedChainPoints(info.sketch);
        if (chain.length < 2) throw new Error("rib needs an open sketch chain");
        const t = feature.thickness / 2;
        // Offset the polyline to both sides to form a closed ribbon, then extrude.
        const left: [number, number][] = [];
        const right: [number, number][] = [];
        for (let i = 0; i < chain.length; i++) {
          const p = chain[i];
          const a = chain[Math.max(0, i - 1)];
          const b = chain[Math.min(chain.length - 1, i + 1)];
          const dir = V.normalize([b[0] - a[0], b[1] - a[1], 0]);
          const n: [number, number] = [-dir[1], dir[0]];
          left.push([p[0] + n[0] * t, p[1] + n[1] * t]);
          right.push([p[0] - n[0] * t, p[1] - n[1] * t]);
        }
        const loop = [...left, ...right.reverse()];
        const edges: ShapeHandle[] = [];
        for (let i = 0; i < loop.length; i++) {
          const p = pointFromPlane(sketchFrame(info), loop[i]);
          const q = pointFromPlane(sketchFrame(info), loop[(i + 1) % loop.length]);
          edges.push(occ.makeLineEdge(p, q));
        }
        const face = occ.makeFace(occ.makeWire(edges));
        const base =
          feature.bothSides === false
            ? face
            : occ.translate(face, V.scale(sketchFrame(info).n, -feature.depth / 2));
        const solid = occ.extrude(base, sketchFrame(info).n, feature.depth);
        results.set(feature.id, { tool: solid, operation: feature.operation, bodiesAfter: [] });
        combine(solid, feature.operation);
        return;
      }
      case "coil": {
        const pf = profileFaces(feature.profile);
        if (!pf || pf.faces.length === 0) throw new Error("no profile to coil");
        const axis = axisOf(feature.axis, pf.frame, sketchSegEndpoints(feature.profile.sketch));
        if (!axis) throw new Error("coil axis not resolved");
        const O = axis.origin;
        const D = V.normalize(axis.dir);
        const P: Vec3 = occ.faceCenter(pf.faces[0]);
        const rel = V.sub(P, O);
        const along = V.dot(rel, D);
        const radialVec = V.sub(rel, V.scale(D, along));
        const radius = V.len(radialVec);
        if (radius < 1e-6) throw new Error("coil profile must be offset from the axis");
        const u = V.normalize(radialVec);
        // A COIL IS A REVOLVE WITH AXIAL ADVANCE, so its profile plane must contain the axis —
        // exactly the condition `revolve` needs, and for exactly the same reason. Sweeping a profile
        // that lies across the path instead of along it does not fail: MakePipe sweeps its
        // PROJECTION. Every spring in the shipped standard-parts catalogue was authored that way,
        // on XY instead of XZ, and measured 88.36 mm³ where the wire is 1113.84 — the wire area times
        // the spring's free length, which is what a section parallel to the sweep direction gives.
        // Nothing else could see it: the documents rebuilt, rendered, and had no closed form.
        const axial = Math.abs(V.dot(pf.frame.n, D));
        if (axial > 1e-6) {
          throw new Error(
            `coil profile plane does not contain the axis (normal·axis = ${axial.toFixed(4)}); ` +
              `a coil is a revolve with pitch, so its section must lie in an axial plane`,
          );
        }
        // The helix has to START at the profile, not at the axis origin — MakePipe sweeps the profile
        // from wherever the spine begins. Translating the wire afterwards is not the same thing:
        // `translate` hands back a TopoDS_Shape and MakePipe wants a TopoDS_Wire.
        const spine = occ.makeHelixWire(
          V.add(O, V.scale(D, along)),
          D,
          u,
          radius,
          feature.pitch,
          Math.max(0.05, feature.turns) * feature.pitch,
          feature.rightHanded !== false,
          0,
        );
        const solids = pf.faces.map((f) => occ.sweep(f, spine));
        const tool = fuseAll(occ, solids);
        results.set(feature.id, { tool, operation: feature.operation, bodiesAfter: [] });
        combine(tool, feature.operation);
        return;
      }
      case "combine": {
        if (bodies.length < 2) return; // nothing to combine
        const shapes = bodies.map((b) => b.shape);
        const inherited = lineage(...bodies.map((b) => b.featureIds));
        const named = Object.fromEntries(shapes.map((sh, i) => [`b${i}`, sh]));
        const names = shapes.map((_, i) => `b${i}`);
        if (feature.operation === "union") {
          bodies = [newBody(runOp({ op: "fuse", bodies: names }, named), inherited)];
        } else if (feature.operation === "subtract") {
          let acc = shapes[0];
          for (let i = 1; i < shapes.length; i++) acc = runOp({ op: "cut", body: "a", tools: ["t"] }, { a: acc, t: shapes[i] });
          bodies = [newBody(acc, inherited)];
        } else {
          const acc = runOp({ op: "intersect", bodies: names }, named, () => null);
          bodies = acc === null ? [] : [newBody(acc, inherited)];
        }
        return;
      }
      case "offsetFaces": {
        const matches = facesFor("offset faces", feature.faces);
        for (const [shape, faces] of matches)
          replaceBody(shape, runOp({ op: "offsetFaces", body: "s", faces: entities(faces), distance: feature.distance }, { s: shape }));
        return;
      }
      case "thicken": {
        if (feature.bodies?.length) {
          for (const id of feature.bodies) {
            const b = bodyNamed("thicken", id);
            const t = feature.symmetric ? [feature.distance / 2, feature.distance / 2] : [feature.distance, 0];
            b.shape = occ.thicken(b.shape, t[0], t[1]);
            touchBody(b);
          }
          return;
        }
        if (bodies.length === 0) throw new Error("no body to thicken");
        for (const b of bodies) {
          b.shape = runOp({ op: "offset", body: "s", distance: feature.distance }, { s: b.shape });
          touchBody(b);
        }
        return;
      }
      case "trimSurface": {
        const b = bodyNamed("trim", feature.body);
        if (!!feature.tool === !!feature.toolBody) throw new Error("trim: name one tool, a plane (tool) or a surface (toolBody)");
        if (feature.toolBody) {
          const tool = bodyNamed("trim", feature.toolBody);
          if (tool === b) throw new Error("trim: a surface does not trim itself");
          b.shape = trimBySurface(occ, b.shape, tool.shape, feature.keepFront !== false);
        } else {
          const frame = resolvePlaneFrame(doc, feature.tool, occ, ctx.bodyShapes, datums);
          if (!frame) throw new Error("trim: its tool plane is not placed");
          b.shape = trimByPlane(occ, b.shape, frame.origin, frame.n, feature.keepFront !== false);
        }
        touchBody(b);
        return;
      }
      case "untrimSurface": {
        const b = bodyNamed("untrim", feature.body);
        if (feature.edges?.length) {
          const picked = [...edgesFor("untrim: edges", feature.edges).entries()].flatMap(([shape, es]) => (shape === b.shape ? es : []));
          if (picked.length === 0) throw new Error("untrim: no edge picked is an edge of the surface");
          b.shape = fillOpenings(occ, b.shape, picked);
        } else b.shape = untrim(occ, b.shape);
        touchBody(b);
        return;
      }
      case "replaceFace": {
        const tool = bodyNamed("replace face", feature.surface);
        const { body: shape, face } = oneFace("replace face", feature.face);
        if (shape === tool.shape) throw new Error("replace face: the surface is the body itself");
        replaceBody(shape, replaceFace(occ, shape, face, tool.shape));
        return;
      }
      case "extendSurface": {
        const matches = edgesFor("extend: edges", feature.edges);
        if (matches.size === 0) throw new Error(options.observed ? "extend: the surface needs the geometry kernel (the 3D service builds it)" : "extend: no edge picked is an edge of a body");
        for (const [shape, edges] of matches) replaceBody(shape, extendEdges(occ, shape, edges, feature.distance));
        return;
      }
      case "stitch": {
        const parts = feature.bodies.map((id) => bodyNamed("stitch", id));
        const sewn = occ.sewShapes(parts.map((p) => p.shape), feature.tolerance ?? 0.01);
        if (sewn === null) throw new Error("stitch: the surfaces share no edge to join them by");
        bodies = bodies.filter((b) => !parts.includes(b));
        bodies.push(newBody(sewn, parts.flatMap((p) => p.featureIds)));
        return;
      }
      case "offsetSurface": {
        const b = bodyNamed("offset surface", feature.body);
        bodies.push(newBody(occ.offsetShape(b.shape, feature.distance), b.featureIds));
        return;
      }
      case "split": {
        const frame = resolvePlaneFrame(doc, feature.plane, occ, ctx.bodyShapes, datums);
        if (!frame) throw new Error("split plane not resolved");
        const S = 100000;
        const c0 = pointFromPlane(frame, [-S, -S]);
        const c1 = pointFromPlane(frame, [S, -S]);
        const c2 = pointFromPlane(frame, [S, S]);
        const c3 = pointFromPlane(frame, [-S, S]);
        const tool = occ.makeFace(
          occ.makeWire([
            occ.makeLineEdge(c0, c1),
            occ.makeLineEdge(c1, c2),
            occ.makeLineEdge(c2, c3),
            occ.makeLineEdge(c3, c0),
          ]),
        );
        const next: Body[] = [];
        for (const b of bodies) {
          const res = occ.split(b.shape, tool);
          const solids = occ.getSolids(res);
          if (solids.length <= 1) {
            touchBody(b);
            next.push(b);
          } else {
            for (const s of solids) next.push(newBody(s, b.featureIds));
          }
        }
        bodies = next;
        return;
      }
      case "scale": {
        const c = feature.center ?? [0, 0, 0];
        for (const b of bodies) {
          b.shape = move.scale(b.shape, c, feature.factor);
          touchBody(b);
        }
        return;
      }
      case "mirror": {
        const seed = feature.seedFeature ? results.get(feature.seedFeature) : undefined;
        const frame = resolvePlaneFrame(doc, feature.plane, occ, ctx.bodyShapes, datums);
        if (!frame) throw new Error("mirror plane not resolved");
        if (seed?.tool != null) {
          const mirrored = runOp({ op: "mirror", body: "s", planeOrigin: frame.origin, planeNormal: frame.n }, { s: seed.tool });
          combine(mirrored, seed.operation === "new" ? "add" : seed.operation);
          patternHoles(feature.seedFeature, null, null, { origin: frame.origin, n: V.normalize(frame.n) });
        } else {
          // Mirror current bodies as new bodies.
          for (const b of [...bodies]) {
            bodies.push(newBody(runOp({ op: "mirror", body: "s", planeOrigin: frame.origin, planeNormal: frame.n }, { s: b.shape }), b.featureIds));
          }
        }
        return;
      }
      case "linearPattern": {
        const seed = results.get(feature.seedFeature);
        const dir = V.normalize(feature.direction);
        for (let i = 1; i < feature.count; i++) {
          const offset = V.scale(dir, feature.spacing * i);
          patternInstance(seed, offset, null);
          patternHoles(feature.seedFeature, offset, null);
        }
        if (feature.direction2 && feature.count2 && feature.spacing2) {
          const dir2 = V.normalize(feature.direction2);
          for (let j = 1; j < feature.count2; j++) {
            for (let i = 0; i < feature.count; i++) {
              const offset = V.add(
                V.scale(dir, feature.spacing * i),
                V.scale(dir2, feature.spacing2 * j),
              );
              patternInstance(seed, offset, null);
              patternHoles(feature.seedFeature, offset, null);
            }
          }
        }
        return;
      }
      case "circularPattern": {
        const seed = results.get(feature.seedFeature);
        const axis = axisOf(feature.axis);
        if (!axis) throw new Error("circular pattern axis not resolved");
        const total = feature.angle ?? Math.PI * 2;
        const isFull = Math.abs(total - Math.PI * 2) < 1e-6;
        const denom = isFull ? feature.count : Math.max(1, feature.count - 1);
        for (let i = 1; i < feature.count; i++) {
          const ang = (total * i) / denom;
          patternInstance(seed, null, { origin: axis.origin, dir: axis.dir, angle: ang });
          patternHoles(feature.seedFeature, null, { origin: axis.origin, dir: axis.dir, angle: ang });
        }
        return;
      }
      case "copyBody": {
        // A `bodyId` that names nothing used to fall through to `bodies[bodies.length - 1]`, so a
        // stale capture copied WHATEVER happened to be last and the document looked fine. A rebuild can
        // drop a body (its feature failed or was removed); that is precisely when this must say so.
        const src = bodies.find((b) => b.id === feature.bodyId);
        if (!src) {
          throw new Error(
            `copyBody: no body ${JSON.stringify(feature.bodyId)} (have ${bodies.map((b) => b.id).join(", ") || "none"})`,
          );
        }
        const axis = feature.rotateAxis
          ? axisOf(feature.rotateAxis)
          : null;
        const count = Math.max(1, Math.round(feature.count ?? 1));
        const step = feature.translate ?? [0, 0, 0];
        for (let i = 1; i <= count; i++) {
          let s = src.shape;
          if (axis && feature.rotateAngle) {
            s = move.rotate(s, axis.origin, axis.dir, feature.rotateAngle * i);
          }
          // Always translate (even by the i-th step) so the copy is an
          // independent shape, never an alias of the source handle.
          s = move.translate(s, V.scale(step, i));
          bodies.push(newBody(s));
        }
        return;
      }
      case "pathPattern": {
        const seed = results.get(feature.seedFeature);
        if ("curve" in feature.path) {
          // Along a curve in space: each copy moved from the curve's start to its place and, aligned, turned by the
          // minimal frame's turn between them (no roll about the curve).
          const id = feature.path.curve;
          const c = doc.features[id];
          if (c?.type !== "curve") throw new Error(`the path pattern's path "${id}" is not a curve feature of this part`);
          if (errors[id] !== undefined) throw new Error(`the path pattern's path "${id}" did not build: ${errors[id]}`);
          const stations = refusalsAsErrors("path pattern", () => curveStations(spaceCurveOf(c), feature.count));
          for (let i = 1; i < stations.length; i++) {
            const offset = V.sub(stations[i]!.point, stations[0]!.point);
            const turn = feature.alignToPath ? frameTurn(stations[0]!, stations[i]!) : null;
            const rot = turn ? { origin: stations[i]!.point, dir: turn.axis, angle: turn.angle } : null;
            patternInstance(seed, offset, rot);
            patternHoles(feature.seedFeature, offset, rot);
          }
          return;
        }
        const info = sketches.get(feature.path.sketch);
        if (!info) throw new Error("path pattern: path sketch not found");
        const samples = samplePath(sketchToLoop(info.sketch), feature.count);
        if (samples.length < 2) return;
        const pts3 = samples.map((s) => pointFromPlane(sketchFrame(info), s.point));
        const base = pts3[0];
        const tan0 = samples[0].tangent;
        const ang0 = Math.atan2(tan0[1], tan0[0]);
        for (let i = 1; i < pts3.length; i++) {
          const offset = V.sub(pts3[i], base);
          let rot: { origin: Vec3; dir: Vec3; angle: number } | null = null;
          if (feature.alignToPath) {
            const ti = samples[i].tangent;
            const angle = Math.atan2(ti[1], ti[0]) - ang0;
            rot = { origin: pts3[i], dir: sketchFrame(info).n, angle };
          }
          patternInstance(seed, offset, rot);
          patternHoles(feature.seedFeature, offset, rot);
        }
        return;
      }
      case "transform": {
        const seed = results.get(feature.seedFeature);
        if (seed?.tool == null) return;
        const axis = feature.rotateAxis && feature.rotateAngle ? axisOf(feature.rotateAxis) : null;
        const moved = (shape: ShapeHandle) => {
          let s = shape;
          if (feature.translate) s = move.translate(s, feature.translate);
          if (axis && feature.rotateAngle) s = move.rotate(s, axis.origin, axis.dir, feature.rotateAngle);
          return s;
        };
        // A seed that made a body of its own: that body moves, and keeps its id. A seed that joined or cut a body
        // cannot be taken back out of it: its tool, moved, joins the first body.
        const own = seedBodies(feature.seedFeature, seed);
        if (own.length) {
          for (const b of own) {
            b.shape = moved(b.shape);
            touchBody(b);
          }
          return;
        }
        combine(moved(seed.tool), "add");
        return;
      }
    }
  }

  /**
   * Where a pattern of a hole feature drilled again: each place the seed drilled, moved as the instance is (translated,
   * then turned, or mirrored). So a drawing calls a copy out from its feature (its tolerance, standard size and side),
   * as one group with the seed.
   */
  function patternHoles(
    seedId: Id | undefined,
    translate: Vec3 | null,
    rotate: { origin: Vec3; dir: Vec3; angle: number } | null,
    mirror?: { origin: Vec3; n: Vec3 },
  ): void {
    if (!seedId || doc.features[seedId]?.type !== "hole") return;
    for (const cut of holeCuts.filter((h) => h.feature === seedId && !h.copy)) {
      let moved = cut;
      if (translate) moved = moveHoleCut(moved, { position: translate, quaternion: [0, 0, 0, 1] });
      if (rotate) {
        const d = V.normalize(rotate.dir), s = Math.sin(rotate.angle / 2);
        moved = moveHoleCut(moved, { position: rotate.origin, pivot: rotate.origin, quaternion: [d[0] * s, d[1] * s, d[2] * s, Math.cos(rotate.angle / 2)] });
      }
      if (mirror) {
        const flip = (v: Vec3, from: Vec3) => V.sub(v, V.scale(mirror.n, 2 * V.dot(V.sub(v, from), mirror.n)));
        moved = { ...moved, centres: moved.centres.map((c) => flip(c, mirror.origin)), axis: flip(moved.axis, [0, 0, 0]) };
      }
      holeCuts.push({ ...moved, copy: true });
    }
  }

  function patternInstance(
    seed: FeatureResult | undefined,
    translate: Vec3 | null,
    rotate: { origin: Vec3; dir: Vec3; angle: number } | null,
  ): void {
    const sources = seed?.tool != null ? [seed.tool] : bodies.map((b) => b.shape);
    const own = activeFeatureId ? (doc.features[activeFeatureId] as { operation?: BooleanMode } | undefined)?.operation : undefined;
    const op: BooleanMode =
      seed?.tool != null ? (own ?? (seed.operation === "new" ? "add" : seed.operation)) : "new";
    // A copy of a seed that made a body of its own joins that body (a patterned tooth joins its tooth, not the rail
    // made before it).
    const seedId = activeFeatureId ? (doc.features[activeFeatureId] as { seedFeature?: Id } | undefined)?.seedFeature : undefined;
    const target = seed?.tool != null && seed.operation === "new" ? seedBodies(seedId, seed)[0] : undefined;
    for (const src of sources) {
      let s = src;
      if (translate) s = move.translate(s, translate);
      if (rotate) s = move.rotate(s, rotate.origin, rotate.dir, rotate.angle);
      if (seed?.tool != null) patternTools.push({ tool: s, op, ...(target ? { target } : {}) });
      else combine(s, op);
    }
  }

  /**
   * The bodies a feature made of its own (`operation: "new"`): those named by its id (`<id>`, `<id>:2` …) that are
   * still bodies of this rebuild. None when it joined or cut a body, or when a later feature took its body in.
   */
  function seedBodies(seedId: Id | undefined, seed: FeatureResult | undefined): Body[] {
    if (!seedId || seed?.operation !== "new") return [];
    return bodies.filter((b) => b.id === seedId || b.id.startsWith(`${seedId}:`));
  }

  /**
   * The instances a pattern queued, combined in one boolean: the same solid as one boolean per instance. A boolean
   * per instance intersects each tool with a body that has grown by every instance before it (a plate with an
   * 11 x 11 pattern of holes: 10.5 s of cuts that way, one cut of 120 tools otherwise).
   */
  function combinePattern(): void {
    const queued = patternTools;
    patternTools = [];
    const op = queued[0]?.op;
    const tools = queued.map((q) => q.tool);
    const target = queued[0]?.target;
    if (op === "add" && target && bodies.includes(target) && tools.length) {
      const all = [target.shape, ...tools];
      target.shape = runOp({ op: "fuse", bodies: all.map((_, i) => `b${i}`) }, Object.fromEntries(all.map((t, i) => [`b${i}`, t])));
      touchBody(target);
      return;
    }
    if (tools.length < 2 || bodies.length === 0 || (op !== "add" && op !== "cut")) {
      for (const tool of tools) combine(tool, op!);
      return;
    }
    if (op === "add") {
      const primary = bodies[0];
      const all = [primary.shape, ...tools];
      primary.shape = runOp({ op: "fuse", bodies: all.map((_, i) => `b${i}`) }, Object.fromEntries(all.map((t, i) => [`b${i}`, t])));
      touchBody(primary);
      return;
    }
    const next: Body[] = [];
    for (const b of bodies) {
      const cut = runOp(
        { op: "cut", body: "s", tools: tools.map((_, i) => `t${i}`) },
        { s: b.shape, ...Object.fromEntries(tools.map((t, i) => [`t${i}`, t])) },
        () => null,
      );
      if (cut === null) continue; // body fully removed
      b.shape = cut;
      touchBody(b);
      next.push(b);
    }
    bodies = next;
  }

  function replaceBody(oldShape: ShapeHandle, newShape: ShapeHandle): void {
    const b = bodies.find((x) => x.shape === oldShape);
    if (b) {
      b.shape = newShape;
      touchBody(b);
    }
  }
}

/** What the feature cache keeps of a step (`RebuildOptions.cache`): what it changed, or, after a barrier, the whole state. */
export type StepEntry = StepDelta | StepState;

/**
 * What a step whose reads are stated changed (`keepDelta`): its output bodies in place of the bodies it read (each one it
 * passed through unchanged by id, each one it wrote as a kept twin), what it added under its features' ids, and what it
 * appended. Applied on the bodies that stand when its key is found again (`applyDelta`).
 */
export interface StepDelta {
  kind: "delta";
  /** `same`: the step changed the body it read in place (`b.shape =`), so what names that body names it after. */
  out: ({ pass: string } | { body: Body; keptAs: number; same: boolean })[];
  /** Each feature's result: its tool and its operation. Its `bodiesAfter` are the bodies the step leaves. */
  results: [Id, { tool: ShapeHandle | null; operation: BooleanMode }][];
  /** The entries it set, by state (`datums`, `errors`, `sketches` …): each under one of its features' ids. */
  records: Record<string, [unknown, unknown][]>;
  sets: Record<string, unknown[]>;
  meshBodies: MeshBodyData[];
  extras: ExtraPrimitive[];
  threadCuts: { cut: unknown; owner: string }[];
  holeCuts: { cut: unknown; owner: string }[];
  /** Its features that ran without an error: each has a snapshot of the bodies before and after the step. */
  snapshotted: Id[];
}

/** What a rebuild's evaluation left after a barrier step (`captureState`). */
export interface StepState {
  kind: "state";
  bodies: Body[];
  /** Each body's `RebuildResult.keptAs`, in the order of `bodies`. */
  keptAs: number[];
  madeBy: [Id, number][];
  meshBodies: MeshBodyData[];
  meshSources: [Id, unknown][];
  consumedMeshes: Id[];
  extras: ExtraPrimitive[];
  sketches: [Id, SolvedSketchInfo][];
  datums: Record<string, DatumPlane>;
  flatPatterns: Record<Id, FlatPatternInfo>;
  frames: Record<Id, FrameMemberCut[]>;
  bendLines: Record<Id, BendLine>;
  datumAxes?: Record<string, { origin: Vec3; dir: Vec3 }>;
  datumPoints?: Record<string, Vec3>;
  errors: Record<Id, string>;
  pending: Id[];
  results: [Id, FeatureResult][];
  snapshots: [Id, FeatureSnapshot][];
  threadCuts: { cut: any; owner: number }[];
  holeCuts: { cut: any; owner: number }[];
  ranInRun: Id[];
}

/**
 * A placement whose file the caller has not loaded yet: a wait, not a failure (`RebuildResult.pending`). The page loads
 * a placed file after it first asks for a build (a mesh it decodes itself), and asks again when it arrives.
 */
export class LinkedPartPending extends Error {
  constructor(message = "linked part geometry not loaded yet") {
    super(message);
    this.name = "LinkedPartPending";
  }
}

/** The evaluation order in steps: a run of primitive cuts (`primitiveCutRuns`) is one step, any other feature one. */
function stepsOf(doc: ThreeDDocument, order: readonly Id[], runs: ReadonlyMap<Id, Id[]>): Id[][] {
  const steps: Id[][] = [];
  const inRun = new Set<Id>();
  for (const id of order) {
    const f = doc.features[id];
    if (!f || f.suppressed || inRun.has(id)) continue;
    const run = runs.get(id);
    if (run) for (const r of run) inRun.add(r);
    steps.push(run ?? [id]);
  }
  return steps;
}

/**
 * A feature as its step reads it. A sketch's `solveStatus` and `dof` are what its solve wrote into it, in place
 * (`solvedInto`; the page's rebuild over an observation solves the store's own sketches): a key that hashed them missed
 * the cache on the first build after each observe, and a preview built the whole part again.
 */
function asRead(f: Feature | undefined): Feature | undefined {
  if (f?.type !== "sketch" || !f.sketch || !("solveStatus" in f.sketch || "dof" in f.sketch)) return f;
  const { solveStatus: _status, dof: _dof, ...read } = f.sketch;
  return { ...f, sketch: read } as Feature;
}

/**
 * The key of each step (`./feature-cache.ts`): the hash of what the step reads. `header`: the hash of what else of the
 * document an evaluation reads, every field but the features (each in its step), the parameters (already written into
 * the features), the presentation (the rebuild never reads it) and the bodies' rows (their looks and moves are applied
 * after the steps). `of`: a step's features as it reads them, their bodies' rows, the files they place, the key of each
 * step they name (a name the order did not run: its fields), and the bodies it reads, each with its version. An unfold
 * reads every flange, hem and fold of the part, and a sheet-metal feature the part's rules, so their steps name them.
 */
function stepHeader(doc: ThreeDDocument, engine: string): string {
  const { features: _f, parameters: _p, presentation: _q, bodyMeta: _b, ...rest } = doc as ThreeDDocument & { presentation?: unknown };
  return sha256Hex(`steps 1\n${engine}\n${keyText(rest)}`);
}

function stepKeyer(doc: ThreeDDocument, engine: string, placedOf: (f: Feature) => string) {
  const { features, bodyMeta } = doc;
  const header = stepHeader(doc, engine);
  const SHEET = new Set(["sheetBase", "sheetFlange", "sheetHem", "sheetFold", "sheetConvert", "sheetRefold", "unfold"]);
  const flanges = Object.values(features).filter((f) => f?.type === "sheetFlange" || f?.type === "sheetHem" || f?.type === "sheetFold" || f?.type === "sheetConvert").map((f) => f!.id);
  const rules = Object.values(features).filter((f) => f?.type === "sheetMetal" || f?.type === "sheetCorner").map((f) => f!.id);
  return {
    header,
    of(ids: readonly Id[], keys: ReadonlyMap<Id, string>, read: readonly [string, string, readonly Id[]][], mode: string): string {
      const named = new Set<Id>();
      for (const id of ids) {
        const f = features[id]!;
        for (const dep of featureDependencies(f)) named.add(dep);
        if (f.type === "unfold") for (const dep of flanges) named.add(dep);
        if (f.type === "sheetRefold") named.add(f.unfold);
        // A sheet-metal feature reads the part's rules, wherever they are written.
        if (SHEET.has(f.type)) for (const dep of rules) named.add(dep);
      }
      const own = ids.map((id) => asRead(features[id]));
      const rows = ids.map((id) => (bodyMeta as Record<string, unknown> | undefined)?.[id] ?? null);
      const deps = [...named].sort().map((id) => [id, keys.get(id) ?? keyText(asRead(features[id]) ?? null)]);
      const files = ids.map((id) => placedOf(features[id]!));
      return sha256Hex(`${header}\n${mode}\n${keyText(ids)}\n${keyText(own)}\n${keyText(rows)}\n${keyText(deps)}\n${keyText(files)}\n${keyText(read)}`);
    },
  };
}

/**
 * The features whose reads a step's key states (`stepKeyer`): what each reads is its own fields, the features it names,
 * and the bodies (`readsBodies`, `scopeOf`). Any other feature is a barrier: what it reads is not stated (a sheet-metal
 * feature reads the bend lines of every flange, a pad pin the whole board, a mesh modifier the meshes made before it), so
 * its key is the hash of every step before it.
 */
const NARROW_TYPES: ReadonlySet<string> = new Set([
  "sketch", "datumPlane", "datumAxis", "datumPoint",
  "box", "cylinder", "sphere", "cone", "extrude", "revolve", "sweep", "loft", "coil", "rib",
  "fillet", "chamfer", "shell", "draft", "hole", "thread", "offsetFaces", "deleteFace", "fullRound", "dome",
  "combine", "split", "mirror", "copyBody", "transform", "scale", "linearPattern", "circularPattern", "pathPattern",
]);

/**
 * The features that read the bodies they name through their picks alone (`pickBodies`): one that names its bodies sees
 * only them, and its output stands in their places (`scopeOf`). A fillet's edges were read on its named bodies already;
 * hiding the others makes that the whole of what it reads.
 */
const PICKED_TYPES: ReadonlySet<string> = new Set(["fillet", "chamfer", "shell", "draft", "hole", "thread", "offsetFaces", "deleteFace", "fullRound", "dome"]);

/** A field a feature reads the bodies through: a pick, a selector, a projection, a pin, a body named by id. */
const READS_TOPOLOGY = /"(signature|select|faces?|edges?|edge2|vertex|vertices|upToFace|projections?|pins?|bodyIds?|bodies|body|target)"/;

/** Whether a feature reads the bodies that stand when it runs, not only the features it names. */
function readsBodies(f: Feature): boolean {
  const op = (f as { operation?: unknown }).operation;
  return consumesBodyState(f) || (op !== undefined && op !== "new") || READS_TOPOLOGY.test(keyText(f));
}

/**
 * Whether a step of `f` states its reads (`NARROW_TYPES`). A placed mesh made as a new body naming no feature reads
 * nothing: it is drawn from its file's triangles, kernel-free. A placed document or solid reads the kernel's builds of
 * its files, and a sketch pinned to a pad reads the whole board.
 */
function narrowStep(f: Feature, parts: ReadonlyMap<string, LoadedPart> | undefined, served: RebuildOptions["served"]): boolean {
  if (f.type === "externalPart")
    return f.operation === "new" && !featureDependencies(f).length && !f.consumes?.length && !served?.(f.id) && parts?.get(linkedModelCacheKey(f))?.kind === "mesh";
  if (!NARROW_TYPES.has(f.type)) return false;
  return f.type !== "sketch" || !/"(pins?|pads?)"/.test(keyText(f));
}

/**
 * The hashes of the files a feature places, at any depth (`RebuildOptions.partDigests`): "" for any other feature,
 * "none" for a file `parts` lacks. `ofKey`: the same of the file `parts` holds under a key.
 *
 * A placed document no caller hashed is hashed by its content: the bodies a placed assembly makes itself
 * (`<file>#own`, `@commandagi/3d-core/linked-parts`) are made from the file, and are sent with no hash. As "unhashed",
 * a step that placed them kept its key when the file changed, and the cache gave the file's earlier bodies.
 */
function placedChain(parts: ReadonlyMap<string, LoadedPart> | undefined, digests: ReadonlyMap<string, string> | undefined) {
  const ofKey = (key: string, chain: readonly string[]): string => {
    const part = parts?.get(key);
    if (!part) return `${key}=none`;
    const own = `${key}=${digests?.get(key) ?? (part.kind === "document" ? contentHash(part.doc) : "unhashed")}`;
    if (part.kind !== "document" || chain.includes(key)) return own;
    return [own, ...Object.values(part.doc.features).map((g) => of(g as Feature, [...chain, key])).filter(Boolean)].join("\n");
  };
  const of = (f: Feature, chain: readonly string[]): string => {
    if (f.type !== "externalPart" || f.suppressed || (!f.fileId && !f.fileName && !f.path)) return "";
    return ofKey(linkedModelCacheKey(f), chain);
  };
  return { of: (f: Feature) => of(f, []), ofKey };
}

const contentHashes = new WeakMap<ThreeDDocument, string>();
/** A document's hash, by its content: what `placedChain` names a placed document by when no caller hashed it. */
function contentHash(doc: ThreeDDocument): string {
  return contentHashes.get(doc) ?? contentHashes.set(doc, `content:${sha256Hex(keyText(doc))}`).get(doc)!;
}

/** The solid a primitive feature makes. */
function primitiveOp(feature: Feature): Op {
  switch (feature.type) {
    case "box": return { op: "box", center: feature.center, size: feature.size };
    case "cylinder": return { op: "cylinder", at: feature.center, axis: feature.axis, radius: feature.radius, height: feature.height };
    case "sphere": return { op: "sphere", at: feature.center, radius: feature.radius };
    case "cone": return { op: "cone", at: feature.center, axis: feature.axis, radius1: feature.radius1, radius2: feature.radius2, height: feature.height };
    default: throw new Error(`${feature.type} is not a primitive`);
  }
}

/**
 * Runs of primitive cuts that are one boolean: consecutive in the evaluation order, each a box, cylinder, sphere or
 * cone cut that no feature names but by the body state, each consuming what the first does and the run before it.
 * A plate drilled by 500 `<cylinder operation="cut">` re-split its faces at each cut, so the rebuild cost the square
 * of the run (IC2-15: 487 cuts, 28 s); one cut of all the tools costs what a `<hole positions>` does. First id → the
 * run, of two or more.
 */
function primitiveCutRuns(doc: ThreeDDocument, order: readonly Id[]): Map<Id, Id[]> {
  const named = new Set<Id>();
  for (const f of Object.values(doc.features)) if (f) for (const id of featureDependencies({ ...f, consumes: undefined } as Feature)) named.add(id);
  const cuts = (f: Feature | undefined): f is Feature =>
    !!f && !f.suppressed && PRIMITIVES.has(f.type) && (f as { operation?: string }).operation === "cut" && !named.has(f.id);
  const runs = new Map<Id, Id[]>();
  for (let i = 0; i < order.length; ) {
    const first = doc.features[order[i]!];
    if (!cuts(first)) { i++; continue; }
    const run = [first.id], base = first.consumes;
    for (let j = i + 1; j < order.length; j++) {
      const f = doc.features[order[j]!];
      // Each member scopes the bodies the first does: it consumes what the first consumes and the run before it.
      const want = base === undefined ? undefined : new Set([...base, ...run]);
      if (!cuts(f) || (want === undefined ? f.consumes !== undefined : !(f.consumes?.length === want.size && f.consumes.every((id) => want.has(id))))) break;
      run.push(f.id);
    }
    if (run.length > 1) runs.set(first.id, run);
    i += run.length;
  }
  return runs;
}
const PRIMITIVES = new Set(["box", "cylinder", "sphere", "cone"]);

function fuseAll(occ: OccApi, shapes: ShapeHandle[]): ShapeHandle {
  if (shapes.length === 1) return shapes[0];
  return occ.fuseMultiple(shapes);
}

/**
 * Extent of all bodies along `dir`, measured from `origin` (the sketch plane),
 * for a "through all" extrude. Returns the min/max signed projections plus a
 * margin so the resulting slab clears the bodies on both sides.
 */
function throughExtent(
  occ: OccApi,
  bodyShapes: ShapeHandle[],
  origin: Vec3,
  dir: Vec3,
): { lo: number; hi: number; margin: number } {
  let lo = Infinity;
  let hi = -Infinity;
  for (const bs of bodyShapes) {
    const bb = occ.getBounds(bs);
    for (const x of [bb.min[0], bb.max[0]])
      for (const y of [bb.min[1], bb.max[1]])
        for (const z of [bb.min[2], bb.max[2]]) {
          const d = (x - origin[0]) * dir[0] + (y - origin[1]) * dir[1] + (z - origin[2]) * dir[2];
          lo = Math.min(lo, d);
          hi = Math.max(hi, d);
        }
  }
  if (!Number.isFinite(lo)) {
    lo = -50;
    hi = 50;
  }
  return { lo, hi, margin: 1 + (hi - lo) * 0.05 };
}

/** Bake a linked-part {@link import("@commandagi/3d-core/types").Placement} (scale → rotate(quat) → translate) into a copy of
 *  a mesh's position + normal arrays. Used for mesh-only external parts (no OCC shape). Normals are rotated
 *  (scale/translation don't affect direction) and renormalized. */
type LinkedMesh = Extract<LoadedPart, { kind: "mesh" }>;
interface LinkedMeshPart {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  sourceUv?: Float32Array;
  sourceVertex?: Uint32Array;
  materialGroups?: MeshMaterialGroup[];
  atlasUv?: Float32Array;
}

/**
 * Each linked mesh's sub-meshes, by their ranges: a loaded file does not change (a new read is a new part), and every
 * draw of an assembly cut each placed file's bodies again (1.2 s of a shared assembly's open, 2026-11-07).
 */
const subMeshes = new WeakMap<LinkedMesh, Map<string, LinkedMeshPart>>();

/** A linked mesh's triangles in `ranges` (in indices) as a mesh of their own: the vertices they use, renumbered. */
function linkedSubMesh(geom: LinkedMesh, ranges: Array<{ start: number; count: number }>): LinkedMeshPart {
  const kept = subMeshes.get(geom) ?? subMeshes.set(geom, new Map()).get(geom)!;
  const key = ranges.map((r) => `${r.start}+${r.count}`).join(",");
  const had = kept.get(key);
  if (had) return had;
  const made = cutSubMesh(geom, ranges);
  kept.set(key, made);
  return made;
}

function cutSubMesh(geom: LinkedMesh, ranges: Array<{ start: number; count: number }>): LinkedMeshPart {
  if (ranges.length === 1 && ranges[0]!.start === 0 && ranges[0]!.count === geom.indices.length) {
    const whole = wholeMesh(geom);
    if (whole) return whole;
  }
  const renumber = new Map<number, number>();
  const positions: number[] = [], normals: number[] = [], uv: number[] = [], atlas: number[] = [], indices: number[] = [];
  const groups: MeshMaterialGroup[] = [];
  const hasUv = !!geom.sourceUv && geom.sourceUv.length === (geom.positions.length / 3) * 2;
  const hasAtlas = !!geom.atlasUv && geom.atlasUv.length === (geom.positions.length / 3) * 2;
  const fileVertex = geom.sourceVertex?.length === geom.positions.length / 3 ? geom.sourceVertex : undefined, sourceVertex: number[] = [];
  for (const range of ranges) {
    const out = indices.length;
    for (let i = range.start; i < range.start + range.count; i++) {
      const v = geom.indices[i]!;
      let n = renumber.get(v);
      if (n === undefined) {
        n = renumber.size;
        renumber.set(v, n);
        positions.push(geom.positions[3 * v]!, geom.positions[3 * v + 1]!, geom.positions[3 * v + 2]!);
        normals.push(geom.normals[3 * v] ?? 0, geom.normals[3 * v + 1] ?? 0, geom.normals[3 * v + 2] ?? 0);
        if (hasUv) uv.push(geom.sourceUv![2 * v]!, geom.sourceUv![2 * v + 1]!);
        if (hasAtlas) atlas.push(geom.atlasUv![2 * v]!, geom.atlasUv![2 * v + 1]!);
        if (fileVertex) sourceVertex.push(fileVertex[v]!);
      }
      indices.push(n);
    }
    for (const group of geom.materialGroups ?? []) {
      const lo = Math.max(group.start, range.start), hi = Math.min(group.start + group.count, range.start + range.count);
      if (hi > lo) groups.push({ ...group, start: out + lo - range.start, count: hi - lo });
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint32Array(indices),
    ...(hasUv ? { sourceUv: new Float32Array(uv) } : {}),
    ...(hasAtlas ? { atlasUv: new Float32Array(atlas) } : {}),
    ...(fileVertex ? { sourceVertex: new Uint32Array(sourceVertex) } : {}),
    ...(geom.materialGroups ? { materialGroups: groups } : {}),
  };
}

/**
 * The whole of a linked mesh as its cut would make it, without a copy: when its triangles use every vertex and first
 * use them in order, the cut's renumbering is the identity (a loaded GLB draws each corner apart: 0.2 s of copies in a
 * shared assembly's open, 2026-11-08). Null when it is not, and the mesh is cut.
 */
function wholeMesh(geom: LinkedMesh): LinkedMeshPart | null {
  const vertices = geom.positions.length / 3;
  let next = 0;
  for (let i = 0; i < geom.indices.length; i++) {
    const v = geom.indices[i]!;
    if (v === next) next++;
    else if (v > next) return null;
  }
  if (next !== vertices) return null;
  const per = (a: Float32Array | undefined, n: number) => (a && a.length === vertices * n ? a : undefined);
  const sourceUv = per(geom.sourceUv, 2), atlasUv = per(geom.atlasUv, 2);
  const sourceVertex = geom.sourceVertex?.length === vertices ? geom.sourceVertex : undefined;
  return {
    positions: geom.positions,
    normals: geom.normals.length === geom.positions.length ? geom.normals : new Float32Array(geom.positions.length),
    indices: geom.indices,
    ...(sourceUv ? { sourceUv } : {}),
    ...(atlasUv ? { atlasUv } : {}),
    ...(sourceVertex ? { sourceVertex } : {}),
    ...(geom.materialGroups ? { materialGroups: geom.materialGroups.filter((g) => g.count > 0 && g.start < geom.indices.length).map((g) => ({ ...g, count: Math.min(g.count, geom.indices.length - g.start) })) } : {}),
  };
}

/**
 * The bodies a linked mesh places: the whole mesh as one body, or, when the asset declares rigid bodies, each of
 * them as a body `<placement>/<its name>` with its physics placed, and its triangles under no rigid body as the body
 * `mesh_<placement>`, held still (UsdPhysics: geometry under no rigid body does not move).
 */
function linkedMeshBodies(
  geom: LinkedMesh,
  placementId: string,
  p: Parameters<typeof placeBodyPhysics>[1],
): Array<{ id: string; mesh: LinkedMeshPart; physics?: AssetBodyPhysics }> {
  // Each body from its own mesh, before anything reads the whole: an observed part makes its whole only when read
  // (./observedPart.ts).
  if (!geom.physics?.bodies.length && geom.bodies?.length)
    return geom.bodies.map((b, n) => ({ id: `${placementId}/${b.id}`, mesh: geom.bodyMeshes?.[n] ?? linkedSubMesh(geom, [b]) }));
  const whole = [{ start: 0, count: geom.indices.length }];
  if (!geom.physics?.bodies.length) return [{ id: `mesh_${placementId}`, mesh: linkedSubMesh(geom, whole) }];
  const { bodies, joints } = geom.physics;
  const idOf = (name: string) => `${placementId}/${name}`;
  const owned = new Uint8Array(geom.indices.length / 3);
  const out: Array<{ id: string; mesh: LinkedMeshPart; physics?: AssetBodyPhysics }> = [];
  for (const body of bodies) {
    for (const r of body.triangles) owned.fill(1, r.start / 3, (r.start + r.count) / 3);
    const mesh = linkedSubMesh(geom, body.triangles);
    if (!mesh.indices.length) continue;
    const physics = placeBodyPhysics(body.physics, p);
    if (body.colliders?.length) {
      // The collider's triangles, placed: what the simulation's convex pieces are made of when the colliders are not all of it.
      const index = new Map<number, number>(), points: number[] = [], indices: number[] = [];
      for (const r of body.colliders)
        for (let i = r.start; i < r.start + r.count; i++) {
          const v = mesh.indices[i]!;
          if (!index.has(v)) {
            index.set(v, points.length / 3);
            points.push(mesh.positions[3 * v]!, mesh.positions[3 * v + 1]!, mesh.positions[3 * v + 2]!);
          }
          indices.push(index.get(v)!);
        }
      physics.collider = { positions: Array.from(transformMesh(new Float32Array(points), new Float32Array(points.length), p).positions), indices };
    }
    const moving = joints.filter((j) => j.body === body.name).map((j) => placeJoint(j, p, idOf, placementId));
    if (moving.length) physics.joints = moving;
    out.push({ id: idOf(body.name), mesh, physics });
  }
  const rest: Array<{ start: number; count: number }> = [];
  for (let t = 0; t < owned.length; t++) {
    if (owned[t]) continue;
    const last = rest.at(-1);
    if (last && last.start + last.count === 3 * t) last.count += 3;
    else rest.push({ start: 3 * t, count: 3 });
  }
  if (rest.length) out.push({ id: `mesh_${placementId}`, mesh: linkedSubMesh(geom, rest), physics: { source: "", fixed: true } });
  return out;
}

/** The radius a rod is drawn at (mm): its section's; 0 when its material's row gives it (the viewport reads the tables). */
function rodDrawRadius(r: RodGeom): number {
  return r.section ? ("w" in r.section ? r.section.h / 2 : r.section.d / 2) : 0;
}

/**
 * A document's placed 3D documents, its ports and its rods where they are, with each rod's drawing (an extra) and the
 * error of each rod that cannot be placed. `bodies` are the bodies built (the kernel's here, or the service's in the
 * thin client: `./rebuild-thin.ts`), with the features that made them: a placed file's bodies are found through them.
 */
/**
 * `waiting`: the placements whose files are not loaded yet (`RebuildResult.pending`). A rod held on a body one of them
 * makes (its own id, `mesh_<id>`, `<id>/<body>`) waits for it, and is in `pending`.
 */
export function rodsAndPorts(builtDoc: ThreeDDocument, doc: ThreeDDocument, parts: Map<string, LoadedPart> | undefined, bodies: readonly { id: string; featureIds: readonly string[] }[], waiting: readonly string[] = []): { placed: PlacedDocument[]; ports: PortFrame[]; rods: RodGeom[]; errors: Record<string, string>; pending: string[]; extras: ExtraPrimitive[] } {
  const placed = placedDocuments(doc, parts, bodies), moves = bodyMoves(builtDoc);
  const ports = documentPorts(builtDoc, placed, moves);
  const files = (f: RodFeature) => {
    const part = parts?.get(linkedModelCacheKey(rodFileRef(f)));
    return !part ? null : part.kind === "strands" ? part.strands : { error: "it is not a file of polylines" };
  };
  const placements = waiting.filter((id) => doc.features[id as Id]?.type === "externalPart");
  const waitingFor = (body: string) => placements.find((p) => body === p || body === `mesh_${p}` || body.startsWith(`${p}/`));
  const { rods, errors, pending } = documentRods(builtDoc, placed, ports, bodiesById(bodies), moves, files, waitingFor);
  const extras: ExtraPrimitive[] = rods.map((r) => {
    const ribbon = r.section && "w" in r.section ? { width: r.section.w, ...(r.up ? { up: r.up } : {}) } : undefined;
    return {
      kind: "rod" as const,
      id: `rod_${r.featureId}`,
      featureId: r.featureId,
      strands: r.strands.map((s) => new Float32Array(s.flat())),
      radius: rodDrawRadius(r),
      ...(r.material ? { material: r.material } : {}),
      ...(builtDoc.bodyMeta?.[r.featureId]?.material?.color ? { color: builtDoc.bodyMeta[r.featureId]!.material!.color } : {}),
      ...(ribbon ? { ribbon } : {}),
    };
  });
  return { placed, ports, rods, errors, pending, extras };
}

/**
 * The 3D documents a document places (each `externalPart` whose file is a 3D document, and theirs, depth first), each
 * with its placement in this document's space and the id each of its bodies has in this rebuild.
 */
function placedDocuments(doc: ThreeDDocument, parts: Map<string, LoadedPart> | undefined, bodies: readonly { id: string; featureIds: readonly string[] }[]): PlacedDocument[] {
  const out: PlacedDocument[] = [];
  const walk = (d: ThreeDDocument, prefix: string, at: PlacedDocument["placement"]) => {
    for (const f of Object.values(d.features)) {
      if (f.type !== "externalPart" || f.suppressed) continue;
      const geom = parts?.get(linkedModelCacheKey(f));
      if (!geom || geom.kind !== "document") continue;
      const id = `${prefix}${f.id}`, p = f.placement;
      const placement = { position: [0, 1, 2].map((k) => at.position[k]! + turn(at.quaternion, p.position.map((x) => x * (at.scale || 1)) as Vec3)[k]!) as Vec3, quaternion: quatMul(at.quaternion, p.quaternion), scale: (at.scale || 1) * (p.scale || 1) };
      const bodyOf: Record<string, string> = {};
      const whole = bodies.find((b) => b.id === id || b.featureIds.includes(id));
      if (whole) bodyOf[id] = whole.id;
      for (const b of bodies)
        for (const fid of b.featureIds)
          if (fid.startsWith(`${id}/`)) bodyOf[fid.slice(id.length + 1)] ??= b.id;
      out.push({ id, doc: geom.doc, placement, bodyOf, ...(f.ends ? { ends: f.ends } : {}) });
      walk(geom.doc, `${id}/`, placement);
    }
  };
  walk(doc, "", { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 });
  return out;
}
const quatMul = (a: readonly number[], b: readonly number[]): [number, number, number, number] => [
  a[3]! * b[0]! + a[0]! * b[3]! + a[1]! * b[2]! - a[2]! * b[1]!,
  a[3]! * b[1]! - a[0]! * b[2]! + a[1]! * b[3]! + a[2]! * b[0]!,
  a[3]! * b[2]! + a[0]! * b[1]! - a[1]! * b[0]! + a[2]! * b[3]!,
  a[3]! * b[3]! - a[0]! * b[0]! - a[1]! * b[1]! - a[2]! * b[2]!,
];

/**
 * A placed file's sub-mesh where its placement puts it, kept by the placement: a page draws an assembly again each time
 * a part or an atlas arrives, and moved every placed mesh again each time (0.8 s of a shared assembly's open, 2026-11-07).
 * One place per placement (`placementId`): a placement dragged replaces its own, and a file placed many times keeps
 * each (four places per file were kept, so a file placed more often, as Bunker's cartridges are, was moved again on
 * every draw: 2026-11-08).
 */
const placedMeshes = new WeakMap<LinkedMeshPart, Map<string, { key: string; positions: Float32Array; normals: Float32Array }>>();
function placedMesh(mesh: LinkedMeshPart, placementId: string, p: Parameters<typeof transformMesh>[2]): { positions: Float32Array; normals: Float32Array } {
  const kept = placedMeshes.get(mesh) ?? placedMeshes.set(mesh, new Map()).get(mesh)!;
  const key = JSON.stringify([p.position, p.quaternion, p.scale, p.scaleXYZ ?? null]);
  const had = kept.get(placementId);
  if (had?.key === key) return had;
  const made = { key, ...transformMesh(mesh.positions, mesh.normals, p) };
  kept.set(placementId, made);
  return made;
}

/**
 * A placement the service built is drawn from its answer, not from its file's triangles: the copies `placedMesh` moved
 * there for it go (each placement of bunker's care unit kept one after the whole's answer had replaced it). Drawn
 * from the file again (a later answer that leaves it out), it is moved again.
 */
function forgetPlaced(geom: LinkedMesh, placementId: string): void {
  for (const mesh of [...(geom.bodyMeshes ?? []), ...(subMeshes.get(geom)?.values() ?? [])]) {
    const kept = placedMeshes.get(mesh);
    if (!kept) continue;
    for (const id of [...kept.keys()]) if (id === `mesh_${placementId}` || id.startsWith(`${placementId}/`)) kept.delete(id);
  }
}

/**
 * A placed document's mesh body where its placement puts it, with `own` (its id, feature and look here). A placement
 * that scales uniformly makes it an instance of the same arrays (`./mesh-instance.ts`), its matrix after the placement's;
 * a body that refines a cage is posed through its own vertices, and is moved.
 */
function placedMeshBody(mesh: MeshBodyData, p: Parameters<typeof transformMesh>[2], own: Pick<MeshBodyData, "id" | "featureId" | "sourceMaterial">): MeshBodyData {
  const xyz = p.scaleXYZ ?? [1, 1, 1];
  const uniform = Math.max(...xyz) - Math.min(...xyz) <= 1e-9;
  if (!uniform || mesh.refinement) {
    const { instance: _instance, ...data } = { ...mesh };
    return { ...data, ...transformMesh(mesh.positions, mesh.normals, p), ...own };
  }
  const placed = placementMatrix(p.position, p.quaternion, (p.scale || 1) * xyz[0]);
  const rest = Object.fromEntries(Object.entries(Object.getOwnPropertyDescriptors(mesh)).filter(([k, d]) => k !== "positions" && k !== "normals" && k !== "instance" && "value" in d).map(([k, d]) => [k, d.value]));
  return instancedMeshBody(
    { ...(rest as Omit<MeshBodyData, "positions" | "normals" | "instance">), ...own },
    mesh.instance
      ? { positions: mesh.instance.positions, normals: mesh.instance.normals, matrix: composeMatrices(placed, mesh.instance.matrix) }
      : { positions: mesh.positions, normals: mesh.normals, matrix: placed },
  );
}

function transformMesh(
  srcPos: Float32Array,
  srcNorm: Float32Array,
  p: {
    position: [number, number, number];
    quaternion: [number, number, number, number];
    scale: number;
    scaleXYZ?: [number, number, number];
  },
): { positions: Float32Array; normals: Float32Array } {
  const positions = new Float32Array(srcPos.length);
  const normals = new Float32Array(srcNorm.length);
  const [qx, qy, qz, qw] = p.quaternion;
  const s = p.scale || 1;
  const [sx, sy, sz] = p.scaleXYZ ?? [1, 1, 1];
  const [tx, ty, tz] = p.position;
  // v' = q * v * q̄ as a matrix (the homogeneous form: the same product for any q), made once: a function that
  // returned an array per vertex was 0.4 s of a shared assembly's open with its garbage (2026-11-08).
  const ww = qw * qw, xx = qx * qx, yy = qy * qy, zz = qz * qz;
  const r00 = ww + xx - yy - zz, r01 = 2 * (qx * qy - qw * qz), r02 = 2 * (qx * qz + qw * qy);
  const r10 = 2 * (qx * qy + qw * qz), r11 = ww - xx + yy - zz, r12 = 2 * (qy * qz - qw * qx);
  const r20 = 2 * (qx * qz - qw * qy), r21 = 2 * (qy * qz + qw * qx), r22 = ww - xx - yy + zz;
  const px = s * sx, py = s * sy, pz = s * sz;
  for (let i = 0; i + 2 < srcPos.length; i += 3) {
    const x = srcPos[i]! * px, y = srcPos[i + 1]! * py, z = srcPos[i + 2]! * pz;
    positions[i] = r00 * x + r01 * y + r02 * z + tx;
    positions[i + 1] = r10 * x + r11 * y + r12 * z + ty;
    positions[i + 2] = r20 * x + r21 * y + r22 * z + tz;
  }
  for (let i = 0; i + 2 < srcNorm.length; i += 3) {
    // Inverse-transpose of the non-uniform scale, then the rigid rotation.
    const x = srcNorm[i]! / sx, y = srcNorm[i + 1]! / sy, z = srcNorm[i + 2]! / sz;
    const nx = r00 * x + r01 * y + r02 * z, ny = r10 * x + r11 * y + r12 * z, nz = r20 * x + r21 * y + r22 * z;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    normals[i] = nx / len;
    normals[i + 1] = ny / len;
    normals[i + 2] = nz / len;
  }
  return { positions, normals };
}

/** Compose a gizmo placement transform onto a body: center→scale→rotate→place. */
function applyBodyTransform(
  occ: Pick<OccApi, "translate" | "rotate" | "scale">,
  shape: ShapeHandle,
  t: import("@commandagi/3d-core/materials").BodyTransform,
): ShapeHandle {
  let s = shape;
  const pivot = t.pivot;
  // Move the pivot to the origin so scale/rotation pivot about it.
  if (pivot[0] || pivot[1] || pivot[2]) s = occ.translate(s, [-pivot[0], -pivot[1], -pivot[2]]);
  if (t.scale && Math.abs(t.scale - 1) > 1e-9) s = occ.scale(s, [0, 0, 0], t.scale);
  const [qx, qy, qz, qw] = t.quaternion;
  const len = Math.hypot(qx, qy, qz);
  if (len > 1e-9) {
    const angle = 2 * Math.acos(Math.max(-1, Math.min(1, qw)));
    if (Math.abs(angle) > 1e-9) s = occ.rotate(s, [0, 0, 0], [qx / len, qy / len, qz / len], angle);
  }
  s = occ.translate(s, t.position);
  return s;
}

/** Walk an open chain of line segments into an ordered list of 2D points. */
function orderedChainPoints(sketch: Sketch): [number, number][] {
  const adj = new Map<string, { seg: string; other: string }[]>();
  const link = (p: string, seg: string, other: string) => {
    if (!adj.has(p)) adj.set(p, []);
    adj.get(p)!.push({ seg, other });
  };
  for (const id of sketch.segmentOrder) {
    const s = sketch.segments[id];
    if (!s || s.construction || s.type !== "line") continue;
    link(s.a, id, s.b);
    link(s.b, id, s.a);
  }
  if (adj.size === 0) return [];
  // Start from an endpoint (degree 1) if any, else any vertex (closed loop).
  let start: string | undefined;
  for (const [p, list] of adj)
    if (list.length === 1) {
      start = p;
      break;
    }
  if (!start) start = adj.keys().next().value;
  const order: [number, number][] = [];
  const seen = new Set<string>();
  let cur = start;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const p = sketch.points[cur];
    if (p) order.push([p.x, p.y]);
    const next = (adj.get(cur) ?? []).find((e) => !seen.has(e.other));
    cur = next?.other ?? "";
  }
  return order;
}

/**
 * The 2D chain a sweep runs along (the engine makes the spine from it, `buildWire` in OCCT's case).
 *
 * ## An OPEN path is the normal case, and it used to be the impossible one
 *
 * This read `info.regions[0].outer`, and `regions` holds only CLOSED loops — `detectRegions` returns
 * nothing else. So sweeping a profile along a route (a duct over a chassis, a handle, a pipe run: the
 * thing sweep is FOR) hit the caller's `regions.length === 0` guard and threw "sweep path has no
 * geometry", and only a closed circuit ever worked. `pathPattern`, two hundred lines up, already took
 * its stations from `sketchToLoop(info.sketch)`, which keeps open chains — so the two features
 * disagreed about what a path is, which is what marks this as an oversight rather than a choice.
 *
 * A closed region is still preferred when there is one: it is the ORDERED walk of the cycle, whereas
 * `sketchToLoop` emits segments in authoring order. For an open chain that is the same thing.
 *
 * ## And it only knew two edge types
 *
 * Lines and arcs. A path drawn with a spline, an ellipse or a NURBS silently lost those segments —
 * `makeWire` then got a disconnected edge set or an empty one. `buildWire` is the one implementation
 * that handles every 2D edge kind (and hands an authored NURBS to the kernel exactly), and it is what
 * profiles already go through, so a path and a profile can no longer disagree about what a curve is.
 */
function pathLoop(info: SolvedSketchInfo): Loop2D {
  const loop = info.regions.length ? info.regions[0]!.outer : sketchToLoop(info.sketch);
  if (loop.length === 0) throw new Error("sweep path has no geometry");
  return loop;
}
