// THE INSIDE OF A CLOUD RUN — the script the api worker evaluates in a fresh QuickJS context before a file runs
// (`./quickjs.ts`). It carries the SDK and the run's checks (`./declare.ts`), not the compiler: the worker compiles the
// file outside (sucrase is pure JavaScript), and QuickJS compiles only the compiled module.
//
// Bundled as one classic script (`scripts/workbench/code-context.mjs`). Its global functions take and answer strings and
// the factories' handles: the context holds no host function.

import { declareCompiled, elementSession, openNumberProbe, type CodeFactory, type ElementSession, type ImportedModule, type OpenedProbe } from "./declare.js";
import { snapshotText } from "./probe-snapshot.js";
import type { CodeRunInput } from "./bounds.js";

type RunInput = { path: string; inputs?: Record<string, unknown>; trace?: CodeRunInput["trace"]; traceProbes?: boolean };

function declare(factory: CodeFactory, input: string, imports?: Record<string, ImportedModule>): string {
  const { path, inputs, trace, traceProbes } = JSON.parse(input) as RunInput;
  const logs: string[] = [];
  try {
    return JSON.stringify({ ok: true, ...declareCompiled({ path, source: "", inputs: inputs ?? {}, ...(trace ? { trace } : {}), ...(traceProbes === false ? { traceProbes } : {}) }, factory, logs, imports ?? {}) });
  } catch (e) {
    return JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e), logs });
  }
}

let session: ElementSession | null = null;

/** Hold the file open for its edits' value traces (`./declare.ts` elementSession): `{ numbers }`, or "null". */
function elementsOpen(factory: CodeFactory, input: string, imports?: Record<string, ImportedModule>): string {
  const { path, inputs, prime } = JSON.parse(input) as RunInput & { prime?: boolean };
  session = elementSession({ path, source: "", inputs: inputs ?? {} }, factory, imports ?? {});
  // Opened ahead of an edit: the opened run's graph is read now too, so a step that changes the shape reads only its own.
  if (session && prime) session.prime();
  return session ? JSON.stringify({ numbers: session.numbers }) : "null";
}

/** One value trace of the file held open: `{ base, moved }` in, the step (`ElementStep`) or "null" out. */
function elementsStep(asked: string): string {
  const { base, moved } = JSON.parse(asked) as { base: number[]; moved: number[] };
  const step = session?.step(base, moved);
  return step ? JSON.stringify(step) : "null";
}

/** Runs of the file held open with other numbers, one value read in each: `{ target, runs }` in, the values out. */
function elementsValues(asked: string): string {
  const { target, runs } = JSON.parse(asked) as { target: { id: string; prop: (string | number)[] }; runs: number[][] };
  return session ? JSON.stringify(session.values(target, runs)) : "null";
}

let opened: OpenedProbe | null = null;

function probeOpen(factory: CodeFactory, input: string, imports?: Record<string, ImportedModule>): string {
  const { path, inputs } = JSON.parse(input) as RunInput;
  opened = openNumberProbe({ path, source: "", inputs: inputs ?? {}, trace: true }, factory, imports ?? {});
  if (!opened) return "null";
  // One line of what the file is, then its elements, read as a run's are.
  return `${JSON.stringify({ key: opened.key, numbers: opened.numbers })}\n${snapshotText(opened.made)}`;
}

function probeRun(moved: string): string {
  const made = opened!.run(JSON.parse(moved) as number[]);
  return made ? snapshotText(made) : "null";
}

const scope = globalThis as unknown as { __commandagiElementsOpen: typeof elementsOpen; __commandagiElementsStep: typeof elementsStep; __commandagiElementsValues: typeof elementsValues; __commandagiDeclare: typeof declare; __commandagiProbeOpen: typeof probeOpen; __commandagiProbeRun: typeof probeRun };
scope.__commandagiDeclare = declare;
scope.__commandagiElementsOpen = elementsOpen;
scope.__commandagiElementsStep = elementsStep;
scope.__commandagiElementsValues = elementsValues;
scope.__commandagiProbeOpen = probeOpen;
scope.__commandagiProbeRun = probeRun;
