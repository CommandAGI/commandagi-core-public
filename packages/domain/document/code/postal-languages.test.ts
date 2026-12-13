// LETTERS AND POSTCARDS IN PYTHON AND IN RUST, EDITED AS THE POSTAL PANE EDITS THEM — golden rewrites of the shipped
// twins (working/home+user-commandagi+examples/postal/code: `Welcome.letter.*`, `Greetings.postcard.*`) through the one write-back the TSX
// uses (`writeBackDocument`, the declared document carrying its language and its run's map). Each case runs the file
// as the sandbox does (Pyodide; the local host's Rust compile), edits the document, writes it back in the file's
// language, and checks the new text is the old one with the smallest change and that it runs to the edited document
// (the round trip). The refusal is the named case: a computed paragraph.
//
// Run:  cd packages/domain/document && node --import tsx --test code/postal-languages.test.ts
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
  { lang: "py" as const, skip: skipPython },
  { lang: "rs" as const, skip: skipRust },
];

for (const { lang, skip: noToolchain } of LANGUAGES) {
  const twin = (name: string) => {
    const path = repo(`working/home+user-commandagi+examples/postal/code/${name}.${lang}`);
    const skip = noToolchain || (!existsSync(path) && `${name}.${lang} is not written yet`);
    return { skip, text: skip ? "" : readFileSync(path, "utf8") };
  };
  const written = async (path: string, text: string, change: (d: Doc) => void): Promise<string> => {
    const opened = await runCodeDocument<Doc>(path, text, run);
    assert.equal(opened.language, lang);
    const doc = structuredClone(opened.doc) as Doc;
    change(doc);
    const r = writeBackDocument(opened.format, text, opened, doc, "Example");
    if (r.kind !== "ok") assert.fail(r.reason);
    const again = await runCodeDocument<Doc>(path, r.text, run);
    assert.ok(sameDocument(opened.format, again.doc, doc), `the rewritten ${path} declares the edited document:\n${r.text}`);
    return r.text;
  };
  const replaced = (text: string, from: string, to: string) => {
    assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
    return text.replace(from, to);
  };
  const lines = (text: string) => text.split("\n");
  const diff = (before: string, after: string) => ({
    added: lines(after).filter((l) => !lines(before).includes(l)),
    removed: lines(before).filter((l) => !lines(after).includes(l)),
  });
  const py = lang === "py";
  /** An attribute as the language writes it: Python `name=value`, Rust `.name(value)`. */
  const attr = (name: string, value: string) => (py ? `${name}=${value}` : `.${name}(${value})`);

  const letter = twin("Welcome.letter");
  const LETTER = `Welcome.letter.${lang}`;

  test(`${LETTER}: the mail class, an address's city and a paragraph are one literal each`, { skip: letter.skip }, async () => {
    const standard = await written(LETTER, letter.text, (l) => (l.mailClass = "standard"));
    assert.equal(standard, replaced(letter.text, attr("mail_class", '"first"'), attr("mail_class", '"standard"')));
    const moved = await written(LETTER, letter.text, (l) => (l.to.city = "Cambridge"));
    assert.equal(moved, replaced(letter.text, attr("city", '"London"'), attr("city", '"Cambridge"')));
    const reworded = await written(LETTER, letter.text, (l) => (l.paragraphs[1] = "Thank you. The kit ships on Tuesday."));
    assert.equal(
      reworded,
      replaced(letter.text, attr("text", '"Thank you for your order. The survey kit ships on Monday."'), attr("text", '"Thank you. The kit ships on Tuesday."')),
    );
  });

  test(`${LETTER}: a paragraph is one new element after the last; a removed one loses its line`, { skip: letter.skip }, async () => {
    const added = await written(LETTER, letter.text, (l) => l.paragraphs.push("P.S. The invoice is inside."));
    assert.deepEqual(diff(letter.text, added), {
      added: [py ? '    paragraph(text="P.S. The invoice is inside."),' : '        paragraph().text("P.S. The invoice is inside."),'],
      removed: [],
    });
    assert.ok(added.indexOf("P.S.") > added.indexOf("Yours,"), "after the last paragraph");
    const dropped = await written(LETTER, letter.text, (l) => l.paragraphs.splice(0, 1));
    assert.deepEqual(diff(letter.text, dropped), { added: [], removed: [lines(letter.text).find((l) => l.includes('"Dear Ada,"'))!] });
  });

  test(`${LETTER}: a computed paragraph is refused by name`, { skip: letter.skip }, async () => {
    const computed = replaced(letter.text, attr("text", '"Dear Ada,"'), attr("text", py ? '"Dear " + "Ada,"' : '&format!("Dear {},", "Ada")'));
    const opened = await runCodeDocument<Doc>(LETTER, computed, run);
    const doc = structuredClone(opened.doc) as Doc;
    doc.paragraphs[0] = "Dear Countess,";
    const r = writeBackDocument("letter", computed, opened, doc, "Welcome");
    assert.equal(r.kind, "refused");
    assert.match(r.kind === "refused" ? r.reason : "", /text is computed by `.+` in line \d+; change it in the code/);
  });

  const card = twin("Greetings.postcard");
  const CARD = `Greetings.postcard.${lang}`;

  test(`${CARD}: a front image is one new element, its name imported`, { skip: card.skip }, async () => {
    // Python imports the name it writes; Rust's `postal::*` has it.
    const fronted = await written(CARD, card.text, (c) => (c.front = "Austin.jpg"));
    assert.deepEqual(diff(card.text, fronted), {
      added: py
        ? ["from commandagi.design.postal import from_, front, paragraph, postcard, to", '    front(image="Austin.jpg"),']
        : ['        front().attr("image", "Austin.jpg"),'],
      removed: py ? ["from commandagi.design.postal import from_, paragraph, postcard, to"] : [],
    });
    const back = await written(CARD, fronted, (c) => delete c.front);
    assert.equal(back.replace("front, ", ""), card.text, "removing it gives back the file it was");
  });

  test(`${CARD}: the message's lines reorder as a move`, { skip: card.skip }, async () => {
    const moved = await written(CARD, card.text, (c) => c.paragraphs.reverse());
    assert.deepEqual(diff(card.text, moved), { added: [], removed: [] });
    assert.ok(moved.indexOf("Home on Friday") < moved.indexOf("Greetings from Austin"));
  });

  test(`${CARD}: a size is one attribute on the postcard itself, and removing it gives back the file`, { skip: card.skip }, async () => {
    const big = await written(CARD, card.text, (c) => (c.size = "6x9"));
    assert.match(big, py ? /size="6x9"/ : /\.attr\("size", "6x9"\)/, "the size is written where the postcard is made");
    const back = await written(CARD, big, (c) => delete c.size);
    assert.equal(back, card.text, "a card that names no size is the 4x6 it was");
  });
}
