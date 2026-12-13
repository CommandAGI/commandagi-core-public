// THE FILES A DOCUMENT PLACES, AT EVERY DEPTH, AS THE PAGE LOADS THEM (`store/document.ts` loadParts).
//
// A placed 3D document is a sub-assembly: it places files of its own (`tiles/R1.3d.tsx` places
// `../models/tile-R1-board.step`), and those may place more. Each reference is a path from the folder of the file that
// holds it (AGENTS.md § files). The page's readers read by a path from the open document's folder, so each placed
// document is re-pointed when it is opened (`rebasedPlacements`): its placements then name their files from the open
// document's folder, and two folders' `board.step` are two files with two cache keys.
//
// The load has three steps, so that no file waits on itself:
//   1. open each file once, by its key, and each placed document's own placed files after it (the graph);
//   2. find each cycle in that graph (A places B places A), which is the error of the placement that closes it;
//   3. finish each placement after the files it places, children first, each once by its key.
// A placed file that fails fails each document above it, naming the placement that failed.
//
// Pure: the host's readers are injected.

import { joinedPath } from "@commandagi/3d-core/linked-parts";
import { linkedFileKey, linkedModelCacheKey, placementInputs, withInputs } from "@commandagi/3d-core/linked-assets";
import type { ExternalPartRef, ThreeDDocument } from "@commandagi/3d-core/types";
import { resolveRef } from "@commandagi/world/addresses.js";
import { KICAD_FOLDERS, KICAD_LIBRARY_ADDRESS, kicadModelStem } from "@commandagi/world/kicad-refs.js";
import type { LoadedPart } from "./rebuild";
import { linkedPartPath } from "./linkedPartSource";
import { rodFileRef } from "./rods";

/** A drive address (docs/addresses.md): a file read where it is. */
const DRIVE_ADDRESS = /^(?:cloud|local|browser|share|folder|picked):\/\//;

/** A reference that is a path from the folder of the file that holds it: not an address, a URL, an absolute path or a variable. */
function relativePath(raw: string | undefined): string | null {
  const p = (raw ?? "").replaceAll("\\", "/");
  if (!p || p.startsWith("${") || p.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(p)) return null;
  return p;
}

/**
 * `doc`, placed by `holder`, with each placement that names its file by a relative path re-pointed from the folder of
 * the open document: a reference resolves from the file that holds it. A holder known only by its drive id (no path)
 * leaves the placements as written.
 */
export function rebasedPlacements(doc: ThreeDDocument, holder: Pick<ExternalPartRef, "path" | "fileName">): ThreeDDocument {
  const at = linkedPartPath(holder);
  if (!at) return doc;
  const address = DRIVE_ADDRESS.test(at);
  const dir = address ? "" : at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "";
  const from = (raw: string | undefined): string | undefined => {
    const rel = relativePath(raw);
    if (rel === null) return raw;
    if (!address) return joinedPath(dir, rel);
    try {
      return resolveRef(at, rel);
    } catch {
      return raw;
    }
  };
  let features: ThreeDDocument["features"] | null = null;
  for (const [id, f] of Object.entries(doc.features)) {
    // A rod's strands file (`<rod file>`) is a path from the same folder.
    if (f.type === "rod" && f.file) {
      const file = from(f.file);
      if (file === f.file) continue;
      features ??= { ...doc.features };
      features[id] = { ...f, file };
      continue;
    }
    if (f.type !== "externalPart" || (!f.path && !f.fileName)) continue;
    // A board's part model under KiCad's library variable (`${KICAD10_3DMODEL_DIR}/RF_Module.3dshapes/ESP32.step`) is
    // read where KiCad looks for it: its `.3dshapes` folder beside the board, then the platform's copy of KiCad's
    // library (docs/cad-seed.md § KiCad's libraries).
    const model = !f.path ? kicadModelStem(f.fileName) : null;
    if (model) {
      const file = (f.fileName ?? "").replaceAll("\\", "/").split("/").pop()!;
      const beside = from(`${model.slice(0, model.lastIndexOf("/"))}/${file}`);
      features ??= { ...doc.features };
      features[id] = { ...f, path: beside, fileName: `${KICAD_LIBRARY_ADDRESS}/${KICAD_FOLDERS.model}/${model}.step` };
      continue;
    }
    const path = from(f.path);
    const fileName = from(f.fileName);
    if (path === f.path && fileName === f.fileName) continue;
    features ??= { ...doc.features };
    features[id] = { ...f, ...(f.path ? { path } : {}), ...(f.fileName ? { fileName } : {}) };
  }
  return features ? { ...doc, features } : doc;
}

