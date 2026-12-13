// AN ARM-DESIGN STUDY AUTHORED IN THE STUDY MODE, FROM A BLANK FILE — the mode's own steps without a browser: the kind
// chooser's answer, then each control of ./ArmDesignStudy.tsx (./arm-design.ts: a varied length, its values, the tool
// point as a second varied field, the workspace, the payload, a criterion, an objective), each written into the code by
// the write-back the mode uses (fabCode) and run again to the same study; then **Run** as the mode runs it (the sweep in
// the page, Rapier, the sink over the folder); then an obstacle (a deep bin around the patch, each of its numbers one
// edit) and **Run** again, which ranks the variants another way; and **Adopt**, which writes the best variant into the
// definition's code as `commandagi study run --adopt` does. The folder is a copy of the shipped example's definition
// (with its base's collision pieces), in memory.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/study/arm-design.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import RAPIER from "@dimforge/rapier3d-compat";
import { closeLanguages, repo, runCode } from "@commandagi/document/code/languages.test-util";
import { runCodeDocument } from "@commandagi/document/code/documents";
import { armChannel, armDesignProblems } from "@commandagi/world/arm-design.js";
import { runArmDesignSweep } from "@commandagi/adapters/arm-design-run.js";
import { fabCode } from "../fab/code";
import { emptyStudy, parseStudy, studyOfKind, type Study } from "./model";
import { addCriterion, addObjective, addObstacle, addVary, adoptVariant, parseValues, setObstacle, setPayload, setVary, setWorkspace } from "./arm-design";
import { studySink } from "./sink";

after(closeLanguages);

const FILE = "Reach.study.tsx";
const PART = "devices/so101-reach/definition.tsx";
const run = async (input: { path: string; source: string; inputs: Record<string, unknown> }) => runCode(input.path, input.source, input.inputs);
const decode = (b: Uint8Array) => new TextDecoder().decode(b);

