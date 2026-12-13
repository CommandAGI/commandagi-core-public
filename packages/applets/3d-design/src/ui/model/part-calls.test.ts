// A 3D DOCUMENT IN THE SDK'S CALL FORM: a `.3d.tsx` that says `part("…", () => …)`. The editor opens it as any document,
// and an edit is written into the literals of the calls that declared it (`./part-calls.ts`), in TypeScript and Python.
//
// Run:  cd packages/applets/3d-design && node --import tsx --test src/ui/model/part-calls.test.ts
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { runCodeSource } from "@commandagi/document/code/runner";
import { closeLanguages, runCode, skipPython } from "@commandagi/document/code/languages.test-util";
import type { OpGraph } from "@commandagi/document/graph";
import type { Sketch } from "@commandagi/3d-core/sketch/types";
import type { Feature, ThreeDDocument } from "@commandagi/3d-core/types";
import { documentOfGraph, threeDMeaning, writeBackThreeD } from "./code-source";
import { writeThreeD } from "./data-files";
import { deleteEntity, insertLine, insertPoint, nearestPoint } from "./sketch/edit";
import { closedRegions, splitSegmentAt } from "@commandagi/2d-core/sketch";

after(closeLanguages);

const TSX = `import { part, box, cylinder, extrude, revolve, sketch, subtract } from "commandagi/design";

export const params = { width: { default: 60, unit: "mm" } };

export default ({ width }: { width: number }) =>
  part("Bracket", () => {
    const plate = box({ size: [width, 40, 5], center: [0, 0, 2.5], name: "Plate" });
    const lid = box({
      size: [20, 20, 2], // a comment stays
      name: "Lid",
    });
    const outline = sketch("XY", (s) => s.rect({ size: [10, 10] }), { name: "Outline" });
    const post = extrude(outline, { distance: 12, name: "Post" });
    const ring = revolve(outline, { axis: "X", angle: 90, name: "Ring" });
    const pin = cylinder({ radius: 1.5, height: 5, name: "Pin" });
    const pegs = [-1, 1].map((s) => cylinder({ base: [s * 10, 0, 0], radius: 1, height: 5, name: "Peg" }));
    return subtract(plate, pin, ...pegs, lid, post, ring);
  });
`;
const run = (text = TSX, path = "Bracket.3d.tsx") => runCodeSource({ path, source: text, inputs: {} }).graph;
const named = (doc: ThreeDDocument, name: string) => Object.values(doc.features).find((f) => f.name === name)! as Feature & Record<string, unknown>;
const change = (doc: ThreeDDocument, name: string, fields: Record<string, unknown>): ThreeDDocument => {
  const f = named(doc, name);
  return { ...doc, features: { ...doc.features, [f.id]: { ...f, ...fields } as Feature } };
};
function edit(text: string, graph: OpGraph, doc: ThreeDDocument, next: ThreeDDocument, language: "tsx" | "py" = "tsx") {
  return writeBackThreeD(text, graph, doc, next, "Bracket", next, { language, map: graph.meta?.sourceMap });
}

test("a part() in a .3d.tsx opens as a document, and an edit changes only the literals it names", () => {
  const graph = run();
  const doc = documentOfGraph(graph);
  assert.equal(doc.name, "Bracket");
  assert.ok(doc.planes.plane_xy, "it has the built-in planes");
  assert.equal(named(doc, "Post").type, "extrude");

  // A dimension of one number of a list: that number alone, however the list is written.
  const taller = edit(TSX, graph, doc, change(doc, "Lid", { size: [20, 20, 3] }));
  assert.deepEqual(taller, { kind: "ok", text: TSX.replace("size: [20, 20, 2], // a comment", "size: [20, 20, 3], // a comment") });
  // A move: the key the field has in the call (a cylinder's `center` is its `base`), added when the call has none.
  const moved = edit(TSX, graph, doc, change(doc, "Pin", { center: [1, 2, 0] }));
  assert.deepEqual(moved, { kind: "ok", text: TSX.replace(`cylinder({ radius: 1.5, height: 5, name: "Pin" })`, `cylinder({ radius: 1.5, height: 5, name: "Pin", base: [1, 2, 0] })`) });
  // On several lines, a new key takes a line of its own after the last.
  const lid = edit(TSX, graph, doc, change(doc, "Lid", { center: [0, 0, 8] }));
  assert.deepEqual(lid, { kind: "ok", text: TSX.replace(`      name: "Lid",\n`, `      name: "Lid",\n      center: [0, 0, 8],\n`) });
  // A key of an object after the call's other arguments, and a field the SDK stores in other units.
  assert.deepEqual(edit(TSX, graph, doc, change(doc, "Post", { distance: 14 })), { kind: "ok", text: TSX.replace("distance: 12", "distance: 14") });
  assert.deepEqual(edit(TSX, graph, doc, change(doc, "Ring", { angle: Math.PI })), { kind: "ok", text: TSX.replace("angle: 90", "angle: 180") });
  assert.deepEqual(edit(TSX, graph, doc, change(doc, "Outline", { name: "Profile" })), { kind: "ok", text: TSX.replace(`{ name: "Outline" }`, `{ name: "Profile" }`) });

  // The editor's own door to the file.
  const door = writeThreeD(TSX, graph, doc, change(doc, "Post", { distance: 14 }), "Bracket", { language: "tsx" });
  assert.deepEqual(door, { kind: "ok", text: TSX.replace("distance: 12", "distance: 14"), files: {} });

  // The written file declares the edit.
  const again = documentOfGraph(run(moved.kind === "ok" ? moved.text : TSX));
  assert.equal(threeDMeaning(again), threeDMeaning(change(doc, "Pin", { center: [1, 2, 0] })));
});

