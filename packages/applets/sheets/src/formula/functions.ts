// First-party spreadsheet function library. Each function receives already-evaluated argument VALUES
// (scalars / matrices / errors) and a small EvalContext for date helpers. Pure (no DOM). Errors in
// inputs generally propagate; a few functions (IFERROR, ISERROR) deliberately catch them.

import {
  compareScalars,
  err,
  flatten,
  isErr,
  isMatrix,
  toBool,
  toNum,
  toStr,
  type ErrorValue,
  type FormulaValue,
  type Matrix,
  type Scalar,
} from "./values";

export interface EvalContext {
  /** Current date for TODAY/NOW (injectable for determinism/testing). */
  now: () => Date;
}

type Fn = (args: FormulaValue[], ctx: EvalContext) => FormulaValue;

// ── numeric helpers ─────────────────────────────────────────────────────────
function nums(args: FormulaValue[]): number[] | ErrorValue {
  const out: number[] = [];
  for (const a of args) {
    if (isErr(a)) return a;
    for (const s of flatten(a)) {
      // numeric-only collection (blank & text ignored, like Excel SUM over a range)
      if (typeof s === "number") out.push(s);
      else if (typeof s === "boolean") out.push(s ? 1 : 0);
      // strings/blank: ignored in aggregates over ranges
    }
  }
  return out;
}

/** Coerce a single argument to a number, propagating errors (for scalar-math funcs). */
function n1(v: FormulaValue): number | ErrorValue {
  if (isErr(v)) return v;
  const s = isMatrix(v) ? (flatten(v)[0] ?? null) : v;
  return toNum(s);
}

function firstScalar(v: FormulaValue): Scalar | ErrorValue {
  if (isErr(v)) return v;
  if (isMatrix(v)) return flatten(v)[0] ?? null;
  return v;
}

// ── date serial helpers (1899-12-30 epoch, Excel-compatible) ──────────────────
const EPOCH = Date.UTC(1899, 11, 30);
const DAY = 86_400_000;
export function dateToSerial(d: Date): number {
  return Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - EPOCH) / DAY);
}
function serialOf(y: number, m: number, d: number): number {
  // month is 1-based here
  return Math.floor((Date.UTC(y, m - 1, d) - EPOCH) / DAY);
}

