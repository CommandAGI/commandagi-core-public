/**
 * IMAGE XOBJECTS AS SAMPLES (ISO 32000-2 §8.9): decode an image's stream to its samples and write samples back as a
 * Flate stream. Redaction cuts pixels with this; compression resamples with it. Read: Flate, LZW, RunLength,
 * ASCIIHex and ASCII85 (with PNG and TIFF predictors) and DCT (JPEG) at 8 bits per component, and 1-bit images.
 * JPEG 2000, JBIG2 and CCITT images are not read: a caller says what it does with one it cannot read.
 */
import jpeg from "jpeg-js";
import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, decodePDFRawStream, type PDFContext, type PDFObject, type PDFRef } from "@cantoo/pdf-lib";

export interface Samples {
  width: number;
  height: number;
  /** Components per pixel (1 grey, 3 RGB, 4 CMYK, n for ICC and DeviceN). */
  components: number;
  /** 8, or 1 for an image mask or a 1-bit image. */
  bpc: 8 | 1;
  /** Rows top to bottom; 1-bit rows are padded to whole bytes. */
  data: Uint8Array;
}

export type DecodeResult = { ok: true; samples: Samples } | { ok: false; why: string };

function componentsOf(context: PDFContext, cs: PDFObject | undefined): number | null {
  const v = cs ? context.lookup(cs) : undefined;
  if (v instanceof PDFName) {
    const n = v.decodeText();
    return n === "DeviceGray" || n === "CalGray" || n === "G" ? 1 : n === "DeviceRGB" || n === "CalRGB" || n === "RGB" ? 3 : n === "DeviceCMYK" || n === "CMYK" ? 4 : n === "Pattern" ? null : null;
  }
  if (v instanceof PDFArray) {
    const kind = (v.lookup(0) as PDFName).decodeText();
    if (kind === "ICCBased") return ((v.lookup(1) as PDFRawStream).dict.lookup(PDFName.of("N")) as PDFNumber).asNumber();
    if (kind === "Indexed" || kind === "I" || kind === "Separation") return 1;
    if (kind === "DeviceN") return (v.lookup(1) as PDFArray).size();
    if (kind === "CalRGB" || kind === "Lab") return 3;
    if (kind === "CalGray") return 1;
  }
  return null;
}

function filtersOf(dict: PDFDict): { names: string[]; parms: (PDFDict | undefined)[] } {
  const f = dict.lookup(PDFName.of("Filter"));
  const p = dict.lookup(PDFName.of("DecodeParms"));
  const names = f instanceof PDFName ? [f.decodeText()] : f instanceof PDFArray ? f.asArray().map((x) => (x as PDFName).decodeText()) : [];
  const parms = p instanceof PDFDict ? [p] : p instanceof PDFArray ? p.asArray().map((x) => (x instanceof PDFDict ? x : undefined)) : [];
  return { names, parms };
}

/** Undo a PNG (10–15) or TIFF (2) predictor. */
function unpredict(data: Uint8Array, parms: PDFDict | undefined): Uint8Array {
  const pred = (parms?.lookup(PDFName.of("Predictor")) as PDFNumber | undefined)?.asNumber() ?? 1;
  if (pred < 2) return data;
  const colors = (parms?.lookup(PDFName.of("Colors")) as PDFNumber | undefined)?.asNumber() ?? 1;
  const bpc = (parms?.lookup(PDFName.of("BitsPerComponent")) as PDFNumber | undefined)?.asNumber() ?? 8;
  const columns = (parms?.lookup(PDFName.of("Columns")) as PDFNumber | undefined)?.asNumber() ?? 1;
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((colors * bpc * columns) / 8);
  if (pred === 2) {
    if (bpc !== 8) throw new Error("a TIFF predictor below 8 bits is not read");
    const out = data.slice();
    for (let r = 0; r * rowLen < out.length; r++) for (let i = bpp; i < rowLen; i++) out[r * rowLen + i] = (out[r * rowLen + i]! + out[r * rowLen + i - bpp]!) & 255;
    return out;
  }
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen);
  let prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowLen + 1)]!;
    const row = data.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1));
    const cur = new Uint8Array(rowLen);
    for (let i = 0; i < rowLen; i++) {
      const a = i >= bpp ? cur[i - bpp]! : 0, b = prev[i]!, c = i >= bpp ? prev[i - bpp]! : 0;
      let v = row[i]!;
      if (type === 1) v += a;
      else if (type === 2) v += b;
      else if (type === 3) v += (a + b) >> 1;
      else if (type === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 255;
    }
    out.set(cur, r * rowLen);
    prev = cur;
  }
  return out;
}

