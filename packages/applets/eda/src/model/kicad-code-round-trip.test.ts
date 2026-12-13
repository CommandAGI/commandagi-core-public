/**
 * A KICAD BOARD OF REAL SIZE AND SHAPE IS WRITTEN AS CODE (docs/formats.md § a circuit written as code).
 *
 * Found on 2026-11-04 by opening a multi-layer KiCad board: a tile's board
 * (about 4,000 tracks, 400 vias and 50 zones) wrote a `.pcb.tsx` over the sandbox's 1,000,000-byte source bound, and the
 * hub's schematic did not read back as the circuit, because its USB-C connector's footprint has two locating pegs, pads
 * of no number that no symbol pin draws. Both were refused on save.
 *
 * Run:  cd packages/applets/eda && node --import tsx --test src/model/kicad-code-round-trip.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { runCodeSource } from "@commandagi/document/code/runner";
import { CODE_LIMITS } from "@commandagi/document/code";
import { circuitToCode } from "./circuit-code";
import { openCodeDocument, type CodeDeps } from "./code-document";
import { importKicad } from "./kicad-import";
import { readConductors, readParts } from "./circuit";
import { boardMeaningKey } from "./board-code";

const uuid = (kind: number, i: number) => `${kind.toString(16).padStart(8, "0")}-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;

/** A schematic of `n` two-pin connectors from one library symbol, each pin on its own label. */
function schematic(n: number): string {
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const x = 25.4 + (i % 40) * 12.7, y = 25.4 + Math.floor(i / 40) * 12.7;
    parts.push(`  (symbol (lib_id "t:CONN") (at ${x} ${y} 0) (unit 1) (in_bom yes) (on_board yes) (uuid "${uuid(1, i)}")
    (property "Reference" "J${i + 1}" (at ${x} ${y - 3.81} 0)) (property "Value" "CONN" (at ${x} ${y + 3.81} 0))
    (pin "1" (uuid "${uuid(2, i)}")) (pin "2" (uuid "${uuid(3, i)}"))
    (instances (project "t" (path "/${uuid(0, 0)}" (reference "J${i + 1}") (unit 1)))))
  (label "A${i}" (at ${x - 5.08} ${y} 0) (uuid "${uuid(4, i)}"))
  (label "B${i}" (at ${x + 5.08} ${y} 0) (uuid "${uuid(5, i)}"))`);
  }
  return `(kicad_sch (version 20231120) (generator "test") (uuid "${uuid(0, 0)}")
  (paper "User" 600 600)
  (lib_symbols
    (symbol "t:CONN" (in_bom yes) (on_board yes)
      (property "Reference" "J" (at 0 3.81 0)) (property "Value" "CONN" (at 0 -3.81 0))
      (symbol "CONN_1_1"
        (pin passive line (at -5.08 0 0) (length 2.54) (name "A") (number "1"))
        (pin passive line (at 5.08 0 180) (length 2.54) (name "B") (number "2")))))
${parts.join("\n")}
)
`;
}

/**
 * A four-layer board of `n` connectors, each with two locating pegs (pads of no number), and per connector `tracks`
 * segments in a chain on its two nets, `vias` vias and `zones` zones of 40 points each.
 */
