// A CODE FILE AS A SOURCE OF TRUTH, WHATEVER ITS LANGUAGE — the emitters of the general write-back (docs/formats.md
// § code as the source of truth: the general engine).
//
// `codeSource(language, text, opts)` reads a file's elements in the one shape of `./source-map.ts` (a JSX file is
// scanned here; a Python or Rust file's map comes from its run) and gives the edits the engine (`./write-back.ts`)
// says in its own words: set, replace or remove an attribute, rename an element, remove one, write new or moved
// elements after or before one, replace an element's content (texts and inline elements), import what new elements
// call, write a whole file. Each language writes them its own way:
//
//   JSX      `<rect x={40} />`, children between the tags      (`./jsx-source.ts`)
//   Python   `rect(x=40)`, children positional, attributes as keywords in snake case     (`./py-source.ts`)
//   Rust     `rect().x(40)`, children one list argument, attributes chained in snake case (`./rs-source.ts`)
//
// A family's adapter never knows which one it writes. What a tag takes besides its named attributes (a schematic
// part's positional name, whether a Rust constructor takes children) is its vocabulary's `Signatures`.
//
// PURE: text and maps in, edits out.

import {
  applyEdits,
  attributeText,
  insertBefore as jsxInsertBefore,
  insertChild,
  joinLines,
  jsxContent,
  jsxImports,
  literalText,
  RAW_LINE,
  removeElement as removeJsxElement,
  removeProp as removeJsxProp,
  relativeLines,
  replaceChildren,
  scanJsx,
  setProp as setJsxProp,
  type TextEdit,
} from "./jsx-source.js";
import { removeCallProp, scanCalls, setCallProp } from "./call-source.js";
import { pyHelper, pyImport, pyLiteral, pyRemoveProp, pySetProp, pyText } from "./py-source.js";
import { rsImport, rsLiteral, rsRemoveProp, rsSetProp, rsText } from "./rs-source.js";
import {
  attrName,
  attrSpellings,
  plainAttrName,
  readSourceMap,
  tagName,
  type Signature,
  type Signatures,
  type SourceArg,
  type SourceAttr,
  type SourceElement,
  type SourceImport,
  type SourceLanguage,
} from "./source-map.js";
import { english, refuse, type Said } from "./refusals.js";

export { applyEdits, type TextEdit } from "./jsx-source.js";
export { sourceLanguage, type SourceLanguage, type SourceElement, type Signatures, type ElementSource } from "./source-map.js";

export { CodeRefusal, refuse, type Said } from "./refusals.js";

/** An element to write: its tag, its attributes in order, and its children (elements, and texts in a tag that holds text). */
export interface NewElement {
  tag: string;
  props: [string, unknown][];
  /** Its children: elements (new, or moved from elsewhere in the file) and, in a tag that holds text, texts. */
  children?: (Written | string)[];
}

/** An element's text as it is written elsewhere in the file, moved: its lines after the first are indented by `indent`. */
export interface MovedText {
  text: string;
  indent: string;
}

/** What is written into a parent: a new element, or one moved from elsewhere in the file. */
export type Written = NewElement | MovedText;
const isMoved = (w: Written | string): w is MovedText => typeof w !== "string" && typeof (w as MovedText).text === "string";

/** One child of an element as written: a text, a value (a literal or an expression), or an element. */
export type ContentPart =
  | { kind: "text"; value: string }
  | { kind: "expr"; literal: boolean; value?: unknown; expr?: string; line: number }
  | { kind: "element"; index: number };

export interface CodeSource {
  readonly language: SourceLanguage;
  readonly elements: readonly SourceElement[];
  /**
   * The vocabulary's tag for a tag as the file writes it: the same name, except where the file imports the
   * vocabulary under another one (`from … import resistor as r`: `r` → `resistor`).
   */
  vocab(tag: string): string;
  /** How the file writes an element, for a person: `<resistor>`, `resistor(…)`. */
  label(tag: string): string;
  /** An attribute's name as the file writes it (`schX`, `sch_x`). */
  propName(name: string): string;
  /** The attribute `name` of `el`, named or positional, if the file writes it. */
  prop(el: SourceElement, name: string): SourceAttr | undefined;
  setProp(el: SourceElement, name: string, value: unknown): TextEdit;
  /** Null: the attribute is positional (it names the element), which is not removed alone. */
  removeProp(el: SourceElement, name: string): TextEdit | null;
  /** Write attribute `from` as attribute `to` with `value`, in its place. */
  replaceProp(el: SourceElement, from: string, to: string, value: unknown): TextEdit;
  renameTag(el: SourceElement, tag: string): TextEdit[];
  /** Null: it is not an element the file can lose alone (one inside an expression, or whose value is passed on). */
  removeElement(el: SourceElement): TextEdit | null;
  /** Whether it is written in a function other than the document's own declaration: that code may draw other things too. */
  helper(el: SourceElement): boolean;
  /** The elements of `parent` a new one may be written beside (not those in a loop there). */
  children(parent: SourceElement): SourceElement[];
  /** Its children as written: texts, values, elements. */
  content(el: SourceElement): ContentPart[];
  /** Write `items` into `parent`: after `after`, else as its last children. */
  insert(parent: SourceElement, after: SourceElement | null, items: readonly Written[]): TextEdit | TextEdit[];
  /** Write `items` just before `before`. */
  insertBefore(before: SourceElement, items: readonly Written[]): TextEdit | TextEdit[];
  /** Replace the children of `el` (texts and elements). */
  setContent(el: SourceElement, content: readonly (NewElement | string)[]): TextEdit;
  /**
   * The edits that take every child of `parent` away and close it on one line, when all its children are elements
   * this write removes (`gone`) and the call is written as one opened for them (Python: its keywords on one line;
   * Rust: its methods on the line its list closes on);
   * they stand in place of the children's own removals. Null: each child is removed alone. So taking back the first
   * child written into an element gives the file back as it was.
   */
  collapse?(parent: SourceElement, gone: (el: SourceElement) => boolean): TextEdit[] | null;
  /** The indentation of the line `el` starts on. */
  indentOf(el: SourceElement): string;
  /** What the written elements need besides, once per write: the names the file imports. */
  finish(): TextEdit[];
  /** A whole file declaring `root` (an empty file's first edit), under a comment of `comment`'s lines. */
  file(root: NewElement, comment: readonly string[]): string;
  /** A value as this language writes it, for a literal written in place. */
  valueText(value: unknown): string;
}

