// THE WALKED FILE'S BUILD, HANDED TO ITS WALK FILE (docs/fpv-walker.md § what is built, "Entering"). A walk file
// places the walked file whole, where it stands (`<externalPart … scene />` at the identity), and nothing else that a
// kernel builds: its walker is a robot of its scene slot. So its build is the walked file's build with every body and
// feature under the placement's id (`place/…`, as `@commandagi/3d-core/linked-parts` names a placed file's members).
// Entering a walk hands the page's build of the walked file over (`handOver`), and the walk file's store answers its
// build from it (`handedAnswer`) instead of asking the kernel to build the walked file again: Factory C's 8,512
// bodies took 97 s of the kernel there, and its placed models 33 s more, each time a walk was entered (2026-11-25).
import type { ThreeDDocument, ExternalPartRef } from "@commandagi/3d-core/types";
import type { DocumentObservation, BodyObservation } from "@commandagi/3d-core/observation";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { linkedDocument } from "@commandagi/3d-core/linked-parts";
import { linkedModelCacheKey } from "@commandagi/3d-core/linked-assets";
import type { LoadedPart } from "./rebuild";

/** The build of the walked file as the page holds it: the document built, the kernel's answer, and its placed files. */
export interface HandedBuild {
  /** The ref the walk file places the walked file by (its `fileName`), as the walk file's writer writes it. */
  ref: string;
  /** The SHA-256 of the walked document's text as it was built (the store's `digestOf(serializeDocument(doc))`). */
  digest: string;
  doc: ThreeDDocument;
  observation: DocumentObservation;
  meshes: BodyMeshTransfer[];
  /** The walked file with its placed files linked in (`linkedDocument`), when it places files. */
  linked?: ThreeDDocument;
  /** Its placed documents, by their keys (`placedDocuments` of what its build was sent). */
  placed?: Record<string, ThreeDDocument>;
  /** The walk has ended: the build answers only the walked file itself again (`handedSame`), never a walk file. */
  ended?: boolean;
  /** The files the walked file places, as the page loaded them (its store's `partGeomCache`, by their keys). */
  parts: ReadonlyMap<string, LoadedPart>;
}

let handed: HandedBuild | null = null;

/** Hand the walked file's build to the walk file this page opens next (null: none). */
export function handOver(build: HandedBuild | null): void {
  handed = build;
}

/**
 * The walk ended: the build stays, for the walked file alone. Leaving opens the walked file again, and a document whose
 * text is the very text built (`handedSame`) is that build, so it is drawn at once; a walk file opened later builds.
 */
export function walkEnded(): void {
  if (handed) handed = { ...handed, ended: true };
}

/** The handed build when `digest` is the SHA-256 of the very text it is the build of: the walked file opened again. */
export function handedSame(digest: string): HandedBuild | null {
  return handed && handed.digest === digest ? handed : null;
}

const IDENTITY_Q = [0, 0, 0, 1];
const identity = (f: ExternalPartRef) => {
  const p = f.placement;
  return !!p && p.position.every((v) => v === 0) && p.quaternion.every((v, i) => v === IDENTITY_Q[i]) && (p.scale ?? 1) === 1 && !p.scaleXYZ;
};

/**
 * The handed build `doc` is made of, and the placement that brings it: `doc` places the handed file with its scene, at
 * the identity, and has no other feature a kernel builds. Null otherwise: the document is built as any other.
 */
export function handedFor(doc: ThreeDDocument): { build: HandedBuild; placement: ExternalPartRef } | null {
  if (!handed || handed.ended) return null;
  const live = Object.values(doc.features).filter((f) => !f.suppressed);
  if (live.length !== 1) return null;
  const f = live[0] as ExternalPartRef;
  if (f.type !== "externalPart" || f.importer !== "3d" || !(f as { scene?: boolean }).scene || !identity(f)) return null;
  if ((f.fileName ?? f.path) !== handed.ref || f.fileId) return null;
  // A file that makes one body of its own is placed as one body named by the placement (`linkedDocument`), not under
  // it: such a walked file is built as any other placement.
  const members = membersOf(handed.doc);
  if (handed.observation.bodies.filter((b) => !members.has(b.featureIds[0] ?? "")).length === 1) return null;
  return { build: handed, placement: f };
}

/** `id` under the placement: `place/<id>`. */
const under = (prefix: string) => (id: string) => `${prefix}${id}`;
const rekey = <T>(o: Record<string, T> | undefined, p: (k: string) => string) => (o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [p(k), v])) : undefined);

