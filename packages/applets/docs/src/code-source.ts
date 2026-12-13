/**
 * A PAGE WHOSE SOURCE OF TRUTH IS CODE — the docs editor's edits, written back into the `.page.tsx`, `.page.py` or
 * `.page.rs` that declares the page (docs/formats.md § code as the source of truth: the general engine).
 *
 * The file runs in the sandbox and declares the page the editor edits (the SDK's `office`), with where each block was
 * written. `writeBackPage` compares the blocks as the file declared them with the edited ones, by id, and says each
 * difference to the general write-back, which writes it in the file's language: typing in a paragraph replaces that
 * paragraph's content (texts and marks), a new block is a new element after the block before it, a deleted block loses
 * its lines, a heading made a paragraph changes its tag. Nothing else in the file changes.
 *
 * THE TEXT OF A BLOCK IS ITS CONTENT: texts and mark elements (`b`, `i`, `u`, `s`, `code`, `a`, `br`), never an
 * attribute. The engine writes it so a diff stays small: in JSX, one sentence per line when it does not fit on one; in
 * Python and Rust, one string per sentence.
 *
 * Refused, by name: a block whose text the code computes (`<p>{intro}</p>`, a block made in a loop), an image held in
 * the page itself (a data URL: put the image file beside the page and name it). A code block of several lines is a
 * string literal in JSX (`{"…"}`), since JSX text joins lines.
 *
 * PURE: text and documents in, text or a refusal out.
 */

import { codeSource, refuse, sourceLanguage, type ElementSource, type SourceLanguage } from "@commandagi/document/code/source";
import { CodeRefusal, SourceEdits, lcsPairs, writeBack, type CodeFile, type NewElement, type WriteBack, type Written } from "@commandagi/document/code/write-back";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import type { CodeRunOutput } from "@commandagi/document/code";
import { ALIGNED_TYPES, type DocBlock, type DocBlockType, type DocDocument } from "./types";

/** A page as a code file declared it: the document, and where each block was written (keys as the SDK's). */
export interface DeclaredPage {
  doc: DocDocument;
  sources: Record<string, unknown>;
  /** Python, Rust: the run's map of where each element is (the graph's `meta.sourceMap`). */
  map?: unknown;
}

/**
 * The page an empty file declares: one empty paragraph (its first edit writes the file). It has no title: a page in
 * code is titled only when its code says so, as an imported page may have none.
 */
export function emptyPage(_name: string): DeclaredPage {
  return { doc: { format: "page", version: 1, blocks: [{ id: "block-1", type: "p", html: "" }] }, sources: {} };
}

/** The tag each block type is written as. */
const TAGS: Record<DocBlockType, string> = { p: "p", h1: "h1", h2: "h2", h3: "h3", ul: "bullet", ol: "numbered", todo: "todo", quote: "quote", code: "pre", divider: "divider", image: "image" };
const TEXT_TYPES = new Set<DocBlockType>(["p", "h1", "h2", "h3", "ul", "ol", "todo", "quote"]);

// ── What a block means ─────────────────────────────────────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? m),
  );
const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const MARK: Record<string, string> = { b: "b", strong: "b", i: "i", em: "i", u: "u", s: "s", strike: "s", del: "s", code: "code", a: "a", br: "br" };

/** A block's inline HTML as tokens: text (decoded) and the marks the docs editor keeps. */
type Token = { text: string } | { open: string; href?: string } | { close: string } | { br: true };
function tokens(html: string): Token[] {
  const out: Token[] = [];
  const re = /<\/?([a-z]+)\b([^>]*)>/gi;
  let at = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(html)); ) {
    if (m.index > at) out.push({ text: decode(html.slice(at, m.index)) });
    at = re.lastIndex;
    const tag = MARK[m[1]!.toLowerCase()];
    if (!tag) continue;
    if (tag === "br") out.push({ br: true });
    else if (m[0][1] === "/") out.push({ close: tag });
    else {
      const href = tag === "a" ? /href\s*=\s*"([^"]*)"/i.exec(m[2]!)?.[1] : undefined;
      out.push(href !== undefined ? { open: tag, href: decode(href) } : { open: tag });
    }
  }
  if (at < html.length) out.push({ text: decode(html.slice(at)) });
  // Adjacent texts are one text.
  const merged: Token[] = [];
  for (const t of out) {
    const prev = merged.at(-1);
    if ("text" in t && prev && "text" in prev) prev.text += t.text;
    else merged.push({ ...t });
  }
  return merged.filter((t) => !("text" in t) || t.text !== "");
}

