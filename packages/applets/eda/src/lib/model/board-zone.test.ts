// A ZONE DRAWN ON A BOARD IN CODE. The zone tool's one call (`addBoardZone`) on a board whose schematic owns the nets:
// the board's code is written and run again, the zone is filled from what the file declares, and the board is
// written as KiCad and read back.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/model/board-zone.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { ringArea } from "@commandagi/2d-core/geometry/measure";
import { DocumentBoard } from "./board-view";
import { addBoardZone, addLandedRun, TouchesNothingError } from "./board-operations";
import { pointInPoly } from "../core/geometry";
import { runDrc } from "../engine/drc";
import { boardDesignRules } from "../layout/checks";
import { fillZones, zoneFillsRun } from "../engine/zone-fill";
import { joinBoardCode, writeBackBoard } from "../../model/board-code";
import { exportKicadPcb } from "../../model/kicad-export";
import { importKicad } from "../../model/kicad-import";
import { resolveIdealSymbols } from "../../model/schematic/authoring";

const SCH = readFileSync(new URL("../../../../../../working/home+user-commandagi+examples/eda/code/Divider.sch.tsx", import.meta.url), "utf8");
const SHEET = resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: SCH, inputs: {} }).graph);
const OPTS = { schematic: "Divider.sch.tsx", name: "Divider" };

// R1 pin 1 (9, 10) and V1 pin 1 (9, 22) are the supply; R1 pin 2 (11, 10) and R2 pin 1 (24, 10) are OUT.
const BOARD = `export default () => (
  <board schematic="Divider.sch.tsx" width={40} height={30} core={1.5} copper={0.035}>
    <component name="R1" footprint="smd-0805" pcbX={10} pcbY={10} />
    <component name="R2" footprint="smd-0805" pcbX={25} pcbY={10} />
    <component name="V1" footprint="smd-0805" pcbX={10} pcbY={22} />
  </board>
);
`;

const run = (text: string): OpGraph => joinBoardCode(SHEET, runCodeSource({ path: "Divider.pcb.tsx", source: text, inputs: {} }).graph, OPTS.schematic);
const pad = (board: DocumentBoard, ref: string, pin: number) => board.footprints().find((f) => f.ref === ref)!.pads[pin - 1]!;
const area = (rings: { pts: { x: number; y: number }[] }[]) => rings.reduce((sum, r) => sum + ringArea(r.pts), 0);

/** The OUT zone: two corners on OUT's pads, two above them. */
function outZone(board: DocumentBoard, settings: { clearance?: number; priority?: number } = {}) {
  const [a, b] = [pad(board, "R1", 2), pad(board, "R2", 1)];
  return addBoardZone(board, [a.at, { x: a.at.x, y: 4 }, { x: b.at.x, y: 4 }, b.at], { layer: "F.Cu", net: board.netName(a.net)!, ...settings });
}

test("a zone is written into the board's code as its element; the file opens again and its zone fills", () => {
  const before = run(BOARD);
  const board = new DocumentBoard(before);
  outZone(board, { clearance: 0.3, priority: 1 });

  const written = writeBackBoard(BOARD, before, board.graph, OPTS);
  if (written.kind !== "ok") assert.fail(written.reason);
  const element = /<pour[\s\S]*?\/>/.exec(written.text)?.[0].replace(/\s+/g, " ");
  assert.match(
    element ?? "",
    /^<pour layers=\{\["F\.Cu"\]\} points=\{\[\[11, 10\], \[11, 4\], \[24, 4\], \[24, 10\]\]\} terminals=\{\[\[0, "\.R1 > \.pin2"\], \[3, "\.R2 > \.pin1"\]\]\} uuid="[0-9a-f-]{36}" kicad=\{`\(priority 1\) \(connect_pads \(clearance 0\.3\)\)`\} \/>$/,
  );

  const reopened = new DocumentBoard(run(written.text));
  const [zone] = reopened.zones();
  assert.deepEqual(
    { net: zone!.netName, layers: zone!.layers, clearance: zone!.clearance, priority: zone!.priority },
    { net: board.netName(pad(board, "R1", 2).net), layers: ["F.Cu"], clearance: 0.3, priority: 1 },
  );
  // The zone joins the two pads its corners land on: the net has no unrouted island left.
  const unrouted = (b: DocumentBoard) => runDrc(b).filter((v) => v.rule === "unconnected").flatMap((v) => v.items);
  assert.ok(unrouted(new DocumentBoard(before)).includes(zone!.netName));
  assert.ok(!unrouted(reopened).includes(zone!.netName));
  // The fill is the outline's 13 × 6 mm, less the slivers the minimum width removes: it reaches both pads of its net.
  const report = fillZones(reopened);
  assert.equal(report.zonesFilled, 1);
  const filled = reopened.zones()[0]!.filledPolygons;
  assert.ok(area(filled) > 70 && area(filled) <= 78, `the fill covers the zone (${area(filled)} mm²)`);
  assert.ok(filled.some((f) => pointInPoly({ x: 17.5, y: 7 }, f.pts)), "the middle of the zone is copper");
});

