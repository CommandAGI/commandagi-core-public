// HOW A `.rs` FILE'S ELEMENTS ARE EDITED — the Rust half of the general write-back's emitters (`./source.ts`;
// docs/formats.md § code as the source of truth: the general engine).
//
// The map is not computed here: `syn`, Rust's own parser, computes it (`sdk/rust/map`, compiled to `rs-map.wasm` and
// run in the code worker, `./rust.ts`), in the one shape of `./source-map.ts`. An element is a call of a function by
// path with its attributes chained on it as methods (`rect().x(40)`); a container's children are one list argument
// (`layer([rect(), …])`). This file makes the minimal text edits of a method and a `use`, and writes Rust literals;
// `./source.ts` edits the children lists. Nothing else in the file changes, so its formatting and comments stay.
//
// PURE: text and spans in, edits out.

import type { TextEdit } from "./jsx-source.js";
import { attrSpellings, type SourceElement, type SourceImport } from "./source-map.js";

// ── Literals ──────────────────────────────────────────────────────────────────────────────────────────────────────

const rsString = (value: string) =>
  `"${value.replace(/[\\"\n\r\t]|[\u0000-\u001f]/g, (c) => ({ "\\": "\\\\", '"': '\\"', "\n": "\\n", "\r": "\\r", "\t": "\\t" })[c] ?? `\\u{${c.charCodeAt(0).toString(16)}}`)}"`;

/** JSON text in a raw string, as the SDK's `json(…)` takes it. */
function rsJson(value: unknown): string {
  const text = JSON.stringify(value);
  let hashes = "#";
  while (text.includes(`"${hashes}`)) hashes += "#";
  return `json(r${hashes}"${text}"${hashes})`;
}

/** The kind of an array a Rust array literal can say (all one kind, nested arrays all one length), or null. */
function arrayKind(v: unknown[]): string | null {
  if (!v.length) return null;
  const kinds = v.map((x) => (typeof x === "number" ? (Number.isFinite(x) ? "n" : null) : typeof x === "string" ? "s" : typeof x === "boolean" ? "b" : Array.isArray(x) ? (arrayKind(x) === null ? null : `[${arrayKind(x)};${x.length}]`) : null));
  return kinds.every((k) => k !== null && k === kinds[0]) ? kinds[0]! : null;
}

/**
 * A value written as a Rust literal: `114.3`, `90`, `"3k"`, `true`; an array of one kind as an array literal (its
 * numbers all floats when one has a fraction: `[1.0, 2.5]`); anything else (an object, an empty or mixed array, null)
 * as JSON text: `json(r#"{"acMagnitude":1}"#)`.
 */
/** An integer-valued number as a Rust float literal: `3.0`, `1e21` (an exponent has no plus). */
function rsFloat(x: number): string {
  const s = String(x).replace("e+", "e");
  return /[.e]/.test(s) ? s : `${s}.0`;
}

export function rsLiteral(value: unknown): string {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`${value} cannot be written as a literal`);
    // An integer literal with no suffix is an i32 in Rust: a larger one (an epoch-millisecond time) says i64.
    if (Number.isInteger(value) && Math.abs(value) >= 2 ** 63) return rsFloat(value);
    if (Number.isInteger(value) && (value > 2147483647 || value < -2147483648)) return `${value}_i64`;
    return Object.is(value, -0) ? "0" : String(value).replace("e+", "e");
  }
  if (typeof value === "string") return rsString(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value) && arrayKind(value) !== null) {
    const floats = JSON.stringify(value).match(/-?\d+(\.\d+)?(e[-+]?\d+)?/gi)?.some((n) => !/^-?\d+$/.test(n)) ?? false;
    const write = (x: unknown): string =>
      Array.isArray(x) ? `[${x.map(write).join(", ")}]` : typeof x === "number" && floats && Number.isInteger(x) ? rsFloat(x) : rsLiteral(x);
    return write(value);
  }
  if (value === undefined) throw new Error("undefined cannot be written as a literal");
  return rsJson(value);
}

/**
 * A text child written over several lines: one string per sentence, each an entry of the list it is in (the SDK joins
 * adjacent texts), so an edit to a sentence changes one line.
 */
export function rsText(text: string, indent: string, split: boolean): string {
  const sentences = split ? text.split(/(?<=[.!?…:;] )(?=[^ ])/) : [text];
  return sentences.map(rsLiteral).join(`,\n${indent}`);
}

/** A plain `"…"` string literal (not raw, not a byte string), whose quotes can be kept. */
const plainQuoted = (raw: string) => raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"');