export interface CodeSourceOptions {
  /** A Python or Rust run's map (the graph's `meta.sourceMap`); a JSX file is scanned instead. */
  map?: unknown;
  /** The vocabulary's tags: positional attributes and what each holds. */
  signatures?: Signatures;
  /** The vocabulary's module (`twod`, `schematic`): Python imports `commandagi.design.<module>`, Rust `commandagi::design::<module>`. */
  module?: string;
  /** The file declares by calling the SDK: its elements are those calls (`./call-source.ts`), not its JSX. */
  calls?: boolean;
}

/** The longest line a written element takes before it is broken over several. */
const LINE = 100;

/**
 * The file `text` as a source of truth. A JSX file is scanned here; a Python or Rust file's map comes from its run
 * (`opts.map`), and is refused when it is missing or of another text.
 */
export function codeSource(language: SourceLanguage, text: string, opts: CodeSourceOptions = {}): CodeSource | { error: string; said?: Said } {
  if (language === "tsx" || language === "jsx") return opts.calls ? sdkCallSource(language, text) : jsxSource(language, text, opts);
  const map = text ? readSourceMap(opts.map, language) : { language, length: 0, elements: [], imports: [] };
  const unread = (said: Said) => ({ error: english(said), said });
  if (!map) return unread({ key: "notRun" });
  if (map.length !== text.length) return unread({ key: "changedSinceRun" });
  return callSource(language, text, map.elements, map.imports, opts);
}

// ── Text geometry ─────────────────────────────────────────────────────────────────────────────────────────────

const lineStart = (s: string, at: number) => Math.max(s.lastIndexOf("\n", at - 1), s.lastIndexOf("\r", at - 1)) + 1;
const lineEnd = (s: string, at: number) => {
  const m = /[\r\n]/.exec(s.slice(at));
  return m ? at + m.index : s.length;
};
/** The end of the line's break (after `\n`, `\r\n` or `\r`). */
const afterBreak = (s: string, end: number) => (s.startsWith("\r\n", end) ? end + 2 : end < s.length ? end + 1 : end);
const indentAt = (s: string, at: number) => /^[ \t]*/.exec(s.slice(lineStart(s, at)))![0];
const startsLine = (s: string, at: number) => /^[ \t]*$/.test(s.slice(lineStart(s, at), at));
/** Lines 2… of `text` indented by `indent` (the first stays where it is written). */
const indentLines = (text: string, indent: string) => text.split("\n").map((l, i) => (i && l ? indent + l : l)).join("\n");
/** A moved element's text with its lines re-indented from its own indent to `indent`. */
function reindent(m: MovedText, indent: string): string {
  return m.text
    .split("\n")
    .map((line, i) => (i === 0 ? line : line.startsWith(m.indent) ? indent + line.slice(m.indent.length) : line.trim() ? indent + line.trimStart() : line))
    .join("\n");
}

// ── The SDK's call form ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * A TS, TSX, JS or JSX file that declares by calling the SDK: an element is a call, an attribute a key of its object.
 * What it declares is structure the code holds in variables, so only a literal is edited: no call is written, moved
 * or removed here, and the adapters (`3d-design` `part-calls.ts`, `eda` `circuit-calls.ts`) refuse those by name.
 */
function sdkCallSource(language: "tsx" | "jsx", text: string): CodeSource {
  const elements = scanCalls(text);
  const unwritten = (): never => {
    throw new Error("a call of the SDK is edited by its literals alone");
  };
  return {
    language,
    elements,
    vocab: (tag) => tag,
    label: (tag) => `${tag}(…)`,
    propName: (name) => name,
    prop: (el, name) => el.props.find((p) => p.name === name),
    setProp: (el, name, value) => {
      if (!el.options) throw refuse("callNoOptions", { tag: `${el.tag}(…)`, line: el.line, name });
      return setCallProp(text, el, name, value);
    },
    removeProp: (el, name) => removeCallProp(text, el, name),
    replaceProp: unwritten,
    renameTag: unwritten,
    removeElement: () => null,
    helper: () => false,
    children: () => [],
    content: () => [],
    insert: unwritten,
    insertBefore: unwritten,
    setContent: unwritten,
    indentOf: (el) => indentAt(text, el.start),
    finish: () => [],
    file: unwritten,
    valueText: literalText,
  };
}

// ── JSX ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The module a JSX file imports a capitalized tag from. */
const JSX_MODULE = "commandagi/design";

