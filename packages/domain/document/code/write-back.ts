// WRITING AN EDIT BACK INTO THE CODE THAT DECLARED A DOCUMENT — the one write-back every "code is the source of truth"
// format uses, in every language (docs/formats.md § code as the source of truth: the general engine). A format's
// adapter compares the document the file declared with the edited one and says each difference in the words of this
// module; it keeps only what is its own (its vocabulary, its labels, what it cannot say yet). It never knows whether the
// file is TSX, Python or Rust.
//
//   source map   a run puts `meta.source` on each node an element declared (`meta.sources` by key for what a node
//                holds that is not a node; a document that is not a graph has `sources` by key); the elements are
//                in the one shape of `./source-map.ts`, and `./source.ts` `codeSource` gives each language's edits;
//   edits        `SourceEdits`: set, rename or remove an attribute, replace an element's content, rename an element,
//                remove one, write new or moved ones — each checked where it writes, each the smallest text edit,
//                applied at once;
//   trees        `writeBackTree`: a document written as one element per part, nested as the document nests (a
//                drawing, a paint stack, a nest, a company, an RFC, a case, the ontology's files), compared part by
//                part — by id when the parts have ids, by meaning when they do not — and written with `SourceEdits`;
//   calls        a file in the SDK's call form (`./call-source.ts`): its elements are the calls, written by `setValue`,
//                leaf by leaf; the adapters `part-calls.ts` and `circuit-calls.ts` say each field's key;
//   refusal      `CodeRefusal`: what the code cannot say, by name and line. The edit is not written, and the editor
//                takes it back and shows why (`CodeSourceBanners`).
//
// What is refused, wherever it is written and in every language:
//   - a part that is not written as an element of the file, or a file that changed since it ran (an element a shared
//     helper makes is traced to the literal of its call by the 3D adapter, `./helper-calls.ts`, else refused by name);
//   - an element that ran more than once (a loop, a function called twice): one edit would change all of them;
//   - an attribute whose value is an expression, or that may come from a spread: a literal would replace the code;
//   - content (a paragraph's text) that holds an expression;
//   - an element inside an expression (`{cond && <X />}`, a call whose value is passed on), or outside the element of
//     its part's parent (what a local helper returns), or in a function other than the document's own declaration
//     (what a helper wraps, `const P = () => <group><rect /></group>`): it is not removed alone, and nothing is written
//     beside it or into it;
//   - a part written again from the tree (a new id, nothing kept in place) that would lose what its element says: an
//     expression, a spread, an attribute the tree does not hold.
//
// PURE: text and data in, text or a refusal out.

import { canonical } from "../graph/hash.js";
import type { GraphNode, OpGraph } from "../graph/types.js";
import { applyEdits, literal, literalText, type TextEdit } from "./jsx-source.js";
import { refuse, type Said, type WriteChoice } from "./refusals.js";
import { codeSource, CodeRefusal, type CodeSource, type MovedText, type NewElement, type Written } from "./source.js";
import type { ElementSource, Signatures, SourceAttr, SourceElement, SourceLanguage } from "./source-map.js";

export { CodeRefusal, type NewElement, type Written } from "./source.js";
export type { WriteChoice } from "./refusals.js";

/** The edited text, or why it cannot be written: its English (`reason`) and, when the engine said it, its message. */
export type WriteBack = { kind: "ok"; text: string } | { kind: "refused"; reason: string; at?: string; said?: Said; choice?: WriteChoice };

/** Run a write-back: its text, or the refusal it threw. */
export function writeBack(write: () => string): WriteBack {
  try {
    return { kind: "ok", text: write() };
  } catch (e) {
    if (e instanceof CodeRefusal) return { kind: "refused", reason: e.message, ...(e.at ? { at: e.at } : {}), ...(e.said ? { said: e.said } : {}), ...(e.choice ? { choice: e.choice } : {}) };
    throw e;
  }
}

// ── Edits ───────────────────────────────────────────────────────────────────────────────────────────────────────

const isSource = (s: unknown): s is ElementSource => !!s && typeof s === "object" && typeof (s as ElementSource).element === "number";
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const inside = (e: TextEdit, el: SourceElement) => e.start >= el.start && e.end <= el.end;
/** What a refusal calls a part: an adapter's words, or the engine's message. */
type Named = string | Said;

/** The file an adapter writes: its language (`tsx` when absent) and, for Python and Rust, its run's map. */
export interface CodeFile {
  language?: SourceLanguage;
  map?: unknown;
}

/** What a file is, for its edits: its language, its run's map (Python, Rust), its vocabulary's signatures and module. */
export interface SourceOptions {
  language?: SourceLanguage;
  map?: unknown;
  signatures?: Signatures;
  /** The vocabulary's module (`twod`), where Python and Rust import a new element's name from. */
  module?: string;
  /** The file declares by calling the SDK (`./call-source.ts`): a TS, TSX, JS or JSX file's elements are those calls. */
  calls?: boolean;
}

/**
 * The edits to one file's text, checked as they are made, applied at once (`text()`). A JSX file is scanned here; a
 * Python or Rust file's map comes from its run (`map`: the graph's `meta.sourceMap`) and is refused when it is missing
 * or of another text. `src` is what a run put in `meta.source` (or a `sources` entry); `what` names the part in a refusal.
 */
export class SourceEdits {
  readonly file: CodeSource;
  readonly elements: readonly SourceElement[];
  private edits: TextEdit[] = [];
  /** Edits inside elements this write removes: a moved element takes its own with it. */
  private withdrawn: TextEdit[] = [];
  private readonly gone = new Set<number>();
  /** Each removed element's own removal, so a parent that loses all its children can close in their place. */
  private readonly removals = new Map<number, TextEdit>();
  private readonly inserts = new Map<string, { parent: SourceElement; after: SourceElement | null; items: Written[] }>();
  private readonly befores = new Map<number, { before: SourceElement; items: Written[] }>();
  private readonly calls: boolean;

