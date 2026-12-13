// THE CALLS OF A FILE IN THE SDK'S CALL FORM, AS STATEMENTS — where a new call goes, and how a call leaves or moves
// (docs/code-sandbox.md § write-back). `./call-source.ts` reads the calls; a call is code the file holds in variables,
// so a change of structure is written in those variables, in TypeScript and in Python alike:
//
//   a statement  a call alone on its lines: `const x = call(…);`, `x = call(…)`, `call(…);` or `return call(…);`;
//   the builder  the function a `part(…)` or a `circuit(…)` runs: a block of statements, or an arrow with no block, which
//                takes one (a Python lambda has no statements, and is refused by name);
//   a new call   a new variable named by what it declares, after the builder's last statement, before its `return`.
//                A `return` of a call names that call first, so the new one runs after it;
//   a call gone  takes its statement. What used its variable reads the call's target, when the call passes a target on
//                (a fillet); an argument of a list of tools or pins (`subtract`, `net`) leaves that list, and the last
//                tool takes its boolean with it. Any other use is refused by name and line;
//   a call moved takes its lines to after another statement, unless it would come before what it uses;
//   a helper's   a call in a function other than the document's own (the builder and the functions around it) is not
//                removed or moved: that function may run for other calls too, in a branch this run did not take. It is
//                refused by the function's name and the call's line.
//
// The text is read with its strings and comments blanked, so a word in a comment is no use of a variable.
//
// PURE: text and spans in, edits out.

import { functionsAround, sdkNames } from "./call-source.js";
import { jsxImports, literalText, type TextEdit } from "./jsx-source.js";
import { pyDefAt, pyDefNamed, pyHelper, pyImport, pyLiteral } from "./py-source.js";
import { refuse } from "./refusals.js";
import { attrName, readSourceMap, snakeCase, tagName, type SourceArg, type SourceElement, type SourceLanguage } from "./source-map.js";
import type { SourceEdits } from "./write-back.js";

/** Code written as it is in a new call: a variable, or a call of the file's own names. */
export class Written {
  constructor(readonly code: string) {}
}

/** A call to write: the SDK's name, its positional arguments, and its keys (undefined: not written). */
export interface NewCall {
  tag: string;
  args: readonly unknown[];
  keys: Record<string, unknown>;
  /** What names its variable: the feature's name, the part's reference. */
  named: string;
}

export interface CallStatement {
  /** Its whole lines, with the last line's break. */
  start: number;
  end: number;
  indent: string;
  variable: string | null;
  returned: boolean;
}

interface Builder {
  /** Where the statements are: inside the block, or the arrow's expression (`expression`). */
  start: number;
  end: number;
  expression: boolean;
  indent: string;
  /** The indent of the line that closes the block. */
  outer: string;
  /** The block's `return` (absent: none): the statement's span and its value's. */
  returns?: { start: number; end: number; valueStart: number; valueEnd: number };
}

const lineStart = (s: string, at: number) => s.lastIndexOf("\n", at - 1) + 1;
const lineEnd = (s: string, at: number) => {
  const k = s.indexOf("\n", at);
  return k < 0 ? s.length : k;
};
const indentAt = (s: string, at: number) => /^[ \t]*/.exec(s.slice(lineStart(s, at)))![0];
const IDENT = /^[A-Za-z_$][\w$]*$/;
const JS_WORDS = new Set("break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof let new null return super switch this throw true try typeof var void while with yield".split(" "));
const OPENS = "([{";
const CLOSES = ")]}";

/** `text` with its strings and comments blanked (lines and offsets stay). */
export function codeOnly(text: string, language: SourceLanguage): string {
  const out = text.split("");
  const py = language === "py";
  const blank = (a: number, b: number) => {
    for (let k = a; k < b; k++) if (out[k] !== "\n") out[k] = " ";
  };
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    if ((py && c === "#") || (!py && text.startsWith("//", i))) {
      const e = lineEnd(text, i);
      blank(i, e);
      i = e;
    } else if (!py && text.startsWith("/*", i)) {
      const e = text.indexOf("*/", i);
      const end = e < 0 ? text.length : e + 2;
      blank(i, end);
      i = end;
    } else if (c === '"' || c === "'" || (!py && c === "`")) {
      const q = py && text.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      let k = i + q.length;
      while (k < text.length && !text.startsWith(q, k)) k += text[k] === "\\" ? 2 : 1;
      const end = Math.min(text.length, k + q.length);
      blank(i, end);
      i = end;
    } else i++;
  }
  return out.join("");
}

