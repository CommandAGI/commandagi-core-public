// A .DOCX READ INTO A PAGE, on real Word files: the shipped seed drive's minutes and recipes, and one document written
// here with the marks, a list and a link a real Word file carries. The proof of the import is the round trip: the page
// it makes is written as a `.page.tsx` and run back by the sandbox, and what comes back is the same document — so
// everything the reader put in the page is something the editor can own and write, not a shape only the reader knows.
//
// Run:  cd packages/applets/docs && node --import tsx --test src/import-docx.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { runCodeSource } from "@commandagi/document/code/runner";
import { pageFile } from "./code-source";
import { docxToPage } from "./import-docx";
import type { DocDocument } from "./types";

const seed = (path: string) => readFileSync(new URL(`../../../../tests/workbench/fixtures/drives/${path}`, import.meta.url));
const MINUTES = seed("user-mock-grace/Board/Minutes — August.docx");
const RECIPES = seed("user-mock-ada/Documents/Recipe collection.docx");

/** The page as a `.page.tsx` run back: the document the editor would own once the import is saved. */
function roundTrip(doc: DocDocument): DocDocument {
  const out = runCodeSource({ path: "Imported.page.tsx", source: pageFile(doc, "Imported"), inputs: {} });
  assert.ok(out.document, "the written file declares a page");
  return out.document.document as unknown as DocDocument;
}

const blocksOf = (doc: DocDocument) => doc.blocks.map((b) => [b.type, b.html ?? ""] as const);

test("a Word document's headings and paragraphs are the page's blocks, in its order", () => {
  const { doc, losses } = docxToPage(MINUTES, "Minutes — August");
  assert.deepEqual(blocksOf(doc), [
    ["h1", "Board minutes — 26 August 2026"],
    ["p", "Present: Grace (chair), Omar, two outside directors. Linus joined for item 2."],
    ["h2", "1. Fleet expansion"],
    ["p", "Approved: six more units for Yard B, ordered once the charger fault on unit 03 has a root cause."],
    ["h2", "2. Charger fault"],
    ["p", "Linus reported two charge faults in a week, both at bay 4. The bay stays locked out until the supplier's engineer signs it off."],
    ["h2", "3. Next meeting"],
    ["p", "23 September, Yard A site office."],
  ]);
  assert.deepEqual(losses, []);
  assert.equal(doc.meta?.title, "Minutes — August");
});

test("the page the import makes is code the editor owns: it writes a .page.tsx that runs back to it", () => {
  for (const [bytes, name] of [
    [MINUTES, "Minutes — August"],
    [RECIPES, "Recipe collection"],
  ] as const) {
    const { doc } = docxToPage(bytes, name);
    assert.deepEqual(roundTrip(doc), doc);
    // The name is the page's title in code: `<page title="Minutes — August">` and its first heading is text.
    assert.match(pageFile(doc, name), new RegExp(`<page title="${name}"`));
  }
});

/** A Word file with the inline marks, a bulleted and a numbered list, and a link — written here as Word writes one. */
function writtenDocx(): Uint8Array {
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const body = [
    '<w:p><w:r><w:t>Plain, </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve"> and italic</w:t></w:r><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve"> and underlined</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr><w:r><w:t>A quoted line.</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>First bullet</w:t></w:r></w:p>',
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>First number</w:t></w:r></w:p>',
    '<w:p><w:hyperlink r:id="rId9"><w:r><w:t>the minutes</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> are linked</w:t></w:r></w:p>',
  ].join("");
  const parts: Record<string, Uint8Array> = {
    "word/document.xml": strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${w}><w:body>${body}</w:body></w:document>`),
    "word/_rels/document.xml.rels": strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/minutes" TargetMode="External"/></Relationships>',
    ),
    "word/numbering.xml": strToU8(
      `<w:numbering ${w}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
    ),
  };
  return zipSync(parts, { level: 0 });
}

test("marks, a quote, lists (bulleted and numbered) and a link are the page's own blocks and marks", () => {
  const { doc, losses } = docxToPage(writtenDocx(), "Marks");
  assert.deepEqual(blocksOf(doc), [
    ["p", "Plain, <b>bold</b><i> and italic</i><u> and underlined</u>"],
    ["quote", "A quoted line."],
    ["ul", "First bullet"],
    ["ol", "First number"],
    ["p", '<a href="https://example.org/minutes">the minutes</a> are linked'],
  ]);
  assert.deepEqual(losses, []);
  // And it is a page the editor owns: the marks and the link are written into code and read back the same.
  assert.deepEqual(roundTrip(doc), doc);
});

test("what a page has no block for is NAMED, never invented: a picture and a table's grid", () => {
  const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const body =
    '<w:p><w:r><w:drawing/></w:r></w:p>' +
    '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell one</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>cell two</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const bytes = zipSync({ "word/document.xml": strToU8(`<w:document ${w}><w:body>${body}</w:body></w:document>`) }, { level: 0 });
  const { doc, losses } = docxToPage(bytes, "Mixed");
  assert.deepEqual(blocksOf(doc), [
    ["p", "cell one"],
    ["p", "cell two"],
  ]);
  assert.deepEqual(losses, [
    { kind: "picture", count: 1 },
    { kind: "table", count: 1 },
  ]);
});

test("a file that is not a Word document is refused by name", () => {
  const bytes = zipSync({ "hello.txt": strToU8("not a docx") }, { level: 0 });
  assert.throws(() => docxToPage(bytes, "Notes"), /holds no word\/document\.xml/);
});