function board(n: number, { tracks, vias, zones }: { tracks: number; vias: number; zones: number }): string {
  const nets = Array.from({ length: n }, (_, i) => [`A${i}`, `B${i}`]).flat();
  const out: string[] = [];
  let seg = 0;
  for (let i = 0; i < n; i++) {
    const x = 5 + (i % 40) * 4, y = 5 + Math.floor(i / 40) * 4;
    const a = 2 * i + 1, b = 2 * i + 2;
    out.push(`  (footprint "t:CONN" (layer "F.Cu") (uuid "${uuid(6, i)}") (at ${x} ${y})
    (property "Reference" "J${i + 1}" (at 0 -1.5 0) (layer "F.SilkS"))
    (property "Value" "CONN" (at 0 1.5 0) (layer "F.Fab"))
    (path "/${uuid(1, i)}")
    (attr smd)
    (pad "1" smd rect (at -0.6 0) (size 0.5 0.8) (layers "F.Cu" "F.Paste" "F.Mask") (net ${a} "A${i}") (uuid "${uuid(7, i)}"))
    (pad "2" smd rect (at 0.6 0) (size 0.5 0.8) (layers "F.Cu" "F.Paste" "F.Mask") (net ${b} "B${i}") (uuid "${uuid(8, i)}"))
    (pad "" np_thru_hole circle (at -1.2 -0.9) (size 0.4 0.4) (drill 0.4) (layers "*.Cu" "*.Mask") (uuid "${uuid(9, i)}"))
    (pad "" np_thru_hole circle (at 1.2 -0.9) (size 0.4 0.4) (drill 0.4) (layers "*.Cu" "*.Mask") (uuid "${uuid(10, i)}")))`);
    // A chain of short legs from each pad, as a router lays them, on the four layers in turn.
    for (const [net, sx] of [[a, x - 0.6], [b, x + 0.6]] as const) {
      let px = sx, py = y;
      for (let k = 0; k < tracks / 2; k++) {
        const nx = +(px + (k % 2 ? 0.137 : 0)).toFixed(4), ny = +(py + (k % 2 ? 0 : 0.113)).toFixed(4);
        const layer = ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu"][Math.floor(k / 5) % 4];
        out.push(`  (segment (start ${px} ${py}) (end ${nx} ${ny}) (width 0.09) (layer "${layer}") (net ${net}) (uuid "${uuid(11, seg++)}"))`);
        if (k % 5 === 4 && k < tracks / 2 - 1)
          out.push(`  (via (at ${nx} ${ny}) (size 0.3) (drill 0.2) (layers "F.Cu" "B.Cu") (net ${net}) (uuid "${uuid(12, seg)}"))`);
        px = nx;
        py = ny;
      }
    }
    for (let v = 0; v < vias; v++)
      out.push(`  (via (at ${x + 1.5} ${y + 0.3 * v}) (size 0.3) (drill 0.2) (layers "F.Cu" "B.Cu") (net ${a}) (uuid "${uuid(13, i * 100 + v)}"))`);
    for (let z = 0; z < zones; z++) {
      const pts = Array.from({ length: 40 }, (_, k) => {
        const t = (k / 40) * 2 * Math.PI;
        return `(xy ${(x + 1.8 * Math.cos(t)).toFixed(6)} ${(y + 1.8 * Math.sin(t)).toFixed(6)})`;
      }).join(" ");
      out.push(`  (zone (net ${b}) (net_name "B${i}") (layer "In${(z % 2) + 1}.Cu") (uuid "${uuid(14, i * 100 + z)}") (hatch edge 0.5)
    (connect_pads (clearance 0.1)) (min_thickness 0.1) (fill (thermal_gap 0.2) (thermal_bridge_width 0.2))
    (polygon (pts ${pts})))`);
    }
  }
  return `(kicad_pcb (version 20241229) (generator "pcbnew") (generator_version "9.0")
  (general (thickness 1.6))
  (layers (0 "F.Cu" signal) (4 "In1.Cu" signal) (6 "In2.Cu" signal) (2 "B.Cu" signal) (25 "Edge.Cuts" user) (37 "F.SilkS" user))
  (setup
    (stackup
      (layer "F.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 1" (type "prepreg") (thickness 0.2) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))
      (layer "In1.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 2" (type "core") (thickness 1.06) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))
      (layer "In2.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 3" (type "prepreg") (thickness 0.2) (material "FR4") (epsilon_r 4.5) (loss_tangent 0.02))
      (layer "B.Cu" (type "copper") (thickness 0.035))))
  (net 0 "")
${nets.map((name, i) => `  (net ${i + 1} "${name}")`).join("\n")}
  (gr_rect (start 0 0) (end 170 ${8 + Math.ceil(n / 40) * 4}) (stroke (width 0.1) (type default)) (fill no) (layer "Edge.Cuts") (uuid "${uuid(15, 0)}"))
${out.join("\n")}
)
`;
}

