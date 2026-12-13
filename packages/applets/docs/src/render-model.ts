// Isomorphic export core for the page document model. Pure TS — NO DOM, NO Node — so BOTH the
// browser exporter and the headless docs-eval service (packages/applets/docs/eval) consume the ONE mapping.
//
// The page model (types.ts) is a flat list of blocks, each carrying a small slice of sanitized
// inline HTML (a subset: b/strong, i/em, u, s/strike/del, code, a[href], br). Two backends need this
// content in two shapes:
//   • PDF  — highest fidelity via HTML→Chromium print. We emit a print-ready standalone HTML string
//            (`renderPlanToHtml`) whose typography/`@page` box match what the browser editor shows.
//   • DOCX — the `docx` library builds Paragraph/TextRun objects; it CANNOT consume HTML. So the core
//            parses each block's inline HTML ONCE into a structured run list (`InlineRun[]`) that the
//            DOCX backend maps to TextRuns and the HTML backend re-serializes — same run model, no fork.
//
// This is the render half of the editor-observation plane for Document, mirroring how draw-eval shares
// `render2d` with the browser Draw editor: one model, one mapping, two thin backends.

import type { DocBlock, DocDocument, PageSetup } from "./types";
import { alignAttr, escapeHtml, pageFontStack, safeImageSrc, safeLinkHref, sanitizeInlineHtml } from "./document";

// ── Inline run model ────────────────────────────────────────────────────────────
/** A contiguous span of inline text with a resolved set of marks — the parsed form of a block's
 *  sanitized inline HTML. `break` is a hard line break (`<br>`); its `text` is empty and ignored. */
export interface InlineRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  /** Link target when this run is inside an `<a href>`. */
  href?: string;
  /** Hard line break (`<br>`) — render as a break, not text. */
  break?: boolean;
}

// ── Render plan ─────────────────────────────────────────────────────────────────
export type RenderNodeKind =
  | "heading"
  | "paragraph"
  | "listItem"
  | "quote"
  | "code"
  | "divider"
  | "image"
  | "todo";

/** A block resolved to its semantic render shape + parsed inline runs. Ordered-list items carry a
 *  1-based `listIndex` (reset by any non-`ol` block) so a backend without list state can number them. */
export interface RenderNode {
  block: DocBlock;
  kind: RenderNodeKind;
  /** heading level 1–3. */
  level?: 1 | 2 | 3;
  /** listItem: ordered (ol) vs bulleted (ul). */
  ordered?: boolean;
  /** ordered listItem: 1-based index within its consecutive ol run. */
  listIndex?: number;
  /** todo: checkbox state. */
  checked?: boolean;
  /** code: the decoded raw source text (entities/tags stripped); `lang` is the optional hint. */
  codeText?: string;
  lang?: string;
  /** image: source URL + alt text. */
  src?: string;
  alt?: string;
  /** Parsed inline content (empty for divider/image/code). */
  runs: InlineRun[];
}

export interface DocRenderPlan {
  title: string;
  nodes: RenderNode[];
  page?: PageSetup;
}

export interface DocRenderOptions {
  /** Page box for the print HTML / PDF (default: the page's paper, else "letter"). */
  pageSize?: "letter" | "a4";
  /** Page margin as a CSS length (default "1in"). */
  margin?: string;
  /** Override the document title (defaults to the doc's meta.title). */
  title?: string;
}

// ── Inline HTML → runs ────────────────────────────────────────────────────────────
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  "#39": "'",
  nbsp: " ",
};

/** Decode the small HTML-entity subset the sanitized inline content can contain (named + numeric). */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e.startsWith("#")) {
      const hex = e.charAt(1) === "x" || e.charAt(1) === "X";
      const code = hex ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return NAMED_ENTITIES[e] ?? m;
  });
}

/**
 * Parse a block's sanitized inline HTML into a flat run list. A tiny stack-based tokenizer over the
 * allowed inline tags (b/strong, i/em, u, s/strike/del, code, a, br) — no DOM, so it runs identically
 * in the Worker, the browser, and the service. Unknown tags are ignored (their text is kept), matching
 * the model's "sanitized subset" contract.
 */
