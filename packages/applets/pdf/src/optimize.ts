/**
 * COMPRESS (reduce file size). A rewrite that:
 *
 *   images    measures each image's resolution where the pages draw it (the smallest drawn size over its uses,
 *             through form XObjects); an 8-bit grey or RGB image above `maxDpi` (default 150) is resampled to
 *             `targetDpi` (default 144) and written as JPEG (quality `jpegQuality`, default 0.75) or Flate, whichever
 *             is smaller, and replaces the original only when it is smaller. Its soft mask is resampled with it.
 *             An indexed image's palette is expanded first (it becomes a grey or RGB image as it is drawn); an image
 *             whose /Decode remaps its samples, CMYK, 1-bit and masked-by-colour images, and images it cannot decode,
 *             are left as they are.
 *   fonts     a whole embedded TrueType font keeps only the glyphs the file draws with it (./subset.ts).
 *   duplicates merges objects whose bytes are identical (the same font or image embedded twice).
 *   streams   Flate-compresses streams that have no filter.
 *   structure writes objects into object streams, and drops every object nothing refers to.
 */
import jpeg from "jpeg-js";
import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString, type PDFDocument, type PDFObject } from "@cantoo/pdf-lib";
import type { Pdf } from "./document.ts";
import { editPdf, reachable } from "./edit.ts";
import { pageRefs } from "./organize.ts";
import { parseContent } from "./content.ts";
import { decodeImage, type Samples } from "./images.ts";
import { subsetFonts } from "./subset.ts";
import { decodePDFRawStream } from "@cantoo/pdf-lib";

export interface CompressOptions {
  /** Images drawn at more than this resolution are resampled. @unit dpi @minimum 36 @maximum 600 @step 6 @default 150 @showIf {"keepImages": false} */
  maxDpi?: number;
  /** The resolution they are resampled to (default 144 dpi). */
  targetDpi?: number;
  /** The quality of a resampled image's JPEG. @unit % @minimum 0.1 @maximum 1 @step 0.05 @default 0.75 @showIf {"keepImages": false} */
  jpegQuality?: number;
  /** Leave images alone. @default false */
  keepImages?: boolean;
  /** Leave fonts whole. */
  keepFonts?: boolean;
}

export interface CompressReport {
  before: number;
  after: number;
  imagesResampled: number;
  duplicatesMerged: number;
  streamsCompressed: number;
  fontsSubset: number;
}

type M = [number, number, number, number, number, number];
const mul = (a: M, b: M): M => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];

/** The smallest drawn width and height (points) of each image, by object number. */
function drawnSizes(doc: PDFDocument): Map<number, { w: number; h: number }> {
  const sizes = new Map<number, { w: number; h: number }>();
  const walk = (content: Uint8Array, resources: PDFDict | undefined, ctm0: M, depth: number) => {
    let ctm = ctm0;
    const stack: M[] = [];
    let ops;
    try {
      ops = parseContent(content);
    } catch {
      return;
    }
    for (const o of ops) {
      if (o.op === "q") stack.push(ctm);
      else if (o.op === "Q") ctm = stack.pop() ?? ctm;
      else if (o.op === "cm") ctm = mul(o.args.map((a) => (a.t === "num" ? a.v : 0)) as M, ctm);
      else if (o.op === "Do") {
        const name = o.args[0]?.t === "name" ? o.args[0].v : null;
        const xo = resources?.lookup(PDFName.of("XObject"));
        const ref = name && xo instanceof PDFDict ? xo.get(PDFName.of(name)) : undefined;
        const x = ref ? doc.context.lookup(ref) : undefined;
        if (!(x instanceof PDFStream) || !(ref instanceof PDFRef)) continue;
        const sub = (x.dict.lookup(PDFName.of("Subtype")) as PDFName | undefined)?.decodeText();
        if (sub === "Image") {
          const w = Math.hypot(ctm[0], ctm[1]), h = Math.hypot(ctm[2], ctm[3]);
          const now = sizes.get(ref.objectNumber);
          sizes.set(ref.objectNumber, { w: Math.min(now?.w ?? Infinity, w), h: Math.min(now?.h ?? Infinity, h) });
        } else if (sub === "Form" && depth < 10) {
          const m = (x.dict.lookup(PDFName.of("Matrix")) as PDFArray | undefined)?.asArray().map((n) => (n as PDFNumber).asNumber()) as M | undefined;
          const res = (x.dict.lookup(PDFName.of("Resources")) as PDFDict | undefined) ?? resources;
          walk(x instanceof PDFRawStream ? decodePDFRawStream(x).decode() : x.getContents(), res, mul(m ?? [1, 0, 0, 1, 0, 0], ctm), depth + 1);
        }
      }
    }
  };
  for (const ref of pageRefs(doc)) {
    const page = doc.context.lookup(ref) as PDFDict;
    const contents = page.lookup(PDFName.of("Contents"));
    const streams = contents instanceof PDFArray ? contents.asArray().map((c) => doc.context.lookup(c)) : [contents];
    const parts = streams.filter((s): s is PDFStream => s instanceof PDFStream).map((s) => (s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents()));
    const joined = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
    let at = 0;
    for (const p of parts) {
      joined.set(p, at);
      joined[at + p.length] = 10;
      at += p.length + 1;
    }
    walk(joined, page.lookup(PDFName.of("Resources")) as PDFDict | undefined, [1, 0, 0, 1, 0, 0], 0);
  }
  return sizes;
}

