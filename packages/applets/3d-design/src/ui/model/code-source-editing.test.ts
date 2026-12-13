// WHAT THE EDITOR WRITES, THE SDK READS (docs/operations-and-tools.md § the SDK: the check on read). The SDK refuses a
// `.3d.tsx` whose element does not fit its feature's schema. So every editor action must write an element that fits:
// a file the editor saved and the SDK then refused could not be opened again.
//
// Scenarios × files: each sampled file of the repository is opened as the editor opens it (the sandbox's run →
// `openDeclared`), put into the real editor store, edited by the store's own actions (the op panels' Apply with the
// values a panel opens with, a changed field, a rename, a suppression, a sketch's point, circle and dimension, a
// delete, a body's material and name, a parameter), written back as a save writes it (`writeThreeD`), and run again.
// Two invariants: the SDK reads the written file, and it declares the edited document.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/code-source-editing.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource, gatherImports } from "@commandagi/document/code/runner";
import { PROBE_LIMITS } from "@commandagi/document/code/number-probe";
import { checkParams, initialParams, pickedParams, type PickContext } from "@commandagi/appkit-ui/operations";
import { presentationOrder } from "@commandagi/3d-core/feature-graph";
import { boundDocument } from "@commandagi/3d-core/parameters";
import type { AxisRef, Feature, PlaneRef, ThreeDDocument, TopoRef } from "@commandagi/3d-core/types";
import { featureName, THREED_OPERATIONS } from "../../operations";
import { threeDEditorOperation, type ThreeDEditorContext } from "../../editor-operations";
import { createDocumentStore, type DocumentStore } from "../store/document";
import { followChain, insertCircle, insertLine, insertPoint, nearestPoint } from "./sketch/edit";
import { documentOfGraph, threeDMeaning } from "./code-source";
import { openDeclared, writeThreeD } from "./data-files";
import { codeDocument } from "./code-document";
import type { NumberTrace } from "@commandagi/document/code";

// tsx compiles the kit's .tsx files (outside this package's tsconfig) with the classic JSX runtime.
(globalThis as { React?: typeof React }).React = React;

const REPO = fileURLToPath(new URL("../../../../../../", import.meta.url));

/** The sample: one file per shape the repository's 3D documents have. */
const SAMPLE = [
  "working/home+user-commandagi+examples/mechanical/code/Mounting plate.3d.tsx", // a part: sketches with constraints, a parameter, a body
  "working/home+user-commandagi+examples/mechanical/code/Bracket.3d.tsx", // a part made by a <code> part
  "working/home+user-commandagi+examples/template-library/cad/sensor-mount.3d.tsx", // an assembly: external parts, slots
  "working/home+user-commandagi+examples/template-library/cad/mounting-bracket.3d.tsx", // a template with parameters
  "Demos/Fan rotor.3d.tsx", // lofts on datum planes
  "Demos/Mill race.3d.tsx", // mesh bodies and slots
  "hardware/CommandAGI-Cam-002-battery/cad/Assembly.3d.tsx", // a product's assembly of a JSCAD code part
  "hardware/CommandAGI-Cam-002-battery/cad/Enclosure.3d.tsx", // a product's enclosure
  "hardware/modules/UpperBody-001/cad/Arm.3d.tsx", // a module shared by two products
  "assets/mechanical-transmission/gears/helical-gear/iso-53-helical-gear-m1-z24-beta15.3d.tsx", // a catalog part
  "assets/primitives/Primitive/Rod.3d.tsx", // a primitive
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Cable duct.3d.tsx", // sweep, linear pattern, mirror
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Camera cowl.3d.tsx", // loft, shell, chamfer
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Camera fairing.3d.tsx", // a subdivision body
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Mast clamp.3d.tsx", // a hole
  "tests/workbench/fixtures/drives/user-mock-linus/hardware/Antenna dish.3d.tsx", // a revolve
  "tests/workbench/fixtures/drives/user-mock-linus/sim/Yard A.3d.tsx", // a simulation's scene
  "tests/workbench/fixtures/drives/user-mock-ada/Sketches/Figure study.3d.tsx", // a sculpted mesh
  "working/home+user-commandagi+examples/design-checks/3d/accept-clean.3d.tsx", // an accepted finding and a declared check
  "working/home+user-commandagi+examples/design-checks/3d/holes-clean.3d.tsx", // a permitted finding
];

interface Opened {
  file: string;
  text: string;
  stem: string;
  graph: OpGraph;
  doc: ThreeDDocument;
  files: Record<string, string>;
  read: (p: string) => Promise<Uint8Array | null>;
}

/** Open `file` of the repository, or `text` as if it were that file (beside the files it imports). */
async function open(file: string, text = readFileSync(path.join(REPO, file), "utf8")): Promise<Opened> {
  const abs = path.join(REPO, file);
  const read = async (p: string) => {
    try {
      return new Uint8Array(readFileSync(path.join(path.dirname(abs), p)));
    } catch {
      return null;
    }
  };
  const files = await gatherImports(path.basename(file), text, async (p) => {
    const b = await read(p);
    return b && new TextDecoder().decode(b);
  });
  // As the editor runs it: each number of the file traced to what it sets.
  const graph = runCodeSource({ path: path.basename(file), source: text, inputs: {}, files, trace: true }).graph;
  return { file, files, text, stem: path.basename(file).replace(/\.3d\.tsx$/, ""), graph, doc: await openDeclared(graph, read), read };
}

const sketchesOf = (d: ThreeDDocument) => Object.values(d.features).filter((f): f is Extract<Feature, { type: "sketch" }> => f.type === "sketch");

// Picked values in the shape the editor's pick sources give (declaredOperations.tsx pickContext; a TopoRef as
// model/topology.ts captureFaceRef and captureEdgeRef write it).
const FACE: TopoRef = { kind: "face", signature: { point: [0, 0, 6], normal: [0, 0, 1], area: 1200 }, feature: undefined, label: undefined };
const EDGE: TopoRef = { kind: "edge", signature: { point: [20, 0, 6], length: 30, dir: [0, 1, 0] }, feature: undefined, label: undefined };
function picks(store: DocumentStore): PickContext {
  const doc = () => store.getState().doc;
  const sketch = () => sketchesOf(doc())[0]?.id;
  const one = <T,>(v: T, multiple: boolean) => (multiple ? [v] : v);
  return {
    face: { value: (m) => one(FACE, m) },
    edge: { value: (m) => one(EDGE, m) },
    profile: { value: (m) => (sketch() ? one({ sketch: sketch()! }, m) : undefined) },
    path: { value: (m) => (sketch() ? one({ sketch: sketch()! }, m) : undefined) },
    sweepPath: { value: (m) => (sketch() ? one({ sketch: sketch()! }, m) : undefined) },
    sketch: { value: () => sketch() },
    axis: { value: () => ({ type: "datumAxis", axis: "Y" }) satisfies AxisRef },
    plane: { value: () => ({ type: "datum", plane: "plane_xy" }) satisfies PlaneRef },
    datum: { value: () => "plane_xy" },
    feature: { value: (m) => one(presentationOrder(doc()).find((id) => doc().features[id]?.type !== "sketch") ?? presentationOrder(doc())[0], m) },
    body: { value: (m) => one(Object.keys(doc().bodyMeta ?? {})[0] ?? presentationOrder(doc())[0], m) },
  };
}

/**
 * A write-back may refuse what the code computes or loops over, by name; that is not what this test is about. So may it
 * refuse what a shared helper makes, naming the call and what computes the value (the helpers' own cases are below). A
 * refusal with the schema's sentence ("must be …") is not in this list: an editor action that makes a feature the
 * SDK would refuse fails here. Neither is "not written as an element of the file": an element a helper makes is traced
 * to its call.
 */
const CODE_REFUSAL = /, which sets \d+ values of .*; change all of them in the code|numbers of the file together|no change of them keeps its|is computed by|\(a loop\)|is not written into code yet|order of the feature list|is not an element of|is made by .* called in line|from `.*`, which the file computes|is made inside .* no number of that call sets it/;

/**
 * Save the store's document into the file and read it again with the SDK. → what happened. The file is written when
 * the code can say the edit (else the named refusal is returned), and then it must read, to the edited document.
 */
async function saved(o: Opened, store: DocumentStore, what: string): Promise<"written" | "refused"> {
  const after = store.getState().doc;
  assert.notEqual(threeDMeaning(after), threeDMeaning(o.doc), `${o.file}: ${what} changed the document`);
  const w = writeThreeD(o.text, o.graph, o.doc, after, o.stem);
  if (w.kind === "refused") {
    assert.match(w.reason, CODE_REFUSAL, `${o.file}: ${what} is refused for a reason of the code (${w.reason})`);
    return "refused";
  }
  let graph: OpGraph;
  try {
    graph = runCodeSource({ path: path.basename(o.file), source: w.text, inputs: {}, files: o.files }).graph;
  } catch (e) {
    assert.fail(`${o.file}: after ${what}, the SDK refuses the file the editor wrote: ${e instanceof Error ? e.message : String(e)}`);
  }
  const read = await openDeclared(graph, async (p) => w.files[p] ?? (await o.read(p)));
  assert.equal(threeDMeaning(read), threeDMeaning(after), `${o.file}: after ${what}, the written file declares the edited document`);
  return "written";
}

