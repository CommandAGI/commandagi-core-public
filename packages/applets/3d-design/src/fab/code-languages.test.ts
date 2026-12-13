// MACHINE JOBS IN PYTHON AND IN RUST, EDITED AS THE CAM AND SLICING MODES EDIT THEM — golden rewrites of the shipped
// `Bracket plate.cam.py|rs` and `Carrier.slice.py|rs` (working/home+user-commandagi+examples/mechanical/code) through the modes' own side of the
// shared layer (`./code.ts` fabCode), the one write-back the TSX uses. Each case runs the file as the sandbox does
// (Pyodide; the local host's Rust compile), edits the setup with the mode's own operations, writes the edit back in
// the file's language, and checks the smallest change and that the new text runs to the edited setup (the round trip).
// The refusal is the named case: a computed attribute.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/fab/code-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { addOperation, emptyCamDoc, moveOperation, parseCamDoc, removeOperation, type CamDoc } from "@commandagi/fab/cam/doc";
import { localPrograms } from "@commandagi/fab/cam/local";
import { emptySliceDoc, parseSliceDoc, type SliceDoc } from "@commandagi/fab/slice/doc";
import { CODE_CAM, CODE_SLICE, fabCode, type FabCode } from "./code";

after(closeLanguages);

const run = async (input: { path: string; source: string; inputs: Record<string, unknown> }) => runCode(input.path, input.source, input.inputs);
const LANGUAGES = [
  { lang: "py" as const, skip: skipPython },
  { lang: "rs" as const, skip: skipRust },
];
const replaced = (text: string, from: string, to: string) => {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
};
/** Write `change(setup)` into `text`; it must run to the edited setup. → the new text. */
async function edit<D>(code: FabCode<D>, text: string, change: (d: D) => D): Promise<string> {
  const before = await code.run(text);
  const next = change(code.view(before));
  const w = code.writeBack(text, before, next);
  if (w.kind !== "ok") assert.fail(w.reason);
  assert.ok(code.same(code.view(await code.run(w.text)), next), "the rewritten file runs to the edited setup");
  return w.text;
}

