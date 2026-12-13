// Unit tests for the two isomorphic EDA exporters that the headless eda-eval service (and the browser)
// share: the SPICE deck generator (spice-netlist.ts) and the board's OBJ mesh (model3d.ts). Pure functions, no
// I/O, no ngspice, no OCC — we build REAL documents and assert the emitted cards/geometry. The board's STEP assembly
// is held by board-step.test.ts, which reads it back in OpenCascade.
//
// Run (tsx is in deployments/platform/cloudflare/api-worker's node_modules):
//   cd deployments/platform/cloudflare/api-worker && node --import tsx --test ../../../../packages/applets/eda/src/lib/export/eda-eval-exports.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

import { SchDocument } from "../model/sch-doc";
import { importedBoard } from "../../model/kicad-raw.test-util";
import { exportSpice, buildAnalysisCard } from "./spice-netlist";
import { exportObj } from "./model3d";

// A real, connected divider schematic: V1 (10V) → R1 (1k) → R2 (1k) → GND. Uses a generic 2-pin lib
// symbol (length-0 pins at local ±2.54) so each pin tip lands on a known sheet coordinate, then wires +
// labels define three nets: IN, OUT, GND. This is a genuine computeNetlist run, not a stub.
function dividerSchematic(): string {
  const twoPin = `(symbol "Test:TwoPin"
      (pin passive (at 0 2.54 0) (length 0) (name "1") (number "1"))
      (pin passive (at 0 -2.54 0) (length 0) (name "2") (number "2")))`;
  const inst = (ref: string, value: string, x: number, y: number, uuid: string) =>
    `(symbol (lib_id "Test:TwoPin") (at ${x} ${y} 0) (unit 1)
        (uuid "${uuid}")
        (property "Reference" "${ref}" (at 0 0 0))
        (property "Value" "${value}" (at 0 0 0)))`;
  const wire = (pts: [number, number][]) =>
    `(wire (pts ${pts.map(([x, y]) => `(xy ${x} ${y})`).join(" ")}) (uuid "w-${pts.flat().join("-")}"))`;
  const label = (t: string, x: number, y: number) =>
    `(label "${t}" (at ${x} ${y} 0) (uuid "l-${t}"))`;

  // Pin tips (length-0, rot 0): inst at (X,Y) → pin1 tip=(X,Y-2.54), pin2 tip=(X,Y+2.54).
  //   V1@(100,100): IN=(100,97.46)  GND=(100,102.54)
  //   R1@(110,100): IN=(110,97.46)  OUT=(110,102.54)
  //   R2@(120,100): OUT=(120,97.46) GND=(120,102.54)
  return `(kicad_sch (version 20230121) (generator eda-eval-test)
    (lib_symbols ${twoPin})
    ${inst("V1", "DC 10", 100, 100, "u-v1")}
    ${inst("R1", "1k", 110, 100, "u-r1")}
    ${inst("R2", "1k", 120, 100, "u-r2")}
    ${wire([
      [100, 97.46],
      [110, 97.46],
    ])}
    ${wire([
      [110, 102.54],
      [115, 102.54],
      [115, 97.46],
      [120, 97.46],
    ])}
    ${wire([
      [100, 102.54],
      [100, 105],
      [120, 105],
      [120, 102.54],
    ])}
    ${label("IN", 100, 97.46)}
    ${label("OUT", 110, 102.54)}
    ${label("GND", 100, 102.54)}
  )`;
}

test("exportSpice: divider schematic → correct device cards + node map", () => {
  const doc = SchDocument.parse(dividerSchematic());
  const { netlist, warnings, nodeMap } = exportSpice(doc, { analysis: ".op" });
  const lines = netlist.split("\n");

  // Ground maps to SPICE node 0; IN/OUT keep their label names.
  assert.equal(nodeMap["GND"], "0");
  assert.equal(nodeMap["IN"], "IN");
  assert.equal(nodeMap["OUT"], "OUT");

  // Device cards: V source across IN→GND, R1 IN→OUT, R2 OUT→GND. Pin order is deterministic (by number).
  assert.ok(lines.includes("V1 IN 0 DC 10"), `expected V1 card, got:\n${netlist}`);
  assert.ok(lines.includes("R1 IN OUT 1k"), `expected R1 card, got:\n${netlist}`);
  assert.ok(lines.includes("R2 OUT 0 1k"), `expected R2 card, got:\n${netlist}`);

  // Deck framing: title comment first, analysis + .end last, no fatal warnings for R/V.
  assert.ok((lines[0] ?? "").startsWith("*"));
  assert.ok(lines.includes(".op"));
  assert.ok(lines.includes(".end"));
  assert.equal(warnings.length, 0, `unexpected warnings: ${warnings.join("; ")}`);
});

