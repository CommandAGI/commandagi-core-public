// HOW A `.py` FILE'S ELEMENTS ARE EDITED — the Python half of the general write-back's emitters (`./source.ts`;
// docs/formats.md § code as the source of truth: the general engine).
//
// The map is not computed here: the file's run computes it with Python's own `ast`, in the sandbox, by the interpreter
// that runs the file (`sdk/python/commandagi/design/source.py`), in the one shape of `./source-map.ts`. An element is a
// call (`rect(x=40)`); its attributes are keyword arguments in snake case, its children its positional arguments. This
// file makes the minimal text edits of a keyword and an import, and writes Python literals; `./source.ts` edits the
// argument lists. Nothing else in the file changes, so its formatting and comments stay.
//
// PURE: text and spans in, edits out.

import type { TextEdit } from "./jsx-source.js";
import { attrName, attrSpellings, type SourceElement, type SourceImport } from "./source-map.js";

// ── Literals ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A value written as a Python literal: `3`, `"3k"`, `{"acMagnitude": 1}`, `True`, `None`. */
export function pyLiteral(value: unknown): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${value} cannot be written as a literal`);
    return Object.is(value, -0) ? "0" : String(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (Array.isArray(value)) return `[${value.map(pyLiteral).join(", ")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}: ${pyLiteral(v)}`).join(", ")}}`;
  }
  throw new Error(`${String(value)} cannot be written as a literal`);
}

/**
 * A text child (a paragraph's text): one literal, or, written over several lines (`split`), one literal per sentence on
 * lines of their own (Python joins adjacent literals), so an edit to a sentence changes one line.
 */
export function pyText(text: string, split: boolean): string {
  const sentences = split ? sentencesOf(text) : [text];
  return sentences.map(pyLiteral).join("\n");
}

/** A text's sentences, each with the space after it: where a line may break without changing the text. */
export const sentencesOf = (text: string) => text.split(/(?<=[.!?…:;] )(?=[^ ])/);

