// RUNNING A `.rs` DOCUMENT — what the sandbox does with a Rust file the local host compiled, wherever it runs (the
// browser's `./rust-worker.ts`, the local host's `packages/runtime/local-host/code-child.mjs`, which imports the
// bundled `dist-apps/code/rust.js`). docs/code-sandbox.md § Rust.
//
// Two WebAssembly modules, each instantiated with NO imports, so neither can reach anything outside its own memory:
//   - the file, compiled against the SDK crate (`sdk/rust`, `commandagi::abi`): it declares its op graph, or a
//     document that is not a graph beside an empty one, each element's call site (`{site: [line, column]}`) where the
//     TypeScript SDK puts its `source`, and counts each call's runs;
//   - the map (`rs-map.wasm`, `sdk/rust/map`): `syn`, Rust's own parser, lists where each call and attribute is, in the
//     one shape every language's map has (`./source-map.ts`).
// `finishRust` puts the two together: each site becomes the call it came from (`ElementSource`) — a node's
// `meta.source` and `meta.sources[*]`, a document's `sources[*]` — and the graph carries the map in `meta.sourceMap`.
//
// PURE apart from WebAssembly: bytes and text in, a graph out.

import { boundDocument, boundGraph, CODE_LIMITS, type CodeDocument, type CodeRunOutput } from "./bounds.js";
import { elementSource, readSourceMap, type SourceElement, type SourceMap } from "./source-map.js";
import type { OpGraph } from "../graph/types.js";

type Bytes = ArrayBuffer | Uint8Array;

interface Exports {
  memory: WebAssembly.Memory;
  [name: string]: unknown;
}

/** Each module compiled once, by its bytes (a traced file runs one module many times). */
const compiled = new WeakMap<object, WebAssembly.Module>();

/** Instantiate `wasm` with no imports (a module that asks for any is refused). */
function instantiate(wasm: Bytes, what: string): Exports {
  const module = compiled.get(wasm) ?? new WebAssembly.Module((wasm instanceof Uint8Array ? wasm : new Uint8Array(wasm)) as Uint8Array<ArrayBuffer>);
  compiled.set(wasm, module);
  const imports = WebAssembly.Module.imports(module);
  if (imports.length) throw new Error(`${what} asks for ${imports.map((i) => `${i.module}.${i.name}`).join(", ")}; the sandbox gives it nothing`);
  return new WebAssembly.Instance(module, {}).exports as unknown as Exports;
}

/**
 * A traced file's runs share one instance of its module (an instance's first run reads the SDK's schemas, about a
 * second; a run after it takes milliseconds). A run that traps leaves it: the next takes a new one.
 */
const tracedInstances = new WeakMap<object, Exports>();

const read = (e: Exports, ptr: string, len: string) =>
  new TextDecoder().decode(new Uint8Array(e.memory.buffer, (e[ptr] as () => number)() >>> 0, (e[len] as () => number)() >>> 0));

/** The map of `text`, computed by `syn` in the map module. */
export function rustSourceMap(mapWasm: Bytes, text: string): SourceMap {
  const e = instantiate(mapWasm, "the Rust source map");
  const bytes = new TextEncoder().encode(text);
  const at = (e.commandagi_map_alloc as (n: number) => number)(bytes.length) >>> 0;
  new Uint8Array(e.memory.buffer, at, bytes.length).set(bytes);
  if ((e.commandagi_map as () => number)() !== 1) throw new Error("the file is not UTF-8 text");
  const map = readSourceMap(JSON.parse(read(e, "commandagi_map_out_ptr", "commandagi_map_out_len")), "rs");
  if (!map) throw new Error("the Rust source map gave no map");
  return map;
}

/** What a run of the file answered. */
interface Answer {
  ok: boolean;
  error?: string;
  graph?: OpGraph;
  params?: Record<string, unknown>;
  sites?: [number, number, number][];
  document?: CodeDocument;
}

/** What a run of the compiled file declared. */
export interface RustRun {
  graph: OpGraph;
  params: Record<string, unknown>;
  sites: [number, number, number][];
  document?: CodeDocument;
}

/**
 * Run the compiled file: its graph (and its document), its call sites, or why it failed (a panic traps; its message is
 * left first). `numbers`: the values of a traced file's numbers (`./language-numbers.ts` rustInstrumented), written in
 * its table before it runs.
 */
