// The pure render entrypoint: a page (what a `.page.tsx` declares) → PDF/DOCX bytes via the ONE isomorphic export core
// (@commandagi/app-docs). Kept separate from main.ts (the HTTP server) so tools/selfcheck can
// render without binding a port. DOCX is built from the render plan; the PDF is the editor's own layout and composer.
import { isDoc, sanitizeDoc, docRenderPlan, type DocRenderOptions } from "@commandagi/app-docs";
import { exportPdf } from "./export-pdf.js";
import { exportDocx } from "./export-docx.js";

export const MIME: Record<"pdf" | "docx", string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

/** Render a page to PDF/DOCX bytes via the shared export core. */
export async function renderDoc(
  page: unknown,
  format: "pdf" | "docx",
  options: DocRenderOptions = {},
): Promise<{ bytes: Buffer; mime: string }> {
  if (!isDoc(page)) throw new Error("invalid page: expected { format: 'page', version, blocks }");
  const doc = sanitizeDoc(page);
  // The PDF is the editor's own layout (export-pdf.ts); its paper is the page's, or the one the caller names.
  const bytes =
    format === "docx"
      ? await exportDocx(docRenderPlan(doc, options), options)
      : await exportPdf(options.pageSize ? { ...doc, page: { ...doc.page, paper: options.pageSize } } : doc, options.title);
  return { bytes, mime: MIME[format] };
}