/** A block's inline HTML in one spelling: what two HTMLs that read the same share. */
export function canonicalHtml(html: string): string {
  return tokens(html)
    .map((t) => ("text" in t ? escapeText(t.text.replace(/\n/g, " ")) : "br" in t ? "<br>" : "open" in t ? (t.open === "a" ? `<a href="${escapeText(t.href ?? "")}">` : `<${t.open}>`) : `</${t.close}>`))
    .join("");
}

/** A block's alignment as the code says it: absent for left, the default. */
const alignOf = (b: DocBlock) => (ALIGNED_TYPES.includes(b.type) && b.align && b.align !== "left" ? b.align : undefined);

function blockMeaning(b: DocBlock): unknown {
  return {
    type: b.type,
    ...(alignOf(b) ? { align: alignOf(b) } : {}),
    html: b.type === "code" ? escapeText(decode(b.html ?? "")) : TEXT_TYPES.has(b.type) ? canonicalHtml(b.html ?? "") : "",
    ...(b.type === "todo" ? { checked: !!b.checked } : {}),
    ...(b.type === "code" && b.lang ? { lang: b.lang } : {}),
    ...(b.type === "image" ? { src: b.src ?? "", alt: b.alt ?? "" } : {}),
  };
}
const canonical = (v: unknown) => JSON.stringify(v);

/** What a page means, as one comparable value (the round trip's invariant: a written file declares the edited page). */
export function pageMeaning(doc: DocDocument): string {
  // An empty paragraph is where the caret waits (Enter makes one before the text is typed): the code holds none.
  const blocks = doc.blocks.map(blockMeaning).filter((m) => canonical(m) !== canonical({ type: "p", html: "" }));
  return canonical({ title: doc.meta?.title ?? null, paper: doc.page?.paper ?? null, font: doc.page?.font ?? null, blocks });
}

/** The evaluated page with the block ids of the edited one, matched in order where they mean the same. */
export function adoptBlockIds(evaluated: DeclaredPage, edited: DocDocument): DeclaredPage {
  const a = evaluated.doc.blocks, b = edited.blocks;
  const rename = new Map<string, string>();
  // The longest common run of equal blocks keeps its ids; with as many blocks on each side, the rest match by place.
  const pairs = lcsPairs(a.map((x) => canonical(blockMeaning(x))), b.map((x) => canonical(blockMeaning(x))));
  for (const [i, j] of pairs) rename.set(a[i]!.id, b[j]!.id);
  if (a.length === b.length) a.forEach((x, i) => rename.has(x.id) || rename.set(x.id, b[i]!.id));
  const taken = new Set<string>();
  for (const [from, to] of [...rename]) (taken.has(to) ? rename.delete(from) : taken.add(to));
  const sources: Record<string, unknown> = {};
  for (const [key, src] of Object.entries(evaluated.sources)) {
    const m = /^block:(.+)$/.exec(key);
    sources[m ? `block:${rename.get(m[1]!) ?? m[1]}` : key] = src;
  }
  return { ...evaluated, doc: { ...evaluated.doc, blocks: a.map((x) => ({ ...x, id: rename.get(x.id) ?? x.id })) }, sources };
}

/** A page in code: a `.page.tsx`, `.page.jsx`, `.page.py` or `.page.rs`. */
export const CODE_PAGE = /\.page\.(tsx|jsx|py|rs)$/i;

/** What the docs editor gives `useCodeSession` for the page in code `fileName`; `name` titles an empty file. */
export function pageCode(name: string, fileName = `${name}.page.tsx`) {
  const language: SourceLanguage = sourceLanguage(fileName) ?? "tsx";
  return {
    /** What a run declared (null: the file is empty). */
    declared(run: CodeRunOutput | null): DeclaredPage {
      if (!run) return emptyPage(name);
      if (run.document?.format !== "page") throw new Error("the file declares no page");
      return { doc: run.document.document as unknown as DocDocument, sources: run.document.sources, map: run.graph.meta?.sourceMap };
    },
    view: (x: DeclaredPage) => x.doc,
    writeBack: (text: string, before: DeclaredPage, after: DocDocument) => writeBackPage(text, before, after, name, { language }),
    same: (a: DocDocument, b: DocDocument) => pageMeaning(a) === pageMeaning(b),
    adopt: adoptBlockIds,
  };
}

// ── A block as an element ──────────────────────────────────────────────────────────────────────────────────────

