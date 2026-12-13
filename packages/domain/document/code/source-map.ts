// WHERE A CODE FILE WRITES EACH ELEMENT, IN ONE SHAPE FOR EVERY LANGUAGE — the source map the general write-back reads
// (docs/formats.md § code as the source of truth: the general engine).
//
// A document in code is a tree of elements in every language: a JSX element (`<rect x={40} />`), a Python call
// (`rect(x=40)`), a Rust call with its attributes chained on it (`rect().x(40)`). Each has a tag, named attributes,
// positional arguments (Python and Rust: a schematic part's name), children (elements, and texts in a tag that holds
// text), and where each of these is written. The map lists every element in source order in this one shape:
//
//   JSX      `./jsx-source.ts` `jsxSourceMap` scans the text with sucrase's tokenizer, here, when it is written back;
//   Python   the run computes it with Python's own `ast` (`sdk/python/commandagi/design/source.py`) and leaves it in the
//            graph's `meta.sourceMap`;
//   Rust     `syn` computes it (`sdk/rust/map`, compiled to `rs-map.wasm`, run by `./rust.ts`), and the run leaves it
//            in the graph's `meta.sourceMap`.
//
// The engine (`./write-back.ts`) and the family adapters read only this shape; each language's emitter
// (`./source.ts`) reads the layout fields its own language fills in (`jsx`, `list`).
//
// Offsets are UTF-16 code units from the start of the text (what a JavaScript string indexes); lines and columns are
// 1-based.
//
// PURE: data in, data out.

/** The languages a document's code is written in. */
export type SourceLanguage = "tsx" | "jsx" | "py" | "rs";

/** The language of a code file, by extension. */
export function sourceLanguage(path: string): SourceLanguage | null {
  const m = /\.(tsx|jsx|py|rs)$/i.exec(path);
  return m ? (m[1]!.toLowerCase() as SourceLanguage) : null;
}

/** A named attribute: JSX `name={v}`, Python `name=v`, Rust `.name(v)`. */
export interface SourceAttr {
  /** As written (`schX`, `sch_x`). */
  name: string;
  /** The whole attribute: `name={…}`, `name=…`, `.name(…)` (Rust: from the dot to the `)`). */
  start: number;
  end: number;
  /** The value as written; absent for a bare JSX attribute. */
  valueStart?: number;
  valueEnd?: number;
  /** Whether the value is a literal (data, not code). */
  literal: boolean;
  value?: unknown;
  /** The expression, when the value is not a literal (`i * 5`). */
  expr?: string;
  line: number;
  /** Rust: written as the generic `attr("name", …)`, not as a method of the file's vocabulary (`.name(…)`). */
  generic?: boolean;
  /** The SDK's call form: the entries of a value written as a list, each with its own span. */
  items?: SourceAttr[];
  /** The SDK's call form: the keys of a value written as an object, each with its own span. */
  entries?: SourceAttr[];
}

/** A positional argument (Python, Rust), or an entry of a Rust children list. */
export interface SourceArg {
  start: number;
  end: number;
  line?: number;
  literal: boolean;
  value?: unknown;
  expr?: string;
  /** The argument is an element (a call of the map), by index. */
  element?: number;
  /** Rust: the argument is a list of children — `[…]`, `vec![…]` or a tuple `(…)`. */
  list?: SourceList;
  /** The SDK's call form: the entries of a value written as a list, each with its own span. */
  items?: SourceAttr[];
}

/** A Rust children list: after its `[` / `(`, at its `]` / `)`, and its entries. */
export interface SourceList {
  kind: "array" | "vec" | "tuple";
  open: number;
  close: number;
  /** A comma after the last entry. */
  trailing: boolean;
  entries: SourceArg[];
}

/** JSX: one child of an element as written — text, a `{…}` container, or an element (by index). */
export type JsxChild =
  | { kind: "text"; start: number; end: number }
  | { kind: "expr"; start: number; end: number; literal: boolean; value?: unknown; expr?: string; line: number }
  | { kind: "element"; index: number };

/** JSX: where an element's tag and children are. */
export interface JsxLayout {
  /** The end of its tag name: where an attribute is written when it has none. */
  nameEnd: number;
  /** The end of its opening tag (after `>` or `/>`). */
  openEnd: number;
  /** The start of its closing tag; equal to `end` when it closes itself. */
  closeStart: number;
  selfClosing: boolean;
  /** Its children in source order (a fragment among them is looked through). */
  children: JsxChild[];
}

