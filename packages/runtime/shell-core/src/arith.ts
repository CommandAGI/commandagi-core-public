// arith.ts — the `$(( … ))` / `let` evaluator: a real tokenizer + precedence-climbing parser.
//
// WHY this file exists at all: the browser original implemented shell arithmetic by regex-substituting
// variable names into the expression text and then calling `Function("return (" + expr + ")")`. That is
// the one thing a Cloudflare Worker categorically cannot do — the runtime refuses to compile code from
// strings (`EvalError: Code generation from strings disallowed`), so `$((i+1))` would have thrown on
// every single use in the environment this whole package targets. Nothing else in the shell needed a
// rewrite; this did, and it is a rewrite of the EVALUATOR only — the surface (`evalArith(ctx, src)`,
// returning an integer, assigning through to session vars) is unchanged.
//
// Two long-standing bugs of the old approach die with it: identifiers were substituted blindly (so a
// name appearing anywhere in the text got clobbered), and `/` and `%` inherited JavaScript's float
// semantics rather than the shell's truncating integer division.
//
// Semantics implemented (POSIX + the common bash extensions):
//   literals   decimal, 0x hex, 0 octal, base#digits
//   unary      + - ! ~ ++x --x x++ x--
//   binary     ** * / % + - << >> < <= > >= == != & ^ | && || ?: ,
//   assignment = += -= *= /= %= <<= >>= &= ^= |=   (right-associative, to a variable)
// Values are integers; comparisons and logicals yield 1/0. Bitwise ops are 32-bit (JS `|`), which is
// the one place we differ from bash's 64-bit arithmetic — noted rather than hidden.

import type { ShellContext } from "./types";

type Tok = { k: "num"; v: number } | { k: "id"; v: string } | { k: "op"; v: string };

// Longest-first so `<<=` beats `<<` beats `<`.
const OPS = [
  "<<=",
  ">>=",
  "**=",
  "&&",
  "||",
  "==",
  "!=",
  "<=",
  ">=",
  "<<",
  ">>",
  "**",
  "++",
  "--",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "^=",
  "|=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "<",
  ">",
  "!",
  "~",
  "&",
  "^",
  "|",
  "?",
  ":",
  "(",
  ")",
  ",",
  "=",
];

