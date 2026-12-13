/// <reference path="./virtual.d.ts" />
// WHERE A CODE FILE'S JSX ELEMENTS ARE, AND HOW TO EDIT ONE — the JSX half of the general write-back
// (docs/formats.md § code as the source of truth: the general engine; `./source-map.ts` is the one shape).
//
// `scanJsx` reads the file with sucrase's own tokenizer (the one that compiles it, so a `<` that is a comparison or a
// generic is never taken for an element) and lists every JSX element in source order, in the source map's shape: its
// tag, its span, each attribute's span with its value when the value is a literal, its children (text as written,
// each `{…}`, each element), and where its tag ends (`jsx`). `instrumentJsx` writes `__source={i}` after each
// element's tag name, so the element a node came from is known at run time (the SDK's JSX runtime keeps `__source`
// off the props, as React does). The instrumented text has the same lines as the file, so an error's line is the
// file's.
//
// The edits (`setProp`, `removeProp`, `removeElement`, `insertChild`, `insertBefore`, `replaceChildren`) each return one
// `TextEdit` against the file's text and touch nothing else, so the file's formatting and comments stay. `applyEdits`
// applies several at once. `./source.ts` is the JSX emitter built on them.
//
// PURE: text in, data or text out.

import { parse } from "sucrase/dist/parser/index.js";
import { TokenType as tt } from "sucrase/dist/parser/tokenizer/types.js";
import type { JsxLayout, SourceAttr, SourceElement, SourceImport } from "./source-map.js";

export interface TextEdit {
  start: number;
  end: number;
  text: string;
}

/** The 1-based line and column of an offset. */
export function lineColumn(source: string, offset: number): { line: number; column: number } {
  return lineIndex(source)(offset);
}

/** `lineColumn` over one text, for many offsets: its line breaks are found once (a board file has thousands of elements). */
function lineIndex(source: string): (offset: number) => { line: number; column: number } {
  const breaks: number[] = [];
  for (let i = 0; i < source.length; i++) if (source.charCodeAt(i) === 10) breaks.push(i);
  return (offset) => {
    const end = Math.min(offset, source.length);
    // The number of breaks before `end`.
    let lo = 0, hi = breaks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (breaks[mid]! < end) lo = mid + 1;
      else hi = mid;
    }
    return { line: lo + 1, column: offset - (lo ? breaks[lo - 1]! : -1) };
  };
}

interface Token {
  type: number;
  start: number;
  end: number;
}

type FunctionScope = { startTokenIndex: number; endTokenIndex: number; isFunctionScope: boolean };

/**
 * Whether the token at an index is in a function other than the document's own declaration: what `export default` says,
 * directly or by name, or `export { X as default }`. A function's parameters and its body are two scopes of the parser with one end, so a function is
 * told by its end. A file with no default export says no document's function, and nothing in it is called a helper.
 */
function helperFunctions(source: string, tokens: readonly Token[], scopes: readonly FunctionScope[]): (i: number) => boolean {
  const word = (k: number) => source.slice(tokens[k]!.start, tokens[k]!.end);
  const functions = scopes.filter((s) => s.isFunctionScope && !(s.startTokenIndex === 0 && s.endTokenIndex === tokens.length));
  const exported = tokens.findIndex((t, k) => t.type === tt._export && tokens[k + 1]?.type === tt._default);
  /** `export { X as default }` names a declaration of this file; with a `from` it names another file's, which is no function here. */
  let alias = -1;
  if (exported < 0) {
    for (let k = 0; k < tokens.length && alias < 0; k++) {
      if (tokens[k]!.type !== tt._export || tokens[k + 1]?.type !== tt.braceL) continue;
      let close = k + 2;
      while (close < tokens.length && tokens[close]!.type !== tt.braceR) close++;
      if (tokens[close + 1]?.type === tt.name && word(close + 1) === "from") continue;
      for (let m = k + 3; m + 1 < close; m++) {
        if (tokens[m]!.type === tt.name && word(m) === "as" && tokens[m + 1]!.type === tt.name && word(m + 1) === "default" && tokens[m - 1]!.type === tt.name) alias = m - 1;
      }
    }
    if (alias < 0) return () => false;
  }
  let from = exported >= 0 ? exported + 2 : alias;
  if (tokens[from]?.type === tt.name && (alias >= 0 || (tokens[from + 1]?.type !== tt.parenL && tokens[from + 1]?.type !== tt.dot))) {
    const name = word(from);
    from = tokens.findIndex((t, k) => (t.type === tt._function || t.type === tt._const || t.type === tt._let || t.type === tt._var) && tokens[k + 1]?.type === tt.name && word(k + 1) === name);
  }
  const first = from < 0 ? undefined : functions.filter((s) => s.startTokenIndex >= from).sort((a, b) => a.startTokenIndex - b.startTokenIndex)[0];
  // An element before the first function is the declaration's value: the document has no function of its own.
  const own = first && !tokens.slice(from, first.startTokenIndex).some((t) => t.type === tt.jsxTagStart) ? first.endTokenIndex : null;
  return (i) => {
    const ends = functions.filter((s) => s.startTokenIndex <= i && i < s.endTokenIndex).map((s) => s.endTokenIndex);
    return !!ends.length && Math.min(...ends) !== own;
  };
}

