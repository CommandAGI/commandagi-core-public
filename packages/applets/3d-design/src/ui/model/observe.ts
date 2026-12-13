// PRODUCE the observation payload from a rebuild — the kernel-side half of `model/observation.ts`.
//
// Lives under `ui/model/` beside `rebuild.ts` because it needs the same `OccApi`, and runs wherever the
// rebuild runs: today the headless service, and in a test, a browser that still has a kernel. It is the
// ONE place that decides what a client will be able to ask without one.
//
// ## The rule that keeps it honest
//
// Everything here is a QUERY with a bounded answer. Nothing constructs geometry, nothing branches on
// what the caller might want later, and nothing is optional-because-it-was-slow — a payload that
// sometimes omits face normals produces a client that sometimes cannot place a gizmo, which is a much
// worse failure than a slightly larger response.
import type { OccApi, ShapeHandle } from "../kernel/occ/api";
import type {
  BodyObservation,
  DocumentObservation,
  EdgeObservation,
  FaceObservation,
  SectionObservation,
  VertexObservation,
  Vec3,
} from "@commandagi/3d-core/observation";
import { buildOutcome } from "@commandagi/3d-core/build-status";
import { bodyIdentities } from "@commandagi/3d-core/body-names";
import type { RebuildResult } from "./rebuild";
import { flatPatternsOf } from "./flat-pattern";
import { faceOrigins } from "./select";
import { resolveFaceIndex } from "./topology";
import { unplaced } from "./face-picks";
import { movedMass, movedObservation, translatedBounds } from "./instances";
import { withoutTriangles } from "./sources";

/**
 * How finely a curved edge is sampled for its polyline.
 *
 * 48 is what the editor already uses when it projects model edges onto a sketch, so the wireframe a
 * client draws from this payload is the one it drew before rather than a coarser lookalike. A straight
 * edge needs 2 and gets 2 — spending 48 points on a line is most of the payload for none of the detail.
 */
const CURVE_SEGMENTS = 48;

/** Sample one edge into a flat point list, cheaply for a line and finely for anything curved. */
function polylineOf(occ: OccApi, edge: number, type: string): number[] {
  const segments = type === "line" ? 2 : CURVE_SEGMENTS;
  const pts = occ.discretizeEdge(edge, segments);
  const out: number[] = [];
  for (const p of pts) out.push(p[0], p[1], p[2]);
  return out;
}

/**
 * A geometric signature for an edge, quantized so the same edge reached through two different explorers
 * matches.
 *
 * Sub-shape HANDLES cannot be compared: OCCT hands back a fresh wrapper each time a shape is explored,
 * so the same physical edge obtained from a body and from one of its faces has two different handles.
 * The editor already solved this for cross-rebuild identity (`ui/model/topology.ts` `edgeSignature`);
 * this is the same trick applied within one rebuild.
 *
 * The rounding is the design. Too tight and floating-point noise between the two explorer paths misses;
 * too loose and two genuinely different short edges collide. 1e-4 mm sits four orders below any feature
 * a CAD user draws and comfortably above the noise.
 */
function edgeKey(occ: OccApi, edge: number): string {
  const m = occ.edgeMidpoint(edge);
  const q = (n: number) => Math.round(n * 1e4) / 1e4;
  return `${q(m[0])},${q(m[1])},${q(m[2])}|${q(occ.edgeLength(edge))}`;
}

/** The same idea for a vertex: its position IS its identity. */
function vertexKey(occ: OccApi, vertex: number): string {
  const p = occ.vertexPosition(vertex);
  const q = (n: number) => Math.round(n * 1e4) / 1e4;
  return `${q(p[0])},${q(p[1])},${q(p[2])}`;
}

