// A 3D DOCUMENT IN PYTHON AND IN RUST, EDITED AS THE 3D EDITOR EDITS IT — golden rewrites of the shipped
// `Mounting plate.3d.py` and `Mounting plate.3d.rs` (working/home+user-commandagi+examples/mechanical/code) through the one write-back the TSX
// uses. Each case runs the file as the sandbox does (Pyodide; the local host's Rust compile), edits the document with
// the editor's own document and sketch operations, writes the edit back in the file's language, and checks the new
// text is the old one with the smallest change and that it runs to the edited document (the round trip). The refusals
// are the named cases: a computed attribute, a reorder of the feature list.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/code-source-languages.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { createCodeRun } from "@commandagi/document/code";
import { closeLanguages, repo, runCode, skipPython, skipRust } from "@commandagi/document/code/languages.test-util";
import { addFeature, removeFeature, updateFeature } from "@commandagi/3d-core/document";
import { movePresentation } from "@commandagi/3d-core/feature-graph";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { deleteEntity, insertCircle, insertLine, insertPoint } from "./sketch/edit";
import { documentOfGraph, emptyThreeD, threeDMeaning, writeBackThreeD } from "./code-source";
import { expandPartCode, writeDeclaredThreeD } from "./code-parts";

after(closeLanguages);

const LANGUAGES = [
  { lang: "py" as const, file: "Mounting plate.3d.py", skip: skipPython },
  { lang: "rs" as const, file: "Mounting plate.3d.rs", skip: skipRust },
];

const sketchOf = (d: ThreeDDocument, id: string) => (d.features[id] as Extract<Feature, { type: "sketch" }>).sketch;
/** A sketch edit as the sketch tools make it: the sketch is copied, edited in place, and the feature updated. */
function editSketch(d: ThreeDDocument, id: string, fn: (s: ReturnType<typeof sketchOf>) => void): ThreeDDocument {
  const s = structuredClone(sketchOf(d, id));
  fn(s);
  return updateFeature(d, id, { sketch: s } as Partial<Feature>);
}
const replaced = (text: string, from: string, to: string) => {
  assert.equal(text.split(from).length, 2, `${JSON.stringify(from)} is in the file once`);
  return text.replace(from, to);
};

