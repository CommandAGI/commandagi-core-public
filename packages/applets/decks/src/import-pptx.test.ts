// A .PPTX READ INTO A DECK, on a real PowerPoint file: the shipped seed drive's book-club slides. The proof of the
// import is the round trip: the deck it makes is written as a `.deck.tsx` and run back by the sandbox, and what comes
// back is the same deck — everything the reader put in is something the editor owns and writes, not a shape only the
// reader knows. What a deck element has no place for is NAMED, never invented.
//
// Run:  cd packages/applets/decks && node --import tsx --test src/import-pptx.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { runCodeSource } from "@commandagi/document/code/runner";
import { deckFromCode, deckMeaning, emptyDeck, writeBackDeck } from "./code-source";
import { deckSize, resolveSlide, slideIds } from "./document";
import { pptxToDeck } from "./import-pptx";
import { plainText } from "./richtext";
import type { DeckGraph } from "./types";

const BOOK_CLUB = readFileSync(new URL("../../../../tests/workbench/fixtures/drives/user-mock-ada/Documents/Book club — August.pptx", import.meta.url));

/** The deck as a `.deck.tsx` run back: the deck the editor would own once the import is saved. */
function roundTrip(graph: DeckGraph): DeckGraph {
  const written = writeBackDeck("", emptyDeck("Book club"), graph, "Book club");
  if (written.kind !== "ok") assert.fail(written.reason);
  const out = runCodeSource({ path: "Book club.deck.tsx", source: written.text, inputs: {} });
  assert.ok(out.graph, "the written file runs");
  return deckFromCode(out.graph);
}

test("a PowerPoint file's slide size and its slides, in its order, become the deck's", () => {
  const { graph, losses } = pptxToDeck(BOOK_CLUB, "Book club — August");
  // 12192000 × 6858000 EMU is 16:9 at 96 px to the inch.
  assert.deepEqual(deckSize(graph), { width: 1280, height: 720 });
  assert.equal(slideIds(graph).length, 4);
  assert.deepEqual(losses, []);
  // Each slide is its title and its body, at the boxes PowerPoint gave them.
  const slide = resolveSlide(graph, slideIds(graph)[0]!);
  assert.deepEqual(slide.elements.map((e) => plainText((e.params as { text: never }).text)), ["Book club — August", "Ada · the back room, Thursday 19:00"]);
  assert.deepEqual(slide.elements.map((e) => e.box), [
    { x: 88, y: 115.49, w: 1104, h: 139.17 },
    { x: 88, y: 283.46, w: 1104, h: 139.17 },
  ]);
  // A run's size is PowerPoint's hundredths of a point, as slide units at 96 px to the inch.
  assert.equal((slide.elements[0]!.params as { fontSizePx?: number }).fontSizePx, 53);
});

test("the deck the import makes is code the editor owns: it writes a .deck.tsx that runs back to it", () => {
  const { graph } = pptxToDeck(BOOK_CLUB, "Book club — August");
  assert.equal(deckMeaning(roundTrip(graph)), deckMeaning(graph));
});

/** A slide with a bulleted paragraph and a bold run, written here as PowerPoint writes one. */
function writtenPptx(): Uint8Array {
  const ns = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
  const shape = `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Body"/></p:nvSpPr><p:spPr><a:xfrm><a:off x="952500" y="952500"/><a:ext cx="9525000" cy="1905000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="ctr"><a:buChar char="•"/></a:pPr><a:r><a:rPr lang="en-US" sz="2400" b="1"/><a:t>The bold point</a:t></a:r><a:r><a:rPr lang="en-US" sz="2400"/><a:t xml:space="preserve"> and the rest</a:t></a:r></a:p></p:txBody></p:sp>`;
  const parts: Record<string, Uint8Array> = {
    "ppt/presentation.xml": strToU8(`<p:presentation ${ns}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`),
    "ppt/_rels/presentation.xml.rels": strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>',
    ),
    "ppt/slides/slide1.xml": strToU8(`<p:sld ${ns}><p:cSld><p:spTree><p:grpSpPr/>${shape}<p:pic/>${shape.replace("<p:sp>", "<p:sp>")}</p:spTree></p:cSld></p:sld>`),
  };
  return zipSync(parts, { level: 0 });
}

test("a run's bold, its size, a paragraph's bullet and a box's alignment are the deck's own", () => {
  const { graph, losses } = pptxToDeck(writtenPptx(), "Marks");
  const slide = resolveSlide(graph, slideIds(graph)[0]!);
  const text = slide.elements[0]!.params as { text: { paragraphs: { runs: { text: string; bold?: boolean }[]; bullet?: string }[] }; align?: string; fontSizePx?: number };
  assert.equal(text.align, "center");
  assert.equal(text.fontSizePx, 32);
  assert.deepEqual(text.text.paragraphs[0]!.runs.map((r) => [r.text, !!r.bold]), [["The bold point", true], [" and the rest", false]]);
  assert.equal(text.text.paragraphs[0]!.bullet, "disc");
  // A picture is named as lost, never drawn as something it is not.
  assert.deepEqual(losses, [{ kind: "picture", count: 1 }]);
});

test("a file that is not a PowerPoint file is refused by name", () => {
  const bytes = zipSync({ "hello.txt": strToU8("not a pptx") }, { level: 0 });
  assert.throws(() => pptxToDeck(bytes, "Deck"), /holds no ppt\/presentation\.xml/);
});
