// The general cross-file REFERENCE / PROJECT-RESOLUTION system. Pure + server-safe (no DOM/React) so
// the agent loop and the web editors share one source of truth. See docs/platform/EDITORS.md (References).
//
// The idea: opening ONE file often means opening a whole *project*. A KiCad `.kicad_pcb` needs its
// `.kicad_sch` + `.kicad_pro`; a 3D assembly references part files; a schematic embeds a 2D drawing;
// a schematic might be authored in a generative format (tscircuit) and imported. This module is the
// general machinery for all of it: a document declares typed **references** (implicit by convention or
// explicit by parsing), a **resolver** per file kind produces them, and a resolution **engine** walks
// them transitively (across folders / projects / shared files) into a **ProjectBundle**. Foreign
// formats are brought in through the **importer** registry. The actual file I/O + foreign conversion
// are injected (they need Drive access / DOM / engines), so this stays pure.

import type { NodeType } from "@commandagi/node-kinds";
import type { CreativeEditorId } from "./editors.js";
import type { DocumentRef, DocumentSource } from "./documentSource.js";

// ── Locators: how to find a referenced file ───────────────────────────────────
/** How wide to search for a referenced file. `accessible` includes shared files the user can read. */
export type RefScope = "folder" | "project" | "owner" | "accessible";

export type RefLocator =
  /** A path relative to the referring document's folder (`../parts/Bracket.3d.tsx`). */
  | { by: "relative"; path: string }
  /** By exact filename, searched within `scope` (default: folder). */
  | { by: "name"; name: string; scope?: RefScope }
  /** By exact folder path + name. */
  | { by: "path"; path: string; name: string }
  /** A glob over filenames within `scope` (e.g. "*.kicad_mod") — typically `many`. */
  | { by: "glob"; glob: string; scope?: RefScope }
  /** A same-stem sibling with the given extension (the EDA/`.kicad_*` convention). */
  | { by: "stem"; ext: string };

/** A typed reference from a document to another file it needs. */
export interface FileRef {
  /** Semantic role — what this file IS to the referrer: "project" | "schematic" | "pcb" | "part" |
   *  "symbol" | "footprint" | "drawing" | "source" | "texture" | … (open vocabulary). */
  role: string;
  locator: RefLocator;
  /** Expected kind (for validation / importer selection). */
  kind?: NodeType;
  /** Missing-is-OK (drives content-gated views, e.g. EDA's Schematic tab only when the .sch exists). */
  optional?: boolean;
  /** Resolves to MANY files (libraries: every `*.kicad_mod` in scope). */
  many?: boolean;
  /** An importer id to convert a foreign-format target into the referrer's native model. */
  importer?: string;
}

// ── Files ──────────────────────────────────────────────────────────────────────
/** Lightweight descriptor of a Drive file (what listing/resolution returns). */
export interface RefFileMeta {
  type: NodeType;
  id: string;
  name: string;
  path: string;
  ownerType: string;
  ownerId: string;
  contentType?: string;
  /** Set when the file is reachable via a share rather than direct ownership. */
  shared?: boolean;
}

/** A file resolved into a bundle, with the role it plays + lazy content access. */
export interface ResolvedFile {
  meta: RefFileMeta;
  role: string;
  /** The reference that pulled it in (absent for the primary). */
  via?: FileRef;
}

export interface ProjectBundle {
  primary: ResolvedFile;
  /** Every resolved file (including the primary), de-duplicated by id. */
  files: ResolvedFile[];
  /** Files grouped by role for easy lookup ("pcb" → […], "part" → […]). */
  byRole: Record<string, ResolvedFile[]>;
  /** Optional references that weren't found (so the UI can content-gate / offer to create them). */
  unresolved: FileRef[];
}

// ── Resolver registry (per file kind) ────────────────────────────────────────────
/** Declares the references a document of this kind has. Pure: parse `text` (+ meta) → FileRef[]. */
export interface ProjectResolver {
  /** Which kinds this resolver handles. */
  kinds: NodeType[];
  /** Given the primary file's meta + text, return its references (implicit + explicit). */
  references(file: RefFileMeta, text: string | null): FileRef[] | Promise<FileRef[]>;
}

