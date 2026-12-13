// A net class's least track width is a DRC rule in the `.kicad_dru` we write, and a neck-down below it is allowed only
// in the courtyard of a part with a pad finer than the class, and only that short (kicad.ts `netClassRules`). Judged by
// KiCad's own DRC where kicad-cli is installed, and by ours.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/layout/dru.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildCircuit, type EdaPartParams } from "../../model/circuit";
import { projectBoard } from "../model/board-view";
import { runDrc } from "../engine/drc";
import { modelDesignRules } from "./checks";
import { constraintModel, setConstraint } from "./constraints";
import { kicadHandoff, netClassRules } from "./kicad";

const kicadCli = process.env.COMMANDAGI_KICAD_CLI || ["/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli"].find((p) => existsSync(p));

/** A QFN-like U1 (0.7 × 0.15 mm pads, courtyard 4.8 × 2.4 mm) whose p1 is +3V3, and a 1 mm pad J1 of +3V3 6.4 mm from it. */
function board(runs: { from: number; to: number; width: number }[]) {
  const pins: EdaPartParams["pins"] = [0, 1, 2].map((i) => ({ id: `p${i + 1}`, number: String(i + 1), pad: { type: "smd", shape: "rect", at: { x: -1.6, y: -0.8 + i * 0.4 }, size: { w: 0.7, h: 0.15 }, layers: ["F.Cu"] } }));
  const u1: EdaPartParams = {
    ref: "U1", footprint: "Test:QFN", placement: { x: 10, y: 10, rot: 0, side: "top" }, pins,
    boardArtwork: { graphics: [{ id: "c", kind: "rect", points: [{ x: -2.4, y: -1.2 }, { x: 2.4, y: 1.2 }], widthMm: 0.05, layer: "F.CrtYd", filled: false }], texts: [] },
  };
  const j1: EdaPartParams = { ref: "J1", footprint: "Test:Pad", placement: { x: 2, y: 9.2, rot: 0, side: "top" }, pins: [{ id: "a", number: "1", pad: { type: "smd", shape: "rect", at: { x: 0, y: 0 }, size: { w: 1, h: 1 }, layers: ["F.Cu"] } }] };
  let graph = buildCircuit({
    id: "dru",
    parts: [u1, j1],
    nets: [{ name: "+3V3", contacts: [{ ref: "U1", pin: "p1" }, { ref: "J1", pin: "a" }], copper: [] }],
    conductors: [],
    board: { thicknessMm: 1.6, layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })), boardArtwork: { graphics: [{ id: "o", kind: "rect", points: [{ x: 0, y: 0 }, { x: 20, y: 20 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] } },
  });
  graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.2, clearance: 0.1, viaDiameter: 0.5, viaDrill: 0.3 });
  graph = setConstraint(graph, { constraint: "netclass", name: "Power", nets: ["+3V3"], width: 0.2, clearance: 0.1 });
  const doc = projectBoard(graph);
  const net = [...doc.nets()].find(([, n]) => n === "+3V3")![0];
  for (const r of runs) doc.addRun([{ x: r.from, y: 9.2 }, { x: r.to, y: 9.2 }], r.width, "F.Cu", net);
  return projectBoard(doc.graph);
}

