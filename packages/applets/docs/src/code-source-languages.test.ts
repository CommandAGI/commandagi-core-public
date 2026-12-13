// A PAGE IN PYTHON AND IN RUST, EDITED AS THE DOCS EDITOR EDITS IT — golden rewrites of the shipped `Notes.page.py` and
// `Notes.page.rs` (working/home+user-commandagi+examples/office/code) through the one write-back the TSX uses. Each case runs the file as the
// sandbox does (Pyodide; the local host's Rust compile), edits the page as the editor does (a block's HTML through
// `sanitizeInlineHtml`, a new block, a deleted one, a new type, a move), writes the edit back in the file's language,
// and checks that the new text is the old one with the smallest change and that it runs to the edited page (the round
// trip). The refusal is the named case: text the code computes.
//
// Run:  cd packages/applets/docs && node --import tsx --test src/code-source-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { adoptBlockIds, pageCode, pageMeaning, type DeclaredPage } from "./code-source";
import { makeBlock, sanitizeInlineHtml } from "./document";
import type { DocBlockType, DocDocument } from "./types";

after(closeLanguages);

const LANGUAGES = [
  { lang: "py" as const, file: "Notes.page.py", skip: skipPython },
  { lang: "rs" as const, file: "Notes.page.rs", skip: skipRust },
];

// The editor's edits, as it makes them.
const setHtml = (d: DocDocument, i: number, html: string): DocDocument => ({ ...d, blocks: d.blocks.map((b, k) => (k === i ? { ...b, html: sanitizeInlineHtml(html) } : b)) });
const setType = (d: DocDocument, i: number, type: DocBlockType): DocDocument => ({ ...d, blocks: d.blocks.map((b, k) => (k === i ? { ...b, type } : b)) });
const insert = (d: DocDocument, at: number, type: DocBlockType, html: string): DocDocument => {
  const blocks = [...d.blocks];
  blocks.splice(at + 1, 0, { ...makeBlock(type), html });
  return { ...d, blocks };
};
const remove = (d: DocDocument, i: number): DocDocument => ({ ...d, blocks: d.blocks.filter((_, k) => k !== i) });
const move = (d: DocDocument, i: number, to: number): DocDocument => {
  const blocks = [...d.blocks];
  const [b] = blocks.splice(i, 1);
  blocks.splice(to, 0, b!);
  return { ...d, blocks };
};
const replaced = (text: string, from: string, to: string) => {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
};

