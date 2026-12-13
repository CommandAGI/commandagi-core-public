// A .DOCX READ INTO A PAGE — a Word document opened in the docs editor (docs/formats.md, the imports paragraph of § code as the source of truth: a workbook, a page and a deck in code).
//
// A `.docx` is a ZIP whose `word/document.xml` holds the body: paragraphs (`w:p`), each a run of text (`w:r`/`w:t`)
// with marks (`w:rPr`'s `w:b`, `w:i`, `w:u`, `w:strike`), a style (`w:pStyle`), a list level (`w:numPr`), and links
// (`w:hyperlink` wrapping runs, its target in `word/_rels/document.xml.rels`). That is what a page is: blocks whose
// text is inline HTML. So this reader maps exactly that, and REPORTS what a page has no place for — a picture, a
// table's grid, a footnote — rather than inventing a block for it. `losses` is shown to the person who opened the
// file; silence about a dropped part of their document would be a lie.
//
// PURE given bytes: the ZIP is opened here (`fflate`), the parts are read with `@commandagi/document/office/ooxml`.

import { strFromU8, unzipSync } from "fflate";
import { elements, first, textOf, type XmlElement } from "@commandagi/document/office/ooxml";
import type { DocBlock, DocBlockType, DocDocument } from "./types";

/** What a page has no block for: counted, so the editor says it in the reader's language, not the reader's words. */
export interface DocxLoss {
  kind: "picture" | "table" | "footnote";
  count: number;
}

/** What a `.docx` became: the page, and what the page could not hold. */
export interface DocxImport {
  doc: DocDocument;
  losses: DocxLoss[];
}

/** A paragraph's style as the page's block type; a style the page has no block for is a plain paragraph. */
const STYLES: Record<string, DocBlockType> = {
  Title: "h1",
  Heading1: "h1",
  Heading2: "h2",
  Heading3: "h3",
  Heading4: "h3",
  Heading5: "h3",
  Quote: "quote",
  IntenseQuote: "quote",
};

/** A tag's value as a boolean: Office writes `w:val="0"`/`"false"` for off, and nothing at all for on. */
function flag(el: XmlElement | undefined): boolean {
  if (!el) return false;
  const val = el.attrs["w:val"] ?? el.attrs["a:val"];
  return val === undefined || !/^(0|false|off|none)$/i.test(val);
}

/** The numbering a `.docx` names, so a list paragraph knows whether it is a bullet or a number. */
function numbering(pkg: Map<string, string>): (numId: string) => "ul" | "ol" {
  const xml = pkg.get("word/numbering.xml") ?? "";
  const formats = new Map<string, string>(); // abstractNumId → the first level's numFmt
  for (const abs of elements(xml, "w:abstractNum")) {
    const fmt = first(abs.inner, "w:lvl");
    const numFmt = fmt ? first(fmt.inner, "w:numFmt") : undefined;
    formats.set(abs.attrs["w:abstractNumId"] ?? "", numFmt?.attrs["w:val"] ?? "decimal");
  }
  const numToAbs = new Map<string, string>();
  for (const num of elements(xml, "w:num")) numToAbs.set(num.attrs["w:numId"] ?? "", first(num.inner, "w:abstractNumId")?.attrs["w:val"] ?? "");
  return (numId) => (formats.get(numToAbs.get(numId) ?? "") === "bullet" ? "ul" : "ol");
}

/** The link targets a document's own rels name, by the id a `w:hyperlink` writes. */
function linkTargets(pkg: Map<string, string>): Map<string, string> {
  const out = new Map<string, string>();
  for (const rel of elements(pkg.get("word/_rels/document.xml.rels") ?? "", "Relationship"))
    if (rel.attrs.Target) out.set(rel.attrs.Id ?? "", rel.attrs.Target);
  return out;
}

const escapeText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, "&quot;");