/** Every JSX element of a `.tsx` / `.jsx` file, in source order. A file sucrase cannot parse has none. */
export function scanJsx(source: string, typescript = true): SourceElement[] {
  let tokens: Token[];
  let scopes: FunctionScope[];
  try {
    const parsed = parse(source, true, typescript, false);
    tokens = parsed.tokens as unknown as Token[];
    scopes = parsed.scopes;
  } catch {
    return [];
  }
  const helperAt = helperFunctions(source, tokens, scopes);
  const out: SourceElement[] = [];
  const lineColumn = lineIndex(source);
  /** Open elements, innermost last: an element's index, or -1 for a fragment. */
  const open: number[] = [];
  /** The brace depth of each open element's children: a `{` at that depth is one of its children. */
  const depthAt: number[] = [];
  let depth = 0;
  const parentOf = () => {
    for (let k = open.length - 1; k >= 0; k--) if (open[k]! >= 0) return open[k]!;
    return null;
  };
  let i = 0;
  const at = (k: number) => tokens[k]!;
  const text = (a: number, b: number) => source.slice(a, b);
  /** The index after a balanced `{ … }` that starts at token k. */
  const skipBraces = (k: number): number => {
    let depth = 0;
    for (; k < tokens.length; k++) {
      const t = at(k).type;
      if (t === tt.braceL || t === tt.dollarBraceL || t === tt.braceBarL) depth++;
      else if (t === tt.braceR || t === tt.braceBarR) {
        depth--;
        if (depth === 0) return k + 1;
      }
    }
    return k;
  };
  /** A JSX name (`a`, `a.b`, `a:b`) starting at token k: [its text's end, the index after it]. */
  const name = (k: number): [number, number] => {
    let end = at(k).end;
    k++;
    while (k + 1 < tokens.length && (at(k).type === tt.dot || at(k).type === tt.colon) && at(k + 1).type === tt.jsxName) {
      end = at(k + 1).end;
      k += 2;
    }
    return [end, k];
  };
  /** The element whose children the scan is in (null in code, or inside a `{…}` of one). */
  const childOf = (): number | null => (open.length && depthAt.at(-1) === depth ? parentOf() : null);
  while (i < tokens.length) {
    const tok = at(i);
    if (tok.type !== tt.jsxTagStart) {
      const host = childOf();
      if (host !== null && tok.type === tt.jsxText) out[host]!.jsx!.children.push({ kind: "text", start: tok.start, end: tok.end });
      else if (host !== null && tok.type === tt.braceL) {
        const end = at(skipBraces(i) - 1).end;
        const inner = text(tok.start + 1, end - 1).trim();
        // A comment (`{/* … */}`) or an empty container is not a child.
        if (inner && !/^\/\*[\s\S]*\*\/$/.test(inner)) {
          const lit = literal(inner);
          const line = lineColumn(tok.start).line;
          out[host]!.jsx!.children.push(lit.ok ? { kind: "expr", start: tok.start, end, line, literal: true, value: lit.value } : { kind: "expr", start: tok.start, end, line, literal: false, expr: inner });
        }
      }
      if (tok.type === tt.braceL || tok.type === tt.dollarBraceL || tok.type === tt.braceBarL) depth++;
      else if (tok.type === tt.braceR || tok.type === tt.braceBarR) depth--;
      i++;
      continue;
    }
    const next = tokens[i + 1];
    if (!next) break;
    if (next.type === tt.slash) {
      // A closing tag: `</name>` or `</>`.
      let k = i + 2;
      if (tokens[k]?.type === tt.jsxName) k = name(k)[1];
      const close = tokens[k];
      const top = open.pop();
      depthAt.pop();
      if (top !== undefined && top >= 0 && close) {
        out[top]!.end = close.end;
        out[top]!.jsx!.closeStart = tok.start;
      }
      i = k + 1;
      continue;
    }
    if (next.type === tt.jsxTagEnd) {
      open.push(-1); // a fragment
      depthAt.push(depth);
      i += 2;
      continue;
    }
    const [nameEnd, afterName] = name(i + 1);
    const { line, column } = lineColumn(tok.start);
    const tag = text(next.start, nameEnd);
    const jsx: JsxLayout = { nameEnd, openEnd: nameEnd, closeStart: tok.end, selfClosing: false, children: [] };
    const el: SourceElement = {
      index: out.length,
      tag,
      callee: tag,
      start: tok.start,
      end: tok.end,
      line,
      column,
      parent: parentOf(),
      props: [],
      args: [],
      spread: null,
      slot: null,
      looped: false,
      placed: true,
      ...(helperAt(i) ? { helper: true } : {}),
      jsx,
    };
    const host = childOf();
    if (host !== null) out[host]!.jsx!.children.push({ kind: "element", index: el.index });
    // An element outside any other is an expression (a helper's return, a value): nothing is removed or written beside it.
    // A top-level fragment's children are children all the same.
    if (el.parent === null) el.placed = open.length > 0 && depthAt.at(-1) === depth;
    out.push(el);
    let k = afterName;
    while (k < tokens.length) {
      const t = at(k);
      if (t.type === tt.jsxTagEnd) {
        jsx.openEnd = t.end;
        open.push(el.index);
        depthAt.push(depth);
        k++;
        break;
      }
      if (t.type === tt.slash && tokens[k + 1]?.type === tt.jsxTagEnd) {
        jsx.openEnd = el.end = jsx.closeStart = at(k + 1).end;
        jsx.selfClosing = true;
        k += 2;
        break;
      }
      if (t.type === tt.braceL) {
        const after = skipBraces(k);
        el.spread = { line: lineColumn(t.start).line, expr: text(t.start + 1, at(after - 1).start).replace(/^\s*\.\.\./, "").trim() };
        k = after;
        continue;
      }
      if (t.type !== tt.jsxName) {
        k++;
        continue;
      }
      const [propNameEnd, afterProp] = name(k);
      const prop: SourceAttr = { name: text(t.start, propNameEnd), start: t.start, end: propNameEnd, literal: true, value: true, line: lineColumn(t.start).line };
      k = afterProp;
      if (tokens[k]?.type === tt.eq) {
        const v = tokens[k + 1];
        if (v?.type === tt.string) {
          prop.valueStart = v.start;
          prop.valueEnd = prop.end = v.end;
          prop.value = stringLiteral(text(v.start, v.end));
          k += 2;
        } else if (v?.type === tt.braceL) {
          const after = skipBraces(k + 1);
          prop.valueStart = v.start;
          prop.valueEnd = prop.end = at(after - 1).end;
          const inner = text(v.start + 1, at(after - 1).start).trim();
          const lit = literal(inner);
          if (lit.ok) prop.value = lit.value;
          else {
            prop.literal = false;
            delete prop.value;
            prop.expr = inner;
          }
          k = after;
        } else {
          // `name=<x />`: an element as a value. It is the attribute's value, not a literal.
          prop.literal = false;
          delete prop.value;
          prop.expr = "a JSX element";
          k++;
        }
      }
      el.props.push(prop);
    }
    i = k;
  }
  // An element in a `{…}` of its parent (a `.map`, `cond && <X />`) is not one of its plain children: it may run more
  // than once, and a sibling written beside it would be inside that code.
  for (const el of out) {
    if (el.parent === null) continue;
    el.placed = out[el.parent]!.jsx!.children.some((c) => c.kind === "element" && c.index === el.index);
    el.looped = !el.placed || out[el.parent]!.looped;
  }
  return out;
}

