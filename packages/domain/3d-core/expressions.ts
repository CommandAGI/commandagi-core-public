// EXPRESSIONS — a parameter's value written as arithmetic of other parameters: `width / 2 + 3 mm`, `2 * pi * r`,
// `max(wall, 1.5)`, `45 deg`.
//
// The grammar is arithmetic, parsed by its grammar (a recursive-descent parser), never by keyword matching:
//   expr   := term (('+' | '-') term)*
//   term   := unary (('*' | '/' | '%') unary)*
//   unary  := ('-' | '+') unary | power
//   power  := atom ('^' unary)?
//   atom   := number unit? | name unit? | name '(' expr (',' expr)* ')' | '(' expr ')' unit?
// A unit after a value scales it into the document's stored units: lengths to millimetres, angles to radians.
// Pure — no DOM.

/** What one unit is in the stored units: millimetres for a length, radians for an angle. */
export const UNIT_SCALE: Readonly<Record<string, number>> = {
  mm: 1,
  cm: 10,
  m: 1000,
  um: 0.001,
  in: 25.4,
  ft: 304.8,
  deg: Math.PI / 180,
  rad: 1,
  "°": Math.PI / 180,
};

const CONSTANTS: Readonly<Record<string, number>> = { pi: Math.PI, PI: Math.PI, e: Math.E };

const FUNCTIONS: Readonly<Record<string, (...a: number[]) => number>> = {
  min: Math.min,
  max: Math.max,
  abs: Math.abs,
  sqrt: Math.sqrt,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  // Trigonometry takes and gives radians, the stored unit of an angle: `sin(30 deg)`.
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  atan2: Math.atan2,
  pow: Math.pow,
};

type Token = { kind: "num"; value: number } | { kind: "name"; value: string } | { kind: "op"; value: string };

