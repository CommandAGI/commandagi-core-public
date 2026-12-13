/// <reference path="./virtual.d.ts" />
// WHERE A FILE CALLS THE SDK, AND HOW TO EDIT A CALL — the SDK's call form in the general write-back (docs/formats.md §
// code as the source of truth: the SDK's call form; `./source-map.ts` is the one shape).
//
// A `.ts` file carries no JSX and `part(…)` makes no element, so a run cannot say which call declared a node on its own.
// `scanCalls` reads the file with sucrase's tokenizer and lists each call of a name the file imports from the SDK as an
// element: its tag (the SDK's name, whatever the file imports it as), its span, and the keys of its object of options
// (the last object written as an argument) as attributes, with each value's span, nested lists and objects among them.
// `callEdits` wraps each call as `__commandagiDeclared(k, call)` (same lines): the run (`./declare.ts`) keeps `k` on the
// node the call returned, and counts how often it ran. A file written in Python is mapped by its own run, the same way
// (`sdk/python/commandagi/design/source.py`): its keywords are these keys.
//
// A key after a `...spread` is the key's; a key before one may be overwritten by it, so it is no literal, and a key the
// call does not write may come from it (`spread`). `setCallProp` and `removeCallProp` write `key: value` in the object.
//
// PURE: text in, data or text out.

import { parse } from "sucrase/dist/parser/index.js";
import { TokenType as tt } from "sucrase/dist/parser/tokenizer/types.js";
import { HELPER_MODULE } from "./helper-record.js";
import { jsxImports, lineColumn, literal, literalText, type TextEdit } from "./jsx-source.js";
import type { SourceArg, SourceAttr, SourceElement } from "./source-map.js";

interface Token {
  type: number;
  start: number;
  end: number;
}

const SDK_MODULES = new Set(["commandagi/design", "commandagi"]);
const OPEN = new Set<number>([tt.parenL, tt.bracketL, tt.braceL, tt.dollarBraceL, tt.braceBarL]);
const CLOSE = new Set<number>([tt.parenR, tt.bracketR, tt.braceR, tt.braceBarR]);

/** The names a file imports from the SDK: as written → the SDK's name; and the objects it imports the SDK as. */
export function sdkNames(source: string): { names: Map<string, string>; objects: Set<string> } {
  const names = new Map<string, string>();
  for (const imported of jsxImports(source))
    if (SDK_MODULES.has(imported.module)) for (const n of imported.names) names.set(n.asname ?? n.name, n.name);
  const objects = new Set<string>();
  for (const m of source.matchAll(/\bimport\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*["']([^"']+)["']/g)) if (SDK_MODULES.has(m[2]!)) objects.add(m[1]!);
  return { names, objects };
}

/** Tokens of a file, written with JSX or (a `.ts` whose `<T>x` is no JSX) without. Null: sucrase reads neither. */
function tokensOf(source: string): Token[] | null {
  for (const jsx of [true, false]) {
    try {
      return parse(source, jsx, true, false).tokens as unknown as Token[];
    } catch {
      // The other reading, or none: the compile step reports the syntax error.
    }
  }
  return null;
}

/**
 * The functions around an offset of a file, innermost first: each by the offset its head starts at (its parameters, or
 * its body when it has none) and where it ends. A function's parameters and its body are two scopes of the parser with
 * one end, so a function is told by its end. A file sucrase cannot read has none.
 */
export function functionsAround(source: string): (offset: number) => { start: number; end: number }[] {
  type Scope = { startTokenIndex: number; endTokenIndex: number; isFunctionScope: boolean };
  let parsed: { tokens: Token[]; scopes: Scope[] } | null = null;
  for (const jsx of [true, false]) {
    try {
      parsed = parse(source, jsx, true, false) as unknown as { tokens: Token[]; scopes: Scope[] };
      break;
    } catch {
      // The other reading, or none.
    }
  }
  if (!parsed) return () => [];
  const { tokens, scopes } = parsed;
  const heads = new Map<number, number>();
  for (const s of scopes)
    if (s.isFunctionScope && !(s.startTokenIndex === 0 && s.endTokenIndex === tokens.length)) heads.set(s.endTokenIndex, Math.min(heads.get(s.endTokenIndex) ?? Infinity, s.startTokenIndex));
  const offsetOf = (k: number) => (k < tokens.length ? tokens[k]!.start : source.length);
  return (offset) => {
    const i = tokens.findIndex((t) => t.start >= offset);
    if (i < 0) return [];
    return [...heads]
      .filter(([end, start]) => start <= i && i < end)
      .sort(([a], [b]) => a - b)
      .map(([end, start]) => ({ start: offsetOf(start), end: offsetOf(end) }));
  };
}