function observeFaces(
  occ: OccApi,
  shape: ShapeHandle,
  mesh: { faceGroups?: { start: number; count: number }[] } | undefined,
  edgeIndex: Map<string, number>,
  vertexIndex: Map<string, number>,
): FaceObservation[] {
  const faces = occ.getFaces(shape);
  return faces.map((face, index) => {
    const group = mesh?.faceGroups?.[index];
    const obs: FaceObservation = {
      index,
      center: occ.faceCenter(face) as Vec3,
      normal: occ.faceNormal(face) as Vec3,
      area: occ.faceArea(face),
    };
    // Each of these is wrapped because a single unsupported surface type must not cost the whole
    // payload. A face with no type is still pickable and still has a centre; a payload that threw
    // would leave the client with nothing at all.
    try {
      obs.type = String(occ.getFaceType(face));
    } catch {
      /* the kernel could not name this surface — the face is still usable */
    }
    if (group) {
      obs.triStart = group.start;
      obs.triCount = group.count;
    }
    // Face -> edge/vertex adjacency, so a payload-backed client can answer `getEdges(faceHandle)` with
    // THIS FACE'S edges rather than the whole body's. Wrapped: a face whose sub-shapes the kernel
    // refuses still has a centre, a normal and an area, and is still pickable.
    try {
      obs.edges = occ
        .getEdges(face)
        .map((e) => edgeIndex.get(edgeKey(occ, e)))
        .filter((i): i is number => i !== undefined);
      obs.vertices = occ
        .getVertices(face)
        .map((v) => vertexIndex.get(vertexKey(occ, v)))
        .filter((i): i is number => i !== undefined);
    } catch {
      /* no adjacency for this face — the client refuses the query rather than answering wrongly */
    }
    return obs;
  });
}

function observeEdges(
  occ: OccApi,
  shape: ShapeHandle,
  vertexIndex: Map<string, number>,
): EdgeObservation[] {
  return occ.getEdges(shape).map((edge, index) => observeEdge(occ, edge, index, vertexIndex));
}

/** One edge as an observation: its sample, size and exact curve, and (given an index of them) its vertices. */
function observeEdge(occ: OccApi, edge: number, index: number, vertexIndex?: Map<string, number>): EdgeObservation {
  {
    let type = "other";
    try {
      type = String(occ.getEdgeType(edge));
    } catch {
      /* unnamed curve — sampled as a general one below */
    }
    const obs: EdgeObservation = {
      index,
      midpoint: occ.edgeMidpoint(edge) as Vec3,
      length: occ.edgeLength(edge),
      type,
      polyline: polylineOf(occ, edge, type),
    };
    // A circle's centre and radius are what a dimension, a fillet handle and a hole feature all want,
    // and re-deriving them from a polyline is both lossy and needless when the kernel knows exactly.
    try {
      const geom = occ.getEdgeGeometryData(edge);
      if ("center" in geom) obs.center = geom.center;
      if ("radius" in geom && typeof geom.radius === "number") obs.radius = geom.radius;
      if (geom.type === "line" || geom.type === "circle" || geom.type === "arc") obs.curve = geom;
    } catch {
      /* only circles/arcs carry these */
    }
    if (vertexIndex) {
      try {
        obs.vertices = occ
          .getVertices(edge)
          .map((v) => vertexIndex.get(vertexKey(occ, v)))
          .filter((i): i is number => i !== undefined);
      } catch {
        /* a closed edge (a full circle) may have none */
      }
    }
    return obs;
  }
}

/**
 * The sections the document's sketches declare (`<projection section feature>`): each body that feature built, cut by
 * its sketch's plane (only the face a `ref` names, when it names one), so a client with no kernel can regenerate the
 * intersection's curves.
 */
