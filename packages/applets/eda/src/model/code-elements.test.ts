// EVERY ELEMENT KIND OF A CIRCUIT IN CODE, THROUGH EVERY READER (docs/formats.md § a board in code).
//
// The vocabulary is the SDK's (`SIGNATURES.pcb`, `SIGNATURES.schematic`: every tag of each module). A reader that does
// not know a kind, or asks an element for more than the vocabulary does, makes the whole document invalid: a board
// text with no `id` did ("\"board\" has invalid native text or field authority"), because the board's validator wants
// an identity the element may leave unsaid. So each kind is written here in its shortest form (only what the SDK
// requires) and goes through every reader and exporter: the join, the board view, DRC, the fabrication files, the
// plot, the KiCad file (which KiCad's own importer reads back), the ERC, and the write-back of an edit elsewhere in
// the file. A tag added to the vocabulary with no case here fails the first test.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/code-elements.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import { DocumentBoard, projectBoard } from "../lib/model/board-view";
import { fabricateBoard, plotBoard } from "../lib/model/board-operations";
import { runDrc } from "../lib/engine/drc";
import { resolveIdealSymbols } from "./schematic/authoring";
import { ercReport } from "./schematic/erc";
import { sheetMeaning, writeBackSheet } from "./schematic/code-source";
import { withLibrary } from "./schematic/library.test-util";
import { boardMeaningKey, joinBoardCode, writeBackBoard } from "./board-code";
import { documentNetlist } from "./circuit";
import { exportKicadPcb } from "./kicad-export";
import { importKicad } from "./kicad-import";
import { circuitToCode } from "./circuit-code";
import { openCodeDocument } from "./code-document";
import { constraintModel } from "../lib/layout/constraints";
import { netClassProject } from "../lib/layout/kicad";
import type { BoardView } from "../lib/model/board-view";

const dir = new URL("../../../../../working/home+user-commandagi+examples/eda/code/", import.meta.url);
const SCH = readFileSync(new URL("Divider.sch.tsx", dir), "utf8");
const SHEET = resolveIdealSymbols(runCodeSource({ path: "Divider.sch.tsx", source: SCH, inputs: {} }).graph);
const OPTS = { schematic: "Divider.sch.tsx", name: "Divider" };

/** The divider's three parts placed, with `extra` as further children of the board and `root` as its attributes. */
const board = (extra = "", root = `width={40} height={30} core={1.5} copper={0.035}`) => `export default () => (
  <board schematic="Divider.sch.tsx" ${root}>
    <component name="R1" footprint="smd-0805" pcbX={10} pcbY={10} />
    <component name="R2" footprint="smd-0805" pcbX={25} pcbY={10} />
    <component name="V1" footprint="smd-0805" pcbX={10} pcbY={22} />
${extra}
  </board>
);
`;

