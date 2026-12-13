// RELATIVE IMPORTS OF A CODE FILE — the one loader every runner uses (the api worker's QuickJS, the page's worker, the
// local host). A code file may import another code file of the same drive by a ref: a path relative to the importing
// file (`import { Corporation } from "../corporation.tsx"`), or a sibling `.json` of data rows. A run is pure: the
// sandbox reads no file. So the host gathers what a file imports before the run (`gatherImports`, through the reader it
// holds), and hands the texts in as `CodeRunInput.files`; inside the sandbox `require` answers a relative import from
// them and from nothing else (`./declare.ts`).
//
// Bounds: an import chain at most IMPORT_LIMITS.depth deep, at most IMPORT_LIMITS.files files in one run, each file
// held to the source bound. A missing import refuses the importing file with its name and line.
//
// PURE: no DOM, no I/O of its own (the reader is the host's).

import { CODE_LIMITS, type CodeRunInput, type CodeRunOutput } from "./bounds.js";

export const IMPORT_LIMITS = {
  /** Imports of imports: a chain longer than this is refused. */
  depth: 8,
  /** Files one run may import, all levels together. */
  files: 64,
} as const;

/** What a relative import may name: a code file or a JSON file of data, by its full name. */
export const IMPORTABLE = /\.(?:tsx?|jsx?|json)$/i;

/** A relative import of a file's text: the specifier as written and its line (1-based). */
export interface ImportSite {
  spec: string;
  line: number;
}

// `import … from "./x"`, `import "./x"`, `export … from "./x"`, `require("./x")`, `import("./x")`.
const SITES = [
  /\b(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?["'](\.{1,2}\/[^"'\n]*)["']/g,
  /\b(?:require|import)\s*\(\s*["'](\.{1,2}\/[^"'\n]*)["']\s*\)/g,
];

/** The relative imports a file's text writes, in order, each once (a type-only import is skipped: it is erased). */
export function relativeImports(source: string): ImportSite[] {
  const found = new Map<number, ImportSite>();
  for (const re of SITES)
    for (const m of source.matchAll(re)) {
      if (/^\s*(?:import|export)\s+type\b/.test(m[0])) continue;
      found.set(m.index!, { spec: m[1]!, line: source.slice(0, m.index!).split("\n").length });
    }
  return [...found.entries()].sort(([a], [b]) => a - b).map(([, s]) => s);
}

/**
 * The path a relative import names, in the frame of the importer's path (`a/b/b.script.tsx` imports `../c.tsx` →
 * `a/c.tsx`). A path that climbs above the frame keeps its leading `..` (a page's frame is the opened document's
 * folder; a reader that refuses climbing out says so).
 */
export function resolveImport(from: string, spec: string): string {
  const parts = from.split("/").slice(0, -1);
  for (const p of spec.split("/")) {
    if (p === "" || p === ".") continue;
    if (p === ".." && parts.length && parts[parts.length - 1] !== "..") parts.pop();
    else parts.push(p);
  }
  return parts.join("/");
}

/** Why an import is refused: the importing file, its line, the specifier, and the reason. */
const refused = (from: string, site: ImportSite, why: string) => new Error(`${from}:${site.line}: imports "${site.spec}", ${why}`);

/**
 * The texts of every file `path` imports, its imports' imports included, by path in the frame of `path`. `read` gives
 * a file's text by such a path, or null when there is none. Throws the first refusal: a missing file, a file that is not
 * code or JSON, a chain too deep, too many files.
 */
export async function gatherImports(
  path: string,
  source: string,
  read: (path: string) => Promise<string | null>,
  limits: { depth: number; files: number } = IMPORT_LIMITS,
): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const visit = async (from: string, text: string, depth: number): Promise<void> => {
    if (/\.json$/i.test(from)) return;
    for (const site of relativeImports(text)) {
      if (!IMPORTABLE.test(site.spec)) throw refused(from, site, "which is not a code file or JSON named with its extension (.ts, .tsx, .js, .jsx, .json)");
      const target = resolveImport(from, site.spec);
      if (target === path || target in files) continue;
      if (depth >= limits.depth) throw refused(from, site, `more than ${limits.depth} imports deep`);
      if (Object.keys(files).length >= limits.files) throw refused(from, site, `past the ${limits.files} files one run may import`);
      let got: string | null;
      try {
        got = await read(target);
      } catch (e) {
        // The reader's reason (outside the folder, a link it does not follow) is the one the author needs.
        throw refused(from, site, `which cannot be read (${e instanceof Error ? e.message : String(e)})`);
      }
      if (got === null) throw refused(from, site, `which is not there (${target})`);
      if (got.length > CODE_LIMITS.maxSourceBytes) throw refused(from, site, `which is larger than ${CODE_LIMITS.maxSourceBytes} bytes`);
      files[target] = got;
      await visit(target, got, depth + 1);
    }
  };
  await visit(path, source, 0);
  return files;
}