/** Box-filter resample of 8-bit samples. */
function resample(s: Samples, w: number, h: number): Samples {
  const out = new Uint8Array(w * h * s.components);
  const sx = s.width / w, sy = s.height / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
      for (let c = 0; c < s.components; c++) {
        let sum = 0;
        for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) sum += s.data[(yy * s.width + xx) * s.components + c]!;
        out[(y * w + x) * s.components + c] = Math.round(sum / ((y1 - y0) * (x1 - x0)));
      }
    }
  }
  return { ...s, width: w, height: h, data: out };
}

function toJpeg(s: Samples, quality: number): Uint8Array | null {
  if (s.components !== 3 && s.components !== 1) return null;
  const rgba = new Uint8Array(s.width * s.height * 4);
  for (let i = 0; i < s.width * s.height; i++) {
    const r = s.data[i * s.components]!, g = s.components === 3 ? s.data[i * 3 + 1]! : r, b = s.components === 3 ? s.data[i * 3 + 2]! : r;
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = 255;
  }
  return new Uint8Array(jpeg.encode({ data: rgba, width: s.width, height: s.height }, Math.round(quality * 100)).data);
}

function colorSpaceName(doc: PDFDocument, cs: PDFObject | undefined): string | null {
  const v = cs ? doc.context.lookup(cs) : undefined;
  if (v instanceof PDFName) return v.decodeText();
  if (v instanceof PDFArray) return (v.lookup(0) as PDFName).decodeText();
  return null;
}

/**
 * An indexed (palette) image's colour space: the base colour space's samples per entry and the palette itself.
 * `/Indexed base hival lookup`: the lookup is a string of hival + 1 entries, each with the base space's number of
 * components. A palette a stream's bytes hold is read the same way, so the samples can become the colours drawn.
 */
function indexedPalette(doc: PDFDocument, cs: PDFObject | undefined): { components: number; palette: Uint8Array; hival: number } | null {
  const v = cs ? doc.context.lookup(cs) : undefined;
  if (!(v instanceof PDFArray)) return null;
  const kind = (v.lookup(0) as PDFName | undefined)?.decodeText();
  if (kind !== "Indexed" && kind !== "I") return null;
  const base = (v.lookup(1) as PDFName | undefined)?.decodeText();
  const components = base === "DeviceGray" || base === "CalGray" ? 1 : base === "DeviceRGB" || base === "CalRGB" ? 3 : null;
  if (!components) return null;
  const hival = (v.lookup(2) as PDFNumber | undefined)?.asNumber();
  if (hival === undefined || hival < 0) return null;
  const lookup = v.lookup(3);
  let palette: Uint8Array;
  if (lookup instanceof PDFRawStream) palette = decodePDFRawStream(lookup).decode();
  else if (lookup instanceof PDFStream) palette = lookup.getContents();
  else if (lookup instanceof PDFHexString) palette = Uint8Array.from(lookup.decodeText(), (c) => c.charCodeAt(0) & 255);
  else if (lookup instanceof PDFString) palette = Uint8Array.from(lookup.decodeText(), (c) => c.charCodeAt(0) & 255);
  else return null;
  if (palette.length < (hival + 1) * components) return null;
  return { components, palette, hival };
}

