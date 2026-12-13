// A 3D DOCUMENT IN CODE, EDITED AS THE 3D EDITOR EDITS IT — golden rewrites of the shipped `Mounting plate.3d.tsx`
// (working/home+user-commandagi+examples/mechanical/code). Each case runs the file through the sandbox's runner (the SDK reads its JSX), edits
// the document with the editor's own document and sketch operations (updateFeature, addFeature, removeFeature,
// insertPoint / insertCircle / deleteEntity), writes the edit back, and checks two things: the new text is exactly
// the old text with the smallest change (comments and formatting kept), and the new text runs to the edited document
// (the round trip: the file says what the editor shows). The refusals are the named cases: a computed attribute, an
// element in a loop, a reorder of the feature list, an entity the file does not write.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/code-source.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { addFeature, removeFeature, updateFeature } from "@commandagi/3d-core/document";
import { movePresentation } from "@commandagi/3d-core/feature-graph";
import { addExternalPart } from "@commandagi/3d-core/assembly";
import { addAnnotation, removeAnnotation, updateAnnotation } from "@commandagi/3d-core/annotations";
import { deleteEntity, insertCircle, insertPoint } from "./sketch/edit";
import { closedRegions, splitSegmentAt } from "@commandagi/2d-core/sketch";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { documentOfGraph, emptyThreeD, threeDMeaning, writeBackThreeD } from "./code-source";
import { openDeclared, writeThreeD } from "./data-files";
import { CODE_NUMBERS_MAX } from "@commandagi/3d-core/data-files";
import { applyParameters, evaluatedParameters } from "@commandagi/3d-core/parameters";

const PLATE = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/mechanical/code/Mounting plate.3d.tsx", import.meta.url), "utf8");
const PATH = "Mounting plate.3d.tsx";

const run = (text: string): { graph: OpGraph; doc: ThreeDDocument } => {
  if (!text.trim()) return { graph: { id: "", nodes: {} }, doc: emptyThreeD("Mounting plate") };
  const graph = runCodeSource({ path: PATH, source: text, inputs: {} }).graph;
  return { graph, doc: documentOfGraph(graph) };
};
/** Write `edit` back into `text`; the result must run to the edited document. → the new text. */
function written(text: string, edit: (d: ThreeDDocument) => ThreeDDocument): string {
  const { graph, doc } = run(text);
  const after = edit(structuredClone(doc));
  const r = writeBackThreeD(text, graph, doc, after, "Mounting plate");
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(threeDMeaning(run(r.text).doc), threeDMeaning(after), "the written file declares the edited document");
  return r.text;
}
function refused(text: string, edit: (d: ThreeDDocument) => ThreeDDocument): string {
  const { graph, doc } = run(text);
  const r = writeBackThreeD(text, graph, doc, edit(structuredClone(doc)), "Mounting plate");
  assert.equal(r.kind, "refused");
  return r.kind === "refused" ? r.reason : "";
}
function replaced(text: string, from: string, to: string): string {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
}
const sketchOf = (d: ThreeDDocument, id: string) => (d.features[id] as Extract<Feature, { type: "sketch" }>).sketch;
/** A sketch edit as the sketch tools make it: the sketch is copied, edited in place, and the feature updated. */
function editSketch(d: ThreeDDocument, id: string, fn: (s: ReturnType<typeof sketchOf>) => void): ThreeDDocument {
  const s = structuredClone(sketchOf(d, id));
  fn(s);
  return updateFeature(d, id, { sketch: s } as Partial<Feature>);
}

test("the shipped example runs to the document it declares: features, sketch entities, parameter, body", () => {
  const { doc, graph } = run(PLATE);
  assert.equal(doc.name, "Mounting plate");
  assert.deepEqual(Object.keys(doc.features).sort(), ["extrude1", "extrude2", "fillet1", "sketch1", "sketch2"]);
  assert.deepEqual(doc.parameters.thickness?.bindings, [{ target: "extrude1", field: "distance" }]);
  assert.equal(doc.bodyMeta.extrude1?.material?.preset, "aluminum");
  assert.equal(Object.keys(sketchOf(doc, "sketch1").constraints).length, 4);
  assert.equal(doc.presentation?.order?.join(" "), "sketch1 extrude1 fillet1 sketch2 extrude2");
  assert.equal((graph.nodes.sketch1!.meta!.sources as Record<string, { line: number }>)["point:p2"]!.line, 13);
});

test("a feature's field is its attribute: a new distance rewrites one literal, an absent field is added", () => {
  const t1 = written(PLATE, (d) => updateFeature(d, "extrude1", { distance: 8 } as Partial<Feature>));
  assert.equal(t1, replaced(PLATE, `profile={{ sketch: "sketch1" }} distance={6} operation="new"`, `profile={{ sketch: "sketch1" }} distance={8} operation="new"`));
  const t2 = written(PLATE, (d) => updateFeature(d, "fillet1", { radius: 2.5, name: "Rounded top" } as Partial<Feature>));
  assert.equal(t2, replaced(replaced(PLATE, `radius={2}`, `radius={2.5}`), `name="Top edges"`, `name="Rounded top"`));
  // A field the element did not have goes after its last attribute; on an element written one attribute per line it
  // gets a line of its own.
  const t3 = written(PLATE, (d) => updateFeature(d, "fillet1", { suppressed: true } as Partial<Feature>));
  assert.equal(t3, replaced(PLATE, `      consumes={["extrude1"]}\n    />`, `      consumes={["extrude1"]}\n      suppressed\n    />`));
});

