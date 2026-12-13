/**
 * WATERMARKS AND BACKGROUNDS (Acrobat's Add Watermark): words or a picture, drawn on every page asked for, over the
 * page's content (a watermark) or under it (a background); turned, at an opacity, and placed where the person chose.
 *
 * Each is a content stream of its own, marked as the app's (`/Artifact <</Type /Pagination /Subtype /Watermark>>
 * BDC … EMC`, ISO 32000-2 §14.8.2.2), so a reader knows it is not the page's own text and the app finds it again to
 * update or remove it. Its template (`/Template`) holds what it was drawn from, so the panel opens on the file's own
 * mark. Positions are on the page as it is shown (its /Rotate and crop box taken into account), as headers and
 * footers are (./pagination.ts).
 */
import { PDFDict, type PDFDocument, type PDFRef } from "@cantoo/pdf-lib";
import type { Pdf, Rgb } from "./document.ts";
import { editPdf, type EditOptions } from "./edit.ts";
import { pageRefs, parseRanges } from "./organize.ts";
import { appendStream, contentRefs, kindOf, kindPrefix, shownFrame, stripStreams, templateOf } from "./pagination.ts";
import { Fonts, utf16, type Family } from "./unicode.ts";

/** Where the mark's centre sits on the shown page. */
export type WatermarkPosition = "center" | "top-left" | "top" | "top-right" | "left" | "right" | "bottom-left" | "bottom" | "bottom-right";

export interface Watermark {
  /** The words drawn. A watermark is words or a picture, not both. */
  text?: string;
  /** A picture drawn instead of words. */
  image?: { bytes: Uint8Array; type: "png" | "jpeg" };
  /** The picture's file name, kept in the mark's template so the panel can say what it was. */
  name?: string;
  /** The words' size in points (default 48). */
  size?: number;
  /** The words' colour (default [0.5, 0.5, 0.5], a grey). */
  color?: Rgb;
  /** How solid the mark is, 0..1 (default 0.15). */
  opacity?: number;
  /** Degrees counter-clockwise (default 45 for words, 0 for a picture). */
  rotation?: number;
  /** A picture's width as a share of the page's width (default 0.5). */
  scale?: number;
  position?: WatermarkPosition;
  /** Draw it under the page's content (a background), rather than over it. */
  behind?: boolean;
  /** Which pages ("1-3, 8-"; absent: every page). */
  pages?: string;
  /** The words' face (default sans). */
  family?: Family;
}

/** What the file holds of its watermark: no picture's bytes are read back; the template says one was drawn. */
export interface WatermarkInfo extends Omit<Watermark, "image"> {
  image: boolean;
}

const n = (x: number) => (Math.round(x * 1000) / 1000).toString();
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** The mark's centre in shown coordinates: nine places, each a quarter of the page in from its edges. */
function anchorOf(position: WatermarkPosition, w: number, h: number): [number, number] {
  const x = position.endsWith("left") ? w / 4 : position.endsWith("right") ? (w * 3) / 4 : w / 2;
  const y = position.startsWith("top") ? (h * 3) / 4 : position.startsWith("bottom") ? h / 4 : h / 2;
  return [x, y];
}

/** The mark drawn on one page, as a content stream marked as this app's artifact. */
function markStream(kind: "Watermark" | "Background", frame: { w: number; h: number; m: number[] }, at: [number, number], rotation: number, colour: Rgb | null, draw: (into: string[]) => void, template: unknown): string {
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const body: string[] = [];
  draw(body);
  const head = [
    `/Artifact <</Type /Pagination /Subtype /${kind} /Template ${utf16(JSON.stringify(template))}>> BDC`,
    "q",
    `${frame.m.map(n).join(" ")} cm`,
    "q",
    `${n(cos)} ${n(sin)} ${n(-sin)} ${n(cos)} ${n(at[0])} ${n(at[1])} cm`,
    `/${kindPrefix(kind)}GS0 gs`,
  ];
  if (colour) head.push(`${n(colour[0])} ${n(colour[1])} ${n(colour[2])} rg`);
  return [...head, ...body, "Q", "Q", "EMC"].join("\n");
}

/**
 * Draw a watermark (or, with `behind`, a background) on the pages asked for. A file that already has one has it
 * replaced, whichever kind it was.
 */
