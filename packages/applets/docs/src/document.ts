// Document helpers — pure functions over the {@link DocDocument} model: creation, type guards,
// (de)serialization, and HTML/Markdown/plain-text projection. No DOM/React, so both the agent runtime
// and the web editor share one implementation.

import { nanoid } from "nanoid";
import type { DocBlock, DocBlockType, DocDocument, PageFont, Paper } from "./types";

/** Each typeface as a CSS font stack: the editor's page, the HTML and the print export use the same. */
export const PAGE_FONT_STACKS: Record<PageFont, string> = {
  sans: 'Inter, -apple-system, "Segoe UI", "Liberation Sans", "DejaVu Sans", Arial, sans-serif',
  serif: '"Source Serif 4", "Iowan Old Style", Georgia, "Liberation Serif", "DejaVu Serif", serif',
  mono: '"JetBrains Mono", "SFMono-Regular", "Liberation Mono", "DejaVu Sans Mono", Menlo, monospace',
};
/** Each paper's size in CSS pixels (96 per inch) and its margin: what a page in the editor and a printed page share. */
export const PAPER_SIZES: Record<Paper, { width: number; height: number; margin: number }> = {
  letter: { width: 816, height: 1056, margin: 96 },
  a4: { width: 794, height: 1123, margin: 96 },
};

/** A block's alignment as an inline style attribute, or nothing for the default (left). */
export function alignAttr(b: DocBlock): string {
  return b.align === "center" || b.align === "right" || b.align === "justify" ? ` style="text-align:${b.align}"` : "";
}

/** A page's typeface as a font stack; anything else is the sans. */
export function pageFontStack(font: unknown): string {
  return PAGE_FONT_STACKS[font === "serif" || font === "mono" ? font : "sans"];
}

const BLOCK_TYPES = new Set<DocBlockType>([
  "p",
  "h1",
  "h2",
  "h3",
  "ul",
  "ol",
  "todo",
  "quote",
  "code",
  "divider",
  "image",
]);
const INLINE_TAGS = new Set(["b", "strong", "i", "em", "u", "s", "strike", "del", "code"]);

export const blockId = (): string => `b_${nanoid(8)}`;

export function makeBlock(type: DocBlockType, html = ""): DocBlock {
  return { id: blockId(), type, html };
}

export function blankDoc(title = "Untitled"): DocDocument {
  return {
    format: "page",
    version: 1,
    blocks: [
      { id: blockId(), type: "h1", html: escapeHtml(title) },
      { id: blockId(), type: "p", html: "" },
    ],
    meta: { title },
  };
}

export function isDoc(v: unknown): v is DocDocument {
  return (
    !!v &&
    typeof v === "object" &&
    (v as { format?: unknown }).format === "page" &&
    (v as { version?: unknown }).version === 1 &&
    Array.isArray((v as { blocks?: unknown }).blocks) &&
    (v as { blocks: unknown[] }).blocks.every(
      (block) =>
        !!block &&
        typeof block === "object" &&
        typeof (block as { id?: unknown }).id === "string" &&
        BLOCK_TYPES.has((block as { type?: DocBlockType }).type as DocBlockType),
    )
  );
}

/** Links in a document may navigate, but must never execute script or open an opaque scheme. */
export function safeLinkHref(value: string | null | undefined): string {
  const href = (value ?? "").trim();
  if (
    /^https?:\/\//i.test(href) ||
    /^mailto:/i.test(href) ||
    href.startsWith("#") ||
    /^\/(?!\/)/.test(href)
  )
    return href;
  return "";
}

/** What Link takes (the docs editor's Link operation, the agent's `doc_link`; docs/operations-and-tools.md). */
export interface LinkOptions {
  /**
   * The text that becomes the link: in the editor, the selection; for an agent, its first occurrence in the page that
   * is not already a link.
   * @pick text
   * @pattern \S
   */
  text: string;
  /**
   * Where the link goes: an http(s) or mailto address, a #heading or a /path.
   * @pattern ^(https?://|mailto:|#|/(?!/))
   */
  href: string;
}

const LINKABLE = new Set<DocBlockType>(["p", "h1", "h2", "h3", "quote", "ul", "ol", "todo"]);

/**
 * The page with the first occurrence of `text` made a link to `href`. The text is found within one run of plain text
 * (not across a mark's edge, not inside a link); a page without it, or an address that is not safe, is refused.
 */
