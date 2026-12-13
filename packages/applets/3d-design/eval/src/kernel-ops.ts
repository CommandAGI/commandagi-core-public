// THE NAMED KERNEL OPERATIONS — the small, explicit set a payload deliberately cannot answer.
//
// `model/observation.ts` carries everything the editor ASKS about a document, and `occ/payload.ts`
// answers those queries client-side with no kernel. What it refuses is everything whose answer is
// UNBOUNDED or QUERY-DEPENDENT: you cannot precompute the exact minimum distance between every pair of
// entities, or a STEP file, or a 2D projection from an arbitrary direction. Enumerating them in the
// payload would mean enumerating every pair of entities in advance.
//
// So they are requests, and there are six of them. Each is named on the error `payloadOcc` throws, so
// a developer who hits one is told which route replaces the call rather than being told "unsupported".
//
// Entities are addressed the way the payload addresses them — a body id plus a face/edge/vertex INDEX —
// never by `ShapeHandle`. A handle indexes an in-process store and means nothing across a wire; a
// request carrying one would look addressable and resolve to a different shape or to nothing at all.
//
// EVERY ONE OF THEM REFUSES A BUILD THAT IS NOT WHOLE (`@commandagi/3d-core/build-status`). What leaves here is an
// artifact or a measurement: a STEP file that a shop cuts, a distance that a tolerance stack reads. A rebuild keeps
// going past a feature it cannot make, so until 2026-10-13 `/export` answered 200 with a valid STEP of a deck plate
// that had lost its four counterbores and its edge breaks. `rebuilt` is the one door to a rebuild in this file, and it
// throws `BuildFailedError` with the list of what failed.
import { assertBuilt } from "@commandagi/3d-core/build-status";
import { bodyName } from "@commandagi/3d-core/body-names";
import type { InterferenceReport } from "@commandagi/3d-core/interference";
import { encodeMesh } from "@commandagi/3d-core/mesh-transfer";
import { checkGeometry } from "@commandagi/app-3d-design/ui/model/check-geometry";
import { atQuantities, checksWithoutBuild, checksWithoutGeometry, chosenPlan, runDesignChecks, withNotMeasured, type CheckDevices, type CheckReport, type NotMeasured } from "@commandagi/3d-core/design-checks";
import { allEdgeRefs } from "@commandagi/app-3d-design/ui/model/topology";
import { facesPicked } from "@commandagi/app-3d-design/ui/model/face-picks";
import { choiceBodies, chosenCount, queryFromPick } from "@commandagi/app-3d-design/ui/model/selector-edit";
import { isTopoSelector, type ThreeDDocument, type TopoRef, type TopoTarget } from "@commandagi/3d-core/types";
import { deserializeDocument, serializeDocument } from "@commandagi/3d-core/io";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import { placedDocuments } from "@commandagi/3d-core/linked-parts";
import { billOfMaterials, bodyMetaOf, bomCsv, findMaterial, withMass, type BomLine, type EngineeringMaterial } from "@commandagi/3d-core/engineering";
import { renderSheet, VIEW_FRAMES, type SheetScene } from "@commandagi/3d-core/drawing-render";
import { sheetFile, type SheetFormat } from "@commandagi/3d-core/drawing-output";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import { observeRebuild } from "@commandagi/app-3d-design/ui/model/observe";
import { checkProcess } from "@commandagi/world/dfm.js";
// NOTE: deliberately NOT importing `@commandagi/app-3d-design/ui/model/io`. That module pulls in
// `three`, which is a RENDERER and is not a dependency of this image — the vendoring is source-level,
// so a transitive import that the monorepo satisfies locally is simply missing inside the container.
// It typechecks here and fails at `npm run selfcheck` during the docker build, which is exactly what
// that selfcheck exists to catch. `exportStep`/`exportStepBodies` were one-line wrappers over
// `occ.exportSTEP(shapes, true)`; that is inlined below rather than dragging a renderer into a
// headless geometry service.
import { kernelTrap } from "./kernel.js";
import { isKernelTrap } from "./kernel-trap.js";
import { linkedRequest, rebuildDocument, type LinkedParts } from "./rebuilds.js";
import { flowSurfaces } from "./flow-surfaces.js";
import { checkExport, checkMeasures, checkTessellate, chosen, exportBuilt, interferenceBuilt, measureBuilt, tessellateBuilt, type EntityRef, type ExportParams, type ExportResult, type InterferenceParams, type Measure, type MeasureResult, type TessellateParams, type TessellatedBody } from "./built-ops.js";

