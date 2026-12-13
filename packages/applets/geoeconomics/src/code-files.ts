// A GEO PROJECT'S DOCUMENTS IN CODE (docs/formats.md § the ontology's files). A shock (`<name>.shock.tsx`), a scenario
// (`<name>.scenario.tsx`), a model's manifest (`<name>.geomodel.tsx`), a parameter set (`<name>.geoparams.tsx`), a layer
// (`<name>.geolayer.tsx`), a formula (`<name>.geoformula.tsx`), a saved view (`<name>.geoview.tsx`), a report
// (`<name>.georeport.tsx`) and a graph (`<name>.geograph.tsx`) are code: the file runs, and the document it declares is the envelope the studio and the operations hold
// (`./schemas.ts`). An edit of that envelope is written back into the code as the smallest text edit (the shared
// layer's write-back): a click on the globe that adds a shock's target rewrites its `targets` attribute and nothing
// else. A new file is written whole, as the first edit of an empty file. Records (a run's `.simulation`, an import's
// `.dataset`) and the studio's own state (`.workspace`) pass through as the JSON they are.
//
// Every place a geo project's files are read wraps its own text IO with `geoCodeFiles`: the studio's host (the pane's
// files), the api Worker (the Drive) and the local host's MCP (this computer). One reader and one writer, three IOs.

import type { CodeRunInput, CodeRunOutput } from "@commandagi/document/code";

/** Runs a code file: the sandbox's worker in a page, the QuickJS sandbox in the api Worker, in-process in a test. */
export type GeoCodeRun = (input: CodeRunInput) => Promise<CodeRunOutput>;

/** A geo project's document in code, by its name: the project's manifest, a shock, a scenario, a model, a parameter set, a layer, a formula, a view, a report or a graph. */
export const GEO_DOCUMENT = /\.(?:geo|shock|scenario|geomodel|geoparams|geolayer|geoformula|geoview|georeport|geograph)\.(?:[jt]sx|py|rs)$/i;

/** A file's name as a geo file holds it: a document in code without its ending (`closure` for `closure.shock.tsx`). */
export const geoFileName = (path: string): string => {
  const base = path.split("/").pop() ?? path;
  return base.replace(GEO_DOCUMENT, "") || base;
};

/** A file IO in text: what a geo project's files are where they are kept. */
export interface GeoTextFiles {
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
}

/** What a run of a geo document gives: the shared layer's reading, loaded with the first document (startup CPU). */
async function declare(path: string, text: string, run: GeoCodeRun, importText?: (path: string) => Promise<string | null>) {
  const { declaredOf } = await import("@commandagi/document/code/declared");
  if (!text.trim()) return declaredOf(path, text, null);
  const { gatherImports } = await import("@commandagi/document/code/imports");
  const files = importText ? await gatherImports(path, text, importText) : {};
  return declaredOf(path, text, await run({ path, source: text, inputs: {}, files }));
}

/**
 * The geo document at `path` as the envelope it declares (JSON text), or null when there is no file. A file that
 * declares nothing yet, or does not run, throws with the reason: the studio shows it on the file.
 */
export async function readGeoCode(path: string, text: string, run: GeoCodeRun, importText?: (path: string) => Promise<string | null>): Promise<string> {
  const declared = await declare(path, text, run, importText);
  if (declared.doc === null) throw new Error(`${path} declares nothing yet`);
  return JSON.stringify(declared.doc);
}

/**
 * The text of the geo document at `path` with the envelope `body` written into `previous` (the file as it is, `""`
 * for a new one). Throws the shared layer's refusal (a value the code computes, a field with no element) by name.
 */
export async function writeGeoCode(path: string, previous: string, body: string, run: GeoCodeRun, importText?: (path: string) => Promise<string | null>): Promise<string> {
  const [{ codeFormatOf, codeStem }, { writeBackDocument }] = await Promise.all([import("@commandagi/document/code/declared"), import("@commandagi/document/code/documents")]);
  const format = codeFormatOf(path);
  if (!format) throw new Error(`${path} is not a geo document in code`);
  const declared = previous.trim() ? await declare(path, previous, run, importText) : null;
  const w = writeBackDocument(format, previous, declared, JSON.parse(body), codeStem(path));
  if (w.kind === "refused") throw new Error(`${path} was not written: ${w.reason}`);
  return w.text;
}

/**
 * `files` with each geo document read as the envelope its code declares and written back into its code; every other
 * file as it is. `importText` reads what a document imports, by its path in the frame of the files (`gatherImports`).
 */
export function geoCodeFiles(files: GeoTextFiles, run: GeoCodeRun, importText?: (path: string) => Promise<string | null>): GeoTextFiles {
  return {
    async read(path) {
      const text = await files.read(path);
      return text === null || !GEO_DOCUMENT.test(path) ? text : readGeoCode(path, text, run, importText);
    },
    async write(path, body) {
      if (!GEO_DOCUMENT.test(path)) return files.write(path, body);
      const previous = (await files.read(path)) ?? "";
      await files.write(path, await writeGeoCode(path, previous, body, run, importText));
    },
  };
}
