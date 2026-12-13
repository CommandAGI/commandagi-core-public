/**
 * REDACTION THAT REMOVES (not a black box over the content). Each mark is a rect on a page. Applying the marks
 * rewrites every content stream that draws under them, then the whole file is rewritten without the previous content:
 *
 *   text      each glyph whose box (its advance, from its font's descent to its ascent) touches a mark is removed
 *             from the string that shows it; a kerning number of the same width takes its place, so the rest of the
 *             line keeps its position. A string in a font whose codes or widths cannot be read here (an embedded
 *             CMap that is not Identity, vertical writing) is removed whole when it may reach a mark. Invisible text
 *             (an OCR layer) is removed the same way. Marked content around a removed glyph loses its /ActualText,
 *             /Alt and /E, in the content stream and in the structure tree.
 *   images    an image wholly under a mark is removed; one partly under it is written again with the covered pixels
 *             set to one value (and its soft mask, too), so the covered pixels are gone from the file. An image this
 *             module cannot decode (JPEG 2000, JBIG2, CCITT, other bit depths) is removed whole. An inline image
 *             that touches a mark is removed whole.
 *   vectors   a path that touches a mark is cut: its filled area minus the mark is filled, and its stroke is cut
 *             where it passes the mark (widened by half the line width). Curves are flattened where a path is cut.
 *             A shading (sh) whose clip touches a mark is removed whole.
 *   forms     a form XObject that draws under a mark is copied and its copy redacted the same way (other pages that
 *             use the form keep theirs).
 *   comments  annotations (comments, links, form field widgets) whose rect touches a mark are removed, and a removed
 *             widget's field leaves the form.
 *
 * Then each mark is drawn as a filled box (black, or `fill`), with `overlayText` in it if given. A check reads the
 * result again with pdf.js: if any text is still under a mark, the redaction fails and nothing is returned.
 * Redacting rewrites the file, so a signature it had no longer verifies (the report says so).
 */
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, StandardFonts, type PDFContext, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import type { Pdf, Rect, Rgb } from "./document.ts";
import { editPdf } from "./edit.ts";
import { pageRefs } from "./organize.ts";
import { parseContent, writeContent, N, S, op, type Operand, type Operation } from "./content.ts";
import { fontMetrics, type FontMetrics } from "./fonts.ts";
import { decodeImage, writeImage, type Samples } from "./images.ts";
import { decodePDFRawStream } from "@cantoo/pdf-lib";
import { removeRepeats } from "./hidden.ts";
import { type3Boxes } from "./type3.ts";

export interface RedactionMark {
  /** 0-based. */
  page: number;
  rect: Rect;
}

export interface RedactOptions {
  /** The box drawn where content was removed (default black); null: no box. */
  fill?: Rgb | null;
  /** Text in the box ("Redacted", "(b)(6)"). */
  overlayText?: string;
  /**
   * Also remove what repeats the removed words elsewhere in the file: metadata fields, bookmarks, attachments,
   * scripts, form values and comments that hold them (./hidden.ts `removeRepeats`).
   */
  repeats?: boolean;
}

export interface RedactionReport {
  pages: number[];
  /** Glyphs removed one by one. */
  glyphs: number;
  /** Strings removed whole (their font's positions are not read here). */
  strings: number;
  imagesRemoved: number;
  imagesCut: number;
  inlineImagesRemoved: number;
  pathsRemoved: number;
  pathsCut: number;
  shadingsRemoved: number;
  formsRewritten: number;
  annotationsRemoved: number;
  fieldsRemoved: number;
  /** Signatures the file had, which no longer verify. */
  signaturesInvalidated: number;
  /** The words that were under the marks, as the pages showed them. */
  text: string[];
  /** What was removed whole rather than cut, and why: an image in a codec not decoded here, a string in a font not read here. */
  whole: { page: number; what: string; why: string }[];
  /** Items elsewhere in the file that repeated the words and were removed (with `repeats`). */
  repeatsRemoved: number;
}

type M = [number, number, number, number, number, number];
const ID: M = [1, 0, 0, 1, 0, 0];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const apply = (m: M, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function inverse(m: M): M | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) return null;
  return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det, (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
}
const boxOf = (pts: [number, number][]): Rect => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const overlaps = (a: Rect, b: Rect) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const inside = (a: Rect, b: Rect) => a[0] >= b[0] && a[2] <= b[2] && a[1] >= b[1] && a[3] <= b[3];
const transformBox = (m: M, r: Rect): Rect => boxOf([apply(m, r[0], r[1]), apply(m, r[2], r[1]), apply(m, r[0], r[3]), apply(m, r[2], r[3])]);
const numOf = (o: Operand | undefined) => (o && o.t === "num" ? o.v : 0);
const nums = (a: PDFObject | undefined): number[] | null => (a instanceof PDFArray ? a.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : 0)) : null);

interface GState {
  ctm: M;
  font: FontMetrics | null;
  fontName: string;
  size: number;
  tc: number;
  tw: number;
  th: number;
  tl: number;
  ts: number;
  lineWidth: number;
  clip: Rect | null;
}

interface Ctx {
  doc: PDFDocument;
  context: PDFContext;
  marks: Rect[];
  report: RedactionReport;
  /** Fonts by dict (a font read once per redaction). */
  fonts: Map<PDFDict, FontMetrics>;
  /** Marked content identifiers whose content lost glyphs, per page (for the structure tree). */
  mcids: Set<number>;
  pageBox: Rect;
  /** 0-based, for the report. */
  page: number;
  /** The glyph boxes of Type 3 fonts, by their metrics. */
  type3: Map<FontMetrics, (code: number) => Rect | null>;
}