/** A data file a Python file may open beside it: what the local host copies of its folder (local-host/code.mjs PYTHON_VISIBLE). */
const PYTHON_DATA = /\.(?:json|toml|ya?ml|csv|tsv|txt|ini|cfg)$/i;
const PY_STRING = `(?:"[^"\\\\\\n]*"|'[^'\\\\\\n]*')`;
// A path of string literals joined by pathlib's `/` ("spec" / "lab.json"), or one literal ("spec/lab.toml").
const PY_PATH = new RegExp(`${PY_STRING}(?:\\s*/\\s*${PY_STRING})*`, "g");
// What separates a statement's words, a continued line included, and where a statement starts (`x = 1; import y`, `try: import y`).
const PY_GAP = `(?:[ \\t]|\\\\\\r?\\n)`;
const PY_START = `(?:^|[;:])[ \\t]*`;
const PY_IMPORT = new RegExp(`${PY_START}import${PY_GAP}+([\\w., \\t]+)`, "gm");
const PY_FROM = new RegExp(`${PY_START}from${PY_GAP}*(\\.*)${PY_GAP}*([\\w.]*)${PY_GAP}*import\\b${PY_GAP}*(?:\\(([^)]*)\\)|([^\\n;]*))`, "gm");
const PY_CALL = /\b(?:import_module|__import__)\s*\(\s*["']([\w.]+)["']/g;
/** The names a list of them gives: `a as b, c  # why` → a, c. */
const pyNames = (list: string): string[] => list.replace(/#[^\n]*/g, "").split(",").map((s) => s.trim().split(/\s+/)[0]!).filter((s) => /^\w+$/.test(s));

/**
 * The files of its folder a Python file uses, where no listing of the folder is at hand (the page, the api worker): the
 * sibling modules it imports (`import labnums`, `from cell.nums import X`, `from . import x`: `labnums.py` or
 * `labnums/__init__.py` in its folder), their imports, and the data files its code names by a literal path relative to
 * its folder (`"spec/lab.toml"`, `HERE / "spec" / "lab.json"`), by path in the frame of `path`. A module that is not
 * there is the standard library's or the SDK's; a data file that is not there may be one the code makes: both are left
 * out. A name made at run time is not seen: `commandagi check` gives the whole folder (local-host/code.mjs). An importer
 * is read for authority by this list (world-authority.js `importsOf`), so it reads the text as a superset: a word in
 * a comment or a string that looks like an import only costs a read.
 */
export async function gatherPythonFiles(
  path: string,
  source: string,
  read: (path: string) => Promise<string | null>,
  limits: { files: number } = IMPORT_LIMITS,
): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const tried = new Set<string>([path]);
  const take = async (target: string): Promise<string | null> => {
    if (tried.has(target) || target.startsWith("..") || Object.keys(files).length >= limits.files) return null;
    tried.add(target);
    const got = await read(target).catch(() => null);
    if (got === null || got.length > CODE_LIMITS.maxSourceBytes) return null;
    files[target] = got;
    return got;
  };
  const visit = async (from: string, text: string): Promise<void> => {
    // Read before comments go: a `#` in a string is not a comment, and an import past it counts.
    const modules: string[] = [];
    for (const m of text.matchAll(PY_IMPORT)) modules.push(...m[1]!.split(",").map((s) => s.trim().split(/\s+/)[0]!).filter(Boolean));
    for (const m of text.matchAll(PY_CALL)) modules.push(m[1]!);
    for (const m of text.matchAll(PY_FROM)) {
      const [, dots, name, listed, line] = m;
      if (dots!.length > 1) continue;
      // `from pkg import mod` may name a module of a folder, and only the folder can say.
      if (name) modules.push(name);
      for (const n of pyNames(listed ?? line ?? "")) modules.push(name ? `${name}.${n}` : n);
    }
    const code = text.replace(/#[^\n]*/g, "");
    for (const name of modules) {
      const parts = name.split(".");
      // The SDK is the sandbox's own, never a file of the folder.
      if (parts[0] === "commandagi") continue;
      // `a.b.c`: the package's `__init__.py` on the way, and the module itself as a file or a package.
      for (let i = 1; i <= parts.length; i++) {
        const stem = parts.slice(0, i).join("/");
        // Beside the module (`from . import x`), or from the document's folder, the first entry of sys.path.
        for (const rel of [`${stem}.py`, `${stem}/__init__.py`])
          for (const at of new Set([resolveImport(from, `./${rel}`), resolveImport(path, `./${rel}`)])) {
            const got = await take(at);
            if (got !== null) await visit(at, got);
          }
      }
    }
    for (const m of code.matchAll(PY_PATH)) {
      const rel = [...m[0].matchAll(new RegExp(PY_STRING, "g"))].map((s) => s[0].slice(1, -1)).join("/");
      if (!PYTHON_DATA.test(rel) || /^[a-z][\w+.-]*:|^\//i.test(rel)) continue;
      // Beside the module (a path from `__file__`), or beside the document (the working directory a run has).
      const spec = rel.startsWith(".") ? rel : `./${rel}`;
      await take(resolveImport(from, spec));
      await take(resolveImport(path, spec));
    }
  };
  await visit(path, source);
  return files;
}

type Run = (input: CodeRunInput) => Promise<CodeRunOutput>;

/** A run that gathers the file's relative imports through `read` first (a host's runner over its own files). */
export const importingRun = (run: Run, read: (path: string) => Promise<string | null>): Run => async (input) =>
  run({ ...input, files: { ...(input.files ?? {}), ...(await gatherImports(input.path, input.source, read)) } });
