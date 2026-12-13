// THE OBSERVATION PAYLOAD — everything the editor asks a rebuilt document, computed once, server-side.
//
// ## Why this type exists
//
// The 3D editor's `rebuild()` hands back a LIVE `OccApi` plus integer `ShapeHandle`s into an in-process
// store, and twenty-two files then re-query that kernel lazily: `occ.getFaces(shape)`,
// `occ.faceCenter(face)`, `occ.getEdges(...)`, `occ.vertexPosition(...)`, over and over, on selection,
// on hover, on every annotation, on every rebuild. That is a perfectly good design when the kernel is a
// local object. It is an impossible one when the kernel is 63 MB of WASM we are trying to keep off a
// phone: those calls are SYNCHRONOUS, `rebuild()` is synchronous, and no amount of RPC makes a
// synchronous 90-method interface work across a network.
//
// The way out is not to remote the kernel. It is to notice WHAT those call sites actually ask for:
// almost all of them are QUERIES with small, fixed answers — where is this face's centre, how long is
// this edge, what is this body's volume. The expensive, constructive half of `OccApi` (`makeBox`,
// `extrude`, `fuse`, `fillet`) is only ever called from INSIDE `rebuild()`, which is the thing moving
// to the server. So the client never needs to construct anything; it needs to READ.
//
// This payload is those answers, computed once by whoever ran the rebuild. A client holding it answers
// every query call site synchronously, with no kernel — the same code, the same shapes, the same
// call sites, a different source.
//
// ## What is deliberately NOT here
//
// Anything whose answer is unbounded or query-dependent: exact closest-points between two curved
// surfaces, a boolean interference volume, a STEP export, a 2D projection. Those are a SMALL NAMED SET
// of operations that genuinely need the kernel, and each becomes an explicit request rather than an
// entry in a table that would have to enumerate every pair of entities in advance.
//
// PURE DATA — no kernel, no DOM, no `OccApi` import. That is what lets the same type be produced by the
// headless service and consumed by a browser that has no kernel at all.

import type { FlatPattern2D } from "./sheet-metal";
import type { FrameMemberCut } from "./weldment";
import type { BuildFailure, BuildStatus } from "./build-status";

/** A point or direction. Mirrors `ui/kernel/geom` `Vec3` without importing the kernel tree. */
export type Vec3 = [number, number, number];

/** An axis-aligned bounding box. */
export interface Bounds {
  min: Vec3;
  max: Vec3;
}

/**
 * One face, as everything that asks about a face needs it.
 *
 * `index` is the face's position in the body's own face list, and it is the ONLY identity that travels.
 * `ShapeHandle`s are indices into an in-process store and mean nothing outside the process that minted
 * them; carrying one here would produce a payload that looks addressable and is not.
 */
export interface FaceObservation {
  index: number;
  center: Vec3;
  normal: Vec3;
  area: number;
  /** Surface kind (`plane`, `cylinder`, `sphere`, `cone`, `torus`, `bspline`, …) when the kernel named it. */
  type?: string;
  /**
   * The feature that made this face: the last feature whose run put it on the bodies (the reading `createdBy` uses).
   * Present only when the observation was asked for it (`origins: true`, a semantic diff): it is what names a face
   * across two rebuilds whose index, centre and normal all changed (a chamfer's face that turned).
   */
  madeBy?: string;
  /**
   * The face's own triangles, as a span into the body mesh's index array (in INDEX units, 3 per
   * triangle) — the same `faceGroups` convention the mesh already carries. This is what makes picking a
   * face possible without the kernel: a ray hits a triangle, and the span says which face that was.
   */
  triStart?: number;
  triCount?: number;
  /**
   * THIS FACE'S OWN EDGES, as indices into {@link BodyObservation.edges}.
   *
   * Carried because `occ.getEdges(handle)` in the real kernel means "the edges of THAT shape" — a body
   * handle gives every edge, a FACE handle gives that face's boundary. Without the adjacency a
   * payload-backed client can only answer the first, and answering the first when asked the second is
   * not a missing feature but a WRONG ANSWER: `cutFaceGcode` (`ui/ui/planarCam.ts`) builds a toolpath
   * from exactly this call, so it would cut every edge in the body instead of the selected face's
   * outline, and the g-code would look plausible.
   */
  edges?: number[];
  /** This face's vertices, as indices into {@link BodyObservation.vertices}. Same reasoning. */
  vertices?: number[];
}