/** One run as inline HTML: its text, with the marks the docs editor keeps (`b`, `i`, `u`, `s`, `a`, `br`). */
function runHtml(run: XmlElement, links: Map<string, string>): string {
  const rPr = first(run.inner, "w:rPr")?.inner ?? "";
  const pieces: string[] = [];
  for (const child of elements(run.inner, "w:t")) pieces.push(escapeText(textOf(child.inner)));
  // A tab is a tab; Word writes it as its own element, not as a character.
  for (let i = 0; i < elements(run.inner, "w:tab").length; i++) pieces.push("\t");
  // A break is a `<br>`; a Word `w:br` is one, and so is a page break (the page's own pagination decides pages).
  for (let i = 0; i < elements(run.inner, "w:br").length; i++) pieces.push("<br>");
  let html = pieces.join("");
  if (!html) return "";
  if (flag(first(rPr, "w:strike"))) html = `<s>${html}</s>`;
  if (flag(first(rPr, "w:u"))) html = `<u>${html}</u>`;
  if (flag(first(rPr, "w:i"))) html = `<i>${html}</i>`;
  if (flag(first(rPr, "w:b"))) html = `<b>${html}</b>`;
  return html;
}

/** A paragraph's inline HTML: its runs in order, a hyperlinked run inside its `<a href>`. */
function paragraphHtml(p: XmlElement, links: Map<string, string>): string {
  // Runs and hyperlinks sit side by side in a paragraph; walk the inner text in order so a link keeps its place.
  let html = "";
  let cursor = 0;
  for (const m of p.inner.matchAll(/<w:(hyperlink|r)[\s/>]/g)) {
    if (m.index < cursor) continue;
    const tag = m[1]!;
    const close = p.inner.indexOf(`</w:${tag}>`, m.index);
    const body = close < 0 ? "" : p.inner.slice(m.index, close);
    cursor = close < 0 ? p.inner.length : close + `</w:${tag}>`.length;
    if (tag === "r") {
      const run = first(body, "w:r");
      if (run) html += runHtml(run, links);
    } else {
      const link = first(body, "w:hyperlink");
      if (!link) continue;
      const inside = elements(link.inner, "w:r")
        .map((r) => runHtml(r, links))
        .join("");
      if (!inside) continue;
      const target = links.get(link.attrs["r:id"] ?? "");
      html += target ? `<a href="${escapeAttr(target)}">${inside}</a>` : inside;
    }
  }
  return html;
}

/** A `.docx`'s bytes as the page the docs editor shows, and what it could not carry. */
export function docxToPage(bytes: Uint8Array, name: string): DocxImport {
  const pkg = new Map<string, string>();
  for (const [path, data] of Object.entries(unzipSync(bytes))) pkg.set(path, strFromU8(data));
  const body = pkg.get("word/document.xml");
  if (!body) throw new Error(`${name}.docx holds no word/document.xml: it is not a Word document`);
  const numKind = numbering(pkg);
  const links = linkTargets(pkg);

  const blocks: DocBlock[] = [];
  let n = 0;
  const block = (type: DocBlockType, html: string): DocBlock => ({ id: `block-${++n}`, type, html });

  // The body's own flow: paragraphs in document order (a table's cells are paragraphs too).
  const root = first(body, "w:body") ?? { tag: "w:body", attrs: {}, inner: body };
  for (const p of elements(root.inner, "w:p")) {
    const pPr = first(p.inner, "w:pPr")?.inner ?? "";
    const html = paragraphHtml(p, links);
    const style = first(pPr, "w:pStyle")?.attrs["w:val"] ?? "";
    const numId = first(pPr, "w:numPr");
    if (numId) {
      if (!html) continue;
      const id = first(numId.inner, "w:numId")?.attrs["w:val"] ?? "";
      blocks.push(block(numKind(id), html));
      continue;
    }
    // An empty paragraph is the space between two blocks; a page spaces its blocks itself, so it is not a block.
    if (html) blocks.push(block(STYLES[style] ?? "p", html));
  }
  if (!blocks.length) blocks.push(block("p", ""));

  const losses: DocxLoss[] = [];
  const pictures = elements(root.inner, "w:drawing").length + elements(root.inner, "w:pict").length;
  if (pictures) losses.push({ kind: "picture", count: pictures });
  const tables = elements(root.inner, "w:tbl").length;
  if (tables) losses.push({ kind: "table", count: tables });
  const notes = elements(root.inner, "w:footnoteReference").length + elements(root.inner, "w:endnoteReference").length;
  if (notes) losses.push({ kind: "footnote", count: notes });

  return { doc: { format: "page", version: 1, blocks, meta: { title: name } }, losses };
}