test("exportSpice: metric value parsing (k/MEG/µ, RKM 4k7) → SPICE tokens", () => {
  // Two resistors in a trivial 1-net cluster is enough to exercise value tokens on emitted cards.
  const mk = (val: string) => {
    const twoPin = `(symbol "T:R" (pin passive (at 0 2.54 0) (length 0) (name "1") (number "1")) (pin passive (at 0 -2.54 0) (length 0) (name "2") (number "2")))`;
    return `(kicad_sch (version 20230121) (generator t)
      (lib_symbols ${twoPin})
      (symbol (lib_id "T:R") (at 100 100 0) (uuid "r") (property "Reference" "R1" (at 0 0 0)) (property "Value" "${val}" (at 0 0 0)))
      (symbol (lib_id "T:R") (at 110 100 0) (uuid "r2") (property "Reference" "R2" (at 0 0 0)) (property "Value" "1k" (at 0 0 0)))
      (wire (pts (xy 100 97.46) (xy 110 97.46)) (uuid "w1")) (label "A" (at 100 97.46 0) (uuid "la"))
      (wire (pts (xy 100 102.54) (xy 110 102.54)) (uuid "w2")) (label "B" (at 100 102.54 0) (uuid "lb")))`;
  };
  const card = (val: string) =>
    exportSpice(SchDocument.parse(mk(val)))
      .netlist.split("\n")
      .find((l) => l.startsWith("R1 ")) || "";
  assert.ok(card("4.7k").endsWith(" 4.7k"), card("4.7k"));
  assert.ok(card("2M2").endsWith(" 2.2MEG"), card("2M2")); // RKM + M→MEG
  assert.ok(card("100").endsWith(" 100"), card("100"));
  assert.ok(card("10kΩ").endsWith(" 10k"), card("10kΩ")); // unit symbol stripped
});

test("buildAnalysisCard: op/dc/tran/ac → exact ngspice directives", () => {
  assert.equal(buildAnalysisCard("op"), ".op");
  assert.equal(
    buildAnalysisCard("dc", { source: "V1", start: 0, stop: 5, step: 0.1 }),
    ".dc V1 0 5 0.1",
  );
  assert.equal(buildAnalysisCard("tran", { tstep: "1u", tstop: "5m" }), ".tran 1u 5m");
  assert.equal(
    buildAnalysisCard("tran", { tstep: "1u", tstop: "5m", tstart: "0" }),
    ".tran 1u 5m 0",
  );
  assert.equal(
    buildAnalysisCard("ac", { variation: "dec", points: 10, fstart: "1", fstop: "1MEG" }),
    ".ac dec 10 1 1MEG",
  );
  // defaults are sane when params are omitted
  assert.equal(buildAnalysisCard("dc"), ".dc V1 0 5 0.1");
});

// ---- board 3D model ------------------------------------------------------

function rectBoard(w = 50, h = 30): string {
  return `(kicad_pcb (version 20221018) (generator eda-eval-test)
    (general (thickness 1.6))
    (gr_rect (start 0 0) (end ${w} ${h}) (layer "Edge.Cuts") (width 0.1)))`;
}

test("exportObj: board slab → OBJ with vertices, faces, thickness header", () => {
  const doc = importedBoard(rectBoard(50, 30));
  const obj = exportObj(doc);
  assert.ok(obj.includes("o board"));
  assert.ok(obj.includes("thickness=1.6mm"));
  const verts = obj.split("\n").filter((l) => l.startsWith("v "));
  const faces = obj.split("\n").filter((l) => l.startsWith("f "));
  assert.ok(verts.length >= 8, `slab needs ≥8 verts, got ${verts.length}`);
  assert.ok(faces.length >= 8, `slab needs ≥8 faces, got ${faces.length}`);
});

// ---- the OBJ mesh's holes -------------------------------------------------
// The STEP assembly cuts a hole through the board for each cutout, each drilled pad and each through via. The OBJ is
// the same board, so its slab is one closed solid with those holes — and it said nothing about them before. The tests
// read the mesh back: the slab's faces close on every edge exactly once (watertight and consistently wound), no face
// covers a hole, and the top face's area is the board's less the holes'.

type Vec = { x: number; y: number; z: number };
type Tri = [Vec, Vec, Vec];

/** The OBJ as vertices and faces, by object. */
function objMesh(text: string): { verts: Vec[]; objects: Map<string, Tri[]> } {
  const verts: Vec[] = [];
  const objects = new Map<string, Tri[]>();
  let current = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("v ")) {
      const [, x, y, z] = line.split(/\s+/);
      verts.push({ x: Number(x), y: Number(y), z: Number(z) });
    } else if (line.startsWith("o ")) {
      current = line.slice(2);
      objects.set(current, []);
    } else if (line.startsWith("f ")) {
      const ids = line.slice(2).split(/\s+/).map((n) => verts[Number(n) - 1]!);
      const list = objects.get(current);
      if (!list) throw new Error(`a face before any object: ${line}`);
      if (ids.length === 3) list.push(ids as Tri);
      else list.push([ids[0]!, ids[1]!, ids[2]!], [ids[0]!, ids[2]!, ids[3]!]); // a quad, as two triangles
    }
  }
  return { verts, objects };
}