export type { LinkedParts };

export type { EntityRef };

/** What every operation's request holds. `parts`: the files the document places (`./rebuilds.ts`). */
export interface BuildRequest {
  docText: string;
  parts?: LinkedParts;
}

/**
 * Rebuild once (or take the kept rebuild of the same text and parts) and hand back the pieces every operation here
 * needs. Refuses a build that is not whole.
 */
async function rebuilt(req: BuildRequest) {
  const { kernel, result, placed, assemblies } = await rebuildDocument(req.docText, req.parts);
  assertBuilt(result);
  return { kernel, result, placed, assemblies };
}

/**
 * Whether the kernel ran out of memory or trapped (OCCT's `std::bad_alloc`, a WebAssembly trap; ./kernel-trap.ts), not
 * a feature it refused: the error says so, or a call of the kernel trapped while it built (the rebuild then reports the
 * trap as a feature's failure). The kernel is replaced before the next call (./kernel.ts).
 */
const kernelFault = (e: unknown): boolean => e instanceof RangeError || isKernelTrap(e) || kernelTrap() !== null;


// ── /export ─────────────────────────────────────────────────────────────────────────────────────

export type { ExportResult };
export interface ExportRequest extends BuildRequest, ExportParams {}

/**
 * Exact CAD interchange (./built-ops.ts `exportBuilt`). The one operation where a mesh is categorically not a
 * substitute: STEP and IGES carry the analytic surfaces, and a tessellation of them is a different, lossy artifact.
 */
export async function exportDocument(req: ExportRequest): Promise<ExportResult> {
  checkExport(req);
  return exportBuilt(await rebuilt(req), req);
}


// ── /measure ────────────────────────────────────────────────────────────────────────────────────

export type { Measure, MeasureResult };
export interface MeasureRequest extends BuildRequest {
  /** Everything to measure, on ONE build: a clearance check of forty pairs is forty entries, not forty rebuilds. */
  measures: Measure[];
}

/** The measurements a payload can only ALMOST answer (./built-ops.ts `measureBuilt`). */
export async function measure(req: MeasureRequest): Promise<{ results: MeasureResult[] }> {
  checkMeasures(req.measures);
  return measureBuilt(await rebuilt(req), req.measures);
}

// ── /interference ───────────────────────────────────────────────────────────────────────────────

export interface InterferenceRequest extends BuildRequest, InterferenceParams {}

/**
 * Every pair of bodies that occupies the same space, and every pair nearer than a clearance, in one build
 * (./built-ops.ts `interferenceBuilt`). An assembly places files as parts, so its request carries them (`parts`).
 */
export async function interferenceReport(req: InterferenceRequest): Promise<InterferenceReport> {
  return interferenceBuilt(await rebuilt(req), req);
}

// ── /drawing ────────────────────────────────────────────────────────────────────────────────────

export interface DrawingRequest extends BuildRequest {
  /** From the model toward the viewer (`@commandagi/3d-core/drawing-render` VIEW_FRAMES: the front view is [0, -1, 0]). */
  direction?: [number, number, number];
  /** Which way is UP in the resulting view. Defaults to +Z. */
  up?: [number, number, number];
  /** Project only these bodies. Absent = the whole document. */
  bodies?: string[];
  /** Section the model at a plane before projecting, for a section view. */
  section?: { origin: [number, number, number]; normal: [number, number, number] };
}

/**
 * Hidden-line-removed 2D projection — a drawing view.
 *
 * Genuinely kernel-bound: HLR needs the exact surfaces to know what occludes what. Projecting a
 * tessellation instead gives an outline that is subtly wrong at every silhouette, which on a drawing is
 * the part a machinist reads.
 */
