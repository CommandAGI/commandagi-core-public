/**
 * A LINK TO ANOTHER DRAWING: `<link src="parts/Badge.draw.tsx" x={40} y={60} />`.
 *
 * The element shows the first artboard of the drawing it names, as that file draws it now: an edit of the file shows
 * here the next time this drawing is read. Nothing of the other drawing is copied into this one. In the graph it is a
 * `draw.instance` node whose reference (`INSTANCE_REF_KEY`) names the file.
 *
 * `Link` is the one declaration of the element's fields: the SDKs check a `<link>` against the schema generated from it
 * (scripts/workbench/schemas.mjs → the SDKs' `TWOD_SCHEMA`), and Insert drawing writes exactly these fields.
 *
 * PURE: no DOM, no file access. Who reads the file gives it (`LinkLoader`): the editor reads a path through its
 * folder and an address that is a URL; the api Worker reads a path beside the drawing (docs/next.md: other addresses).
 */
import { INSTANCE_REF_KEY, type InstanceResolver, type PackageRef, type ResolvedInstance } from "@commandagi/document/graph";
import { literals, type GraphNode, type OpGraph } from "@commandagi/document/graph/types";
import type { DrawEvalCtx } from "./context.js";

/** A link to another drawing: its first artboard, as that file draws it now. */
export interface Link {
  type: "link";
  /** The drawing it shows: a `.draw.tsx` named by its path from this file's folder, or by an address. */
  src: string;
  /**
   * Where the left edge of the linked artboard is on this one.
   * @unit px
   * @default 0
   */
  x?: number;
  /**
   * Where the top edge of the linked artboard is on this one.
   * @unit px
   * @default 0
   */
  y?: number;
  /**
   * Values for the parameters the linked drawing declares (`export const params`), by name. A parameter that is not
   * named keeps the default the linked drawing gives it.
   */
  inputs?: Record<string, number | string | boolean>;
}

/** The node type of a link. */
export const LINK_NODE = "draw.instance";

const ADDRESS = /^[a-z][a-z0-9+.-]*:\/\/|^\//i;

/** Whether `src` is an address (`cloud://…`, `https://…`, a path from the site's root), not a path from a folder. */
export const isAddress = (src: string): boolean => ADDRESS.test(src);

/** A drawing named by `src`, as a reference: an address, or a path from the referring drawing's folder. */
export function linkRef(src: string): PackageRef {
  return isAddress(src) ? { assetPath: src } : { path: src };
}

/** The `src` a reference is written as. */
export const linkSrc = (ref: PackageRef | undefined): string => ref?.path ?? ref?.assetPath ?? "";

/** A drawing's name for a person: its file name without `.draw.tsx`. */
export const drawingName = (src: string): string => (src.split(/[\\/]/).pop() ?? src).replace(/\.draw\.[a-z]+$/i, "");

/** `rel`, a path from the folder of the file at `from`, as a path from the folder that `from` is relative to. */
export function fromFolderOf(from: string | undefined, rel: string): string {
  if (!from || isAddress(rel)) return rel;
  const cut = from.lastIndexOf("/");
  if (cut < 0) return rel;
  // `..` steps out of the folder: the path stays the shortest one, so one file has one name.
  const parts = from.slice(0, cut).split("/");
  for (const p of rel.split("/")) {
    if (p === "..") {
      if (parts.length && parts[parts.length - 1] !== "..") parts.pop();
      else parts.push("..");
    } else if (p !== "." && p !== "") parts.push(p);
  }
  return parts.join("/");
}

export function isLink(node: GraphNode | undefined): boolean {
  return node?.type === LINK_NODE;
}

/** A link's reference and the values it gives the linked drawing's parameters. */
export function linkOf(node: GraphNode): { ref: PackageRef | undefined; inputs: Record<string, unknown> } {
  const p = literals(node);
  const ref = p[INSTANCE_REF_KEY];
  const inputs = p.inputs;
  return {
    ref: ref && typeof ref === "object" ? (ref as PackageRef) : undefined,
    inputs: inputs && typeof inputs === "object" && !Array.isArray(inputs) ? (inputs as Record<string, unknown>) : {},
  };
}

/** A link node for the drawing `src` names. */
export function linkNode(id: string, src: string, at: { x?: number; y?: number } = {}): GraphNode {
  return {
    id,
    type: LINK_NODE,
    label: drawingName(src),
    inputs: { [INSTANCE_REF_KEY]: linkRef(src), ...(at.x ? { x: at.x } : {}), ...(at.y ? { y: at.y } : {}) },
  };
}

/** A parameter a linked drawing declares (`export const params = { size: { default: 40, min: 8 } }`). */
export interface LinkParam {
  default?: unknown;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
}

/** A linked drawing, read: its graph for the values it was given, the pixels of its images, the parameters it declares. */
export interface LinkedDrawing {
  graph: OpGraph;
  ctx: DrawEvalCtx;
  params: Record<string, LinkParam>;
}

/**
 * Reads the drawing a reference names, run with `inputs`. `ref.path` is from the folder of the drawing shown (a link
 * inside a linked drawing is resolved before it gets here). Absent: the file cannot be read or does not run.
 */
