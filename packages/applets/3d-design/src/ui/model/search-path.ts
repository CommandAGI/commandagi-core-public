/**
 * WHAT THE PAGE READS ALONG THE OPEN DOCUMENT'S SEARCH PATH (docs/namespace.md § search path), as the command line
 * reads it on this computer (`local-host/threed-cli.mjs` materialTablesFrom, `api-worker/src/data/threed-build.ts`
 * deviceProcessOf):
 *
 *   - the materials tables: `materials/*.csv` in the document's folder, in each folder above it up to its drive's
 *     root, then the user level's; the shipped table is built in (`SHIPPED_MATERIALS`), so it is not read here;
 *   - a device definition by its ref: a `cloud://home/user-commandagi/global/…` address (what ships), or a path from the document's folder;
 *     `devices/<name>/definition.tsx` is looked for there, in each folder above it, at the user level, then in
 *     `cloud://home/user-commandagi/global` (`@commandagi/3d-core/design-checks` deviceSearchPath, as the command line and the api worker
 *     look); its code runs in the page's code worker, as every document in code does.
 *
 * The page has no file system: the host gives it `readSibling` (a path from the document's folder) and `listFolder`
 * (the names of one folder's files, by a path from that folder; null where the path leaves the drive).
 */
import { USER_LEVEL, checkDeviceRefs, notAlongSearchPath, readAlongSearchPath, type CheckDevices } from "@commandagi/3d-core/design-checks";
import { parseMaterialsCsv, type EngineeringMaterial } from "@commandagi/3d-core/engineering";
import { placedDocuments } from "@commandagi/3d-core/linked-parts";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import type { LinkedParts } from "./placed-parts";
import { runCodeDocument } from "@commandagi/document/code/documents";
import type { CodeRunInput, CodeRunOutput } from "@commandagi/document/code";
import { GLOBAL as SHIPPED_GLOBAL, shippedPath } from "@commandagi/world/addresses.js";

export type ReadSibling = (path: string) => Promise<ArrayBuffer | null>;
/** The names of the files directly in a folder (by a path from the document's folder); null: the path leaves the drive. */
export type ListFolder = (path: string) => Promise<string[] | null>;
/** A row of a materials table, with the table it was read from. */
export type TableMaterial = EngineeringMaterial & { table: string };
/** One materials table as it was read, and where. */
export interface MaterialTable {
  address: string;
  text: string;
}

/** Folders above the document that are looked at, at most: a drive deeper than this is not a drive anyone walks. */
const MAX_UP = 64;
const CSV = /\.csv$/i;

/** The host's listing of a level (`/fs/list/global.json`, `/fs/list/user.json`): path → the URL that serves it. */
const listings = new Map<string, Promise<Map<string, string>>>();
function levelIndex(level: "global" | "user", fetchImpl: typeof fetch): Promise<Map<string, string>> {
  let got = listings.get(level);
  if (!got) {
    got = fetchImpl(`/fs/list/${level}.json`)
      .then((r) => (r.ok ? (r.json() as Promise<{ path: string; url?: string }[]>) : []))
      .then((list) => new Map(list.filter((e) => e.url).map((e) => [e.path, e.url!] as const)))
      .catch(() => new Map<string, string>());
    // An empty or failed listing is asked again next time (the host may have started, or the file been made, since).
    void got.then((m) => {
      if (!m.size) listings.delete(level);
    });
    listings.set(level, got);
  }
  return got;
}

const bytesOf = (b: ArrayBuffer | Uint8Array) => (b instanceof Uint8Array ? b : new Uint8Array(b));

/**
 * A file by a ref: a `cloud://home/user-commandagi/global/…` address (read from what ships), a file of the user level (`~/.commandagi/…`),
 * a path from the document's folder, or the address of a file of another drive (a material's maps in a library:
 * `cloud://home/user-commandagi/assets/polyhaven/…`), which the host's reader takes as a linked part's. Null when it is
 * not there, or it is a web URL.
 */