export async function drawingView(req: DrawingRequest): Promise<unknown> {
  const { result } = await rebuilt(req);
  const { occ } = result;
  const bodies = chosen(result, req.bodies);
  if (!bodies.length) throw new Error(req.bodies ? `no bodies matched ${JSON.stringify(req.bodies)}` : "nothing to project: the rebuild produced no solids");
  const shape = bodies.length === 1 ? bodies[0]!.shape : occ.makeCompound(bodies.map((b) => b.shape));
  // A drawing view needs a view direction AND an up direction — "front" is not a single vector, it is
  // an orientation, and picking `up` implicitly is how two views of one part end up rotated relative to
  // each other. Defaults are the standard front view (the viewer on the -Y side, +Z up).
  const dir = req.direction ?? VIEW_FRAMES.front.toViewer;
  const up = req.up ?? VIEW_FRAMES.front.up;
  if (req.section) {
    return occ.projectSection(shape, req.section.origin, req.section.normal, dir, up);
  }
  return occ.projectTo2D(shape, dir, up);
}

// ── /tessellate ─────────────────────────────────────────────────────────────────────────────────

export type { TessellatedBody };
export interface TessellateRequest extends BuildRequest, TessellateParams {}

/** A mesh at a chosen quality, for an export (./built-ops.ts `tessellateBuilt`). */
export async function tessellateAt(req: TessellateRequest): Promise<TessellatedBody[]> {
  checkTessellate(req);
  return tessellateBuilt(await rebuilt(req), req);
}

// ── /dfm ────────────────────────────────────────────────────────────────────────────────────────

export interface DfmRequest extends BuildRequest {
  /** The process: `print` (FDM) or `mill` (3-axis, in the setups it is given or chooses). Laser and sheet checks take 2D cuts and bends, not a solid. */
  process: "print" | "mill";
  /** The device definition's `process.<name>` limits (docs/formats.md § manufacturability checks). */
  limits: Record<string, unknown>;
  /** A mill setup: `{ setups?: [[x, y, z], …], tools: [{ diameter_mm }], stock_top_z? }`. */
  setup?: Record<string, unknown>;
  /** The part's name in findings (the document's file name). */
  part?: string;
  /**
   * The rows of the materials tables along the document's folder, nearest first: a mill judges the part's material by
   * its family there, as its mass does. Absent: the shipped table alone.
   */
  materials?: readonly EngineeringMaterial[];
  /** Check only these bodies. Absent = every body. */
  bodies?: string[];
  /** Also return the checked bodies' tessellation with its face groups, so a client with no kernel can paint a finding's faces. */
  faces?: boolean;
}

/**
 * Manufacturability checks of the rebuilt bodies (`@commandagi/world/dfm.js`): on the rebuild's own tessellation, so a
 * finding's face index is the face the editor holds and paints. The part's frame is the build (or setup) frame: Z up.
 */
export async function dfmReport(req: DfmRequest) {
  if (req.process !== "print" && req.process !== "mill") throw new Error(`process is "print" or "mill", not ${JSON.stringify(req.process)}`);
  if (!req.limits || typeof req.limits !== "object") throw new Error("limits: the device's process limits (its definition's process.<name>)");
  const { result } = await rebuilt(req);
  const picked = new Set(chosen(result, req.bodies).map((b) => b.id));
  const meshes = result.meshes.filter((m) => picked.has(m.id));
  if (!meshes.length) throw new Error(req.bodies ? `no bodies matched ${JSON.stringify(req.bodies)}` : "nothing to check: the rebuild produced no solids");
  const bodies = meshes.map((m) => ({ body: m.id, positions: m.mesh.positions, indices: m.mesh.indices, faceGroups: m.mesh.faceGroups }));
  // A mill judges the material the document names for the part (`<body engineering={{ material }}>`).
  const ids = [...new Set(result.bodies.filter((b) => meshes.some((m) => m.id === b.id)).map((b) => bodyMetaOf(result.doc, { id: b.id, featureIds: [...b.featureIds] })?.engineering?.material).filter((x): x is string => !!x))];
  const row = ids.length === 1 ? findMaterial(ids[0]!, req.materials ?? []) : null;
  const material = ids.length === 1 ? { id: ids[0]!, ...(row?.family ? { family: row.family } : {}) } : undefined;
  const report = checkProcess(req.process, { part: req.part, bodies, ...(material ? { material } : {}) }, req.limits, req.setup);
  // The finding's `faces` are indices into the body's `faceGroups` (spans of `indices`): the same tessellation, so the index is the face.
  return req.faces ? { ...report, tessellation: meshes.map((m) => encodeMesh(m.id, m.mesh as never)) } : report;
}