/**
 * The files a document names to be read: its placements' (a placement with pads and no model needs none), and each
 * rod's strands file (`<rod file>`, read as its polylines: `./rods.ts` rodFileRef).
 */
export const filePlacements = (doc: ThreeDDocument): ExternalPartRef[] => [
  ...Object.values(doc.features).filter(
    (f): f is ExternalPartRef & { type: "externalPart" } =>
      f.type === "externalPart" && !f.suppressed && !(f.footprint && !f.fileId && !f.fileName && !f.path),
  ),
  ...Object.values(doc.features).flatMap((f) => (f.type === "rod" && f.file && !f.suppressed ? [rodFileRef(f)] : [])),
];

export interface PlacedFileReader {
  /** A part loaded before, by its cache key (`linkedModelCacheKey`); undefined when it must be loaded. */
  cached(key: string): LoadedPart | undefined;
  /** The file a placement names, read and decoded (a 3D document as its file declares it). Throws why it cannot be. */
  open(ref: ExternalPartRef): Promise<{ geometry: LoadedPart; warnings: string[] }>;
  /**
   * What a placed 3D document is, once every file it places is loaded (in `loaded`, by key): the document itself, or
   * what the 3D service built of it. Absent: the document.
   */
  finish?(ref: ExternalPartRef, doc: ThreeDDocument, loaded: ReadonlyMap<string, LoadedPart>): Promise<LoadedPart>;
  /**
   * Each part as soon as it is loaded, by its key, before the others are: the page draws a placed mesh while the
   * placed documents still build (`store/document.ts` loadParts).
   */
  landed?(key: string, part: LoadedPart): void;
  /**
   * The most `open` and `finish` calls at once (absent: no bound). Each `finish` of a placed 3D document is a build in
   * a page-kernel worker, whose WebAssembly memory never shrinks, and each `open` of a mesh file holds its decode: all
   * at once, bunker's care unit held four workers and every decode beside the main thread (5.1 to 5.6 GB in the page's
   * renderer process; docs/next/3d-viewer-memory-and-draws.md). A part still lands as soon as it is loaded.
   */
  inFlight?: { opens?: number; finishes?: number };
}

const nameOf = (ref: ExternalPartRef) => ref.path ?? ref.fileName ?? ref.fileId ?? ref.id;