test("what a call cannot say is refused by name and line, and the file is not written", () => {
  const graph = run();
  const doc = documentOfGraph(graph);
  const reason = (next: ThreeDDocument) => {
    const r = edit(TSX, graph, doc, next);
    return r.kind === "refused" ? r.reason : "written";
  };
  const wider = doc.features[named(doc, "Plate").id] as unknown as { size: number[] };
  assert.equal(reason(change(doc, "Plate", { size: [70, ...wider.size.slice(1)] })), "Plate's size[0] is computed by `width` in line 7; change it in the code");
  const peg = Object.values(doc.features).find((f) => f.name === "Peg")!;
  assert.match(reason({ ...doc, features: { ...doc.features, [peg.id]: { ...peg, radius: 2 } as Feature } }), /^Peg comes from the cylinder\(…\) in line 16, which runs 2 times/);
  assert.equal(reason(change(doc, "Pin", { suppressed: true })), "Pin's suppressed has no key of the cylinder call in line 15; change it in the code");
  assert.equal(reason(change(doc, "Post", { profile: { sketch: "plane_xy" } })), "Post's profile has no key of the extrude call in line 13; change it in the code");
  const { [named(doc, "Plate").id]: _gone, ...rest } = doc.features;
  assert.equal(reason({ ...doc, features: rest }), "Plate comes from the box(…) in line 7, and `plate` is used in line 17; removing the call would change that code. Remove it in the code");
  assert.equal(reason({ ...doc, features: { ...doc.features, extra: { id: "extra", name: "Extra", type: "loft", profiles: [] } as unknown as Feature } }), "Extra is not declared by a call of the file; write it in the code");
  assert.equal(reason({ ...doc, parameters: { d: { name: "d", expression: "1" } } as unknown as ThreeDDocument["parameters"] }), "a change outside the features is not written into a part of calls; change it in the code");
});

test("an array written with a key spread, or an object after a spread, is not written over", () => {
  const text = `import { part, box } from "commandagi/design";
const base = { center: [1, 2, 3] as [number, number, number] };
export default part("P", () => box({ size: [1, 2, 3], ...base, name: "Spread" }));
`;
  const graph = run(text, "P.3d.tsx");
  const doc = documentOfGraph(graph);
  const r = edit(text, graph, doc, change(doc, "Spread", { size: [2, 2, 3] }));
  assert.equal(r.kind === "refused" ? r.reason : "written", "Spread's size is computed by `...base` in line 3; change it in the code");
});

test("a call by an imported alias, or through the module as an object, is the same call", () => {
  const text = `import { box as block } from "commandagi/design";
import * as cad from "commandagi/design";
export default cad.part("P", () => cad.union(block({ size: [1, 2, 3], name: "A" }), cad.box({ size: [4, 5, 6], name: "B" })));
`;
  const graph = run(text, "P.3d.tsx");
  const doc = documentOfGraph(graph);
  assert.deepEqual(edit(text, graph, doc, change(doc, "A", { size: [1, 2, 9] })), { kind: "ok", text: text.replace("[1, 2, 3]", "[1, 2, 9]") });
  assert.deepEqual(edit(text, graph, doc, change(doc, "B", { size: [7, 5, 6] })), { kind: "ok", text: text.replace("[4, 5, 6]", "[7, 5, 6]") });
});

const PY = `from commandagi.design import part, box, cylinder, subtract


def main(width=60):
    def body():
        plate = box(size=(width, 40, 5), name="Plate")
        pin = cylinder(radius=1.5, height=5, base=(1, 2, 0), name="Pin")
        return subtract(plate, pin)
    return part("Bracket", body)
`;
test("a part in Python: an edit changes the keyword's literal; a computed one is refused by name and line", { skip: skipPython }, async () => {
  const graph = (await runCode("Bracket.3d.py", PY)).graph;
  const doc = documentOfGraph(graph);
  assert.deepEqual(edit(PY, graph, doc, change(doc, "Pin", { center: [3, 2, 0] }), "py"), { kind: "ok", text: PY.replace("base=(1, 2, 0)", "base=(3, 2, 0)") });
  assert.deepEqual(edit(PY, graph, doc, change(doc, "Pin", { radius: 2 }), "py"), { kind: "ok", text: PY.replace("radius=1.5", "radius=2") });
  const r = edit(PY, graph, doc, change(doc, "Plate", { size: [70, 40, 5] }), "py");
  assert.equal(r.kind === "refused" ? r.reason : "written", "Plate's size[0] is computed by `width` in line 6; change it in the code");
});

// ── Calls added, removed and moved ────────────────────────────────────────────────────────────────────────────────

const without = (doc: ThreeDDocument, name: string): ThreeDDocument => {
  const { [named(doc, name).id]: _gone, ...features } = doc.features;
  return { ...doc, features };
};
const adding = (doc: ThreeDDocument, f: Record<string, unknown>): ThreeDDocument => ({ ...doc, features: { ...doc.features, [String(f.id)]: f as unknown as Feature } });
const written = (r: ReturnType<typeof edit>) => (r.kind === "ok" ? r.text : assert.fail(r.reason));
const A_HOLE = { id: "h", name: "Hole 1", type: "hole", face: { kind: "face", signature: { point: [0, 0, 5], normal: [0, 0, 1] } }, positions: [[10, 5, 9]], diameter: 3, depth: 5, through: false, style: "simple" };
/** What a reopened feature declares, by name (ids are the run's). */
const said = (doc: ThreeDDocument, name: string, ...keys: string[]) => {
  const f = named(doc, name);
  return Object.fromEntries(["type", ...keys].map((k) => [k, f[k]]));
};

