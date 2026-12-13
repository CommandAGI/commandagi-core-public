/**
 * A scene as a PDF file: one page per scene, vector paths, text in the standard faces, images as pixels.
 *
 * No dependency but the zlib the PNG codec already uses. Each scene is one page of its bounds' size (a `px` scene at
 * its `dpi`, 96 by default, so a 1280 × 720 artboard is a 960 × 720 pt page). Paths stay paths (lines and cubic
 * curves, fill rule, stroke width, caps, joins and dashes); text is set in the PDF's own Helvetica, Times or Courier
 * at the plan's cluster positions, so it is selectable; an image is its pixels, compressed.
 *
 * What a PDF page cannot say here is reported, never silently drawn otherwise: a gradient is its middle stop
 * (`gradient-flattened`), a blend mode, mask, effect or eraser is drawn as a plain node, a character outside
 * WinAnsi is a `?` (`text-not-encodable`), an image with no pixels or a renderable with no source is dropped.
 */
import { zlibSync } from "fflate";
import { rectOfSize } from "../../image/region.js";
import type { Surface2D } from "../../image/surface.js";
import type { Mat2D, Path, Rect } from "../geometry.js";
import { fitRect, sceneDigest, type ImageRef, type Paint, type Scene2D, type SceneNode, type SceneText, type Stroke } from "../scene.js";
import { emptyReport, FINAL_POLICY, type Degradation, type RenderReport } from "../runtime.js";
import type { Rgba } from "../../color/css.js";
import { clusterSpans } from "../../text/clusters.js";

export interface PdfResolver {
  /** The pixels of an image node. */
  image?(ref: ImageRef): Surface2D | null;
  /** The scene a renderable names (a linked drawing), when it is vector. */
  renderable?(ref: { locator: string; view?: string }): Scene2D | Surface2D | null;
}

export interface PdfOptions {
  title?: string;
  producer?: string;
}

const n = (v: number) => (Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : "0");
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** WinAnsi (cp1252) codes for the characters above Latin-1's printable range that it holds. */
const WIN_ANSI: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88,
  0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93,
  0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b,
  0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
};

/** The standard face nearest a family: a serif to Times, a monospace to Courier, the rest to Helvetica. */
function standardFace(family: string, weight: number, style: string): string {
  const f = family.toLowerCase();
  const bold = weight >= 600, italic = style !== "normal";
  if (/mono|courier|code|consol/.test(f)) return `Courier${bold || italic ? `-${bold ? "Bold" : ""}${italic ? "Oblique" : ""}` : ""}`;
  if (/serif|times|georgia|garamond|roman/.test(f) && !/sans/.test(f))
    return bold && italic ? "Times-BoldItalic" : bold ? "Times-Bold" : italic ? "Times-Italic" : "Times-Roman";
  return `Helvetica${bold || italic ? `-${bold ? "Bold" : ""}${italic ? "Oblique" : ""}` : ""}`;
}

interface Ctx {
  out: string[];
  degradations: Degradation[];
  resolver: PdfResolver;
  fonts: Map<string, string>;
  images: { name: string; surface: Surface2D }[];
  opacities: Map<string, string>;
}

/** The colour a paint draws with on a PDF page: a solid as itself, a gradient as its middle stop. */
function colorOf(paint: Paint | undefined, ctx: Ctx, nodeId: string): Rgba | null {
  if (!paint || paint.kind === "none") return null;
  if (paint.kind === "solid") return paint.color;
  if (paint.kind === "pattern") {
    ctx.degradations.push({ code: "pattern-unsupported", detail: "a pattern paint has no expression in this PDF backend", severity: "dropped", nodeId });
    return null;
  }
  if (!paint.stops.length) return null;
  ctx.degradations.push({ code: "gradient-flattened", detail: "the gradient is drawn as its middle stop's colour", severity: "approximation", nodeId });
  return paint.stops[Math.floor((paint.stops.length - 1) / 2)]!.color;
}

/** An ExtGState of this fill and stroke opacity, named once per page set. */
function alphaState(ctx: Ctx, fill: number, stroke: number): string {
  const key = `${n(fill)}/${n(stroke)}`;
  let name = ctx.opacities.get(key);
  if (!name) ctx.opacities.set(key, (name = `GS${ctx.opacities.size}`));
  return name;
}

function pathOps(path: Path): string {
  const c: string[] = [];
  for (const sp of path.subpaths) {
    c.push(`${n(sp.start.x)} ${n(sp.start.y)} m`);
    for (const s of sp.segments)
      c.push(s.c1 && s.c2 ? `${n(s.c1.x)} ${n(s.c1.y)} ${n(s.c2.x)} ${n(s.c2.y)} ${n(s.to.x)} ${n(s.to.y)} c` : `${n(s.to.x)} ${n(s.to.y)} l`);
    if (sp.closed) c.push("h");
  }
  return c.join(" ");
}