function observeSections(result: RebuildResult): SectionObservation[] {
  const out: SectionObservation[] = [];
  for (const [, info] of result.sketches) {
    if (info.mount.kind !== "plane") continue;
    const { origin, n } = info.mount.frame;
    for (const id of info.sketch.projectionOrder ?? []) {
      const p = info.sketch.projections?.[id];
      if (!p?.section || !p.feature) continue;
      for (const m of result.meshes) {
        if (!(m.featureIds as string[]).includes(p.feature)) continue;
        // A picked face is cut alone, and named by its place among the body's faces.
        const face = p.ref ? resolveFaceIndex(result.occ, m.shape, p.ref) : null;
        if (p.ref && face === null) continue;
        if (out.some((x) => x.body === m.id && (x.face ?? null) === face && same(x.origin, origin) && same(x.normal, n))) continue;
        try {
          const edges = result.occ.sectionEdges(face === null ? m.shape : result.occ.getFaces(m.shape)[face]!, origin, n);
          try {
            out.push({ body: m.id, ...(face === null ? {} : { face }), origin: [...origin] as Vec3, normal: [...n] as Vec3, edges: edges.map((e, i) => observeEdge(result.occ, e, i)) });
          } finally {
            for (const e of edges) result.occ.freeShape(e);
          }
        } catch {
          /* a body the kernel cannot cut: the client's intersection says so by name */
        }
      }
    }
  }
  return out;
}

const same = (a: readonly number[], b: readonly number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 1e-9);

function observeVertices(occ: OccApi, shape: ShapeHandle): VertexObservation[] {
  return occ.getVertices(shape).map((v, index) => ({
    index,
    position: occ.vertexPosition(v) as Vec3,
  }));
}

/** A body's box and mass: one of the parts a large source is observed in by kernels at once (`./sources.ts`). */
export function observedMass(occ: OccApi, shape: ShapeHandle): Pick<BodyObservation, "bounds" | "mass"> {
  const bb = occ.getBoundingBox(shape);
  return {
    bounds: { min: bb.min as Vec3, max: bb.max as Vec3 },
    mass: {
      // From the exact solid, NOT the tessellation. A mesh volume is an approximation of this number,
      // and quoting one where the other is expected is how a mass panel silently disagrees with a
      // fabrication quote.
      // One call: the four integrals as their own calls give them, from two integrations (`OccApi.getMassProperties`).
      // Any body but a solid (a shell, a face set, an imported mesh) has no inertia, and says why.
      ...occ.getMassProperties(shape),
    },
  };
}

/**
 * A body's faces, edges and vertices: the other part (`observedMass`). Without `mesh`, no face says where its triangles
 * start; `withFaceGroups` adds that from the triangles made elsewhere.
 */
export function observedTopology(
  occ: OccApi,
  shape: ShapeHandle,
  mesh?: { faceGroups?: { start: number; count: number }[] },
): Pick<BodyObservation, "faces" | "edges" | "vertices"> {
  // Index the body's own edges and vertices by geometric signature FIRST, so face adjacency can be
  // resolved to indices. Sub-shape handles differ between explorer paths, so this is the only way to
  // say "the edge this face has is that edge of the body".
  const edgeIndex = new Map<string, number>();
  occ.getEdges(shape).forEach((e, i) => edgeIndex.set(edgeKey(occ, e), i));
  const vertexIndex = new Map<string, number>();
  occ.getVertices(shape).forEach((v, i) => vertexIndex.set(vertexKey(occ, v), i));
  return {
    faces: observeFaces(occ, shape, mesh, edgeIndex, vertexIndex),
    edges: observeEdges(occ, shape, vertexIndex),
    vertices: observeVertices(occ, shape),
  };
}

/** Faces observed without triangles, each told where its triangles in `mesh` start, as `observeFaces` says it. */
export function withFaceGroups(faces: FaceObservation[], mesh: { faceGroups?: { start: number; count: number }[] }): FaceObservation[] {
  return faces.map((f) => {
    const group = mesh.faceGroups?.[f.index];
    if (!group) return f;
    const { edges, vertices, ...rest } = f;
    return { ...rest, triStart: group.start, triCount: group.count, ...(edges ? { edges } : {}), ...(vertices ? { vertices } : {}) };
  });
}

