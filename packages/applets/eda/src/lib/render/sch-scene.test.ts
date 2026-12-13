/**
 * The schematic projection, and the one thing it must never get wrong: WHERE A PIN IS.
 *
 * `placePoint` / `pinTip` are the lib-local (y-up) to sheet (y-down) transform, and they have to agree
 * exactly with `lib/engine/connectivity.ts` or the netlist connects pins the picture does not. There
 * were THREE copies before this change — here, in the SVG plotter, and implicitly inside the editor's
 * `SymbolGlyph`, which computed a tip as `pin.rot + inst.rot` with no mirror term at all.
 *
 * So the first tests assert the transform against arithmetic derived from the file, and then assert
 * that the compiled scene puts the pin's endpoint exactly there.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { SchDocument } from "../model/sch-doc";
import { compileSchScene, renderSchSvg, SCH_COLORS } from "./sch-scene";
import { pinTip, placePoint } from "./sch-render";
import { pathBounds } from "@commandagi/2d-core/2d/geometry";
import { walkScene, type SceneNode } from "@commandagi/2d-core/2d/scene";

const SHEET = `
(kicad_sch (version 20230121) (generator eeschema) (paper "A4")
  (lib_symbols
    (symbol "Device:R"
      (symbol "R_0_1"
        (rectangle (start -1.016 -2.54) (end 1.016 2.54)
          (stroke (width 0.254) (type default)) (fill (type none)))
      )
      (symbol "R_1_1"
        (pin passive line (at 0 3.81 270) (length 1.27) (name "~" (effects (font (size 1.27 1.27))))
          (number "1" (effects (font (size 1.27 1.27)))))
        (pin passive line (at 0 -3.81 90) (length 1.27) (name "~" (effects (font (size 1.27 1.27))))
          (number "2" (effects (font (size 1.27 1.27)))))
      )
    )
  )
  (junction (at 50 50) (diameter 0) (color 0 0 0 0) (uuid j1))
  (no_connect (at 60 60) (uuid nc1))
  (wire (pts (xy 40 50) (xy 50 50)) (stroke (width 0) (type default)) (uuid w1))
  (bus (pts (xy 40 70) (xy 60 70)) (stroke (width 0) (type default)) (uuid b1))
  (label "NET_A" (at 45 48 0) (effects (font (size 1.27 1.27))) (uuid l1))
  (text "a note" (at 20 20 0) (effects (font (size 1.27 1.27))) (uuid tx1))
  (symbol (lib_id "Device:R") (at 50 40 0) (unit 1) (uuid s1)
    (property "Reference" "R1" (at 52 39 0) (effects (font (size 1.27 1.27))))
    (property "Value" "10k" (at 52 41 0) (effects (font (size 1.27 1.27))))
  )
  (symbol (lib_id "Device:MISSING") (at 80 80 0) (unit 1) (uuid s2)
    (property "Reference" "U9" (at 80 78 0) (effects (font (size 1.27 1.27))))
  )
)
`;

const doc = (): SchDocument => SchDocument.parse(SHEET);

const groupIds = (nodes: SceneNode[]): string[] => nodes.map((n) => n.id);
const childrenOf = (nodes: SceneNode[], id: string): SceneNode[] => {
  const g = nodes.find((n) => n.id === id);
  return g && g.kind === "group" ? g.children : [];
};

// ── the transform ─────────────────────────────────────────────────────────────────────────────────

test("placePoint flips lib-Y and honours mirror before rotation", () => {
  const at = { x: 50, y: 40 };
  const base = {
    node: null as never,
    uuid: "",
    libId: "",
    at,
    rot: 0,
    mirror: "",
    unit: 1,
    style: 1,
    ref: "",
    value: "",
    footprint: "",
    fields: [],
    inBom: true,
    onBoard: true,
  };
  // Library symbols are y-up, the sheet is y-down: a point 3.81 above the origin in the library lands
  // 3.81 BELOW the instance anchor on the sheet.
  assert.deepEqual(placePoint({ x: 0, y: 3.81 }, base), { x: 50, y: 40 - 3.81 });
  // mirror "x" flips Y back; mirror "y" flips X.
  assert.deepEqual(placePoint({ x: 0, y: 3.81 }, { ...base, mirror: "x" }), {
    x: 50,
    y: 40 + 3.81,
  });
  assert.deepEqual(placePoint({ x: 2, y: 0 }, { ...base, mirror: "y" }), { x: 48, y: 40 });
});

test("pinTip includes the MIRROR term — the one the editor's glyph left out", () => {
  const at = { x: 0, y: 0 };
  const base = {
    node: null as never,
    uuid: "",
    libId: "",
    at,
    rot: 0,
    mirror: "",
    unit: 1,
    style: 1,
    ref: "",
    value: "",
    footprint: "",
    fields: [],
    inBom: true,
    onBoard: true,
  };
  const pin = {
    at: { x: 0, y: 3.81 },
    rot: 270,
    length: 1.27,
    name: "~",
    number: "1",
    type: "passive",
    hide: false,
    unit: 0,
    style: 0,
  };

  /** What `SymbolGlyph` computed: the placed base, extended along `pin.rot + inst.rot`. No mirror. */
  const naive = (inst: typeof base): { x: number; y: number } => {
    const p = placePoint(pin.at, inst);
    const a = (((pin.rot + inst.rot) % 360) * Math.PI) / 180;
    return { x: p.x + Math.cos(a) * pin.length, y: p.y - Math.sin(a) * pin.length };
  };
  const near = (a: { x: number; y: number }, b: { x: number; y: number }): boolean =>
    Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;

  // Unmirrored the two agree, which is why the bug survived: the pin sits at (0, -3.81) on the sheet
  // and rot 270 points back toward the body, so the tip is 1.27 nearer the anchor.
  assert.ok(near(pinTip(pin, base), { x: 0, y: -3.81 + 1.27 }), JSON.stringify(pinTip(pin, base)));
  assert.ok(near(naive(base), pinTip(pin, base)));

  // MIRRORED they do not. `pinTip` negates the pin angle with the body; the naive form rotates the
  // angle as if nothing had been mirrored, and puts the connection point 2.54 mm from where the
  // netlist engine says it is. That is a symbol whose picture and whose circuit disagree.
  const mirrored = { ...base, mirror: "x" };
  assert.ok(
    near(pinTip(pin, mirrored), { x: 0, y: 3.81 - 1.27 }),
    JSON.stringify(pinTip(pin, mirrored)),
  );
  assert.ok(!near(naive(mirrored), pinTip(pin, mirrored)), "the naive form must NOT agree here");
});