const ROUNDED = `import { part, box, fillet } from "commandagi/design";

export default part("Plate", () => {
  const plate = box({ size: [60, 40, 5], center: [0, 0, 2.5], name: "Plate" });
  const rounded = fillet(plate, { radius: 1, edges: [{ at: [30, 0, 5] }], name: "Round" });
  return rounded;
});
`;
const P = "Plate.3d.tsx";
test("a hole added goes after the file's last call as a new const named by the feature, and the part returns it; reopened, it cuts there", () => {
  const graph = run(ROUNDED, P);
  const doc = documentOfGraph(graph);
  const text = written(edit(ROUNDED, graph, doc, adding(doc, A_HOLE)));
  assert.equal(
    text,
    ROUNDED.replace("box, fillet }", "box, fillet, hole }").replace(
      "  return rounded;",
      `  const hole1 = hole(rounded, { at: [10, 5, 5], diameter: 3, depth: 5, name: "Hole 1" });\n  return hole1;`,
    ),
  );
  const again = documentOfGraph(run(text, P));
  assert.deepEqual(said(again, "Hole 1", "radius", "height", "center", "operation"), { type: "cylinder", radius: 1.5, height: 5, center: [10, 5, 0], operation: "cut" });
  // A second one acts on the first: the variable the part returns now.
  const twice = written(edit(text, run(text, P), again, adding(again, { ...A_HOLE, id: "h2", name: "Hole 2", positions: [[-10, 5, 5]] })));
  assert.ok(twice.includes(`const hole2 = hole(hole1, { at: [-10, 5, 5], diameter: 3, depth: 5, name: "Hole 2" });\n  return hole2;`), twice);
});

test("a call the part returns is named first, and an arrow with no block takes one", () => {
  const block = `import { part, box, cylinder, subtract } from "commandagi/design";
export default part("P", () => {
  const plate = box({ size: [9, 9, 9], name: "B" });
  return subtract(plate, cylinder({ radius: 1, height: 9, name: "C" }));
});
`;
  const g = run(block, "P.3d.tsx");
  const d = documentOfGraph(g);
  const named1 = written(edit(block, g, d, adding(d, A_HOLE)));
  assert.ok(named1.includes(`  const body = subtract(plate, cylinder({ radius: 1, height: 9, name: "C" }));\n  const hole1 = hole(body, {`), named1);
  assert.ok(named1.includes("  return hole1;\n"), named1);
  assert.equal(said(documentOfGraph(run(named1, "P.3d.tsx")), "Hole 1", "operation").operation, "cut");

  const arrow = `import { part, box } from "commandagi/design";\nexport default part("P", () => box({ size: [9, 9, 9], name: "B" }));\n`;
  const ga = run(arrow, "P.3d.tsx");
  const da = documentOfGraph(ga);
  const opened = written(edit(arrow, ga, da, adding(da, A_HOLE)));
  assert.equal(
    opened,
    `import { part, box, hole } from "commandagi/design";
export default part("P", () => {
  const body = box({ size: [9, 9, 9], name: "B" });
  const hole1 = hole(body, { at: [10, 5, 5], diameter: 3, depth: 5, name: "Hole 1" });
  return hole1;
});
`,
  );
});

test("a blank part takes a sketch and an extrude from the editor, each its own const, and reads back", () => {
  const blank = `import { part } from "commandagi/design";\n\nexport default part("Blank", () => {});\n`;
  const g = run(blank, "Blank.3d.tsx");
  const d = documentOfGraph(g);
  assert.deepEqual(Object.keys(d.features), []);
  const sketch = {
    id: "s", name: "Sketch1", type: "sketch", plane: { type: "datum", plane: "plane_xy" },
    sketch: {
      points: { a: { id: "a", x: 0, y: 0 }, b: { id: "b", x: 20, y: 0 }, c: { id: "c", x: 20, y: 10 }, d: { id: "d", x: 0, y: 10 } },
      segments: { l1: { id: "l1", type: "line", a: "a", b: "b" }, l2: { id: "l2", type: "line", a: "b", b: "c" }, l3: { id: "l3", type: "line", a: "c", b: "d" }, l4: { id: "l4", type: "line", a: "d", b: "a" } },
      constraints: { h: { id: "h", type: "horizontal", segment: "l1" } }, pointOrder: ["a", "b", "c", "d"], segmentOrder: ["l1", "l2", "l3", "l4"], constraintOrder: ["h"],
    },
  };
  const one = written(edit(blank, g, d, adding(d, sketch)));
  assert.ok(one.includes(`const sketch1 = sketch("XY", (s) => s.polygon([[0, 0], [20, 0], [20, 10], [0, 10]]), { name: "Sketch1" });`), one);
  const g1 = run(one, "Blank.3d.tsx");
  const d1 = documentOfGraph(g1);
  const two = written(edit(one, g1, d1, adding(d1, { id: "e", name: "Extrude1", type: "extrude", profile: { sketch: named(d1, "Sketch1").id }, distance: 5, operation: "new" })));
  assert.equal(
    two,
    `import { part, sketch, extrude } from "commandagi/design";

export default part("Blank", () => {
  const sketch1 = sketch("XY", (s) => s.polygon([[0, 0], [20, 0], [20, 10], [0, 10]]), { name: "Sketch1" });
  const extrude1 = extrude(sketch1, { distance: 5, name: "Extrude1" });
  return extrude1;
});
`,
  );
  assert.equal(said(documentOfGraph(run(two, "Blank.3d.tsx")), "Extrude1", "distance").distance, 5);
});

