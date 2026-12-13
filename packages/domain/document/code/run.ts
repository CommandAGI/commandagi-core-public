// RUNNING CODE NODES FOR AN EDITOR — the `CodeRun` a graph's evaluation (`evaluateGraphWithCode`) and a
// structure view's expansion (`expandCode`) call: read the file, key it by its CONTENT HASH plus the inputs,
// and run it in the sandbox only when that key is new. Editing the file changes the hash and runs it again;
// opening the same document twice, or evaluating after an unrelated edit, does not.
//
// No I/O of its own: `read` is the host's (an editor's `readSibling`), `execute` the sandbox (`./client.ts`
// in a browser, `runCodeSource` in-process for tests and tools that trust the file).

import { hashString } from "../graph/hash.js";
import { codeKey, type CodeEntry, type CodeParam, type CodeRun } from "../graph/code.js";
import { codeLanguage } from "./bounds.js";
import { gatherImports, gatherPythonFiles } from "./imports.js";
import type { CodeRunInput, CodeRunOutput } from "./bounds.js";

export interface CreateCodeRunOptions {
  /** The file's text, by its path relative to the opened document's folder; null when it cannot be read. */
  read: (path: string) => Promise<string | null>;
  /** Run the file in the sandbox. */
  execute: (input: CodeRunInput) => Promise<CodeRunOutput>;
  /** Runs kept (by content hash and inputs). */
  cacheSize?: number;
}

/** A `CodeRun` over a reader and a sandbox, with a content-addressed cache of runs. */
export function createCodeRun(opts: CreateCodeRunOptions): CodeRun & {
  cache: Map<string, CodeEntry>;
  paramsOf(source: string): Record<string, CodeParam> | undefined;
  droppedParamsOf(source: string): string[] | undefined;
} {
  const cache = new Map<string, CodeEntry>();
  // The parameters each file declared the last time it ran: the ports its code block shows.
  const declared = new Map<string, Record<string, CodeParam>>();
  // Every name a file has ever declared, so a parameter it drops is told apart from an input the file never
  // called a parameter (docs/next.md §12: the value a dropped parameter left on the node is not an input).
  const ever = new Map<string, Set<string>>();
  const limit = opts.cacheSize ?? 256;
  const run = async (source: string, inputs: Record<string, unknown>): Promise<CodeEntry> => {
    if (!codeLanguage(source)) return { hash: "", error: `${source}: a code node runs a .ts, .tsx, .js, .jsx, .py or .rs file` };
    let text: string | null;
    try {
      text = await opts.read(source);
    } catch (e) {
      text = null;
      void e;
    }
    if (text === null) return { hash: "", error: `${source} cannot be read` };
    // What it imports by relative path, read through the same reader (`./imports.ts`): an edit of an import runs it again.
    let files: Record<string, string> = {};
    if (/\.(tsx?|jsx?)$/i.test(source))
      try {
        files = await gatherImports(source, text, opts.read);
      } catch (e) {
        return { hash: hashString(text), error: e instanceof Error ? e.message : String(e) };
      }
    // A Python file: the modules and data files of its folder it names (`./imports.ts` gatherPythonFiles).
    else if (/\.py$/i.test(source)) files = await gatherPythonFiles(source, text, opts.read);
    const hash = hashString(Object.keys(files).length ? JSON.stringify([text, files]) : text);
    const key = hash + "\u0000" + codeKey(source, inputs);
    const hit = cache.get(key);
    if (hit) {
      cache.delete(key);
      cache.set(key, hit);
      return hit;
    }
    let entry: CodeEntry;
    try {
      const out = await opts.execute({ path: source, source: text, inputs, ...(Object.keys(files).length ? { files } : {}) });
      entry = { hash, graph: out.graph, params: out.params, ...(out.logs.length ? { logs: out.logs } : {}) };
    } catch (e) {
      entry = { hash, error: `${source}: ${e instanceof Error ? e.message : String(e)}` };
    }
    cache.set(key, entry);
    if (entry.params) {
      declared.set(source, entry.params);
      const names = ever.get(source) ?? new Set<string>();
      for (const k of Object.keys(entry.params)) names.add(k);
      ever.set(source, names);
    }
    while (cache.size > limit) cache.delete(cache.keys().next().value!);
    return entry;
  };
  return Object.assign(run, {
    cache,
    paramsOf: (source: string) => declared.get(source),
    droppedParamsOf: (source: string) => {
      const names = ever.get(source);
      if (!names) return undefined;
      const now = declared.get(source) ?? {};
      return [...names].filter((k) => !(k in now));
    },
  });
}