/** What the two DRCs find on the board, by rule. */
async function judge(doc: ReturnType<typeof board>) {
  const model = constraintModel(doc.graph);
  const ours = runDrc(doc, {}, modelDesignRules(model)).filter((v) => v.rule !== "unconnected").map((v) => v.rule);
  if (!kicadCli) return { ours, kicad: null };
  const dir = await mkdtemp(path.join(os.tmpdir(), "commandagi-dru-"));
  try {
    for (const f of kicadHandoff(doc.graph, "board")!) await writeFile(path.join(dir, f.name), f.content);
    await new Promise<void>((resolve) => execFile(kicadCli, ["pcb", "drc", "--format", "json", "--severity-error", "--all-track-errors", "-o", "drc.json", "board.kicad_pcb"], { cwd: dir }, () => resolve()));
    const drc = JSON.parse(await readFile(path.join(dir, "drc.json"), "utf8")) as { violations: { type: string }[] };
    return { ours, kicad: drc.violations.map((v) => v.type).filter((t) => !t.startsWith("lib_footprint") && t !== "footprint_type_mismatch") };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("the .kicad_dru states each class's least track width, and a neck-down only at a fine-pitch part's courtyard, that short", () => {
  const dru = netClassRules(constraintModel(board([]).graph), board([]).footprints())!;
  assert.match(dru, /\(rule "Power width"\s+\(condition "A\.NetClass == 'Power'"\)\s+\(constraint track_width \(min 0\.2mm\)\)\)/);
  assert.match(dru, /\(rule "Power neck-down width"[^]*A\.intersectsCourtyard\('U1'\)[^]*\(constraint track_width \(min 0\.15mm\)\)/);
  assert.match(dru, /\(rule "Power neck-down length"[^]*A\.Width < 0\.2mm[^]*\(constraint track_segment_length \(max 1\.55mm\)\)/);
  assert.ok(dru.indexOf("Power width") < dru.indexOf("Power neck-down width"), "KiCad takes the last matching rule");
});

test("a power net with a long thin piece fails DRC", async () => {
  const found = await judge(board([{ from: 2.5, to: 8.4, width: 0.09 }]));
  assert.ok(found.ours.includes("track-width"), `ours: ${found.ours}`);
  if (found.kicad) assert.ok(found.kicad.includes("track_width"), `KiCad: ${found.kicad}`);
});

test("a thin piece in a fine-pitch part's courtyard that is longer than the neck-down reach fails DRC", async () => {
  const found = await judge(board([{ from: 2.5, to: 6.6, width: 0.2 }, { from: 6.6, to: 8.4, width: 0.15 }]));
  assert.ok(found.ours.includes("track-width"), `ours: ${found.ours}`);
  if (found.kicad) assert.ok(found.kicad.includes("track_segment_length"), `KiCad: ${found.kicad}`);
});

test("the same net necked down only at a QFN pin's entry passes DRC", async () => {
  const found = await judge(board([{ from: 2.5, to: 7.5, width: 0.2 }, { from: 7.5, to: 8.4, width: 0.15 }]));
  assert.deepEqual(found.ours, []);
  if (found.kicad) assert.deepEqual(found.kicad, []);
});

// Sip Waterer on dev, 2026-11-13: KiCad failed every candidate on `drill_out_of_range` (the WROOM-02's 0.2 mm thermal
// vias, the board's least hole 0.3 mm from its classes' via drill) while our DRC passed them. Both fail it now, and a
// hole at the least passes both.
test("a pad's hole under the board's least through hole fails our DRC as KiCad's drill_out_of_range", async () => {
  const holed = (drill: number) => {
    const pad = (id: string, x: number) => ({ id, number: "1", pad: { type: "thru_hole" as const, shape: "circle" as const, at: { x, y: 0 }, size: { w: 0.6, h: 0.6 }, drill: { w: drill, h: drill, oval: false }, layers: ["*.Cu"] } });
    const v1: EdaPartParams = { ref: "V1", footprint: "Test:Via", placement: { x: 5, y: 5, rot: 0, side: "top" }, pins: [pad("a", 0)] };
    let graph = buildCircuit({
      id: "holes", parts: [v1], nets: [{ name: "GND", contacts: [{ ref: "V1", pin: "a" }], copper: [] }], conductors: [],
      board: { thicknessMm: 1.6, layers: ["F.Cu", "B.Cu"].map((name, i) => ({ ordinal: i * 31, name, type: "signal" })), boardArtwork: { graphics: [{ id: "o", kind: "rect", points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], widthMm: 0.05, layer: "Edge.Cuts", filled: false }], texts: [] } },
    });
    graph = setConstraint(graph, { constraint: "netclass", name: "Default", nets: ["*"], width: 0.2, clearance: 0.1, viaDiameter: 0.6, viaDrill: 0.3 });
    return projectBoard(graph);
  };
  const small = await judge(holed(0.2));
  assert.ok(small.ours.includes("hole-size"), small.ours.join(", "));
  if (small.kicad) assert.ok(small.kicad.includes("drill_out_of_range"), small.kicad.join(", "));
  const least = await judge(holed(0.3));
  assert.ok(!least.ours.includes("hole-size"), least.ours.join(", "));
  if (least.kicad) assert.ok(!least.kicad.includes("drill_out_of_range"), least.kicad.join(", "));
});