/** How a file's tokens are read as calls: brackets, argument lists, values and objects of keys. */
function tokenReader(source: string, tokens: Token[]) {
  const at = (k: number) => tokens[k]!;
  const text = (t: Token) => source.slice(t.start, t.end);
  const lineOf = (offset: number) => lineColumn(source, offset).line;

  /** The index of the token that closes the bracket at `k`. */
  const closing = (k: number): number => {
    let depth = 0;
    for (let i = k; i < tokens.length; i++) {
      if (OPEN.has(at(i).type)) depth++;
      else if (CLOSE.has(at(i).type) && --depth === 0) return i;
    }
    return tokens.length - 1;
  };
  /** The token ranges between `from` and `to` split at their top-level commas (a trailing comma adds none). */
  const items = (from: number, to: number): [number, number][] => {
    const out: [number, number][] = [];
    let start = from, depth = 0;
    for (let i = from; i < to; i++) {
      if (OPEN.has(at(i).type)) depth++;
      else if (CLOSE.has(at(i).type)) depth--;
      else if (at(i).type === tt.comma && depth === 0) {
        out.push([start, i]);
        start = i + 1;
      }
    }
    if (start < to) out.push([start, to]);
    return out;
  };
  /** The value written in tokens `[a, b)`: its span, its literal or expression, and its nested lists and objects. */
  const valueOf = (name: string, a: number, b: number): SourceAttr => {
    const start = at(a).start, end = at(b - 1).end;
    const raw = source.slice(start, end);
    const lit = literal(raw);
    const attr: SourceAttr = { name, start, end, valueStart: start, valueEnd: end, line: lineOf(start), literal: lit.ok, ...(lit.ok ? { value: lit.value } : { expr: raw }) };
    if (at(a).type === tt.bracketL && closing(a) === b - 1) {
      const entries = items(a + 1, b - 1);
      if (!entries.some(([x]) => at(x).type === tt.ellipsis)) attr.items = entries.map(([x, y], i) => valueOf(`${name}[${i}]`, x, y));
    } else if (at(a).type === tt.braceL && closing(a) === b - 1) {
      const { props, spread } = objectOf(a, b - 1);
      if (!spread) attr.entries = props;
    }
    return attr;
  };
  /** The keys of the object whose `{` is token `open` and whose `}` is `close`. */
  const objectOf = (open: number, close: number): { props: SourceAttr[]; spread: SourceElement["spread"] } => {
    const props: SourceAttr[] = [];
    let spread: SourceElement["spread"] = null;
    for (const [x, y] of items(open + 1, close)) {
      if (at(x).type === tt.ellipsis) {
        const raw = source.slice(at(x).start, at(y - 1).end);
        spread = { line: lineOf(at(x).start), expr: raw };
        // A key before a spread may be overwritten by it: it is the spread's to say.
        for (const p of props) {
          p.literal = false;
          delete p.value;
          delete p.items;
          delete p.entries;
          p.expr = raw;
        }
        continue;
      }
      const whole = { start: at(x).start, end: at(y - 1).end };
      const named = at(x).type === tt.string ? JSON.stringify(literal(text(at(x))).ok ? (literal(text(at(x))) as { value: unknown }).value : "").slice(1, -1) : text(at(x));
      if (at(x + 1)?.type === tt.colon && x + 2 < y) {
        props.push({ ...valueOf(named, x + 2, y), ...whole });
        continue;
      }
      // `{ width }`, a method or a computed key: code.
      const raw = source.slice(whole.start, whole.end);
      props.push({ name: named, ...whole, valueStart: whole.start, valueEnd: whole.end, line: lineOf(whole.start), literal: false, expr: raw });
    }
    return { props, spread };
  };

  /** A positional argument: its span and its value. */
  const argOf = (x: number, y: number): SourceArg => {
    const { start, end, line, literal, value, expr, items } = valueOf("", x, y);
    return { start, end, line, literal, ...(literal ? { value } : { expr: expr! }), ...(items ? { items } : {}) } as SourceArg;
  };
  /** The call whose callee's first token is `first`, its last `name`, and whose `(` is `open`. */
  const callAt = (index: number, tag: string, first: number, name: number, open: number): SourceElement => {
    const close = closing(open);
    const { line, column } = lineColumn(source, at(first).start);
    const el: SourceElement = {
      index,
      tag,
      callee: source.slice(at(first).start, at(name).end),
      start: at(first).start,
      end: at(close).end,
      line,
      column,
      parent: null,
      props: [],
      args: [],
      open: at(open).end,
      close: at(close).start,
      spread: null,
      slot: null,
      looped: false,
      placed: false,
    };
    const args = items(open + 1, close);
    const object = args.filter(([x, y]) => at(x).type === tt.braceL && closing(x) === y - 1).at(-1);
    if (object) {
      const [x, y] = object;
      const { props, spread } = objectOf(x, y - 1);
      el.props = props;
      el.spread = spread;
      el.options = { open: at(x).end, close: at(y - 1).start };
    }
    el.args = args.filter((a) => a !== object && at(a[0]).type !== tt.ellipsis).map(([x, y]) => argOf(x, y));
    // A spread argument (`box(...args)`) may be the options.
    const splat = args.find(([x]) => at(x).type === tt.ellipsis);
    if (splat && !el.spread) el.spread = { line: lineOf(at(splat[0]).start), expr: source.slice(at(splat[0]).start, at(splat[1] - 1).end) };
    return el;
  };
  return { at, text, callAt };
}