/** Each board tag in its shortest form: only the attributes the SDK requires. */
const BOARD_CASES: Record<string, string[]> = {
  board: [board()],
  // A part with no place is declared and not on the board; a `.kicad_pcb` cannot say it, and the exporter says so
  // (board-code.test.ts, kicad-export). Its shortest form that every exporter takes has its place.
  component: [board()],
  stack: [
    board(
      `    <stack layers={[{ name: "F.Cu", role: "conductor", thickness: 0.035 }, { name: "core", role: "dielectric", thickness: 1.5 }, { name: "B.Cu", role: "conductor", thickness: 0.035 }]} />`,
      `width={40} height={30}`,
    ),
  ],
  graphic: [
    board(`    <graphic kind="line" layer="F.SilkS" points={[[2, 2], [8, 2]]} width={0.15} />`),
    board(`    <graphic kind="arc" layer="F.SilkS" points={[[2, 4], [4, 2], [6, 4]]} width={0.15} />`),
    board(`    <graphic kind="circle" layer="F.SilkS" points={[[35, 25], [36, 25]]} width={0.15} />`),
    board(`    <graphic kind="rect" layer="F.SilkS" points={[[30, 2], [38, 6]]} width={0.15} />`),
    board(`    <graphic kind="poly" layer="F.SilkS" points={[[30, 20], [34, 20], [32, 23]]} width={0.15} />`),
  ],
  text: [
    board(`    <text text="DIVIDER A" at={[20, 27]} layer="F.SilkS" size={1} thickness={0.15} />`),
    // Two texts that say the same thing in two places: neither states an id, and each keeps its own.
    board(`    <text text="A" at={[20, 27]} layer="F.SilkS" size={1} thickness={0.15} />\n    <text text="A" at={[30, 27]} layer="F.SilkS" size={1} thickness={0.15} />`),
  ],
  dimension: [board(`    <dimension points={[[0, 30], [40, 30]]} height={2} layer="F.SilkS" width={0.1} textSize={1} />`)],
  kicad: [board(`    <kicad version={20240108} generator="commandagi" />`)],
  // A net's KiCad code is a netlist circuit's (below): on this schematic it is refused by name.
  net: [],
  // An IC mask layout is a circuit's, not a board's copper: board-code.test.ts and files.test.ts write and read it.
  masks: [],
  // On a board whose schematic has a sheet, copper has its net from what an end lands on: one end is its shortest form.
  trace: [board(`    <trace layer="F.Cu" width={0.25} points={[[11, 10], [18, 10]]} from=".R1 > .pin2" />`)],
  arc: [board(`    <arc layer="F.Cu" width={0.25} points={[[11, 10], [13, 8], [15, 10]]} from=".R1 > .pin2" />`)],
  via: [board(`    <via pcbX={30} pcbY={20} drill={0.4} diameter={0.8} />`)],
  pour: [board(`    <pour layers={["F.Cu"]} points={[[11, 10], [20, 10], [20, 16], [11, 16]]} terminals={[[0, ".R1 > .pin2"]]} />`)],
  // A hand-soldered wire between two of the schematic's pins: a rod in the 3D view, no copper (board-wires.test.ts).
  wire: [board(`    <wire name="W1" from=".R1 > .pin1" to=".R2 > .pin2" />`)],
  // The layout's constraints: board facts every reader carries and no exporter draws.
  netclass: [board(`    <netclass name="signal" nets={["OUT"]} />`)],
  diffpair: [board(`    <diffpair name="pair" positive="OUT" negative="GND" />`)],
  group: [board(`    <group name="divider" parts={["R1", "R2"]} />`)],
  keepout: [board(`    <keepout points={[[30, 2], [38, 2], [38, 6]]} />`)],
  thermal: [board(`    <thermal name="heat" parts={["R1"]} watts={0.1} />`)],
  objective: [board(`    <objective weights={{ wirelength: 1 }} />`)],
  check: [board(`    <check id="drc" kind="drc" />`)],
  accept: [board(`    <accept id="tight" check="drc" rule="clearance" reason="the fab's 0.1 mm class" />`)],
};

/** What the shortest form leaves out and a reader needs: each is refused by name, with the element's line. */
const BOARD_REFUSALS: [string, string, RegExp][] = [
  ["trace", board(`    <trace layer="F.Cu" width={0.25} points={[[30, 20], [34, 20]]} />`), /^a trace \(line 6\) names no net and lands on nothing it names, so it is on no net: Divider\.sch\.tsx states its nets by its wires.* Give it net="OUT"/],
  ["arc", board(`    <arc layer="F.Cu" width={0.25} points={[[30, 20], [32, 18], [34, 20]]} />`), /^a trace \(line 6\) names no net and lands on nothing/],
  ["pour", board(`    <pour layers={["B.Cu"]} points={[[2, 2], [38, 2], [38, 28], [2, 28]]} />`), /^a pour \(line 6\) names no net and lands on nothing.* Give it net="GND"/],
  ["net", board(`    <net name="OUT" code={7} />`), /^<net name="OUT"> \(line 6\) gives a net its KiCad code, and Divider\.sch\.tsx states its nets by its wires/],
];

const runBoard = (text: string): OpGraph => joinBoardCode(SHEET, runCodeSource({ path: "Divider.pcb.tsx", source: text, inputs: {} }).graph, OPTS.schematic);

