// A PDF IN CODE IN TSX, PYTHON AND RUST, EDITED AS THE PDF APP EDITS IT — golden rewrites of the shipped twins
// (working/home+user-commandagi+examples/pdf: `Packet.pdf.*`) through the one write-back (`writeBackDocument`). The three languages declare the
// same document; each edit (a comment added, a note's text, a page moved, a bookmark removed) is the smallest change to
// the file, and the rewritten file runs to the edited document (the round trip). A computed text is refused by name.
//
// Run:  cd packages/domain/document && node --import tsx --test code/pdf-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "./languages.test-util.js";
import { runCodeDocument, sameDocument, writeBackDocument } from "./documents.js";
import type { CodeRunInput } from "./bounds.js";

after(closeLanguages);

type Doc = Record<string, any>;
const run = (input: CodeRunInput) => runCode(input.path, input.source, input.inputs);
const LANGUAGES = [
  { lang: "tsx" as const, skip: false as const },
  { lang: "py" as const, skip: skipPython },
  { lang: "rs" as const, skip: skipRust },
];

const twin = (lang: string) => {
  const p = repo(`working/home+user-commandagi+examples/pdf/Packet.pdf.${lang}`);
  return existsSync(p) ? readFileSync(p, "utf8") : "";
};

test("the three twins declare one PDF", { skip: skipPython || skipRust }, async () => {
  const docs = await Promise.all(LANGUAGES.map(async ({ lang }) => (await runCodeDocument<Doc>(`Packet.pdf.${lang}`, twin(lang), run)).doc));
  assert.equal(docs[0]!.pages.length, 3);
  assert.equal(docs[0]!.pages[0].marks[1].replies[0].author, "Grace Hopper");
  assert.ok(sameDocument("pdf", docs[0], docs[1]), "Python declares the TSX's PDF");
  assert.ok(sameDocument("pdf", docs[0], docs[2]), "Rust declares the TSX's PDF");
});

for (const { lang, skip } of LANGUAGES) {
  const text = twin(lang);
  const FILE = `Packet.pdf.${lang}`;
  const written = async (source: string, change: (d: Doc) => void): Promise<string> => {
    const opened = await runCodeDocument<Doc>(FILE, source, run);
    const doc = structuredClone(opened.doc) as Doc;
    change(doc);
    const r = writeBackDocument(opened.format, source, opened, doc, "Packet");
    if (r.kind !== "ok") assert.fail(r.reason);
    const again = await runCodeDocument<Doc>(FILE, r.text, run);
    assert.ok(sameDocument(opened.format, again.doc, doc), `the rewritten ${FILE} declares the edited PDF:\n${r.text}`);
    return r.text;
  };
  const lines = (t: string) => t.split("\n");
  const diff = (before: string, after: string) => ({ added: lines(after).filter((l) => !lines(before).includes(l)), removed: lines(before).filter((l) => !lines(after).includes(l)) });

  test(`${FILE}: a note's text is one literal`, { skip }, async () => {
    const out = await written(text, (d) => (d.pages[0].marks[1].text = "Is the band tight enough?"));
    assert.equal(out, text.replace("Is a 5 C band enough for stoneware?", "Is the band tight enough?"));
  });

  test(`${FILE}: a comment the app adds is one new element on its page`, { skip }, async () => {
    const out = await written(text, (d) => d.pages[1].marks = [{ type: "underline", rects: [[72, 600, 400, 612]], author: "Ada Lovelace" }]);
    const d = diff(text, out);
    // The import's line, and the page's: a page written on one line opens for its first comment (three lines for one).
    assert.equal(d.removed.length + d.added.length <= 5, true, JSON.stringify(d));
    assert.ok(d.added.some((l) => l.includes("underline")), JSON.stringify(d));
  });

  test(`${FILE}: pages moved by the app move their elements; a bookmark removed loses its line`, { skip }, async () => {
    const moved = await written(text, (d) => d.pages.reverse());
    assert.ok(moved.indexOf('"letter"') < moved.indexOf('"The goal"'), "the blank page is first now");
    const dropped = await written(text, (d) => d.bookmarks.splice(2, 1));
    assert.deepEqual(diff(text, dropped).added, []);
    assert.equal(diff(text, dropped).removed.length, 1);
  });

  test(`${FILE}: a footer and Bates numbers the app adds are one new element each; removing the footer takes its line`, { skip }, async () => {
    const out = await written(text, (d) => {
      d.footer = { center: "Page {page} of {pages}", pages: "2-" };
      d.bates = { prefix: "KILN-", digits: 4 };
    });
    // Python names each element it uses in its import line, so that line changes too.
    const imports = (l: string) => !/^(from|import|use) /.test(l);
    const d = { added: diff(text, out).added.filter(imports), removed: diff(text, out).removed.filter(imports) };
    assert.deepEqual(d.removed, [], JSON.stringify(d));
    assert.equal(d.added.length, 2, JSON.stringify(d));
    assert.ok(d.added.some((l) => l.includes("footer") && l.includes("Page {page} of {pages}")), JSON.stringify(d));
    assert.ok(d.added.some((l) => l.includes("bates") && l.includes("KILN-")), JSON.stringify(d));
    const back = await written(out, (doc) => delete doc.footer);
    assert.deepEqual(diff(out, back).added.filter(imports), []);
    assert.equal(diff(out, back).removed.filter(imports).length, 1);
  });

  test(`${FILE}: a computed text is refused by name`, { skip }, async () => {
    const computed = lang === "tsx" ? text.replace('text="The goal"', 'text={"The " + "goal"}') : lang === "py" ? text.replace('text="The goal"', 'text="The " + "goal"') : text.replace('.text("The goal")', '.text(&format!("The {}", "goal"))');
    assert.notEqual(computed, text);
    const opened = await runCodeDocument<Doc>(FILE, computed, run);
    const doc = structuredClone(opened.doc) as Doc;
    doc.pages[0].marks[0].text = "The aim";
    const r = writeBackDocument("pdf", computed, opened, doc, "Packet");
    assert.equal(r.kind, "refused");
    assert.match(r.kind === "refused" ? r.reason : "", /text is computed by `.+` in line \d+; change it in the code/);
  });
}