/** One edge. `polyline` is what a wireframe and a toolpath both actually consume. */
export interface EdgeObservation {
  index: number;
  midpoint: Vec3;
  length: number;
  /** Curve kind (`line`, `circle`, `arc`, `ellipse`, `spline`, `other`). */
  type?: string;
  /**
   * The edge discretized into points, flat `[x,y,z, x,y,z, …]`.
   *
   * Carried rather than left to be recomputed, because it is the single hottest kernel query in the
   * editor: the viewport rebuilds the black wireframe on EVERY rebuild by walking every edge of every
   * body and sampling it. Moving that to the server is most of what the client stops paying for.
   */
  polyline: number[];
  /** Centre + radius for a circle/arc, so a dimension or a fillet handle needs no re-query. */
  center?: Vec3;
  radius?: number;
  /** Exact elementary boundary, including the parameter span of a trimmed circular arc. */
  curve?:
    | { type: "line"; start: Vec3; end: Vec3; direction: Vec3 }
    | { type: "circle"; center: Vec3; normal: Vec3; radius: number }
    | {
        type: "arc";
        center: Vec3;
        normal: Vec3;
        radius: number;
        start: Vec3;
        end: Vec3;
        angle: number;
      };
  /** This edge's endpoints, as indices into {@link BodyObservation.vertices}. */
  vertices?: number[];
}

/** One vertex — the cheapest and most-queried thing in the topology. */
export interface VertexObservation {
  index: number;
  position: Vec3;
}

/** Integral properties, which every measure surface asks for and nothing can derive from a mesh exactly. */
export interface MassObservation {
  /** mm³, from the exact solid — NOT from the tessellation, which is an approximation of it. */
  volume: number;
  /** mm², likewise exact. */
  surfaceArea: number;
  centerOfMass: Vec3;
  /**
   * The matrix of inertia about {@link centerOfMass} for a density of 1 (mm⁵, row-major 3 × 3; Ixy = −∫xy dV), exact
   * from the solid as the volume is. Times the density ({@link grams} / {@link volume}) it is the body's, in g·mm².
   */
  inertia: number[] | null;
  /** Why {@link inertia} is null: only a solid has one; a shell, a face set or a mesh has none. */
  noInertia?: string;
  /**
   * The body's mass in grams: its volume × the density of its engineering material, or the mass the part declares
   * (`./engineering.ts` `withMass`). Absent when no material says a density; {@link noMass} then says why.
   */
  grams?: number;
  /** How {@link grams} was found: the material row and its source, or the declared mass's source. */
  massFrom?: import("./engineering").BodyMass;
  /** Why the body has no mass in grams. Never a guess from the render material. */
  noMass?: string;
}

/** One rebuilt body, and everything the editor asks about it. */
export interface BodyObservation {
  /** The body id the rebuild assigned (the feature that made it: `base`, `split:2`) — what the mesh keys on. */
  id: string;
  /** The features that produced this body, in timeline order — its lineage. */
  featureIds: string[];
  /**
   * The id the document gives the body (`<body id>`, a placement's id, a fastener stack's), where it is not `id`: what
   * the checks' findings, the bill of materials and a STEP file call it (`./body-names.ts` `bodyIdentities`).
   */
  declaredId?: string;
  /** What a person calls the body (`./body-names.ts`). */
  name?: string;
  partNumber?: string;
  bounds: Bounds;
  mass: MassObservation;
  faces: FaceObservation[];
  edges: EdgeObservation[];
  vertices: VertexObservation[];
  /**
   * A body that is a placed copy of a shape the answer holds once (`DocumentObservation.sources`): its faces, edges and
   * vertices are the source's, moved by `matrix` (row-major 3 × 4, a rotation and a move), and are left empty here; its
   * triangles are the source's mesh (the answer's mesh of id `source`). Only a caller that asks for it is answered so
   * (the page's own kernel, `observe { instances: true }`): a factory hall places a few members thousands of times.
   */
  instance?: { source: string; matrix: number[] };
}

