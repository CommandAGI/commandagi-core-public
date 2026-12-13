// THE DOCS PDF, BY EACH PATH: the editor's export and the agents' export (`doc_export`) write one file from one layout.
// The editor writes the pages it measured with `pdfOfLayout`; the agent's headless browser measures them with the same
// PrintSheets (layoutDocument.tsx), sends them as JSON, and Node writes them with the same `pdfOfLayout`
// (docs/eval/src/export-pdf.ts). Here the pages are a fixture; the test reads both files back: the same page count, the
// same text at the same places, and a font program in every font dictionary.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PDFDict, PDFDocument, PDFName } from "@cantoo/pdf-lib";
import { pagesFromJson, pagesToJson, type ComposePage } from "./compose.ts";
import { openPdf } from "./document.ts";
import { pdfOfLayout } from "../../docs/src/ui/exportPdf.ts";

const PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const fixture: ComposePage[] = [0, 1, 2].map((n) => ({
  width: 612,
  height: 792,
  items: [
    { kind: "text", x: 72, y: 100 + n, size: 24, face: "sans", bold: true, text: `Sheet${n + 1}` },
    { kind: "text", x: 72, y: 140, size: 12, face: "serif", text: "Alignment" },
    { kind: "text", x: 150, y: 140, size: 12, face: "serif", italic: true, text: "你好世界" },
    { kind: "text", x: 72, y: 170, size: 11, face: "mono", text: "const x = 1;" },
    { kind: "link", x: 72, y: 128, w: 60, h: 16, url: "https://commandagi.example/read" },
    { kind: "line", x1: 72, y1: 200, x2: 540, y2: 200, color: [0, 0, 0], width: 0.75 },
    { kind: "image", x: 72, y: 220, w: 40, h: 40, bytes: PNG },
  ],
}));

/** What a reader sees of each page: its text items with their places. */
async function pagesOf(bytes: Uint8Array) {
  const pdf = await openPdf(bytes);
  try {
    const out = [];
    for (let i = 0; i < pdf.pageCount; i++) out.push((await pdf.text(i)).map((t) => ({ str: t.str, x: Math.round(t.x * 100) / 100, y: Math.round(t.y * 100) / 100 })));
    return out;
  } finally {
    pdf.close();
  }
}

/** The font program key of each font descriptor in the file (the PDF's own dictionaries). */
function fontPrograms(doc: PDFDocument): string[] {
  const out: string[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects())
    if (obj instanceof PDFDict && obj.lookup(PDFName.of("Type"))?.toString() === "/FontDescriptor")
      out.push((["FontFile2", "FontFile3"] as const).find((k) => obj.has(PDFName.of(k))) ?? "none");
  return out;
}

test("the agents' export of a layout equals the editor's, page by page, and both embed their fonts", async () => {
  const editor = await pdfOfLayout(fixture, "Fixture");
  const agent = await pdfOfLayout(pagesFromJson(pagesToJson(fixture)), "Fixture");
  const [a, b] = [await pagesOf(editor), await pagesOf(agent)];
  assert.equal(a.length, 3, "the editor's page count");
  assert.equal(b.length, a.length, "the agent's page count");
  assert.deepEqual(b, a, "the same text at the same places on every page");
  assert.ok(a[0]!.some((t) => t.str.includes("你好世界")), "Chinese reads back from the file");
  for (const bytes of [editor, agent]) {
    const programs = fontPrograms(await PDFDocument.load(bytes));
    assert.ok(programs.length >= 4, "a font for each face drawn (sans bold, serif, serif italic for Chinese, mono)");
    assert.ok(programs.every((p) => p === "FontFile2" || p === "FontFile3"), "each font carries its program");
  }
});

test("the agents' export has no layout of its own: it asks the editor's and writes with the editor's composer", () => {
  const source = readFileSync(new URL("../../docs/eval/src/export-pdf.ts", import.meta.url), "utf8");
  assert.ok(source.includes("pdfOfLayout") && source.includes("layoutDocument"), "it lays out with layoutDocument and writes with pdfOfLayout");
  assert.ok(!/\.pdf\(|renderPlanToHtml/.test(source), "Chromium's print pipeline and the print HTML are not used");
});
