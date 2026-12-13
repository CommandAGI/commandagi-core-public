/**
 * THE CIRCUIT, PROJECTED INTO AN ORDINARY 3D ASSEMBLY.
 *
 * ── THE HEADER THIS REPLACES SAID THE OPPOSITE OF THE DESIGN ─────────────────────────────────────
 *
 * It read: *"The PCB remains the source of truth. This adapter expresses its mechanical view as an
 * ordinary 3D assembly…"*. That was true of the projection it described — a one-way mechanical view
 * carrying no electrical quantity, built from KiCad TEXT — and it is false now, in a way that
 * matters. A doc sentence that is wrong is worse than a formula that is wrong, because a reader
 * trusts it instead of re-deriving.
 *
 * What is true: **the circuit OP-GRAPH is the source of truth**, and `.kicad_pcb` is an import and an
 * export at the edges. This function takes the graph and reads the board's outline, silkscreen, pad
 * geometry and `(model …)` assignments through `lib/model/board-view.ts`'s ONE projection.
 *
 * ── AND THE COPPER IS NO LONGER A MESH ───────────────────────────────────────────────────────────
 *
 * It was: every track on a layer was welded into ONE merged mesh body per layer, so a board had a
 * body called "Top copper" and no body that was a trace. There was no conductor, nothing carried
 * electrical properties, and nothing could be measured, selected or simulated as a piece of metal.
 * Copper is now CONDUCTOR FEATURES — `pcbTrace`, `copperPour`, `generateVia` — lowered through
 * `model/conductor-lowering.ts`, so the rebuild produces one ordinary body per conductor, each
 * carrying `BodyMeta.material` (copper) and `BodyMeta.electrical` (σ, finished thickness, the
 * surrounding Dk). That is the whole of "a conductor is an ordinary body with a material and
 * electrical properties".
 *
 * PADS, DRILLS, SILKSCREEN, MASK AND THE SUBSTRATE ARE STILL MESHES, and that is stated rather than
 * quietly mixed in: a pad's solid belongs to the footprint that declares it (band ②) and the
 * substrate is not copper at all. Both are W7/W8's to move.
 */
import type {
  ComponentFootprint,
  CopperLayerRef,
  ExternalPartRef,
  Feature,
  FootprintPad,
  MeshBodyFeature,
  Placement,
  ThreeDDocument,
  Vec3,
} from "@commandagi/3d-core/types";
import type { BodyMeta, MaterialDef } from "@commandagi/3d-core/materials";
import { arcToPolyline, dist, type Pt } from "../core/geometry";
import { boardProfile } from "./board-outline";
import { loopPolygon } from "../export/step-assembly";
import { ringSignedArea } from "@commandagi/2d-core/geometry/measure";
import { atomVal, child, type SList } from "../core/sexpr";
import {
  boardParams,
  circuitSubstance,
  readConductors,
  readParts,
  stackOf,
  WIRE_NODE_TYPE,
  type EdaPart,
} from "../../model/circuit";
import type { EdaDocument } from "../../model/package";
import {
  bindConductorTerminals,
  layerPlaneMap,
  lowerConductors,
} from "../../model/conductor-lowering";
import { withResolvedDatumPlanes } from "@commandagi/3d-core/datum-planes";
import { placementCompose, placementInverse } from "@commandagi/3d-core/placement";
import type { LayerStack } from "../../model/layer-stack";
import {
  assignFeatureToLayer,
  derivedLayers,
  generateLayerPlanes,
  LayerStackRefusal,
  type LayerPlaneOptions,
} from "../../model/layer-planes";
import { projectBoard, type BoardView } from "./board-view";
import {
  deriveBoardLayerStack,
  type BoardLayerStack,
  derivePadRenderProfile,
} from "./board3d-render";
import { packageBody } from "./package-body";
import { modelForms } from "./kicad-forms";
import type { FootprintView, GraphicView } from "./types";

import { literals } from "@commandagi/document/graph";
export type ThreeDModelImporter = "3d" | "step" | "iges" | "wrl" | "glb" | "gltf" | "obj" | "stl";

export interface PcbModelTransform {
  offset: Vec3;
  rotationDegrees: Vec3;
  scale: Vec3;
}

/** One `(model ...)` assignment preserved from a KiCad footprint. */
export interface PcbModelReference {
  footprintUuid: string;
  footprintRef: string;
  footprintLibraryId: string;
  side: "top" | "bottom";
  source: string;
  importer: ThreeDModelImporter | null;
  transform: PcbModelTransform;
}

export interface ResolvedPcbModel {
  fileId?: string;
  /** Keep the complete source reference when no Drive id is known. */
  fileName?: string;
}

/**
 * THE LAYER TAGS THIS PROJECTION CARRIES — or the reason it carries none.
 *
 * A `.kicad_pcb` states a cross-section only when its author filled in the Board Setup dialog, and a
 * board that states none gets no planes and no layer groups. That is an ABSENCE, reported here by
 * name; nothing is substituted for it, because a plane placed at an invented elevation would look
 * exactly like a plane placed at the right one.
 */
export interface PcbLayerProjection {
  /** The cross-section the board file states, or `null` when it states none. */
  stack: LayerStack | null;
  /** The generated datum planes, top of the stack first. */
  planeIds: string[];
  /** The generated tag groups — the stack group first, then one per layer artwork lives on. */
  groupIds: string[];
  /** Layers this projection drew geometry on that the stackup does not declare. */
  untaggedLayers: string[];
  /**
   * Why no planes were generated, when a stack was present but could not place its conductors. The
   * refusal's own text, carried rather than swallowed.
   */
  refusal: string | null;
  /**
   * THE ANCHOR THE PLANES WERE GENERATED AT, so a caller can re-derive the same ones.
   *
   * `datumOffsetMm` is arithmetic off the mesh path's own `render` values (see the block that
   * computes it) and a caller has no way to reproduce it — `plane_xy` is the bottom of the substrate
   * slab, not the datum conductor's bottom face. Entering PCB mode means running
   * `generateLayerPlanes` again, so a surface that guessed `0` here would regenerate every layer
   * plane one board thickness away from the copper tagged onto the same layer and everything would
   * still look right. Carried, therefore, rather than restated. `null` when no stack was found or the
   * stack refused.
   */
  planeOptions: LayerPlaneOptions | null;
}

export interface PcbToThreeDOptions {
  name?: string;
  documentId?: string;
  /**
   * Resolve a KiCad `${KICAD*_3DMODEL_DIR}`/relative model reference to a
   * stable Drive file id. The source string is retained as `fileName` either
   * way so a 3D host can dynamically resolve project/library paths.
   */
  resolveModel?: (
    model: PcbModelReference,
    footprint: FootprintView,
  ) => ResolvedPcbModel | null | undefined;
  /** Solder-mask color used for the generated board substrate mesh. */
  boardColor?: string;
  /** Include package-derived 3D meshes for footprints with no model assignment. */
  includeProceduralFallbacks?: boolean;
}

export interface PcbThreeDComponent {
  /** The part this footprint is ({@link FootprintView.id}): what a placement write addresses. */
  footprintId: string;
  footprintUuid: string;
  footprintRef: string;
  side: "top" | "bottom";
  /**
   * THE PLACEMENT FEATURE THIS FOOTPRINT BECAME — the one a planar assembly constraint holds, and the
   * join a write-back needs.
   *
   * `null` when the projection REFUSED the footprint (a logo with no copper pad): there is no
   * placement, nothing binds to it, and a mate parameter cannot be written back to it either.
   * Declared here rather than re-derived by hashing the uuid at the write site, because a join
   * recomputed at both ends is two accounts of one relation.
   */
  placementId: string | null;
  featureIds: string[];
  representation: "linked" | "procedural" | "omitted";
  modelReferences: PcbModelReference[];
}