test("a zone that lands on nothing is refused on a board whose schematic owns the nets", () => {
  const board = new DocumentBoard(run(BOARD));
  const graph = board.graph;
  const net = board.netName(pad(board, "R1", 2).net)!;
  assert.throws(() => addBoardZone(board, [{ x: 30, y: 4 }, { x: 36, y: 4 }, { x: 36, y: 8 }], { layer: "F.Cu", net }), TouchesNothingError);
  assert.equal(board.graph, graph);
});

test("where two zones of different nets overlap, the one of the higher priority is filled and the other keeps its clearance", () => {
  const board = new DocumentBoard(run(BOARD));
  outZone(board, { priority: 1 });
  // The supply zone: corners on the supply's two pads, and across the OUT zone.
  const [r1, v1] = [pad(board, "R1", 1), pad(board, "V1", 1)];
  addBoardZone(board, [r1.at, { x: 20, y: 2 }, { x: 20, y: 22 }, v1.at], { layer: "F.Cu", net: board.netName(r1.net)!, clearance: 0.5 });
  fillZones(board);
  const [out, supply] = [board.zones().find((z) => z.priority === 1)!, board.zones().find((z) => z.priority === 0)!];
  const inOverlap = { x: 15, y: 7 };
  assert.ok(out.filledPolygons.some((f) => pointInPoly(inOverlap, f.pts)), "the higher priority keeps the overlap");
  assert.ok(!supply.filledPolygons.some((f) => ringArea(f.pts) > 0 && pointInPoly(inOverlap, f.pts)), "the lower priority gives it up");
  // 0.4 mm outside the OUT zone's edge is inside the supply zone's own 0.5 mm clearance.
  assert.ok(!supply.filledPolygons.some((f) => pointInPoly({ x: 15, y: 10.4 }, f.pts)), "and stays its clearance away");
  assert.ok(supply.filledPolygons.some((f) => pointInPoly({ x: 15, y: 16 }, f.pts)), "the rest of the supply zone is copper");
});

test("a zone's settings are KiCad's zone forms: the board written as KiCad reads back with them", () => {
  // A board that names its nets (a KiCad import), with one zone added on its ground net.
  const pcb = readFileSync(new URL("../../model/__fixtures__/interf_u.kicad_pcb", import.meta.url), "utf8");
  const board = new DocumentBoard(importKicad({ pcbText: pcb }, { id: "board" }).graph);
  const zones = board.zones().length;
  const box = board.bbox();
  addBoardZone(board, [{ x: box.minX + 1, y: box.minY + 1 }, { x: box.minX + 6, y: box.minY + 1 }, { x: box.minX + 6, y: box.minY + 6 }], { layer: "F.Cu", net: "GND", clearance: 0.35, priority: 2 });
  const text = exportKicadPcb(board.graph)!;
  assert.match(text, /\(priority 2\)/);
  const back = new DocumentBoard(importKicad({ pcbText: text }, { id: "board" }).graph);
  assert.equal(back.zones().length, zones + 1);
  const added = back.zones().find((z) => z.priority === 2)!;
  assert.deepEqual({ net: added.netName, clearance: added.clearance, priority: added.priority, corners: added.outline.length }, { net: "GND", clearance: 0.35, priority: 2, corners: 3 });
});

// ── the fill as KiCad fills it (microfab EDA-24, EDA-27 and the starved thermal) ──