function storeOf(o: Opened): DocumentStore {
  const store = createDocumentStore();
  store.setState({ doc: structuredClone(o.doc), past: [], future: [], lastTag: null });
  return store;
}

/** One editor action on an opened file; `null`: the file has nothing for it to act on. */
type Action = (store: DocumentStore, o: Opened) => string | null;

const firstNumber = (f: Feature): [string, number] | undefined =>
  Object.entries(f as unknown as Record<string, unknown>).find((e): e is [string, number] => typeof e[1] === "number" && e[1] > 0 && !["scale"].includes(e[0]));
/** A feature the document itself declares (a code part's features are read-only in the editor). */
const own = (d: ThreeDDocument) => presentationOrder(d).map((id) => d.features[id]!).filter((f) => f && !(f as { declaredBy?: string }).declaredBy);

const ACTIONS: Record<string, Action> = {
  "a changed number": (store) => {
    const f = own(store.getState().doc).find((x) => x.type !== "sketch" && firstNumber(x));
    if (!f) return null;
    const [field, value] = firstNumber(f)!;
    // A smaller value of the same kind: a whole number stays whole, and no upper bound is crossed.
    store.getState().updateFeature(f.id, { [field]: Number.isInteger(value) && value > 1 ? value - 1 : value * 0.9 } as Partial<Feature>);
    return `${f.id}.${field}`;
  },
  "a rename and a suppression": (store) => {
    const f = own(store.getState().doc).at(-1);
    if (!f) return null;
    store.getState().updateFeature(f.id, { name: `${f.name} (edited)` } as Partial<Feature>);
    store.getState().toggleSuppress(f.id);
    return f.id;
  },
  "a sketch's point, circle and radius dimension": (store) => {
    const st = store.getState();
    const existing = sketchesOf(st.doc).find((s) => !(s as { declaredBy?: string }).declaredBy);
    if (existing) st.editSketch(existing.id);
    else st.startSketch({ type: "datum", plane: "plane_xy" });
    let circle = "";
    store.getState().updateActiveSketch((s) => void (circle = insertCircle(s, insertPoint(s, 3, 4), 2)));
    assert.equal(store.getState().insertSketchConstraint("radius", [circle], 2), true, "the dimension is added");
    const id = store.getState().activeSketch!;
    store.getState().exitSketch();
    return id;
  },
  "the sketch's op panels and one-click actions on a selected circle": (store) => {
    store.getState().startSketch({ type: "datum", plane: "plane_xz" });
    let circle = "";
    store.getState().updateActiveSketch((s) => void (circle = insertCircle(s, insertPoint(s, 3, 4), 2)));
    const st = () => store.getState();
    const ctx = {
      addFeature: () => "",
      hasBodies: () => true,
      sketchActive: () => true,
      sketchOffset: (p: never) => st().sketchOffset(p),
      sketchMove: (p: never) => st().sketchMove(p),
      sketchPattern: (p: never) => st().sketchPattern(p),
      sketchCircularPattern: (p: never) => st().sketchCircularPattern(p),
    } as unknown as ThreeDEditorContext;
    // Each of the sketch's op panels, applied with the values it opens with (Move as a copy).
    for (const [id, values] of [["sketchMove", { across: 8, copy: true }], ["sketchPattern", {}], ["sketchCircularPattern", {}], ["sketchOffset", {}]] as const) {
      const op = threeDEditorOperation(id)!;
      st().setSketchSelection([circle]);
      const { params, issues } = checkParams(op, { ...initialParams(op, ctx), entities: [circle], ...values });
      assert.deepEqual(issues, [], `${id} opens with values that fit`);
      op.run(params, ctx);
    }
    for (const act of [() => st().sketchMirror("x"), () => st().sketchToggleConstruction()]) {
      st().setSketchSelection([circle]);
      act();
    }
    store.getState().exitSketch();
    return "a new sketch";
  },
  "a new sketch on a picked face": (store) => {
    store.getState().startSketch({ type: "face", ref: FACE });
    store.getState().updateActiveSketch((s) => void insertCircle(s, insertPoint(s, 0, 0), 5));
    store.getState().exitSketch();
    return "face sketch";
  },
  "a deleted feature": (store) => {
    const d = store.getState().doc;
    // The last feature nothing else reads.
    const used = new Set(Object.values(d.features).flatMap((f) => JSON.stringify(f).match(/"[A-Za-z0-9_.\/-]+"/g) ?? []).map((s) => s.slice(1, -1)));
    const f = own(d).reverse().find((x) => !Object.values(d.features).some((y) => y.id !== x.id && JSON.stringify(y).includes(JSON.stringify(x.id))) || !used.has(x.id));
    if (!f) return null;
    store.getState().deleteFeature(f.id);
    return f.id;
  },
  "a body's material and name": (store) => {
    const d = store.getState().doc;
    const body = Object.keys(d.bodyMeta ?? {})[0] ?? own(d).find((f) => f.type !== "sketch")?.id;
    if (!body) return null;
    store.getState().applyMaterialPreset(body, "steel");
    store.getState().renameBody(body, "Edited body");
    return body;
  },
  "a parameter's value": (store) => {
    const p = Object.values(store.getState().doc.parameters ?? {}).find((x) => typeof x.value === "number");
    if (!p) return null;
    store.getState().setParameterValue(p.name, p.value * 2 + 1);
    return p.name;
  },
};

test("every sampled file opens, and each editor action on it writes a file the SDK reads, to the edited document", async () => {
  const outcome: Record<string, Record<string, number>> = {};
  for (const file of SAMPLE) {
    const o = await open(file);
    for (const [name, act] of Object.entries(ACTIONS)) {
      const store = storeOf(o);
      try {
        const on = act(store, o);
        const result = on === null ? "nothing to act on" : store.getState().codeBlocked ? "read-only (a code part)" : await saved(o, store, `${name} (${on})`);
        (outcome[name] ??= {})[result] = (outcome[name]![result] ?? 0) + 1;
      } finally {
        store.dispose();
      }
    }
  }
  // No action is skipped everywhere. Each refusal was checked in `saved` to be one of the code (a helper's output, a
  // loop, a computed value); a refusal for a schema reason fails there. The other outcome is a file with nothing for an
  // action to act on (an assembly has no number of its own to change; half the sample has no parameter).
  for (const [name, counts] of Object.entries(outcome)) {
    assert.ok((counts.written ?? 0) >= 9, `${name} was written into ${counts.written ?? 0} of ${SAMPLE.length} files (${JSON.stringify(counts)})`);
    assert.deepEqual(Object.keys(counts).filter((k) => k !== "written" && k !== "refused" && k !== "nothing to act on"), [], `${name}: ${JSON.stringify(counts)}`);
  }
});

test("every op panel's Apply, with the values the panel opens with, writes an element the SDK reads", async () => {
  const forms = THREED_OPERATIONS.filter((op) => op.form !== false);
  assert.ok(forms.length >= 30, `the form operations (${forms.length})`);
  // A part with sketches (profiles and paths), an assembly, and a file with no sketch at all.
  for (const file of [SAMPLE[0]!, SAMPLE[2]!, SAMPLE[11]!, SAMPLE[10]!]) {
    const o = await open(file);
    const off = new Set<string>();
    for (const op of forms) {
      const store = storeOf(o);
      try {
        const ctx = {
          addFeature: (draft: { type: string }) => {
            const id = `new_${draft.type}`;
            store.getState().addAndRebuild({ ...draft, id, name: featureName(draft.type) } as Feature);
            return id;
          },
          hasBodies: () => true,
        };
        const { params, issues } = checkParams(op, initialParams(op, ctx, pickedParams(op, picks(store))));
        // A panel whose first values do not fit keeps Apply off: nothing is written.
        if (issues.length) {
          off.add(op.id);
          continue;
        }
        op.run(params, ctx);
        assert.equal(await saved(o, store, `Apply of ${op.id}`), "written", `${file}: ${op.id} is written`);
      } finally {
        store.dispose();
      }
    }
    // With a sketch to pick, only Loft (it needs a second section) and a corner relief (it names two edge flanges, which
    // these files have none of) open with Apply off: every other panel was applied.
    if (sketchesOf(o.doc).length) assert.deepEqual([...off], ["loft", "sheetCorner"], file);
  }
});

test("an edit the SDK would refuse on read is refused at the edit, with the SDK's sentence, and nothing is written", async () => {
  const o = await open("tests/workbench/fixtures/drives/user-mock-linus/hardware/Antenna dish.3d.tsx");
  const store = storeOf(o);
  try {
    // More than a full turn: the Properties panel's own bounds are not the schema's, so the write-back holds the line.
    store.getState().updateFeature("dish/revolve", { angle: 3 * Math.PI } as Partial<Feature>);
    const w = writeThreeD(o.text, o.graph, o.doc, store.getState().doc, o.stem);
    assert.deepEqual(w, {
      kind: "refused",
      reason: "Reflector's angle: must be at most 6.283185307179586 (got 9.42477796076938)",
      at: "dish/revolve",
      said: { key: "threeFeatureIssue", values: { name: "Reflector", issue: "angle: must be at most 6.283185307179586 (got 9.42477796076938)" } },
    });
  } finally {
    store.dispose();
  }
});