const deps = (): CodeDeps => ({
  read: async () => null,
  run: async (path, source, inputs) => runCodeSource({ path: path.split("/").pop()!, source, inputs: inputs ?? {} }).graph,
});

test("a connector whose footprint has pads of no number (locating pegs) reads back as the circuit it was written from", async () => {
  const { graph } = importKicad({ pcbText: board(1, { tracks: 2, vias: 0, zones: 0 }), schText: schematic(1) }, { id: "pegs" });
  const j1 = readParts(graph).find((p) => p.params.ref === "J1")!;
  assert.equal(j1.params.pins.filter((p) => p.number === "").length, 2, "the import keeps the two pegs as pads of no number");
  const r = await circuitToCode(graph, "pegs", deps());
  assert.equal(r.kind, "ok", r.kind === "refused" ? r.reason : "");
  // The pegs are the footprint's: the library file holds them, and the schematic names only the symbol's pins.
  const files = r.kind === "ok" ? Object.fromEntries(r.files.map((f) => [f.path, f.text])) : {};
  assert.equal((files["pegs.pretty/CONN.kicad_mod"]!.match(/np_thru_hole/g) ?? []).length, 2);
  const again = await openCodeDocument("pegs.pcb.tsx", files["pegs.pcb.tsx"]!, { ...deps(), read: async (p) => files[p] ?? null });
  const pegs = readParts(again.graph).find((p) => p.params.ref === "J1")!.params.pins.filter((p) => p.number === "");
  assert.equal(pegs.length, 2, "the board read back has both pegs");
});

test("a board of the hub's size (about 10,000 tracks, 1,600 vias, 120 zones) is written as code and reads back as the circuit", async () => {
  // 120 connectors × (84 tracks, 13 vias, 1 zone): 10,080 tracks, 1,560 vias (840 in the chains), 120 zones.
  const { graph } = importKicad({ pcbText: board(120, { tracks: 84, vias: 6, zones: 1 }), schText: schematic(120) }, { id: "large" });
  const copper = readConductors(graph);
  assert.ok(copper.filter((c) => c.params.kind === "run").length >= 10_000, "the fixture has the hub's tracks");
  const r = await circuitToCode(graph, "large", deps());
  assert.equal(r.kind, "ok", r.kind === "refused" ? r.reason : "");
  const pcb = r.kind === "ok" ? r.files.find((f) => f.path === "large.pcb.tsx")!.text : "";
  // circuitToCode ran the written board again and compared it with the circuit by meaning. That it is over the old
  // bound is what this case is about; that it is under the sandbox's is what a save needs.
  assert.ok(pcb.length > 1_000_000, `the board is ${pcb.length} bytes: a real board's code is over a megabyte`);
  assert.ok(pcb.length < CODE_LIMITS.maxSourceBytes, `the board is ${pcb.length} bytes, within the sandbox's ${CODE_LIMITS.maxSourceBytes}`);
});

test("two KiCad segments drawn over each other the two ways mean one board, whichever holds which uuid", () => {
  // R2 has such pairs (a router laid one leg there and back). Saved from the editor, the board read back paired the two
  // uuids with the two segments the other way round, and the save was refused as "another circuit".
  const twice = (first: string, second: string) =>
    board(1, { tracks: 2, vias: 0, zones: 0 }).replace(
      /\n\)\n$/,
      `\n  (segment (start 20 20) (end 21 20) (width 0.09) (layer "F.Cu") (net 1) (uuid "${first}"))\n  (segment (start 21 20) (end 20 20) (width 0.09) (layer "F.Cu") (net 1) (uuid "${second}"))\n)\n`,
    );
  const key = (pcb: string) => boardMeaningKey(importKicad({ pcbText: pcb, schText: schematic(1) }, { id: "twice" }).graph);
  assert.equal(key(twice(uuid(16, 1), uuid(16, 2))), key(twice(uuid(16, 2), uuid(16, 1))));
  assert.notEqual(key(twice(uuid(16, 1), uuid(16, 2))), key(twice(uuid(16, 1), uuid(16, 3))), "a uuid of its own is still the board's");
});
