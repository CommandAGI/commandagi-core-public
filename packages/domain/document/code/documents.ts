// THE ONTOLOGY'S FILES AS CODE — the adapter of a world (`world.tsx`), a device definition (`definition.tsx`), a
// dashboard (`<name>.dashboard.tsx`), a geo project's manifest (`<name>.geo.tsx`), a node graph
// (`<name>.opgraph.tsx`), a task (`<name>.task.tsx`), a project (`<name>.project.tsx`), a script
// (`<name>.script.tsx`, docs/scripts.md), a machining setup (`<name>.cam.tsx`) and a slicing setup
// (`<name>.slice.tsx`), a study (`<name>.study.tsx`), and a PDF assembled in code (`<name>.pdf.tsx`) onto the shared layer (docs/formats.md § code as the source of truth: the shared layer).
//
// What is its own: the vocabulary (the SDK's `ontology.ts`), how a document is a tree of elements (`ontologyTree`),
// and the first file an empty one becomes. The rest is the layer's: a run's one shape (a world, a definition, a
// dashboard and a geo project are `document: { format, document, sources }`; a node graph is the graph), the tree
// write-back (`writeBackTree`: by key — a unit by its uid, a pane by its id —, else by meaning among siblings), the
// refusal, and the session loop (`codeSession`, which the shell and the geo studio run and the node-graph editor runs
// through `useCodeSession`).
//
// The workbench's shell (a vanilla page) loads this as `dist-apps/code/documents.js`.
//
// What a file declares is read in `./declared.ts` (re-exported here); this module writes and runs.

import { codeWorkerBase, runInWorker } from "./client.js";
import { assetsAt, workerUrl } from "./warm.js";
import { gatherImports } from "./imports.js";
import { codeSession, type CodeSession, type CodeSessionOptions } from "./session.js";
import { CodeRefusal, sameValue, SourceEdits, treeMeaning, writeBack, writeBackTree, type CodeTree, type WriteBack } from "./write-back.js";
import { sourceLanguage, type SourceLanguage } from "./source-map.js";
import { SIGNATURES } from "./signatures.js";
import type { CodeRunInput, CodeRunOutput } from "./bounds.js";
import type { OpGraph } from "../graph/types.js";
import { codeFormatOf, codeStem, declaredOf, firstComment, SDK_MODULE, ontologyTree, signedRefusal, type CodeFormat, type Declared } from "./declared.js";

export * from "./declared.js";
export { codeSession, runInWorker };

/**
 * Fetch what a code file's first run needs (QuickJS's module, its context and the worker's script) now, beside the
 * file's own read: a page opened on a link to a document reads them together, not one after the other (app.js
 * `openFileLink`; on 2026-11-24 a cold link's run waited 10 s for them after its file had arrived).
 */
export function prepareSandbox(): void {
  const base = codeWorkerBase();
  if (!base || typeof Worker === "undefined") return;
  void assetsAt(base).catch(() => {});
  workerUrl(base);
}

type Run = (input: CodeRunInput) => Promise<CodeRunOutput>;

/** Run an ontology file's text (an empty one is not run) and read what it declares. */
/**
 * A document's code run at `inputs` (the values a unit runs its definition at: docs/formats.md § factories, a unit's
 * inputs), with what it imports gathered through `importText` as a session gathers them.
 */
export async function declaredAtInputs<D = unknown>(path: string, text: string, inputs: Record<string, unknown>, importText?: (path: string) => Promise<string | null>, run: Run = runInWorker): Promise<Declared<D>> {
  const files = importText ? await gatherImports(path, text, importText) : {};
  const out = text.trim() ? await run({ path, source: text, inputs: inputs as never, files }) : null;
  return declaredOf<D>(path, text, out);
}

export async function runCodeDocument<D = unknown>(path: string, text: string, run: Run = runInWorker): Promise<Declared<D>> {
  const out = text.trim() ? await run({ path, source: text, inputs: {} }) : null;
  return declaredOf<D>(path, text, out);
}

/**
 * The file's text with the edited document written into it, or why it cannot be.
 *
 * `replaces`: the caller replaces the record and signs every part of it again (a seller republishing an offer with
 * new terms). The signed check is skipped because there is no older signature left to protect, and the file is
 * edited in place like any other — its comments stay. Without it a signed record's changed terms are refused, and
 * the caller that meant to replace the record can only write the whole file anew.
 */