export interface StructureOptions {
  language: SourceLanguage;
  /** What declares the document: `part`, `circuit`. */
  roots: readonly string[];
  /** The run's map (Python): where the file's imports are. */
  map?: unknown;
  /** The calls a removed call's value may be an argument of, past the first: a list of tools or pins. */
  lists: Readonly<Record<string, { from: number; emptied?: boolean }>>;
  /** The calls that hand their first argument on: a removed one leaves that argument in its place. */
  passing: ReadonlySet<string>;
  /** The calls whose variable is no body a new call may act on. */
  notBodies?: ReadonlySet<string>;
}

interface Gone {
  el: SourceElement;
  what: string;
  at?: string;
}
interface Moved {
  el: SourceElement;
  after: SourceElement | null;
  what: string;
  at?: string;
}

export class CallStructure {
  private readonly text: string;
  private readonly code: string;
  private readonly language: SourceLanguage;
  private readonly elements: readonly SourceElement[];
  private readonly gone: Gone[] = [];
  private readonly moved: Moved[] = [];
  private readonly added: string[] = [];
  private readonly names = new Set<string>();
  private readonly imports = new Set<string>();
  private built: Builder | null = null;
  private around: ReturnType<typeof functionsAround> | null = null;
  /** The variable the part returns once the new calls are written, and whether its `return` is written anew. */
  private result: string | null | undefined;
  /** The variable a `return` of a call comes to name. */
  private hoisted: string | null = null;
  private returnsNew = false;

  constructor(
    private readonly edits: SourceEdits,
    private readonly opts: StructureOptions,
  ) {
    this.text = edits.source;
    this.language = opts.language;
    this.code = codeOnly(this.text, this.language);
    this.elements = edits.elements;
  }

  /** The statement a call is, or null when it is inside an expression or shares its lines. */
  statementOf(el: SourceElement): CallStatement | null {
    const ls = lineStart(this.text, el.start);
    const le = lineEnd(this.text, el.end);
    const prefix = this.code.slice(ls, el.start), suffix = this.code.slice(el.end, le);
    const m =
      this.language === "py"
        ? /^([ \t]*)(?:([A-Za-z_]\w*)\s*(?::[^=]*)?=\s*|(return)\s+)?$/.exec(prefix)
        : /^([ \t]*)(?:(?:const|let|var)\s+([A-Za-z_$][\w$]*)(?:\s*:[^=]*)?\s*=\s*|(return)\s+)?$/.exec(prefix);
    if (!m || !(this.language === "py" ? /^\s*$/ : /^\s*;?\s*$/).test(suffix)) return null;
    return { start: ls, end: Math.min(this.text.length, le + 1), indent: m[1]!, variable: m[2] ?? null, returned: !!m[3] };
  }

  /** The variable that holds a call's value, or null. */
  variableOf(el: SourceElement): string | null {
    return this.statementOf(el)?.variable ?? null;
  }

  /** Where `name` is used in the file, outside `except`. */
  private uses(name: string, except: readonly { start: number; end: number }[]): number[] {
    const re = new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g");
    return [...this.code.matchAll(re)].map((m) => m.index).filter((at) => !except.some((x) => at >= x.start && at < x.end));
  }

  private lineAt(offset: number): number {
    return this.text.slice(0, offset).split("\n").length;
  }

  // ── The builder ────────────────────────────────────────────────────────────────────────────────────────────────

  private root(): SourceElement {
    const roots = this.elements.filter((e) => this.opts.roots.includes(e.tag));
    if (roots.length !== 1) throw refuse("callOneBuilder", { count: roots.length, tag: this.edits.file.label(this.opts.roots[0]!) });
    return roots[0]!;
  }