/** A block's inline HTML as content: texts and mark elements, nested as the HTML nests them. */
function contentOf(html: string): (NewElement | string)[] {
  const top: (NewElement | string)[] = [];
  const open: NewElement[] = [];
  const into = () => (open.length ? open.at(-1)!.children! : top);
  for (const t of tokens(html)) {
    if ("text" in t) into().push(t.text);
    else if ("br" in t) into().push({ tag: "br", props: [] });
    else if ("open" in t) {
      const mark: NewElement = { tag: t.open, props: t.open === "a" ? [["href", t.href ?? ""]] : [], children: [] };
      into().push(mark);
      open.push(mark);
    } else {
      // A close closes the mark it names and the marks opened inside it; one with nothing open is dropped.
      const at = open.map((m) => m.tag).lastIndexOf(t.close);
      if (at >= 0) open.length = at;
    }
  }
  return top;
}

/** A code block's text as its content. */
function codeContent(b: DocBlock): string[] {
  const raw = decode(b.html ?? "");
  return raw ? [raw] : [];
}

/** A block as an element. */
function blockElement(b: DocBlock, language: SourceLanguage): NewElement {
  const tag = TAGS[b.type];
  switch (b.type) {
    case "divider":
      return { tag, props: [] };
    case "image":
      if (/^data:/i.test(b.src ?? "")) throw refuse("docsImageInline", {}, b.id);
      return { tag, props: [["src", b.src ?? ""], ["alt", b.alt || undefined]] };
    case "code":
      return { tag, props: [["lang", b.lang || undefined]], children: codeContent(b) };
    default:
      return { tag, props: b.type === "todo" && b.checked ? [["checked", true]] : [["align", alignOf(b)]], children: contentOf(b.html ?? "") };
  }
}

const VOCABULARY = { signatures: SIGNATURES.office, module: "office" } as const;

/** A file that was empty, as the page it now declares, in `language`. */
export function pageFile(doc: DocDocument, name: string, language: SourceLanguage = "tsx"): string {
  const file = codeSource(language, "", VOCABULARY);
  if ("error" in file) throw new CodeRefusal(file.error, undefined, file.said);
  const title = doc.meta?.title;
  const blocks = doc.blocks.filter((b) => !(b.type === "p" && !b.html)).map((b) => blockElement(b, language));
  return file.file({ tag: "page", props: [["title", title], ["paper", doc.page?.paper], ["font", doc.page?.font]], children: blocks }, [
    `${name}: a page in code. The docs editor writes each edit to this file; edit it here as well.`,
  ]);
}

// ── Writing the difference back ────────────────────────────────────────────────────────────────────────────────

/**
 * The file's text with the edit `before` → `after` written into it, or why it cannot be. `before` is the page the
 * file's text declared (with its sources, and for Python and Rust its run's map); `after` is the page after the edit.
 * `name` titles a file that was empty; `file` says its language.
 */
export function writeBackPage(text: string, before: DeclaredPage, after: DocDocument, name = "Page", file: CodeFile = {}): WriteBack {
  return writeBack(() => write(text, before, after, name, file.language ?? "tsx", file.map ?? before.map));
}