/** Sutherland–Hodgman: a polygon clipped to the half-plane where a·x + b·y + c ≥ 0. */
function clipHalf(poly: [number, number][], a: number, b: number, c: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
    const dp = a * p[0] + b * p[1] + c, dq = a * q[0] + b * q[1] + c;
    if (dp >= 0) out.push(p);
    if (dp >= 0 !== dq >= 0) {
      const t = dp / (dp - dq);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
  }
  return out;
}

/** A polygon minus a rect: four pieces, each the polygon clipped to one strip around the rect. */
function polygonMinusRect(poly: [number, number][], r: Rect): [number, number][][] {
  const [x0, y0, x1, y1] = r;
  const strips: [number, number, number][][] = [
    [[-1, 0, x0]],
    [[1, 0, -x1]],
    [[1, 0, -x0], [-1, 0, x1], [0, -1, y0]],
    [[1, 0, -x0], [-1, 0, x1], [0, 1, -y1]],
  ];
  return strips.map((planes) => planes.reduce((p, [a, b, c]) => (p.length ? clipHalf(p, a, b, c) : p), poly)).filter((p) => p.length >= 3);
}

/** A segment minus a rect: the parts outside (Liang–Barsky gives the part inside). */
function segmentMinusRect(p: [number, number], q: [number, number], r: Rect): [[number, number], [number, number]][] {
  const dx = q[0] - p[0], dy = q[1] - p[1];
  let t0 = 0, t1 = 1;
  const edges: [number, number][] = [[-dx, p[0] - r[0]], [dx, r[2] - p[0]], [-dy, p[1] - r[1]], [dy, r[3] - p[1]]];
  for (const [pp, qq] of edges) {
    if (pp === 0) {
      if (qq < 0) return [[p, q]];
      continue;
    }
    const t = qq / pp;
    if (pp < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return [[p, q]];
  }
  const at = (t: number): [number, number] => [p[0] + t * dx, p[1] + t * dy];
  const out: [[number, number], [number, number]][] = [];
  if (t0 > 1e-9) out.push([p, at(t0)]);
  if (t1 < 1 - 1e-9) out.push([at(t1), q]);
  return out;
}

/** A path as subpaths of points in page space (curves flattened), with whether each is closed. */
interface Sub {
  pts: [number, number][];
  closed: boolean;
}

function flattenPath(ops: Operation[], ctm: M): { subs: Sub[]; box: Rect | null } {
  const subs: Sub[] = [];
  let cur: Sub | null = null;
  let last: [number, number] = [0, 0];
  let start: [number, number] = [0, 0];
  const all: [number, number][] = [];
  const add = (x: number, y: number) => {
    const p = apply(ctm, x, y);
    all.push(p);
    return p;
  };
  const bez = (p0: [number, number], p1: [number, number], p2: [number, number], p3: [number, number]) => {
    for (let k = 1; k <= 16; k++) {
      const t = k / 16, u = 1 - t;
      cur!.pts.push([u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0], u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1]]);
    }
  };
  for (const o of ops) {
    const a = o.args.map(numOf);
    switch (o.op) {
      case "m":
        cur = { pts: [add(a[0]!, a[1]!)], closed: false };
        subs.push(cur);
        last = start = [a[0]!, a[1]!];
        break;
      case "l":
        if (!cur) subs.push((cur = { pts: [add(last[0], last[1])], closed: false }));
        cur.pts.push(add(a[0]!, a[1]!));
        last = [a[0]!, a[1]!];
        break;
      case "c":
      case "v":
      case "y": {
        if (!cur) subs.push((cur = { pts: [add(last[0], last[1])], closed: false }));
        const p0 = apply(ctm, last[0], last[1]);
        const c1 = o.op === "v" ? p0 : add(a[0]!, a[1]!);
        const c2 = o.op === "v" ? add(a[0]!, a[1]!) : add(a[2]!, a[3]!);
        const end = o.op === "c" ? add(a[4]!, a[5]!) : add(a[2]!, a[3]!);
        bez(p0, c1, o.op === "y" ? end : c2, end);
        last = o.op === "c" ? [a[4]!, a[5]!] : [a[2]!, a[3]!];
        break;
      }
      case "h":
        if (cur) cur.closed = true;
        last = start;
        cur = null;
        break;
      case "re": {
        const [x, y, w, h] = a as [number, number, number, number];
        subs.push({ pts: [add(x, y), add(x + w, y), add(x + w, y + h), add(x, y + h)], closed: true });
        cur = null;
        last = start = [x, y];
        break;
      }
    }
  }
  return { subs, box: all.length ? boxOf(all) : null };
}

