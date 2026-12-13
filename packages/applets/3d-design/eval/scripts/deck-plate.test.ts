// The deck plate of the 2026-10-13 SDK report (docs/verification.md): Python documents, run in the code sandbox and
// built by the kernel, through the service's own operations. Each test is one of the report's defects.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runCodeHeadless } from "@commandagi/code-headless";
import { BuildFailedError } from "@commandagi/3d-core/build-status";
import { evalStep, evalThreeD } from "../src/eval.js";
import { drawingView, edgeRefs, exportDocument, interferenceReport, measure, tessellateAt } from "../src/kernel-ops.js";
import { observeThreeD } from "../src/observe.js";

const read = (name: string) => readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8");
// A file is run once however many tests build it (a Python run starts an interpreter).
const ran = new Map<string, Promise<string>>();
const graphOf = (path: string, source: string) => {
  const key = `${path}\n${source}`;
  if (!ran.has(key)) ran.set(key, runCodeHeadless({ path, source, inputs: {} } as never).then((r) => JSON.stringify(r.graph)));
  return ran.get(key)!;
};
const near = (actual: number | null | undefined, expected: number, within: number, what: string) =>
  assert.ok(typeof actual === "number" && Math.abs(actual - expected) < within, `${what}: ${actual}, expected ${expected}`);

const HOLE = Math.PI * 3.3 ** 2 * 8;
const COUNTERBORE = Math.PI * 2.75 ** 2 * 8 + Math.PI * (5 ** 2 - 2.75 ** 2) * 5;
// Four 300 mm edges broken 0.5 mm, less the corner each pair shares twice (d³/3).
const EDGE_BREAK = (4 * 300 * 0.5 ** 2) / 2 - (4 * 0.5 ** 3) / 3;
const DECK = 300 * 300 * 8 - 121 * HOLE - 4 * COUNTERBORE - EDGE_BREAK;

test("a part that names no consumes builds in the order of its file (C3)", { timeout: 120_000 }, async () => {
  // Features whose ids sort before the plate's: in id order they ran first, on no body.
  const source = `from commandagi.design.threed import box, chamfer, cylinder, linearPattern, part
result = part(
    box(id="plate", center=[0, 0, 4], size=[100, 100, 8], operation="new"),
    cylinder(id="a_hole", center=[-25, -25, 0], axis=[0, 0, 1], radius=3, height=20, operation="cut"),
    linearPattern(id="a_grid", seed_feature="a_hole", direction=[1, 0, 0], spacing=50, count=2, direction2=[0, 1, 0], spacing2=50, count2=2),
    box(id="boss", center=[25, 25, 10], size=[20, 20, 4], operation="add"),
    chamfer(id="a_break", distance=1, edges=[{"kind": "edge", "signature": {"point": [25, 15, 12]}}]),
    name="Order",
)
`;
  const out = await evalThreeD(await graphOf("Order.3d.py", source));
  assert.deepEqual(out.errors, {});
  assert.equal(out.bodies, 1);
  // The pattern ran before the boss: the boss is solid over the hole under it.
  near(out.measure.volume, 100 * 100 * 8 - 4 * Math.PI * 9 * 8 + 20 * 20 * 4 - (20 * 1) / 2, 0.5, "volume");
});

// One sketch: a 300 mm square with two circles in it. Its one region is the square less the circles.
const PERFORATED = (after: string) => `from commandagi.design.threed import circle, extrude, fillet, line, part, point, sketch
result = part(
    sketch(
        point(id="p1", x=-150, y=-150), point(id="p2", x=150, y=-150), point(id="p3", x=150, y=150), point(id="p4", x=-150, y=150),
        line(id="l1", a="p1", b="p2"), line(id="l2", a="p2", b="p3"), line(id="l3", a="p3", b="p4"), line(id="l4", a="p4", b="p1"),
        point(id="c1", x=0, y=0), circle(id="k1", center="c1", radius=20),
        point(id="c2", x=100, y=100), circle(id="k2", center="c2", radius=10),
        id="sketch1", plane={"type": "datum", "plane": "plane_xy"},
    ),
    extrude(id="plate", profile={"sketch": "sketch1"}, distance=8, operation="new"),
    ${after}
    name="Perforated",
)
`;

