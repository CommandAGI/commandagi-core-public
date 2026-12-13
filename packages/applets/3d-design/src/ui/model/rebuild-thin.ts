// REBUILD WITHOUT A KERNEL — the client half of the thin CAD client.
//
// ## The observation that makes this small
//
// `rebuild()` already tolerates a kernel that refuses. It catches per-feature errors and carries on
// (`rebuild.ts`, the evaluation-order loop), because a history-based modeller must let downstream features
// run when an upstream one fails. And it already has a kernel-free mode — `KERNEL_FREE_SENTINEL` — used
// today by `ThreeDScene` for documents made entirely of meshes and captured data.
//
// So a client with no OpenCASCADE does not need a second rebuild implementation. It runs the SAME
// `rebuild()` with a kernel whose `occ` is backed by the server's observation and whose `gcs` is the
// real PlaneGCS (497 KB, and it stays local because it constrains how things move WHILE EDITING). What
// comes back is everything that never needed the b-rep kernel — mesh bodies, point clouds, splats,
// scan volumes, molecules, skeletons, solved sketches, datum planes — plus one recorded error per
// b-rep feature, which the server has already built anyway.
//
// This module is the merge: take the local result, put the server's bodies and triangles in, and
// reconcile the errors so the ones that merely say "this needed the kernel" do not reach the user as
// failures.
//
// ## Why not split rebuild() instead
//
// Because a second implementation of "what does this document contain" is the thing that drifts. The
// kernel-free feature handling is ~40 feature types deep; forking it would produce a client that slowly
// stops agreeing with the server about what a document is, and the disagreement would show up as
// geometry that is subtly present in one and absent in the other.
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { Id } from "@commandagi/3d-core/ids";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { decodeMesh } from "@commandagi/3d-core/mesh-transfer";
import type { GcsApi } from "@commandagi/gcs-core";
import type { Kernel } from "../kernel";
import { KernelOnlyOperationError, payloadKernel } from "../kernel/occ/payload";
import { cosmeticThreadRings } from "./cosmetic-threads";
import { instanceMeshOf } from "./instances";
import type { MeshData } from "../kernel/occ/api";
import { rebuild, rodsAndPorts, type LoadedPart, type RebuildResult, type SolvedSketchInfo } from "./rebuild";
import { prepareMountedSketch } from "@commandagi/2d-core/sketch";
import { sketchProjectionFixer } from "./sketch/projections";
import { remakeTexts, sketchRecordFixer } from "./sketch/makers";
import { solveSketch } from "./sketch/solver";
import { sketchRegions } from "./sketch/loops";

/** What went wrong, split by whose problem it is. */
export interface ThinRebuildDiagnostics {
  /**
   * Features whose LOCAL evaluation asked for the kernel. Expected, not failures: the server built
   * these, and they are recorded only so a reader can tell this is the thin path rather than a
   * document full of broken features.
   */
  deferredToServer: Id[];
  /** Bodies the observation describes that arrived with no triangles — a real fault, and visible. */
  missingMeshes: string[];
}

export interface ThinRebuildResult extends RebuildResult {
  /** The observation this was built from, for anything that wants to query beyond `occ`. */
  observation: DocumentObservation;
  diagnostics: ThinRebuildDiagnostics;
}

/**
 * Build a `RebuildResult` from a server observation plus the local, kernel-free half.
 *
 * `gcs` is the REAL PlaneGCS. That is the whole point of the split: a sketch gesture (a new constraint,
 * a released drag) must answer in a frame, while the b-rep kernel runs on the server. NOTE the solve is
 * per COMMIT (pointer-up → commitDoc → rebuild), not per pointermove as this comment and the decision
 * note once said — a drag follows the cursor through `dragOverride` and solves on release. Which is why
 * {@link solveSketchesLocally} exists: this merge only runs AFTER the round trip.
 */