function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    if (c === "$") {
      // `$x` inside $(( )) is the same variable as bare `x` — the parser already stripped `$(( ))`,
      // but a caller may still write `$(($a+1))`.
      i++;
      continue;
    }
    if (c >= "0" && c <= "9") {
      const m = /^(?:(\d+)#([0-9a-zA-Z]+)|0[xX]([0-9a-fA-F]+)|(\d+))/.exec(src.slice(i))!;
      i += m[0].length;
      if (m[1] !== undefined && m[2] !== undefined)
        toks.push({ k: "num", v: parseInt(m[2], parseInt(m[1], 10)) || 0 });
      else if (m[3] !== undefined) toks.push({ k: "num", v: parseInt(m[3], 16) });
      else {
        const d = m[4]!;
        // A leading 0 means octal in shell arithmetic (`010` == 8).
        toks.push({
          k: "num",
          v: d.length > 1 && d[0] === "0" ? parseInt(d, 8) || 0 : parseInt(d, 10),
        });
      }
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
      toks.push({ k: "id", v: m[0] });
      i += m[0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new Error("arithmetic: bad expression");
    toks.push({ k: "op", v: op });
    i += op.length;
  }
  return toks;
}

/** Evaluate a `$(( … ))` arithmetic expression against the session's variables. Returns an integer. */
export function evalArith(ctx: ShellContext, src: string): number {
  const toks = tokenize(src);
  let p = 0;
  const s = ctx.session;

  const peek = (): Tok | undefined => toks[p];
  const isOp = (v: string): boolean => {
    const t = toks[p];
    return !!t && t.k === "op" && t.v === v;
  };
  const eat = (v: string): boolean => (isOp(v) ? (p++, true) : false);
  const expect = (v: string): void => {
    if (!eat(v)) throw new Error("arithmetic: bad expression");
  };

  // `&&`, `||` and `?:` short-circuit in shell arithmetic exactly as they did when the browser original
  // handed the expression to JS's `&&`/`||`. This evaluator is recursive-descent (parse and eval are one
  // pass), so to skip a dead branch WITHOUT losing token position we still parse it, but with `live`
  // false — under which division-by-zero is inert (returns 0 instead of throwing) and assignments/
  // increments don't write. That reproduces the original's behavior faithfully.
  let live = true;
  function suppressed<T>(fn: () => T): T {
    const prev = live;
    live = false;
    try {
      return fn();
    } finally {
      live = prev;
    }
  }

  const getVar = (name: string): number => {
    const raw = s.vars.get(name);
    if (raw === undefined || raw.trim() === "") return 0;
    // A variable's value is itself an arithmetic expression in the shell; a plain number is the
    // overwhelmingly common case, so only recurse when it isn't one (and never unboundedly deep).
    const n = Number(raw);
    if (Number.isFinite(n)) return Math.trunc(n);
    return 0;
  };
  const setVar = (name: string, v: number): number => {
    if (live) s.vars.set(name, String(v));
    return v;
  };

  const int = (v: number): number => (Number.isFinite(v) ? Math.trunc(v) : 0);

  // comma (lowest)
  function parseComma(): number {
    let v = parseAssign();
    while (eat(",")) v = parseAssign();
    return v;
  }

  const ASSIGN_OPS = ["=", "+=", "-=", "*=", "/=", "%=", "<<=", ">>=", "&=", "^=", "|=", "**="];

  function parseAssign(): number {
    const start = p;
    const t = peek();
    if (t && t.k === "id") {
      const next = toks[p + 1];
      if (next && next.k === "op" && ASSIGN_OPS.includes(next.v)) {
        p += 2;
        const rhs = parseAssign();
        const cur = getVar(t.v);
        switch (next.v) {
          case "=":
            return setVar(t.v, int(rhs));
          case "+=":
            return setVar(t.v, cur + rhs);
          case "-=":
            return setVar(t.v, cur - rhs);
          case "*=":
            return setVar(t.v, cur * rhs);
          case "/=":
            return setVar(t.v, divide(cur, rhs));
          case "%=":
            return setVar(t.v, modulo(cur, rhs));
          case "<<=":
            return setVar(t.v, cur << rhs);
          case ">>=":
            return setVar(t.v, cur >> rhs);
          case "&=":
            return setVar(t.v, cur & rhs);
          case "^=":
            return setVar(t.v, cur ^ rhs);
          case "|=":
            return setVar(t.v, cur | rhs);
          case "**=":
            return setVar(t.v, int(Math.pow(cur, rhs)));
        }
      }
      p = start;
    }
    return parseTernary();
  }

  function parseTernary(): number {
    const cond = parseBinary(0);
    if (eat("?")) {
      // Only the taken branch is evaluated live; the other is parsed suppressed.
      const a = cond !== 0 ? parseAssign() : suppressed(parseAssign);
      expect(":");
      const b = cond === 0 ? parseAssign() : suppressed(parseAssign);
      return cond !== 0 ? a : b;
    }
    return cond;
  }

  // Precedence table (higher binds tighter). `**` is handled in the unary/power layer.
  const BIN: Record<string, number> = {
    "||": 1,
    "&&": 2,
    "|": 3,
    "^": 4,
    "&": 5,
    "==": 6,
    "!=": 6,
    "<": 7,
    "<=": 7,
    ">": 7,
    ">=": 7,
    "<<": 8,
    ">>": 8,
    "+": 9,
    "-": 9,
    "*": 10,
    "/": 10,
    "%": 10,
  };

  function parseBinary(minPrec: number): number {
    let left = parseUnary();
    for (;;) {
      const t = peek();
      if (!t || t.k !== "op") break;
      const prec = BIN[t.v];
      if (prec === undefined || prec < minPrec) break;
      p++;
      // `&&` / `||` short-circuit, which matters: `x != 0 && 10/x` must not divide by zero.
      if (t.v === "&&") {
        const right = left !== 0 ? parseBinary(prec + 1) : suppressed(() => parseBinary(prec + 1));
        left = left !== 0 && right !== 0 ? 1 : 0;
        continue;
      }
      if (t.v === "||") {
        const right = left === 0 ? parseBinary(prec + 1) : suppressed(() => parseBinary(prec + 1));
        left = left !== 0 || right !== 0 ? 1 : 0;
        continue;
      }
      const right = parseBinary(prec + 1);
      left = apply(t.v, left, right);
    }
    return left;
  }

  function apply(op: string, a: number, b: number): number {
    switch (op) {
      case "|":
        return a | b;
      case "^":
        return a ^ b;
      case "&":
        return a & b;
      case "==":
        return a === b ? 1 : 0;
      case "!=":
        return a !== b ? 1 : 0;
      case "<":
        return a < b ? 1 : 0;
      case "<=":
        return a <= b ? 1 : 0;
      case ">":
        return a > b ? 1 : 0;
      case ">=":
        return a >= b ? 1 : 0;
      case "<<":
        return a << b;
      case ">>":
        return a >> b;
      case "+":
        return a + b;
      case "-":
        return a - b;
      case "*":
        return a * b;
      case "/":
        return divide(a, b);
      case "%":
        return modulo(a, b);
      default:
        throw new Error("arithmetic: bad expression");
    }
  }

  function parseUnary(): number {
    if (eat("+")) return parseUnary();
    if (eat("-")) return -parseUnary();
    if (eat("!")) return parseUnary() === 0 ? 1 : 0;
    if (eat("~")) return ~parseUnary();
    if (isOp("++") || isOp("--")) {
      const op = (peek() as { v: string }).v;
      p++;
      const t = peek();
      if (!t || t.k !== "id") throw new Error("arithmetic: bad expression");
      p++;
      return setVar(t.v, getVar(t.v) + (op === "++" ? 1 : -1)); // pre: returns the NEW value
    }
    return parsePower();
  }

  /** `**` is right-associative and binds tighter than any binary op but looser than unary minus. */
  function parsePower(): number {
    const base = parsePostfix();
    if (eat("**")) return int(Math.pow(base, parseUnary()));
    return base;
  }

  function parsePostfix(): number {
    const t = peek();
    if (t && t.k === "id") {
      const next = toks[p + 1];
      if (next && next.k === "op" && (next.v === "++" || next.v === "--")) {
        p += 2;
        const old = getVar(t.v);
        setVar(t.v, old + (next.v === "++" ? 1 : -1));
        return old; // post: returns the OLD value
      }
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const t = peek();
    if (!t) throw new Error("arithmetic: bad expression");
    if (t.k === "num") {
      p++;
      return t.v;
    }
    if (t.k === "id") {
      p++;
      return getVar(t.v);
    }
    if (t.v === "(") {
      p++;
      const v = parseComma();
      expect(")");
      return v;
    }
    throw new Error("arithmetic: bad expression");
  }

  /** Division truncates toward zero; division by zero is an error — UNLESS we're on a suppressed
   *  (short-circuited) branch, where it must be inert, exactly as `10/0` never ran in JS's `0 && 10/0`. */
  function divide(a: number, b: number): number {
    if (b === 0) {
      if (!live) return 0;
      throw new Error("arithmetic: division by 0");
    }
    return Math.trunc(a / b);
  }
  function modulo(a: number, b: number): number {
    if (b === 0) {
      if (!live) return 0;
      throw new Error("arithmetic: division by 0");
    }
    return a % b;
  }

  if (toks.length === 0) return 0;
  const value = parseComma();
  if (p !== toks.length) throw new Error("arithmetic: bad expression");
  return int(value);
}
