/**
 * THE FILES AN ASSEMBLY PLACES, AS THE 3D SERVICE IS SENT THEM (`eval/src/rebuilds.ts` `LinkedParts`).
 *
 * The service has no files. An assembly places files as parts (`<externalPart fileName="bolt.3d.tsx">`); without them
 * every placed part fails with "linked part geometry not loaded yet" and every operation is refused. This reads each
 * placed file once and names it as the service looks it up (`linkedFileKey`; the service builds a placement with
 * `inputs` from it): a 3D document in code as its graph's text (its own placed files read the same way, depth first),
 * a STEP or IGES file as its text.
 *
 * A placement may name its file by the host's id only (`fileId`, no `path` or `fileName`). A reader that knows ids
 * (`pathOf`) gives the file's path, and the document sent states it on the placement, so the service and every reader
 * after it find the file by path as they do any other.
 *
 * One rule for every caller: the editor's page (checks, measure, export, drawing, a study's part), the api worker,
 * a share link's operations and the local host (`deployments/platform/cloudflare/api-worker/src/data/threed-build.ts`).
 * Each gives its own reader and its own way to open a `.3d.tsx` (its code sandbox); what is placed, what is refused
 * and how a file is named are here.
 *
 * A placed file the kernel cannot build as an exact solid (a mesh: STL, GLB, OBJ …; a board) is refused by name: an
 * interference report or a STEP file of an assembly with one part left out would say nothing about that part, and
 * look complete.
 */
