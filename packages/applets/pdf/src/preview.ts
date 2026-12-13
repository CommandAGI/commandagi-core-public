// The pictures of the PDF app's files (docs/suggestions.md § previews): page 1, drawn by the app's own pdf.js path
// (`Pdf.render`, raster.ts). A `.pdf.tsx` (or .jsx, .py, .rs) is run and built as the app builds it (`buildPdf`), and
// page 1 of the built file is its picture.
import { runInWorker } from "@commandagi/document/code";
import { declaredOf } from "@commandagi/document/code/documents";
import type { Picture, PreviewContext, PreviewFile } from "../../../appkit/workbench/picture.js";
import { DENSITY, drawFitted, palette, surface } from "../../../appkit/workbench/picture.js";
import { buildPdf, type PdfDoc } from "./code.ts";
import { openPdf, type Pdf } from "./document.ts";
import { renderPageCanvas } from "./raster.ts";

const CODE = /\.pdf\.(tsx|jsx|py|rs)$/i;

/** Page 1 of `pdf`, white, fit into the tile on the theme's background; at most twice the tile's pixels. */
async function firstPage(pdf: Pdf, ctx: PreviewContext): Promise<Picture> {
  const page = await pdf.page(0);
  const [x0, y0, x1, y1] = page.view as [number, number, number, number];
  const turned = page.rotate % 180 !== 0, w = turned ? y1 - y0 : x1 - x0, h = turned ? x1 - x0 : y1 - y0;
  const scale = Math.min((ctx.width * DENSITY) / w, (ctx.height * DENSITY) / h);
  const canvas = await renderPageCanvas(pdf, 0, { dpi: 72 * scale });
  const s = surface(ctx.width, ctx.height);
  drawFitted(s, canvas as unknown as CanvasImageSource, canvas.width, canvas.height, { background: palette(ctx.theme).bg, pad: 6 });
  return s.canvas;
}

export async function preview(file: PreviewFile, ctx: PreviewContext): Promise<Picture> {
  let pdf: Pdf;
  if (CODE.test(file.name)) {
    const text = new TextDecoder().decode(file.bytes);
    if (!text.trim()) return null;
    const { doc } = declaredOf<PdfDoc>(file.path, text, await runInWorker({ path: file.path, source: text, inputs: {} }));
    if (!doc?.pages?.length) return null;
    const read = async (ref: string) => {
      const f = await ctx.read(ref);
      if (!f) throw new Error(`${ref} is not there`);
      return new Uint8Array(f.bytes);
    };
    pdf = (await buildPdf(doc, { read, file: file.name.replace(CODE, ".pdf") })).pdf;
  } else pdf = await openPdf(file.bytes);
  try {
    return await firstPage(pdf, ctx);
  } finally {
    await pdf.close().catch(() => {});
  }
}