for (const { lang, skip: noToolchain } of LANGUAGES) {
  const CAM = `Bracket plate.cam.${lang}`;
  const SLICE = `Carrier.slice.${lang}`;
  const read = (name: string) => (existsSync(repo(`working/home+user-commandagi+examples/mechanical/code/${name}`)) ? readFileSync(repo(`working/home+user-commandagi+examples/mechanical/code/${name}`), "utf8") : "");
  const skipCam = noToolchain || (!read(CAM) && `${CAM} is not written yet`);
  const skipSlice = noToolchain || (!read(SLICE) && `${SLICE} is not written yet`);
  const attr = (name: string, value: string) => (lang === "py" ? `${name}=${value}` : `.${name}(${value})`);

  test(`${CAM}: the CAM mode opens it, and a field, a move, an add and a remove are each the smallest edit`, { skip: skipCam }, async () => {
    assert.ok(CODE_CAM.test(CAM));
    const text = read(CAM);
    const code = fabCode("cam", CAM, parseCamDoc, emptyCamDoc, run);
    const tsx = fabCode("cam", "Bracket plate.cam.tsx", parseCamDoc, emptyCamDoc, run);
    assert.deepEqual(code.view(await code.run(text)), tsx.view(await tsx.run(read("Bracket plate.cam.tsx"))), "it declares the TSX's setup");

    const thick = await edit(code, text, (d: CamDoc) => ({ ...d, stock: { ...d.stock, thicknessMm: 9 } }));
    assert.equal(thick, replaced(text, attr("thickness_mm", "6"), attr("thickness_mm", "9")));

    const moved = await edit(code, text, (d: CamDoc) => moveOperation(d, "op-2", -1));
    assert.ok(moved.indexOf('"op-2"') < moved.indexOf('"op-1"'), "op-2 now runs first");
    assert.deepEqual(moved.split("\n").sort(), text.split("\n").sort(), "a move moves lines, it changes none");

    const added = await edit(code, text, (d: CamDoc) => addOperation(d, "drill"));
    assert.match(added, lang === "py" ? /\n    operation\(id="op-3", op="drill", profile="[^"]+"\),\n    runsOn\(/ : /\n        operation\(\)\.id\("op-3"\)\.op\("drill"\)\.profile\("[^"]+"\),\n        runs_on\(\)/);

    const removed = await edit(code, text, (d: CamDoc) => removeOperation(d, "op-1"));
    assert.ok(!removed.includes('"op-1"') && removed.includes('"op-2"'));
    assert.ok(removed.split("\n").every((l) => text.split("\n").includes(l)), "only lines go");
  });

  test(`${CAM}: a computed stock field is refused by name and line`, { skip: skipCam }, async () => {
    const code = fabCode("cam", CAM, parseCamDoc, emptyCamDoc, run);
    const computed = replaced(read(CAM), attr("thickness_mm", "6"), attr("thickness_mm", "3 * 2"));
    const line = computed.split("\n").findIndex((l) => l.includes("3 * 2")) + 1;
    const before = await code.run(computed);
    const setup = code.view(before);
    const r = code.writeBack(computed, before, { ...setup, stock: { ...setup.stock, thicknessMm: 9 } });
    assert.equal(r.kind, "refused");
    assert.match(r.kind === "refused" ? r.reason : "", new RegExp(`thickness_mm is computed by \`3 \\* 2\` in line ${line}`));
  });

  test(`${CAM}: an empty file is written whole, in its language, at its first edit`, { skip: skipCam }, async () => {
    const name = `Plate.cam.${lang}`;
    const code = fabCode("cam", name, parseCamDoc, emptyCamDoc, run);
    const empty = await code.run("");
    const next = addOperation(emptyCamDoc(), "mill_face");
    const first = code.writeBack("", empty, next);
    if (first.kind !== "ok") assert.fail(first.reason);
    assert.match(first.text, lang === "py" ? /^# Plate: a machining setup in code\.[^\n]*\nfrom commandagi\.design\.fab import / : /^\/\/ Plate: a machining setup in code\.[^\n]*\nuse commandagi::design::fab::\*;/);
    assert.ok(code.same(code.view(await code.run(first.text)), next));
  });

  test(`${SLICE}: the slicing mode opens it; the profile, an override and a printer are each one edit`, { skip: skipSlice }, async () => {
    assert.ok(CODE_SLICE.test(SLICE));
    const text = read(SLICE);
    const code = fabCode("slice", SLICE, parseSliceDoc, emptySliceDoc, run);
    const opened = code.view(await code.run(text));
    assert.equal(opened.profile, "fdm_pla_0.20_draft");
    assert.deepEqual(opened.params, { infillPct: 25 });

    const petg = await edit(code, text, (d: SliceDoc) => ({ ...d, profile: "fdm_petg_0.20" }));
    assert.equal(petg, replaced(text, attr("profile", '"fdm_pla_0.20_draft"'), attr("profile", '"fdm_petg_0.20"')));
    const finer = await edit(code, text, (d: SliceDoc) => ({ ...d, params: { infillPct: 25, layerHeightMm: 0.12 } }));
    assert.match(finer, /"infillPct": ?25, ?"layerHeightMm": ?0\.12/);
    const plain = await edit(code, text, (d: SliceDoc) => ({ ...d, params: {} }));
    assert.ok(!plain.includes(lang === "py" ? "params=" : ".params("), "no override left: the attribute goes");
    const unplaced = await edit(code, text, (d: SliceDoc) => ({ ...d, machine: null }));
    assert.ok(!unplaced.includes("machine(") && unplaced.includes("spool("));
  });
}

// A setup states its own travel in each language, so a setup that names no unit is still held to one. The toolpath
// spans 200 mm of a 100 mm machine. `localPrograms` is what the file's picture draws (`3d-preview.js` `machining`), so
// its refusal, in `planJob`'s words, is what the preview page says.
const CONTOUR = '{ toolDiameterMm: 3.175, flutes: 2, stepdownMm: 1.5, feedMmPerMin: 600, plungeMmPerMin: 200, spindleRpm: 10000 }';
const TRAVEL_SETUPS = {
  tsx: `export default () => (
  <cam>
    <stock materialId="plywood" thicknessMm={6} xMm={220} yMm={70} />
    <part footprintXMm={200} footprintYMm={40} atXMm={10} atYMm={15} />
    <machine post="grbl" travelMm={[100, 100, 50]} />
    <operation id="op-1" op="mill_contour" profile="contour_wood" params={${CONTOUR}} />
  </cam>
);
`,
  py: `from commandagi.design.fab import cam, machine, operation, part, stock

result = cam(
    stock(material_id="plywood", thickness_mm=6, x_mm=220, y_mm=70),
    part(footprint_x_mm=200, footprint_y_mm=40, at_x_mm=10, at_y_mm=15),
    machine(post="grbl", travel_mm=[100, 100, 50]),
    operation(id="op-1", op="mill_contour", profile="contour_wood", params={"toolDiameterMm": 3.175, "flutes": 2, "stepdownMm": 1.5, "feedMmPerMin": 600, "plungeMmPerMin": 200, "spindleRpm": 10000}),
)
`,
  rs: `use commandagi::design::fab::*;

fn document() -> El {
    cam([
        stock().material_id("plywood").thickness_mm(6).x_mm(220).y_mm(70),
        part().footprint_x_mm(200).footprint_y_mm(40).at_x_mm(10).at_y_mm(15),
        machine().post("grbl").travel_mm([100, 100, 50]),
        operation().id("op-1").op("mill_contour").profile("contour_wood").params(json(r#"{"toolDiameterMm": 3.175, "flutes": 2, "stepdownMm": 1.5, "feedMmPerMin": 600, "plungeMmPerMin": 200, "spindleRpm": 10000}"#)),
    ])
}
`,
};
const travelLiteral = { tsx: "travelMm={[100, 100, 50]}", py: "travel_mm=[100, 100, 50]", rs: ".travel_mm([100, 100, 50])" };
const REFUSED = /spans 2\d\d\.\d+ mm along X, and the machine travels 100 mm/;

for (const [lang, skip] of [["tsx", false], ["py", skipPython], ["rs", skipRust]] as const) {
  test(`a .cam.${lang} states its own travel: its job is refused, and a CAM edit keeps the travel`, { skip }, async () => {
    const name = `Long plate.cam.${lang}`;
    const text = TRAVEL_SETUPS[lang];
    const code = fabCode("cam", name, parseCamDoc, emptyCamDoc, run);
    const doc = code.view(await code.run(text));
    assert.deepEqual(doc.machine.travelMm, [100, 100, 50]);

    assert.throws(() => localPrograms(doc), REFUSED);

    const thick = await edit(code, text, (d: CamDoc) => ({ ...d, stock: { ...d.stock, thicknessMm: 9 } }));
    assert.ok(thick.includes(travelLiteral[lang]), "an edit elsewhere leaves the travel as it was written");

    const wider = await edit(code, text, (d: CamDoc) => ({ ...d, machine: { ...d.machine, travelMm: [400, 100, 50] as const } }));
    assert.equal(localPrograms(code.view(await code.run(wider))).length, 1, "the job fits the wider machine");

    const none = await edit(code, text, (d: CamDoc) => ({ ...d, machine: { ...d.machine, travelMm: null } }));
    assert.ok(!/travel/i.test(none), "no travel is no attribute");
  });
}
