// A .PPTX READ INTO A DECK — a PowerPoint presentation opened in the decks editor (docs/formats.md, the imports paragraph of § code as the source of truth: a workbook, a page and a deck in code).
//
// A `.pptx` is a ZIP. `ppt/presentation.xml` says the slide size (`p:sldSz`, in EMU: 914400 to the inch) and the
// order of the slides, by relationship id; `ppt/_rels/presentation.xml.rels` maps each id to `slides/slideN.xml`;
// each slide's `p:spTree` holds shapes (`p:sp`), each with a box (`a:xfrm`'s `a:off`/`a:ext`) and a text frame
// (`p:txBody`: paragraphs `a:p` of runs `a:r`, their size in hundredths of a point). That is a deck: slides of boxes
// holding rich text. So this reader maps exactly that and REPORTS what a deck element has no place for — a picture, a
// chart, a table, a shape's fill — rather than inventing one. `losses` is shown to the person who opened the file.
//
// PURE given bytes: the ZIP is opened here (`fflate`), the parts are read with `@commandagi/document/office/ooxml`.

import { strFromU8, unzipSync } from "fflate";
import { elements, first, textOf, type XmlElement } from "@commandagi/document/office/ooxml";
import { DECK_NODE, type DeckGraph } from "./types";
import { addElement, addSlide, createDeck, STOCK_LAYOUT, textElement } from "./document";
import type { RichText, TextParagraph, TextRun } from "./richtext";
import { richTextFromPlain } from "./richtext";

/** What a deck element has no place for: counted, so the editor says it in the reader's language. */
export interface PptxLoss {
  kind: "picture" | "chart" | "mixedSizes" | "group";
  count: number;
}

/** What a `.pptx` became: the deck, and what the deck's elements could not hold. */
export interface PptxImport {
  graph: DeckGraph;
  losses: PptxLoss[];
}

/** English Metric Units to a slide unit (CSS px): 914400 to the inch, 96 px to the inch. */
const EMU = 9525;
const px = (emu: number) => Math.round((emu / EMU) * 100) / 100;
/** A run's size: hundredths of a point (in 96-dpi px). */
const sizePx = (hundredths: number) => Math.round(((hundredths / 100) * 96) / 72);

/** A run's marks, from `<a:rPr b="1" i="1" u="sng">`. */
function runOf(run: XmlElement): TextRun | null {
  const text = elements(run.inner, "a:t")
    .map((t) => textOf(t.inner))
    .join("");
  if (!text) return null;
  const rPr = first(run.inner, "a:rPr");
  const on = (name: string) => {
    const v = rPr?.attrs[name];
    return v !== undefined && v !== "0" && v !== "false";
  };
  // A run's own SIZE is not the run's in code yet (a text element has one size); it is read for the element.
  return {
    text,
    ...(on("b") ? { bold: true } : {}),
    ...(on("i") ? { italic: true } : {}),
    ...(rPr?.attrs.u && rPr.attrs.u !== "none" ? { underline: true } : {}),
    ...(on("strike") ? { strike: true } : {}),
  };
}

const ALIGN: Record<string, "left" | "center" | "right" | "justify"> = { l: "left", ctr: "center", r: "right", just: "justify" };

/** A text frame's paragraphs: each `a:p`'s runs and bullet; its alignment is the ELEMENT's (a deck has one per box). */
function richTextOf(txBody: string): { text: RichText; fontSizePx?: number; sizes: Set<number>; align?: "left" | "center" | "right" | "justify" } {
  const paragraphs: TextParagraph[] = [];
  const sizes = new Set<number>();
  let align: "left" | "center" | "right" | "justify" | undefined;
  for (const a of elements(txBody, "a:p")) {
    const runs = elements(a.inner, "a:r")
      .map(runOf)
      .filter((r): r is TextRun => !!r);
    const pPr = first(a.inner, "a:pPr");
    align ??= ALIGN[pPr?.attrs.algn ?? ""];
    const bullet = pPr?.inner.includes("<a:buAutoNum") ? "number" : pPr?.inner.includes("<a:buChar") ? "disc" : undefined;
    paragraphs.push({ runs, ...(bullet ? { bullet, listLevel: 1 } : {}) });
    for (const r of elements(a.inner, "a:r")) {
      const sz = Number(first(r.inner, "a:rPr")?.attrs.sz);
      if (Number.isFinite(sz) && sz > 0) sizes.add(sizePx(sz));
    }
  }
  const fontSizePx = sizes.values().next().value;
  return { text: paragraphs.length ? { paragraphs } : richTextFromPlain(""), ...(fontSizePx !== undefined ? { fontSizePx } : {}), sizes, align };
}