// ── the scene ─────────────────────────────────────────────────────────────────────────────────────

test("a wire, a bus, a junction, a no-connect, a label and free text all reach the scene", () => {
  const { scene } = compileSchScene(doc());
  const ids = groupIds(scene.nodes);
  for (const g of ["wires", "symbols", "junctions", "no-connects", "labels"])
    assert.ok(ids.includes(g), `missing group ${g}: ${ids.join(", ")}`);
  // one wire + one bus
  assert.equal(childrenOf(scene.nodes, "wires").length, 2);
  assert.equal(childrenOf(scene.nodes, "junctions").length, 1);
  assert.equal(childrenOf(scene.nodes, "no-connects").length, 1);
  // one label + one free text
  assert.equal(childrenOf(scene.nodes, "labels").length, 2);
});

test("a symbol's pin ends exactly where pinTip says, not where a renderer guessed", () => {
  const d = doc();
  const inst = d.symbols().find((s) => s.libId === "Device:R")!;
  const lib = d.libSymbols().get("Device:R")!;
  const pin = lib.pins.find((p) => p.number === "1")!;
  const tip = pinTip(pin, inst);

  const { scene } = compileSchScene(d);
  const ends: { x: number; y: number }[] = [];
  for (const { node } of walkScene(scene.nodes))
    if (node.kind === "path" && node.id.startsWith("pin-")) {
      const b = pathBounds(node.path)!;
      ends.push({ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y + b.height });
    }
  assert.ok(
    ends.some((p) => Math.abs(p.x - tip.x) < 1e-9 && Math.abs(p.y - tip.y) < 1e-9),
    `no drawn pin ends at ${JSON.stringify(tip)}; got ${JSON.stringify(ends)}`,
  );
});