  constructor(
    readonly source: string,
    opts: SourceOptions = {},
  ) {
    const file = codeSource(opts.language ?? "tsx", source, opts);
    if ("error" in file) throw new CodeRefusal(file.error, undefined, file.said);
    this.file = file;
    this.elements = file.elements;
    this.calls = !!opts.calls;
  }

  /** The element `src` names, checked to be where the run saw it (it may have run more than once). */
  place(src: unknown, what: Named, at?: string): SourceElement {
    if (!isSource(src) || (!!src.call && !this.calls)) throw refuse("notAnElement", { what }, at);
    const el = this.elements[src.element];
    if (!el || el.tag !== src.tag || el.start !== src.start) throw refuse("moved", { what }, at);
    return el;
  }

  /** Refuse an element that ran more than once: an edit to one of what it declared would change all of them. */
  once(src: unknown, what: Named, at?: string): void {
    if (isSource(src) && src.evaluations > 1) throw refuse("loop", { what, tag: this.file.label(src.tag), line: src.line, times: src.evaluations }, at);
  }

  /** The element `src` names, checked: where the run saw it, and run once. */
  element(src: unknown, what: Named, at?: string): SourceElement {
    const el = this.place(src, what, at);
    this.once(src, what, at);
    return el;
  }

  /** Whether the element writes attribute `prop` (a literal or not). */
  has(src: unknown, prop: string): boolean {
    const el = isSource(src) ? this.elements[src.element] : undefined;
    return !!el && !!this.file.prop(el, prop);
  }

  /** The literal value of attribute `prop` as written, or undefined. */
  literalOf(src: unknown, prop: string): unknown {
    const el = isSource(src) ? this.elements[src.element] : undefined;
    const p = el ? this.file.prop(el, prop) : undefined;
    return p?.literal ? p.value : undefined;
  }

  private writable(el: SourceElement, what: Named, prop: string, at?: string) {
    const p = this.file.prop(el, prop);
    const name = this.file.propName(prop);
    if (p && !p.literal) throw refuse("computedAttribute", { what, name, expr: String(p.expr), line: p.line }, at);
    if (!p && el.spread) throw refuse("spreadAttribute", { what, name, spread: this.spreadText(el), line: el.spread.line }, at);
    return p;
  }

  private spreadText(el: SourceElement): string {
    return spreadText(this.file, el);
  }

  /**
   * Write `value` in place of the literal at `span` (a number of a helper's call, `./helper-calls.ts`), checked to be
   * there still; one literal is written once in one edit.
   */
  replaceLiteral(span: { start: number; end: number; value: unknown }, what: Named, value: unknown, at?: string): void {
    const was = literal(this.source.slice(span.start, span.end));
    if (!was.ok || canonical(was.value) !== canonical(span.value)) throw refuse("moved", { what }, at);
    if (this.edits.some((x) => x.start < span.end && span.start < x.end)) throw refuse("twoWays", {}, at);
    this.edits.push({ start: span.start, end: span.end, text: literalText(value) });
  }

  /** Write attribute `prop` of the element that declared `what` (`value` undefined removes it). */
  setProp(src: unknown, what: Named, prop: string, value: unknown, at?: string): void {
    this.setAttr(this.element(src, what, at), what, prop, value, at);
  }

  /** Write attribute `prop` of an element already checked (`element`); a literal that says `value` already stays. */
  setAttr(el: SourceElement, what: Named, prop: string, value: unknown, at?: string): void {
    const p = this.file.prop(el, prop);
    if (value === undefined && !p && !el.spread) return;
    this.writable(el, what, prop, at);
    if (value === undefined) {
      const edit = this.file.removeProp(el, prop);
      if (!edit) throw refuse("placeOnly", { what, name: this.file.propName(prop), tag: this.file.label(el.tag), line: el.line }, at);
      if (edit.end > edit.start || edit.text) this.edits.push(edit);
    } else if (!p?.literal || canonical(p.value) !== canonical(value)) this.edits.push(this.file.setProp(el, prop, value));
  }

  /**
   * Write attribute `prop` from `was` (what the run declared) to `value`, the smallest way the file allows: each number
   * of a list and each key of an object that changed, where it is written, so a literal beside a computed one is
   * written and the computed one stays (its name in a refusal is `at[0]`). A literal that does not say `was` did not
   * set the value the run declared (a call given its value by another call): refused.
   */
  setValue(src: unknown, what: Named, prop: string, was: unknown, value: unknown, at?: string): void {
    const el = this.element(src, what, at);
    const p = this.file.prop(el, prop);
    if (!p || value === undefined) return this.setAttr(el, what, prop, value, at);
    this.setLeaf(p, what, this.file.propName(prop), was, value, at);
  }

  private setLeaf(p: SourceAttr, what: Named, name: string, was: unknown, value: unknown, at?: string): void {
    if (sameValue(was, value)) return;
    if (p.items && Array.isArray(was) && Array.isArray(value) && was.length === p.items.length && value.length === p.items.length) {
      p.items.forEach((item, i) => this.setLeaf(item, what, `${name}[${i}]`, was[i], value[i], at));
      return;
    }
    if (p.entries && isObject(was) && isObject(value)) {
      const keys = new Set([...Object.keys(was), ...Object.keys(value)]);
      const held = [...keys].map((k) => [k, p.entries!.find((e) => e.name === k)] as const);
      if (held.every(([k, e]) => e || sameValue(was[k], value[k]))) {
        for (const [k, e] of held) if (e) this.setLeaf(e, what, `${name}.${k}`, was[k], value[k], at);
        return;
      }
    }
    if (!p.literal) throw refuse("computedAttribute", { what, name, expr: String(p.expr), line: p.line }, at);
    if (!sameValue(p.value, was)) throw refuse("moved", { what }, at);
    this.edits.push({ start: p.valueStart ?? p.start, end: p.valueEnd ?? p.end, text: this.file.valueText(value) });
  }