const PAINT = new Set(["S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "n"]);

/** Redact one content stream drawn with `resources` from `ctm`; returns the new operations, or null when nothing changed. */
function redactStream(ctx: Ctx, ops: Operation[], resources: PDFDict | undefined, ctm0: M, depth = 0): Operation[] | null {
  const out: Operation[] = [];
  let changed = false;
  let gs: GState = { ctm: ctm0, font: null, fontName: "", size: 0, tc: 0, tw: 0, th: 1, tl: 0, ts: 0, lineWidth: 1, clip: null };
  const stack: GState[] = [];
  let tm: M = ID, tlm: M = ID;
  // After a string whose width is not known, where the next string starts on its line is not known either.
  let posKnown = true;
  let path: Operation[] = [];
  let clipOp: string | null = null;
  // Open marked content: each with its place in `out` and whether a glyph inside it went.
  const marked: { at: number; lost: boolean; mcid: number | null }[] = [];
  const res = (cat: string) => {
    const d = resources?.lookup(PDFName.of(cat));
    return d instanceof PDFDict ? d : undefined;
  };
  const touches = (box: Rect) => ctx.marks.some((m) => overlaps(box, m));

  const showString = (bytes: Uint8Array, hex: boolean): { parts: (Operand | null)[]; removed: number } => {
    const f = gs.font!;
    const parts: (Operand | null)[] = [];
    let keep: number[] = [];
    let removed = 0;
    const flush = () => {
      if (keep.length) parts.push(S(new Uint8Array(keep), hex));
      keep = [];
    };
    const trmBase = (): M => mul([gs.size * gs.th, 0, 0, gs.size, 0, gs.ts], mul(tm, gs.ctm));
    for (const [code, len] of f.codes(bytes)) {
      const w0 = f.width(code);
      const trm = trmBase();
      const adv = transformBox(trm, [0, f.descent, Math.max(w0, 0.01), f.ascent]);
      // A Type 3 glyph may draw beyond its advance: its procedure's box counts too.
      const ink = ctx.type3.get(f)?.(code);
      const inked = ink ? transformBox(trm, ink) : null;
      const box: Rect = inked ? [Math.min(adv[0], inked[0]), Math.min(adv[1], inked[1]), Math.max(adv[2], inked[2]), Math.max(adv[3], inked[3])] : adv;
      const advance = (w0 * gs.size + gs.tc + (len === 1 && code === 32 ? gs.tw : 0)) * gs.th;
      const raw = bytes.subarray(0, 0);
      void raw;
      if (touches(box)) {
        removed++;
        flush();
        if (gs.size * gs.th !== 0) parts.push(N(-(advance * 1000) / (gs.size * gs.th)));
      } else for (let k = len - 1; k >= 0; k--) keep.push((code >> (8 * k)) & 255);
      tm = mul([1, 0, 0, 1, advance, 0], tm);
    }
    flush();
    return { parts, removed };
  };

  /** A show operation: returns the operations to write in its place. */
  const show = (o: Operation): Operation[] => {
    const elements: Operand[] = o.op === "TJ" ? ((o.args[0] as { v: Operand[] } | undefined)?.v ?? []) : [o.args[o.args.length - 1]!];
    const before: Operation[] = [];
    if (o.op === "'" || o.op === '"') {
      if (o.op === '"') {
        gs.tw = numOf(o.args[0]);
        gs.tc = numOf(o.args[1]);
        before.push(op("Tw", o.args[0]!), op("Tc", o.args[1]!));
      }
      tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm);
      tm = tlm;
      posKnown = true;
      before.push(op("T*"));
    }
    if (!gs.font) return [...before, o.op === "'" || o.op === '"' ? op("Tj", o.args[o.args.length - 1]!) : o];
    if (!gs.font.exact || gs.font.vertical || !posKnown) {
      // Positions are estimates here: one em per code is wider than nearly any glyph, so the estimate covers the run.
      let len = 0;
      for (const e of elements) if (e.t === "str") len += gs.font.codes(e.v).length;
      const m = mul([gs.size * gs.th, 0, 0, gs.size, 0, gs.ts], mul(tm, gs.ctm));
      const reach = posKnown ? len * 1.1 + 0.5 : 1e4;
      const box = gs.font.vertical ? transformBox(m, [-0.5, -reach - 0.2, 1.5, 1.2]) : transformBox(m, [-0.1, gs.font.descent - 0.1, reach, gs.font.ascent + 0.2]);
      if (touches(box)) {
        ctx.report.strings++;
        ctx.report.whole.push({ page: ctx.page, what: `text in font ${gs.fontName}`, why: gs.font.vertical ? "vertical writing is removed by the string" : !gs.font.exact ? "the font's codes or widths are not read here" : "where the string starts is not known after a string in such a font" });
        changed = true;
        for (const mc of marked) mc.lost = true;
        return before;
      }
      // Not under a mark: kept as written; where the text continues is now an estimate until the next positioning.
      posKnown = false;
      return [...before, o.op === "'" || o.op === '"' ? op("Tj", o.args[o.args.length - 1]!) : o];
    }
    const parts: Operand[] = [];
    let removed = 0;
    for (const e of elements) {
      if (e.t === "num") {
        tm = mul([1, 0, 0, 1, (-e.v / 1000) * gs.size * gs.th, 0], tm);
        parts.push(e);
      } else if (e.t === "str") {
        const r = showString(e.v, e.hex);
        removed += r.removed;
        for (const p of r.parts) if (p) parts.push(p);
      }
    }
    if (!removed) return [...before, o.op === "'" || o.op === '"' ? op("Tj", o.args[o.args.length - 1]!) : o];
    ctx.report.glyphs += removed;
    changed = true;
    for (const mc of marked) mc.lost = true;
    // Adjacent numbers are one adjustment.
    const merged: Operand[] = [];
    for (const p of parts) {
      const prev = merged[merged.length - 1];
      if (p.t === "num" && prev?.t === "num") merged[merged.length - 1] = N(prev.v + p.v);
      else merged.push(p);
    }
    return [...before, op("TJ", { t: "arr", v: merged })];
  };

  const doXObject = (o: Operation): Operation[] => {
    const name = (o.args[0] as { v: string } | undefined)?.v;
    const xobjects = res("XObject");
    const ref = name ? xobjects?.get(PDFName.of(name)) : undefined;
    const x = ref ? ctx.context.lookup(ref) : undefined;
    if (!(x instanceof PDFStream) || !name) return [o];
    const sub = (x.dict.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText();
    if (sub === "Image") {
      const corners: [number, number][] = [apply(gs.ctm, 0, 0), apply(gs.ctm, 1, 0), apply(gs.ctm, 0, 1), apply(gs.ctm, 1, 1)];
      const box = boxOf(corners);
      const hit = ctx.marks.filter((m) => overlaps(box, m));
      if (!hit.length) return [o];
      changed = true;
      if (hit.some((m) => inside(box, m))) {
        ctx.report.imagesRemoved++;
        return [];
      }
      const cut = cutImage(ctx, x as PDFRawStream, gs.ctm, hit);
      if (typeof cut === "string") {
        ctx.report.imagesRemoved++;
        ctx.report.whole.push({ page: ctx.page, what: `image ${name}`, why: cut });
        return [];
      }
      ctx.report.imagesCut++;
      const newName = uniqueName(xobjects!, `${name}R`);
      xobjects!.set(PDFName.of(newName), cut);
      return [op("Do", { t: "name", v: newName, raw: newName })];
    }
    if (sub === "Form") {
      const matrix = (nums(x.dict.lookup(PDFName.of("Matrix"))) ?? ID) as M;
      const bbox = nums(x.dict.lookup(PDFName.of("BBox"))) as Rect | null;
      const fctm = mul(matrix, gs.ctm);
      if (bbox && !touches(transformBox(fctm, bbox))) return [o];
      if (depth > 12) throw new Error("form XObjects nest too deep to redact");
      // The copy gets resources of its own, so a cut image it names is not added to a dictionary other forms share.
      const formRes = ownResources(ctx.context, (x.dict.lookup(PDFName.of("Resources")) as PDFDict | undefined) ?? resources);
      const inner = parseContent(streamBytes(x));
      const red = redactStream(ctx, inner, formRes, fctm, depth + 1);
      if (!red) return [o];
      changed = true;
      ctx.report.formsRewritten++;
      pruneXObjects(formRes, red);
      const dict: Record<string, PDFObject> = {};
      for (const [k, v] of x.dict.entries()) if (!["Filter", "DecodeParms", "Length", "Resources"].includes(k.decodeText())) dict[k.decodeText()] = v;
      dict.Resources = formRes;
      const copy = ctx.context.register(ctx.context.flateStream(writeContent(red), dict as never));
      const newName = uniqueName(xobjects!, `${name}R`);
      xobjects!.set(PDFName.of(newName), copy);
      return [op("Do", { t: "name", v: newName, raw: newName })];
    }
    return [o];
  };

  const paint = (o: Operation): Operation[] => {
    const { subs, box } = flattenPath(path, gs.ctm);
    const original = [...path, ...(clipOp ? [op(clipOp)] : []), o];
    if (clipOp && box) gs.clip = gs.clip ? [Math.max(gs.clip[0], box[0]), Math.max(gs.clip[1], box[1]), Math.min(gs.clip[2], box[2]), Math.min(gs.clip[3], box[3])] : box;
    const kind = o.op;
    const stroke = kind === "S" || kind === "s" || kind.startsWith("B") || kind.startsWith("b");
    const fill = kind !== "S" && kind !== "s" && kind !== "n";
    const scale = Math.sqrt(Math.max(gs.ctm[0] ** 2 + gs.ctm[1] ** 2, gs.ctm[2] ** 2 + gs.ctm[3] ** 2));
    const half = stroke ? (Math.max(gs.lineWidth, 0.1) * scale) / 2 + 0.5 : 0;
    if (!box || kind === "n" || !touches([box[0] - half, box[1] - half, box[2] + half, box[3] + half])) return original;
    const hit = ctx.marks.filter((m) => overlaps([box[0] - half, box[1] - half, box[2] + half, box[3] + half], m));
    const inv = inverse(gs.ctm);
    changed = true;
    if (!inv) {
      ctx.report.pathsRemoved++;
      return clipOp ? [...path, op(clipOp), op("n")] : [];
    }
    const back = (p: [number, number]) => apply(inv, p[0], p[1]);
    const result: Operation[] = [];
    if (clipOp) result.push(...path, op(clipOp), op("n"));
    let any = false;
    if (fill) {
      let polys = subs.filter((s) => s.pts.length >= 3).map((s) => s.pts);
      for (const m of hit) polys = polys.flatMap((p) => polygonMinusRect(p, m));
      for (const p of polys) {
        const [x0, y0] = back(p[0]!);
        result.push(op("m", N(x0), N(y0)));
        for (const q of p.slice(1)) {
          const [x, y] = back(q);
          result.push(op("l", N(x), N(y)));
        }
        result.push(op("h"));
      }
      if (polys.length) {
        result.push(op(kind.includes("*") ? "f*" : "f"));
        any = true;
      }
    }
    if (stroke) {
      let segs: [[number, number], [number, number]][] = [];
      for (const s of subs) {
        const pts = s.closed || kind === "s" || kind === "b" || kind === "b*" ? [...s.pts, s.pts[0]!] : s.pts;
        for (let i = 0; i + 1 < pts.length; i++) segs.push([pts[i]!, pts[i + 1]!]);
      }
      for (const m of hit) {
        const grown: Rect = [m[0] - half, m[1] - half, m[2] + half, m[3] + half];
        segs = segs.flatMap(([p, q]) => segmentMinusRect(p, q, grown));
      }
      // Consecutive pieces that meet are one polyline.
      let lastEnd: [number, number] | null = null;
      for (const [p, q] of segs) {
        if (!lastEnd || Math.hypot(lastEnd[0] - p[0], lastEnd[1] - p[1]) > 1e-6) {
          const [x, y] = back(p);
          result.push(op("m", N(x), N(y)));
        }
        const [x, y] = back(q);
        result.push(op("l", N(x), N(y)));
        lastEnd = q;
      }
      if (segs.length) {
        result.push(op("S"));
        any = true;
      }
    }
    if (any) ctx.report.pathsCut++;
    else ctx.report.pathsRemoved++;
    return result;
  };

  for (const o of ops) {
    const a = o.args;
    // Path construction is held until it is painted.
    if (["m", "l", "c", "v", "y", "h", "re"].includes(o.op)) {
      path.push(o);
      continue;
    }
    if (o.op === "W" || o.op === "W*") {
      clipOp = o.op;
      continue;
    }
    if (PAINT.has(o.op)) {
      out.push(...paint(o));
      path = [];
      clipOp = null;
      continue;
    }
    switch (o.op) {
      case "q":
        stack.push({ ...gs });
        break;
      case "Q":
        gs = stack.pop() ?? gs;
        break;
      case "cm":
        gs.ctm = mul(a.map(numOf) as M, gs.ctm);
        break;
      case "w":
        gs.lineWidth = numOf(a[0]);
        break;
      case "gs": {
        const eg = res("ExtGState")?.lookup(PDFName.of((a[0] as { v: string }).v));
        const lw = eg instanceof PDFDict ? (eg.lookup(PDFName.of("LW")) as PDFNumber | undefined)?.asNumber() : undefined;
        if (lw !== undefined) gs.lineWidth = lw;
        const font = eg instanceof PDFDict ? eg.lookup(PDFName.of("Font")) : undefined;
        if (font instanceof PDFArray) {
          const fd = ctx.context.lookup(font.get(0));
          gs.font = fd instanceof PDFDict ? metricsOf(ctx, fd) : null;
          gs.size = (font.lookup(1) as PDFNumber).asNumber();
        }
        break;
      }
      case "BT":
        tm = tlm = ID;
        posKnown = true;
        break;
      case "Tf": {
        const name = (a[0] as { v: string }).v;
        const fd = res("Font")?.lookup(PDFName.of(name));
        gs.font = fd instanceof PDFDict ? metricsOf(ctx, fd) : null;
        gs.fontName = name;
        gs.size = numOf(a[1]);
        break;
      }
      case "Tc":
        gs.tc = numOf(a[0]);
        break;
      case "Tw":
        gs.tw = numOf(a[0]);
        break;
      case "Tz":
        gs.th = numOf(a[0]) / 100;
        break;
      case "TL":
        gs.tl = numOf(a[0]);
        break;
      case "Ts":
        gs.ts = numOf(a[0]);
        break;
      case "Td":
        posKnown = true;
        tlm = mul([1, 0, 0, 1, numOf(a[0]), numOf(a[1])], tlm);
        tm = tlm;
        break;
      case "TD":
        posKnown = true;
        gs.tl = -numOf(a[1]);
        tlm = mul([1, 0, 0, 1, numOf(a[0]), numOf(a[1])], tlm);
        tm = tlm;
        break;
      case "Tm":
        posKnown = true;
        tlm = tm = a.map(numOf) as M;
        break;
      case "T*":
        posKnown = true;
        tlm = mul([1, 0, 0, 1, 0, -gs.tl], tlm);
        tm = tlm;
        break;
      case "Tj":
      case "TJ":
      case "'":
      case '"':
        out.push(...show(o));
        continue;
      case "Do":
        out.push(...doXObject(o));
        continue;
      case "BI": {
        const corners = boxOf([apply(gs.ctm, 0, 0), apply(gs.ctm, 1, 0), apply(gs.ctm, 0, 1), apply(gs.ctm, 1, 1)]);
        if (touches(corners)) {
          ctx.report.inlineImagesRemoved++;
          changed = true;
          continue;
        }
        break;
      }
      case "sh": {
        const box = gs.clip ?? ctx.pageBox;
        if (touches(box)) {
          ctx.report.shadingsRemoved++;
          changed = true;
          continue;
        }
        break;
      }
      case "BDC":
      case "BMC": {
        let mcid: number | null = null;
        const props = a[1];
        if (props?.t === "dict") mcid = numOf(props.v.find(([k]) => k === "MCID")?.[1]) ?? null;
        else if (props?.t === "name") {
          const p = res("Properties")?.lookup(PDFName.of(props.v));
          const m = p instanceof PDFDict ? p.lookup(PDFName.of("MCID")) : undefined;
          if (m instanceof PDFNumber) mcid = m.asNumber();
        }
        marked.push({ at: out.length, lost: false, mcid });
        break;
      }
      case "EMC": {
        const mc = marked.pop();
        if (mc?.lost) {
          if (mc.mcid !== null) ctx.mcids.add(mc.mcid);
          const bdc = out[mc.at];
          if (bdc?.op === "BDC") stripAltText(ctx, bdc, res("Properties"));
        }
        break;
      }
    }
    out.push(o);
  }
  return changed ? out : null;
}

const ALT_KEYS = ["ActualText", "Alt", "E"];
/** A marked-content sequence that lost glyphs loses the text that stood for them. */
function stripAltText(ctx: Ctx, bdc: Operation, properties: PDFDict | undefined): void {
  const props = bdc.args[1];
  if (props?.t === "dict") props.v = props.v.filter(([k]) => !ALT_KEYS.includes(k));
  else if (props?.t === "name") {
    const p = properties?.lookup(PDFName.of(props.v));
    if (p instanceof PDFDict) for (const k of ALT_KEYS) p.delete(PDFName.of(k));
  }
  void ctx;
}

function metricsOf(ctx: Ctx, font: PDFDict): FontMetrics {
  let m = ctx.fonts.get(font);
  if (!m) {
    ctx.fonts.set(font, (m = fontMetrics(ctx.context, font)));
    const boxes = type3Boxes(ctx.context, font);
    if (boxes) ctx.type3.set(m, boxes);
  }
  return m;
}

/** A resources dictionary of its own, with an XObject dictionary of its own (the objects they name are shared). */
function ownResources(context: PDFContext, res: PDFDict | undefined): PDFDict {
  const copy = context.obj({}) as PDFDict;
  if (res) for (const [k, v] of res.entries()) copy.set(k, v);
  const xo = res?.lookup(PDFName.of("XObject"));
  const own = context.obj({}) as PDFDict;
  if (xo instanceof PDFDict) for (const [k, v] of xo.entries()) own.set(k, v);
  copy.set(PDFName.of("XObject"), own);
  return copy;
}

/** Drop the XObjects the operations no longer draw (a picture replaced by its cut copy, a form by its redacted one). */
function pruneXObjects(res: PDFDict, ops: Operation[]): void {
  const used = new Set(ops.filter((o) => o.op === "Do").map((o) => (o.args[0] as { v?: string } | undefined)?.v));
  const xo = res.lookup(PDFName.of("XObject"));
  if (xo instanceof PDFDict) for (const k of xo.keys()) if (!used.has(k.decodeText())) xo.delete(k);
}

function uniqueName(dict: PDFDict, base: string): string {
  let i = 1;
  while (dict.get(PDFName.of(`${base}${i}`))) i++;
  return `${base}${i}`;
}

function streamBytes(s: PDFStream): Uint8Array {
  return s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents();
}

/** An image with the pixels under `marks` set to one value; or why it cannot be cut (it is then removed whole). */
function cutImage(ctx: Ctx, img: PDFRawStream, ctm: M, marks: Rect[]): PDFRef | string {
  const decoded = decodeImage(ctx.context, img);
  if (!decoded.ok) return decoded.why;
  const s = decoded.samples;
  const inv = inverse(ctm);
  if (!inv) return "it is drawn with no area";
  const blank = (samples: Samples, value: number) => {
    const { width: W, height: H } = samples;
    for (const m of marks) {
      // The mark in image space (u right, v up, both 0..1), widened by a pixel.
      const ib = transformBox(inv, m);
      const c0 = Math.max(0, Math.floor(ib[0] * W) - 1), c1 = Math.min(W - 1, Math.ceil(ib[2] * W) + 1);
      const r0 = Math.max(0, Math.floor((1 - ib[3]) * H) - 1), r1 = Math.min(H - 1, Math.ceil((1 - ib[1]) * H) + 1);
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const cell = transformBox(ctm, [c / W, 1 - (r + 1) / H, (c + 1) / W, 1 - r / H]);
          if (!overlaps(cell, m)) continue;
          if (samples.bpc === 1) {
            const rowBytes = Math.ceil(W / 8), byte = r * rowBytes + (c >> 3), bit = 7 - (c & 7);
            samples.data[byte] = value ? samples.data[byte]! | (1 << bit) : samples.data[byte]! & ~(1 << bit);
          } else samples.data.fill(value, (r * W + c) * samples.components, (r * W + c + 1) * samples.components);
        }
      }
    }
  };
  const data = s.data.slice();
  const samples = { ...s, data };
  // An image mask paints where its sample is 0 (its Decode [0 1]): the covered samples become "do not paint".
  const isMask = !!img.dict.get(PDFName.of("ImageMask"));
  const decodeArr = nums(img.dict.lookup(PDFName.of("Decode")));
  blank(samples, isMask ? (decodeArr?.[0] === 1 ? 0 : 1) : 0);
  let smaskRef: PDFRef | null | undefined;
  const sm = img.dict.lookup(PDFName.of("SMask"));
  if (sm instanceof PDFRawStream) {
    const m = decodeImage(ctx.context, sm);
    // A soft mask can carry the picture itself (a signature drawn as alpha): one this module cannot cut removes the image.
    if (!m.ok) return `its soft mask cannot be cut: ${m.why}`;
    const md = { ...m.samples, data: m.samples.data.slice() };
    blank(md, 255);
    smaskRef = writeImage(ctx.context, sm, md, null);
  }
  return writeImage(ctx.context, img, samples, smaskRef);
}

