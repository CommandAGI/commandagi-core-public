/**
 * COMMENTS AS REAL PDF ANNOTATIONS (ISO 32000-2 §12.5): highlight, underline, strike-out, squiggly, sticky note
 * with replies, text box (FreeText), ink, rectangle, ellipse, line and arrow, polygon and polyline, and stamps (a
 * standard name such as Approved or Draft, or an image). Each carries its author (/T), its dates (/M,
 * /CreationDate), its text (/Contents) and an appearance stream (/AP /N) drawn here, so every viewer shows it the same.
 *
 * An annotation is named by its object ("12R", as pdf.js reports it). Moving or resizing one maps its appearance
 * and its geometry (quads, ink, vertices) from the old rect to the new one; recolouring or retexting one of the kinds
 * drawn here draws its appearance again. Keys this module does not know are left alone.
 */
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRef, PDFStream, PDFString, type PDFDocument, type PDFPage } from "@cantoo/pdf-lib";
import type { Pdf, Point, Rect, Rgb } from "./document.ts";
import { editPdf, idOf, refOf, type EditOptions } from "./edit.ts";
import { Fonts } from "./unicode.ts";

export interface CommonSpec {
  /** Who wrote it (/T). */
  author?: string;
  /** The comment's text (/Contents). */
  contents?: string;
  color?: Rgb;
  /** 0..1. */
  opacity?: number;
  /** When it was made; now when absent. */
  date?: Date;
  subject?: string;
}

export type TextMarkup = "highlight" | "underline" | "strikeout" | "squiggly";
export const STAMP_NAMES = ["Approved", "Draft", "Final", "Confidential", "NotApproved", "ForComment", "AsIs", "Expired", "Experimental", "Departmental", "ForPublicRelease", "NotForPublicRelease", "Sold", "TopSecret"] as const;

export type AnnotationSpec =
  | (CommonSpec & { type: TextMarkup; /** One rect per line covered (page space), or quads of 8 numbers (UL, UR, LL, LR). */ rects?: Rect[]; quads?: number[] })
  | (CommonSpec & { type: "note"; /** The note icon's lower-left corner. */ at: Point; icon?: "Comment" | "Note" | "Help" | "Insert" | "Key" | "NewParagraph" | "Paragraph"; open?: boolean })
  | (CommonSpec & { type: "freetext"; rect: Rect; text: string; fontSize?: number; textColor?: Rgb; border?: Rgb | null; fill?: Rgb | null; align?: "left" | "center" | "right" })
  | (CommonSpec & { type: "ink"; /** Each stroke: x, y, x, y … */ strokes: number[][]; width?: number })
  | (CommonSpec & { type: "square" | "circle"; rect: Rect; width?: number; fill?: Rgb | null })
  | (CommonSpec & { type: "line"; from: Point; to: Point; width?: number; arrow?: "none" | "end" | "start" | "both" })
  | (CommonSpec & { type: "polygon" | "polyline"; /** x, y, x, y … */ points: number[]; width?: number; fill?: Rgb | null })
  | (CommonSpec & { type: "stamp"; rect: Rect; /** A standard stamp name (STAMP_NAMES) or any word; drawn as its label. */ name?: string; label?: string; image?: { bytes: Uint8Array; type: "png" | "jpeg" } });

const SUBTYPE: Record<AnnotationSpec["type"], string> = {
  highlight: "Highlight",
  underline: "Underline",
  strikeout: "StrikeOut",
  squiggly: "Squiggly",
  note: "Text",
  freetext: "FreeText",
  ink: "Ink",
  square: "Square",
  circle: "Circle",
  line: "Line",
  polygon: "Polygon",
  polyline: "PolyLine",
  stamp: "Stamp",
};

const DEFAULT_COLOR: Partial<Record<AnnotationSpec["type"], Rgb>> = {
  highlight: [1, 0.92, 0.23],
  underline: [0.13, 0.55, 0.13],
  strikeout: [0.85, 0.1, 0.1],
  squiggly: [0.85, 0.1, 0.1],
  note: [1, 0.82, 0.2],
  freetext: [0, 0, 0],
};

/** Stamps people expect in green, the warnings in red, the rest in blue. */
function stampColor(name: string): Rgb {
  if (/^(Approved|Final|ForPublicRelease|AsIs|Completed)$/i.test(name)) return [0.13, 0.5, 0.2];
  if (/^(NotApproved|Confidential|TopSecret|Expired|NotForPublicRelease|Void|Rejected)$/i.test(name)) return [0.75, 0.1, 0.1];
  return [0.15, 0.3, 0.65];
}
/** "NotForPublicRelease" → "NOT FOR PUBLIC RELEASE". */
const stampLabel = (name: string) => name.replace(/([a-z])([A-Z])/g, "$1 $2").toUpperCase();