for (const { lang, file, skip: noToolchain } of LANGUAGES) {
  const path = repo(`working/home+user-commandagi+examples/office/code/${file}`);
  const skip = noToolchain || (!existsSync(path) && `${file} is not written yet`);
  const NOTES = skip ? "" : readFileSync(path, "utf8");
  const code = pageCode("Notes", file);
  const run = async (text: string): Promise<DeclaredPage> => code.declared(text.trim() ? await runCode(file, text) : null);
  const written = async (text: string, edit: (d: DocDocument) => DocDocument): Promise<string> => {
    const before = await run(text);
    const next = edit(before.doc);
    const r = code.writeBack(text, before, next);
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(pageMeaning(adoptBlockIds(await run(r.text), next).doc), pageMeaning(next), "the written file declares the edited page");
    return r.text;
  };
  const py = lang === "py";
  const ind = py ? "    " : "        ";

  test(`${file}: typing in a block rewrites its text; a code block's text is its string`, { skip }, async () => {
    assert.equal(await written(NOTES, (d) => setHtml(d, 3, "Order three spare pumps.")), replaced(NOTES, `bullet("Order two spare pumps.")`, `bullet("Order three spare pumps.")`));
    assert.equal(await written(NOTES, (d) => setHtml(d, 2, "Next &amp; last {steps}")), replaced(NOTES, `h2("Next steps")`, `h2("Next & last {steps}")`));
    // A code block of several lines is one string with its line breaks.
    assert.equal(
      await written(NOTES, (d) => setHtml(d, 7, "pnpm install\npnpm workbench:commission")),
      replaced(NOTES, `pre("pnpm workbench:commission --world bench"`, `pre("pnpm install\\npnpm workbench:commission"`),
    );
  });

  const marked = async () => {
    const before = await run(NOTES);
    const html = before.doc.blocks[1]!.html!.replace("second try", "third try").replace("the record", "the <strong>record</strong>");
    return written(NOTES, (d) => setHtml(d, 1, html));
  };

  test(`${file}: a paragraph's text with its marks is the block's content; only its call changes`, { skip }, async () => {
    const text = await marked();
    const start = NOTES.indexOf(py ? "    p(\n" : "        p((\n");
    const end = NOTES.indexOf(`${ind}h2("Next steps")`);
    assert.equal(text.slice(0, start), NOTES.slice(0, start));
    assert.equal(text.slice(text.indexOf(`${ind}h2("Next steps")`)), NOTES.slice(end));
    assert.match(text, py ? /\n {8}b\("record"\),\n {8}" as it is\.",\n/ : /\n {12}b\("record"\),\n {12}" as it is\.",\n/);
  });

  test(`${file}: a paragraph written one part per line keeps one sentence per string (Python: adjacent literals; Rust: tuple entries)`, { skip }, async () => {
    assert.match(await marked(), /"The bench run passed on the third try\. ",?\n\s+"The first one stopped when the ",\n/);
  });

  test(`${file}: a new block is a new element after the block before it, its name imported; a deleted one loses its line; a moved one moves`, { skip }, async () => {
    assert.equal(
      await written(NOTES, (d) => insert(d, 3, "ul", "Check the pump's cable.")),
      replaced(NOTES, `${ind}bullet("Repeat the run`, `${ind}bullet("Check the pump's cable."),\n${ind}bullet("Repeat the run`),
    );
    let quoted = replaced(NOTES, `${ind}h2("Next steps"),\n`, `${ind}h2("Next steps"),\n${ind}quote("Measure twice."),\n`);
    if (py) quoted = replaced(quoted, "import b, bullet, divider, h1, h2, p, page, pre, todo", "import b, bullet, divider, h1, h2, p, page, pre, quote, todo");
    assert.equal(await written(NOTES, (d) => insert(d, 2, "quote", "Measure twice.")), quoted);
    assert.equal(await written(NOTES, (d) => remove(d, 5)), replaced(NOTES, py ? `${ind}todo("Write the report.", checked=True),\n` : `${ind}todo("Write the report.").checked(true),\n`, ""));
    assert.equal(
      await written(NOTES, (d) => move(d, 4, 3)),
      replaced(NOTES, `${ind}bullet("Order two spare pumps."),\n${ind}bullet("Repeat the run with the new firmware."),\n`, `${ind}bullet("Repeat the run with the new firmware."),\n${ind}bullet("Order two spare pumps."),\n`),
    );
  });

  test(`${file}: a heading made a paragraph changes its call; a todo checked off loses its attribute`, { skip }, async () => {
    assert.equal(await written(NOTES, (d) => setType(d, 2, "p")), replaced(NOTES, `h2("Next steps")`, `p("Next steps")`));
    assert.equal(
      await written(NOTES, (d) => ({ ...d, blocks: d.blocks.map((b, k) => (k === 5 ? { ...b, checked: false } : b)) })),
      replaced(NOTES, py ? `todo("Write the report.", checked=True)` : `todo("Write the report.").checked(true)`, `todo("Write the report.")`),
    );
  });

  test(`${file}: a heading made one the file does not import yet imports its name`, { skip }, async () => {
    const h3 = await written(NOTES, (d) => setType(d, 2, "h3"));
    assert.match(h3, /h3\("Next steps"\)/);
  });

  test(`${file}: an empty file is written whole by its first edit, and runs to it`, { skip }, async () => {
    const long = "A first sentence that is long enough to make the paragraph wrap past the width. And a second one, with <b>a mark</b>.";
    const text = await written("", (d) => insert(setHtml(setType(d, 0, "h1"), 0, "Notes"), 0, "p", long));
    assert.match(text, py ? /^# Notes: a page in code\./ : /^\/\/ Notes: a page in code\./);
  });

  test(`${file}: an alignment and the page's paper and typeface are attributes, and run to the edited page`, { skip }, async () => {
    const centered = await written(NOTES, (d) => ({ ...d, blocks: d.blocks.map((b, k) => (k === 2 ? { ...b, align: "center" as const } : b)) }));
    assert.match(centered, py ? /h2\("Next steps", align="center"\)/ : /h2\("Next steps"\)\.attr\("align", "center"\)/);
    assert.equal(await written(centered, (d) => ({ ...d, blocks: d.blocks.map((b, k) => (k === 2 ? { ...b, align: undefined } : b)) })), NOTES);
    assert.match(await written(NOTES, (d) => ({ ...d, page: { paper: "a4", font: "serif" } })), py ? /paper="a4",?\s+font="serif"/ : /\.attr\("paper", "a4"\)\s*\.attr\("font", "serif"\)/);
  });

  test(`${file}: text the code computes is refused by name`, { skip }, async () => {
    const computed = py
      ? replaced(replaced(NOTES, `h2("Next steps")`, `h2(heading)`), "\nresult = ", `\nheading = "Next steps"\n\nresult = `)
      : replaced(replaced(NOTES, `h2("Next steps")`, `h2(heading)`), "fn document() -> El {\n", `fn document() -> El {\n    let heading = "Next steps";\n`);
    const before = await run(computed);
    const r = code.writeBack(computed, before, setHtml(before.doc, 2, "Later"));
    assert.equal(r.kind === "refused" && r.reason, `the h2 "Next steps" is computed by \`heading\` in line ${py ? 17 : 19}; change it in the code`);
  });
}
