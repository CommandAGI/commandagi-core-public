// A tiny, safe arithmetic evaluator for `.geoformula.tsx` files — supports + - * / , parentheses, numbers, and
// named inputs (resolved to per-entity values). No `eval`/`Function`: a hand-written tokenizer +
// shunting-yard to RPN, evaluated per entity. Derived quantities (ratios, differences) become layers.

import type { EntityValue } from "./layers";
import type { FormulaData } from "./schemas";

type Token =
  | { t: "num"; v: number }
  | { t: "id"; v: string }
  | { t: "op"; v: string }
  | { t: "paren"; v: "(" | ")" };

function tokenize(expr: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const c = expr[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (c === "(" || c === ")") {
      out.push({ t: "paren", v: c });
      i++;
      continue;
    }
    if ("+-*/".includes(c)) {
      out.push({ t: "op", v: c });
      i++;
      continue;
    }
    if (/[0-9.]/.test(c)) {
      let j = i;
      while (j < expr.length && /[0-9.]/.test(expr[j]!)) j++;
      out.push({ t: "num", v: parseFloat(expr.slice(i, j)) });
      i = j;
      continue;
    }
    if (/[a-zA-Z_]/.test(c)) {
      let j = i;
      while (j < expr.length && /[a-zA-Z0-9_]/.test(expr[j]!)) j++;
      out.push({ t: "id", v: expr.slice(i, j) });
      i = j;
      continue;
    }
    throw new Error(`Unexpected character "${c}" in formula`);
  }
  return out;
}

const PREC: Record<string, number> = { "+": 1, "-": 1, "*": 2, "/": 2 };

function toRpn(tokens: Token[]): Token[] {
  const out: Token[] = [];
  const ops: Token[] = [];
  for (const tk of tokens) {
    if (tk.t === "num" || tk.t === "id") out.push(tk);
    else if (tk.t === "op") {
      while (ops.length) {
        const top = ops[ops.length - 1]!;
        if (top.t === "op" && PREC[top.v]! >= PREC[tk.v]!) out.push(ops.pop()!);
        else break;
      }
      ops.push(tk);
    } else if (tk.v === "(") ops.push(tk);
    else {
      while (ops.length && !(ops[ops.length - 1]!.t === "paren")) out.push(ops.pop()!);
      ops.pop(); // discard "("
    }
  }
  while (ops.length) out.push(ops.pop()!);
  return out;
}

/** Compile a formula expression to a function of a variable-resolver. Parsed once, evaluated per entity. */
export function compileFormula(expression: string): (vars: Record<string, number>) => number {
  const rpn = toRpn(tokenize(expression));
  return (vars) => {
    const stack: number[] = [];
    for (const tk of rpn) {
      if (tk.t === "num") stack.push(tk.v);
      else if (tk.t === "id") stack.push(vars[tk.v] ?? NaN);
      else if (tk.t === "op") {
        const b = stack.pop()!;
        const a = stack.pop()!;
        stack.push(tk.v === "+" ? a + b : tk.v === "-" ? a - b : tk.v === "*" ? a * b : a / b);
      }
    }
    return stack[0] ?? NaN;
  };
}

/** Evaluate a formula to per-entity values given each input's already-resolved values. Only entities
 *  present in every input are emitted (missing → skipped, honouring `missingValue`). */
export function evalFormula(
  formula: FormulaData,
  inputs: Record<string, Map<string, EntityValue>>,
): Map<string, EntityValue> {
  const fn = compileFormula(formula.expression);
  const names = Object.keys(formula.inputs);
  const out = new Map<string, EntityValue>();
  const first = names[0] ? inputs[names[0]] : undefined;
  if (!first) return out;
  for (const entity of first.keys()) {
    const vars: Record<string, number> = {};
    let ok = true;
    for (const n of names) {
      const v = inputs[n]?.get(entity);
      if (v === undefined) {
        ok = false;
        break;
      }
      vars[n] = v.value;
    }
    if (!ok && formula.missingValue !== "zero") continue;
    const value = fn(vars);
    if (Number.isFinite(value)) out.set(entity, { value, quality: "estimated" });
  }
  return out;
}