  /** The index of what closes the bracket at `open`. */
  private closing(open: number): number {
    let depth = 0;
    for (let k = open; k < this.code.length; k++) {
      if (OPENS.includes(this.code[k]!)) depth++;
      else if (CLOSES.includes(this.code[k]!) && --depth === 0) return k;
    }
    return this.code.length;
  }

  /** The first offset of `re` in `[from, to)` outside every bracket. */
  private atTop(re: RegExp, from: number, to: number): number {
    let depth = 0;
    for (let k = from; k < to; k++) {
      const c = this.code[k]!;
      if (depth === 0 && re.test(this.code.slice(k, Math.min(to, k + 10)))) return k;
      if (OPENS.includes(c)) depth++;
      else if (CLOSES.includes(c)) depth--;
    }
    return -1;
  }

  private block(open: number, close: number): Builder {
    const first = /\S/.exec(this.code.slice(open, close));
    const inner = first && this.code.slice(open, open + first.index).includes("\n") ? indentAt(this.text, open + first.index) : null;
    const outer = indentAt(this.text, open);
    return { start: open, end: close, expression: false, indent: inner ?? `${outer}  `, outer };
  }

  private tsBuilder(arg: { start: number; end: number }, root: SourceElement): Builder {
    const none = () => refuse("callBuilder", { tag: this.edits.file.label(root.tag), line: root.line });
    let { start, end } = arg;
    const name = this.text.slice(start, end);
    if (IDENT.test(name)) {
      const m = new RegExp(`\\b(?:(?:const|let|var)\\s+${name}\\b[^=\\n]*=|function\\s+${name}\\b)`).exec(this.code);
      if (!m) throw none();
      start = m.index + m[0].length;
      end = this.code.length;
    }
    const arrow = this.code.slice(start, end).indexOf("=>");
    const fn = /^\s*(?:async\s+)?function\b/.test(this.code.slice(arg.start, arg.end));
    if (arrow < 0 && !fn && !IDENT.test(name)) throw none();
    let from = arrow >= 0 && !fn ? start + arrow + 2 : start;
    if (arrow < 0 || fn) from = this.code.indexOf("{", this.closing(this.code.indexOf("(", start)));
    const k = from + /^\s*/.exec(this.code.slice(from))![0].length;
    if (this.code[k] === "{") return this.withReturn(this.block(k + 1, this.closing(k)));
    if (IDENT.test(name)) throw none();
    const outer = indentAt(this.text, root.start);
    return { start: k, end: arg.end, expression: true, indent: `${outer}  `, outer };
  }

  private pyBuilder(arg: SourceArg | undefined, root: SourceElement): Builder {
    const none = () => refuse("callBuilder", { tag: this.edits.file.label(root.tag), line: root.line });
    const name = arg ? this.text.slice(arg.start, arg.end) : "";
    if (!IDENT.test(name)) throw none();
    const def = pyDefNamed(this.text, name, root.start);
    const header = new RegExp(`([ \\t]*)def\\s+${name}\\s*\\([^)]*\\)[^:\\n]*:[ \\t]*$`, "my");
    header.lastIndex = def?.start ?? 0;
    const m = def && header.exec(this.code);
    if (!m) throw none();
    const start = m.index + m[0].length;
    let end = start;
    for (let k = start; k < this.code.length; ) {
      const e = lineEnd(this.code, k + 1);
      const line = this.code.slice(k + 1, e);
      if (line.trim() && /^[ \t]*/.exec(line)![0].length <= m[1]!.length) break;
      if (line.trim()) end = e;
      if (e >= this.code.length) break;
      k = e;
    }
    return this.withReturn({ ...this.block(start, end), outer: m[1]! });
  }