/** One element of a code file. */
export interface SourceElement {
  index: number;
  /** The tag as written: a JSX tag, the callee's last name (`rect` of `twod.rect`). */
  tag: string;
  /** The callee as written (`rect`, `twod.rect`, `twod::rect`); a JSX element's is its tag. */
  callee: string;
  /** From its `<` to the end of its closing tag; a call (Rust: to the end of its last chained method). */
  start: number;
  end: number;
  line: number;
  column: number;
  /** Rust: the call's line and column in characters, which is what `std::panic::Location` gives the running file. */
  site?: [number, number];
  /** The element it is written in: a JSX parent, the call in whose arguments it is (anywhere in them). */
  parent: number | null;
  /** The named attributes, in order. */
  props: SourceAttr[];
  /** The positional arguments, in order (Python, Rust: positional attributes and children alike; JSX: none). */
  args: SourceArg[];
  /** Python, Rust: after the call's `(`, at its `)`. */
  open?: number;
  close?: number;
  /** The SDK's call form: after the `{` and at the `}` of its object of options, which holds `props`. */
  options?: { open: number; close: number };
  /** An attribute it does not write may come from here: `{...p}`, `*args`, a Rust call whose value is passed on. */
  spread: { line: number; expr: string } | null;
  /** Python, Rust: it is a child — a positional argument of its parent, an entry of its parent's children list. */
  slot: { before: number; after: number; comma: boolean } | null;
  /** Inside a loop, a comprehension, a closure or a JSX `{…}` (a `.map`): it may run more than once. */
  looped: boolean;
  /** A child of its parent (or of a top-level fragment) written once in its children: it may be removed or written beside. */
  placed: boolean;
  /** JSX: written in a function other than the document's own declaration (`./jsx-source.ts`). */
  helper?: boolean;
  /** JSX: its tag's ends and its children. */
  jsx?: JsxLayout;
}

/** An import of the vocabulary: `import { A } from "commandagi/design"`, `from m import a`, `use m::{a}`. */
export interface SourceImport {
  /** `commandagi/design`, `commandagi.design.twod`, `commandagi::design::twod`. */
  module: string;
  star: boolean;
  names: { name: string; asname: string | null; start: number; end: number }[];
  /** Rust, JSX: after the `{` and at the `}` of the group the names are in; null for `use a::b::x;`. */
  group: [number, number] | null;
  start: number;
  end: number;
}

/** A file's map. */
export interface SourceMap {
  language: SourceLanguage;
  /** The text's length when it was mapped: a text of another length is not the one mapped. */
  length: number;
  elements: SourceElement[];
  imports: SourceImport[];
  /** Rust: what the sandbox refuses to compile (a macro that reads this computer, a module in another file, …). */
  refused?: { line: number; what: string }[];
  /** Rust: why the text is not Rust (`line 3: expected …`). */
  error?: string;
}

/** The map, if `value` is a Python or Rust run's map (the graph's `meta.sourceMap`) of `language`. */
export function readSourceMap(value: unknown, language: "py" | "rs"): SourceMap | null {
  const m = value as SourceMap | null;
  return m && typeof m === "object" && m.language === language && Array.isArray(m.elements) && typeof m.length === "number"
    ? { ...m, imports: Array.isArray(m.imports) ? m.imports : [] }
    : null;
}

/** What a run puts in `meta.source` of a node an element declared (and in a document's `sources`, by key). */
export interface ElementSource {
  /** The element's index in the map. */
  element: number;
  tag: string;
  line: number;
  column: number;
  start: number;
  end: number;
  /** How many times the element ran: more than one means a loop or a function called more than once. */
  evaluations: number;
  /** The element is a call of the SDK in a file of calls (`./call-source.ts`), not one of its JSX elements. */
  call?: boolean;
  /** Each named attribute (as written): its value's span, and the literal or the expression. */
  props: Record<string, { start: number; end: number; literal: boolean; value?: unknown; expr?: string; line: number }>;
  spread?: { line: number; expr: string };
}