test("a parameter named like a slot of the document is refused at the edit, not when the file runs", async () => {
  const o = await open("tests/workbench/fixtures/drives/user-mock-linus/hardware/Antenna dish.3d.tsx");
  const after: ThreeDDocument = {
    ...o.doc,
    environment: {} as never,
    parameters: { ...o.doc.parameters, environment: { id: "environment", name: "environment", value: 1, unit: "mm" } as never },
  };
  const w = writeThreeD(o.text, o.graph, o.doc, after, o.stem);
  assert.equal(w.kind, "refused");
  assert.match(w.kind === "refused" ? w.reason : "", /"environment" is both parameter "environment" and the document's environment/);
});

// ── Features a shared helper makes (csg.tsx: every product's CAD builds its parts with it) ──────────────────────────

/** A part made by UpperBody-001's csg.tsx helpers, opened as if it were written beside it. */
const BESIDE_CSG = "hardware/modules/UpperBody-001/cad/Pins.3d.tsx";
const PINS = `import * as C from "./csg.tsx";

const D = 4;
export default () => (
  <part name="Pins">
    {C.features(C.rod(2, [0, 0, 5], 10, 6), "pin", "Pin")}
    {C.features(C.subtract(C.box([0, 20], [0, 20], [0, 4]), C.rod(2, [10, 10, 2], 6, 3.4)), "plate", "Plate")}
    {[1, 2].map((i) => C.features(C.rod(2, [30 + 10 * i, 0, 5], 10, 4), \`pin\${i}\`, \`Pin \${i}\`))}
    {C.features(C.rod(2, [0, 40, 5], 10, D * 2), "computed", "Computed")}
  </part>
);
`;

/** Feature `id`'s `field` set to `value` in the editor's store, and the write-back of that edit. */
function editField(o: Opened, id: string, field: string, value: number) {
  const store = storeOf(o);
  store.getState().updateFeature(id, { [field]: value } as Partial<Feature>);
  return { store, w: writeThreeD(o.text, o.graph, o.doc, store.getState().doc, o.stem) };
}

test("a number of a feature a shared helper makes is written into the literal of the helper's call that sets it", async () => {
  const o = await open(BESIDE_CSG, PINS);
  assert.equal(o.doc.features.pin?.type, "cylinder");
  // csg.tsx's rod takes a diameter and the cylinder's radius is half of it: the radius 3 → 2.5 writes the 6 as 5; the
  // cut of the plate (its second feature) is a rod nested in a subtract, in a call nested in the call that makes it.
  for (const [id, radius, call] of [["pin", 2.5, "C.rod(2, [0, 0, 5], 10, 5)"], ["plate-2", 2, "C.rod(2, [10, 10, 2], 6, 4)"]] as const) {
    const { store, w } = editField(o, id, "radius", radius);
    try {
      assert.equal(w.kind, "ok", `${id}: ${w.kind === "refused" ? w.reason : ""}`);
      const text = w.kind === "ok" ? w.text : "";
      assert.ok(text.includes(call), `${id}: the edit is written into the call (${call})`);
      assert.equal(text.split("\n").filter((l, i) => l !== PINS.split("\n")[i]).length, 1, `${id}: one line of the file changed`);
      // The file runs again and declares the edited document: the radius is the edit's.
      assert.equal(await saved(o, store, `${id}'s radius`), "written");
      const again = await open(BESIDE_CSG, text);
      assert.equal((again.doc.features[id] as { radius?: number }).radius, radius);
    } finally {
      store.dispose();
    }
  }
});

test("a number a helper makes from what the file computes, from a call that runs twice, or inside the helper is refused by name", async () => {
  const pins = await open(BESIDE_CSG, PINS);
  const refusal = (o: Opened, id: string, field: string, value: number) => {
    const { store, w } = editField(o, id, field, value);
    store.dispose();
    assert.equal(w.kind, "refused", `${o.file} ${id}.${field} is refused`);
    return w.kind === "refused" ? w.reason : "";
  };
  // A computed argument: the file's numbers that set it together are named.
  assert.equal(refusal(pins, "computed", "radius", 5), "Computed's radius is set by 2 numbers of the file together: the 4 in line 3, the 2 in line 9; change it in the code");
  // A call in a .map: its literal would change both pins, named.
  assert.equal(refusal(pins, "pin1", "radius", 1), "Pin 1's radius is set by the 4 in line 8, which sets 2 values of Pin 1, Pin 2; change all of them in the code");
  // UpperBody-001's arm: each part's tree is computed in the file's own functions, in a loop over the parts. The rear
  // hub's 7 is written once, in `holdCase`, which three parts call.
  const arm = await open(ARM);
  const hubLine = arm.text.split("\n").findIndex((l) => l.includes("// the rear hub")) + 1;
  assert.ok(hubLine > 0, "the rear hub's line");
  assert.equal(
    refusal(arm, "shoulder_mount-7", "radius", 3),
    `right shoulder mount: cut's radius is set by the 7 in line ${hubLine}, which sets 3 values of right shoulder mount, right upper arm, right wrist; change all of them in the code`,
  );
  // The refusal offers to change all of them, naming the parts (the editor's "change all of them" button).
  const hub = editField(arm, "shoulder_mount-7", "radius", 3);
  hub.store.dispose();
  assert.deepEqual(hub.w.kind === "refused" ? hub.w.choice : null, { kind: "changeAll", parts: ["right shoulder mount", "right upper arm", "right wrist"] });
  // An untraced run (a host's, the cloud's) still refuses it by what computes it.
  const untraced = { ...arm, graph: runCodeSource({ path: "Arm.3d.tsx", source: arm.text, inputs: {}, files: arm.files }).graph };
  const featuresLine = arm.text.split("\n").findIndex((l) => l.includes("els.push(...C.features(C.move(waist, place(b, it.chain, it.solid(), HOME))")) + 1;
  assert.ok(featuresLine > 0, "the line that makes the features");
  assert.match(refusal(untraced, "shoulder_mount-7", "radius", 3), new RegExp(`made by C\\.features \\(line ${featuresLine}\\) from \x60waist, place\\(b, it\\.chain, it\\.solid\\(\\), HOME\\)\x60, which the file computes`));
  // A product whose parts are all made in another file: the edit belongs to that helper's module.
  const battery = await open("hardware/CommandAGI-Cam-002-battery/cad/Enclosure.3d.tsx");
  assert.match(refusal(battery, "shell-4", "radius", 7.5), /made inside printedElements of \.\.\/\.\.\/CommandAGI-Cam-002\/cad\/Printed\.3d\.tsx \(called in line 8\); no number of that call sets it/);
});

// ── Numbers a product's file computes its parts from (Arm.3d.tsx: its own functions, its own loops) ──────────────

// A frozen copy of UpperBody-001's arm and its csg.tsx (functions, loops over tables, numbers many parts share): the
// structures these cases need. A product's redesign changes hardware/, never this file.
const ARM = "packages/applets/3d-design/src/ui/model/fixtures/arm/Arm.3d.tsx";

test("a number of a product's part that one literal of the file alone sets is written into that literal, through the file's own functions", async () => {
  const arm = await open(ARM);
  // The bow's peg: `cyl(2, bowAt, [bowAt[2] - 1.9, bowAt[2]], 2.9)` in `bow.add(…)`, a diameter, through cyl → solid →
  // place → C.features in a loop. Its radius 1.45 → 1.3 writes the 2.9 as 2.6. (The mount's hole for it is a teardrop,
  // made from its diameter in several values, so no one literal sets that radius.)
  const bow = Object.values(arm.doc.features).find((f) => f.id.startsWith("bow-") && (f as { radius?: number }).radius === 1.45)!;
  assert.ok(bow, "the bow's peg");
  const { store, w } = editField(arm, bow.id, "radius", 1.3);
  try {
    assert.equal(w.kind, "ok", w.kind === "refused" ? w.reason : "");
    const text = w.kind === "ok" ? w.text : "";
    const changed = text.split("\n").map((l, i) => [l, arm.text.split("\n")[i]] as const).filter(([a, b]) => a !== b);
    assert.deepEqual(changed.map(([a]) => a.trim()), ["bow.add(outline(bowAt, [bowAt[2], bowAt[2] + 3]), cyl(2, bowAt, [bowAt[2], bowAt[2] + 3], 8), cyl(2, bowAt, [bowAt[2] - 1.9, bowAt[2]], 2.6));"]);
    assert.equal(await saved(arm, store, "the bow peg's radius"), "written");
    const again = await open(ARM, text);
    assert.equal((again.doc.features[bow.id] as { radius?: number }).radius, 1.3);
    assert.deepEqual(changedElsewhere(arm, again, bow.id), [], "the file builds the same elsewhere");
  } finally {
    store.dispose();
  }
});

/** The features and bodies of `after` that differ from `before`'s, but those `edited`. */
function changedElsewhere(before: Opened, after: Opened, edited: string | ((id: string) => boolean)): string[] {
  const ids = new Set([...Object.keys(before.doc.features), ...Object.keys(after.doc.features)]);
  for (const id of ids) if (typeof edited === "string" ? id === edited : edited(id)) ids.delete(id);
  const out = [...ids].filter((id) => JSON.stringify(before.doc.features[id]) !== JSON.stringify(after.doc.features[id]));
  if (JSON.stringify(before.doc.bodyMeta) !== JSON.stringify(after.doc.bodyMeta)) out.push("bodyMeta");
  return out;
}

/** Move feature `id`'s centre to `center` in the editor, save, and open the written file. → the lines that changed. */
async function movedCentre(o: Opened, id: string, center: number[]): Promise<string[]> {
  const store = storeOf(o);
  store.getState().updateFeature(id, { center } as Partial<Feature>);
  const w = writeThreeD(o.text, o.graph, o.doc, store.getState().doc, o.stem);
  try {
    assert.equal(w.kind, "ok", w.kind === "refused" ? w.reason : "");
    const text = w.kind === "ok" ? w.text : "";
    assert.equal(await saved(o, store, `${id}'s centre`), "written");
    const again = await open(o.file, text);
    assert.deepEqual((again.doc.features[id] as { center?: number[] }).center, center, `${id} is where it was moved`);
    assert.deepEqual(changedElsewhere(o, again, id), [], `${o.file}: the file builds the same elsewhere`);
    return text.split("\n").filter((l, i) => l !== o.text.split("\n")[i]).map((l) => l.trim());
  } finally {
    store.dispose();
  }
}

const BASE = "hardware/CommandAGI-DeskAssistant-002/cad/Base.3d.tsx";
const centreOf = (o: Opened, id: string) => (o.doc.features[id] as { center?: number[] } | undefined)?.center ?? [];
type SketchOf = { sketch: { points: Record<string, { x: number; y: number }> } };
const pointOf = (o: Opened, sketch: string, point: string) => { const pt = (o.doc.features[sketch] as unknown as SketchOf).sketch.points[point]!; return [pt.x, pt.y]; };

/** Move point `point` of sketch `id` to `at` in the editor, save, and open the written file. → the lines that changed. */
async function movedPoint(o: Opened, id: string, point: string, at: number[]): Promise<string[]> {
  const store = storeOf(o);
  const was = (o.doc.features[id] as unknown as SketchOf).sketch;
  store.getState().updateFeature(id, { sketch: { ...was, points: { ...was.points, [point]: { ...was.points[point]!, x: at[0]!, y: at[1]! } } } } as unknown as Partial<Feature>);
  const w = writeThreeD(o.text, o.graph, o.doc, store.getState().doc, o.stem);
  try {
    assert.equal(w.kind, "ok", w.kind === "refused" ? w.reason : "");
    const text = w.kind === "ok" ? w.text : "";
    assert.equal(await saved(o, store, `${id}'s ${point}`), "written");
    const again = await open(o.file, text);
    assert.deepEqual(pointOf(again, id, point), at, `${id}'s ${point} is where it was moved`);
    assert.deepEqual(changedElsewhere(o, again, id), [], `${o.file}: the file builds the same elsewhere`);
    return text.split("\n").filter((l, i) => l !== o.text.split("\n")[i]).map((l) => l.trim());
  } finally {
    store.dispose();
  }
}

test("a hole a product's file makes in a loop over its own table is moved by the one number of the table that places it", async () => {
  // The palm's four screw holes: `for (const [u, v] of [[7, 0], [-7, 0], [0, 7], [0, -7]]) palm.cut(fcylW(frame(…), [u, v], …))`.
  // The frame turns the table's v into the arm's x: the first hole moved 1 mm in x writes its v as 1.
  const arm = await open(ARM);
  const [x, y, z] = centreOf(arm, "palm-16");
  assert.ok(x !== undefined, "the palm's first screw hole");
  assert.deepEqual(await movedCentre(arm, "palm-16", [x + 1, y!, z!]), [
    'for (const [u, v] of [[7, 1], [-7, 0], [0, 7], [0, -7]]) palm.cut(fcylW(frame([XA, 0, z0], "-z", "-y", "+x"), [u, v], [4, top + 0.1], 6.5));',
  ]);
  // DeskAssistant-002's base: its top plate's waist screws, `...WAIST.holes.map(([x, y]) => rodZ(x, y, z, 4.2))`, each
  // a circle of a sketch (hardware/modules/CAD-solids/cad/solids.tsx): the circle's centre moved 1 mm in x writes the table's x.
  const base = await open(BASE);
  assert.deepEqual(pointOf(base, "plate-2-sketch", "c"), [-52, 0], "the first waist screw");
  assert.deepEqual(await movedPoint(base, "plate-2-sketch", "c", [-51, 0]), [
    "export const WAIST = { x: [-66, 66], y: [-106, 36], t: 6, holes: [[-51, 0], [52, 0], [-40, -98], [40, -98]] };",
  ]);
});

test("a number that scales a value is refused by name, and the drag of a part other parts' numbers place asks", async () => {
  // A foot's outline is a rounded square round `sx * (d.base.x - d.foot.inset)`: its sketch's first point is that
  // centre less the half width. The sign `-1` moves it 103.7 times as fast as itself: it scales the value and is not
  // its size, so no fraction is written into the sign; the editor names it and the half width that set it together.
  const base = await open(BASE);
  const [x, y] = pointOf(base, "feet-sketch", "p0");
  const s1 = storeOf(base);
  const was = (base.doc.features["feet-sketch"] as unknown as SketchOf).sketch;
  s1.getState().updateFeature("feet-sketch", { sketch: { ...was, points: { ...was.points, p0: { ...was.points.p0!, x: x! + 1, y: y! } } } } as unknown as Partial<Feature>);
  const foot = writeThreeD(base.text, base.graph, base.doc, s1.getState().doc, base.stem);
  s1.dispose();
  assert.equal(foot.kind, "refused");
  assert.match(foot.kind === "refused" ? foot.reason : "", /^feet: profile's point p0's x is set by 2 numbers of the file together: the -1 in line \d+, the 10\.3 in line \d+; change it in the code$/);
  // A part's drag: its body is one of the 38 that the loop's <body> makes.
  const arm = await open(ARM);
  const s2 = storeOf(arm);
  // Its place is set by numbers other parts share (the shoulder's width and height), so no number of its own moves it:
  // the shoulder's half width moves every part of the arm, and the editor asks.
  s2.getState().setBodyTransform("shoulder_mount", { position: [10, 0, 0], quaternion: [0, 0, 0, 1], scale: 1, pivot: [0, 0, 0] });
  const drag = writeThreeD(arm.text, arm.graph, arm.doc, s2.getState().doc, arm.stem);
  s2.dispose();
  const widthLine = arm.text.split("\n").findIndex((l) => l.includes("shoulderHalfWidth: 95,")) + 1;
  assert.match(drag.kind === "refused" ? drag.reason : "", new RegExp(`^body shoulder_mount is placed by the 95 in line ${widthLine}, which places 38 parts: right shoulder mount, `));
  assert.equal(drag.kind === "refused" && drag.choice?.kind === "changeAll" && drag.choice.offset, true, "change all of them, or an offset of this part");
});

// ── Numbers that set values together, numbers several parts share, a part a loop places ────────────────────────────

const MILL = "hardware/CommandAGI-5Axis-001/cad/Mill.3d.tsx";

/** Feature `id` of `o` edited by `patch` in the editor, saved and opened again. → the lines that changed. */
async function edited(o: Opened, id: string, patch: Partial<Feature>): Promise<string[]> {
  const store = storeOf(o);
  store.getState().updateFeature(id, patch);
  const w = writeThreeD(o.text, o.graph, o.doc, store.getState().doc, o.stem);
  try {
    assert.equal(w.kind, "ok", w.kind === "refused" ? w.reason : "");
    const text = w.kind === "ok" ? w.text : "";
    assert.equal(await saved(o, store, `${id}'s ${Object.keys(patch).join(", ")}`), "written");
    const again = await open(o.file, text);
    for (const [k, v] of Object.entries(patch)) assert.deepEqual((again.doc.features[id] as unknown as Record<string, unknown>)[k], v, `${id}'s ${k} is the edit's`);
    assert.deepEqual(changedElsewhere(o, again, id), [], `${o.file}: the file builds the same elsewhere`);
    return text.split("\n").filter((l, i) => l !== o.text.split("\n")[i]).map((l) => l.trim());
  } finally {
    store.dispose();
  }
}

test("numbers that set a value together are solved over their rates: a box's height changes and its centre stays", async () => {
  // A rod's centre is its end plus half its length (csg.tsx): `C.rod(2, [0, 0, 5], 10, 6)`'s 10 sets its height and its
  // centre, its 5 the centre alone. A height of 12 keeps the centre: the 10 becomes 12 and the 5 becomes 6.
  const pins = await open(BESIDE_CSG, PINS);
  assert.deepEqual(await edited(pins, "pin", { height: 12 } as Partial<Feature>), ['{C.features(C.rod(2, [0, 0, 6], 12, 6), "pin", "Pin")}']);
  // 5Axis-001's buttons: `box([e.x[1] - 40, e.x[1] + 30], [e.y[0] - 50, e.y[0]], [600, 800])`. The 600 and the 800 set
  // the box's height and its centre together: 10 mm taller writes both ends; 5 mm up moves both.
  const mill = await open(MILL);
  const box = mill.doc.features.buttons as unknown as { center: number[]; size: number[] };
  assert.deepEqual([box.center, box.size], [[525, -395, 700], [70, 50, 200]], "the buttons' box");
  const line = (z: string, x = "40", c = "30") => `out.push({ name: "buttons", body: "base", group: "parts", mat: "abs", kg: 0.15, solid: union(box([e.x[1] - ${x}, e.x[1] + ${c}], [e.y[0] - 50, e.y[0]], [${z}]), ...[640, 700, 760].map((z) => cylY(e.x[1] - 5, [e.y[0] - 62, e.y[0] - 50], z, 26))) });`;
  assert.deepEqual(await edited(mill, "buttons", { size: [70, 50, 210] } as Partial<Feature>), [line("595, 805")]);
  assert.deepEqual(await edited(mill, "buttons", { center: [525, -395, 705] } as Partial<Feature>), [line("605, 805")]);
  // Its width keeps its centre: the 40 and the 30 of its two ends in x.
  assert.deepEqual(await edited(mill, "buttons", { size: [80, 50, 200] } as Partial<Feature>), [line("600, 800", "45", "35")]);
  // In y only the 50 of `e.y[0] - 50` places the buttons alone (`e.y[0]` places every part on the door's side): no
  // change of it moves the centre and keeps the depth.
  const store = storeOf(mill);
  store.getState().updateFeature("buttons", { center: [525, -394, 700] } as Partial<Feature>);
  const w = writeThreeD(mill.text, mill.graph, mill.doc, store.getState().doc, mill.stem);
  store.dispose();
  assert.equal(w.kind === "refused" ? w.reason : w.kind, "buttons's center y is set by numbers of the file that set only buttons, and no change of them keeps its size y; change it in the code");
  // Two numbers multiplied (`D * 2`) do not add up: an edit is not solved over them.
  const computed = editField(pins, "computed", "radius", 5);
  computed.store.dispose();
  assert.match(computed.w.kind === "refused" ? computed.w.reason : "", /^Computed's radius is set by 2 numbers of the file together/);
});

/** The name of the part feature `id` of `d` belongs to (a feature acts on the body it consumes). */
const partOf = (d: ThreeDDocument, id: string) => {
  const body = (d.features[id] as { consumes?: string[] } | undefined)?.consumes?.[0] ?? id;
  return d.bodyMeta?.[body]?.name ?? body;
};

test("a blank part of calls is drawn with the editor's own tools from nothing: a sketch, the line tool's clicks, an extrude; the file says each step", async () => {
  const blank = `import { part } from "commandagi/design";\n\nexport default part("Blank", () => {});\n`;
  let text = blank;
  const store = createDocumentStore();
  const code = codeDocument({
    fileName: "Blank.3d.tsx",
    read: async () => text,
    write: async (t) => void (text = t),
    evaluate: async (t) => runCodeSource({ path: "Blank.3d.tsx", source: t, inputs: {} }).graph,
    codeRun: async () => {
      throw new Error("the part has no code parts");
    },
    current: () => store.getState().doc,
    show: (doc, clear) => store.getState().showDeclared(doc, clear),
    refused: (reason) => assert.fail(reason),
    failed: (message) => message && assert.fail(message),
  });
  try {
    store.setState({ doc: await code.open() });
    store.setState({ codeSource: { refuse: code.refuse, write: code.write } });
    const sketchNow = () => (store.getState().doc.features[store.getState().activeSketch!] as Extract<Feature, { type: "sketch" }>).sketch;
    const sketchLine = () => text.split("\n").find((l) => l.includes("sketch(\"XY\""))?.trim();

    // The Sketch tool on the XY plane: an empty sketch.
    store.getState().startSketch({ type: "datum", plane: "plane_xy" });
    await code.flush();
    assert.equal(sketchLine(), `const sketch1 = sketch("XY", (s) => s, { name: "Sketch1" });`);
    assert.ok(sketchNow(), "the sketch stays open under the id the file's run gives it");

    // The line tool, as the viewport runs it (Viewport lineClick): a click on a point snaps to it, else puts one there; a
    // line joins it to the chain's last point; the file runs again after each click, and the chain follows its points.
    let chain: string[] = [];
    const click = async (x: number, y: number) => {
      const prev = chain.at(-1) ?? null;
      let target = nearestPoint(sketchNow(), x, y, 1e-6);
      const snapped = target;
      store.getState().updateActiveSketch((s) => {
        target ??= insertPoint(s, x, y);
        if (prev && prev !== target) insertLine(s, prev, target);
      });
      const drawn = sketchNow();
      await code.flush();
      chain = snapped && snapped === chain[0] ? [] : (followChain([...chain, target!], drawn, sketchNow()) ?? assert.fail("the chain's points are in the file's sketch"));
      return sketchLine();
    };
    assert.equal(await click(0, 0), `const sketch1 = sketch("XY", (s) => s.point([0, 0]), { name: "Sketch1" });`);
    assert.equal(await click(40, 0), `const sketch1 = sketch("XY", (s) => s.line([[0, 0], [40, 0]]), { name: "Sketch1" });`);
    assert.equal(await click(40, 20), `const sketch1 = sketch("XY", (s) => s.line([[0, 0], [40, 0], [40, 20]]), { name: "Sketch1" });`);
    await click(0, 20);
    assert.equal(await click(0, 0), `const sketch1 = sketch("XY", (s) => s.polygon([[0, 0], [40, 0], [40, 20], [0, 20]]), { name: "Sketch1" });`);
    store.getState().exitSketch();

    // Extrude, from its op panel with the values it opens with and the sketch picked. Its variable is not `extrude`, the
    // name of the call it makes.
    const op = THREED_OPERATIONS.find((o) => o.id === "extrude")!;
    const ctx = {
      addFeature: (draft: { type: string }) => {
        store.getState().addAndRebuild({ ...draft, id: "new_extrude", name: featureName(draft.type) } as Feature);
        return "new_extrude";
      },
      hasBodies: () => false,
    };
    const { params, issues } = checkParams(op, initialParams(op, ctx, pickedParams(op, picks(store))));
    assert.deepEqual(issues, []);
    op.run(params, ctx);
    await code.flush();
    assert.equal(text, `import { part, sketch, extrude } from "commandagi/design";

export default part("Blank", () => {
  const sketch1 = sketch("XY", (s) => s.polygon([[0, 0], [40, 0], [40, 20], [0, 20]]), { name: "Sketch1" });
  const extrude2 = extrude(sketch1, { distance: ${(params as { distance: number }).distance}, name: "${featureName("extrude")}" });
  return extrude2;
});
`);
    assert.equal(threeDMeaning(store.getState().doc), threeDMeaning(documentOfGraph(runCodeSource({ path: "Blank.3d.tsx", source: text, inputs: {} }).graph)), "the editor shows what the file declares");
  } finally {
    store.dispose();
  }
});

test("a number several parts share is written when the person chooses to change all of them, and an undo writes it back", async () => {
  // UpperBody-001's arm: `holdCase`'s rear hub `7` makes the hub of three parts. The edit asks; the choice writes the 7.
  const arm = await open(ARM);
  const hubLine = arm.text.split("\n").findIndex((l) => l.includes("// the rear hub"));
  const parts = ["right shoulder mount", "right upper arm", "right wrist"];
  let text = arm.text;
  let trace: NumberTrace | undefined;
  const store = storeOf(arm);
  const code = codeDocument({
    fileName: "Arm.3d.tsx",
    read: async () => text,
    write: async (t) => void (text = t),
    // As the editor runs it: traced, the trace given back while only numbers change.
    evaluate: async (t) => {
      const out = runCodeSource({ path: "Arm.3d.tsx", source: t, inputs: {}, files: arm.files, trace: trace ?? true });
      trace = out.trace;
      return out.graph;
    },
    readFile: arm.read,
    codeRun: async () => {
      throw new Error("the arm has no code parts");
    },
    current: () => store.getState().doc,
    show: (doc) => store.setState({ doc }),
    refused: (reason) => assert.fail(reason),
    failed: (message) => message && assert.fail(message),
  });
  try {
    await code.open();
    store.setState({ codeSource: { refuse: code.refuse, choice: code.choice, confirm: code.confirm, write: code.write } });
    store.getState().updateFeature("shoulder_mount-7", { radius: 3 } as Partial<Feature>);
    const blocked = store.getState().codeBlocked;
    assert.match(blocked?.reason ?? "", /which sets 3 values of right shoulder mount, right upper arm, right wrist; change all of them in the code$/);
    assert.deepEqual(blocked?.choice?.parts, parts, "the choice names the parts");
    assert.equal(text, arm.text, "nothing is written before the choice");
    assert.equal(blocked?.choice?.offset, undefined, "a number of a feature offers no offset");
    blocked!.choice!.confirm!();
    await code.flush();
    const changed = text.split("\n").flatMap((l, i) => (l !== arm.text.split("\n")[i] ? [i] : []));
    assert.deepEqual(changed, [hubLine], "the one line of the 7 changed");
    assert.equal(store.getState().codeBlocked, null);
    const again = await open(ARM, text);
    const hubs = Object.keys(again.doc.features).filter((id) => JSON.stringify(again.doc.features[id]) !== JSON.stringify(arm.doc.features[id]));
    assert.deepEqual([...new Set(hubs.map((id) => partOf(again.doc, id)))].sort(), [...parts].sort(), "the parts it sets changed, and no other");
    assert.equal((again.doc.features["shoulder_mount-7"] as { radius?: number }).radius, 3);
    assert.equal((store.getState().doc.features["shoulder_mount-7"] as { radius?: number }).radius, 3, "the editor shows what the file declares");
    assert.deepEqual(changedElsewhere(arm, again, (id) => parts.includes(partOf(again.doc, id))), [], "the file builds the same elsewhere");
    store.getState().undo();
    await code.flush();
    assert.equal(text, arm.text, "an undo writes the 7 back");
  } finally {
    store.dispose();
  }
});

test("a file's numbers are traced at the first edit that needs them, once, and the edit is then made", async () => {
  const mill = await open(MILL);
  const store = storeOf(mill);
  let text = mill.text;
  let trace: NumberTrace | undefined;
  const runs: boolean[] = [];
  const shown: boolean[] = [];
  const code = codeDocument({
    fileName: "Mill.3d.tsx",
    read: async () => text,
    write: async (t) => void (text = t),
    evaluate: async (t, traced) => {
      runs.push(traced);
      // A trace a person notices: its notice shows while it runs.
      if (traced && runs.filter(Boolean).length === 1) await new Promise((r) => setTimeout(r, 500));
      const out = runCodeSource({ path: "Mill.3d.tsx", source: t, inputs: {}, files: mill.files, ...(traced ? { trace: trace ?? true } : {}) });
      trace = out.trace ?? trace;
      return out.graph;
    },
    readFile: mill.read,
    codeRun: async () => {
      throw new Error("the mill has no code parts");
    },
    current: () => store.getState().doc,
    show: (doc) => store.setState({ doc }),
    refused: (reason) => assert.fail(reason),
    failed: (message) => message && assert.fail(message),
    tracing: (on) => shown.push(on),
  });
  try {
    await code.open();
    assert.deepEqual(runs, [false], "opening the file traces nothing");
    store.setState({ codeSource: { undecided: code.undecided, staleEdit: code.staleEdit, refuse: code.refuse, choice: code.choice, confirm: code.confirm, write: code.write } });
    const before = store.getState().doc;
    const drag = (z: number) => store.getState().setBodyTransform("buttons", { position: [0, 0, z], quaternion: [0, 0, 0, 1], scale: 1, pivot: [0, 0, 0] });
    const settled = async () => {
      for (let wait = code.undecided(); wait; wait = code.undecided()) await wait;
      await new Promise((r) => setImmediate(r));
      await code.flush();
    };
    drag(5);
    drag(10);
    assert.equal(store.getState().doc, before, "the edit waits for the trace");
    await settled();
    assert.deepEqual(shown, [true, false]);
    assert.notEqual(text, mill.text, "the last of the edits is written");
    assert.equal(store.getState().codeBlocked, null);
    assert.equal(code.undecided(), null, "traced once");
    // An edit made while the run after a write traces the file again waits for it. The document it was made on has been
    // replaced by what the file declares, so it is not applied, and the person is told.
    const first = text;
    drag(25);
    code.traceProgress(1);
    drag(20);
    await settled();
    assert.notEqual(text, first, "the first edit is written");
    const written = text;
    assert.match(store.getState().codeBlocked?.reason ?? "", /changed outside this editor before the edit was written/);
    store.setState({ codeBlocked: null });
    drag(15);
    await settled();
    assert.notEqual(text, written, "the next edit is written");
    assert.equal(store.getState().codeBlocked, null);
    assert.deepEqual(runs.slice(0, 2), [false, true]);
    assert.ok(runs.slice(1).every(Boolean), "every later run keeps the trace");
  } finally {
    store.dispose();
  }
});

test("a trace made ahead of the edit leaves nothing for the edit to wait for", async () => {
  const mill = await open(MILL);
  const store = storeOf(mill);
  let text = mill.text, trace: NumberTrace | undefined, asked = 0;
  const code = codeDocument({
    fileName: "Mill.3d.tsx",
    read: async () => text,
    write: async (t) => void (text = t),
    evaluate: async (t, traced) => {
      const out = runCodeSource({ path: "Mill.3d.tsx", source: t, inputs: {}, files: mill.files, ...(traced ? { trace: trace ?? true } : {}) });
      trace = out.trace ?? trace;
      return out.graph;
    },
    traceAhead: async () => void asked++,
    readFile: mill.read,
    codeRun: async () => {
      throw new Error("the mill has no code parts");
    },
    current: () => store.getState().doc,
    show: (doc) => store.setState({ doc }),
    refused: (reason) => assert.fail(reason),
    failed: (message) => message && assert.fail(message),
  });
  try {
    await code.open();
    store.setState({ codeSource: { undecided: code.undecided, refuse: code.refuse, choice: code.choice, confirm: code.confirm, write: code.write } });
    code.traceAhead();
    code.traceAhead();
    await code.undecided();
    assert.equal(asked, 1, "one trace ahead");
    await code.flush();
    assert.equal(code.undecided(), null);
    store.getState().setBodyTransform("buttons", { position: [0, 0, 10], quaternion: [0, 0, 0, 1], scale: 1, pivot: [0, 0, 0] });
    await code.flush();
    assert.notEqual(text, mill.text, "the edit is written at once");
  } finally {
    store.dispose();
  }
});

test("an edit that waited for the trace is refused as any edit is, with what the person may choose instead", async () => {
  const arm = await open(ARM);
  const store = storeOf(arm);
  let trace: NumberTrace | undefined;
  const code = codeDocument({
    fileName: "Arm.3d.tsx",
    read: async () => arm.text,
    write: async () => assert.fail("a refused edit writes nothing"),
    evaluate: async (t, traced) => {
      const out = runCodeSource({ path: "Arm.3d.tsx", source: t, inputs: {}, files: arm.files, ...(traced ? { trace: trace ?? true } : {}) });
      trace = out.trace ?? trace;
      return out.graph;
    },
    readFile: arm.read,
    codeRun: async () => {
      throw new Error("the arm has no code parts");
    },
    current: () => store.getState().doc,
    show: (doc) => store.setState({ doc }),
    refused: (reason) => assert.fail(reason),
    failed: (message) => message && assert.fail(message),
  });
  try {
    store.setState({ doc: await code.open() });
    store.setState({ codeSource: { undecided: code.undecided, refuse: code.refuse, choice: code.choice, confirm: code.confirm, write: code.write } });
    // A rebuild writes on the sketches of the document the editor shows; that is no edit.
    for (const f of Object.values(store.getState().doc.features)) if (f.type === "sketch") (f as unknown as { solveStatus: string }).solveStatus = "under";
    store.getState().setBodyTransform("shoulder_mount", { position: [5, 0, 0], quaternion: [0, 0, 0, 1], scale: 1, pivot: [0, 0, 0] });
    assert.equal(store.getState().codeBlocked, null, "nothing is said before the trace");
    await code.undecided();
    await new Promise((r) => setImmediate(r));
    const blocked = store.getState().codeBlocked;
    assert.match(blocked?.reason ?? "", /^body shoulder_mount is placed by the 95 in line \d+, which places 38 parts/);
    assert.ok(blocked?.choice, "the choice is offered");
  } finally {
    store.dispose();
  }
});

test("a part a loop makes is dragged by the numbers that place only its elements", async () => {
  // 5Axis-001's `millElements` writes each part's <body> in a loop (71 parts). The buttons' box and its three buttons
  // are placed in z by their own numbers: a drag of 10 mm up writes each of them.
  const mill = await open(MILL);
  const store = storeOf(mill);
  store.getState().setBodyTransform("buttons", { position: [0, 0, 10], quaternion: [0, 0, 0, 1], scale: 1, pivot: [0, 0, 0] });
  const w = writeThreeD(mill.text, mill.graph, mill.doc, store.getState().doc, mill.stem);
  store.dispose();
  assert.equal(w.kind, "ok", w.kind === "refused" ? w.reason : "");
  const text = w.kind === "ok" ? w.text : "";
  assert.deepEqual(text.split("\n").filter((l, i) => l !== mill.text.split("\n")[i]).map((l) => l.trim()), [
    'out.push({ name: "buttons", body: "base", group: "parts", mat: "abs", kg: 0.15, solid: union(box([e.x[1] - 40, e.x[1] + 30], [e.y[0] - 50, e.y[0]], [610, 810]), ...[650, 710, 770].map((z) => cylY(e.x[1] - 5, [e.y[0] - 62, e.y[0] - 50], z, 26))) });',
  ]);
  const again = await open(MILL, text);
  const mine = (id: string) => partOf(mill.doc, id) === "buttons";
  const ids = Object.keys(mill.doc.features).filter(mine);
  assert.deepEqual(ids, ["buttons", "buttons-2", "buttons-3", "buttons-4"]);
  for (const id of ids) {
    const was = mill.doc.features[id] as unknown as { center: number[] }, now = again.doc.features[id] as unknown as { center: number[] };
    assert.deepEqual({ ...now, center: undefined }, { ...was, center: undefined }, `${id} keeps its size`);
    assert.deepEqual(now.center, [was.center[0], was.center[1], was.center[2]! + 10], `${id} is 10 mm up`);
  }
  assert.deepEqual(changedElsewhere(mill, again, mine), [], "the file builds the same elsewhere");
  assert.equal(again.doc.bodyMeta?.buttons?.transform, undefined, "no transform is written: the part is where its numbers say");
  // DeskAssistant-002's base: the power inlet's two boxes, each `[I.z - 7, I.z + 7]` in z (`I.z` places other parts
  // too). Raised 1 mm, each box keeps its height: the ends' 7s become 6 and 8.
  const base = await open(BASE);
  const s2 = storeOf(base);
  s2.getState().setBodyTransform("inlet", { position: [0, 0, 1], quaternion: [0, 0, 0, 1], scale: 1, pivot: [0, 0, 0] });
  const w2 = writeThreeD(base.text, base.graph, base.doc, s2.getState().doc, base.stem);
  s2.dispose();
  assert.equal(w2.kind, "ok", w2.kind === "refused" ? w2.reason : "");
  const text2 = w2.kind === "ok" ? w2.text : "";
  assert.deepEqual(text2.split("\n").filter((l, i) => l !== base.text.split("\n")[i]).map((l) => l.trim()), [
    "out.inlet = union(box([I.x - 18, I.x + 18], [-Y - 2, -Y], [I.z - 6, I.z + 8]),",
    "box([I.x - 12, I.x + 12], [-Y + d.base.wall, -Y + d.base.wall + 30], [I.z - 6, I.z + 8]));",
  ]);
  const raised = await open(BASE, text2);
  const inlet = (id: string) => partOf(base.doc, id) === "inlet";
  // Each box is a rectangle in a plane at its lower end (hardware/modules/CAD-solids/cad/solids.tsx): the planes rise.
  const planes = Object.keys(base.doc.planes ?? {}).filter((id) => /^inlet(-\d+)?-plane$/.test(id));
  assert.equal(planes.length, 2, "the inlet's two planes");
  for (const id of planes) {
    const origin = (d: ThreeDDocument) => (d.planes?.[id] as unknown as { origin: number[] }).origin;
    const was = origin(base.doc), now = origin(raised.doc);
    assert.deepEqual(now, [was![0], was![1], was![2]! + 1], `${id} is 1 mm up`);
  }
  assert.deepEqual(changedElsewhere(base, raised, inlet), [], "the base builds the same elsewhere");
});

/** Drag body `body` of `o` by `t` in the editor and write it with `choice`. → the write. */
function dragged(o: Opened, body: string, t: { position: number[]; quaternion?: number[]; pivot?: number[] }, choice: { changeAll?: boolean; offset?: boolean } = {}) {
  const store = storeOf(o);
  store.getState().setBodyTransform(body, { position: t.position as [number, number, number], quaternion: (t.quaternion ?? [0, 0, 0, 1]) as [number, number, number, number], scale: 1, pivot: (t.pivot ?? [0, 0, 0]) as [number, number, number] });
  const doc = store.getState().doc;
  store.dispose();
  return writeThreeD(o.text, o.graph, o.doc, doc, o.stem, choice);
}
const changedLines = (o: Opened, text: string) => text.split("\n").filter((l) => !o.text.split("\n").includes(l)).map((l) => l.trim());
const centres = (d: ThreeDDocument, ids: string[]) => ids.map((id) => (d.features[id] as unknown as { center?: number[]; origin?: number[] }).center ?? (d.planes?.[id] as unknown as { origin?: number[] } | undefined)?.origin);

test("a part placed by a number other parts share: the choice changes it for all of them, or moves only that part by an offset", async () => {
  // UpperBody-001's arm at home hangs its upper arm down: the upper arm's length (DEFAULTS.upperArm, 147) places the
  // elbow and every part after it. The forearm dragged 1 mm down is that length 1 mm longer, or the forearm alone.
  const arm = await open(ARM);
  const refused = dragged(arm, "forearm", { position: [0, 0, -1] });
  assert.equal(refused.kind, "refused");
  const reason = refused.kind === "refused" ? refused.reason : "";
  const upperArmLine = arm.text.split("\n").findIndex((l) => l.includes("upperArm: 147,")) + 1;
  assert.match(reason, new RegExp(`^body forearm is placed by the 147 in line ${upperArmLine}, which places \\d+ parts: .*right forearm.*; change all of them in the code$`));
  const choice = refused.kind === "refused" ? refused.choice : undefined;
  assert.equal(choice?.kind, "changeAll");
  assert.equal(choice?.kind === "changeAll" && choice.offset, true, "a local offset is offered too");
  // Change all of them: the one number, and every part it places moves with the forearm (the upper arm grows).
  const all = dragged(arm, "forearm", { position: [0, 0, -1] }, { changeAll: true });
  assert.equal(all.kind, "ok", all.kind === "refused" ? all.reason : "");
  const allText = all.kind === "ok" ? all.text : "";
  assert.deepEqual(changedLines(arm, allText), [arm.text.split("\n")[upperArmLine - 1]!.trim().replace("upperArm: 147,", "upperArm: 148,")]);
  const longer = await open(ARM, allText);
  const forearm = (d: ThreeDDocument) => Object.keys(d.features).filter((id) => partOf(d, id) === "right forearm");
  for (const id of forearm(arm.doc)) {
    const [was, now] = [centres(arm.doc, [id])[0], centres(longer.doc, [id])[0]];
    if (was) assert.deepEqual(now, [was[0], was[1], Number((was[2]! - 1).toFixed(6))], `${id} is 1 mm down`);
  }
  // (A sketch is drawn for a part: the part it makes is named.)
  const moved = [...new Set(changedElsewhere(arm, longer, () => false).filter((id) => id !== "bodyMeta" && longer.doc.features[id]?.type !== "sketch").map((id) => partOf(longer.doc, id)))].sort();
  assert.deepEqual(moved, [...(choice?.parts ?? [])].sort(), "the parts the choice names are the parts that changed");
  // Only this part: an offset table in the file's style, and the call that makes the parts takes each through it.
  const one = dragged(arm, "forearm", { position: [0, 0, -1] }, { offset: true });
  assert.equal(one.kind, "ok", one.kind === "refused" ? one.reason : "");
  const oneText = one.kind === "ok" ? one.text : "";
  assert.deepEqual(changedLines(arm, oneText), [
    "// Parts moved from where the file's numbers place them, by body: an offset in mm each (the 3D editor writes a drag here).",
    "const MOVED = { forearm: [0, 0, -1] };",
    "const moved = (id, tree) => (MOVED[id] ? C.move(MOVED[id], tree) : tree);",
    "",
    "els.push(...C.features(moved(id, C.move(waist, place(b, it.chain, it.solid(), HOME))), id, name));",
  ].filter((l, i, all) => all.indexOf(l) === i && (l || !arm.text.split("\n").includes(""))));
  const offset = await open(ARM, oneText);
  for (const id of forearm(arm.doc)) {
    const [was, now] = [centres(arm.doc, [id])[0], centres(offset.doc, [id])[0]];
    if (was) assert.deepEqual(now, [was[0], was[1], Number((was[2]! - 1).toFixed(6))], `${id} is 1 mm down`);
  }
  assert.deepEqual(changedElsewhere(arm, offset, (id) => partOf(arm.doc, id) === "right forearm" || id.startsWith("forearm")), [], "only the forearm moved");
  // Dragged again, its row adds the move, and the trace now finds the row as the forearm's own number.
  const again = dragged(offset, "forearm", { position: [2, 0, 0] });
  assert.equal(again.kind, "ok", again.kind === "refused" ? again.reason : "");
  assert.ok((again.kind === "ok" ? again.text : "").includes("const MOVED = { forearm: [2, 0, -1] };"));
});

const FAN_FILE = "hardware/modules/UpperBody-001/cad/Fan.3d.tsx";
// A fan's blades, made in a loop and each turned about z by its own angle in degrees after a phase they all share
// (beside UpperBody-001's csg.tsx, as a product's file is).
const FAN = `import * as C from "./csg.tsx";

// A fan: three blades on a hub, each turned about z by its angle in degrees, after the phase they all share.
const PHASE = 15;
const BLADES = [["a", 0], ["b", 120], ["c", 240]];
const rad = (deg) => (deg * Math.PI) / 180;
const blade = (deg) => C.turn(2, rad(PHASE + deg), [0, 0, 0], C.union(C.rod(0, [30, 0, 5], 40, 6), C.rod(2, [50, 0, 5], 10, 4)));
export default () => (
  <part name="Fan">
    {C.features(C.move([0, 0, 5], C.rod(2, [0, 0, 0], 10, 24)), "hub", "Hub")}
    {BLADES.map(([id, deg]) => [...C.features(blade(deg), id, \`blade \${id}\`), <body key={id} id={id} name={\`blade \${id}\`} />])}
  </part>
);
`;

/** `v` turned by `deg` degrees about z through `at`. */
const turnedZ = (v: number[], deg: number, at = [0, 0, 0]) => {
  const a = (deg * Math.PI) / 180, [x, y] = [v[0]! - at[0]!, v[1]! - at[1]!];
  return [at[0]! + x * Math.cos(a) - y * Math.sin(a), at[1]! + x * Math.sin(a) + y * Math.cos(a), v[2]!].map((c) => Math.round(c * 1e6) / 1e6 || 0);
};
const zTurn = (deg: number) => [0, 0, Math.sin((deg * Math.PI) / 360), Math.cos((deg * Math.PI) / 360)];

test("a part a loop makes, turned in the editor, is written as its own angle in degrees; the rest of the turn, as its offset", async () => {
  const fan = await open(FAN_FILE, FAN);
  const blade = (d: ThreeDDocument, id: string) => d.features[id] as unknown as { center: number[]; axis: number[] };
  // Blade b turned 10° about the hub's axis: its angle, not the phase all three share, is the edit.
  const w = dragged(fan, "b", { position: [0, 0, 0], quaternion: zTurn(10) });
  assert.equal(w.kind, "ok", w.kind === "refused" ? w.reason : "");
  const text = w.kind === "ok" ? w.text : "";
  assert.deepEqual(changedLines(fan, text), ['const BLADES = [["a", 0], ["b", 130], ["c", 240]];']);
  const turned = await open(FAN_FILE, text);
  // (csg.tsx rounds an axis to 1e-6 before it places a rod's end by it: 1e-6 of its 40 mm.)
  const near = (a: number[], b: number[]) => a.every((x, k) => Math.abs(x - b[k]!) <= 5e-5);
  for (const id of ["b", "b-2"]) {
    assert.ok(near(blade(turned.doc, id).center, turnedZ(blade(fan.doc, id).center, 10)), `${id}'s centre turned 10°`);
    assert.ok(near(blade(turned.doc, id).axis, turnedZ(blade(fan.doc, id).axis, 10)), `${id}'s axis turned 10°`);
  }
  assert.deepEqual(changedElsewhere(fan, turned, (id) => /^b(-|$)/.test(id)), [], "the other blades stay");
  // Turned about its own middle, the blade turns by its angle about the hub and the rest is a move no number of its
  // own makes: refused, with its offset offered; chosen, the offset is written beside the angle.
  const pivot = blade(fan.doc, "b").center;
  const about = dragged(fan, "b", { position: pivot, pivot, quaternion: zTurn(-20) });
  assert.match(about.kind === "refused" ? about.reason : about.kind, /^body b turns about the axis through \(0, 0, 0\) that the 120 in line 5 turns it about, and no number of the file moves it by the rest of this turn; turn it about that axis, or change it in the code$/);
  assert.deepEqual(about.kind === "refused" ? about.choice : null, { kind: "offset", parts: [] });
  const offset = dragged(fan, "b", { position: pivot, pivot, quaternion: zTurn(-20) }, { offset: true });
  assert.equal(offset.kind, "ok", offset.kind === "refused" ? offset.reason : "");
  const offText = offset.kind === "ok" ? offset.text : "";
  assert.ok(offText.includes('const BLADES = [["a", 0], ["b", 100], ["c", 240]];'), offText);
  assert.ok(offText.includes("C.features(moved(id, blade(deg)), id, `blade ${id}`)"), offText);
  const placed = await open(FAN_FILE, offText);
  for (const id of ["b", "b-2"]) {
    assert.ok(near(blade(placed.doc, id).center, turnedZ(blade(fan.doc, id).center, -20, pivot)), `${id} turned -20° about the blade's middle: ${blade(placed.doc, id).center}`);
    assert.ok(near(blade(placed.doc, id).axis, turnedZ(blade(fan.doc, id).axis, -20)), `${id}'s axis turned -20°`);
  }
  assert.deepEqual(changedElsewhere(fan, placed, (id) => /^b(-|$)/.test(id)), [], "the other blades stay");
  // A turn about another axis than the one the file turns the blade about is refused by name.
  const tilted = dragged(fan, "b", { position: [0, 0, 0], quaternion: [Math.sin(Math.PI / 36), 0, 0, Math.cos(Math.PI / 36)] });
  assert.equal(tilted.kind === "refused" ? tilted.reason : tilted.kind, "body b is turned by no angle of the file that turns all of it about that axis; turn it in the code");
});

test("the trace of a product's numbers stays within its bounds, and a run given it back after an edit of a number does not trace again", async () => {
  const times: Record<string, number> = {};
  const probe: Record<string, { cpuMs: number; runs: number }> = {};
  // An edit of one number of each: the bow peg's diameter; the count of J1's terminals.
  const edits: [string, string, string][] = [
    ["hardware/modules/UpperBody-001/cad/Arm.3d.tsx", "bowAt[2]], 2.9));", "bowAt[2]], 2.5));"],
    ["hardware/CommandAGI-DeskAssistant-002/cad/DeskAssistant.3d.tsx", "qty={8}", "qty={9}"],
  ];
  for (const [file, from, to] of edits) {
    const o = await open(file);
    const input = { path: path.basename(file), source: o.text, inputs: {}, files: o.files };
    const t = performance.now();
    const out = runCodeSource({ ...input, trace: true });
    times[path.basename(file)] = Math.round(performance.now() - t);
    assert.ok(out.trace, `${file} is traced within ${PROBE_LIMITS.maxRuns} runs and ${PROBE_LIMITS.maxMs} ms`);
    assert.ok(out.trace!.numbers.ms <= PROBE_LIMITS.maxMs);
    probe[path.basename(file)] = { cpuMs: out.trace!.numbers.ms, runs: out.trace!.numbers.runs };
    const edited = o.text.replace(from, to);
    assert.notEqual(edited, o.text);
    const t2 = performance.now();
    const again = runCodeSource({ ...input, source: edited, trace: out.trace });
    const reused = performance.now() - t2;
    assert.equal(again.trace?.numbers, out.trace!.numbers, `${file}: the trace is given back`);
    assert.ok(reused < times[path.basename(file)]! / 2, `${file}: a run with the trace given back takes ${Math.round(reused)} ms`);
  }
  console.log(`a traced run: ${JSON.stringify(times)} ms; the probe: ${JSON.stringify(probe)}`);
});

test("an edit of a field a parameter binds sets the parameter, in the store and in the code, so every feature it binds follows", async () => {
  const o = await open("working/home+user-commandagi+examples/mechanical/code/Mounting plate.3d.tsx");
  const store = storeOf(o);
  try {
    assert.deepEqual(o.doc.parameters.thickness?.bindings, [{ target: "extrude1", field: "distance" }]);
    // The inspector's commit of extrude1's distance, which `thickness` drives. Before the fix the rebuild applied
    // the parameter over it and the part kept the parameter's 6.
    store.getState().updateFeature("extrude1", { distance: 9 } as Partial<Feature>);
    const after = store.getState().doc;
    assert.equal(after.parameters.thickness?.value, 9, "the parameter holds the edit");
    assert.equal((boundDocument(after).features.extrude1 as unknown as { distance: number }).distance, 9, "the bound document builds with it");
    assert.equal(store.getState().past.length, 1, "one edit, one undo step");
    assert.equal(await saved(o, store, "an edit of a bound field"), "written");
    const w = writeThreeD(o.text, o.graph, o.doc, after, o.stem);
    assert.equal(w.kind, "ok");
    if (w.kind === "ok") assert.match(w.text, /<parameter name="thickness" value=\{9\}/, "the parameter's value is written into the code");
    // A field no parameter binds is written as before.
    store.getState().updateFeature("fillet1", { radius: 2.5 } as Partial<Feature>);
    assert.equal(store.getState().doc.parameters.thickness?.value, 9);
  } finally {
    store.dispose();
  }
});

test("the line tool's chain follows its points when the solve moved one a little and the file's run named them again", async () => {
  const { emptySketch } = await import("@commandagi/3d-core/sketch/types");
  // The editor's sketch: AutoConstrain held b–c upright, so its solve moved c 0.04 mm. The file holds c as drawn, and its
  // run names every point again.
  const before = emptySketch();
  insertPoint(before, -22.26, 19.9, "a");
  insertPoint(before, 22.26, 19.9, "b");
  insertPoint(before, 22.26, -19.86, "c");
  const after = emptySketch();
  insertPoint(after, -22.26, 19.9, "p0");
  insertPoint(after, 22.26, 19.9, "p1");
  insertPoint(after, 22.2146, -19.86, "p2");
  assert.deepEqual(followChain(["a", "b", "c"], before, after), ["p0", "p1", "p2"]);
  // A point far from where it was is no longer the chain's.
  after.points.p2!.x = 0;
  assert.equal(followChain(["a", "b", "c"], before, after), null);
});