  /** Write attribute `from` as attribute `to` with `value`, in its place (a cell's value becoming a formula). */
  replaceProp(src: unknown, what: Named, from: string, to: string, value: unknown, at?: string): void {
    const el = this.element(src, what, at);
    const p = this.writable(el, what, from, at);
    if (!p) return this.setProp(src, what, to, value, at);
    this.edits.push(this.file.replaceProp(el, from, to, value));
  }

  /** Write a value of an element checked already, written at `p`, from `was` to `value` (a sketch builder's call). */
  setWritten(p: SourceAttr, what: Named, name: string, was: unknown, value: unknown, at?: string): void {
    this.setLeaf(p, what, name, was, value, at);
  }

  /** Make a text edit an adapter worked out itself (`./call-structure.ts`): it is checked with the others in `text()`. */
  write(edit: TextEdit): void {
    this.edits.push(edit);
  }

  /** Write the element that declared `what` with another tag. */
  renameTag(src: unknown, what: Named, tag: string, at?: string): void {
    this.edits.push(...this.file.renameTag(this.element(src, what, at), tag));
  }

  /** Remove the element that declared `what` (once, however many parts it declared). */
  remove(src: unknown, what: Named, at?: string): void {
    this.removeElement(this.element(src, what, at), what, at);
  }

  /** Remove an element already checked (`element`), once. */
  removeElement(el: SourceElement, what: Named, at?: string): void {
    if (this.gone.has(el.index)) return;
    const edit = this.file.helper(el) ? null : this.file.removeElement(el);
    // Python and Rust name the call whose value the code passes on; only JSX has a helper's element to name as outside.
    if (!edit) throw this.helperOutside(el) && this.jsx ? this.outsideParent(el, what, at) : insideExpression(this.file, what, el, "insideRemoving", at);
    this.gone.add(el.index);
    // What was written inside it goes with it (a moved element takes its own edits along: `cut`).
    this.withdrawn.push(...this.edits.filter((e) => inside(e, el)));
    this.edits = this.edits.filter((e) => !inside(e, el));
    for (const [key, x] of this.inserts) if (this.within(x.parent, el)) this.inserts.delete(key);
    for (const [key, x] of this.befores) if (this.within(x.before, el)) this.befores.delete(key);
    this.edits.push(edit);
    this.removals.set(el.index, edit);
  }

  /**
   * The element's text as it is written with the edits and the children written into it so far, to be written
   * elsewhere (a move). A moved element takes its own new children with it too.
   */
  cut(el: SourceElement): MovedText {
    const mine = [...this.edits, ...this.withdrawn].filter((e) => inside(e, el));
    this.edits = this.edits.filter((e) => !inside(e, el));
    this.withdrawn = this.withdrawn.filter((e) => !inside(e, el));
    const made: TextEdit[] = [];
    for (const [key, x] of this.inserts)
      if (this.within(x.parent, el)) {
        made.push(...[this.file.insert(x.parent, x.after, x.items)].flat());
        this.inserts.delete(key);
      }
    for (const [key, x] of this.befores)
      if (this.within(x.before, el)) {
        made.push(...[this.file.insertBefore(x.before, x.items)].flat());
        this.befores.delete(key);
      }
    const text = applyEdits(this.source.slice(el.start, el.end), [...mine, ...made].map((e) => ({ ...e, start: e.start - el.start, end: e.end - el.start })));
    return { text, indent: this.file.indentOf(el) };
  }

  private get jsx(): boolean {
    return this.file.language === "tsx" || this.file.language === "jsx";
  }

  /** Whether the element is a helper's, or stands alone: not inside a `{…}` of an element of this document. */
  private helperOutside(el: SourceElement): boolean {
    return el.parent === null || (this.file.helper(el) && !el.looped);
  }

  /** The refusal of writing beside an element of a helper. */
  private besideHelper(el: SourceElement): CodeRefusal {
    if (this.jsx && this.helperOutside(el)) return refuse("besideOutsideParent", { what: { key: "part", values: { tag: this.file.label(el.tag) } }, tag: this.file.label(el.tag), line: el.line });
    return insideExpression(this.file, { key: "elementInLine", values: { tag: this.file.label(el.tag), line: el.line } }, el, "insideWritingBefore");
  }

  /** The refusal of removing an element that is outside its part's parent. */
  outsideParent(el: SourceElement, what: Named, at?: string): CodeRefusal {
    return refuse("outsideParent", { what, tag: this.file.label(el.tag), line: el.line }, at);
  }

  /** Whether the element is `outer` or written inside it. */
  within(el: SourceElement, outer: SourceElement): boolean {
    for (let e: SourceElement | null = el; e; e = e.parent === null ? null : (this.elements[e.parent] ?? null)) if (e.index === outer.index) return true;
    return false;
  }

  /** Whether the element is removed by this write, or is inside one that is. */
  private removed(el: SourceElement): boolean {
    for (let e: SourceElement | null = el; e; e = e.parent === null ? null : (this.elements[e.parent] ?? null)) if (this.gone.has(e.index)) return true;
    return false;
  }

  /**
   * Replace the content (children: texts and elements) of the element that declared `what`. Refused when the content
   * holds an expression that is not a literal: the file computes it, so what is written over it would replace the
   * computation.
   */
  replaceContent(src: unknown, what: Named, content: readonly (NewElement | string)[], at?: string): void {
    const el = this.element(src, what, at);
    this.literalContent(el, what, at);
    this.edits.push(this.file.setContent(el, content));
  }