test("a symbol the document cannot resolve draws a placeholder and is REPORTED", () => {
  const { scene, degradations } = compileSchScene(doc());
  const d = degradations.find((x) => x.code === "lib-symbol-missing");
  assert.ok(d, "expected a lib-symbol-missing degradation");
  assert.equal(d!.severity, "substitution");
  // Two symbol instances, one resolvable and one not — both are visible, so the engineer sees the gap.
  assert.equal(childrenOf(scene.nodes, "symbols").length, 2);
});

test("selection recolours the selected element and nothing else", () => {
  const plain = compileSchScene(doc());
  const picked = compileSchScene(doc(), { selectedUuid: "j1" });
  const before = childrenOf(plain.scene.nodes, "junctions")[0]!;
  const after = childrenOf(picked.scene.nodes, "junctions")[0]!;
  assert.equal(before.kind, "path");
  assert.equal(after.kind, "path");
  if (before.kind !== "path" || after.kind !== "path") return;
  assert.notDeepEqual(before.fill, after.fill);
  // Wires are untouched by a junction selection.
  assert.deepEqual(
    childrenOf(plain.scene.nodes, "wires").map((w) => (w.kind === "path" ? w.stroke?.width : 0)),
    childrenOf(picked.scene.nodes, "wires").map((w) => (w.kind === "path" ? w.stroke?.width : 0)),
  );
});

test("all schematic text goes through the shared layout engine", () => {
  const { scene } = compileSchScene(doc());
  let n = 0;
  for (const { node } of walkScene(scene.nodes))
    if (node.kind === "text") {
      n++;
      assert.equal(node.layout.shaper.id, "commandagi/graphics-text");
    }
  assert.ok(n >= 4, `expected labels, free text and the symbol's fields; got ${n}`);
});

// ── the render entry points ───────────────────────────────────────────────────────────────────────

test("the SVG plot and the editor fragment are the same render, with and without a root", () => {
  const { svg, fragment, report } = renderSchSvg(doc(), { background: SCH_COLORS.background });
  assert.ok(svg.startsWith("<svg"));
  assert.ok(svg.endsWith("</svg>"));
  assert.ok(!fragment.includes("<svg"), "the fragment must carry no root element");
  assert.ok(
    svg.includes(fragment.trim().slice(0, 60)),
    "the fragment is the document's own content",
  );
  assert.equal(report.backend, "commandagi/svg");
});

test("caller-supplied bounds win over the document's 20mm-padded bbox", () => {
  const tight = { x: 0, y: 0, width: 10, height: 10 };
  const { scene } = compileSchScene(doc(), { bounds: tight });
  assert.deepEqual(scene.bounds, tight);
});

test("an attached library rectangle retains four rotated corners rather than its opposite-corner box", () => {
  const d = SchDocument.parse(SHEET.replace("(at 50 40 0)", "(at 50 40 45)"));
  const { scene } = compileSchScene(d);
  const body = [...walkScene(scene.nodes)].find(
    ({ node }) => node.kind === "path" && node.id.startsWith("sym-g"),
  )!.node;
  assert.equal(body.kind, "path");
  if (body.kind !== "path") return;
  const path = body.path.subpaths[0]!;
  const actual = [path.start, ...path.segments.map((segment) => segment.to)];
  const s = Math.SQRT1_2;
  const expected = [
    [-1.016, -2.54],
    [1.016, -2.54],
    [1.016, 2.54],
    [-1.016, 2.54],
  ].map(([x, y]) => ({ x: 50 + x! * s + y! * s, y: 40 + x! * s - y! * s }));
  for (const p of expected)
    assert.ok(
      actual.some((a) => Math.hypot(a.x - p.x, a.y - p.y) < 1e-9),
      JSON.stringify({ p, actual }),
    );
});