test("one document is one geometry: observe, export, and export after a later feature agree on volume (C2)", { timeout: 300_000 }, async () => {
  const solid = 300 * 300 * 8 - Math.PI * (20 ** 2 + 10 ** 2) * 8;
  const plain = await graphOf("Perforated.3d.py", PERFORATED(""));
  const built = await evalThreeD(plain);
  assert.deepEqual(built.errors, {});
  near(built.measure.volume, solid, 0.5, "built volume");
  near((await observeThreeD(plain, "")).observation.bodies[0]!.mass.volume, solid, 0.5, "observed volume");
  near((await evalStep((await exportDocument({ docText: plain, format: "step" })).content)).measure.volume, solid, 0.5, "exported volume");

  // A 2 mm round on one 8 mm corner edge removes r²(1 - π/4) of area along it.
  const rounded = solid - 2 ** 2 * (1 - Math.PI / 4) * 8;
  const withFillet = await graphOf("Perforated.3d.py", PERFORATED('fillet(id="round", radius=2, edges=[{"kind": "edge", "signature": {"point": [150, 150, 4]}}]),'));
  const builtRounded = await evalThreeD(withFillet);
  assert.deepEqual(builtRounded.errors, {});
  near(builtRounded.measure.volume, rounded, 0.5, "built volume with the round");
  near((await evalStep((await exportDocument({ docText: withFillet, format: "step" })).content)).measure.volume, rounded, 0.5, "exported volume with the round");
});

test("the deck plate builds whole: 121 holes, four counterbores where they are placed, the edge breaks (C4)", { timeout: 300_000 }, async () => {
  const docText = await graphOf("Deck plate.3d.py", read("./deck-plate.py"));
  // One build (its 121 cuts take a minute): the export answers only for a build that is whole.
  const step = await exportDocument({ docText, format: "step" });
  const back = await evalStep(step.content);
  assert.equal(back.bodies, 1);
  near(back.measure.volume, DECK, 1, "the STEP file's volume");
  // M4: the part's name is the product's.
  assert.deepEqual(step.products, [{ body: "plate", id: "plate", name: "plate", product: "Deck plate" }]);
  assert.ok(step.content.includes("PRODUCT('Deck plate','Deck plate'"), step.content.match(/PRODUCT\([^)]*\)/)?.[0]);
});

// The plate with one feature that cannot be made: a counterbore placed off the plate.
const BROKEN = `from commandagi.design.threed import box, chamfer, hole, part
TOP = {"kind": "face", "signature": {"point": [0, 0, 8], "normal": [0, 0, 1]}}
result = part(
    box(id="plate", name="Plate", center=[0, 0, 4], size=[100, 100, 8], operation="new"),
    hole(id="cbore", name="Counterbore", face=TOP, positions=[[400, 0, 8]], diameter=5.5, depth=8, through=True, style="counterbore", head_diameter=10, head_depth=5),
    chamfer(id="edge_break", distance=0.5, edges=[{"kind": "edge", "signature": {"point": [0, -50, 8]}}]),
    name="Broken plate",
)
`;

