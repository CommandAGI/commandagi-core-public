import test from "node:test";
import assert from "node:assert/strict";
import { applyPoint } from "@commandagi/2d-core/2d/geometry";
import { walkScene } from "@commandagi/2d-core/2d/scene";
import { importKicad } from "../kicad-import";
import { readParts } from "../circuit";
import { reopenEda } from "../reopen.test-util";
import { partIndex } from "./bind";
import { placeSymbolUnit } from "./commands";
import { sheetScene } from "./scene";
import { libraryPartParams, readSymbolLibrary, writeSymbolLibrary } from "./library-authoring";
import { symbolArtworkScene } from "./symbol-artwork";
import { LM358_PCB, LM358_SCH } from "./lm358-kicad.test-util";
import { sheetHit } from "../../ui/lib/sheet-editor";

import { literals } from "@commandagi/document/graph";
// A real library triangle whose topology distinguishes it from the previous guessed pin-root box.
// The production importer, native command, container and scene are all in the path.
test("imported symbol artwork survives placement and a save and reopen as its library triangle", () => {
  let graph = importKicad(
    { pcbText: LM358_PCB, schText: LM358_SCH },
    { id: "symbol-artwork" },
  ).graph;
  const part = readParts(graph).find((p) => p.params.ref === "U1")!;
  assert.ok(
    (part.params as any).symbolArtwork,
    "the importer must preserve the actual library body",
  );
  const placed = placeSymbolUnit(graph, { part: part.node.id, unit: 1, at: { x: 25.4, y: 25.4 } });
  assert.equal(placed.kind, "ok");
  if (placed.kind !== "ok") return;
  graph = reopenEda(placed.graph);
  const scene = sheetScene(graph, partIndex(graph));
  const body = [...walkScene(scene.nodes)]
    .map((x) => x.node)
    .filter(
      (n) =>
        n.kind === "path" &&
        n.source?.node === placed.placement &&
        n.fill &&
        n.stroke &&
        !n.stroke.dash,
    );
  assert.equal(body.length, 1, "exactly this unit's triangle, no second amplifier or placeholder");
  assert.equal(
    sheetHit(scene, { x: 25.4, y: 25.4 }),
    placed.placement,
    "real body retains graph selection identity",
  );
  assert.equal(
    sheetHit(scene, { x: 29.21, y: 29.21 }),
    null,
    "outside the triangle but inside the old pin-root box is not filled",
  );
});

test("native body rotation and mirror preserve the exact asymmetric library vertices", async () => {
  const { applyPoint } = await import("@commandagi/2d-core/2d/geometry");
  const graph = importKicad({ pcbText: LM358_PCB, schText: LM358_SCH }).graph;
  const part = readParts(graph).find((p) => p.params.ref === "U1")!;
  const placed = placeSymbolUnit(graph, {
    part: part.node.id,
    unit: 1,
    at: { x: 25.4, y: 25.4 },
    rot: 90,
    mirror: "x",
  });
  assert.equal(placed.kind, "ok");
  if (placed.kind !== "ok") return;
  const scene = sheetScene(placed.graph, partIndex(placed.graph));
  const triangle = [...walkScene(scene.nodes)].find(
    ({ node }) =>
      node.kind === "path" &&
      node.source?.node === placed.placement &&
      node.fill &&
      node.stroke &&
      !node.stroke.dash,
  )!;
  assert.equal(triangle.node.kind, "path");
  if (triangle.node.kind !== "path") return;
  const path = triangle.node.path.subpaths[0]!;
  const vertices = [path.start, ...path.segments.map((s) => s.to)].map((p) =>
    applyPoint(triangle.worldTransform, p),
  );
  const expected = [
    [20.32, 20.32],
    [25.4, 30.48],
    [30.48, 20.32],
    [20.32, 20.32],
  ];
  assert.equal(vertices.length, expected.length);
  vertices.forEach((p, i) => {
    assert.ok(Math.abs(p.x - expected[i]![0]!) < 1e-9);
    assert.ok(Math.abs(p.y - expected[i]![1]!) < 1e-9);
  });
});

test("known rail-only body draws no guessed box; unavailable artwork is explicitly a placeholder", async () => {
  const { sheetView } = await import("../../ui/lib/sheet-view");
  const graph = importKicad({ pcbText: LM358_PCB, schText: LM358_SCH }).graph;
  const part = readParts(graph).find((p) => p.params.ref === "U1")!;
  const placed = placeSymbolUnit(graph, { part: part.node.id, unit: 3, at: { x: 25.4, y: 25.4 } });
  assert.equal(placed.kind, "ok");
  if (placed.kind !== "ok") return;
  const known = sheetView(placed.graph)!;
  assert.deepEqual(known.placeholderParts, []);
  assert.equal(
    [...walkScene(known.scene.nodes)].filter(
      ({ node }) => node.kind === "path" && node.stroke?.dash,
    ).length,
    0,
  );
  const missing = structuredClone(placed.graph);
  delete missing.nodes[part.node.id]!.inputs.symbolArtwork;
  const unknown = sheetView(missing)!;
  assert.deepEqual(unknown.placeholderParts, [placed.placement]);
  assert.equal(
    [...walkScene(unknown.scene.nodes)].filter(
      ({ node }) => node.kind === "path" && node.stroke?.dash,
    ).length,
    1,
  );
});