for (const { lang, file, skip: noToolchain } of LANGUAGES) {
  const path = repo(`working/home+user-commandagi+examples/mechanical/code/${file}`);
  const skip = noToolchain || (!existsSync(path) && `${file} is not written yet`);
  const PLATE = skip ? "" : readFileSync(path, "utf8");
  const run = async (text: string, name = file): Promise<{ graph: OpGraph; doc: ThreeDDocument }> => {
    if (!text.trim()) return { graph: { id: "", nodes: {} }, doc: emptyThreeD("Mounting plate") };
    const graph = (await runCode(name, text)).graph;
    return { graph, doc: documentOfGraph(graph) };
  };
  const written = async (text: string, edit: (d: ThreeDDocument) => ThreeDDocument): Promise<string> => {
    const { graph, doc } = await run(text);
    const next = edit(structuredClone(doc));
    const r = writeBackThreeD(text, graph, doc, next, "Mounting plate", next, { language: lang });
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(threeDMeaning((await run(r.text)).doc), threeDMeaning(next), "the written file declares the edited document");
    return r.text;
  };
  const refused = async (text: string, edit: (d: ThreeDDocument) => ThreeDDocument): Promise<string> => {
    const { graph, doc } = await run(text);
    const next = edit(structuredClone(doc));
    const r = writeBackThreeD(text, graph, doc, next, "Mounting plate", next, { language: lang });
    assert.equal(r.kind, "refused");
    return r.kind === "refused" ? r.reason : "";
  };
  /** An attribute as the file writes it: `distance=6` / `.distance(6)`. */
  const attr = (name: string, value: string) => (lang === "py" ? `${name}=${value}` : `.${name}(${value})`);
  /** An attribute the engine writes as Rust's generic call: a name no element of the file writes as a method. */
  const engineAttr = (name: string, value: string) => (lang === "py" ? `${name}=${value}` : `.attr("${name}", ${value})`);
  const sep = lang === "py" ? ", " : "";

  test(`${file}: runs to the same document as the TSX`, { skip }, async () => {
    const tsx = readFileSync(repo("working/home+user-commandagi+examples/mechanical/code/Mounting plate.3d.tsx"), "utf8");
    assert.equal(threeDMeaning((await run(PLATE)).doc), threeDMeaning((await run(tsx, "Mounting plate.3d.tsx")).doc));
  });

  test(`${file}: a feature's field and a sketch point's position each rewrite one literal`, { skip }, async () => {
    const deeper = await written(PLATE, (d) => updateFeature(d, "extrude1", { distance: 8 } as Partial<Feature>));
    assert.equal(deeper, replaced(PLATE, `${attr("distance", "6")}${sep}${attr("operation", '"new"')}`, `${attr("distance", "8")}${sep}${attr("operation", '"new"')}`));
    const moved = await written(PLATE, (d) => editSketch(d, "sketch2", (s) => void (s.points.h2!.x = 20.5)));
    const h2 = lang === "py" ? `point(id="h2", x=18, y=0)` : `point().id("h2").x(18).y(0)`;
    assert.equal(moved, replaced(PLATE, h2, h2.replace("18", "20.5")));
    // A field the element did not have is added as an attribute.
    const off = await written(PLATE, (d) => updateFeature(d, "fillet1", { suppressed: true } as Partial<Feature>));
    assert.match(off, lang === "py" ? /consumes=\["extrude1"\],\n\s+suppressed=True,\n\s+\),/ : /\.consumes\(\["extrude1"\]\)\n\s+\.attr\("suppressed", true\),/);
  });

  test(`${file}: a new point and circle in a sketch, a deleted constraint`, { skip }, async () => {
    const added = await written(PLATE, (d) =>
      editSketch(d, "sketch2", (s) => {
        const c = insertPoint(s, 0, 12, "h3");
        insertCircle(s, c, 2, "hole3");
      }),
    );
    const [h2, h3, hole2, hole3] =
      lang === "py"
        ? [`point(id="h2", x=18, y=0),`, `point(id="h3", x=0, y=12, fixed=False),`, `circle(id="hole2", center="h2", radius=3),`, `circle(id="hole3", center="h3", radius=2),`]
        : [`point().id("h2").x(18).y(0),`, `point().id("h3").x(0).y(12).attr("fixed", false),`, `circle().id("hole2").center("h2").radius(3),`, `circle().id("hole3").center("h3").radius(2),`];
    const indent = lang === "py" ? "        " : "            ";
    assert.equal(added, replaced(replaced(PLATE, `${h2}\n`, `${h2}\n${indent}${h3}\n`), `${hole2}\n`, `${hole2}\n${indent}${hole3}\n`));
    const c4 = lang === "py" ? `${indent}constraint(id="c4", kind="vertical", entities=["l4"]),\n` : `${indent}constraint().id("c4").kind("vertical").entities(["l4"]),\n`;
    assert.equal(await written(PLATE, (d) => editSketch(d, "sketch1", (s) => deleteEntity(s, "c4"))), replaced(PLATE, c4, ""));
  });

  test(`${file}: a new feature after the last one, its name imported; deleting features removes their elements`, { skip }, async () => {
    const chamfered = await written(PLATE, (d) => addFeature(d, { id: "chamfer1", name: "Chamfer", type: "chamfer", edges: [{ kind: "edge", signature: { point: [0, 0, 6] } }], distance: 1 } as unknown as Feature));
    if (lang === "py") {
      assert.match(chamfered, /^from commandagi\.design\.threed import body, chamfer, circle, constraint, extrude, fillet, line, parameter, part, point, sketch$/m);
      assert.match(chamfered, /consumes=\["extrude1", "fillet1"\]\),\n    chamfer\(\n        id="chamfer1",\n        name="Chamfer",\n        edges=\[\{"kind": "edge", "signature": \{"point": \[0, 0, 6\]\}\}\],\n        distance=1,\n        consumes=\["extrude1", "extrude2", "fillet1"\],\n    \),\n\n    body\(/);
    } else {
      // `use commandagi::design::threed::*;` already brings every name in.
      const chamfer = ["chamfer()", '.id("chamfer1")', '.name("Chamfer")', '.edges(json(r#"[{"kind":"edge","signature":{"point":[0,0,6]}}]"#))', ".distance(1)", '.consumes(["extrude1", "extrude2", "fillet1"]),'];
      const lines = `            .consumes(["extrude1", "fillet1"]),\n        ${chamfer.join("\n            ")}\n\n        body()`;
      assert.ok(chamfered.includes(lines), chamfered);
    }
    const plain = await written(PLATE, (d) => removeFeature(removeFeature(d, "extrude2"), "sketch2"));
    assert.ok(!plain.includes("sketch2") && !plain.includes("circle("), "the hole sketch and its cut are gone");
    assert.ok(plain.includes("Two mounting holes, cut through."), "a comment is kept");
  });

  test(`${file}: a curve in space and a sweep along it are written as elements, and an edit to either rewrites its literal`, { skip }, async () => {
    const lead = { id: "lead", name: "Lead", type: "curve", kind: "spline", points: [[0, 0, 0], [30, 10, 15], [60, 0, 40]], startTangent: [1, 0, 0], endTangent: [1, -1, 0] };
    const hose = { id: "hose", name: "Hose", type: "sweep", profile: { sketch: "sketch2" }, path: { curve: "lead" }, operation: "new", frame: "frenet" };
    const swept = await written(PLATE, (d) => addFeature(addFeature(d, lead as unknown as Feature), hose as unknown as Feature));
    const flat = swept.replace(/\n\s*\./g, ".");
    assert.ok(flat.includes(lang === "py" ? "curve(" : 'curve().id("lead")'), swept);
    assert.ok(flat.includes(lang === "py" ? 'sweep(' : 'sweep().id("hose")'), swept);
    const turned = await written(swept, (d) => updateFeature(d, "hose", { frame: "minimal" } as Partial<Feature>));
    assert.ok(turned.includes('"minimal"') && !turned.includes('"frenet"'), turned);
    const moved = await written(swept, (d) => updateFeature(d, "lead", { endTangent: [0, 0, 1] } as Partial<Feature>));
    assert.ok(/\[0, 0, 1\]|\[0,0,1\]/.test(moved), moved);
    // Hand-written, a field is the method (keyword) of its name, and the editor rewrites that literal in place.
    const curveLine = lang === "py" ? `curve(id="lead", points=[[0, 0, 0], [30, 10, 15]], start_tangent=[1, 0, 0], end_tangent=[0, 0, 1])` : `curve().id("lead").points(json("[[0, 0, 0], [30, 10, 15]]")).start_tangent([1, 0, 0]).end_tangent([0, 0, 1])`;
    const own = lang === "py" ? `from commandagi.design.threed import curve, part\n\ndef main():\n    return part(${curveLine}, name="Mounting plate")\n` : `use commandagi::design::threed::*;\n\nfn document() -> El {\n    part([${curveLine}]).name("Mounting plate")\n}\n`;
    const edited = await written(own, (d) => updateFeature(d, "lead", { endTangent: [1, 0, 1] } as Partial<Feature>));
    assert.equal(edited, replaced(own, lang === "py" ? "end_tangent=[0, 0, 1]" : ".end_tangent([0, 0, 1])", lang === "py" ? "end_tangent=[1, 0, 1]" : ".end_tangent([1, 0, 1])"));
  });

  test(`${file}: a body's engineering data, a joint and a drawing sheet are elements in the file's language`, { skip }, async () => {
    const sheet = { id: "sheet1", size: "A3" as const, scale: 1, projection: "first-angle" as const, views: [{ id: "front", view: "front" as const }], hiddenLines: true, holeCallouts: true, overallDimensions: true };
    const text = await written(PLATE, (d) => ({
      ...d,
      bodyMeta: { extrude1: { ...d.bodyMeta.extrude1!, engineering: { material: "6061-T6", process: "cnc-milling" as const } } },
      dynamics: { joints: [{ id: "j1", kind: "revolute" as const, a: "extrude1", anchor: [0, 0, 0] as [number, number, number], limits: [-1, 1] as [number, number] }] },
      drawings: [sheet],
      views: [{ id: "ferry", name: "Ride the ferry", camera: { target: [0, 0, 0], radius: 3e6, theta: 0.5, phi: 1 }, ride: { target: "vessel-367123450", view: "chase" } }],
    }));
    assert.match(text.replace(/\n\s*\./g, "."), lang === "py" ? /view\(\s*id="ferry",\s*name="Ride the ferry"/ : /view\(\)\.id\("ferry"\)\.name\("Ride the ferry"\)/);
    assert.deepEqual((await run(text)).doc.views?.[0]?.ride, { target: "vessel-367123450", view: "chase" });
    // Read flat, a call the engine broke over lines is the same call.
    assert.ok(text.replace(/\n\s*\./g, ".").includes(lang === "py" ? `joint(id="j1", kind="revolute", a="extrude1"` : `joint().id("j1").kind("revolute").a("extrude1")`), text);
    assert.ok(text.includes(lang === "py" ? `sheet(` : `sheet()`) && text.includes("6061-T6"), text);
    // A joint's limit is one literal, as in the TSX.
    const wider = await written(text, (d) => ({ ...d, dynamics: { joints: d.dynamics!.joints!.map((j) => ({ ...j, limits: [-2, 2] as [number, number] })) } }));
    assert.equal(wider, replaced(text, engineAttr("limits", "[-1, 1]"), engineAttr("limits", "[-2, 2]")));
  });

  test(`${file}: an attribute the file computes from its own numbers is written into the number that sets it`, { skip }, async () => {
    // The plate's thickness and its holes' spacing as numbers the file names, as a product's file writes them.
    const extrude = (v: string) => `${attr("distance", v)}${sep}${attr("operation", '"new"')}`;
    let named = replaced(PLATE, extrude("6"), extrude(lang === "py" ? "T" : "t"));
    named =
      lang === "py"
        ? replaced(named, "result = part(", "T = 6\nHOLE = 18\n\nresult = part(")
        : replaced(named, "fn document() -> El {\n", "fn document() -> El {\n    let t = 6;\n    let hole = 18;\n");
    const hole = (x: string) => (lang === "py" ? `point(id="h2", x=${x}, y=0)` : `point().id("h2").x(${x}).y(0)`);
    named = replaced(replaced(named, hole("18"), hole(lang === "py" ? "HOLE" : "hole")), lang === "py" ? 'x=-18' : ".x(-18)", lang === "py" ? "x=-HOLE" : ".x(-hole)");
    const t0 = performance.now();
    const graph = (await runCode(file, named, {}, true)).graph;
    const ms = Math.round(performance.now() - t0);
    const doc = documentOfGraph(graph);
    const write = (next: ThreeDDocument, choice: { changeAll?: boolean } = {}) => writeBackThreeD(named, graph, doc, next, "Mounting plate", next, { language: lang, ...choice });
    // The thickness: `T` alone sets the plate's distance, so the edit is written there.
    const thicker = updateFeature(structuredClone(doc), "extrude1", { distance: 8 } as Partial<Feature>);
    const w = write(thicker);
    assert.equal(w.kind, "ok", w.kind === "refused" ? w.reason : "");
    const text = w.kind === "ok" ? w.text : "";
    assert.equal(text, replaced(named, lang === "py" ? "T = 6\n" : "let t = 6;", lang === "py" ? "T = 8\n" : "let t = 8;"));
    assert.equal(threeDMeaning((await run(text)).doc), threeDMeaning(thicker), "the written file declares the edited document");
    // The second hole's x: `HOLE` places both holes, so the edit asks; the choice writes it and both holes move.
    const wider = editSketch(structuredClone(doc), "sketch2", (s) => void (s.points.h2!.x = 20));
    const asked = write(wider);
    const line = named.split("\n").findIndex((l) => l.includes(lang === "py" ? "HOLE = 18" : "let hole = 18;")) + 1;
    assert.equal(asked.kind === "refused" ? asked.reason : asked.kind, `Hole circles's point h2's x is set by the 18 in line ${line}, which sets 2 values of Hole circles; change all of them in the code`);
    assert.deepEqual(asked.kind === "refused" ? asked.choice : null, { kind: "changeAll", parts: ["Hole circles"] });
    const all = write(wider, { changeAll: true });
    assert.equal(all.kind === "ok" ? all.text : all.reason, replaced(named, lang === "py" ? "HOLE = 18" : "let hole = 18;", lang === "py" ? "HOLE = 20" : "let hole = 20;"));
    const both = documentOfGraph((await runCode(file, all.kind === "ok" ? all.text : "")).graph);
    assert.deepEqual([sketchOf(both, "sketch2").points.h1!.x, sketchOf(both, "sketch2").points.h2!.x], [-20, 20]);
    console.log(`${file}: a traced run took ${ms} ms`);
  });

  test(`${file}: refused by name — a computed attribute, a reorder of the feature list`, { skip }, async () => {
    const computed = replaced(PLATE, attr("radius", "2"), attr("radius", "1 + 1"));
    const line = computed.split("\n").findIndex((l) => l.includes(attr("radius", "1 + 1"))) + 1;
    assert.equal(await refused(computed, (d) => updateFeature(d, "fillet1", { radius: 3 } as Partial<Feature>)), `Top edges's radius is computed by \`1 + 1\` in line ${line}; change it in the code`);
    assert.match(await refused(PLATE, (d) => movePresentation(d, "sketch2", 0)), /the order of the feature list is the order of the elements in the file/);
  });

  test(`${file}: the first edit of an empty file writes the document in the file's language`, { skip }, async () => {
    const text = await written("", (d) => {
      const sketch = { points: {}, segments: {}, constraints: {}, pointOrder: [], segmentOrder: [], constraintOrder: [] };
      let next = addFeature(d, { id: "sk", name: "Sketch1", type: "sketch", plane: { type: "datum", plane: "plane_xy" }, sketch } as unknown as Feature);
      next = editSketch(next, "sk", (s) => void insertCircle(s, insertPoint(s, 0, 0, "c"), 5, "o"));
      return addFeature(next, { id: "ex", name: "Extrude1", type: "extrude", profile: { sketch: "sk" }, distance: 3, operation: "new" } as unknown as Feature);
    });
    const comment = "Mounting plate: a 3D part in code. The 3D editor writes each edit to this file; edit it here as well.";
    if (lang === "py")
      assert.equal(
        text,
        [
          `# ${comment}`,
          "from commandagi.design.threed import circle, extrude, part, point, sketch",
          "",
          "result = part(",
          "    sketch(",
          '        point(id="c", x=0, y=0, fixed=False),',
          '        circle(id="o", center="c", radius=5),',
          '        id="sk",',
          '        name="Sketch1",',
          '        plane={"type": "datum", "plane": "plane_xy"},',
          "    ),",
          '    extrude(id="ex", name="Extrude1", profile={"sketch": "sk"}, distance=3, operation="new"),',
          '    name="Mounting plate",',
          ")",
          "",
        ].join("\n"),
      );
    else assert.match(text, /^\/\/ Mounting plate: a 3D part in code\.[^\n]*\nuse commandagi::design::threed::\*;\n\nfn document\(\) -> El \{\n    part\(\[\n/);
  });

  test(`${file}: a sketch started empty opens for its first entity, each entity on a line of its own; taking it back closes the sketch`, { skip }, async () => {
    // The editor's order: Sketch writes an empty sketch, then each drawn entity is its own edit.
    const empty = { points: {}, segments: {}, constraints: {}, pointOrder: [], segmentOrder: [], constraintOrder: [] };
    const started = await written("", (d) => addFeature(d, { id: "sk", name: "Sketch1", type: "sketch", plane: { type: "datum", plane: "plane_xy" }, sketch: empty } as unknown as Feature));
    const sketchLine = started.split("\n").find((l) => l.includes("sketch("))!;
    assert.ok(started.includes(`    ${sketchLine.trim()}\n`) && !sketchLine.includes("point"), started);
    const one = await written(started, (d) => editSketch(d, "sk", (s) => void insertPoint(s, 0, 0, "a")));
    const two = await written(one, (d) => editSketch(d, "sk", (s) => void insertPoint(s, 10, 0, "b")));
    const lines = two.split("\n");
    const a = lines.findIndex((l) => l.includes('"a"')), b = lines.findIndex((l) => l.includes('"b"'));
    assert.equal(b, a + 1, two);
    for (const i of [a, b]) assert.match(lines[i]!, /^\s+point\(.*,$/, "a point alone on its line");
    if (lang === "py") assert.match(lines[b + 1]!, /^\s+id="sk", name="Sketch1", plane=/, "the sketch's keywords stay as they were written, after its entities");
    // (Python keeps the import the point brought.)
    const undone = await written(one, (d) => editSketch(d, "sk", (s) => deleteEntity(s, "a")));
    // Rust writes the point's fields as `attr` calls (a name no element of an empty file writes as a method), so the
    // sketch's one child is too long for its brackets' line: taking it back empties the list and keeps those lines.
    if (lang === "py")
      assert.equal(undone, started.replace("import part, sketch", "import part, point, sketch"), "undoing the first point gives the sketch back as it was written");
    else assert.equal(undone, started.replace("sketch([])", "sketch([\n        ])"), "undoing the first point closes the sketch again");
  });

  test(`${file}: as a code part of another document, an edit to what it declares is written into it`, { skip }, async () => {
    // A code part takes its values as the file's params: the plate without its <parameter>.
    const param = PLATE.split("\n").find((l) => l.includes('"thickness"'))!;
    const PART = replaced(PLATE, `${param}\n`, "").replace("parameter, part", "part");
    const codeRun = createCodeRun({ read: async (p) => (p === file ? PART : null), execute: async (input) => runCode(input.path, input.source, input.inputs) });
    const stored = { ...emptyThreeD("Holder"), features: { plate: { id: "plate", name: "Plate", type: "code", source: file } as Feature } };
    const { doc, errors } = await expandPartCode(stored, codeRun);
    assert.deepEqual(errors, {});
    const entry = await codeRun(file, {});
    const id = Object.keys(doc.features).find((k) => k.endsWith("/extrude1"))!;
    const thicker = { ...doc, features: { ...doc.features, [id]: { ...doc.features[id]!, distance: 9 } as Feature } };
    const r = writeDeclaredThreeD(thicker, (s) => (s === file ? { text: PART, graph: entry.graph! } : undefined));
    assert.deepEqual(r.kind === "ok" ? r.writes : r, [{ source: file, text: replaced(PART, `${attr("distance", "6")}${sep}${attr("operation", '"new"')}`, `${attr("distance", "9")}${sep}${attr("operation", '"new"')}`) }]);
  });
}

test("a blank Python part of calls: a sketch started empty, a point, lines until it closes, a line removed, each written as the builder's call and read back", { skip: skipPython }, async () => {
  const name = "Blank.3d.py";
  let text = `from commandagi.design import part\n\n\ndef main():\n    def body():\n        pass\n    return part("Blank", body)\n`;
  /** One edit of the document the file declares now, written into it and run again: the line the sketch is on. */
  const step = async (edit: (d: ThreeDDocument) => ThreeDDocument) => {
    const graph = (await runCode(name, text)).graph;
    const doc = documentOfGraph(graph);
    const next = edit(structuredClone(doc));
    const r = writeBackThreeD(text, graph, doc, next, "Blank", next, { language: "py", map: graph.meta?.sourceMap });
    if (r.kind !== "ok") assert.fail(r.reason);
    text = r.text;
    const sketch = Object.values(documentOfGraph((await runCode(name, text)).graph).features).find((f) => f.type === "sketch")!;
    const [mine] = Object.values(next.features).filter((f) => f.type === "sketch");
    const lines = (f: Feature) => {
      const s = (f as Extract<Feature, { type: "sketch" }>).sketch;
      return [Object.keys(s.points).length, Object.values(s.segments).map((g) => g.type)];
    };
    assert.deepEqual(lines(sketch), lines(mine!), "the file draws what the editor drew");
    return text.split("\n").find((l) => l.includes("sketch("))!.trim();
  };
  const id = (d: ThreeDDocument) => Object.values(d.features).find((f) => f.type === "sketch")!.id;
  const at = (d: ThreeDDocument, x: number, y: number) => {
    const s = sketchOf(d, id(d));
    return s.pointOrder.find((p) => s.points[p]!.x === x && s.points[p]!.y === y)!;
  };
  const empty = { points: {}, segments: {}, constraints: {}, pointOrder: [], segmentOrder: [], constraintOrder: [] };
  assert.equal(await step((d) => addFeature(d, { id: "s", name: "Sketch1", type: "sketch", plane: { type: "datum", plane: "plane_xy" }, sketch: empty } as unknown as Feature)), `sketch1 = sketch("XY", lambda s: s, name="Sketch1")`);
  assert.ok(text.startsWith("from commandagi.design import part, sketch\n"), text);
  assert.equal(await step((d) => editSketch(d, id(d), (s) => void insertPoint(s, 0, 0))), `sketch1 = sketch("XY", lambda s: s.point([0, 0]), name="Sketch1")`);
  assert.equal(await step((d) => editSketch(d, id(d), (s) => void insertLine(s, at(d, 0, 0), insertPoint(s, 30, 0)))), `sketch1 = sketch("XY", lambda s: s.line([[0, 0], [30, 0]]), name="Sketch1")`);
  await step((d) => editSketch(d, id(d), (s) => void insertLine(s, at(d, 30, 0), insertPoint(s, 30, 30))));
  assert.equal(await step((d) => editSketch(d, id(d), (s) => void insertLine(s, at(d, 30, 30), at(d, 0, 0)))), `sketch1 = sketch("XY", lambda s: s.polygon([[0, 0], [30, 0], [30, 30]]), name="Sketch1")`);
  const closing = (d: ThreeDDocument) => {
    const s = sketchOf(d, id(d));
    return s.segmentOrder.find((g) => (s.segments[g] as unknown as { a: string }).a === at(d, 30, 30))!;
  };
  assert.equal(await step((d) => editSketch(d, id(d), (s) => deleteEntity(s, closing(d)))), `sketch1 = sketch("XY", lambda s: s.line([[0, 0], [30, 0], [30, 30]]), name="Sketch1")`);
});