export function linkText(doc: DocDocument, { text, href }: LinkOptions): DocDocument {
  const safe = safeLinkHref(href);
  if (!safe) throw new Error(`"${href}" is not a link address (http, https, mailto, #heading or /path)`);
  const needle = escapeHtml(text);
  for (const block of doc.blocks) {
    if (!LINKABLE.has(block.type) || !block.html) continue;
    const html = block.html;
    const tags = /<[^>]*>/g;
    let cursor = 0;
    let inLink = 0;
    for (let match = tags.exec(html); ; match = tags.exec(html)) {
      const end = match ? match.index : html.length;
      const at = inLink ? -1 : html.slice(cursor, end).indexOf(needle);
      if (at >= 0) {
        const from = cursor + at;
        const to = from + needle.length;
        const linked = `${html.slice(0, from)}<a href="${escapeAttr(safe)}">${needle}</a>${html.slice(to)}`;
        return { ...doc, blocks: doc.blocks.map((b) => (b === block ? { ...b, html: linked } : b)) };
      }
      if (!match) break;
      if (/^<\s*a[\s>]/i.test(match[0])) inLink++;
      else if (/^<\s*\/\s*a\s*>/i.test(match[0])) inLink = Math.max(0, inLink - 1);
      cursor = tags.lastIndex;
    }
  }
  throw new Error(`the page has no "${text}" to link (as plain text, outside a link)`);
}

/** What Insert image takes (the docs editor's Insert image operation, the agent's `doc_insert_image`). */
export interface InsertImageOptions {
  /**
   * The image: an image file beside the page, named by its path from the page's folder (`pump.png`,
   * `Notes.assets/a.jpg`), or an http(s) address. In the editor, the file chosen is written beside the page first.
   * @pick image
   * @pattern ^(https?://|data:image/(png|jpe?g|gif|webp);base64,|(?![A-Za-z][A-Za-z0-9+.-]*:)[^/])
   */
  src: string;
  /**
   * What the image shows, for a reader who cannot see it.
   * @default ""
   */
  alt: string;
  /**
   * The block the image goes after, counted from 1 (0: before the first). Absent: after the last block.
   * @integer
   * @minimum 0
   */
  after?: number;
}

/** The page with the image as a new block. An image the page cannot name (a script, an opaque scheme) is refused. */
export function insertImageBlock(doc: DocDocument, { src, alt, after }: InsertImageOptions): DocDocument {
  const safe = safeImageSrc(src);
  if (!safe) throw new Error(`"${src.length > 80 ? `${src.slice(0, 80)}…` : src}" is not an image the page can name (an image file beside the page, or an http(s) address)`);
  const at = after === undefined ? doc.blocks.length : Math.min(after, doc.blocks.length);
  const block: DocBlock = { id: blockId(), type: "image", src: safe, alt: alt ?? "" };
  return { ...doc, blocks: [...doc.blocks.slice(0, at), block, ...doc.blocks.slice(at)] };
}

/** What Find and replace takes (the docs editor's operation, the agent's `doc_find_replace`). */
export interface FindReplaceOptions {
  /**
   * The text to find. It is found within one run of text: not across the edge of a mark (bold, a link).
   * @pattern [\s\S]
   */
  find: string;
  /**
   * The text each match becomes. Empty: the matches are removed.
   * @default ""
   */
  replace: string;
  /**
   * Capitals and small letters must match.
   * @default false
   */
  matchCase: boolean;
  /**
   * A match must be a whole word, not a part of a longer one.
   * @default false
   */
  wholeWord: boolean;
}

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const unescapeText = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITIES[e]!);
const escapeText = (s: string) => escapeHtml(s).replace(/ /g, "&nbsp;");

function findPattern({ find, matchCase, wholeWord }: FindReplaceOptions): RegExp {
  const literal = find.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return new RegExp(wholeWord ? `(?<![\\p{L}\\p{N}_])${literal}(?![\\p{L}\\p{N}_])` : literal, matchCase ? "gu" : "giu");
}