/** An 8-bit indexed image's samples as the colours its palette gives them (grey, or red, green and blue). */
function expandPalette(s: Samples, palette: { components: number; palette: Uint8Array; hival: number }): Samples {
  const comps = palette.components;
  const data = new Uint8Array(s.width * s.height * comps);
  for (let i = 0; i < s.width * s.height; i++) {
    const at = Math.min(s.data[i] ?? 0, palette.hival) * comps;
    for (let c = 0; c < comps; c++) data[i * comps + c] = palette.palette[at + c]!;
  }
  return { ...s, components: comps, data };
}

/** Replace every reference to object `from` with `to`. */
function redirect(doc: PDFDocument, map: Map<number, PDFRef>): void {
  const fix = (o: PDFObject | undefined, seen: Set<PDFObject>): void => {
    if (!o || seen.has(o)) return;
    seen.add(o);
    const d = o instanceof PDFStream ? o.dict : o;
    if (d instanceof PDFDict) {
      for (const [k, v] of d.entries()) {
        if (v instanceof PDFRef && map.has(v.objectNumber)) d.set(k, map.get(v.objectNumber)!);
        else if (!(v instanceof PDFRef)) fix(v, seen);
      }
    } else if (d instanceof PDFArray) {
      for (let i = 0; i < d.size(); i++) {
        const v = d.get(i);
        if (v instanceof PDFRef && map.has(v.objectNumber)) d.set(i, map.get(v.objectNumber)!);
        else if (!(v instanceof PDFRef)) fix(v, seen);
      }
    }
  };
  const seen = new Set<PDFObject>();
  for (const [, obj] of doc.context.enumerateIndirectObjects()) fix(obj, seen);
  const t = doc.context.trailerInfo as Record<string, PDFObject | undefined>;
  for (const k of ["Root", "Info"]) if (t[k] instanceof PDFRef && map.has((t[k] as PDFRef).objectNumber)) t[k] = map.get((t[k] as PDFRef).objectNumber);
}

function objectBytes(o: PDFObject): string {
  const b = new Uint8Array(o.sizeInBytes());
  o.copyBytesInto(b, 0);
  let s = "";
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192) as unknown as number[]);
  return s;
}

