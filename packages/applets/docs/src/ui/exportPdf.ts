// The page as a PDF, from the sheets as laid out (one pagination: the editor's). The rows are laid out at zoom 1 in
// the same column the editor uses (PrintSheets), so each word, rule, bullet and picture is drawn where it was
// measured: on the sheet it is on, at its place on that sheet. A word inside an absolute link is also a PDF link
// over the word's box. The PDF engine writes the pages (`@commandagi/app-pdf/compose`).

import { composePdf, type ComposeItem, type ComposePage, type Face, type Rgb } from "@commandagi/app-pdf/compose";

/** CSS px to PDF points (96 to 72 per inch). */
const PT = 0.75;

/**
 * The file of a laid-out page. The editor's export and the agents' export (`doc_export`, whose headless browser lays
 * the page out with the same PrintSheets) both write it here: one composer, so the same layout gives the same file.
 */
export function pdfOfLayout(pages: readonly ComposePage[], title: string): Promise<Uint8Array> {
  return composePdf(pages, { title });
}

/**
 * The URL a PDF link opens: an absolute http, https or mailto href. A relative href or an anchor names something only
 * inside the page or the folder, which a PDF has no path for, so it gives "" and the word stays text.
 */
export function linkTarget(href: string | null | undefined): string {
  return href && /^(https?|mailto):/i.test(href) ? href : "";
}

export interface SheetGeometry {
  width: number;
  height: number;
  margin: number;
  /** The ground between two sheets (the column runs over it). */
  between: number;
  pages: number;
}

/** A CSS colour as RGB from 0 to 1 and its alpha. */
function parseColor(css: string): { rgb: Rgb; a: number } | null {
  const m = /rgba?\(([^)]+)\)/.exec(css);
  if (!m) return null;
  const [r, g, b, a = "1"] = m[1]!.split(/[\s,/]+/).filter(Boolean);
  const alpha = Number(a);
  return alpha > 0 ? { rgb: [Number(r) / 255, Number(g) / 255, Number(b) / 255], a: alpha } : null;
}

function faceOf(family: string): Face {
  const first = family.split(",")[0]!.toLowerCase();
  if (/mono|courier|menlo|consolas/.test(first)) return "mono";
  return /serif|georgia|times|iowan/.test(first) && !/sans/.test(first) ? "serif" : "sans";
}

/** Whether an element or one of its ancestors up to `root` draws a line through or under its text. */
function decorations(el: Element, root: Element): { underline: boolean; strike: boolean } {
  let underline = false, strike = false;
  for (let e: Element | null = el; e && e !== root.parentElement; e = e.parentElement) {
    const d = getComputedStyle(e).textDecorationLine;
    underline ||= d.includes("underline");
    strike ||= d.includes("line-through");
  }
  return { underline, strike };
}

