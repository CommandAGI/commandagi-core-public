// A DECK IN PYTHON AND IN RUST, EDITED WITH THE DECK'S OWN MUTATORS — golden rewrites of the shipped `Pitch.deck.py`
// and `Pitch.deck.rs` (working/home+user-commandagi+examples/office/code) through the one write-back the TSX uses. Each case runs the file as
// the sandbox does (Pyodide; the local host's Rust compile), edits the deck with the pure mutators the editor calls,
// writes the edit back in the file's language, and checks that the new text is the old one with the smallest change
// and that it runs to the edited deck (the round trip). The refusal is the named case: a computed position.
//
// Run:  cd packages/applets/decks && node --import tsx --test src/code-source-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { adoptDeckIds, deckCode, deckMeaning } from "./code-source";
import { addElement, addSlide, elementIds, makeElement, moveSlide, removeElement, removeSlide, setElementBox, setElementParams, setMasterTextStyle, setPlaceholder, slideIds } from "./document";
import { groupElements, groupsOf, ungroupElements } from "./groups";
import { parseInlineHtml } from "./richtext";
import { DECK_NODE, type DeckGraph, type DeckTextParams } from "./types";

after(closeLanguages);

const LANGUAGES = [
  { lang: "py" as const, file: "Pitch.deck.py", skip: skipPython },
  { lang: "rs" as const, file: "Pitch.deck.rs", skip: skipRust },
];

const slide = (g: DeckGraph, i: number) => slideIds(g)[i]!;
const element = (g: DeckGraph, i: number, k: number) => elementIds(g, slide(g, i))[k]!;
const replaced = (text: string, from: string, to: string) => {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
};

