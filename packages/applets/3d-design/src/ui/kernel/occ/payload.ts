// AN `OccApi` BACKED BY AN OBSERVATION PAYLOAD, NOT BY A KERNEL.
//
// This is the piece that makes taking OpenCASCADE out of the browser possible without rewriting the
// editor. Twenty-two files and roughly two hundred call sites ask a rebuilt document questions through
// `OccApi` — `getFaces`, `faceCenter`, `edgeMidpoint`, `vertexPosition`, `getVolume` — SYNCHRONOUSLY,
// on selection, on hover, on every annotation, on every rebuild. There is no version of "await the
// server" that fits inside those call sites, and rewriting them all into async would be a change to
// every interaction in the editor.
//
// So the interface stays and its SOURCE changes. Every one of those questions has a small, fixed answer
// that `model/observation.ts` already carries, computed once by whoever ran the rebuild. Reading them
// out of a payload is synchronous, exact, and costs nothing.
//
// ## Handles without a kernel
//
// `OccApi` speaks in `ShapeHandle`/`FaceHandle`/`EdgeHandle`/`VertexHandle` — opaque integers. In the
// real kernel they index an in-process store of OCCT shapes. Here they index a table this object owns:
// a handle is minted the first time an entity is asked for and stays stable for the life of the
// payload, which is exactly the guarantee call sites already rely on (they compare entities across
// rebuilds by SIGNATURE — `topology.ts` `faceSignature`/`edgeSignature` — never by handle, precisely
// because handles were never stable across rebuilds in the first place).
//
// ## What it deliberately refuses
//
// Everything constructive — `makeBox`, `extrude`, `fuse`, `fillet`, `exportSTEP`, `projectTo2D`. Those
// are not missing: they are the half of `OccApi` that only ever ran inside `rebuild()`, which now runs
// on a server. A client calling one is a genuine bug — code that should have moved and did not — so
// each throws a message naming what to call instead. A silent no-op or a plausible-looking zero would
// turn that bug into a wrong number on screen, which is the failure mode this whole payload exists to
// avoid.
import type { Vec3 } from "../geom";
import type {
  BodyObservation,
  DocumentObservation,
  EdgeObservation,
  FaceObservation,
  VertexObservation,
} from "@commandagi/3d-core/observation";
import type { EdgeGeometryData, EdgeType, FaceType, OccApi } from "./api";
import { expandedBody } from "../../model/instances";

/** What a handle in this table points at. */
type Entry =
  | { kind: "body"; body: BodyObservation }
  | { kind: "face"; body: BodyObservation; face: FaceObservation }
  | { kind: "edge"; body: BodyObservation; edge: EdgeObservation }
  | { kind: "vertex"; body: BodyObservation; vertex: VertexObservation };

/**
 * Thrown by every constructive method.
 *
 * Named, and carrying the replacement, because the whole point is that hitting one is a BUG rather than
 * a degraded mode: some code that was supposed to move to the server did not. A message that just said
 * "unsupported" would send the reader looking for a missing feature instead of a misplaced call.
 */
export class KernelOnlyOperationError extends Error {
  constructor(op: string, instead: string) {
    super(
      `\`${op}\` needs the geometry kernel, which no longer runs in the browser. ${instead} ` +
        `(This is a bug, not a limitation: the constructive half of OccApi only ever ran inside ` +
        `rebuild(), which is now server-side.)`,
    );
    this.name = "KernelOnlyOperationError";
  }
}

const SERVER_REBUILD =
  "The document is rebuilt by the 3d-design-eval service; read the result from the observation payload.";
const SERVER_RPC = (route: string) => `Call the \`${route}\` service route instead.`;