function jsxSource(language: "tsx" | "jsx", text: string, opts: CodeSourceOptions): CodeSource {
  const elements = scanJsx(text, language === "tsx");
  const sigs = opts.signatures ?? {};
  /** Capitalized tags the written elements use: imported from the SDK. */
  const used = new Set<string>();
  const holdsText = (e: NewElement) => sigs[e.tag]?.holds === "text" || (e.children ?? []).some((c) => typeof c === "string");
  const note = (e: NewElement) => {
    if (/^[A-Z]/.test(e.tag)) used.add(e.tag);
    for (const c of e.children ?? []) if (typeof c !== "string" && !isMoved(c)) note(c);
  };
  /** An inline element (a mark in a paragraph) on one line. */
  const inline = (e: NewElement): string => {
    note(e);
    const attrs = e.props.filter(([, v]) => v !== undefined).map(([k, v]) => ` ${attributeText(k, v)}`).join("");
    const kids = e.children ?? [];
    if (!kids.length) return `<${e.tag}${attrs} />`;
    return `<${e.tag}${attrs}>${kids.map((c) => (typeof c === "string" ? jsxContent([{ text: c }], "", Infinity, false) : isMoved(c) ? c.text : inline(c))).join("")}</${e.tag}>`;
  };
  /** An element's lines (the first unindented, its children two spaces in). */
  const lines = (e: NewElement, indent: string): string[] => {
    note(e);
    const attrs = e.props.filter(([, v]) => v !== undefined).map(([k, v]) => attributeText(k, v));
    const flat = `<${e.tag}${attrs.map((a) => ` ${a}`).join("")}`;
    const long = flat.length > LINE || e.props.some(([, v]) => typeof v === "string" && v.includes("\n"));
    // A value of several lines is a template literal: its lines after the first are the value's own.
    const open = long ? [`<${e.tag}`, ...attrs.flatMap((a) => a.split("\n").map((l, i) => (i ? RAW_LINE + l : `  ${l}`)))] : [flat];
    const kids = e.children ?? [];
    if (holdsText(e) && kids.length) {
      const room = LINE - indent.length - e.tag.length * 2 - 5 - (long ? 0 : flat.length - e.tag.length - 1);
      const content = jsxContent(kids.map((c) => (typeof c === "string" ? { text: c } : { element: isMoved(c) ? c.text : inline(c) })), "", room, false);
      const body = content.split("\n");
      const head = long ? [...open, ">"] : [`${flat}>`];
      if (body.length === 1) return [...head.slice(0, -1), `${head.at(-1)}${content}</${e.tag}>`];
      return [...head.slice(0, -1), `${head.at(-1)}${body[0]}`, ...body.slice(1, -1), `${body.at(-1)}</${e.tag}>`];
    }
    if (!kids.length) return long ? [...open, "/>"] : [`${flat} />`];
    const children = kids.flatMap((c) =>
      (typeof c === "string" ? [jsxContent([{ text: c }], "", Infinity, false)] : isMoved(c) ? relativeLines(c.text, c.indent) : lines(c, `${indent}  `)).map((l) => (l.startsWith(RAW_LINE) ? l : `  ${l}`)),
    );
    return [...(long ? [...open, ">"] : [`${flat}>`]), ...children, `</${e.tag}>`];
  };
  const write = (w: Written, indent: string) => (isMoved(w) ? reindent(w, indent) : joinLines(lines(w, indent), indent));
  const indentOf = (el: SourceElement) => indentAt(text, el.start);
  /** The indentation a new child of `parent` after `after` gets. */
  const childIndent = (parent: SourceElement, after: SourceElement | null) => {
    if (after) return indentOf(after);
    const j = parent.jsx!;
    if (j.selfClosing) return `${indentOf(parent)}  `;
    // The first line inside the parent says how its children are indented (an element in a `.map` is deeper).
    const inner = text.slice(j.openEnd, j.closeStart).split("\n").slice(1).find((l) => l.trim());
    return inner !== undefined && lineStart(text, j.closeStart) > j.openEnd ? /^[ \t]*/.exec(inner)![0] : `${indentOf(parent)}  `;
  };
  const children = (parent: SourceElement) => elements.filter((el) => el.parent === parent.index && el.placed);
  // An element renamed by this write (`renameTag`) is closed by its new name where a child opens it (`<part />`).
  const renamed = new Map<number, string>();
  const named = (el: SourceElement): SourceElement => (renamed.has(el.index) ? { ...el, tag: renamed.get(el.index)! } : el);
  return {
    language,
    elements,
    vocab: (tag) => tag,
    label: (tag) => `<${tag}>`,
    propName: (name) => name,
    prop: (el, name) => el.props.find((p) => p.name === name),
    setProp: (el, name, value) => setJsxProp(text, el, name, value),
    removeProp: (el, name) => removeJsxProp(text, el, name) ?? { start: el.start, end: el.start, text: "" },
    replaceProp(el, from, to, value) {
      const p = el.props.find((x) => x.name === from)!;
      return { start: p.start, end: p.end, text: attributeText(to, value) };
    },
    renameTag(el, tag) {
      const j = el.jsx!;
      renamed.set(el.index, tag);
      const out = [{ start: el.start + 1, end: j.nameEnd, text: tag }];
      if (!j.selfClosing) out.push({ start: j.closeStart + 2, end: j.closeStart + 2 + el.tag.length, text: tag });
      return out;
    },
    removeElement: (el) => (el.placed ? removeJsxElement(text, el) : null),
    helper: (el) => !!el.helper,
    children,
    collapse(parent, gone) {
      const j = parent.jsx!;
      if (j.selfClosing || !j.children.some((c) => c.kind === "element")) return null;
      if (!j.children.every((c) => c.kind === "element" ? gone(elements[c.index]!) : c.kind === "text" && !text.slice(c.start, c.end).trim())) return null;
      // JSX comments have no child in the scan. Keep any text between the removed elements.
      let end = j.openEnd;
      for (const child of children(parent)) {
        if (text.slice(end, child.start).trim()) return null;
        end = child.end;
      }
      if (text.slice(end, j.closeStart).trim()) return null;
      const start = j.openEnd - 1;
      return [{ start, end: parent.end, text: /\s/.test(text[start - 1] ?? "") ? "/>" : " />" }];
    },
    content: (el) =>
      el.jsx!.children.flatMap((c): ContentPart[] => {
        if (c.kind === "element") return [{ kind: "element", index: c.index }];
        if (c.kind === "expr") return [{ kind: "expr", literal: c.literal, ...(c.literal ? { value: c.value } : { expr: c.expr }), line: c.line }];
        const raw = text.slice(c.start, c.end);
        return raw.trim() ? [{ kind: "text", value: raw }] : [];
      }),
    insert(parent, after, items) {
      if (after && !after.placed) after = null;
      const indent = childIndent(parent, after);
      const body = items.map((w) => write(w, indent)).join(`\n${indent}`);
      const j = parent.jsx!;
      const close = lineStart(text, j.closeStart);
      // As the last child of a parent whose closing tag has a line of its own: a line before it.
      if (!after && !j.selfClosing && close > j.openEnd && !text.slice(close, j.closeStart).trim()) return { start: close, end: close, text: `${indent}${body}\n` };
      return insertChild(text, named(parent), after, body, children(parent));
    },
    insertBefore(before, items) {
      const indent = indentOf(before);
      return jsxInsertBefore(text, before, items.map((w) => write(w, indent)).join(`\n${indent}`));
    },
    setContent(el, content) {
      const j = el.jsx!;
      const indent = indentOf(el);
      if (!holdsText({ tag: el.tag, props: [], children: [...content] })) {
        // Elements alone: each on a line of its own, two spaces in.
        const inner = `${indent}  `;
        const body = content.map((c) => write(c as NewElement, inner)).join(`\n${inner}`);
        return replaceChildren(text, named(el), content.length ? `\n${inner}${body}\n${indent}` : "");
      }
      const multiline = !j.selfClosing && /\n/.test(text.slice(j.openEnd, j.closeStart));
      const room = LINE + 10 - indent.length - el.tag.length * 2 - 5;
      return replaceChildren(text, named(el), jsxContent(content.map((c) => (typeof c === "string" ? { text: c } : { element: inline(c) })), indent, room, multiline));
    },
    indentOf,
    finish() {
      const tags = [...used];
      used.clear();
      return jsxImportEdits(text, tags);
    },
    valueText: literalText,
    file(root, comment) {
      const body = joinLines(lines(root, "  "), "  ");
      const tags = [...used].sort();
      used.clear();
      return [
        ...comment.map((c) => `// ${c}`),
        ...(tags.length ? [`import { ${tags.join(", ")} } from "${JSX_MODULE}";`, ""] : []),
        "export default () => (",
        `  ${body}`,
        ");",
        "",
      ].join("\n");
    },
  };
}