export const FUNCTIONS: Record<string, Fn> = {
  // ── math / aggregates ──
  SUM: (a) => {
    const ns = nums(a);
    return isErr(ns) ? ns : ns.reduce((x, y) => x + y, 0);
  },
  AVERAGE: (a) => {
    const ns = nums(a);
    if (isErr(ns)) return ns;
    return ns.length ? ns.reduce((x, y) => x + y, 0) / ns.length : err("#DIV/0!");
  },
  COUNT: (a) => {
    let c = 0;
    for (const v of a) for (const s of flatten(v)) if (typeof s === "number") c++;
    return c;
  },
  COUNTA: (a) => {
    let c = 0;
    for (const v of a) for (const s of flatten(v)) if (s !== null && s !== "") c++;
    return c;
  },
  COUNTBLANK: (a) => {
    let c = 0;
    for (const v of a) for (const s of flatten(v)) if (s === null || s === "") c++;
    return c;
  },
  MIN: (a) => {
    const ns = nums(a);
    if (isErr(ns)) return ns;
    return ns.length ? Math.min(...ns) : 0;
  },
  MAX: (a) => {
    const ns = nums(a);
    if (isErr(ns)) return ns;
    return ns.length ? Math.max(...ns) : 0;
  },
  PRODUCT: (a) => {
    const ns = nums(a);
    if (isErr(ns)) return ns;
    return ns.reduce((x, y) => x * y, 1);
  },
  MEDIAN: (a) => {
    const ns = nums(a);
    if (isErr(ns)) return ns;
    if (!ns.length) return err("#NUM!");
    const sorted = [...ns].sort((x, y) => x - y);
    const m = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[m]! : (sorted[m - 1]! + sorted[m]!) / 2;
  },
  ROUND: (a) => {
    const v = n1(a[0] ?? 0);
    if (isErr(v)) return v;
    const d = n1(a[1] ?? 0);
    if (isErr(d)) return d;
    const f = 10 ** d;
    return Math.round(v * f) / f;
  },
  ROUNDUP: (a) => {
    const v = n1(a[0] ?? 0);
    if (isErr(v)) return v;
    const d = n1(a[1] ?? 0);
    if (isErr(d)) return d;
    const f = 10 ** d;
    return ((v < 0 ? -1 : 1) * Math.ceil(Math.abs(v) * f)) / f;
  },
  ROUNDDOWN: (a) => {
    const v = n1(a[0] ?? 0);
    if (isErr(v)) return v;
    const d = n1(a[1] ?? 0);
    if (isErr(d)) return d;
    const f = 10 ** d;
    return ((v < 0 ? -1 : 1) * Math.floor(Math.abs(v) * f)) / f;
  },
  ABS: (a) => unary(a, Math.abs),
  SQRT: (a) => unary(a, (x) => (x < 0 ? NaN : Math.sqrt(x))),
  POWER: (a) => binMath(a, (x, y) => x ** y),
  MOD: (a) => binMath(a, (x, y) => (y === 0 ? NaN : ((x % y) + y) % y)),
  INT: (a) => unary(a, Math.floor),
  CEILING: (a) => unary(a, Math.ceil),
  FLOOR: (a) => unary(a, Math.floor),
  EXP: (a) => unary(a, Math.exp),
  LN: (a) => unary(a, (x) => (x <= 0 ? NaN : Math.log(x))),
  LOG: (a) => {
    const v = n1(a[0] ?? 0);
    if (isErr(v)) return v;
    const base = a[1] === undefined ? 10 : n1(a[1]);
    if (isErr(base)) return base;
    return v <= 0 ? err("#NUM!") : Math.log(v) / Math.log(base);
  },
  PI: () => Math.PI,
  SIGN: (a) => unary(a, Math.sign),

  // ── logical ──
  IF: (a) => {
    const c = firstScalar(a[0] ?? false);
    if (isErr(c)) return c;
    const b = toBool(c);
    if (isErr(b)) return b;
    return b ? (a[1] ?? true) : (a[2] ?? false);
  },
  IFS: (a) => {
    for (let i = 0; i + 1 < a.length; i += 2) {
      const c = firstScalar(a[i]!);
      if (isErr(c)) return c;
      const b = toBool(c);
      if (isErr(b)) return b;
      if (b) return a[i + 1]!;
    }
    return err("#N/A");
  },
  AND: (a) => {
    for (const v of a)
      for (const s of flatten(v)) {
        const b = toBool(s);
        if (isErr(b)) return b;
        if (!b) return false;
      }
    return true;
  },
  OR: (a) => {
    for (const v of a)
      for (const s of flatten(v)) {
        const b = toBool(s);
        if (isErr(b)) return b;
        if (b) return true;
      }
    return false;
  },
  NOT: (a) => {
    const b = toBool((firstScalar(a[0] ?? false) as Scalar) ?? false);
    return isErr(b) ? b : !b;
  },
  XOR: (a) => {
    let count = 0;
    for (const v of a)
      for (const s of flatten(v)) {
        const b = toBool(s);
        if (isErr(b)) return b;
        if (b) count++;
      }
    return count % 2 === 1;
  },
  IFERROR: (a) => (isErr(a[0]) ? (a[1] ?? "") : (a[0] ?? "")),
  IFNA: (a) => (isErr(a[0]) && a[0].err === "#N/A" ? (a[1] ?? "") : (a[0] ?? "")),
  TRUE: () => true,
  FALSE: () => false,

  // ── is-tests ──
  ISBLANK: (a) => {
    const s = firstScalar(a[0] ?? null);
    return !isErr(s) && (s === null || s === "");
  },
  ISNUMBER: (a) => typeof firstScalar(a[0] ?? null) === "number",
  ISTEXT: (a) => typeof firstScalar(a[0] ?? null) === "string",
  ISLOGICAL: (a) => typeof firstScalar(a[0] ?? null) === "boolean",
  ISERROR: (a) => isErr(a[0]),
  ISERR: (a) => isErr(a[0]) && a[0].err !== "#N/A",
  ISNA: (a) => isErr(a[0]) && a[0].err === "#N/A",
  NA: () => err("#N/A"),

  // ── text ──
  CONCAT: (a) => concat(a),
  CONCATENATE: (a) => concat(a),
  LEN: (a) => {
    const s = firstScalar(a[0] ?? "");
    return isErr(s) ? s : toStr(s).length;
  },
  LEFT: (a) => textSlice(a, "left"),
  RIGHT: (a) => textSlice(a, "right"),
  MID: (a) => {
    const s = firstScalar(a[0] ?? "");
    if (isErr(s)) return s;
    const start = n1(a[1] ?? 1);
    if (isErr(start)) return start;
    const len = n1(a[2] ?? 0);
    if (isErr(len)) return len;
    return toStr(s).slice(Math.max(0, start - 1), Math.max(0, start - 1) + len);
  },
  LOWER: (a) => textMap(a, (s) => s.toLowerCase()),
  UPPER: (a) => textMap(a, (s) => s.toUpperCase()),
  TRIM: (a) => textMap(a, (s) => s.replace(/\s+/g, " ").trim()),
  PROPER: (a) => textMap(a, (s) => s.replace(/\b\w/g, (m) => m.toUpperCase())),
  TEXT: (a) => {
    const s = firstScalar(a[0] ?? "");
    return isErr(s) ? s : toStr(s);
  },
  VALUE: (a) => {
    const v = firstScalar(a[0] ?? "");
    return isErr(v) ? v : toNum(v as Scalar);
  },
  FIND: (a) => find(a, true),
  SEARCH: (a) => find(a, false),
  SUBSTITUTE: (a) => {
    const s = firstScalar(a[0] ?? "");
    if (isErr(s)) return s;
    const oldT = firstScalar(a[1] ?? "");
    if (isErr(oldT)) return oldT;
    const newT = firstScalar(a[2] ?? "");
    if (isErr(newT)) return newT;
    return toStr(s).split(toStr(oldT)).join(toStr(newT));
  },
  REPT: (a) => {
    const s = firstScalar(a[0] ?? "");
    if (isErr(s)) return s;
    const c = n1(a[1] ?? 0);
    if (isErr(c)) return c;
    return c < 0 ? err("#VALUE!") : toStr(s).repeat(Math.floor(c));
  },

  // ── lookup / reference ──
  VLOOKUP: (a) => vlookup(a),
  HLOOKUP: (a) => hlookup(a),
  INDEX: (a) => index(a),
  MATCH: (a) => match(a),
  ROWS: (a) => {
    const m = a[0];
    return isMatrix(m) ? m.length : 1;
  },
  COLUMNS: (a) => {
    const m = a[0];
    return isMatrix(m) ? (m[0]?.length ?? 0) : 1;
  },

  // ── conditional aggregates ──
  SUMIF: (a) => condAgg(a, "sum"),
  COUNTIF: (a) => countif(a),
  AVERAGEIF: (a) => condAgg(a, "avg"),

  // ── date / time ──
  DATE: (a) => {
    const y = n1(a[0] ?? 0);
    if (isErr(y)) return y;
    const m = n1(a[1] ?? 1);
    if (isErr(m)) return m;
    const d = n1(a[2] ?? 1);
    if (isErr(d)) return d;
    return serialOf(y, m, d);
  },
  TODAY: (_a, ctx) => dateToSerial(ctx.now()),
  NOW: (_a, ctx) => {
    const d = ctx.now();
    return dateToSerial(d) + (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400;
  },
  YEAR: (a, ctx) => datePart(a, ctx, "y"),
  MONTH: (a, ctx) => datePart(a, ctx, "m"),
  DAY: (a, ctx) => datePart(a, ctx, "d"),
};

// ── helper implementations ───────────────────────────────────────────────────
function unary(a: FormulaValue[], f: (x: number) => number): FormulaValue {
  const v = n1(a[0] ?? 0);
  if (isErr(v)) return v;
  const r = f(v);
  return Number.isNaN(r) ? err("#NUM!") : r;
}
function binMath(a: FormulaValue[], f: (x: number, y: number) => number): FormulaValue {
  const x = n1(a[0] ?? 0);
  if (isErr(x)) return x;
  const y = n1(a[1] ?? 0);
  if (isErr(y)) return y;
  const r = f(x, y);
  return Number.isNaN(r) ? err("#NUM!") : !Number.isFinite(r) ? err("#DIV/0!") : r;
}
function concat(a: FormulaValue[]): FormulaValue {
  let out = "";
  for (const v of a) {
    if (isErr(v)) return v;
    for (const s of flatten(v)) out += toStr(s);
  }
  return out;
}
function textMap(a: FormulaValue[], f: (s: string) => string): FormulaValue {
  const s = firstScalar(a[0] ?? "");
  return isErr(s) ? s : f(toStr(s));
}
function textSlice(a: FormulaValue[], side: "left" | "right"): FormulaValue {
  const s = firstScalar(a[0] ?? "");
  if (isErr(s)) return s;
  const nRaw = a[1] === undefined ? 1 : n1(a[1]);
  if (isErr(nRaw)) return nRaw;
  const str = toStr(s);
  const n = Math.max(0, Math.floor(nRaw));
  return side === "left" ? str.slice(0, n) : str.slice(str.length - n);
}
function find(a: FormulaValue[], caseSensitive: boolean): FormulaValue {
  const needle = firstScalar(a[0] ?? "");
  if (isErr(needle)) return needle;
  const hay = firstScalar(a[1] ?? "");
  if (isErr(hay)) return hay;
  const startRaw = a[2] === undefined ? 1 : n1(a[2]);
  if (isErr(startRaw)) return startRaw;
  let h = toStr(hay);
  let nd = toStr(needle);
  if (!caseSensitive) {
    h = h.toLowerCase();
    nd = nd.toLowerCase();
  }
  const idx = h.indexOf(nd, Math.max(0, startRaw - 1));
  return idx < 0 ? err("#VALUE!") : idx + 1;
}

function vlookup(a: FormulaValue[]): FormulaValue {
  const key = firstScalar(a[0] ?? null);
  if (isErr(key)) return key;
  const table = a[1];
  if (isErr(table)) return table;
  if (!isMatrix(table)) return err("#VALUE!");
  const colIdx = n1(a[2] ?? 1);
  if (isErr(colIdx)) return colIdx;
  const exact = a[3] === undefined ? true : !truthy(a[3]); // 4th arg: range_lookup (FALSE=exact)
  const col = Math.floor(colIdx) - 1;
  let best: Scalar[] | null = null;
  for (const row of table as Matrix) {
    const cmp = compareScalars(row[0] ?? null, key as Scalar);
    if (exact) {
      if (cmp === 0) return row[col] ?? null;
    } else {
      if (cmp <= 0) best = row;
      else break;
    }
  }
  if (!exact && best) return best[col] ?? null;
  return err("#N/A");
}
function hlookup(a: FormulaValue[]): FormulaValue {
  const key = firstScalar(a[0] ?? null);
  if (isErr(key)) return key;
  const table = a[1];
  if (!isMatrix(table)) return err("#VALUE!");
  const rowIdx = n1(a[2] ?? 1);
  if (isErr(rowIdx)) return rowIdx;
  const r = Math.floor(rowIdx) - 1;
  const header = (table as Matrix)[0] ?? [];
  for (let c = 0; c < header.length; c++) {
    if (compareScalars(header[c] ?? null, key as Scalar) === 0) {
      return (table as Matrix)[r]?.[c] ?? null;
    }
  }
  return err("#N/A");
}
function index(a: FormulaValue[]): FormulaValue {
  const m = a[0];
  if (isErr(m)) return m;
  const matrix: Matrix = isMatrix(m) ? m : [[m as Scalar]];
  const rowN = n1(a[1] ?? 1);
  if (isErr(rowN)) return rowN;
  const colN = a[2] === undefined ? 1 : n1(a[2]);
  if (isErr(colN)) return colN;
  // INDEX over a single row/col: a 0 means "the whole row/col"; we keep it simple → pick the cell.
  if (matrix.length === 1 && a[2] === undefined) {
    return matrix[0]?.[Math.floor(rowN) - 1] ?? err("#REF!");
  }
  if (matrix[0]?.length === 1 && a[2] === undefined) {
    return matrix[Math.floor(rowN) - 1]?.[0] ?? err("#REF!");
  }
  const cell = matrix[Math.floor(rowN) - 1]?.[Math.floor(colN) - 1];
  return cell === undefined ? err("#REF!") : cell;
}
function match(a: FormulaValue[]): FormulaValue {
  const key = firstScalar(a[0] ?? null);
  if (isErr(key)) return key;
  const arr = a[1];
  if (!isMatrix(arr)) return err("#N/A");
  const flat = flatten(arr);
  const typeRaw = a[2] === undefined ? 1 : n1(a[2]);
  if (isErr(typeRaw)) return typeRaw;
  const mtype = Math.sign(typeRaw);
  if (mtype === 0) {
    for (let i = 0; i < flat.length; i++)
      if (compareScalars(flat[i]!, key as Scalar) === 0) return i + 1;
    return err("#N/A");
  }
  // approximate: largest ≤ key (1) or smallest ≥ key (-1), assuming sorted.
  let result = -1;
  for (let i = 0; i < flat.length; i++) {
    const cmp = compareScalars(flat[i]!, key as Scalar);
    if (mtype === 1 && cmp <= 0) result = i;
    if (mtype === -1 && cmp >= 0) result = i;
  }
  return result < 0 ? err("#N/A") : result + 1;
}

function truthy(v: FormulaValue): boolean {
  if (isErr(v) || isMatrix(v)) return false;
  const b = toBool(v);
  return !isErr(b) && b;
}

// ── conditional aggregates: criteria like ">5", "<=3", "apple", "*x*" ──
function matchCriteria(value: Scalar, criteria: Scalar): boolean {
  const c = toStr(criteria).trim();
  const m = /^(<=|>=|<>|=|<|>)(.*)$/.exec(c);
  if (m) {
    const op = m[1]!;
    const rhsRaw = m[2]!.trim();
    const rhsNum = Number(rhsRaw);
    const lhsNum = typeof value === "number" ? value : Number(value);
    const numeric = !Number.isNaN(rhsNum) && !Number.isNaN(lhsNum);
    if (numeric) {
      switch (op) {
        case "<":
          return lhsNum < rhsNum;
        case ">":
          return lhsNum > rhsNum;
        case "<=":
          return lhsNum <= rhsNum;
        case ">=":
          return lhsNum >= rhsNum;
        case "<>":
          return lhsNum !== rhsNum;
        default:
          return lhsNum === rhsNum;
      }
    }
    const cmp = compareScalars(value, rhsRaw);
    switch (op) {
      case "<>":
        return cmp !== 0;
      case "=":
        return cmp === 0;
      default:
        return false;
    }
  }
  // wildcard / plain equality (case-insensitive)
  if (c.includes("*") || c.includes("?")) {
    const re = new RegExp(
      "^" +
        c
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replace(/\*/g, ".*")
          .replace(/\?/g, ".") +
        "$",
      "i",
    );
    return re.test(toStr(value));
  }
  return compareScalars(value, criteria) === 0;
}
function countif(a: FormulaValue[]): FormulaValue {
  const range = a[0];
  const criteria = firstScalar(a[1] ?? "");
  if (isErr(criteria)) return criteria;
  let c = 0;
  for (const s of flatten(range ?? null)) if (matchCriteria(s, criteria as Scalar)) c++;
  return c;
}
function condAgg(a: FormulaValue[], op: "sum" | "avg"): FormulaValue {
  const range = flatten(a[0] ?? null);
  const criteria = firstScalar(a[1] ?? "");
  if (isErr(criteria)) return criteria;
  // optional sum_range (3rd arg) — else aggregate the criteria range itself.
  const sumRange = a[2] !== undefined ? flatten(a[2]) : range;
  let total = 0;
  let count = 0;
  for (let i = 0; i < range.length; i++) {
    if (matchCriteria(range[i]!, criteria as Scalar)) {
      const v = sumRange[i];
      if (typeof v === "number") {
        total += v;
        count++;
      } else if (typeof v === "boolean") {
        total += v ? 1 : 0;
        count++;
      }
    }
  }
  if (op === "avg") return count ? total / count : err("#DIV/0!");
  return total;
}

function datePart(a: FormulaValue[], _ctx: EvalContext, part: "y" | "m" | "d"): FormulaValue {
  const v = n1(a[0] ?? 0);
  if (isErr(v)) return v;
  const ms = EPOCH + Math.floor(v) * DAY;
  const d = new Date(ms);
  return part === "y" ? d.getUTCFullYear() : part === "m" ? d.getUTCMonth() + 1 : d.getUTCDate();
}