/** The file with `__source={i}` written after each element's tag name (same lines, so errors keep their line). */
export function instrumentJsx(source: string, elements: readonly SourceElement[]): string {
  return applyEdits(source, jsxSourceEdits(elements));
}

/** The edits `instrumentJsx` makes, to apply with others at once. */
export function jsxSourceEdits(elements: readonly SourceElement[]): TextEdit[] {
  return elements.map((e) => ({ start: e.jsx!.nameEnd, end: e.jsx!.nameEnd, text: ` __source={${e.index}}` }));
}

// ── Literals ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A JSX attribute string's value: JSX has no escapes in one. */
function stringLiteral(raw: string): string {
  return raw.slice(1, -1);
}

// Sticky: each reads at the parser's place, never a copy of the rest of the text.
const KEY = /[A-Za-z_$][\w$]*/y;
const WORD = /(?:[-+]?(?:\d+\.?\d*(?:e[-+]?\d+)?|\.\d+(?:e[-+]?\d+)?)|true|false|null)/iy;

/** Where a literal's value is written in its text: its span, and each item's or entry's (an object's by key, in order). */
interface LiteralSpan {
  start: number;
  end: number;
  items?: LiteralSpan[];
  entries?: { key: string; span: LiteralSpan }[];
}

/** A JS literal's value: a string (a template literal without substitutions too), number, boolean, null, or an array or object of them. Anything else is not one. */
export function literal(text: string): { ok: true; value: unknown } | { ok: false } {
  const r = literalWithSpans(text);
  return r.ok ? { ok: true, value: r.value } : { ok: false };
}

