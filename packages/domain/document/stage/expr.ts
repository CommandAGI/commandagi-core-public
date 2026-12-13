// EXPR — the little language a graph node's own logic is written in.
//
// WHY THIS EXISTS. Every behaviour in the stage graph used to have to be a solver family registered in
// TypeScript. A body subsystem whose logic is four equations therefore could not be a node: it had to be
// a code change. This module is the other half of a `code` node — the thing that turns "a handful of
// equations" into a value the graph can carry, authored IN the document.
//
// ── THE TRUST MODEL, AND HOW IT IS ENFORCED ─────────────────────────────────────────────────────────
//
// A document is shareable data. A code node in a document you opened is code SOMEONE ELSE wrote, and the
// stage graph evaluates automatically — in the browser dock on every keystroke, and headlessly in the sim
// runtime. So the question is not "is it sandboxed" but "what can it reach", and the answer here is
// NOTHING, by construction rather than by policy:
//
//   1. NO HOST BRIDGE. This is a tree-walking interpreter over an AST this file parses. It never calls
//      `eval`, `new Function`, `import()`, or any host constructor. There is no syntax that names a host
//      value: an identifier resolves against an explicit environment record and the fixed {@link BUILTINS}
//      table, and nothing else. `globalThis`, `fetch`, `process` and `require` are simply unbound names —
//      the SAME error you get for a typo, because to this interpreter that is all they are.
//   2. NO PROTOTYPE PATH. Field access is an OWN-property read (`hasOwnProperty`) and nothing else, so
//      `x.constructor`, `x.__proto__` and `x.prototype` are "no such field" — not blocked by a denylist
//      that a future refactor can forget, but unreachable because inherited properties are not a thing
//      this language can express. Record literals are built with `defineProperty`, so an authored
//      `{ __proto__: … }` writes an own key instead of reassigning a prototype.
//   3. DATA-ONLY ENVIRONMENT. Callers build environments through {@link toExprData}, which deep-converts
//      to plain JSON-shaped data and DROPS anything callable. A host object cannot be handed in by
//      accident, so there is no object in scope whose methods could be reached even if (2) failed.
//   4. BOUNDED. Every AST step burns fuel from a shared {@link Budget}; lambda application is depth-capped;
//      source length, token count and nesting depth are capped at parse. There is no `while`, no `for`,
//      and no way to define a named recursive function that escapes the fuel counter. Exceeding any cap is
//      a NAMED error, which the graph reports on the node — evaluation never hangs the dock.
//   5. DETERMINISTIC. No clock, no randomness, no IO. The same source and the same inputs produce the same
//      value, which is what lets the op-graph memoize a code node like any other node.
//
// The consequence worth stating plainly: **no trust level is required to evaluate this language**, so the
// stage graph does not carry one. That is deliberate. A "trusted document" flag would be a policy that
// silently becomes wrong the first time a document is copied, forwarded or generated; a language with no
// capabilities cannot become wrong. What CANNOT be made safe this way — running JavaScript, Python or a
// shell in a document — is therefore not offered here at all, and the `code` node refuses any other
// `language` by name rather than degrading to something weaker (see `./graph.ts`).
//
// PURE: no DOM, no kernel, no domain types. Deliberately domain-agnostic — this is a candidate to hoist
// into `@commandagi/document/graph` the moment a second domain wants a code node.

/** The only values this language produces. Note what is absent: functions, dates, class instances. */
export type ExprData = number | string | boolean | null | ExprData[] | { [key: string]: ExprData };

/** The names a program may read. Built by callers via {@link toExprData}. */
export type ExprEnv = Record<string, ExprData>;

/** Longest source accepted. A pasted blob is a mistake, not a program. */
export const MAX_SOURCE = 8_000;
/** Longest token stream accepted. */
export const MAX_TOKENS = 2_000;
/** Deepest syntactic nesting accepted — caps interpreter recursion at parse time. */
export const MAX_DEPTH = 48;
/** Deepest chain of lambda applications — the cap that turns runaway recursion into an error, not a crash. */
export const MAX_CALL_DEPTH = 32;
/**
 * Longest list a builtin will CONSTRUCT.
 *
 * `range()` and `flatten()` are the only two things here whose output is bigger than their input, which
 * makes them the only two that can turn a short program into a large allocation. Fuel alone bounds the
 * TIME (both burn a step per element) but not the PEAK MEMORY of a single call, so the length is capped
 * outright as well — a document must not be able to ask for a hundred-million-element list and have the
 * budget notice only after it exists.
 */
export const MAX_LIST = 20_000;
/** Default evaluation fuel. Generous for equations, far too small for a loop that means to hang you. */
export const DEFAULT_STEPS = 50_000;

export class ExprError extends Error {
  /** Character offset the failure was detected at, when known. */
  readonly at: number | undefined;
  constructor(message: string, at?: number) {
    super(message);
    this.name = "ExprError";
    this.at = at;
  }
}

