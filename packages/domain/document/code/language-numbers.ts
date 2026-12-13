// THE NUMBERS A PYTHON OR RUST FILE WRITES, TRACED TO THE VALUES OF WHAT IT DECLARES (docs/formats.md § the file's own
// numbers: Python and Rust). A `.3d.py` or `.3d.rs` writes its elements as calls (`point(id="h2", x=W / 2, y=0)`,
// `point().id("h2").x(w / 2.0)`): an attribute the file computes from its own numbers is written into the number that
// alone sets it, as a TSX file's helpers' numbers are (`./number-probe.ts`).
//
//   scan        `pythonNumbers` / `rustNumbers` list each number literal outside comments, strings, an index (`a[0]`),
//               a tuple's field (`t.0`), an array's length (`[0.0; 3]`), a `const` or `static` item, and an operand of
//               `%`;
//   run         Python: the file's text with the numbers moved (`movedText`), run again by the same Pyodide (a run
//               takes about 15 ms); Rust: the file compiled once with each number read from a table the run writes
//               (`rustInstrumented`, `./rust.ts` runRustModule's `numbers`), so a compile is not a run;
//   probe       `traceLanguage` compares what each run declares, node by node of the graph (`graphSnapshot`: each number
//               of a node's inputs at its path, `sketch.points.h2.x`), with `./number-probe.ts`;
//   place       the graph carries the trace (`meta.numbers`): the editor writes an attribute the file computes into
//               the number that sets it (`packages/applets/3d-design` code-source.ts).
//
// A Rust integer literal (`30`, no point) is moved by whole steps, so the file still compiles; a fraction written into it
// is written as a float. PURE: text and graphs in, data out.

import type { FileNumber } from "./file-numbers.js";
import type { NumberRecord } from "./helper-record.js";
import type { NumberTrace } from "./bounds.js";
import type { OpGraph } from "../graph/types.js";
import { probeNumbers, PROBE_LIMITS, probeClock, type Snapshot } from "./number-probe.js";

export type TracedLanguage = "py" | "rs";

/** A traced number of a Python or Rust file: a Rust integer literal moves by whole steps. */
export interface LanguageNumber extends FileNumber {
  integer?: boolean;
}

/** What a traced run of a Python or Rust file leaves on its graph (`meta.numbers`). */
export interface GraphNumbers {
  /** The file's numbers, by index (their spans in the text that ran). */
  numbers: LanguageNumber[];
  /** The graph's nodes, in the order the record's markers name them. */
  nodes: string[];
  record: NumberRecord;
}