import { serializeDocument } from "@commandagi/3d-core/io";
import { linkedFileKey, linkedModelCacheKey, linkedModelFormat } from "@commandagi/3d-core/linked-assets";
import { linkedBodyIdentities, placedDocuments } from "@commandagi/3d-core/linked-parts";
import type { BodyIdentity } from "@commandagi/3d-core/engineering";
import type { ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";
import type { BodyMeshTransfer } from "@commandagi/3d-core/mesh-transfer";
import { encodeMeshHere, type EncodedMesh, type MeshArrays } from "./mesh-encode";
import type { LoadedPart } from "./rebuild";
import { rebasedPlacements } from "./nested-parts";

/**
 * The files a document places, as the service's `parts`: each under its key. A STEP or IGES file whose reader knows its
 * address carries it and the sha256 of its bytes: a door to a cloud place then sends it by its address alone, without
 * `data` (`partsByAddress`, packages/domain/world/kernel-parts.js), and the service reads it (`eval/src/parts-by-address.ts`).
 */
export type LinkedParts = Record<
  string,
  | { docText: string }
  | { format: "step" | "iges"; data: string; address?: string; sha256?: string }
  | { format: "step" | "iges"; address: string; sha256: string }
  /** A rod's strands file (`<rod file>`): its OBJ text, whose polylines are the rod's strands. */
  | { format: "strands"; data: string }
  /**
   * A placed mesh (GLB, glTF, OBJ, STL …) as the page decoded it (`loadedMeshParts`): its triangles (`mesh`, base64 of
   * the typed arrays, `@commandagi/3d-core/mesh-transfer`), the sha256 of them, and the rigid bodies its file declares.
   */
  | { format: "mesh"; mesh: BodyMeshTransfer; sha256: string; physics?: unknown }
  /**
   * A placed mesh named by its sha256 alone, to a kernel worker that was sent its bytes before (packages/appkit/workbench/
   * page-kernel.js `sendable`; eval/src/linked-request.ts `MeshStore`).
   */
  | { format: "mesh"; sha256: string; physics?: unknown }
>;

/** A rod's strands file as the rebuild looks it up (`./rods.ts` rodFileRef: the importer `strands`). */
export const rodFileKey = (f: { id: string; file?: string }): string => linkedModelCacheKey({ id: f.id, path: f.file, importer: "strands" as never });

/** The formats the kernel builds as exact solids. */
const EXACT_FORMATS = new Set(["3d", "step", "iges"]);

/**
 * A placement a check's request left out of the build: its id and name, its file (by the first document's folder).
 * `heldOn`: a rod left out with it, since an end of the rod is held on a body that placement makes (`placement` and
 * `name` are then the rod's; `file` and `format` the mesh's).
 */
export interface LeftOutPlacement {
  placement: string;
  name: string;
  file: string;
  format: string | null;
  heldOn?: { placement: string; name: string };
}

/** Whether `body` is one a placement makes: its own id, its mesh (`mesh_<id>`) or one of its rigid bodies (`<id>/<name>`). */
const madeBy = (body: string, placement: string) => body === placement || body === `mesh_${placement}` || body.startsWith(`${placement}/`);

/** A placed file that cannot be given to the kernel, with the placement that names it. */
export class LinkedPartRefused extends Error {
  constructor(placement: string, file: string, reason: string) {
    super(`${placement} places ${file}: ${reason}`);
    this.name = "LinkedPartRefused";
  }
}

export interface PlacedFiles {
  /**
   * A file's bytes by its path relative to the first document's folder; null when there is none. Throws why it may not
   * be read (outside the folder a run reads).
   */
  read(path: string): Promise<Uint8Array | ArrayBuffer | null>;
  /**
   * The 3D document the `.3d.tsx` at `path` (relative to the first document's folder) declares, with its code parts
   * run and the data files it names read beside it. Throws what does not run.
   */
  open(path: string, bytes: Uint8Array): Promise<ThreeDDocument>;
  /**
   * The path, relative to the first document's folder, of the file the host knows by `id`; null when it knows none
   * that `read` may read. Absent: this reader knows files by path only.
   */
  pathOf?(id: string): Promise<string | null>;
  /**
   * The address of the file at `path` (relative to the first document's folder): `cloud://home/<account>/…`,
   * `local://<host>/<mount>/…`; null when it has none. Absent: this reader names files by path only.
   */
  addressOf?(path: string): string | null;
  /**
   * A marker that changes when the file at `path` changes (the Drive listing's size and time, or its ETag), got without
   * reading the file. With it, a placed STEP or IGES file is read and hashed once per version, not on every rebuild
   * (`kept`). Absent or null: the file is read each time.
   */
  versionOf?(path: string): Promise<string | null> | string | null;
  /**
   * Told each placed STEP or IGES file as soon as it is read and hashed, under its key, before the rest of the assembly
   * is read: the editor's kernel starts building it then (`ThreeDPartHost.prepare`). A file this page read before
   * (`kept`) is not told again: the kernel was told then. Absent: nobody is told.
   */
  onSolid?(key: string, part: { format: "step" | "iges"; data: string; sha256: string }): void;
}

/**
 * The text and sha256 of the placed STEP and IGES files the page has read, by address and version: a rebuild of an
 * assembly of 78 files then reads and hashes none of them again. Bounded by the characters held, oldest first.
 */
const KEPT_CHARS = 128 * 1024 * 1024;
const kept = new Map<string, { data: string; sha256: string }>();
let keptChars = 0;
const keep = (key: string, part: { data: string; sha256: string }) => {
  const before = kept.get(key);
  if (before) keptChars -= before.data.length;
  kept.delete(key);
  kept.set(key, part);
  keptChars += part.data.length;
  for (const [old, held] of kept) {
    if (keptChars <= KEPT_CHARS || old === key) break;
    kept.delete(old);
    keptChars -= held.data.length;
  }
};

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
/** A ref that names its drive (`cloud://home/…`, `local://…`): docs/addresses.md. */
const ADDRESS = /^[a-z][a-z0-9+.-]*:\/\//i;
/**
 * `rel` as read from the folder `dir` (both relative to the first document's folder, or addresses). An address is read
 * where it is; a ref from a placed file that has an address keeps its drive (a walk file places a shipped factory by its
 * address, and the factory's own refs are read beside it: `cloud://` lost a slash here, and nothing was read).
 */
const within = (dir: string, rel: string) => {
  if (ADDRESS.test(rel)) return rel;
  const drive = ADDRESS.exec(dir)?.[0] ?? "";
  const parts = (dir ? `${dir.slice(drive.length)}/${rel}` : rel).replaceAll("\\", "/").split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" || p === ".") continue;
    if (p === ".." && out.length && out.at(-1) !== "..") out.pop();
    else out.push(p);
  }
  return drive + out.join("/");
};
/** `path` as named from the folder `dir` (both relative to the first document's folder, normalized). */
export const relativeFrom = (dir: string, path: string): string => {
  const a = dir ? dir.split("/") : [];
  const b = path.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i] && a[i] !== "..") i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
};