const rgbOps = (c: Rgba, op: "rg" | "RG") => `${n(clamp01(c[0]))} ${n(clamp01(c[1]))} ${n(clamp01(c[2]))} ${op}`;

function strokeOps(stroke: Stroke): string {
  const caps = { butt: 0, round: 1, square: 2 } as Record<string, number>;
  const joins = { miter: 0, round: 1, bevel: 2 } as Record<string, number>;
  const c = [`${n(stroke.width)} w`];
  if (stroke.cap) c.push(`${caps[stroke.cap] ?? 0} J`);
  if (stroke.join) c.push(`${joins[stroke.join] ?? 0} j`);
  if (stroke.miterLimit != null) c.push(`${n(stroke.miterLimit)} M`);
  c.push(`[${(stroke.dash ?? []).map(n).join(" ")}] ${n(stroke.dashOffset ?? 0)} d`);
  return c.join(" ");
}

function emitNode(node: SceneNode, ctx: Ctx): void {
  if (node.visible === false) return;
  const unsupported = (code: string, what: string) =>
    ctx.degradations.push({ code, detail: `${what} has no expression in this PDF backend; the node is drawn without it`, severity: "approximation", nodeId: node.id });
  if (node.blend && node.blend !== "normal") unsupported("blend-unsupported", `blend mode "${node.blend}"`);
  if (node.mask) unsupported("mask-unsupported", "a mask");
  if (node.effects?.length) unsupported("effect-unsupported", "an effect");
  if (node.erase) unsupported("erase-unsupported", "an eraser");
  ctx.out.push("q");
  if (node.transform) ctx.out.push(`${node.transform.map(n).join(" ")} cm`);
  if (node.clip) ctx.out.push(`${pathOps(node.clip)} W${node.clipRule === "evenodd" ? "*" : ""} n`);
  const alpha = node.opacity != null && node.opacity < 1 ? node.opacity : 1;
  switch (node.kind) {
    case "group":
      if (alpha < 1) unsupported("group-opacity-approximated", "a group's opacity");
      for (const child of node.children) emitNode(child, ctx);
      break;
    case "path": {
      const fill = colorOf(node.fill, ctx, node.id);
      const stroke = node.stroke && node.stroke.width > 0 ? colorOf(node.stroke.paint, ctx, node.id) : null;
      if (!fill && !stroke) break;
      const fa = (fill?.[3] ?? 1) * alpha, sa = (stroke?.[3] ?? 1) * alpha;
      if (fa < 1 || sa < 1) ctx.out.push(`/${alphaState(ctx, fa, sa)} gs`);
      if (fill) ctx.out.push(rgbOps(fill, "rg"));
      if (stroke) ctx.out.push(rgbOps(stroke, "RG"), strokeOps(node.stroke!));
      const even = node.fillRule === "evenodd" ? "*" : "";
      ctx.out.push(`${pathOps(node.path)} ${fill && stroke ? `B${even}` : fill ? `f${even}` : "S"}`);
      break;
    }
    case "text":
      emitText(node, ctx, alpha);
      break;
    case "image": {
      const surface = ctx.resolver.image?.(node.image) ?? null;
      if (!surface) {
        ctx.degradations.push({ code: "image-not-decodable", detail: `the image ${node.image.id} has no pixels here`, severity: "dropped", nodeId: node.id });
        break;
      }
      emitImage(surface, node.rect, node.fit, ctx);
      break;
    }
    case "renderable": {
      const resolved = ctx.resolver.renderable?.(node.ref) ?? null;
      if (!resolved) {
        ctx.degradations.push({ code: "renderable-unresolved", detail: `${node.ref.locator} could not be resolved`, severity: "dropped", nodeId: node.id });
        break;
      }
      if ("descriptor" in resolved) {
        emitImage(resolved as Surface2D, node.rect, node.fit, ctx);
        break;
      }
      const sub = resolved as Scene2D;
      // A crop is the part of the referenced scene that is fitted, in the scene's own units; the rest stays out.
      const src = node.crop ?? sub.bounds;
      const place = fitRect(src, node.rect, node.fit);
      const sx = src.width > 0 ? place.rect.width / src.width : 1;
      const sy = src.height > 0 ? place.rect.height / src.height : 1;
      if (node.crop) ctx.out.push(`${n(place.rect.x)} ${n(place.rect.y)} ${n(place.rect.width)} ${n(place.rect.height)} re W n`);
      ctx.out.push(`${n(sx)} 0 0 ${n(sy)} ${n(place.rect.x - src.x * sx)} ${n(place.rect.y - src.y * sy)} cm`);
      for (const child of sub.nodes) emitNode(child, ctx);
      break;
    }
  }
  ctx.out.push("Q");
}