/** The divider's board with R2 and V1 where a case puts them. */
const placed = (r2: [number, number], v1: [number, number]) =>
  BOARD.replace("pcbX={25} pcbY={10}", `pcbX={${r2[0]}} pcbY={${r2[1]}}`).replace("pcbX={10} pcbY={22}", `pcbX={${v1[0]}} pcbY={${v1[1]}}`);
const withClass = (line: string) => BOARD.replace("  </board>", `    ${line}\n  </board>`);
const copperAt = (board: DocumentBoard, p: { x: number; y: number }) => board.zones().some((z) => z.filledPolygons.filter((f) => pointInPoly(p, f.pts)).length % 2 === 1);
/** The 0805's pad width. */
const PAD_W = pad(new DocumentBoard(run(BOARD)), "R1", 2).size.w;
/** A supply track through the OUT zone, at y = 7 from x = 9 to 18. */
const supplyTrack = (board: DocumentBoard) => {
  const supply = pad(board, "R1", 1);
  addLandedRun(board, [supply.at, { x: 9, y: 7 }, { x: 18, y: 7 }], 0.25, "F.Cu", supply.net);
};

test("a board filled again with its copper unchanged reuses its fill; a track added fills again", () => {
  const first = new DocumentBoard(run(BOARD));
  outZone(first);
  fillZones(first);
  const runs = zoneFillsRun();
  const again = new DocumentBoard(first.graph);
  fillZones(again);
  assert.equal(zoneFillsRun(), runs, "the same copper: no fill is computed");
  assert.deepEqual(again.zones()[0]!.filledPolygons, first.zones()[0]!.filledPolygons);
  supplyTrack(again);
  fillZones(again);
  assert.equal(zoneFillsRun(), runs + 1, "a track through the zone: the fill is computed again");
  assert.ok(!copperAt(again, { x: 16, y: 7 }), "and it clears the track");
});

test("a zone keeps the larger of its clearance and the other net's class clearance", () => {
  const supplyName = (() => {
    const b = new DocumentBoard(run(BOARD));
    return b.netName(pad(b, "R1", 1).net);
  })();
  const fill = (text: string) => {
    const board = new DocumentBoard(run(text));
    outZone(board);
    supplyTrack(board);
    fillZones(board);
    return board;
  };
  // 0.475 mm from the track's edge: inside a 0.6 mm class clearance, outside the zone's own 0.25.
  const near = { x: 16, y: 7.6 }, far = { x: 16, y: 7.9 };
  const plain = fill(BOARD);
  assert.ok(copperAt(plain, near) && copperAt(plain, far));
  const classed = fill(withClass(`<netclass name="supply" nets={[${JSON.stringify(supplyName)}]} clearance={0.6} />`));
  assert.ok(!copperAt(classed, near), "the supply's class keeps 0.6 mm");
  assert.ok(copperAt(classed, far));
});

test("a fill nearer another net's copper than the rule checked is a clearance violation, named by the pour", () => {
  // The fill keeps the zone's clearance, or the net classes' larger one. The rule the check is asked for is another
  // matter: a zone that states 0.1 on a board checked at 0.2 leaves copper a DRC must report, and the fill is not a
  // track, a pad or a via, so nothing else in the check reads it.
  const filled = (clearance: number) => {
    const board = new DocumentBoard(run(BOARD));
    outZone(board, { clearance });
    supplyTrack(board);
    fillZones(board);
    return { board, pour: board.zones()[0]! };
  };
  const ofFill = (violations: ReturnType<typeof runDrc>) => violations.filter((v) => v.rule === "clearance" && v.items?.[0]?.startsWith("the pour of "));

  // The supply track runs through the zone; the fill keeps the zone's own 0.25 mm from it, which passes a 0.2 mm board.
  const roomy = filled(0.25);
  assert.deepEqual(ofFill(runDrc(roomy.board)), [], "a fill at the board's clearance passes the board's rule");
  // Asked for a wider rule, the fill's copper is measured too: before this, no rule read the fill at all.
  const strict = ofFill(runDrc(roomy.board, { clearance: 0.4 }));
  assert.equal(strict.length, 1, JSON.stringify(strict));
  assert.equal(strict[0]!.items![0], "the pour of OUT F.Cu");
  assert.equal(strict[0]!.nodes![0], roomy.pour.id, "the violation names the pour's code element");
  assert.match(strict[0]!.message!, /^Clearance violation: the pour of OUT F\.Cu is 0\.2\d+mm from .* \(< 0\.4mm\)$/);
  // A zone whose clearance is under the board's own is the same case with no rule asked for.
  const tight = ofFill(runDrc(filled(0.1).board));
  assert.equal(tight.length, 1, JSON.stringify(tight));
  assert.match(tight[0]!.message!, /\(< 0\.2mm\)$/);
});