function dist(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** An `OccApi` over an observation, plus the body handles that address it. */
export interface PayloadKernel {
  occ: OccApi;
  /**
   * One handle per body, in observation order.
   *
   * Returned explicitly rather than left to be discovered through `getTopLevelShapes`, which in the
   * real kernel takes a shape to look INSIDE — there is no "give me every body" query on `OccApi`,
   * because with a real kernel the caller already had the handles `rebuild()` minted. A thin client
   * does not, so it is handed them.
   */
  bodyHandles: number[];
}

/**
 * Build an `OccApi` over a {@link DocumentObservation}.
 *
 * The returned object satisfies the full interface — every method is present, so nothing needs to
 * feature-detect — but only the QUERY half answers. The rest throws {@link KernelOnlyOperationError}.
 */
export function payloadOcc(obs: DocumentObservation): OccApi {
  return payloadKernel(obs).occ;
}

/** {@link payloadOcc} plus the body handles — what a thin rebuild needs. */
export function payloadKernel(obs: DocumentObservation): PayloadKernel {
  const table: Entry[] = [];
  /** Handles start at 1: `0` is falsy, and a codebase full of `if (handle)` deserves not to be lied to. */
  const mint = (e: Entry): number => table.push(e);
  const at = (h: number): Entry | undefined => table[h - 1];

  // Body handles are minted eagerly and in order, so the first body is handle 1 for the life of the payload —
  // which is what lets a caller hold a shape across queries the way it always did.
  const bodyHandle = new Map<string, number>();
  // A body's faces, edges and vertices get their handles when first asked for: a factory hall of 14,600 bodies minted
  // millions of handles nobody read. A body the answer gives as an instance of a source (`BodyObservation.instance`) is
  // made whole (the source's topology, moved) only then too.
  const raw = new Map<string, BodyObservation>();
  const whole = (b: BodyObservation) => expandedBody(b, obs.sources);
  for (const body of obs.bodies) {
    raw.set(body.id, body);
    // A body's own box, mass and name are on its answer; only its topology is its source's (`topology`).
    bodyHandle.set(body.id, mint({ kind: "body", body }));
  }
  const topologies = new Map<string, { faces: number[]; edges: number[]; vertices: number[] }>();
  const topology = (id: string) => {
    const had = topologies.get(id);
    if (had) return had;
    const body = whole(raw.get(id)!);
    const made = {
      faces: body.faces.map((face) => mint({ kind: "face", body, face })),
      edges: body.edges.map((edge) => mint({ kind: "edge", body, edge })),
      vertices: body.vertices.map((vertex) => mint({ kind: "vertex", body, vertex })),
    };
    topologies.set(id, made);
    return made;
  };

  /** The body a handle belongs to, whatever kind of entity it names. */
  const bodyOf = (h: number): BodyObservation => {
    const e = at(h);
    if (!e) throw new Error(`unknown shape handle ${h} — it was not minted from this observation`);
    return e.body;
  };
  const faceOf = (h: number): FaceObservation => {
    const e = at(h);
    if (e?.kind !== "face") throw new Error(`handle ${h} is not a face`);
    return e.face;
  };
  const edgeOf = (h: number): EdgeObservation => {
    const e = at(h);
    if (e?.kind !== "edge") throw new Error(`handle ${h} is not an edge`);
    return e.edge;
  };

  /** A representative point for any entity — what distance/angle measurement resolves down to. */
  const pointOf = (h: number): Vec3 => {
    const e = at(h);
    if (!e) throw new Error(`unknown handle ${h}`);
    switch (e.kind) {
      case "vertex":
        return e.vertex.position;
      case "edge":
        return e.edge.midpoint;
      case "face":
        return e.face.center;
      case "body":
        return e.body.mass.centerOfMass;
    }
  };

  const kernelOnly = (op: string, instead = SERVER_REBUILD) => {
    return () => {
      throw new KernelOnlyOperationError(op, instead);
    };
  };

  /** A section the rebuild cut (`DocumentObservation.sections`), as edge handles of its body: minted once each. */
  const sectionHandles = new Map<object, number[]>();
  const sectionEdges = (shape: number, origin: Vec3, normal: Vec3): number[] => {
    const body = bodyOf(shape);
    // A face handle asks for that face's section; a body's, for the whole body's.
    const face = at(shape)?.kind === "face" ? faceOf(shape).index : null;
    const near = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-6);
    const cut = (obs.sections ?? []).find((s) => s.body === body.id && (s.face ?? null) === face && near(s.origin, origin) && near(s.normal, normal));
    if (!cut) {
      throw new KernelOnlyOperationError(
        "sectionEdges",
        "The observation holds no section of this body by this plane: the rebuild cuts the sections a sketch declares. " + SERVER_REBUILD,
      );
    }
    let handles = sectionHandles.get(cut);
    if (!handles) sectionHandles.set(cut, (handles = cut.edges.map((edge) => mint({ kind: "edge", body, edge }))));
    return [...handles];
  };

  const api: Partial<OccApi> = {
    sectionEdges,
    // ── Topology: the queries the editor actually makes ─────────────────────────────────────────
    //
    // These DISPATCH ON THE HANDLE'S KIND, because that is what the real kernel does. OCCT's explorer
    // walks whatever shape it is handed: `getEdges(bodyHandle)` is every edge in the body,
    // `getEdges(faceHandle)` is that face's boundary. Answering the first when asked the second is not
    // a missing feature, it is a WRONG ANSWER — `cutFaceGcode` (`ui/ui/planarCam.ts`) builds a toolpath
    // from exactly this call, and would have cut every edge in the body instead of the selected face's
    // outline, producing plausible-looking g-code for the wrong shape.
    getFaces: (shape) => {
      const e = at(shape);
      // Only a body has faces to enumerate; a face is not a container of faces.
      if (e?.kind !== "body") {
        throw new KernelOnlyOperationError(
          "getFaces",
          `A ${e?.kind ?? "unknown"} handle has no faces to explore. Pass a body.`,
        );
      }
      return [...topology(e.body.id).faces];
    },
    getEdges: (shape) => {
      const e = at(shape);
      if (!e) throw new Error(`unknown shape handle ${shape}`);
      const all = topology(e.body.id).edges;
      if (e.kind === "body") return [...all];
      if (e.kind === "face") {
        // Absent adjacency means the producing kernel could not explore this face's sub-shapes. Refuse
        // rather than fall back to the body's edges — that fallback is precisely the wrong answer.
        if (!e.face.edges) {
          throw new KernelOnlyOperationError(
            "getEdges",
            "The observation carries no edge adjacency for this face, so its boundary is unknown. " +
              SERVER_RPC("/observe"),
          );
        }
        return e.face.edges.map((i) => all[i]!).filter(Boolean);
      }
      throw new KernelOnlyOperationError("getEdges", `A ${e.kind} handle has no edges to explore.`);
    },
    getVertices: (shape) => {
      const e = at(shape);
      if (!e) throw new Error(`unknown shape handle ${shape}`);
      const all = topology(e.body.id).vertices;
      if (e.kind === "body") return [...all];
      const owned =
        e.kind === "face" ? e.face.vertices : e.kind === "edge" ? e.edge.vertices : null;
      if (!owned) {
        throw new KernelOnlyOperationError(
          "getVertices",
          `The observation carries no vertex adjacency for this ${e.kind}. ` +
            SERVER_RPC("/observe"),
        );
      }
      return owned.map((i) => all[i]!).filter(Boolean);
    },
    // The real kernel's version looks INSIDE a compound; here every body is already top-level, so it
    // answers with all of them regardless of which one it was handed. `PayloadKernel.bodyHandles` is
    // the direct question, and the one a thin rebuild should ask.
    getTopLevelShapes: () => [...bodyHandle.values()],
    getBounds: (shape) => structuredClone(bodyOf(shape).bounds),
    getBoundingBox: (shape) => structuredClone(bodyOf(shape).bounds),

    faceCenter: (face) => [...faceOf(face).center] as Vec3,
    faceNormal: (face) => [...faceOf(face).normal] as Vec3,
    faceArea: (face) => faceOf(face).area,
    getFaceType: (face) => (faceOf(face).type ?? "other") as FaceType,

    edgeMidpoint: (edge) => [...edgeOf(edge).midpoint] as Vec3,
    edgeLength: (edge) => edgeOf(edge).length,
    getEdgeType: (edge) => (edgeOf(edge).type ?? "other") as EdgeType,
    getEdgeGeometryData: (edge) => {
      const e = edgeOf(edge);
      if (e.curve) return structuredClone(e.curve);
      const type = e.type ?? "other";
      throw new KernelOnlyOperationError(
        `getEdgeGeometryData(${type})`,
        "The observation has no analytic curve definition for this edge. Re-observe the source " +
          "with its exact curve data; display polylines cannot define an authored boundary.",
      );
    },
    /**
     * The edge, already sampled.
     *
     * `segments` is honoured by RESAMPLING the stored polyline rather than ignored: a caller asking for
     * 8 points and silently getting 48 would produce a toolpath with six times the moves it planned.
     * Asking for MORE than were stored cannot invent curvature, so it returns what there is — the
     * honest ceiling, and the reason `CURVE_SEGMENTS` is generous on the producing side.
     */
    discretizeEdge: (edge, segments) => {
      const flat = edgeOf(edge).polyline;
      const n = flat.length / 3;
      const pts: Vec3[] = [];
      for (let i = 0; i < n; i++) pts.push([flat[i * 3]!, flat[i * 3 + 1]!, flat[i * 3 + 2]!]);
      if (!Number.isFinite(segments) || segments < 1 || segments + 1 >= n) return pts;
      const out: Vec3[] = [];
      for (let i = 0; i <= segments; i++) out.push(pts[Math.round((i / segments) * (n - 1))]!);
      return out;
    },

    vertexPosition: (vertex) => {
      const e = at(vertex);
      if (e?.kind !== "vertex") throw new Error(`handle ${vertex} is not a vertex`);
      return [...e.vertex.position] as Vec3;
    },

    // ── Integral properties: exact, from the solid — NOT derived from the tessellation ───────────
    getVolume: (shape) => bodyOf(shape).mass.volume,
    getSurfaceArea: (shape) => bodyOf(shape).mass.surfaceArea,
    getCenterOfMass: (shape) => [...bodyOf(shape).mass.centerOfMass] as Vec3,
    getInertia: (shape) => {
      const I = bodyOf(shape).mass.inertia;
      if (!I) throw new Error("only a solid has a matrix of inertia");
      return [...I];
    },
    getMassProperties: (shape) => {
      const { volume, surfaceArea, centerOfMass, inertia } = bodyOf(shape).mass;
      return {
        volume,
        surfaceArea,
        centerOfMass: [...centerOfMass] as Vec3,
        ...(inertia ? { inertia: [...inertia] } : { inertia: null, noInertia: "only a solid has a matrix of inertia" }),
      };
    },

    // ── Measurement: the cases a payload can answer exactly, and no others ───────────────────────
    measureLength: (shape) => edgeOf(shape).length,
    measureRadius: (shape) => {
      const e = at(shape);
      if (e?.kind === "edge" && typeof e.edge.radius === "number") return e.edge.radius;
      throw new KernelOnlyOperationError(
        "measureRadius",
        "Only circular EDGES carry a radius in the observation; a cylindrical or spherical FACE radius needs the kernel. " +
          SERVER_RPC("/measure"),
      );
    },
    measureAngle: (face1, face2) => {
      // Between two planar faces this IS the answer: the angle between their normals. The kernel's
      // version differs only for curved faces, where "the angle at their closest points" is not a
      // property of the normals — and that case is refused below rather than approximated.
      const a = faceOf(face1);
      const b = faceOf(face2);
      if ((a.type && a.type !== "plane") || (b.type && b.type !== "plane")) {
        throw new KernelOnlyOperationError(
          "measureAngle",
          "The angle between CURVED faces varies over them and is not a property of their stored normals. " +
            SERVER_RPC("/measure"),
        );
      }
      const dot = a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2];
      return Math.acos(Math.min(1, Math.max(-1, dot)));
    },
    measureDistance: (shape1, shape2) => {
      // Exact for vertex↔vertex, and that is the case the editor actually uses for a dimension between
      // two picked points. Anything else is a MINIMUM distance between extended entities, which cannot
      // be read off representative points — a face centre is not the nearest point on the face.
      const a = at(shape1);
      const b = at(shape2);
      if (a?.kind === "vertex" && b?.kind === "vertex")
        return dist(a.vertex.position, b.vertex.position);
      throw new KernelOnlyOperationError(
        "measureDistance",
        "Minimum distance between anything but two VERTICES is not derivable from stored centres — a face's centre is not its nearest point. " +
          SERVER_RPC("/measure"),
      );
    },
    getClosestPoints: (shape1, shape2) => {
      const a = at(shape1);
      const b = at(shape2);
      if (a?.kind === "vertex" && b?.kind === "vertex") {
        return { point1: [...a.vertex.position] as Vec3, point2: [...b.vertex.position] as Vec3 };
      }
      throw new KernelOnlyOperationError("getClosestPoints", SERVER_RPC("/measure"));
    },
  };

  // Everything else on the interface is constructive or kernel-bound. Filled in as loud throws so the
  // object satisfies `OccApi` in full — nothing has to feature-detect — while a misplaced call names
  // itself instead of returning a plausible zero.
  //
  // The type is what ENFORCES "in full": every `OccApi` method is either answered above or refused
  // here, so adding one to the interface without deciding which is a compile error rather than a
  // `not a function` at a call site. It was `Record<string, string>`, which asserted nothing.
  const REFUSALS: Record<RefusedOp, string> = {
    makePolygon: SERVER_REBUILD,
    makeWire: SERVER_REBUILD,
    makeFace: SERVER_REBUILD,
    makeFaceWithHoles: SERVER_REBUILD,
    makeCircleWire: SERVER_REBUILD,
    makeArcEdge: SERVER_REBUILD,
    makeLineEdge: SERVER_REBUILD,
    makeBSplineWire: SERVER_REBUILD,
    makeBSplineEdge: SERVER_REBUILD,
    makeNurbsEdge: SERVER_REBUILD,
    makeNurbsWire: SERVER_REBUILD,
    makeBezierEdge: SERVER_REBUILD,
    makeEllipseEdge: SERVER_REBUILD,
    makeEllipseWire: SERVER_REBUILD,
    makeBox: SERVER_REBUILD,
    makeCylinder: SERVER_REBUILD,
    makeSphere: SERVER_REBUILD,
    makeCone: SERVER_REBUILD,
    translate: SERVER_REBUILD,
    rotate: SERVER_REBUILD,
    scale: SERVER_REBUILD,
    extrude: SERVER_REBUILD,
    revolve: SERVER_REBUILD,
    sweep: SERVER_REBUILD,
    sweepWithOptions: SERVER_REBUILD,
    sweepFramed: SERVER_REBUILD,
    loft: SERVER_REBUILD,
    loftWithOptions: SERVER_REBUILD,
    fuse: SERVER_REBUILD,
    cut: SERVER_REBUILD,
    intersect: SERVER_REBUILD,
    boolean: SERVER_REBUILD,
    fillet: SERVER_REBUILD,
    filletVariable: SERVER_REBUILD,
    fullRoundFillet: SERVER_REBUILD,
    chamfer: SERVER_REBUILD,
    chamferTwoDist: SERVER_REBUILD,
    removeFaces: SERVER_REBUILD,
    sheetFlange: SERVER_REBUILD,
    sheetFlatTab: SERVER_REBUILD,
    sheetBend: SERVER_REBUILD,
    unifyFaces: SERVER_REBUILD,
    dome: SERVER_REBUILD,
    offsetShape: SERVER_REBUILD,
    shell: SERVER_REBUILD,
    draft: SERVER_REBUILD,
    split: SERVER_REBUILD,
    getSolids: SERVER_REBUILD,
    checkShape: SERVER_REBUILD,
    thicken: SERVER_REBUILD,
    offsetFaces: SERVER_REBUILD,
    makeCompound: SERVER_REBUILD,
    mirror: SERVER_REBUILD,
    fuseMultiple: SERVER_REBUILD,
    cutMultiple: SERVER_REBUILD,
    makeHelixWire: SERVER_REBUILD,
    makeSurfacePatch: SERVER_REBUILD,
    sewShapes: SERVER_REBUILD,
    getFaceInfo: SERVER_REBUILD,
    pointOnFace: SERVER_REBUILD,
    distanceToBoundary: SERVER_REBUILD,
    getFaceGeometryData:
      "The observation carries a face's centre, normal, area and type; a full surface definition needs the kernel.",
    getFaceNormalAtUV: SERVER_RPC("/measure"),
    projectPointToFaceUV: SERVER_RPC("/measure"),
    evaluateFaceAtUV: SERVER_RPC("/measure"),
    // Re-tessellating at a different quality is a kernel operation, even though the client already
    // holds ONE tessellation (the GLB). Serving the stored mesh for any requested deflection would
    // silently ignore an export quality setting.
    mesh: SERVER_RPC("/eval?format=glb"),
    exportSTEP: SERVER_RPC("/export"),
    exportStepProducts: SERVER_RPC("/export"),
    exportShapeToSTEP: SERVER_RPC("/export"),
    exportIGES: SERVER_RPC("/export"),
    importSTEP: SERVER_REBUILD,
    importIGES: SERVER_REBUILD,
    importBREP: SERVER_REBUILD,
    projectTo2D: SERVER_RPC("/drawing"),
    projectSection: SERVER_RPC("/drawing"),
    // A no-op free is the one refusal that would be safe, and it is still a throw: shapes are not
    // reference-counted here, so a caller trying to free one has mistaken this for the kernel.
    freeShape: "Handles here index an observation, not a kernel store; there is nothing to free.",
    twinShape: SERVER_REBUILD,
  };
  for (const [op, instead] of Object.entries(REFUSALS)) {
    (api as Record<string, unknown>)[op] = kernelOnly(op, instead);
  }

  return { occ: api as OccApi, bodyHandles: [...bodyHandle.values()] };
}

