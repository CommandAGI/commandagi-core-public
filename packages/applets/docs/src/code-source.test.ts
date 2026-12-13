// A PAGE IN CODE, EDITED AS THE DOCS EDITOR EDITS IT — golden rewrites of the shipped `Notes.page.tsx`
// (working/home+user-commandagi+examples/office/code). Each case runs the file through the sandbox's runner (the SDK reads its JSX), edits the
// page as the editor does (a block's HTML through `sanitizeInlineHtml`, a new block, a deleted one, a new type, a
// move), writes the edit back, and checks two things: the new text is exactly the old text with the smallest change,
// and the new text runs to the edited page (the round trip). The refusals are the named cases: text the code computes,
// a block made in a loop, an image held in the page.
//
// Run:  cd packages/applets/docs && node --import tsx --test src/code-source.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runCodeSource } from "@commandagi/document/code/runner";
import { adoptBlockIds, emptyPage, pageMeaning, writeBackPage, type DeclaredPage } from "./code-source";
import { makeBlock, sanitizeInlineHtml } from "./document";
import type { DocBlockType, DocDocument } from "./types";

const NOTES = readFileSync(new URL("../../../../working/home+user-commandagi+examples/office/code/Notes.page.tsx", import.meta.url), "utf8");
const PATH = "Notes.page.tsx";

function run(text: string): DeclaredPage {
  if (!text.trim()) return emptyPage("Notes");
  const out = runCodeSource({ path: PATH, source: text, inputs: {} });
  assert.ok(out.document, "the file declares a document");
  return { doc: out.document.document as unknown as DocDocument, sources: out.document.sources };
}
// The editor's edits, as it makes them.
const setHtml = (d: DocDocument, i: number, html: string): DocDocument => ({ ...d, blocks: d.blocks.map((b, k) => (k === i ? { ...b, html: sanitizeInlineHtml(html) } : b)) });
const setType = (d: DocDocument, i: number, type: DocBlockType): DocDocument => ({ ...d, blocks: d.blocks.map((b, k) => (k === i ? { ...b, type } : b)) });
const insert = (d: DocDocument, after: number, type: DocBlockType, html: string): DocDocument => {
  const blocks = [...d.blocks];
  blocks.splice(after + 1, 0, { ...makeBlock(type), html });
  return { ...d, blocks };
};
const remove = (d: DocDocument, i: number): DocDocument => ({ ...d, blocks: d.blocks.filter((_, k) => k !== i) });
const move = (d: DocDocument, i: number, to: number): DocDocument => {
  const blocks = [...d.blocks];
  const [b] = blocks.splice(i, 1);
  blocks.splice(to, 0, b!);
  return { ...d, blocks };
};

/** Write `edit` back into `text`; the result must run to the edited page. → the new text. */
function written(text: string, edit: (d: DocDocument) => DocDocument): string {
  const before = run(text);
  const after = edit(before.doc);
  const r = writeBackPage(text, before, after, "Notes");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(pageMeaning(adoptBlockIds(run(r.text), after).doc), pageMeaning(after), "the written file declares the edited page");
  return r.text;
}
function refused(text: string, edit: (d: DocDocument) => DocDocument): string {
  const before = run(text);
  const r = writeBackPage(text, before, edit(before.doc), "Notes");
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}

test("typing in a short block rewrites its text on its line", () => {
  assert.equal(written(NOTES, (d) => setHtml(d, 3, "Order three spare pumps.")), replaced(NOTES, "<bullet>Order two spare pumps.</bullet>", "<bullet>Order three spare pumps.</bullet>"));
  // Text that is HTML-escaped stays so; a brace is an entity.
  assert.equal(written(NOTES, (d) => setHtml(d, 2, "Next &amp; last {steps}")), replaced(NOTES, "<h2>Next steps</h2>", "<h2>Next &amp; last &#123;steps&#125;</h2>"));
});