const lineAt = (text: string, at: number) => {
  let n = 1;
  for (let i = 0; i < at; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
};

const isIdent = (c: string | undefined) => !!c && /[A-Za-z0-9_]/.test(c);
/** The last character before `at` that is not a space. */
const before = (text: string, at: number) => {
  let i = at - 1;
  while (i >= 0 && /\s/.test(text[i]!)) i--;
  return { c: text[i], at: i };
};
const after = (text: string, at: number) => {
  let i = at;
  while (i < text.length && /\s/.test(text[i]!)) i++;
  return { c: text[i], at: i };
};

/** An index `a[0]` (or `a[0:2]`): the bracket follows a name, a call or another index. */
function indexed(text: string, start: number, end: number): boolean {
  const b = before(text, start);
  if (b.c !== "[") return false;
  const bb = before(text, b.at);
  return isIdent(bb.c) || bb.c === ")" || bb.c === "]";
}

/** Each number literal of a Python file the trace moves. */
export function pythonNumbers(text: string): LanguageNumber[] {
  const out: LanguageNumber[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === "#") {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    // A string, with its prefix (r, b, f, u and their pairs) and its quotes (one or three).
    const str = /^(?:[rRbBuUfF]{0,2})("""|'''|"|')/.exec(text.slice(i, i + 5));
    if (str && (!isIdent(text[i - 1]) || /^["']/.test(c))) {
      const q = str[1]!, raw = /[rR]/.test(str[0].slice(0, -q.length));
      let k = i + str[0].length;
      while (k < text.length && !text.startsWith(q, k)) {
        if (text[k] === "\\" && !raw) k++;
        else if (text[k] === "\\") k++;
        if (q.length === 1 && text[k] === "\n") break;
        k++;
      }
      i = k + q.length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      while (i < text.length && isIdent(text[i])) i++;
      continue;
    }
    const num = /^(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d+)?/.exec(text.slice(i, i + 64));
    if (num && /\d|\./.test(c) && !isIdent(text[i - 1]) && text[i - 1] !== ".") {
      const start = i, end = i + num[0].length;
      i = end;
      if (/^[xXoObBjJ]/.test(text[end] ?? "") || isIdent(text[end])) continue; // 0x1f, 2j: not a length
      if (indexed(text, start, end)) continue;
      const b = before(text, start), a = after(text, end);
      if (b.c === "%" || a.c === "%") continue;
      const value = Number(num[0].replace(/_/g, ""));
      if (Number.isFinite(value)) out.push({ index: out.length, start, end, line: lineAt(text, start), value });
      continue;
    }
    i++;
  }
  return out;
}

/** Each number literal of a Rust file the trace moves (`integer`: written with no point, exponent or float suffix). */
export function rustNumbers(text: string): LanguageNumber[] {
  const out: LanguageNumber[] = [];
  // `const` and `static` items, `#[…]` attributes: their numbers are not moved (a table cannot stand there).
  let skipUntilSemi = -1;
  let i = 0;
  let depth = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") i++;
      continue;
    }
    if (text.startsWith("/*", i)) {
      let nest = 0;
      do {
        if (text.startsWith("/*", i)) (nest++, (i += 2));
        else if (text.startsWith("*/", i)) (nest--, (i += 2));
        else i++;
      } while (nest > 0 && i < text.length);
      continue;
    }
    const raw = /^b?r(#*)"/.exec(text.slice(i, i + 20));
    if (raw && !isIdent(text[i - 1])) {
      const close = `"${raw[1]}`;
      const k = text.indexOf(close, i + raw[0].length);
      i = k < 0 ? text.length : k + close.length;
      continue;
    }
    if (c === '"' || (c === "b" && text[i + 1] === '"' && !isIdent(text[i - 1]))) {
      let k = i + (c === "b" ? 2 : 1);
      while (k < text.length && text[k] !== '"') k += text[k] === "\\" ? 2 : 1;
      i = k + 1;
      continue;
    }
    if (c === "'") {
      // A char ('a', '\n') or a lifetime ('a): a lifetime has no closing quote after its name.
      const ch = /^'(?:\\.[^']*|[^'\\])'/.exec(text.slice(i, i + 12));
      i += ch ? ch[0].length : 1;
      continue;
    }
    if (c === "#" && (text[i + 1] === "[" || (text[i + 1] === "!" && text[i + 2] === "["))) {
      let k = text.indexOf("[", i), d = 0;
      for (; k < text.length; k++) {
        if (text[k] === "[") d++;
        else if (text[k] === "]" && --d === 0) break;
      }
      i = k + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const s = i;
      while (i < text.length && isIdent(text[i])) i++;
      const word = text.slice(s, i);
      if ((word === "const" || word === "static") && !isIdent(text[s - 1])) {
        const next = after(text, i);
        // `const fn` is a function, not an item of a value.
        if (!text.startsWith("fn", next.at)) skipUntilSemi = depth;
      }
      continue;
    }
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === ";" && skipUntilSemi === depth) skipUntilSemi = -1;
    const num = /^\d[\d_]*(\.\d[\d_]*)?([eE][+-]?\d+)?(f32|f64|[iu](?:8|16|32|64|128|size))?/.exec(text.slice(i, i + 64));
    if (num && /\d/.test(c) && !isIdent(text[i - 1])) {
      const start = i, end = i + num[0].length;
      i = end;
      if (skipUntilSemi >= 0) continue;
      if (/^[xXoObB]/.test(text[start + 1] ?? "") && c === "0") continue;
      if (text[start - 1] === ".") continue; // a tuple's field
      if (indexed(text, start, end)) continue;
      const b = before(text, start), a = after(text, end);
      if (b.c === ";" || a.c === "%" || b.c === "%" || text.startsWith("=>", a.at)) continue; // [x; N], a % b, a match arm
      const integer = !num[1] && !num[2] && !/^f/.test(num[3] ?? "");
      const value = Number(num[0].replace(/_/g, "").replace(/(f32|f64|[iu](?:8|16|32|64|128|size))$/, ""));
      if (Number.isFinite(value)) out.push({ index: out.length, start, end, line: lineAt(text, start), value, ...(integer ? { integer: true } : {}) });
      continue;
    }
    i++;
  }
  return out;
}

/** The numbers of a file in a traced language. */
export const languageNumbers = (language: TracedLanguage, text: string) => (language === "py" ? pythonNumbers(text) : rustNumbers(text));

/** `value` as a literal stands in the file: a negative one in brackets, so `x=-30` moved to 0.5 below stays a number. */
const literalOf = (value: number) => {
  const s = String(Number(value.toPrecision(15)));
  return value < 0 ? `(${s})` : s;
};

/** A Python file's text with each of `numbers` that moved written as `values` says. */
export function movedText(text: string, numbers: readonly LanguageNumber[], values: readonly number[]): string {
  let out = "", at = 0;
  numbers.forEach((n, i) => {
    if (values[i] === n.value) return;
    out += text.slice(at, n.start) + literalOf(values[i]!);
    at = n.end;
  });
  return out + text.slice(at);
}

/**
 * A Rust file whose numbers are read from a table its run may write (`commandagi_numbers_ptr`, f64 each; NaN: as
 * written). Each literal becomes `__cagi_n(i, 30)`, which keeps the literal's type; the table and its reader are items at
 * the file's end.
 */
export function rustInstrumented(text: string, numbers: readonly LanguageNumber[]): string {
  let out = "", at = 0;
  numbers.forEach((n, i) => {
    out += `${text.slice(at, n.start)}__cagi_n(${i}, ${text.slice(n.start, n.end)})`;
    at = n.end;
  });
  const k = Math.max(1, numbers.length);
  const ints = ["i8", "i16", "i32", "i64", "i128", "isize", "u8", "u16", "u32", "u64", "u128", "usize"];
  return `${out}${text.slice(at)}
#[allow(non_upper_case_globals, dead_code)]
static mut __CAGI_N: [f64; ${k}] = [f64::NAN; ${k}];
#[no_mangle]
pub extern "C" fn commandagi_numbers_ptr() -> u32 { (&raw mut __CAGI_N) as usize as u32 }
#[allow(dead_code)]
trait __CagiNum: Copy { fn __cagi(self, v: f64) -> Self; }
impl __CagiNum for f64 { fn __cagi(self, v: f64) -> Self { v } }
impl __CagiNum for f32 { fn __cagi(self, v: f64) -> Self { v as f32 } }
${ints.map((t) => `impl __CagiNum for ${t} { fn __cagi(self, v: f64) -> Self { v as ${t} } }`).join("\n")}
#[allow(dead_code)]
fn __cagi_n<T: __CagiNum>(i: usize, x: T) -> T { let v = unsafe { __CAGI_N[i] }; if v.is_nan() { x } else { x.__cagi(v) } }
`;
}

/** A node's inputs as one flat record: each number and text at its path (`sketch.points.h2.x`, `center.0`). */
function flatten(v: unknown, prefix: string, out: Record<string, unknown>, depth = 0): void {
  if (depth > 8) return;
  if (Array.isArray(v)) v.forEach((x, i) => flatten(x, prefix ? `${prefix}.${i}` : String(i), out, depth + 1));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) flatten(x, prefix ? `${prefix}.${k}` : k, out, depth + 1);
  else out[prefix] = v;
}

/** What a run declared, as the probe compares it: each node of the graph by id, its inputs flat. */
export function graphSnapshot(graph: OpGraph): { nodes: string[]; snapshot: Snapshot } {
  const nodes = Object.keys(graph.nodes).sort();
  return {
    nodes,
    snapshot: nodes.map((id) => {
      const n = graph.nodes[id]! as unknown as { type: string; inputs?: unknown };
      const props: Record<string, unknown> = {};
      flatten(n.inputs ?? {}, "", props);
      return { type: n.type, props };
    }),
  };
}

/** A short digest of a text (FNV-1a, two lanes). */
function digest(text: string): string {
  let a = 0x811c9dc5, b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

/** The key a trace of `text` is given back under: the file but its numbers' values. */
export function languageTraceKey(language: TracedLanguage, path: string, text: string, numbers: readonly LanguageNumber[]): string {
  let out = "", at = 0;
  for (const n of numbers) {
    out += text.slice(at, n.start) + "#";
    at = n.end;
  }
  return digest(`${language}\0${path}\0${out}${text.slice(at)}`);
}

const clock = probeClock;

/**
 * Trace a Python or Rust file's numbers to what its run `graph` declares, and put the trace on the graph
 * (`meta.numbers`). `run` runs the file with its numbers set to `values` (null: it failed). `given`: the trace of the
 * file's run before; taken as it is when only numbers' values changed. → the trace to give back, or undefined.
 */
export function traceLanguage(language: TracedLanguage, path: string, text: string, graph: OpGraph, run: (values: number[]) => OpGraph | null, given?: unknown): NumberTrace | undefined {
  const numbers = languageNumbers(language, text);
  if (!numbers.length) return undefined;
  const key = languageTraceKey(language, path, text, numbers);
  const { nodes, snapshot } = graphSnapshot(graph);
  let record: NumberRecord | null | undefined = given && typeof given === "object" && (given as NumberTrace).key === key ? (given as NumberTrace).numbers : undefined;
  if (!record) {
    const values = numbers.map((n) => n.value);
    const steps = numbers.map((n) => (n.integer ? Math.max(1, Math.round(Math.abs(n.value) * 0.05)) : undefined));
    record = probeNumbers(values, snapshot, (moved) => {
      const g = run(moved);
      return g ? graphSnapshot(g).snapshot : null;
    }, { ...PROBE_LIMITS, now: clock, steps });
  }
  if (!record) return undefined;
  graph.meta = { ...(graph.meta ?? {}), numbers: { numbers, nodes, record } satisfies GraphNumbers };
  return { key, numbers: record };
}
