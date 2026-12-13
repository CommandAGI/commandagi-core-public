// MESH WORK OFF THE PAGE'S THREAD: a mesh body's paint atlas, and a share door's build decoded.
//
// A shared assembly's open held the page's thread in long tasks of 2 to 5 s (docs/verification.md, 2026-11-07); after
// the work the page did not need was gone, two steps were left that it does need: `unwrapMesh` for each placed mesh
// file (a GLB: 1.4 s), and the decode of each placed part's build (gunzip and dequantize: about 0.5 s). In a page with
// the app bundle both go to one worker (dist-apps/3d/mesh.js, `./mesh-worker.ts`), and the arrays go as transfers.
//
// An unwrap: `meshBodyDataFrom` (`./rebuild.ts`) sends the body's arrays (copies: its own stay drawn) and draws the
// body unsplit with an empty atlas; the answer comes back into the rebuild's cache and each listening pane draws again.
// Where no worker can start (headless, tests), both run in place.
import { decodeAnswer, type DecodedBuild } from "@commandagi/3d-core/build-binary";
import type { UnwrappedMesh } from "./meshUnwrap";
import { keepUnwrap, unwrapOffThread } from "./rebuild";
import { encodeMeshesOffThread } from "./placed-parts";
import type { EncodedMesh } from "./mesh-encode";
import type { MeshAsk } from "./mesh-worker";

/** What starts the worker, or null where none can start. */
type StartWorker = () => Worker | null;
const bundleBase = () => (globalThis as { __COMMANDAGI_WASM_BASE?: string }).__COMMANDAGI_WASM_BASE;
/** The app bundle's worker; absent where the page has no bundle or no Worker. */
const bundled = (): StartWorker | null =>
  bundleBase() && typeof Worker !== "undefined" ? () => new Worker(`${bundleBase()}/3d/mesh.js`, { type: "module", name: "3d mesh" }) : null;

type Answer =
  | { unwrap: string; uw: UnwrappedMesh }
  | { decode: number; observation: DecodedBuild["observation"]; meshes: DecodedBuild["meshes"]; error?: undefined }
  | { decode: number; error: string }
  | { encode: number; mesh: EncodedMesh["mesh"]; sha256: string; error?: undefined }
  | { encode: number; error: string };

const listeners = new Set<() => void>();
const unwrapping = new Set<string>();
const decoding = new Map<number, { resolve: (d: Pick<DecodedBuild, "observation" | "meshes">) => void; reject: (e: Error) => void; bytes: Uint8Array; bodies: boolean }>();
let start: StartWorker | null = null;
let worker: Worker | null = null;
let stopped = false;
let told: ReturnType<typeof setTimeout> | null = null;
let decodes = 0;
const encoding = new Map<number, { resolve: (e: EncodedMesh) => void; reject: (e: Error) => void }>();

/**
 * Every listening pane, once when the unwraps in flight are all back, or a second after the first of them came: each
 * draw of an assembly costs the page's thread, and a draw per answer drew the care unit twice as often (2026-11-07).
 */
function tell(): void {
  const now = () => {
    if (told) clearTimeout(told);
    told = null;
    for (const listen of listeners) listen();
  };
  if (!unwrapping.size) return now();
  told ??= setTimeout(now, 1000);
}