/** The box a shape sits in, clipped to the slide (a shape hung off its slide is not part of what is shown). */
function boxOf(sp: string, size: { width: number; height: number }): { x: number; y: number; w: number; h: number } {
  const xfrm = first(sp, "a:xfrm")?.inner ?? "";
  const off = first(xfrm, "a:off");
  const ext = first(xfrm, "a:ext");
  const x = px(Number(off?.attrs.x ?? 0));
  const y = px(Number(off?.attrs.y ?? 0));
  const w = px(Number(ext?.attrs.cx ?? 0));
  const h = px(Number(ext?.attrs.cy ?? 0));
  const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max));
  return { x: clamp(x, size.width), y: clamp(y, size.height), w: Math.max(1, Math.min(w, size.width - clamp(x, size.width))), h: Math.max(1, Math.min(h, size.height - clamp(y, size.height))) };
}

/** A `.pptx`'s bytes as the deck the decks editor shows, and what it could not carry. */
export function pptxToDeck(bytes: Uint8Array, name: string): PptxImport {
  const pkg = new Map<string, string>();
  for (const [path, data] of Object.entries(unzipSync(bytes))) pkg.set(path, strFromU8(data));
  const presentation = pkg.get("ppt/presentation.xml");
  if (!presentation) throw new Error(`${name}.pptx holds no ppt/presentation.xml: it is not a PowerPoint file`);
  const sldSz = first(presentation, "p:sldSz");
  const size = {
    width: px(Number(sldSz?.attrs.cx ?? 12192000)),
    height: px(Number(sldSz?.attrs.cy ?? 6858000)),
  };
  // The slide order and part of each: `p:sldId`'s `r:id` → the rels Target, resolved under `ppt/`.
  const rels = new Map<string, string>();
  for (const rel of elements(pkg.get("ppt/_rels/presentation.xml.rels") ?? "", "Relationship"))
    if (rel.attrs.Id && rel.attrs.Target) rels.set(rel.attrs.Id, `ppt/${rel.attrs.Target.replace(/^\.?\//, "")}`);
  const slideParts = elements(presentation, "p:sldId")
    .map((s) => rels.get(s.attrs["r:id"] ?? ""))
    .filter((p): p is string => !!p);

  let graph = createDeck({ name, width: size.width, height: size.height, dpi: 96 });
  const losses: PptxLoss[] = [];
  const lost = (kind: PptxLoss["kind"], count: number) => {
    if (count) losses.push({ kind, count });
  };

  let pictures = 0;
  let graphs = 0;
  let tables = 0;
  let mixedSizes = 0;
  let groups = 0;
  for (const part of slideParts) {
    const slide = pkg.get(part) ?? "";
    const { graph: withSlide, slideId } = addSlide(graph, { layout: STOCK_LAYOUT.blank });
    graph = withSlide;
    const tree = first(slide, "p:spTree")?.inner ?? slide;
    for (const sp of elements(tree, "p:sp")) {
      const { text, fontSizePx, sizes, align } = richTextOf(first(sp.inner, "p:txBody")?.inner ?? "");
      if (!text.paragraphs.some((p) => p.runs.length)) continue;
      if (sizes.size > 1) mixedSizes++;
      const params = textElement(text, {
        box: boxOf(sp.inner, size),
        align: align ?? "left",
        color: "theme:text",
        ...(fontSizePx !== undefined ? { fontSizePx } : {}),
      });
      graph = addElement(graph, slideId, DECK_NODE.text, params).graph;
    }
    // A group's shapes are placed in the group's own frame: read as slide boxes they land elsewhere.
    for (const g of elements(tree, "p:grpSp")) if (elements(g.inner, "p:sp").length) groups++;
    pictures += elements(tree, "p:pic").length;
    graphs += elements(tree, "p:graphicFrame").length;
    tables += elements(tree, "a:tbl").length;
  }
  lost("picture", pictures);
  lost("chart", graphs + tables);
  lost("mixedSizes", mixedSizes);
  lost("group", groups);

  return { graph, losses };
}
