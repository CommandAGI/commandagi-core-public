// recalc.ts — the headless sheets-eval recalc adapter. The formula evaluation itself is the shared,
// isomorphic engine (@commandagi/app-sheets's recalcWorkbook) — the EXACT code the browser Sheet
// editor runs — so a workbook resolves to the same values server-side as it does in the app
// (no diverging dialect). This file only does the service-shaped work: validate the incoming
// workbook JSON (what a `.sheet.tsx` declares), run the engine, and shape a JSON-safe response (per-sheet resolved values + errors).
//
// Why not hyperformula? Correctness parity with the browser editor beats a second engine. The shared
// engine is a memoized dependency-ordered evaluator (O(cells) per pass, cycle-detected) that recalcs
// large workbooks comfortably in-process; one engine everywhere is the whole point of the isomorphic
// core. If a genuine >100k-formula tier ever needs a faster kernel, swap it HERE behind this same shape.

import { recalcWorkbook, isWorkbook, type WorkbookRecalc } from "@commandagi/app-sheets";
import type { Workbook } from "@commandagi/app-sheets";

export interface RecalcResponse {
  /** The workbook as given (formulas intact — the workbook's code stays the source of truth). */
  workbook: Workbook;
  /** Per grid sheet: resolved values + error codes for every formula cell (keyed by A1 ref). */
  sheets: WorkbookRecalc["sheets"];
  /** Total formula cells evaluated. */
  computed: number;
  /** How many resolved to an error code. */
  errors: number;
}

/** The workbook a request holds, validated, or a clear error. */
export function parseWorkbook(workbook: unknown): Workbook {
  if (!isWorkbook(workbook))
    throw new Error("invalid workbook: expected { format: 'workbook', version, sheets }");
  return workbook;
}

/** Recompute every formula cell of the given workbook. `now` (ISO string) makes TODAY/NOW
 *  deterministic when supplied. */
export function recalc(input: unknown, opts: { now?: string } = {}): RecalcResponse {
  const workbook = parseWorkbook(input);
  const nowDate = opts.now ? new Date(opts.now) : undefined;
  const out = recalcWorkbook(workbook, nowDate ? { now: () => nowDate } : {});
  return { workbook, sheets: out.sheets, computed: out.computed, errors: out.errors };
}
