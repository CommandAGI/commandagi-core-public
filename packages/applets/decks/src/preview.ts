// The picture of a deck (docs/suggestions.md § previews): its first slide, drawn by the deck's one renderer
// (`renderSlide`, export.ts: the same SVG the editor's stage shows), fit into the tile on the theme's background.
// A slide's image names a file beside the deck: its bytes are read, PNG ones decoded by the renderer, the others
// drawn by the renderer at their own z-position as a data URI of the file.
import { runInWorker } from "@commandagi/document/code";
import { deckFromCode, emptyDeck } from "./code-source";
import { resolveDeck } from "./document";
import { pptxToDeck } from "./import-pptx";
import { renderSlide, type ImageBytes } from "./export";
import { loadScriptFaces } from "./fonts";
import { DECK_NODE, type DeckImageParams } from "./types";
import { fit, palette, type Picture, type PreviewContext, type PreviewFile } from "../../../appkit/workbench/picture.js";

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml" };
const isRef = (src: string) => !!src && !/^(data:|https?:|blob:)/i.test(src);

export async function preview(file: PreviewFile, ctx: PreviewContext): Promise<Picture> {
  const isPptx = /\.pptx$/i.test(file.name);
  const text = isPptx ? "" : new TextDecoder().decode(file.bytes);
  const graph = isPptx ? pptxToDeck(new Uint8Array(file.bytes), file.name.replace(/\.pptx$/i, "")).graph : text.trim() ? deckFromCode((await runInWorker({ path: file.name, source: text, inputs: {} })).graph) : emptyDeck(file.name.replace(/\.deck\.[a-z]+$/i, ""));
  const slide = resolveDeck(graph)[0];
  if (!slide) return null;
  const images: ImageBytes = {};
  for (const e of [...slide.masterElements, ...slide.elements]) {
    if (e.type !== DECK_NODE.image) continue;
    const src = (e.params as DeckImageParams).src ?? "";
    if (!isRef(src)) continue;
    const read = await ctx.read(src);
    if (read) images[e.id] = { bytes: new Uint8Array(read.bytes), mime: MIME[src.split(".").pop()?.toLowerCase() ?? ""] ?? "" };
  }
  await loadScriptFaces();
  const rendered = renderSlide(slide, { images });
  const { width: sw, height: sh } = slide.size;
  const r = fit(sw, sh, ctx.width, ctx.height, { pad: 8 });
  const inner = rendered.svg.replace(/^<svg\b([^>]*?)\swidth="[^"]*"\sheight="[^"]*"/, `<svg$1 x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}"`).replace(/<\/svg>\s*$/, `</svg>`);
  const c = palette(ctx.theme);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${ctx.width}" height="${ctx.height}" viewBox="0 0 ${ctx.width} ${ctx.height}"><rect width="100%" height="100%" fill="${c.bg}"/><rect x="${r.x - 0.5}" y="${r.y - 0.5}" width="${r.w + 1}" height="${r.h + 1}" fill="none" stroke="${c.line}"/>${inner}</svg>`;
}