/** The flat triangle of an XY projection that holds `p` (its boundary counts). */
function covers([a, b, c]: Tri, p: { x: number; y: number }): boolean {
  const side = (p1: Vec, p2: Vec, p3: Vec) => (p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x);
  const d1 = side(a, b, p as Vec), d2 = side(b, c, p as Vec), d3 = side(c, a, p as Vec);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

/** The directed edges of a closed, consistently wound surface: each appears exactly once. */
function openEdges(tris: Tri[]): string[] {
  const at = (p: Vec) => `${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}`;
  const seen = new Map<string, number>();
  for (const t of tris)
    for (let i = 0; i < 3; i++) {
      const edge = `${at(t[i]!)} -> ${at(t[(i + 1) % 3]!)}`;
      seen.set(edge, (seen.get(edge) ?? 0) + 1);
    }
  return [...seen].filter(([, n]) => n !== 1).map(([edge]) => edge);
}

/** A board with a cutout, a drilled pad and a via, so the mesh has one hole of each kind it cuts. */
function holedBoard(): string {
  return `(kicad_pcb (version 20221018) (generator eda-eval-test)
    (general (thickness 1.6))
    (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
    (gr_rect (start 0 0) (end 50 30) (layer "Edge.Cuts") (width 0.1))
    (gr_circle (center 25 15) (end 28 15) (layer "Edge.Cuts") (width 0.1))
    (footprint "test:one" (layer "F.Cu") (at 10 10)
      (pad "1" thru_hole circle (at 0 0) (size 2 2) (drill 1) (layers "*.Cu" "*.Mask")))
    (via (at 40 20) (size 1.6) (drill 0.8) (layers "F.Cu" "B.Cu")))`;
}

test("exportObj: a cutout, a drilled pad and a via are holes through the board's slab", () => {
  const obj = exportObj(importedBoard(holedBoard()));
  const { verts, objects } = objMesh(obj);
  const board = objects.get("board");
  assert.ok(board, "the OBJ names the board's slab as its own object");
  assert.ok(objects.has("copper") && objects.has("bodies"), "the copper and the bodies are objects of their own");

  // The slab closes: a hole or a face the wrong way round leaves an edge used once (or three times).
  assert.deepEqual(openEdges(board), [], "the board's faces are a closed, consistently wound solid");

  // Each hole is cut, in world coordinates (KiCad's y is flipped): no face of the slab covers its centre.
  const holes = [
    { what: "the outline's cutout", at: { x: 25, y: -15 }, radius: 3 },
    { what: "the drilled pad", at: { x: 10, y: -10 }, radius: 0.5 },
    { what: "the via", at: { x: 40, y: -20 }, radius: 0.4 },
  ];
  for (const hole of holes) assert.equal(board.filter((t) => covers(t, hole.at)).length, 0, `${hole.what} is a hole, not copper`);
  // And each hole has its wall: vertices on its radius at both faces.
  for (const hole of holes) {
    const ring = verts.filter((v) => Math.abs(Math.hypot(v.x - hole.at.x, v.y - hole.at.y) - hole.radius) < 0.01);
    assert.ok(ring.some((v) => v.z === 0) && ring.some((v) => v.z === 1.6), `${hole.what} has a wall through the board`);
  }

  // The top face is the board less its holes (a chord polygon of a circle is a little under the circle).
  const top = board.filter((t) => t.every((v) => Math.abs(v.z - 1.6) < 1e-6));
  const area = top.reduce((sum, [a, b, c]) => sum + Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2, 0);
  const less = 50 * 30 - Math.PI * 3 ** 2 - Math.PI * 0.5 ** 2 - Math.PI * 0.4 ** 2;
  assert.ok(Math.abs(area - less) < 1, `the top face is the board less its holes: ${area.toFixed(3)} mm², expected ${less.toFixed(3)}`);
});

test("exportObj: a real board's drilled pads are holes in its mesh too", () => {
  const text = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/eda/examples/indicator.kicad_pcb", import.meta.url), "utf8");
  const doc = importedBoard(text);
  const { objects } = objMesh(exportObj(doc));
  const board = objects.get("board")!;
  assert.deepEqual(openEdges(board), [], "the board's slab closes");
  const drilled = [...doc.footprints()].flatMap((fp) => fp.pads.filter((pad) => pad.drill).map((pad) => ({ x: pad.at.x, y: -pad.at.y })));
  assert.ok(drilled.length >= 2, "this board has drilled pads");
  for (const pad of drilled) assert.equal(board.filter((t) => covers(t, pad)).length, 0, `the drilled pad at ${pad.x}, ${pad.y} is a hole`);
});