const locatorOf = (ref: ExternalPartRef) => ref.path ?? ref.fileName;
const isPlacement = (f: { type: string; suppressed?: boolean }): f is ExternalPartRef & { type: "externalPart" } =>
  f.type === "externalPart" && !f.suppressed;

/** `doc` with each placement that names its file by id only given that file's path from `dir`; refused without one. */
async function locatedById(doc: ThreeDDocument, files: PlacedFiles, dir: string): Promise<ThreeDDocument> {
  let features: ThreeDDocument["features"] | null = null;
  for (const [id, f] of Object.entries(doc.features)) {
    if (!isPlacement(f) || locatorOf(f) || !f.fileId) continue;
    const placement = `${f.name && f.name !== f.id ? `${f.name} (${f.id})` : f.id}`;
    if (!files.pathOf) throw new LinkedPartRefused(placement, `the file ${f.fileId}`, "it is named by its id only, and this reader finds files by path; give the placement its path");
    const at = await files.pathOf(f.fileId);
    if (!at) throw new LinkedPartRefused(placement, `the file ${f.fileId}`, "there is no such file that this document may read");
    features ??= { ...doc.features };
    features[id] = { ...f, path: relativeFrom(dir, at) } as ExternalPartRef;
  }
  return features ? { ...doc, features } : doc;
}

/**
 * `doc` (at `dir`) with its placements located, each file it places gathered into `parts` once, at any depth. `chain`:
 * the placed documents being gathered above this one, by their paths; a file already on it closes a cycle.
 */