export async function setWatermark(pdf: Pdf, spec: Watermark, opts: EditOptions = {}): Promise<Pdf> {
  const text = spec.text?.trim() ?? "";
  if (text && spec.image) throw new Error("a watermark is words or a picture, not both");
  if (!text && !spec.image) throw new Error("a watermark needs words or a picture");
  const kind = spec.behind ? "Background" : "Watermark";
  const opacity = clamp(spec.opacity ?? 0.15, 0.01, 1);
  const rotation = spec.rotation ?? (spec.image ? 0 : 45);
  const position = spec.position ?? "center";
  const size = clamp(spec.size ?? 48, 1, 2000);
  const scale = clamp(spec.scale ?? 0.5, 0.01, 10);
  const colour: Rgb = spec.color ?? [0.5, 0.5, 0.5];
  const template = {
    ...(text ? { text } : {}),
    ...(spec.image ? { image: spec.name ?? "picture" } : {}),
    size,
    color: colour,
    opacity,
    rotation,
    ...(spec.image ? { scale } : {}),
    position,
    behind: kind === "Background",
    ...(spec.pages?.trim() ? { pages: spec.pages.trim() } : {}),
    ...(spec.family ? { family: spec.family } : {}),
  };
  return (
    await editPdf(
      pdf,
      async (doc: PDFDocument) => {
        const pages = pageRefs(doc).map((r) => doc.context.lookup(r) as PDFDict);
        stripStreams(doc, pages, ["Watermark", "Background"]);
        const which = spec.pages?.trim() ? [...new Set(parseRanges(spec.pages, pages.length).flat())].sort((a, b) => a - b) : pages.map((_, i) => i);
        if (!which.length) throw new Error("no page is in that range");
        const prefix = kindPrefix(kind);
        const gs: PDFRef = doc.context.register(doc.context.obj({ Type: "ExtGState", ca: opacity, CA: opacity }));
        const setter = text ? await new Fonts(doc).typeset([text], { ...(spec.family ? { family: spec.family } : {}) }, prefix) : null;
        const image = spec.image ? (spec.image.type === "png" ? await doc.embedPng(spec.image.bytes) : await doc.embedJpg(spec.image.bytes)) : null;
        const imageName = `${prefix}Im0`;
        for (const i of which) {
          const page = pages[i]!;
          const frame = shownFrame(page);
          const width = setter ? setter.width(text, size) : scale * frame.w;
          const height = image ? (width * image.height) / image.width : 0;
          const draw = (body: string[]) => {
            if (setter) body.push("BT", setter.show(text, size, -width / 2, -size * 0.35), "ET");
            else if (image) body.push(`${n(width)} 0 0 ${n(height)} ${n(-width / 2)} ${n(-height / 2)} cm`, `/${imageName} Do`);
          };
          const content = markStream(kind, frame, anchorOf(position, frame.w, frame.h), rotation, setter ? colour : null, draw, template);
          appendStream(doc, page, content, { ...(setter ? { fonts: setter.resources } : {}), extGState: { [`${prefix}GS0`]: gs }, ...(image ? { xObject: { [imageName]: image.ref } } : {}) }, kind === "Background" ? "before" : "after");
        }
      },
      { needs: "modifying", ...opts },
    )
  ).pdf;
}

/** The watermark (or background) the file holds, from its first page that has one; null: it has none. */
export async function watermarkOf(pdf: Pdf): Promise<WatermarkInfo | null> {
  const { PDFDocument } = await import("@cantoo/pdf-lib");
  const doc = await PDFDocument.load(pdf.bytes, { updateMetadata: false, ...(pdf.password !== undefined ? { password: pdf.password } : {}), ignoreEncryption: pdf.password === undefined });
  for (const ref of pageRefs(doc)) {
    const page = doc.context.lookup(ref) as PDFDict;
    for (const r of contentRefs(doc, page)) {
      const kind = kindOf(doc, r);
      if (kind !== "Watermark" && kind !== "Background") continue;
      const held = (templateOf(doc, r) ?? {}) as Record<string, unknown>;
      const picture = typeof held.image === "string";
      return {
        ...(typeof held.text === "string" ? { text: held.text } : {}),
        image: picture,
        ...(picture ? { name: held.image as string } : {}),
        ...(typeof held.size === "number" ? { size: held.size } : {}),
        ...(Array.isArray(held.color) ? { color: held.color as Rgb } : {}),
        ...(typeof held.opacity === "number" ? { opacity: held.opacity } : {}),
        ...(typeof held.rotation === "number" ? { rotation: held.rotation } : {}),
        ...(typeof held.scale === "number" ? { scale: held.scale } : {}),
        ...(typeof held.position === "string" ? { position: held.position as WatermarkPosition } : {}),
        behind: kind === "Background",
        ...(typeof held.pages === "string" ? { pages: held.pages } : {}),
        ...(typeof held.family === "string" ? { family: held.family as Family } : {}),
      };
    }
  }
  return null;
}