/** Remove /Alt, /ActualText and /E from the structure elements of these marked contents on a page. */
function scrubStructure(doc: PDFDocument, pageRef: PDFRef, mcids: Set<number>): void {
  const root = doc.catalog.lookup(PDFName.of("StructTreeRoot"));
  if (!(root instanceof PDFDict) || !mcids.size) return;
  const seen = new Set<PDFDict>();
  const visit = (el: PDFObject | undefined, pg: PDFObject | undefined): boolean => {
    const d = el instanceof PDFRef ? doc.context.lookup(el) : el;
    if (d instanceof PDFNumber) return mcids.has(d.asNumber()) && pg instanceof PDFRef && pg.objectNumber === pageRef.objectNumber;
    if (d instanceof PDFArray) return d.asArray().map((x) => visit(x, pg)).some(Boolean);
    if (!(d instanceof PDFDict) || seen.has(d)) return false;
    seen.add(d);
    const page = d.get(PDFName.of("Pg")) ?? pg;
    const type = (d.lookup(PDFName.of("Type")) as PDFName | undefined)?.decodeText();
    if (type === "MCR") {
      const mcid = d.lookup(PDFName.of("MCID"));
      return mcid instanceof PDFNumber && mcids.has(mcid.asNumber()) && page instanceof PDFRef && page.objectNumber === pageRef.objectNumber;
    }
    if (type === "OBJR") return false;
    const hit = visit(d.get(PDFName.of("K")), page);
    if (hit) for (const k of ALT_KEYS) d.delete(PDFName.of(k));
    return hit;
  };
  visit(root.get(PDFName.of("K")), undefined);
}