test("a sketch's entities are its children: a moved point, a new circle, a deleted constraint", () => {
  const moved = written(PLATE, (d) => editSketch(d, "sketch2", (s) => void (s.points.h2!.x = 20.5)));
  assert.equal(moved, replaced(PLATE, `<point id="h2" x={18} y={0} />`, `<point id="h2" x={20.5} y={0} />`));
  const added = written(PLATE, (d) =>
    editSketch(d, "sketch2", (s) => {
      const c = insertPoint(s, 0, 12, "h3");
      insertCircle(s, c, 2, "hole3");
    }),
  );
  assert.equal(
    added,
    replaced(
      replaced(PLATE, `      <point id="h2" x={18} y={0} />\n`, `      <point id="h2" x={18} y={0} />\n      <point id="h3" x={0} y={12} fixed={false} />\n`),
      `      <circle id="hole2" center="h2" radius={3} />\n`,
      `      <circle id="hole2" center="h2" radius={3} />\n      <circle id="hole3" center="h3" radius={2} />\n`,
    ),
  );
  const unconstrained = written(PLATE, (d) => editSketch(d, "sketch1", (s) => deleteEntity(s, "c4")));
  assert.equal(unconstrained, replaced(PLATE, `      <constraint id="c4" kind="vertical" entities={["l4"]} />\n`, ""));
});

test("new and deleted features: an element beside the last feature, or its whole lines removed", () => {
  const chamfered = written(PLATE, (d) =>
    addFeature(d, { id: "chamfer1", name: "Chamfer", type: "chamfer", edges: [{ kind: "edge", signature: { point: [0, 0, 6] } }], distance: 1 } as unknown as Feature),
  );
  assert.equal(
    chamfered,
    replaced(PLATE, `operation="cut" through consumes={["extrude1", "fillet1"]} />\n`, `operation="cut" through consumes={["extrude1", "fillet1"]} />\n    <chamfer\n      id="chamfer1"\n      name="Chamfer"\n      edges={[{ kind: "edge", signature: { point: [0, 0, 6] } }]}\n      distance={1}\n      consumes={["extrude1", "extrude2", "fillet1"]}\n    />\n`),
  );
  // A new element longer than 100 columns is written one attribute per line.
  const rounded = written(PLATE, (d) =>
    addFeature(d, { id: "fillet2", name: "Hole edges", type: "fillet", radius: 0.5, edges: [{ kind: "edge", signature: { point: [-15, 0, 6], length: 18.8495559215, dir: [0, 1, 0] } }, { kind: "edge", signature: { point: [21, 0, 6], length: 18.8495559215, dir: [0, 1, 0] } }] } as unknown as Feature),
  );
  assert.ok(
    rounded.includes(`    <fillet\n      id="fillet2"\n      name="Hole edges"\n      radius={0.5}\n      edges={[{ kind: "edge", signature: { point: [-15, 0, 6], length: 18.8495559215, dir: [0, 1, 0] } }, { kind: "edge", signature: { point: [21, 0, 6], length: 18.8495559215, dir: [0, 1, 0] } }]}\n      consumes={["extrude1", "extrude2", "fillet1"]}\n    />\n`),
    rounded,
  );
  // Deleting the holes (the cut and its sketch) removes both elements, the sketch with all of its children.
  const plain = written(PLATE, (d) => removeFeature(removeFeature(d, "extrude2"), "sketch2"));
  assert.ok(!plain.includes("sketch2") && !plain.includes("<circle"), "the hole sketch and its cut are gone");
  assert.ok(plain.includes("{/* Two mounting holes, cut through. */}"), "a comment is kept");
  // A material is the body's attribute.
  const steel = written(PLATE, (d) => ({ ...d, bodyMeta: { extrude1: { ...d.bodyMeta.extrude1!, material: { preset: "steel", color: "#9aa6b4", metalness: 0.8, roughness: 0.4, envIntensity: 1 } } } }));
  assert.equal(steel, replaced(PLATE, `material={{ preset: "aluminum", color: "#c8ccd0", metalness: 0.9, roughness: 0.35, envIntensity: 1 }}`, `material={{ preset: "steel", color: "#9aa6b4", metalness: 0.8, roughness: 0.4, envIntensity: 1 }}`));
});