  private literalContent(el: SourceElement, what: Named, at?: string): void {
    if (el.spread && this.file.language !== "tsx" && this.file.language !== "jsx") throw refuse("spreadContent", { what, spread: el.spread.expr, line: el.spread.line }, at);
    for (const c of this.file.content(el)) {
      if (c.kind === "expr" && !c.literal) throw refuse("computedContent", { what, expr: String(c.expr), line: c.line }, at);
      if (c.kind === "element") {
        const child = this.elements[c.index]!;
        if (child.spread) throw refuse("spreadContent", { what, spread: this.spreadText(child), line: child.spread.line }, at);
        const computed = [...child.props, ...child.args].find((p) => !p.literal && !("element" in p && p.element !== undefined) && !("list" in p && p.list));
        if (computed) {
          const told = { what, tag: this.file.label(child.tag), expr: String(computed.expr), line: computed.line ?? child.line };
          throw "name" in computed ? refuse("computedChildAttribute", { ...told, name: computed.name }, at) : refuse("computedChild", told, at);
        }
        this.literalContent(child, what, at);
      }
    }
  }

  /**
   * Write `item` into `parent`: after its child `after`, else as its last. Items of one parent after one anchor are
   * written together, on lines of their own where the file writes children so, in the order they were given.
   */
  insert(parent: SourceElement, after: SourceElement | null, item: Written): void {
    // After an element inside an expression (a `.map`), or in another parent (a helper), would be inside that code: the
    // new one goes last instead.
    if (after && (!after.placed || after.parent !== parent.index)) after = null;
    // A child written into an element this write removes would be written into code that is gone; it is not written.
    if (this.removed(parent)) return;
    if (this.file.helper(parent)) throw this.besideHelper(parent);
    const key = `${parent.index}:${after?.index ?? "end"}`;
    const at = this.inserts.get(key);
    if (at) at.items.push(item);
    else this.inserts.set(key, { parent, after, items: [item] });
  }

  /** Write `item` just before the element `before`. */
  insertBefore(before: SourceElement, item: Written): void {
    if (!before.placed && before.parent === null) throw refuse("besideOutsideParent", { what: { key: "part", values: { tag: this.file.label(before.tag) } }, tag: this.file.label(before.tag), line: before.line });
    if (!before.placed || this.file.helper(before)) throw this.besideHelper(before);
    if (this.removed(before)) return;
    const at = this.befores.get(before.index);
    if (at) at.items.push(item);
    else this.befores.set(before.index, { before, items: [item] });
  }

  /** The children of `parent` still in the file, a new one may be written beside. */
  childrenOf(parent: SourceElement): SourceElement[] {
    return this.file.children(parent).filter((el) => !this.gone.has(el.index));
  }

  /** Whether the element is removed by this write. */
  isRemoved(el: SourceElement): boolean {
    return this.gone.has(el.index);
  }

  /**
   * The edits made, with an element that loses every child (and gets none) closed on one line where the file's
   * language writes it so (`CodeSource.collapse`): the children's removals give way to that one. Not where another
   * edit of this write is inside the element: then each child is removed alone.
   */
  private closed(): TextEdit[] {
    if (!this.file.collapse) return [...this.edits];
    const written = new Set<number>([...this.inserts.values()].map((x) => x.parent.index));
    for (const { before } of this.befores.values()) if (before.parent !== null) written.add(before.parent);
    const parents = new Set<number>();
    for (const i of this.gone) {
      const p = this.elements[i]!.parent;
      if (p !== null && !this.gone.has(p) && !written.has(p)) parents.add(p);
    }
    let all = [...this.edits];
    for (const p of parents) {
      const parent = this.elements[p]!;
      const edits = this.file.collapse(parent, (el) => this.gone.has(el.index));
      if (!edits) continue;
      const own = new Set([...this.removals].filter(([i]) => this.elements[i]!.parent === p).map(([, e]) => e));
      if (all.some((e) => !own.has(e) && inside(e, parent))) continue;
      all = [...all.filter((e) => !own.has(e)), ...edits];
    }
    return all;
  }

  /** The file's text with every edit made. */
  text(): string {
    const all = this.closed();
    for (const { parent, after, items } of this.inserts.values()) all.push(...[this.file.insert(parent, after, items)].flat());
    for (const { before, items } of this.befores.values()) all.push(...[this.file.insertBefore(before, items)].flat());
    all.push(...this.file.finish());
    try {
      return applyEdits(this.source, all);
    } catch {
      throw refuse("twoWays");
    }
  }
}

/** A spread as its file writes it. */
function spreadText(file: CodeSource, el: SourceElement): string {
  return file.language === "tsx" || file.language === "jsx" ? `{...${el.spread!.expr}}` : el.spread!.expr;
}

function insideExpression(file: CodeSource, what: Named, el: SourceElement, doing: "insideRemoving" | "insideWritingBefore", at?: string): CodeRefusal {
  const where: Named = file.language === "tsx" || file.language === "jsx" ? `\`{… <${el.tag} …>}\`` : { key: "passedOn", values: { tag: file.label(el.tag) } };
  return refuse(doing, { what, line: el.line, where }, at);
}

// ── Trees ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** One element of a document written as a tree of elements: the part it declares, as the code writes it. */
export interface CodeTree {
  /** The part's id: the identity an edit keeps. Without one, parts are matched by meaning among their siblings. */
  id?: string;
  tag: string;
  /** Each attribute as the code writes it (undefined: absent; an adapter leaves a field at its blank out). */
  attrs: Record<string, unknown>;
  /** Its children in the order the code writes them. */
  children: CodeTree[];
  /** Where the element is (`meta.source`, or a `sources` entry, of the part the file's run declared). */
  source?: ElementSource;
  /** What the part holds that the vocabulary has no attribute for, as one comparable text: a change is refused. */
  rest?: string;
  /** Why the vocabulary cannot write this part at all (a node type it has no tag for). */
  unwritable?: string;
  /** What a refusal calls it ("the entity", "registration 2"); `the <tag>` when absent. */
  label?: string;
}