/** A block's html with each match in its text runs given to `each` (the tags stay as they are), and the count. */
function overText(html: string, pattern: RegExp, each: ((match: string) => string) | null): { html: string; matches: number } {
  let matches = 0;
  const out = html.replace(/<[^>]*>|[^<]+/g, (part) => {
    if (part.startsWith("<")) return part;
    const text = unescapeText(part);
    const next = text.replace(pattern, (m) => {
      matches++;
      return each ? each(m) : m;
    });
    return each && next !== text ? escapeText(next) : part;
  });
  return { html: out, matches };
}

const hasText = (b: DocBlock) => b.type !== "image" && b.type !== "divider" && !!b.html;

/** How many times the page's text holds `find`: what Find and replace would change. */
export function countMatches(doc: DocDocument, options: FindReplaceOptions): number {
  if (!options.find) return 0;
  const pattern = findPattern(options);
  return doc.blocks.reduce((n, b) => (hasText(b) ? n + overText(b.html!, pattern, null).matches : n), 0);
}

/** The page with every match of `find` replaced, and how many there were. A page without a match is refused. */
export function replaceAll(doc: DocDocument, options: FindReplaceOptions): { doc: DocDocument; replaced: number } {
  if (!options.find) throw new Error("no text to find");
  const pattern = findPattern(options);
  let replaced = 0;
  const blocks = doc.blocks.map((b) => {
    if (!hasText(b)) return b;
    const r = overText(b.html!, pattern, () => options.replace);
    replaced += r.matches;
    return r.matches ? { ...b, html: r.html } : b;
  });
  if (!replaced) throw new Error(`the page has no "${options.find}" to replace`);
  return { doc: { ...doc, blocks }, replaced };
}

/** Images may be embedded, loaded over HTTP(S), or — on disk — an image file named by a path relative to the
 * document's folder (`Notes.assets/image-….png`, `../photos/a.jpg`; see {@link externalizeImages}). Other
 * schemes (file:, javascript:, blob:…) are rejected because the same document is rendered in both the
 * browser and a headless export service. */