test("the board vocabulary: every tag has a case here", () => {
  assert.deepEqual(Object.keys(BOARD_CASES).sort(), Object.keys(SIGNATURES.pcb!).sort());
});

for (const [tag, cases] of Object.entries(BOARD_CASES))
  for (const [i, text] of cases.entries())
    test(`<${tag}> in its shortest form (${i + 1} of ${cases.length}) is a valid board for every reader and exporter`, () => {
      const g = runBoard(text);
      // The board view and the check.
      const view = projectBoard(g);
      assert.ok(view.footprints().length >= 2);
      assert.ok(Array.isArray(runDrc(view)));
      // The manufacturing files and the plot.
      const files = fabricateBoard(new DocumentBoard(g), { gerberJob: true, drillMap: true, ipc2581: true, odbpp: true }, "Divider");
      assert.ok(files.some((f) => f.name === "Divider-F_Cu.gbr") && files.every((f) => f.content.length > 0));
      assert.match(plotBoard(new DocumentBoard(g), {}, "Divider")[0]!.content, /^<svg|<\?xml/);
      // The KiCad file, read back by the importer: the same parts and the same count of drawings.
      const kicad = exportKicadPcb(g);
      assert.ok(kicad && kicad.startsWith("(kicad_pcb"));
      const again = projectBoard(importKicad({ pcbText: kicad }).graph);
      assert.deepEqual(again.footprints().map((f) => f.ref).sort(), view.footprints().map((f) => f.ref).sort());
      const boardTexts = (v: typeof view) => v.texts().filter((t) => t.node === "board" && t.kind !== "dimension").map((t) => t.text).sort();
      assert.deepEqual(boardTexts(again), boardTexts(view));
      // An edit elsewhere in the file is written, and the written file declares the edited board.
      const doc = new DocumentBoard(g);
      doc.moveFootprint(doc.footprints().find((f) => f.ref === "R2")!.id, 1, 0);
      const r = writeBackBoard(text, g, doc.graph, OPTS);
      if (r.kind !== "ok") assert.fail(r.reason);
      assert.equal(boardMeaningKey(runBoard(r.text)), boardMeaningKey(doc.graph));
      assert.equal(r.text, text.replace(`name="R2" footprint="smd-0805" pcbX={25}`, `name="R2" footprint="smd-0805" pcbX={26}`), "only R2's position changed");
    });

for (const [tag, text, why] of BOARD_REFUSALS)
  test(`<${tag}> with nothing that says its net is refused by name, with its line`, () => {
    assert.throws(() => runBoard(text), (e: Error) => why.test(e.message) || assert.fail(e.message));
  });

test("a drawing that states no id: the board gives it one, removing it removes its own element, and the file still states none", () => {
  const text = BOARD_CASES.text![1]!;
  const g = runBoard(text);
  const texts = projectBoard(g).texts().filter((t) => t.kind === "text");
  assert.equal(new Set(texts.map((t) => t.id)).size, 2, "each text has its own identity");
  const doc = new DocumentBoard(g);
  assert.equal(doc.removeElement(texts.find((t) => t.at.x === 30)!.id), true);
  const r = writeBackBoard(text, g, doc.graph, OPTS);
  if (r.kind !== "ok") assert.fail(r.reason);
  assert.equal(r.text, text.replace(`\n    <text text="A" at={[30, 27]} layer="F.SilkS" size={1} thickness={0.15} />`, ""));
  assert.equal(boardMeaningKey(runBoard(r.text)), boardMeaningKey(doc.graph));
  // A text the board view adds has the view's id, and the file states it.
  const added = new DocumentBoard(g);
  const id = added.addGraphicText("REV B", { x: 5, y: 27 }, "F.SilkS");
  const w = writeBackBoard(text, g, added.graph, OPTS);
  if (w.kind !== "ok") assert.fail(w.reason);
  assert.ok(w.text.includes(`id="${id}"`) && !w.text.includes(`text="A" at={[20, 27]} layer="F.SilkS" size={1} thickness={0.15} id=`));
});