/** Whether `raw` is a plain one-quoted Python string (no prefix, not triple-quoted), so its quotes can be kept. */
const plainQuoted = (raw: string) => /^(["'])(?!\1\1)/.test(raw) && raw.endsWith(raw[0]!) && raw.length >= 2;

// ── Edits ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const lineStart = (s: string, at: number) => Math.max(s.lastIndexOf("\n", at - 1), s.lastIndexOf("\r", at - 1)) + 1;
const lineEnd = (s: string, at: number) => {
  const m = /[\r\n]/.exec(s.slice(at));
  return m ? at + m.index : s.length;
};
/** The end of the line's break (after `\n`, `\r\n` or `\r`). */
const afterBreak = (s: string, end: number) => (s.startsWith("\r\n", end) ? end + 2 : end < s.length ? end + 1 : end);
const indentAt = (s: string, at: number) => /^[ \t]*/.exec(s.slice(lineStart(s, at)))![0];
const startsLine = (s: string, at: number) => /^[ \t]*$/.test(s.slice(lineStart(s, at), at));
/** Only spaces, a comma (`comma`) and a comment between `at` and the line's end. */
const restIsBlank = (s: string, at: number, comma = false) => (comma ? /^[ \t]*,?[ \t]*(#.*)?$/ : /^[ \t]*(#.*)?$/).test(s.slice(at, lineEnd(s, at)));

/** Every argument of a call (positional, keyword), in order. */
function argsOf(el: SourceElement): { start: number; end: number }[] {
  return [...el.args, ...el.props].sort((a, b) => a.start - b.start);
}

/** Write `value` as keyword argument `name` of `el` (a TypeScript name): replace its value (keeping its quotes), or add
 * it last, spelled as the element's rule writes it (`frozen_rows`, `from_`, and `origin_mm__` for a name of its own). */
export function pySetProp(source: string, el: SourceElement, name: string, value: unknown): TextEdit {
  const prop = el.props.find((p) => attrSpellings("py", name).includes(p.name));
  if (prop && prop.valueStart !== undefined && prop.valueEnd !== undefined) {
    const raw = source.slice(prop.valueStart, prop.valueEnd);
    if (typeof value === "string" && plainQuoted(raw) && !/["'\\\n\r]/.test(value)) return { start: prop.valueStart, end: prop.valueEnd, text: `${raw[0]}${value}${raw[0]}` };
    return { start: prop.valueStart, end: prop.valueEnd, text: pyLiteral(value) };
  }
  const arg = `${attrName("py", name)}=${pyLiteral(value)}`;
  const close = el.close!;
  const last = argsOf(el).at(-1);
  if (!last) return { start: close, end: close, text: arg };
  // One argument per line: the new one gets a line of its own, indented as the last one, with the file's trailing comma.
  if (startsLine(source, last.start) && lineStart(source, last.start) !== lineStart(source, el.start)) {
    const indent = indentAt(source, last.start);
    const trailing = /^\s*,/.test(source.slice(last.end, close));
    if (trailing && restIsBlank(source, last.end, true)) {
      const at = lineEnd(source, last.end);
      return { start: at, end: at, text: `\n${indent}${arg},` };
    }
    return { start: last.end, end: last.end, text: `,\n${indent}${arg}` };
  }
  return { start: last.end, end: last.end, text: `, ${arg}` };
}

/** Remove keyword argument `name` of `el` (with its comma, or its line when it has one of its own). */
export function pyRemoveProp(source: string, el: SourceElement, name: string): TextEdit | null {
  const prop = el.props.find((p) => attrSpellings("py", name).includes(p.name));
  if (!prop) return null;
  const all = argsOf(el);
  const k = all.findIndex((a) => a.start === prop.start);
  if (startsLine(source, prop.start) && restIsBlank(source, prop.end, true) && lineStart(source, prop.start) !== lineStart(source, el.start)) {
    const start = lineStart(source, prop.start);
    return { start, end: afterBreak(source, lineEnd(source, prop.end)), text: "" };
  }
  const prev = all[k - 1], next = all[k + 1];
  if (prev) return { start: prev.end, end: prop.end, text: "" };
  if (next) return { start: prop.start, end: next.start, text: "" };
  const comma = /^\s*,\s*/.exec(source.slice(prop.end, el.close!));
  return { start: prop.start, end: prop.end + (comma ? comma[0].length : 0), text: "" };
}

/** Import `names` from `module` where the file imports from it already (none needed under `import *`). */
export function pyImport(source: string, imports: readonly SourceImport[], module: string, names: readonly string[]): TextEdit | null {
  const from = imports.find((i) => i.module === module);
  if (!from || from.star) return null;
  const have = new Set(from.names.map((n) => n.asname ?? n.name));
  const want = [...new Set(names)].filter((n) => !have.has(n)).sort();
  if (!want.length) return null;
  const list = from.names.map((n) => n.name);
  const sorted = list.every((n, i) => i === 0 || list[i - 1]! <= n);
  if (sorted && from.names.length) {
    // Each name goes before the first one it sorts before, keeping the list sorted.
    const all = [...from.names.map((n) => ({ ...n, added: false })), ...want.map((name) => ({ name, asname: null, start: -1, end: -1, added: true }))].sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    const first = from.names[0]!, lastName = from.names.at(-1)!;
    const span = source.slice(first.start, lastName.end);
    // A list on one line is rewritten whole (the names are the line); a list over several lines gets the new names at the end.
    if (!/[\r\n]/.test(span)) return { start: first.start, end: lastName.end, text: all.map((n) => (n.added ? n.name : source.slice(n.start, n.end))).join(", ") };
  }
  const lastName = from.names.at(-1);
  if (!lastName) return null;
  return { start: lastName.end, end: lastName.end, text: want.map((n) => `, ${n}`).join("") };
}

/**
 * The code with each comment and string blank, a string's line breaks too, so a string's lines are not lines of the
 * code. Offsets stay. A prefix needs no case: a backslash keeps the next character in the string under `r` too. A
 * string with no end (the text stops inside it, or a one-quoted string stops at its line's end) ends there.
 */
const pyBlanked = (text: string) =>
  text.replace(/#[^\r\n]*|(["'])\1\1(?:\\[\s\S]?|[^\\])*?(?:\1\1\1|$)|(["'])(?:\\\r\n|\\[\s\S]?|(?!\2)[^\\\r\n])*(?:\2|(?=[\r\n])|$)/g, (m) => " ".repeat(m.length));

/** A `def` or a `class`, from its line's start to the next line of the code at its indentation or less. */
export interface PyBlock {
  kind: "def" | "class";
  name: string;
  start: number;
  end: number;
  indent: number;
  parent: PyBlock | null;
}

/** Every `def` and `class` of the file. A line inside a bracket is no line of the code, so its indentation says nothing. */
function pyBlocks(text: string): PyBlock[] {
  const code = pyBlanked(text);
  const blocks: PyBlock[] = [];
  let open: PyBlock | null = null;
  let depth = 0;
  for (const line of code.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)) {
    if (!line[0]) break;
    const words = line[0].trimStart();
    if (depth === 0 && words) {
      const indent = line[0].length - words.length;
      for (; open && indent <= open.indent; open = open.parent) open.end = line.index;
      const head = /^(?:(?:async\s+)?(def)|(class))\s+(\w+)/.exec(words);
      if (head) blocks.push((open = { kind: head[1] ? "def" : "class", name: head[3]!, start: line.index, end: text.length, indent, parent: open }));
    }
    depth = Math.max(0, depth + (line[0].match(/[([{]/g)?.length ?? 0) - (line[0].match(/[)\]}]/g)?.length ?? 0));
  }
  return blocks;
}

/** The innermost block the code at `offset` is in. */
const blockAt = (blocks: readonly PyBlock[], offset: number): PyBlock | null => blocks.filter((b) => b.start <= offset && offset < b.end).at(-1) ?? null;
const enclosingDef = (from: PyBlock | null) => {
  let b = from;
  while (b && b.kind !== "def") b = b.parent;
  return b;
};

/** The innermost `def` the code at `offset` is in; null at module level. */
export const pyDefAt = (text: string, offset: number): PyBlock | null => enclosingDef(blockAt(pyBlocks(text), offset));

/**
 * The `def` that `name`, used at `offset`, reaches by Python's scoping: the last one before the use in its own scope,
 * then the last one in each function around it and at module level. A class's names reach only its own body. Position
 * cannot tell two `def`s of one scope in the two arms of an `if`: the last one stands for both.
 */
export function pyDefNamed(text: string, name: string, offset: number): PyBlock | null {
  const blocks = pyBlocks(text);
  const defsIn = (scope: PyBlock | null) => blocks.filter((b) => b.kind === "def" && b.name === name && b.parent === scope);
  const own = blockAt(blocks, offset);
  const here = defsIn(own).filter((b) => b.end <= offset).at(-1);
  if (here) return here;
  for (let scope = own; scope; ) {
    scope = enclosingDef(scope.parent);
    const found = defsIn(scope).at(-1);
    if (found) return found;
  }
  return null;
}

/**
 * Whether the code at `offset` is in a function other than the document's own: `main` at module level, or the function
 * at module level whose value the file sets as `result` or shows (a run's result, first found:
 * `sdk/python/commandagi/design`).
 */
export function pyHelper(text: string, offset: number): boolean {
  const fn = pyDefAt(text, offset);
  if (fn === null) return false;
  if (fn.parent !== null) return true;
  return fn.name !== "main" && ![...pyBlanked(text).matchAll(/^(?:result\s*=\s*|show_object\()(\w+)\(/gm)].some((m) => m[1] === fn.name);
}