/** Take the watermark (or background) this app drew off every page. */
export async function removeWatermark(pdf: Pdf, opts: EditOptions = {}): Promise<Pdf> {
  return (
    await editPdf(
      pdf,
      (doc) => {
        const removed = stripStreams(doc, pageRefs(doc).map((r) => doc.context.lookup(r) as PDFDict), ["Watermark", "Background"]);
        if (!removed) throw new Error("the document has no watermark to remove");
      },
      { needs: "modifying", ...opts },
    )
  ).pdf;
}

// ── the operation's parameters (declarations.ts; `declarations.schemas.json` is generated from these types) ──────────

/** Add watermark as its op panel asks for it: words or one picture, one style and place for every page marked. */
export interface WatermarkParams {
  /**
   * The words drawn.
   * @default "CONFIDENTIAL"
   */
  text: string;
  /**
   * A picture (PNG or JPEG) of the document's folder drawn instead of words.
   * @pick watermarkImage
   */
  image?: string;
  /**
   * The words' size, in points.
   * @unit pt
   * @minimum 4
   * @maximum 400
   * @default 48
   */
  size: number;
  /**
   * The words' colour.
   * @widget color
   * @pattern ^#[0-9a-fA-F]{6}$
   * @default "#808080"
   */
  color: string;
  /**
   * How solid the mark is (0.15 is 15%).
   * @unit %
   * @minimum 0.01
   * @maximum 1
   * @step 0.01
   * @default 0.15
   */
  opacity: number;
  /**
   * Degrees counter-clockwise.
   * @unit deg
   * @minimum -180
   * @maximum 180
   * @default 45
   */
  rotation: number;
  /**
   * Where the mark's centre sits on the page.
   * @default "center"
   */
  position: WatermarkPosition;
  /**
   * Draw under the page's text and pictures, as a background.
   * @default false
   */
  behind: boolean;
  /**
   * The pages marked, 1-based ("1-3, 8-"). Empty: every page.
   * @default ""
   */
  pages: string;
}

const rgbOfHex = (hex: string): Rgb => {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) throw new Error(`"${hex}" is a colour as #rrggbb`);
  return [parseInt(m[1]!, 16) / 255, parseInt(m[2]!, 16) / 255, parseInt(m[3]!, 16) / 255];
};

/** The engine's watermark for the panel's values; `image` is the chosen picture's bytes (its ref is `p.image`). */
export function watermarkSpec(p: WatermarkParams, image: Uint8Array | null): Watermark {
  const name = p.image?.trim();
  if (name && !image) throw new Error(`${name} could not be read`);
  return {
    ...(name && image ? { image: { bytes: image, type: /\.png$/i.test(name) ? "png" : "jpeg" }, name: name.split("/").pop()! } : { text: p.text }),
    size: p.size,
    color: rgbOfHex(p.color),
    opacity: p.opacity,
    rotation: p.rotation,
    position: p.position,
    behind: p.behind,
    ...(p.pages.trim() ? { pages: p.pages.trim() } : {}),
  };
}

/** The panel's values for a file's watermark, so the panel opens on it (a picture has to be chosen again). */
export function watermarkParams(info: WatermarkInfo): Partial<WatermarkParams> {
  const grey = (info.color ?? [0.5, 0.5, 0.5]).map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("");
  return {
    text: info.image ? "" : (info.text ?? ""),
    size: info.size ?? 48,
    color: `#${grey}`,
    opacity: info.opacity ?? 0.15,
    rotation: info.rotation ?? 45,
    position: info.position ?? "center",
    behind: info.behind === true,
    pages: info.pages ?? "",
  };
}