/** Apply redaction marks: remove what is under them, draw the boxes, rewrite the file. */
export async function redact(pdf: Pdf, marks: RedactionMark[], opts: RedactOptions = {}): Promise<{ pdf: Pdf; report: RedactionReport }> {
  if (!marks.length) throw new Error("no marks to redact");
  for (const m of marks) if (!(m.rect[2] > m.rect[0] && m.rect[3] > m.rect[1])) throw new Error(`a redaction mark on page ${m.page + 1} has no area`);
  const signaturesBefore = (await pdf.signatures()).filter((s) => s.signed).length;
  const report: RedactionReport = { pages: [], glyphs: 0, strings: 0, imagesRemoved: 0, imagesCut: 0, inlineImagesRemoved: 0, pathsRemoved: 0, pathsCut: 0, shadingsRemoved: 0, formsRewritten: 0, annotationsRemoved: 0, fieldsRemoved: 0, signaturesInvalidated: signaturesBefore, text: [], whole: [], repeatsRemoved: 0 };
  const byPage = new Map<number, Rect[]>();
  for (const m of marks) byPage.set(m.page, [...(byPage.get(m.page) ?? []), m.rect]);
  for (const [page, rects] of byPage) report.text.push(...(await textUnder(pdf, page, rects)));
  const { pdf: out } = await editPdf(
    pdf,
    async (doc) => {
      const refs = pageRefs(doc);
      const fonts = new Map<PDFDict, FontMetrics>();
      const type3 = new Map<FontMetrics, (code: number) => Rect | null>();
      const helv = opts.overlayText ? await doc.embedFont(StandardFonts.Helvetica) : null;
      for (const [index, rects] of [...byPage].sort((a, b) => a[0] - b[0])) {
        const ref = refs[index];
        if (!ref) throw new RangeError(`page ${index + 1} is not in this document (it has ${refs.length})`);
        report.pages.push(index);
        const page = doc.context.lookup(ref) as PDFDict;
        const mb = (nums(page.lookup(PDFName.of("MediaBox"))) ?? [0, 0, 612, 792]) as Rect;
        const ctx: Ctx = { doc, context: doc.context, marks: rects, report, fonts, mcids: new Set(), pageBox: mb, page: index, type3 };
        // The page gets resources of its own: the original picture a cut copy replaces leaves this page (other pages
        // that draw it keep it), and nothing is added to a dictionary other pages share.
        const res = ownResources(doc.context, page.lookup(PDFName.of("Resources")) as PDFDict | undefined);
        page.set(PDFName.of("Resources"), res);
        const contents = page.lookup(PDFName.of("Contents"));
        const streams = contents instanceof PDFArray ? contents.asArray().map((c) => doc.context.lookup(c)) : contents ? [contents] : [];
        const parts = streams.filter((s): s is PDFStream => s instanceof PDFStream).map(streamBytes);
        const joined = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
        let at = 0;
        for (const p of parts) {
          joined.set(p, at);
          joined[at + p.length] = 10;
          at += p.length + 1;
        }
        const ops = parseContent(joined);
        const red = redactStream(ctx, ops, res, ID) ?? ops;
        // The boxes, over everything, in default user space.
        const fill = opts.fill === undefined ? ([0, 0, 0] as Rgb) : opts.fill;
        const tail: Operation[] = [op("q")];
        if (fill) {
          tail.push(op("rg", N(fill[0]), N(fill[1]), N(fill[2])));
          for (const r of rects) tail.push(op("re", N(r[0]), N(r[1]), N(r[2] - r[0]), N(r[3] - r[1])), op("f"));
        }
        if (helv && opts.overlayText) {
          const fonts = res.lookup(PDFName.of("Font"));
          if (!(fonts instanceof PDFDict)) res.set(PDFName.of("Font"), doc.context.obj({}));
          const name = uniqueName(res.lookup(PDFName.of("Font")) as PDFDict, "Redact");
          (res.lookup(PDFName.of("Font")) as PDFDict).set(PDFName.of(name), helv.ref);
          const dark = fill ? fill[0] * 0.3 + fill[1] * 0.59 + fill[2] * 0.11 < 0.5 : false;
          for (const r of rects) {
            const size = Math.min(12, (r[3] - r[1]) * 0.7);
            const w = helv.widthOfTextAtSize(opts.overlayText, size);
            const s = w > r[2] - r[0] - 2 ? (size * (r[2] - r[0] - 2)) / w : size;
            tail.push(op("BT"), op("Tf", { t: "name", v: name, raw: name }, N(s)), op("rg", N(dark ? 1 : 0), N(dark ? 1 : 0), N(dark ? 1 : 0)), op("Td", N(r[0] + 1), N((r[1] + r[3]) / 2 - s * 0.35)), op("Tj", S(hexBytes(helv.encodeText(opts.overlayText).asString()), true)), op("ET"));
          }
        }
        tail.push(op("Q"));
        // The page's own content runs in a saved state, so the boxes are drawn in default user space.
        const all = [op("q"), ...red, op("Q"), ...tail];
        pruneXObjects(res, all);
        page.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(writeContent(all))));
        scrubStructure(doc, ref, ctx.mcids);
        removeAnnotationsUnder(doc, page, rects, report);
      }
    },
    { mode: "rewrite", needs: "modifying" },
  );
  await checkNoTextUnder(out, byPage, opts.overlayText);
  if (opts.repeats && report.text.length) {
    const r = await removeRepeats(out, report.text);
    report.repeatsRemoved = r.removed;
    return { pdf: r.pdf, report };
  }
  return { pdf: out, report };
}