export function rebuildFromObservation(
  doc: ThreeDDocument,
  observation: DocumentObservation,
  meshes: readonly BodyMeshTransfer[],
  gcs: GcsApi,
  parts?: Map<string, LoadedPart>,
  linked?: ThreeDDocument,
  /** The 3D documents the service was sent for the files this one places (by `linkedModelCacheKey`): their rods and ports. */
  placedDocs?: Readonly<Record<string, ThreeDDocument>>,
): ThinRebuildResult {
  const { occ, bodyHandles: handles } = payloadKernel(observation);
  // A placed file the service built (it was sent the file) is its bodies there, `<placement>` or `<placement>/<id>`:
  // the page's own drawing of the file (`loadParts`) and its wait for it are not this document's any more, so the
  // local pass does not draw it.
  const servedIds = new Set(observation.bodies.flatMap((b) => b.id.split("/").map((_, i, at) => at.slice(0, i + 1).join("/"))));
  const placedThere = (fid: string) => doc.features[fid]?.type === "externalPart" && servedIds.has(fid);
  // A construction plane, axis or point through the bodies' edges reads the service's bodies here (it builds none).
  const built = rebuild(doc, { occ, gcs } as Kernel, parts, { served: placedThere, observed: [...handles] });
  const local = {
    ...built,
    // A served placement's own meshes (`<placement>/<mesh>`, made in its `served` branch) stay: the service sends none.
    meshBodies: built.meshBodies.filter((m) => !(m.featureId && placedThere(m.featureId)) || m.id.startsWith(`${m.featureId}/`)),
    errors: Object.fromEntries(Object.entries(built.errors).filter(([fid]) => !placedThere(fid))) as typeof built.errors,
  };

  // ── Bodies and triangles come from the server ────────────────────────────────────────────────
  //
  // `local.bodies` is empty by construction: every b-rep feature threw. The handles here are the
  // payload's own — the same ones `occ.getFaces(shape)` and friends answer for — so a caller holding a
  // body can query it exactly as it always did.
  const meshById = new Map(meshes.map((m) => [m.id, m]));
  const missingMeshes: string[] = [];

  const bodies = observation.bodies.map((b, i) => ({
    id: b.id,
    shape: handles[i]!,
    featureIds: b.featureIds as Id[],
  }));

  // A sketch with live projections (a projected edge, an intersection) reads the MODEL's bodies, which this pass built
  // none of: its projections found nothing. They are resolved again here over the service's bodies, as built (an edge
  // by its reference, a section from the cut the service observed), and the sketch solved around them. A sketch with
  // a pin as well keeps this pass's answer: a pin resolves against the bodies at its place in the history.
  const sketches = new Map(local.sketches);
  for (const [id, info] of local.sketches) {
    const f = doc.features[id];
    if (f?.type !== "sketch" || !(f.sketch.projectionOrder?.length) || f.sketch.pointOrder.some((p) => f.sketch.points[p]?.pin)) continue;
    if (!local.errors[id] || info.mount.kind !== "plane") continue;
    // Into the document's own sketch, as the rebuild's solve writes (`rebuild` solves each sketch in place): what the
    // sketch view draws and picks is that object.
    const sketch = f.sketch;
    const prepared = prepareMountedSketch(sketch, info.mount, [sketchProjectionFixer(`sketch "${id}"`, occ, bodies), sketchRecordFixer()]);
    if (prepared.failures.length) continue;
    let solve;
    try {
      solve = solveSketch(sketch, gcs, prepared.fixed);
      remakeTexts(sketch);
    } catch {
      continue;
    }
    const { regions, primary } = sketchRegions(sketch);
    sketches.set(id, { ...info, sketch, regions, primary, solve });
    delete (local.errors as Record<string, string>)[id];
  }
  local.sketches = sketches;

  const rebuiltMeshes: RebuildResult["meshes"] = [];
  // A body the answer gives as an instance is drawn from its source's triangles, decoded once for all its copies.
  const sourceMeshes = new Map<string, MeshData>();
  const sourceMesh = (key: string): MeshData | undefined => {
    const had = sourceMeshes.get(key);
    if (had) return had;
    const transfer = meshById.get(key);
    if (!transfer) return undefined;
    const made = decodeMesh(transfer) as MeshData;
    sourceMeshes.set(key, made);
    return made;
  };
  for (let i = 0; i < observation.bodies.length; i++) {
    const b = observation.bodies[i]!;
    if (b.instance) {
      const source = sourceMesh(b.instance.source);
      if (!source) {
        missingMeshes.push(b.id);
        continue;
      }
      rebuiltMeshes.push(instanceMeshOf(b.id, handles[i]!, b.featureIds as Id[], b.instance.source, source, b.instance.matrix));
      continue;
    }
    const transfer = meshById.get(b.id);
    if (!transfer) {
      // A body the observation describes and no triangles arrived for. Recorded loudly rather than
      // skipped: a body that silently does not render is indistinguishable from one the document never
      // had, which is the confusion this whole payload exists to remove.
      missingMeshes.push(b.id);
      continue;
    }
    rebuiltMeshes.push({
      id: b.id,
      shape: handles[i]!,
      mesh: decodeMesh(transfer) as RebuildResult["meshes"][number]["mesh"],
      featureIds: b.featureIds as Id[],
    });
  }

  // ── Errors: separate "needed the kernel" from "actually failed" ──────────────────────────────
  const deferredToServer: Id[] = [];
  const errors: Record<Id, string> = {};
  for (const [fid, message] of Object.entries(local.errors) as [Id, string][]) {
    // Matched on the error's own NAME rather than on message text, so rewording a message cannot
    // silently turn every deferred feature into a user-visible failure.
    // A feature that reads a body the service builds (`consumes`) found none here (a hole: "face not found"). That
    // failure is this pass's, not the feature's: the service's answer, overlaid below, says whether it failed.
    const onDeferred = doc.features[fid]?.consumes?.some((id) => deferredToServer.includes(id));
    if (message.includes(KernelOnlyOperationError.name) || isKernelDeferral(message) || onDeferred) {
      deferredToServer.push(fid);
      continue;
    }
    errors[fid] = message;
  }
  // The server's errors are authoritative for anything it built. Overlaid last, so a feature that
  // genuinely failed there reaches the user even though it was "deferred" here.
  for (const [fid, message] of Object.entries(observation.errors)) {
    // Linked files resolve in the browser. The service receives this document without its
    // file cache, so its missing-link result cannot replace a successful local evaluation.
    // A rod is placed by the page (below), with the files only the page reads (`<rod file>`).
    if (doc.features[fid]?.type === "rod") continue;
    if (doc.features[fid]?.type === "externalPart" && !local.errors[fid] &&
        local.meshBodies.some(body => body.featureId === fid)) continue;
    errors[fid as Id] = message;
  }

  // The rods and ports again over the service's bodies: a lead held on a placed part's body finds it here. A placed
  // file the service built is the document it was sent (the page holds it as its triangles).
  const withPlaced = new Map(parts ?? []);
  for (const [key, placedDoc] of Object.entries(placedDocs ?? {})) withPlaced.set(key, { kind: "document", doc: placedDoc } as LoadedPart);
  const held = rodsAndPorts(local.doc, doc, withPlaced, [...bodies, ...local.meshBodies.map((m) => ({ id: m.id, featureIds: [m.featureId] }))]);
  // The local pass's rod errors were over no solids (it builds none): those its own pass named are replaced.
  const firstPass = rodsAndPorts(local.doc, doc, parts, [...built.bodies, ...built.meshBodies.map((m) => ({ id: m.id, featureIds: [m.featureId] }))]);
  for (const fid of Object.keys(firstPass.errors)) delete errors[fid];
  Object.assign(errors, held.errors);
  return {
    ...local,
    extras: [...local.extras.filter((e) => e.kind !== "rod"), ...held.extras, ...cosmeticThreadRings(observation.holes ?? [])],
    holes: observation.holes ?? local.holes,
    placed: held.placed,
    ports: held.ports,
    rods: held.rods,
    occ,
    bodies,
    meshes: rebuiltMeshes,
    errors,
    // The server's number, not ours: ours measured a pass that deliberately built no solids, and
    // reporting 4 ms for a rebuild that took 700 would make the editor look faster than it is.
    timeMs: observation.rebuildMs,
    observation,
    diagnostics: { deferredToServer, missingMeshes },
    ...(linked ? { linked } : {}),
  };
}

