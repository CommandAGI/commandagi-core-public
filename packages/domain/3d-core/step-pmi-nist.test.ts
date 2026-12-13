// The NIST MBE PMI test models (fixtures/step-pmi/nist, public domain; README there) read as annotations and written
// back as AP242 semantic PMI: each file's PMI graph (./step-pmi-graph.ts) is what the annotations write. Written into
// the file they came from, every root of its graph is there twice. Through the kernel's export and the `.3d.tsx` code:
// packages/applets/3d-design/eval/scripts/step-pmi-nist.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Annotation } from "./annotations";
import { readStepPmi, writeStepPmi } from "./step-pmi";
import { pmiGraph } from "./step-pmi-graph";

const nist = (name: string) => readFileSync(fileURLToPath(new URL(`./fixtures/step-pmi/nist/${name}`, import.meta.url)), "utf8");
const FILES = ["nist_ctc_01_asme1_ap242-e1.stp", "nist_ctc_03_asme1_ap242-e2.stp", "nist_ctc_05_asme1_ap242-e1.stp"];

/** The roots of `before` that its PMI written into it again does not hold twice, and the roots it holds that are new. */
function notDoubled(before: string[], after: string[]) {
  const count = new Map<string, number>();
  for (const n of after) count.set(n, (count.get(n) ?? 0) + 1);
  const missing = before.filter((n) => {
    const c = count.get(n) ?? 0;
    count.set(n, Math.max(0, c - 2));
    return c < 2;
  });
  return { missing, extra: [...count].flatMap(([n, c]) => Array<string>(c).fill(n)) };
}

for (const file of FILES)
  test(`${file}: its semantic PMI reads whole, and written back states the same`, () => {
    const text = nist(file);
    const read = readStepPmi(text);
    assert.deepEqual(read.unread, []);
    const before = pmiGraph(text);
    assert.ok(before.nodes.length > 15, `${before.nodes.length} roots`);
    const out = writeStepPmi(text, { annotations: read.annotations });
    assert.deepEqual(out.unplaced, []);
    const diff = notDoubled(before.nodes, pmiGraph(out.text).nodes);
    assert.deepEqual(diff, { missing: [], extra: [] });
  });

test("what CTC 01 states, as annotations", () => {
  const { annotations } = readStepPmi(nist("nist_ctc_01_asme1_ap242-e1.stp"));
  const of = <T extends Annotation["type"]>(t: T) => annotations.filter((a): a is Extract<Annotation, { type: T }> => a.type === t);
  // Datum B: a bore of two half-cylinders, one datum feature on both faces.
  const b = of("datumFeature").find((d) => d.letter === "B")!;
  assert.equal(b.anchor.type === "group" && b.anchor.items?.length, 2);
  // The 60° ±0.5° angle between two faces.
  const angle = of("angularDimension")[0]!;
  assert.ok(Math.abs(angle.value! - Math.PI / 3) < 1e-9 && Math.abs(angle.tolerance!.upper! - (0.5 * Math.PI) / 180) < 1e-9);
  // A profile of a surface all around a hexagon, to datum A.
  const around = of("featureControlFrame").find((f) => f.anchor.type === "group" && f.anchor.kind === "allAround")!;
  assert.equal(around.characteristic, "profileSurface");
  assert.deepEqual(around.datums, [{ letter: "A" }]);
  // A Ø35 stated by its limits.
  assert.ok(of("radialDimension").some((r) => r.limits && r.value === 17.5 && r.tolerance?.upper === 0.2 && r.tolerance.lower === -0.2));
  // A note on an edge.
  assert.ok(of("note").some((n) => n.anchor.type === "topo" && n.anchor.ref.kind === "edge"));
});

test("CTC 05's common datum reads as A-B, and its placed datum targets as their shapes", () => {
  const { annotations } = readStepPmi(nist("nist_ctc_05_asme1_ap242-e1.stp"));
  assert.ok(annotations.some((a) => a.type === "featureControlFrame" && a.characteristic === "circularRunout" && a.datums?.[0]?.letter === "A-B"));
  const placed = annotations.filter((a): a is Extract<Annotation, { type: "datumTarget" }> => a.type === "datumTarget" && !!a.placed);
  assert.ok(placed.length > 0 && placed.every((t) => t.placed!.shape.length > 0));
});

test("a construct the reader does not read is named, and the rest is read", () => {
  // CTC 01 with one feature of a position tolerance made a continuous feature (AP242 CONTINUOUS_SHAPE_ASPECT).
  const text = nist("nist_ctc_01_asme1_ap242-e1.stp");
  const altered = text.replace("#235=COMPOSITE_SHAPE_ASPECT(", "#235=CONTINUOUS_SHAPE_ASPECT(");
  assert.notEqual(altered, text);
  const whole = readStepPmi(text);
  const read = readStepPmi(altered);
  assert.deepEqual(read.unread, ["#235 CONTINUOUS_SHAPE_ASPECT: a continuous feature is not read"]);
  assert.deepEqual(read.annotations.map((a) => a.id), whole.annotations.map((a) => a.id).filter((id) => id !== "Position.1"));
});