// ── Tokens ───────────────────────────────────────────────────────────────────────────────────────────

interface Tok {
  t: "num" | "str" | "id" | "op";
  v: string;
  i: number;
}

// One sticky regex, and a token stream that is CLOSED: anything this pattern does not match — a backtick,
// a `$`, a backslash, a unicode escape — is a hard error at position, not an identifier we quietly accept.
const TOKEN_SRC =
  "(\\s+|#[^\\n]*)" +
  "|(\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)" +
  "|([A-Za-z_][A-Za-z0-9_]*)" +
  "|(\"(?:[^\"\\\\]|\\\\.)*\"|'(?:[^'\\\\]|\\\\.)*')" +
  "|(->|<=|>=|==|!=|&&|\\|\\||[-+*/%^<>!()\\[\\]{},:;?.=])";

function unquote(raw: string, at: number): string {
  const body = raw.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = body[++i];
    switch (n) {
      case "n":
        out += "\n";
        break;
      case "t":
        out += "\t";
        break;
      case "r":
        out += "\r";
        break;
      case "\\":
        out += "\\";
        break;
      case '"':
        out += '"';
        break;
      case "'":
        out += "'";
        break;
      default:
        throw new ExprError(
          `unknown string escape "\\${n ?? ""}" — only \\n \\t \\r \\\\ \\" \\' exist`,
          at,
        );
    }
  }
  return out;
}

function tokenize(src: string): Tok[] {
  if (src.length > MAX_SOURCE) {
    throw new ExprError(`expression is ${src.length} characters; the limit is ${MAX_SOURCE}`);
  }
  const re = new RegExp(TOKEN_SRC, "y");
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) {
      throw new ExprError(
        `unexpected character ${JSON.stringify(src[i])} at ${i} — this language has no such syntax`,
        i,
      );
    }
    const at = i;
    i += m[0]!.length;
    if (m[1] !== undefined) continue;
    if (m[2] !== undefined) out.push({ t: "num", v: m[2], i: at });
    else if (m[3] !== undefined) out.push({ t: "id", v: m[3], i: at });
    else if (m[4] !== undefined) out.push({ t: "str", v: unquote(m[4], at), i: at });
    else out.push({ t: "op", v: m[5]!, i: at });
    if (out.length > MAX_TOKENS)
      throw new ExprError(`expression has more than ${MAX_TOKENS} tokens`, at);
  }
  return out;
}

// ── AST ──────────────────────────────────────────────────────────────────────────────────────────────

type Ast =
  | { k: "lit"; v: number | string | boolean | null }
  | { k: "ref"; name: string; i: number }
  | { k: "un"; op: string; a: Ast; i: number }
  | { k: "bin"; op: string; a: Ast; b: Ast; i: number }
  | { k: "cond"; c: Ast; a: Ast; b: Ast }
  | { k: "list"; items: Ast[] }
  | { k: "rec"; entries: [string, Ast][] }
  | { k: "field"; a: Ast; name: string; i: number }
  | { k: "index"; a: Ast; idx: Ast; i: number }
  | { k: "call"; fn: Ast; args: Ast[]; i: number }
  | { k: "lam"; param: string; body: Ast };

/** A parsed program: zero or more `let` bindings, then the single expression that is its value. */
export interface Program {
  readonly lets: readonly [string, Ast][];
  readonly body: Ast;
  readonly source: string;
}

/** Keys a record literal may not use — they would read as prototype machinery to a human reviewer. */
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const BINARY_BP: Record<string, number> = {
  "||": 1,
  "&&": 2,
  "==": 3,
  "!=": 3,
  "<": 4,
  "<=": 4,
  ">": 4,
  ">=": 4,
  "+": 5,
  "-": 5,
  "*": 6,
  "/": 6,
  "%": 6,
  "^": 7,
};

class Parser {
  private pos = 0;
  private depth = 0;
  constructor(private readonly toks: Tok[]) {}

  private peek(): Tok | undefined {
    return this.toks[this.pos];
  }
  private at(v: string): boolean {
    const t = this.peek();
    return !!t && t.t === "op" && t.v === v;
  }
  private atId(v: string): boolean {
    const t = this.peek();
    return !!t && t.t === "id" && t.v === v;
  }
  private take(): Tok {
    const t = this.toks[this.pos];
    if (!t) throw new ExprError("expression ended early");
    this.pos += 1;
    return t;
  }
  private expect(v: string): Tok {
    const t = this.peek();
    if (!t || t.t !== "op" || t.v !== v) {
      throw new ExprError(
        `expected "${v}"${t ? ` but found "${t.v}"` : " but the expression ended"}`,
        t?.i,
      );
    }
    return this.take();
  }
  private enter(i?: number): void {
    if (++this.depth > MAX_DEPTH)
      throw new ExprError(`expression nests deeper than ${MAX_DEPTH} levels`, i);
  }
  private leave(): void {
    this.depth -= 1;
  }

