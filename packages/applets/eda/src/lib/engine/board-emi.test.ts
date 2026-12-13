// The EMI study on a real board: UpperBody-001's Hand board (hardware/modules/UpperBody-001/ee),
// opened from its code. The 6 V servo buck's output loop is found in the board's own copper, and the cut where its
// switch node runs beside the MPR121 touch lines names ELE0 (on In1.Cu, under SW_6V on F.Cu) as the most coupled.
// The GND return is the In1.Cu pour: the loop reads it as chords between the vias that join it.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/engine/board-emi.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { runCodeSource } from "@commandagi/document/code/runner";
import { DocumentBoard } from "../model/board-view";
import { openCodeDocument } from "../../model/code-document";
import { boardEmiStudy, stackHeights, type EmiStudyOptions } from "./board-emi";

const dir = new URL("../../../../../../working/home+org-commandagi+hardware/modules/UpperBody-001/ee/", import.meta.url);
const read = (p: string) => { try { return readFileSync(new URL(p, dir), "utf8"); } catch { return null; } };
const board = new DocumentBoard((await openCodeDocument("Hand board.pcb.tsx", read("Hand board.pcb.tsx")!, {
  read: async (p) => read(p),
  run: async (p, source, inputs) => runCodeSource({ path: p, source, inputs: inputs ?? {} }).graph,
})).graph);
const stack = stackHeights([
  { name: "F.Cu", role: "conductor", thickness: 0.035 },
  { name: "prepreg 1", role: "dielectric", thickness: 0.2104, dk: 4.4 },
  { name: "In1.Cu", role: "conductor", thickness: 0.0152 },
  { name: "core", role: "dielectric", thickness: 1.065, dk: 4.6 },
  { name: "In2.Cu", role: "conductor", thickness: 0.0152 },
  { name: "prepreg 2", role: "dielectric", thickness: 0.2104, dk: 4.4 },
  { name: "B.Cu", role: "conductor", thickness: 0.035 },
]);
const pin = (ref: string, net: string) => ({ ref, pin: board.footprints().find((f) => f.ref === ref)!.pads.find((p) => p.netName === net)!.number });
const options = (over: Partial<EmiStudyOptions> = {}): EmiStudyOptions => ({
  stack,
  amps: 1,
  frequencyHz: 500e3,
  loop: [
    { kind: "copper", net: "SW_6V", from: pin("U2", "SW_6V"), to: pin("L1", "SW_6V") },
    { kind: "body", from: pin("L1", "SW_6V"), to: pin("L1", "V6"), heightMm: 1.2, label: "L1" },
    { kind: "copper", net: "V6", from: pin("L1", "V6"), to: pin("C8", "V6") },
    { kind: "body", from: pin("C8", "V6"), to: pin("C8", "GND"), heightMm: 0.6, label: "C8" },
    { kind: "copper", net: "GND", from: pin("C8", "GND"), to: pin("U2", "GND") },
    { kind: "body", from: pin("U2", "GND"), to: pin("U2", "SW_6V"), heightMm: 0.3, label: "U2" },
  ],
  scan: { heightMm: 3, stepMm: 1 },
  victims: ["ELE9", "ELE10", "ELE11", "FSR_THUMB"],
  ...over,
});

test("the buck's output loop closes in the board's own copper and its field is strongest over the loop", () => {
  const r = boardEmiStudy(board, options());
  assert.deepEqual(r.pieces.at(-1)!.b, r.pieces[0]!.a, "the loop ends where it began");
  for (let i = 1; i < r.pieces.length; i++) assert.deepEqual(r.pieces[i]!.a, r.pieces[i - 1]!.b, `piece ${i} starts where the last ended`);
  // The switch node changes layer: the path goes through vias (vertical pieces).
  assert.ok(r.pieces.some((p) => p.label === "SW_6V" && p.a[0] === p.b[0] && p.a[1] === p.b[1] && p.a[2] !== p.b[2]));
  const [px, py] = r.scan.peak.at;
  const xs = r.pieces.flatMap((p) => [p.a[0], p.b[0]]), ys = r.pieces.flatMap((p) => [p.a[1], p.b[1]]);
  assert.ok(px >= Math.min(...xs) - 1 && px <= Math.max(...xs) + 1 && py >= Math.min(...ys) - 1 && py <= Math.max(...ys) + 1, `peak ${r.scan.peak.at}`);
  // Twice the current, twice the field (a linear solve), and the same bits on a second run.
  const twice = boardEmiStudy(board, options({ amps: 2 }));
  assert.ok(Math.abs(twice.scan.peak.value / r.scan.peak.value - 2) < 1e-12);
  const hash = (m: Float64Array) => createHash("sha256").update(Buffer.from(m.buffer)).digest("hex");
  assert.equal(hash(boardEmiStudy(board, options()).scan.magnitude), hash(r.scan.magnitude));
});

test("where SW_6V runs beside the touch lines, the cut names ELE0 on In1.Cu as the most coupled", () => {
  const r = boardEmiStudy(board, options({ victims: ["ELE0", "ELE1", "ELE2"], cut: { net: "SW_6V", near: { x: 47.9, y: 3.2 }, halfWidthMm: 2.5, fineMm: 0.008, coarseMm: 0.15 } }));
  const cut = r.cut!;
  assert.equal(cut.aggressor.layer, "F.Cu");
  assert.equal(cut.strongest?.net, "ELE0");
  assert.ok(cut.conductors.some((c) => c.net === "ELE0" && c.layer === "In1.Cu"));
  // The line is offset 0.9 mm from the switch node, through 0.21 mm of prepreg: a sixth of its capacitance is to the switch node.
  const ratio = cut.strongest!.mutualPfPerM / cut.strongest!.selfPfPerM;
  assert.ok(ratio > 0.05 && ratio < 0.5, `Cm/C ${ratio}`);
});

test("above a tenth of a wavelength the study is refused, not answered", () => {
  assert.throws(() => boardEmiStudy(board, options({ frequencyHz: 2e9 })), /electrically-short/);
});