function write(text: string, before: DeclaredPage, after: DocDocument, name: string, language: SourceLanguage, map: unknown): string {
  // An empty file declares the empty document: saving it untouched still writes that document's code.
  if (pageMeaning(before.doc) === pageMeaning(after) && (text.trim() || before.sources["page"])) return text;
  const src = (key: string) => before.sources[key] as ElementSource | undefined;
  if (!src("page")) {
    if (text.trim()) {
      const empty = codeSource(language, "", VOCABULARY);
      throw refuse("noRoot", { tag: "error" in empty ? "<page>" : empty.label("page") });
    }
    return pageFile(after, name, language);
  }
  const e = new SourceEdits(text, { language, map, ...VOCABULARY });
  const root = e.element(src("page"), "the page");
  if ((before.doc.meta?.title ?? null) !== (after.meta?.title ?? null)) e.setProp(src("page"), "the page", "title", after.meta?.title);
  for (const k of ["paper", "font"] as const) if ((before.doc.page?.[k] ?? null) !== (after.page?.[k] ?? null)) e.setProp(src("page"), "the page", k, after.page?.[k]);

  const was = new Map(before.doc.blocks.map((b) => [b.id, b]));
  const now = new Map(after.blocks.map((b) => [b.id, b]));
  // Blocks kept in their order are edited in place; a block that moved is cut and written where it is now: as it was
  // written, so a comment or a line break inside it travels with it. A changed one keeps its edits the same way;
  // a new one is written from its values.
  const keptIds = lcsPairs(before.doc.blocks.filter((b) => now.has(b.id)).map((b) => b.id), after.blocks.filter((b) => was.has(b.id)).map((b) => b.id)).map(([i]) => before.doc.blocks.filter((b) => now.has(b.id))[i]!.id);
  const kept = new Set(keptIds);
  const what = (b: DocBlock) => {
    const plain = decode((b.html ?? "").replace(/<[^>]*>/g, "")).trim();
    return `the ${TAGS[b.type]} ${plain ? `"${plain.length > 40 ? `${plain.slice(0, 40)}…` : plain}"` : `${before.doc.blocks.indexOf(b) + 1}`}`;
  };
  // A declared block that is empty and was never written (an empty file's paragraph) has no element.
  const inFile = (b: DocBlock) => !!src(`block:${b.id}`);

  /** The edits that make block `b`'s element say `a`: false when the element cannot become it (another kind of block). */
  const editBlock = (b: DocBlock, a: DocBlock): boolean => {
    if (canonical(blockMeaning(a)) === canonical(blockMeaning(b))) return true;
    const s = src(`block:${b.id}`);
    e.element(s, what(b), b.id);
    // A change of kind between text blocks keeps the text and changes the tag; any other is a new element.
    if (a.type !== b.type && !(TEXT_TYPES.has(a.type) && TEXT_TYPES.has(b.type))) return false;
    if (a.type !== b.type) {
      e.renameTag(s, what(b), TAGS[a.type], b.id);
      if (b.type === "todo" && b.checked) e.setProp(s, what(b), "checked", undefined, b.id);
    }
    if (a.type === "todo" && !!a.checked !== (b.type === "todo" && !!b.checked)) e.setProp(s, what(b), "checked", a.checked ? true : undefined, b.id);
    if (alignOf(a) !== alignOf(b)) e.setProp(s, what(b), "align", alignOf(a), b.id);
    if (a.type === "code" && (a.lang ?? "") !== (b.lang ?? "")) e.setProp(s, what(b), "lang", a.lang || undefined, b.id);
    if (a.type === "image") {
      blockElement(a, language);
      if ((a.src ?? "") !== (b.src ?? "")) e.setProp(s, what(b), "src", a.src ?? "", b.id);
      if ((a.alt ?? "") !== (b.alt ?? "")) e.setProp(s, what(b), "alt", a.alt || undefined, b.id);
    }
    const ma = blockMeaning(a) as { html: string }, mb = blockMeaning(b) as { html: string };
    if (ma.html !== mb.html) e.replaceContent(s, what(b), a.type === "code" ? codeContent(a) : contentOf(a.html ?? ""), b.id);
    return true;
  };
  // A block that moved is edited where it was written and then cut as the file wrote it, so a comment or a line break
  // inside it travels with it; one that cannot become the new block (another kind) is written again from its values.
  const movedText = new Map<string, Written>();
  for (const b of before.doc.blocks) {
    const a = now.get(b.id);
    if (!a) {
      if (inFile(b)) e.remove(src(`block:${b.id}`), what(b), b.id);
      continue;
    }
    if (!inFile(b)) continue;
    if (kept.has(b.id)) {
      if (!editBlock(b, a)) {
        e.remove(src(`block:${b.id}`), what(b), b.id);
        kept.delete(b.id);
      }
      continue;
    }
    const el = e.element(src(`block:${b.id}`), what(b), b.id), edited = editBlock(b, a);
    e.removeElement(el, what(b), b.id);
    if (edited) movedText.set(b.id, e.cut(el));
  }

  // New blocks (and moved ones) go after the block before them that stays in the file.
  const stays = (b: DocBlock) => was.has(b.id) && kept.has(b.id) && inFile(was.get(b.id)!);
  const first = e.childrenOf(root)[0] ?? null;
  let anchor: DocBlock | null = null;
  for (const b of after.blocks) {
    if (stays(b)) {
      anchor = b;
      continue;
    }
    // An empty new paragraph is what Enter makes before the text is typed: it is written when it holds text.
    if (b.type === "p" && !b.html && !was.has(b.id) && after.blocks.length > 1) continue;
    const el = movedText.get(b.id) ?? blockElement(b, language);
    if (anchor) e.insert(root, e.element(src(`block:${anchor.id}`), what(was.get(anchor.id)!), anchor.id), el);
    else if (first && !e.isRemoved(first)) e.insertBefore(first, el);
    else e.insert(root, null, el);
  }
  return e.text();
}