/** What `meta.source` holds for an element that ran `evaluations` times. */
export function elementSource(el: SourceElement, evaluations: number, call = false): ElementSource {
  const props: ElementSource["props"] = {};
  for (const p of el.props)
    props[p.name] = { start: p.valueStart ?? p.start, end: p.valueEnd ?? p.end, literal: p.literal, ...(p.literal ? { value: p.value } : { expr: p.expr }), line: p.line };
  return { element: el.index, tag: el.tag, line: el.line, column: el.column, start: el.start, end: el.end, evaluations, ...(call ? { call } : {}), props, ...(el.spread ? { spread: el.spread } : {}) };
}

// ── Names ───────────────────────────────────────────────────────────────────────────────────────────────────────
// The tags and attributes are the vocabulary's (the TypeScript SDK's JSX). Python and Rust write them by one rule
// each, and their SDKs read them back by the same rule (docs/formats.md § the general engine, names).

const PY_KEYWORDS = new Set(
  "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield".split(" "),
);
const RS_KEYWORDS = new Set(
  "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while abstract become box do final gen macro override priv try typeof unsized virtual yield".split(" "),
);

/** An attribute's name in snake case (`frozenRows` → `frozen_rows`). */
export const snakeCase = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`).replace(/^_/, "");

/** How a language writes a tag: JSX as it is; Python `-` → `_`; Rust in snake case; a keyword takes a trailing `_`. */
export function tagName(language: SourceLanguage, tag: string): string {
  if (language === "tsx" || language === "jsx") return tag;
  if (language === "py") {
    const n = tag.replace(/-/g, "_");
    return PY_KEYWORDS.has(n) ? `${n}_` : n;
  }
  const n = snakeCase(tag).replace(/-/g, "_");
  return RS_KEYWORDS.has(n) ? `${n}_` : n;
}

/** How a language writes an attribute: JSX as it is; Python and Rust in snake case, a keyword with a trailing `_`. */
export function attrName(language: SourceLanguage, name: string): string {
  return language === "py" ? pyAttrName(name) : plainAttrName(language, name);
}

/**
 * The snake-case keyword spelling, and the attribute a Python file reads it back as (`commandagi/design/element.py`
 * `attr_name`): a trailing `__` is the name as written, each `_x` is `X`, a `_` keyword ending is dropped.
 */
export function pyReadBack(written: string): string {
  if (written.endsWith("__") && written.length > 2) return written.slice(0, -2);
  const n = written.endsWith("_") && written.length > 1 ? written.slice(0, -1) : written;
  return n.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

/** The plain keyword spelling, before the name's own underscores are considered (`origin_mm`, `frozen_rows`, `from_`). */
export function plainAttrName(language: SourceLanguage, name: string): string {
  if (language === "tsx" || language === "jsx") return name;
  const n = snakeCase(name);
  return (language === "py" ? PY_KEYWORDS : RS_KEYWORDS).has(n) ? `${n}_` : n;
}

/**
 * A Python keyword is snake case of the TypeScript name, so a name that itself has an underscore (`origin_mm`) would be
 * read back as another (`originMm`). Such a name is written with a trailing `__`: `origin_mm__=` is `origin_mm`.
 */
export function pyAttrName(name: string): string {
  const plain = plainAttrName("py", name);
  return pyReadBack(plain) === name ? plain : `${name}__`;
}

/**
 * The spellings a file may already write attribute `name` with: the one this engine writes, the plain keyword, the
 * plain keyword with the `_` an SDK may spell it with though it is no keyword (`.from_()`, `by_=`; both readers drop
 * it), and for Rust the TypeScript name itself (a generic `attr("name", …)` is read as the attribute it names).
 */
export function attrSpellings(language: SourceLanguage, name: string): string[] {
  if (language === "tsx" || language === "jsx") return [name];
  const spellings = [attrName(language, name), plainAttrName(language, name), `${snakeCase(name)}_`];
  if (language === "rs") spellings.push(name);
  return [...new Set(spellings)];
}

// ── Signatures ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a tag takes besides its named attributes (`sdk/typescript/src/design/signatures.ts`): its positional attributes
 * (Python and Rust; a schematic part's name), and whether it holds children or text (a Rust constructor then takes
 * them as one argument, written even when empty: `layer([])`, `p("")`). Absent: a leaf with no positional attributes.
 */
export interface Signature {
  args?: readonly string[];
  holds?: "children" | "text";
  /** Rust: attributes the trait of the tag has as methods, whether or not the file calls them yet (a keyframe's `param`). */
  methods?: readonly string[];
}
export type Signatures = Readonly<Record<string, Signature>>;
