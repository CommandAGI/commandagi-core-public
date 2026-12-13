// Formula engine: evaluate a grid sheet's cells (literals + formulas) into displayed values, over a
// dependency graph with cycle detection. First-party, dependency-free. Cross-sheet refs (`Sheet2!A1`)
// resolve through the workbook's grid sheets. Memoized per-evaluation pass.
//
// The engine is intentionally a pure function of (workbook snapshot) → (computed values). It is the
// ONE isomorphic recalc core: the browser Sheet editor and the headless sheets-eval service both drive
// it, so a formula evaluates to the same value everywhere (no diverging dialect).

import { colName, parseRef, isGrid } from "../document";
import type { GridSheet, Workbook, CellValue } from "../types";
import type { Node } from "./ast";
import { parse, ParseError } from "./parser";
import { FUNCTIONS, type EvalContext } from "./functions";
import {
  compareScalars,
  err,
  flatten,
  isErr,
  isMatrix,
  toNum,
  toStr,
  type ErrorValue,
  type FormulaValue,
  type Matrix,
  type Scalar,
} from "./values";

/** A cell's computed value plus (when a formula errored) the error code for display. */
export interface ComputedCell {
  value: Scalar;
  error?: string;
}

/** key: `${sheetName}!${A1}` (sheet name lowercased) → computed scalar/error. */
export type ComputedMap = Map<string, ComputedCell>;

export interface ComputeOptions {
  now?: () => Date;
}

// ── public API ────────────────────────────────────────────────────────────────

/** Compute every formula cell across all grid sheets of a workbook. Returns a map keyed by
 *  `sheetname!A1` (lowercased sheet name) for the cells that are formulas. */
export function computeWorkbook(wb: Workbook, opts: ComputeOptions = {}): ComputedMap {
  const ctx = makeCtx(wb, opts);
  const out: ComputedMap = new Map();
  for (const sheet of wb.sheets) {
    if (!isGrid(sheet)) continue;
    for (const ref of Object.keys(sheet.cells)) {
      const cell = sheet.cells[ref]!;
      if (cell.f && cell.f.startsWith("=")) {
        const key = cellKey(sheet.name, ref);
        const v = ctx.resolveCell(sheet.name, ref);
        out.set(key, toComputed(v));
      }
    }
  }
  return out;
}

/** Evaluate a single formula string in the context of a workbook + the sheet it lives on. */
export function evaluateFormula(
  formula: string,
  wb: Workbook,
  sheetName: string,
  opts: ComputeOptions = {},
): ComputedCell {
  const ctx = makeCtx(wb, opts);
  const src = formula.startsWith("=") ? formula.slice(1) : formula;
  try {
    const ast = parse(src);
    return toComputed(ctx.evalNode(ast, sheetName));
  } catch (e) {
    return { value: e instanceof ParseError ? "#ERROR!" : "#ERROR!", error: "#ERROR!" };
  }
}

// ── internals ───────────────────────────────────────────────────────────────

interface Ctx {
  evalNode: (node: Node, sheetName: string) => FormulaValue;
  resolveCell: (sheetName: string, ref: string) => FormulaValue;
}