test("an edit to one sentence of a long paragraph changes that one line", () => {
  const before = run(NOTES);
  const html = before.doc.blocks[1]!.html!.replace("second try", "third try");
  assert.equal(written(NOTES, (d) => setHtml(d, 1, html)), replaced(NOTES, "passed on the second try.", "passed on the third try."));
  // A mark the editor adds (contentEditable writes <strong>) is a <b> in the code.
  const bolded = before.doc.blocks[1]!.html!.replace("the record", "the <strong>record</strong>");
  assert.equal(written(NOTES, (d) => setHtml(d, 1, bolded)), replaced(NOTES, "We kept the record as it is.", "We kept the <b>record</b> as it is."));
  // A line breaks only where JSX reads a space: never between a sentence and a mark that starts the next one.
  const marked = before.doc.blocks[1]!.html!.replace("We kept", "<i>We</i> kept");
  assert.equal(written(NOTES, (d) => setHtml(d, 1, marked)), replaced(NOTES, "as unknown.\n      We kept", "as unknown. <i>We</i> kept"));
});

test("an image block names a picture beside the page by its relative path", () => {
  const add = (d: DocDocument): DocDocument => ({ ...d, blocks: [...d.blocks, { ...makeBlock("image"), src: "pictures/chart.png", alt: "Chart" }] });
  const text = written(NOTES, add);
  assert.match(text, /<image src="pictures\/chart\.png" alt="Chart" \/>/);
  // The edited page keeps the ref: the editor reads it beside the page and draws it (DocEditor's pictures).
  assert.equal(run(text).doc.blocks.at(-1)?.src, "pictures/chart.png");
});

test("a new block is a new element after the block before it; a deleted one loses its lines", () => {
  assert.equal(
    written(NOTES, (d) => insert(d, 3, "ul", "Check the pump's cable.")),
    replaced(NOTES, "    <bullet>Repeat the run", "    <bullet>Check the pump's cable.</bullet>\n    <bullet>Repeat the run"),
  );
  assert.equal(written(NOTES, (d) => remove(d, 5)), replaced(NOTES, "    <todo checked>Write the report.</todo>\n", ""));
  // An empty paragraph (Enter, before any text) is written once it holds text.
  assert.equal(written(NOTES, (d) => insert(d, 2, "p", "")), NOTES);
});

test("a heading made a paragraph changes its tag; a todo checked off loses its attribute; a moved block moves", () => {
  assert.equal(written(NOTES, (d) => setType(d, 2, "p")), replaced(NOTES, "<h2>Next steps</h2>", "<p>Next steps</p>"));
  assert.equal(written(NOTES, (d) => ({ ...d, blocks: d.blocks.map((b, k) => (k === 5 ? { ...b, checked: false } : b)) })), replaced(NOTES, "<todo checked>", "<todo>"));
  assert.equal(
    written(NOTES, (d) => move(d, 4, 3)),
    replaced(NOTES, "    <bullet>Order two spare pumps.</bullet>\n    <bullet>Repeat the run with the new firmware.</bullet>\n", "    <bullet>Repeat the run with the new firmware.</bullet>\n    <bullet>Order two spare pumps.</bullet>\n"),
  );
});

test("a block that only moved keeps what the file says inside it: a comment travels with it", () => {
  const noted = NOTES.replace("<bullet>Repeat the run with the new firmware.</bullet>", "<bullet>{/* run after the audit */}Repeat the run with the new firmware.</bullet>");
  assert.notEqual(noted, NOTES, "the comment is in the file");
  const text = written(noted, (d) => move(d, 4, 0));
  assert.ok(text.includes("{/* run after the audit */}"), "the comment travels with the block");
  assert.ok(text.indexOf("Repeat the run with the new firmware") < text.indexOf("Order two spare pumps"), "the block moved");
  // A block that moved *and* changed keeps its comment too: its edits are written where it was, and its element is cut
  // with them and written at its new place.
  const heading = NOTES.replace("<h2>Next steps</h2>", "<h2>{/* before the list */}Next steps</h2>");
  const centered = (d: DocDocument): DocDocument => {
    const movedDoc = move(d, 2, 4);
    return { ...movedDoc, blocks: movedDoc.blocks.map((b) => (b.html === "Next steps" ? { ...b, align: "center" as const } : b)) };
  };
  const changed = written(heading, centered);
  assert.ok(changed.includes("{/* before the list */}"), "the comment travels with a block that moved and changed");
  assert.ok(changed.includes('align="center"'), "the change is written into its element");
  assert.ok(changed.indexOf("{/* before the list */}") > changed.indexOf("Repeat the run"), "its element is at the block's new place");
});