const RESOLVERS = new Map<NodeType, ProjectResolver>();
export function registerResolver(resolver: ProjectResolver): void {
  for (const k of resolver.kinds) RESOLVERS.set(k, resolver);
}
export function resolverFor(kind: NodeType): ProjectResolver | undefined {
  return RESOLVERS.get(kind);
}

// ── Importer registry (foreign format → a native editor model) ────────────────────
/** Metadata for a foreign-format importer. The actual conversion runs on the web side (it may need
 *  the DOM, a wasm kernel, or a compiler — e.g. tscircuit), registered via {@link registerImporter}. */
export interface ImporterDef<In = unknown, Out = unknown> {
  id: string;
  label: string;
  /** Source kinds this importer accepts ("*" = any). */
  from: (NodeType | "*")[];
  /** The native editor whose model it produces. */
  to: CreativeEditorId;
  /** Convert source bytes/text → the target editor's native model fragment. */
  convert(input: In, ctx: ImportCtx): Promise<Out>;
}
export interface ImportCtx {
  fileName: string;
  /** Read another file by id (for importers that themselves reference files). */
  readFile(id: string): Promise<ArrayBuffer | null>;
}

const IMPORTERS = new Map<string, ImporterDef>();
export function registerImporter(imp: ImporterDef): void {
  IMPORTERS.set(imp.id, imp);
}
export function importer(id: string): ImporterDef | undefined {
  return IMPORTERS.get(id);
}
/** Importers that can turn `kind` into `target`'s native model (for "Import…" menus). */
export function importersFor(kind: NodeType, target: CreativeEditorId): ImporterDef[] {
  return [...IMPORTERS.values()].filter(
    (i) => i.to === target && (i.from.includes("*") || i.from.includes(kind)),
  );
}

// ── Resolution engine (pure; I/O injected) ────────────────────────────────────────
/** The injected file-access surface the engine resolves against (implemented in the web EditorHost
 *  over the Drive API, and on the agent side over the Drive data layer). */
export interface ResolveCtx {
  /** List files in a scope relative to the primary file (its folder/project/owner/accessible set). */
  list(scope: RefScope, pathPrefix?: string): Promise<RefFileMeta[]>;
  /** Read a resolved file's text (for transitive resolution of referenced documents). */
  readText(meta: RefFileMeta): Promise<string | null>;
}

/** Resolve `rel` against the folder `dir` → the target's folder + name, or null when it escapes the root. */
export function joinRelative(dir: string, rel: string): { dir: string; name: string } | null {
  const segs = rel.startsWith("/") ? [] : dir.split("/").filter(Boolean);
  for (const seg of rel.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (!segs.length) return null;
      segs.pop();
    } else segs.push(seg);
  }
  const name = segs.pop();
  if (!name) return null;
  return { dir: segs.join("/"), name };
}

/**
 * The path of `target` (a full path from the root, `a/b/c.3d.tsx`) relative to the folder `fromDir` — what
 * a document writes when it references another file (`../parts/c.3d.tsx`).
 */
export function relativeFrom(fromDir: string, target: string): string {
  const from = fromDir.split("/").filter(Boolean);
  const to = target.split("/").filter(Boolean);
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  return [...from.slice(i).map(() => ".."), ...to.slice(i)].join("/");
}

const stem = (name: string): string => {
  const base = name.includes("/") ? name.slice(name.lastIndexOf("/") + 1) : name;
  return base.replace(/\.[^.]+$/, "");
};
const globToRe = (g: string): RegExp =>
  new RegExp(
    "^" +
      g
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")
        .replace(/\?/g, ".") +
      "$",
    "i",
  );

