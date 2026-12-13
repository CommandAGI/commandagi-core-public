// REQUIREMENTS, A SYSTEM, AN INTERFACE AND A PROCESS FLOW IN TSX, PYTHON AND RUST, EDITED AS THEIR EDITORS EDIT THEM — the shipped
// twins (working/home+user-commandagi+examples/systems/code: `Rover.req.*`, `Bench.system.*`, `Link.interface.*`, `Marks.flow.*`) declare one document in the
// three languages, and each edit is written back through the one write-back (`writeBackDocument`) in the file's own
// language with the smallest change: a new record is one new line after the last of its kind, a changed field one
// literal. Each rewritten file runs to the edited document (the round trip).
//
// Run:  cd packages/domain/document && node --import tsx --test code/systems-languages.test.ts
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
const TWINS = ["Rover.req", "Bench.system", "Link.interface", "Marks.flow"];
const textOf = (name: string) => readFileSync(repo(`working/home+user-commandagi+examples/systems/code/${name}`), "utf8");

for (const twin of TWINS)
  test(`${twin}: the three languages declare one document`, async () => {
    const tsx = await runCodeDocument<Doc>(`${twin}.tsx`, textOf(`${twin}.tsx`), run);
    for (const { lang, skip } of LANGUAGES.slice(1)) {
      if (skip || !existsSync(repo(`working/home+user-commandagi+examples/systems/code/${twin}.${lang}`))) continue;
      const other = await runCodeDocument<Doc>(`${twin}.${lang}`, textOf(`${twin}.${lang}`), run);
      assert.deepEqual(other.doc, tsx.doc, `${twin}.${lang} declares what ${twin}.tsx declares`);
    }
  });

for (const { lang, skip } of LANGUAGES) {
  const py = lang === "py", rs = lang === "rs";
  const written = async (file: string, change: (d: Doc) => void): Promise<{ before: string; after: string }> => {
    const before = textOf(file);
    const opened = await runCodeDocument<Doc>(file, before, run);
    const doc = structuredClone(opened.doc) as Doc;
    change(doc);
    const r = writeBackDocument(opened.format, before, opened, doc, "Example");
    if (r.kind !== "ok") assert.fail(r.reason);
    const again = await runCodeDocument<Doc>(file, r.text, run);
    assert.ok(sameDocument(opened.format, again.doc, doc), `the rewritten ${file} declares the edited document:\n${r.text}`);
    return { before, after: r.text };
  };
  const diff = ({ before, after }: { before: string; after: string }) => ({
    added: after.split("\n").filter((l) => !before.split("\n").includes(l)),
    removed: before.split("\n").filter((l) => !after.split("\n").includes(l)),
  });

  test(`Rover.req.${lang}: a new requirement is one new element after the last (one attribute a line: it is long)`, { skip }, async () => {
    const d = diff(await written(`Rover.req.${lang}`, (r) => r.requirements.push({ id: "cost", text: "At most $40 a rover.", method: "analysis", verifiedBy: "../rover/Rover.system.tsx#cost-100" })));
    const lines = py
      ? ["    requirement(", '        id="cost",', '        text="At most $40 a rover.",', '        method="analysis",', '        verified_by="../rover/Rover.system.tsx#cost-100",', "    ),"]
      : rs
        ? ["        requirement()", '            .id("cost")', '            .text("At most $40 a rover.")', '            .method("analysis")', '            .verified_by("../rover/Rover.system.tsx#cost-100"),']
        : ["    <requirement", '      id="cost"', '      text="At most $40 a rover."', '      method="analysis"', '      verifiedBy="../rover/Rover.system.tsx#cost-100"', "    />"];
    assert.deepEqual(d, { added: lines, removed: [] });
  });

  test(`Bench.system.${lang}: a budget's limit is one literal; a load is one new element after the last load`, { skip }, async () => {
    const limit = await written(`Bench.system.${lang}`, (s) => (s.budgets[0].limit = 15));
    assert.equal(limit.after, limit.before.replace(py ? "limit=12" : rs ? ".limit(12)" : "limit={12}", py ? "limit=15" : rs ? ".limit(15)" : "limit={15}"));
    const load = await written(`Bench.system.${lang}`, (s) => s.loads.push({ id: "pump", part: "P1", rail: "+12V", mode: "run", current: 0.4, source: "example value" }));
    const d = diff(load);
    // One new element in the list (Rust writes its attributes as `attr` calls, one a line when the chain is long).
    assert.equal(d.added.filter((l) => /\bload\b/.test(l)).length, 1, `one new load:\n${load.after}`);
    assert.deepEqual(d.removed, []);
    assert.ok(load.after.indexOf('"pump"') > load.after.indexOf('"logic"') && load.after.indexOf('"pump"') < load.after.indexOf('"frame"'), "after the last load, before what follows it");
  });

  test(`Marks.flow.${lang}: a step's minutes is one literal; a new param is one new element in its step`, { skip }, async () => {
    const minutes = await written(`Marks.flow.${lang}`, (f) => (f.steps.find((s: Doc) => s.id === "expose").minutes = 9));
    assert.equal(minutes.after, minutes.before.replace(py ? "minutes=8" : rs ? ".minutes(8)" : "minutes={8}", py ? "minutes=9" : rs ? ".minutes(9)" : "minutes={9}"));
    const added = await written(`Marks.flow.${lang}`, (f) => f.steps.find((s: Doc) => s.id === "softbake").params.push({ name: "ramp", value: 5, unit: "°C/min" }));
    const d = diff(added);
    assert.deepEqual(d.removed, []);
    assert.equal(d.added.length, 1, `one new line:\n${added.after}`);
    assert.ok(added.after.indexOf('"ramp"') > added.after.indexOf("115") && added.after.indexOf('"ramp"') < added.after.indexOf('"expose"'), "inside the softbake step, after its last param");
  });

  test(`Link.interface.${lang}: a pin's signal is one literal; a side's map is one attribute`, { skip }, async () => {
    const signal = await written(`Link.interface.${lang}`, (i) => (i.pins[1].signal = "0V"));
    assert.deepEqual(diff(signal).removed.length, 1);
    assert.ok(signal.after.includes('"0V"') && !signal.after.includes('"GND"'));
    const defines = await written(`Link.interface.${lang}`, (i) => (i.sides[1].defines = { BOARD_ROVER_MAIN: 1, LINK_DEBUG: 0 }));
    assert.equal(diff(defines).removed.length, 1, `the defines' one line:\n${defines.after}`);
    assert.ok(defines.after.includes("LINK_DEBUG"));
  });

  test(`Link.interface.${lang}: the link's channel is one new element`, { skip }, async () => {
    const channel = await written(`Link.interface.${lang}`, (i) => (i.channel = { format: "lines", dir: "duplex", medium: "records", transport: "usb-serial" }));
    const changes = diff(channel);
    assert.equal(changes.added.filter((l) => l.includes("channel") && !/^(from|use) commandagi/.test(l)).length, 1, `one new element:\n${channel.after}`);
    // Python's import names the element it did not use yet; nothing else of the file changes.
    assert.ok(changes.removed.every((l) => /^(from|use) commandagi/.test(l)), `only the import line changes:\n${channel.after}`);
    assert.ok(channel.after.includes("usb-serial"), `the channel is in the file:\n${channel.after}`);
  });
}