async function pictureBytes(img: HTMLImageElement): Promise<Uint8Array | null> {
  try {
    const bytes = new Uint8Array(await (await fetch(img.currentSrc || img.src)).arrayBuffer());
    const png = bytes[0] === 0x89 && bytes[1] === 0x50, jpg = bytes[0] === 0xff && bytes[1] === 0xd8;
    if (png || jpg) return bytes;
  } catch {
    // Drawn from the element below.
  }
  if (!img.naturalWidth) return null;
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext("2d")!.drawImage(img, 0, 0);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

/**
 * The pages of the column `column` (its top left is the first sheet's content corner), drawn as `geometry` says.
 * Anything at a place between two sheets (a split block's gap) is not drawn.
 */
export async function sheetsToPages(column: HTMLElement, geometry: SheetGeometry): Promise<ComposePage[]> {
  const { width, height, margin, between, pages: count } = geometry;
  const pitch = height + between;
  const origin = column.getBoundingClientRect();
  const pages: ComposePage[] = Array.from({ length: count }, () => ({ width: width * PT, height: height * PT, items: [] as ComposeItem[] }));
  /** A column point (client px) as its sheet and the place on it, in points. */
  const at = (x: number, y: number) => {
    const py = y - origin.top + margin;
    const p = Math.max(0, Math.min(count - 1, Math.floor(py / pitch)));
    return { page: pages[p]!, x: (x - origin.left + margin) * PT, y: (py - p * pitch) * PT, p };
  };
  /** A box clipped to each sheet's content (a split block's box runs over the gap), as rects on their pages. */
  const boxes = (r: DOMRect) => {
    const out: { page: ComposePage; x: number; y: number; w: number; h: number }[] = [];
    const top = r.top - origin.top + margin, bottom = r.bottom - origin.top + margin;
    for (let p = Math.floor(top / pitch); p <= Math.floor(bottom / pitch) && p < count; p++) {
      if (p < 0) continue;
      const from = Math.max(top, p * pitch + margin), to = Math.min(bottom, p * pitch + height - margin);
      if (to - from < 0.5) continue;
      out.push({ page: pages[p]!, x: (r.left - origin.left + margin) * PT, y: (from - p * pitch) * PT, w: r.width * PT, h: (to - from) * PT });
    }
    return out;
  };

  // Paint first (backgrounds, borders, pictures), then the text over it.
  for (const el of column.querySelectorAll<HTMLElement>("*")) {
    if (el.closest("[data-page-gap]")) continue;
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || s.display === "none") continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (el instanceof HTMLImageElement) {
      const bytes = await pictureBytes(el);
      const a = at(r.left, r.top);
      if (bytes) a.page.items.push({ kind: "image", x: a.x, y: a.y, w: r.width * PT, h: r.height * PT, bytes });
      continue;
    }
    const fill = parseColor(s.backgroundColor);
    const round = parseFloat(s.borderTopLeftRadius) >= Math.min(r.width, r.height) / 2 - 0.5;
    if (fill) for (const { page, ...b } of boxes(r)) page.items.push({ kind: "rect", ...b, fill: fill.rgb, ellipse: round && r.width < 24 });
    const sides = [
      ["Top", r.left, r.top, r.right, r.top],
      ["Bottom", r.left, r.bottom, r.right, r.bottom],
      ["Left", r.left, r.top, r.left, r.bottom],
      ["Right", r.right, r.top, r.right, r.bottom],
    ] as const;
    const all = sides.every(([side]) => parseFloat(s.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0);
    const border = parseColor(s.borderTopColor);
    if (all && border && s.borderTopStyle !== "none") {
      for (const { page, ...b } of boxes(r)) page.items.push({ kind: "rect", ...b, stroke: border.rgb, lineWidth: parseFloat(s.borderTopWidth) * PT });
      continue;
    }
    for (const [side, x1, y1, x2, y2] of sides) {
      const w = parseFloat(s.getPropertyValue(`border-${side.toLowerCase()}-width`));
      const c = parseColor(s.getPropertyValue(`border-${side.toLowerCase()}-color`));
      if (!(w > 0) || !c || s.getPropertyValue(`border-${side.toLowerCase()}-style`) === "none") continue;
      if (y1 === y2) {
        const a = at(x1, y1), b = at(x2, y2);
        a.page.items.push({ kind: "line", x1: a.x, y1: a.y, x2: b.x, y2: a.y, color: c.rgb, width: w * PT });
      } else for (const b of boxes(new DOMRect(x1, y1, 0, y2 - y1))) b.page.items.push({ kind: "line", x1: b.x, y1: b.y, x2: b.x, y2: b.y + b.h, color: c.rgb, width: w * PT });
    }
  }

  // Text, a word at a time where it was laid out.
  const range = document.createRange();
  const walk = document.createTreeWalker(column, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode() as Text | null; n; n = walk.nextNode() as Text | null) {
    const el = n.parentElement;
    if (!el || el.closest("[data-page-gap]") || !n.data.trim()) continue;
    const s = getComputedStyle(el);
    const size = parseFloat(s.fontSize);
    const style = { face: faceOf(s.fontFamily), bold: Number(s.fontWeight) >= 600, italic: s.fontStyle === "italic" || s.fontStyle.startsWith("oblique"), color: parseColor(s.color)?.rgb ?? ([0, 0, 0] as Rgb) };
    const deco = decorations(el, column);
    // A link word opens its target in the PDF; a relative or anchor href names nothing a PDF can open, so it stays
    // text (and its page's own place is the editor's, not the file's).
    const link = linkTarget(el.closest("a[href]")?.getAttribute("href"));
    for (const m of n.data.matchAll(/\S+/g)) {
      range.setStart(n, m.index!);
      range.setEnd(n, m.index! + m[0].length);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      // A word broken over two lines is drawn a character at a time.
      const parts = rects.length <= 1 ? [{ text: m[0], r: rects[0] ?? range.getBoundingClientRect() }] : [...m[0]].map((ch, k) => {
        range.setStart(n!, m.index! + k);
        range.setEnd(n!, m.index! + k + 1);
        return { text: ch, r: range.getBoundingClientRect() };
      });
      for (const { text, r } of parts) {
        const baseline = r.bottom - 0.22 * size;
        const a = at(r.left, baseline);
        a.page.items.push({ kind: "text", x: a.x, y: a.y, size: size * PT, text, ...style });
        if (deco.underline) a.page.items.push({ kind: "line", x1: a.x, y1: a.y + 1.5 * PT, x2: a.x + r.width * PT, y2: a.y + 1.5 * PT, color: style.color, width: 0.75 * PT });
        if (deco.strike) a.page.items.push({ kind: "line", x1: a.x, y1: a.y - 0.3 * size * PT, x2: a.x + r.width * PT, y2: a.y - 0.3 * size * PT, color: style.color, width: 0.75 * PT });
        if (link) {
          const box = at(r.left, r.top);
          box.page.items.push({ kind: "link", x: box.x, y: box.y, w: r.width * PT, h: r.height * PT, url: link });
        }
      }
    }
  }
  return pages;
}