/** The work goes back to the page's thread: bodies drawn without an atlas are drawn again, unwrapped there. */
function giveBack(why: string): void {
  if (why) console.warn("[3d] the mesh worker stopped; its work runs on the page:", why);
  stopped = true;
  worker?.terminate();
  worker = null;
  unwrapOffThread(null);
  unwrapping.clear();
  for (const { resolve, reject, bytes, bodies } of decoding.values()) {
    try {
      resolve(decodeAnswer(bytes, { bodies }));
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  }
  decoding.clear();
  // An encode the worker did not answer is made on the page (`meshPart` encodes there when this refuses).
  for (const { reject } of encoding.values()) reject(new Error(why || "no mesh worker"));
  encoding.clear();
  encodeMeshesOffThread(null);
  tell();
}

/** The worker, started with the first work that needs it (not with the page); null where none runs. */
function meshWorker(): Worker | null {
  if (worker || stopped || !start) return worker;
  worker = start();
  if (!worker) {
    giveBack("");
    return null;
  }
  worker.onmessage = ({ data }: MessageEvent<Answer>) => {
    if ("unwrap" in data) {
      keepUnwrap(data.unwrap, data.uw);
      unwrapping.delete(data.unwrap);
      tell();
      return;
    }
    if ("encode" in data) {
      const asked = encoding.get(data.encode);
      encoding.delete(data.encode);
      if (data.error !== undefined) asked?.reject(new Error(data.error));
      else asked?.resolve({ mesh: data.mesh, sha256: data.sha256 });
      return;
    }
    const asked = decoding.get(data.decode);
    decoding.delete(data.decode);
    if (data.error !== undefined) asked?.reject(new Error(data.error));
    else asked?.resolve(data);
  };
  worker.onerror = (e) => giveBack(e.message || "the worker failed");
  return worker;
}

function install(starter: StartWorker): void {
  if (start) return;
  start = starter;
  unwrapOffThread((key, positions, normals, indices) => {
    if (unwrapping.has(key)) return;
    const away = meshWorker();
    if (!away) return;
    unwrapping.add(key);
    const ask: MeshAsk = { unwrap: key, positions: positions.slice(), normals: normals.slice(), indices: indices.slice() };
    away.postMessage(ask, [ask.positions.buffer, ask.normals.buffer, ask.indices.buffer]);
  });
  // A placed mesh the kernel reads (a rod held on it, a placed scene's model), encoded for it once per file: copies go,
  // the page's own arrays stay drawn.
  encodeMeshesOffThread((key, arrays) => {
    const away = meshWorker();
    if (!away) return Promise.reject(new Error("no mesh worker"));
    const encode = ++decodes;
    const ask: MeshAsk = { encode, key, positions: arrays.positions.slice(), normals: arrays.normals.slice(), indices: arrays.indices.slice() };
    return new Promise<EncodedMesh>((resolve, reject) => {
      encoding.set(encode, { resolve, reject });
      away.postMessage(ask, [ask.positions.buffer, ask.normals.buffer, ask.indices.buffer]);
    });
  });
}

/**
 * `onUnwrapped` is called after unwraps made off the thread arrive: the pane draws again. The first listener sends the
 * page's mesh work to the worker `starter` makes (the bundle's). Returns the call that stops listening.
 */
export function listenForUnwraps(onUnwrapped: () => void, starter: StartWorker | null = bundled()): () => void {
  if (starter) install(starter);
  listeners.add(onUnwrapped);
  return () => listeners.delete(onUnwrapped);
}

/**
 * A share door's build answer (`@commandagi/3d-core/build-binary` `encodeAnswer`) decoded: in the mesh worker once a
 * pane listens (the bytes are moved there), else here. `bodies: false`: the observation comes without its bodies
 * (`decodeBuild`), which a placed part's draw does not read and which the page would otherwise take from the worker.
 */
export async function decodeOffThread(bytes: Uint8Array, { bodies = true }: { bodies?: boolean } = {}): Promise<Pick<DecodedBuild, "observation" | "meshes">> {
  const away = meshWorker();
  if (!away) return decodeAnswer(bytes, { bodies });
  const decode = ++decodes;
  // A copy moves: the caller's bytes may be read again (a manifest), and a worker that dies leaves them to decode here.
  const sent = bytes.slice();
  return new Promise((resolve, reject) => {
    decoding.set(decode, { resolve, reject, bytes, bodies });
    away.postMessage({ decode, bytes: sent, ...(bodies ? {} : { bodies: false as const }) } satisfies MeshAsk, [sent.buffer as ArrayBuffer]);
  });
}