function makeCtx(wb: Workbook, opts: ComputeOptions): Ctx {
  const fnCtx: EvalContext = { now: opts.now ?? (() => new Date()) };
  const gridByName = new Map<string, GridSheet>();
  for (const s of wb.sheets) if (isGrid(s)) gridByName.set(s.name.toLowerCase(), s);

  // memo of computed cell values + visiting set for cycle detection (keys: sheet!ref lowercased).
  const memo = new Map<string, FormulaValue>();
  const visiting = new Set<string>();

  function gridFor(name: string): GridSheet | undefined {
    return gridByName.get(name.toLowerCase());
  }

  /** Split a possibly sheet-qualified ref into [sheetName, localRef]. */
  function splitQualified(ref: string, defaultSheet: string): [string, string] {
    const bang = ref.lastIndexOf("!");
    if (bang < 0) return [defaultSheet, ref.replace(/\$/g, "")];
    let sheet = ref.slice(0, bang);
    if (sheet.startsWith("'") && sheet.endsWith("'")) sheet = sheet.slice(1, -1);
    return [sheet, ref.slice(bang + 1).replace(/\$/g, "")];
  }

  function resolveCell(sheetName: string, localRef: string): FormulaValue {
    const key = cellKey(sheetName, localRef);
    if (memo.has(key)) return memo.get(key)!;
    if (visiting.has(key)) return err("#CYCLE!");
    const grid = gridFor(sheetName);
    if (!grid) return err("#REF!");
    const cell = grid.cells[localRef];
    if (!cell) return null;
    if (!(cell.f && cell.f.startsWith("="))) {
      const v: FormulaValue = cell.v ?? null;
      memo.set(key, v);
      return v;
    }
    visiting.add(key);
    let result: FormulaValue;
    try {
      const ast = parse(cell.f.slice(1));
      result = evalNode(ast, sheetName);
    } catch {
      result = err("#ERROR!");
    } finally {
      visiting.delete(key);
    }
    memo.set(key, result);
    return result;
  }

  function evalRange(qualified: string, defaultSheet: string): FormulaValue {
    const bang = qualified.lastIndexOf("!");
    let sheet = defaultSheet;
    let rangePart = qualified;
    if (bang >= 0) {
      sheet = qualified.slice(0, bang).replace(/^'|'$/g, "");
      rangePart = qualified.slice(bang + 1);
    }
    rangePart = rangePart.replace(/\$/g, "");
    const [a, b] = rangePart.split(":");
    const pa = parseRef(a!);
    const pb = parseRef(b!);
    if (!pa || !pb) return err("#REF!");
    const r0 = Math.min(pa.row, pb.row);
    const r1 = Math.max(pa.row, pb.row);
    const c0 = Math.min(pa.col, pb.col);
    const c1 = Math.max(pa.col, pb.col);
    const matrix: Matrix = [];
    for (let r = r0; r <= r1; r++) {
      const row: Scalar[] = [];
      for (let c = c0; c <= c1; c++) {
        const local = `${colName(c)}${r + 1}`;
        const v = resolveCell(sheet, local);
        row.push(isErr(v) ? v.err : isMatrix(v) ? (flatten(v)[0] ?? null) : v);
      }
      matrix.push(row);
    }
    return matrix;
  }

  function evalNode(node: Node, sheetName: string): FormulaValue {
    switch (node.type) {
      case "num":
        return node.value;
      case "str":
        return node.value;
      case "bool":
        return node.value;
      case "name": {
        const u = node.name.toUpperCase();
        if (u === "TRUE") return true;
        if (u === "FALSE") return false;
        return err("#NAME?");
      }
      case "ref": {
        const [sheet, local] = splitQualified(node.ref, sheetName);
        const v = resolveCell(sheet, local);
        return v;
      }
      case "range":
        return evalRange(node.range, sheetName);
      case "unary": {
        if (node.op === "%") {
          const v = num(evalNode(node.operand, sheetName));
          return isErr(v) ? v : v / 100;
        }
        const v = num(evalNode(node.operand, sheetName));
        if (isErr(v)) return v;
        return node.op === "-" ? -v : v;
      }
      case "binary":
        return evalBinary(node, sheetName);
      case "call": {
        const fn = FUNCTIONS[node.name];
        if (!fn) return err("#NAME?");
        const args = node.args.map((a) => evalNode(a, sheetName));
        return fn(args, fnCtx);
      }
    }
  }

  function evalBinary(node: Node & { type: "binary" }, sheetName: string): FormulaValue {
    const op = node.op;
    const l = scalarize(evalNode(node.left, sheetName));
    const r = scalarize(evalNode(node.right, sheetName));
    if (isErr(l)) return l;
    if (isErr(r)) return r;
    if (op === "&") return toStr(l) + toStr(r);
    if (["=", "<>", "<", ">", "<=", ">="].includes(op)) {
      const cmp = compareScalars(l, r);
      switch (op) {
        case "=":
          return cmp === 0;
        case "<>":
          return cmp !== 0;
        case "<":
          return cmp < 0;
        case ">":
          return cmp > 0;
        case "<=":
          return cmp <= 0;
        case ">=":
          return cmp >= 0;
      }
    }
    const ln = toNum(l);
    if (isErr(ln)) return ln;
    const rn = toNum(r);
    if (isErr(rn)) return rn;
    switch (op) {
      case "+":
        return ln + rn;
      case "-":
        return ln - rn;
      case "*":
        return ln * rn;
      case "/":
        return rn === 0 ? err("#DIV/0!") : ln / rn;
      case "^": {
        const p = ln ** rn;
        return Number.isNaN(p) ? err("#NUM!") : p;
      }
    }
    return err("#VALUE!");
  }

  return { evalNode, resolveCell };
}

// ── value helpers used by the ctx ─────────────────────────────────────────────
function num(v: FormulaValue): number | ErrorValue {
  const s = scalarize(v);
  if (isErr(s)) return s;
  return toNum(s);
}
function scalarize(v: FormulaValue): Scalar | ErrorValue {
  if (isErr(v)) return v;
  if (isMatrix(v)) return flatten(v)[0] ?? null;
  return v;
}
function toComputed(v: FormulaValue): ComputedCell {
  if (isErr(v)) return { value: v.err, error: v.err };
  if (isMatrix(v)) {
    const first = flatten(v)[0] ?? null;
    return { value: first };
  }
  return { value: v };
}

export function cellKey(sheetName: string, ref: string): string {
  return `${sheetName.toLowerCase()}!${ref.replace(/\$/g, "")}`;
}

// Re-export the display coercion for grid renderers.
export function displayValue(raw: CellValue, computed: ComputedCell | undefined): string {
  if (computed) {
    if (computed.value === null) return "";
    return formatScalar(computed.value);
  }
  if (raw === null || raw === undefined) return "";
  return formatScalar(raw);
}

function formatScalar(v: Scalar): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return String(v);
    return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e10) / 1e10);
  }
  return v;
}
