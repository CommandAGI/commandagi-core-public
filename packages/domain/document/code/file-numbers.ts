// THE NUMBERS A FILE WRITES, TRACED TO THE ELEMENTS THEY SET (docs/formats.md § a feature a shared helper makes). A
// product's CAD computes its parts in its own functions (UpperBody-001's `Arm.3d.tsx`: `holdCase(P, F, c)` called for
// three parts, a loop over trees `place(…)` computes). An edit of a number of such a part is written into the one
// literal of the file that alone sets it.
//
//   scan        `fileNumbers` lists each number literal of a `.tsx` / `.jsx` file (sucrase's tokenizer, as `scanJsx`),
//               but not a type, an object's key, an index (`a[0]`), an operand of `%` or a bitwise operator, or an
//               argument of a method that takes a position or a count (`.slice(0, 6)`): moving those changes what is
//               made, not a size;
//   instrument  `numberEdits` writes each as `__commandagiN[i]` (same lines), read from one table the run may move;
//   probe       the run (`./number-probe.ts`, inside the sandbox) runs the file again with groups of the numbers moved
//               and records which element props each moves and at what rate;
//   place       `./helper-calls.ts` `helperSource` turns that record into feeds the editor writes with.
//
// PURE: text in, data out.

/// <reference path="./virtual.d.ts" />
import { parse } from "sucrase/dist/parser/index.js";
import { TokenType as tt } from "sucrase/dist/parser/tokenizer/types.js";
import { lineColumn } from "./jsx-source.js";
import { HELPER_MODULE } from "./helper-record.js";

/** A number literal of the file: its place, and its value. */
export interface FileNumber {
  index: number;
  start: number;
  end: number;
  line: number;
  value: number;
}

/** Methods whose arguments are a position, a count or a precision: a moved one changes what is made. */
const COUNTS = new Set(["slice", "at", "substring", "substr", "splice", "toFixed", "toPrecision", "padStart", "padEnd", "charAt", "charCodeAt", "codePointAt", "repeat", "flat", "fill", "Array", "keys", "from", "length"]);
const BITWISE = new Set<number>([tt.modulo, tt.bitwiseOR, tt.bitwiseXOR, tt.bitwiseAND, tt.bitShiftL, tt.bitShiftR]);
/** Tokens an expression can end with: a `-` after one subtracts, and a `-` after anything else is a sign. */
const ENDS_VALUE = new Set<number>([tt.name, tt.num, tt.bigint, tt.decimal, tt.string, tt.parenR, tt.bracketR, tt.braceR, tt.backQuote, tt._this, tt._super, tt._true, tt._false, tt._null, tt.incDec]);

/** Every number literal of a `.tsx` / `.jsx` file the trace moves, in source order. A file sucrase cannot parse has none. */
export function fileNumbers(source: string, typescript = true): FileNumber[] {
  let tokens: { type: number; start: number; end: number; isType?: boolean }[];
  try {
    tokens = parse(source, true, typescript, false).tokens;
  } catch {
    return [];
  }
  const out: FileNumber[] = [];
  // The callee of each `(` open now (a name before it), so an argument of `.slice(…)` is known.
  const calls: (string | null)[] = [];
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k]!;
    if (t.type === tt.parenL) {
      const before = tokens[k - 1];
      calls.push(before?.type === tt.name ? source.slice(before.start, before.end) : null);
      continue;
    }
    if (t.type === tt.parenR) {
      calls.pop();
      continue;
    }
    if (t.type !== tt.num || t.isType) continue;
    const prev = tokens[k - 1], next = tokens[k + 1];
    // An object's key, `{ 0: x }`.
    if ((prev?.type === tt.braceL || prev?.type === tt.comma) && next?.type === tt.colon) continue;
    // An index, `a[0]`, `a?.[0]`.
    if (prev?.type === tt.bracketL && next?.type === tt.bracketR) {
      const before = tokens[k - 2]?.type;
      if (before === tt.name || before === tt.parenR || before === tt.bracketR || before === tt.questionDot || before === tt.string) continue;
    }
    if ((prev && BITWISE.has(prev.type)) || (next && BITWISE.has(next.type))) continue;
    const callee = calls.at(-1);
    if (callee && COUNTS.has(callee) && (prev?.type === tt.parenL || prev?.type === tt.comma)) continue;
    const text = source.slice(t.start, t.end).replace(/_/g, "");
    const size = Number(text);
    if (!Number.isFinite(size) || /n$/.test(text)) continue;
    // A sign belongs to its number. A number an edit takes past zero (`x - 5` to `x - -3`) is then still one number at
    // the same place, and the file's trace still holds.
    const signed = prev?.type === tt.minus && !(tokens[k - 2] && ENDS_VALUE.has(tokens[k - 2]!.type));
    const start = signed ? prev!.start : t.start;
    out.push({ index: out.length, start, end: t.end, line: lineColumn(source, start).line, value: signed ? -size : size });
  }
  return out;
}

/** The name the instrumented file reads its numbers from. */
const TABLE = "__commandagiN";

/** The edits that read each number from the run's table (`numbers` of `HELPER_MODULE`), same lines. */
export function numberEdits(numbers: readonly FileNumber[]): { start: number; end: number; text: string }[] {
  if (!numbers.length) return [];
  return [
    { start: 0, end: 0, text: `import { numbers as __commandagiNumbers } from "${HELPER_MODULE}"; const ${TABLE} = __commandagiNumbers(${JSON.stringify(numbers.map((n) => n.value))}); ` },
    ...numbers.map((n) => ({ start: n.start, end: n.end, text: `${TABLE}[${n.index}]` })),
  ];
}