export async function readRef(ref: string, readSibling: ReadSibling, fetchImpl: typeof fetch = fetch): Promise<Uint8Array | null> {
  const shipped = shippedPath(ref), inGlobal = shipped?.startsWith("global/") ? shipped.slice("global/".length) : null;
  const level = inGlobal !== null ? ("global" as const) : ref.startsWith(USER_LEVEL) ? ("user" as const) : null;
  if (level) {
    const url = (await levelIndex(level, fetchImpl)).get(inGlobal ?? ref.slice(USER_LEVEL.length));
    if (!url) return null;
    const r = await fetchImpl(url).catch(() => null);
    return r?.ok ? new Uint8Array(await r.arrayBuffer()) : null;
  }
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(ref) && !/^(?:cloud|local|browser|share):\/\//.test(ref)) return null;
  const b = await readSibling(ref).catch(() => null);
  return b ? bytesOf(b) : null;
}

/**
 * The materials tables along the document's search path, nearest first: its folder's `materials/*.csv`, each folder
 * above it, then the user level's (`~/.commandagi/materials/`). Each is named by where it was read (a path from the
 * document's folder, or the user level's address).
 */
export async function materialTablesAlong(
  { listFolder, readSibling }: { listFolder?: ListFolder; readSibling: ReadSibling },
  fetchImpl: typeof fetch = fetch,
): Promise<MaterialTable[]> {
  const out: MaterialTable[] = [];
  const decode = (b: ArrayBuffer | Uint8Array) => new TextDecoder().decode(bytesOf(b));
  if (listFolder)
    for (let up = 0; up < MAX_UP; up++) {
      const dir = `${"../".repeat(up)}materials`;
      const names = await listFolder(dir).catch(() => null);
      if (names === null) break;
      for (const name of names.filter((n) => CSV.test(n)).sort()) {
        const b = await readSibling(`${dir}/${name}`).catch(() => null);
        if (b) out.push({ address: `${dir}/${name}`, text: decode(b) });
      }
    }
  const user = await levelIndex("user", fetchImpl);
  for (const [path, url] of [...user].filter(([p]) => /^materials\/[^/]+\.csv$/i.test(p)).sort(([a], [b]) => a.localeCompare(b))) {
    const r = await fetchImpl(url).catch(() => null);
    if (r?.ok) out.push({ address: `~/.commandagi/${path}`, text: await r.text() });
  }
  return out;
}

/** The materials tables that ship (`cloud://home/user-commandagi/global/materials/*.csv`), read through the host's listing of that level. */
export async function shippedMaterialTables(fetchImpl: typeof fetch = fetch): Promise<MaterialTable[]> {
  const list = await fetchImpl("/fs/list/global.json")
    .then((r) => (r.ok ? (r.json() as Promise<{ path: string; url?: string }[]>) : []), () => []);
  const out: MaterialTable[] = [];
  for (const f of list.filter((x) => /^materials\/[^/]+\.csv$/i.test(x.path) && x.url)) {
    const r = await fetchImpl(f.url!).catch(() => null);
    if (r?.ok) out.push({ address: `${SHIPPED_GLOBAL}/${f.path}`, text: await r.text() });
  }
  return out;
}

/**
 * The tables a study mode judges its grades by: those along the study's folder (its own, each above it, the user
 * level's — the same path the editor's other panels and the command line read), then the ones that ship.
 */
export async function studyMaterialTables(
  { listFolder, readSibling }: { listFolder?: ListFolder; readSibling: ReadSibling },
  fetchImpl: typeof fetch = fetch,
): Promise<MaterialTable[]> {
  return [...(await materialTablesAlong({ listFolder, readSibling }, fetchImpl)), ...(await shippedMaterialTables(fetchImpl))];
}

/**
 * The rows of the tables, nearest first, each table read on its own: a table that does not parse is left out and its
 * reason returned, so one bad file does not hide the others.
 */
export function materialRows(tables: readonly MaterialTable[]): { rows: TableMaterial[]; problems: string[] } {
  const rows: TableMaterial[] = [];
  const problems: string[] = [];
  for (const t of tables)
    try {
      rows.push(...parseMaterialsCsv(t.text, t.address).map((m) => ({ ...m, table: t.address })));
    } catch (e) {
      problems.push(e instanceof Error ? e.message : String(e));
    }
  return { rows, problems };
}