/**
 * The half of {@link OccApi} this payload cannot answer — every REQUIRED method that is not in
 * {@link PAYLOAD_ANSWERED_OPS}.
 *
 * Required only: an optional (`foo?()`) member is one the interface already tells callers to
 * feature-detect, and eleven of them are. Everything the interface GUARANTEES is present has to be
 * either answered or refused, which is what makes "the object satisfies OccApi in full" a checked
 * claim rather than a comment.
 */
type RefusedOp = Exclude<
  {
    // `-?` because an optional member would otherwise index to `K | undefined`, and a mapped key has
    // to be a key; `{} extends Pick<…>` is what tells the two apart afterwards.
    [K in keyof OccApi]-?: {} extends Pick<OccApi, K>
      ? never
      : NonNullable<OccApi[K]> extends (...args: never[]) => unknown
        ? K
        : never;
  }[keyof OccApi],
  (typeof PAYLOAD_ANSWERED_OPS)[number]
>;

/** Every method this payload-backed API can actually answer — the query half, for tests and docs. */
export const PAYLOAD_ANSWERED_OPS = [
  "getFaces",
  "getEdges",
  "getVertices",
  "getTopLevelShapes",
  "getBounds",
  "getBoundingBox",
  "faceCenter",
  "faceNormal",
  "faceArea",
  "getFaceType",
  "edgeMidpoint",
  "edgeLength",
  "getEdgeType",
  "getEdgeGeometryData",
  "discretizeEdge",
  "vertexPosition",
  "getVolume",
  "getSurfaceArea",
  "getCenterOfMass",
  "getInertia",
  "getMassProperties",
  "measureLength",
  "measureRadius",
  "measureAngle",
  "measureDistance",
  "getClosestPoints",
  "sectionEdges",
] as const;