test("a build with a failed feature never answers as a clean success (C1)", { timeout: 300_000 }, async () => {
  const docText = await graphOf("Broken plate.3d.py", BROKEN);
  const failure = { feature: "cbore", name: "Counterbore", type: "hole" };

  // What a person looks at and repairs: the partial geometry, marked failed, with the list.
  const observed = (await observeThreeD(docText, "")).observation;
  assert.equal(observed.status, "failed");
  assert.equal(observed.failures!.length, 1);
  assert.deepEqual({ ...observed.failures![0], message: undefined }, { ...failure, message: undefined });
  assert.match(observed.failures![0]!.message, /removes nothing from the body/);
  assert.equal(observed.bodies.length, 1, "the rest of the plate is still drawn");
  const picture = await evalThreeD(docText);
  assert.equal(picture.failures[0]!.feature, "cbore");

  // What leaves as an artifact or a measurement: refused, with the same list.
  const body = { body: "plate", kind: "body" as const };
  const refused: [string, () => Promise<unknown>][] = [
    ["export step", () => exportDocument({ docText, format: "step" })],
    ["export iges", () => exportDocument({ docText, format: "iges" })],
    ["measure", () => measure({ docText, measures: [{ quantity: "distance", a: body, b: body }] })],
    ["tessellate", () => tessellateAt({ docText, deflection: 0.1 })],
    ["drawing", () => drawingView({ docText })],
    ["interference", () => interferenceReport({ docText })],
    ["edges", () => edgeRefs({ docText })],
  ];
  for (const [what, run] of refused) {
    await assert.rejects(run, (e: unknown) => {
      assert.ok(e instanceof BuildFailedError, `${what} refuses with the build's failures, not ${String(e)}`);
      assert.deepEqual(e.failures.map((f) => f.feature), ["cbore"]);
      assert.match(e.message, /the build failed in 1 feature.*Counterbore \(cbore\), a hole/);
      return true;
    });
  }
});

test("a hole is placed by sketch points, a pattern of a hole repeats it, and picks that find nothing fail (C4)", { timeout: 300_000 }, async () => {
  const source = `from commandagi.design.threed import box, fillet, hole, linearPattern, part, point, sketch
TOP = {"kind": "face", "signature": {"point": [0, 0, 8], "normal": [0, 0, 1]}}
result = part(
    box(id="plate", center=[0, 0, 4], size=[100, 100, 8], operation="new"),
    sketch(point(id="a", x=-30, y=-30), point(id="b", x=30, y=-30), point(id="c", x=30, y=30),
           id="places", plane={"type": "datum", "plane": "plane_xy"}),
    hole(id="by_sketch", face=TOP, sketch="places", diameter=4, depth=8, through=True, style="simple"),
    hole(id="seed", face=TOP, positions=[[-40, 40, 8]], diameter=6, depth=3, through=False, style="simple"),
    linearPattern(id="row", seed_feature="seed", direction=[1, 0, 0], spacing=20, count=3),
    name="Placed holes",
)
`;
  const out = await evalThreeD(await graphOf("Placed holes.3d.py", source));
  assert.deepEqual(out.errors, {});
  assert.equal(out.bodies, 1);
  near(out.measure.volume, 100 * 100 * 8 - 3 * Math.PI * 4 * 8 - 3 * Math.PI * 9 * 3, 0.5, "volume");

  const stale = source.replace('name="Placed holes"', 'fillet(id="round", radius=1, edges=[{"kind": "edge", "signature": {"point": [50, 50, 4]}}, {"kind": "edge", "signature": {"point": [500, 0, 0]}}]),\n    name="Placed holes"');
  const failed = await evalThreeD(await graphOf("Placed holes.3d.py", stale));
  assert.match(failed.errors.round ?? "", /fillet edges not found: no edge near \(500, 0, 0\) \(1 of 2, on 1 body\)/, "a pick that finds nothing fails the feature: three of four edges rounded is not the fillet");
});