for (const { lang, file, skip: noToolchain } of LANGUAGES) {
  const path = repo(`working/home+user-commandagi+examples/office/code/${file}`);
  const skip = noToolchain || (!existsSync(path) && `${file} is not written yet`);
  const PITCH = skip ? "" : readFileSync(path, "utf8");
  const code = deckCode("Pitch", file);
  const run = async (text: string): Promise<DeckGraph> => code.declared(text.trim() ? await runCode(file, text) : null);
  const written = async (text: string, edit: (g: DeckGraph) => DeckGraph): Promise<string> => {
    const before = await run(text);
    const next = edit(before);
    const r = code.writeBack(text, before, next);
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(deckMeaning(adoptDeckIds(await run(r.text), next)), deckMeaning(next), "the written file declares the edited deck");
    return r.text;
  };
  const py = lang === "py";
  const attrs = (...kv: [string, string][]) => kv.map(([k, v]) => (py ? `${k}=${v}` : `.${k}(${v})`)).join(py ? ", " : "");

  test(`${file}: a moved box rewrites its x and y; a dragged placeholder gets the box it now states`, { skip }, async () => {
    assert.equal(await written(PITCH, (g) => setElementBox(g, element(g, 2, 0), { x: 200, y: 140 })), replaced(PITCH, attrs(["x", "160"], ["y", "160"]), attrs(["x", "200"], ["y", "140"])));
    assert.equal(
      await written(PITCH, (g) => setElementBox(g, element(g, 0, 0), { y: 200 })),
      replaced(PITCH, py ? `placeholder="title"),\n        text("One` : `.placeholder("title"),\n            text("One`, py ? `placeholder="title", y=200),\n        text("One` : `.placeholder("title").y(200),\n            text("One`),
    );
  });

  test(`${file}: typed text with a mark is the element's content; a param is its attribute`, { skip }, async () => {
    const commit = (html: string) => (g: DeckGraph) => setElementParams(g, element(g, 0, 0), { text: parseInlineHtml(html) } as Partial<DeckTextParams>);
    assert.equal(
      await written(PITCH, commit("Lights-out <b>fabrication</b>")),
      replaced(PITCH, `text("Lights-out fabrication"`, py ? `text("Lights-out ", b("fabrication")` : `text(("Lights-out ", b("fabrication"))`),
    );
    assert.equal(await written(PITCH, (g) => setElementParams(g, element(g, 2, 0), { fill: "#fee2e2" })), replaced(PITCH, attrs(["fill", `"#dbeafe"`]), attrs(["fill", `"#fee2e2"`])));
  });

  test(`${file}: a new element is written after the one before it, its name imported; a removed one loses its line`, { skip }, async () => {
    const added = await written(PITCH, (g) => addElement(g, slide(g, 2), DECK_NODE.image, makeElement(DECK_NODE.image)).graph);
    assert.match(added, py ? /font_size=40\),\n {8}image\(x=240, y=160, w=800, h=450, src="".*\),\n {8}layout="Blank"/ : /\.font_size\(40\),\n {12}image\(\)\.x\(240\)\.y\(160\)\.w\(800\)\.h\(450\)\.attr\("src", ""\)\.attr\("fit", "contain"\).*,\n {8}\]\)/);
    if (py) assert.match(added, /^from commandagi\.design\.office import b, deck, image, p, shape, slide, text$/m);
    const ind = py ? "        " : "            ";
    assert.equal(
      await written(PITCH, (g) => removeElement(g, slide(g, 0), element(g, 0, 1))),
      replaced(PITCH, `${ind}text("One world, many devices"${py ? `, placeholder="subtitle"),` : `).placeholder("subtitle"),`}\n`, ""),
    );
  });

  test(`${file}: a new slide is a new element; removing it writes the file back as it was`, { skip }, async () => {
    const added = await written(PITCH, (g) => addSlide(g, { layout: "Blank", at: 1 }).graph);
    assert.match(added, py ? /\n {4}slide\(layout="Blank"\),\n {4}slide\(\n {8}text\("Every action/ : /\n {8}slide\(\[\]\)\.layout\("Blank"\),\n {8}slide\(\[\n {12}text\("Every action/);
    assert.equal(await written(added, (g) => removeSlide(g, slide(g, 1))), PITCH);
  });

  test(`${file}: a moved slide is written where it now is, as it was written`, { skip }, async () => {
    const moved = await written(PITCH, (g) => moveSlide(g, slide(g, 2), 0));
    const open = py ? "    slide(\n" : "        slide([\n";
    const third = PITCH.slice(PITCH.lastIndexOf(open), PITCH.indexOf(py ? "    name=" : "    ])\n    .name("));
    assert.equal(moved, PITCH.replace(third, "").replace(open, `${third}${open}`));
  });

  test(`${file}: an empty file (a new deck) is written whole by its first edit, and runs to it`, { skip }, async () => {
    const text = await written("", (g) => {
      const a = addSlide(g, { layout: "Blank" });
      return addElement(a.graph, a.slideId, DECK_NODE.text, makeElement(DECK_NODE.text)).graph;
    });
    assert.match(text, py ? /^# Pitch: a deck in code\./ : /^\/\/ Pitch: a deck in code\./);
  });

  test(`${file}: a group is a group(…) holding its elements as written; ungrouping writes the file back`, { skip }, async () => {
    const grouped = await written(PITCH, (g) => groupElements(g, slide(g, 2), elementIds(g, slide(g, 2)), "Group 1"));
    const shapeLine = py ? `shape(shape="ellipse", x=160` : `shape().shape("ellipse").x(160)`;
    assert.match(grouped, py ? /\n {8}group\(\n {12}shape\(shape="ellipse"[^\n]*\n {12}text\("A run is not a world\."[^\n]*\n {12}name="Group 1",\n {8}\),\n {8}layout="Blank"/ : /\n {12}group\(\[\n {16}shape\(\)\.shape\("ellipse"\)[^\n]*\n {16}text\("A run is not a world\."\)[^\n]*\n {12}\]\)\n {12}\.name\("Group 1"\),\n {8}\]\)\n {8}\.layout\("Blank"\)/);
    assert.ok(grouped.includes(shapeLine));
    if (py) assert.match(grouped, /^from commandagi\.design\.office import b, deck, group, p, shape, slide, text$/m);
    const g = await run(grouped);
    assert.deepEqual(elementIds(g, slide(g, 2)).map((id) => groupsOf(g, id)), [["Group 1"], ["Group 1"]]);
    // The import stays (an import is never taken away: the file may use the name elsewhere).
    assert.equal(await written(grouped, (x) => ungroupElements(x, slide(x, 2), elementIds(x, slide(x, 2)))), py ? PITCH.replace("import b, deck, p,", "import b, deck, group, p,") : PITCH);
  });

  test(`${file}: the master's text style is a master(…) written for it, then its attribute in place`, { skip }, async () => {
    const styled = await written(PITCH, (g) => setMasterTextStyle(g, "title", { color: "#1d4ed8" }));
    assert.equal(
      styled,
      py
        ? replaced(PITCH, "result = deck(\n", 'result = deck(\n    master(\n        textStyle(role="title", color="#1d4ed8"),\n    ),\n').replace("import b, deck, p,", "import b, deck, master, p,").replace("shape, slide, text", "shape, slide, text, textStyle")
        : replaced(PITCH, "    deck([\n", '    deck([\n        master([\n            text_style().attr("role", "title").attr("color", "#1d4ed8"),\n        ]),\n'),
    );
    assert.equal(await written(styled, (g) => setMasterTextStyle(g, "title", { color: "#b91c1c" })), replaced(styled, `"#1d4ed8"`, `"#b91c1c"`));
    const moved = await written(styled, (g) => setPlaceholder(g, "Title and body", "title", { box: { y: 48 } }));
    assert.match(moved, py ? /\n {8}layout\(\n {12}placeholder\(name="title", y=48\),\n {12}name="Title and body",\n {8}\),\n {4}\),/ : /\n {12}layout\(\[\n {16}placeholder\(\)\.name\("title"\)\.y\(48\),\n {12}\]\)\n {12}\.name\("Title and body"\),\n {8}\]\),/);
  });

  test(`${file}: a text frame's columns, gutter and inset are attributes`, { skip }, async () => {
    assert.equal(
      await written(PITCH, (g) => setElementParams(g, element(g, 2, 1), { columns: 2, inset: 12 })),
      replaced(PITCH, attrs(["font_size", "40"]), py ? attrs(["font_size", "40"], ["columns", "2"], ["inset", "12"]) : `.font_size(40).attr("columns", 2).attr("inset", 12)`),
    );
  });

  test(`${file}: a computed position is refused by name`, { skip }, async () => {
    const computed = replaced(PITCH, attrs(["x", "160"]), attrs(["x", "80 * 2"]));
    const before = await run(computed);
    const r = code.writeBack(computed, before, setElementBox(before, element(before, 2, 0), { x: 10 }));
    assert.equal(r.kind === "refused" && r.reason, `the shape 1 of slide 3's x is computed by \`80 * 2\` in line ${py ? 25 : 26}; change it in the code`);
  });
}
