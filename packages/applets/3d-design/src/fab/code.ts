/**
 * A MACHINE JOB WHOSE SOURCE OF TRUTH IS CODE (`<name>.cam.tsx`, `<name>.slice.tsx`, or `.py` / `.rs`; docs/formats.md
 * § machine jobs), and a study of a part (`<name>.study.tsx`, the study mode, `../study`), which shares this loop:
 * the CAM and slicing modes' side of the shared layer. The file runs in the sandbox and declares the setup (the SDK's
 * `fab.ts`, `<cam>` / `<slice>`); the mode reads what it declares with the same reader as the native file
 * (`parseCamDoc`, `parseSliceDoc`), so a code file opens with the same panels and refusals. Each edit is written back
 * through the ontology's adapter (`@commandagi/document/code/documents`: `writeBackTree`, an operation by its id), and
 * the one session loop (`useCodeSession`) runs the file again and follows changes from elsewhere.
 *
 * PURE apart from `run` (the sandbox).
 */
import { codeStem, runCodeDocument, sameDocument, writeBackDocument, type Declared } from "@commandagi/document/code/documents";
import type { CodeRunInput, CodeRunOutput } from "@commandagi/document/code";
import type { WriteBack } from "@commandagi/document/code/write-back";

export const CODE_CAM = /\.cam\.(?:[jt]sx|py|rs)$/i;
export const CODE_SLICE = /\.slice\.(?:[jt]sx|py|rs)$/i;
export const CODE_STUDY = /\.study\.(?:[jt]sx|py|rs)$/i;

export interface FabCode<D> {
  /** Run the file's text (an empty one is not run): what it declares, read by the mode's own reader. */
  run(text: string): Promise<Declared>;
  /** The setup a run declares (an empty file: the mode's empty setup). */
  view(x: Declared): D;
  writeBack(text: string, before: Declared, after: D): WriteBack;
  same(a: D, b: D): boolean;
}

/**
 * The session's doors for one machine job in code. `parse` is the mode's reader of the native JSON (it throws on what
 * it cannot read), `empty` its empty setup.
 */
export function fabCode<D>(format: "cam" | "slice" | "study", fileName: string, parse: (json: string) => D, empty: () => D, runner: (input: CodeRunInput) => Promise<CodeRunOutput>): FabCode<D> {
  const read = (x: Declared): D => (x.doc ? parse(JSON.stringify(x.doc)) : empty());
  return {
    run: async (text) => {
      const declared = await runCodeDocument(fileName, text, runner);
      // What the mode cannot read is the run's problem (named by the reader), not a document to edit.
      read(declared);
      return declared;
    },
    view: read,
    writeBack: (text, before, after) => writeBackDocument(format, text, before, after, codeStem(fileName)),
    same: (a, b) => sameDocument(format, a, b),
  };
}
