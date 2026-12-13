// CODE PARTS IN A 3D DOCUMENT (docs/wave-h.md §3), against the shipped examples in examples/mechanical/code:
// opening a part runs each code feature's file (in-process here; a worker in the editor) and puts what it
// declares in the code feature's place; a save writes the code feature back and nothing the file declared,
// and refuses an edit to a declared feature, naming the file.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/code-parts.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { createCodeRun } from "@commandagi/document/code";
import { wire } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { closeLanguages, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { threeDCode } from "./data-files";
import { documentOfGraph, emptyThreeD } from "./code-source";
import { codeBlockGraph, declaredChanges, expandPartCode, partForSave, withCodeInputs, writeDeclaredThreeD } from "./code-parts";
import { featureDocToOpGraph } from "./opgraph-projection";
import { threeDFromGraph } from "@commandagi/3d-core/graph-body";
import type { BoxFeature, CylinderFeature, Feature } from "@commandagi/3d-core/types";

const dir = fileURLToPath(new URL("../../../../../../working/home+user-commandagi+examples/mechanical/code/", import.meta.url));
const run = createCodeRun({
  read: (p) => readFile(path.join(dir, p), "utf8").catch(() => null),
  execute: async (input) => runCodeSource(input),
});
const graphOf = (name: string, source: string) => runCodeSource({ path: name, source, inputs: {} }).graph;
const open = async (name: string) => documentOfGraph(graphOf(name, await readFile(path.join(dir, name), "utf8")));

test("Bracket.3d.tsx: the SDK file's plate, upstand and six holes take the code feature's place", async () => {
  const stored = await open("Bracket.3d.tsx");
  assert.deepEqual(Object.keys(stored.features), ["bracket"]);
  const { doc, errors } = await expandPartCode(stored, run);
  assert.deepEqual(errors, {});
  const features = Object.values(doc.features);
  assert.deepEqual(
    features.map((f) => f.type).sort(),
    ["box", "box", "cylinder", "cylinder", "cylinder", "cylinder", "cylinder", "cylinder"],
  );
  assert.ok(features.every((f) => f.declaredBy?.id === "bracket" && f.declaredBy.source === "bracket.part.ts"));
  // The file's result (its last hole) has the code feature's id, so a feature that consumes the part follows it.
  const result = doc.features.bracket as CylinderFeature;
  assert.equal(result.name, "Mount hole 2");
  assert.equal(result.operation, "cut");
  const plate = features.find((f) => f.name === "Plate") as BoxFeature;
  assert.deepEqual(plate.size, [60, 40, 4]);
  const upstand = features.find((f) => f.name === "Upstand") as BoxFeature;
  assert.equal(upstand.operation, "add");
  assert.deepEqual(upstand.consumes, [plate.id]);
});

test("the code feature's inputs reach the file", async () => {
  const stored = await open("Bracket.3d.tsx");
  const wide = { ...stored, features: { bracket: { ...stored.features.bracket!, inputs: { width: 90 } } as Feature } };
  const { doc } = await expandPartCode(wide, run);
  const plate = Object.values(doc.features).find((f) => f.name === "Plate") as BoxFeature;
  assert.deepEqual(plate.size, [90, 40, 4]);
});

test("Spacer.3d.tsx: a JSCAD file declares a box and three cuts", async () => {
  const { doc, errors } = await expandPartCode(await open("Spacer.3d.tsx"), run);
  assert.deepEqual(errors, {});
  const features = Object.values(doc.features);
  assert.deepEqual(features.map((f) => [f.type, (f as BoxFeature).operation]), [
    ["box", "new"],
    ["cylinder", "cut"],
    ["cylinder", "cut"],
    ["cylinder", "cut"],
  ]);
  assert.deepEqual((features[0] as BoxFeature).size, [24, 24, 10]);
});

test("a save writes the code feature and nothing its file declared; an edit to a declared feature is refused", async () => {
  const stored = await open("Bracket.3d.tsx");
  const { doc } = await expandPartCode(stored, run);
  assert.deepEqual(partForSave(doc).features, stored.features);
  const back = await open("Bracket.3d.tsx");
  const code = threeDCode(partForSave(doc), "Bracket");
  if (code.kind !== "ok") assert.fail(code.reason);
  assert.deepEqual(threeDFromGraph(graphOf("Bracket.3d.tsx", code.text)).features, back.features);
  assert.deepEqual(graphOf("Bracket.3d.tsx", code.text).nodes.bracket!.inputs, { source: "bracket.part.ts", width: 60 }, "the file names the code node, with its inputs as ports");

  const plate = Object.values(doc.features).find((f) => f.name === "Plate") as BoxFeature;
  const edited = { ...doc, features: { ...doc.features, [plate.id]: { ...plate, size: [70, 40, 4] } as Feature } };
  assert.throws(() => partForSave(edited), /Plate \(bracket\.part\.ts\): declared by code and changed here/);
});

test("an edit to a declared feature is blocked where it is made; deleting the whole part or re-running it is not such an edit", async () => {
  const { doc } = await expandPartCode(await open("Bracket.3d.tsx"), run);
  const plate = Object.values(doc.features).find((f) => f.name === "Plate") as BoxFeature;
  const resized = { ...doc, features: { ...doc.features, [plate.id]: { ...plate, size: [70, 40, 4] } as Feature } };
  assert.deepEqual(declaredChanges(doc, resized), { names: ["Plate"], sources: ["bracket.part.ts"] });
  const { [plate.id]: _gone, ...withoutPlate } = doc.features;
  assert.deepEqual(declaredChanges(doc, { ...doc, features: withoutPlate }).names, ["Plate"], "deleting one declared feature");
  const { bracket: _block, ...withoutBlock } = doc.features;
  assert.deepEqual(declaredChanges(doc, { ...doc, features: withoutBlock }).names, [], "deleting the part's block deletes the part");
  assert.deepEqual(declaredChanges(doc, { ...doc, name: "Bracket 2" }).names, [], "an edit elsewhere");
  // Its parameters: the file runs again with them, and what it declares now is not an edit to what it declared.
  const wide = await withCodeInputs(doc, "bracket", { width: 90 }, run);
  assert.deepEqual(wide.errors, {});
  assert.deepEqual((Object.values(wide.doc.features).find((f) => f.name === "Plate") as BoxFeature).size, [90, 40, 4]);
  assert.deepEqual(declaredChanges(doc, wide.doc).names, []);
  assert.deepEqual(partForSave(wide.doc).features.bracket, { ...doc.features.bracket!.declaredBy!, inputs: { width: 90 } });
});

test("the graph dock shows a code part as one block naming its file, with its inputs, and hides what it declared", async () => {
  const { doc } = await expandPartCode(await open("Bracket.3d.tsx"), run);
  const view = codeBlockGraph(featureDocToOpGraph(doc), doc);
  const declared = Object.keys(doc.features).filter((id) => id !== "bracket");
  assert.ok(declared.length > 0 && declared.every((id) => !view.nodes[id]), "what the file declared is hidden");
  for (const n of Object.values(view.nodes))
    for (const v of Object.values(n.inputs))
      assert.ok(!(v && typeof v === "object" && "wire" in v && declared.includes((v as { wire: { node: string } }).wire.node)), "no wire leads to a hidden feature");
  assert.equal(view.nodes.bracket!.type, "code");
  assert.equal(view.nodes.bracket!.label, "bracket.part.ts");
  assert.deepEqual(view.nodes.bracket!.inputs, { source: "bracket.part.ts", ...doc.features.bracket!.declaredBy!.inputs });
  const params = run.paramsOf("bracket.part.ts");
  assert.ok(params && "width" in params, "the file's declared parameters are known from its run");
});

test("suppressing the code part itself is the document's edit: its own file says <code suppressed />, and a suppressed part declares nothing", async () => {
  const { doc } = await expandPartCode(await open("Bracket.3d.tsx"), run);
  const off = { ...doc, features: { ...doc.features, bracket: { ...doc.features.bracket!, suppressed: true } as Feature } };
  // The store's gate: a suppression of the part's block is not a change to what the part's file declared (every other
  // change to a declared feature still is — the test above). So the edit is written into the document's own file.
  assert.deepEqual(declaredChanges(doc, off), { names: [], sources: [] });
  const plate = Object.values(doc.features).find((f) => f.name === "Plate") as BoxFeature;
  assert.deepEqual(declaredChanges(doc, { ...off, features: { ...off.features, [plate.id]: { ...plate, size: [70, 40, 4] } as Feature } }).names, ["Plate"], "a declared feature is still refused");
  const code = threeDCode(partForSave(off), "Bracket");
  if (code.kind !== "ok") assert.fail(code.reason);
  assert.match(code.text, /<code id="bracket"[^>]*suppressed \/>/, "the document's own file says the part is suppressed");
  // A suppressed part is not run: it declares nothing, and the file runs back to the document that suppresses it.
  const back = documentOfGraph(graphOf("Bracket.3d.tsx", code.text));
  assert.equal(back.features.bracket!.suppressed, true);
  const { doc: suppressed } = await expandPartCode(back, run);
  assert.deepEqual(Object.keys(suppressed.features), ["bracket"]);
  // Unsuppressing it is the same edit the other way.
  const on = { ...doc, features: { ...doc.features, bracket: { ...doc.features.bracket!, suppressed: false } as Feature } };
  assert.deepEqual(declaredChanges(doc, on).names, []);
});

test("a file that does not run leaves the code feature, with the reason", async () => {
  const stored = await open("Bracket.3d.tsx");
  const missing = { ...stored, features: { bracket: { ...stored.features.bracket!, source: "nope.ts" } as Feature } };
  const { doc, errors } = await expandPartCode(missing, run);
  assert.match(errors.bracket ?? "", /nope\.ts cannot be read/);
  assert.equal(doc.features.bracket!.type, "code");
  assert.deepEqual(partForSave(doc).features, missing.features, "the error is not written");
});

test("a wire to a code part's parameter is reported, never run as its value or written into the file", async () => {
  const stored = await open("Bracket.3d.tsx");
  const wired = { ...stored, features: { bracket: { ...stored.features.bracket!, inputs: { width: wire("k", "out") } } as Feature } };
  // The document as it is: the part is not built with an object where its width should be.
  const { doc, errors } = await expandPartCode(wired, run);
  assert.equal(errors.bracket, "bracket.part.ts: inputs width are wired; this view needs them as values");
  assert.equal(doc.features.bracket!.type, "code", "nothing was declared with the wire");
  // The dock's edit: refused before it is committed, so no document holding a wire can be saved.
  await assert.rejects(
    () => withCodeInputs(stored, "bracket", { width: wire("k", "out") }, run),
    /bracket\.part\.ts: inputs width are wired; this view needs them as values/,
  );
});

test("SDK loft profile channels resolve to the declared sketch features in numeric order", async () => {
  const { featuresFromGraph } = await import('./code-parts');
  const source = `import {graph,node,sketch,channels} from 'commandagi/design';
    export default graph('Loft',()=>{
      const a=sketch('XY',s=>s.circle([0,0],10));
      const b=sketch({plane:'XY',offset:20},s=>s.circle([0,0],5));
      return node('loft',{...channels('profiles',[a,b]),operation:'new'});
    },{domain:'cad'});`;
  const result=runCodeSource({path:'loft.part.ts',source,inputs:{}});
  const features=await featuresFromGraph(result.graph,'part',{id:'part',name:'Loft',type:'code',source:'loft.part.ts'},run);
  const profiles=(features.part as any).profiles;
  assert.equal(profiles.length,2);
  assert.ok(profiles.every((p:any)=>features[p.sketch]?.type==='sketch'));
  assert.equal((features[profiles[0].sketch] as any).plane.plane,'plane_xy');
  const topPlane=(features[profiles[1].sketch] as any).plane.plane;
  assert.equal((features[topPlane] as any).offset,20);
});

// A CODE PART THAT IS A 3D DOCUMENT IN JSX takes edits: they are written into its file (writeDeclaredThreeD).
const PLATE_PART = `export default () => (
  <part name="Plate">
    <sketch id="sketch1" name="Outline" plane={{ type: "datum", plane: "plane_xy" }}>
      <point id="p1" x={-10} y={-5} />
      <point id="p2" x={10} y={-5} />
      <point id="p3" x={10} y={5} />
      <line id="l1" a="p1" b="p2" />
      <line id="l2" a="p2" b="p3" />
      <line id="l3" a="p3" b="p1" />
    </sketch>
    <extrude id="extrude1" name="Plate" profile={{ sketch: "sketch1" }} distance={4} operation="new" />
    <chamfer id="chamfer1" name="Edges" distance={0.5} edges={[{ kind: "edge", signature: { point: [0, 0, 4] } }]} consumes={["extrude1"]} />
  </part>
);
`;
test("a code part that is a 3D document in JSX: its features take the part's place, references renamed, and an edit is written into its file", async () => {
  const files: Record<string, string> = { "plate.3d.tsx": PLATE_PART };
  const jsxRun = createCodeRun({ read: async (p) => files[p] ?? null, execute: async (input) => runCodeSource(input) });
  const stored = { ...(await open("Bracket.3d.tsx")), features: { plate: { id: "plate", name: "Plate", type: "code", source: "plate.3d.tsx" } as Feature } };
  const { doc, errors } = await expandPartCode(stored, jsxRun);
  assert.deepEqual(errors, {});
  assert.deepEqual(Object.keys(doc.features).sort(), ["plate", "plate/extrude1", "plate/sketch1"], "the last body-making feature (the chamfer) takes the part's id");
  assert.deepEqual((doc.features["plate/extrude1"] as Feature & { profile: unknown }).profile, { sketch: "plate/sketch1" });
  assert.deepEqual(doc.features.plate!.consumes, ["plate/extrude1"]);

  const entry = await jsxRun("plate.3d.tsx", {});
  const file = (s: string) => (s === "plate.3d.tsx" ? { text: files[s]!, graph: entry.graph! } : undefined);
  const thicker = { ...doc, features: { ...doc.features, "plate/extrude1": { ...doc.features["plate/extrude1"]!, distance: 6 } as Feature } };
  assert.deepEqual(declaredChanges(doc, thicker).names, ["Plate"], "it is an edit to what the file declares");
  const r = writeDeclaredThreeD(thicker, file);
  assert.deepEqual(r.kind === "ok" ? r.writes : r, [{ source: "plate.3d.tsx", text: PLATE_PART.replace("distance={4}", "distance={6}") }]);
  // Deleting a declared feature removes its element.
  const { "plate/sketch1": _gone, ...rest } = doc.features;
  void _gone;
  const removed = writeDeclaredThreeD({ ...doc, features: rest }, file);
  assert.ok(removed.kind === "ok" && !removed.writes[0]!.text.includes("<sketch"), "the sketch's element is removed");
  // The result's own fields are its file's chamfer's.
  const finer = writeDeclaredThreeD({ ...doc, features: { ...doc.features, plate: { ...doc.features.plate!, distance: 0.25 } as Feature } }, file);
  assert.ok(finer.kind === "ok" && finer.writes[0]!.text.includes(`<chamfer id="chamfer1" name="Edges" distance={0.25}`));
});

/** Expand a part that is a whole 3D document, in one file (the editor's in-process run). */
async function expandedWhole(source: string, text: string) {
  const files: Record<string, string> = { [source]: text };
  const codeRun = createCodeRun({ read: async (p) => files[p] ?? null, execute: async (input) => runCodeSource(input) });
  const stored = { ...emptyThreeD("Holder"), features: { plate: { id: "plate", name: "Plate", type: "code", source } as Feature } };
  return expandPartCode(stored, codeRun);
}

test("a code part that is a whole 3D document: its <parameter>s are refused, and its planes, bodies and slots are not merged", async () => {
  // A code part takes its values as the file's params: a <parameter> in such a file is refused, naming the file and
  // the parameter, and the code feature carries the reason.
  const parameter = await expandedWhole("param.3d.tsx", PLATE_PART.replace(`    <extrude`, `    <parameter name="thickness" value={4} />\n    <extrude`));
  assert.deepEqual(parameter.errors, { plate: "param.3d.tsx: a code part takes its values as the file's params, not <parameter>s (thickness)" });
  assert.equal((parameter.doc.features.plate as Feature & { error?: string }).error, parameter.errors.plate);
  assert.equal(Object.keys(parameter.doc.features).length, 1, "nothing of the file took the part's place");

  // Its own plane, body data and slot stay in its file: the part keeps its own (here, the new document's built-in
  // planes, no body data and no environment).
  const whole = PLATE_PART.replace(`    <sketch id="sketch1"`, `    <plane id="top" name="Top" origin={[0, 0, 4]} normal={[0, 0, 1]} xAxis={[1, 0, 0]} />\n    <sketch id="sketch1"`).replace(
    `  </part>`,
    `    <body id="extrude1" name="Plate" material={{ preset: "steel", color: "#9aa6b4", metalness: 0.8, roughness: 0.4, envIntensity: 1 }} />\n    <slot name="environment" value={{ background: 0.5 }} />\n  </part>`,
  );
  const holder = await expandedWhole("whole.3d.tsx", whole);
  assert.deepEqual(holder.errors, {});
  assert.deepEqual(Object.keys(holder.doc.planes).sort(), ["plane_xy", "plane_xz", "plane_yz"], "the part's own built-in planes, not its file's");
  assert.deepEqual(holder.doc.bodyMeta, {}, "the file's <body> is not the part's");
  assert.equal(holder.doc.environment, undefined, "the file's <slot> is not the part's");
  assert.deepEqual(Object.keys(holder.doc.features).sort(), ["plate", "plate/extrude1", "plate/sketch1"], "its features do take the part's place");
});

test("a code part that is a whole 3D document: its last body-making feature is its result, whatever the file writes after it", async () => {
  const later = PLATE_PART.replace(`  </part>`, `    <sketch id="later" name="Later" plane={{ type: "datum", plane: "plane_xy" }}>\n      <point id="q" x={0} y={0} />\n    </sketch>\n  </part>`);
  const { doc, errors } = await expandedWhole("later.3d.tsx", later);
  assert.deepEqual(errors, {});
  assert.equal(doc.features.plate!.name, "Edges", "the chamfer, the last body-making feature, takes the part's id");
  assert.ok(doc.features["plate/later"], "the sketch after it keeps its own id");
  // Nothing names another: a file with no body-making feature has no result, and says so.
  const sketchOnly = `export default () => (\n  <part name="Only">\n    <sketch id="s1" name="Outline" plane={{ type: "datum", plane: "plane_xy" }}>\n      <point id="p" x={0} y={0} />\n    </sketch>\n  </part>\n);\n`;
  const none = await expandedWhole("only.3d.tsx", sketchOnly);
  assert.deepEqual(none.errors, { plate: "only.3d.tsx declares no body (a part's last body-making feature is its result)" });
});

// The same code part written in Python and in Rust (the plate above, written by the engine in that language): its run
// maps its calls, so an edit to what it declares is written into its file in its language.
after(closeLanguages);
for (const [language, skip, was, now] of [
  ["py", skipPython, "distance=4", "distance=6"],
  ["rs", skipRust, '.attr("distance", 4)', '.attr("distance", 6)'],
] as const) {
  test(`a code part that is a 3D document in ${language === "py" ? "Python" : "Rust"}: an edit to what it declares is written into its file`, { skip }, async () => {
    const source = `plate.3d.${language}`;
    const plate = threeDCode(documentOfGraph(graphOf("plate.3d.tsx", PLATE_PART)), "plate", { language });
    assert.equal(plate.kind, "ok");
    const text = plate.kind === "ok" ? plate.text : "";
    const files: Record<string, string> = { [source]: text };
    const languageRun = createCodeRun({ read: async (p) => files[p] ?? null, execute: (input) => runCode(input.path, input.source, input.inputs) });
    const stored = { ...(await open("Bracket.3d.tsx")), features: { plate: { id: "plate", name: "Plate", type: "code", source } as Feature } };
    const { doc, errors } = await expandPartCode(stored, languageRun);
    assert.deepEqual(errors, {});
    assert.deepEqual(Object.keys(doc.features).sort(), ["plate", "plate/extrude1", "plate/sketch1"]);

    const entry = await languageRun(source, {});
    const file = (s: string) => (s === source ? { text, graph: entry.graph! } : undefined);
    const thicker = { ...doc, features: { ...doc.features, "plate/extrude1": { ...doc.features["plate/extrude1"]!, distance: 6 } as Feature } };
    const r = writeDeclaredThreeD(thicker, file);
    assert.deepEqual(r.kind === "ok" ? r.writes : r, [{ source, text: text.replace(was, now) }], "one literal of the file changes");
    assert.notEqual(text.replace(was, now), text);
    const again = documentOfGraph((await runCode(source, text.replace(was, now))).graph);
    assert.equal((again.features.extrude1 as Feature & { distance: number }).distance, 6, "the written file declares the edit");
  });
}

// A PART IN THE SDK'S CALL FORM takes edits too: each literal of the call that declared a feature is written where it is.
test("a code part in the SDK's call form: a dimension and a move change those literals; a computed value is refused by name and line", async () => {
  const { doc } = await expandPartCode(await open("Bracket.3d.tsx"), run);
  const entry = await run("bracket.part.ts", {});
  const text = await readFile(path.join(dir, "bracket.part.ts"), "utf8");
  const file = (s: string) => (s === "bracket.part.ts" ? { text, graph: entry.graph! } : undefined);
  const plate = Object.values(doc.features).find((f) => f.name === "Plate") as BoxFeature;
  const taller = writeDeclaredThreeD({ ...doc, features: { ...doc.features, [plate.id]: { ...plate, size: [plate.size[0], plate.size[1], 6] } as Feature } }, file);
  assert.deepEqual(taller, { kind: "refused", source: "bracket.part.ts", reason: "bracket.part.ts: Plate's size[2] is computed by `thickness` in line 19; change it in the code" });
  const upstand = Object.values(doc.features).find((f) => f.name === "Upstand")!;
  const named = writeDeclaredThreeD({ ...doc, features: { ...doc.features, [upstand.id]: { ...upstand, name: "Wall" } as Feature } }, file);
  assert.deepEqual(named, { kind: "ok", writes: [{ source: "bracket.part.ts", text: text.replace(`name: "Upstand"`, `name: "Wall"`) }] });
});

test("a code part in another library (JSCAD) is still refused by name: it has no call to write into", async () => {
  const source = "spacer.jscad.js";
  const body = await readFile(path.join(dir, source), "utf8");
  const entry = await run(source, {});
  const stored = { ...(await open("Bracket.3d.tsx")), features: { spacer: { id: "spacer", name: "Spacer", type: "code", source } as Feature } };
  const { doc, errors } = await expandPartCode(stored, run);
  assert.deepEqual(errors, {});
  const f = doc.features.spacer!;
  const r = writeDeclaredThreeD({ ...doc, features: { ...doc.features, spacer: { ...f, name: "Renamed" } as Feature } }, (s) => (s === source ? { text: body, graph: entry.graph! } : undefined));
  assert.equal(r.kind, "refused");
  assert.match(r.kind === "refused" ? r.reason : "", /declared by spacer\.jscad\.js through another library, which has no call to write an edit into; edit the code/);
});
