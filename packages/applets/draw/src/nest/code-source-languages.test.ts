// A NEST IN PYTHON AND IN RUST, EDITED AS THE NESTING MODE EDITS IT — golden rewrites of the shipped
// `Brackets.nest.py` and `Brackets.nest.rs` (working/home+user-commandagi+examples/2d/code) through the one write-back the TSX uses. Each case
// runs the file as the sandbox does, edits the `NestDoc` the way the mode's panels do, writes the edit back in the
// file's language, and checks the smallest change and the round trip. The refusal is the named case: a computed value.
//
// Run:  cd packages/applets/draw && node --import tsx --test src/nest/code-source-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import type { NestDoc } from "@commandagi/fab/nest/doc";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { declaredNest, nestGraph, nestMeaning, writeBackNest } from "./code-source.js";

after(closeLanguages);

const LANGUAGES = [
  { lang: "py" as const, file: "Brackets.nest.py", skip: skipPython },
  { lang: "rs" as const, file: "Brackets.nest.rs", skip: skipRust },
];

for (const { lang, file, skip: noToolchain } of LANGUAGES) {
  const path = repo(`working/home+user-commandagi+examples/2d/code/${file}`);
  const skip = noToolchain || (!existsSync(path) && `${file} is not written yet`);
  const BRACKETS = skip ? "" : readFileSync(path, "utf8");
  const declared = async (text: string) => declaredNest((await runCode(file, text)).graph);
  const written = async (text: string, edit: (d: NestDoc) => NestDoc): Promise<string> => {
    const before = await declared(text);
    const next = edit(before.doc);
    const r = writeBackNest(text, before.graph, nestGraph(next), "Brackets", { language: lang });
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(nestMeaning((await declared(r.text)).graph), nestMeaning(nestGraph(next)), "the written file declares the edited nest");
    return r.text;
  };
  const replaced = (text: string, from: string, to: string) => {
    assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
    return text.replace(from, to);
  };
  const kw = (name: string, rsName: string, v: string | number) => (lang === "py" ? `${name}=${v}` : `.${rsName}(${v})`);

  test(`${file}: the sheet, the spacing and a quantity each rewrite one literal`, { skip }, async () => {
    assert.equal(
      await written(BRACKETS, (d) => ({ ...d, sheet: { ...d.sheet, widthMm: 400 } })),
      replaced(BRACKETS, kw("width_mm", "width_mm", 300), kw("width_mm", "width_mm", 400)),
    );
    assert.equal(
      await written(BRACKETS, (d) => ({ ...d, options: { ...d.options, spacingMm: 3.5 } })),
      replaced(BRACKETS, kw("spacing_mm", "spacing_mm", 2), kw("spacing_mm", "spacing_mm", 3.5)),
    );
    assert.equal(
      await written(BRACKETS, (d) => ({ ...d, parts: d.parts.map((p) => (p.id === "tab" ? { ...p, quantity: 9 } : p)) })),
      replaced(BRACKETS, kw("quantity", "quantity", 6), kw("quantity", "quantity", 9)),
    );
  });

  test(`${file}: an imported part is a new part after the last; Remove takes it out`, { skip }, async () => {
    const added = await written(BRACKETS, (d) => ({
      ...d,
      parts: [...d.parts, { id: "disc", label: "disc", outline: [[0, 0], [8, 0], [8, 8]], quantity: 1, source: { file: "disc.svg" } }],
    }));
    const flat = added.replace(/\s+/g, " ");
    assert.match(flat, lang === "py"
        ? /\), part\( id="disc", label="disc", outline=\[\[0, 0\], \[8, 0\], \[8, 8\]\], quantity=1, source=\{"file": "disc.svg"\}, \), safe_z_mm=5/
        : /part\(\) \.id\("disc"\) \.label\("disc"\) .* \.attr\("source", json\(r#"\{"file":"disc\.svg"\}"#\)\), \]\)/);
    assert.ok(added.indexOf('"disc"') > added.indexOf('"tab"'), "after the last part");
    const removed = await written(BRACKETS, (d) => ({ ...d, parts: d.parts.filter((p) => p.id !== "tab") }));
    assert.ok(!removed.includes('"tab"'), removed);
    assert.equal(removed.split("\n").length, BRACKETS.split("\n").length - 1, "one line goes");
  });

  test(`${file}: an engrave is a new engrave after the parts; a dither change rewrites one literal`, { skip }, async () => {
    const added = await written(BRACKETS, (d) => ({
      ...d,
      engraves: [{ id: "harbour", src: "Harbour.png", xMm: 10, yMm: 10, widthMm: 64, heightMm: 36, dpi: 127, dither: "ordered" }],
    }));
    const flat = added.replace(/\s+/g, " ");
    assert.match(flat, lang === "py"
        ? /engrave\( id="harbour", src="Harbour.png", x_mm=10, y_mm=10, width_mm=64, height_mm=36, dpi=127, dither="ordered", \)/
        : // The file has no engrave to learn a method from: each of its attributes is set by its name.
          /engrave\(\) \.id\("harbour"\) \.attr\("src", "Harbour\.png"\) \.attr\("xMm", 10\) \.attr\("yMm", 10\) \.width_mm\(64\) \.height_mm\(36\) \.attr\("dpi", 127\) \.attr\("dither", "ordered"\)/);
    const redithered = await written(added, (d) => ({ ...d, engraves: d.engraves!.map((e) => ({ ...e, dither: "floyd-steinberg" as const })) }));
    const dithered = (v: string) => (lang === "py" ? `dither="${v}"` : `.attr("dither", "${v}")`);
    assert.equal(redithered, replaced(added, dithered("ordered"), dithered("floyd-steinberg")));
  });

  test(`${file}: a computed sheet width is refused by name`, { skip }, async () => {
    const computed = replaced(BRACKETS, kw("width_mm", "width_mm", 300), kw("width_mm", "width_mm", "150 * 2"));
    const before = await declared(computed);
    const r = writeBackNest(computed, before.graph, nestGraph({ ...before.doc, sheet: { ...before.doc.sheet, widthMm: 400 } }), "Brackets", { language: lang });
    assert.equal(r.kind, "refused");
    assert.match(r.kind === "refused" ? r.reason : "", /the <sheet>'s width_mm is computed by `150 \* 2` in line \d+; change it in the code/);
  });
}