test("the first edit of an empty file writes the document; a new sketch brings its entities", () => {
  const text = written("", (d) => {
    const sketch = { points: {}, segments: {}, constraints: {}, pointOrder: [], segmentOrder: [], constraintOrder: [] };
    let next = addFeature(d, { id: "sk", name: "Sketch1", type: "sketch", plane: { type: "datum", plane: "plane_xy" }, sketch } as unknown as Feature);
    next = editSketch(next, "sk", (s) => void insertCircle(s, insertPoint(s, 0, 0, "c"), 5, "o"));
    return addFeature(next, { id: "ex", name: "Extrude1", type: "extrude", profile: { sketch: "sk" }, distance: 3, operation: "new" } as unknown as Feature);
  });
  assert.equal(
    text,
    [
      "// Mounting plate: a 3D part in code. The 3D editor writes each edit to this file; edit it here as well.",
      "export default () => (",
      '  <part name="Mounting plate">',
      '    <sketch id="sk" name="Sketch1" plane={{ type: "datum", plane: "plane_xy" }}>',
      '      <point id="c" x={0} y={0} fixed={false} />',
      '      <circle id="o" center="c" radius={5} />',
      "    </sketch>",
      '    <extrude id="ex" name="Extrude1" profile={{ sketch: "sk" }} distance={3} operation="new" />',
      "  </part>",
      ");",
      "",
    ].join("\n"),
  );
  // An empty sketch is one element that closes itself; its first entity opens it.
  const empty = written("", (d) => addFeature(d, { id: "sk", name: "Sketch1", type: "sketch", plane: { type: "datum", plane: "plane_xy" }, sketch: { points: {}, segments: {}, constraints: {}, pointOrder: [], segmentOrder: [], constraintOrder: [] } } as unknown as Feature));
  assert.match(empty, /<sketch id="sk" name="Sketch1" plane=\{\{ type: "datum", plane: "plane_xy" \}\} \/>/);
  const opened = written(empty, (d) => editSketch(d, "sk", (s) => void insertPoint(s, 1, 2, "p")));
  assert.match(opened, /<sketch id="sk" name="Sketch1" plane=\{\{ type: "datum", plane: "plane_xy" \}\}>\n      <point id="p" x=\{1\} y=\{2\} fixed=\{false\} \/>\n    <\/sketch>/);
});