test("faces and edges are chosen by what they are (C5)", { timeout: 300_000 }, async () => {
  const part = (features: string) => `from commandagi.design.threed import box, chamfer, cylinder, fillet, hole, part
UP = [0, 0, 1]
result = part(
    box(id="plate", center=[0, 0, 4], size=[100, 60, 8], operation="new"),
    ${features}
    name="Selected",
)
`;
  const build = async (features: string) => {
    const out = await evalThreeD(await graphOf("Selected.3d.py", part(features)));
    assert.deepEqual(out.errors, {}, features);
    return out.measure.volume!;
  };
  const plate = 100 * 60 * 8;
  const round = (r: number, length: number) => r * r * (1 - Math.PI / 4) * length;

  // By direction: the four vertical edges.
  near(await build('fillet(id="corners", radius=5, edges=[{"kind": "edge", "select": {"parallel": UP}}]),'), plate - 4 * round(5, 8), 0.05, "vertical edges");
  // By face membership: the four edges of the top face (a 1 mm bevel, less the four corners shared twice).
  near(
    await build('chamfer(id="top", distance=1, edges=[{"kind": "edge", "select": {"ofFace": {"normal": UP}}}]),'),
    plate - (2 * (100 + 60) * 1) / 2 + (4 * 1) / 3,
    0.05,
    "the edges of the top face",
  );
  // By length, and composed: the long edges that are not vertical and not at the bottom.
  near(
    await build('chamfer(id="long", distance=1, edges=[{"kind": "edge", "select": {"length": {"min": 99}, "farthest": UP}}]),'),
    plate - (2 * 100 * 1) / 2,
    0.05,
    "the two long top edges",
  );
  // By the feature that made them, by geometry and by radius: the top rim of each of the two holes, then of the small one.
  const HOLES = 'hole(id="big", face={"kind": "face", "select": {"normal": UP}}, positions=[[-25, 0, 8]], diameter=10, depth=8, through=True, style="simple"),\n    hole(id="small", face={"kind": "face", "select": {"normal": UP}}, positions=[[25, 0, 8]], diameter=4, depth=8, through=True, style="simple"),';
  const drilled = plate - Math.PI * 25 * 8 - Math.PI * 4 * 8;
  // A 0.5 mm bevel on a hole's rim removes a ring: the solid of revolution of the bevel's triangle.
  const rim = (r: number, d: number) => Math.PI * d * d * (r + d / 3);
  near(
    await build(`${HOLES}\n    chamfer(id="rims", distance=0.5, edges=[{"kind": "edge", "select": {"any": [{"createdBy": "big"}, {"createdBy": "small"}], "geometry": "circle", "farthest": UP}}]),`),
    drilled - rim(5, 0.5) - rim(2, 0.5),
    0.05,
    "the top rims the holes made",
  );
  near(
    await build(`${HOLES}\n    chamfer(id="rim", distance=0.5, edges=[{"kind": "edge", "select": {"geometry": "circle", "radius": {"max": 3}, "farthest": UP}}]),`),
    drilled - rim(2, 0.5),
    0.05,
    "the small hole's top rim",
  );
  // `not`: every straight edge that is not vertical is eight edges.
  near(
    await build('chamfer(id="flat", distance=1, edges=[{"kind": "edge", "select": {"geometry": "line", "not": {"parallel": UP}}}]),'),
    plate - (4 * (100 + 60) * 1) / 2 + (8 * 1) / 3,
    0.05,
    "the edges that are not vertical",
  );

  // A selector that chooses nothing, or asks a face's question of an edge, fails by name.
  const none = await evalThreeD(await graphOf("Selected.3d.py", part('fillet(id="none", radius=1, edges=[{"kind": "edge", "select": {"geometry": "circle"}}]),')));
  assert.match(none.errors.none ?? "", /fillet edges not found: no edge is \{"geometry":"circle"\}/);
  const wrong = await evalThreeD(await graphOf("Selected.3d.py", part('fillet(id="wrong", radius=1, edges=[{"kind": "edge", "select": {"normal": UP}}]),')));
  assert.match(wrong.errors.wrong ?? "", /"normal" tests a face, and this chooses edges \(the edges of the faces that face a direction are ofFace: \{ normal \}\)/);
});