// ── /edges ──────────────────────────────────────────────────────────────────────────────────────

/**
 * A ref to every edge of every body: what Fillet all edges and Chamfer all edges take. A ref is a signature the
 * rebuild matches again, so it is the kernel's to make; the editor makes the same refs from its own rebuild
 * (`allEdgeRefs`), and a host without the editor asks here.
 */
export async function edgeRefs(req: BuildRequest): Promise<TopoRef[]> {
  const { result } = await rebuilt(req);
  return allEdgeRefs(result as never);
}

// ── /faces ──────────────────────────────────────────────────────────────────────────────────────

export interface ChoicesRequest extends BuildRequest {
  /** The feature whose faces or edges these are: they are read on the bodies as they stood when it ran. */
  feature: string;
  /** Its targets (`{ kind, select }` queries and `{ kind, signature }` picks), answered in order. */
  targets: unknown[];
}

/**
 * What each target of a feature chooses now (the editor's selector editor, `ui/model/selector-edit.ts`): how many faces
 * or edges, or the query's own error; for a pick, the query that chooses what it picked. A build with a failed feature
 * still answers: a query that chooses nothing fails its feature, and the person editing it needs the 0.
 */
export async function choicesOf(req: ChoicesRequest) {
  if (typeof req.feature !== "string" || !req.feature) throw new Error("feature is the id of the feature whose targets these are");
  if (!Array.isArray(req.targets) || req.targets.length > 200) throw new Error("targets is a list of face or edge targets, at most 200");
  const { result } = await rebuildDocument(req.docText, req.parts);
  if (!result.doc.features[req.feature]) throw new Error(`no feature "${req.feature}" in this document`);
  const at = choiceBodies(result as never, req.feature);
  return {
    targets: req.targets.map((raw) => {
      const t = raw as TopoTarget;
      if (!t || typeof t !== "object" || (t.kind !== "face" && t.kind !== "edge")) return { error: "a target is { kind: face | edge, select } or { kind, signature }" };
      const counted = chosenCount(at, t);
      if (isTopoSelector(t)) return counted;
      return { ...counted, query: queryFromPick(at, t) };
    }),
  };
}

export interface FacesRequest extends BuildRequest {
  /** Face picks (`{ kind: "face", select?, signature? }`, docs/formats.md § studies), answered in order. */
  picks: unknown[];
  /** Read only these bodies' faces (a study's `material.body`: the bodies its STEP holds). Absent = every body. */
  bodies?: string[];
}

/**
 * Which B-rep faces each face pick finds on the built part (`ui/model/face-picks.ts`, the one reading of the rule):
 * each face by body id and face index (the observation's and the tessellation's), with its type, centre of mass,
 * area, normal and box, which the `fea` kernel matches its faces by. A pick by `signature` or `createdBy` is answered
 * here only: they need the rebuild's own history. A pick that cannot be read is `{ refused }`; the others still answer.
 */
export async function facesOf(req: FacesRequest) {
  if (!Array.isArray(req.picks) || req.picks.length > 500) throw new Error("picks is a list of face picks, at most 500");
  const { result } = await rebuilt(req);
  if (!result.bodies.length) throw new Error("no faces to pick: the rebuild produced no solids");
  const only = req.bodies ? chosen(result, req.bodies).map((b) => b.id) : undefined;
  if (only && !only.length) throw new Error(`no bodies matched ${JSON.stringify(req.bodies)}`);
  return {
    picks: facesPicked(
      { occ: result.occ as never, bodies: result.bodies, snapshots: result.snapshots, transform: (id) => result.doc.bodyMeta?.[id]?.transform },
      req.picks,
      only,
    ),
  };
}

// ── /surfaces ───────────────────────────────────────────────────────────────────────────────────