export function parseInline(html: string | undefined): InlineRun[] {
  const runs: InlineRun[] = [];
  const safeHtml = sanitizeInlineHtml(html);
  if (!safeHtml) return runs;
  const marks = { bold: 0, italic: 0, underline: 0, strike: 0, code: 0 };
  let href: string | undefined;

  const push = (raw: string) => {
    if (!raw) return;
    const text = decodeEntities(raw);
    if (!text) return;
    const run: InlineRun = { text };
    if (marks.bold > 0) run.bold = true;
    if (marks.italic > 0) run.italic = true;
    if (marks.underline > 0) run.underline = true;
    if (marks.strike > 0) run.strike = true;
    if (marks.code > 0) run.code = true;
    if (href) run.href = href;
    runs.push(run);
  };

  const tagRe = /<(\/?)([a-zA-Z0-9]+)((?:\s+[^>]*?)?)\/?>/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(safeHtml))) {
    push(safeHtml.slice(last, m.index));
    last = tagRe.lastIndex;
    const closing = m[1] === "/";
    const tag = (m[2] ?? "").toLowerCase();
    const attrs = m[3] ?? "";
    const delta = closing ? -1 : 1;
    switch (tag) {
      case "b":
      case "strong":
        marks.bold = Math.max(0, marks.bold + delta);
        break;
      case "i":
      case "em":
        marks.italic = Math.max(0, marks.italic + delta);
        break;
      case "u":
        marks.underline = Math.max(0, marks.underline + delta);
        break;
      case "s":
      case "strike":
      case "del":
        marks.strike = Math.max(0, marks.strike + delta);
        break;
      case "code":
        marks.code = Math.max(0, marks.code + delta);
        break;
      case "a":
        if (closing) href = undefined;
        else {
          const hm = /href\s*=\s*["']([^"']*)["']/i.exec(attrs);
          href = hm ? safeLinkHref(decodeEntities(hm[1] ?? "")) || undefined : undefined;
        }
        break;
      case "br":
        runs.push({ text: "", break: true });
        break;
      default:
        break; // unknown tag: drop the tag, keep surrounding text
    }
  }
  push(safeHtml.slice(last));
  return runs;
}

/** Decode a `code` block's stored html (escaped raw source, no real tags) back to plain text. */
function decodeCodeText(html: string | undefined): string {
  return decodeEntities((html ?? "").replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));
}

// ── Document → render plan ────────────────────────────────────────────────────────
/** Map a page to a structured render plan both export backends consume. Pure + total. */
export function docRenderPlan(doc: DocDocument, opts: DocRenderOptions = {}): DocRenderPlan {
  const nodes: RenderNode[] = [];
  let olIndex = 0;
  for (const block of doc.blocks) {
    if (block.type !== "ol") olIndex = 0;
    switch (block.type) {
      case "h1":
      case "h2":
      case "h3":
        nodes.push({
          block,
          kind: "heading",
          level: Number(block.type[1]) as 1 | 2 | 3,
          runs: parseInline(block.html),
        });
        break;
      case "ul":
        nodes.push({ block, kind: "listItem", ordered: false, runs: parseInline(block.html) });
        break;
      case "ol":
        olIndex += 1;
        nodes.push({
          block,
          kind: "listItem",
          ordered: true,
          listIndex: olIndex,
          runs: parseInline(block.html),
        });
        break;
      case "todo":
        nodes.push({
          block,
          kind: "todo",
          checked: !!block.checked,
          runs: parseInline(block.html),
        });
        break;
      case "quote":
        nodes.push({ block, kind: "quote", runs: parseInline(block.html) });
        break;
      case "code":
        nodes.push({
          block,
          kind: "code",
          codeText: decodeCodeText(block.html),
          lang: block.lang,
          runs: [],
        });
        break;
      case "divider":
        nodes.push({ block, kind: "divider", runs: [] });
        break;
      case "image":
        nodes.push({
          block,
          kind: "image",
          src: safeImageSrc(block.src),
          alt: block.alt,
          runs: [],
        });
        break;
      default:
        nodes.push({ block, kind: "paragraph", runs: parseInline(block.html) });
        break;
    }
  }
  return { title: opts.title ?? doc.meta?.title ?? "Document", nodes, ...(doc.page ? { page: doc.page } : {}) };
}

// ── Render plan → print-ready HTML (the PDF backend's input) ────────────────────────
function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, "&quot;");
}

/** Re-serialize one inline run to safe HTML (marks nested inner→outer; links outermost). */
function runToHtml(r: InlineRun): string {
  if (r.break) return "<br/>";
  let h = escapeHtml(r.text);
  if (r.code) h = `<code>${h}</code>`;
  if (r.bold) h = `<strong>${h}</strong>`;
  if (r.italic) h = `<em>${h}</em>`;
  if (r.underline) h = `<u>${h}</u>`;
  if (r.strike) h = `<s>${h}</s>`;
  if (r.href) h = `<a href="${escapeAttr(r.href)}">${h}</a>`;
  return h;
}

function runsToHtml(runs: InlineRun[]): string {
  return runs.map(runToHtml).join("") || "&nbsp;";
}