/**
 * The whole answer for one rebuild.
 *
 * Deliberately carries no geometry BYTES: the mesh travels beside this as a GLB, which the viewer
 * already reads without a kernel, and which is a far better transport for triangles than JSON numbers.
 * This is the part a mesh cannot answer.
 */
/**
 * Where a body crosses a sketch's plane: the section edges a live intersection (a `<projection section>`) regenerates its
 * curves from. Cut by the kernel at the rebuild, for each section a document's sketches declare, so a client with no
 * kernel answers `sectionEdges` for that body and plane from here.
 */
export interface SectionObservation {
  /** The body's id, as `bodies` names it. */
  body: string;
  /** The face cut, by its index among the body's faces, when the intersection names one face; absent: the whole body. */
  face?: number;
  /** The plane: a point on it and its normal (the sketch's frame). */
  origin: Vec3;
  normal: Vec3;
  edges: EdgeObservation[];
}

export interface DocumentObservation {
  /** The document this describes, so a stale payload can be detected rather than drawn. */
  documentId: string;
  /**
   * A digest of the document the rebuild ran on. A client compares it against what it has on screen; a
   * mismatch means the answer is for a different document, which is a fact worth knowing rather than a
   * subtle rendering bug.
   */
  digest: string;
  /**
   * The document revision this answers, when the request named one (`./result-contract.ts`): the store gives each edit
   * the next number, and drops an answer of a revision older than the newest it has acknowledged.
   */
  revision?: number;
  bodies: BodyObservation[];
  /** The shapes the instance bodies are copies of, by their key (`BodyObservation.instance`), each observed once. */
  sources?: Record<string, BodyObservation>;
  /** Per-feature rebuild errors, exactly as `RebuildResult.errors` carries them. */
  errors: Record<string, string>;
  /**
   * Whether the build is whole. `"failed"`: at least one feature was not made, so `bodies` is partial geometry, to
   * look at and repair, never to make (`./build-status.ts`). `"pending"`: none failed, and some wait for a placed file
   * not loaded yet (`pending`). The kernel's observation always says (`observeRebuild`).
   */
  status?: BuildStatus;
  /** `errors` as a list in evaluation order, each with the feature's name and type. Empty when the build is whole. */
  failures?: BuildFailure[];
  /**
   * The errors that wait for a placed file the caller has not loaded yet, listed as `failures` are and left out of
   * them (`status: "pending"` when no feature failed). The caller asks again when the file arrives.
   */
  pending?: BuildFailure[];
  /** Wall-clock rebuild time on whoever produced this, in ms. 0 when {@link cached}: nothing was rebuilt. */
  rebuildMs: number;
  /** How long each feature took in that rebuild, ms, by feature id. Absent when {@link cached}. */
  featureMs?: Record<string, number>;
  /**
   * The features that did not run in that rebuild: their state came from the kernel's feature cache, or, for a placed
   * document's (`<placement>/<feature>`), from its kept build. Absent when {@link cached}, or when the place keeps none.
   */
  reused?: string[];
  /** How long each body's faces, edges and vertices took to observe, ms, by body id. */
  bodyMs?: Record<string, number>;
  /**
   * How long each body's tessellation took, ms, by body id. Absent when the caller asked for no triangles
   * (`observe { meshes: false }`): a planar face with many holes costs more to mesh than to build.
   */
  meshMs?: Record<string, number>;
  /**
   * True when the service answered from its cache of documents it had already rebuilt — the exact same
   * text, byte for byte (3d-design-eval `observe-cache.ts`). Absent means a rebuild ran for this answer.
   */
  cached?: boolean;
  /** Where each hole feature drilled. Absent: the observation says nothing of hole features. */
  holes?: HoleObservation[];
  /** Each flat pattern (by its `unfold` feature's id) on its own plane: its outline and its bends (`./sheet-metal.ts`). */
  flatPatterns?: Record<string, FlatPattern2D>;
  /** Each frame's members as they were cut (by the `frameMember` feature's id): the cut list's rows (`./weldment.ts`). */
  frames?: Record<string, FrameMemberCut[]>;
  /** Every section the document's sketches declare, cut from the bodies as built. */
  sections?: SectionObservation[];
}