/** A tag of a vocabulary: its attributes in the order they are written, their blanks, and those always written. */
export interface TagSpec {
  props: readonly string[];
  /** A field's value when its attribute is absent (absent: nothing). */
  blank?: Readonly<Record<string, unknown>>;
  /** Attributes written even at their blank (what names the element: a registration's kind). */
  always?: readonly string[];
}

/** A field's value with "nothing" made one value: absent, null, "", [] and {} all say nothing. */
const nothing = (v: unknown): unknown =>
  v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length) || (v && typeof v === "object" && !Array.isArray(v) && !Object.keys(v).length) ? null : v;

/** `o`'s fields as a tag's attributes: a field at its blank is left out (undefined), unless the tag always writes it. */
export function attrsOf(spec: TagSpec, o: Readonly<Record<string, unknown>> | null | undefined): Record<string, unknown> {
  return Object.fromEntries(
    spec.props.map((k) => {
      const blank = spec.blank?.[k];
      const v = o?.[k] ?? blank;
      if (spec.always?.includes(k)) return [k, v];
      return [k, canonical(nothing(v)) === canonical(nothing(blank)) ? undefined : v];
    }),
  );
}

/** The fields of `o` outside `known`, as one comparable text ("" when none): a tree part's `rest`. */
export function restOf(o: Readonly<Record<string, unknown>> | null | undefined, known: readonly string[]): string {
  const r = Object.fromEntries(Object.entries(o ?? {}).filter(([k, v]) => !known.includes(k) && v !== undefined));
  return Object.keys(r).length ? canonical(r) : "";
}

/** A value without its undefined members, so a key left out and a key that is undefined compare equal. */
function defined(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(defined);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, defined(x)]));
  return v;
}
/** Two values are the same when a literal writes them as the same text: numbers are compared exactly. */
export const sameValue = (a: unknown, b: unknown) => canonical(defined(a ?? null)) === canonical(defined(b ?? null));
/** The attribute that says a part's id in both trees (an adapter's id may hold it: `unit#lamp`), when the id changed. */
function idAttribute(b: CodeTree, a: CodeTree): string | undefined {
  const says = (t: CodeTree, k: string) => typeof t.attrs[k] === "string" && t.attrs[k] !== "" && !!t.id?.includes(t.attrs[k] as string);
  return b.id === a.id ? undefined : Object.keys(b.attrs).find((k) => b.attrs[k] !== a.attrs[k] && says(b, k) && says(a, k));
}

/**
 * Whether `a` is `b` said again: the attributes that say the same are at least as many as those that differ. The id's
 * own attribute does not count. So a part with a new id and its other attributes is that part, and another part put in
 * its place is another part.
 */
function alike(b: CodeTree, a: CodeTree): boolean {
  const id = idAttribute(b, a);
  let same = 0, other = 0;
  for (const k of new Set([...Object.keys(b.attrs), ...Object.keys(a.attrs)])) {
    if (k === id || (b.attrs[k] === undefined && a.attrs[k] === undefined)) continue;
    if (sameValue(b.attrs[k], a.attrs[k])) same++;
    else other++;
  }
  return same >= other;
}

const meaningOf = (t: CodeTree): unknown => [t.tag, defined(Object.fromEntries(Object.entries(t.attrs).filter(([, v]) => v !== undefined))), t.rest ?? "", t.children.map(meaningOf)];

/**
 * The same, except that two numbers within `tolerance` (relative to the larger of 1 and their size) are one. For a value
 * a solver computes (a sketch's solved points), whose last digits are noise: an untouched save writes nothing.
 */
export function sameValueNear(a: unknown, b: unknown, tolerance = 1e-9): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b || Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => sameValueNear(x, b[i], tolerance));
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const x = defined(a) as Record<string, unknown>, y = defined(b) as Record<string, unknown>;
    return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => sameValueNear(x[k], y[k], tolerance));
  }
  return sameValue(a, b);
}

/** What a tree means, as one comparable text (ids and sources left out). The round trip's invariant: the written file declares the edit. */
export function treeMeaning(tree: CodeTree | null): string {
  return canonical(tree ? meaningOf(tree) : null);
}

/** The ids of `evaluated` that name the node of `edited` in the same place (same tag, same position). */
export function treeIdMap(evaluated: CodeTree, edited: CodeTree): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (a: CodeTree, b: CodeTree) => {
    if (a.tag !== b.tag) return;
    if (a.id !== undefined && b.id !== undefined && a.id !== b.id) out.set(a.id, b.id);
    for (let i = 0; i < Math.min(a.children.length, b.children.length); i++) walk(a.children[i]!, b.children[i]!);
  };
  walk(evaluated, edited);
  return out;
}

/** `graph` with node ids renamed by `map` (wires and outputs follow); a rename onto an id still in use is skipped. */
export function renameNodes(graph: OpGraph, map: ReadonlyMap<string, string>): OpGraph {
  if (!map.size) return graph;
  const rename = new Map(map);
  const kept = new Set(Object.keys(graph.nodes).filter((id) => !rename.has(id)));
  for (const [from, to] of [...rename]) if (kept.has(to)) rename.delete(from);
  const id = (x: string) => rename.get(x) ?? x;
  const remap = (v: unknown): unknown => {
    const w = v as { wire?: { node?: unknown } };
    if (w && typeof w === "object" && !Array.isArray(w) && w.wire && typeof w.wire.node === "string") return { ...w, wire: { ...w.wire, node: id(w.wire.node) } };
    if (Array.isArray(v) && v.every((b) => b && typeof b === "object" && typeof (b as { node?: unknown }).node === "string" && typeof (b as { port?: unknown }).port === "string"))
      return v.map((b) => ({ ...(b as object), node: id((b as { node: string }).node) }));
    return v;
  };
  const nodes: Record<string, GraphNode> = {};
  for (const node of Object.values(graph.nodes)) {
    const inputs: Record<string, unknown> = {};
    for (const [port, v] of Object.entries(node.inputs)) inputs[port] = remap(v);
    nodes[id(node.id)] = { ...node, id: id(node.id), inputs };
  }
  return { ...graph, nodes, ...(graph.outputs ? { outputs: graph.outputs.map(id) } : {}) };
}