async function gather(doc: ThreeDDocument, files: PlacedFiles, dir: string, parts: LinkedParts, from: Map<string, string>, chain: readonly string[], solids: boolean, unread?: Record<string, string>, leftOut?: LeftOutPlacement[]): Promise<ThreeDDocument> {
  let located = await locatedById(doc, files, dir);
  // A placed mesh left out (`leftOut`): its placement is suppressed, so the build is whole without it, and it is said.
  const meshes = leftOut ? Object.values(located.features).filter((f) => isPlacement(f) && !!locatorOf(f as ExternalPartRef) && !EXACT_FORMATS.has(linkedModelFormat(f as ExternalPartRef) ?? "")) as (ExternalPartRef & { type: "externalPart" })[] : [];
  if (meshes.length) {
    const features = { ...located.features };
    // A mesh's `<body>` that is bought or made (not drawn for reference) is still a line of the bill: an `<item>` of its
    // placement, priced from what the `<body>` states, with no geometry.
    const items = [...(located.items ?? [])];
    for (const f of meshes) {
      leftOut!.push({ placement: f.id, name: f.name ?? f.id, file: within(dir, locatorOf(f)!), format: linkedModelFormat(f) ?? null });
      features[f.id] = { ...f, suppressed: true } as ExternalPartRef & { type: "externalPart" };
      const engineering = located.bodyMeta?.[f.id]?.engineering;
      if (engineering && engineering.process !== "reference" && !items.some((i) => i.id === f.id))
        items.push({ id: f.id, name: located.bodyMeta?.[f.id]?.name ?? f.name ?? f.id, qty: 1, engineering });
    }
    // A rod held on a body the mesh makes (the hair in the scalp) has no body to be held on in this build: it is left
    // out with the mesh, and said, instead of refusing the build ("its end is held on body mesh_scalp, which is no body here").
    for (const r of Object.values(located.features)) {
      if (r.type !== "rod" || r.suppressed) continue;
      const mesh = meshes.find((m) => [r.from?.body, r.to?.body].some((b) => b !== undefined && madeBy(b, m.id)));
      if (!mesh) continue;
      leftOut!.push({ placement: r.id, name: r.name || r.id, file: within(dir, locatorOf(mesh)!), format: linkedModelFormat(mesh) ?? null, heldOn: { placement: mesh.id, name: mesh.name ?? mesh.id } });
      features[r.id] = { ...r, suppressed: true };
    }
    // The same for a rod of a placed file that the placement holds on such a body (`ends={{ strand: { from: { body:
    // "mesh_scalp" } } }}`): that end is dropped here, and the rod is built as its file holds it.
    for (const f of Object.values(located.features)) {
      if (!isPlacement(f) || !f.ends || f.suppressed) continue;
      const ends = { ...f.ends };
      for (const [rodId, held] of Object.entries(f.ends)) {
        const mesh = meshes.find((m) => [held.from?.body, held.to?.body].some((b) => b !== undefined && madeBy(b, m.id)));
        if (!mesh) continue;
        leftOut!.push({ placement: `${f.id}/${rodId}`, name: rodId, file: within(dir, locatorOf(mesh)!), format: linkedModelFormat(mesh) ?? null, heldOn: { placement: mesh.id, name: mesh.name ?? mesh.id } });
        const kept = { ...held };
        for (const end of ["from", "to"] as const) if (kept[end]?.body !== undefined && madeBy(kept[end]!.body!, mesh.id)) delete kept[end];
        if (kept.from || kept.to) ends[rodId] = kept;
        else delete ends[rodId];
      }
      features[f.id] = { ...(features[f.id] ?? f), ends } as typeof f;
    }
    located = { ...located, features, ...(items.length ? { items } : {}) };
  }
  // The files are read and opened together: a placed `.3d.tsx` runs in a code worker of its own, and an assembly of
  // eleven placed documents waited for them one after another.
  await Promise.all(Object.values(located.features).filter(isPlacement).map(async (f) => {
    const ref = f as ExternalPartRef;
    // A caller that collects `unread` goes on without a placed file that is refused or does not run; its placement then fails in the build under its own id, which names it.
    try {
      await place(ref);
    } catch (e) {
      if (!unread) throw e;
      unread[locatorOf(ref) ?? ref.id] = e instanceof Error ? e.message : String(e);
    }
  }));
  // Each rod's strands file (`<rod file>`), read from this document's folder: the service then places the rods as the
  // page does (a headless run's hair).
  await Promise.all(Object.values(located.features).map(async (f) => {
    const rod = f as { type: string; id: string; name?: string; file?: string; suppressed?: boolean };
    if (rod.type !== "rod" || !rod.file || rod.suppressed || !solids) return;
    const key = rodFileKey(rod), at = within(dir, rod.file), known = from.get(key);
    if (known !== undefined) {
      if (known !== at) throw new LinkedPartRefused(rod.name ?? rod.id, rod.file, `it is ${at}, and another rod's ${rod.file} is ${known}; give one of the two files another name`);
      return;
    }
    from.set(key, at);
    try {
      const got = await files.read(at);
      if (got === null) throw new Error(`${at} cannot be read: there is no such file`);
      parts[key] = { format: "strands", data: new TextDecoder().decode(got instanceof ArrayBuffer ? new Uint8Array(got) : got) };
    } catch (e) {
      // A rod whose file is not read is refused by the rebuild under its own id ("not read yet"), which names it.
      if (unread) unread[rod.file] = e instanceof Error ? e.message : String(e);
    }
  }));
  async function place(ref: ExternalPartRef): Promise<void> {
    const placement = `${ref.name && ref.name !== ref.id ? `${ref.name} (${ref.id})` : ref.id}`;
    const locator = locatorOf(ref);
    // A placement with pads and no model (a board's component) builds no body, and needs no file.
    if (!locator) return;
    const format = linkedModelFormat(ref);
    // What is read of a file and not built (the bodies a board joins) needs only the 3D documents: any other file
    // states nothing of itself but its placement.
    if (!solids && format !== "3d") return;
    if (format !== "3d" && format !== "step" && format !== "iges")
      throw new LinkedPartRefused(placement, locator, `a ${format ?? "file of no known format"} is not an exact solid; the kernel builds a 3D document in code, a STEP file or an IGES file`);
    // Each file once, at its own values: a placement that sets its parameters (`inputs`) is built from it.
    const key = linkedFileKey(ref);
    const at = within(dir, locator);
    // A file that places, at some depth, the file being gathered above it can never be built.
    if (format === "3d" && chain.includes(at))
      throw new LinkedPartRefused(placement, locator, `the placed files form a cycle: ${[...chain.slice(chain.indexOf(at)), at].join(" → ")}`);
    const known = from.get(key);
    if (known !== undefined) {
      // Two folders may each hold a `bolt.3d.tsx`; the service knows a placed file by its name alone.
      if (known !== at) throw new LinkedPartRefused(placement, locator, `it is ${at}, and another placement's ${locator} is ${known}; give one of the two files another name`);
      return;
    }
    // Claimed before any wait, so the placements read together read each file once.
    from.set(key, at);
    const address = format !== "3d" ? (files.addressOf?.(at) ?? null) : null;
    const version = address && files.versionOf ? await Promise.resolve(files.versionOf(at)).catch(() => null) : null;
    const heldKey = address && version ? `${address}\n${version}` : null;
    const held = heldKey ? kept.get(heldKey) : undefined;
    if (held && address && format !== "3d") {
      keep(heldKey!, held);
      parts[key] = { format, data: held.data, address, sha256: held.sha256 };
      return;
    }
    // A reader that refuses a file says why (outside the folder the run reads); one that finds none answers null.
    const got = await files.read(at).catch((e: unknown) => {
      throw new LinkedPartRefused(placement, locator, `${at} cannot be read: ${e instanceof Error ? e.message : String(e)}`);
    });
    if (got === null) throw new LinkedPartRefused(placement, locator, `${at} cannot be read: there is no such file`);
    const bytes = got instanceof ArrayBuffer ? new Uint8Array(got) : got;
    if (format !== "3d") {
      const data = new TextDecoder().decode(bytes);
      if (!address && !files.onSolid) {
        parts[key] = { format, data };
        return;
      }
      const sha256 = hex(await crypto.subtle.digest("SHA-256", bytes.slice().buffer));
      files.onSolid?.(key, { format, data, sha256 });
      if (!address) {
        parts[key] = { format, data };
        return;
      }
      if (heldKey) keep(heldKey, { data, sha256 });
      parts[key] = { format, data, address, sha256 };
      return;
    }
    const placed = await gather(await files.open(at, bytes), files, dirOf(at), parts, from, [...chain, at], solids, unread, leftOut);
    parts[key] = { docText: serializeDocument(placed) };
  }
  return located;
}