/** Each call of a name the file imports from the SDK, in source order. A file sucrase cannot parse has none. */
export function scanCalls(source: string): SourceElement[] {
  const { names, objects } = sdkNames(source);
  if (!names.size && !objects.size) return [];
  // Most documents import tags and call nothing: the file is not read twice for them.
  const called = [...names.keys(), ...objects].map((n) => n.replace(/\$/g, "\\$")).join("|");
  if (!new RegExp(`(?:^|[^\\w$.])(?:${called})\\s*[(<.]`).test(source)) return [];
  const tokens = tokensOf(source);
  if (!tokens) return [];
  const { at, text, callAt } = tokenReader(source, tokens);

  const out: SourceElement[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = at(i);
    if (t.type !== tt.name) continue;
    const before = i > 0 ? at(i - 1).type : -1;
    if (before === tt.dot || before === tt.questionDot) continue;
    let tag: string | undefined, name = i;
    if (objects.has(text(t)) && at(i + 1)?.type === tt.dot && at(i + 2)?.type === tt.name) {
      name = i + 2;
      tag = text(at(name));
    } else tag = names.get(text(t));
    if (tag === undefined) continue;
    let open = name + 1;
    // A type's arguments (`box<T>(…)`).
    if (tokens[open]?.type === tt.lessThan) {
      let depth = 0;
      for (; open < tokens.length; open++) {
        if (at(open).type === tt.lessThan) depth++;
        else if (at(open).type === tt.greaterThan && --depth === 0) break;
      }
      open++;
    }
    if (tokens[open]?.type !== tt.parenL) continue;
    out.push(callAt(out.length, tag, i, name, open));
  }
  return out;
}

/**
 * The method calls written in `[from, to)` whose name is one of `names` (`s.rect(…)`, `.circle(…)`), in order. Such a
 * call starts at its name, so a chain keeps its receiver.
 */
export function scanMethods(source: string, from: number, to: number, names: ReadonlySet<string>): SourceElement[] {
  const tokens = tokensOf(source);
  if (!tokens) return [];
  const { at, text, callAt } = tokenReader(source, tokens);
  const out: SourceElement[] = [];
  for (let i = 1; i + 1 < tokens.length; i++) {
    if (at(i).start < from || at(i).end > to || at(i - 1).type !== tt.dot || at(i).type !== tt.name || at(i + 1).type !== tt.parenL) continue;
    if (names.has(text(at(i)))) out.push(callAt(out.length, text(at(i)), i, i, i + 1));
  }
  return out;
}

/** The edits that wrap each call so a run knows it (same lines, so errors keep their line). */
export function callEdits(calls: readonly SourceElement[]): TextEdit[] {
  if (!calls.length) return [];
  return [
    { start: 0, end: 0, text: `import { declared as __commandagiDeclared } from "${HELPER_MODULE}"; ` },
    ...calls.flatMap((c) => [
      { start: c.start, end: c.start, text: `__commandagiDeclared(${c.index}, ` },
      { start: c.end, end: c.end, text: ")" },
    ]),
  ];
}

const startsLine = (s: string, at: number) => /^[ \t]*$/.test(s.slice(s.lastIndexOf("\n", at - 1) + 1, at));
const indentAt = (s: string, at: number) => /^[ \t]*/.exec(s.slice(s.lastIndexOf("\n", at - 1) + 1))![0];
const keyText = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));

/** Write `name: value` in the call's object: over the value that is there, or as its last key. */
export function setCallProp(source: string, el: SourceElement, name: string, value: unknown): TextEdit {
  const prop = el.props.find((p) => p.name === name);
  if (prop) return { start: prop.valueStart!, end: prop.valueEnd!, text: literalText(value) };
  const entry = `${keyText(name)}: ${literalText(value)}`;
  const { open, close } = el.options!;
  const last = el.props.at(-1);
  if (!last) return { start: open, end: close, text: ` ${entry} ` };
  const after = source.slice(last.end, close);
  const comma = after.indexOf(",");
  // One key per line: the new one takes a line of its own, indented as the last one.
  if (startsLine(source, last.start) && last.start > open && source.slice(open, last.start).includes("\n")) {
    const end = comma >= 0 ? last.end + comma + 1 : last.end;
    return { start: end, end, text: `${comma >= 0 ? "" : ","}\n${indentAt(source, last.start)}${entry}${comma >= 0 ? "," : ""}` };
  }
  return { start: last.end, end: last.end, text: `, ${entry}` };
}

/** Take a key out of the call's object, with its comma. */
export function removeCallProp(source: string, el: SourceElement, name: string): TextEdit | null {
  const i = el.props.findIndex((p) => p.name === name);
  if (i < 0) return null;
  const p = el.props[i]!, next = el.props[i + 1], prev = el.props[i - 1];
  if (next) return { start: p.start, end: next.start, text: "" };
  if (prev) return { start: prev.end, end: p.end, text: "" };
  const { open, close } = el.options!;
  return { start: open, end: close, text: "" };
}