/** A call made when fewer than `most` are running, else when one of them ends; in the order asked. */
export function bounded(most = Infinity): <T>(call: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async <T>(call: () => Promise<T>) => {
    if (running >= most) await new Promise<void>((go) => waiting.push(go));
    running++;
    try {
      return await call();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
}

/** A placement of a board (`.pcb.tsx`, `.kicad_pcb`): its parts' models are placed files of its own. */
export const isBoard = (ref: Pick<ExternalPartRef, "importer">) => /^(?:pcb\.|kicad_pcb$)/.test(ref.importer ?? "");

/**
 * Load the files `placements` name and every file they place, at any depth. `part` is each placement's part, or its
 * error; `loaded` holds every part loaded, nested ones too, by the key the rebuild finds it under.
 */
export async function loadPlacedFiles(
  placements: readonly ExternalPartRef[],
  reader: PlacedFileReader,
): Promise<{
  part: Map<string, { part: LoadedPart; warnings: string[] } | { error: Error }>;
  loaded: Map<string, LoadedPart>;
}> {
  // 1. The graph: each file opened once, by the key of the file (a placement's `inputs` are not the file's).
  // A slot is held only by an open or a finish itself, never while it waits for the files it places: no deadlock.
  const opening = bounded(reader.inFlight?.opens);
  const finishing = bounded(reader.inFlight?.finishes);
  const opened = new Map<string, Promise<{ geometry: LoadedPart; warnings: string[] }>>();
  const open = (ref: ExternalPartRef) => {
    const key = linkedFileKey(ref);
    let got = opened.get(key);
    if (!got) {
      got = opening(() => reader.open(ref)).then((o) =>
        o.geometry.kind === "document" ? { ...o, geometry: { kind: "document" as const, doc: rebasedPlacements(o.geometry.doc, ref) } } : o,
      );
      got.catch(() => undefined);
      opened.set(key, got);
    }
    return got;
  };
  const children = new Map<string, ExternalPartRef[]>();
  const discovered = new Set<string>();
  const discover = async (ref: ExternalPartRef): Promise<void> => {
    const key = linkedFileKey(ref);
    if (discovered.has(key) || reader.cached(linkedModelCacheKey(ref))) return;
    discovered.add(key);
    const o = await open(ref).catch(() => null);
    if (o?.geometry.kind !== "document") return;
    const inner = filePlacements(o.geometry.doc);
    children.set(key, inner);
    await Promise.all(inner.map(discover));
  };
  await Promise.all(placements.map(discover));

  // 2. The cycles: a placement whose file is already on the path that reaches it closes one.
  const cycles = new Map<string, string>();
  const state = new Map<string, "open" | "done">();
  const walk = (ref: ExternalPartRef, path: ExternalPartRef[]) => {
    const key = linkedFileKey(ref);
    const at = state.get(key);
    if (at === "done") return;
    if (at === "open") {
      const start = path.findIndex((r) => linkedFileKey(r) === key);
      const chain = [...path.slice(start), ref].map(nameOf).join(" → ");
      // The error belongs to the placement that closes the cycle: the file that holds it cannot be built.
      cycles.set(linkedFileKey(path.at(-1)!), `the placed files form a cycle: ${chain}`);
      return;
    }
    state.set(key, "open");
    for (const child of children.get(key) ?? []) walk(child, [...path, ref]);
    state.set(key, "done");
  };
  for (const ref of placements) walk(ref, []);

  // 3. Each placement after the files it places, once by its key.
  const loaded = new Map<string, LoadedPart>();
  const built = new Map<string, Promise<{ part: LoadedPart; warnings: string[] }>>();
  const build = (ref: ExternalPartRef): Promise<{ part: LoadedPart; warnings: string[] }> => {
    const key = linkedModelCacheKey(ref);
    let got = built.get(key);
    if (got) return got;
    got = (async () => {
      const hit = reader.cached(key);
      if (hit) return { part: hit, warnings: [] };
      const cycle = cycles.get(linkedFileKey(ref));
      if (cycle) throw new Error(cycle);
      const o = await open(ref);
      if (o.geometry.kind !== "document") {
        loaded.set(key, o.geometry);
        reader.landed?.(key, o.geometry);
        return { part: o.geometry, warnings: o.warnings };
      }
      // A placement that sets the file's parameters (`inputs`) places the file at those values.
      let doc = placementInputs(ref) ? withInputs(o.geometry.doc, placementInputs(ref)) : o.geometry.doc;
      const inner = filePlacements(doc);
      const results = await Promise.allSettled(inner.map(build));
      const failed = results.flatMap((r, i) => (r.status === "rejected" ? [`${inner[i]!.id}: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`] : []));
      // A board's part whose model its library lacks (KiCad's own names models it does not ship) is drawn without it,
      // as KiCad draws it, and said; a missing file of any other document fails the document.
      const board = isBoard(ref);
      if (failed.length && !board) throw new Error(failed.join("; "));
      if (failed.length) doc = { ...doc, features: Object.fromEntries(Object.entries(doc.features).map(([id, f]) => [id, results[inner.findIndex((p) => p.id === id)]?.status === "rejected" ? { ...f, suppressed: true } : f])) };
      const warnings = [
        ...o.warnings,
        ...failed.map((f) => `${f}: the part is drawn without this model`),
        ...results.flatMap((r, i) => (r.status === "fulfilled" ? r.value.warnings.map((w) => `${inner[i]!.id}: ${w}`) : [])),
      ];
      const part = reader.finish ? await finishing(() => reader.finish!(ref, doc, loaded)) : ({ kind: "document", doc } as const);
      loaded.set(key, part);
      reader.landed?.(key, part);
      return { part, warnings };
    })();
    built.set(key, got);
    return got;
  };
  const part = new Map<string, { part: LoadedPart; warnings: string[] } | { error: Error }>();
  await Promise.all(
    placements.map(async (ref) => {
      try {
        part.set(ref.id, await build(ref));
      } catch (e) {
        part.set(ref.id, { error: e instanceof Error ? e : new Error(String(e)) });
      }
    }),
  );
  return { part, loaded };
}