/**
 * A body's features in the walk file, as the kernel names them for a placed file (`linkedDocument`): a body the walked
 * file makes itself is made by the placement, then by its own features, ending at itself (`place`, `place/floor`,
 * `place/door`, `place/floor`); a member's body keeps the member's own lineage, under the placement, and ends at its
 * last feature of the member (`place/left`, `place/left/block`, `place/left/block`): what the walked file did after
 * it (a cut there) is the walked file's, not the member's.
 */
function featuresUnder(b: BodyObservation, placement: string, members: ReadonlySet<string>, p: (k: string) => string): string[] {
  const first = b.featureIds[0];
  if (first === undefined || !members.has(first)) return [placement, ...b.featureIds.map(p), p(b.id)];
  const own = b.featureIds.filter((x) => x === first || x.startsWith(`${first}/`)).map(p);
  return b.featureIds.length && !own.includes(p(b.featureIds.at(-1)!)) ? [...own, own.at(-1)!] : own;
}

/** A body of the walked file's answer as the walk file's: its id, its features and its instance's source under the placement. */
function bodyUnder(b: BodyObservation, placement: string, members: ReadonlySet<string>, p: (k: string) => string): BodyObservation {
  return { ...b, id: p(b.id), featureIds: featuresUnder(b, placement, members, p), ...(b.instance ? { instance: { ...b.instance, source: p(b.instance.source) } } : {}) };
}

/** The walked file's members: the files it places (`externalPart` features), by id. */
const membersOf = (doc: ThreeDDocument) => new Set(Object.values(doc.features).filter((f) => f.type === "externalPart" && !f.suppressed).map((f) => f.id));

/**
 * The walk file's build answer, from the handed build: every body, feature, source, error and mesh named under the
 * placement (`place/`); its positions as they are, since the placement is the identity. Exact: the kernel builds the
 * walk file's placed members as the walked file's own, with these names (tests/workbench/walk-build.test.mjs).
 */
export function handedAnswer(build: HandedBuild, placement: ExternalPartRef, doc: ThreeDDocument, digest: string): { observation: DocumentObservation; meshes: BodyMeshTransfer[] } {
  const p = under(`${placement.id}/`), o = build.observation, members = membersOf(build.doc), body = (b: BodyObservation) => bodyUnder(b, placement.id, members, p);
  const optional = <K extends keyof DocumentObservation>(k: K, v: DocumentObservation[K] | undefined) => (v === undefined ? {} : { [k]: v });
  const observation: DocumentObservation = {
    ...o,
    documentId: doc.id,
    digest,
    bodies: o.bodies.map(body),
    errors: rekey(o.errors, p) ?? {},
    rebuildMs: 0,
    ...optional("sources", o.sources && Object.fromEntries(Object.entries(o.sources).map(([k, b]) => [p(k), body(b)]))),
    ...optional("failures", o.failures?.map((x) => ({ ...x, feature: p(x.feature) }))),
    ...optional("pending", o.pending?.map((x) => ({ ...x, feature: p(x.feature) }))),
    ...optional("featureMs", rekey(o.featureMs, p)),
    ...optional("bodyMs", rekey(o.bodyMs, p)),
    ...optional("meshMs", rekey(o.meshMs, p)),
    ...optional("reused", o.reused?.map(p)),
    ...optional("holes", o.holes?.map((h) => ({ ...h, feature: p(h.feature), body: p(h.body) }))),
    ...optional("flatPatterns", rekey(o.flatPatterns, p)),
    ...optional("frames", rekey(o.frames, p)),
    ...optional("sections", o.sections?.map((s) => ({ ...s, body: p(s.body) }))),
  };
  delete (observation as { revision?: number }).revision;
  return { observation, meshes: build.meshes.map((m) => ({ ...m, id: p(m.id) })) };
}

/**
 * The walk file linked with the walked file (`linkedDocument`): its placement's members are the walked file's own,
 * linked as the walked file's build linked them. → what the store keeps beside the answer (`linked`, `placed`).
 */
export function handedLinks(walked: { build: HandedBuild; placement: ExternalPartRef }, doc: ThreeDDocument): { linked: ThreeDDocument; placed: Record<string, ThreeDDocument> } {
  const placed = { [linkedModelCacheKey(walked.placement)]: walked.build.linked ?? walked.build.doc };
  return { linked: linkedDocument(doc, placed).doc, placed };
}