test("a spoke whose end lands on another pad's spoke joins the two pads, as KiCad's filler keeps it", () => {
  // R1's pin 2 and R2's pin 1 (both OUT) 0.6 mm apart: their reliefs (0.3 mm each) leave no fill between them, and
  // each one's spoke toward the other ends inside the other's spoke.
  const x2 = 11 + PAD_W + 0.6;
  const board = new DocumentBoard(run(placed([x2 + 1, 10], [10, 22])));
  const out = pad(board, "R2", 1);
  addLandedRun(board, [out.at, { x: out.at.x, y: 4 }], 0.25, "F.Cu", out.net);
  addBoardZone(board, [{ x: 5, y: 4 }, { x: out.at.x, y: 4 }, { x: out.at.x + 5, y: 4 }, { x: out.at.x + 5, y: 16 }, { x: 5, y: 16 }], { layer: "F.Cu", net: board.netName(out.net)! });
  fillZones(board);
  assert.ok(copperAt(board, { x: 11 + PAD_W / 2 + 0.3, y: 10 }), "the two spokes bridge the gap between the pads");
});

test("a spoke whose end lands on fill the least-width pass removes is not kept", () => {
  // V1's pin 1 (another net) 0.65 mm right of R1's pin 2: between R1's relief (0.3) and V1's clearance (0.25) is a
  // 0.1 mm strip, narrower than the zone's least width (0.15). R1's right spoke ends in it, so KiCad drops that spoke.
  const board = new DocumentBoard(run(placed([30, 22], [12 + PAD_W + 0.65, 10])));
  const out = pad(board, "R2", 1);
  addBoardZone(board, [{ x: 5, y: 4 }, { x: 29, y: 4 }, out.at, { x: 5, y: 16 }], { layer: "F.Cu", net: board.netName(out.net)! });
  fillZones(board);
  const gapMid = (side: number) => ({ x: 11 + side * (PAD_W / 2 + 0.15), y: 10 });
  assert.ok(copperAt(board, { x: 11, y: 10 - 1.2 }), "R1's pin 2 is in the fill");
  assert.ok(!copperAt(board, gapMid(1)), "the right spoke is not kept");
});

test("a pad joined to its pour by fewer spokes than its class asks is a starved thermal", () => {
  // R2's pin 1 inside an OUT zone whose lower edge runs just below it: its downward spoke ends off the zone.
  const board = (text: string) => {
    const b = new DocumentBoard(run(text));
    const [a, p] = [pad(b, "R1", 2), pad(b, "R2", 1)];
    const below = p.at.y + p.size.h / 2 + 0.1;
    addBoardZone(b, [a.at, { x: a.at.x, y: 4 }, { x: 28, y: 4 }, { x: 28, y: below }, { x: a.at.x + 1, y: below }], { layer: "F.Cu", net: b.netName(a.net)! });
    return b;
  };
  const starved = (b: DocumentBoard) => runDrc(b).filter((v) => v.rule === "starved-thermal").map((v) => v.message);
  assert.deepEqual(starved(board(BOARD)), [], "three spokes meet KiCad's default of two");
  const four = starved(board(withClass(`<netclass name="out" nets={["OUT"]} minSpokes={4} />`)));
  assert.equal(four.length, 1, JSON.stringify(four));
  assert.match(four[0]!, /^R2 pad 1 joins the OUT zone on F\.Cu by [23] thermal spokes; it needs 4$/);
});

// ── the fill and the board edge, and the DRC's reading of a fill ──

