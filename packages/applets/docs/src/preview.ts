// The picture of a page (docs/suggestions.md § previews): the top of its first page, laid out by the page's own print
// HTML (render-model.ts `docToPrintHtml`, what the PDF export prints) at its paper's width, with its paper's margin.
// An image a page names is read beside it and carried as a data: URL (a picture loads nothing). A file that is not a
// page in code is read as the editor reads it, as markdown (`docFromMarkdown`): an `.mdx` file, which this editor
// opens by default. (`.md` and `.markdown` open in the shell's document editor, which draws them.)
import { runInWorker } from "@commandagi/document/code";
import { pageCode } from "./code-source";
import { docFromMarkdown, PAPER_SIZES } from "./document";
import { docToPrintHtml } from "./render-model";
import { dataUrl, htmlPage, palette, type Picture, type PreviewContext, type PreviewFile } from "../../../appkit/workbench/picture.js";

const CODE = /\.page\.[a-z]+$/i;
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", svg: "image/svg+xml" };

export async function preview(file: PreviewFile, ctx: PreviewContext): Promise<Picture> {
  const text = new TextDecoder().decode(file.bytes);
  const doc = CODE.test(file.name)
    ? pageCode(file.name.replace(CODE, "") || "Page", file.name).declared(text.trim() ? await runInWorker({ path: file.name, source: text, inputs: {} }) : null).doc
    : docFromMarkdown(text, file.name.replace(/\.[^.]+$/, ""));
  const paper = PAPER_SIZES[doc.page?.paper ?? "letter"];
  // The print HTML as XHTML (a <foreignObject> is XML): parsed by the browser, its body serialized.
  const parsed = new DOMParser().parseFromString(docToPrintHtml(doc), "text/html");
  for (const img of [...parsed.querySelectorAll("img")]) {
    const src = img.getAttribute("src") ?? "";
    if (/^data:/i.test(src)) continue;
    const read = /^(https?:|blob:)/i.test(src) ? null : await ctx.read(src);
    if (read) img.setAttribute("src", await dataUrl(read.bytes, MIME[src.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream"));
    else img.remove();
  }
  // The print CSS styles <body>; here the page is a div, with the margin the editor's page and the printed page have.
  const css = (parsed.querySelector("style")?.textContent ?? "").replace(/@page\s*\{[^}]*\}/g, "").replace(/\bhtml,\s*body\b/g, ".cagi-page").replace(/\bbody\b/g, ".cagi-page");
  const serializer = new XMLSerializer();
  const body = [...parsed.body.childNodes].map((n) => serializer.serializeToString(n)).join("");
  const html = `<style>${css.replace(/</g, "\\3c ")}</style><div class="cagi-page" style="padding:${paper.margin}px;width:${paper.width}px;min-height:${paper.height}px;background:#fff">${body}</div>`;
  return htmlPage(html, { width: ctx.width, height: ctx.height, pageWidth: paper.width, pageHeight: paper.height, crop: "top", backdrop: palette(ctx.theme).bg, pad: 10 });
}