export async function compress(pdf: Pdf, opts: CompressOptions = {}): Promise<{ pdf: Pdf; report: CompressReport }> {
  const maxDpi = opts.maxDpi ?? 150, target = opts.targetDpi ?? 144, quality = opts.jpegQuality ?? 0.75;
  const report: CompressReport = { before: pdf.bytes.length, after: 0, imagesResampled: 0, duplicatesMerged: 0, streamsCompressed: 0, fontsSubset: 0 };
  const { pdf: out } = await editPdf(
    pdf,
    (doc) => {
      if (!opts.keepImages) {
        for (const [num, size] of drawnSizes(doc)) {
          const ref = PDFRef.of(num);
          const img = doc.context.lookup(ref);
          if (!(img instanceof PDFRawStream) || img.dict.get(PDFName.of("ImageMask")) || img.dict.get(PDFName.of("Mask"))) continue;
          const cs = colorSpaceName(doc, img.dict.get(PDFName.of("ColorSpace")));
          const indexed = indexedPalette(doc, img.dict.get(PDFName.of("ColorSpace")));
          if (!indexed && cs !== "DeviceRGB" && cs !== "DeviceGray" && cs !== "ICCBased" && cs !== "CalRGB" && cs !== "CalGray") continue;
          // A /Decode array remaps the samples or the palette: guessing would change how the image looks.
          if (indexed && img.dict.get(PDFName.of("Decode"))) continue;
          const decoded = decodeImage(doc.context, img);
          if (!decoded.ok || decoded.samples.bpc !== 8) continue;
          const s = indexed ? expandPalette(decoded.samples, indexed) : decoded.samples;
          if (s.components !== 1 && s.components !== 3) continue;
          const dpi = Math.min((s.width / Math.max(size.w, 1e-3)) * 72, (s.height / Math.max(size.h, 1e-3)) * 72);
          if (dpi <= maxDpi) continue;
          const k = target / dpi;
          const w = Math.max(1, Math.round(s.width * k)), h = Math.max(1, Math.round(s.height * k));
          const small = resample(s, w, h);
          const jpg = toJpeg(small, quality);
          const keep: Record<string, PDFObject> = {};
          // An indexed image is written as the colours it draws: its palette is gone, so its colour space is too.
          for (const [key, v] of img.dict.entries()) if (!["Filter", "DecodeParms", "Length", "Width", "Height", "BitsPerComponent", "SMask", ...(indexed ? ["ColorSpace"] : [])].includes(key.decodeText())) keep[key.decodeText()] = v;
          if (indexed) keep.ColorSpace = PDFName.of(small.components === 1 ? "DeviceGray" : "DeviceRGB");
          const flate = doc.context.flateStream(small.data, { ...keep, Width: w, Height: h, BitsPerComponent: 8 } as never);
          const candidate = jpg && jpg.length < flate.contents.length ? doc.context.stream(jpg, { ...keep, Width: w, Height: h, BitsPerComponent: 8, Filter: "DCTDecode" } as never) : flate;
          if (candidate.contents.length >= img.contents.length) continue;
          const sm = img.dict.lookup(PDFName.of("SMask"));
          if (sm instanceof PDFRawStream) {
            const m = decodeImage(doc.context, sm);
            if (!m.ok || m.samples.bpc !== 8) continue;
            const ms = resample(m.samples, w, h);
            const mk: Record<string, PDFObject> = {};
            for (const [key, v] of sm.dict.entries()) if (!["Filter", "DecodeParms", "Length", "Width", "Height"].includes(key.decodeText())) mk[key.decodeText()] = v;
            candidate.dict.set(PDFName.of("SMask"), doc.context.register(doc.context.flateStream(ms.data, { ...mk, Width: w, Height: h } as never)));
          }
          doc.context.assign(ref, candidate);
          report.imagesResampled++;
        }
      }
      if (!opts.keepFonts) report.fontsSubset = subsetFonts(doc).fonts;
      // Streams with no filter are Flate-compressed (fonts and images keep their own filters).
      for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
        if (!(obj instanceof PDFRawStream) || obj.dict.get(PDFName.of("Filter")) || obj.contents.length < 64) continue;
        const type = (obj.dict.lookup(PDFName.of("Type")) as PDFName | undefined)?.decodeText();
        if (type === "XRef" || type === "Metadata") continue;
        const keep: Record<string, PDFObject> = {};
        for (const [k, v] of obj.dict.entries()) if (k.decodeText() !== "Length") keep[k.decodeText()] = v;
        const z = doc.context.flateStream(obj.contents, keep as never);
        if (z.contents.length < obj.contents.length) {
          doc.context.assign(ref, z);
          report.streamsCompressed++;
        }
      }
      // Identical objects (fonts, images, resources embedded twice) become one.
      const live = reachable(doc);
      const byBytes = new Map<string, PDFRef>();
      const map = new Map<number, PDFRef>();
      for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
        if (!live.has(ref.objectNumber) || !(obj instanceof PDFStream)) continue;
        const type = (obj.dict.lookup(PDFName.of("Type")) as PDFName | undefined)?.decodeText();
        if (type === "Page" || type === "Pages" || type === "Catalog") continue;
        const key = objectBytes(obj);
        const first = byBytes.get(key);
        if (first) map.set(ref.objectNumber, first);
        else byBytes.set(key, ref);
      }
      if (map.size) redirect(doc, map);
      report.duplicatesMerged = map.size;
    },
    { mode: "rewrite", needs: "modifying" },
  );
  report.after = out.bytes.length;
  return { pdf: out, report };
}

export { PDFNumber };