/** Decode a stream's filters (all but an image codec at the end), with predictors. */
export function decodeFilters(context: PDFContext, stream: PDFRawStream): { data: Uint8Array; codec: string | null } {
  const { names, parms } = filtersOf(stream.dict);
  let data = stream.contents;
  let codec: string | null = null;
  for (const [i, name] of names.entries()) {
    if (["DCTDecode", "DCT", "JPXDecode", "JBIG2Decode", "CCITTFaxDecode", "CCF"].includes(name)) {
      if (i !== names.length - 1) throw new Error(`a ${name} image with another filter after it is not read`);
      codec = name === "DCT" ? "DCTDecode" : name === "CCF" ? "CCITTFaxDecode" : name;
      break;
    }
    const one = PDFRawStream.of(context.obj({ Filter: name }) as PDFDict, data);
    data = decodePDFRawStream(one).decode();
    if (name === "FlateDecode" || name === "Fl" || name === "LZWDecode" || name === "LZW") data = unpredict(data, parms[i]);
  }
  return { data, codec };
}

export function decodeImage(context: PDFContext, stream: PDFRawStream): DecodeResult {
  const d = stream.dict;
  const width = (d.lookup(PDFName.of("Width")) as PDFNumber | undefined)?.asNumber() ?? 0;
  const height = (d.lookup(PDFName.of("Height")) as PDFNumber | undefined)?.asNumber() ?? 0;
  const mask = (d.lookup(PDFName.of("ImageMask")) as { asBoolean?: () => boolean } | undefined)?.asBoolean?.() ?? false;
  const bpc = mask ? 1 : ((d.lookup(PDFName.of("BitsPerComponent")) as PDFNumber | undefined)?.asNumber() ?? 8);
  if (!width || !height) return { ok: false, why: "the image has no size" };
  let decoded: { data: Uint8Array; codec: string | null };
  try {
    decoded = decodeFilters(context, stream);
  } catch (e) {
    return { ok: false, why: (e as Error).message };
  }
  if (decoded.codec === "DCTDecode") {
    try {
      const img = jpeg.decode(decoded.data, { useTArray: true, formatAsRGBA: false, maxMemoryUsageInMB: 1024 }) as { width: number; height: number; data: Uint8Array };
      const comps = img.data.length / (img.width * img.height);
      return { ok: true, samples: { width: img.width, height: img.height, components: comps, bpc: 8, data: img.data } };
    } catch (e) {
      return { ok: false, why: `the JPEG could not be decoded: ${(e as Error).message}` };
    }
  }
  if (decoded.codec) return { ok: false, why: `${decoded.codec.replace("Decode", "")} images are not read here` };
  if (mask || bpc === 1) {
    const comps = mask ? 1 : componentsOf(context, d.get(PDFName.of("ColorSpace")));
    if (comps !== 1) return { ok: false, why: "a 1-bit colour image is not read here" };
    return { ok: true, samples: { width, height, components: 1, bpc: 1, data: decoded.data } };
  }
  if (bpc !== 8) return { ok: false, why: `${bpc}-bit images are not read here` };
  const comps = componentsOf(context, d.get(PDFName.of("ColorSpace")));
  if (!comps) return { ok: false, why: "the image's colour space is not read here" };
  if (decoded.data.length < width * height * comps) return { ok: false, why: "the image's data is shorter than its size says" };
  return { ok: true, samples: { width, height, components: comps, bpc: 8, data: decoded.data.subarray(0, width * height * comps) } };
}

/**
 * A new image stream with `samples`, keeping the original's colour space, decode array, intent and mask (a new mask
 * when one is given). A DCT image that comes back without its colour transform is written as Flate.
 */
export function writeImage(context: PDFContext, original: PDFRawStream, samples: Samples, smask?: PDFRef | null): PDFRef {
  const keep: Record<string, PDFObject> = {};
  for (const [k, v] of original.dict.entries()) {
    const key = k.decodeText();
    if (["Filter", "DecodeParms", "Length", "SMask", "Width", "Height", "BitsPerComponent"].includes(key)) continue;
    keep[key] = v;
  }
  const stream = context.flateStream(samples.data, { ...keep, Width: samples.width, Height: samples.height, ...(samples.bpc === 1 && keep.ImageMask ? {} : { BitsPerComponent: samples.bpc }) } as never);
  if (smask) stream.dict.set(PDFName.of("SMask"), smask);
  else if (smask === undefined && original.dict.get(PDFName.of("SMask"))) stream.dict.set(PDFName.of("SMask"), original.dict.get(PDFName.of("SMask"))!);
  return context.register(stream);
}