/** `literal`, with the span of the value and of each value inside it. */
function literalWithSpans(text: string): { ok: true; value: unknown; span: LiteralSpan } | { ok: false } {
  let i = 0;
  const ws = () => {
    while (i < text.length && /\s/.test(text[i]!)) i++;
  };
  const fail = (): never => {
    throw new SyntaxError("not a literal");
  };
  /** One escape sequence at `i` (a backslash), decoded as JavaScript does. */
  const escape = (): string => {
    const n = text[++i];
    i++;
    switch (n) {
      case undefined: return fail();
      case "n": return "\n";
      case "t": return "\t";
      case "r": return "\r";
      case "b": return "\b";
      case "f": return "\f";
      case "v": return "\v";
      case "0":
        if (/\d/.test(text[i] ?? "")) return fail();
        return "\0";
      case "x": {
        const h = text.slice(i, i + 2);
        if (!/^[0-9a-fA-F]{2}$/.test(h)) return fail();
        i += 2;
        return String.fromCharCode(parseInt(h, 16));
      }
      case "u": {
        if (text[i] === "{") {
          const end = text.indexOf("}", i);
          const h = end < 0 ? "" : text.slice(i + 1, end);
          if (!/^[0-9a-fA-F]{1,6}$/.test(h) || parseInt(h, 16) > 0x10ffff) return fail();
          i = end + 1;
          return String.fromCodePoint(parseInt(h, 16));
        }
        const h = text.slice(i, i + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(h)) return fail();
        i += 4;
        return String.fromCharCode(parseInt(h, 16));
      }
      // A line continuation is nothing.
      case "\n": return "";
      case "\r":
        if (text[i] === "\n") i++;
        return "";
      default:
        if (/[1-9]/.test(n)) return fail();
        return n;
    }
  };
  // The span of the value read last: `value` leaves it here for the array or object that holds it.
  let last: LiteralSpan = { start: 0, end: 0 };
  let pending: Omit<LiteralSpan, "start" | "end"> = {};
  const value = (): unknown => {
    ws();
    const start = i;
    const v = valueAt();
    last = { ...pending, start, end: i };
    pending = {};
    return v;
  };
  const valueAt = (): unknown => {
    const c = text[i];
    if (c === "`") {
      // A template literal is a literal only without substitutions (`${…}` is code).
      let out = "";
      i++;
      while (i < text.length && text[i] !== "`") {
        if (text[i] === "$" && text[i + 1] === "{") fail();
        if (text[i] === "\\") out += escape();
        // JavaScript reads a raw CRLF or CR in a template as one line feed.
        else if (text[i] === "\r") {
          i++;
          if (text[i] === "\n") i++;
          out += "\n";
        } else out += text[i++];
      }
      if (text[i] !== "`") fail();
      i++;
      return out;
    }
    if (c === '"' || c === "'") {
      const q = c;
      let out = "";
      i++;
      while (i < text.length && text[i] !== q) {
        out += text[i] === "\\" ? escape() : text[i++];
      }
      if (text[i] !== q) fail();
      i++;
      return out;
    }
    if (c === "[") {
      i++;
      const arr: unknown[] = [], items: LiteralSpan[] = [];
      const done = () => ((pending = { items }), i++, arr);
      ws();
      if (text[i] === "]") return done();
      for (;;) {
        arr.push(value());
        items.push(last);
        ws();
        if (text[i] === ",") {
          i++;
          ws();
          if (text[i] === "]") return done();
          continue;
        }
        if (text[i] === "]") return done();
        fail();
      }
    }
    if (c === "{") {
      i++;
      const obj: Record<string, unknown> = {}, entries: { key: string; span: LiteralSpan }[] = [];
      const done = () => ((pending = { entries }), i++, obj);
      ws();
      if (text[i] === "}") return done();
      for (;;) {
        ws();
        let key: string;
        if (text[i] === '"' || text[i] === "'") key = value() as string;
        else {
          KEY.lastIndex = i;
          const m = KEY.exec(text);
          if (!m) fail();
          key = m![0];
          i += key.length;
        }
        ws();
        if (text[i] !== ":") fail();
        i++;
        obj[key] = value();
        entries.push({ key, span: last });
        ws();
        if (text[i] === ",") {
          i++;
          ws();
          if (text[i] === "}") return done();
          continue;
        }
        if (text[i] === "}") return done();
        fail();
      }
    }
    WORD.lastIndex = i;
    const m = WORD.exec(text);
    if (!m) fail();
    i += m![0].length;
    const w = m![0];
    return w === "true" ? true : w === "false" ? false : w === "null" ? null : Number(w);
  };
  try {
    const v = value();
    const span = last;
    ws();
    return i === text.length ? { ok: true, value: v, span } : { ok: false };
  } catch {
    return { ok: false };
  }
}

const plainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const sameLiteral = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, k) => sameLiteral(x, b[k]));
  if (plainObject(a) || plainObject(b)) {
    if (!plainObject(a) || !plainObject(b)) return false;
    const ka = Object.keys(a).filter((k) => a[k] !== undefined), kb = Object.keys(b).filter((k) => b[k] !== undefined);
    return ka.length === kb.length && ka.every((k, n) => kb[n] === k && sameLiteral(a[k], b[k]));
  }
  return Object.is(a, b) || (a === 0 && b === 0);
};

/**
 * `raw` (a literal as the file writes it) with `value` written into it, as the smallest change: a value inside it that
 * is the same keeps its text (its spacing, its lines, its quotes, `1.0`), one that differs is written anew, and an object
 * that gains keys after its own gets them after its last entry: on one line before its closing brace, else one line
 * each at its entries' indent, in its trailing-comma style. An array of another length, an object whose keys change
 * otherwise, and a value of another type are written whole. Null when `raw` is not a literal.
 */