/**
 * The sketches this document solves WITHOUT the server — published before the round trip, not after.
 *
 * `rebuildFromObservation` runs only once `/observe` answers, so on a document with solids every sketch
 * commit (a constraint, a released drag, a dimension) used to show its solved result ~0.3 s later warm
 * and ~70 s later on a cold pool. The solve itself never needed the server. This is the SAME `rebuild()`
 * over an empty observation — no second implementation to drift — keeping only the sketches that
 * evaluated with NO error. A face-mounted sketch (its plane needs a solid) or one whose pins resolve
 * against solids fails here by construction, and the caller keeps its previous entry until the
 * server's merge replaces it, rather than flashing an answer computed without the model.
 *
 * The solve writes into `feature.sketch` in place, so the document then sent to the server is already
 * solved and the server's own solve of it converges immediately.
 */
export function solveSketchesLocally(
  doc: ThreeDDocument,
  gcs: GcsApi,
  parts?: Map<string, LoadedPart>,
): Map<Id, SolvedSketchInfo> {
  const pass = rebuildFromObservation(doc, emptyObservation(doc), [], gcs, parts);
  const clean = new Map<Id, SolvedSketchInfo>();
  for (const [id, info] of pass.sketches) if (!pass.errors[id]) clean.set(id, info);
  return clean;
}

/**
 * What the page draws of a document before the service's first answer for it: everything that needs no kernel, and
 * each placed file the page has loaded (a placed mesh, a placed document the service built alone). A placement still
 * loading is `pending`, and a feature only the service builds waits for it with no error. The service's answer
 * replaces it whole.
 */
export function rebuildBeforeServer(doc: ThreeDDocument, gcs: GcsApi, parts?: Map<string, LoadedPart>): ThinRebuildResult {
  return rebuildFromObservation(doc, emptyObservation(doc), [], gcs, parts);
}