export function safeImageSrc(value: string | null | undefined): string {
  const src = (value ?? "").trim();
  if (/^https?:\/\//i.test(src) || /^\/(?!\/)/.test(src)) return src;
  if (/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(src)) return src;
  if (isRelativeImagePath(src)) return src;
  return "";
}

const IMAGE_EXT: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

/** A path relative to the document's folder naming an image file: no scheme, not absolute, no backslash or query. */
export function isRelativeImagePath(src: string): boolean {
  return (
    !!src &&
    !/^[a-z][a-z0-9+.-]*:/i.test(src) &&
    !src.startsWith("/") &&
    !/[\\?#\0]/.test(src) &&
    src.split("/").every((seg) => seg !== "" && seg !== ".") &&
    /\.(png|jpe?g|gif|webp)$/i.test(src)
  );
}

/** `Notes.md` → `Notes.assets` (the folder a document keeps the files it owns in; docs/formats.md). */
export function assetsDirOf(fileName: string): string {
  const base = fileName.split("/").pop() ?? fileName;
  const dot = base.lastIndexOf(".");
  return `${(dot > 0 ? base.slice(0, dot) : base) || "document"}.assets`;
}

function base64Bytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** FNV-1a over the bytes, as 8 hex digits: an identity for naming, not security. */
function fnv(bytes: Uint8Array): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * THE DOCUMENT AS IT LANDS ON DISK: every image embedded as a `data:` URL becomes an ordinary image file the
 * document owns, in `<stem>.assets/` beside it, and the block names it by that relative path (docs/formats.md
 * "files a document references"). Names come from the bytes (`image-<fnv>-<length>.<ext>`), so saving the same
 * picture again writes the same file and two copies of one picture are one file. Images that are already paths
 * or URLs are left exactly as they are, and so is an image read from a path (`known`, from
 * {@link internalizeImages}): it goes back to that path and is not copied — a file the document does not own
 * (`../photos/a.jpg`) is never written. Pure.
 */
export function externalizeImages(
  doc: DocDocument,
  fileName: string,
  known: ReadonlyMap<string, string> = new Map(),
): { doc: DocDocument; files: Record<string, Uint8Array> } {
  const dir = assetsDirOf(fileName);
  const files: Record<string, Uint8Array> = {};
  const blocks = doc.blocks.map((block) => {
    const m =
      block.type === "image"
        ? /^data:image\/(png|jpe?g|gif|webp);base64,([a-z0-9+/=\s]+)$/i.exec((block.src ?? "").trim())
        : null;
    if (!m) return block;
    const from = known.get((block.src ?? "").trim());
    if (from) return { ...block, src: from };
    const bytes = base64Bytes(m[2]!);
    const ext = m[1]!.toLowerCase() === "jpeg" ? "jpg" : m[1]!.toLowerCase();
    const path = `${dir}/image-${fnv(bytes)}-${bytes.length}.${ext}`;
    files[path] = bytes;
    return { ...block, src: path };
  });
  return { doc: { ...doc, blocks }, files };
}

/**
 * The document as the editor holds it: every image named by a relative path is read (through the host's
 * `readSibling`) and held as a `data:` URL, so editing, copying and exporting need no file access. An image
 * that cannot be read is reported in `missing` and its block keeps the path (a later save writes the path
 * back unchanged, never an empty image). `known` maps each data URL back to the path it was read from.
 */
export async function internalizeImages(
  doc: DocDocument,
  readSibling: (path: string) => Promise<ArrayBuffer | Uint8Array | null>,
): Promise<{ doc: DocDocument; missing: string[]; known: Map<string, string> }> {
  const missing: string[] = [];
  const known = new Map<string, string>();
  const blocks = await Promise.all(
    doc.blocks.map(async (block) => {
      const src = (block.src ?? "").trim();
      if (block.type !== "image" || !isRelativeImagePath(src)) return block;
      const data = await readSibling(src).catch(() => null);
      if (!data) {
        missing.push(src);
        return block;
      }
      const mime = IMAGE_EXT[src.split(".").pop()!.toLowerCase()]!;
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      const src2 = `data:${mime};base64,${bytesBase64(bytes)}`;
      known.set(src2, src);
      return { ...block, src: src2 };
    }),
  );
  return { doc: { ...doc, blocks }, missing, known };
}

function safeTextSegment(value: string): string {
  // Preserve already-encoded entities emitted by contentEditable while escaping any raw markup
  // delimiters that were not consumed as tags.
  return value
    .replace(/&(?!(?:amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);)/gi, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Allowlist the exact inline vocabulary the document model promises. This is intentionally pure:
 * imported markdown, pages in code, pasted HTML, browser saves, and headless exports all cross the same gate. */
export function sanitizeInlineHtml(value: string | null | undefined): string {
  const html = value ?? "";
  const out: string[] = [];
  const tags = /<[^>]*>/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = tags.exec(html))) {
    out.push(safeTextSegment(html.slice(cursor, match.index)));
    cursor = tags.lastIndex;
    const raw = match[0];
    const parsed = /^<\s*(\/?)\s*([a-z0-9]+)([^>]*)>$/i.exec(raw);
    if (!parsed) continue;
    const closing = parsed[1] === "/";
    const tag = (parsed[2] ?? "").toLowerCase();
    const attrs = parsed[3] ?? "";
    if (tag === "br" && !closing) {
      out.push("<br/>");
      continue;
    }
    if (tag === "a") {
      if (closing) out.push("</a>");
      else {
        const attr = /href\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
        const href = safeLinkHref(attr?.[1] ?? attr?.[2]);
        out.push(href ? `<a href="${escapeAttr(href)}">` : "<a>");
      }
      continue;
    }
    if (INLINE_TAGS.has(tag)) out.push(closing ? `</${tag}>` : `<${tag}>`);
  }
  out.push(safeTextSegment(html.slice(cursor)));
  return out.join("");
}

/** Normalize all untrusted fields at the document boundary. */
export function sanitizeDoc(doc: DocDocument): DocDocument {
  return {
    ...doc,
    blocks: doc.blocks.map((block) => ({
      ...block,
      html: sanitizeInlineHtml(block.html),
      ...(block.type === "image" ? { src: safeImageSrc(block.src) } : {}),
    })),
    meta: doc.meta
      ? {
          ...doc.meta,
          title: typeof doc.meta.title === "string" ? doc.meta.title.slice(0, 500) : undefined,
        }
      : undefined,
  };
}

/** A markdown (or plain-text) file as a page, tolerating a blank file (→ a blank page). */
export function docFromMarkdown(
  input: string | ArrayBuffer | Uint8Array,
  fallbackTitle = "Untitled",
): DocDocument {
  const text = typeof input === "string" ? input : new TextDecoder().decode(input);
  if (!text.trim()) return blankDoc(fallbackTitle);
  return sanitizeDoc({
    format: "page",
    version: 1,
    blocks: textToBlocks(text),
    meta: { title: fallbackTitle },
  });
}

// ── Projection ────────────────────────────────────────────────────────────────
/**
 * A markdown (or plain-text) file as blocks: the block syntax {@link docToMarkdown} writes (headings, bullets,
 * numbered items, checklists, quotes, fenced code, dividers, images) with inline markdown (`**bold**`, `_em_`,
 * `` `code` ``, `~~strike~~`, `[links](url)`, `<autolinks>`, hard breaks) as the inline HTML the editor renders
 * ({@link inlineMarkdown}). Blank lines separate blocks and are not blocks; a paragraph's wrapped lines are one
 * paragraph. The result crosses the same sanitizer as any other document.
 */
function textToBlocks(text: string): DocBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: DocBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push(makeBlock("p", joinLines(para)));
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.trimEnd();
    const fence = /^\s{0,3}(```+|~~~+)\s*([\w+#.-]*)/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!); i++)
        body.push(lines[i]!);
      const block = makeBlock("code", escapeHtml(body.join("\n")));
      if (fence[2]) block.lang = fence[2];
      blocks.push(block);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    let m: RegExpExecArray | null;
    if ((m = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?$/.exec(line))) {
      flush();
      const level = Math.min(m[1]!.length, 3);
      blocks.push(makeBlock(`h${level}` as DocBlockType, inlineMarkdown(m[2]!)));
    } else if (/^\s{0,3}([-*_])(\s*\1){2,}$/.test(line)) {
      flush();
      blocks.push(makeBlock("divider"));
    } else if ((m = /^\s*!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^"]*")?\s*\)$/.exec(line))) {
      flush();
      blocks.push({ ...makeBlock("image"), src: m[2]!, alt: m[1]! });
    } else if ((m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line))) {
      flush();
      blocks.push({ ...makeBlock("todo", inlineMarkdown(m[2]!)), checked: m[1] !== " " });
    } else if ((m = /^\s*[-*+]\s+(.*)$/.exec(line))) {
      flush();
      blocks.push(makeBlock("ul", inlineMarkdown(m[1]!)));
    } else if ((m = /^\s*\d{1,9}[.)]\s+(.*)$/.exec(line))) {
      flush();
      blocks.push(makeBlock("ol", inlineMarkdown(m[1]!)));
    } else if (/^\s{0,3}>/.test(line)) {
      flush();
      const quote: string[] = [];
      for (; i < lines.length && /^\s{0,3}>/.test(lines[i]!); i++)
        quote.push(lines[i]!.replace(/^\s{0,3}>\s?/, ""));
      i--;
      blocks.push(makeBlock("quote", joinLines(quote)));
    } else para.push(raw);
  }
  flush();
  return blocks.length ? blocks : [makeBlock("p", "")];
}

/** A paragraph's lines as one block's inline HTML: a line ending in two spaces (or a backslash) is a hard break. */
function joinLines(lines: string[]): string {
  const last = lines.length - 1;
  return lines
    .map((l, k) => {
      const body = inlineMarkdown(l.trim().replace(/\\$/, ""));
      if (k === last) return body;
      return body + (/( {2,}|\\)$/.test(l) ? "<br/>" : " ");
    })
    .join("");
}

/**
 * Inline markdown as the document's inline HTML (pure): escaped text with `strong`, `em`, `del`, `code`, `a` and
 * `br`. Code spans and backslash escapes are literal; a link's target goes through {@link safeLinkHref}, and an
 * unsafe one keeps its text without the link.
 */
export function inlineMarkdown(md: string): string {
  const held: string[] = [];
  const hold = (html: string) => `\u0000${held.push(html) - 1}\u0000`;
  const link = (href: string, inner: string) => {
    const safe = safeLinkHref(href);
    return hold(safe ? `<a href="${escapeAttr(safe)}">${inner}</a>` : inner);
  };
  const s = escapeHtml(
    md
      .replace(/\u0000/g, "")
      .replace(/\\([\\`*_{}[\]()#+\-.!~>|<])/g, (_, c: string) => hold(escapeHtml(c)))
      .replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, _ticks: string, code: string) =>
        hold(`<code>${escapeHtml(/^ .* $/.test(code) ? code.slice(1, -1) : code)}</code>`),
      )
      .replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi, (_, url: string) =>
        link(url, escapeHtml(url)),
      )
      .replace(
        /\[((?:[^[\]]|\[[^\]]*\])*)\]\(\s*<?((?:[^\s()<>]|\([^\s()<>]*\))*)>?(?:\s+"[^"]*")?\s*\)/g,
        (_, label: string, url: string) => link(url, inlineMarkdown(label)),
      ),
  )
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "<strong>$2</strong>")
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*]*?[^\s*])\*(?![\w*])/g, (all, pre: string) =>
      `${pre}<em>${all.slice(pre.length + 1, -1)}</em>`,
    )
    .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, (all, pre: string) =>
      `${pre}<em>${all.slice(pre.length + 1, -1)}</em>`,
    )
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, n: string) => held[Number(n)]!);
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, "&quot;");
}