// ── Matching ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The longest common subsequence of two key lists, as index pairs (the items kept in order). */
export function lcsPairs(a: readonly string[], b: readonly string[]): [number, number][] {
  const n = a.length, m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: [number, number][] = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] === b[j]) (out.push([i, j]), i++, j++);
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/**
 * The parts of `a` that keep their order in `b`: what an adapter edits in place. A part left out of it moved, and the
 * adapter cuts it and writes it where it now is. A part in one list only is new or gone, and no adapter asks.
 */
export function keptInOrder(a: readonly string[], b: readonly string[]): Set<string> {
  return new Set(lcsPairs(a, b).map(([i]) => a[i]!));
}

/**
 * The two trees with an id on every part. A part with an id keeps it. Siblings without ids are matched by meaning
 * (a kept item), then, between two kept items, in order (an item changed in place, when its tag is the same). Of the
 * rest, a sibling with the same tag that says the same (`alike`) is that part: moved, or with a changed id, which is an
 * attribute rewritten in place, so what its element computes stays. The others are new or removed. So removing the
 * second of three registrations removes that element and nothing else.
 */
function identify(before: CodeTree, after: CodeTree): [CodeTree, CodeTree] {
  let made = 0;
  const name = (path: string) => `\u0001${path}`;
  const b = (t: CodeTree, path: string): CodeTree => ({ ...t, id: t.id ?? name(path), children: t.children.map((c, i) => b(c, `${path}/${i}`)) });
  const before2 = b(before, "");
  const idsOf = (t: CodeTree, into = new Set<string>()): Set<string> => {
    if (t.id !== undefined) into.add(t.id);
    for (const c of t.children) idsOf(c, into);
    return into;
  };
  const wasIds = idsOf(before2), nowIds = idsOf(after);
  const a = (t: CodeTree, twin: CodeTree | null): CodeTree => {
    const kids = t.children;
    const ids: (string | undefined)[] = kids.map((k) => k.id);
    const twins: (CodeTree | null)[] = kids.map((k) => (k.id !== undefined && twin ? (twin.children.find((c) => c.id === k.id) ?? null) : null));
    if (twin) {
      // Siblings without ids, matched by meaning, then in order between the kept ones.
      const bi = twin.children.map((c, i) => [c, i] as const).filter(([c]) => !kids.some((k) => k.id === c.id) && c.id!.startsWith("\u0001"));
      const ai = kids.map((k, i) => [k, i] as const).filter(([k]) => k.id === undefined);
      const kept = lcsPairs(bi.map(([c]) => treeMeaning(c)), ai.map(([k]) => treeMeaning(k)));
      let pi = 0, pj = 0;
      const pair = (x: number, y: number) => {
        ids[ai[y]![1]] = bi[x]![0].id;
        twins[ai[y]![1]] = bi[x]![0];
      };
      for (const [x, y] of [...kept, [bi.length, ai.length] as [number, number]]) {
        for (let k = 0; pi + k < x && pj + k < y; k++) if (bi[pi + k]![0].tag === ai[pj + k]![0].tag) pair(pi + k, pj + k);
        if (x < bi.length && y < ai.length) pair(x, y);
        pi = x + 1;
        pj = y + 1;
      }
      const taken = new Set(twins.map((x) => x?.id));
      const free = (k: CodeTree, c: CodeTree) => {
        if (taken.has(c.id) || nowIds.has(c.id!) || c.tag !== k.tag) return false;
        if (k.id === undefined) return c.id!.startsWith("\u0001");
        return !wasIds.has(k.id) && !c.id!.startsWith("\u0001") && idAttribute(c, k) !== undefined;
      };
      for (const same of [(c: CodeTree, k: CodeTree) => treeMeaning(c) === treeMeaning(k), alike])
        kids.forEach((k, i) => {
          if (twins[i]) return;
          const c = twin.children.find((x) => free(k, x) && same(x, k));
          if (!c) return;
          ids[i] = c.id;
          twins[i] = c;
          taken.add(c.id);
        });
    }
    return {
      ...t,
      id: twin ? twin.id : (t.id ?? `\u0002${made++}`),
      children: kids.map((k, i) => a({ ...k, id: ids[i] ?? `\u0002${made++}` }, twins[i] ?? null)),
    };
  };
  const after2 = a(after, before2);
  return [before2, after2];
}

// ── The tree write-back ───────────────────────────────────────────────────────────────────────────────────────

export interface TreeWriteOptions extends SourceOptions {
  /** The lines of the comment over a file an empty one becomes (its first edit). */
  comment?: readonly string[];
}

/** A tree's part as an element to write. */
export function newElementOf(tree: CodeTree): NewElement {
  return { tag: tree.tag, props: Object.entries(tree.attrs).filter(([, v]) => v !== undefined), children: tree.children.map(newElementOf) };
}

/**
 * The file's text with the edit `before` → `after` written into it, or why it cannot be. `before` is the tree the
 * text declared (each part's `source` an element of the file; null when the text declares nothing this format reads).
 *
 *   - a changed attribute rewrites that attribute's literal (or adds it, or removes it);
 *   - a new part is a new element after its previous sibling (before its next one, or as its parent's last child);
 *   - a removed part loses its element (its whole lines when it is alone on them);
 *   - a moved part (another parent, another place among its siblings) is cut and written at its new place: as it was
 *     written (with its edits) when nothing inside it changed shape, else written again from the edited tree.
 */