export function writeBackDocument(format: CodeFormat, text: string, declared: Declared | null, doc: unknown, name: string, language: SourceLanguage = declared?.language ?? "tsx", opts: { replaces?: boolean; unverified?: readonly string[] } = {}): WriteBack {
  let after: CodeTree;
  try {
    after = ontologyTree(format, doc);
  } catch (e) {
    // What the vocabulary cannot say (a pane in no part of the layout, a project's field with no element).
    return { kind: "refused", reason: e instanceof Error ? e.message : String(e) };
  }
  const signed = declared?.doc && !opts.replaces ? signedRefusal(format, declared.doc, doc, opts.unverified) : null;
  if (signed) return { kind: "refused", reason: signed };
  const module = SDK_MODULE[format];
  return writeBackTree(text, declared?.tree ?? null, after, { language, map: declared?.map, signatures: SIGNATURES[module], module, comment: [firstComment(format, name, doc)] });
}

/** Whether two documents of a format say the same thing as code. */
export function sameDocument(format: CodeFormat, a: unknown, b: unknown): boolean {
  try {
    return treeMeaning(ontologyTree(format, a)) === treeMeaning(ontologyTree(format, b));
  } catch {
    return false;
  }
}

/** The file a session reads, writes and watches. */
export interface DocumentFile {
  read(): Promise<string | null>;
  write(text: string, previous: string): Promise<void>;
  /** A file it imports, by its path in the frame of the session's `path` (`./imports.ts`); null when it is not there. */
  importText?(path: string): Promise<string | null>;
  /** `paths`: the file and everything its last run imported, in that frame. */
  watchFile?: (onChange: () => void, paths?: () => readonly string[]) => () => void;
}

/**
 * The one session loop (`./session.ts`) for an ontology file outside React (the shell's world pane and dashboards,
 * the geo studio's host): open, refuse, write, run again, watch. `path` names the format and the stem an empty file
 * takes; `on` are the session's callbacks (what the editor shows now, a change from elsewhere, a refusal, a problem).
 * Each run gathers what the file imports through `file.importText`, so a change to an imported file is a change to
 * the document: the watch runs it again though its own text is the same.
 */
export function documentSession<D = unknown>(
  path: string,
  file: DocumentFile,
  on: Pick<CodeSessionOptions<D, Declared<D>>, "shown" | "onDiffer" | "onOutside" | "onRefused" | "onProblem"> & { run?: Run } = { shown: () => null },
): CodeSession<D, Declared<D>> {
  const format = codeFormatOf(path);
  if (!format) throw new Error(`${path} is not a document in code`);
  const run = on.run ?? runInWorker;
  /** What the last run imported (null: it could not gather them). */
  let imported: Record<string, string> | null = {};
  const gather = async (text: string) => (file.importText ? gatherImports(path, text, file.importText) : {});
  const importing: Run = async (input) => {
    imported = null;
    imported = await gather(input.source);
    return run({ ...input, files: { ...input.files, ...imported } });
  };
  return codeSession<D, Declared<D>>({
    read: () => file.read(),
    write: (text, previous) => file.write(text, previous),
    run: (text) => runCodeDocument<D>(path, text, importing),
    importsChanged: async (text) => JSON.stringify(await gather(text).catch(() => null)) !== JSON.stringify(imported),
    view: (x) => x.doc as D,
    writeBack: (text, before, after) => writeBackDocument(format, text, before, after, codeStem(path)),
    same: (a, b) => sameDocument(format, a, b),
    shown: on.shown,
    ...(on.onDiffer ? { onDiffer: on.onDiffer } : {}),
    ...(on.onOutside ? { onOutside: on.onOutside } : {}),
    ...(on.onRefused ? { onRefused: on.onRefused } : {}),
    ...(on.onProblem ? { onProblem: on.onProblem } : {}),
    ...(file.watchFile ? { watchFile: (onChange: () => void) => file.watchFile!(onChange, () => [path, ...Object.keys(imported ?? {})]) } : {}),
  });
}

/** A node graph in code: the editor's op graph a run declared (a node graph is its own graph). */
export type GraphDeclared = Declared<OpGraph>;

// ── Designs ─────────────────────────────────────────────────────────────────────────────────────────────────────
// A design is a 3D document in code (`.3d.tsx`, `.3d.py`, `.3d.rs`) that places units and may hold a scene
// (docs/formats.md § a 3D document's units). The shell reads one as the graph its code declares (domain/world/designs.js
// readDesign reads that graph) and writes its scene and its units back into the code in place, as the smallest change:
// the 3D app writes the rest of the document.