export function runRustModule(wasm: Bytes, path: string, inputs: Record<string, unknown> = {}, numbers?: readonly number[]): RustRun {
  const e = (numbers && tracedInstances.get(wasm)) || instantiate(wasm, path);
  if (numbers) tracedInstances.set(wasm, e);
  if (numbers) {
    const at = (e.commandagi_numbers_ptr as (() => number) | undefined)?.();
    if (at === undefined) throw new Error(`${path} was not compiled with its numbers' table`);
    new Float64Array(e.memory.buffer, at >>> 0, numbers.length).set(numbers);
  }
  // The file's stem: what a document that names itself nothing is called (as a TS or Python run names it).
  const stem = new TextEncoder().encode((path.split("/").pop() ?? path).replace(/\.(part|circuit|graph|sch|pcb|3d|draw|nest|paint|img|sheet|page|deck|vid|mus|company|rfc|case|opgraph|dashboard|geo)?\.?rs$/i, ""));
  const at = (e.commandagi_stem_alloc as (n: number) => number)(stem.length) >>> 0;
  new Uint8Array(e.memory.buffer, at, stem.length).set(stem);
  // The run's inputs, as JSON: what the file's `param(…)` calls take (a file with no params gets none).
  if (Object.keys(inputs).length) {
    const given = new TextEncoder().encode(JSON.stringify(inputs));
    const put = (e.commandagi_input_alloc as ((n: number) => number) | undefined) ?? (() => { throw new Error(`${path} was compiled before a file could take inputs`); });
    new Uint8Array(e.memory.buffer, put(given.length) >>> 0, given.length).set(given);
  }
  let trapped: unknown = null;
  try {
    (e.commandagi_run as () => number)();
  } catch (err) {
    trapped = err;
    tracedInstances.delete(wasm);
  }
  let answer: Answer;
  try {
    answer = JSON.parse(read(e, "commandagi_out_ptr", "commandagi_out_len")) as Answer;
  } catch {
    throw new Error(trapped ? `the file stopped: ${trapped instanceof Error ? trapped.message : String(trapped)}` : "the file gave no answer");
  }
  if (!answer.ok || !answer.graph) throw new Error(answer.error ?? "the file declared no graph");
  return { graph: answer.graph, params: answer.params ?? {}, sites: answer.sites ?? [], ...(answer.document ? { document: answer.document } : {}) };
}

type Site = { site?: [number, number] };

/**
 * Each site of the run — a node's `meta.source` and `meta.sources[*]`, the document's `sources[*]` — becomes the call
 * it came from (`ElementSource`, as every language's run gives it), or goes when the map has no call there; the graph
 * carries the map in `meta.sourceMap`.
 */
export function finishRust(graph: OpGraph, sites: readonly [number, number, number][], map: SourceMap, document?: CodeDocument): OpGraph {
  const runs = new Map(sites.map(([l, c, n]) => [`${l}:${c}`, n]));
  const bySite = new Map<string, SourceElement>();
  for (const el of map.elements) if (el.site) bySite.set(`${el.site[0]}:${el.site[1]}`, el);
  const resolve = (at: unknown) => {
    const site = (at as Site | null)?.site;
    if (!Array.isArray(site)) return undefined;
    const key = `${site[0]}:${site[1]}`;
    const el = bySite.get(key);
    return el ? elementSource(el, runs.get(key) ?? 0) : undefined;
  };
  /** Resolve every entry of a sources record in place (an entry with no call goes). */
  const resolveAll = (sources: Record<string, unknown>) => {
    for (const [key, at] of Object.entries(sources)) {
      const source = resolve(at);
      if (source) sources[key] = source;
      else delete sources[key];
    }
  };
  for (const node of Object.values(graph.nodes)) {
    if (!node.meta) continue;
    const meta = { ...node.meta } as Record<string, unknown>;
    if ("source" in meta) {
      const source = resolve(meta.source);
      if (source) meta.source = source;
      else delete meta.source;
    }
    if (meta.sources && typeof meta.sources === "object") {
      meta.sources = { ...(meta.sources as Record<string, unknown>) };
      resolveAll(meta.sources as Record<string, unknown>);
    }
    node.meta = meta;
  }
  if (document) resolveAll(document.sources);
  // A circuit's checks and accepts are no nodes: each list entry carries its own `source` (docs/formats.md § design checks).
  const meta = { ...(graph.meta ?? {}) } as Record<string, unknown>;
  for (const key of ["checks", "accepted"]) {
    if (!Array.isArray(meta[key])) continue;
    meta[key] = (meta[key] as Record<string, unknown>[]).map((entry) => {
      if (!entry || typeof entry !== "object" || !("source" in entry)) return entry;
      const { source: at, ...rest } = entry;
      const source = resolve(at);
      return source ? { ...rest, source } : rest;
    });
  }
  graph.meta = { ...meta, sourceMap: map };
  return graph;
}

/** Why the sandbox will not compile `map`'s file, or null. */
export function rustRefusal(path: string, map: SourceMap): string | null {
  if (map.error) return `${path}: ${map.error}`;
  const r = map.refused?.[0];
  if (!r) return null;
  return `${path}: ${r.what} in line ${r.line} is not compiled here: a document's Rust file reads nothing from this computer while it compiles (no include!, env!, macros of its own, or modules in other files)`;
}

/** Run a compiled `.rs` file and map it: what a code run answers (a document beside its empty graph, named by the file). */
export function runRust(input: { path: string; source: string; wasm: Bytes; map: Bytes; inputs?: Record<string, unknown> }): CodeRunOutput {
  if (input.source.length > CODE_LIMITS.maxSourceBytes) throw new Error(`${input.path} is larger than ${CODE_LIMITS.maxSourceBytes} bytes`);
  const map = rustSourceMap(input.map, input.source);
  const out = runRustModule(input.wasm, input.path, input.inputs);
  if (out.document) out.graph.id = input.path.split("/").pop()!.split(".")[0] || "Document";
  const graph = boundGraph(input.path, finishRust(out.graph, out.sites, map, out.document));
  return { graph, params: out.params as CodeRunOutput["params"], logs: [], ...(out.document ? { document: boundDocument(input.path, out.document) } : {}) };
}