/** Strip tags → plain text (for previews, search, word count). */
export function blockText(block: DocBlock): string {
  if (block.type === "image") return block.alt ?? "";
  return (block.html ?? "")
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

export function docToPlainText(doc: DocDocument): string {
  return doc.blocks.map(blockText).filter(Boolean).join("\n\n");
}

/** A standalone HTML document (export / preview). */
export function docToHtml(doc: DocDocument): string {
  const safe = sanitizeDoc(doc);
  const body = safe.blocks
    .map((b) => {
      const a = alignAttr(b);
      switch (b.type) {
        case "h1":
          return `<h1${a}>${b.html ?? ""}</h1>`;
        case "h2":
          return `<h2${a}>${b.html ?? ""}</h2>`;
        case "h3":
          return `<h3${a}>${b.html ?? ""}</h3>`;
        case "quote":
          return `<blockquote${a}>${b.html ?? ""}</blockquote>`;
        case "code":
          return `<pre><code>${b.html ?? ""}</code></pre>`;
        case "ul":
          return `<ul><li>${b.html ?? ""}</li></ul>`;
        case "ol":
          return `<ol><li>${b.html ?? ""}</li></ol>`;
        case "todo":
          return `<p><input type="checkbox" disabled${b.checked ? " checked" : ""}/> ${b.html ?? ""}</p>`;
        case "divider":
          return `<hr/>`;
        case "image":
          return `<img src="${escapeAttr(b.src ?? "")}" alt="${escapeAttr(b.alt ?? "")}"/>`;
        default:
          return `<p${a}>${b.html ?? ""}</p>`;
      }
    })
    .join("\n");
  const title = safe.meta?.title ?? "Document";
  const font = pageFontStack(safe.page?.font);
  return `<!doctype html>\n<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{font-family:${font}}</style></head>\n<body>\n${body}\n</body></html>\n`;
}

/** Markdown export (lossy on rich inline formatting beyond bold/italic/links). */
export function docToMarkdown(doc: DocDocument): string {
  const inline = (html: string) =>
    html
      .replace(/<\/?(strong|b)>/g, "**")
      .replace(/<\/?(em|i)>/g, "_")
      .replace(/<\/?(del|s|strike)>/g, "~~")
      .replace(/<code>(.*?)<\/code>/g, "`$1`")
      .replace(/<a href="(.*?)">(.*?)<\/a>/g, "[$2]($1)")
      .replace(/<br\s*\/?>/g, "  \n")
      .replace(/<[^>]+>/g, "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  return sanitizeDoc(doc)
    .blocks.map((b) => {
      const t = inline(b.html ?? "");
      switch (b.type) {
        case "h1":
          return `# ${t}`;
        case "h2":
          return `## ${t}`;
        case "h3":
          return `### ${t}`;
        case "ul":
          return `- ${t}`;
        case "ol":
          return `1. ${t}`;
        case "todo":
          return `- [${b.checked ? "x" : " "}] ${t}`;
        case "quote":
          return `> ${t}`;
        case "code":
          return "```" + (b.lang ?? "") + "\n" + t + "\n```";
        case "divider":
          return `---`;
        case "image":
          return `![${b.alt ?? ""}](${b.src ?? ""})`;
        default:
          return t;
      }
    })
    .join("\n\n")
    .concat("\n");
}