/**
 * The row a study's grade names, from the tables along its folder (nearest first): the first row with that id, as the
 * runner reads it (`@commandagi/world/studies.js` `studyMaterial`), so what the panel shows is what a run uses. Null
 * when no table has the grade.
 */
export function gradeRow(rows: readonly TableMaterial[], grade: string | undefined): TableMaterial | null {
  if (!grade) return null;
  return rows.find((r) => r.id === grade) ?? null;
}

type Runner = (input: CodeRunInput) => Promise<CodeRunOutput>;

/**
 * A device definition by its ref, as it declares itself (its `process`, its `name` …), found along the document's
 * search path. Throws why it cannot be read.
 */
export async function readDefinition(ref: string, readSibling: ReadSibling, run: Runner, fetchImpl: typeof fetch = fetch): Promise<Record<string, unknown>> {
  const file = ref.split(/[?#]/)[0]!.split("/").pop() ?? "";
  if (!/^definition\.(?:[jt]sx|py|rs)$/i.test(file)) throw new Error(`${ref} is not a device definition (definition.tsx)`);
  const bytes = (await readAlongSearchPath(ref, (at) => readRef(at, readSibling, fetchImpl)))?.value;
  if (!bytes) throw new Error(notAlongSearchPath(ref));
  const declared = await runCodeDocument<Record<string, unknown>>(file, new TextDecoder().decode(bytes), run);
  if (!declared.doc) throw new Error(`${ref} declares no device`);
  return declared.doc;
}

/** `rel` (a ref from the folder of `base`, a file's ref) as a ref from where `base` is read: an address stays one. */
export function refFrom(base: string, rel: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rel)) return rel;
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/[^/]*\//i.exec(base)?.[0] ?? "";
  const parts = base.slice(scheme.length).split("/").slice(0, -1);
  for (const p of rel.split("/")) {
    if (p === "" || p === ".") continue;
    if (p === ".." && parts.length && parts[parts.length - 1] !== "..") parts.pop();
    else if (p === ".." && scheme) throw new Error(`${rel} leaves ${scheme}`);
    else parts.push(p);
  }
  return scheme + parts.join("/");
}

/**
 * The definition a world's unit places (`<world ref>#<uid>`, a setup's `<machine unit>`): its ref from the document's
 * folder, or its address. Throws why it cannot be read, as the command line's `unitDefinition` does.
 */
export async function unitDefinitionRef(unit: string, readSibling: ReadSibling, run: Runner, fetchImpl: typeof fetch = fetch): Promise<string> {
  const hash = unit.lastIndexOf("#");
  const world = hash < 0 ? unit : unit.slice(0, hash);
  const uid = hash < 0 ? "" : unit.slice(hash + 1);
  if (!uid) throw new Error(`${unit} is not a unit: <world address>#<uid>`);
  const file = world.split("/").pop() ?? "";
  if (!/^world\.(?:[jt]sx|py|rs)$/i.test(file)) throw new Error(`${world} is not a world (world.tsx)`);
  const bytes = await readRef(world, readSibling, fetchImpl);
  if (!bytes) throw new Error(`${world} cannot be read`);
  const declared = await runCodeDocument<{ units?: { uid?: string; device?: string }[] }>(file, new TextDecoder().decode(bytes), run);
  const placed = declared.doc?.units?.find((u) => u.uid === uid);
  if (!placed?.device) throw new Error(`${world} places no unit ${uid} with a device`);
  return refFrom(world, placed.device);
}

/**
 * The device definitions a document's checks name (`checkDeviceRefs`), each read as its `process` block or why it
 * could not be: what the 3D service's `check` op takes as `devices`, since it has no files. `parts`: the files the
 * document places, whose parts the check judges where they are placed.
 */
export async function checkDevicesOf(doc: ThreeDDocument, readSibling: ReadSibling, run: Runner, fetchImpl: typeof fetch = fetch, parts?: LinkedParts): Promise<CheckDevices> {
  const out: CheckDevices = {};
  for (const ref of checkDeviceRefs(doc, placedDocuments(parts)))
    out[ref] = await readDefinition(ref, readSibling, run, fetchImpl).then(
      (d) => ({ process: (d.process as Record<string, unknown> | undefined) ?? null }),
      (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }),
    );
  return out;
}