// An assembly of three files: a plate with one hole, an M6 screw in that hole, and a pin beside the plate.
const PLATE = (thread: string) => `from commandagi.design.threed import box, hole, part, thread
TOP = {"kind": "face", "select": {"normal": [0, 0, 1]}}
result = part(
    box(id="plate", name="Plate", center=[0, 0, 4], size=[40, 40, 8], operation="new"),
    hole(id="tap", name="Tap drill", face=TOP, positions=[[0, 0, 8]], diameter=5, depth=8, through=True, style="simple"),
    ${thread}
    name="Tapped plate",
)
`;
const TAPPED = 'thread(id="m6", name="M6 thread", face={"kind": "face", "select": {"createdBy": "tap", "geometry": "cylinder"}}, pitch=1, length=8, depth=0.5, internal=True),';
const SCREW = `from commandagi.design.threed import cylinder, part
result = part(
    cylinder(id="shank", name="Shank", center=[0, 0, 0], axis=[0, 0, 1], radius=3, height=8, operation="new"),
    cylinder(id="head", name="Head", center=[0, 0, 8], axis=[0, 0, 1], radius=5, height=4, operation="add"),
    name="M6x8 screw",
)
`;
const PIN = `from commandagi.design.threed import cylinder, part
result = part(cylinder(id="pin", center=[0, 0, 0], axis=[0, 0, 1], radius=2, height=8, operation="new"), name="Dowel pin")
`;
const ASSEMBLY = `from commandagi.design.threed import assembly, externalPart
at = lambda x, y, z: {"position": [x, y, z], "quaternion": [0, 0, 0, 1], "scale": 1}
result = assembly(
    externalPart(id="plate", name="Plate", file_name="plate.3d.py", placement=at(0, 0, 0), operation="new"),
    externalPart(id="screw", name="M6 screw", file_name="screw.3d.py", placement=at(0, 0, 0), operation="new"),
    externalPart(id="pin", name="Dowel pin Ø4 'h6'", file_name="pin.3d.py", placement=at(22.3, 0, 0), operation="new"),
    name="Fixture",
)
`;