/** Add the capitalized tags the file does not import yet to its `import { … } from "commandagi/design"`, or refuse. */
function jsxImportEdits(text: string, tags: readonly string[]): TextEdit[] {
  if (!tags.length) return [];
  const from = jsxImports(text).find((i) => i.module === JSX_MODULE);
  const have = new Set(from?.names.map((n) => n.asname ?? n.name) ?? []);
  const missing = tags.filter((t) => !have.has(t) && !new RegExp(`\\b(?:const|let|var|function)\\s+${t}\\b`).test(text));
  if (!missing.length) return [];
  if (!from) throw refuse("notImported", { names: missing.join(", "), module: JSX_MODULE, count: missing.length });
  const last = from.names.at(-1);
  const at = last ? last.end : from.group![0];
  return [{ start: at, end: at, text: `${last ? ", " : " "}${missing.join(", ")}` }];
}

// ── Python and Rust ─────────────────────────────────────────────────────────────────────────────────────────────

/** An argument list or a children list: where it opens and closes, and its items (each `{start, end}`) in order. */
interface List {
  open: number;
  close: number;
  items: { start: number; end: number }[];
}

/** The offset just after the comma that follows `at` (only spaces and comments between), or null. */
function commaAfter(s: string, at: number, comment: string): number | null {
  const c = comment === "#" ? "#[^\\n]*\\n" : "\\/\\/[^\\n]*\\n|\\/\\*[\\s\\S]*?\\*\\/";
  const m = new RegExp(`^(?:\\s|${c})*,`).exec(s.slice(at));
  return m ? at + m[0].length : null;
}
/** Only spaces, a comma and a comment between `at` and the line's end. */
const restIsBlank = (s: string, at: number, comment: string) => new RegExp(`^[ \\t]*,?[ \\t]*(${comment === "#" ? "#" : "\\/\\/"}.*)?$`).test(s.slice(at, lineEnd(s, at)));
/** Whether a list writes one item per line (its first item on a line after the one it opens on). */
const vertical = (s: string, list: List) => {
  const first = list.items[0];
  return first ? startsLine(s, first.start) && lineStart(s, first.start) > lineStart(s, list.open) : /[\r\n]/.test(s.slice(list.open, list.close));
};

/** Remove item `i` of a list: its whole lines (with its comma and a comment) when it has lines of its own, else it and a comma. */
function removeItem(s: string, list: List, i: number, comment: string): TextEdit {
  const item = list.items[i]!;
  const comma = commaAfter(s, item.end, comment);
  const tail = comma ?? item.end;
  if (startsLine(s, item.start) && restIsBlank(s, tail, comment) && lineStart(s, item.start) > lineStart(s, list.open)) {
    return { start: lineStart(s, item.start), end: afterBreak(s, lineEnd(s, tail)), text: "" };
  }
  const next = list.items[i + 1];
  if (next) return { start: item.start, end: next.start, text: "" };
  const prev = list.items[i - 1];
  // The last item: the comma before it goes with it.
  if (prev) return { start: prev.end, end: comma !== null && !/^\s*$/.test(s.slice(comma, list.close)) ? comma : item.end, text: "" };
  return { start: item.start, end: comma ?? item.end, text: "" };
}

/**
 * Insert `texts` (each an item's text, its lines after the first relative) before item `index` of a list (at its end
 * when `index` is its length). One item per line in a list written so (at the items' indent, in its comma style), else
 * inline. An empty list takes them on lines of their own, as the JSX opens an element that closed itself, so the next
 * one written into it takes a line of its own too.
 */