/**
 * Where a `hole` feature drilled, as the rebuild placed it: what a drawing calls a hole out from (its style, sizes and
 * the face it was drilled from). The B-rep cannot say it: an edge break or a coaxial cut changes the circles. A placed
 * part's holes are here too, moved with it (`feature` is then `<placement>/<hole>`).
 */
export interface HoleObservation {
  /** The hole feature. */
  feature: string;
  /** The body it drilled, as the observation names it. */
  body: string;
  /** Each hole's centre on the face it was drilled from. */
  centres: Vec3[];
  /** The way it was drilled, unit length: into the body, against the face's normal. */
  axis: Vec3;
  /** The hole as drilled, its standard size applied. @unit mm */
  diameter: number;
  through: boolean;
  /** Absent when `through`. @unit mm */
  depth?: number;
  style: "simple" | "counterbore" | "countersink" | "tapped";
  /** @unit mm */
  headDiameter?: number;
  /** @unit mm */
  headDepth?: number;
  /** The standard size it names ("M4 normal fit"). */
  size?: string;
  tolerance?: import("./tolerances").DimensionTolerance;
  /**
   * A tapped hole's thread: its callout ("M6x1", "1/4-20 UNC"), its major diameter and how far it goes from the face
   * (mm; absent: through the hole), and whether it is cosmetic (drawn and called out) or modelled (cut).
   */
  thread?: { callout: string; major: number; length?: number; kind: "cosmetic" | "modeled" };
}

/** Look a body up by id. */
export function bodyOf(obs: DocumentObservation, id: string): BodyObservation | undefined {
  return obs.bodies.find((b) => b.id === id);
}

/**
 * The body a feature contributed to, or undefined.
 *
 * A feature can appear in more than one body's lineage in principle (a split), so this returns the
 * FIRST — the same reading `RebuildResult` consumers already take when they map a feature to geometry.
 */
export function bodyForFeature(
  obs: DocumentObservation,
  featureId: string,
): BodyObservation | undefined {
  return obs.bodies.find((b) => b.featureIds.includes(featureId));
}

/** The union of every body's bounds — what a viewport frames to. Null when there is nothing to frame. */
export function overallBounds(obs: DocumentObservation): Bounds | null {
  if (!obs.bodies.length) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const b of obs.bodies) {
    for (let k = 0; k < 3; k++) {
      if (b.bounds.min[k]! < min[k]!) min[k] = b.bounds.min[k]!;
      if (b.bounds.max[k]! > max[k]!) max[k] = b.bounds.max[k]!;
    }
  }
  return Number.isFinite(min[0]) ? { min, max } : null;
}

/** Total volume across every body — the number a mass panel leads with. */
export function totalVolume(obs: DocumentObservation): number {
  return obs.bodies.reduce((s, b) => s + b.mass.volume, 0);
}

/**
 * Roughly how many bytes this payload costs on the wire, for a budget check before sending it.
 *
 * Approximate on purpose: the exact number is `JSON.stringify(...).length`, which means building the
 * whole string to find out whether to build it. Edge polylines dominate by a wide margin, so counting
 * those and adding a fixed cost per entity is within a few percent and costs nothing.
 */
export function estimateObservationBytes(obs: DocumentObservation): number {
  let bytes = 0;
  for (const b of obs.bodies) {
    // ~8 characters per JSON number, and a polyline is the only unbounded array here.
    for (const e of b.edges) bytes += e.polyline.length * 8 + 120;
    bytes += b.faces.length * 160;
    bytes += b.vertices.length * 60;
    bytes += 200;
  }
  return bytes;
}