export function keptLiteralText(raw: string, value: unknown): string | null {
  const parsed = literalWithSpans(raw);
  if (!parsed.ok) return null;
  const edits: TextEdit[] = [];
  const write = (span: LiteralSpan, was: unknown, now: unknown): void => {
    if (sameLiteral(was, now)) return;
    if (Array.isArray(was) && Array.isArray(now) && span.items && was.length === now.length) {
      was.forEach((x, k) => write(span.items![k]!, x, now[k]));
      return;
    }
    if (plainObject(was) && plainObject(now) && span.entries && span.entries.length === Object.keys(was).length) {
      const before = span.entries.map((e) => e.key), after = Object.keys(now).filter((k) => now[k] !== undefined);
      const oneLine = !raw.slice(span.start, span.end).includes("\n");
      if (before.every((k, n) => after[n] === k) && (after.length === before.length || before.length > 0)) {
        span.entries.forEach((e) => write(e.span, was[e.key], now[e.key]));
        const added = after.slice(before.length);
        const entry = (k: string) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${literalText(now[k])}`;
        if (added.length && oneLine) {
          const at = span.entries.at(-1)!.span.end;
          edits.push({ start: at, end: at, text: added.map((k) => `, ${entry(k)}`).join("") });
        } else if (added.length) {
          // One line each, at the indent of the line the last entry starts on, after its comma when it has one.
          const end = span.entries.at(-1)!.span.end, lineStart = raw.lastIndexOf("\n", span.entries.at(-1)!.span.start) + 1;
          const indent = /^[ \t]*/.exec(raw.slice(lineStart))![0];
          const comma = /^\s*,/.exec(raw.slice(end));
          const at = comma ? end + comma[0].length : end;
          edits.push({ start: at, end: at, text: added.map((k, n) => `${comma || n ? "" : ","}\n${indent}${entry(k)}${comma || n < added.length - 1 ? "," : ""}`).join("") });
        }
        return;
      }
    }
    edits.push({ start: span.start, end: span.end, text: literalText(now) });
  };
  write(parsed.span, parsed.value, value);
  return applyEdits(raw, edits);
}

/**
 * A value written as a JS literal: `3`, `"3k"`, `{ acMagnitude: 1 }`. A number is written exactly: the shortest text
 * that reads back as the same number (the file is the document's only copy, so a mesh's
 * float or a solved sketch point is never rounded; `127 + 12.7` stays `139.70000000000002`).
 */
export function literalText(value: unknown): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${value} cannot be written as a literal`);
    return Object.is(value, -0) ? "0" : String(value);
  }
  // A text of several lines is a template literal, so each of its lines is a line of the file.
  if (typeof value === "string" && value.includes("\n")) return `\`${value.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${").replace(/\r/g, "\\r")}\``;
  if (typeof value === "string" || value === null || typeof value === "boolean") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(literalText).join(", ")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (!entries.length) return "{}";
    return `{ ${entries.map(([k, v]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}: ${literalText(v)}`).join(", ")} }`;
  }
  throw new Error(`${String(value)} cannot be written as a literal`);
}

/** An attribute written as JSX: a bare `name` for true, `name="text"` for a string JSX takes as written (no quote, line break or entity), else `name={literal}`. */
export function attributeText(name: string, value: unknown): string {
  if (value === true) return name;
  if (typeof value === "string" && !/["\n&]/.test(value)) return `${name}="${value}"`;
  return `${name}={${literalText(value)}}`;
}

// ── Edits ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A line removed whole takes its line break with it, and an item written after it lands on that break (`\n` + the item),
 * so the two edits overlap by one character. Removing the break before the lines instead leaves the same text and the
 * landing at the end of the removal; a run of removed lines moves together.
 */
function withoutLandings(source: string, edits: readonly TextEdit[]): TextEdit[] {
  const insertions = edits.filter((e) => e.start === e.end);
  if (!insertions.length) return edits as TextEdit[];
  const out = edits.map((e) => ({ ...e }));
  const byEnd = new Map<number, TextEdit>();
  for (const e of out) if (e.text === "" && e.start < e.end && source[e.start - 1] === "\n") byEnd.set(e.end, e);
  for (const w of insertions) {
    let cur = source[w.start] === "\n" ? byEnd.get(w.start + 1) : undefined;
    while (cur && cur.start < w.start) {
      const from = cur.start;
      byEnd.delete(cur.end);
      cur.start -= 1;
      cur.end -= 1;
      byEnd.set(cur.end, cur);
      cur = byEnd.get(from);
    }
  }
  return out;
}

/**
 * Apply edits that do not overlap (an insertion at the end of a removal is kept after it). One pass over the text: a
 * file with thousands of edits (a routed board) must not copy the whole text once per edit.
 */
export function applyEdits(source: string, edits: readonly TextEdit[]): string {
  const sorted = withoutLandings(source, edits)
    .map((e, order) => ({ ...e, order }))
    .sort((a, b) => a.start - b.start || a.end - b.end || a.order - b.order);
  const parts: string[] = [];
  let at = 0;
  for (const e of sorted) {
    if (e.start < at) throw new Error(`two edits overlap at ${e.start}`);
    parts.push(source.slice(at, e.start), e.text);
    at = e.end;
  }
  parts.push(source.slice(at));
  return parts.join("");
}

const lineStart = (s: string, at: number) => s.lastIndexOf("\n", at - 1) + 1;
const lineEnd = (s: string, at: number) => {
  const n = s.indexOf("\n", at);
  return n < 0 ? s.length : n;
};
const indentAt = (s: string, at: number) => /^[ \t]*/.exec(s.slice(lineStart(s, at)))![0];
/** Whether only whitespace is between the line's start and `at`. */
const startsLine = (s: string, at: number) => /^[ \t]*$/.test(s.slice(lineStart(s, at), at));
const endsLine = (s: string, at: number) => /^[ \t]*$/.test(s.slice(at, lineEnd(s, at)));

/**
 * Write `value` as attribute `name` of `el`: replace the value of an attribute that is there (keeping its quotes or
 * braces), or add one before the end of the opening tag (on a line of its own when the attributes are one per line).
 * The caller refuses an attribute whose value is not a literal; this only writes.
 */
export function setProp(source: string, el: SourceElement, name: string, value: unknown): TextEdit {
  const prop = el.props.find((p) => p.name === name);
  if (prop) {
    if (prop.valueStart === undefined) return { start: prop.start, end: prop.end, text: attributeText(name, value) };
    const raw = source.slice(prop.valueStart, prop.valueEnd);
    // JSX takes a quoted attribute as written, but for its quote and an entity (`attributeText`): `to=".R1 > .pin2"`.
    if (typeof value === "string" && (raw.startsWith('"') || raw.startsWith("'")) && !/["'\n&]/.test(value))
      return { start: prop.valueStart, end: prop.valueEnd!, text: `${raw[0]}${value}${raw[0]}` };
    if (raw.startsWith("{")) {
      // Keep the spaces inside the braces as they were (`{ 3 }` stays spaced), and the text of every value inside a
      // literal that the edit does not change: an object written one key per line keeps its lines.
      const inner = raw.slice(1, -1);
      const lead = /^\s*/.exec(inner)![0], trail = /\s*$/.exec(inner)![0];
      return { start: prop.valueStart, end: prop.valueEnd!, text: `{${keptLiteralText(inner, value) ?? `${lead}${literalText(value)}${trail}`}}` };
    }
    return { start: prop.valueStart, end: prop.valueEnd!, text: `{${literalText(value)}}` };
  }
  const attr = attributeText(name, value);
  const last = el.props.at(-1);
  const anchor = last ? last.end : el.jsx!.nameEnd;
  // One attribute per line: the new one gets a line of its own, indented as the last one.
  if (last && startsLine(source, last.start) && lineStart(source, last.start) !== lineStart(source, el.start))
    return { start: anchor, end: anchor, text: `\n${indentAt(source, last.start)}${attr}` };
  return { start: anchor, end: anchor, text: ` ${attr}` };
}

/** Remove attribute `name` of `el` (with the space or line before it). */
export function removeProp(source: string, el: SourceElement, name: string): TextEdit | null {
  const prop = el.props.find((p) => p.name === name);
  if (!prop) return null;
  if (startsLine(source, prop.start) && endsLine(source, prop.end) && lineStart(source, prop.start) > 0)
    return { start: lineStart(source, prop.start) - 1, end: lineEnd(source, prop.end), text: "" };
  let start = prop.start;
  while (start > 0 && /[ \t]/.test(source[start - 1]!)) start--;
  return { start, end: prop.end, text: "" };
}

/** Remove an element: its whole lines when it is alone on them, else just its text. */
export function removeElement(source: string, el: SourceElement): TextEdit {
  if (startsLine(source, el.start) && endsLine(source, el.end)) {
    const end = lineEnd(source, el.end);
    return { start: lineStart(source, el.start), end: end < source.length ? end + 1 : end, text: "" };
  }
  return { start: el.start, end: el.end, text: "" };
}

/** The indentation of the line element `el` starts on. */
export function indentOf(source: string, el: SourceElement): string {
  return indentAt(source, el.start);
}

/** An element's text as lines, the lines after its first with `indent` (the indentation of its first line) taken off. */
export function relativeLines(text: string, indent: string): string[] {
  return text.split("\n").map((line, i) => (i === 0 ? line : line.startsWith(indent) ? line.slice(indent.length) : line.trimStart()));
}

/**
 * Insert `child` (the element's text, one line) into `parent`: after the element `after` (one of its children), else
 * as its last child. It goes on a line of its own, indented as its siblings (or two spaces in from the parent).
 * A parent that closes itself (`<group />`) is opened.
 */
export function insertChild(source: string, parent: SourceElement, after: SourceElement | null, child: string, siblings: readonly SourceElement[] = []): TextEdit {
  if (parent.jsx!.selfClosing) {
    const indent = indentAt(source, parent.start);
    // Only the tag's end is rewritten, so an attribute written into the same tag by the same edit does not overlap it.
    const tail = /\s*\/>$/.exec(source.slice(parent.start, parent.jsx!.openEnd))![0];
    return { start: parent.jsx!.openEnd - tail.length, end: parent.jsx!.openEnd, text: `>\n${indent}  ${child}\n${indent}</${parent.tag}>` };
  }
  if (after && endsLine(source, after.end)) {
    const end = lineEnd(source, after.end);
    return { start: end, end, text: `\n${indentAt(source, after.start)}${child}` };
  }
  // As the last child: on its own line before the closing tag.
  const sibling = siblings.at(-1);
  const indent = sibling ? indentAt(source, sibling.start) : `${indentAt(source, parent.start)}  `;
  if (startsLine(source, parent.jsx!.closeStart)) {
    const at = lineStart(source, parent.jsx!.closeStart);
    return { start: at, end: at, text: `${indent}${child}\n` };
  }
  return { start: parent.jsx!.closeStart, end: parent.jsx!.closeStart, text: `\n${indent}${child}\n${indentAt(source, parent.start)}` };
}

/**
 * Replace everything between `el`'s opening and closing tags with `content` (an element that closes itself is
 * opened: `<p />` becomes `<p>content</p>`). The caller refuses content that is not literal; this only writes.
 */
export function replaceChildren(source: string, el: SourceElement, content: string): TextEdit {
  if (el.jsx!.selfClosing) {
    const open = source.slice(el.start, el.jsx!.openEnd).replace(/\s*\/>$/, ">");
    return { start: el.start, end: el.end, text: `${open}${content}</${el.tag}>` };
  }
  return { start: el.jsx!.openEnd, end: el.jsx!.closeStart, text: content };
}

/** Insert `child` (one or more lines of element text) before the element `before`, on lines of its own at its indent. */
export function insertBefore(source: string, before: SourceElement, child: string): TextEdit {
  const indent = indentAt(source, before.start);
  if (startsLine(source, before.start)) {
    const at = lineStart(source, before.start);
    return { start: at, end: at, text: `${indent}${child}\n` };
  }
  return { start: before.start, end: before.start, text: `${child}\n${indent}` };
}

// ── What a file names, read without running it (docs/graph.md § the edges) ──────────────────────────────────────────

/** A string token's value, as JavaScript reads it (its escapes decoded). */
const stringValue = (text: string): string | null => {
  const v = literal(text);
  return v.ok && typeof v.value === "string" ? v.value : null;
};

/**
 * The modules a file imports or re-exports, in source order, read by sucrase's tokenizer: each `import … from "m"`,
 * `import "m"`, `import x = require("m")`, `export … from "m"` and `import("m")` of a string. A specifier computed at run
 * time is no module here. A file sucrase cannot parse names none.
 */
export function moduleSpecifiers(source: string, typescript = true): string[] {
  let tokens: Token[];
  try {
    tokens = parse(source, true, typescript, false).tokens as unknown as Token[];
  } catch {
    return [];
  }
  const word = (k: number) => source.slice(tokens[k]!.start, tokens[k]!.end);
  const out: string[] = [];
  const push = (k: number) => {
    const v = stringValue(word(k));
    if (v !== null) out.push(v);
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!.type;
    if (t === tt._import) {
      if (tokens[i + 1]?.type === tt.parenL) {
        if (tokens[i + 2]?.type === tt.string && tokens[i + 3]?.type === tt.parenR) push(i + 2);
        continue;
      }
      // A static import's specifier is its first string: before it come only names, braces, commas, `*`, `as`, `type`.
      for (let k = i + 1; k < tokens.length; k++) {
        const u = tokens[k]!.type;
        if (u === tt.string) {
          push(k);
          break;
        }
        if (u === tt.semi || u === tt._import || u === tt._export || u === tt.eof) break;
      }
    } else if (t === tt._export) {
      // `export { a } from "m"` and `export * from "m"`: the string right after `from`, before the statement ends.
      let depth = 0;
      for (let k = i + 1; k < tokens.length; k++) {
        const u = tokens[k]!.type;
        if (u === tt.braceL) depth++;
        else if (u === tt.braceR) depth--;
        else if (u === tt.string && depth === 0 && tokens[k - 1]!.type === tt.name && word(k - 1) === "from") {
          push(k);
          break;
        } else if (depth === 0 && u !== tt.star && u !== tt.name && u !== tt.comma) break;
      }
    }
  }
  return out;
}

/**
 * The file's module-level string constants (`const folder = "../x/";`, or a template literal with no substitution):
 * what a template literal of an attribute may be folded over. A constant whose value goes on past the literal
 * (`"a" + b`) is not one.
 */
function stringConstants(source: string, tokens: readonly Token[]): Map<string, string> {
  const consts = new Map<string, string>();
  const word = (k: number) => source.slice(tokens[k]!.start, tokens[k]!.end);
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!.type;
    if (t === tt.braceL || t === tt.parenL || t === tt.bracketL || t === tt.dollarBraceL) depth++;
    else if (t === tt.braceR || t === tt.parenR || t === tt.bracketR) depth--;
    if (depth !== 0 || t !== tt._const || tokens[i + 1]?.type !== tt.name || tokens[i + 2]?.type !== tt.eq) continue;
    let value: string | null = null, end = i + 4;
    if (tokens[i + 3]?.type === tt.string) value = stringValue(word(i + 3));
    else if (tokens[i + 3]?.type === tt.backQuote && tokens[i + 4]?.type === tt.template && tokens[i + 5]?.type === tt.backQuote) {
      value = stringValue(`\`${word(i + 4)}\``);
      end = i + 6;
    }
    const next = tokens[end];
    const ends = !next || next.type === tt.semi || next.type === tt.comma || next.type === tt.eof || source.slice(tokens[end - 1]!.end, next.start).includes("\n");
    if (value !== null && ends) consts.set(word(i + 1), value);
  }
  return consts;
}

