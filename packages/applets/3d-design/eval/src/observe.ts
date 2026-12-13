// The /observe core: a 3D document (its graph) → everything the editor can ask about it WITHOUT a kernel.
//
// The counterpart to `/eval` and `/materialize`, and the one that makes the thin client possible:
// `/eval` answers "what does this look like" with a GLB, `/materialize` answers "what did the graph
// route" — this answers "what IS this", which is the question the editor's twenty-two kernel call sites
// are all actually asking.
//
// One rebuild serves all three. A caller that wants both geometry and answers gets them from one pass,
// because rebuilding twice for one document is the expensive mistake this whole tier exists to avoid —
// and a document this instance has ALREADY rebuilt is not rebuilt again (`./observe-cache.ts`).
//
// What an observation IS is `./observe-core.ts`, which the page's engine (`./engine.ts`) shares; this file adds what
// only the service has: the GLB, the cache and the kept rebuild.
import type { EngineeringMaterial } from "@commandagi/3d-core/engineering";
import { meshesToGlb } from "./glb.js";
import { rebuildDocument, type LinkedParts } from "./rebuilds.js";
import { getKernel } from "./kernel.js";
import { focusedBody } from "@commandagi/app-3d-design/ui/model/focus";
import { ObserveCache, documentKey } from "./observe-cache.js";
import { bodyStream, finishObserveStream, forCaller, observeRebuilt, type ObserveChunk, type Observed, type ObservedBody } from "./observe-core.js";

export interface ObserveResult extends Observed {
  /** The same triangles for a VIEWER — anything that only wants to look, with no kernel and no editor. */
  glb: Buffer;
}

/** This process's cache of rebuilt documents. One per instance, which is what docId affinity is for. */
const CACHE = new ObserveCache<ObserveResult>();

export interface ObserveDeps {
  cache?: ObserveCache<ObserveResult>;
  /** The rebuild itself. Injected by tests; the service always uses the kernel. */
  build?: (docText: string, parts?: LinkedParts, meshes?: boolean, origins?: boolean, focus?: ReadonlySet<string>) => Promise<ObserveResult>;
}

/**
 * Rebuild and observe — or, for text this instance has already rebuilt, return what it produced then.
 *
 * `digest` is the caller's, not ours. The client compares it against the document it has on screen, so
 * it must be a digest of the text the CLIENT holds — one computed here would describe our copy and
 * match nothing, which is worse than useless because it would look like a working staleness check. It is
 * therefore stamped on every answer, cached or not, and is NOT the cache key: the key is our own hash of
 * the text we were actually sent (see `./observe-cache.ts` for why the client's digest cannot be).
 *
 * A cached answer says so: `observation.cached` is true and `rebuildMs` is 0, because no rebuild ran.
 *
 * EACH BODY'S MASS IS THE CALLER'S TOO. A mass is the body's volume × the density of its engineering material, and
 * the density is a row of a materials table: the shipped one, or one of the caller's folder (`materials`, nearest
 * first). So it is put on the answer here, per caller, and what is cached is the geometry alone.
 *
 * `parts`: the files an assembly places (`./rebuilds.ts`). A rebuild is a function of the text and of them, so both
 * are the cache key.
 */
export async function observeThreeD(
  docText: string,
  digest: string,
  deps: ObserveDeps = {},
  materials: readonly EngineeringMaterial[] = [],
  parts?: LinkedParts,
  { meshes = true, origins = false, instances = false, focus, revision }: { meshes?: boolean; origins?: boolean; instances?: boolean; focus?: ReadonlySet<string>; revision?: number } = {},
): Promise<ObserveResult> {
  const cache = deps.cache ?? CACHE;
  // An answer without triangles is not the answer with them, nor one without faces' origins with one with them: each
  // is kept under its own key.
  const key = documentKey(`${parts ? `${docText}\u0000${JSON.stringify(Object.entries(parts).sort(([a], [b]) => (a < b ? -1 : 1)))}` : docText}${meshes ? "" : "\u0000no meshes"}${origins ? "\u0000origins" : ""}${instances ? "\u0000instances" : ""}${focus ? `\u0000focus ${JSON.stringify([...focus].sort())}` : ""}`);
  const hit = cache.get(key);
  if (hit) return forCaller(hit, digest, materials, true, revision);
  const built = await (deps.build ?? rebuildAndObserve)(docText, parts, meshes, origins, focus, instances);
  cache.set(key, built, payloadBytes(built));
  return forCaller(built, digest, materials, false, revision);
}