export type LinkLoader = (ref: PackageRef, inputs: Record<string, unknown>, links: InstanceResolver<DrawEvalCtx>) => Promise<LinkedDrawing | undefined>;

/** One file run with one set of values is one entry: a second link with other values is another run of the file. */
function linkKey(ref: PackageRef, inputs: Record<string, unknown>): string {
  const names = Object.keys(inputs).sort();
  return `${ref.assetPath ? `asset:${ref.assetPath}` : `file:${ref.path ?? ""}`}${names.length ? `?${JSON.stringify(names.map((k) => [k, inputs[k]]))}` : ""}`;
}

/**
 * The drawings a document's links have loaded, kept between rebuilds. A file is read again after the cache is cleared
 * (all of it: a loaded drawing holds the lookup of the drawings it links).
 */
export type LinkCache = Map<string, LinkedDrawing>;

export interface Links {
  /** The lookup the evaluator uses for the links of the drawing shown. */
  resolver: InstanceResolver<DrawEvalCtx>;
  /** What each link node of the drawing shown loaded, by node id; a link whose file did not load is absent. */
  loaded: Record<string, LinkedDrawing>;
  /** The links whose file did not load, by node id, with the `src` each names. */
  missing: Record<string, string>;
  /** Every file that did not load, a linked drawing's own links too, by its path from the drawing shown (or its address). */
  unread: string[];
}

/** How deep a link may be inside linked drawings: a drawing that links itself stops here instead of never. */
const MAX_DEPTH = 8;

/**
 * Load every drawing the links of `graph` name, and the drawings those link, into a lookup the evaluator reads
 * synchronously. A link inside a linked drawing names its file from that drawing's folder, so each drawing gets a
 * lookup of its own folder.
 */
export async function prepareLinks(graph: OpGraph, load: LinkLoader, opts: { cache?: LinkCache } = {}): Promise<Links> {
  const cache = opts.cache ?? new Map<string, LinkedDrawing>();
  const done = new Map<string, LinkedDrawing | undefined>();
  const resolverAt = (folderOf: string | undefined): InstanceResolver<DrawEvalCtx> => ({
    get: (ref, values) => done.get(linkKey(placed(ref, folderOf), values ?? {})) as ResolvedInstance<DrawEvalCtx> | undefined,
  });
  const placed = (ref: PackageRef, folderOf: string | undefined): PackageRef => (ref.path ? { ...ref, path: fromFolderOf(folderOf, ref.path) } : ref);
  const loaded: Record<string, LinkedDrawing> = {};
  const missing: Record<string, string> = {};
  const unread = new Set<string>();
  const walk = async (g: OpGraph, folderOf: string | undefined, depth: number): Promise<void> => {
    for (const node of Object.values(g.nodes)) {
      if (!isLink(node)) continue;
      const { ref, inputs } = linkOf(node);
      if (!ref) continue;
      const at = placed(ref, folderOf);
      const key = linkKey(at, inputs);
      if (!done.has(key)) {
        // Set before the load, so a drawing that links itself finds its own entry and stops.
        done.set(key, undefined);
        let hit = cache.get(key);
        if (!hit && depth < MAX_DEPTH) {
          hit = (await load(at, inputs, resolverAt(at.path)).catch(() => undefined)) ?? undefined;
          if (hit) cache.set(key, hit);
        }
        done.set(key, hit);
        if (hit) await walk(hit.graph, at.path, depth + 1);
        else unread.add(linkSrc(at));
      }
      if (depth === 0) {
        const hit = done.get(key);
        if (hit) loaded[node.id] = hit;
        else missing[node.id] = linkSrc(ref);
      }
    }
  };
  await walk(graph, undefined, 0);
  return { resolver: resolverAt(undefined), loaded, missing, unread: [...unread] };
}

/** A drawing already read, for a reader that holds the files (the api Worker, the rasterizer, a test). */
export interface LinkedFile {
  /** Its path from the folder of the drawing shown. */
  path: string;
  /** The values it was run with (absent: its defaults). */
  inputs?: Record<string, unknown>;
  graph: OpGraph;
  params?: Record<string, LinkParam>;
}

/**
 * A loader over drawings already read. `context` makes the evaluation context of one of them (its page, the pixels of
 * its images) with the lookup of its own links.
 */
export function loaderOf(files: readonly LinkedFile[], context: (file: LinkedFile, links: InstanceResolver<DrawEvalCtx>) => DrawEvalCtx): LinkLoader {
  const byKey = new Map(files.map((f) => [linkKey({ path: f.path }, f.inputs ?? {}), f]));
  return async (ref, inputs, links) => {
    const file = byKey.get(linkKey(ref, inputs));
    return file ? { graph: file.graph, ctx: context(file, links), params: file.params ?? {} } : undefined;
  };
}

/** Every link of `graph`, with its `src` as written. */
export function linksOf(graph: OpGraph): { node: string; src: string; ref: PackageRef; inputs: Record<string, unknown> }[] {
  const out: { node: string; src: string; ref: PackageRef; inputs: Record<string, unknown> }[] = [];
  for (const node of Object.values(graph.nodes)) {
    if (!isLink(node)) continue;
    const { ref, inputs } = linkOf(node);
    if (ref) out.push({ node: node.id, src: linkSrc(ref), ref, inputs });
  }
  return out;
}