/** An observation of no bodies: what the local half builds against when the server is not asked. */
function emptyObservation(doc: ThreeDDocument): DocumentObservation {
  return { documentId: doc.id, digest: "", bodies: [], errors: {}, rebuildMs: 0 };
}

/**
 * WHAT THE EDITOR SHOWS WHEN THE SERVER COULD NOT BUILD THE SOLIDS — and the features that failure is
 * about.
 *
 * A server rebuild failure (no pool in this environment, a pool still starting, a refusal, a dropped
 * connection) says nothing about the document and nothing about the browser. It used to be recorded
 * as a KERNEL failure, which covered the whole editor with an error card: a service outage then locked
 * a user out of a document whose sketches, meshes and datums never needed that service.
 *
 * So the answer is built from two things the client already has:
 *
 * - the LAST GOOD result, when it carried server-built bodies — the solids on screen stay the ones the
 *   server last built, with this document's freshly solved sketches swapped in (exactly the merge
 *   `rebuildNow` already publishes before the round trip);
 * - otherwise the KERNEL-FREE result of this document: every sketch, mesh, datum, splat and volume,
 *   and no solids.
 *
 * `affected` are the b-rep features the failure is about, each carrying `message` in `errors` so the
 * feature tree marks them. It is the features that CHANGED since the last good build, because those
 * are what the user is waiting on; when nothing changed (a parameter moved, a retry on an unchanged
 * document, a first open) it is every feature that needed the server, because none of them is current.
 */
export function rebuildWithoutServer(
  doc: ThreeDDocument,
  gcs: GcsApi,
  lastGood: RebuildResult | null,
  message: string,
  parts?: Map<string, LoadedPart>,
): { result: RebuildResult; affected: Id[] } {
  const local = rebuildFromObservation(doc, emptyObservation(doc), [], gcs, parts);
  const deferred = local.diagnostics.deferredToServer;
  const changed = lastGood
    ? deferred.filter(
        (id) => JSON.stringify(doc.features[id]) !== JSON.stringify(lastGood.doc.features[id]),
      )
    : [];
  const affected = changed.length > 0 ? changed : deferred;
  const deferredIds = new Set<Id>(deferred);
  const affectedIds = new Set<Id>(affected);
  const served = lastGood && "observation" in lastGood ? (lastGood as ThinRebuildResult) : null;

  const errors: Record<Id, string> = {};
  // The server's verdict on a feature it built and that has not changed since is still true.
  if (served)
    for (const [id, text] of Object.entries(served.errors) as [Id, string][])
      if (deferredIds.has(id) && !affectedIds.has(id)) errors[id] = text;
  // Local features answer for themselves, now.
  Object.assign(errors, local.errors);
  for (const id of affected) errors[id] = message;

  if (served && served.bodies.length > 0) {
    const sketches = new Map(served.sketches);
    for (const [id, info] of local.sketches) if (!local.errors[id]) sketches.set(id, info);
    return { result: { ...served, sketches, errors }, affected };
  }
  return { result: { ...local, errors }, affected };
}

/**
 * Whether a per-feature error is "this needed the b-rep kernel" rather than a real failure.
 *
 * `rebuild()` stores `err.message`, not the error object, so the class is gone by the time we read it.
 * The message from {@link KernelOnlyOperationError} carries a distinctive phrase on purpose — and the
 * sentence it belongs to is the one shown to a developer who hits it directly, so it is not free-form
 * text that will drift casually.
 */
function isKernelDeferral(message: string): boolean {
  return message.includes("needs the geometry kernel");
}

/**
 * True when this document has anything a b-rep kernel must build.
 *
 * The question that decides whether a client needs the server AT ALL. A document of imports, splats,
 * scans and molecules is fully local — which is exactly the fast path `ThreeDScene` already takes, and
 * this keeps that free rather than routing it through a network round trip to be told there was
 * nothing to do.
 */
export function needsServerRebuild(doc: ThreeDDocument): boolean {
  const LOCAL_ONLY = new Set([
    "meshBody",
    "meshModifier",
    "makeHuman",
    "pointCloud",
    "gaussianSplat",
    "skeleton",
    "volume",
    "molecule",
    "graph",
    "sketch",
    "sketchLine",
    "datum",
    "datumPlane",
    "datumAxis",
    "curve",
  ]);
  // A fastener stack is solids the kernel builds.
  if (doc.fasteners?.length) return true;
  for (const id of Object.keys(doc.features)) {
    const f = doc.features[id as Id];
    if (!f || f.suppressed) continue;
    if (f.type === "externalPart" && f.footprint && !f.fileName && !f.fileId) continue;
    if (!LOCAL_ONLY.has(f.type)) return true;
  }
  return false;
}