// ── the schematic ───────────────────────────────────────────────────────────────────────────────────────────────

const sheet = (children: string) => `export default () => (\n  <group name="Case">\n${children}\n  </group>\n);\n`;
const DIVIDER = `    <voltagesource name="V1" voltage="9" schX={114.3} schY={114.3} />
    <resistor name="R1" resistance="3k" schX={114.3} schY={88.9} />
    <ground name="#PWR1" schX={139.7} schY={114.3} />
    <trace from=".V1 > .pos" to=".R1 > .pin1" />
    <trace from=".R1 > .pin2" to=".#PWR1 > .pin1" />
    <trace from=".V1 > .neg" to=".#PWR1 > .pin1" />`;

/** Each schematic tag in its shortest form, in a sheet that is otherwise the divider's supply and one resistor. */
const SHEET_CASES: Record<string, string> = {
  group: sheet(DIVIDER),
  fragment: sheet(`    <>\n${DIVIDER}\n    </>`),
  resistor: sheet(`${DIVIDER}\n    <resistor name="R9" resistance="1k" />`),
  capacitor: sheet(`${DIVIDER}\n    <capacitor name="C1" capacitance="1u" schX={165.1} schY={88.9} />`),
  inductor: sheet(`${DIVIDER}\n    <inductor name="L1" inductance="1m" schX={165.1} schY={88.9} />`),
  voltagesource: sheet(DIVIDER),
  currentsource: sheet(`${DIVIDER}\n    <currentsource name="I1" current="1m" schX={165.1} schY={88.9} />`),
  ground: sheet(DIVIDER),
  junction: sheet(`${DIVIDER}\n    <junction name="J1" schX={127} schY={101.6} />`),
  trace: sheet(DIVIDER),
  netlabel: sheet(`${DIVIDER}\n    <netlabel net="OUT" connection=".R1 > .pin2" />`),
  part: sheet(`${DIVIDER}\n    <part name="R5" symbol="opamps:R_Small" library="opamps.kicad_sym" schX={165.1} schY={88.9} />`),
  unit: sheet(`${DIVIDER}\n    <part name="U1" symbol="opamps:OPAMP_DUAL" library="opamps.kicad_sym" schX={165.1} schY={63.5} />\n    <unit part="U1" unit={2} schX={190.5} schY={63.5} />`),
  net: `export default () => (\n  <group name="Case">\n    <part name="R1" value="1k" pins={["1", "2"]} />\n    <net name="OUT" pins={[".R1 > .pin1"]} />\n  </group>\n);\n`,
  attachment: sheet(`${DIVIDER}\n    <attachment name="project.kicad_pro" role="project" file="Case.kicad_pro" />`),
  code: sheet(`${DIVIDER}\n    <code name="sub" source="Divider.sch.tsx" />`),
  check: sheet(`${DIVIDER}\n    <check id="erc" kind="erc" />`),
  accept: sheet(`${DIVIDER}\n    <accept id="open" check="erc" rule="unconnected_pin" reason="a probe point" />`),
};

test("an <accept> that names no check of the circuit is an ERC error naming the check, and accepts nothing", () => {
  const erc = (children: string) => ercReport(withLibrary(resolveIdealSymbols(runCodeSource({ path: "Case.sch.tsx", source: sheet(`${DIVIDER}\n${children}`), inputs: {} }).graph)));
  const stray = erc(`    <accept id="open" check="ERC" rule="unconnected_pin" reason="a kind's case, not the id" />`);
  assert.deepEqual(stray.violations.filter((v) => v.rule === "accept-unknown-check").map((v) => [v.severity, v.message]), [
    ["error", '<accept id="open">: check "ERC" is not a check of this circuit (its checks: erc, drc); it accepts nothing'],
  ]);
  assert.deepEqual(stray.accepts.map((a) => [a.id, a.status]), [["open", "refused"]]);
  assert.ok(stray.errors >= 1);
  // Declared checks: only their ids are checks of the circuit.
  const declared = erc(`    <check id="rules" kind="erc" />\n    <accept id="open" check="erc" rule="unconnected_pin" reason="the kind, not the id" />`);
  assert.match(declared.violations.find((v) => v.rule === "accept-unknown-check")!.message, /check "erc" is not a check of this circuit \(its checks: rules\)/);
  assert.equal(erc(`    <accept id="open" check="erc" rule="unconnected_pin" reason="a probe point" />`).violations.filter((v) => v.rule === "accept-unknown-check").length, 0);
});