const PRINT_CSS = (pageCss: string, margin: string) => `
@page { size: ${pageCss}; margin: ${margin}; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  font-family: -apple-system, "Segoe UI", "Liberation Sans", "DejaVu Sans", Arial, sans-serif;
  font-size: 11pt; line-height: 1.5; color: #1a1a1a;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
h1 { font-size: 22pt; line-height: 1.2; margin: 0 0 8pt; font-weight: 700; }
h2 { font-size: 16pt; line-height: 1.25; margin: 14pt 0 6pt; font-weight: 700; }
h3 { font-size: 13pt; line-height: 1.3; margin: 12pt 0 4pt; font-weight: 700; }
p { margin: 0 0 8pt; }
ul, ol { margin: 0 0 8pt; padding-left: 22pt; }
li { margin: 0 0 3pt; }
blockquote { margin: 0 0 8pt; padding: 2pt 0 2pt 12pt; border-left: 3pt solid #d0d0d0; color: #555; }
pre { margin: 0 0 8pt; padding: 8pt 10pt; background: #f5f5f5; border-radius: 4pt; overflow-x: auto; }
pre code { font-family: "SFMono-Regular", "Liberation Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace; font-size: 9.5pt; white-space: pre-wrap; }
code { font-family: "SFMono-Regular", "Liberation Mono", "DejaVu Sans Mono", Menlo, Consolas, monospace; font-size: 0.9em; background: #f0f0f0; padding: 0.5pt 3pt; border-radius: 3pt; }
a { color: #0b5cff; text-decoration: underline; }
hr { border: none; border-top: 1pt solid #d8d8d8; margin: 12pt 0; }
img { max-width: 100%; height: auto; margin: 0 0 8pt; }
.todo { list-style: none; margin: 0 0 3pt; }
.todo input { margin-right: 6pt; }
`;

/** Accept only a CSS box shorthand made from ordinary absolute lengths. Export options cross an API
 * boundary; interpolating arbitrary CSS here would let a crafted margin escape the @page rule. */
export function safePageMargin(value: string | undefined): string {
  const margin = (value ?? "").trim().toLowerCase();
  if (!margin) return "1in";
  const lengths = margin.split(/\s+/);
  if (
    lengths.length < 1 ||
    lengths.length > 4 ||
    lengths.some(
      (part) => part !== "0" && !/^(?:\d+(?:\.\d+)?|\.\d+)(?:px|pt|in|cm|mm)$/.test(part),
    )
  )
    return "1in";
  return lengths.join(" ");
}

/**
 * Build a standalone, print-ready HTML document from a render plan. Consecutive list items are grouped
 * into single `<ul>`/`<ol>` elements. Chromium's print pipeline (in docs-eval) turns this into the PDF,
 * so the PDF matches what a browser shows — the fidelity payoff of exporting HTML rather than laying
 * out glyphs by hand.
 */
export function renderPlanToHtml(plan: DocRenderPlan, opts: DocRenderOptions = {}): string {
  const pageCss = (opts.pageSize ?? plan.page?.paper) === "a4" ? "A4" : "letter";
  const margin = safePageMargin(opts.margin);
  const title = opts.title ?? plan.title;

  const parts: string[] = [];
  let listOpen: "ul" | "ol" | null = null;
  const closeList = () => {
    if (listOpen) {
      parts.push(`</${listOpen}>`);
      listOpen = null;
    }
  };

  for (const n of plan.nodes) {
    if (n.kind === "listItem") {
      const want = n.ordered ? "ol" : "ul";
      if (listOpen && listOpen !== want) closeList();
      if (!listOpen) {
        parts.push(`<${want}>`);
        listOpen = want;
      }
      parts.push(`<li>${runsToHtml(n.runs)}</li>`);
      continue;
    }
    closeList();
    switch (n.kind) {
      case "heading":
        parts.push(`<h${n.level}${alignAttr(n.block)}>${runsToHtml(n.runs)}</h${n.level}>`);
        break;
      case "quote":
        parts.push(`<blockquote${alignAttr(n.block)}>${runsToHtml(n.runs)}</blockquote>`);
        break;
      case "code":
        parts.push(`<pre><code>${escapeHtml(n.codeText ?? "")}</code></pre>`);
        break;
      case "todo":
        parts.push(
          `<p class="todo"><input type="checkbox" disabled${n.checked ? " checked" : ""}/> ${runsToHtml(n.runs)}</p>`,
        );
        break;
      case "divider":
        parts.push(`<hr/>`);
        break;
      case "image":
        parts.push(`<img src="${escapeAttr(n.src ?? "")}" alt="${escapeAttr(n.alt ?? "")}"/>`);
        break;
      default:
        parts.push(`<p${alignAttr(n.block)}>${runsToHtml(n.runs)}</p>`);
        break;
    }
  }
  closeList();

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>${PRINT_CSS(pageCss, margin)}body { font-family: ${pageFontStack(plan.page?.font)}; }</style></head>
<body>
${parts.join("\n")}
</body></html>
`;
}

/** Convenience: a page → print-ready HTML in one call (both backends' PDF path). */
export function docToPrintHtml(doc: DocDocument, opts: DocRenderOptions = {}): string {
  return renderPlanToHtml(docRenderPlan(doc, opts), opts);
}