test("refused by name: a computed attribute, an element in a loop, a reorder of the list", () => {
  const computed = replaced(PLATE, `radius={2}`, `radius={1 + 1}`);
  const line = computed.split("\n").findIndex((l) => l.includes("radius={1 + 1}")) + 1;
  assert.equal(refused(computed, (d) => updateFeature(d, "fillet1", { radius: 3 } as Partial<Feature>)), `Top edges's radius is computed by \`1 + 1\` in line ${line}; change it in the code`);
  const looped = replaced(
    PLATE,
    `      <point id="h1" x={-18} y={0} />\n      <point id="h2" x={18} y={0} />\n`,
    `      {[-18, 18].map((x, i) => <point id={"h" + (i + 1)} x={x} y={0} />)}\n`,
  );
  assert.match(refused(looped, (d) => editSketch(d, "sketch2", (s) => void (s.points.h1!.y = 1))), /Hole circles's point h1 comes from the <point> in line \d+, which runs 2 times \(a loop\)/);
  assert.match(refused(PLATE, (d) => movePresentation(d, "sketch2", 0)), /the order of the feature list is the order of the elements in the file/);
});

test("refused by name: a segment's kind, a field of the sketch itself", () => {
  // A segment is its type's tag: drawing a line as an arc is a change of kind, not an edit of its fields.
  const arc = (d: ThreeDDocument) =>
    editSketch(d, "sketch1", (s) => {
      const sk = s as unknown as { points: Record<string, unknown>; pointOrder: string[]; segments: Record<string, unknown> };
      sk.points.c = { id: "c", x: 0, y: 0, fixed: true };
      sk.pointOrder = [...sk.pointOrder, "c"];
      sk.segments.l1 = { id: "l1", type: "arc", center: "c", start: "p1", end: "p2", radius: 1 };
    });
  assert.equal(refused(PLATE, arc), "Outline's segment l1 changed from <line> to <arc>, which is not written into code yet");
  // A field of the sketch object itself (not one of its entities) has no element to be written as: the SDK's own
  // sentence names the sketch and the field.
  const hatched = (d: ThreeDDocument) => editSketch(d, "sketch1", (s) => void ((s as unknown as Record<string, unknown>).hatch = true));
  assert.match(refused(PLATE, hatched), /^Outline's sketch\/hatch: is not one of its fields/);
});

// The shapes a 3D document may hold that the first code form could not say (the production dry run, docs/next.md § 5),
// each in a synthetic file of the same shape (tests/workbench/fixtures/to-code/3d).

test("the built-in planes: the root's builtinPlanes says which there are; a changed one is a <plane> element", () => {
  const plane = (id: string, builtin: string, normal: number[]) => `    <plane id="${id}" name="${id}" origin={[0, 0, 0]} normal={[${normal.join(", ")}]} xAxis={[1, 0, 0]} builtin="${builtin}" />\n`;
  const BAR = `export default () => (\n  <part name="round bar" builtinPlanes={[]}>\n${plane("XY", "XY", [0, 0, 1])}${plane("XZ", "XZ", [0, 1, 0])}    <cylinder id="bar" name="Round bar" center={[0, 0, 0]} axis={[0, 0, 1]} radius={10} height={100} operation="new" />\n  </part>\n);\n`;
  const { doc } = run(BAR);
  assert.deepEqual(Object.keys(doc.planes).sort(), ["XY", "XZ"]);
  assert.equal(written(BAR, (d) => updateFeature(d, "bar", { radius: 12 } as Partial<Feature>)), replaced(BAR, "radius={10}", "radius={12}"));
  // A document that loses a built-in plane says which remain; one that gets it back says nothing again.
  const two = written(PLATE, (d) => {
    const { plane_yz: _gone, ...planes } = d.planes;
    return { ...d, planes };
  });
  assert.equal(two, replaced(PLATE, `<part name="Mounting plate">`, `<part name="Mounting plate" builtinPlanes={["plane_xy", "plane_xz"]}>`));
  assert.equal(written(two, (d) => ({ ...d, planes: { ...d.planes, plane_yz: run(PLATE).doc.planes.plane_yz! } })), PLATE);
  // A renamed built-in plane is no longer the built-in one: it is written as its own element.
  const renamed = written(PLATE, (d) => ({ ...d, planes: { ...d.planes, plane_xy: { ...d.planes.plane_xy!, name: "Base" } } }));
  assert.match(renamed, /<plane\n {6}id="plane_xy"\n {6}name="Base"\n {6}origin=\{\[0, 0, 0\]\}\n {6}normal=\{\[0, 0, 1\]\}\n {6}xAxis=\{\[1, 0, 0\]\}\n {6}builtin="XY"\n {4}\/>/);
  // A moved one is the same element with its new numbers: the root still has all three, so it says nothing.
  const moved = written(PLATE, (d) => ({ ...d, planes: { ...d.planes, plane_xy: { ...d.planes.plane_xy!, origin: [0, 0, 2] } } }));
  assert.match(moved, /<plane\n {6}id="plane_xy"\n {6}name="Top \(XY\)"\n {6}origin=\{\[0, 0, 2\]\}\n {6}normal=\{\[0, 0, 1\]\}\n {6}xAxis=\{\[1, 0, 0\]\}\n {6}builtin="XY"\n {4}\/>/);
  assert.ok(moved.includes(`<part name="Mounting plate">`), "the root is unchanged");
});

test("a feature of a type the kernel does not know is <feature type>, an id may hold /, a number is written exactly", () => {
  const AGENT = `export default () => (\n  <part name="Untitled">\n    <feature type="rotate" id="feat_r" name="rotate_y_30" axis={[0, 1, 0]} angle={30} />\n    <cylinder id="tile/bore" name="Bore" center={[0, 0, 0]} axis={[0, 0, 1]} radius={2} height={6} operation="cut" />\n  </part>\n);\n`;
  const { doc } = run(AGENT);
  assert.equal(doc.features.feat_r!.type, "rotate");
  assert.equal(written(AGENT, (d) => updateFeature(d, "feat_r", { angle: 45 } as Partial<Feature>)), replaced(AGENT, "angle={30}", "angle={45}"));
  assert.equal(written(AGENT, (d) => updateFeature(d, "tile/bore", { radius: 2.8285422748331173 } as Partial<Feature>)), replaced(AGENT, "radius={2}", "radius={2.8285422748331173}"));
  const added = written(AGENT, (d) => addFeature(d, { id: "feat_s", name: "subtract", type: "subtract", target: "feat_r", tool: "tile/bore" } as unknown as Feature));
  assert.match(added, /<cylinder id="tile\/bore" name="Bore" center=\{\[0, 0, 0\]\} axis=\{\[0, 0, 1\]\} radius=\{2\} height=\{6\} operation="cut" \/>\n    <feature type="subtract" id="feat_s" name="subtract" target="feat_r" tool="tile\/bore" \/>/);
});

test("a field the file leaves out reads as its declared default and stays left out until it is edited", () => {
  const LINKS = `export default () => (\n  <assembly name="Mounting plate">\n    <externalPart id="bracket" name="Bracket" path="bracket.3d.tsx" />\n    <cylinder id="pin" name="Pin" radius={2} height={6} />\n  </assembly>\n);\n`;
  const { doc } = run(LINKS);
  const bracket = doc.features.bracket as Extract<Feature, { type: "externalPart" }>;
  assert.deepEqual(bracket.placement, { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 });
  assert.equal(bracket.operation, "new");
  assert.deepEqual((doc.features.pin as Extract<Feature, { type: "cylinder" }>).center, [0, 0, 0]);
  // An edit of another field writes that field only: the defaults are not written into the file.
  assert.equal(written(LINKS, (d) => updateFeature(d, "bracket", { name: "Left bracket" } as Partial<Feature>)), replaced(LINKS, `name="Bracket"`, `name="Left bracket"`));
  assert.equal(written(LINKS, (d) => updateFeature(d, "pin", { radius: 3 } as Partial<Feature>)), replaced(LINKS, "radius={2}", "radius={3}"));
  // An edit of the defaulted field writes it.
  const moved = { position: [10, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 };
  assert.equal(
    written(LINKS, (d) => updateFeature(d, "bracket", { placement: moved } as Partial<Feature>)),
    replaced(LINKS, `path="bracket.3d.tsx" />`, `path="bracket.3d.tsx" placement={{ position: [10, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 }} />`),
  );
});

test("a value the file names as a data file ({ $file }) is read from it; a changed one is written where it belongs", async () => {
  const numbers = Array.from({ length: 12 }, (_, i) => i * 0.5);
  const bytes = new Uint8Array(new Float64Array(numbers).buffer);
  const MESH = `export default () => (\n  <part name="Tile">\n    <meshBody id="t" name="Terrain" positions={{ $file: "Tile.assets/p.f64", mime: "application/octet-stream", encoding: "f64le", len: 12 }} indices={[0, 1, 2]} />\n  </part>\n);\n`;
  const graph = runCodeSource({ path: "Tile.3d.tsx", source: MESH, inputs: {} }).graph;
  const read = async (p: string) => (p === "Tile.assets/p.f64" ? bytes : null);
  const doc = await openDeclared(graph, read);
  assert.deepEqual(Array.from((doc.features.t as unknown as { positions: ArrayLike<number> }).positions), numbers);
  await assert.rejects(openDeclared(graph, async () => null), /Tile\.assets\/p\.f64/);
  // Another field of the same element is written as any field is; the numbers stay in their file.
  const renamed = writeBackThreeD(MESH, graph, doc, updateFeature(structuredClone(doc), "t", { name: "Ground" } as Partial<Feature>), "Tile");
  assert.equal(renamed.kind === "ok" && renamed.text, replaced(MESH, `name="Terrain"`, `name="Ground"`));
  // A few numbers belong in the code: the changed array is written as a literal, and no data file.
  const small = numbers.map((x) => x + 1);
  const moved = writeThreeD(MESH, graph, doc, updateFeature(structuredClone(doc), "t", { positions: small } as unknown as Partial<Feature>), "Tile");
  if (moved.kind !== "ok") assert.fail(moved.reason);
  assert.equal(moved.text, replaced(MESH, `positions={{ $file: "Tile.assets/p.f64", mime: "application/octet-stream", encoding: "f64le", len: 12 }}`, `positions={${JSON.stringify(small).replace(/,/g, ", ")}}`));
  assert.deepEqual(moved.files, {});
  // A large array never goes into the code: it is a data file the code names, exact, and only it is written.
  const large = Array.from({ length: CODE_NUMBERS_MAX + 3 }, (_, i) => Math.sin(i) * 100);
  const scanned = writeThreeD(MESH, graph, doc, updateFeature(structuredClone(doc), "t", { positions: large } as unknown as Partial<Feature>), "Tile");
  if (scanned.kind !== "ok") assert.fail(scanned.reason);
  assert.deepEqual(Object.keys(scanned.files), ["Tile.assets/t/positions.f64"]);
  assert.ok(scanned.text.includes(`positions={{ $file: "Tile.assets/t/positions.f64", mime: "application/octet-stream", encoding: "f64le", len: ${large.length} }}`), scanned.text);
  const again = await openDeclared(runCodeSource({ path: "Tile.3d.tsx", source: scanned.text, inputs: {} }).graph, async (p) => scanned.files[p] ?? null);
  assert.deepEqual(Array.from((again.features.t as unknown as { positions: ArrayLike<number> }).positions), large, "exact, through the data file");
});

test("engineering data, joints, mates and drawing sheets are elements: each edit is one attribute or one element", () => {
  // A body's engineering data is one attribute of its <body>, beside the material that says how it looks.
  const engineered = written(PLATE, (d) => ({ ...d, bodyMeta: { extrude1: { ...d.bodyMeta.extrude1!, engineering: { material: "6061-T6", process: "cnc-milling" } } } }));
  assert.equal(engineered, replaced(PLATE, `envIntensity: 1 }} />`, `envIntensity: 1 }} engineering={{ material: "6061-T6", process: "cnc-milling" }} />`));
  // A joint is a <joint> element after the bodies; no slot is written for a dynamics that holds only joints.
  const jointed = written(engineered, (d) => ({ ...d, dynamics: { joints: [{ id: "j1", kind: "revolute", a: "extrude1", anchor: [0, 0, 0], axis: [0, 0, 1], limits: [-1, 1] }] } }));
  assert.equal(jointed, replaced(engineered, `process: "cnc-milling" }} />\n`, `process: "cnc-milling" }} />\n    <joint id="j1" kind="revolute" a="extrude1" anchor={[0, 0, 0]} axis={[0, 0, 1]} limits={[-1, 1]} />\n`));
  // A joint's limit is one literal; the rest of the dynamics is its slot, without the joints.
  const limited = written(jointed, (d) => ({ ...d, dynamics: { ...d.dynamics, ground: { enabled: true }, joints: d.dynamics!.joints!.map((j) => ({ ...j, limits: [-2, 2] as [number, number] })) } }));
  assert.equal(limited, replaced(jointed, "limits={[-1, 1]} />\n", `limits={[-2, 2]} />\n    <slot name="dynamics" value={{ ground: { enabled: true } }} />\n`));
  // A drawing sheet and a mate are elements too; removing the joint removes its element.
  const sheet = { id: "sheet1", size: "A3" as const, scale: 1, projection: "first-angle" as const, views: [{ id: "front", view: "front" as const }], hiddenLines: true, holeCallouts: true, overallDimensions: true };
  const drawn = written(limited, (d) => ({ ...d, drawings: [sheet], assembly: { mates: [{ id: "m1", kind: "concentric" as const, a: "p1", b: "p2", axis: "Z" as const }] }, dynamics: { ...d.dynamics, joints: [] } }));
  assert.ok(!drawn.includes("<joint") && drawn.includes(`<mate id="m1" kind="concentric" a="p1" b="p2" axis="Z" />`), drawn);
  assert.ok(drawn.includes(`<sheet\n      id="sheet1"\n      size="A3"\n      scale={1}\n      projection="first-angle"\n      views={[{ id: "front", view: "front" }]}\n      hiddenLines\n      holeCallouts\n      overallDimensions\n    />`), drawn);
  assert.deepEqual(run(drawn).doc.drawings, [sheet]);
  // A hole that names a size is written with that size's diameter, whatever its diameter field held.
  const holed = written(PLATE, (d) => addFeature(d, { id: "hole1", name: "M4", type: "hole", face: { kind: "face", signature: { point: [0, 0, 6], normal: [0, 0, 1] } }, diameter: 6, depth: 10, style: "counterbore", size: "M4 close fit" } as unknown as Feature));
  assert.ok(holed.includes(`diameter={4.3}`) && holed.includes(`size="M4 close fit"`) && holed.includes(`headDiameter={8}`) && holed.includes(`headDepth={4.4}`), holed);
});

test("tolerances are code: a dimension's tolerance, a parameter's, a fit and a stack-up check, written and read back", () => {
  const p = (at: [number, number, number]) => ({ type: "point" as const, at });
  const edited = written(PLATE, (d) => ({
    ...d,
    parameters: { ...d.parameters, spigot: { name: "spigot", value: 0.2, tolerance: { upper: 0.05, lower: -0.05 } } },
    annotations: [{ id: "gap", type: "linearDimension", a: p([0, 0, 0]), b: p([0, 0, 6]), axis: "z", tolerance: { class: "h9" } }],
    checks: [{ id: "float", kind: "stackup", chain: ["+gap", "-spigot"], limit: { min: 5, max: 6 }, method: "rss" }],
  }));
  assert.match(edited, /<parameter\s+name="spigot"\s+value=\{0\.2\}\s+tolerance=\{\{ upper: 0\.05, lower: -0\.05 \}\}/);
  assert.match(edited, /<check\s+id="float"\s+kind="stackup"\s+chain=\{\["\+gap", "-spigot"\]\}\s+limit=\{\{ min: 5, max: 6 \}\}\s+method="rss"\s+\/>/);
  const back = run(edited).doc;
  assert.deepEqual(back.parameters.spigot?.tolerance, { upper: 0.05, lower: -0.05 });
  assert.deepEqual((back.annotations?.[0] as { tolerance?: unknown }).tolerance, { class: "h9" });
  assert.deepEqual(back.checks?.[0]?.chain, ["+gap", "-spigot"]);
  // A file that gives a tolerance two ways does not run: the SDK names the parameter and what is wrong.
  assert.throws(() => run(edited.replace("tolerance={{ upper: 0.05, lower: -0.05 }}", 'tolerance={{ class: "k5", upper: 0.05, lower: 0 }}')), /<parameter name="spigot">: tolerance: give the class \(k5\) or the deviations, not both/);
});

test("a parameter's expression is code: written, read back, and it drives its fields at the rebuild", () => {
  const edited = written(PLATE, (d) => ({
    ...d,
    parameters: { ...d.parameters, wall: { name: "wall", value: 3, unit: "mm" }, depth2: { name: "depth2", value: 9, expression: "wall * 3", unit: "mm", bindings: [{ target: "extrude1", field: "distance" }] } },
  }));
  assert.match(edited, /<parameter\s+name="depth2"\s+value=\{9\}\s+expression="wall \* 3"/);
  const back = run(edited).doc;
  assert.equal(back.parameters.depth2?.expression, "wall * 3");
  // The rebuild reads the expression, not the stored value: a new wall moves the extrude.
  const thicker: ThreeDDocument = { ...back, parameters: { ...back.parameters, wall: { ...back.parameters.wall!, value: 4 } } };
  assert.equal((applyParameters(thicker).features.extrude1 as unknown as { distance: number }).distance, 12);
  assert.equal(evaluatedParameters(thicker).parameters.depth2?.value, 12);
});

test("checks, accepts, permits and fastener stacks are elements: the checks panel's accept is one new <accept>", () => {
  // A declared check and a fastener are elements after the bodies; a later edit changes one attribute.
  const checked = written(PLATE, (d) => ({ ...d, checks: [{ id: "clash", kind: "interference" }], fasteners: [{ id: "f1", part: "iso-4762-m4", length: 12, at: [0, 0, 6], clamped: ["Plate"], receiver: "Base" }] }));
  assert.ok(checked.includes(`<check id="clash" kind="interference" />`) && checked.includes(`<fastener id="f1" part="iso-4762-m4" length={12}`), checked);
  assert.ok(checked.indexOf("<fastener") < checked.indexOf("<check"), "a fastener is written before the checks");
  const longer = written(checked, (d) => ({ ...d, fasteners: d.fasteners!.map((f) => ({ ...f, length: 16 })) }));
  assert.equal(longer, replaced(checked, "length={12}", "length={16}"));
  // Accepting a finding from the checks panel adds one <accept> with its region and reason, and touches nothing else.
  const region = { min: [1, 2, 3] as [number, number, number], max: [2, 3, 4] as [number, number, number] };
  const accepted = written(longer, (d) => ({ ...d, accepted: [{ id: "clash-1", check: "clash", body: "Plate", region, reason: "a press fit" }] }));
  assert.equal(accepted.replace(/\n {4}<accept[\s\S]*?\/>/, ""), longer, "the accept is the one new element");
  assert.match(accepted, /<accept\s+id="clash-1"\s+check="clash"\s+body="Plate"\s+region=\{\{ min: \[1, 2, 3\], max: \[2, 3, 4\] \}\}\s+reason="a press fit"\s+\/>/);
  assert.deepEqual(run(accepted).doc.accepted, [{ id: "clash-1", check: "clash", body: "Plate", region, reason: "a press fit" }]);
  // The SDK refuses an accept without a reason, so the editor never writes one.
  assert.match(refused(longer, (d) => ({ ...d, accepted: [{ id: "a", check: "clash", body: "Plate", region, reason: "" }] })), /reason/);
});

test("a tactile skin is an element: the editor writes <tactile> and the file reads back the same grid", () => {
  const skin = { id: "pad", body: "Plate", at: [0, 0, 6] as [number, number, number], normal: [0, 0, 1] as [number, number, number], along: [1, 0, 0] as [number, number, number], rows: 2, cols: 3, pitch: 5 };
  const out = written(PLATE, (d) => ({ ...d, tactile: [skin] }));
  assert.match(out, /<tactile\s+id="pad"\s+body="Plate"\s+at=\{\[0, 0, 6\]\}/);
  assert.deepEqual(run(out).doc.tactile, [skin]);
  assert.match(refused(PLATE, (d) => ({ ...d, tactile: [{ ...skin, cols: 0 }] })), /cols/);
});

test("a placed unit is an element: the editor writes <unit> and the file reads back the same placement", () => {
  const arm = { id: "arm", name: "arm", device: "../devices/so101-follower-arm/definition.tsx", position: [0, -49, 760], rotation: 0 };
  const out = written(PLATE, (d) => ({ ...d, placements: [arm] }));
  assert.match(out, /<unit\s+id="arm"\s+name="arm"\s+device="\.\.\/devices\/so101-follower-arm\/definition\.tsx"/);
  assert.deepEqual(run(out).doc.placements, [arm]);
  // A design's unit is never real: the SDK refuses a serial number, so the editor never writes one.
  assert.match(refused(PLATE, (d) => ({ ...d, placements: [{ ...arm, serial: "SN-1" }] })), /serial/);
});

test("a captured place is an element: the editor writes <capture> with its geo pose and the file reads it back", () => {
  const ply = { id: "bridgeway", src: "./bridgeway.ply", at: { latDeg: 37.8564, lonDeg: -122.4796, heightM: 4.109, headingDeg: 12 }, captured: "2017-03-21", licence: "CC-BY-SA-4.0" };
  const out = written(PLATE, (d) => ({ ...d, captures: [ply] }));
  assert.match(out, /<capture\s+id="bridgeway"\s+src="\.\/bridgeway\.ply"/);
  assert.deepEqual(run(out).doc.captures, [ply]);
  assert.match(refused(PLATE, (d) => ({ ...d, captures: [{ ...ply, at: { ...ply.at, latDeg: 137 } }] })), /latDeg/);
});

test("a saved view is an element: the editor writes <view> with what its camera rides and the file reads it back", () => {
  const camera = { target: [0, 0, 0] as [number, number, number], radius: 3e6, theta: 0.5, phi: 1 };
  const ferry = { id: "ferry", name: "Ride the ferry", camera, ride: { target: "vessel-367123450", view: "chase" as const } };
  const wide = { id: "wide", name: "Wide", camera };
  const out = written(PLATE, (d) => ({ ...d, views: [ferry, wide] }));
  assert.match(out, /<view\s+id="ferry"\s+name="Ride the ferry"/);
  assert.doesNotMatch(out, /name="views"/);
  assert.deepEqual(run(out).doc.views, [ferry, wide]);
  assert.match(refused(PLATE, (d) => ({ ...d, views: [{ ...ferry, ride: { target: "a", view: "sideways" as "chase" } }] })), /view/);
});

test("an annotation is an element whose tag is its type: the panel's add, edit and remove each write one element", () => {
  const top = { type: "topo" as const, ref: { kind: "face" as const, signature: { point: [0, 0, 6] as [number, number, number] } } };
  const datum = { id: "A", type: "datumFeature" as const, letter: "A", anchor: top };
  const frame = { id: "f1", type: "featureControlFrame" as const, characteristic: "flatness" as const, tolerance: 0.05, anchor: { type: "of" as const, id: "A" } };
  // Added: one element each, after the bodies, its tag the type and no `type` attribute.
  const added = written(PLATE, (d) => addAnnotation(addAnnotation(d, datum), frame));
  assert.match(added, /<datumFeature\s+id="A"\s+letter="A"\s+anchor=\{\{ type: "topo", ref: \{ kind: "face", signature: \{ point: \[0, 0, 6\] \} \} \}\}\s+\/>/);
  assert.match(added, /<featureControlFrame\s+id="f1"\s+characteristic="flatness"\s+tolerance=\{0\.05\}\s+anchor=\{\{ type: "of", id: "A" \}\}\s+\/>/);
  assert.ok(!added.includes(`name="annotations"`) && added.indexOf("<datumFeature") < added.indexOf("<featureControlFrame"), added);
  assert.deepEqual(run(added).doc.annotations, [datum, frame]);
  // Edited: one attribute changes, or is added.
  const edited = written(added, (d) => updateAnnotation(d, "f1", { tolerance: 0.02, modifiers: ["free_state"] }));
  assert.equal(edited, replaced(added, `tolerance={0.05}\n      anchor={{ type: "of", id: "A" }}\n`, `tolerance={0.02}\n      anchor={{ type: "of", id: "A" }}\n      modifiers={["free_state"]}\n`));
  // Removed: its element goes, the other stays.
  const removed = written(edited, (d) => removeAnnotation(d, "f1"));
  assert.ok(!removed.includes("<featureControlFrame") && removed.includes("<datumFeature"), removed);
  // What the SDK refuses is never written: a frame names one of the 14 characteristics.
  assert.match(refused(removed, (d) => addAnnotation(d, { ...frame, characteristic: "roundness" as never })), /characteristic/);
});

test("a part that places a file becomes an assembly: the root is renamed where it opens and where it closes", () => {
  const link = (d: ThreeDDocument) => addExternalPart(d, { fileName: "Dock.3d.tsx", importer: "3d", name: "Dock" }).doc;
  for (const text of [`export default () => (\n  <part name="Bay" />\n);\n`, `export default () => (\n  <part name="Bay">\n  </part>\n);\n`]) {
    const out = written(text, link);
    assert.match(out, /<assembly name="Bay">\n    <externalPart[\s\S]*\n  <\/assembly>\n/);
    // And back: an assembly that becomes a part is the same rename, both tags.
    assert.match(written(out, (d) => ({ ...d, isAssembly: false })), /^export default \(\) => \(\n  <part name="Bay">\n[\s\S]*\n  <\/part>\n\);\n$/);
  }
});

test("a false the document holds is written, except a feature's suppression", () => {
  // The editor's tools hold these fields as `false` and the file says them: a point's `fixed`, and an extrusion's
  // `symmetric`, `reverse` and `through` (the document says how the extrusion runs).
  const added = written(PLATE, (d) =>
    addFeature(d, { id: "extrude3", name: "Pocket", type: "extrude", profile: { sketch: "sketch2" }, distance: 2, operation: "cut", symmetric: false, reverse: false, through: false } as unknown as Feature),
  );
  for (const said of ["symmetric={false}", "reverse={false}", "through={false}"]) assert.ok(added.includes(said), `${said} is written`);
  // The one false the file never says: a feature that is not suppressed. The document means the same with or without.
  assert.equal(written(added, (d) => updateFeature(d, "extrude3", { suppressed: false } as Partial<Feature>)), added);
});

test("a feature a local helper returns is not removed: the file still runs, and the refusal names the element", () => {
  const fillet = /<fillet[\s\S]*?\/>\n/.exec(PLATE)![0];
  const text = `const Edges = () => (\n  ${fillet.trim()}\n);\n${PLATE.replace(fillet, "<Edges />\n")}`;
  assert.match(refused(text, (d) => removeFeature(d, "fillet1")), /<fillet> in line 2/);
});

// A region's reference names the segments as the file writes them (docs/formats.md, `<sketch>`): a side split in the
// editor is two elements that name the side they were cut from (`of`), so the file, read again, gives the reference it
// gave before the split, and a profile that names it still finds it.
test("a region's reference survives a split of its side, the write and a reload", () => {
  const refs = (d: ThreeDDocument) => closedRegions(sketchOf(d, "sketch1")).map((r) => r.ref);
  const before = refs(run(PLATE).doc);
  assert.deepEqual(before, ["l1+l2+l3+l4"]);
  const split = written(PLATE, (d) => editSketch(d, "sketch1", (s) => splitSegmentAt(s, "l2", { x: 30, y: 5 })));
  assert.equal(split.match(/of="l2"/g)?.length, 2, split);
  assert.ok(!split.includes(`<line id="l2" `), "the side is gone, its pieces are written");
  assert.deepEqual(refs(run(split).doc), before);
});

// A pattern acts like the feature it repeats (docs/formats.md): the file says neither `operation` nor `consumes` and the
// document holds the cut's `consumes`; the editor writes `operation` as an attribute and a new pattern with the cut's
// `consumes`, and the file runs back to the same document.
test("a pattern's operation is its attribute, and a pattern that names no consumes holds its cut's", () => {
  const PARTS = `export default () => (
  <part name="Two boxes">
    <box id="a" name="A" center={[0, 0, 5]} size={[40, 40, 10]} operation="new" />
    <box id="b" name="B" center={[0, 0, 25]} size={[40, 40, 10]} operation="new" />
    <cylinder id="cut" name="Cut" center={[10, 0, -5]} axis={[0, 0, 1]} radius={2} height={50} operation="cut" consumes={["a"]} />
    <circularPattern id="ring" seedFeature="cut" axis={{ type: "datumAxis", axis: "Z" }} count={4} />
  </part>
);
`;
  const { doc } = run(PARTS);
  assert.deepEqual((doc.features.ring as Feature).consumes, ["a"]);
  assert.equal((doc.features.ring as unknown as Record<string, unknown>).operation, undefined);
  const cutting = written(PARTS, (d) => updateFeature(d, "ring", { operation: "cut" } as Partial<Feature>));
  assert.equal(cutting, replaced(PARTS, `count={4} />`, `count={4} operation="cut" />`));
  const more = written(PARTS, (d) => addFeature(d, { id: "row", name: "Row", type: "linearPattern", seedFeature: "cut", direction: [1, 0, 0], spacing: 10, count: 3, operation: "cut" } as unknown as Feature));
  assert.ok(more.includes(`operation="cut"`) && more.includes(`consumes={["a"]}`), more);
});

test("the history's rollback marker and its feature groups are the root's attributes, and reopen as they were", () => {
  const grouped = written(PLATE, (d) => ({ ...d, presentation: { ...d.presentation, groups: [{ id: "g1", name: "Plate and holes", members: ["extrude1", "extrude2"], collapsed: true }], rollback: "extrude1" } }));
  assert.equal(
    grouped,
    replaced(PLATE, `<part name="Mounting plate">`, `<part name="Mounting plate" groups={[{ id: "g1", name: "Plate and holes", members: ["extrude1", "extrude2"], collapsed: true }]} rollback="extrude1">`),
  );
  const reopened = run(grouped).doc;
  assert.equal(reopened.presentation?.rollback, "extrude1");
  assert.deepEqual(reopened.presentation?.groups, [{ id: "g1", name: "Plate and holes", members: ["extrude1", "extrude2"], collapsed: true }]);
  // Rolled to the end and ungrouped, the file is as it was.
  assert.equal(written(grouped, (d) => ({ ...d, presentation: { order: d.presentation?.order } })), PLATE);
});