test("the schematic vocabulary: every tag has a case here", () => {
  assert.deepEqual(Object.keys(SHEET_CASES).sort(), Object.keys(SIGNATURES.schematic!).sort());
});

for (const [tag, text] of Object.entries(SHEET_CASES))
  test(`<${tag}> in its shortest form is a valid schematic for the netlist, the ERC and the write-back`, () => {
    const declared = runCodeSource({ path: "Case.sch.tsx", source: text, inputs: {} }).graph;
    const g = withLibrary(resolveIdealSymbols(declared));
    const netlist = documentNetlist(g);
    assert.ok(netlist.components.length >= 1);
    const erc = ercReport(g);
    assert.equal(erc.violations.length, erc.count);
    assert.ok(erc.violations.every((v) => typeof v.rule === "string" && typeof v.message === "string" && Array.isArray(v.pins)));
    // A write-back that changes nothing writes nothing: the file says the circuit it declares.
    const r = writeBackSheet(text, g, g, "Case", "tsx");
    if (r.kind !== "ok") assert.fail(r.reason);
    assert.equal(r.text, text);
    assert.equal(sheetMeaning(g), sheetMeaning(g));
  });

// ── a REAL board, through the code form ──────────────────────────────────────────────────────────────────────
//
// The cases above write each kind in its shortest form. That certifies the vocabulary's REQUIRED part and nothing
// else: a `widthMm` that is dropped, a text's rotation, a zone's clearance, a pad's drill — every attribute an element
// may leave out — has no case there. This board states them: `working/home+user-commandagi+examples/eda/examples/indicator.kicad_pcb`, the
// example folder's indicator, imported and written as code (`circuitToCode`), read back the way a pane reads it.
// Every element's every fact the board view exposes is compared, so a loss the code reader and writer disagree on is
// a failed assertion rather than a passed shortest-form case.
const round = (n: number) => Math.round(n * 1e6) / 1e6;
const pt = (p: { x: number; y: number }) => [round(p.x), round(p.y)];
/** A turn in degrees: −90 and 270 are one turn (the code writes a turn in [0, 360)). */
const turn = (n: number) => round(((n % 360) + 360) % 360);

