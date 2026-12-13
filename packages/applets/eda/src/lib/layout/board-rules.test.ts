// THE RULES A BOARD STATES, READ BY THE CHECKS (docs/eda-layout.md § the constraint model): the least annular ring
// from the board setup.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/layout/board-rules.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { DocumentBoard } from "../model/board-view";
import type { DesignRules } from "../model/design-rules";
import { runDrc } from "../engine/drc";
import { joinBoardCode } from "../../model/board-code";
import { resolveIdealSymbols } from "../../model/schematic/authoring";
import { boardDesignRules } from "./checks";
import { constraintModel, ipc2221Width, ruleOf } from "./constraints";
import { impedanceFindings, impedanceOf, lineGeometry, widthForImpedance } from "./impedance";
import { netClassProject } from "./kicad";
import { heatRises, temperatureFindings, THERMAL_RISE_LIMIT, type PartRise } from "./temperature";
import { stackOf } from "../../model/circuit";

const SCH = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/eda/code/Divider.sch.tsx", import.meta.url), "utf8");
const SHEET = resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: SCH, inputs: {} }).graph);

const board = (children: string) => `export default () => (
  <board schematic="Divider.sch.tsx" width={40} height={30}${children.includes("<stack") ? "" : " core={1.5} copper={0.035}"}>
    <component name="R1" footprint="smd-0805" pcbX={10} pcbY={10} />
    <component name="R2" footprint="smd-0805" pcbX={25} pcbY={10} />
    <component name="V1" footprint="smd-0805" pcbX={10} pcbY={22} />
    <trace layer="F.Cu" width={0.25} points={[[11, 10], [24, 10]]} from=".R1 > .pin2" to=".R2 > .pin1" />
    ${children}
  </board>
);
`;
const run = (text: string): OpGraph => joinBoardCode(SHEET, runCodeSource({ path: "Divider.pcb.tsx", source: text, inputs: {} }).graph, "Divider.sch.tsx");
const rings = (graph: OpGraph, rules?: DesignRules) => runDrc(new DocumentBoard(graph), {}, rules).filter((v) => v.rule === "annular-ring").map((v) => v.message);

// The Rail monitor's stack (JLCPCB's JLC04161H-7628): 0.2104 mm of Dk 4.4 prepreg under the outer copper.
const COPPER = `material: { name: "copper", conductivity: 58000000, thermalConductivity: 401 }`;
const PREPREG = `material: { name: "FR-4 7628 prepreg", dk: 4.4, dkAtHz: 1000000000, thermalConductivity: 0.3 }`;
const STACK = `<stack name="jlc" layers={[
      { name: "F.Cu", role: "conductor", thickness: 0.035, ${COPPER} },
      { name: "prepreg 1", role: "dielectric", thickness: 0.2104, ply: "prepreg", ${PREPREG} },
      { name: "In1.Cu", role: "conductor", thickness: 0.0152, ${COPPER} },
      { name: "core", role: "dielectric", thickness: 1.065, ply: "core", material: { name: "FR-4 core", dk: 4.6, dkAtHz: 1000000000, thermalConductivity: 0.3 } },
      { name: "In2.Cu", role: "conductor", thickness: 0.0152, ${COPPER} },
      { name: "prepreg 2", role: "dielectric", thickness: 0.2104, ply: "prepreg", ${PREPREG} },
      { name: "B.Cu", role: "conductor", thickness: 0.035, ${COPPER} },
    ]} />`;