  parseProgram(source: string): Program {
    const lets: [string, Ast][] = [];
    while (this.atId("let")) {
      this.take();
      const name = this.take();
      if (name.t !== "id") throw new ExprError(`"let" must be followed by a name`, name.i);
      if (FORBIDDEN_KEYS.has(name.v))
        throw new ExprError(`"${name.v}" is not a usable name`, name.i);
      this.expect("=");
      lets.push([name.v, this.parseExpr(0)]);
      this.expect(";");
    }
    const body = this.parseExpr(0);
    const extra = this.peek();
    if (extra) {
      throw new ExprError(
        `unexpected "${extra.v}" after the expression — a program is \`let a = …;\` bindings then ONE value`,
        extra.i,
      );
    }
    return { lets, body, source };
  }

  parseExpr(minBp: number): Ast {
    let left = this.parseUnary();
    for (;;) {
      const t = this.peek();
      if (!t || t.t !== "op") break;
      const bp = BINARY_BP[t.v];
      if (bp === undefined || bp < minBp) break;
      this.take();
      this.enter(t.i);
      // `^` is right-associative (a^b^c = a^(b^c)); everything else is left-associative.
      const right = this.parseExpr(t.v === "^" ? bp : bp + 1);
      this.leave();
      left = { k: "bin", op: t.v, a: left, b: right, i: t.i };
    }
    if (minBp === 0 && this.at("?")) {
      const q = this.take();
      this.enter(q.i);
      const a = this.parseExpr(0);
      this.expect(":");
      const b = this.parseExpr(0);
      this.leave();
      return { k: "cond", c: left, a, b };
    }
    return left;
  }

  private parseUnary(): Ast {
    const t = this.peek();
    if (t && t.t === "op" && (t.v === "-" || t.v === "!")) {
      this.take();
      this.enter(t.i);
      const a = this.parseUnary();
      this.leave();
      return { k: "un", op: t.v, a, i: t.i };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Ast {
    let node = this.parsePrimary();
    for (;;) {
      if (this.at(".")) {
        const dot = this.take();
        const name = this.take();
        if (name.t !== "id") throw new ExprError(`"." must be followed by a field name`, name.i);
        node = { k: "field", a: node, name: name.v, i: dot.i };
      } else if (this.at("[")) {
        const br = this.take();
        this.enter(br.i);
        const idx = this.parseExpr(0);
        this.leave();
        this.expect("]");
        node = { k: "index", a: node, idx, i: br.i };
      } else if (this.at("(")) {
        const par = this.take();
        this.enter(par.i);
        const args: Ast[] = [];
        if (!this.at(")")) {
          args.push(this.parseExpr(0));
          while (this.at(",")) {
            this.take();
            args.push(this.parseExpr(0));
          }
        }
        this.leave();
        this.expect(")");
        node = { k: "call", fn: node, args, i: par.i };
      } else break;
    }
    return node;
  }

  private parsePrimary(): Ast {
    const t = this.take();
    if (t.t === "num") return { k: "lit", v: Number(t.v) };
    if (t.t === "str") return { k: "lit", v: t.v };
    if (t.t === "id") {
      switch (t.v) {
        case "true":
          return { k: "lit", v: true };
        case "false":
          return { k: "lit", v: false };
        case "null":
          return { k: "lit", v: null };
        case "let":
          throw new ExprError(`"let" bindings must come before the expression`, t.i);
        default:
          break;
      }
      if (this.at("->")) {
        this.take();
        this.enter(t.i);
        const body = this.parseExpr(0);
        this.leave();
        return { k: "lam", param: t.v, body };
      }
      return { k: "ref", name: t.v, i: t.i };
    }
    switch (t.v) {
      case "(": {
        this.enter(t.i);
        const inner = this.parseExpr(0);
        this.leave();
        this.expect(")");
        return inner;
      }
      case "[": {
        this.enter(t.i);
        const items: Ast[] = [];
        if (!this.at("]")) {
          items.push(this.parseExpr(0));
          while (this.at(",")) {
            this.take();
            items.push(this.parseExpr(0));
          }
        }
        this.leave();
        this.expect("]");
        return { k: "list", items };
      }
      case "{": {
        this.enter(t.i);
        const entries: [string, Ast][] = [];
        if (!this.at("}")) {
          for (;;) {
            const key = this.take();
            if (key.t !== "id" && key.t !== "str") {
              throw new ExprError(
                `a record key must be a name or a string, found "${key.v}"`,
                key.i,
              );
            }
            if (FORBIDDEN_KEYS.has(key.v)) {
              throw new ExprError(`"${key.v}" is not a usable record key`, key.i);
            }
            this.expect(":");
            entries.push([key.v, this.parseExpr(0)]);
            if (!this.at(",")) break;
            this.take();
            if (this.at("}")) break;
          }
        }
        this.leave();
        this.expect("}");
        return { k: "rec", entries };
      }
      default:
        throw new ExprError(`unexpected "${t.v}"`, t.i);
    }
  }
}

/** Parse a program. Throws {@link ExprError} with a position on any syntax this language does not have. */
export function parseExpression(source: string): Program {
  return new Parser(tokenize(source)).parseProgram(source);
}

// ── Values + evaluation ──────────────────────────────────────────────────────────────────────────────

/** A lambda. A CLASS, so `instanceof` distinguishes it from data with no in-band marker to forge. */
class Lambda {
  constructor(
    readonly param: string,
    readonly body: Ast,
    readonly scope: Scope,
  ) {}
}

type Val = ExprData | Lambda;

interface Scope {
  vars: Map<string, Val>;
  parent: Scope | null;
}

function lookup(scope: Scope | null, name: string): Val | undefined {
  for (let s = scope; s; s = s.parent) {
    const v = s.vars.get(name);
    if (v !== undefined || s.vars.has(name)) return v;
  }
  return undefined;
}

/** Shared evaluation fuel. One budget per NODE evaluation, even when a node runs per member. */
export interface Budget {
  steps: number;
  calls: number;
}

export function createBudget(steps: number = DEFAULT_STEPS): Budget {
  return { steps, calls: 0 };
}

function burn(b: Budget, at?: number): void {
  if (--b.steps < 0) {
    throw new ExprError(
      `expression exceeded its evaluation budget (${DEFAULT_STEPS} steps) — it is looping or fanning out ` +
        `over too much; this is a hard cap so a document can never hang the editor`,
      at,
    );
  }
}

function typeName(v: Val): string {
  if (v instanceof Lambda) return "a function";
  if (v === null) return "null";
  if (Array.isArray(v)) return "a list";
  switch (typeof v) {
    case "number":
      return "a number";
    case "string":
      return "a string";
    case "boolean":
      return "a boolean";
    default:
      return "a record";
  }
}

function isRecord(v: Val): v is Record<string, ExprData> {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Lambda);
}

function asNumber(v: Val, what: string, at?: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new ExprError(`${what} needs a finite number, got ${typeName(v)}`, at);
  }
  return v;
}

