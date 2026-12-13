// What a cloud run may use and how it refuses (docs/code-sandbox.md § the cloud), apart from the runner
// (`./quickjs.ts`): the api worker checks and refuses code files on every request, and loads the runner (sucrase, the
// SDK) only when it runs one (docs/deploy.md § startup CPU).

import type { QuickJSContext, QuickJSRuntime, QuickJSWASMModule } from "quickjs-emscripten-core";
import { codeLanguage } from "./bounds.js";

/** The bounds of one cloud run. Measured on the shipped examples: docs/verification.md (2026-10-05, QuickJS). */
export const QUICKJS_LIMITS = {
  /** The runtime's whole heap, the SDK's included. */
  memoryBytes: 32 * 1024 * 1024,
  /** The interpreter's stack. */
  stackBytes: 1024 * 1024,
  /** Time for the context and the file together, where the clock moves during a run (Node, `wrangler dev`). */
  timeoutMs: 5_000,
  /**
   * The interpreter's work for the context and the file together, counted in QuickJS's interrupt checks (one per
   * 10,000 counted operations: calls and backward jumps). On Cloudflare the clock does not move while code runs (it
   * moves on I/O), so this is the bound there. It bounds time only: what the interpreter allocates is held by
   * `memoryBytes` (an endless push loop stops at 32 MB at any budget). Every shipped example takes 1; a graph at the
   * node bound (20,000) about 850; Bunker's carousel tower 2,196 (1.5 s); an empty loop reaches 10,000 in about 0.5 s on
   * the reference machine (docs/code-sandbox.md § the cloud).
   */
  maxChecks: 10_000,
  /**
   * The builtins' work (`./native-meter.ts`), in units of 32 KB of data: 2,000 units are 64 MB, which a Worker (128 MB)
   * holds. A loop of native calls counts few interrupt checks, and QuickJS counts a large list late, so this is the bound
   * that holds memory.
   */
  maxNativeUnits: 2_000,
  /** The answer, as JSON (the graph or document bound, with room for the sources and the logs). */
  maxAnswerBytes: 64_000_000,
} as const;

export interface QuickJSSandbox {
  quickjs: QuickJSWASMModule;
  /** The context script's text (`./quickjs-context.ts`, bundled). */
  context: string;
  /**
   * Puts the context script, already evaluated, into a new runtime and context (`./quickjs-image.ts`). False: this
   * runtime does not match the image, and the run evaluates `context`.
   */
  image?: { restore(runtime: QuickJSRuntime, context: QuickJSContext): boolean; seed(): number };
}

/** The refusal of a `.py` or `.rs` file: the cloud runs JavaScript only. */
export function cloudRefusal(path: string): string | null {
  const lang = codeLanguage(path);
  if (lang === "py") return `${path} is Python: the hosted service does not run Python (Pyodide does not fit a worker). Open it in the workbench or on the local host`;
  if (lang === "rs") return `${path} is Rust: the hosted service does not compile Rust. Open it in the workbench with the local host, or in the desktop app`;
  if (!lang) return `${path} is not a code file (.ts, .tsx, .js, .jsx)`;
  return null;
}

/** An error from a run, with what it printed before it failed. */
export class CodeRunError extends Error {
  /** The bound that stopped the file, when one did. */
  stopped?: "work" | "native";
  /**
   * @param machinery the sandbox itself failed before the file ran: says nothing about the file.
   */
  constructor(message: string, readonly logs: string[] = [], readonly machinery = false) {
    super(message);
    this.name = "CodeRunError";
  }
}