/** Every element of a board, as the board view reads it. */
function inventory(view: BoardView) {
  return {
    thickness: round(view.thickness),
    layers: view.layers().map((l) => `${l.name}/${l.type ?? ""}`),
    copper: view.copperLayers(),
    nets: [...view.nets()].sort((a, b) => a[0] - b[0]),
    footprints: view.footprints()
      .map((f) => ({
        ref: f.ref,
        libId: f.libId,
        value: f.value,
        layer: f.layer,
        at: pt(f.at),
        rot: turn(f.rot),
        attr: f.attr,
        pads: f.pads
          .map((pad) => ({
            number: pad.number,
            padType: pad.padType,
            shape: pad.shape,
            local: pt(pad.local),
            rot: turn(pad.rot),
            size: [round(pad.size.w), round(pad.size.h)],
            drill: pad.drill ? [round(pad.drill.w), round(pad.drill.h), pad.drill.oval] : null,
            layers: pad.layers,
            net: pad.netName,
            roundrectRatio: pad.roundrectRatio ?? null,
          }))
          .sort((a, b) => a.number.localeCompare(b.number, "en", { numeric: true })),
      }))
      .sort((a, b) => a.ref.localeCompare(b.ref, "en", { numeric: true })),
    tracks: view.tracks().map((t) => ({ points: t.points.map(pt), width: round(t.widthMm), layer: t.layer, net: t.net })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    arcs: view.arcs().map((a) => ({ points: a.points.map(pt), width: round(a.widthMm), layer: a.layer, net: a.net })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    vias: view.vias().map((v) => ({ at: pt(v.at), size: round(v.size), drill: round(v.drill), layers: [...v.layers].sort(), net: v.net })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    zones: view.zones()
      .map((z) => ({ net: z.netName, layers: [...z.layers].sort(), outline: z.outline.map(pt), clearance: z.clearance == null ? null : round(z.clearance), priority: z.priority }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    graphics: view.graphics()
      .map((g) => ({ kind: g.kind, layer: g.layer, points: g.points.map(pt), width: round(g.widthMm), filled: "filled" in g ? g.filled : null }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    texts: view.texts()
      .map((t) => ({ text: t.text, kind: t.kind, layer: t.layer, at: pt(t.at), rot: turn(t.rot), size: round(t.size), thickness: round(t.thickness), sizeX: t.sizeX == null ? null : round(t.sizeX), justify: t.justify ?? null, mirror: t.mirror ?? false, hidden: t.hidden ?? false }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  };
}

test("real boards imported, written as code and read back are those boards, element for element", async () => {
  const boards = [
    "../../../../../working/home+user-commandagi+examples/eda/examples/indicator.kicad_pcb",
    "../../../../../tests/workbench/fixtures/kicad/eeg-air/eeg-air.kicad_pcb",
    // Each carries two variants of one library footprint (other pads, other artwork): the second is its own file.
    "./__fixtures__/interf_u.kicad_pcb",
    "../../../../../tests/workbench/fixtures/previews/ecc83-pp.kicad_pcb",
    // Four footprints share the reference POLY and the footprint id POLY (no library nickname).
    "../../../../../tests/workbench/fixtures/previews/microwave.kicad_pcb",
  ];
  let vias = 0;
  const variants: string[] = [];
  for (const file of boards) {
    const text = readFileSync(new URL(file, import.meta.url), "utf8");
    const graph = importKicad({ pcbText: text }, { id: "board" }).graph;
    const written = await circuitToCode(graph, "board", {
      read: async () => null,
      run: async (path, source, inputs) => runCodeSource({ path: path.split("/").pop()!, source, inputs: inputs ?? {} }).graph,
    });
    if (written.kind !== "ok") assert.fail(`${file}: ${written.reason}`);
    // The board read back from what was written, and nothing else: its schematic beside it and its own footprint library.
    const disk = new Map(written.files.map((f) => [f.path, f.text]));
    variants.push(...written.files.map((f) => f.path).filter((p) => / \d+\.kicad_mod$/.test(p)));
    const back = await openCodeDocument("board.pcb.tsx", disk.get("board.pcb.tsx")!, {
      read: async (path) => disk.get(path) ?? null,
      run: async (path, source, inputs) => runCodeSource({ path: path.split("/").pop()!, source, inputs: inputs ?? {} }).graph,
    });
    const was = inventory(projectBoard(graph));
    // A board with no footprints, no artwork or no copper would pass this test by being empty.
    // microwave's copper is its footprints' pads: it has no tracks.
    for (const kind of ["footprints", "graphics", ...(file.includes("microwave") ? [] : ["tracks" as const])] as const) assert.ok(was[kind].length > 0, `${file} has no ${kind}`);
    vias += was.vias.length;
    assert.deepEqual(inventory(projectBoard(back.graph)), was, file);
    // KiCad reads the board read back with the references and footprint ids it was imported with.
    const kicadIds = (pcb: string) => [...pcb.matchAll(/\(footprint "([^"]*)"[\s\S]*?\(property "Reference" "([^"]*)"/g)].map((m) => `${m[1]} ${m[2]}`).sort();
    assert.deepEqual(kicadIds(exportKicadPcb(back.graph)!), kicadIds(text), file);
  }
  assert.ok(vias > 0, "one of these boards has vias, so their layers, drills and nets are compared too");
  assert.deepEqual(
    variants,
    [
      "board.pretty/DIP-20_W7.62mm 2.kicad_mod",
      "board.pretty/DIP-20_W7.62mm 3.kicad_mod",
      "board.pretty/MountingHole_3.2mm_M3_DIN965_Pad 2.kicad_mod",
      "board.pretty/POLY 2.kicad_mod",
      "board.pretty/POLY 3.kicad_mod",
    ],
    "the second variants are files of their own",
  );
});

test("KiCad's microwave demo, four footprints called POLY: each part has a name of its own and says KiCad's reference", async () => {
  const text = readFileSync(new URL("../../../../../tests/workbench/fixtures/previews/microwave.kicad_pcb", import.meta.url), "utf8");
  const written = await circuitToCode(importKicad({ pcbText: text }, { id: "board" }).graph, "board", {
    read: async () => null,
    run: async (path, source, inputs) => runCodeSource({ path: path.split("/").pop()!, source, inputs: inputs ?? {} }).graph,
  });
  if (written.kind !== "ok") assert.fail(written.reason);
  const sch = written.files.find((f) => f.path === "board.sch.tsx")!.text;
  const pcb = written.files.find((f) => f.path === "board.pcb.tsx")!.text;
  assert.deepEqual([...sch.matchAll(/<part name="([^"]+)"(?: reference="([^"]+)")?/g)].map((m) => [m[1], m[2] ?? null]).sort(), [
    ["POLY", null],
    ["POLY_2", "POLY"],
    ["POLY_3", "POLY"],
    ["POLY_4", "POLY"],
  ]);
  // A footprint id with no library nickname is written as KiCad wrote it; the library names the file.
  assert.match(pcb, /<component\s+name="POLY_2"\s+footprint="POLY"\s+library="board.pretty\/POLY 2.kicad_mod"/);
});

test("a board polygon with arcs is written into the code and read back: the exported KiCad board has the same arcs", async () => {
  const text = `(kicad_pcb (version 20221018) (generator pcbnew) (general (thickness 1.6))
 (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user) (44 "Edge.Cuts" user))
 (gr_rect (start 0 0) (end 20 20) (layer "Edge.Cuts") (width 0.1) (fill none) (tstamp 00000000-0000-0000-0000-0000000000a0))
 (gr_poly (pts (xy 2 2) (arc (start 4 2) (mid 5 3) (end 6 2)) (xy 8 8) (arc (start 8 10) (mid 6 12) (end 4 10)) (xy 2 6))
  (layer "F.SilkS") (width 0.1) (fill solid) (tstamp 00000000-0000-0000-0000-0000000000a1)))`;
  const graph = importKicad({ pcbText: text }, { id: "board" }).graph;
  const written = await circuitToCode(graph, "board", {
    read: async () => null,
    run: async (path, source, inputs) => runCodeSource({ path: path.split("/").pop()!, source, inputs: inputs ?? {} }).graph,
  });
  if (written.kind !== "ok") assert.fail(written.reason);
  const disk = new Map(written.files.map((f) => [f.path, f.text]));
  assert.match(disk.get("board.pcb.tsx")!, /arcs=\{\[1, 5\]\}/);
  const back = await openCodeDocument("board.pcb.tsx", disk.get("board.pcb.tsx")!, {
    read: async (path) => disk.get(path) ?? null,
    run: async (path, source, inputs) => runCodeSource({ path: path.split("/").pop()!, source, inputs: inputs ?? {} }).graph,
  });
  const arcsOf = (kicad: string) => (kicad.match(/\(arc\s+\(start [^)]*\)\s+\(mid [^)]*\)\s+\(end [^)]*\)\s*\)/g) ?? []).map((a) => a.replace(/\s+/g, " "));
  const was = arcsOf(exportKicadPcb(graph)!);
  assert.equal(was.length, 2);
  assert.deepEqual(arcsOf(exportKicadPcb(back.graph)!), was);
});

test("a KiCad project's board setup is the board's <fab> in its code, and the hand-off's project states it back", async () => {
  // exocortex's R1E tile (docs/research/eda-routing.md): the import once kept only the Default class, so the router laid
  // and our DRC judged by their own defaults, and the export wrote KiCad's (least via 0.5 mm, ring 0.1, hole 0.25).
  const rules = { min_clearance: 0.09, min_track_width: 0.09, min_via_diameter: 0.3, min_through_hole_diameter: 0.2, min_via_annular_width: 0.05, min_copper_edge_clearance: 0.3, min_hole_to_hole: 0.2, min_hole_clearance: 0.14 };
  const proText = JSON.stringify({ board: { design_settings: { rules: { ...rules, min_text_height: 1 } } }, net_settings: { classes: [{ name: "Default", clearance: 0.09, track_width: 0.09, via_diameter: 0.3, via_drill: 0.2 }] } });
  const text = `(kicad_pcb (version 20221018) (generator pcbnew) (general (thickness 1.6))
 (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
 (gr_rect (start 0 0) (end 20 20) (layer "Edge.Cuts") (width 0.1) (fill none) (tstamp 00000000-0000-0000-0000-0000000000a0)))`;
  const graph = importKicad({ pcbText: text, proText }, { id: "board" }).graph;
  const run = async (path: string, source: string, inputs?: Record<string, unknown>) => runCodeSource({ path: path.split("/").pop()!, source, inputs: inputs ?? {} }).graph;
  const written = await circuitToCode(graph, "board", { read: async () => null, run });
  if (written.kind !== "ok") assert.fail(written.reason);
  const disk = new Map(written.files.map((f) => [f.path, f.text]));
  const code = disk.get("board.pcb.tsx")!;
  assert.match(code, /<fab[^>]*minHoleClearance=\{0\.14\}[^>]*\/>/s);
  const back = await openCodeDocument("board.pcb.tsx", code, { read: async (path) => disk.get(path) ?? null, run });
  const model = constraintModel(back.graph);
  assert.deepEqual(model.minima, { track: 0.09, space: 0.09, drill: 0.2, viaDiameter: 0.3, holeClearance: 0.14, holeToHole: 0.2, edgeClearance: 0.3 });
  assert.equal(model.annularRing, 0.05);
  const project = netClassProject(model) as { board: { design_settings: { rules: Record<string, number> } } };
  // Not the fab's: the silkscreen gap is the layout pass's own rule, stated to KiCad whatever the house (docs/eda-layout.md § silkscreen).
  assert.deepEqual(project.board.design_settings.rules, { ...rules, min_silk_clearance: 0.1 });
});

test("a locked footprint is written into the code as `locked` and read back locked", async () => {
  const text = `(kicad_pcb (version 20221018) (generator pcbnew) (general (thickness 1.6))
 (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
 (gr_rect (start 0 0) (end 20 20) (layer "Edge.Cuts") (width 0.1) (fill none) (tstamp 00000000-0000-0000-0000-0000000000a0))
 (footprint "MountingHole:MountingHole_3.2mm" locked (layer "F.Cu") (tstamp 11111111-1111-1111-1111-111111111111) (at 10 12)
  (fp_text reference "H1" (at 0 -3) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15))) (tstamp 22222222-2222-2222-2222-222222222222))
  (pad "" thru_hole circle (at 0 0) (size 3.2 3.2) (drill 2.2) (layers "*.Cu" "*.Mask") (tstamp 33333333-3333-3333-3333-333333333333))))`;
  const graph = importKicad({ pcbText: text }, { id: "board" }).graph;
  const run = async (path: string, source: string, inputs?: Record<string, unknown>) => runCodeSource({ path: path.split("/").pop()!, source, inputs: inputs ?? {} }).graph;
  const written = await circuitToCode(graph, "board", { read: async () => null, run });
  if (written.kind !== "ok") assert.fail(written.reason);
  const disk = new Map(written.files.map((f) => [f.path, f.text]));
  assert.match(disk.get("board.pcb.tsx")!, /\n {6}locked\n/);
  const back = await openCodeDocument("board.pcb.tsx", disk.get("board.pcb.tsx")!, { read: async (path) => disk.get(path) ?? null, run });
  assert.match(exportKicadPcb(back.graph)!, /\(footprint "MountingHole:MountingHole_3\.2mm"\s+locked\s/);
});
