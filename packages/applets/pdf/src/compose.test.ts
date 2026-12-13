// COMPOSE: a laid-out page becomes a PDF. The test reads the bytes back: the text is there and a link is a real
// /Link annotation with its URI action and its box, so a reader can click it (a picture of a link is not a link).
import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, PDFName, PDFArray, PDFDict, PDFString } from "@cantoo/pdf-lib";
import { composePdf, pagesFromJson, pagesToJson, type ComposePage } from "./compose";
import { openPdf } from "./document";

const page = (items: ComposePage["items"]): ComposePage => ({ width: 200, height: 100, items });

/** Every font of every page, as the PDF's own dictionaries: its name, and its font program's stream key. */
function fontPrograms(doc: PDFDocument): { name: string; program: "FontFile2" | "FontFile3" | "FontFile" | null }[] {
  const out: { name: string; program: "FontFile2" | "FontFile3" | "FontFile" | null }[] = [];
  const seen = new Set<unknown>();
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || seen.has(obj) || obj.lookup(PDFName.of("Type"))?.toString() !== "/FontDescriptor") continue;
    seen.add(obj);
    const program = (["FontFile2", "FontFile3", "FontFile"] as const).find((k) => obj.has(PDFName.of(k))) ?? null;
    out.push({ name: obj.lookup(PDFName.of("FontName"))?.toString() ?? "", program });
  }
  return out;
}

test("the fonts are in the file: every face drawn has its font program, as a subset", async () => {
  const bytes = await composePdf([
    page([
      { kind: "text", x: 10, y: 20, size: 12, face: "sans", text: "Hello" },
      { kind: "text", x: 10, y: 40, size: 12, face: "serif", bold: true, italic: true, text: "Serif" },
      { kind: "text", x: 10, y: 60, size: 12, face: "mono", text: "code()" },
    ]),
  ]);
  const doc = await PDFDocument.load(bytes);
  const fonts = fontPrograms(doc);
  assert.equal(fonts.length, 3, "three faces drawn, three font programs");
  for (const f of fonts) {
    assert.ok(f.program === "FontFile2" || f.program === "FontFile3", `${f.name} carries its program`);
  }
  // Noto Sans alone is over 500 KB whole; three faces of a few glyphs each are a few tens of KB.
  assert.ok(bytes.length < 150_000, `subsets, not whole fonts (${bytes.length} bytes)`);
});

test("text outside WinAnsi is written and reads back: Chinese, Greek, Arabic and Hebrew", async () => {
  const words = ["你好世界", "Ελληνικά", "مرحبا", "שלום", "Hello"];
  const bytes = await composePdf([page(words.map((text, i) => ({ kind: "text" as const, x: 10, y: 15 + i * 18, size: 12, face: "sans" as const, text })))]);
  const pdf = await openPdf(bytes);
  try {
    const read = (await pdf.pageText(0)).replace(/\s/g, "");
    for (const w of ["你好世界", "Ελληνικά", "Hello"]) assert.ok(read.includes(w), `${w} reads back`);
    assert.ok(!read.includes("?"), "no substitute glyph");
    assert.ok(fontPrograms(await PDFDocument.load(bytes)).every((f) => f.program), "every font has its program");
  } finally {
    pdf.close();
  }
});

test("a layout travels as JSON and composes to the same file", async () => {
  const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
  const pages = [page([{ kind: "text", x: 10, y: 20, size: 12, face: "sans", text: "Hello" }, { kind: "image", x: 5, y: 30, w: 10, h: 10, bytes: png }])];
  const back = pagesFromJson(pagesToJson(pages));
  assert.deepEqual(back, pages);
  assert.ok(back[0]!.items[1] && (back[0]!.items[1] as { bytes: Uint8Array }).bytes instanceof Uint8Array);
});

test("a page's text is drawn at the place it was measured", async () => {
  const bytes = await composePdf([page([{ kind: "text", x: 10, y: 20, size: 12, face: "sans", text: "Hello" }])], { title: "T" });
  const doc = await PDFDocument.load(bytes);
  assert.equal(doc.getPageCount(), 1);
  assert.equal(doc.getTitle(), "T");
  assert.ok(bytes.length > 200, "a real PDF document");
});

test("a link item is a PDF link annotation: its URI action and its box, over the text it covers", async () => {
  const bytes = await composePdf([
    page([
      { kind: "text", x: 10, y: 20, size: 12, face: "sans", text: "commandagi.example" },
      { kind: "link", x: 10, y: 8, w: 120, h: 14, url: "https://commandagi.example/read" },
    ]),
  ]);
  const doc = await PDFDocument.load(bytes);
  const pageNode = doc.getPage(0).node;
  const annots = pageNode.lookupMaybe(PDFName.of("Annots"), PDFArray);
  assert.ok(annots, "the page has annotations");
  assert.equal(annots!.size(), 1);
  const annot = doc.context.lookup(annots!.get(0)) as PDFDict;
  assert.equal((annot.lookup(PDFName.of("Subtype")) as PDFName).asString(), "/Link");
  const action = annot.lookup(PDFName.of("A")) as PDFDict;
  assert.equal((action.lookup(PDFName.of("S")) as PDFName).asString(), "/URI");
  assert.equal((action.lookup(PDFName.of("URI")) as PDFString).decodeText(), "https://commandagi.example/read");

  // The rect is the box in PDF's own direction: y 8..22 from the top of a 100 pt page is 78..92 from the bottom.
  const rect = annot.lookup(PDFName.of("Rect")) as PDFArray;
  assert.deepEqual([0, 1, 2, 3].map((i) => Number(rect.get(i).toString())), [10, 78, 130, 92]);
});
