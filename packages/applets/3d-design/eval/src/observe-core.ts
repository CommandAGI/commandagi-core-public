// The observe core: one rebuild → what `observe` answers. Shared by the 3D service (./observe.ts, which adds the GLB
// and its cache) and the page's engine (./engine.ts), so that both places give one answer for one document and build
// (docs/local-platform.md § kernels). No Node module here: the page bundles this file.
import { renderMeshes } from "@commandagi/app-3d-design/ui/model/render-meshes";
import { observeBody, observeRebuild, observedMass } from "@commandagi/app-3d-design/ui/model/observe";
import type { Body, RebuildOptions, RebuildResult } from "@commandagi/app-3d-design/ui/model/rebuild";
import { MESH_DEFLECTION } from "@commandagi/app-3d-design/ui/model/sources";
import type { OccApi } from "@commandagi/app-3d-design/ui/kernel/occ/api";
import { bodyIdentities } from "@commandagi/3d-core/body-names";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { BodyObservation, DocumentObservation } from "@commandagi/3d-core/observation";
import type { ShapeHandle } from "@commandagi/app-3d-design/ui/kernel/occ/api";
import { withMass, type EngineeringMaterial, type StatedData } from "@commandagi/3d-core/engineering";
import { encodeMesh, type BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { encodeBuild } from "@commandagi/3d-core/build-binary";
import { sha256Hex } from "@commandagi/app-3d-design/ui/model/feature-cache";
import { focusOf } from "@commandagi/app-3d-design/ui/model/focus";

export interface Observed {
  observation: DocumentObservation;
  /**
   * The triangles as the EDITOR needs them — exact typed arrays, with `faceGroups` and `uv`. A GLB has no notion of
   * the b-rep faces its triangles came from, so a client parsing one cannot pick a face.
   */
  meshes: BodyMeshTransfer[];
  meshTris: number;
  /**
   * The document's per-body data, fastener stacks and libraries, kept with the rebuild: a body's mass reads its
   * engineering material from them (a fastener piece's is its stack's grade).
   */
  stated?: StatedData;
}

/** A body as an observe answered it: its observation, its triangles as sent, and how many. */
export interface ObservedBody {
  observation: BodyObservation;
  mesh?: BodyMeshTransfer;
  tris: number;
}

type RebuiltBody = RebuildResult["meshes"][number];

/**
 * Observe one rebuild. `display` is the meshes a viewer draws (the service's GLB is made of them). The observation
 * carries no digest: it is stamped per caller (`forCaller`), so what a cache keeps is the same for every caller.
 *
 * `reuse`: a body observed before whose shape this one is (the page's engine: a kept state of the feature cache, ./engine.ts)
 * is that answer, with this body's id and features: it is neither observed, meshed nor encoded again. Deleting the
 * ceiling of the 1970s office observed its 68 other boxes again, about 0.8 s (owner, 2026-11-21). `observed` is told each
 * body observed here. `display: false`: no viewer's meshes (the page's engine makes no GLB), so no body is meshed only
 * for them.
 */
export function observeRebuilt(
  doc: { id: string } & Partial<StatedData>,
  result: RebuildResult,
  {
    meshes = true,
    origins = false,
    sources,
    reuse,
    observed,
    display: withDisplay = true,
    instances = false,
    focus,
    alsoWhole,
  }: {
    meshes?: boolean;
    origins?: boolean;
    sources?: Map<ShapeHandle, BodyObservation>;
    reuse?: (body: RebuiltBody) => ObservedBody | undefined;
    observed?: (body: RebuiltBody, answered: ObservedBody) => void;
    display?: boolean;
    /**
     * Answer each body that is still its instance as one (`BodyObservation.instance`): its source's observation and
     * triangles once, under the source's key, and each copy as its motion. For a caller that draws instances (the page).
     */
    instances?: boolean;
    /**
     * FOCUSED RESIDENCY (`ui/model/focus.ts`): only the bodies `focus` names (by their id or a feature of theirs) are
     * observed whole and meshed; every other body is its box and mass alone (no faces, edges or triangles), and the
     * caller keeps what it holds of it. No viewer's meshes are made. A body out of focus that `reuse` holds is still
     * handed to it, so the caller's memory of it stays for the next observe. `alsoWhole`: a body observed whole though
     * out of focus (one the caller holds no whole answer of). Measured: eval/scripts/stream-ablation.ts,
     * eval/scripts/focus-bench.ts.
     */
    focus?: ReadonlySet<string>;
    alsoWhole?: (body: RebuiltBody) => boolean;
  } = {},
): Observed & { display: ReturnType<typeof renderMeshes> } {
  // `meshes: false`: the answer without triangles (and so no GLB), for a caller that draws nothing. `origins: true`:
  // each face names the feature that made it (`madeBy`), for a semantic diff.
  const display = meshes && withDisplay && !focus ? renderMeshes(result) : [];
  const reused = new Map<RebuiltBody, ObservedBody>();
  /** The bodies out of `focus`: answered as their box and mass, never meshed. */
  const outOfFocus = new Set<RebuiltBody>();
  const inFocus = focus && focusOf(focus, result.meshes);
  const whole = inFocus && ((m: RebuiltBody) => inFocus(m) || !!alsoWhole?.(m));
  const fresh = new Map<RebuiltBody, BodyObservation>();
  // Each source's key in this answer, in the order the bodies meet them.
  const sourceKeys = new Map<ShapeHandle, string>();
  const keyOf = (source: ShapeHandle) => sourceKeys.get(source) ?? sourceKeys.set(source, `instance-source:${sourceKeys.size}`).get(source)!;
  const asInstance = (m: RebuiltBody) => instances && !origins && !!m.instance;
  const observation = observeRebuild(result, doc.id, "", {
    meshes,
    origins,
    ...(instances && !origins ? { instances: { key: keyOf } } : {}),
    ...(sources ? { sources } : {}),
    ...(reuse || focus
      ? {
          reuse: (m: RebuiltBody) => {
            if (asInstance(m)) return undefined;
            if (whole && !whole(m)) {
              outOfFocus.add(m);
              const held = reuse?.(m)?.observation;
              const { bounds, mass } = held ?? observedMass(result.occ, m.shape);
              return { id: m.id, featureIds: m.featureIds as string[], bounds, mass, faces: [], edges: [], vertices: [] };
            }
            if (!reuse) return undefined;
            const r = reuse(m);
            if (!r || (meshes && !r.mesh)) return undefined;
            reused.set(m, r);
            return r.observation;
          },
        }
      : {}),
    ...(observed ? { observed: (m: RebuiltBody, o: BodyObservation) => void fresh.set(m, o) } : {}),
  });
  // An instance's triangles are its source's, sent once under the source's key; each copy sends none.
  const sourceMeshes: BodyMeshTransfer[] = [];
  const sent = new Set<string>();
  const encoded: (BodyMeshTransfer | undefined)[] = meshes ? result.meshes.map((m) => {
    if (asInstance(m)) {
      const key = keyOf(m.instance!.source);
      if (!sent.has(key)) {
        sent.add(key);
        sourceMeshes.push(encodeMesh(key, m.instance!.mesh));
      }
      return undefined;
    }
    if (outOfFocus.has(m)) return undefined;
    const r = reused.get(m);
    return r ? { ...r.mesh!, id: m.id } : encodeMesh(m.id, m.mesh);
  }) : [];
  const trisOf = (m: RebuiltBody) => reused.get(m)?.tris ?? (!meshes || outOfFocus.has(m) ? 0 : asInstance(m) ? m.instance!.mesh.indices.length / 3 : m.mesh.indices.length / 3);
  if (observed)
    result.meshes.forEach((m, i) => {
      const o = fresh.get(m);
      if (o) observed(m, { observation: o, ...(meshes && encoded[i] ? { mesh: encoded[i] } : {}), tris: trisOf(m) });
    });
  const meshTris = !meshes
    ? 0
    : withDisplay && !focus
      ? (display as { mesh: { indices: Uint32Array } }[]).reduce((s, m) => s + m.mesh.indices.length / 3, 0)
      : result.meshes.reduce((s, m) => s + trisOf(m), 0) + result.meshBodies.reduce((s, m) => s + m.indices.length / 3, 0);
  return {
    observation,
    meshes: [...encoded.filter((m): m is BodyMeshTransfer => !!m), ...sourceMeshes],
    meshTris,
    stated: { bodyMeta: doc.bodyMeta ?? {}, fasteners: doc.fasteners, library: doc.library },
    display,
  };
}

/**
 * The answer for one caller: its `digest` (the caller's own, echoed for its staleness check) and each body's mass from
 * the caller's materials (nearest first; the shipped table after them). `cached`: no rebuild ran for this answer.
 */
export function forCaller<T extends Observed>(built: T, digest: string, materials: readonly EngineeringMaterial[], cached = false, revision?: number): T {
  // A cached answer ran no rebuild: no time of one, and no feature's share of it. `revision`: the caller's, echoed
  // (`DocumentObservation.revision`), so the caller's result contract reads the answer by it, whatever order it lands in.
  const { revision: _kept, ...whole } = built.observation;
  const { featureMs: _built, reused: _reused, ...kept } = whole;
  const echo = typeof revision === "number" && Number.isInteger(revision) ? { revision } : {};
  const observation = cached ? { ...kept, digest, rebuildMs: 0, cached: true, ...echo } : { ...whole, digest, ...echo };
  return { ...built, observation: withMass(built.stated ?? { bodyMeta: {} }, observation, materials) };
}

/** The contract's `result` of `observe` (docs/local-platform.md § kernels): the same at every place. */
export function observeResult(o: Observed): { observation: DocumentObservation; meshes: BodyMeshTransfer[]; meshTris: number } {
  return { observation: o.observation, meshes: o.meshes, meshTris: o.meshTris };
}

/**
 * `observe { form: "binary" }`'s answer, the same at every place: the answer as one compact build
 * (`@commandagi/3d-core/build-binary`) in `outputs.build`, for a caller that stores and sends it whole and must not
 * parse it (a share's door, in a Worker of 128 MB). `result` says only how the build went.
 */
export function observeBuild(o: Observed): { result: { meshTris: number; status?: DocumentObservation["status"]; errors: Record<string, string> }; outputs: { build: { id: string; bytes: string } } } {
  const bytes = encodeBuild(observeResult(o));
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return {
    result: { meshTris: o.meshTris, status: o.observation.status, errors: o.observation.errors },
    outputs: { build: { id: sha256Hex(bytes), bytes: btoa(binary) } },
  };
}

/**
 * ONE ANSWER BODY BY BODY (docs/local-platform.md § the document session, body by body). A `body` chunk is one body
 * as the answer holds it (its observation, the caller's masses and names on it, and its triangles), sent as soon as the
 * rebuild has made it final (`RebuildOptions.final`) while the rebuild goes on. The `end` chunk is the rest: the
 * observation with its `bodies` empty, the order of the bodies and of the meshes, and each body and mesh the stream did
 * not send or sent otherwise (a body after the last step, an instance, a name two bodies share). `assembleObserveChunks`
 * (packages/domain/world/observe-chunks.js) makes the whole answer from them, byte for byte as `observeResult` writes it,
 * whatever order the body chunks came in.
 */
export type ObserveChunk =
  | { kind: "body"; body: BodyObservation; mesh?: BodyMeshTransfer }
  | {
      kind: "end";
      observation: DocumentObservation;
      order: string[];
      bodies: BodyObservation[];
      meshOrder: string[];
      meshes: BodyMeshTransfer[];
      meshTris: number;
    };

/** Whether two objects write the same JSON, read shallowly: a value both hold by reference is not written again. */
function sameJson(a: object, b: object): boolean {
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
  return ka.every((k) => {
    const x = (a as Record<string, unknown>)[k], y = (b as Record<string, unknown>)[k];
    return x === y || JSON.stringify(x) === JSON.stringify(y);
  });
}

/**
 * Emit each body (and its mesh) in `o` that `streamed` has not sent identically yet, then return the `end` chunk.
 * Keeps `end` small even on large assemblies with thousands of placed-file bodies (avoids V8's ~512 MB JSON.stringify limit).
 */
export function finishObserveStream(
  o: Pick<Observed, "observation" | "meshes" | "meshTris">,
  emit: (chunk: ObserveChunk) => void,
  streamed: ReadonlyMap<string, { body: BodyObservation; mesh?: BodyMeshTransfer }> = new Map(),
): void {
  const sent = new Map(streamed);
  const meshOf = new Map(o.meshes.map((m) => [m.id, m]));
  for (const body of o.observation.bodies) {
    const mesh = meshOf.get(body.id);
    const prev = sent.get(body.id);
    const bodyOk = !!prev?.body && sameJson(prev.body, body);
    const meshOk = !mesh || (!!prev?.mesh && sameJson(prev.mesh, mesh));
    if (!bodyOk || !meshOk) {
      const entry = { body, ...(mesh ? { mesh } : {}) };
      sent.set(body.id, entry);
      emit({ kind: "body", ...entry });
    }
  }
  emit(endChunk(o, sent));
}

/** The `end` of a whole answer `o` whose bodies `streamed` were sent already (by id, as sent). */
export function endChunk(o: Pick<Observed, "observation" | "meshes" | "meshTris">, streamed: ReadonlyMap<string, { body: BodyObservation; mesh?: BodyMeshTransfer }> = new Map()): Extract<ObserveChunk, { kind: "end" }> {
  const bodies = o.observation.bodies;
  return {
    kind: "end",
    // `bodies` empty where it stands, so the assembled answer writes its keys in their order.
    observation: { ...o.observation, bodies: [] },
    order: bodies.map((b) => b.id),
    bodies: bodies.filter((b) => {
      const sent = streamed.get(b.id)?.body;
      return !sent || !sameJson(sent, b);
    }),
    meshOrder: o.meshes.map((m) => m.id),
    meshes: o.meshes.filter((m) => {
      const sent = streamed.get(m.id)?.mesh;
      return !sent || !sameJson(sent, m);
    }),
    meshTris: o.meshTris,
  };
}

/** A whole answer as chunks (an answer kept from before, or one not streamed): each body, the focused first, then the end. */
export function observeChunks(o: Pick<Observed, "observation" | "meshes" | "meshTris">, focus?: ReadonlySet<string>): ObserveChunk[] {
  const bodies = o.observation.bodies;
  const meshOf = new Map(o.meshes.map((m) => [m.id, m]));
  // With a focus, the bodies sent whole (meshed, or an instance) first; the others are their box and mass.
  const meshOfId = new Set(o.meshes.map((m) => m.id));
  const whole = (b: (typeof bodies)[number]) => !focus || meshOfId.has(b.id) || !!b.instance;
  const ordered = focus ? [...bodies.filter(whole), ...bodies.filter((b) => !whole(b))] : bodies;
  const sent = new Map<string, { body: BodyObservation; mesh?: BodyMeshTransfer }>();
  const chunks: ObserveChunk[] = ordered.map((body) => {
    const mesh = meshOf.get(body.id);
    sent.set(body.id, { body, ...(mesh ? { mesh } : {}) });
    return { kind: "body", body, ...(mesh ? { mesh } : {}) };
  });
  return [...chunks, endChunk(o, sent)];
}

/**
 * The stream of one rebuild (`ObserveChunk`): `final` is the rebuild's option (`RebuildOptions.final`). Each final body
 * that is not an instance is observed and meshed then, put in the caller's form (its name, its mass from `materials`),
 * and given to `emit`; `early` keeps it by its shape, for the answer's `reuse` (it is not observed again). `reuse`: a
 * body observed by an earlier build (by the feature cache's kept state its shape is: the page's engine and the session),
 * or by another worker (by its version: a split build's join). `whole`: with a focus, only the bodies observed whole
 * stream; the others are their box in the end.
 * `streamed` is what was sent, for `endChunk`.
 */
export function bodyStream({ occ, doc, materials, emit, reuse, whole }: { occ: OccApi; doc: ThreeDDocument; materials: readonly EngineeringMaterial[]; emit: (chunk: ObserveChunk) => void; reuse?: (kept: number | undefined, id: string, version: string | undefined) => ObservedBody | undefined; whole?: (body: Body) => boolean }) {
  const early = new Map<unknown, ObservedBody>();
  const streamed = new Map<string, { body: BodyObservation; mesh?: BodyMeshTransfer }>();
  const stated: StatedData = { bodyMeta: doc.bodyMeta ?? {}, fasteners: doc.fasteners, library: doc.library };
  const final: NonNullable<RebuildOptions["final"]> = (b: Body, shape, kept, version) => {
    if ((b.instance && b.instance.placed === shape) || (whole && !whole(b))) return;
    let answered = reuse?.(kept, b.id, version);
    if (!answered?.mesh) {
      try {
        const mesh = occ.mesh(shape, MESH_DEFLECTION);
        answered = { observation: observeBody(occ, b.id, shape, b.featureIds as string[], mesh), mesh: encodeMesh(b.id, mesh), tris: mesh.indices.length / 3 };
      } catch {
        return; // the answer observes it again, and says why it could not
      }
    }
    early.set(shape, answered);
    // As `observeRebuild` names a body and `forCaller` weighs it.
    const body: BodyObservation = { ...answered.observation, id: b.id, featureIds: b.featureIds as string[] };
    const [named] = bodyIdentities(doc, [body]);
    Object.assign(body, named!.rebuildId ? { declaredId: named!.id } : {}, { name: named!.name }, named!.partNumber ? { partNumber: named!.partNumber } : {});
    const weighed = withMass(stated, { bodies: [body] } as unknown as DocumentObservation, materials).bodies[0]!;
    const mesh = { ...answered.mesh!, id: b.id };
    streamed.set(b.id, { body: weighed, mesh });
    emit({ kind: "body", body: weighed, mesh });
  };
  return { final, early, streamed };
}