/** Observe one rebuilt body. */
export function observeBody(
  occ: OccApi,
  id: string,
  shape: ShapeHandle,
  featureIds: string[],
  mesh?: { faceGroups?: { start: number; count: number }[] },
): BodyObservation {
  const { bounds, mass } = observedMass(occ, shape);
  return { id, featureIds, bounds, mass, ...observedTopology(occ, shape, mesh) };
}

/**
 * Observe a whole rebuild.
 *
 * `digest` is supplied by the caller rather than computed here: whoever ran the rebuild knows what
 * document text it ran on, and re-deriving a digest from the in-memory document would produce one that
 * matches nothing the client is holding.
 */
export function observeRebuild(
  result: RebuildResult,
  documentId: string,
  digest: string,
  {
    meshes = true,
    origins = false,
    sources: observedSources,
    reuse,
    observed,
    instances,
  }: {
    meshes?: boolean;
    origins?: boolean;
    sources?: Map<ShapeHandle, BodyObservation>;
    /**
     * A body's observation made before, for a body whose shape is the same (`eval/src/engine.ts`: a kept state of the
     * feature cache the last observe of the document observed): taken, with this body's id and features, and neither
     * observed nor meshed again. Not read with `origins`.
     */
    reuse?: (body: RebuildResult["meshes"][number]) => BodyObservation | undefined;
    /** Told each body observed here, as observed (before its name is put on it): what a later `reuse` may give. */
    observed?: (body: RebuildResult["meshes"][number], observation: BodyObservation) => void;
    /**
     * A body that is still its instance is answered as `instance` (its source's key and its motion), and each source once
     * in `sources`, under the key `instanceKey` gives it (`BodyObservation.instance`): the page's own kernel.
     */
    instances?: { key: (source: ShapeHandle) => string };
  } = {},
): DocumentObservation {
  // The triangles, made here when nobody read them yet. With `meshes: false` none is made, and a face has no
  // `triStart`: a caller that prints no triangle (the command line's observe, a bill of materials) does not wait for
  // a mesher that is quadratic in a planar face's holes.
  // Read for a body observed here only: a body `reuse` gives is not meshed.
  const meshOf = (m: RebuildResult["meshes"][number]) => (meshes ? m.mesh : undefined);
  const bodies: BodyObservation[] = [];
  const bodyMs: Record<string, number> = {};
  // A body that is its instance is its source's observation, moved: each source is observed once (`./instances.ts`).
  // `sources`: the caller's map, which keeps them (a placed document's kept build: `./placed-builds.ts`).
  const sources = observedSources ?? new Map<ShapeHandle, BodyObservation>();
  const answeredSources: Record<string, BodyObservation> = {};
  for (const m of result.meshes) {
    const i = instances ? m.instance : undefined;
    if (i && instances) {
      // A copy of a source the answer holds once: its box, its mass moved, and the source's key and motion.
      const started = performance.now();
      try {
        const key = instances.key(i.source);
        const source = answeredSources[key] ?? (answeredSources[key] = sources.get(i.source) ?? sources.set(i.source, i.built ? (meshes ? i.built.observation : withoutTriangles(i.built.observation)) : observeBody(result.occ, key, i.source, [], meshes ? i.mesh : undefined)).get(i.source)!);
        const bb = translatedBounds(source.bounds, i.matrix) ?? result.occ.getBoundingBox(m.shape);
        const moved = movedMass(source, i.matrix);
        bodies.push({ id: m.id, featureIds: m.featureIds as string[], bounds: { min: bb.min as Vec3, max: bb.max as Vec3 }, mass: moved, faces: [], edges: [], vertices: [], instance: { source: key, matrix: [...i.matrix] } });
      } catch (e) {
        result.errors[m.id as never] = `could not observe body: ${e instanceof Error ? e.message : String(e)}`;
      }
      bodyMs[m.id] = Math.round((performance.now() - started) * 10) / 10;
      continue;
    }
    const before = origins ? undefined : reuse?.(m);
    if (before) {
      bodies.push({ ...before, id: m.id, featureIds: m.featureIds as string[] });
      continue;
    }
    const started = performance.now();
    try {
      const i = m.instance;
      if (i) {
        const source = sources.get(i.source) ?? sources.set(i.source, i.built ? (meshes ? i.built.observation : withoutTriangles(i.built.observation)) : observeBody(result.occ, m.id, i.source, [], meshes ? i.mesh : undefined)).get(i.source)!;
        const bb = translatedBounds(source.bounds, i.matrix) ?? result.occ.getBoundingBox(m.shape);
        bodies.push(movedObservation(source, i.matrix, m.id, m.featureIds as string[], { min: bb.min as Vec3, max: bb.max as Vec3 }));
      } else
        bodies.push(
          observeBody(result.occ, m.id, m.shape, m.featureIds as string[], meshOf(m)),
        );
      if (!origins) observed?.(m, { ...bodies[bodies.length - 1]! });
    } catch (e) {
      // One body whose topology the kernel refuses must not cost the other nine. It is recorded as a
      // per-body error in the same channel per-FEATURE errors already use, so a client sees "this body
      // could not be observed" rather than a body that silently is not there.
      result.errors[m.id as never] = `could not observe body: ${
        e instanceof Error ? e.message : String(e)
      }`;
    }
    bodyMs[m.id] = Math.round((performance.now() - started) * 10) / 10;
  }
  // `origins`: each face's feature (`madeBy`), read on the rebuild's snapshots. A semantic diff asks for it; a viewer
  // does not wait for it.
  if (origins && result.snapshots) {
    const snapshots = result.snapshots;
    for (const body of bodies) {
      const m = result.meshes.find((x) => x.id === body.id)!;
      try {
        const transform = result.doc.bodyMeta?.[m.id as never]?.transform;
        const made = faceOrigins(
          { occ: result.occ, bodies: [m.shape], snapshot: (f) => snapshots.get(f) ?? null, unplace: (_b, p) => unplaced(p, transform) },
          m.shape,
          m.featureIds as string[],
        );
        body.faces.forEach((f) => {
          const by = made[f.index];
          if (by !== undefined) f.madeBy = by;
        });
      } catch {
        /* a body whose faces the snapshots cannot place has faces with no origin: the diff matches them by shape */
      }
    }
  }
  // Each body as every answer names it: the document's id where it is not the rebuild's, its name and part number.
  bodyIdentities(result.doc, bodies).forEach((named, i) => {
    Object.assign(bodies[i]!, named.rebuildId ? { declaredId: named.id } : {}, { name: named.name }, named.partNumber ? { partNumber: named.partNumber } : {});
  });
  const { status, failures, pending } = buildOutcome(result.doc, result.errors as Record<string, string>, result.pending);
  return {
    documentId,
    digest,
    bodies,
    errors: result.errors as Record<string, string>,
    ...(Object.keys(answeredSources).length ? { sources: answeredSources } : {}),
    status,
    failures,
    ...(pending.length ? { pending } : {}),
    rebuildMs: result.timeMs,
    ...(result.featureMs ? { featureMs: result.featureMs } : {}),
    ...(result.reused?.length ? { reused: result.reused as string[] } : {}),
    bodyMs,
    ...(meshes && result.meshMs ? { meshMs: { ...result.meshMs } } : {}),
    holes: result.holes ?? [],
    ...sheetAndFrames(result),
    ...((sections) => (sections.length ? { sections } : {}))(observeSections(result)),
  };
}

/** The flat patterns on their planes and the frames' members, when the part has any. */
function sheetAndFrames(result: RebuildResult): Pick<DocumentObservation, "flatPatterns" | "frames"> {
  const flats = flatPatternsOf(result);
  const frames = result.frames ?? {};
  return { ...(Object.keys(flats).length ? { flatPatterns: flats } : {}), ...(Object.keys(frames).length ? { frames } : {}) };
}
