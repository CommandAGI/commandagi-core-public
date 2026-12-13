// STUDIES IN PYTHON AND IN RUST, EDITED AS THE STUDY MODE EDITS THEM — golden rewrites of the shipped
// `Mounting plate.study.py|rs` (working/home+user-commandagi+examples/mechanical/code) through the mode's own side of the shared layer
// (`../fab/code.ts` fabCode, as StudyEditor.tsx opens it), the one write-back the TSX uses. Each case runs the file as
// the sandbox does (Pyodide; the local host's Rust compile), edits the study, writes the edit back in the file's
// language, and checks the smallest change and that the new text runs to the edited study (the round trip). The
// refusal is the named case: a computed attribute. The arm-design example's `Reach.study.py|rs` (working/home+user-commandagi+examples/arm-design)
// are edited as ./ArmDesignStudy.tsx edits them.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/study/code-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { CODE_STUDY, fabCode, type FabCode } from "../fab/code";
import { writeBackDocument } from "@commandagi/document/code/documents";
import { emptyStudy, parseStudy, type Study } from "./model";
import { addObstacle, setObstacle, setVary } from "./arm-design";

after(closeLanguages);

const run = async (input: { path: string; source: string; inputs: Record<string, unknown> }) => runCode(input.path, input.source, input.inputs);
const replaced = (text: string, from: string, to: string) => {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
};
async function edit(code: FabCode<Study>, text: string, change: (d: Study) => Study): Promise<string> {
  const before = await code.run(text);
  const next = change(code.view(before));
  const w = code.writeBack(text, before, next);
  if (w.kind !== "ok") assert.fail(w.reason);
  assert.ok(code.same(code.view(await code.run(w.text)), next), `the rewritten file runs to the edited study:\n${w.text}`);
  return w.text;
}
const read = (name: string) => (existsSync(repo(`working/home+user-commandagi+examples/mechanical/code/${name}`)) ? readFileSync(repo(`working/home+user-commandagi+examples/mechanical/code/${name}`), "utf8") : "");

