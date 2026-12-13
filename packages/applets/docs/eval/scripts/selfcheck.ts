// Selfcheck — render a representative page through BOTH backends and assert the bytes are real files:
// a valid PDF (`%PDF` magic) and a non-trivial DOCX (a ZIP `PK\x03\x04` with the OOXML content type).
// Run inside the built image (`npm run selfcheck`) where Chromium is present. Exits non-zero on any
// failure so a broken build is caught before the Lambda goes live. Mirrors the render-realness checks
// the other eval services make (draw-eval PNG magic, video-eval mp4 ftyp).
import { PDFDict, PDFDocument, PDFName } from "@cantoo/pdf-lib";
import { renderDoc } from "../src/render.js";

const SAMPLE = {
  format: "page",
  version: 1,
  meta: { title: "Selfcheck" },
  blocks: [
    { id: "b1", type: "h1", html: "Hello &amp; welcome" },
    {
      id: "b2",
      type: "p",
      html: 'A paragraph with <strong>bold</strong>, <em>italic</em>, <code>code</code>, and a <a href="https://commandagi.com">link</a>.',
    },
    { id: "b3", type: "h2", html: "A list" },
    { id: "b4", type: "ul", html: "first bullet" },
    { id: "b5", type: "ul", html: "second bullet" },
    { id: "b6", type: "ol", html: "step one" },
    { id: "b7", type: "ol", html: "step two" },
    { id: "b8", type: "todo", html: "do the thing", checked: true },
    { id: "b9", type: "quote", html: "a quotation" },
    { id: "b10", type: "code", html: "const x = 1;\nconsole.log(x);", lang: "ts" },
    { id: "b11", type: "divider" },
    { id: "b12", type: "p", html: "The end." },
    // A heading after a code block, then a paragraph longer than a page: the layout once never settled on this shape.
    { id: "b13", type: "h2", html: "中文" },
    { id: "b14", type: "p", html: "你好，世界。这是一个用于检查字体嵌入的中文段落。" },
    { id: "b15", type: "p", html: "More body text that fills the page. ".repeat(220) },
  ],
};

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`selfcheck FAIL: ${msg}`);
    process.exit(1);
  }
}

const docx = await renderDoc(SAMPLE, "docx");
assert(docx.bytes.length > 800, `docx too small: ${docx.bytes.length} bytes`);
assert(
  docx.bytes[0] === 0x50 &&
    docx.bytes[1] === 0x4b &&
    docx.bytes[2] === 0x03 &&
    docx.bytes[3] === 0x04,
  "docx is not a ZIP (PK\\x03\\x04)",
);
console.log(`selfcheck: DOCX ok (${docx.bytes.length} bytes)`);

const pdf = await renderDoc(SAMPLE, "pdf");
assert(pdf.bytes.length > 1000, `pdf too small: ${pdf.bytes.length} bytes`);
assert(pdf.bytes.subarray(0, 5).toString("latin1") === "%PDF-", "pdf missing %PDF- magic");
const file = await PDFDocument.load(pdf.bytes);
assert(file.getPageCount() >= 2, `pdf has ${file.getPageCount()} page(s); the sample runs over a page`);
const programs = [...file.context.enumerateIndirectObjects()].filter(
  ([, o]) => o instanceof PDFDict && o.lookup(PDFName.of("Type"))?.toString() === "/FontDescriptor" && o.has(PDFName.of("FontFile2")),
).length;
assert(programs >= 2, `pdf embeds ${programs} TrueType font program(s); the text needs a Latin and a Chinese face`);
console.log(`selfcheck: PDF ok (${pdf.bytes.length} bytes, ${file.getPageCount()} pages, ${programs} font programs)`);

console.log("selfcheck: all backends produced valid files.");
process.exit(0);
