// THE NAMED OPERATIONS ON A BUILD THAT IS ALREADY MADE: export (STEP, IGES), measure, interference and tessellate.
//
// One copy for both places that answer them (docs/local-platform.md § kernels): the 3D service rebuilds through
// ./rebuilds.ts and calls these (./kernel-ops.ts), and the page's kernel calls them on its own rebuild (./engine.ts).
// A rebuild here is never started: the caller hands over the build, and the caller refuses one that is not whole.
// No renderer and no Node module, so the page's worker bundles it.
import { bodyName } from "@commandagi/3d-core/body-names";
import { stepStructure } from "@commandagi/3d-core/step-structure";
import { writeStepPmi } from "@commandagi/3d-core/step-pmi";
import type { InterferenceReport } from "@commandagi/3d-core/interference";
import type { PlacedAssembly, PlacedDocuments } from "@commandagi/3d-core/linked-parts";
import { encodeMesh, type BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { selectedBodyIds } from "@commandagi/3d-core/design-checks";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { interference } from "@commandagi/app-3d-design/ui/model/interference";
import type { OccApi, ShapeHandle } from "@commandagi/app-3d-design/ui/kernel/occ/api";

/** What every operation here reads of a rebuild: its document, kernel, bodies, meshes and holes. */
export interface Built {
  result: {
    doc: ThreeDDocument;
    occ: OccApi;
    bodies: { id: string; shape: ShapeHandle; featureIds: readonly string[] }[];
    meshes: { id: string; shape: ShapeHandle }[];
    holes?: unknown;
  };
  placed?: PlacedDocuments;
  assemblies?: PlacedAssembly[];
}

/** How a request names one entity — the payload's own addressing, and the only one that crosses a wire. */
export interface EntityRef {
  /** The body id from the observation (the feature that made it). */
  body: string;
  kind: "body" | "face" | "edge" | "vertex";
  /** Index into that body's `faces` / `edges` / `vertices`. Omitted for `kind: "body"`. */
  index?: number;
}

/**
 * Resolve an {@link EntityRef} to a live OCC handle.
 *
 * The sub-shape lists here are produced by the SAME explorer calls the observation used, so index `n` means the same
 * edge in both. If those two ever diverge, this resolves silently to the wrong entity — which is why they stay one call
 * (`occ.getEdges(shape)`), not two implementations that agree today.
 */
export function resolveEntity(occ: OccApi, result: Built["result"], ref: EntityRef): ShapeHandle {
  if (!ref || typeof ref.body !== "string") throw new Error("an entity is { body, kind: body | face | edge | vertex, index? }");
  const body = result.meshes.find((m) => m.id === ref.body);
  if (!body) throw new Error(`no such body "${ref.body}" in this rebuild (it has ${result.meshes.map((m) => m.id).join(", ") || "none"})`);
  if (ref.kind === "body") return body.shape;
  const i = ref.index ?? -1;
  const list = ref.kind === "face" ? occ.getFaces(body.shape) : ref.kind === "edge" ? occ.getEdges(body.shape) : occ.getVertices(body.shape);
  const handle = list[i];
  if (handle === undefined) {
    throw new Error(
      `${ref.kind} index ${i} is out of range for body "${ref.body}" (it has ${list.length}). ` +
        `The document may have changed since the observation this index came from — compare digests.`,
    );
  }
  return handle;
}

/**
 * The bodies a request names (`bodies`), each by its id in the code, its name, its part number or the rebuild's id, as
 * a design check names them; all of them when it names none.
 */
export function chosen<B extends { id: string; featureIds: readonly string[] }>(result: { doc: ThreeDDocument; bodies: B[] }, wanted: readonly string[] | undefined): B[] {
  if (!wanted) return result.bodies;
  const ids = selectedBodyIds(result.doc, result.bodies, wanted);
  return result.bodies.filter((b) => ids.has(b.id));
}

// ── export ──────────────────────────────────────────────────────────────────────────────────────

export interface ExportParams {
  format: "step" | "iges";
  /** Export only these bodies. Absent = the whole document. */
  bodies?: string[];
}

export interface ExportResult {
  content: string;
  /**
   * STEP: each body exported, as the file holds it: its id and name in the document (`dock/vee_block_0`), the product
   * it is a use of and its part number; and the root assembly's name, when it is one.
   */
  products?: { body: string; id: string; name: string; product: string; partNumber?: string }[];
  assembly?: string;
  /**
   * STEP: the document's tolerances, datums and surface finishes the file carries as AP242 semantic PMI
   * (`@commandagi/3d-core/step-pmi`): the id of each written, and each not written with the reason.
   */
  pmi?: { written: string[]; unplaced: { id: string; reason: string }[] };
}

/** The request's format, or the sentence that refuses it: checked before any rebuild. */
export function checkExport(p: Partial<ExportParams>): void {
  if (p.format !== "step" && p.format !== "iges") throw new Error(`format is "step" or "iges", not ${JSON.stringify(p.format)}`);
}

/**
 * Exact CAD interchange. A STEP file holds products and their uses (`@commandagi/3d-core/step-structure`): a part used
 * N times is one product with N occurrences, a placed assembly a product of its own, each named and numbered as every
 * other answer names the body (`@commandagi/3d-core/body-names`).
 */
export function exportBuilt({ result, placed, assemblies }: Built, p: ExportParams): ExportResult {
  checkExport(p);
  if (!result.bodies.length) throw new Error("nothing to export: the rebuild produced no solids");
  const occ = result.occ;
  const bodies = chosen(result, p.bodies);
  if (!bodies.length) throw new Error(`no bodies matched ${JSON.stringify(p.bodies)}`);
  if (p.format === "iges") {
    // The same rebuild as the STEP path, so an IGES and a STEP of a document are exports of identical geometry.
    const iges = occ.exportIGES(bodies.map((b) => b.shape));
    if (!iges) throw new Error("the IGES exporter produced nothing");
    return { content: iges };
  }
  const structure = stepStructure(result.doc, bodies as never, { whole: bodies.length === result.bodies.length, assemblies: assemblies ?? [], placed: placed ?? {} });
  const shapes = new Map(bodies.map((b) => [b.id, b.shape]));
  const step = occ.exportStepProducts(structure.root, (id) => shapes.get(id)!);
  if (!step) throw new Error("the exporter produced nothing");
  const pmi = writeStepPmi(step, { annotations: result.doc.annotations, holes: result.holes as never }, { productOf: (body) => structure.bodies.find((b) => b.body === body)?.product });
  return {
    content: pmi.text,
    products: structure.bodies,
    ...(pmi.written.length || pmi.unplaced.length ? { pmi: { written: pmi.written, unplaced: pmi.unplaced } } : {}),
    ...(structure.root.kind === "assembly" ? { assembly: structure.root.name } : {}),
  };
}

// ── measure ─────────────────────────────────────────────────────────────────────────────────────

/** One thing to measure: `distance` and `closest` take two entities; `angle` two faces; `radius` and `length` one. */
export interface Measure {
  quantity: "distance" | "angle" | "radius" | "closest" | "length";
  a: EntityRef;
  b?: EntityRef;
}

export interface MeasureResult {
  value?: number;
  points?: { a: [number, number, number]; b: [number, number, number] };
}

const QUANTITIES = ["distance", "angle", "radius", "closest", "length"];
const ONE_ENTITY = new Set(["radius", "length"]);

/** The request's measures, or the sentence that refuses them: checked before any rebuild. */
export function checkMeasures(measures: unknown): asserts measures is Measure[] {
  if (!Array.isArray(measures) || measures.length === 0)
    throw new Error(`measures is a list of { quantity: ${QUANTITIES.map((q) => `"${q}"`).join(" | ")}, a, b? }, one or more`);
  if (measures.length > 2000) throw new Error("measures holds at most 2000 entries");
  measures.forEach((m: Measure, i) => {
    if (!m || !QUANTITIES.includes(m.quantity)) throw new Error(`measures[${i}].quantity is one of ${QUANTITIES.join(", ")}`);
    if (!ONE_ENTITY.has(m.quantity) && !m.b) throw new Error(`measures[${i}]: "${m.quantity}" needs two entities (a and b)`);
  });
}

/**
 * The measurements a payload can only ALMOST answer: it answers the exact cases (vertex-to-vertex distance, the angle
 * between two PLANAR faces) and refuses the rest rather than approximating. All of them on one build.
 */
export function measureBuilt({ result }: Built, measures: Measure[]): { results: MeasureResult[] } {
  checkMeasures(measures);
  const { occ } = result;
  return {
    results: measures.map((m, i) => {
      try {
        const a = resolveEntity(occ, result, m.a);
        const b = m.b ? resolveEntity(occ, result, m.b) : (0 as ShapeHandle);
        switch (m.quantity) {
          case "distance":
            return { value: occ.measureDistance(a, b) };
          case "angle":
            return { value: occ.measureAngle(a, b) };
          case "radius":
            return { value: occ.measureRadius(a) };
          case "length":
            if (m.a.kind !== "edge") throw new Error('"length" is of one edge');
            return { value: occ.edgeLength(a) };
          case "closest": {
            const p = occ.getClosestPoints(a, b);
            return { points: { a: p.point1 as [number, number, number], b: p.point2 as [number, number, number] } };
          }
        }
      } catch (e) {
        throw new Error(`measures[${i}]: ${e instanceof Error ? e.message : String(e)}`);
      }
    }),
  };
}

// ── interference ────────────────────────────────────────────────────────────────────────────────

export interface InterferenceParams {
  /** Also report pairs that share no volume and are nearer than this (mm). */
  clearance?: number;
  /** Compare only these bodies. Absent = every body. */
  bodies?: string[];
}

/**
 * Every pair of bodies that occupies the same space, and every pair nearer than a clearance, in one build. A screw in a
 * tapped hole is an engagement, not a clash, when the document declares the thread (`@commandagi/3d-core/interference`).
 */
export function interferenceBuilt({ result }: Built, p: InterferenceParams): InterferenceReport {
  if (result.bodies.length === 0) throw new Error("nothing to compare: the rebuild produced no solids");
  return interference(result as never, { ...(p.clearance !== undefined ? { clearance: p.clearance } : {}), ...(p.bodies ? { bodies: chosen(result, p.bodies).map((b) => b.id) } : {}) });
}

// ── tessellate ──────────────────────────────────────────────────────────────────────────────────

export interface TessellateParams {
  /**
   * Chord deflection in mm. Smaller is finer. The client already holds ONE tessellation from `/observe`; this exists for
   * an EXPORT at a chosen quality, which is a different mesh and must not be silently served from the one in hand.
   */
  deflection: number;
  /** Tessellate only these bodies. Absent = the whole document. */
  bodies?: string[];
}

export interface TessellatedBody {
  id: string;
  name: string;
  triangles: number;
  /** The triangles, as `/observe` sends a body's (`@commandagi/3d-core/mesh-transfer`). */
  mesh: BodyMeshTransfer;
}

/** The request's deflection, or the sentence that refuses it: checked before any rebuild. */
export function checkTessellate(p: Partial<TessellateParams>): void {
  if (!(typeof p.deflection === "number" && Number.isFinite(p.deflection) && p.deflection > 0))
    throw new Error("deflection is the chord tolerance in millimetres, a number greater than 0 (0.1 is the editor's own)");
}

export function tessellateBuilt({ result }: Built, p: TessellateParams): TessellatedBody[] {
  checkTessellate(p);
  const { occ } = result;
  const bodies = chosen(result, p.bodies);
  if (!bodies.length) throw new Error(p.bodies ? `no bodies matched ${JSON.stringify(p.bodies)}` : "nothing to tessellate: the rebuild produced no solids");
  return bodies.map((b) => {
    const mesh = occ.mesh(b.shape, p.deflection);
    return { id: b.id, name: bodyName(result.doc, b as never), triangles: mesh.indices.length / 3, mesh: encodeMesh(b.id, mesh as never) };
  });
}