export interface SurfacesRequest extends BuildRequest {
  /** The fluid's body (a flow study's `<fluid body>`). Absent: the document's one body. */
  body?: string;
  /** Each inlet's and each outlet's id and face pick (a flow study's `<inlet id faces>`, `<outlet id faces>`). */
  inlets: { id: string; faces: unknown }[];
  outlets: { id: string; faces: unknown }[];
  /** The chord tolerance of the tessellation. @unit mm @default the body's diagonal / 500 */
  deflection?: number;
}

/**
 * The surfaces a flow study's case is meshed from (`./flow-surfaces.ts`): the body's closed surface as STL patches in
 * metres (one per inlet and per outlet, named by its id, and the walls), the block that covers it and a point inside
 * it. Each inlet's and outlet's faces are what its pick finds (`facesPicked`, the one reading of a pick, which the
 * study mode draws).
 */
export async function surfacesOf(req: SurfacesRequest) {
  const { result } = await rebuilt(req);
  if (!result.bodies.length) throw new Error("no surfaces: the rebuild produced no solids");
  const body = req.body !== undefined ? result.bodies.find((b) => b.id === req.body) : result.bodies.length === 1 ? result.bodies[0] : undefined;
  if (!body)
    throw new Error(req.body !== undefined ? `no body ${JSON.stringify(req.body)} (${result.bodies.map((b) => b.id).join(", ")})` : `the part has ${result.bodies.length} bodies: name the fluid's (${result.bodies.map((b) => b.id).join(", ")})`);
  const occ = result.occ;
  const ends = [...(req.inlets ?? []).map((p) => ({ ...p, role: "inlet" as const })), ...(req.outlets ?? []).map((p) => ({ ...p, role: "outlet" as const }))];
  if (!ends.every((p) => p && typeof p.id === "string")) throw new Error("inlets and outlets are lists of { id, faces }");
  const answers = facesPicked({ occ: occ as never, bodies: result.bodies, snapshots: result.snapshots, transform: (id) => result.doc.bodyMeta?.[id]?.transform }, ends.map((p) => p.faces), [body.id]);
  const picked = ends.map((p, i) => {
    const a = answers[i]!;
    if ("refused" in a) throw new Error(`the ${p.role} ${p.id} pick: ${a.refused}`);
    return { name: p.id, role: p.role, faces: a.faces.map((f) => f.index) };
  });
  const box = occ.getBoundingBox(body.shape);
  const diagonal = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
  const deflection = req.deflection ?? diagonal / 500;
  if (!(Number.isFinite(deflection) && deflection > 0)) throw new Error("deflection is the chord tolerance in millimetres, a number greater than 0");
  const mesh = occ.mesh(body.shape, deflection);
  if (!mesh.faceGroups?.length) throw new Error("the tessellation names no faces: the patches cannot be told apart");
  return { body: body.id, name: bodyName(result.doc, body), units: "m", deflection, ...flowSurfaces(mesh as never, picked) };
}

// ── /sheet ──────────────────────────────────────────────────────────────────────────────────────

export interface SheetRequest extends BuildRequest {
  /** The id of the sheet to draw. Absent: the document's first sheet. */
  sheet?: string;
  /** @default "svg" */
  format?: SheetFormat;
  /** The rows of the caller's own materials tables, nearest first (the title block's material and mass). */
  materials?: EngineeringMaterial[];
  /** The revision the title block says: a release's rev, over what the sheet's `title.revision` says. */
  revision?: string;
}

export interface SheetResult {
  sheet: string;
  format: SheetFormat;
  mime: string;
  extension: string;
  /** The file's text (SVG, DXF). */
  content?: string;
  /** The file's bytes (PDF), base64. */
  contentBase64?: string;
  /** How many sheets: more than one when the hole table goes on (a PDF's pages; an SVG's or DXF's files). */
  sheets: number;
  /** The further sheets' files (SVG, DXF), in order. */
  continued?: { content: string }[];
  /** What the sheet measured on this rebuild: each dimension's value and text. */
  dimensions: SheetScene["dimensions"];
  views: SheetScene["views"];
  title: SheetScene["title"];
  warnings: string[];
}