test("what no key of a new call says is refused by name, and a feature with no call is refused", () => {
  const graph = run(ROUNDED, P);
  const doc = documentOfGraph(graph);
  const reason = (f: Record<string, unknown>) => {
    const r = edit(ROUNDED, graph, doc, adding(doc, f));
    return r.kind === "refused" ? r.reason : "written";
  };
  assert.equal(reason({ ...A_HOLE, through: true }), "Hole 1's through has no key of the hole call; write it in the code");
  // An arc is no call of the builder's.
  const arc = { points: { c: { id: "c", x: 0, y: 0 }, a: { id: "a", x: 1, y: 0 }, b: { id: "b", x: 0, y: 1 } }, segments: { r: { id: "r", type: "arc", center: "c", start: "a", end: "b", radius: 1 } }, constraints: {}, pointOrder: ["c", "a", "b"], segmentOrder: ["r"], constraintOrder: [] };
  assert.equal(reason({ id: "s", name: "Sketch1", type: "sketch", plane: { type: "datum", plane: "plane_xy" }, sketch: arc }), "Sketch1 draws what no call of a sketch says: each piece must be a point, a chain of lines (open or closed) or a circle. Draw it in the code");
  assert.equal(reason({ ...A_HOLE, style: "counterbore" }), "Hole 1's style has no key of the hole call; write it in the code");
  assert.equal(reason({ id: "e", name: "E", type: "extrude", profile: { sketch: "nope" }, distance: 2, operation: "new" }), "E uses nope, which the file holds in no variable; write it in the code");
});