test("an empty file is written whole by its first edit, a long paragraph a sentence per line", () => {
  const long = "A first sentence that is long enough to make the paragraph wrap past the width. And a second one, with <b>a mark</b>.";
  const text = written("", (d) => insert(setHtml(setType(d, 0, "h1"), 0, "Notes"), 0, "p", long));
  assert.equal(
    text,
    [
      "// Notes: a page in code. The docs editor writes each edit to this file; edit it here as well.",
      "export default () => (",
      // A page has no title until its code gives it one (as an imported page may have none).
      '  <page>',
      "    <h1>Notes</h1>",
      "    <p>",
      "      A first sentence that is long enough to make the paragraph wrap past the width.",
      "      And a second one, with <b>a mark</b>.",
      "    </p>",
      "  </page>",
      ");",
      "",
    ].join("\n"),
  );
});

test("refused, by name: text the code computes, a block made in a loop, an image held in the page, code of several lines written as a string", () => {
  const computed = replaced(NOTES, "<h2>Next steps</h2>", "<h2>{heading}</h2>").replace("export default", 'const heading = "Next steps";\nexport default');
  assert.equal(refused(computed, (d) => setHtml(d, 2, "Later")), 'the h2 "Next steps" is computed by `heading` in line 15; change it in the code');
  const loop = replaced(NOTES, "    <bullet>Order two spare pumps.</bullet>\n", '    {["Order two spare pumps."].map((t) => <bullet>{t}</bullet>)}\n');
  assert.match(refused(loop, (d) => setHtml(d, 3, "Order one.")), /^the bullet "Order two spare pumps\." is computed by `t` in line 15/);
  const pasted = (d: DocDocument): DocDocument => {
    const blocks = [...d.blocks];
    blocks.splice(7, 0, { ...makeBlock("image"), src: "data:image/png;base64,AAAA" });
    return { ...d, blocks };
  };
  assert.match(refused(NOTES, pasted), /^an image held in the page \(pasted or dropped\) is not written into code/);
  // JSX text joins its lines: a code block of several lines is a string literal.
  assert.equal(written(NOTES, (d) => setHtml(d, 7, "pnpm install\npnpm test")), replaced(NOTES, `{"pnpm workbench:commission --world bench"}`, `{"pnpm install\\npnpm test"}`));
  // One line is its text.
  assert.equal(written(NOTES, (d) => setHtml(d, 7, "pnpm test")), replaced(NOTES, `{"pnpm workbench:commission --world bench"}`, "pnpm test"));
});

test("an alignment and the page's paper and typeface are attributes; a list item drops its alignment", () => {
  const centered = written(NOTES, (d) => ({ ...d, blocks: d.blocks.map((b, k) => (k === 2 ? { ...b, align: "center" as const } : b)) }));
  assert.equal(centered, replaced(NOTES, "<h2>Next steps</h2>", '<h2 align="center">Next steps</h2>'));
  // Back to left (the default) removes the attribute; a heading made a list item cannot keep it.
  assert.equal(written(centered, (d) => ({ ...d, blocks: d.blocks.map((b, k) => (k === 2 ? { ...b, align: "left" as const } : b)) })), NOTES);
  assert.equal(written(centered, (d) => setType(d, 2, "ul")), replaced(NOTES, "<h2>Next steps</h2>", "<bullet>Next steps</bullet>"));
  const setup = written(NOTES, (d) => ({ ...d, page: { paper: "a4", font: "serif" } }));
  assert.match(setup, /<page title="[^"]*" paper="a4" font="serif">/);
  assert.equal(written(setup, (d) => ({ ...d, page: {} })), NOTES);
});

test("saving a new page without an edit writes the empty page's code, which opens again as the same page", () => {
  const before = run("");
  const r = writeBackPage("", before, before.doc, "Notes");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.ok(r.text.trim().length > 0, "the file is not empty");
  assert.equal(pageMeaning(adoptBlockIds(run(r.text), before.doc).doc), pageMeaning(before.doc));
});