/** An attribute's expression folded to a string when it is a template literal of text and module string constants. */
function foldTemplate(expr: string, consts: ReadonlyMap<string, string>): string | null {
  const text = `(${expr});`;
  let tokens: Token[];
  try {
    tokens = parse(text, true, true, false).tokens as unknown as Token[];
  } catch {
    return null;
  }
  const word = (k: number) => text.slice(tokens[k]!.start, tokens[k]!.end);
  if (tokens[0]?.type !== tt.parenL || tokens[1]?.type !== tt.backQuote) return null;
  let out = "", k = 2;
  for (; k < tokens.length && tokens[k]!.type !== tt.backQuote; k++) {
    const t = tokens[k]!.type;
    if (t === tt.template) {
      const v = stringValue(`\`${word(k)}\``);
      if (v === null) return null;
      out += v;
    } else if (t === tt.dollarBraceL && tokens[k + 1]?.type === tt.name && tokens[k + 2]?.type === tt.braceR && consts.has(word(k + 1))) {
      out += consts.get(word(k + 1))!;
      k += 2;
    } else return null;
  }
  return tokens[k]?.type === tt.backQuote && tokens[k + 1]?.type === tt.parenR ? out : null;
}

/**
 * Every JSX element of a file with the attributes whose values are known without running it: a literal (a string, a
 * number, an array or object of literals), a template literal of text and module string constants, or a bare
 * attribute (true). An attribute computed at run time is left out. → [{ tag, line, props }].
 */