/** The words under redaction marks, as the pages show them (what `repeats` looks for elsewhere in the file). */
export async function textUnderMarks(pdf: Pdf, marks: RedactionMark[]): Promise<string[]> {
  const byPage = new Map<number, Rect[]>();
  for (const m of marks) byPage.set(m.page, [...(byPage.get(m.page) ?? []), m.rect]);
  const out: string[] = [];
  for (const [page, rects] of byPage) out.push(...(await textUnder(pdf, page, rects)));
  return [...new Set(out)];
}

/** The runs of text under marks on a page, as pdf.js reads them (each run's covered characters, trimmed). */
async function textUnder(pdf: Pdf, page: number, rects: Rect[]): Promise<string[]> {
  const out: string[] = [];
  for (const item of await pdf.text(page).catch(() => [])) {
    const chars = [...item.str];
    if (!chars.length) continue;
    const per = item.width / chars.length;
    const c = Math.cos(item.angle), s = Math.sin(item.angle);
    let run = "";
    const flush = () => {
      if (run.trim()) out.push(run.trim());
      run = "";
    };
    chars.forEach((ch, i) => {
      const cx = item.x + c * per * (i + 0.5) - s * item.height * 0.35, cy = item.y + s * per * (i + 0.5) + c * item.height * 0.35;
      if (rects.some((r) => cx > r[0] && cx < r[2] && cy > r[1] && cy < r[3])) run += ch;
      else flush();
    });
    flush();
  }
  return [...new Set(out)];
}

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function removeAnnotationsUnder(doc: PDFDocument, page: PDFDict, rects: Rect[], report: RedactionReport): void {
  const annots = page.lookup(PDFName.of("Annots"));
  if (!(annots instanceof PDFArray)) return;
  const keep: PDFObject[] = [];
  const gone = new Set<number>();
  for (const a of annots.asArray()) {
    const d = doc.context.lookup(a);
    const r = d instanceof PDFDict ? (nums(d.lookup(PDFName.of("Rect"))) as Rect | null) : null;
    const norm = r ? ([Math.min(r[0], r[2]), Math.min(r[1], r[3]), Math.max(r[0], r[2]), Math.max(r[1], r[3])] as Rect) : null;
    if (norm && rects.some((m) => overlaps(norm, m))) {
      report.annotationsRemoved++;
      if (a instanceof PDFRef) gone.add(a.objectNumber);
    } else keep.push(a);
  }
  if (!gone.size) return;
  page.set(PDFName.of("Annots"), doc.context.obj(keep as never));
  // Pop-ups of removed comments, and removed widgets' fields.
  const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
  const fields = acro instanceof PDFDict ? acro.lookup(PDFName.of("Fields")) : undefined;
  const prune = (arr: PDFArray): void => {
    for (let i = arr.size() - 1; i >= 0; i--) {
      const r = arr.get(i);
      if (r instanceof PDFRef && gone.has(r.objectNumber)) {
        arr.remove(i);
        report.fieldsRemoved++;
        continue;
      }
      const f = doc.context.lookup(r);
      const kids = f instanceof PDFDict ? f.lookup(PDFName.of("Kids")) : undefined;
      if (kids instanceof PDFArray) {
        const had = kids.size();
        prune(kids);
        if (had && !kids.size()) arr.remove(i);
      }
    }
  };
  if (fields instanceof PDFArray) prune(fields);
  for (const n of gone) doc.context.delete(PDFRef.of(n));
}

/** pdf.js reads the result: any character still under a mark fails the redaction. */
async function checkNoTextUnder(pdf: Pdf, byPage: Map<number, Rect[]>, overlay?: string): Promise<void> {
  for (const [page, rects] of byPage) {
    for (const item of await pdf.text(page)) {
      // The overlay text is drawn in the box on purpose.
      if (overlay && item.str.trim() === overlay.trim()) continue;
      const chars = [...item.str];
      if (!chars.length) continue;
      const per = item.width / chars.length;
      const c = Math.cos(item.angle), s = Math.sin(item.angle);
      chars.forEach((ch, i) => {
        if (!ch.trim()) return;
        const cx = item.x + c * per * (i + 0.5) - s * item.height * 0.35, cy = item.y + s * per * (i + 0.5) + c * item.height * 0.35;
        for (const r of rects) {
          const inset = Math.min(3, (r[2] - r[0]) * 0.2, (r[3] - r[1]) * 0.2);
          if (cx > r[0] + inset && cx < r[2] - inset && cy > r[1] + inset && cy < r[3] - inset)
            throw new Error(`redaction failed: "${item.str}" is still readable under the mark on page ${page + 1}; nothing was written`);
        }
      });
    }
  }
}

export { PDFHexString };