/** An image's pixels over its rect: the unit square scaled there and flipped, as the page is y-down. */
function emitImage(surface: Surface2D, rect: Rect, fit: Parameters<typeof fitRect>[2], ctx: Ctx): void {
  const { width, height } = surface.descriptor.extent;
  if (!width || !height) return;
  const place = fitRect({ width, height }, rect, fit);
  const name = `Im${ctx.images.length}`;
  ctx.images.push({ name, surface });
  const r = place.rect;
  ctx.out.push(`q ${n(r.width)} 0 0 ${n(-r.height)} ${n(r.x)} ${n(r.y + r.height)} cm /${name} Do Q`);
}

function emitText(node: SceneText, ctx: Ctx, alpha: number): void {
  for (const line of node.layout.lines)
    for (const run of line.runs) {
      const color = (run.style.color ?? (node.fill?.kind === "solid" ? node.fill.color : [0, 0, 0, 1])) as Rgba;
      const face = standardFace(run.font.resolved ?? run.font.family, run.font.weight, run.font.style);
      let font = ctx.fonts.get(face);
      if (!font) ctx.fonts.set(face, (font = `F${ctx.fonts.size + 1}`));
      const a = (color[3] ?? 1) * alpha;
      const parts: string[] = [];
      for (const s of clusterSpans(run, node.layout.plainText)) {
        if (!s.text.trim()) continue;
        let bad = false;
        const bytes = [...s.text].map((ch) => {
          const cp = ch.codePointAt(0)!;
          const code = cp >= 0x20 && cp <= 0x7e ? cp : cp >= 0xa0 && cp <= 0xff ? cp : WIN_ANSI[cp];
          if (code == null) bad = true;
          return code ?? 0x3f;
        });
        if (bad)
          ctx.degradations.push({ code: "text-not-encodable", detail: `"${s.text}" is outside the standard faces' characters; drawn as ?`, severity: "approximation", nodeId: node.id });
        const literal = bytes.map((b) => (b === 0x28 || b === 0x29 || b === 0x5c ? `\\${String.fromCharCode(b)}` : b < 0x80 ? String.fromCharCode(b) : `\\${b.toString(8)}`)).join("");
        // The page is y-down; a text matrix with d = -1 sets the glyphs upright in it.
        parts.push(`1 0 0 -1 ${n(node.origin.x + s.x)} ${n(node.origin.y + run.baseline)} Tm (${literal}) Tj`);
      }
      if (!parts.length) continue;
      ctx.out.push(`q${a < 1 ? ` /${alphaState(ctx, a, a)} gs` : ""} ${rgbOps(color, "rg")} BT /${font} ${n(run.style.sizePx)} Tf ${parts.join(" ")} ET Q`);
    }
}

/** An image's pixels as a Flate RGB stream and its alpha as a soft mask, both 8 bits a sample. */
function imageStreams(surface: Surface2D): { rgb: Uint8Array; alpha: Uint8Array | null } {
  const { width, height } = surface.descriptor.extent;
  const d = surface.data, float = !(d instanceof Uint8ClampedArray), pre = surface.descriptor.alphaMode === "premultiplied";
  const rgb = new Uint8Array(width * height * 3), alpha = new Uint8Array(width * height);
  let opaque = true;
  for (let i = 0; i < width * height; i++) {
    const k = float ? 255 : 1;
    const a = d[i * 4 + 3]! * k;
    const un = pre && a > 0 ? 255 / a : 1;
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.max(0, Math.min(255, Math.round(d[i * 4 + c]! * k * un)));
    alpha[i] = Math.max(0, Math.min(255, Math.round(a)));
    if (alpha[i]! < 255) opaque = false;
  }
  return { rgb: zlibSync(rgb), alpha: opaque ? null : zlibSync(alpha) };
}