  /** The builder with its last `return` outside any bracket (Python: at its own indent). */
  private withReturn(b: Builder): Builder {
    const re = /return\b/g;
    re.lastIndex = b.start;
    let at = -1;
    for (let m = re.exec(this.code); m && m.index < b.end; m = re.exec(this.code)) {
      const before = this.code.slice(b.start, m.index);
      const depth = [...before].reduce((d, c) => d + (OPENS.includes(c) ? 1 : CLOSES.includes(c) ? -1 : 0), 0);
      if (depth !== 0) continue;
      if (/[\w$.]$/.test(before)) continue;
      if (this.language === "py" && indentAt(this.text, m.index) !== b.indent) continue;
      at = m.index;
    }
    if (at < 0) return b;
    const valueStart = at + 6 + /^[ \t]*/.exec(this.code.slice(at + 6))![0].length;
    const stop = this.atTop(/^[;\n]/, valueStart, b.end);
    const valueEnd = (stop < 0 ? b.end : stop) - /\s*$/.exec(this.code.slice(valueStart, stop < 0 ? b.end : stop))![0].length;
    const end = this.code[stop] === ";" ? stop + 1 : valueEnd;
    return { ...b, returns: { start: at, end, valueStart, valueEnd } };
  }

  private builder(): Builder {
    if (this.built) return this.built;
    const root = this.root();
    const arg = root.args.find((a) => !a.literal);
    if (this.language === "py") return (this.built = this.pyBuilder(arg, root));
    if (!arg) throw refuse("callBuilder", { tag: this.edits.file.label(root.tag), line: root.line });
    return (this.built = this.tsBuilder(arg, root));
  }

  // ── New calls ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** A variable name of the file's language from `named`, not in use. */
  private variable(named: string): string {
    const words = named.split(/[^A-Za-z0-9]+/).filter(Boolean);
    const py = this.language === "py";
    const base = py
      ? words.join("_").toLowerCase()
      : words.map((w, i) => (i ? w[0]!.toUpperCase() + w.slice(1) : w[0]!.toLowerCase() + w.slice(1))).join("");
    const seed = /^[A-Za-z_]/.test(base) ? base : `part${py ? "_" : ""}${base}`;
    // A name the file comes to import (the new call's own: a feature named Extrude) is no variable's.
    const free = (n: string) => !this.names.has(n) && !this.imports.has(n) && !JS_WORDS.has(n) && tagName("py", n) === n && !new RegExp(`(?<![\\w$])${n}(?![\\w$])`).test(this.code);
    let name = seed;
    for (let k = 2; !free(name); k++) name = `${seed}${py ? "_" : ""}${k}`;
    this.names.add(name);
    return name;
  }

  /** How the file calls `tag` of the SDK: through its alias or its module object, else a name it comes to import. */
  callee(tag: string): string {
    const root = this.root();
    const dot = root.callee.lastIndexOf(".");
    const py = this.language === "py";
    const name = py ? snakeCase(tag) : tag;
    if (dot >= 0) return `${root.callee.slice(0, dot + 1)}${name}`;
    if (py) {
      const from = (readSourceMap(this.opts.map, "py")?.imports ?? []).filter((i) => i.module === "commandagi" || i.module.startsWith("commandagi."));
      if (from.some((i) => i.star)) return name;
      const known = from.flatMap((i) => i.names).find((n) => n.name === name);
      if (known) return known.asname ?? known.name;
    } else {
      const known = [...sdkNames(this.text).names].find(([, sdk]) => sdk === tag);
      if (known) return known[0];
    }
    this.imports.add(name);
    return name;
  }

  private said(v: unknown): string {
    if (v instanceof Written) return v.code;
    return this.language === "py" ? pyLiteral(v) : literalText(v);
  }

  /** A call as the language writes it. */
  private callText(c: NewCall): string {
    const keys = Object.entries(c.keys).filter(([, v]) => v !== undefined);
    const args = c.args.map((a) => this.said(a));
    if (this.language === "py") return `${this.callee(c.tag)}(${[...args, ...keys.map(([k, v]) => `${attrName("py", k)}=${this.said(v)}`)].join(", ")})`;
    const object = keys.length ? [`{ ${keys.map(([k, v]) => `${k}: ${this.said(v)}`).join(", ")} }`] : [];
    return `${this.callee(c.tag)}(${[...args, ...object].join(", ")})`;
  }