/** Resolve a single reference to 0+ files. */
async function resolveRef(
  ref: FileRef,
  from: RefFileMeta,
  ctx: ResolveCtx,
): Promise<RefFileMeta[]> {
  const loc = ref.locator;
  if (loc.by === "relative") {
    const target = joinRelative(from.path, loc.path);
    if (!target) return [];
    const list = await ctx.list("folder", target.dir);
    return list.filter(
      (f) => f.path === target.dir && f.name.toLowerCase() === target.name.toLowerCase(),
    );
  }
  if (loc.by === "path") {
    // An explicit folder path is a folder-scoped lookup. Calling the owner-wide scope with a path made
    // the injected I/O contract ambiguous (is the path a filter or merely the referrer's directory?)
    // and prevented owner/project scopes from doing the recursive search their names promise.
    const list = await ctx.list("folder", loc.path);
    return list.filter(
      (f) => f.path === loc.path && f.name.toLowerCase() === loc.name.toLowerCase(),
    );
  }
  const scope: RefScope = (loc as { scope?: RefScope }).scope ?? "folder";
  const list = await ctx.list(scope, scope === "folder" ? from.path : undefined);
  if (loc.by === "name") return list.filter((f) => f.name.toLowerCase() === loc.name.toLowerCase());
  if (loc.by === "stem") {
    const want = `${stem(from.name)}.${loc.ext}`.toLowerCase();
    return list.filter((f) => f.name.toLowerCase() === want);
  }
  // glob
  const re = globToRe(loc.glob);
  return list.filter((f) => re.test(f.name));
}

/**
 * Walk a primary file's references transitively into a {@link ProjectBundle}. Visits each resolved
 * document's own resolver (so a `.kicad_pro` that lists members pulls them in, and a 3D assembly that
 * references parts pulls those), de-duplicating by id and guarding cycles. Missing optional refs are
 * collected in `unresolved`.
 */
export async function resolveProject(
  primaryMeta: RefFileMeta,
  ctx: ResolveCtx,
): Promise<ProjectBundle> {
  const primary: ResolvedFile = { meta: primaryMeta, role: "primary" };
  const files: ResolvedFile[] = [primary];
  const seen = new Set<string>([primaryMeta.id]);
  const unresolved: FileRef[] = [];

  const queue: ResolvedFile[] = [primary];
  let guard = 0;
  while (queue.length && guard++ < 200) {
    const cur = queue.shift()!;
    const resolver = resolverFor(cur.meta.type);
    if (!resolver) continue;
    const text = await ctx.readText(cur.meta).catch(() => null);
    let refs: FileRef[] = [];
    try {
      refs = await resolver.references(cur.meta, text);
    } catch {
      refs = [];
    }
    for (const ref of refs) {
      const hits = await resolveRef(ref, cur.meta, ctx).catch(() => []);
      if (hits.length === 0) {
        if (ref.optional !== false) unresolved.push(ref);
        continue;
      }
      for (const m of ref.many ? hits : hits.slice(0, 1)) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        const rf: ResolvedFile = { meta: m, role: ref.role, via: ref };
        files.push(rf);
        queue.push(rf);
      }
    }
  }

  const byRole: Record<string, ResolvedFile[]> = {};
  for (const f of files) (byRole[f.role] ??= []).push(f);
  return { primary, files, byRole, unresolved };
}

// ── Resolution over a DOCUMENT SOURCE (no addresses) ─────────────────────────────
//
// Everything above locates a reference by ADDRESS: `by: "relative" | "name" | "path" | "glob" | "stem"`
// within a `RefScope` of `folder | project | owner | accessible`. Every one of those is a PLACE in one
// specific store, so a document that references another document held in memory — a script generating a
// board and its schematic together, an eval Lambda reading a fixture pair off disk — has no locator at
// all, and the whole reference system is unreachable for it.
//
// None of that is required by what a resolver DOES. A resolver parses text and says "I need the thing
// playing the schematic role, and I call it `board.kicad_sch`". Turning that into wherever the bytes
// actually are is the SOURCE's job — the same split `stage/representation-resolver.ts` already uses to
// make one stage plan resolve identically in the browser and headlessly.
//
// So the resolver registry is reused unchanged; only the walk is different.

/** A document resolved into a {@link SourceBundle}, with the role it plays and the source behind it. */
export interface ResolvedSource {
  source: DocumentSource;
  role: string;
  kind: NodeType;
  /** The reference that pulled it in (absent for the primary). */
  via?: FileRef;
}

/** The {@link ProjectBundle} shape, over sources rather than Drive files. */
export interface SourceBundle {
  primary: ResolvedSource;
  /** Every resolved document (including the primary), de-duplicated by source id. */
  documents: ResolvedSource[];
  byRole: Record<string, ResolvedSource[]>;
  /** References that did not resolve — so a UI can content-gate, or offer to create them. */
  unresolved: FileRef[];
}