/** One rebuild as the drawing and the bill of materials read it: the document, its observation with masses, its result. */
async function observed(req: BuildRequest, materials: readonly EngineeringMaterial[] = [], whole = true, meshes = true) {
  const { doc, result, placed } = await rebuildDocument(req.docText, req.parts);
  if (whole) assertBuilt(result);
  const observation: DocumentObservation = withMass(doc, observeRebuild(result as never, doc.id, "", { meshes }), materials);
  return { doc, observation, result, placed };
}

/**
 * An engineering drawing sheet of the document, as a file.
 *
 * The sheet is a declaration in the document (`<sheet>`): it holds no geometry. The views are projected from THIS
 * rebuild, the dimensions are measured on it and the title block is read from the document's engineering data, so
 * the drawing follows the model. A build that is not whole draws no sheet, as it writes no STEP file: a drawing of a
 * part with a missing feature would look complete.
 */
export async function drawingSheet(req: SheetRequest): Promise<SheetResult> {
  const sheets = deserializeDocument(req.docText).drawings ?? [];
  if (!sheets.length) throw new Error("the document declares no drawing sheet: add a <sheet id views> element");
  const declared = req.sheet ? sheets.find((s) => s.id === req.sheet) : sheets[0];
  if (!declared) throw new Error(`no sheet "${req.sheet}" (the document has ${sheets.map((s) => s.id).join(", ")})`);
  const sheet = req.revision ? { ...declared, title: { ...declared.title, revision: req.revision } } : declared;
  const { doc, observation, result } = await observed(req, req.materials);
  const meshes = result.meshes.map((m) => ({ id: m.id, positions: m.mesh.positions, indices: m.mesh.indices }));
  const scene = renderSheet({ sheet, doc, observation, meshes, materials: req.materials ?? [] });
  const file = sheetFile(scene, req.format ?? "svg");
  return {
    sheet: sheet.id,
    format: file.format,
    mime: file.mime,
    extension: file.extension,
    ...(file.text !== undefined ? { content: file.text } : {}),
    ...(file.bytes ? { contentBase64: Buffer.from(file.bytes).toString("base64") } : {}),
    // The further sheets of a long hole table: in a PDF they are its pages; an SVG or a DXF has a file for each.
    ...(file.continued ? { continued: file.continued.map((content) => ({ content })) } : {}),
    sheets: 1 + (scene.continued?.length ?? 0),
    dimensions: scene.dimensions,
    views: scene.views,
    title: scene.title,
    warnings: scene.warnings,
  };
}

// ── /bom ────────────────────────────────────────────────────────────────────────────────────────

export interface BomRequest extends BuildRequest {
  materials?: EngineeringMaterial[];
}

/**
 * The bill of materials of a document: its own bodies and, for an assembly, each placed file that `parts` holds
 * (`./rebuilds.ts`: `3d:name:<the name the placement gives>`), each with its engineering data and its mass from its
 * own rebuild. A placed file that was not sent, or that does not open, is a line with its name. A feature that failed
 * does not stop the list: a line's mass is then of what was built, and `failures` says what was not.
 */
export async function billOfMaterialsOf(req: BomRequest): Promise<{ lines: BomLine[]; csv: string; failures: Record<string, string>; warnings?: string[] }> {
  // A bill of materials reads masses and engineering data: no triangle.
  const main = await observed(req, req.materials, false, false);
  // Each file the document places (a placed assembly's members are placed in it), from its own rebuild.
  const placed = new Map<string, { doc: ThreeDDocument; observation?: DocumentObservation }>();
  for (const f of Object.values(main.doc.features)) {
    if (f.type !== "externalPart" || f.suppressed) continue;
    const key = linkedModelCacheKey(f);
    const doc = main.placed[key];
    if (!doc || placed.has(key)) continue;
    const sent = req.parts?.[key];
    try {
      const built = await observed({ docText: sent && "docText" in sent ? sent.docText : serializeDocument(doc), parts: req.parts }, req.materials, false, false);
      placed.set(key, { doc: built.doc, observation: built.observation });
    } catch {
      // The part's text does not open: it stays a line with its name.
    }
  }
  const lines = billOfMaterials(main.doc, { observation: main.observation, resolve: (f) => placed.get(linkedModelCacheKey(f)) ?? null, materials: req.materials ?? [] });
  // A grade that no materials table has gives no density, so no mass: said, not left blank.
  const unknown = [...new Set(lines.map((l) => l.material?.trim()).filter((m): m is string => !!m && !findMaterial(m, req.materials ?? [])))];
  const warnings = unknown.map((m) => `the material ${m} (${lines.filter((l) => l.material?.trim() === m).map((l) => l.part).join(", ")}) is not a row of any materials table`);
  return { lines, csv: bomCsv(lines), failures: main.observation.errors, ...(warnings.length ? { warnings } : {}) };
}