/** `parts` in the order of their keys: they are gathered together, and a request's text (its cache key) is one order. */
const inKeyOrder = (parts: LinkedParts): LinkedParts => Object.fromEntries(Object.entries(parts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** Whether a document places any file (a build request of it needs `parts`). */
export const placesFiles = (doc: ThreeDDocument): boolean =>
  Object.values(doc.features).some((f) => (isPlacement(f) && !!(locatorOf(f) ?? f.fileId)) || (f.type === "rod" && !!(f as { file?: string }).file && !f.suppressed));

/**
 * What the 3D service is sent to build `doc` as a whole: its text, with each placement by id given its path, and the
 * files it places, read through `files`. Throws a {@link LinkedPartRefused}, or what `files.open` throws for a placed
 * `.3d.tsx` that does not run; with `unread` it records each such file's reason there, by its locator, and goes on.
 * `leftOut`: a check's request. Each placed file that is not an exact solid (a mesh: STL, GLB, OBJ …; a board) is left
 * out of the build, its placement suppressed, and listed there, at any depth, instead of refusing the request: the
 * check says each one (`notMeasured`), and the roll-up does not need its geometry. A rod held on a body such a file
 * makes is left out with it and said too. Every other caller refuses it.
 */
export async function placedRequest(doc: ThreeDDocument, files: PlacedFiles, unread?: Record<string, string>, leftOut?: LeftOutPlacement[]): Promise<{ docText: string; parts?: LinkedParts }> {
  if (!placesFiles(doc)) return { docText: serializeDocument(doc) };
  const parts: LinkedParts = {};
  const located = await gather(doc, files, "", parts, new Map(), [], true, unread, leftOut);
  leftOut?.sort((a, b) => (a.file + a.placement < b.file + b.placement ? -1 : 1));
  return { docText: serializeDocument(located), ...(Object.keys(parts).length ? { parts: inKeyOrder(parts) } : {}) };
}

/**
 * The bodies of `doc` at depth, each placed 3D document read through `files` (`linkedBodyIdentities`): what a board's
 * components are joined to (docs/eda-authoring.md § a part's engineering data). Nothing is built, so a placed file
 * the kernel would refuse (a mesh, a board) is not refused here: it states nothing of itself, and its placement is
 * one body. Throws what `files` throws, or a {@link LinkedPartRefused} for a file that cannot be read.
 */
export async function placedBodies(doc: ThreeDDocument, files: PlacedFiles): Promise<BodyIdentity[]> {
  if (!placesFiles(doc)) return linkedBodyIdentities(doc, {});
  const parts: LinkedParts = {};
  const located = await gather(doc, files, "", parts, new Map(), [], false);
  return linkedBodyIdentities(located, placedDocuments(parts));
}

type MeshPart = { format: "mesh"; mesh: BodyMeshTransfer; sha256: string; physics?: unknown };
const meshParts = new WeakMap<object, Promise<MeshPart>>();


/**
 * Where a placed mesh is encoded when not here: the page's mesh worker (`./mesh-off-thread.ts`). The 1970s office's first
 * edit held the page's thread 1.8 s in this base64 (2026-11-21). Null: here.
 */
let encodeAway: ((key: string, arrays: MeshArrays) => Promise<EncodedMesh>) | null = null;
export function encodeMeshesOffThread(away: typeof encodeAway): void {
  encodeAway = away;
}

/** One decoded mesh as the kernel is sent it, encoded and hashed once per decoded mesh (per placed file). */
function meshPart(key: string, mesh: Extract<LoadedPart, { kind: "mesh" }>): Promise<MeshPart> {
  let made = meshParts.get(mesh);
  if (!made) {
    made = (async () => {
      const arrays = { positions: mesh.positions, normals: mesh.normals, indices: mesh.indices };
      const away = encodeAway;
      const { mesh: transfer, sha256 } = away ? await away(key, arrays).catch(() => encodeMeshHere(key, arrays)) : await encodeMeshHere(key, arrays);
      return { format: "mesh" as const, mesh: transfer, sha256, ...(mesh.physics ? { physics: mesh.physics } : {}) };
    })();
    meshParts.set(mesh, made);
  }
  return made;
}

/**
 * The placed meshes of `doc`, at any depth, that the page has decoded (`loaded`, the editor's `partGeomCache`), as the
 * kernel is sent them: `placedRequest` leaves a mesh out (the page reads and decodes it itself), and without it the
 * kernel's build waits for it (`pending`), and so does a rod held on a body it makes. The editor adds these once
 * they are loaded, and the build is whole. `placed`: the placed 3D documents the request carries (`placedDocuments`
 * of `placedRequest`'s parts), whose own meshes are looked up too. Only a file of a mesh format is sent: the page holds
 * a placed 3D document the kernel built as its triangles under the same key, and the kernel builds that one itself.
 */
export async function loadedMeshParts(doc: ThreeDDocument, loaded: ReadonlyMap<string, LoadedPart>, placed: Readonly<Record<string, ThreeDDocument>> = {}): Promise<LinkedParts> {
  const out: LinkedParts = {};
  await Promise.all([...meshesTheBuildReads(doc, loaded, placed)].map(([key, part]) => meshPart(key, part).then((m) => void (out[key] = m))));
  return inKeyOrder(out);
}

const hasRod = (d: ThreeDDocument) => Object.values(d.features).some((f) => f.type === "rod" && !f.suppressed);

/**
 * The loaded placed meshes the kernel's build of `doc` reads ({@link loadedMeshes}, by key): a mesh a placed 3D document
 * places (that document waits for it, `pending`), and every one when a rod may be held on a body a mesh makes. A mesh
 * the document places itself is not: the page draws it (`rebuild-thin.ts`), the kernel's observation has no mesh body,
 * and nothing the kernel builds reads one. The 1970s office places 86 models of its own: sent, they cost the first
 * edit 1.8 s of base64 on the page's thread and a build of each in the kernel worker (owner, 2026-11-21).
 */
export function meshesTheBuildReads(doc: ThreeDDocument, loaded: ReadonlyMap<string, LoadedPart>, placed: Readonly<Record<string, ThreeDDocument>> = {}): Map<string, Extract<LoadedPart, { kind: "mesh" }>> {
  const all = loadedMeshes(doc, loaded, placed);
  if (hasRod(doc) || Object.values(placed).some(hasRod)) return all;
  const nested = new Set<string>();
  for (const f of Object.values(doc.features)) {
    if (!isPlacement(f) || !EXACT_FORMATS.has(linkedModelFormat(f) ?? "")) continue;
    for (const key of loadedMeshes({ ...doc, features: { [f.id]: f } }, loaded, placed).keys()) nested.add(key);
  }
  for (const key of [...all.keys()]) if (!nested.has(key)) all.delete(key);
  return all;
}

/**
 * The placed meshes {@link loadedMeshParts} would send, by key, not encoded: what a caller that only compares keys
 * reads. Encoding them was 0.8 s of base64 on the page's thread in a shared assembly's open (2026-11-08).
 */
export function loadedMeshes(doc: ThreeDDocument, loaded: ReadonlyMap<string, LoadedPart>, placed: Readonly<Record<string, ThreeDDocument>> = {}): Map<string, Extract<LoadedPart, { kind: "mesh" }>> {
  const out = new Map<string, Extract<LoadedPart, { kind: "mesh" }>>();
  const seen = new Set<string>();
  // `d` as its file says it, and `view`, the same document with its placements pointed from the open document's folder
  // (nested-parts `rebasedPlacements`): the kernel knows a file by `d`'s name, and the page read it by `view`'s path.
  const walk = (d: ThreeDDocument, view: ThreeDDocument) => {
    for (const f of Object.values(d.features)) {
      if (!isPlacement(f) || (!locatorOf(f) && !f.fileId)) continue;
      const key = linkedModelCacheKey(f);
      if (seen.has(key)) continue;
      seen.add(key);
      const here = (view.features[f.id] as ExternalPartRef | undefined) ?? f;
      const part = loaded.get(linkedModelCacheKey(here)) ?? loaded.get(key);
      if (EXACT_FORMATS.has(linkedModelFormat(f) ?? "")) {
        const inner = placed[key];
        if (inner) walk(inner, rebasedPlacements(inner, here));
        else if (part?.kind === "document") walk(part.doc, part.doc);
      } else if (part?.kind === "mesh") out.set(key, part);
    }
  };
  walk(doc, doc);
  return out;
}