async function rebuildAndObserve(docText: string, parts?: LinkedParts, meshes = true, origins = false, focus?: ReadonlySet<string>, instances = false): Promise<ObserveResult> {
  const { doc, result } = await rebuildDocument(docText, parts);
  // With `focus` no viewer's meshes are made, so its GLB is empty: a focused caller draws the editor's meshes.
  const { display, ...observed } = observeRebuilt(doc, result, { meshes, origins, instances, ...(focus ? { focus } : {}) });
  return { ...observed, glb: meshesToGlb(display) };
}

/**
 * What an entry holds in memory, for the cache's byte bound: the GLB bytes, the base64 mesh strings (one
 * byte a character in V8), and the observation and face groups at two bytes a character of their JSON —
 * an object graph costs more than its JSON, and the bound should err toward evicting.
 */
export function payloadBytes(r: ObserveResult): number {
  let n = r.glb.length + JSON.stringify(r.observation).length * 2;
  for (const m of r.meshes) {
    n += m.positions.length + m.normals.length + m.indices.length + (m.uv?.length ?? 0);
    if (m.faceGroups) n += JSON.stringify(m.faceGroups).length * 2;
  }
  return n;
}

/**
 * A document session's build (./session.ts): the observation of `docText` with each body that is still the feature
 * cache's kept state it was in the session's last build taken from that build (`bodies`, by that state's number), not
 * observed or meshed again; as the page's engine does (./engine.ts). No GLB: a session's client draws the triangles. The
 * session keeps `bodies` between its builds; this replaces what it holds with this build's. `focus`: the bodies observed
 * whole (./observe-core.ts); the session keeps the others' pieces from its last build.
 */
export async function observeSession(
  docText: string,
  digest: string,
  materials: readonly EngineeringMaterial[],
  parts: LinkedParts | undefined,
  bodies: Map<number, ObservedBody>,
  focus?: { focus: ReadonlySet<string>; alsoWhole: (body: { id: string }) => boolean },
  emit?: (chunk: ObserveChunk) => void,
): Promise<Observed> {
  // `emit`: each body as soon as the rebuild made it final, while it goes on (./observe-core.ts `bodyStream`); with a
  // focus, each body observed whole.
  let streaming: ReturnType<typeof bodyStream> | undefined;
  const occ = emit ? (await getKernel()).occ : undefined;
  const whole = focus && ((b: { id: string; featureIds: readonly string[] }) => focusedBody(focus.focus, b) || focus.alsoWhole(b));
  const { doc, result } = await rebuildDocument(docText, parts, emit ? (parsed) => (streaming = bodyStream({ occ: occ as never, doc: parsed, materials, emit, reuse: (k) => (k === undefined ? undefined : bodies.get(k)), ...(whole ? { whole } : {}) })).final : undefined);
  const now = new Map<number, ObservedBody>();
  const keptOf = (m: { shape: unknown }) => result.keptAs?.get(m.shape as never);
  const { display: _display, ...observed } = observeRebuilt(doc, result, {
    display: false,
    ...(focus ? { focus: focus.focus, alsoWhole: focus.alsoWhole } : {}),
    reuse: (m) => {
      const k = keptOf(m), had = streaming?.early.get(m.shape) ?? (k === undefined ? undefined : bodies.get(k));
      if (had && k !== undefined) now.set(k, had);
      return had;
    },
    observed: (m, answered) => {
      const k = keptOf(m);
      if (k !== undefined) now.set(k, answered);
    },
  });
  bodies.clear();
  for (const [k, v] of now) bodies.set(k, v);
  return forCaller(observed, digest, materials);
}

/**
 * `observe { delivery: "chunks" }`: each body to `emit` as soon as the rebuild made it final, then the stream's end
 * (./observe-core.ts `ObserveChunk`), which `assembleChunks` makes the whole answer of. A text this process kept the
 * answer of is sent as its bodies, then its end. With `focus`, the bodies observed whole stream; the others are their
 * box in the end. No GLB.
 */
export async function observeStream(docText: string, digest: string, materials: readonly EngineeringMaterial[], parts: LinkedParts | undefined, emit: (chunk: ObserveChunk) => void, focus?: ReadonlySet<string>, revision?: number, instances = false): Promise<void> {
  let streaming: ReturnType<typeof bodyStream> | undefined;
  const occ = (await getKernel()).occ;
  const whole = focus && ((b: { id: string; featureIds: readonly string[] }) => focusedBody(focus, b));
  const { doc, result } = await rebuildDocument(docText, parts, (parsed) => (streaming = bodyStream({ occ: occ as never, doc: parsed, materials, emit, ...(whole ? { whole } : {}) })).final);
  const { display: _display, ...observed } = observeRebuilt(doc, result, { display: false, instances, ...(focus ? { focus } : {}), reuse: (m) => streaming?.early.get(m.shape) });
  finishObserveStream(forCaller(observed, digest, materials, false, revision), emit, streaming?.streamed);
}