test("a fillet removed takes its call away and the code that used it reads its target; a tool removed leaves its boolean", () => {
  const graph = run(ROUNDED, P);
  const doc = documentOfGraph(graph);
  const text = written(edit(ROUNDED, graph, doc, without(doc, "Round")));
  assert.equal(text, ROUNDED.replace(/  const rounded[^\n]*\n/, "").replace("return rounded", "return plate"));
  assert.deepEqual(Object.values(documentOfGraph(run(text, P)).features).map((f) => f.name), ["Plate"]);

  // A tool among others loses its argument; the last one takes the boolean with it.
  const tools = `import { part, box, cylinder, subtract } from "commandagi/design";
export default part("T", () => {
  const plate = box({ size: [9, 9, 9], name: "B" });
  const a = cylinder({ radius: 1, height: 9, name: "A" });
  const b = cylinder({ radius: 1, height: 9, name: "C" });
  return subtract(plate, a, b);
});
`;
  const g = run(tools, "T.3d.tsx");
  const d = documentOfGraph(g);
  const one = written(edit(tools, g, d, without(d, "A")));
  assert.equal(one, tools.replace(/  const a = [^\n]*\n/, "").replace("subtract(plate, a, b)", "subtract(plate, b)"));
  const none = written(edit(tools, g, d, without(without(d, "A"), "C")));
  assert.ok(none.includes("return plate;") && !none.includes("cylinder({"), none);

  // A fillet nothing names is its own line; a sketch and its extrude go together.
  const bare = `import { part, box, fillet, sketch, extrude } from "commandagi/design";
export default part("U", () => {
  const plate = box({ size: [9, 9, 9], name: "B" });
  fillet(plate, { radius: 1, edges: [{ at: [4, 4, 9] }], name: "F" });
  const outline = sketch("XY", (s) => s.rect({ size: [1, 1] }), { name: "S" });
  const post = extrude(outline, { distance: 3, name: "E" });
  return plate;
});
`;
  const gb = run(bare, "U.3d.tsx");
  const db = documentOfGraph(gb);
  assert.equal(written(edit(bare, gb, db, without(db, "F"))), bare.replace(/  fillet\([^\n]*\n/, ""));
  const both = written(edit(bare, gb, db, without(without(db, "S"), "E")));
  assert.ok(!both.includes("outline") && !both.includes("post"), both);
  const used = edit(bare, gb, db, without(db, "S"));
  assert.equal(used.kind === "refused" ? used.reason : "written", "S comes from the sketch(…) in line 5, and `outline` is used in line 6; removing the call would change that code. Remove it in the code");
});

test("a call moved takes its lines to the new place; one that would come before what it uses is refused by name", () => {
  const text = `import { part, box } from "commandagi/design";
export default part("M", () => {
  const a = box({ size: [1, 1, 1], name: "A" });
  const b = box({ size: [2, 2, 2], name: "B" });
  const c = box({ size: [3, 3, 3], center: [0, 0, a ? 1 : 0], name: "C" });
  return [a, b, c];
});
`;
  const g = run(text, "M.3d.tsx");
  const d = documentOfGraph(g);
  const ids = (...names: string[]) => names.map((n) => named(d, n).id);
  const order = (...names: string[]) => ({ ...d, presentation: { ...d.presentation, order: ids(...names) } });
  const lines = text.split("\n");
  assert.equal(written(edit(text, g, d, order("B", "A", "C"))), [...lines.slice(0, 2), lines[3], lines[2], ...lines.slice(4)].join("\n"));
  const r = edit(text, g, d, order("C", "A", "B"));
  assert.equal(r.kind === "refused" ? r.reason : "written", "C uses `a` from line 3, so it cannot be written before it; move it in the code");
});

test("a sketch's builder calls: a size and a centre are their literals; a dragged corner replaces the rect by an explicit polygon; computed numbers are refused", () => {
  const text = `import { part, sketch, extrude } from "commandagi/design";
const w = 10;
export default part("S", () => {
  const a = sketch("XY", (s) => s.rect({ size: [10, 20] }).circle({ radius: 2, center: [30, 0] }), { name: "A" });
  const b = sketch("XY", (s) => s.rect({ size: [w, 20] }), { name: "B" });
  const c = sketch("XY", (s) => s.polygon([[0, 0], [4, 0], [4, 4]]), { name: "C" });
  return extrude(a, { distance: 1, name: "E" });
});
`;
  const g = run(text, "S.3d.tsx");
  const d = documentOfGraph(g);
  const drag = (name: string, point: number, to: Record<string, number>, also: (sk: Sketch) => void = () => {}) => {
    const f = named(d, name) as unknown as { id: string; sketch: Sketch };
    const sk = structuredClone(f.sketch);
    Object.assign(sk.points[sk.pointOrder[point]!]!, to);
    also(sk);
    return { ...d, features: { ...d.features, [f.id]: { ...f, sketch: sk } as unknown as Feature } };
  };
  // The whole rectangle wider: its right side, both corners.
  const pts = (sk: Sketch, i: number) => sk.points[sk.pointOrder[i]!]!;
  const wider = written(edit(text, g, d, drag("A", 1, { x: 15 }, (sk) => void (pts(sk, 2).x = 15))));
  assert.ok(wider.includes(`s.rect({ size: [20, 20], center: [5, 0] })`), wider);
  // The circle's own numbers.
  assert.ok(written(edit(text, g, d, drag("A", 4, { x: 31 }))).includes("center: [31, 0]"));
  const round = drag("A", 0, {}, (sk) => void ((sk.segments[sk.segmentOrder[4]!] as unknown as { radius: number }).radius = 3));
  assert.ok(written(edit(text, g, d, round)).includes("radius: 3"));
  // One corner: no rectangle says that, so the call becomes the polyline it draws, and the chain stays.
  const corner = written(edit(text, g, d, drag("A", 2, { x: 7, y: 12 })));
  assert.ok(corner.includes(`s.polygon([[-5, -10], [5, -10], [7, 12], [-5, 10]]).circle({ radius: 2, center: [30, 0] })`), corner);
  const back = named(documentOfGraph(run(corner, "S.3d.tsx")), "A") as unknown as { sketch: Sketch };
  assert.deepEqual([pts(back.sketch, 2).x, pts(back.sketch, 2).y], [7, 12]);
  // A polygon's point is its own list entry.
  assert.ok(written(edit(text, g, d, drag("C", 1, { y: 1 }))).includes("[[0, 0], [4, 1], [4, 4]]"));
  // A computed size cannot become a polyline; a point added is a call of its own after the others.
  const r = edit(text, g, d, drag("B", 2, { x: 7 }));
  assert.equal(r.kind === "refused" ? r.reason : "written", "B's size is computed by `[w, 20]` in line 5; change it in the code");
  const grown = edit(text, g, d, drag("C", 0, {}, (sk) => {
    sk.points.q = { id: "q", x: 1, y: 1 } as Sketch["points"][string];
    sk.pointOrder.push("q");
  }));
  assert.ok(written(grown).includes(`s.polygon([[0, 0], [4, 0], [4, 4]]).point([1, 1])`), written(grown));
});

// A region picked in the call form is the extrude's `regions` key, and its reference keeps naming the region when one of
// its sides is split: the builder numbers what it draws, so the split piece's call says which side each of its sides was
// (docs/formats.md, `<sketch>`). Read again, the file gives the reference it gave before, and the extrude still finds it.
test("a call's extrude takes a region by reference, and the reference survives a split side, the write and a reload", () => {
  const text = `import { part, sketch, extrude } from "commandagi/design";
export default part("S", () => {
  const a = sketch("XY", (s) => s.rect({ size: [10, 20] }).circle({ radius: 2, center: [30, 0] }), { name: "A" });
  return extrude(a, { distance: 1, name: "E" });
});
`;
  const g = run(text, "S.3d.tsx");
  const d = documentOfGraph(g);
  const sketchA = (doc: ThreeDDocument) => (named(doc, "A") as unknown as { sketch: Sketch }).sketch;
  const refs = (doc: ThreeDDocument) => closedRegions(sketchA(doc), { islands: true }).map((r) => r.ref);
  // The circle (s10, the smaller) is region 0; the rectangle's four sides are s5 … s8.
  const rect = "s5+s6+s7+s8";
  assert.deepEqual(refs(d), ["s10", rect]);
  const profile = (named(d, "E") as unknown as { profile: { sketch: string } }).profile;
  const picked = written(edit(text, g, d, change(d, "E", { profile: { ...profile, regions: [rect] } })));
  assert.ok(picked.includes(`extrude(a, { distance: 1, name: "E", regions: ["s5+s6+s7+s8"] })`), picked);
  const back = documentOfGraph(run(picked, "S.3d.tsx"));
  assert.deepEqual((named(back, "E") as unknown as { profile: unknown }).profile, { ...profile, regions: [rect] });

  // The right side split: the rectangle is a polygon of five sides, each naming the side it was.
  const g2 = run(picked, "S.3d.tsx");
  const d2 = documentOfGraph(g2);
  const f = named(d2, "A") as unknown as { id: string; sketch: Sketch };
  const sk = structuredClone(f.sketch);
  splitSegmentAt(sk, "s6", { x: 5, y: 3 });
  const split = written(edit(picked, g2, d2, { ...d2, features: { ...d2.features, [f.id]: { ...f, sketch: sk } as unknown as Feature } }));
  assert.ok(split.includes(`s.polygon([[-5, -10], [5, -10], [5, 3], [5, 10], [-5, 10]], { of: ["s5", "s6", "s6", "s7", "s8"] })`), split);
  const reread = documentOfGraph(run(split, "S.3d.tsx"));
  assert.ok(refs(reread).includes(rect), `the same reference, read again: ${refs(reread)}`);
  assert.ok(!sketchA(reread).segmentOrder.includes("s5"), "while the builder's ids are new");
  assert.equal(closedRegions(sketchA(reread)).find((r) => r.ref === rect)?.outer.length, 5, "the extrude's region is the five-sided one");
});

/** What a sketch draws, whatever its ids and the order of its calls: its lines (either way), circles and lone points. */
function drawing(sk: Sketch) {
  const pts = sk.points as unknown as Record<string, { x: number; y: number }>;
  const at = (id: string) => `${pts[id]!.x},${pts[id]!.y}`;
  const segs = Object.values(sk.segments) as unknown as { type: string; a?: string; b?: string; center?: string; radius?: number }[];
  const used = new Set(segs.flatMap((s) => [s.a, s.b, s.center]));
  return [
    ...segs.map((s) => (s.type === "line" ? `line ${[at(s.a!), at(s.b!)].sort().join(" ")}` : `${s.type} ${at(s.center!)} r${s.radius}`)),
    ...Object.keys(pts).filter((id) => !used.has(id)).map((id) => `point ${at(id)}`),
  ].sort();
}

test("a sketch of calls takes the line tool's edits: a point, a chain that grows and closes, a line removed; a call it does not touch stays as written", () => {
  const text = `import { part, sketch } from "commandagi/design";
export default part("L", () => {
  const a = sketch("XY", (s) => s.rect({ size: [10, 20] }).circle({ radius: 2, center: [30, 0] }), { name: "A" });
  const b = sketch("XZ", (s) => s, { name: "B" });
});
`;
  let now = text;
  /** One edit of sketch `name` in the file as it runs now, as the sketch tools make it; reopened, the file draws it. */
  const step = (name: string, draw: (sk: Sketch, at: (x: number, y: number) => string) => void) => {
    const g = run(now, "L.3d.tsx");
    const d = documentOfGraph(g);
    const f = named(d, name) as unknown as { id: string; sketch: Sketch };
    const sk = structuredClone(f.sketch);
    draw(sk, (x, y) => nearestPoint(sk, x, y, 1e-6)!);
    const next = { ...d, features: { ...d.features, [f.id]: { ...f, sketch: sk } as unknown as Feature } };
    const r = edit(now, g, d, next);
    if (r.kind !== "ok") return r.reason;
    now = r.text;
    assert.deepEqual(drawing((named(documentOfGraph(run(now, "L.3d.tsx")), name) as unknown as { sketch: Sketch }).sketch), drawing(sk));
    return now;
  };
  const b = (calls: string) => text.replace(`(s) => s, { name: "B" }`, `(s) => s${calls}, { name: "B" }`);
  // The line tool's first click is a point; each next click a line from the last point, until it closes the loop.
  assert.equal(step("B", (sk) => void insertPoint(sk, 0, 0)), b(".point([0, 0])"));
  assert.equal(step("B", (sk, at) => void insertLine(sk, at(0, 0), insertPoint(sk, 20, 0))), b(".line([[0, 0], [20, 0]])"));
  assert.equal(step("B", (sk, at) => void insertLine(sk, at(20, 0), insertPoint(sk, 20, 10))), b(".line([[0, 0], [20, 0], [20, 10]])"));
  step("B", (sk, at) => void insertLine(sk, at(20, 10), insertPoint(sk, 0, 10)));
  assert.equal(step("B", (sk, at) => void insertLine(sk, at(0, 10), at(0, 0))), b(".polygon([[0, 0], [20, 0], [20, 10], [0, 10]])"));
  // A line removed opens the loop: the polyline runs from one open end to the other.
  const line = (sk: Sketch, p: string, q: string) => Object.keys(sk.segments).find((id) => {
    const s = sk.segments[id] as unknown as { a: string; b: string };
    return (s.a === p && s.b === q) || (s.a === q && s.b === p);
  })!;
  assert.equal(step("B", (sk, at) => deleteEntity(sk, line(sk, at(20, 0), at(20, 10)))), b(".line([[20, 0], [0, 0], [0, 10], [20, 10]])"));
  const opened = now;

  // A circle removed leaves its centre, a point of its own; the rectangle before it is not touched.
  const circle = (sk: Sketch) => Object.keys(sk.segments).find((id) => sk.segments[id]!.type === "circle")!;
  assert.equal(step("A", (sk) => deleteEntity(sk, circle(sk))), opened.replace(".circle({ radius: 2, center: [30, 0] })", ".point([30, 0])"));
  assert.equal(step("A", (sk, at) => deleteEntity(sk, at(30, 0))), opened.replace(".circle({ radius: 2, center: [30, 0] })", ""));
  // A line from a corner of the rectangle makes a branch, which no call draws.
  assert.equal(step("A", (sk, at) => void insertLine(sk, at(5, 10), insertPoint(sk, 5, 30))), "A draws what no call of a sketch says: each piece must be a point, a chain of lines (open or closed) or a circle. Draw it in the code");
});

// A helper that one branch calls twice: at this width it runs once, so no loop refuses it, and its call makes every bolt.
const BOLTED = `import { part, box, cylinder, union } from "commandagi/design";

export const params = { width: { default: 60, unit: "mm" } };

function bolt(body: unknown, x: number) {
  const shank = cylinder({ base: [x, 0, 0], radius: 1, height: 5, name: "Bolt" });
  return union(body, shank);
}

export default ({ width }: { width: number }) =>
  part("Bolted", () => {
    const plate = box({ size: [width, 9, 1], name: "B" });
    const pin = cylinder({ radius: 1, height: 3, name: "Pin" });
    const held = union(plate, pin);
    return width > 100 ? bolt(bolt(held, -30), 30) : bolt(held, 0);
  });
`;
test("a call in a local function is not removed from it or moved, by name and line; a call of the part's own still is", () => {
  const graph = run(BOLTED, "Bolted.3d.tsx");
  const doc = documentOfGraph(graph);
  const r = edit(BOLTED, graph, doc, without(doc, "Bolt"));
  assert.equal(r.kind === "refused" ? r.reason : "written", "Bolt comes from the cylinder(…) in line 6, inside the function `bolt`: removing or moving it would change what every call of `bolt` makes. Do it in the code");
  const pin = written(edit(BOLTED, graph, doc, without(doc, "Pin")));
  assert.equal(pin, BOLTED.replace(/    const pin = [^\n]*\n/, "").replace("union(plate, pin)", "plate"));

  // A move would take the helper's lines into the builder.
  const pegs = `import { part, box, cylinder } from "commandagi/design";

export const params = { width: { default: 60, unit: "mm" } };

function peg(x: number) {
  cylinder({ base: [x, 0, 0], radius: 1, height: 5, name: "Peg" });
}

export default ({ width }: { width: number }) =>
  part("Pegs", () => {
    const a = box({ size: [1, 1, 1], name: "A" });
    if (width > 100) peg(30);
    peg(0);
    const c = box({ size: [2, 2, 2], name: "C" });
    return [a, c];
  });
`;
  const g = run(pegs, "Pegs.3d.tsx");
  const d = documentOfGraph(g);
  const order = ["Peg", "A", "C"].map((n) => named(d, n).id);
  const moved = edit(pegs, g, d, { ...d, presentation: { ...d.presentation, order } });
  assert.equal(moved.kind === "refused" ? moved.reason : "written", "A would be moved beside the cylinder(…) in line 6, inside the function `peg`; move it in the code");
  const own = ["C", "A", "Peg"].map((n) => named(d, n).id);
  assert.ok(written(edit(pegs, g, d, { ...d, presentation: { ...d.presentation, order: own } })).includes("  part(\"Pegs\", () => {\n    const c = box"));
});

const PY_BOLTED = `from commandagi.design import part, box, cylinder, union


def bolt(body, x):
    shank = cylinder(base=(x, 0, 0), radius=1, height=5, name="Bolt")
    return union(body, shank)


def main(width=60):
    def body():
        plate = box(size=(width, 9, 1), name="B")
        pin = cylinder(radius=1, height=3, name="Pin")
        held = union(plate, pin)
        if width > 100:
            return bolt(bolt(held, -30), 30)
        return bolt(held, 0)
    return part("Bolted", body)
`;
test("Python: a call in a local function is not removed from it; a call of the part's own still is", { skip: skipPython }, async () => {
  const name = "Bolted.3d.py";
  const graph = (await runCode(name, PY_BOLTED)).graph;
  const doc = documentOfGraph(graph);
  const r = edit(PY_BOLTED, graph, doc, without(doc, "Bolt"), "py");
  assert.equal(r.kind === "refused" ? r.reason : "written", "Bolt comes from the cylinder(…) in line 5, inside the function `bolt`: removing or moving it would change what every call of `bolt` makes. Do it in the code");
  const pin = written(edit(PY_BOLTED, graph, doc, without(doc, "Pin"), "py"));
  assert.equal(pin, PY_BOLTED.replace(/        pin = [^\n]*\n/, "").replace("union(plate, pin)", "plate"));
});

const PY_SAME_NAME = `from commandagi.design import part, box, cylinder, union


def rivet(held):
    def body():
        shank = cylinder(radius=1, height=5, name="Rivet")
        return union(held, shank)
    return body()


def body():
    plate = box(size=(60, 9, 1), name="Plate")
    pin = cylinder(radius=1, height=3, name="Pin")
    return rivet(union(plate, pin))


result = part("Riveted", body)
`;
test("Python: a nested def with the builder's name is a helper, wherever it stands; the builder is the def the root's name reaches", { skip: skipPython }, async () => {
  // The nested def before the builder, and after it.
  const after_ = PY_SAME_NAME.replace(/def rivet[\s\S]*?\n\n\n/, "").replace("result = part", `${/def rivet[\s\S]*?\n\n\n/.exec(PY_SAME_NAME)![0]}result = part`);
  for (const text of [PY_SAME_NAME, after_]) {
    const name = "Riveted.3d.py";
    const graph = (await runCode(name, text)).graph;
    const doc = documentOfGraph(graph);
    const line = text.slice(0, text.indexOf("shank = cylinder")).split("\n").length;
    const r = edit(text, graph, doc, without(doc, "Rivet"), "py");
    assert.equal(r.kind === "refused" ? r.reason : "written", `Rivet comes from the cylinder(…) in line ${line}, inside the function \`body\`: removing or moving it would change what every call of \`body\` makes. Do it in the code`);
    const pin = written(edit(text, graph, doc, without(doc, "Pin"), "py"));
    assert.equal(pin, text.replace(/    pin = [^\n]*\n/, "").replace("union(plate, pin)", "plate"));
  }
});

test("Python: the def nearest the root is the builder, not a def of that name further out", { skip: skipPython }, async () => {
  const text = `from commandagi.design import part, box, cylinder, union


def body():
    return cylinder(radius=1, height=5, name="Far")


class Fixture:
    def body(self):
        return cylinder(radius=1, height=5, name="Method")


def main():
    def body():
        plate = box(size=(60, 9, 1), name="Plate")
        pin = cylinder(radius=1, height=3, name="Pin")
        return union(plate, pin)
    return part("Near", body)
`;
  const graph = (await runCode("Near.3d.py", text)).graph;
  const doc = documentOfGraph(graph);
  // A new call goes in the nearest def: a call in the far one would not run.
  const added = written(edit(text, graph, doc, adding(doc, A_HOLE), "py"));
  const [before, inMain] = added.split("def main");
  assert.equal(before!.replace("union, hole", "union"), text.split("def main")[0]);
  assert.match(inMain!, /hole_1 = hole\(/);
  assert.equal(written(edit(text, graph, doc, without(doc, "Pin"), "py")), text.replace(/        pin = [^\n]*\n/, "").replace("union(plate, pin)", "plate"));
});

const PY_HOLED = `from commandagi.design import part, box, cylinder, fillet, sketch, extrude, subtract


def main():
    def body():
        plate = box(size=(60, 40, 5), center=(0, 0, 2.5), name="Plate")
        rounded = fillet(plate, 1, [(30, 0, 5)], name="Round")
        outline = sketch("XY", lambda s: s.rect(size=(10, 10)), name="Outline")
        return rounded
    return part("Plate", body)
`;
test("Python: a hole added, a fillet removed and a sketch corner moved, each reopened", { skip: skipPython }, async () => {
  const name = "Plate.3d.py";
  const graph = (await runCode(name, PY_HOLED)).graph;
  const doc = documentOfGraph(graph);
  const holed = written(edit(PY_HOLED, graph, doc, adding(doc, A_HOLE), "py"));
  assert.equal(
    holed,
    PY_HOLED.replace("extrude, subtract", "extrude, subtract, hole").replace(
      "        return rounded",
      `        hole_1 = hole(rounded, at=[10, 5, 5], diameter=3, depth=5, name="Hole 1")\n        return hole_1`,
    ),
  );
  assert.equal(said(documentOfGraph((await runCode(name, holed)).graph), "Hole 1", "radius").radius, 1.5);

  const removed = written(edit(PY_HOLED, graph, doc, without(doc, "Round"), "py"));
  assert.equal(removed, PY_HOLED.replace(/        rounded = [^\n]*\n/, "").replace("return rounded", "return plate"));
  assert.ok(!Object.values(documentOfGraph((await runCode(name, removed)).graph).features).some((f) => f.name === "Round"));

  const f = named(doc, "Outline") as unknown as { id: string; sketch: Sketch };
  const sk = structuredClone(f.sketch);
  Object.assign(sk.points[sk.pointOrder[2]!]!, { x: 8, y: 9 });
  const dragged = written(edit(PY_HOLED, graph, doc, { ...doc, features: { ...doc.features, [f.id]: { ...f, sketch: sk } as unknown as Feature } }, "py"));
  assert.ok(dragged.includes("s.polygon([[-5, -5], [5, -5], [8, 9], [-5, 5]])"), dragged);
  const back = named(documentOfGraph((await runCode(name, dragged)).graph), "Outline") as unknown as { sketch: Sketch };
  assert.deepEqual([back.sketch.points[back.sketch.pointOrder[2]!]!.x, back.sketch.points[back.sketch.pointOrder[2]!]!.y], [8, 9]);

  // A builder that returns nothing yet comes to return its first solid.
  const open = `from commandagi.design import part, box


def main():
    def body():
        box(size=(1, 1, 1), name="A")
    return part("Open", body)
`;
  const go = (await runCode(name, open)).graph;
  const dO = documentOfGraph(go);
  const first = written(edit(open, go, dO, adding(dO, { id: "b", name: "Box 1", type: "box", size: [1, 2, 3], center: [0, 0, 0], operation: "new" }), "py"));
  assert.equal(first, open.replace(`name="A")\n`, `name="A")\n        box_1 = box(size=[1, 2, 3], name="Box 1")\n        return box_1\n`));
  assert.deepEqual(said(documentOfGraph((await runCode(name, first)).graph), "Box 1", "size"), { type: "box", size: [1, 2, 3] });

  // A Python part with no call yet has its map too: its first call is written into the builder.
  const blank = `from commandagi.design import part\n\n\ndef main():\n    def body():\n        pass\n    return part("Blank", body)\n`;
  const gb = (await runCode(name, blank)).graph;
  const db = documentOfGraph(gb);
  const boxed = written(edit(blank, gb, db, adding(db, { id: "b", name: "Box 1", type: "box", size: [1, 2, 3], center: [0, 0, 0], operation: "new" }), "py"));
  assert.deepEqual(said(documentOfGraph((await runCode(name, boxed)).graph), "Box 1", "size"), { type: "box", size: [1, 2, 3] });

  const lambda = `from commandagi.design import part, box\n\n\ndef main():\n    return part("L", lambda: box(size=(1, 1, 1), name="B"))\n`;
  const gl = (await runCode(name, lambda)).graph;
  const dl = documentOfGraph(gl);
  const r = edit(lambda, gl, dl, adding(dl, A_HOLE), "py");
  assert.equal(r.kind === "refused" ? r.reason : "written", "the part(…) in line 5 holds no block of statements to write a call into; write it in the code");
});