/**
 * THE TERMINAL PRODUCERS — band ②, one placement feature per footprint, carrying its pads and the
 * schematic part it realises.
 *
 * Without these a projected board has NO PADS AT ALL, and everything downstream of a pad reads as an
 * empty answer rather than a missing one: `documentPads` returns [], `realisedNets` finds nothing,
 * and the ratsnest publishes an EMPTY annotation list — a board whose entire schematic intent is
 * unrealised renders "Ratsnest · trusted · 0 marks", pixel-identical to a fully routed one.
 */
export interface PcbPadProjection {
  /** The placement features added, one per footprint that could produce pads. */
  featureIds: string[];
  /** Footprints that produced no pads, and the sentence saying why. */
  refusals: { footprint: string; reason: string }[];
}

export interface PcbThreeDProjection {
  document: ThreeDDocument;
  layers: PcbLayerProjection;
  /** The copper: one conductor feature per piece, and every piece that produced no body. */
  conductors: ConductorProjection;
  /** The pads: one placement feature per footprint, with the schematic part it declares it realises. */
  pads: PcbPadProjection;
  components: PcbThreeDComponent[];
  /**
   * THE BOARD OUTLINE'S EXTENT, in the LAYER PLANES' own (u, v) millimetres — i.e. (x, −y).
   *
   * Not in KiCad's frame and not a second reading of `Edge.Cuts`: it is `outlineForDocument`'s own
   * loop, the same one the substrate slab is extruded from, mapped through the one y-flip this file
   * applies everywhere. An autoplacement run needs it and the alternative was for the surface to
   * re-parse the board and re-derive an outline — a second account of where the board is.
   */
  boardBounds: { minX: number; minY: number; maxX: number; maxY: number };
  linkedModelCount: number;
  proceduralFallbackCount: number;
  unsupportedModelCount: number;
}

const BOARD_MATERIAL: MaterialDef = {
  preset: "custom",
  color: "#17613a",
  metalness: 0.02,
  roughness: 0.44,
  envIntensity: 0.72,
};

const MASK_MATERIAL: MaterialDef = {
  preset: "custom",
  color: "#17613a",
  metalness: 0.02,
  roughness: 0.32,
  envIntensity: 0.82,
  opacity: 0.9,
};

const COPPER_MATERIAL: MaterialDef = {
  preset: "copper",
  color: "#d1aa56",
  metalness: 0.86,
  roughness: 0.27,
  envIntensity: 1,
};

const SILK_MATERIAL: MaterialDef = {
  preset: "custom",
  color: "#f0eee7",
  metalness: 0,
  roughness: 0.58,
  envIntensity: 0.62,
};

const DRILL_MATERIAL: MaterialDef = {
  preset: "custom",
  color: "#101214",
  metalness: 0.04,
  roughness: 0.78,
  envIntensity: 0.2,
};

function stableId(prefix: string, seed: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index++) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  const slug = seed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return `${prefix}_${slug || "item"}_${(hash >>> 0).toString(36)}`;
}

function xyz(node: SList | undefined, fallback: Vec3): Vec3 {
  const value = node ? child(node, "xyz") : undefined;
  if (!value) return fallback;
  const parsed = [1, 2, 3].map((index) => Number(atomVal(value.items[index])));
  return parsed.every(Number.isFinite) ? (parsed as Vec3) : fallback;
}