function tokens(text: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const num = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(text.slice(i));
    if (num) {
      out.push({ kind: "num", value: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    // A name as a parameter's name is written (`<parameter name>`): letters, digits, `_`, `.` and `-` between them. A
    // `-` in a name is read only when a letter or digit follows it with no space (`wall-2` is a name; `wall - 2` is not).
    const name = /^[A-Za-z_][A-Za-z0-9_]*(?:[.-][A-Za-z_][A-Za-z0-9_]*)*/.exec(text.slice(i));
    if (name) {
      out.push({ kind: "name", value: name[0] });
      i += name[0].length;
      continue;
    }
    if ("+-*/%^(),°".includes(c)) {
      out.push(c === "°" ? { kind: "name", value: "°" } : { kind: "op", value: c });
      i++;
      continue;
    }
    throw new Error(`"${c}" is not read in an expression`);
  }
  return out;
}

/** The parsed expression: a function of the parameters' values. */
type Node = (lookup: (name: string) => number) => number;

function parse(text: string, names: Set<string>): Node {
  const list = tokens(text);
  let at = 0;
  const peek = () => list[at];
  const isOp = (v: string) => peek()?.kind === "op" && peek()!.value === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new Error(`expected "${v}"`);
    at++;
  };
  const unitAfter = (n: Node): Node => {
    const t = peek();
    if (t?.kind === "name" && UNIT_SCALE[t.value] !== undefined) {
      at++;
      const k = UNIT_SCALE[t.value]!;
      return (l) => n(l) * k;
    }
    return n;
  };
  const atom = (): Node => {
    const t = peek();
    if (!t) throw new Error("the expression ends too soon");
    if (t.kind === "num") {
      at++;
      const v = t.value;
      return unitAfter(() => v);
    }
    if (isOp("(")) {
      at++;
      const inner = expr();
      expect(")");
      return unitAfter(inner);
    }
    if (t.kind === "name") {
      at++;
      if (isOp("(")) {
        const fn = FUNCTIONS[t.value];
        if (!fn) throw new Error(`${t.value} is not a function`);
        at++;
        const args = [expr()];
        while (isOp(",")) {
          at++;
          args.push(expr());
        }
        expect(")");
        return (l) => fn(...args.map((a) => a(l)));
      }
      if (UNIT_SCALE[t.value] !== undefined) throw new Error(`the unit ${t.value} follows a value`);
      const name = t.value;
      names.add(name);
      return unitAfter((l) => l(name));
    }
    throw new Error(`"${t.value}" is out of place`);
  };
  const power = (): Node => {
    const base = atom();
    if (isOp("^")) {
      at++;
      const exp = unary();
      return (l) => base(l) ** exp(l);
    }
    return base;
  };
  const unary = (): Node => {
    if (isOp("-")) {
      at++;
      const n = unary();
      return (l) => -n(l);
    }
    if (isOp("+")) {
      at++;
      return unary();
    }
    return power();
  };
  const term = (): Node => {
    let left = unary();
    while (isOp("*") || isOp("/") || isOp("%")) {
      const op = list[at++]!.value;
      const a = left, b = unary();
      left = op === "*" ? (l) => a(l) * b(l) : op === "/" ? (l) => a(l) / b(l) : (l) => a(l) % b(l);
    }
    return left;
  };
  const expr = (): Node => {
    let left = term();
    while (isOp("+") || isOp("-")) {
      const op = list[at++]!.value;
      const a = left, b = term();
      left = op === "+" ? (l) => a(l) + b(l) : (l) => a(l) - b(l);
    }
    return left;
  };
  if (!list.length) throw new Error("the expression is empty");
  const root = expr();
  if (at < list.length) throw new Error(`"${list[at]!.value}" is out of place`);
  return root;
}

/** The parameter names an expression reads (constants and functions are not names). Throws when it does not parse. */
export function expressionNames(text: string): string[] {
  const names = new Set<string>();
  parse(text, names);
  return [...names].filter((n) => CONSTANTS[n] === undefined);
}

/**
 * The value of an expression in stored units, reading each name from `values` (a parameter's value) or the constants.
 * Throws with a sentence a person reads when it does not parse, names an unknown value, or is not a finite number.
 */
export function evaluateExpression(text: string, values: Readonly<Record<string, number>>): number {
  const node = parse(text, new Set());
  const v = node((name) => {
    if (Object.prototype.hasOwnProperty.call(values, name)) return values[name]!;
    if (CONSTANTS[name] !== undefined) return CONSTANTS[name]!;
    throw new Error(`there is no parameter ${name}`);
  });
  if (!Number.isFinite(v)) throw new Error("the expression is not a finite number");
  return v;
}

/** Whether a text is a plain number (with an optional unit), not an expression of other values. */
export const isPlainNumber = (text: string): boolean => {
  try {
    const t = tokens(text);
    const sign = t[0]?.kind === "op" && (t[0].value === "-" || t[0].value === "+") ? 1 : 0;
    const rest = t.slice(sign);
    return rest[0]?.kind === "num" && (rest.length === 1 || (rest.length === 2 && rest[1]!.kind === "name" && UNIT_SCALE[rest[1]!.value] !== undefined));
  } catch {
    return false;
  }
};

/**
 * The value of every parameter with an `expression`, in the order the expressions read each other. A parameter
 * without one keeps its `value`. → the values by name, and the problem of each parameter whose expression could not
 * be evaluated (a cycle, an unknown name, a parse error); such a parameter keeps its stored `value`.
 */
export function resolveExpressions(
  params: Readonly<Record<string, { value: number; expression?: string }>>,
): { values: Record<string, number>; problems: Record<string, string> } {
  const values: Record<string, number> = {};
  const problems: Record<string, string> = {};
  const state = new Map<string, "busy" | "done">();
  const visit = (name: string, chain: string[]): void => {
    if (state.get(name) === "done") return;
    if (state.get(name) === "busy") throw new Error(`the expressions read each other in a loop: ${[...chain, name].join(" → ")}`);
    const p = params[name]!;
    state.set(name, "busy");
    try {
      if (p.expression !== undefined && p.expression.trim() !== "") {
        const reads = expressionNames(p.expression);
        for (const n of reads) if (params[n]) visit(n, [...chain, name]);
        values[name] = evaluateExpression(p.expression, values);
      } else values[name] = p.value;
    } catch (e) {
      problems[name] = e instanceof Error ? e.message : String(e);
      values[name] = p.value;
    } finally {
      state.set(name, "done");
    }
  };
  for (const name of Object.keys(params)) visit(name, []);
  return { values, problems };
}