test("common graphics compose with exactly one unit/style, and authored text stays editable after reload", () => {
  const sch = LM358_SCH.replace(
    '(symbol "Amplifier_Operational:LM358"',
    `(symbol "Amplifier_Operational:LM358"
    (circle (center 0 0) (radius 0.5) (fill (type none)))
    (symbol "LM358_1_2" (circle (center 15 0) (radius 2) (fill (type none))))`,
  ).replace(
    '(symbol "LM358_1_1"',
    `(symbol "LM358_1_1"
      (circle (center 12.7 0) (radius 0.75) (fill (type none)))
      (text "GAIN" (at 0 0 90) (effects (font (size 1.27 1.27))))`,
  );
  const base = importKicad({ pcbText: LM358_PCB, schText: sch }).graph;
  const part = readParts(base).find((p) => p.params.ref === "U1")!;
  for (const [unit, count] of [
    [1, 3],
    [2, 2],
  ] as const) {
    const result = placeSymbolUnit(base, { part: part.node.id, unit, at: { x: 25.4, y: 25.4 } });
    assert.equal(result.kind, "ok");
    if (result.kind !== "ok") continue;
    const graph = reopenEda(result.graph);
    const scene = sheetScene(graph, partIndex(graph));
    const paths = [...walkScene(scene.nodes)].filter(
      ({ node }) =>
        node.kind === "path" && node.source?.node === result.placement && node.stroke && node.fill,
    );
    assert.equal(paths.length, count, `unit ${unit} must not draw another unit or alternate style`);
    const words = [...walkScene(scene.nodes)].filter(
      ({ node }) => node.kind === "text" && node.label === "GAIN",
    );
    assert.equal(words.length, unit === 1 ? 1 : 0);
    if (unit === 1) {
      assert.equal(
        sheetHit(scene, { x: 38.1, y: 25.4 }),
        null,
        "an unfilled circle does not claim its empty interior",
      );
      const word = words[0]!;
      assert.equal(word.node.kind, "text");
      if (word.node.kind === "text") {
        const center = applyPoint(word.worldTransform, {
          x: word.node.origin.x + word.node.layout.width / 2,
          y: word.node.origin.y + word.node.layout.height / 2,
        });
        assert.ok(
          Math.abs(center.x - 25.4) < 1e-9 && Math.abs(center.y - 25.4) < 1e-9,
          "library text retains its authored anchor",
        );
        assert.ok(
          Math.abs(word.worldTransform[1] + 1) < 1e-9 &&
            Math.abs(word.worldTransform[2] - 1) < 1e-9,
          "library text retains its authored rotation",
        );
      }
      const current = readParts(graph).find((p) => p.params.ref === "U1")!;
      const text = current.params
        .symbolArtwork!.flatMap((body) => Object.values(body.graph.nodes))
        .find((n) => n.type === "text")!;
      assert.equal(
        literals(text).text,
        "GAIN",
        "authored text is not persisted as a laid-out glyph cache",
      );
      text.inputs.text = "NEW GAIN";
      assert.ok(
        [...walkScene(sheetScene(graph, partIndex(graph)).nodes)].some(
          ({ node }) => node.kind === "text" && node.label === "NEW GAIN",
        ),
      );
    }
  }
});

test("a malformed recursive body is refused instead of becoming a blank or guessed symbol", async () => {
  const { sheetView } = await import("../../ui/lib/sheet-view");
  const graph = importKicad({ pcbText: LM358_PCB, schText: LM358_SCH }).graph;
  const part = readParts(graph).find((p) => p.params.ref === "U1")!;
  const body = part.params.symbolArtwork![0]!;
  body.graph.nodes.loop = {
    id: "loop",
    type: "group",
    inputs: { "children.1": { wire: { node: "loop", port: "out" } } },
  };
  body.graph.nodes.composite!.inputs["layers.1"] = { wire: { node: "loop", port: "out" } };
  const placed = placeSymbolUnit(graph, { part: part.node.id, unit: 1, at: { x: 25.4, y: 25.4 } });
  assert.equal(placed.kind, "ok");
  if (placed.kind !== "ok") return;
  const restored = reopenEda(placed.graph);
  assert.throws(() => sheetView(restored), /artwork could not be evaluated.*cycle/i);
});