const n = (x: number) => (Math.round(x * 1000) / 1000).toString();
const rgb = (c: Rgb, stroke: boolean) => `${n(c[0])} ${n(c[1])} ${n(c[2])} ${stroke ? "RG" : "rg"}`;

function rectsToQuads(rects: Rect[]): number[] {
  return rects.flatMap(([x0, y0, x1, y1]) => [x0, y1, x1, y1, x0, y0, x1, y0]);
}
function quadBox(q: number[], i: number): Rect {
  const xs = [q[i]!, q[i + 2]!, q[i + 4]!, q[i + 6]!], ys = [q[i + 1]!, q[i + 3]!, q[i + 5]!, q[i + 7]!];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
function bounds(xy: number[], pad = 0): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i + 1 < xy.length; i += 2) {
    x0 = Math.min(x0, xy[i]!);
    x1 = Math.max(x1, xy[i]!);
    y0 = Math.min(y0, xy[i + 1]!);
    y1 = Math.max(y1, xy[i + 1]!);
  }
  return [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
}
const union = (a: Rect, b: Rect): Rect => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** Ellipse as four Béziers (k = 0.5523). */
function ellipsePath([x0, y0, x1, y1]: Rect): string {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = (x1 - x0) / 2, ry = (y1 - y0) / 2, k = 0.5523;
  return [
    `${n(cx + rx)} ${n(cy)} m`,
    `${n(cx + rx)} ${n(cy + k * ry)} ${n(cx + k * rx)} ${n(cy + ry)} ${n(cx)} ${n(cy + ry)} c`,
    `${n(cx - k * rx)} ${n(cy + ry)} ${n(cx - rx)} ${n(cy + k * ry)} ${n(cx - rx)} ${n(cy)} c`,
    `${n(cx - rx)} ${n(cy - k * ry)} ${n(cx - k * rx)} ${n(cy - ry)} ${n(cx)} ${n(cy - ry)} c`,
    `${n(cx + k * rx)} ${n(cy - ry)} ${n(cx + rx)} ${n(cy - k * ry)} ${n(cx + rx)} ${n(cy)} c`,
  ].join("\n");
}
function arrowHead(from: Point, to: Point, size: number): string {
  const a = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const p1: Point = [to[0] - size * Math.cos(a - 0.45), to[1] - size * Math.sin(a - 0.45)];
  const p2: Point = [to[0] - size * Math.cos(a + 0.45), to[1] - size * Math.sin(a + 0.45)];
  return `${n(p1[0])} ${n(p1[1])} m ${n(to[0])} ${n(to[1])} l ${n(p2[0])} ${n(p2[1])} l S`;
}

interface Appearance {
  bbox: Rect;
  content: string;
  resources?: Record<string, unknown>;
}

/** An appearance stream registered as a form XObject. */
function appearanceRef(doc: PDFDocument, ap: Appearance): PDFRef {
  return doc.context.register(doc.context.flateStream(ap.content, { Type: "XObject", Subtype: "Form", BBox: ap.bbox, ...(ap.resources ? { Resources: ap.resources } : {}) } as never));
}

function gsResources(doc: PDFDocument, opacity: number | undefined, blend?: string): Record<string, unknown> | undefined {
  if ((opacity === undefined || opacity >= 1) && !blend) return undefined;
  const gs = doc.context.obj({ Type: "ExtGState", ...(opacity !== undefined && opacity < 1 ? { CA: opacity, ca: opacity } : {}), ...(blend ? { BM: blend } : {}) });
  return { ExtGState: { GS0: gs } };
}