function asList(v: Val, what: string, at?: number): ExprData[] {
  if (!Array.isArray(v)) throw new ExprError(`${what} needs a list, got ${typeName(v)}`, at);
  return v;
}

function asLambda(v: Val, what: string, at?: number): Lambda {
  if (!(v instanceof Lambda))
    throw new ExprError(`${what} needs a function like \`x -> …\`, got ${typeName(v)}`, at);
  return v;
}

/** Structural equality over DATA. Two lambdas are never equal — comparing behaviour is not a thing here. */
function equals(a: Val, b: Val): boolean {
  if (a instanceof Lambda || b instanceof Lambda) return false;
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => equals(x, b[i] as Val));
  }
  if (isRecord(a) && isRecord(b)) {
    const ka = Object.keys(a).sort();
    const kb = Object.keys(b).sort();
    return (
      ka.length === kb.length && ka.every((k, i) => k === kb[i] && equals(a[k] as Val, b[k] as Val))
    );
  }
  return false;
}

/** Build a record without ever letting an authored key reassign a prototype. */
function record(entries: [string, Val][]): Record<string, ExprData> {
  const out: Record<string, ExprData> = {};
  for (const [k, v] of entries) {
    if (v instanceof Lambda) throw new ExprError(`a record field ("${k}") cannot hold a function`);
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

type Builtin = (args: Val[], b: Budget, at: number, apply: (f: Lambda, x: Val) => Val) => Val;

function arity(name: string, args: Val[], n: number, at: number): void {
  if (args.length !== n) {
    throw new ExprError(
      `${name}() takes ${n} argument${n === 1 ? "" : "s"}, got ${args.length}`,
      at,
    );
  }
}

/**
 * The COMPLETE set of callable things. There is no other way to call anything: a call whose callee is not
 * one of these names (or a lambda bound in scope) is an error. Every one is pure and total.
 */
const BUILTINS: Record<string, Builtin> = {
  abs: (a, _b, at) => (arity("abs", a, 1, at), Math.abs(asNumber(a[0]!, "abs", at))),
  sign: (a, _b, at) => (arity("sign", a, 1, at), Math.sign(asNumber(a[0]!, "sign", at))),
  floor: (a, _b, at) => (arity("floor", a, 1, at), Math.floor(asNumber(a[0]!, "floor", at))),
  ceil: (a, _b, at) => (arity("ceil", a, 1, at), Math.ceil(asNumber(a[0]!, "ceil", at))),
  round: (a, _b, at) => (arity("round", a, 1, at), Math.round(asNumber(a[0]!, "round", at))),
  sqrt: (a, _b, at) => {
    arity("sqrt", a, 1, at);
    const x = asNumber(a[0]!, "sqrt", at);
    if (x < 0) throw new ExprError(`sqrt() of a negative number (${x}) has no value here`, at);
    return Math.sqrt(x);
  },
  exp: (a, _b, at) => (arity("exp", a, 1, at), Math.exp(asNumber(a[0]!, "exp", at))),
  log: (a, _b, at) => {
    arity("log", a, 1, at);
    const x = asNumber(a[0]!, "log", at);
    if (x <= 0) throw new ExprError(`log() needs a positive number, got ${x}`, at);
    return Math.log(x);
  },
  sin: (a, _b, at) => (arity("sin", a, 1, at), Math.sin(asNumber(a[0]!, "sin", at))),
  cos: (a, _b, at) => (arity("cos", a, 1, at), Math.cos(asNumber(a[0]!, "cos", at))),
  tan: (a, _b, at) => (arity("tan", a, 1, at), Math.tan(asNumber(a[0]!, "tan", at))),
  pow: (a, _b, at) => (
    arity("pow", a, 2, at),
    asNumber(a[0]!, "pow", at) ** asNumber(a[1]!, "pow", at)
  ),
  min: (a, _b, at) => {
    if (!a.length) throw new ExprError("min() needs at least one number", at);
    return Math.min(...a.map((x) => asNumber(x, "min", at)));
  },
  max: (a, _b, at) => {
    if (!a.length) throw new ExprError("max() needs at least one number", at);
    return Math.max(...a.map((x) => asNumber(x, "max", at)));
  },
  clamp: (a, _b, at) => {
    arity("clamp", a, 3, at);
    const [x, lo, hi] = [
      asNumber(a[0]!, "clamp", at),
      asNumber(a[1]!, "clamp", at),
      asNumber(a[2]!, "clamp", at),
    ];
    return Math.min(hi, Math.max(lo, x));
  },
  len: (a, _b, at) => {
    arity("len", a, 1, at);
    const v = a[0]!;
    if (Array.isArray(v)) return v.length;
    if (typeof v === "string") return v.length;
    if (isRecord(v)) return Object.keys(v).length;
    throw new ExprError(`len() needs a list, string or record, got ${typeName(v)}`, at);
  },
  count: (a, _b, at) => (arity("count", a, 1, at), asList(a[0]!, "count", at).length),
  sum: (a, _b, at) => {
    arity("sum", a, 1, at);
    let total = 0;
    for (const x of asList(a[0]!, "sum", at)) total += asNumber(x, "sum", at);
    return total;
  },
  map: (a, b, at, apply) => {
    arity("map", a, 2, at);
    const list = asList(a[0]!, "map", at);
    const f = asLambda(a[1]!, "map", at);
    const out: ExprData[] = [];
    for (const x of list) {
      burn(b, at);
      const v = apply(f, x);
      if (v instanceof Lambda) throw new ExprError("map() cannot produce a list of functions", at);
      out.push(v);
    }
    return out;
  },
  filter: (a, b, at, apply) => {
    arity("filter", a, 2, at);
    const list = asList(a[0]!, "filter", at);
    const f = asLambda(a[1]!, "filter", at);
    const out: ExprData[] = [];
    for (const x of list) {
      burn(b, at);
      const keep = apply(f, x);
      if (typeof keep !== "boolean")
        throw new ExprError(`filter()'s test must return true/false, got ${typeName(keep)}`, at);
      if (keep) out.push(x);
    }
    return out;
  },
  any: (a, b, at, apply) => {
    arity("any", a, 2, at);
    const f = asLambda(a[1]!, "any", at);
    for (const x of asList(a[0]!, "any", at)) {
      burn(b, at);
      if (apply(f, x) === true) return true;
    }
    return false;
  },
  all: (a, b, at, apply) => {
    arity("all", a, 2, at);
    const f = asLambda(a[1]!, "all", at);
    for (const x of asList(a[0]!, "all", at)) {
      burn(b, at);
      if (apply(f, x) !== true) return false;
    }
    return true;
  },
  contains: (a, _b, at) => {
    arity("contains", a, 2, at);
    const hay = a[0]!;
    if (typeof hay === "string") {
      const needle = a[1]!;
      if (typeof needle !== "string")
        throw new ExprError("contains() on a string needs a string", at);
      return hay.includes(needle);
    }
    return asList(hay, "contains", at).some((x) => equals(x, a[1]!));
  },
  concat: (a, _b, at) => {
    arity("concat", a, 2, at);
    if (typeof a[0] === "string" && typeof a[1] === "string") return a[0] + a[1];
    return [...asList(a[0]!, "concat", at), ...asList(a[1]!, "concat", at)];
  },
  has: (a, _b, at) => {
    arity("has", a, 2, at);
    const r = a[0]!;
    if (!isRecord(r)) throw new ExprError(`has() needs a record, got ${typeName(r)}`, at);
    const k = a[1]!;
    if (typeof k !== "string") throw new ExprError("has() needs a string key", at);
    return Object.prototype.hasOwnProperty.call(r, k);
  },
  get: (a, _b, at) => {
    arity("get", a, 3, at);
    const r = a[0]!;
    if (!isRecord(r)) throw new ExprError(`get() needs a record, got ${typeName(r)}`, at);
    const k = a[1]!;
    if (typeof k !== "string") throw new ExprError("get() needs a string key", at);
    return Object.prototype.hasOwnProperty.call(r, k) ? r[k]! : (a[2] as ExprData);
  },
  keys: (a, _b, at) => {
    arity("keys", a, 1, at);
    const r = a[0]!;
    if (!isRecord(r)) throw new ExprError(`keys() needs a record, got ${typeName(r)}`, at);
    return Object.keys(r);
  },

  // ── The three GENERATIVE builtins ───────────────────────────────────────────────────────────────
  //
  // Everything above transforms a list the environment handed in. These three let a program build one
  // that was not there, which is what a node that DEFINES objects (rather than describing the ones it
  // received) needs and what nothing else here can do: this language has no loop, no fold and no
  // terminating recursion, so without `range` there is literally no expression that yields n things.
  // They are added rather than worked around because the alternative is worse in exactly the way the
  // whole module exists to avoid — a second, ad-hoc "how many and what shape" mini-syntax parsed out of
  // node params, with its own bugs and no shared budget. Each one is still pure, total, deterministic
  // and bounded, so the trust model in the header is unchanged.

  /**
   * `range(from, to)` — the whole numbers from `from` to `to`, INCLUSIVE of both ends.
   *
   * Two arguments, always. A one-argument `range(n)` would have to choose between 0-based-exclusive
   * (`[0…n-1]`, what a programmer expects) and 1-based-inclusive (`[1…n]`, what "twelve rib pairs" means),
   * and whichever it picked would be a silent off-by-one for the other reader. Naming both ends removes
   * the question. Descending ranges are refused rather than reversed, because `range(12, 1)` reads as a
   * mistake far more often than as an intent.
   */
  range: (a, b, at) => {
    arity("range", a, 2, at);
    const from = asNumber(a[0]!, "range", at);
    const to = asNumber(a[1]!, "range", at);
    if (!Number.isInteger(from) || !Number.isInteger(to)) {
      throw new ExprError(`range() needs whole numbers, got ${from} and ${to}`, at);
    }
    if (to < from) {
      throw new ExprError(
        `range(${from}, ${to}) counts backwards — both ends are inclusive and it only counts up, so an ` +
          `empty range is written range(1, 0)… which this also refuses. Guard the count instead.`,
        at,
      );
    }
    const n = to - from + 1;
    if (n > MAX_LIST)
      throw new ExprError(`range(${from}, ${to}) is ${n} long; the limit is ${MAX_LIST}`, at);
    const out: ExprData[] = [];
    for (let i = from; i <= to; i++) {
      burn(b, at);
      out.push(i);
    }
    return out;
  },

  /**
   * `str(x)` — a number, string or boolean as text. The one thing an id built from a counter needs.
   *
   * `+` deliberately refuses to mix a number with a string (that coercion is how `"total: " + 1 + 2`
   * becomes `"total: 12"` in every language that allows it), so building `"rib_left_" + str(n)` needs an
   * explicit conversion. `null`, lists and records are REFUSED rather than stringified: `str(null)`
   * returning `"null"` would quietly bake a missing value into a member id that then looks deliberate.
   */
  str: (a, _b, at) => {
    arity("str", a, 1, at);
    const v = a[0]!;
    if (typeof v === "string") return v;
    if (typeof v === "boolean") return v ? "true" : "false";
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
    throw new ExprError(
      `str() converts a number, string or boolean; ${typeName(v)} has no single obvious text form, and ` +
        `guessing one would put it in an id that then looks deliberate`,
      at,
    );
  },

  /**
   * `flatten(xs)` — a list of lists into one list, ONE level deep.
   *
   * `map` over regions each yielding a list of parts is the natural way to write a generative definition,
   * and it produces exactly the nested shape a bundle cannot hold. Anything but a list at the top level is
   * an error rather than being passed through: a "flattened" list that is half elements and half lists is
   * a mess whose failure surfaces much later, in whatever consumes it.
   */
  flatten: (a, b, at) => {
    arity("flatten", a, 1, at);
    const out: ExprData[] = [];
    for (const item of asList(a[0]!, "flatten", at)) {
      burn(b, at);
      if (!Array.isArray(item)) {
        throw new ExprError(
          `flatten() needs a list OF LISTS; one element is ${typeName(item as Val)} — wrap it in [ … ] if ` +
            `it is meant to be a single-element group`,
          at,
        );
      }
      if (out.length + item.length > MAX_LIST) {
        throw new ExprError(`flatten() would produce more than ${MAX_LIST} elements`, at);
      }
      for (const x of item) out.push(x);
    }
    return out;
  },
};

/** Every callable name, for error messages and editor affordances. */
export const BUILTIN_NAMES: readonly string[] = Object.keys(BUILTINS).sort();

function evalNode(n: Ast, scope: Scope, b: Budget, depth: number): Val {
  burn(b, "i" in n ? n.i : undefined);
  const apply = (f: Lambda, x: Val): Val => {
    if (depth + 1 > MAX_CALL_DEPTH) {
      throw new ExprError(
        `functions nested more than ${MAX_CALL_DEPTH} deep — this language has no recursion that terminates ` +
          `on its own, so the depth is capped`,
      );
    }
    const inner: Scope = { vars: new Map([[f.param, x]]), parent: f.scope };
    return evalNode(f.body, inner, b, depth + 1);
  };

  switch (n.k) {
    case "lit":
      return n.v;
    case "ref": {
      const v = lookup(scope, n.name);
      if (v === undefined) {
        if (Object.prototype.hasOwnProperty.call(BUILTINS, n.name)) {
          throw new ExprError(`"${n.name}" is a function — call it, as ${n.name}(…)`, n.i);
        }
        throw new ExprError(`"${n.name}" is not defined here`, n.i);
      }
      return v;
    }
    case "un": {
      const a = evalNode(n.a, scope, b, depth);
      if (n.op === "-") return -asNumber(a, "negation", n.i);
      if (typeof a !== "boolean")
        throw new ExprError(`"!" needs true/false, got ${typeName(a)}`, n.i);
      return !a;
    }
    case "bin": {
      // Short-circuit BEFORE evaluating the right side, so `a && b(a)` is a usable guard.
      if (n.op === "&&" || n.op === "||") {
        const a = evalNode(n.a, scope, b, depth);
        if (typeof a !== "boolean")
          throw new ExprError(`"${n.op}" needs true/false, got ${typeName(a)}`, n.i);
        if (n.op === "&&" && !a) return false;
        if (n.op === "||" && a) return true;
        const rhs = evalNode(n.b, scope, b, depth);
        if (typeof rhs !== "boolean")
          throw new ExprError(`"${n.op}" needs true/false, got ${typeName(rhs)}`, n.i);
        return rhs;
      }
      const a = evalNode(n.a, scope, b, depth);
      const c = evalNode(n.b, scope, b, depth);
      switch (n.op) {
        case "==":
          return equals(a, c);
        case "!=":
          return !equals(a, c);
        case "+":
          if (typeof a === "string" && typeof c === "string") return a + c;
          return asNumber(a, '"+"', n.i) + asNumber(c, '"+"', n.i);
        case "-":
          return asNumber(a, '"-"', n.i) - asNumber(c, '"-"', n.i);
        case "*":
          return asNumber(a, '"*"', n.i) * asNumber(c, '"*"', n.i);
        case "/": {
          const d = asNumber(c, '"/"', n.i);
          if (d === 0) throw new ExprError("division by zero", n.i);
          return asNumber(a, '"/"', n.i) / d;
        }
        case "%": {
          const d = asNumber(c, '"%"', n.i);
          if (d === 0) throw new ExprError("remainder by zero", n.i);
          return asNumber(a, '"%"', n.i) % d;
        }
        case "^":
          return asNumber(a, '"^"', n.i) ** asNumber(c, '"^"', n.i);
        default: {
          if (typeof a === "string" && typeof c === "string") {
            switch (n.op) {
              case "<":
                return a < c;
              case "<=":
                return a <= c;
              case ">":
                return a > c;
              default:
                return a >= c;
            }
          }
          const x = asNumber(a, `"${n.op}"`, n.i);
          const y = asNumber(c, `"${n.op}"`, n.i);
          switch (n.op) {
            case "<":
              return x < y;
            case "<=":
              return x <= y;
            case ">":
              return x > y;
            default:
              return x >= y;
          }
        }
      }
    }
    case "cond": {
      const c = evalNode(n.c, scope, b, depth);
      if (typeof c !== "boolean")
        throw new ExprError(`a "? :" test needs true/false, got ${typeName(c)}`);
      return evalNode(c ? n.a : n.b, scope, b, depth);
    }
    case "list": {
      const out: ExprData[] = [];
      for (const item of n.items) {
        const v = evalNode(item, scope, b, depth);
        if (v instanceof Lambda) throw new ExprError("a list cannot hold a function");
        out.push(v);
      }
      return out;
    }
    case "rec":
      return record(n.entries.map(([k, v]) => [k, evalNode(v, scope, b, depth)]));
    case "field": {
      const a = evalNode(n.a, scope, b, depth);
      // The ONE rule that makes prototype traversal impossible: an own key, or nothing.
      if (!isRecord(a)) {
        throw new ExprError(
          `"${n.name}" was read on ${typeName(a)} — only records have fields (lists use x[i] and len(x))`,
          n.i,
        );
      }
      if (!Object.prototype.hasOwnProperty.call(a, n.name)) {
        const known = Object.keys(a).slice(0, 8).join(", ");
        throw new ExprError(
          `no field "${n.name}"${known ? ` — this record has: ${known}` : " on this record"}`,
          n.i,
        );
      }
      return a[n.name]!;
    }
    case "index": {
      const a = evalNode(n.a, scope, b, depth);
      const i = evalNode(n.idx, scope, b, depth);
      if (Array.isArray(a)) {
        const k = asNumber(i, "a list index", n.i);
        if (!Number.isInteger(k) || k < 0 || k >= a.length) {
          throw new ExprError(`index ${k} is outside a list of ${a.length}`, n.i);
        }
        return a[k]!;
      }
      if (isRecord(a)) {
        if (typeof i !== "string")
          throw new ExprError(`a record index must be a string, got ${typeName(i)}`, n.i);
        if (!Object.prototype.hasOwnProperty.call(a, i))
          throw new ExprError(`no field "${i}" on this record`, n.i);
        return a[i]!;
      }
      throw new ExprError(`${typeName(a)} cannot be indexed`, n.i);
    }
    case "call": {
      const args = n.args.map((x) => evalNode(x, scope, b, depth));
      // A call names a BUILTIN or a lambda already bound in scope. There is no expression that yields a
      // host function, so there is nothing else a call could ever reach.
      if (n.fn.k === "ref") {
        const bound = lookup(scope, n.fn.name);
        if (bound === undefined) {
          const fn = Object.prototype.hasOwnProperty.call(BUILTINS, n.fn.name)
            ? BUILTINS[n.fn.name]
            : undefined;
          if (!fn) throw new ExprError(`"${n.fn.name}" is not a function here`, n.fn.i);
          return fn(args, b, n.i, apply);
        }
        if (bound instanceof Lambda) {
          if (args.length !== 1)
            throw new ExprError(`"${n.fn.name}" takes exactly one argument`, n.i);
          return apply(bound, args[0]!);
        }
        throw new ExprError(`"${n.fn.name}" is ${typeName(bound)}, not a function`, n.fn.i);
      }
      const callee = evalNode(n.fn, scope, b, depth);
      if (callee instanceof Lambda) {
        if (args.length !== 1) throw new ExprError("a function takes exactly one argument", n.i);
        return apply(callee, args[0]!);
      }
      throw new ExprError(`${typeName(callee)} is not callable`, n.i);
    }
    case "lam":
      return new Lambda(n.param, n.body, scope);
  }
}

/** Run a parsed program against an environment, burning the given (shared) budget. */
export function evalProgram(prog: Program, env: ExprEnv, budget: Budget): ExprData {
  const root: Scope = { vars: new Map(Object.entries(env)), parent: null };
  let scope = root;
  for (const [name, ast] of prog.lets) {
    const value = evalNode(ast, scope, budget, 0);
    scope = { vars: new Map([[name, value]]), parent: scope };
  }
  const out = evalNode(prog.body, scope, budget, 0);
  if (out instanceof Lambda) {
    throw new ExprError("an expression must produce a value, not a function");
  }
  return out;
}

/** Parse + run in one call. Prefer {@link parseExpression} + {@link evalProgram} when running repeatedly. */
export function evaluateExpression(
  source: string,
  env: ExprEnv,
  budget: Budget = createBudget(),
): ExprData {
  return evalProgram(parseExpression(source), env, budget);
}

// ── Building an environment ──────────────────────────────────────────────────────────────────────────

/** How deep a host value may nest before {@link toExprData} refuses to keep copying. */
const MAX_ENV_DEPTH = 8;

/**
 * Deep-convert a host value into {@link ExprData} — the ONLY supported way to build an environment.
 *
 * Anything the language has no concept of is dropped rather than passed through: functions, symbols,
 * class instances with methods, `undefined`. This is the third layer of the trust model — even if a field
 * read could reach an inherited property (it cannot), there would be no host object in scope to read it
 * from, because one can never be placed there.
 */
export function toExprData(value: unknown, depth = 0): ExprData {
  if (value === null || value === undefined) return null;
  switch (typeof value) {
    case "number":
      return Number.isFinite(value) ? value : null;
    case "string":
      return value;
    case "boolean":
      return value;
    case "bigint":
      return Number(value);
    case "function":
    case "symbol":
      return null;
    default:
      break;
  }
  if (depth >= MAX_ENV_DEPTH) return null;
  if (Array.isArray(value)) return value.map((v) => toExprData(v, depth + 1));
  const out: Record<string, ExprData> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k)) continue;
    if (typeof v === "function" || typeof v === "symbol") continue;
    Object.defineProperty(out, k, {
      value: toExprData(v, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}