  private bound(name: string, value: string): string {
    return this.language === "py" ? `${name} = ${value}` : `const ${name} = ${value};`;
  }

  /** The variable that holds the body the builder ends with: what a new call acts on. */
  body(what: string, at?: string): string {
    if (this.result === undefined) this.settle();
    if (this.result) return this.result;
    throw refuse("callTarget", { what }, at);
  }

  private settle(): void {
    const b = this.builder();
    const value = b.expression ? this.text.slice(b.start, b.end) : b.returns ? this.text.slice(b.returns.valueStart, b.returns.valueEnd) : null;
    if (value === null || /^(null|None|undefined|)$/.test(value)) {
      const called = this.elements.filter((e) => e.start >= b.start && e.end <= b.end && !this.opts.notBodies?.has(e.tag) && this.variableOf(e)).at(-1);
      this.result = called ? this.variableOf(called) : null;
    } else if (IDENT.test(value)) this.result = value;
    else if (/^[[(]/.test(value)) this.result = null;
    else {
      this.result = this.hoisted = this.variable("body");
    }
  }

  /**
   * Write `call` as a new variable after the builder's last call. `shapes`: it is what the body is now, so the builder
   * returns it. `solid`: it is a body of its own, which a builder that returns nothing yet comes to return.
   */
  add(call: NewCall, how: { shapes?: boolean; solid?: boolean } = {}): string {
    if (this.result === undefined) this.settle();
    const text = this.callText(call);
    const name = this.variable(call.named);
    this.added.push(this.bound(name, text));
    if (how.shapes || (how.solid && this.result === null && !this.builder().returns)) {
      this.result = name;
      this.returnsNew = true;
    }
    return name;
  }

  private writeAdded(): void {
    if (!this.added.length) return;
    const b = this.builder();
    const { indent, outer } = b;
    const py = this.language === "py";
    const ret = (name: string) => (py ? `return ${name}` : `return ${name};`);
    const lines = (l: string[]) => l.map((x) => `${indent}${x}`).join("\n");
    if (b.expression) {
      const value = this.text.slice(b.start, b.end);
      const name = this.hoisted ?? this.variable("body");
      const body = [this.bound(name, value), ...this.added, ret(this.result ?? name)];
      this.edits.write({ start: b.start, end: b.end, text: `{\n${lines(body)}\n${outer}}` });
    } else if (b.returns) {
      const r = b.returns;
      if (this.hoisted) {
        const value = this.text.slice(r.valueStart, r.valueEnd);
        const body = [this.bound(this.hoisted, value), ...this.added, ret(this.result!)];
        this.edits.write({ start: r.start, end: r.end, text: lines(body).trimStart() });
      } else {
        this.edits.write({ start: r.start, end: r.start, text: `${lines(this.added).trimStart()}\n${indent}` });
        if (this.returnsNew) this.edits.write({ start: r.valueStart, end: r.valueEnd, text: this.result! });
      }
    } else {
      const body = [...this.added, ...(this.returnsNew ? [ret(this.result!)] : [])];
      const held = this.text.slice(b.start, b.end);
      if (!held.trim()) this.edits.write({ start: b.start, end: b.end, text: `\n${lines(body)}\n${outer}` });
      else {
        const end = b.end - /\s*$/.exec(held)![0].length;
        this.edits.write({ start: end, end, text: `\n${lines(body)}` });
      }
    }
  }

  private writeImports(): void {
    if (!this.imports.size) return;
    const want = [...this.imports];
    if (this.language === "py") {
      const from = (readSourceMap(this.opts.map, "py")?.imports ?? []).find((i) => i.module === "commandagi.design" || i.module.startsWith("commandagi.design."));
      const edit = from ? pyImport(this.text, [from], from.module, want) : null;
      if (!edit) throw refuse("notImported", { names: want.join(", "), module: "commandagi.design", count: want.length });
      this.edits.write(edit);
      return;
    }
    const from = jsxImports(this.text).find((i) => (i.module === "commandagi/design" || i.module === "commandagi") && i.names.length);
    if (!from) throw refuse("notImported", { names: want.join(", "), module: "commandagi/design", count: want.length });
    const last = from.names.at(-1)!;
    this.edits.write({ start: last.end, end: last.end, text: want.map((n) => `, ${n}`).join("") });
  }

  // ── A call gone ────────────────────────────────────────────────────────────────────────────────────────────────

  /** Take the call away (with the rest of this write's calls, whose uses of each other do not count). */
  remove(el: SourceElement, what: string, at?: string): void {
    const helper = this.helperOf(el);
    if (helper !== null) throw refuse("callInFunction", { what, tag: this.edits.file.label(el.tag), line: el.line, name: helper }, at);
    this.gone.push({ el, what, at });
  }

  /** The name of the function other than the document's own that a call is in, or null. */
  private helperOf(el: SourceElement): string | null {
    const roots = this.elements.filter((e) => this.opts.roots.includes(e.tag));
    // What each `part(…)` or `circuit(…)` runs: an argument that is no literal (a function, or its name).
    const builders = roots.flatMap((r) => r.args.filter((a) => !a.literal));
    if (this.language === "py") {
      const fn = pyDefAt(this.text, el.start);
      if (fn === null || !pyHelper(this.text, el.start)) return null;
      // The def a root's name reaches, by position: a nested def of that name elsewhere is a helper.
      const runs = (r: SourceElement) => r.args.some((a) => !a.literal && pyDefNamed(this.text, this.text.slice(a.start, a.end), r.start)?.start === fn.start);
      return roots.some(runs) ? null : fn.name;
    }
    const names = new Set(builders.map((a) => this.text.slice(a.start, a.end)).filter((n) => IDENT.test(n)));
    const around = (this.around ??= functionsAround(this.text));
    const inner = around(el.start)[0];
    if (!inner) return null;
    const head = this.code.slice(lineStart(this.code, inner.start), inner.start);
    const named = /(?:function\s*\*?\s*([A-Za-z_$][\w$]*)\s*|([A-Za-z_$][\w$]*)\s*(?::[^=]*)?=\s*(?:async\s+)?)$/.exec(head);
    const name = named ? (named[1] ?? named[2]!) : null;
    // The document's own: a builder written in place or by name, and every function around a root.
    const inPlace = (a: SourceArg) => inner.start >= a.start && /^\s*(?:async\s*)?(?:function\b\s*\*?\s*[\w$]*\s*)?$/.test(this.code.slice(a.start, inner.start));
    if (builders.some(inPlace) || (name !== null && names.has(name))) return null;
    if (roots.some((r) => around(r.start).some((f) => f.end === inner.end))) return null;
    return name ?? this.text.slice(lineStart(this.text, inner.start), lineEnd(this.text, inner.start)).trim().slice(0, 40);
  }

  /** The list that holds a use at `offset` as one argument of its own: the call and the argument's index. */
  private listOf(offset: number, end: number): { el: SourceElement; k: number } | null {
    for (const el of this.elements) {
      const list = this.opts.lists[el.tag];
      if (!list || offset < el.start || end > el.end) continue;
      const k = el.args.findIndex((a) => offset >= a.start && end <= a.end);
      if (k >= list.from) return { el, k };
    }
    return null;
  }

  private writeGone(): void {
    const spans = this.gone.map(({ el }) => {
      const st = this.statementOf(el);
      return st && !st.returned ? { start: st.start, end: st.end } : { start: el.start, end: el.end };
    });
    const dropped = new Map<SourceElement, Set<number>>();
    const drop = (place: { el: SourceElement; k: number }) => {
      const held = dropped.get(place.el) ?? new Set<number>();
      dropped.set(place.el, held.add(place.k));
    };
    const handedOn = (el: SourceElement) => (this.opts.passing.has(el.tag) && el.args[0] ? this.text.slice(el.args[0].start, el.args[0].end) : null);
    for (const { el, what, at } of this.gone) {
      const st = this.statementOf(el);
      const label = this.edits.file.label(el.tag);
      if (st && !st.returned) {
        for (const use of st.variable ? this.uses(st.variable, spans) : []) {
          const place = this.listOf(use, use + st.variable!.length);
          const through = handedOn(el);
          if (place) drop(place);
          else if (through) this.edits.write({ start: use, end: use + st.variable!.length, text: through });
          else throw refuse("callUsed", { what, tag: label, line: el.line, name: st.variable!, used: this.lineAt(use) }, at);
        }
        this.edits.write({ start: st.start, end: st.end, text: "" });
        continue;
      }
      const place = this.listOf(el.start, el.end);
      const through = handedOn(el);
      if (place) drop(place);
      else if (through) this.edits.write({ start: el.start, end: el.end, text: through });
      else throw refuse("callRemoved", { what, tag: label, line: el.line }, at);
    }
    for (const [el, held] of dropped) {
      const list = this.opts.lists[el.tag]!;
      const kept = el.args.filter((_, k) => k >= list.from && !held.has(k));
      if (!kept.length && list.emptied) {
        const first = el.args[0]!;
        this.edits.write({ start: el.start, end: el.end, text: this.text.slice(first.start, first.end) });
        continue;
      }
      for (const k of held) this.edits.write({ start: el.args[k - 1]!.end, end: el.args[k]!.end, text: "" });
    }
  }

  // ── A call moved ───────────────────────────────────────────────────────────────────────────────────────────────

  /** Move a call's lines to after those of `after` (null: before the builder's first call). */
  move(el: SourceElement, after: SourceElement | null, what: string, at?: string): void {
    const helper = this.helperOf(el);
    if (helper !== null) throw refuse("callInFunction", { what, tag: this.edits.file.label(el.tag), line: el.line, name: helper }, at);
    const beside = after && this.helperOf(after);
    if (beside) throw refuse("callBesideFunction", { what, tag: this.edits.file.label(after.tag), line: after.line, name: beside }, at);
    this.moved.push({ el, after, what, at });
  }

  /** The statements of the document's own functions (a helper's are not a place a call moves to). */
  private statements(): (CallStatement & { el: SourceElement })[] {
    const out = new Map<number, CallStatement & { el: SourceElement }>();
    for (const el of this.elements) {
      const st = this.statementOf(el);
      if (st && !st.returned && !this.opts.roots.includes(el.tag) && this.helperOf(el) === null) out.set(st.start, { ...st, el });
    }
    return [...out.values()].sort((a, b) => a.start - b.start);
  }

  private writeMoved(): void {
    const all = this.statements();
    for (const { el, after, what, at } of this.moved) {
      const st = this.statementOf(el);
      const to = after ? this.statementOf(after) : (all[0] ?? null);
      const line = (x: SourceElement) => ({ what, line: x.line });
      if (!st || st.returned) throw refuse("callPlaced", line(el), at);
      if (!to || to.returned) throw refuse("callPlaced", line(after ?? el), at);
      const place = after ? to.end : to.start;
      if (place < st.start) {
        // Up: it must not pass what it uses.
        const between = all.filter((s) => s.start >= place && s.start < st.start && s.variable);
        const used = between.find((s) => this.uses(s.variable!, []).some((u) => u >= st.start && u < st.end));
        if (used) throw refuse("callOrder", { what, name: used.variable!, line: used.el.line }, at);
      } else if (st.variable) {
        // Down: nothing it passes may use it.
        const use = this.uses(st.variable, [st]).find((u) => u >= st.end && u < place);
        if (use !== undefined) {
          const user = all.find((s) => use >= s.start && use < s.end)?.el;
          throw refuse("callOrder", { what: user ? this.edits.file.label(user.tag) : what, name: st.variable, line: el.line }, at);
        }
      }
      this.edits.write({ start: st.start, end: st.end, text: "" });
      this.edits.write({ start: place, end: place, text: this.text.slice(st.start, st.end) });
    }
  }

  /** Write what was asked into the file's edits. */
  finish(): void {
    this.writeGone();
    this.writeMoved();
    this.writeAdded();
    this.writeImports();
  }
}