for (const { lang, skip: noToolchain } of [
  { lang: "py" as const, skip: skipPython },
  { lang: "rs" as const, skip: skipRust },
]) {
  const FILE = `Mounting plate.study.${lang}`;
  const py = lang === "py";
  const attr = (name: string, value: string) => (py ? `${name}=${value}` : `.${name}(${value})`);

  test(`${FILE}: the study mode opens it as the TSX's study; a grade, a load, a new criterion and a removal are each the smallest edit`, { skip: noToolchain }, async () => {
    assert.ok(CODE_STUDY.test(FILE));
    const text = read(FILE);
    const code = fabCode("study", FILE, parseStudy, emptyStudy, run);
    const tsx = fabCode("study", "Mounting plate.study.tsx", parseStudy, emptyStudy, run);
    assert.deepEqual(code.view(await code.run(text)), tsx.view(await tsx.run(read("Mounting plate.study.tsx"))), "it declares the TSX's study");

    const steel = await edit(code, text, (d) => ({ ...d, material: { ...d.material, grade: "S235JR" } }));
    assert.equal(steel, replaced(text, attr("grade", '"6061-T6"'), attr("grade", '"S235JR"')));

    const ν = await edit(code, text, (d) => ({ ...d, material: { ...d.material, poisson: 0.33 } }));
    assert.match(ν, py ? /material\(grade="6061-T6", poisson=0\.33\)/ : /material\(\)\.grade\("6061-T6"\)\.attr\("poisson", 0\.33\)/);

    const heavier = await edit(code, text, (d) => ({
      ...d,
      loadCases: d.loadCases!.map((c) => ({ ...c, loads: c.loads!.map((l) => (l.type === "force" ? { ...l, total: [0, 0, -400] as [number, number, number] } : l)) })),
    }));
    assert.equal(heavier, replaced(text, attr("total", "[0, 0, -200]"), attr("total", "[0, 0, -400]")));

    const added = await edit(code, text, (d) => ({ ...d, criteria: [...d.criteria!, { id: "tip", quantity: "displacement.z.min", limit: 0.05 }] }));
    assert.match(added, py ? /criterion\(id="tip", quantity="displacement\.z\.min", limit=0\.05\)/ : /criterion\(\)\.id\("tip"\)\.quantity\("displacement\.z\.min"\)\.limit\(0\.05\)/);
    assert.ok(text.split("\n").every((l) => added.split("\n").includes(l)), "an add changes no line");

    const removed = await edit(code, text, (d) => ({ ...d, criteria: d.criteria!.filter((c) => c.id !== "deflection") }));
    assert.ok(!removed.includes('"deflection"') && removed.includes('"stress"'));
    assert.ok(removed.split("\n").every((l) => text.split("\n").includes(l)), "only lines go");
  });

  test(`${FILE}: a computed field is refused by name and line`, { skip: noToolchain }, async () => {
    const code = fabCode("study", FILE, parseStudy, emptyStudy, run);
    const computed = replaced(read(FILE), attr("size", "3"), attr("size", "6 / 2"));
    const line = computed.split("\n").findIndex((l) => l.includes("6 / 2")) + 1;
    const before = await code.run(computed);
    const study = code.view(before);
    const r = code.writeBack(computed, before, { ...study, mesh: { ...study.mesh, size: 2 } });
    assert.equal(r.kind, "refused");
    assert.match(r.kind === "refused" ? r.reason : "", new RegExp(`size is computed by \`6 / 2\` in line ${line}`));
  });

  test(`Reach.study.${lang}: an arm-design study opens as the TSX's; a varied length's values, a new varied tool point and a new bin are each the smallest edit`, { skip: noToolchain }, async () => {
    const name = `Reach.study.${lang}`;
    const arm = (f: string) => readFileSync(repo(`working/home+user-commandagi+examples/arm-design/${f}`), "utf8");
    const text = arm(name);
    const code = fabCode("study", name, parseStudy, emptyStudy, run);
    const tsx = fabCode("study", "Reach.study.tsx", parseStudy, emptyStudy, run);
    assert.deepEqual(code.view(await code.run(text)), tsx.view(await tsx.run(arm("Reach.study.tsx"))), "it declares the TSX's study");
    const longer = await edit(code, text, (d) => setVary(d, "upper", { values: [-112.57, -125, -140, -155] }, null));
    assert.equal(longer, replaced(text, py ? "values=[-112.57, -125, -140]" : "values([-112.57, -125.0, -140.0])", py ? "values=[-112.57, -125, -140, -155]" : "values([-112.57, -125.0, -140.0, -155.0])"));
    const tool = await edit(code, text, (d) => ({ ...d, vary: [...d.vary!, { id: "tool", field: "tip_mm", axis: "z", values: [-98.1274, -120] }] }));
    // Rust writes a method the file uses elsewhere, else `attr` (docs/formats.md § code as the source of truth).
    assert.match(tool, py ? /vary\(id="tool", field="tip_mm", axis="z", values=\[-98\.1274, -120\]\)/ : /vary\(\)\.id\("tool"\)\.(?:field\(|attr\("field", )"tip_mm"\)\.axis\("z"\)\.values\(\[-98\.1274, -120(\.0)?\]\)/);
    assert.ok(text.split("\n").every((l) => tool.split("\n").includes(l)), "an add changes no line");
    // The mode's new obstacle, made a bin: one element in the file's language.
    const bin = await edit(code, text, (d) => setObstacle(addObstacle(d), "obstacle-1", "wall", 4));
    assert.match(bin, py ? /obstacle\(id="obstacle-1", min=\[-25, -125, 0\], max=\[25, -75, 50\], wall=4\)/ : /obstacle\(\)\.id\("obstacle-1"\)\.min\(\[-25(\.0)?, -125(\.0)?, 0(\.0)?\]\)\.max\(\[25(\.0)?, -75(\.0)?, 50(\.0)?\]\)\.(?:wall\(|attr\("wall", )4(\.0)?\)/);
  });

  test(`Plate.study.${lang}: a whole study is written in its language at an empty file's first edit and runs to that study`, { skip: noToolchain }, async () => {
    const name = `Plate.study.${lang}`;
    const tsx = fabCode("study", "Mounting plate.study.tsx", parseStudy, emptyStudy, run);
    const whole: Study = { ...tsx.view(await tsx.run(read("Mounting plate.study.tsx"))), part: "Plate.3d.tsx" };
    const w = writeBackDocument("study", "", null, whole, "Plate", lang);
    if (w.kind !== "ok") assert.fail(w.reason);
    assert.match(w.text, py ? /from commandagi\.design\.study import / : /use commandagi::design::study::\*;/);
    const code = fabCode("study", name, parseStudy, emptyStudy, run);
    assert.ok(code.same(code.view(await code.run(w.text)), whole), w.text);
  });
}