export function writeBackTree(text: string, before: CodeTree | null, after: CodeTree, opts: TreeWriteOptions = {}): WriteBack {
  return writeBack(() => {
    if (!text.trim()) {
      // An empty file is written whole even by an untouched save: it declares only the empty document.
      // The whole file is written from `after`: a part it cannot say is refused as an edit of it would be.
      refuseUnsayable(after);
      const file = codeSource(opts.language ?? "tsx", "", opts);
      if ("error" in file) throw new CodeRefusal(file.error, undefined, file.said);
      return file.file(newElementOf(after), opts.comment ?? []);
    }
    if (!before) throw refuse("nothingRead");
    const [b, a] = identify(before, after);
    return writeTree(text, b, a, opts);
  });
}

/** An attribute its file computes: the expression (or the spread it may come from) and its line. */
export interface ComputedAttribute {
  expr: string;
  line: number;
}

/**
 * The attributes of each part of `tree` that `text` computes (an expression, or a spread that may set it), by part:
 * what an editor shows read-only, naming the code, since an edit of one is refused. A part that is not where the run
 * saw it has none here; its edit is refused when it is made.
 */
export function computedAttributes(text: string, tree: CodeTree, opts: SourceOptions = {}): Map<CodeTree, Map<string, ComputedAttribute>> {
  const out = new Map<CodeTree, Map<string, ComputedAttribute>>();
  if (!text.trim()) return out;
  const file = codeSource(opts.language ?? "tsx", text, opts);
  if ("error" in file) return out;
  const walk = (t: CodeTree) => {
    const el = isSource(t.source) ? file.elements[t.source.element] : undefined;
    if (el && el.tag === t.source!.tag && el.start === t.source!.start) {
      const own = new Map<string, ComputedAttribute>();
      for (const prop of Object.keys(t.attrs)) {
        const p = file.prop(el, prop);
        if (p && !p.literal) own.set(prop, { expr: String(p.expr), line: p.line });
        else if (!p && el.spread) own.set(prop, { expr: spreadText(file, el), line: el.spread.line });
      }
      if (own.size) out.set(t, own);
    }
    for (const c of t.children) walk(c);
  };
  walk(tree);
  return out;
}

/** Refuse the first part of `tree` that the vocabulary cannot write, or that holds fields with no attribute. */
function refuseUnsayable(tree: CodeTree): void {
  if (tree.unwritable) throw new CodeRefusal(tree.unwritable, atOf(tree));
  if (tree.rest) {
    let fields: string[] = [];
    try {
      fields = Object.keys(JSON.parse(tree.rest) as object);
    } catch {
      // A rest of several parts (an adapter's own join) has no names to give.
    }
    throw fields.length ? refuse("noAttributes", { what: describe(tree), fields: fields.join(", ") }, atOf(tree)) : refuse("noAttributesNamed", { what: describe(tree) }, atOf(tree));
  }
  for (const c of tree.children) refuseUnsayable(c);
}

interface Placed {
  tree: CodeTree;
  parent: string | null;
}

function index(tree: CodeTree): Map<string, Placed> {
  const out = new Map<string, Placed>();
  const walk = (t: CodeTree, parent: string | null) => {
    out.set(t.id!, { tree: t, parent });
    for (const c of t.children) walk(c, t.id!);
  };
  walk(tree, null);
  return out;
}

const describe = (t: CodeTree): Named => t.label ?? { key: "part", values: { tag: `<${t.tag}>` } };
const atOf = (t: CodeTree) => (t.id && !/^[\u0001\u0002]/.test(t.id) ? t.id : undefined);