function insertItems(s: string, list: List, index: number, comment: string, write: (indent: string) => string[], before = false): TextEdit {
  const { items } = list;
  const ownIndent = indentAt(s, list.open);
  if (!items.length) {
    const inner = `${ownIndent}    `;
    return { start: list.open, end: list.close, text: `\n${write(inner).map((t) => `${inner}${t},\n`).join("")}${ownIndent}` };
  }
  if (vertical(s, list)) {
    const indent = indentAt(s, items[0]!.start);
    const written = write(indent);
    // Before an item: on lines of their own above it (the item before may be one this write removes).
    if (index === 0 || (before && index < items.length)) {
      const at = lineStart(s, items[index]!.start);
      return { start: at, end: at, text: written.map((t) => `${indent}${t},\n`).join("") };
    }
    // Right after the item before (its comma, a comment on its line), so a blank line after it stays after the new ones.
    const prev = items[index - 1]!;
    const comma = commaAfter(s, prev.end, comment);
    if (comma !== null && restIsBlank(s, comma, comment)) {
      const at = lineEnd(s, comma);
      return { start: at, end: at, text: written.map((t) => `\n${indent}${t},`).join("") };
    }
    // No comma after it (the last item of a list without a trailing one): the new items keep the list without one.
    return { start: prev.end, end: prev.end, text: written.map((t) => `,\n${indent}${t}`).join("") };
  }
  const written = write(indentAt(s, items[0]!.start));
  if (index < items.length) {
    const at = items[index]!.start;
    return { start: at, end: at, text: written.map((t) => `${t}, `).join("") };
  }
  const last = items.at(-1)!;
  return { start: last.end, end: last.end, text: written.map((t) => `, ${t}`).join("") };
}

