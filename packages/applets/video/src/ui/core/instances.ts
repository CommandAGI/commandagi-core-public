// NESTED COMPOSITIONS AND ARTBOARDS, LIVE: what a video's `video.instance` nodes (`<composition src>`) and `renderable`
// clips (`<artboard src>`) draw in the editor. `videoInstanceResolver` loads every video a graph names (recursively,
// deduped, ref-cached) from its own code, with the media each names read beside it into live object URLs
// (`ctx.subAssets`), so a nested composition draws its own pixels. `videoArtboardResolver` runs every drawing a graph's
// artboards name, once for each set of values an artboard gives its parameters (`inputs`), so an artboard draws its
// page as its values make it. The editor installs both in its store.
//
// Rules:
//   - A ref is relative to the file that holds it. A loaded video's refs (its compositions and artboards) are
//     rewritten relative to the document, so one path names one file however deep it is nested.
//   - A composition that includes itself (directly, or through the videos it nests) is refused by name: it is not
//     loaded, its clip draws nothing, and `refused` says the chain ("A.vid.tsx → B.vid.tsx → A.vid.tsx").
//   - A ref that fails or does not run renders empty. The object URLs live for the editor's session (the cache
//     reuses them).
import { graphToProject, VIDEO_OP, type VideoEvalCtx } from "../../graph";
import type { ReadRelative } from "@commandagi/document/package";
import { runInWorker } from "@commandagi/document/code";
import { setLiterals } from "@commandagi/document/graph/mutate";
import { sourceLanguage } from "@commandagi/document/code/source-map";
import { writeBackVideo } from "../../code-source";
import { CODE_VIDEO } from "./projectFiles";
import { INSTANCE_REF_KEY, instanceRef, packageRefKey, type CodeParam, type InstanceLoadCache, type InstanceResolver, type OpGraph, type PackageRef, type ResolvedInstance } from "@commandagi/document/graph";
import { drawingRenderableResolver, overridesKey, type RenderableResolver } from "../../renderableClip";
import type { ClipOverride, MediaAsset, RenderableOptions } from "../../types";

/** Runs a file's code, with values for its parameters, to the graph it declares (the sandbox; a test passes the runner).
 *  A runner that also says the parameters the file declares returns them beside the graph. */
export type RunCode = (path: string, source: string, inputs?: Record<string, unknown>) => Promise<OpGraph | { graph: OpGraph; params?: Record<string, CodeParam> }>;
const sandbox: RunCode = async (path, source, inputs = {}) => {
  const out = await runInWorker({ path, source, inputs });
  return { graph: out.graph, params: out.params };
};
const ranOf = (out: Awaited<ReturnType<RunCode>>): { graph: OpGraph; params: Record<string, CodeParam> } =>
  "nodes" in out ? { graph: out, params: {} } : { graph: out.graph, params: out.params ?? {} };

/** `rel`, relative to the file at `from` (a path relative to the document), as a path relative to the document. */
export function relativeTo(from: string, rel: string): string {
  const out = from.split("/").slice(0, -1);
  for (const seg of rel.split("/")) {
    if (seg === "..") {
      if (out.length && out[out.length - 1] !== "..") out.pop();
      else out.push("..");
    } else if (seg && seg !== ".") out.push(seg);
  }
  return out.join("/");
}

/** A loaded video's refs, rewritten relative to the document (`at` is the video's path relative to the document). */
function rebased(graph: OpGraph, at: string): OpGraph {
  const nodes: OpGraph["nodes"] = {};
  for (const [id, n] of Object.entries(graph.nodes)) {
    const ref = instanceRef(n);
    const r = n.type === VIDEO_OP.clip ? (n.inputs.renderable as RenderableOptions | undefined) : undefined;
    if (ref?.path) nodes[id] = { ...n, inputs: { ...n.inputs, [INSTANCE_REF_KEY]: { ...ref, path: relativeTo(at, ref.path) } } };
    else if (r?.ref?.locator) nodes[id] = { ...n, inputs: { ...n.inputs, renderable: { ...r, ref: { ...r.ref, locator: relativeTo(at, r.ref.locator) } } } };
    else nodes[id] = n;
  }
  return { ...graph, nodes };
}

const bytesOf = (got: ArrayBuffer | Uint8Array) => (got instanceof Uint8Array ? got : new Uint8Array(got));

async function refBytes(ref: PackageRef, readSibling: ReadRelative | null): Promise<Uint8Array | undefined> {
  if (ref.path) {
    const got = readSibling ? await readSibling(ref.path).catch(() => null) : null;
    return got ? bytesOf(got) : undefined;
  }
  if (!ref.assetPath) return undefined;
  const res = await fetch(ref.assetPath);
  if (!res.ok) return undefined;
  return new Uint8Array(await res.arrayBuffer());
}