/**
 * Project a {@link FileRef} onto the address-free {@link DocumentRef} a source understands.
 *
 * Returns `null` for the locators that are irreducibly about a STORE — a Drive file id, a glob over a
 * scope. That is deliberate and it is not a gap: a reference that names a database row genuinely cannot
 * be followed in a `Map`, and answering `null` says so, where inventing a name would produce a
 * confident miss. The two that DO reduce (`name`, and `stem` once the referrer's own name supplies the
 * stem) are the ones every convention-based resolver actually emits.
 */
export function documentRefFrom(ref: FileRef, referrerName?: string): DocumentRef | null {
  switch (ref.locator.by) {
    case "name":
      return { role: ref.role, name: ref.locator.name };
    case "path":
      return { role: ref.role, name: ref.locator.name };
    case "stem": {
      if (!referrerName) return null;
      const dot = referrerName.lastIndexOf(".");
      const stem = dot > 0 ? referrerName.slice(0, dot) : referrerName;
      return { role: ref.role, name: stem + "." + ref.locator.ext };
    }
    case "relative":
      return { role: ref.role, name: ref.locator.path };
    case "glob":
      return null;
  }
}

/**
 * Walk a document's references transitively over a {@link DocumentSource}, into a {@link SourceBundle}.
 *
 * The mirror of the Drive-scoped engine, and it shares the resolver registry — a resolver is written
 * once and works in both. `readText` is injected because only the caller knows whether these bytes are
 * text and in what encoding; returning `null` from it means "not text", which is ordinary for a zip
 * container and simply yields no references.
 *
 * A reference that does not resolve lands in `unresolved` rather than throwing: an optional reference
 * that is absent is normal (EDA's schematic tab exists only when the `.sch` does). A source that
 * resolves but cannot be READ is a different thing and the error propagates, because that is a failure
 * the caller must surface rather than render as an empty document.
 */
export async function resolveSourceBundle(
  primary: DocumentSource,
  primaryKind: NodeType,
  readText: (source: DocumentSource) => Promise<string | null>,
  opts?: { maxDepth?: number },
): Promise<SourceBundle> {
  const maxDepth = opts?.maxDepth ?? 8;
  const documents: ResolvedSource[] = [{ source: primary, role: "primary", kind: primaryKind }];
  const seen = new Set<string>([primary.id]);
  const unresolved: FileRef[] = [];

  let frontier: ResolvedSource[] = documents.slice();
  for (let depth = 0; depth < maxDepth && frontier.length; depth++) {
    const next: ResolvedSource[] = [];
    for (const current of frontier) {
      const resolver = resolverFor(current.kind);
      // No resolver, or no neighbourhood to search, are both ordinary — this document simply has no
      // reachable references, which is not the same as having none declared.
      if (!resolver || !current.source.resolve) continue;
      const refs = await resolver.references(
        // The resolver's `RefFileMeta` parameter is an address shape it mostly ignores; a source-backed
        // document supplies what it honestly has and empty strings for what it does not. A resolver
        // that genuinely needs an owner is Drive-only and is filtered out by having no `resolve` above.
        {
          type: current.kind,
          id: current.source.id,
          name: current.source.name ?? "",
          path: "",
          ownerType: "",
          ownerId: "",
        },
        await readText(current.source),
      );
      for (const ref of refs) {
        const dref = documentRefFrom(ref, current.source.name);
        if (!dref) {
          unresolved.push(ref);
          continue;
        }
        const found = await current.source.resolve(dref);
        if (!found) {
          unresolved.push(ref);
          continue;
        }
        if (seen.has(found.id)) continue;
        seen.add(found.id);
        const entry: ResolvedSource = {
          source: found,
          role: ref.role,
          kind: ref.kind ?? current.kind,
          via: ref,
        };
        documents.push(entry);
        next.push(entry);
      }
    }
    frontier = next;
  }

  const byRole: Record<string, ResolvedSource[]> = {};
  for (const d of documents) (byRole[d.role] ??= []).push(d);
  return { primary: documents[0]!, documents, byRole, unresolved };
}