/** What one run of a design's code declared: its graph, the text it ran, its language and (Python, Rust) its map. */
export interface DesignRun {
  graph: OpGraph;
  text: string;
  language: SourceLanguage;
  map?: unknown;
}

/**
 * Run a design's code (`path` names its language) → what it declared; null when the file is empty. Throws the run's
 * error. `importText` reads what it imports by relative path (a path in the frame of `path`), as a session gathers it: a
 * facility imports its site's and its library's tables (global/factories/*).
 */
export async function runDesign(path: string, text: string, run: Run = runInWorker, importText?: (path: string) => Promise<string | null>): Promise<DesignRun | null> {
  if (!text.trim()) return null;
  const files = importText ? await gatherImports(path, text, importText) : {};
  const out = await run({ path, source: text, inputs: {}, ...(Object.keys(files).length ? { files } : {}) });
  const map = out.graph.meta?.sourceMap;
  return { graph: out.graph, text, language: sourceLanguage(path) ?? "tsx", ...(map ? { map } : {}) };
}

/** What a design's code makes: the node types that are not its planes, its parameters or its slots (`3d.<field>`). */
export const designFeatures = (graph: OpGraph): number => Object.values(graph.nodes ?? {}).filter((n) => n.type !== "plane" && n.type !== "input" && !String(n.type).startsWith("3d.")).length;

/** A design's unit as its `<unit>` writes it: `id` is the unit's uid; a read unit's resolved refs are not written. */
const UNIT_PROPS = ["id", "name", "device", "domain", "support", "position", "rotation", "tilt_deg", "size_mm", "channels", "inputs"] as const;
type DesignUnit = Record<string, unknown> & { id: string };

/**
 * The design's code with its `scene` (`<slot name="scene">`'s value) and its units (`<unit>`s, by id) written as
 * `change` says, each the smallest edit: a changed number where it is written, a new `<unit>` or scene slot last in the
 * document, a removed unit's element taken out. A key `change` leaves out is not touched. A value the code computes is
 * refused by name and line (`SourceEdits`).
 */
export function writeDesign(run: DesignRun, change: { scene?: Record<string, unknown>; placements?: readonly DesignUnit[] }): WriteBack {
  return writeBack(() => {
    const nodes = run.graph.nodes ?? {};
    const e = new SourceEdits(run.text, { language: run.language, map: run.map ?? run.graph.meta?.sourceMap, signatures: SIGNATURES.threed, module: "threed" });
    const roots = e.elements.filter((el) => el.parent === null);
    const root = roots.find((el) => el.tag === "part" || el.tag === "assembly") ?? roots[0];
    // A JSX attribute keeps its literal's layout through `setProp`; a call's argument is written leaf by leaf (`setValue`).
    const jsx = run.language === "tsx" || run.language === "jsx";
    const set = (src: unknown, what: string, k: string, was: unknown, to: unknown) => (jsx ? e.setProp(src, what, k, to) : e.setValue(src, what, k, was, to));
    const last = () => (root ? (e.childrenOf(root).at(-1) ?? null) : null);
    const add = (item: { tag: string; props: [string, unknown][] }) => {
      if (!root) throw new CodeRefusal("this design declares no document to write into");
      e.insert(root, last(), item);
    };
    if (change.scene !== undefined) {
      const node = nodes.scene, src = node?.meta?.source;
      if (src) set(src, "the scene", "value", node.inputs?.value, change.scene);
      else add({ tag: "slot", props: [["name", "scene"], ["value", change.scene]] });
    }
    if (change.placements) {
      const node = nodes.placements, was = (node?.inputs?.value ?? []) as DesignUnit[], sources = (node?.meta?.sources ?? {}) as Record<string, unknown>;
      const next = new Map(change.placements.map((u) => [u.id, u]));
      for (const u of was) {
        const src = sources[`unit:${u.id}`], to = next.get(u.id), what = `unit ${u.id}`;
        if (!to) {
          e.remove(src, what);
          continue;
        }
        for (const k of UNIT_PROPS) if (!sameValue(u[k], to[k])) set(src, what, k, u[k], to[k]);
      }
      const had = new Set(was.map((u) => u.id));
      for (const u of change.placements) if (!had.has(u.id)) add({ tag: "unit", props: UNIT_PROPS.filter((k) => u[k] !== undefined).map((k) => [k, u[k]]) });
    }
    return e.text();
  });
}