test("from a blank Reach.study.tsx: each control of the arm-design study is one edit of its code; Run ranks the variants, a bin the arm must reach into ranks them another way, and Adopt writes the best into the definition", { timeout: 300000 }, async () => {
  const files = new Map<string, string | Uint8Array>([[PART, readFileSync(repo(`working/home+user-commandagi+examples/arm-design/${PART}`), "utf8")]]);
  const read = async (p: string) => { const f = files.get(p); return f === undefined ? null : typeof f === "string" ? f : decode(f); };
  const code = fabCode("study", FILE, parseStudy, emptyStudy, run);
  const definition = (await runCodeDocument(PART.split("/").pop()!, (await read(PART))!, run)).doc;
  assert.ok(armChannel(definition), "the example's definition declares a chain");

  // The session loop as StudyEditor runs it: an edit is written back into the text, which then runs to that study.
  let text = "";
  let declared = await code.run(text);
  assert.deepEqual(code.view(declared), emptyStudy(), "a blank file is a study whose kind may still be chosen");
  const edit = async (change: (s: Study) => Study) => {
    const next = change(code.view(declared));
    const w = code.writeBack(text, declared, next);
    if (w.kind !== "ok") assert.fail(w.kind === "refused" ? w.reason : "the write-back changed nothing");
    text = w.text;
    declared = await code.run(text);
    assert.ok(code.same(code.view(declared), next), `the file runs to the edited study:\n${text}`);
    return code.view(declared);
  };

  await edit(() => studyOfKind("arm-design"));
  assert.match(text, /<study kind="arm-design" part="" units="mm-kg-s"/);
  await edit((s) => ({ ...s, part: PART }));
  let s = await edit((x) => addVary(x, definition));
  assert.deepEqual(s.vary, [{ id: "vary-1", joint: "shoulder_lift", axis: "x", values: [-30.3992] }], "a new <vary> starts at the value the definition holds");
  s = await edit((x) => setVary(x, "vary-1", { joint: "elbow_flex" }, definition));
  s = await edit((x) => setVary(x, "vary-1", { values: parseValues("-112.57, -140")! }, definition));
  s = await edit((x) => addVary(x, definition));
  s = await edit((x) => setVary(x, "vary-2", { field: "tip_mm", axis: "z", values: [-98.1274, -110] }, definition));
  assert.deepEqual(s.vary![1], { id: "vary-2", field: "tip_mm", axis: "z", values: [-98.1274, -110] }, "a tip names no joint");
  // The smallest edit: the joint taken away, the field added last.
  assert.match(text, /<vary id="vary-2" axis="z" values=\{\[-98\.1274, -110\]\} field="tip_mm" \/>/);
  // A small workspace keeps the sweep quick; each number is its own edit.
  s = await edit((x) => setWorkspace(x, "min", -50, 0));
  for (const [f, v, i] of [["min", -50, 1], ["min", 40, 2], ["max", 50, 0], ["max", 0, 1], ["max", 80, 2]] as const) s = await edit((x) => setWorkspace(x, f, v, i));
  s = await edit((x) => setWorkspace(x, "step", 50));
  s = await edit((x) => ({ ...x, workspace: { ...x.workspace, down: true } }));
  s = await edit((x) => setPayload(x, "mass", 0.5));
  s = await edit(addCriterion);
  s = await edit(addObjective);
  assert.deepEqual([s.workspace, s.payload, s.criteria, s.objectives], [
    { min: [-50, -50, 40], max: [50, 0, 80], step: 50, down: true },
    { mass: 0.5, gravity: [0, 0, -9.81] },
    [{ id: "criterion-1", quantity: "coverage", limit: 0.9 }],
    [{ quantity: "coverage", goal: "max" }],
  ]);
  assert.deepEqual(armDesignProblems(s, { definition }).filter((c) => c.status === "fail"), [], "the study can run as written");

  // Run, as the mode runs it: the sweep in the page, written through the sink beside the study.
  await (RAPIER as unknown as { init(): Promise<void> }).init();
  const sink = studySink({ writeSibling: async (p, bytes) => void files.set(p, bytes), appendSibling: async (p, bytes) => { const was = files.get(p); const a = typeof was === "string" ? new TextEncoder().encode(was) : (was ?? new Uint8Array()); const b = new Uint8Array(a.length + bytes.length); b.set(a); b.set(bytes, a.length); files.set(p, b); return { size: b.length }; } });
  const seen: string[] = [];
  const r = await runArmDesignSweep(sink, { study: s, studyRef: `../../${FILE}`, name: FILE, definition, principal: "person:p1", replica: "page", rapier: RAPIER, onVariant: (v) => seen.push(v.id) });
  assert.deepEqual(seen, ["v1", "v2", "v3", "v4"], "every combination of the two <vary>s, as each is scored");
  const evidence = JSON.parse((await read(`runs/${r.sweep}/evidence/checks.json`))!);
  assert.deepEqual(evidence.variants.map((v: { id: string }) => v.id), r.ranked.map((v) => v.id), "the ranking the middle shows is the sweep's evidence");
  // The example's definition holds the upper arm the shipped study adopted (-140 mm) and the SO-101's tool.
  const made = evidence.variants.find((v: { values: Record<string, number> }) => v.values["vary-1"] === -140 && v.values["vary-2"] === -98.1274);
  assert.equal(evidence.checks.find((c: { id: string }) => c.id === "as-written").detail, `the definition as written is variant ${made.id} (rank ${made.rank})`);
  // With nothing in the way every variant reaches every point, and the sweep order ranks them.
  assert.deepEqual(r.ranked.map((v) => [v.id, v.scores.coverage]), [["v1", 1], ["v2", 1], ["v3", 1], ["v4", 1]]);
  assert.match(evidence.checks.find((c: { id: string }) => c.id === "collisions").detail, /the base's \d+ pieces \(dynamics\.base_hulls_mm/);

  // An obstacle: the mode's new one stands on the table at the workspace's front edge; each number is its own edit.
  s = await edit(addObstacle);
  assert.deepEqual(s.obstacles, [{ id: "obstacle-1", min: [-25, -75, 0], max: [25, -25, 50] }]);
  for (const [f, v, i] of [["min", -80, 0], ["min", -80, 1], ["max", 80, 0], ["max", 30, 1], ["max", 110, 2]] as const) s = await edit((x) => setObstacle(x, "obstacle-1", f, v, i));
  s = await edit((x) => setObstacle(x, "obstacle-1", "wall", 4));
  assert.match(text, /<obstacle id="obstacle-1" min=\{\[-80, -80, 0\]\} max=\{\[80, 30, 110\]\} wall=\{4\} \/>/);
  assert.deepEqual(armDesignProblems(s, { definition }).filter((c) => c.status === "fail"), [], "the study can still run");
  // The bin is 110 mm deep around a patch 40 to 80 mm up: the gripper meets its walls, and only a longer tool reaches the
  // points near them. The longer upper arm and tool (v4) now rank first and reach all 12; the SO-101's tool (v1, v3) one.
  const binned = await runArmDesignSweep(sink, { study: s, studyRef: `../../${FILE}`, name: FILE, definition, principal: "person:p1", replica: "page", rapier: RAPIER });
  assert.deepEqual(binned.ranked.map((v) => [v.id, v.scores.coverage]), [["v4", 1], ["v2", 0.5], ["v1", 0.1667], ["v3", 0.1667]]);
  assert.ok(binned.ranked.every((v) => (v.scores.met?.["obstacle-1"] ?? 0) === v.scores.collided), "every point a variant lost, it lost to the bin");
  const binEvidence = JSON.parse((await read(`runs/${binned.sweep}/evidence/checks.json`))!);
  assert.equal(binEvidence.best, "v4");
  assert.match(binEvidence.checks.find((c: { id: string }) => c.id === "collisions").detail, /the study's obstacles \(obstacle-1\)/);
  assert.deepEqual([binEvidence.variants[0].scores.met, binEvidence.variants[1].scores.met], [{}, { "obstacle-1": 3 }], "v4 meets nothing; the SO-101's upper arm with the longer tool (v2) meets the bin at three points");

  // Adopt the best: the definition's code changes where the study varies it, and names the sweep.
  const before = (await read(PART))!;
  const best = binned.ranked[0]!;
  const adopted = await adoptVariant({ study: s, values: best.values, sweep: binned.sweep, read, write: async (p, t) => void files.set(p, t), run });
  assert.equal(adopted.file, PART);
  const after = (await read(PART))!;
  assert.equal(adopted.changed, after !== before);
  const doc = (await runCodeDocument("definition.tsx", after, run)).doc;
  const k = armChannel(doc)!.kinematics as { links: { joint: string; origin_mm: number[]; run?: string }[]; tip_mm: number[]; run?: string };
  assert.deepEqual([k.links.find((l) => l.joint === "elbow_flex")!.origin_mm[0], k.tip_mm[2]], [best.values["vary-1"], best.values["vary-2"]]);
  assert.equal(k.run, `../../runs/${binned.sweep}/run.json`, "the tool point's run is the sweep that chose it");
  // The smallest edit: the varied link's line, the kinematics' tip line (its value, when it changed), the stretched
  // body's line, and one line added: the run that chose the tool point, among the kinematics' own lines.
  const was = before.split("\n"), now = after.split("\n");
  const added = now.filter((l) => !was.includes(l)), gone = was.filter((l) => !now.includes(l));
  assert.ok(added.some((l) => l.trim() === `run: "../../runs/${binned.sweep}/run.json",`), added.join("\n"));
  assert.equal(now.length, was.length + 1, "one line is added");
  assert.ok(gone.length <= 3, `only the varied link, the tip and the stretched body change:\n${gone.join("\n")}`);
  // Adopting the same variant again changes nothing.
  assert.equal((await adoptVariant({ study: s, values: best.values, sweep: binned.sweep, read, write: async (p, t) => void files.set(p, t), run })).changed, false);
});
