// A step-response study's <tune> bounds, edited as the study mode's panel edits them: the panel's pure step
// (setTuneBound, addTuneBounds) and the code's write-back (the one the study mode uses, fabCode). Each edit is the
// smallest change in the file, and the rewritten file runs to the edited study.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/study/tune-bounds.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeLanguages, runCode } from "@commandagi/document/code/languages.test-util";
import { addTuneBounds, setTuneBound, stepResponseProblems, tuneStep } from "@commandagi/world/studies.js";
import { fabCode } from "../fab/code";
import { emptyStudy, parseStudy, type Study } from "./model";

after(closeLanguages);

const FILE = "Pan.study.tsx";
const TEXT = `export default () => (
  <study kind="step-response" part="cell/world.tsx#arm" units="rad-s">
    <step id="pan" joint="shoulder_pan" from={0} to={0.2} />
    <tune joint="shoulder_pan" kp={[5, 40]} kv={[0.1, 1.2]} />
    <response duration={1} />
    <criterion id="overshoot" quantity="overshoot" limit={5} />
  </study>
);
`;
const code = fabCode("study", FILE, parseStudy, emptyStudy, async (input) => runCode(input.path, input.source, input.inputs));

async function edit(change: (d: Study) => Study): Promise<string> {
  const before = await code.run(TEXT);
  const next = change(code.view(before));
  const w = code.writeBack(TEXT, before, next);
  if (w.kind !== "ok") assert.fail(w.reason);
  assert.ok(code.same(code.view(await code.run(w.text)), next), `the rewritten file runs to the edited study:\n${w.text}`);
  return w.text;
}

test("a bound edited in the panel is the smallest change in the study's code, and the file runs to the edited study", async () => {
  const raised = await edit((d) => ({ ...d, tune: setTuneBound(d.tune, "shoulder_pan", "kp", 1, 60)! }));
  assert.equal(raised, TEXT.replace("kp={[5, 40]}", "kp={[5, 60]}"));
  const lowered = await edit((d) => ({ ...d, tune: setTuneBound(d.tune, "shoulder_pan", "kv", 0, 0)! }));
  assert.equal(lowered, TEXT.replace("kv={[0.1, 1.2]}", "kv={[0, 1.2]}"));
});

test("a tune added and removed in the panel is written into the code and out of it", async () => {
  const added = await edit((d) => ({ ...d, tune: addTuneBounds(d.tune?.filter((t) => t.joint !== "shoulder_pan"), "shoulder_lift", { kp: 12, kv: 0.6 }) }));
  assert.match(added, /<tune joint="shoulder_lift" kp=\{\[3, 48\]\} kv=\{\[0, 2\.4\]\} \/>/);
  assert.doesNotMatch(added, /joint="shoulder_pan" kp/);
  const gone = await edit((d) => ({ ...d, tune: [] }));
  assert.doesNotMatch(gone, /<tune/);
});

test("a bound the planner would refuse is not taken, and what is taken passes the study's own check", () => {
  const tune = [{ joint: "j", kp: [5, 40] as [number, number], kv: [0.1, 1.2] as [number, number] }];
  assert.equal(setTuneBound(tune, "j", "kp", 0, 40), null, "low not below high");
  assert.equal(setTuneBound(tune, "j", "kp", 0, 0), null, "kp above 0");
  assert.equal(setTuneBound(tune, "j", "kv", 0, -1), null, "kv at least 0");
  assert.equal(setTuneBound(tune, "other", "kp", 0, 1), null, "no such tune");
  assert.equal(setTuneBound(tune, "j", "kp", 1, Number.NaN), null, "not a number");
  const next = setTuneBound(tune, "j", "kv", 1, 2)!;
  assert.deepEqual(next[0]!.kv, [0.1, 2]);
  assert.deepEqual(tune[0]!.kv, [0.1, 1.2], "the list given is not changed");
  assert.equal(tuneStep([5, 40], "kp"), 1.682, "five values, evenly in the logarithm");
  assert.equal(tuneStep([0, 1.2], "kv"), 0.3);
  assert.equal(tuneStep([2, 1], "kp"), null);
  const problems = stepResponseProblems({ kind: "step-response", part: "x", steps: [], tune: next });
  assert.ok(!JSON.stringify(problems).includes("tune of j: kv is"), "the bound the panel took is a valid one");
});