function writeTree(text: string, before: CodeTree, after: CodeTree, opts: TreeWriteOptions): string {
  const was = index(before);
  const now = index(after);
  const language = opts.language ?? "tsx";
  // The root is the root whatever its id; every other part is itself by id, and by tag.
  const twin = (a: CodeTree): CodeTree | null => {
    if (a === after) return before;
    const b = was.get(a.id!)?.tree;
    return b && b !== before && b.tag === a.tag ? b : null;
  };
  const e = new SourceEdits(text, opts);
  /** The source of the root: the run's, else the top-level element of its tag. */
  if (!before.source || e.file.vocab(e.elements[before.source.element]?.tag ?? "") !== before.tag) {
    const top = e.elements.find((x) => x.parent === null && e.file.vocab(x.tag) === before.tag);
    if (!top) throw refuse("noRoot", { tag: e.file.label(before.tag) });
    before.source = { element: top.index, tag: top.tag, line: top.line, column: top.column, start: top.start, end: top.end, evaluations: 1, props: {} };
  }

  // ── 1. Attributes: each changed one rewritten in place. ──
  for (const [, { tree: a }] of now) {
    const b = twin(a);
    if (!b) continue;
    // The edit made the part one the vocabulary cannot say (a mask, a wire): refused even when no attribute shows it.
    if (a.unwritable && a.unwritable !== b.unwritable) throw new CodeRefusal(a.unwritable, atOf(a));
    if ((a.rest ?? "") !== (b.rest ?? "")) throw refuse("restChanged", { what: describe(a) }, atOf(a));
    const keys = new Set([...Object.keys(b.attrs), ...Object.keys(a.attrs)]);
    const changed = [...keys].filter((k) => !sameValue(b.attrs[k], a.attrs[k]));
    if (!changed.length) continue;
    if (b.unwritable) throw new CodeRefusal(b.unwritable, atOf(b));
    for (const k of changed) e.setProp(b.source, describe(b), k, a.attrs[k], atOf(b));
  }

  /** The element a part was written as. */
  const elementOf = (b: CodeTree): SourceElement => {
    if (!b.source || typeof b.source.element !== "number")
      throw b.unwritable ? new CodeRefusal(b.unwritable, atOf(b)) : refuse("notAnElement", { what: describe(b) }, atOf(b));
    return e.place(b.source, describe(b), atOf(b));
  };
  const once = (b: CodeTree) => e.once(b.source, describe(b), atOf(b));

  // ── 2. Structure. A part is NEW (no twin), MOVED (another parent, or out of order among its siblings) or KEPT. ──
  const stable = new Set<string>();
  const sameParent = (a: CodeTree) => {
    const b = twin(a);
    return !!b && b !== before && was.get(b.id!)?.parent === now.get(a.id!)?.parent;
  };
  for (const [, { tree: a }] of now) {
    const b = twin(a);
    if (!b) continue;
    const bs = b.children.filter((c) => now.get(c.id!)?.parent === a.id && twin(now.get(c.id!)!.tree) === c).map((c) => c.id!);
    const as = a.children.filter(sameParent).map((c) => c.id!);
    for (const [i] of lcsPairs(bs, as)) stable.add(bs[i]!);
  }
  /** Whether nothing inside `a` changed shape: its element can be moved as it is written. */
  const clean = (a: CodeTree): boolean => {
    const b = twin(a);
    if (!b || b.children.length !== a.children.length) return false;
    return a.children.every((c, i) => b.children[i]!.id === c.id && stable.has(c.id!) && clean(c));
  };
  const literalOnly = (b: CodeTree) => {
    once(b);
    const el = elementOf(b);
    const computed = [...el.props, ...el.args].find((p) => !p.literal && !("element" in p && p.element !== undefined) && !("list" in p && p.list));
    if (computed) {
      const told = { what: describe(b), expr: String(computed.expr), line: computed.line ?? el.line };
      throw "name" in computed ? refuse("moveComputedAttribute", { ...told, name: computed.name }, atOf(b)) : refuse("moveComputed", told, atOf(b));
    }
    if (el.spread) throw refuse("moveSpread", { what: describe(b), spread: el.spread.expr, line: el.spread.line }, atOf(b));
    // An attribute the tree does not hold (`key="q"`): the part's new text would not say it.
    const said = new Set(Object.keys(b.attrs).map((k) => e.file.prop(el, k)));
    const unsaid = el.props.find((p) => !said.has(p) && p.value !== b.id);
    if (unsaid) throw refuse("moveUnsaid", { what: describe(b), name: unsaid.name, line: unsaid.line }, atOf(b));
  };
  /** The new parts with no twin, by tag: a part that is gone may have been written as one of them. */
  const arrived = new Map<string, CodeTree[]>();
  for (const [, { tree: a }] of now) if (a !== after && !twin(a)) arrived.set(a.tag, [...(arrived.get(a.tag) ?? []), a]);
  /**
   * Refuse a removed part written again as a new one (the edit gave it a new id and took it elsewhere, so nothing marks
   * it): a new part that says what the element computes, as literals, would replace the code.
   */
  const notRewritten = (b: CodeTree) => {
    if (now.has(b.id!) || !isSource(b.source)) return;
    const el = elementOf(b);
    const coded = Object.keys(b.attrs).filter((k) => {
      const p = e.file.prop(el, k);
      return p ? !p.literal : !!el.spread;
    });
    if (arrived.get(b.tag)?.some((a) => alike(b, a) && coded.every((k) => sameValue(a.attrs[k], b.attrs[k])))) literalOnly(b);
  };
  /** `a` at its new place: its element as written (with its edits) when clean, else written again. */
  const written = (a: CodeTree): Written => {
    const b = twin(a);
    if (b && clean(a)) {
      once(b);
      return e.cut(elementOf(b));
    }
    if (a.unwritable) throw new CodeRefusal(a.unwritable, atOf(a));
    if (b) literalOnly(b);
    return { tag: a.tag, props: Object.entries(a.attrs).filter(([, v]) => v !== undefined), children: a.children.map(written) };
  };

  /** Each kept parent's children: what left is removed, what arrived (or moved) is written beside what stayed. */
  const place = (a: CodeTree) => {
    const b = twin(a)!;
    // A part another file writes (an import) has no element here. Unchanged, it needs none; a change of it is refused
    // where the change is made. A part that has an element is checked to be where the run saw it.
    if (b.source) elementOf(b);
    const stayed = (id: string) => stable.has(id) && now.get(id)?.parent === a.id;
    /** Whether an element is outside the part's own element (a helper returns it): it is not this parent's to edit. */
    const outside = (el: SourceElement) => !!b.source && !e.within(el, elementOf(b));
    for (const c of b.children) {
      if (stayed(c.id!)) continue;
      once(c);
      notRewritten(c);
      if (outside(elementOf(c))) throw e.outsideParent(elementOf(c), describe(c), atOf(c));
      e.removeElement(elementOf(c), describe(c), atOf(c));
    }
    const kids = a.children;
    for (let i = 0; i < kids.length; ) {
      if (stayed(kids[i]!.id!)) {
        place(kids[i]!);
        i++;
        continue;
      }
      let j = i;
      while (j < kids.length && !stayed(kids[j]!.id!)) j++;
      once(b);
      const behind = i > 0 ? twin(kids[i - 1]!)! : null;
      const imported = !!behind && !behind.source && !behind.unwritable;
      const anchor = behind && !imported ? elementOf(behind) : null;
      const away = !!anchor && outside(anchor);
      const prev = away ? null : anchor;
      const next = j < kids.length ? elementOf(twin(kids[j]!)!) : null;
      if (next && !prev && outside(next)) throw refuse("besideOutsideParent", { what: describe(kids[i]!), tag: e.file.label(next.tag), line: next.line }, atOf(kids[i]!));
      const items = kids.slice(i, j).map(written);
      // After the last part an expression or a helper writes, with nothing kept after it: the new parts are the parent's
      // last children, after that code, so they come where the edit put them.
      if (!next && (imported || away || (prev && !prev.placed))) for (const w of items) e.insert(elementOf(b), null, w);
      else if (next && !prev) for (const w of items) e.insertBefore(next, w);
      else {
        if (prev && !prev.placed) throw refuse("besideExpression", { what: describe(kids[i]!), tag: e.file.label(prev.tag), line: prev.line }, atOf(kids[i]!));
        for (const w of items) e.insert(elementOf(b), prev, w);
      }
      i = j;
    }
  };
  place(after);
  return e.text();
}