test("a drawn body no library file holds is written into one, and reading that file draws the same symbol", () => {
  // A circuit imported from a KiCad drawing holds each symbol's body as a drawing; converting it to code writes the
  // bodies into `<stem>.kicad_sym`. The symbol's units and its authored text must survive that file.
  const sch = LM358_SCH.replace(
    '(symbol "LM358_1_1"',
    `(symbol "LM358_1_1"
      (text "GAIN" (at 1.27 2.54 90) (effects (font (size 1.27 1.27))))`,
  );
  const graph = importKicad({ pcbText: LM358_PCB, schText: sch }).graph;
  const part = readParts(graph).find((p) => p.params.ref === "U1")!;
  const text = writeSymbolLibrary([part.params]);
  assert.match(text, /\(symbol "LM358_1_1"/, "the unit's body is in the file");
  assert.match(text, /\(text "GAIN"/, "authored text is in the file");
  assert.match(text, /\((polyline|bezier) \(pts /, "the drawn line is in the file");

  // Reading it back gives the same pins and the same body, so a circuit in code declares the symbol it was written from.
  const again = libraryPartParams(readSymbolLibrary(text).get("LM358")!, "own:LM358");
  const pins = (p: typeof part.params) =>
    p.pins
      .map((x) => JSON.stringify([x.number, x.name ?? "", x.sym?.unit, x.sym?.at, x.sym?.rot, x.sym?.length, x.sym?.type]))
      .sort();
  assert.deepEqual(pins({ ...part.params, ...again }), pins(part.params));
  /** Every drawn point and word in symbol space: a body written at other coordinates fails. */
  const drawn = (artwork: NonNullable<typeof part.params.symbolArtwork>[number]) =>
    [...walkScene(symbolArtworkScene(artwork.graph).nodes)]
      .flatMap(({ node, worldTransform }) => {
        const at = (p: { x: number; y: number }) => {
          const w = applyPoint(worldTransform, p);
          return [w.x + artwork.origin.x, w.y + artwork.origin.y].map((v) => Math.round(v * 1e3) / 1e3);
        };
        if (node.kind === "path")
          return node.path.subpaths.flatMap((s) => [s.start, ...s.segments.flatMap((g) => (g.c1 && g.c2 ? [g.c1, g.c2, g.to] : [g.to]))].map(at));
        if (node.kind !== "text") return [];
        return [[node.layout.plainText, ...at({ x: node.origin.x + node.layout.width / 2, y: node.origin.y + node.layout.height / 2 })]];
      })
      .map((row) => JSON.stringify(row))
      .sort();
  const bodies = (p: typeof part.params) => p.symbolArtwork!.map((a) => [a.unit, a.style, drawn(a)]).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  assert.deepEqual(bodies({ ...part.params, ...again }), bodies(part.params), "each unit's body is drawn where the library drew it");
  // Writing the file again changes nothing: the file holds the body, not a flattened copy of it.
  assert.equal(writeSymbolLibrary([{ ref: "U1", ...again }]), text);
});

test("a zero-pin graphical library unit can be placed, saved and selected by its real body", () => {
  const schText = `(kicad_sch (version 20231120) (generator commandagi)
    (lib_symbols (symbol "Graphic:Logo"
      (symbol "Logo_1_1" (rectangle (start -2 -1) (end 2 1) (fill (type background))))))
    (symbol (lib_id "Graphic:Logo") (at 10 10 0) (unit 1) (uuid logo)
      (property "Reference" "G1" (at 10 8 0)) (property "Value" "Logo" (at 10 12 0))))`;
  const graph = importKicad({ schText }).graph;
  const part = readParts(graph).find((p) => p.params.ref === "G1")!;
  assert.ok(part);
  assert.equal(part.params.pins.length, 0);
  assert.equal(part.params.symbolArtwork!.length, 1);
  const placed = placeSymbolUnit(graph, { part: part.node.id, at: { x: 25.4, y: 25.4 } });
  assert.equal(placed.kind, "ok");
  if (placed.kind !== "ok") return;
  const restored = reopenEda(placed.graph);
  const scene = sheetScene(restored, partIndex(restored));
  assert.equal(sheetHit(scene, { x: 25.4, y: 25.4 }), placed.placement);
  assert.ok(Object.values(scene.bounds).every(Number.isFinite));
  assert.ok(
    [...walkScene(scene.nodes)].some(({ node }) => node.kind === "text" && node.label === "G1"),
  );
  delete graph.nodes[part.node.id]!.inputs.symbolArtwork;
  assert.equal(
    placeSymbolUnit(graph, { part: part.node.id, at: { x: 25.4, y: 25.4 } }).kind,
    "refused",
  );
});