/** A string's quotes kept when the new value can be written between them as it is. */
function keepQuotes(raw: string, value: unknown, language: "py" | "rs"): string | null {
  if (typeof value !== "string") return null;
  const q = raw[0];
  const plain = language === "py" ? /^(["'])(?!\1\1)/.test(raw) && raw.endsWith(q!) && raw.length >= 2 : raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"');
  if (!plain || /["'\\\n\r\t]/.test(value)) return null;
  return `${q}${value}${q}`;
}

function callSource(language: "py" | "rs", text: string, elements: readonly SourceElement[], imports: readonly SourceImport[], opts: CodeSourceOptions): CodeSource {
  const py = language === "py";
  const comment = py ? "#" : "//";
  const sigs = opts.signatures ?? {};
  const sig = (tag: string): Signature => sigs[tag] ?? {};
  // A file may import the vocabulary under another name (`from … import resistor as r`, `use …::resistor as r`):
  // its elements are named by the alias, and a new element is written by it too, so the file stays as it was written.
  const module = opts.module ? (py ? `commandagi.design.${opts.module}` : `commandagi::design::${opts.module}`) : null;
  const aliases = new Map<string, string>();
  const localNames = new Map<string, string>();
  if (module)
    for (const i of imports)
      if (!i.star && i.module === module)
        for (const n of i.names)
          if (n.asname) {
            aliases.set(n.asname, n.name);
            localNames.set(n.name, n.asname);
          }
  /** A tag as the file writes it back to the vocabulary's (`z_rect` → `rect`, `brush_stroke` → `brush-stroke`). */
  const vocabTag = (written: string) => {
    const name = aliases.get(written) ?? written;
    return Object.keys(sigs).find((t) => tagName(language, t) === name) ?? name;
  };
  /** The name the file writes for a vocabulary tag: its alias where it imports one. */
  const localName = (tag: string) => localNames.get(tagName(language, tag)) ?? tagName(language, tag);
  const argsOf = (el: SourceElement) => sig(vocabTag(el.tag)).args ?? [];
  const literal = (v: unknown) => (py ? pyLiteral(v) : rsLiteral(v));
  /** The names written calls use, by how the file calls its vocabulary (`twod.` / `twod::` prefixes need none). */
  const used = new Set<string>();
  /**
   * The attribute names the file writes as methods. A Rust vocabulary's attributes are its module's trait, so a name
   * the file already calls as a method is one the trait has, and so is one its tag's signature lists (`methods`); the
   * calls it writes generically (`attr`) say nothing.
   */
  const methodNames = new Set<string>();
  for (const el of elements) for (const p of el.props) if (!p.generic) methodNames.add(p.name);
  /** The method spelling of a Rust attribute this file's vocabulary has, or null: no element of the file writes it. */
  const rsMethod = (name: string, tag: string): string | null => {
    const written = attrName("rs", name);
    return methodNames.has(written) || sig(tag).methods?.includes(name) ? written : null;
  };
  /** How the file calls its vocabulary: `twod.` when it calls `twod.drawing(…)`, nothing when it imports the names. */
  const prefixOf = (el: SourceElement | null) => (el && el.callee.endsWith(el.tag) ? el.callee.slice(0, el.callee.length - el.tag.length) : "");

  // ── Writing an element ──
  /**
   * An element's text at a line of `indent` (its lines after the first indented as they stand). `lines`: over several
   * lines whatever its length. An element that holds elements (not text) is written so too, one child per line as the
   * JSX writes it, so what is written into it later takes a line of its own; `tree: false` leaves that to the length.
   */
  const call = (e: NewElement, prefix: string, indent: string, lines = false, tree = true): string => {
    const name = prefix ? tagName(language, e.tag) : localName(e.tag);
    if (!prefix) used.add(name);
    const s = sig(e.tag);
    const positional = s.args ?? [];
    const props = new Map(e.props.filter(([, v]) => v !== undefined));
    const pos = positional.filter((a) => props.has(a)).map((a) => literal(props.get(a)));
    const named = [...props].filter(([k]) => !positional.includes(k));
    const kids = e.children ?? [];
    if (tree && s.holds !== "text" && kids.length && kids.every((c) => typeof c !== "string")) lines = true;
    const inner = `${indent}    `;
    // Each child's text at `inner`: its lines after the first already indented.
    // A text written over several lines takes a line per sentence (`split`).
    const child = (c: Written | string, split = false) =>
      typeof c === "string" ? (py ? indentLines(pyText(c, split), inner) : rsText(c, inner, split)) : isMoved(c) ? reindent(c, inner) : call(c, prefix, inner);
    if (py) {
      const kw = named.map(([k, v]) => `${attrName(language, k)}=${pyLiteral(v)}`);
      const parts = [...pos, ...kids.map((c) => child(c)), ...kw];
      const flat = `${prefix}${name}(${parts.join(", ")})`;
      if (!lines && !parts.some((p) => p.includes("\n")) && indent.length + flat.length <= LINE) return flat;
      const split = [...pos, ...kids.map((c) => child(c, true)), ...kw];
      return `${prefix}${name}(\n${split.map((p) => `${inner}${p},`).join("\n")}\n${indent})`;
    }
    // A Rust attribute is a method of the file's vocabulary where the file shows it has one; a name it never writes as
    // a method (a field of the document, a port of a node type of its own) is `El::attr`, which compiles either way.
    const methods = named.map(([k, v]) => {
      const method = rsMethod(k, e.tag);
      return method ? `.${method}(${rsLiteral(v)})` : `.attr(${rsLiteral(k)}, ${rsLiteral(v)})`;
    });
    const holds = s.holds ?? (kids.some((c) => typeof c === "string") ? "text" : kids.length ? "children" : undefined);
    // The children: one list argument (a text tag takes one text, or a tuple of texts and elements).
    let list: string | null = null;
    if (holds) {
      const texts = kids.some((c) => typeof c === "string");
      const one = kids.length === 1 && typeof kids[0] === "string";
      const [o, c] = holds === "text" && texts ? ["(", ")"] : ["[", "]"];
      const items = kids.map((k) => child(k));
      if (!kids.length) list = holds === "text" ? `""` : "[]";
      else if (one && !lines && indent.length + items[0]!.length + name.length <= LINE) list = items[0]!;
      else {
        const flat = `${o}${items.join(", ")}${c}`;
        list =
          !lines && !items.some((p) => p.includes("\n")) && indent.length + flat.length + name.length <= LINE
            ? flat
            : `${o}\n${kids.map((k) => `${inner}${child(k, true)},`).join("\n")}\n${indent}${c}`;
      }
    }
    const head = `${prefix}${name}(${[...pos, ...(list !== null ? [list] : [])].join(", ")})`;
    const flat = head + methods.join("");
    if (!flat.includes("\n") && indent.length + flat.length <= LINE) return flat;
    // rustfmt's chains: a call of several lines has its methods on lines of their own at its indent; a long one-line
    // call, four spaces in.
    if (head.includes("\n")) return head + methods.map((m) => `\n${indent}${m}`).join("");
    return head + methods.map((m) => `\n${inner}${m}`).join("");
  };
  const write = (w: Written, prefix: string, indent: string) => (isMoved(w) ? reindent(w, indent) : call(w, prefix, indent));

  // ── Where an element's children are ──
  /** Python: every argument of the call (positional and keywords) in order. */
  const pyList = (el: SourceElement): List => ({
    open: el.open!,
    close: el.close!,
    items: [...el.args, ...el.props].map((a) => ({ start: a.start, end: a.end })).sort((a, b) => a.start - b.start),
  });
  /** Rust: the children argument of `el` (its first argument past the positional attributes), if it is a list. */
  const rsChildren = (el: SourceElement): { arg: SourceArg | undefined; k: number } => {
    const k = argsOf(el).length;
    return { arg: el.args[k], k };
  };
  const rsList = (arg: SourceArg): List => ({ open: arg.list!.open, close: arg.list!.close, items: arg.list!.entries.map((x) => ({ start: x.start, end: x.end })) });
  /** The list `el` is a child in, and its place there. */
  const slotOf = (el: SourceElement): { list: List; i: number } | null => {
    if (el.parent === null || !el.slot) return null;
    const parent = elements[el.parent]!;
    if (py) {
      const list = pyList(parent);
      const i = list.items.findIndex((x) => x.start === el.start);
      return i < 0 ? null : { list, i };
    }
    for (const a of parent.args)
      if (a.list) {
        const i = a.list.entries.findIndex((x) => x.element === el.index);
        if (i >= 0) return { list: rsList(a), i };
      }
    return null;
  };

  /**
   * The attribute `name` as the file writes it. A Rust file writes it as a method (`.sch_x`) or, for a name of the
   * document's own, as `El::attr` (whose name the map reads as the TypeScript one); a Python file's keyword may be the
   * snake case or, for a name with an underscore, the one with a trailing `__`.
   */
  const prop = (el: SourceElement, name: string): SourceAttr | undefined => {
    const written = attrName(language, name);
    const spellings = attrSpellings(language, name);
    const named = el.props.find((p) => spellings.includes(p.name));
    if (named) return named;
    const i = argsOf(el).indexOf(name);
    const a = i >= 0 ? el.args[i] : undefined;
    if (!a) return undefined;
    return { name: written, start: a.start, end: a.end, valueStart: a.start, valueEnd: a.end, literal: a.literal, ...(a.literal ? { value: a.value } : { expr: a.expr }), line: a.line ?? el.line };
  };
  const content = (el: SourceElement): ContentPart[] => {
    const k = argsOf(el).length;
    const parts = py ? el.args.slice(k) : (() => {
      const a = el.args[k];
      return !a ? [] : a.list ? a.list.entries : [a];
    })();
    return parts.map((a): ContentPart => {
      if (a.element !== undefined) return { kind: "element", index: a.element };
      if (a.literal && typeof a.value === "string") return { kind: "text", value: a.value };
      return { kind: "expr", literal: a.literal, ...(a.literal ? { value: a.value } : { expr: a.expr }), line: a.line ?? el.line };
    });
  };
  const children = (parent: SourceElement) => elements.filter((el) => el.parent === parent.index && el.placed);

  /** Insert `items` into `parent`'s children before child index `at` (null: as its last children). */
  const insertAt = (parent: SourceElement, before: SourceElement | null, after: SourceElement | null, items: readonly Written[]): TextEdit | TextEdit[] => {
    const prefix = prefixOf(parent);
    const writer = (indent: string) => items.map((w) => write(w, prefix, indent));
    if (py) {
      const list = pyList(parent);
      const idx = (at: number) => list.items.findIndex((x) => x.start === at);
      // The first child of a call written on one line (`sketch(id="s1", name="Outline")`): the call opens over lines,
      // its positional attributes, then the children one per line, then its keywords as they are written. So the next
      // child takes a line of its own. A call written inline among its siblings stays inline.
      const k = argsOf(parent).length;
      const alone = parent.parent === null || startsLine(text, parent.start);
      if (alone && parent.args.length <= k && list.items.length && !/[\r\n]/.test(text.slice(list.open, list.close))) {
        const own = indentAt(text, parent.start);
        const inner = `${own}    `;
        const kids = writer(inner).map((t) => `${t},\n`).join(inner);
        const last = list.items.at(-1)!;
        const close: TextEdit = { start: last.end, end: list.close, text: `,\n${own}` };
        const pos = parent.args.at(-1);
        if (!pos) return [{ start: list.open, end: list.open, text: `\n${inner}${kids}${inner}` }, close];
        const open: TextEdit = { start: list.open, end: list.open, text: `\n${inner}` };
        const kw = parent.props.length ? Math.min(...parent.props.map((p) => p.start)) : null;
        if (kw === null) return [open, { start: pos.end, end: list.close, text: `,\n${inner}${kids}${own}` }];
        return [open, { start: pos.end, end: kw, text: `,\n${inner}${kids}${inner}` }, close];
      }
      // Children are the positional arguments after the positional attributes: a new one goes after the last of
      // them (a child, or a loop of them), before the keywords.
      const index = before ? idx(before.start) : after ? idx(after.start) + 1 : parent.args.length ? idx(parent.args.at(-1)!.start) + 1 : 0;
      return insertItems(text, list, index, comment, writer, !!before);
    }
    const { arg } = rsChildren(parent);
    if (!arg) {
      // A container written with no children argument yet: it gets one.
      const at = parent.args.at(-1)?.end ?? parent.open!;
      const own = indentAt(text, parent.start);
      const listText = `[\n${writer(`${own}    `).map((t) => `${own}    ${t},`).join("\n")}\n${own}]`;
      return { start: at, end: at, text: `${parent.args.length ? ", " : ""}${listText}` };
    }
    if (!arg.list) throw refuse("childrenExpression", { tag: label(parent.tag), line: parent.line });
    const list = rsList(arg);
    let index = list.items.length;
    if (before) index = arg.list.entries.findIndex((x) => x.element === before.index);
    else if (after) {
      const i = arg.list.entries.findIndex((x) => x.element === after.index);
      if (i >= 0) index = i + 1;
    }
    return insertItems(text, list, index, comment, writer, !!before);
  };
  const label = (tag: string) => `${localName(vocabTag(tag))}(…)`;
  /** Only spaces, line breaks and commas (no comment, no code) in each of `spans`. */
  const blank = (...spans: [number, number][]) => spans.every(([a, b]) => /^[\s,]*$/.test(text.slice(a, b)));
  const oneLine = (items: readonly { start: number; end: number }[]) => !items.length || lineStart(text, items[0]!.start) === lineStart(text, items.at(-1)!.end);
  const collapse = (parent: SourceElement, gone: (el: SourceElement) => boolean): TextEdit[] | null => {
    const k = argsOf(parent).length;
    const removed = (a: SourceArg) => a.element !== undefined && gone(elements[a.element]!);
    if (py) {
      const kids = parent.args.slice(k);
      const list = pyList(parent);
      if (!kids.length || !kids.every(removed) || !vertical(text, list)) return null;
      const pos = parent.args.slice(0, k);
      const kw = [...parent.props].sort((a, b) => a.start - b.start);
      if (!oneLine(pos) || !oneLine(kw)) return null;
      const first = kids[0]!, last = kids.at(-1)!;
      const before: [number, number] = [pos.length ? pos.at(-1)!.end : list.open, first.start];
      const after: [number, number] = [last.end, kw.length ? kw[0]!.start : list.close];
      const between = kids.slice(1).map((c, i): [number, number] => [kids[i]!.end, c.start]);
      const lead: [number, number] = [list.open, pos.length ? pos[0]!.start : first.start];
      const tail: [number, number] = [kw.length ? kw.at(-1)!.end : last.end, list.close];
      if (!blank(before, after, ...between, lead, tail)) return null;
      const flat = [...(pos.length ? [text.slice(pos[0]!.start, pos.at(-1)!.end)] : []), ...(kw.length ? [text.slice(kw[0]!.start, kw.at(-1)!.end)] : [])].join(", ");
      if (indentAt(text, parent.start).length + (list.open - parent.start) + flat.length + 1 > LINE) return null;
      // The children and the breaks around them go; what the call keeps is not written again (an edit there stands).
      const edits: TextEdit[] = [];
      if (pos.length) edits.push({ start: list.open, end: pos[0]!.start, text: "" });
      edits.push({ start: before[0], end: after[1], text: pos.length && kw.length ? ", " : "" });
      if (kw.length) edits.push({ start: tail[0], end: tail[1], text: "" });
      return edits;
    }
    const arg = parent.args[k];
    if (!arg?.list || !arg.list.entries.length || !arg.list.entries.every(removed)) return null;
    const list = rsList(arg);
    if (!vertical(text, list)) return null;
    // A chain written a method per line under the list is a person's layout: it stays open.
    if (parent.props.length && lineStart(text, parent.props[0]!.start) !== lineStart(text, list.close)) return null;
    const gaps = list.items.map((x, i): [number, number] => [i ? list.items[i - 1]!.end : list.open, x.start]);
    if (!blank(...gaps, [list.items.at(-1)!.end, list.close])) return null;
    return [{ start: list.open, end: list.close, text: "" }];
  };

  return {
    language,
    elements,
    vocab: vocabTag,
    label,
    collapse,
    // The attribute as a person reads it: the file's spelling of its name, without the escape's `__`.
    propName: (name) => plainAttrName(language, name),
    prop,
    setProp(el, name, value) {
      const named = el.props.find((p) => attrSpellings(language, name).includes(p.name));
      const positional = !named && argsOf(el).includes(name) ? prop(el, name) : undefined;
      if (positional) {
        const raw = text.slice(positional.start, positional.end);
        return { start: positional.start, end: positional.end, text: keepQuotes(raw, value, language) ?? literal(value) };
      }
      return py ? pySetProp(text, el, name, value) : rsSetProp(text, el, name, value, rsMethod(name, vocabTag(el.tag)));
    },
    removeProp(el, name) {
      const spellings = attrSpellings(language, name);
      if (!el.props.some((p) => spellings.includes(p.name))) return argsOf(el).includes(name) ? null : { start: el.start, end: el.start, text: "" };
      return py ? pyRemoveProp(text, el, name) : rsRemoveProp(text, el, name);
    },
    replaceProp(el, from, to, value) {
      const p = el.props.find((x) => attrSpellings(language, from).includes(x.name))!;
      const method = py ? null : rsMethod(to, vocabTag(el.tag));
      return {
        start: p.start,
        end: p.end,
        text: py ? `${attrName(language, to)}=${pyLiteral(value)}` : method ? `.${method}(${rsLiteral(value)})` : `.attr(${rsLiteral(to)}, ${rsLiteral(value)})`,
      };
    },
    renameTag(el, tag) {
      const end = el.start + el.callee.length;
      const name = prefixOf(el) ? tagName(language, tag) : localName(tag);
      // The new name is imported as a new element's is.
      if (!prefixOf(el)) used.add(name);
      return [{ start: end - el.tag.length, end, text: name }];
    },
    removeElement(el) {
      if (!el.placed) return null;
      const at = slotOf(el);
      return at ? removeItem(text, at.list, at.i, comment) : null;
    },
    helper(el) {
      while (el.parent !== null) el = elements[el.parent]!;
      // Rust's map marks a call that is not what `document` returns, and whose value is not an element's argument.
      return py ? pyHelper(text, el.start) : !!el.spread;
    },
    children,
    content,
    insert: (parent, after, items) => insertAt(parent, null, after && after.placed ? after : null, items),
    insertBefore(before, items) {
      if (before.parent === null) throw refuse("notAChild", { tag: label(before.tag), line: before.line });
      return insertAt(elements[before.parent]!, before, null, items);
    },
    setContent(el, parts) {
      const k = argsOf(el).length;
      const prefix = prefixOf(el);
      const indent = indentAt(text, el.start);
      if (py) {
        // The call's arguments again: its positional attributes and keywords as written, the new children between.
        const list = pyList(el);
        const kept = [...el.args.slice(0, k), ...el.props].map((a) => ({ start: a.start, text: text.slice(a.start, a.end) }));
        const inner = `${indent}    `;
        const kids = (split: boolean) => parts.map((c) => (typeof c === "string" ? indentLines(pyText(c, split), inner) : isMoved(c) ? reindent(c, inner) : call(c, prefix, inner)));
        const all = (split: boolean) => [...kept.slice(0, k).map((x) => x.text), ...kids(split), ...kept.slice(k).map((x) => x.text)];
        const flat = all(false).join(", ");
        if (!vertical(text, list) && !all(false).some((x) => x.includes("\n")) && indent.length + el.callee.length + flat.length + 2 <= LINE) return { start: list.open, end: list.close, text: flat };
        return { start: list.open, end: list.close, text: `\n${all(true).map((x) => `${inner}${x},`).join("\n")}\n${indent}` };
      }
      const arg = el.args[k];
      // Written over several lines where the file wrote it so.
      const written = call({ tag: vocabTag(el.tag), props: [], children: [...parts] }, prefix, indent, !!arg && /\n/.test(text.slice(arg.start, arg.end)), false);
      // The children argument of the element written alone: `p(…)` → what is between its parentheses.
      const listText = written.slice(written.indexOf("(") + 1, written.lastIndexOf(")"));
      if (arg) return { start: arg.start, end: arg.end, text: listText };
      const at = el.args.at(-1)?.end ?? el.open!;
      return { start: at, end: at, text: `${el.args.length ? ", " : ""}${listText}` };
    },
    indentOf: (el) => indentAt(text, el.start),
    finish() {
      const names = [...used];
      used.clear();
      if (!names.length || !opts.module) return [];
      const module = py ? `commandagi.design.${opts.module}` : `commandagi::design::${opts.module}`;
      const from = imports.filter((i) => i.module === module);
      if (from.some((i) => i.star)) return [];
      const have = new Set(imports.flatMap((i) => i.names.map((n) => n.asname ?? n.name)));
      const missing = names.filter((n) => !have.has(n));
      if (!missing.length) return [];
      const edit = from.length ? (py ? pyImport(text, from, module, missing) : rsImport(text, from, module, missing)) : null;
      if (!edit) throw refuse("notImported", { names: missing.join(", "), module, count: missing.length });
      return [edit];
    },
    valueText: py ? pyLiteral : rsLiteral,
    file(rootEl, commentLines) {
      used.clear();
      const module = opts.module ?? "";
      if (py) {
        const body = call(rootEl, "", "");
        const names = [...used].sort();
        used.clear();
        return [...commentLines.map((c) => `# ${c}`), `from commandagi.design.${module} import ${names.join(", ")}`, ``, `result = ${body}`, ``].join("\n");
      }
      const body = call(rootEl, "", "    ");
      used.clear();
      return [...commentLines.map((c) => `// ${c}`), `use commandagi::design::${module}::*;`, ``, `fn document() -> El {`, `    ${body}`, `}`, ``].join("\n");
    },
  };
}