/** Every scene as one page of a PDF file, and what the file could not hold. */
export function renderScenesToPdf(scenes: Scene2D[], resolver: PdfResolver = {}, options: PdfOptions = {}): { bytes: Uint8Array; report: RenderReport } {
  const first = scenes[0];
  const size = first?.bounds ?? { x: 0, y: 0, width: 1, height: 1 };
  const report = emptyReport(
    "commandagi/pdf",
    "1",
    {
      region: rectOfSize(size.width, size.height),
      scale: 1,
      target: { sampleFormat: "rgba8", colorSpace: "srgb", alphaMode: "straight", storage: "cpu", extent: { width: Math.round(size.width), height: Math.round(size.height) } },
      policy: FINAL_POLICY,
    },
    first ? sceneDigest(first) : "empty",
  );
  const ctx: Ctx = { out: [], degradations: report.degradations, resolver, fonts: new Map(), images: [], opacities: new Map() };
  // Objects are numbered as they are pushed; 1 is the catalog and 2 the page tree, filled in at the end.
  const objects: (string | Uint8Array)[] = ["", ""];
  const add = (o: string | Uint8Array) => objects.push(o) as number;
  const pageIds: number[] = [];
  const pageImages: { name: string; surface: Surface2D }[][] = [];
  const contents: string[] = [];
  const sizes: [number, number][] = [];
  for (const scene of scenes) {
    const k = scene.unit === "pt" ? 1 : scene.unit === "mm" ? 72 / 25.4 : scene.unit === "in" ? 72 : 72 / (scene.dpi ?? 96);
    const b = scene.bounds;
    const w = b.width * k, h = b.height * k;
    ctx.out = [`${n(k)} 0 0 ${n(-k)} ${n(-b.x * k)} ${n(h + b.y * k)} cm`];
    ctx.images = [];
    const bg = colorOf(scene.background, ctx, "background");
    if (bg) ctx.out.push(`${rgbOps(bg, "rg")} ${n(b.x)} ${n(b.y)} ${n(b.width)} ${n(b.height)} re f`);
    for (const node of scene.nodes) emitNode(node, ctx);
    contents.push(ctx.out.join("\n"));
    pageImages.push(ctx.images);
    sizes.push([w, h]);
  }
  const fontIds = new Map<string, number>();
  for (const [face, name] of ctx.fonts) fontIds.set(name, add(`<< /Type /Font /Subtype /Type1 /BaseFont /${face} /Encoding /WinAnsiEncoding >>`));
  const gsIds = new Map<string, number>();
  for (const [key, name] of ctx.opacities) {
    const [fa, sa] = key.split("/");
    gsIds.set(name, add(`<< /Type /ExtGState /ca ${fa} /CA ${sa} >>`));
  }
  const fontDict = `<< ${[...fontIds].map(([name, id]) => `/${name} ${id} 0 R`).join(" ")} >>`;
  const gsDict = `<< ${[...gsIds].map(([name, id]) => `/${name} ${id} 0 R`).join(" ")} >>`;
  contents.forEach((content, i) => {
    const xobjects: string[] = [];
    for (const { name, surface } of pageImages[i]!) {
      const { width, height } = surface.descriptor.extent;
      const { rgb, alpha } = imageStreams(surface);
      const mask = alpha ? add(streamObject(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, alpha)) : 0;
      const id = add(streamObject(`/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode${mask ? ` /SMask ${mask} 0 R` : ""}`, rgb));
      xobjects.push(`/${name} ${id} 0 R`);
    }
    const contentId = add(streamObject("", latin1(content)));
    const [w, h] = sizes[i]!;
    pageIds.push(
      add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(w)} ${n(h)}] /Contents ${contentId} 0 R /Resources << /Font ${fontDict} /ExtGState ${gsDict} /XObject << ${xobjects.join(" ")} >> >> >>`),
    );
  });
  const info = add(`<< /Producer (${pdfString(options.producer ?? "CommandAGI")})${options.title ? ` /Title (${pdfString(options.title)})` : ""} >>`);
  objects[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  for (const name of ctx.fonts.keys()) report.fonts.push({ family: name, resolved: name, weight: 400, style: "normal", source: "builtin-metrics" } as RenderReport["fonts"][number]);
  return { bytes: writeFile(objects, info), report };
}

const pdfString = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`).replace(/[^\x20-\x7e]/g, "?");
const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

function streamObject(dict: string, data: Uint8Array): Uint8Array {
  const head = latin1(`<< ${dict} /Length ${data.length} >>\nstream\n`), tail = latin1("\nendstream");
  const out = new Uint8Array(head.length + data.length + tail.length);
  out.set(head, 0);
  out.set(data, head.length);
  out.set(tail, head.length + data.length);
  return out;
}

function writeFile(objects: (string | Uint8Array)[], info: number): Uint8Array {
  const chunks: Uint8Array[] = [latin1("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")];
  let length = chunks[0]!.length;
  const offsets: number[] = [];
  const push = (c: Uint8Array) => {
    chunks.push(c);
    length += c.length;
  };
  objects.forEach((o, i) => {
    offsets.push(length);
    push(latin1(`${i + 1} 0 obj\n`));
    push(typeof o === "string" ? latin1(o) : o);
    push(latin1("\nendobj\n"));
  });
  const xref = length;
  push(
    latin1(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}` +
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
    ),
  );
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