test("a pour keeps its net class's edge clearance from the board edge", () => {
  // A zone whose outline runs past the board's bottom edge (y = 30, BOARD's height).
  const gap = (text: string) => {
    const board = new DocumentBoard(run(text));
    const [a, p] = [pad(board, "R1", 2), pad(board, "R2", 1)];
    addBoardZone(board, [a.at, { x: a.at.x, y: 35 }, { x: p.at.x, y: 35 }, p.at], { layer: "F.Cu", net: board.netName(a.net)! });
    fillZones(board);
    const filled = board.zones()[0]!.filledPolygons;
    assert.ok(filled.length, "the zone fills");
    // The copper's lowest point: the fill's greatest y, which the bottom edge's clip sets.
    return 30 - Math.max(...filled.flatMap((f) => f.pts.map((q) => q.y)));
  };
  const plain = gap(BOARD);
  assert.ok(Math.abs(plain - 0.25) < 0.01, `a board with no class keeps the zone's clearance (${plain})`);
  // The class's copper-to-edge rule is the gap the edge keeps, as KiCad subtracts the edge with it.
  const classed = gap(withClass(`<netclass name="out" nets={["OUT"]} edgeClearance={0.6} />`));
  assert.ok(Math.abs(classed - 0.6) < 0.01, `the class asks 0.6 mm (${classed})`);
});

test("the fill the board no longer matches is a clearance violation; the board filled again is clean", () => {
  // The fill is derived and the board view holds it (`board-view.ts`), so an edit after a Fill zones run leaves a fill
  // that is not the board's any more — exactly what the editor's view holds when a track is drawn into a pour.
  const board = new DocumentBoard(run(BOARD));
  outZone(board);
  fillZones(board);
  const pours = (b: DocumentBoard) => runDrc(b, undefined, boardDesignRules(b.graph)).filter((v) => v.message.includes("pour of"));
  assert.deepEqual(pours(board), [], "a fill made from this board keeps the rules");

  supplyTrack(board);
  const found = pours(board);
  assert.equal(found.length, 1, JSON.stringify(found));
  assert.equal(found[0]!.rule, "clearance");
  // The track's centreline crosses the pour, so its copper is inside the fill's: a negative gap.
  assert.match(found[0]!.message, /^Clearance violation: the pour of OUT F\.Cu is -0\.125mm from track F\.Cu net \d+ \(< 0\.2mm\)$/);
  assert.equal(found[0]!.nodes!.length, 2, "the finding names the pour's element and the copper's");
  assert.equal(found[0]!.nodes![0], board.zones()[0]!.id);

  fillZones(board);
  assert.deepEqual(pours(board), [], "the fill made again clears the track");
});

// ── a via drawn on a board whose schematic owns the nets ──

test("a via drawn with its net, and a run landing on it: the file names it, and the code reads it back on the net", () => {
  const before = run(BOARD);
  const board = new DocumentBoard(before);
  const [a, c] = [pad(board, "R1", 2), pad(board, "R2", 1)];
  const net = board.netName(a.net)!;
  // The Via tool's own call: the barrel, then a run from each OUT pad to it.
  board.addVia({ x: 17.5, y: 4 }, 0.6, 0.3, ["F.Cu", "B.Cu"], a.net);
  addLandedRun(board, [a.at, { x: 17.5, y: 4 }], 0.25, "F.Cu", a.net);
  addLandedRun(board, [{ x: 17.5, y: 4 }, c.at], 0.25, "F.Cu", c.net);

  const written = writeBackBoard(BOARD, before, board.graph, OPTS);
  if (written.kind !== "ok") assert.fail(written.reason);
  // The via names no net of its own: what names it is the runs that land on it (`terminalConductorNets`).
  assert.match(written.text, /<via\s+name="VIA1"\s+pcbX=\{17\.5\}\s+pcbY=\{4\}/);
  assert.doesNotMatch(written.text, /<via[^>]*net=/);
  assert.equal((written.text.match(/(?:from|to)="\.VIA1"/g) ?? []).length, 2, "each run's end names the barrel");

  // Read back, the barrel is on the net of both runs, and that net has nothing left open.
  const back = new DocumentBoard(run(written.text));
  assert.deepEqual(back.vias().map((v) => back.netName(v.net)), [net]);
  assert.ok(!runDrc(back).some((v) => v.rule === "unconnected" && v.message.startsWith(`Net ${net} `)), net);
});