// ── /check ──────────────────────────────────────────────────────────────────────────────────────

/**
 * The checks a document declares (`<check>`), run on one build: every finding with its world and body-local
 * location and its part number, the document's `<accept>` and `<permitted>` applied
 * (`@commandagi/3d-core/design-checks`). A document that declares none gets the interference check (and the fastener
 * check when it places fasteners). A manufacturability check (`printability`, `mill`) judges by the process limits of
 * the device definition it names; the service has no files, so the caller sends each definition's `process` block in
 * `devices`, by the ref the check names. `quantities`: the product quantities its cost check prices in place of its own. `materials`: the rows of the caller's materials tables, nearest first; with
 * them, a grade that no table has is a warning of the process check. `raw`: the interference findings the accepts hide
 * too (`CheckReport.raw`, `commandagi check --raw`), the verdict unchanged.
 */
export async function designCheckReport(asked: BuildRequest & { devices?: CheckDevices; materials?: EngineeringMaterial[]; only?: string[]; quantities?: number[]; raw?: boolean; notMeasured?: NotMeasured[] }): Promise<CheckReport> {
  // `only`: the checks of the plan to run, by id (`onlyChecks`), a placed file's (`<placement>/<id>`) too, so it is
  // chosen on the document as linked.
  const only = asked.only ?? [];
  const req = asked;
  // A document of no body whose checks measure nothing is checked as the host checks it, with no rebuild.
  const unbuilt = checksWithoutGeometry(atQuantities(deserializeDocument(req.docText), req.quantities), req.devices ?? {}, placedDocuments(req.parts), req.materials, only);
  if (unbuilt) return withNotMeasured(unbuilt, req.notMeasured);
  // A kernel that runs out of memory stops only what measures: the bill of materials is the document's parts, and the
  // logistics checks price them from what the code states (`checksWithoutBuild`), the failure an error of its own.
  const withoutBuild = (e: unknown): CheckReport => {
    const { doc, placed } = linkedRequest(req.docText, req.parts);
    const failure = `${kernelTrap() ?? (e instanceof Error ? e.message : String(e))} (the 3D kernel ran out of memory)`;
    return withNotMeasured(checksWithoutBuild(atQuantities(doc, req.quantities), failure, req.devices ?? {}, placed, req.materials, only), req.notMeasured);
  };
  const started = performance.now();
  let built: Awaited<ReturnType<typeof rebuilt>>;
  try {
    built = await rebuilt(req);
  } catch (e) {
    if (kernelFault(e)) return withoutBuild(e);
    throw e;
  }
  const { result, placed } = built;
  const builtMs = performance.now() - started;
  // `quantities` (a plan's or an assembly's) price the kept build: they are not in its text, so they cost no rebuild.
  const { doc: judged, plan } = chosenPlan(atQuantities(result.doc, req.quantities), only);
  let geometry: ReturnType<typeof checkGeometry>;
  try {
    geometry = checkGeometry(result as never, plan);
  } catch (e) {
    if (kernelFault(e)) return withoutBuild(e);
    throw e;
  }
  // A trap that a measurement caught and went on from: its facts were read from a damaged heap.
  const trap = kernelTrap();
  if (trap) return withoutBuild(new Error(trap));
  // The build every check shares: the rebuild (none when it was kept from an earlier op) and the bodies' facts.
  return { ...withNotMeasured(runDesignChecks(judged, geometry, plan, req.devices ?? {}, placed, req.materials, { raw: req.raw }), req.notMeasured), buildMs: Math.round(builtMs + (geometry.ms?.bodies ?? 0)) };
}