test("an impedance with no width is laid at the width the stack gives it, and the check holds the copper to it", () => {
  const g = lineGeometry(stackOf(run(board(STACK))), "F.Cu");
  assert.ok(typeof g !== "string", String(g));
  assert.deepEqual([g.form, g.heightMm, g.epsR], ["microstrip", 0.2104, 4.4]);
  // 50 Ω on 0.21 mm of FR-4 is about 0.4 mm (a fab house's calculator gives 0.36 to 0.40 mm for this stack).
  const model = constraintModel(run(board(`${STACK}<netclass name="RF" nets={["OUT"]} impedance={50} />`)));
  const w = ruleOf(model, "OUT").width;
  assert.ok(w > 0.33 && w < 0.42, `${w} mm`);
  assert.ok(Math.abs(impedanceOf(g, w) - 50) < 0.5);
  // A pair: 90 Ω differential at a 0.15 mm gap gives both nets one width, narrower than one 50 Ω line (each line of a
  // pair is near 45 Ω odd mode, and the coupling lowers it).
  const [a, b] = [...model.rules.keys()].filter((n) => n !== "OUT");
  const pair = constraintModel(run(board(`${STACK}<diffpair name="USB" positive="${a}" negative="${b}" gap={0.15} impedance={90} />`)));
  assert.deepEqual(pair.problems, []);
  const pw = ruleOf(pair, a).width;
  assert.equal(ruleOf(pair, b).width, pw);
  assert.ok(pw < w && Math.abs(impedanceOf(g, pw, 0.15) - 90) < 0.5, `${pw} mm`);
  assert.match(constraintModel(run(board(`${STACK}<diffpair name="USB" positive="${a}" negative="${b}" impedance={90} />`))).problems.join(";"), /<diffpair USB> asks for 90 Ω and states no gap/);

  // The check: the divider's 0.25 mm OUT track is about 65 Ω, not 50.
  const graph = run(board(`${STACK}<netclass name="RF" nets={["OUT"]} impedance={50} width={0.25} />`));
  const found = impedanceFindings(graph, new DocumentBoard(graph), constraintModel(graph));
  assert.equal(found.length, 1);
  assert.match(found[0]!.message, /^13 mm of OUT at 0.25 mm on F\.Cu is \d+(\.\d)? Ω; OUT asks for 50 Ω ± 10 %$/);
  assert.ok(found[0]!.value! > 55);
  // At its own width it passes.
  const laid = run(board(`${STACK}<netclass name="RF" nets={["OUT"]} impedance={50} />`).replace("width={0.25} points={[[11, 10]", `width={${w}} points={[[11, 10]`));
  assert.deepEqual(impedanceFindings(laid, new DocumentBoard(laid), constraintModel(laid)), []);

  // A board whose core and copper state no Dk (a two-layer stack of thicknesses) says why no width comes from its impedance, and the check says it too.
  const bare = run(board(`<netclass name="RF" nets={["OUT"]} impedance={50} />`));
  assert.match(constraintModel(bare).problems.join(";"), /<netclass RF> asks for 50 Ω: the stack's core states no dielectric constant \(dk\)/);
  assert.match(impedanceFindings(bare, new DocumentBoard(bare), constraintModel(bare))[0]!.message, /no impedance \(the stack's core states no dielectric constant/);
});

// A two-layer board of 2 oz copper: the divider's own board, but twice the copper that carries the current.
const HEAVY = `<stack name="two-ounce" layers={[
      { name: "F.Cu", role: "conductor", thickness: 0.07, ${COPPER} },
      { name: "core", role: "dielectric", thickness: 1.5 },
      { name: "B.Cu", role: "conductor", thickness: 0.07, ${COPPER} },
    ]} />`;

test("a current's width is read on the board's own copper: 2 oz copper halves the track a 5 A net needs", () => {
  const rail = (children: string) => ruleOf(constraintModel(run(board(`${children}<netclass name="rail" nets={["OUT"]} current={5} />`))), "OUT");
  const light = rail("");
  // The board states core 1.5 and copper 0.035: IPC-2221's own answer for 5 A at a 10 °C rise in 35 µm copper.
  assert.ok(Math.abs(light.width - ipc2221Width(5)) <= 0.05, `${light.width} mm against ${ipc2221Width(5)}`);
  assert.ok(light.width > 2.6 && light.width < 2.9, `${light.width} mm`);
  // Twice the copper, about half the width: a board that pays for 2 oz gets the narrower track.
  const heavy = rail(HEAVY);
  assert.ok(Math.abs(heavy.width - light.width / 2) < 0.06, `${heavy.width} mm against ${light.width} mm`);
  assert.equal(heavy.currentWidth, heavy.width);
  // The width is the outer copper's: an inner layer does not narrow it (docs/next.md).
  assert.equal(rail(STACK).width, light.width);
  // A class that states a width and a current keeps its width, and still says the width the current needs.
  const both = ruleOf(constraintModel(run(board(`<netclass name="rail" nets={["OUT"]} current={5} width={0.5} />`))), "OUT");
  assert.deepEqual([both.width, both.currentWidth], [0.5, light.currentWidth]);
});

test("a heat source's rise comes from the plate: copper under it spreads the heat, and a bare board says why it has none", () => {
  const rise = (children: string) => {
    const graph = run(board(children));
    return heatRises(graph, new DocumentBoard(graph), constraintModel(graph));
  };
  const hot = rise(`${STACK}<thermal name="load" parts={["R2"]} watts={1} />`) as PartRise[];
  assert.equal(hot.length, 1);
  assert.ok(hot[0]!.rise > THERMAL_RISE_LIMIT, `${hot[0]!.rise} K`);
  const graph = run(board(`${STACK}<thermal name="load" parts={["R2"]} watts={1} />`));
  const findings = temperatureFindings(heatRises(graph, new DocumentBoard(graph), constraintModel(graph)), constraintModel(graph));
  assert.match(findings[0]!.message, /^R2 \(1 W\) rises [\d.]+ K over the air around the board; a heat source may rise 40 K$/);
  // A ground plane on the back under the whole board spreads the same watt: R2 is cooler.
  const plane = `<pour layers={["B.Cu"]} net="OUT" points={[[0, 0], [40, 0], [40, 30], [0, 30]]} />`;
  const spread = rise(`${STACK}${plane}<thermal name="load" parts={["R2"]} watts={1} />`) as PartRise[];
  assert.ok(spread[0]!.rise < hot[0]!.rise * 0.8, `${spread[0]!.rise} K against ${hot[0]!.rise} K`);
  // Linear in the watts: a tenth of the watt, a tenth of the rise, and no finding.
  const cool = rise(`${STACK}<thermal name="load" parts={["R2"]} watts={0.1} />`) as PartRise[];
  assert.ok(Math.abs(cool[0]!.rise - hot[0]!.rise / 10) <= 0.2, `${cool[0]!.rise} K`);
  const none = rise(`<thermal name="load" parts={["R2"]} watts={1} />`);
  assert.equal(none, "the stack's core states no thermal conductivity");
});

test("the least annular ring is the board's <fab minAnnularRing>, KiCad's 0.1 mm when it states none", () => {
  // Cam-001's 0.6/0.4 mm via (a 0.1 mm ring) passed KiCad's DRC and failed ours at 0.13 mm (docs/next.md).
  const via = `<via name="VIA1" pcbX={17} pcbY={10} drill={0.4} diameter={0.6} net="OUT" />`;
  const kicadVia = run(board(via));
  assert.deepEqual(rings(kicadVia), []);
  assert.deepEqual(rings(kicadVia, boardDesignRules(run(board(`${via}<netclass name="Default" nets={["*"]} clearance={0.15} />`)))), []);
  const thin = run(board(`<via name="VIA1" pcbX={17} pcbY={10} drill={0.42} diameter={0.6} net="OUT" />`));
  assert.deepEqual(rings(thin), ["Via annular ring 0.090mm < 0.1mm"]);
  // The fab house's capability is the board's rule: our DRC holds the via to it, and the hand-off states it to KiCad.
  const fab = run(board(`${via}<fab minAnnularRing={0.15} />`));
  assert.equal(boardDesignRules(fab)?.annularRing, 0.15);
  assert.deepEqual(rings(fab, boardDesignRules(fab)), ["Via annular ring 0.100mm < 0.15mm"]);
  const pro = (g: OpGraph) => (netClassProject(constraintModel(g)) as { board: { design_settings: { rules: Record<string, number> } } }).board.design_settings.rules.min_via_annular_width;
  assert.equal(pro(kicadVia), 0.1);
  assert.equal(pro(fab), 0.15);
});

test("KiCad's hole clearance is the one the router and our DRC hold: a class's own, else its copper clearance", () => {
  // Balancer (docs/eda-engineer.md): a VBUS track 0.19 mm from the USB-C receptacle's peg hole passed our DRC (the
  // class's 0.15 mm clearance) and failed KiCad's, which held KiCad's own 0.25 mm default.
  const rules = (g: OpGraph) => (netClassProject(constraintModel(g)) as { board: { design_settings: { rules: Record<string, number> } } }).board.design_settings.rules;
  assert.equal(rules(run(board(`<netclass name="Default" nets={["*"]} clearance={0.15} />`))).min_hole_clearance, 0.15);
  assert.equal(rules(run(board(`<netclass name="Default" nets={["*"]} clearance={0.15} holeClearance={0.3} />`))).min_hole_clearance, 0.3);
  assert.equal(rules(run(board(`<netclass name="Default" nets={["*"]} clearance={0.15} /><fab minHoleClearance={0.2} />`))).min_hole_clearance, 0.2);
});