test("interference and clearance over an assembly: a clash, a thread's engagement, a pair too near, by part name (M1, M4)", { timeout: 300_000 }, async () => {
  const docText = await graphOf("Fixture.3d.py", ASSEMBLY);
  const parts = async (thread: string) => ({
    "3d:name:plate.3d.py": { docText: await graphOf("plate.3d.py", PLATE(thread)) },
    "3d:name:screw.3d.py": { docText: await graphOf("screw.3d.py", SCREW) },
    "3d:name:pin.3d.py": { docText: await graphOf("pin.3d.py", PIN) },
  });
  // The screw's 6 mm shank in the 5 mm tap drill hole shares a ring 8 mm long.
  const ring = Math.PI * (3 ** 2 - 2.5 ** 2) * 8;
  const names = (p: { a: { name: string }; b: { name: string } }) => [p.a.name, p.b.name];

  // A plain hole: the ring is a clash.
  const plain = await interferenceReport({ docText, parts: await parts(""), clearance: 0.5 });
  // Three parts that depend on nothing are built in the order the file places them.
  assert.deepEqual(plain.bodies.map((b) => [b.id, b.name]), [["plate", "Plate"], ["screw", "M6 screw"], ["pin", "Dowel pin Ø4 'h6'"]]);
  assert.equal(plain.pairs, 3);
  assert.equal(plain.clashes.length, 1);
  assert.deepEqual(names(plain.clashes[0]!), ["Plate", "M6 screw"]);
  near(plain.clashes[0]!.volume, ring, 0.01, "the shared ring");
  near(plain.clashes[0]!.outsideThreads, ring, 0.01, "all of it outside any thread");
  assert.deepEqual(plain.engagements, []);
  // The pin's surface is at x = 20.3 and the plate's edge at 20: 0.3 mm, nearer than the 0.5 asked for.
  assert.equal(plain.close.length, 1);
  assert.deepEqual(names(plain.close[0]!), ["Plate", "Dowel pin Ø4 'h6'"]);
  near(plain.close[0]!.distance, 0.3, 1e-6, "the pin's distance");
  near(plain.close[0]!.points.a[0], 20, 1e-6, "the nearest point of the plate");
  // With no clearance asked for, only shared volume is reported.
  assert.deepEqual((await interferenceReport({ docText, parts: await parts("") })).close, []);

  // The hole tapped M6 (a thread 0.5 mm deep from the 5 mm bore): the same ring is the thread's engagement.
  const tapped = await interferenceReport({ docText, parts: await parts(TAPPED), clearance: 0.5 });
  assert.deepEqual(tapped.clashes, []);
  assert.equal(tapped.engagements.length, 1);
  assert.deepEqual(names(tapped.engagements[0]!), ["Plate", "M6 screw"]);
  assert.deepEqual(tapped.engagements[0]!.threads, ["plate/m6"]);
  assert.ok(tapped.engagements[0]!.volume > 0.1);

  // A screw too large for the thread (M8 in the M6 hole) is a clash, with the volume that lies outside the thread
  // (the thread's ring is read 0.01 mm wide of its crest and root).
  const m8 = { ...(await parts(TAPPED)), "3d:name:screw.3d.py": { docText: await graphOf("screw.3d.py", SCREW.replace("radius=3,", "radius=4,")) } };
  const oversize = await interferenceReport({ docText, parts: m8 });
  assert.equal(oversize.clashes.length, 1);
  assert.deepEqual(oversize.engagements, []);
  near(oversize.clashes[0]!.outsideThreads, Math.PI * (4 ** 2 - 3.01 ** 2) * 8, 0.2, "the volume outside the thread");

  // Many measurements on one build.
  const body = (id: string) => ({ body: id, kind: "body" as const });
  const measured = await measure({
    docText,
    parts: await parts(""),
    measures: [
      { quantity: "distance", a: body("plate"), b: body("pin") },
      { quantity: "distance", a: body("screw"), b: body("pin") },
      { quantity: "closest", a: body("plate"), b: body("pin") },
    ],
  });
  near(measured.results[0]!.value, 0.3, 1e-6, "plate to pin");
  near(measured.results[1]!.value, 22.3 - 2 - 5, 1e-6, "screw head to pin");
  near(measured.results[2]!.points!.b[0], 20.3, 1e-6, "the pin's nearest point");

  // M4: the STEP file is the assembly, each part a product named as its file names it, each use of it an occurrence
  // with the id and name the placement gives it (CORE-20).
  const step = await exportDocument({ docText, parts: await parts(""), format: "step" });
  assert.equal(step.assembly, "Fixture");
  assert.deepEqual(step.products, [
    { body: "plate", id: "plate", name: "Plate", product: "Tapped plate" },
    { body: "screw", id: "screw", name: "M6 screw", product: "M6x8 screw" },
    { body: "pin", id: "pin", name: "Dowel pin Ø4 'h6'", product: "Dowel pin" },
  ]);
  const products = [...step.content.matchAll(/PRODUCT\('((?:[^']|'')*)',/g)].map((m) => m[1]);
  assert.deepEqual(products.sort(), ["Dowel pin", "Fixture", "M6x8 screw", "Tapped plate"]);
  // A name is written as STEP writes a string: the space kept, the apostrophe doubled, Ø as its code.
  const uses = [...step.content.matchAll(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\('((?:[^']|'')*)','((?:[^']|'')*)'/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(uses.sort(), [["pin", "Dowel pin \\X2\\00D8\\X0\\4 ''h6''"], ["plate", "Plate"], ["screw", "M6 screw"]]);
  const back = await evalStep(step.content);
  assert.deepEqual(back.errors, {});
  near(back.measure.volume, plain.bodies.reduce((s, b) => s + b.volume, 0), 0.01, "the file's volume");

  // An assembly sent without its files does not build, and says which.
  await assert.rejects(interferenceReport({ docText }), (e: unknown) => e instanceof BuildFailedError && e.failures.length === 3 && /linked part geometry not loaded yet/.test(e.message));
});

// The microfab team's #17: a body's part number is its STEP product's id, so a shop's PDM finds the part by it.
const NUMBERED = (base: string) => `export default () => (
  <assembly name="Plate on base">
    <box id="base" name="Base" center={[0, 0, 5]} size={[60, 40, 10]} operation="new" />
    <box id="plate" name="Plate" center={[0, 0, 13]} size={[60, 40, 6]} operation="new" />
    <body id="plate" engineering={{ partNumber: "PN-1001 'A'", process: "cnc-milling" }} />
    ${base}
  </assembly>
);
`;

test("a body's part number is its STEP product's id; with none, the id is its name (#17)", { timeout: 300_000 }, async () => {
  const productsOf = (text: string) => [...text.matchAll(/PRODUCT\('((?:[^']|'')*)','((?:[^']|'')*)'/g)].map((m) => [m[1], m[2]]);
  const docText = await graphOf("Numbered.3d.tsx", NUMBERED(""));
  const step = await exportDocument({ docText, format: "step" });
  assert.deepEqual(step.products, [{ body: "base", id: "base", name: "Base", product: "Base" }, { body: "plate", id: "plate", name: "Plate", product: "Plate", partNumber: "PN-1001 'A'" }]);
  // Read back: the assembly and the base keep their names as ids; the plate's id is its number, written as STEP
  // writes a string.
  assert.deepEqual(productsOf(step.content), [["Plate on base", "Plate on base"], ["Base", "Base"], ["PN-1001 ''A''", "Plate"]]);
  const back = await evalStep(step.content);
  assert.deepEqual(back.errors, {});
  near(back.measure.volume, 60 * 40 * 10 + 60 * 40 * 6, 0.01, "the file's volume");

  // One body of the document alone is one part, and keeps its number.
  const plate = await exportDocument({ docText, format: "step", bodies: ["plate"] });
  assert.deepEqual(productsOf(plate.content), [["PN-1001 ''A''", "Plate"]]);

  const both = await exportDocument({ docText: await graphOf("Numbered.3d.tsx", NUMBERED(`<body id="base" engineering={{ partNumber: "PN-1002" }} />`)), format: "step" });
  assert.deepEqual(productsOf(both.content).map(([id]) => id), ["Plate on base", "PN-1002", "PN-1001 ''A''"]);
});

test("a part in the SDK's call form is built as it is declared, and its graph grows with its features, not their square (P3)", { timeout: 300_000 }, async () => {
  const source = (n: number) => `from commandagi.design import box, chamfer, cylinder, fillet, hole, linear_pattern, part, sketch, extrude, subtract, union
def main():
    def body():
        plate = box(size=(${n * 10 + 10}, 30, 6), center=(${(n * 10 + 10) / 2}, 0, 3), name="Plate")
        for i in range(${n}):
            plate = hole(plate, at=(10 + i * 10, 0, 6), diameter=4, depth=6)
        boss = extrude(sketch(("XY", 6), lambda s: s.circle(4, (5, 10))), distance=5, name="Boss")
        plate = union(plate, boss)
        plate = fillet(plate, radius=1, edges=[(0, -15, 3)])
        return plate
    return part("Rail", body)
`;
  const graph = async (n: number) => (await runCodeHeadless({ path: "rail.py", source: source(n), inputs: {} } as never)).graph;
  const built = await evalThreeD(JSON.stringify(await graph(3)));
  assert.deepEqual(built.errors, {});
  assert.equal(built.bodies, 1);
  // 40 x 30 x 6 less three 4 mm holes, plus a boss 5 mm high, less a 1 mm round on one 6 mm corner edge.
  near(built.measure.volume, 40 * 30 * 6 - 3 * Math.PI * 4 * 6 + Math.PI * 16 * 5 - (1 - Math.PI / 4) * 6, 0.05, "volume");

  const size = async (n: number) => JSON.stringify(await graph(n)).length;
  const [s40, s80, s160] = [await size(40), await size(80), await size(160)];
  // Each hole adds the same bytes whether it is the 40th or the 160th.
  // (An id of three digits is a byte longer than one of two, in each place it is written. A wire to every earlier
  // feature added about 45 bytes for each of them.)
  assert.ok(Math.abs((s160 - s80) / 80 - (s80 - s40) / 40) < 16, `bytes per hole: ${(s80 - s40) / 40}, then ${(s160 - s80) / 80}`);
});