/** Load one referenced video: run its code and read the media it names (relative to that file) into object URLs. */
async function loadVideoInstance(ref: PackageRef, readSibling: ReadRelative | null, run: RunCode): Promise<ResolvedInstance<VideoEvalCtx> | undefined> {
  const bytes = await refBytes(ref, readSibling);
  if (!bytes) return undefined;
  let graph: OpGraph;
  try {
    const path = ref.path ?? ref.assetPath ?? `${ref.name ?? "Nested"}.vid.tsx`;
    graph = ranOf(await run(path, new TextDecoder().decode(bytes))).graph;
  } catch {
    return undefined;
  }
  if (ref.path) graph = rebased(graph, ref.path);
  const { assets } = graphToProject(graph);
  const subAssets: Record<string, MediaAsset> = { ...assets };
  const refPath = ref.path;
  if (refPath && readSibling && typeof URL !== "undefined" && URL.createObjectURL)
    for (const [id, a] of Object.entries(assets)) {
      if (!a.path) continue;
      const got = await readSibling(relativeTo(refPath, a.path)).catch(() => null);
      if (got) subAssets[id] = { ...a, url: URL.createObjectURL(new Blob([got as BlobPart])) };
    }
  return { graph, ctx: { subAssets } };
}

/** The nested compositions a graph names, and what refuses them. */
export interface VideoInstances extends InstanceResolver<VideoEvalCtx> {
  /** Each composition that includes itself, refused: its chain of files ("A.vid.tsx → B.vid.tsx → A.vid.tsx"). */
  refused: string[];
  /** Every video loaded (the graph and those it nests, at any depth), for their artboards. */
  graphs: OpGraph[];
}

/**
 * The resolver of every nested composition `graph` names, read through `readSibling` (relative to the document).
 * `self` is the document's own path (relative to its folder): a composition that leads back to it is refused.
 * `chain` starts the walk below other files (the import check: the document, then the video it would nest).
 */
export async function videoInstanceResolver(
  graph: OpGraph,
  readSibling: ReadRelative | null,
  opts: { cache?: InstanceLoadCache<VideoEvalCtx>; self?: string; chain?: string[]; run?: RunCode; maxDepth?: number } = {},
): Promise<VideoInstances> {
  const run = opts.run ?? sandbox;
  const maxDepth = opts.maxDepth ?? 8;
  const resolved = new Map<string, ResolvedInstance<VideoEvalCtx> | undefined>();
  const refused: string[] = [];
  const graphs: OpGraph[] = [graph];
  const walk = async (g: OpGraph, chain: string[]): Promise<void> => {
    if (chain.length > maxDepth) return;
    for (const n of Object.values(g.nodes)) {
      const ref = instanceRef(n);
      if (!ref) continue;
      const key = packageRefKey(ref);
      if (ref.path && chain.includes(ref.path)) {
        // Refused, and left unresolved: the clip draws nothing rather than the video drawing itself without end.
        const why = [...chain.slice(chain.indexOf(ref.path)), ref.path].join(" → ");
        if (!refused.includes(why)) refused.push(why);
        resolved.set(key, undefined);
        continue;
      }
      if (resolved.has(key)) continue;
      let hit = opts.cache?.get(key);
      if (!hit) {
        hit = await loadVideoInstance(ref, readSibling, run).catch(() => undefined);
        if (hit && opts.cache) opts.cache.set(key, hit);
      }
      resolved.set(key, hit);
      if (hit) {
        graphs.push(hit.graph);
        await walk(hit.graph, [...chain, ...(ref.path ? [ref.path] : [])]);
      }
    }
  };
  await walk(graph, opts.chain ?? (opts.self ? [opts.self] : []));
  return { get: (ref) => resolved.get(packageRefKey(ref)), refused, graphs };
}

/**
 * The chains by which nesting `sub` (the video at `at`, relative to the document) in the document `self` would make the
 * document include itself: `sub` is `self`, or a video below `sub` nests `self` again. Empty: it may be nested (a
 * cycle below `sub` that leaves `self` out is that video's own, refused where it is drawn).
 */
export async function compositionCycles(sub: OpGraph, at: string, self: string, readSibling: ReadRelative | null, opts: { run?: RunCode } = {}): Promise<string[]> {
  if (at === self) return [`${self} → ${self}`];
  const { refused } = await videoInstanceResolver(rebased(sub, at), readSibling, { chain: [self, at], ...(opts.run ? { run: opts.run } : {}) });
  return refused.filter((chain) => chain.startsWith(`${self} → `));
}

/**
 * Every other video of the project that shows artboard `from` of the video `self`, written to name `to` (`<composition
 * artboard>`), each in its own language. `files` are the project's, by a path relative to the document, as `read` and
 * `write` take them. → the videos written, and those that may name it and could not be written (a video that does not
 * run, a composition its code computes).
 */
