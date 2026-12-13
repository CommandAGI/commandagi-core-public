// A NEST IN CODE, EDITED AS THE NESTING MODE EDITS IT — golden rewrites of the shipped `Brackets.nest.tsx`
// (working/home+user-commandagi+examples/2d/code). Each case runs the file (the SDK reads its JSX), reads it as the nest document's reader does, edits
// the `NestDoc` the way the mode's panels do (the sheet and options are patched, a part's quantity is changed, an
// imported part is appended, Remove filters it out), writes the edit back, and checks the smallest change and the
// round trip. The nester runs on what the file declares.
//
// Run:  cd packages/applets/draw && node --import tsx --test src/nest/code-source.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { runCodeSource } from "@commandagi/document/code/runner";
import { emptyNestDoc, runNest, type NestDoc } from "@commandagi/fab/nest/doc";
import { declaredNest, nestGraph, nestMeaning, writeBackNest } from "./code-source.js";

const BRACKETS = readFileSync(new URL("../../../../../working/home+user-commandagi+examples/2d/code/Brackets.nest.tsx", import.meta.url), "utf8");
const declared = (text: string) =>
  text.trim() ? declaredNest(runCodeSource({ path: "Brackets.nest.tsx", source: text, inputs: {} }).graph) : { doc: emptyNestDoc(), graph: nestGraph(emptyNestDoc()) };

function written(text: string, edit: (d: NestDoc) => NestDoc): string {
  const before = declared(text);
  const after = edit(before.doc);
  const r = writeBackNest(text, before.graph, nestGraph(after), "Brackets");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(nestMeaning(declared(r.text).graph), nestMeaning(nestGraph(after)), "the written file declares the edited nest");
  return r.text;
}
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}

test("the shipped nest runs to a nest document the nester places", () => {
  const { doc } = declared(BRACKETS);
  assert.deepEqual(doc.parts.map((p) => [p.id, p.quantity]), [["bracket", 4], ["tab", 6]]);
  const result = runNest(doc);
  assert.equal(result.placements.length, 10, "every part is placed");
});

test("the sheet, the spacing and a quantity each rewrite one literal", () => {
  assert.equal(written(BRACKETS, (d) => ({ ...d, sheet: { ...d.sheet, widthMm: 400 } })), replaced(BRACKETS, "widthMm={300}", "widthMm={400}"));
  assert.equal(written(BRACKETS, (d) => ({ ...d, options: { ...d.options, spacingMm: 3.5 } })), replaced(BRACKETS, "spacingMm={2}", "spacingMm={3.5}"));
  assert.equal(
    written(BRACKETS, (d) => ({ ...d, parts: d.parts.map((p) => (p.id === "tab" ? { ...p, quantity: 9 } : p)) })),
    replaced(BRACKETS, 'label="Tab" quantity={6}', 'label="Tab" quantity={9}'),
  );
});

test("an imported part is a new <part> after the last; Remove takes its line out", () => {
  const added = written(BRACKETS, (d) => ({ ...d, parts: [...d.parts, { id: "disc", label: "disc", outline: [[0, 0], [8, 0], [8, 8]], quantity: 1, source: { file: "disc.svg" } }] }));
  assert.equal(added, replaced(BRACKETS, "[0, 10]]} />\n", '[0, 10]]} />\n    <part\n      id="disc"\n      label="disc"\n      outline={[[0, 0], [8, 0], [8, 8]]}\n      quantity={1}\n      source={{ file: "disc.svg" }}\n    />\n'));
  const removed = written(BRACKETS, (d) => ({ ...d, parts: d.parts.filter((p) => p.id !== "tab") }));
  assert.equal(removed, replaced(BRACKETS, '    <part id="tab" label="Tab" quantity={6} outline={[[0, 0], [20, 0], [20, 10], [0, 10]]} />\n', ""));
});

test("an empty .nest.tsx is written whole by its first edit; the file the reader refuses is refused by name", () => {
  const text = written("", (d) => ({ ...d, sheet: { ...d.sheet, widthMm: 420 } }));
  assert.match(text, /^\/\/ Brackets: a nest in code\./);
  assert.ok(text.includes("<sheet widthMm={420} heightMm={400} marginMm={5} />"), text);
  assert.throws(() => declared(replaced(BRACKETS, "widthMm={300}", "widthMm={-1}")), /sheet.widthMm must be greater than 0/);
});