// ── Edits ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const lineStart = (s: string, at: number) => Math.max(s.lastIndexOf("\n", at - 1), s.lastIndexOf("\r", at - 1)) + 1;
const lineEnd = (s: string, at: number) => {
  const m = /[\r\n]/.exec(s.slice(at));
  return m ? at + m.index : s.length;
};
const afterBreak = (s: string, end: number) => (s.startsWith("\r\n", end) ? end + 2 : end < s.length ? end + 1 : end);
const indentAt = (s: string, at: number) => /^[ \t]*/.exec(s.slice(lineStart(s, at)))![0];
const startsLine = (s: string, at: number) => /^[ \t]*$/.test(s.slice(lineStart(s, at), at));
const restIsBlank = (s: string, at: number) => /^[ \t]*(\/\/.*)?$/.test(s.slice(at, lineEnd(s, at)));

/**
 * Write `value` as attribute `name` of `el` (a TypeScript name): replace its argument (keeping its quotes), or chain
 * the attribute last. A new one is the method `method` when the file's vocabulary has one, else `El::attr("name", value)`,
 * the one call that compiles for a field no trait lists.
 */
export function rsSetProp(source: string, el: SourceElement, name: string, value: unknown, method: string | null = null): TextEdit {
  const prop = el.props.find((p) => attrSpellings("rs", name).includes(p.name));
  if (prop && prop.valueStart !== undefined && prop.valueEnd !== undefined) {
    const raw = source.slice(prop.valueStart, prop.valueEnd);
    if (typeof value === "string" && plainQuoted(raw) && !/["\\\n\r\t]/.test(value)) return { start: prop.valueStart, end: prop.valueEnd, text: `"${value}"` };
    return { start: prop.valueStart, end: prop.valueEnd, text: rsLiteral(value) };
  }
  const call = method ? `.${method}(${rsLiteral(value)})` : `.attr(${rsLiteral(name)}, ${rsLiteral(value)})`;
  if (prop) return { start: prop.start, end: prop.end, text: call };
  const last = el.props.at(-1);
  // One method per line: the new one gets a line of its own, indented as the last one.
  if (last && startsLine(source, last.start) && lineStart(source, last.start) !== lineStart(source, el.start))
    return { start: el.end, end: el.end, text: `\n${indentAt(source, last.start)}${call}` };
  return { start: el.end, end: el.end, text: call };
}

/** Remove attribute `name` of `el` (its line, when it has one of its own). */
export function rsRemoveProp(source: string, el: SourceElement, name: string): TextEdit | null {
  const prop = el.props.find((p) => attrSpellings("rs", name).includes(p.name));
  if (!prop) return null;
  if (startsLine(source, prop.start) && restIsBlank(source, prop.end) && lineStart(source, prop.start) !== lineStart(source, el.start)) {
    const start = lineStart(source, prop.start);
    return { start, end: afterBreak(source, lineEnd(source, prop.end)), text: "" };
  }
  return { start: prop.start, end: prop.end, text: "" };
}

/** Import `names` from `module` where the file imports from it already (none needed under `use …::*`). */
export function rsImport(source: string, imports: readonly SourceImport[], module: string, names: readonly string[]): TextEdit | null {
  const from = imports.find((i) => i.module === module && (i.star || i.names.length));
  if (!from || from.star) return null;
  const have = new Set(from.names.map((n) => n.asname ?? n.name));
  const want = [...new Set(names)].filter((n) => !have.has(n)).sort();
  if (!want.length) return null;
  const first = from.names[0]!, last = from.names.at(-1)!;
  const all = [...from.names.map((n) => ({ text: source.slice(n.start, n.end), name: n.name })), ...want.map((name) => ({ text: name, name }))];
  // rustfmt's order: functions and modules (lower case) first, then types, each by name.
  const key = (n: string) => `${/^[A-Z]/.test(n) ? 1 : 0}${n}`;
  const list = from.names.map((n) => key(n.name));
  const sorted = list.every((n, i) => i === 0 || list[i - 1]! <= n);
  const written = (sorted ? all.sort((a, b) => (key(a.name) < key(b.name) ? -1 : key(a.name) > key(b.name) ? 1 : 0)) : all).map((n) => n.text).join(", ");
  // `use a::b::x;` becomes `use a::b::{w, x};`.
  if (!from.group) return { start: first.start, end: last.end, text: `{${written}}` };
  if (!/[\r\n]/.test(source.slice(first.start, last.end))) return { start: first.start, end: last.end, text: written };
  return { start: last.end, end: last.end, text: want.map((n) => `, ${n}`).join("") };
}