/** Draw the appearance of an annotation dictionary from what it says (the kinds this module makes). */
async function drawAppearance(doc: PDFDocument, dict: PDFDict, fonts: Fonts): Promise<{ ap: Appearance; rect?: Rect } | null> {
  const sub = (dict.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText();
  const nums = (key: string) => {
    const a = dict.lookup(PDFName.of(key));
    return a instanceof PDFArray ? a.asArray().map((x) => (x as PDFNumber).asNumber()) : null;
  };
  const color = (key = "C") => {
    const c = nums(key);
    return c && c.length === 3 ? (c as Rgb) : c && c.length === 1 ? ([c[0], c[0], c[0]] as Rgb) : null;
  };
  const ca = (dict.lookup(PDFName.of("CA")) as PDFNumber | undefined)?.asNumber();
  const width = (() => {
    const bs = dict.lookup(PDFName.of("BS"));
    const w = bs instanceof PDFDict ? (bs.lookup(PDFName.of("W")) as PDFNumber | undefined)?.asNumber() : undefined;
    return w ?? 1;
  })();
  const rect = nums("Rect") as Rect | null;
  const c = color();
  switch (sub) {
    case "Highlight":
    case "Underline":
    case "StrikeOut":
    case "Squiggly": {
      const q = nums("QuadPoints");
      if (!q || !c) return null;
      let box = quadBox(q, 0);
      const ops: string[] = [rgb(c, sub !== "Highlight"), rgb(c, false)];
      for (let i = 0; i + 7 < q.length; i += 8) {
        const [x0, y0, x1, y1] = quadBox(q, i);
        box = union(box, [x0, y0, x1, y1]);
        const h = y1 - y0;
        if (sub === "Highlight") ops.push(`${n(x0)} ${n(y0)} ${n(x1 - x0)} ${n(h)} re f`);
        else if (sub === "Underline") ops.push(`${n(Math.max(0.5, h / 16))} w ${n(x0)} ${n(y0 + h / 14)} m ${n(x1)} ${n(y0 + h / 14)} l S`);
        else if (sub === "StrikeOut") ops.push(`${n(Math.max(0.5, h / 16))} w ${n(x0)} ${n(y0 + h * 0.42)} m ${n(x1)} ${n(y0 + h * 0.42)} l S`);
        else {
          const step = Math.max(1.5, h / 8), amp = step * 0.6, base = y0 + amp;
          const pts = [`${n(x0)} ${n(base)} m`];
          for (let x = x0 + step, up = true; x <= x1; x += step, up = !up) pts.push(`${n(x)} ${n(up ? base + amp : base)} l`);
          ops.push(`${n(Math.max(0.5, h / 20))} w ${pts.join(" ")} S`);
        }
      }
      const res = gsResources(doc, ca, sub === "Highlight" ? "Multiply" : undefined);
      return { ap: { bbox: box, content: `${res ? "/GS0 gs " : ""}${ops.join("\n")}`, ...(res ? { resources: res } : {}) }, rect: box };
    }
    case "Text": {
      if (!rect || !c) return null;
      const [x0, y0] = rect, w = 20, h = 18;
      // A speech bubble: the note's icon.
      const content = [rgb(c, false), "0.35 0.35 0.35 RG 0.8 w", `${n(x0 + 1)} ${n(y0 + 5)} ${n(w - 2)} ${n(h - 6)} re B`, `${n(x0 + 5)} ${n(y0 + 5)} m ${n(x0 + 4)} ${n(y0 + 1)} l ${n(x0 + 9)} ${n(y0 + 5)} l f`, "0.35 0.35 0.35 RG 0.7 w", ...[0, 1, 2].map((i) => `${n(x0 + 4)} ${n(y0 + h - 4 - i * 3)} m ${n(x0 + w - 4)} ${n(y0 + h - 4 - i * 3)} l S`)].join("\n");
      return { ap: { bbox: [x0, y0, x0 + w, y0 + h], content }, rect: [x0, y0, x0 + w, y0 + h] };
    }
    case "FreeText": {
      if (!rect) return null;
      const da = (dict.lookup(PDFName.of("DA")) as PDFString | undefined)?.decodeText() ?? "/Helv 12 Tf 0 g";
      const size = Number(/([\d.]+)\s+Tf/.exec(da)?.[1] ?? 12);
      const tc = /([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/.exec(da);
      const textColor: Rgb = tc ? [Number(tc[1]), Number(tc[2]), Number(tc[3])] : [0, 0, 0];
      const text = (dict.lookup(PDFName.of("Contents")) as PDFString | PDFHexString | undefined)?.decodeText() ?? "";
      const setter = await fonts.typeset([text], { family: "sans" }, "Helv");
      const [x0, y0, x1, y1] = rect, pad = 2;
      const q = (dict.lookup(PDFName.of("Q")) as PDFNumber | undefined)?.asNumber();
      const fill = color("IC");
      const ops: string[] = [];
      if (fill) ops.push(`${rgb(fill, false)} ${n(x0)} ${n(y0)} ${n(x1 - x0)} ${n(y1 - y0)} re f`);
      if (c && width > 0) ops.push(`${rgb(c, true)} ${n(width)} w ${n(x0 + width / 2)} ${n(y0 + width / 2)} ${n(x1 - x0 - width)} ${n(y1 - y0 - width)} re S`);
      ops.push(`${n(x0)} ${n(y0)} ${n(x1 - x0)} ${n(y1 - y0)} re W n`, "BT", rgb(textColor, false));
      const lines = setter.wrap(text, size, x1 - x0 - 2 * pad - width);
      // A paragraph that reads right to left starts at the right unless the box says otherwise.
      const align = q ?? (setter.direction(text) === "rtl" ? 2 : 0);
      let y = y1 - pad - width - size * 0.9;
      for (const line of lines) {
        const lw = setter.width(line, size);
        const x = align === 1 ? (x0 + x1 - lw) / 2 : align === 2 ? x1 - pad - width - lw : x0 + pad + width;
        ops.push(setter.show(line, size, x, y));
        y -= size * 1.2;
      }
      ops.push("ET");
      return { ap: { bbox: rect, content: ops.join("\n"), resources: { Font: setter.resources } } };
    }
    case "Ink": {
      const ink = dict.lookup(PDFName.of("InkList"));
      if (!(ink instanceof PDFArray) || !c) return null;
      const strokes = ink.asArray().map((s) => (s as PDFArray).asArray().map((x) => (x as PDFNumber).asNumber()));
      const ops = [rgb(c, true), `${n(width)} w 1 J 1 j`];
      for (const s of strokes) {
        if (s.length < 2) continue;
        ops.push(`${n(s[0]!)} ${n(s[1]!)} m`);
        if (s.length === 2) ops.push(`${n(s[0]! + 0.01)} ${n(s[1]!)} l`);
        for (let i = 2; i + 1 < s.length; i += 2) ops.push(`${n(s[i]!)} ${n(s[i + 1]!)} l`);
        ops.push("S");
      }
      const box = bounds(strokes.flat(), width);
      const res = gsResources(doc, ca);
      return { ap: { bbox: box, content: `${res ? "/GS0 gs " : ""}${ops.join("\n")}`, ...(res ? { resources: res } : {}) }, rect: box };
    }
    case "Square":
    case "Circle": {
      if (!rect) return null;
      const fill = color("IC");
      const inner: Rect = [rect[0] + width / 2, rect[1] + width / 2, rect[2] - width / 2, rect[3] - width / 2];
      const path = sub === "Square" ? `${n(inner[0])} ${n(inner[1])} ${n(inner[2] - inner[0])} ${n(inner[3] - inner[1])} re` : ellipsePath(inner);
      const paint = fill && c ? "B" : fill ? "f" : "S";
      const res = gsResources(doc, ca);
      return { ap: { bbox: rect, content: [res ? "/GS0 gs" : "", c ? rgb(c, true) : "", fill ? rgb(fill, false) : "", `${n(width)} w`, path, paint].filter(Boolean).join("\n"), ...(res ? { resources: res } : {}) } };
    }
    case "Line": {
      const l = nums("L");
      if (!l || l.length < 4 || !c) return null;
      const from: Point = [l[0]!, l[1]!], to: Point = [l[2]!, l[3]!];
      const le = dict.lookup(PDFName.of("LE"));
      const ends = le instanceof PDFArray ? le.asArray().map((x) => (x as PDFName).decodeText()) : ["None", "None"];
      const head = Math.max(6, width * 4);
      const ops = [rgb(c, true), `${n(width)} w 1 J 1 j`, `${n(from[0])} ${n(from[1])} m ${n(to[0])} ${n(to[1])} l S`];
      if (ends[1] === "OpenArrow") ops.push(arrowHead(from, to, head));
      if (ends[0] === "OpenArrow") ops.push(arrowHead(to, from, head));
      const box = bounds(l.slice(0, 4), head + width);
      return { ap: { bbox: box, content: ops.join("\n") }, rect: box };
    }
    case "Polygon":
    case "PolyLine": {
      const v = nums("Vertices");
      if (!v || v.length < 4 || !c) return null;
      const fill = color("IC");
      const ops = [rgb(c, true), fill ? rgb(fill, false) : "", `${n(width)} w 1 j`, `${n(v[0]!)} ${n(v[1]!)} m`];
      for (let i = 2; i + 1 < v.length; i += 2) ops.push(`${n(v[i]!)} ${n(v[i + 1]!)} l`);
      ops.push(sub === "Polygon" ? (fill ? "b" : "s") : "S");
      const box = bounds(v, width);
      return { ap: { bbox: box, content: ops.filter(Boolean).join("\n") }, rect: box };
    }
    default:
      return null;
  }
}

async function stampAppearance(doc: PDFDocument, rect: Rect, name: string, label: string | undefined, image: { bytes: Uint8Array; type: "png" | "jpeg" } | undefined, fonts: Fonts, opacity?: number): Promise<Appearance> {
  const [x0, y0, x1, y1] = rect, w = x1 - x0, h = y1 - y0;
  if (image) {
    const img = image.type === "png" ? await doc.embedPng(image.bytes) : await doc.embedJpg(image.bytes);
    // Keep the image's proportions inside the rect.
    const s = Math.min(w / img.width, h / img.height), iw = img.width * s, ih = img.height * s;
    const res = gsResources(doc, opacity) ?? {};
    return { bbox: rect, content: `${opacity !== undefined && opacity < 1 ? "/GS0 gs " : ""}q ${n(iw)} 0 0 ${n(ih)} ${n(x0 + (w - iw) / 2)} ${n(y0 + (h - ih) / 2)} cm /Im0 Do Q`, resources: { ...res, XObject: { Im0: img.ref } } };
  }
  const text = label ?? stampLabel(name);
  const setter = await fonts.typeset([text], { family: "sans", bold: true }, "HelvB");
  const col = stampColor(name);
  const bw = Math.max(1.5, h / 14);
  let size = h * 0.5;
  const tw = setter.width(text, size);
  if (tw > w - 4 * bw) size *= (w - 4 * bw) / tw;
  const r = Math.min(h / 4, 8);
  const ix0 = x0 + bw / 2, iy0 = y0 + bw / 2, ix1 = x1 - bw / 2, iy1 = y1 - bw / 2;
  const rounded = [
    `${n(ix0 + r)} ${n(iy0)} m`,
    `${n(ix1 - r)} ${n(iy0)} l ${n(ix1)} ${n(iy0)} ${n(ix1)} ${n(iy0 + r)} v`,
    `${n(ix1)} ${n(iy1 - r)} l ${n(ix1)} ${n(iy1)} ${n(ix1 - r)} ${n(iy1)} v`,
    `${n(ix0 + r)} ${n(iy1)} l ${n(ix0)} ${n(iy1)} ${n(ix0)} ${n(iy1 - r)} v`,
    `${n(ix0)} ${n(iy0 + r)} l ${n(ix0)} ${n(iy0)} ${n(ix0 + r)} ${n(iy0)} v h`,
  ].join(" ");
  const res = gsResources(doc, opacity ?? 0.9) ?? {};
  const tx = x0 + (w - setter.width(text, size)) / 2, ty = y0 + (h - size * 0.72) / 2;
  return {
    bbox: rect,
    content: ["/GS0 gs", rgb(col, true), rgb(col, false), `${n(bw)} w`, rounded, "S", "BT", setter.show(text, size, tx, ty), "ET"].join("\n"),
    resources: { ...res, Font: setter.resources },
  };
}

function pageAt(doc: PDFDocument, index: number): PDFPage {
  const pages = doc.getPages();
  const p = pages[index];
  if (!p) throw new RangeError(`page ${index + 1} is not in this document (it has ${pages.length})`);
  return p;
}

function addToPage(doc: PDFDocument, page: PDFPage, ref: PDFRef): void {
  const annots = page.node.lookup(PDFName.of("Annots"));
  if (annots instanceof PDFArray) annots.push(ref);
  else page.node.set(PDFName.of("Annots"), doc.context.obj([ref]));
}

function setAppearance(doc: PDFDocument, dict: PDFDict, ap: Appearance): void {
  dict.set(PDFName.of("AP"), doc.context.obj({ N: appearanceRef(doc, ap) }));
}

/** Make an annotation dictionary on page `index`; returns its ref. */
async function makeAnnotation(doc: PDFDocument, index: number, spec: AnnotationSpec, fonts: Fonts): Promise<PDFRef> {
  const page = pageAt(doc, index);
  const date = PDFString.fromDate(spec.date ?? new Date());
  const color = spec.color ?? (spec.type === "stamp" ? stampColor(spec.name ?? "Approved") : DEFAULT_COLOR[spec.type]) ?? [0.85, 0.1, 0.1];
  const base: Record<string, unknown> = {
    Type: "Annot",
    Subtype: SUBTYPE[spec.type],
    // Print: a comment prints as it shows.
    F: 4,
    M: date,
    CreationDate: date,
    C: color,
    ...(spec.author !== undefined ? { T: PDFHexString.fromText(spec.author) } : {}),
    ...(spec.subject !== undefined ? { Subj: PDFHexString.fromText(spec.subject) } : {}),
    ...(spec.opacity !== undefined && spec.opacity < 1 ? { CA: spec.opacity } : {}),
  };
  let rect: Rect;
  const contents = spec.type === "freetext" ? spec.text : spec.contents;
  if (contents !== undefined) base.Contents = PDFHexString.fromText(contents);
  switch (spec.type) {
    case "highlight":
    case "underline":
    case "strikeout":
    case "squiggly": {
      const quads = spec.quads ?? rectsToQuads(spec.rects ?? []);
      if (!quads.length || quads.length % 8) throw new Error(`a ${spec.type} needs the rects (or quads of 8 numbers) of the text it marks`);
      base.QuadPoints = quads;
      rect = bounds(quads);
      break;
    }
    case "note":
      rect = [spec.at[0], spec.at[1], spec.at[0] + 20, spec.at[1] + 18];
      base.Name = spec.icon ?? "Comment";
      if (spec.open) base.Open = true;
      // NoZoom and NoRotate: a note's icon keeps its size.
      base.F = 4 | 8 | 16;
      break;
    case "freetext": {
      rect = spec.rect;
      const size = spec.fontSize ?? 12, tc = spec.textColor ?? [0, 0, 0];
      base.DA = PDFString.of(`/Helv ${n(size)} Tf ${n(tc[0])} ${n(tc[1])} ${n(tc[2])} rg`);
      base.Q = spec.align === "center" ? 1 : spec.align === "right" ? 2 : 0;
      if (spec.border === null) base.BS = { W: 0 };
      else {
        base.C = spec.border ?? spec.color ?? [0, 0, 0];
        base.BS = { W: 1 };
      }
      if (spec.fill) base.IC = spec.fill;
      break;
    }
    case "ink": {
      const strokes = spec.strokes.filter((s) => s.length >= 2);
      if (!strokes.length) throw new Error("ink needs at least one stroke of x, y points");
      base.InkList = strokes;
      base.BS = { W: spec.width ?? 2 };
      rect = bounds(strokes.flat(), spec.width ?? 2);
      break;
    }
    case "square":
    case "circle":
      rect = spec.rect;
      base.BS = { W: spec.width ?? 2 };
      if (spec.fill) base.IC = spec.fill;
      break;
    case "line": {
      base.L = [...spec.from, ...spec.to];
      const a = spec.arrow ?? "none";
      base.LE = [a === "start" || a === "both" ? "OpenArrow" : "None", a === "end" || a === "both" ? "OpenArrow" : "None"];
      base.BS = { W: spec.width ?? 2 };
      rect = bounds([...spec.from, ...spec.to], Math.max(6, (spec.width ?? 2) * 4));
      break;
    }
    case "polygon":
    case "polyline":
      if (spec.points.length < 4 || spec.points.length % 2) throw new Error(`a ${spec.type} needs at least two x, y points`);
      base.Vertices = spec.points;
      base.BS = { W: spec.width ?? 2 };
      if (spec.fill) base.IC = spec.fill;
      rect = bounds(spec.points, spec.width ?? 2);
      break;
    case "stamp":
      rect = spec.rect;
      base.Name = spec.image ? "Image" : (spec.name ?? "Approved");
      break;
  }
  base.Rect = rect;
  base.P = page.ref;
  const dict = doc.context.obj(base as never) as unknown as PDFDict;
  if (spec.type === "stamp") setAppearance(doc, dict, await stampAppearance(doc, rect, spec.name ?? "Approved", spec.label, spec.image, fonts, spec.opacity));
  else {
    const drawn = await drawAppearance(doc, dict, fonts);
    if (drawn) {
      setAppearance(doc, dict, drawn.ap);
      if (drawn.rect) dict.set(PDFName.of("Rect"), doc.context.obj(drawn.rect));
    }
  }
  const ref = doc.context.register(dict);
  addToPage(doc, page, ref);
  return ref;
}

/** Add one annotation to page `page` (0-based). Returns the new version and the annotation's id. */
export async function annotate(pdf: Pdf, page: number, spec: AnnotationSpec, opts: EditOptions = {}): Promise<{ pdf: Pdf; id: string }> {
  const r = await editPdf(pdf, async (doc) => idOf(await makeAnnotation(doc, page, spec, new Fonts(doc))), { needs: "annotating", ...opts });
  return { pdf: r.pdf, id: r.result };
}

/** Add many annotations in one version (one undo step): `[page, spec]` pairs. */
export async function annotateMany(pdf: Pdf, items: [number, AnnotationSpec][], opts: EditOptions = {}): Promise<{ pdf: Pdf; ids: string[] }> {
  const r = await editPdf(
    pdf,
    async (doc) => {
      const fonts = new Fonts(doc);
      const ids: string[] = [];
      for (const [page, spec] of items) ids.push(idOf(await makeAnnotation(doc, page, spec, fonts)));
      return ids;
    },
    { needs: "annotating", ...opts },
  );
  return { pdf: r.pdf, ids: r.result };
}

/** A review state a reply sets on its thread (/StateModel /Review): "Completed" is what viewers call resolved. */
export type ReviewState = "Accepted" | "Rejected" | "Cancelled" | "Completed" | "None";

/**
 * Reply to a comment: a note in its thread (/IRT, /RT /R), which viewers list under it rather than draw on the page.
 * With `state`, the reply also sets the thread's review state (resolving it is "Completed").
 */
export async function reply(pdf: Pdf, to: string, text: string, opts: { author?: string; date?: Date; state?: ReviewState } & EditOptions = {}): Promise<{ pdf: Pdf; id: string }> {
  const r = await editPdf(
    pdf,
    (doc) => {
      const parentRef = refOf(to);
      const parent = doc.context.lookup(parentRef);
      if (!(parent instanceof PDFDict)) throw new Error(`${to} is not an annotation of this document`);
      const pageRef = parent.get(PDFName.of("P"));
      const page = doc.getPages().find((p) => p.ref === pageRef || (pageRef instanceof PDFRef && p.ref.objectNumber === pageRef.objectNumber)) ?? doc.getPages().find((p) => (p.node.lookup(PDFName.of("Annots")) as PDFArray | undefined)?.asArray().some((a) => a instanceof PDFRef && a.objectNumber === parentRef.objectNumber));
      if (!page) throw new Error(`${to} is on no page`);
      const date = PDFString.fromDate(opts.date ?? new Date());
      const rect = parent.lookup(PDFName.of("Rect"));
      const dict = doc.context.obj({
        Type: "Annot",
        Subtype: "Text",
        Rect: rect instanceof PDFArray ? rect : [0, 0, 0, 0],
        Contents: PDFHexString.fromText(text),
        ...(opts.author !== undefined ? { T: PDFHexString.fromText(opts.author) } : {}),
        M: date,
        CreationDate: date,
        IRT: parentRef,
        RT: "R",
        Name: "Comment",
        ...(opts.state ? { StateModel: PDFString.of("Review"), State: PDFString.of(opts.state) } : {}),
        // NoView: a reply lives in its thread, not as a second icon on the page.
        F: 4 | 32,
        P: page.ref,
      });
      const ref = doc.context.register(dict);
      addToPage(doc, page, ref);
      return idOf(ref);
    },
    { needs: "annotating", ...opts },
  );
  return { pdf: r.pdf, id: r.result };
}

export interface AnnotationChange {
  contents?: string;
  author?: string;
  color?: Rgb;
  opacity?: number;
  /** Move or resize: the new rect. Geometry and appearance are mapped from the old rect. */
  rect?: Rect;
}

/** Change a comment: its text, author, colour, opacity or place. */
export async function updateAnnotation(pdf: Pdf, id: string, change: AnnotationChange, opts: EditOptions = {}): Promise<Pdf> {
  return (
    await editPdf(
      pdf,
      async (doc) => {
        const dict = doc.context.lookup(refOf(id));
        if (!(dict instanceof PDFDict)) throw new Error(`${id} is not an annotation of this document`);
        const fonts = new Fonts(doc);
        if (change.contents !== undefined) dict.set(PDFName.of("Contents"), PDFHexString.fromText(change.contents));
        if (change.author !== undefined) dict.set(PDFName.of("T"), PDFHexString.fromText(change.author));
        if (change.color) dict.set(PDFName.of("C"), doc.context.obj(change.color));
        if (change.opacity !== undefined) dict.set(PDFName.of("CA"), PDFNumber.of(change.opacity));
        dict.set(PDFName.of("M"), PDFString.fromDate(new Date()));
        if (change.rect) moveAnnotation(doc, dict, change.rect);
        const redraw = change.color || change.opacity !== undefined || (change.contents !== undefined && (dict.lookup(PDFName.of("Subtype")) as PDFName).decodeText() === "FreeText");
        if (redraw) {
          const drawn = await drawAppearance(doc, dict, fonts);
          if (drawn) {
            setAppearance(doc, dict, drawn.ap);
            if (drawn.rect) dict.set(PDFName.of("Rect"), doc.context.obj(drawn.rect));
          }
        }
      },
      { needs: "annotating", ...opts },
    )
  ).pdf;
}

/** Map an annotation from its rect to `to`: its rect, its geometry, and (by the appearance's matrix) its appearance. */
function moveAnnotation(doc: PDFDocument, dict: PDFDict, to: Rect): void {
  const old = (dict.lookup(PDFName.of("Rect")) as PDFArray).asArray().map((x) => (x as PDFNumber).asNumber()) as Rect;
  const fx = old[2] - old[0] ? (to[2] - to[0]) / (old[2] - old[0]) : 1, fy = old[3] - old[1] ? (to[3] - to[1]) / (old[3] - old[1]) : 1;
  const map = (xy: number[]) => xy.map((v, i) => (i % 2 ? to[1] + (v - old[1]) * fy : to[0] + (v - old[0]) * fx));
  for (const key of ["QuadPoints", "Vertices", "L", "CL"]) {
    const a = dict.lookup(PDFName.of(key));
    if (a instanceof PDFArray) dict.set(PDFName.of(key), doc.context.obj(map(a.asArray().map((x) => (x as PDFNumber).asNumber()))));
  }
  const ink = dict.lookup(PDFName.of("InkList"));
  if (ink instanceof PDFArray) dict.set(PDFName.of("InkList"), doc.context.obj(ink.asArray().map((s) => map((s as PDFArray).asArray().map((x) => (x as PDFNumber).asNumber())))));
  dict.set(PDFName.of("Rect"), doc.context.obj(to));
}

/** Delete comments (and their replies and pop-ups). */
export async function deleteAnnotations(pdf: Pdf, ids: string[], opts: EditOptions = {}): Promise<Pdf> {
  return (
    await editPdf(
      pdf,
      (doc) => {
        const gone = new Set(ids.map((id) => refOf(id).objectNumber));
        // Replies to a removed comment go with it, and their replies after them.
        let grew = true;
        while (grew) {
          grew = false;
          for (const page of doc.getPages()) {
            const annots = page.node.lookup(PDFName.of("Annots"));
            if (!(annots instanceof PDFArray)) continue;
            for (const a of annots.asArray()) {
              if (!(a instanceof PDFRef) || gone.has(a.objectNumber)) continue;
              const d = doc.context.lookup(a);
              const irt = d instanceof PDFDict ? d.get(PDFName.of("IRT")) : undefined;
              const parent = d instanceof PDFDict ? d.get(PDFName.of("Parent")) : undefined;
              const sub = d instanceof PDFDict ? (d.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText() : undefined;
              if ((irt instanceof PDFRef && gone.has(irt.objectNumber)) || (sub === "Popup" && parent instanceof PDFRef && gone.has(parent.objectNumber))) {
                gone.add(a.objectNumber);
                grew = true;
              }
            }
          }
        }
        let found = 0;
        for (const page of doc.getPages()) {
          const annots = page.node.lookup(PDFName.of("Annots"));
          if (!(annots instanceof PDFArray)) continue;
          const keep = annots.asArray().filter((a) => !(a instanceof PDFRef && gone.has(a.objectNumber)));
          found += annots.size() - keep.length;
          if (keep.length !== annots.size()) page.node.set(PDFName.of("Annots"), doc.context.obj(keep));
        }
        if (!found) throw new Error(`${ids.join(", ")}: no such annotation in this document`);
        for (const num of gone) doc.context.delete(PDFRef.of(num));
      },
      { needs: "annotating", ...opts },
    )
  ).pdf;
}

/** The appearance of an annotation as page content: for flattening (print-ready export, signatures placed for good). */
export function appearanceStreamOf(doc: PDFDocument, dict: PDFDict): PDFStream | null {
  const ap = dict.lookup(PDFName.of("AP"));
  if (!(ap instanceof PDFDict)) return null;
  let normal = ap.lookup(PDFName.of("N"));
  if (normal instanceof PDFDict && !(normal instanceof PDFStream)) {
    const as = dict.lookup(PDFName.of("AS"));
    normal = as instanceof PDFName ? normal.lookup(as) : undefined;
  }
  return normal instanceof PDFStream ? normal : null;
}

export { Fonts, makeAnnotation, stampAppearance, appearanceRef, addToPage, pageAt };