export function modelImporterForSource(source: string): ThreeDModelImporter | null {
  const clean = source.trim().split(/[?#]/, 1)[0]?.toLowerCase() ?? "";
  if (/\.3d\.[jt]sx$/.test(clean)) return "3d";
  if (clean.endsWith(".step") || clean.endsWith(".stp")) return "step";
  if (clean.endsWith(".iges") || clean.endsWith(".igs")) return "iges";
  if (clean.endsWith(".wrl") || clean.endsWith(".vrml")) return "wrl";
  if (clean.endsWith(".glb")) return "glb";
  if (clean.endsWith(".gltf")) return "gltf";
  if (clean.endsWith(".obj")) return "obj";
  if (clean.endsWith(".stl")) return "stl";
  return null;
}

function modelTransform(node: SList): PcbModelTransform {
  return {
    // Older KiCad footprints called this field `at`; modern files use `offset`.
    offset: xyz(child(node, "offset") ?? child(node, "at"), [0, 0, 0]),
    rotationDegrees: xyz(child(node, "rotate"), [0, 0, 0]),
    scale: xyz(child(node, "scale"), [1, 1, 1]),
  };
}

export function footprintModelReferences(footprint: FootprintView): PcbModelReference[] {
  return modelForms(footprint.foreign)
    .map((node): PcbModelReference | null => {
      const source = atomVal(node.items[1])?.trim() ?? "";
      if (!source) return null;
      return {
        footprintUuid: footprint.uuid,
        footprintRef: footprint.ref,
        footprintLibraryId: footprint.libId,
        side: footprint.layer === "B.Cu" ? "bottom" : "top",
        source,
        importer: modelImporterForSource(source),
        transform: modelTransform(node),
      };
    })
    .filter((model): model is PcbModelReference => model !== null);
}

type Quaternion = [number, number, number, number];

function multiplyQuaternion(a: Quaternion, b: Quaternion): Quaternion {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

function axisQuaternion(axis: "x" | "y" | "z", angle: number): Quaternion {
  const half = angle / 2;
  const sine = Math.sin(half);
  if (axis === "x") return [sine, 0, 0, Math.cos(half)];
  if (axis === "y") return [0, sine, 0, Math.cos(half)];
  return [0, 0, sine, Math.cos(half)];
}

function eulerQuaternion([x, y, z]: Vec3): Quaternion {
  return multiplyQuaternion(
    multiplyQuaternion(axisQuaternion("z", z), axisQuaternion("y", y)),
    axisQuaternion("x", x),
  );
}

function rotateVector(vector: Vec3, quaternion: Quaternion): Vec3 {
  const [x, y, z] = vector;
  const [qx, qy, qz, qw] = quaternion;
  const ix = qw * x + qy * z - qz * y;
  const iy = qw * y + qz * x - qx * z;
  const iz = qw * z + qx * y - qy * x;
  const iw = -qx * x - qy * y - qz * z;
  return [
    ix * qw + iw * -qx + iy * -qz - iz * -qy,
    iy * qw + iw * -qy + iz * -qx - ix * -qz,
    iz * qw + iw * -qz + ix * -qy - iy * -qx,
  ];
}

function componentPlacement(
  footprint: FootprintView,
  model: PcbModelReference,
  surfaces: { top: number; bottom: number },
): Placement & { scaleXYZ?: Vec3 } {
  const radians = Math.PI / 180;
  const boardRotation = axisQuaternion("z", -footprint.rot * radians);
  // Bottom-side parts face away from the substrate while keeping the board's
  // world coordinate system Z-up.
  const sideRotation =
    footprint.layer === "B.Cu"
      ? multiplyQuaternion(boardRotation, axisQuaternion("x", Math.PI))
      : boardRotation;
  // C = diag(1,-1,1) maps KiCad's Y-down coordinates to the 3D document's Y-up world.
  // C*R*C changes Euler signs to [-x,+y,-z].
  const modelRotation = eulerQuaternion([
    -model.transform.rotationDegrees[0] * radians,
    model.transform.rotationDegrees[1] * radians,
    -model.transform.rotationDegrees[2] * radians,
  ]);
  const localOffset: Vec3 = [
    model.transform.offset[0],
    -model.transform.offset[1],
    model.transform.offset[2],
  ];
  const rotatedOffset = rotateVector(localOffset, sideRotation);
  const scale = model.transform.scale;
  const uniform =
    Math.abs(scale[0] - scale[1]) < 1e-9 && Math.abs(scale[1] - scale[2]) < 1e-9 ? scale[0] : 1;
  return {
    position: [
      footprint.at.x + rotatedOffset[0],
      -footprint.at.y + rotatedOffset[1],
      (footprint.layer === "B.Cu" ? surfaces.bottom : surfaces.top) + rotatedOffset[2],
    ],
    quaternion: multiplyQuaternion(sideRotation, modelRotation),
    scale: uniform,
    ...(uniform === 1 && (scale[0] !== 1 || scale[1] !== 1 || scale[2] !== 1)
      ? { scaleXYZ: scale }
      : {}),
  };
}

function unitScaleMm(importer: ThreeDModelImporter): number | undefined {
  // KiCad's legacy VRML convention is 0.1 inch/source-unit. glTF is metres.
  if (importer === "wrl") return 2.54;
  if (importer === "glb" || importer === "gltf") return 1000;
  if (importer === "obj" || importer === "stl") return 1;
  return undefined; // STEP/IGES carry units; a 3D document is already millimetres.
}

function pointInTriangle(point: Pt, a: Pt, b: Pt, c: Pt): boolean {
  const cross = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const ab = cross(a, b, point);
  const bc = cross(b, c, point);
  const ca = cross(c, a, point);
  return ab >= -1e-9 && bc >= -1e-9 && ca >= -1e-9;
}

/** Ear clipping for a simple board outline. */
function triangulate(points: Pt[]): number[] {
  const vertices = points.map((_, index) => index);
  const triangles: number[] = [];
  let guard = points.length * points.length;
  while (vertices.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let index = 0; index < vertices.length; index++) {
      const previous = vertices[(index - 1 + vertices.length) % vertices.length]!;
      const current = vertices[index]!;
      const next = vertices[(index + 1) % vertices.length]!;
      const a = points[previous]!;
      const b = points[current]!;
      const c = points[next]!;
      const convex = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      if (convex <= 1e-9) continue;
      if (
        vertices.some(
          (candidate) =>
            candidate !== previous &&
            candidate !== current &&
            candidate !== next &&
            pointInTriangle(points[candidate]!, a, b, c),
        )
      )
        continue;
      triangles.push(previous, current, next);
      vertices.splice(index, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (vertices.length === 3) triangles.push(vertices[0]!, vertices[1]!, vertices[2]!);
  return triangles;
}

interface MutableMesh {
  positions: number[];
  indices: number[];
}

function appendMesh(target: MutableMesh, source: MutableMesh): void {
  const offset = target.positions.length / 3;
  target.positions.push(...source.positions);
  target.indices.push(...source.indices.map((index) => index + offset));
}

function polygonMesh(rawPoints: Pt[], bottom: number, top: number): MutableMesh {
  let points = rawPoints.map((point) => ({ x: point.x, y: -point.y }));
  if (ringSignedArea(points) < 0) points = points.reverse();
  const face = triangulate(points);
  const positions = points.flatMap((point) => [point.x, point.y, bottom]);
  positions.push(...points.flatMap((point) => [point.x, point.y, top]));
  const count = points.length;
  const indices: number[] = [];
  for (let index = 0; index < face.length; index += 3) {
    const a = face[index]!;
    const b = face[index + 1]!;
    const c = face[index + 2]!;
    indices.push(c, b, a, a + count, b + count, c + count);
  }
  for (let index = 0; index < count; index++) {
    const next = (index + 1) % count;
    indices.push(index, next, next + count, index, next + count, index + count);
  }
  return { positions, indices };
}

function cuboidMesh(center: Vec3, size: Vec3, rotationRadians = 0): MutableMesh {
  const [cx, cy, cz] = center;
  const [sx, sy, sz] = size.map((value) => value / 2) as Vec3;
  const cosine = Math.cos(rotationRadians);
  const sine = Math.sin(rotationRadians);
  const points: Vec3[] = [];
  for (const z of [-sz, sz]) {
    for (const y of [-sy, sy]) {
      for (const x of [-sx, sx]) {
        points.push([cx + x * cosine - y * sine, cy + x * sine + y * cosine, cz + z]);
      }
    }
  }
  return {
    positions: points.flat(),
    indices: [
      0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1,
      3, 7, 1, 7, 5,
    ],
  };
}

function cylinderMesh(
  centerX: number,
  centerY: number,
  bottom: number,
  top: number,
  outerRadius: number,
  innerRadius = 0,
  sides = 24,
): MutableMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  if (outerRadius <= 0 || top <= bottom) return { positions, indices };
  const ringCount = innerRadius > 0 ? 4 : 2;
  for (let ring = 0; ring < ringCount; ring++) {
    const radius = ring < 2 ? outerRadius : innerRadius;
    const z = ring % 2 === 0 ? bottom : top;
    for (let index = 0; index < sides; index++) {
      const angle = (index / sides) * Math.PI * 2;
      positions.push(centerX + Math.cos(angle) * radius, centerY + Math.sin(angle) * radius, z);
    }
  }
  for (let index = 0; index < sides; index++) {
    const next = (index + 1) % sides;
    // Outer wall.
    indices.push(index, next, sides + next, index, sides + next, sides + index);
    if (innerRadius > 0) {
      const innerBottom = sides * 2;
      const innerTop = sides * 3;
      // Inner wall faces the opposite way.
      indices.push(
        innerBottom + index,
        innerTop + next,
        innerBottom + next,
        innerBottom + index,
        innerTop + index,
        innerTop + next,
      );
      // Annular top and bottom faces.
      indices.push(
        sides + index,
        sides + next,
        innerTop + next,
        sides + index,
        innerTop + next,
        innerTop + index,
        index,
        innerBottom + next,
        next,
        index,
        innerBottom + index,
        innerBottom + next,
      );
    }
  }
  if (innerRadius <= 0) {
    const bottomCenter = positions.length / 3;
    positions.push(centerX, centerY, bottom);
    const topCenter = positions.length / 3;
    positions.push(centerX, centerY, top);
    for (let index = 0; index < sides; index++) {
      const next = (index + 1) % sides;
      indices.push(bottomCenter, next, index, topCenter, sides + index, sides + next);
    }
  }
  return { positions, indices };
}

function capsuleMesh(start: Pt, end: Pt, width: number, bottom: number, top: number): MutableMesh {
  const target: MutableMesh = { positions: [], indices: [] };
  const x1 = start.x;
  const y1 = -start.y;
  const x2 = end.x;
  const y2 = -end.y;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) {
    appendMesh(target, cylinderMesh(x1, y1, bottom, top, width / 2));
    return target;
  }
  appendMesh(
    target,
    cuboidMesh(
      [(x1 + x2) / 2, (y1 + y2) / 2, (bottom + top) / 2],
      [length, width, top - bottom],
      Math.atan2(dy, dx),
    ),
  );
  appendMesh(target, cylinderMesh(x1, y1, bottom, top, width / 2));
  appendMesh(target, cylinderMesh(x2, y2, bottom, top, width / 2));
  return target;
}

function extrudedPolygonFeature(
  id: string,
  name: string,
  rawPoints: Pt[],
  bottom: number,
  top: number,
): MeshBodyFeature {
  return { id, name, type: "meshBody", ...polygonMesh(rawPoints, bottom, top) };
}

function boxFeature(
  id: string,
  name: string,
  center: Vec3,
  size: Vec3,
  rotationRadians: number,
): MeshBodyFeature {
  return { id, name, type: "meshBody", ...cuboidMesh(center, size, rotationRadians) };
}

function fallbackFeature(
  footprint: FootprintView,
  surfaces: { top: number; bottom: number },
): MeshBodyFeature | null {
  const body = packageBody(footprint);
  if (!body) return null;
  const base = body.top ? surfaces.top : surfaces.bottom - body.height;
  return boxFeature(
    stableId("eda_fallback", footprint.uuid || `${footprint.ref}:${footprint.libId}`),
    `${footprint.ref || footprint.libId} generated package`,
    [body.cx, -body.cy, base + body.height / 2],
    [body.w, body.h, body.height],
    (body.rotDeg * Math.PI) / 180,
  );
}

/**
 * The board's outline, in the BOARD's frame — `boardProfile`'s one reading of Edge.Cuts, turned back
 * because every mesh here flips y itself (`polygonMesh`). The STEP assembly reads the same profile,
 * so the substrate, the masks and the STEP are one shape.
 */
function outlineForDocument(doc: BoardView): Pt[] {
  return loopPolygon(boardProfile(doc).outer).map((point) => ({ x: point.x, y: -point.y }));
}

function graphicSegments(graphic: GraphicView): [Pt, Pt][] {
  if (graphic.kind === "line") return [[graphic.points[0], graphic.points[1]]];
  if (graphic.kind === "arc") {
    const points = arcToPolyline(graphic.points[0], graphic.points[1], graphic.points[2]);
    return points.slice(0, -1).map((point, index) => [point, points[index + 1]!] as [Pt, Pt]);
  }
  if (graphic.kind === "rect") {
    const [a, b] = graphic.points;
    const points = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
    return points.map((point, index) => [point, points[(index + 1) % points.length]!] as [Pt, Pt]);
  }
  if (graphic.kind === "circle") {
    const [centre, rim] = graphic.points;
    const radius = dist(centre, rim);
    const points = Array.from({ length: 48 }, (_, index) => {
      const angle = (index / 48) * Math.PI * 2;
      return {
        x: centre.x + Math.cos(angle) * radius,
        y: centre.y + Math.sin(angle) * radius,
      };
    });
    return points.map((point, index) => [point, points[(index + 1) % points.length]!] as [Pt, Pt]);
  }
  const ring = graphic.points;
  if (ring.length < 2) return [];
  const segments = ring.slice(0, -1).map((point, index) => [point, ring[index + 1]!] as [Pt, Pt]);
  if (ring.length > 2) segments.push([ring[ring.length - 1]!, ring[0]!]);
  return segments;
}

function meshFeature(id: string, name: string, mesh: MutableMesh): MeshBodyFeature | null {
  if (mesh.positions.length < 9 || mesh.indices.length < 3) return null;
  return { id, name, type: "meshBody", ...mesh };
}

function appendPad(
  target: MutableMesh,
  profile: ReturnType<typeof derivePadRenderProfile>,
  bottom: number,
  top: number,
): void {
  if (profile.shape === "circle") {
    appendMesh(target, cylinderMesh(profile.cx, profile.cy, bottom, top, profile.width / 2));
    return;
  }
  if (profile.shape === "oval") {
    const major = Math.max(profile.width, profile.height);
    const minor = Math.min(profile.width, profile.height);
    const alongX = profile.width >= profile.height;
    const halfStraight = Math.max(0, (major - minor) / 2);
    const angle = profile.rotation + (alongX ? 0 : Math.PI / 2);
    appendMesh(
      target,
      cuboidMesh(
        [profile.cx, profile.cy, (bottom + top) / 2],
        [Math.max(major - minor, 0.001), minor, top - bottom],
        angle,
      ),
    );
    const dx = Math.cos(angle) * halfStraight;
    const dy = Math.sin(angle) * halfStraight;
    appendMesh(target, cylinderMesh(profile.cx - dx, profile.cy - dy, bottom, top, minor / 2));
    appendMesh(target, cylinderMesh(profile.cx + dx, profile.cy + dy, bottom, top, minor / 2));
    return;
  }
  appendMesh(
    target,
    cuboidMesh(
      [profile.cx, profile.cy, (bottom + top) / 2],
      [profile.width, profile.height, top - bottom],
      profile.rotation,
    ),
  );
}

/**
 * THE LAYER TAG DOOR, held open for the whole projection.
 *
 * Membership is written in the same step that authors the feature ({@link addFeature}), never by a
 * later sweep over the geometry — a tag group that is only correct after a rebuild is a cache that
 * reads as fresh. `taggable` is the set of layer names the STACK declares a group for; a layer this
 * board draws on but the stackup omits is recorded in `untagged` and reported, not skipped quietly.
 */
class LayerTags {
  readonly untagged = new Set<string>();
  private constructor(
    readonly stack: LayerStack,
    private readonly taggable: ReadonlySet<string>,
  ) {}

  static from(stack: LayerStack): LayerTags {
    return new LayerTags(
      stack,
      new Set(
        derivedLayers(stack)
          .filter((layer) => !!layer.groupId)
          .map((layer) => layer.name),
      ),
    );
  }

  apply(document: ThreeDDocument, layerName: string, featureId: string): void {
    if (!this.taggable.has(layerName)) {
      this.untagged.add(layerName);
      return;
    }
    document.semanticVisibility = assignFeatureToLayer(
      document,
      this.stack,
      layerName,
      featureId,
    ).semanticVisibility;
  }
}

/** Domain geometry only; every emitted surface is an ordinary 3D mesh body. */
function addBoardStack(
  document: ThreeDDocument,
  pcb: BoardView,
  stack: BoardLayerStack,
  boardColor: string,
  tags: LayerTags | null,
): void {
  const outline = outlineForDocument(pcb);
  addFeature(
    document,
    extrudedPolygonFeature("eda_board_substrate", "PCB substrate", outline, 0, stack.thickness),
    { ...BOARD_MATERIAL, color: boardColor },
  );

  const bottomMaskBottom = stack.bottomMaskZ - stack.bottomMaskThickness / 2;
  const bottomMaskTop = stack.bottomMaskZ + stack.bottomMaskThickness / 2;
  const topMaskBottom = stack.topMaskZ - stack.topMaskThickness / 2;
  const topMaskTop = stack.topMaskZ + stack.topMaskThickness / 2;
  if (stack.bottomMaskThickness > 0)
    addFeature(
      document,
      extrudedPolygonFeature(
        "eda_bottom_mask",
        "Bottom solder mask",
        outline,
        bottomMaskBottom,
        bottomMaskTop,
      ),
      { ...MASK_MATERIAL, color: boardColor },
      { tags, layer: "B.Mask" },
    );
  if (stack.topMaskThickness > 0)
    addFeature(
      document,
      extrudedPolygonFeature("eda_top_mask", "Top solder mask", outline, topMaskBottom, topMaskTop),
      { ...MASK_MATERIAL, color: boardColor },
      { tags, layer: "F.Mask" },
    );

  const topCopper: MutableMesh = { positions: [], indices: [] };
  const bottomCopper: MutableMesh = { positions: [], indices: [] };
  const copperBottomTop = stack.bottomCopperZ + stack.bottomCopperThickness / 2;
  const copperBottomBottom = stack.bottomCopperZ - stack.bottomCopperThickness / 2;
  const copperTopTop = stack.topCopperZ + stack.topCopperThickness / 2;
  const copperTopBottom = stack.topCopperZ - stack.topCopperThickness / 2;

  // TRACKS, ARCS, VIAS AND ZONES ARE NOT DRAWN HERE ANY MORE.
  //
  // They were: welded into one merged mesh per layer, so the document held a body called "Top copper"
  // and no body that was a trace. They are CONDUCTOR FEATURES now — see `addConductors` below and
  // `model/conductor-lowering.ts` — and the rebuild builds one ordinary body per conductor, with the
  // copper material and the electrical properties on it. What is left in these two meshes is the pad
  // copper, which belongs to the footprints that declare it.
  const drillMesh: MutableMesh = { positions: [], indices: [] };
  const barrelMesh: MutableMesh = { positions: [], indices: [] };
  for (const footprint of pcb.footprints()) {
    for (const pad of footprint.pads) {
      const profile = derivePadRenderProfile(pad);
      if (profile.top) appendPad(topCopper, profile, copperTopBottom, copperTopTop);
      if (profile.bottom) appendPad(bottomCopper, profile, copperBottomBottom, copperBottomTop);
      if (profile.drillWidth > 0 && profile.drillHeight > 0) {
        const drillRadius = Math.min(profile.drillWidth, profile.drillHeight) / 2;
        appendMesh(
          drillMesh,
          cylinderMesh(
            profile.cx,
            profile.cy,
            bottomMaskBottom - 0.02,
            topMaskTop + 0.02,
            drillRadius,
          ),
        );
        if (profile.plated) {
          appendMesh(
            barrelMesh,
            cylinderMesh(
              profile.cx,
              profile.cy,
              copperBottomBottom,
              copperTopTop,
              drillRadius + 0.04,
              Math.max(0.01, drillRadius),
            ),
          );
        }
      }
    }
  }

  const topCopperFeature = meshFeature("eda_top_copper", "Top copper", topCopper);
  if (topCopperFeature)
    addFeature(document, topCopperFeature, COPPER_MATERIAL, { tags, layer: "F.Cu" });
  const bottomCopperFeature = meshFeature("eda_bottom_copper", "Bottom copper", bottomCopper);
  if (bottomCopperFeature)
    addFeature(document, bottomCopperFeature, COPPER_MATERIAL, { tags, layer: "B.Cu" });
  const barrelFeature = meshFeature("eda_plated_barrels", "Plated barrels", barrelMesh);
  if (barrelFeature) addFeature(document, barrelFeature, COPPER_MATERIAL);
  const drillFeature = meshFeature("eda_drills", "Drills", drillMesh);
  if (drillFeature) addFeature(document, drillFeature, DRILL_MATERIAL);

  const topSilk: MutableMesh = { positions: [], indices: [] };
  const bottomSilk: MutableMesh = { positions: [], indices: [] };
  for (const graphic of [...pcb.graphics(), ...pcb.footprintGraphics()]) {
    if (graphic.layer !== "F.SilkS" && graphic.layer !== "B.SilkS") continue;
    const target = graphic.layer === "B.SilkS" ? bottomSilk : topSilk;
    const center = graphic.layer === "B.SilkS" ? bottomMaskBottom - 0.012 : topMaskTop + 0.012;
    for (const [start, end] of graphicSegments(graphic)) {
      appendMesh(
        target,
        capsuleMesh(start, end, Math.max(graphic.widthMm, 0.08), center - 0.006, center + 0.006),
      );
    }
  }
  const topSilkFeature = meshFeature("eda_top_silkscreen", "Top silkscreen", topSilk);
  if (topSilkFeature)
    addFeature(document, topSilkFeature, SILK_MATERIAL, { tags, layer: "F.SilkS" });
  const bottomSilkFeature = meshFeature("eda_bottom_silkscreen", "Bottom silkscreen", bottomSilk);
  if (bottomSilkFeature)
    addFeature(document, bottomSilkFeature, SILK_MATERIAL, { tags, layer: "B.SilkS" });
}

/** What the copper half of the projection could not lower, named rather than dropped. */
export interface ConductorProjection {
  /** Conductor features added to the document, one per piece of copper. */
  featureIds: string[];
  /** Pieces of copper that produced no body, and the sentence saying why. */
  refusals: { conductor: string; reason: string }[];
}

/**
 * THE COPPER, AS CONDUCTOR FEATURES ON THE GENERATED LAYER PLANES.
 *
 * Every conductor in the circuit is lowered by `model/conductor-lowering.ts` — the ONE lowering,
 * which the board simulator uses too, so the viewer and the simulator cannot disagree about what the
 * copper is. The lowering AUTHORS the sketch and the conductor feature into `document`; this walks
 * the result to tag each one onto its layer and to carry every refusal out where a caller can show it.
 *
 * A refusal names copper with invalid geometry or a layer the cross-section does not describe.
 * Circular copper uses the shared analytic centreline and ordinary body ladder. Silently drawing
 * nothing there is how a board looks routed and is not.
 */
function addConductors(
  document: ThreeDDocument,
  circuit: EdaDocument,
  stack: LayerStack,
  planeOf: ReadonlyMap<string, string>,
  tags: LayerTags | null,
): ConductorProjection {
  const out: ConductorProjection = { featureIds: [], refusals: [] };
  for (const lowered of lowerConductors(circuit, { doc: document, planeOf, stack })) {
    if (lowered.refusal !== undefined) {
      out.refusals.push({ conductor: lowered.id, reason: lowered.refusal });
      continue;
    }
    const feature = document.features[lowered.featureId];
    if (!feature) continue;
    out.featureIds.push(lowered.featureId);
    // The presentation list and the layer tag are written the same way every other emitted body's
    // are, through the one door — a body cannot exist here without the layer membership its own
    // construction already knew.
    document.presentation = {
      ...(document.presentation ?? {}),
      order: [...(document.presentation?.order ?? []), lowered.featureId],
    };
    const layer =
      lowered.source.kind === "run" || lowered.source.kind === "arc"
        ? lowered.source.layer
        : lowered.source.layers[0];
    if (tags && layer) tags.apply(document, layer, lowered.featureId);
  }
  return out;
}

function addFeature(
  document: ThreeDDocument,
  feature: Feature,
  material?: MaterialDef,
  tag?: { tags: LayerTags | null; layer: string },
): void {
  document.features[feature.id] = feature;
  // THE TAG IS WRITTEN HERE, at the one door every emitted body goes through, so a body can never
  // exist in this document without the layer membership its own construction already knew.
  if (tag?.tags) tag.tags.apply(document, tag.layer, feature.id);
  // The LIST is a view preference, and a board is authored in the order it reads best: the stack,
  // then the copper, then the silkscreen, then the placed parts. Nothing about the rebuild depends on
  // it — every feature here is an independent mesh with no edge to another, which is exactly the case
  // a timeline used to invent an order for.
  document.presentation = {
    ...(document.presentation ?? {}),
    order: [...(document.presentation?.order ?? []), feature.id],
  };
  if (material) {
    const meta: BodyMeta = { name: feature.name, material };
    document.bodyMeta[`mesh_${feature.id}`] = meta;
    document.bodyMeta[feature.id] = meta;
  }
}

/**
 * THE PLACEMENT FEATURE A FOOTPRINT PRODUCES — its pads, its layer planes, and the schematic part it
 * declares it realises.
 *
 * ── WHY THIS IS A FEATURE OF ITS OWN AND NOT THE LINKED MODEL ───────────────────────────────────────
 *
 * `linkedPartFeature`'s placement is the MODEL's: `componentPlacement` folds the `(model …)` record's
 * own offset, rotation and scale into it, so a KiCad WRL rotated 90° about X sits correctly as a body
 * and is nowhere near the plane the copper is in. A footprint pad has two coordinates and only means
 * something in the plane it was drawn for — `terminals.ts` refuses a placement whose local Z is off the
 * layer normal, and it is RIGHT to. So the pads belong to the placement of the COMPONENT, which is a
 * different pose from the placement of any one of its models, and a footprint with two models would
 * otherwise have to pick one of them to carry the copper.
 *
 * ── WHY THE POSE IS THE FOOTPRINT'S OWN, AND THE PADS ARE IN THE PART FRAME ────────────────────────
 *
 * IT USED TO BE THE IDENTITY, with the pads carried in ABSOLUTE board coordinates, and that was the
 * root of eight separate defects a verifier measured on `interf_u.kicad_pcb`:
 *
 *   • every mate on a real board was `u = 0, v = 0, rotationDeg = 0` — one distinct triple across 24
 *     parts — so the mate PARAMETER was a displacement from wherever the part happened to be, not the
 *     position the clause "the optimizer's output IS mate parameters" is about;
 *   • the rotation degree of freedom spun the part about the BOARD origin rather than its own, so a
 *     drag could translate and could not turn;
 *   • `courtyardOffset` had to be the part's whole position, which is why an autoplacement run on a
 *     finished layout invented 9060.8 mm² of overlap;
 *   • and there was no way to write a mate parameter BACK into the `.kicad_pcb`, because `(at x y
 *     rot)` is a position and the mate held a delta.
 *
 * So the placement is the footprint's own pose: `[at.x, -at.y, <its layer plane's elevation>]` with a
 * quaternion of `rot` degrees CCW about +Z, and the pads are `[local.x, -local.y]` in the part's frame.
 *
 * THAT THE TWO ACCOUNTS STILL AGREE IS AN IDENTITY, NOT A HOPE. The board projection computes a pad's
 * absolute position as `fpAt + rotate(local, fpAt.rot)`, and `lib/core/geometry.ts`'s `rotate` uses
 * `r = -deg` — clockwise in y-down data, i.e. counter-clockwise on screen. Mapping to the document's
 * y-up world (X, Y) = (x, -y) turns that into `R_world(+rot) · (local.x, -local.y) + (at.x, -at.y)`,
 * which is exactly what `placementApply` computes for the placement below. `board-3d-bridge.test.ts`
 * asserts the equality over EVERY pad of the real board rather than over a fixture, because an
 * identity that holds on a symmetric 0805 at the origin holds for the wrong reason.
 *
 * The z is the layer plane's elevation so that entering PCB mode MOVES NOTHING: `projectPoseOntoPlane`
 * reads (u, v) off the pose and `planarPlacement` puts the part back on the plane, so minting at z = 0
 * and letting the mate lift it would have carried every model body up with it once bodies started
 * following their component.
 *
 * The (u,v) of every generated layer plane is world (x, -y): `generateLayerPlanes` offsets `plane_xy`
 * along its normal, so u = +X and v = n x u = +Y, and KiCad's y-down becomes the document's y-up.
 */
function footprintPlacementFeature(
  footprint: FootprintView,
  part: EdaPart,
  planeOf: ReadonlyMap<string, string>,
  elevationOf: (layer: string) => number | undefined,
): { feature: ExternalPartRef } | { refusal: string } {
  const copper = [...planeOf.keys()];
  const pads: FootprintPad[] = [];
  const used = new Set<string>();
  for (const pad of footprint.pads) {
    // `*.Cu` is KiCad for "every copper layer" — a through-hole pad. It becomes ONE pad per layer
    // under ONE terminal, which is exactly what `ratsnest.ts` calls a single intent terminal.
    const layers = pad.layers.flatMap((name) =>
      name === "*.Cu" ? copper : copper.includes(name) ? [name] : [],
    );
    if (layers.length === 0) continue;
    for (const layer of new Set(layers)) {
      used.add(layer);
      pads.push({
        terminal: pad.number,
        layer,
        at: [pad.local.x, -pad.local.y],
        size: [pad.size.w, pad.size.h],
      });
    }
  }
  if (pads.length === 0)
    return {
      refusal:
        `"${footprint.ref || footprint.libId}" has no pad on any copper layer this board's ` +
        `cross-section declares (${copper.join(", ") || "none"}), so it produces no terminal and ` +
        `nothing can bind to it. A placement minted with no pads would read as a part whose net is ` +
        `already routed.`,
    };
  const layers: CopperLayerRef[] = [...used]
    .sort()
    .map((name) => ({ name, plane: planeOf.get(name)! }));
  const compFootprint: ComponentFootprint = {
    libId: footprint.libId,
    pads,
    layers,
    // THE CORRESPONDENCE, DECLARED. The circuit part NODE id, not the reference designator — see
    // `ComponentFootprint.part`'s own docblock for why a name match across two files is the same
    // class of mistake as deriving connectivity from pin-tip coincidence.
    part: part.node.id,
  };
  // THE LAYER THE MATE WILL HOLD IT ON is the one the first pad names, which is the same choice
  // `model/pcb-mode.ts`'s `footprintLayer` makes over the same array in the same order. Asking a
  // different question here would mint the part one plane away from where entering the mode puts it.
  const elevation = elevationOf(pads[0]!.layer);
  if (elevation === undefined)
    return {
      refusal:
        `"${footprint.ref || footprint.libId}" has its first pad on copper layer "${pads[0]!.layer}", ` +
        `whose datum plane this projection generated no elevation for. A placement minted at a guessed ` +
        `z sits one foil thickness off the copper tagged onto the same layer and looks right.`,
    };
  return {
    feature: {
      id: stableId("eda_placement", footprint.uuid || `${footprint.ref}:${footprint.libId}`),
      name: `${footprint.ref || footprint.libId} placement`,
      type: "externalPart",
      placement: {
        position: [footprint.at.x, -footprint.at.y, elevation],
        quaternion: axisQuaternion("z", (footprint.rot * Math.PI) / 180),
        scale: 1,
      },
      operation: "new",
      footprint: compFootprint,
    },
  };
}

/**
 * DECLARE A BODY AS BELONGING TO ITS COMPONENT — the relation, and the offset, together.
 *
 * The body's WORLD pose is already computed (`componentPlacement` folds the `(model …)` record's own
 * offset, rotation and scale into it, and `fallbackFeature` builds a box where the package sits). This
 * states that same pose in the COMPONENT'S frame and leaves `placement` at the identical world value,
 * so nothing renders differently on the first frame — and every frame after, `applyPlanarMates`
 * re-derives `placement` from `component ∘ localPlacement`, so the body follows the mate.
 *
 * Half a declaration is refused rather than guessed: `unheldComponents` reports `dangling-body` for a
 * body that names a component and states no offset. So both fields are written here or neither is.
 */
function withComponentFrame<T extends ExternalPartRef | null>(
  body: T,
  component: ExternalPartRef | null,
): T {
  if (!body || !component) return body;
  return {
    ...body,
    component: component.id,
    localPlacement: placementCompose(placementInverse(component.placement), body.placement),
  };
}

function linkedPartFeature(
  footprint: FootprintView,
  model: PcbModelReference,
  index: number,
  surfaces: { top: number; bottom: number },
  resolved: ResolvedPcbModel | null | undefined,
): ExternalPartRef {
  const id = stableId("eda_model", `${footprint.uuid || footprint.ref}:${index}:${model.source}`);
  const normalizedScale = unitScaleMm(model.importer!);
  return {
    id,
    name: `${footprint.ref || footprint.libId} · ${model.source.split(/[\\/]/).pop()}`,
    type: "externalPart",
    fileId: resolved?.fileId,
    fileName: resolved?.fileName ?? model.source,
    importer: model.importer!,
    placement: componentPlacement(footprint, model, surfaces),
    operation: "new",
    ...(normalizedScale === undefined ? {} : { unitScaleMm: normalizedScale }),
  };
}

/**
 * PAIR EACH PROJECTED FOOTPRINT WITH THE CIRCUIT PART IT CAME FROM, by the part node id the
 * projection gives it, and refuse a pairing that has to be guessed at.
 *
 * It is CHECKED against the reference designator all the same: a wrong correspondence is SILENT.
 * Every net through a mis-paired part would be diffed against the wrong copper, the crosshairs would
 * land on somebody else's pads, and the board would look routed. The designator is used here to
 * FALSIFY a pairing — never to make one, which is the reference-designator match
 * `ComponentFootprint.part` exists to remove.
 */
export function pairFootprintsWithParts(
  footprints: readonly FootprintView[],
  parts: readonly EdaPart[],
): [FootprintView, EdaPart][] {
  const byId = new Map(parts.map((part) => [part.node.id, part]));
  return footprints.map((footprint) => {
    const part = byId.get(footprint.id);
    if (!part)
      throw new Error(
        `footprint "${footprint.id}" (${footprint.ref || footprint.libId}) names no part node in this ` +
          `circuit. The board projection derives a footprint FROM a part, so a footprint whose part is ` +
          `missing means the two are no longer views of one document, and matching it by reference ` +
          `designator here would be the name match this model exists to remove.`,
      );
    if ((footprint.ref || "") !== (part.params.ref || ""))
      throw new Error(
        `footprint "${footprint.id}" reads as "${footprint.ref}" where the part node of that id is ` +
          `"${part.params.ref}". One of them is stale; a projection cannot pick.`,
      );
    return [footprint, part];
  });
}

export function projectPcbToThreeD(
  circuit: EdaDocument,
  options: PcbToThreeDOptions = {},
): PcbThreeDProjection {
  // THE GRAPH IS THE SOURCE OF TRUTH, and it is READ here — not exported to text and re-parsed. A
  // caller holding only `.kicad_pcb` text imports it first (`importKicad`), which is the same door
  // every other KiCad input goes through.
  if (!boardParams(circuit)) {
    throw new Error(
      "this circuit has no board, so there is no mechanical view to project. A schematic-only " +
        "document is a real state; a board invented for it would place every part at an origin " +
        "nobody chose.",
    );
  }
  const pcb = projectBoard(circuit);
  // The id is a fingerprint of the DOCUMENT's substance, which is what it was always trying to be: it
  // hashed the emitted `.kicad_pcb` text, so it moved whenever the exporter's formatting did and it
  // could not be computed at all for a board the exporter refuses.
  const documentId =
    options.documentId ??
    stableId("eda_3d", `${options.name ?? "PCB"}:${circuitSubstance(circuit)}`);
  const document: ThreeDDocument = {
    id: documentId,
    name: options.name ?? "PCB assembly",
    units: "mm",
    planes: {
      plane_xy: {
        id: "plane_xy",
        name: "Board (XY)",
        origin: [0, 0, 0],
        normal: [0, 0, 1],
        xAxis: [1, 0, 0],
        builtin: "XY",
      },
    },
    features: {},
    presentation: { order: [] },
    parameters: {},
    bodyMeta: {},
    isAssembly: true,
    assembly: { mates: [] },
  };

  // ── THE LAYER STACK BECOMES PLANES AND TAGS, BEFORE ANY BODY IS AUTHORED ────────────────────────
  //
  // The order matters: the groups must exist before the first body that belongs to one is added,
  // because that body is tagged in the same step it is created.
  //
  // WHERE THE CROSS-SECTION SITS IN THIS DOCUMENT IS ARITHMETIC, NOT A SENTENCE. `plane_xy` is the
  // builtin XY plane, which in this projection is the bottom of the substrate slab and NOT the datum
  // conductor's bottom face — the bottom copper hangs below it, spanning `-copperThickness .. 0`.
  // That gap used to be papered over by a comment declaring what `plane_xy` "means", which is how
  // every generated plane came to sit one foil thickness off the copper tagged onto the same layer.
  // `datumOffsetMm` states it instead, computed from the SAME `render` values the meshes are built
  // from, so the datum conductor's plane is coplanar with the bottom copper's bottom face by
  // construction rather than by agreement.
  //
  // The declared stack owns pad and trace elevations alike. A board without a usable stack keeps
  // its nominal preview and explicit layer/conductor refusals; no trace plane is invented.
  let render = deriveBoardLayerStack(pcb.thickness);
  const declaredStack = stackOf(circuit);
  let renderRefusal: string | null = null;
  if (declaredStack) {
    try {
      derivedLayers(declaredStack); // validate before choosing a render cross-section
      render = deriveBoardLayerStack(pcb.thickness, declaredStack);
    } catch (error) {
      if (!(error instanceof LayerStackRefusal)) throw error;
      renderRefusal = error.message;
    }
  }
  const datumOffsetMm = render.bottomCopperZ - render.bottomCopperThickness / 2;
  const layers: PcbLayerProjection = {
    // THE DOCUMENT'S OWN CROSS-SECTION, read through the board's `stack` input. It used to be
    // re-derived from the `(setup (stackup …))` form the import had ALREADY resolved into an
    // `eda.stack` node — two readings of one cross-section, which is exactly the duplication this
    // file's conversion removes.
    stack: declaredStack,
    planeIds: [],
    groupIds: [],
    untaggedLayers: [],
    refusal: renderRefusal,
    planeOptions: null,
  };
  let tags: LayerTags | null = null;
  if (layers.stack && !layers.refusal) {
    try {
      const generated = generateLayerPlanes(document, layers.stack, {
        base: "plane_xy",
        datumOffsetMm,
      });
      Object.assign(document, generated.doc);
      layers.planeIds = generated.planeIds;
      layers.groupIds = generated.groupIds;
      layers.planeOptions = { base: "plane_xy", datumOffsetMm };
      tags = LayerTags.from(layers.stack);
    } catch (error) {
      // A stack that cannot place its conductors is a REPORTED absence, never a substituted guess:
      // no planes exist, no tags exist, and the reason travels to the surface that asked.
      if (!(error instanceof LayerStackRefusal)) throw error;
      layers.refusal = error.message;
    }
  }

  const surfaces =
    declaredStack && !renderRefusal
      ? {
          top: render.topCopperZ + render.topCopperThickness / 2,
          bottom: render.bottomCopperZ - render.bottomCopperThickness / 2,
        }
      : { top: pcb.thickness, bottom: 0 };
  addBoardStack(document, pcb, render, options.boardColor ?? BOARD_MATERIAL.color, tags);

  // ── THE COPPER ────────────────────────────────────────────────────────────────────────────────
  //
  // After the planes exist and before anything reads the body set: a conductor is drawn ON a layer
  // plane, so the plane has to be there, and it has to be RESOLVED — `generateLayerPlanes` authors
  // datum-plane FEATURES, while a conductor resolves its layer through `doc.planes`.
  let conductors: ConductorProjection = { featureIds: [], refusals: [] };
  if (layers.stack && !layers.refusal) {
    Object.assign(document, withResolvedDatumPlanes(document));
    conductors = addConductors(document, circuit, layers.stack, layerPlaneMap(layers.stack), tags);
  } else if (readConductors(circuit).length > 0) {
    // Copper with no cross-section has no elevation and no thickness. That is an ABSENCE, reported
    // by name — the same rule the planes themselves follow — and never a foil weight invented here.
    conductors = {
      featureIds: [],
      refusals: readConductors(circuit).map((c) => ({
        conductor: c.node.id,
        reason:
          layers.refusal ??
          "this board states no cross-section, so its copper has no elevation and no finished " +
            "thickness. No conductor body is derivable until one is authored.",
      })),
    };
  }

  let linkedModelCount = 0;
  let proceduralFallbackCount = 0;
  let unsupportedModelCount = 0;
  const components: PcbThreeDComponent[] = [];
  const includeFallbacks = options.includeProceduralFallbacks !== false;

  const paired = pairFootprintsWithParts(pcb.footprints(), readParts(circuit));
  const padProjection: PcbPadProjection = { featureIds: [], refusals: [] };
  // A PART THAT IS NOT ON THE BOARD IS REPORTED, not dropped (`exportKicadPcb` throws on an unplaced
  // part). A mechanical view of the parts that ARE down is a useful, true answer.
  for (const ref of pcb.unplaced) {
    padProjection.refusals.push({
      footprint: ref,
      reason:
        `"${ref}" has not been placed on the board, so it has no position to project. The circuit ` +
        `keeps the part either way; place it in the PCB view and it appears here.`,
    });
  }
  const planeOfLayer = layers.stack && !layers.refusal ? layerPlaneMap(layers.stack) : null;
  // WHERE EACH COPPER LAYER'S PLANE ACTUALLY IS, read off the planes `withResolvedDatumPlanes` just
  // materialised above rather than recomputed from the stack. Two derivations of one elevation is how
  // a placement lands a foil thickness away from its own copper and looks right.
  const elevationOf = (layer: string): number | undefined => {
    const planeId = planeOfLayer?.get(layer);
    const plane = planeId ? document.planes?.[planeId] : undefined;
    return plane?.origin[2];
  };

  for (const [footprint, part] of paired) {
    /**
     * THE PLACEMENT THIS FOOTPRINT'S BODIES BELONG TO, once it exists.
     *
     * A placed component is ONE thing with TWO kinds of feature — the placement carrying the pads and
     * the model bodies the user sees — and they were siblings with no relation. Measured consequence:
     * moving a mate parameter moved C1's pad 5 mm and left C1's body where it was, while
     * `unheldComponents` reported the document clean. `ExternalPartRef.component` +
     * `localPlacement` is that relation, and `applyPlanarMates` derives every body from it.
     *
     * `null` when the placement REFUSED (a footprint with no copper pad, a logo): its bodies then
     * declare no component, are not derived from anything, and are reported as mechanical rather than
     * silently held to a frame that does not exist.
     */
    let componentOf: ExternalPartRef | null = null;
    if (!planeOfLayer) {
      padProjection.refusals.push({
        footprint: footprint.ref || footprint.libId,
        reason:
          layers.refusal ??
          "this board states no cross-section, so its copper layers have no datum planes and a pad " +
            "has no plane to be a point in. No terminal is derivable until one is authored.",
      });
    } else {
      const placement = footprintPlacementFeature(footprint, part, planeOfLayer, elevationOf);
      if ("refusal" in placement)
        padProjection.refusals.push({
          footprint: footprint.ref || footprint.libId,
          reason: placement.refusal,
        });
      else {
        addFeature(document, placement.feature);
        padProjection.featureIds.push(placement.feature.id);
        componentOf = placement.feature;
      }
    }
    const models = footprintModelReferences(footprint);
    const supported = models.filter(
      (model): model is PcbModelReference & { importer: ThreeDModelImporter } =>
        model.importer !== null,
    );
    unsupportedModelCount += models.length - supported.length;
    const featureIds: string[] = [];

    for (const [index, model] of supported.entries()) {
      const linked = withComponentFrame(
        linkedPartFeature(
          footprint,
          model,
          index,
          surfaces,
          options.resolveModel?.(model, footprint),
        ),
        componentOf,
      );
      addFeature(document, linked);
      featureIds.push(linked.id);
      linkedModelCount++;
    }

    let representation: PcbThreeDComponent["representation"] =
      supported.length > 0 ? "linked" : "omitted";
    if (supported.length === 0 && includeFallbacks) {
      // A PROCEDURAL BODY CANNOT FOLLOW ITS COMPONENT, AND SAYING SO IS THE POINT. `fallbackFeature`
      // returns a `meshBody`, whose vertices are baked in WORLD coordinates and which carries no
      // `placement` at all — so there is no frame to express it in and `withComponentFrame` would have
      // nothing to compose. It is counted as `proceduralFallbackCount` and reported by the surface;
      // giving it a `component` it could not honour would be the nearest fit this arc exists to refuse.
      const fallback = fallbackFeature(footprint, surfaces);
      if (fallback) {
        const body = packageBody(footprint);
        addFeature(document, fallback, {
          preset: "custom",
          color: body ? `#${body.color.toString(16).padStart(6, "0")}` : "#202225",
          metalness: body?.metalness ?? 0.04,
          roughness: body?.roughness ?? 0.45,
          envIntensity: 0.68,
        });
        featureIds.push(fallback.id);
        proceduralFallbackCount++;
        representation = "procedural";
      }
    }

    components.push({
      footprintId: footprint.id,
      footprintUuid: footprint.uuid,
      footprintRef: footprint.ref,
      side: footprint.layer === "B.Cu" ? "bottom" : "top",
      placementId: componentOf?.id ?? null,
      featureIds,
      representation,
      modelReferences: models,
    });
  }

  layers.untaggedLayers = [...(tags?.untagged ?? [])].sort();

  // ── THE DECLARED CONDUCTOR TERMINALS, BOUND ────────────────────────────────────────────────────
  //
  // LAST, and it has to be last: a binding names a PAD, and the pads exist only once every placement
  // above has been added. `bindConductorTerminals` resolves the circuit's own `(ref, pin socket)` /
  // `(via node)` declarations into pad ids and goes through `bindTraceEndpoint` — the one writer of a
  // TerminalBinding — so nothing here compares a coordinate. Without it `realisedNets` sees no
  // realisation at all and every net of a fully routed board reads as unrouted.
  const bindings = bindConductorTerminals(document, circuit);
  conductors.refusals.push(...bindings.refusals);

  // ── THE HAND-SOLDERED WIRES, AS RODS ───────────────────────────────────────────────────────────
  //
  // A `<wire>` of the board (a jumper, a bodge wire) is a rod from pad to pad (docs/formats.md § a 3D document's
  // rods): its ends at the placements' pad ports (`<placement>/<pad>`), soldered, leaving along the pad's normal; its
  // shape the wire's points (the board's x, y down, z up from the top copper face), else laid between its pads.
  addWires(document, circuit);

  const outlinePoints = outlineForDocument(pcb);
  return {
    document,
    layers,
    conductors,
    pads: padProjection,
    components,
    boardBounds: {
      minX: Math.min(...outlinePoints.map((p) => p.x)),
      maxX: Math.max(...outlinePoints.map((p) => p.x)),
      minY: Math.min(...outlinePoints.map((p) => -p.y)),
      maxY: Math.max(...outlinePoints.map((p) => -p.y)),
    },
    linkedModelCount,
    proceduralFallbackCount,
    unsupportedModelCount,
  };
}

/** The wire every board `<wire>` names (its material's row): the tables' one hook-up wire. */
export const BOARD_WIRE_MATERIAL = "WIRE-22AWG-SOLID-PVC";

/** Each `eda.wire` of the circuit as a `rod` feature of the projected document (above). A pad no placement has is said. */
function addWires(document: ThreeDDocument, circuit: EdaDocument): void {
  const wires = Object.values(circuit.nodes).filter((n) => n.type === WIRE_NODE_TYPE);
  if (!wires.length) return;
  const partOfRef = new Map(readParts(circuit).map((p) => [p.params.ref, p.node.id]));
  const placementOf = new Map<string, string>();
  let topZ: number | undefined;
  for (const f of Object.values(document.features)) {
    if (f.type !== "externalPart" || !f.footprint?.part) continue;
    placementOf.set(f.footprint.part, f.id);
    for (const l of f.footprint.layers ?? []) if (l.name === "F.Cu" && l.plane && document.planes[l.plane]) topZ = document.planes[l.plane]!.origin[2];
  }
  for (const w of wires) {
    const ends = (["from", "to"] as const).map((k) => {
      const t = w.inputs[k] as { ref: string; number: string };
      const placement = placementOf.get(partOfRef.get(t.ref) ?? "");
      if (!placement) throw new Error(`wire ${w.id}: ${t.ref} is not placed on the board, so the wire has no pad to be soldered to`);
      return { port: `${placement}/${t.number}` };
    });
    const pts = w.inputs.points as [number, number, number][] | undefined;
    const id = `wire_${w.id}`;
    document.features[id] = {
      id,
      type: "rod",
      name: String(w.label && w.label !== "Wire" ? w.label : w.id),
      material: typeof w.inputs.material === "string" ? w.inputs.material : BOARD_WIRE_MATERIAL,
      from: ends[0]!,
      to: ends[1]!,
      ...(pts ? { points: pts.map(([x, y, z]) => [x, -y, (topZ ?? 0) + z] as [number, number, number]) } : { slack: typeof w.inputs.slack === "number" ? w.inputs.slack : 0.15 }),
    } as ThreeDDocument["features"][string];
    document.presentation?.order?.push(id);
  }
}

/** Convenience adapter for consumers that only need the standard 3D document. */
export function pcbToThreeDDocument(
  circuit: EdaDocument,
  options: PcbToThreeDOptions = {},
): ThreeDDocument {
  return projectPcbToThreeD(circuit, options).document;
}
