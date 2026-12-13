// Formula value model + coercions. A formula evaluates to a FormulaValue: a scalar, an error, or a
// 2D array (a range materializes to a matrix; most functions flatten it). Errors propagate Excel-style.

export type FErr =
  | "#DIV/0!"
  | "#VALUE!"
  | "#REF!"
  | "#NAME?"
  | "#N/A"
  | "#NUM!"
  | "#CYCLE!"
  | "#ERROR!";

export interface ErrorValue {
  err: FErr;
}
export type Scalar = number | string | boolean | null;
/** A 2D array of scalars (a materialized range). */
export type Matrix = Scalar[][];
export type FormulaValue = Scalar | ErrorValue | Matrix;

export const isErr = (v: unknown): v is ErrorValue =>
  !!v && typeof v === "object" && !Array.isArray(v) && typeof (v as ErrorValue).err === "string";
export const isMatrix = (v: unknown): v is Matrix => Array.isArray(v);
export const err = (e: FErr): ErrorValue => ({ err: e });

/** Flatten a value (scalar or matrix) to a list of scalars, row-major. */
export function flatten(v: FormulaValue): Scalar[] {
  if (isErr(v)) return [];
  if (isMatrix(v)) {
    const out: Scalar[] = [];
    for (const row of v) for (const c of row) out.push(c);
    return out;
  }
  return [v];
}

/** Coerce to a number; empty/blank → 0; non-numeric string → #VALUE!. */
export function toNum(v: Scalar): number | ErrorValue {
  if (v === null || v === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const n = Number(String(v).trim());
  if (Number.isNaN(n)) return err("#VALUE!");
  return n;
}

export function toStr(v: Scalar): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return String(v);
}

export function toBool(v: Scalar): boolean | ErrorValue {
  if (typeof v === "boolean") return v;
  if (v === null || v === "") return false;
  if (typeof v === "number") return v !== 0;
  const s = String(v).trim().toUpperCase();
  if (s === "TRUE") return true;
  if (s === "FALSE") return false;
  const n = Number(s);
  if (!Number.isNaN(n)) return n !== 0;
  return err("#VALUE!");
}

export function compareScalars(a: Scalar, b: Scalar): number {
  // numbers compare numerically; otherwise string-compare (case-insensitive, Excel-like).
  const an = typeof a === "number" ? a : null;
  const bn = typeof b === "number" ? b : null;
  if (an !== null && bn !== null) return an < bn ? -1 : an > bn ? 1 : 0;
  if (typeof a === "boolean" || typeof b === "boolean") {
    const av = a === true ? 1 : a === false ? 0 : a;
    const bv = b === true ? 1 : b === false ? 0 : b;
    return compareScalars(av as Scalar, bv as Scalar);
  }
  const as = toStr(a).toLowerCase();
  const bs = toStr(b).toLowerCase();
  return as < bs ? -1 : as > bs ? 1 : 0;
}