export async function followArtboardRename(opts: {
  self: string;
  from: string;
  to: string;
  files: readonly { path: string; name: string }[];
  read: ReadRelative;
  write: (path: string, text: string) => Promise<void>;
  run?: RunCode;
}): Promise<{ written: string[]; refused: string[] }> {
  const { self, from, to, read, write } = opts;
  const run = opts.run ?? sandbox;
  const out = { written: [] as string[], refused: [] as string[] };
  for (const f of opts.files) {
    if (!CODE_VIDEO.test(f.name) || f.path === self) continue;
    const got = await read(f.path).catch(() => null);
    const text = got ? new TextDecoder().decode(bytesOf(got)) : "";
    if (!text.includes(self.split("/").pop()!) || !text.includes(from)) continue; // no video needs running for this one
    try {
      const graph = ranOf(await run(f.path, text)).graph;
      let next = graph;
      for (const n of Object.values(graph.nodes)) {
        const ref = instanceRef(n);
        if (ref?.path && ref.artboard === from && relativeTo(f.path, ref.path) === self) next = setLiterals(next, n.id, { [INSTANCE_REF_KEY]: { ...ref, artboard: to } });
      }
      if (next === graph) continue;
      const r = writeBackVideo(text, graph, next, f.name, { language: sourceLanguage(f.name) ?? undefined, self: f.name });
      if (r.kind !== "ok") throw new Error("not written");
      await write(f.path, r.text);
      out.written.push(f.path);
    } catch {
      out.refused.push(f.path);
    }
  }
  return out;
}

/** Drawings already run, by path and the values they were run with: the code each was run from, the graph it declared
 *  (null: it did not run) and the parameters it declares. */
export type ArtboardCache = Map<string, { text: string; drawing: OpGraph | null; params: Record<string, CodeParam> }>;

/** The artboards' resolver, and the parameters each drawing declares (what an artboard may give values to). */
export type ArtboardResolver = RenderableResolver & { params: (locator: string) => Record<string, CodeParam> };

/** The parameters of the drawing an artboard shows, when the resolver installed knows them (an empty record when not). */
export const artboardParams = (resolver: RenderableResolver, locator: string): Record<string, CodeParam> =>
  (resolver as Partial<ArtboardResolver>).params?.(locator) ?? {};

/**
 * The resolver of every artboard in `graphs` (a document and the videos it nests, their refs relative to the
 * document). Each drawing is read each time, and run again only when its code changed, so an edit of the drawing
 * shows on the next build. A drawing is run once for each set of values its artboards give its parameters
 * (`ref.overrides`), so two artboards of one drawing can show two pictures. An artboard whose drawing is missing or does
 * not run draws `renderable-unresolved`.
 */
export async function videoArtboardResolver(graphs: OpGraph[], readSibling: ReadRelative | null, opts: { run?: RunCode; cache?: ArtboardCache } = {}): Promise<ArtboardResolver> {
  const run = opts.run ?? sandbox;
  const cache: ArtboardCache = opts.cache ?? new Map();
  const texts = new Map<string, string | null>();
  const drawings = new Map<string, OpGraph | null>();
  const params = new Map<string, Record<string, CodeParam>>();
  const keyOf = (locator: string, overrides?: Record<string, unknown>) => `${locator}?${overridesKey(overrides)}`;
  const wanted: { locator: string; overrides: Record<string, unknown> | undefined }[] = [];
  for (const g of graphs)
    for (const n of Object.values(g.nodes)) {
      const ref = n.type === VIDEO_OP.clip ? (n.inputs.renderable as RenderableOptions | undefined)?.ref : undefined;
      if (!ref?.locator) continue;
      wanted.push({ locator: ref.locator, overrides: ref.overrides });
      // Each of the video's own artboards that gives the drawing other inputs (`<override inputs>`) is a run of its own.
      for (const o of Object.values((n.inputs.overrides as Record<string, ClipOverride> | undefined) ?? {}))
        if (o.inputs) wanted.push({ locator: ref.locator, overrides: { ...(ref.overrides ?? {}), ...o.inputs } });
    }
  // The drawing's own values are run too: what its parameters are, for an artboard that gives none.
  for (const { locator } of [...wanted]) wanted.push({ locator, overrides: undefined });
  for (const { locator, overrides } of wanted) {
    const key = keyOf(locator, overrides);
    if (drawings.has(key)) continue;
    if (!texts.has(locator)) {
      const got = readSibling ? await readSibling(locator).catch(() => null) : null;
      texts.set(locator, got ? new TextDecoder().decode(bytesOf(got)) : null);
    }
    const text = texts.get(locator)!;
    const was = cache.get(key);
    let drawing: OpGraph | null = null;
    let declared: Record<string, CodeParam> = {};
    if (text !== null && was?.text === text) ({ drawing, params: declared } = was);
    else if (text !== null) {
      const ran = await run(locator, text, overrides ?? {}).then(ranOf, () => null);
      drawing = ran?.graph ?? null;
      declared = ran?.params ?? {};
      cache.set(key, { text, drawing, params: declared });
    }
    drawings.set(key, drawing);
    if (!overrides || !params.has(locator)) params.set(locator, declared);
  }
  const resolve = drawingRenderableResolver((locator, overrides) => drawings.get(keyOf(locator, overrides)) ?? null);
  return Object.assign(resolve, { params: (locator: string) => params.get(locator) ?? {} });
}