export function staticElements(source: string, typescript = true): { tag: string; line: number; props: Record<string, unknown> }[] {
  const elements = scanJsx(source, typescript);
  if (!elements.length) return [];
  let consts: Map<string, string>;
  try {
    consts = stringConstants(source, parse(source, true, typescript, false).tokens as unknown as Token[]);
  } catch {
    consts = new Map();
  }
  return elements.map((e) => {
    const props: Record<string, unknown> = {};
    for (const p of e.props) {
      if (p.literal) props[p.name] = p.value === undefined ? true : p.value;
      else if (typeof p.expr === "string") {
        const v = foldTemplate(p.expr, consts);
        if (v !== null) props[p.name] = v;
      }
    }
    return { tag: e.tag, line: e.line, props };
  });
}

/** The file's named imports (`import { A, B as C } from "m"`), in the source map's shape. */
export function jsxImports(source: string): SourceImport[] {
  const out: SourceImport[] = [];
  const re = /\bimport\s*(?:type\s+)?\{([^}]*)\}\s*from\s*(["'])([^"']+)\2\s*;?/g;
  for (let m: RegExpExecArray | null; (m = re.exec(source)); ) {
    const open = m.index + m[0].indexOf("{") + 1;
    const names: SourceImport["names"] = [];
    const inner = m[1]!;
    const item = /([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?/g;
    for (let n: RegExpExecArray | null; (n = item.exec(inner)); ) {
      if (n[1] === "type") continue;
      names.push({ name: n[1]!, asname: n[2] ?? null, start: open + n.index, end: open + n.index + n[0].length });
    }
    out.push({ module: m[3]!, star: false, names, group: [open, open + inner.length], start: m.index, end: m.index + m[0].length });
  }
  return out;
}

// ── Writing elements ────────────────────────────────────────────────────────────────────────────────────────────

/** Marks a line of a template literal's value inside an element's lines: its text is the value's, never indented. */
export const RAW_LINE = "\u0000";
/** `lines` as text: the first as it is, each after it indented by `indent` (a template literal's lines kept as they are). */
export function joinLines(lines: readonly string[], indent: string): string {
  return lines.map((l, i) => (l.startsWith(RAW_LINE) ? l.slice(1) : i ? indent + l : l)).join("\n");
}

const ENTITY = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\{/g, "&#123;").replace(/\}/g, "&#125;");
/** Plain text as JSX text: `& < > { }` as entities, a line break as a space (JSX has no other way to say them). */
export const jsxText = (s: string) => ENTITY(s.replace(/\n/g, " "));

/**
 * Content (texts and inline elements) as JSX children. Inline when it fits in `width` and `multiline` is false; else
 * one sentence per line, indented by `indent` + two spaces. A line only breaks where JSX joins with a space: after a
 * sentence's end, in text outside any element, before text. `inline` writes an element on one line.
 */
export function jsxContent(parts: readonly ({ text: string } | { element: string })[], indent: string, room: number, multiline: boolean): string {
  // A text with a line break (a code block's) is a string literal: JSX text says a line break as a space.
  const pieces = parts.map((p) =>
    "text" in p ? (p.text.includes("\n") ? { text: `{${JSON.stringify(p.text)}}`, prose: false } : { text: jsxText(p.text), prose: true }) : { text: p.element, prose: false },
  );
  const inline = pieces.map((p) => p.text).join("");
  if (!inline) return "";
  // JSX drops whitespace at the start and the end of a line that breaks: say it with {" "}.
  const lead = /^\s/.test(inline) ? `{" "}` : "", trail = /\s$/.test(inline) ? `{" "}` : "";
  if (!multiline && inline.length <= room && !inline.includes("\n")) return inline;
  const lines = [""];
  for (const p of pieces) {
    // A break replaces exactly one space after a sentence's end, inside text outside any element.
    const sentences = p.prose ? p.text.split(/(?<=[.!?…:;]) (?=[^ ])/) : [p.text];
    sentences.forEach((s, k) => (k === 0 ? (lines[lines.length - 1] += s) : lines.push(s)));
  }
  lines[0] = lead + lines[0]!.trimStart();
  lines[lines.length - 1] = lines.at(-1)!.trimEnd() + trail;
  return `\n${lines.map((l) => `${indent}  ${l}`).join("\n")}\n${indent}`;
}
