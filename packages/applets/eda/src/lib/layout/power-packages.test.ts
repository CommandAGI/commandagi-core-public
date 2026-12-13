// POWER PACKAGES ON A BOARD IN CODE (docs/eda-layout.md § power packages): KiCad's own SOT-223-3_TabPin2 (a tab that
// is a second pad 2), QFN-16-1EP (an exposed pad and four paste windows with no number) and TO-252-2 (four paste
// windows) on examples/eda/power. The board is opened as the editor opens it, laid out, written back into code,
// read again, and handed to KiCad 10: DRC with schematic parity and ERC on the exchange sheet, and its Gerbers.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/layout/power-packages.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { openCodeDocument, writeBackCode } from "../../model/code-document";
import { importKicad } from "../../model/kicad-import";
import { readNets, readParts } from "../../model/circuit";
import { circuitHalf } from "../../model/board-code";
import { DocumentBoard } from "../model/board-view";
import { runDrc } from "../engine/drc";
import { computeRatsnest } from "../engine/ratsnest";
import { exportGerbers } from "../export/gerber";
import { exportPickPlace } from "../export/pickplace";
import { exportBom } from "../export/bom";
import { constraintModel } from "./constraints";
import { boardDesignRules } from "./checks";
import { kicadHandoff } from "./kicad";
import { layoutBoard } from "./layout";
import { padDistance } from "./geometry";

const FOLDER = fileURLToPath(new URL("../../../../../../working/home+user-commandagi+examples/eda/power/", import.meta.url));
const deps = {
  read: async (p: string) => {
    try {
      return await readFile(path.join(FOLDER, p), "utf8");
    } catch {
      return null;
    }
  },
  run: async (p: string, text: string, inputs: Record<string, unknown> = {}) => runCodeSource({ path: p, source: text, inputs }).graph as OpGraph,
};
const open = async (text?: string) => openCodeDocument("Power.pcb.tsx", text ?? (await readFile(path.join(FOLDER, "Power.pcb.tsx"), "utf8")), deps);
/** The pads with copper on F.Cu: the test points 3, C1 and C2 2 each, U1 4 (pin 2 and its tab), U2 17, Q1 3. */
const PADS_ON_F_CU = 31;
const part = (g: OpGraph, ref: string) => readParts(g).find((p) => p.params.ref === ref)!;
const netOf = (g: OpGraph, ref: string, socket: string) =>
  readNets(g).find((n) => Object.values(n.node.inputs).some((v) => (v as { wire?: { node: string; port: string } })?.wire?.node === part(g, ref).node.id && (v as { wire: { port: string } }).wire.port === socket))?.name;

/** The board laid out once and written into code (the tests that read it await the same run). */
let laid: Promise<{ text: string; graph: OpGraph }> | null = null;
const laidOut = () =>
  (laid ??= (async () => {
    const doc = await open();
    const result = layoutBoard(doc.graph, { place: "none", attempts: 3, grid: 0.1 });
    assert.equal(result.complete, true, JSON.stringify(result.unrouted));
    const written = writeBackCode(doc, result.graph);
    if (written.kind !== "ok") throw new Error(written.reason);
    assert.deepEqual(written.writes.map((w) => w.path), ["Power.pcb.tsx"], "the layout writes the board file only");
    const text = written.writes[0]!.text;
    return { text, graph: (await open(text)).graph };
  })());

test("a footprint with more pads of a number than the symbol has pins of it: each further pad is on its pin's net", async () => {
  const g = (await open()).graph;
  const u1 = part(g, "U1").params;
  const twos = u1.pins.filter((p) => p.number === "2");
  assert.equal(twos.length, 2, "SOT-223's pin 2 and its tab");
  const [pin, tab] = twos;
  assert.equal(pin!.padOf, undefined);
  assert.equal(tab!.padOf, pin!.id);
  assert.ok(!tab!.sym, "the tab is the board's: the symbol has one pin 2");
  assert.ok(Math.hypot(tab!.pad!.at.x - pin!.pad!.at.x, tab!.pad!.at.y - pin!.pad!.at.y) > 5, "the tab is the other side of the package");
  assert.equal(netOf(g, "U1", tab!.id), "V3V3");
  assert.equal(netOf(g, "U1", pin!.id), "V3V3");
  // The QFN's exposed pad is pin 17; its four paste windows have no number and are on no pin and no net.
  const u2 = part(g, "U2").params;
  const windows = u2.pins.filter((p) => p.number === "");
  assert.equal(windows.length, 4);
  assert.ok(windows.every((p) => p.padOf === "" && p.pad!.layers.every((l) => l.endsWith(".Paste"))));
  assert.equal(netOf(g, "U2", u2.pins.find((p) => p.number === "17")!.id), "GND");
  assert.equal(part(g, "Q1").params.pins.filter((p) => p.number === "").length, 4, "DPAK's paste windows");
  // The schematic does not have them: its half of the circuit is the symbol's pins.
  assert.deepEqual(part(circuitHalf(g), "U1").params.pins.map((p) => p.number), ["1", "2", "3"]);
  // The tab must be joined: the ratsnest asks for it.
  const open1 = computeRatsnest(new DocumentBoard(g)).filter((r) => r.net !== undefined);
  assert.ok(open1.length > 0);
});

test("laid out to DRC 0, the tab and pin 2 both carry copper; the file names each end, and reads back the same board", async () => {
  const { text, graph } = await laidOut();
  const board = new DocumentBoard(graph);
  assert.deepEqual(runDrc(board, {}, boardDesignRules(graph)).filter((v) => v.severity === "error").map((v) => v.message), []);
  const u1 = board.footprints().find((f) => f.ref === "U1")!;
  const pads2 = u1.pads.filter((p) => p.number === "2");
  assert.equal(pads2.length, 2);
  // Each pad 2 has a track end in its copper: a contact lands anywhere in a pad, not only on its centre (§ routing).
  for (const pad of pads2) {
    const inPad = (p: { x: number; y: number }) => padDistance({ at: pad.at, rot: pad.rot, w: pad.size.w, h: pad.size.h, shape: pad.shape, roundrectRatio: pad.roundrectRatio ?? 0.25 }, p) <= 1e-6;
    assert.ok(board.tracks().some((t) => t.points.some(inPad) && board.netName(t.net) === "V3V3"), `copper on U1 pad 2 at ${pad.at.x}, ${pad.at.y}`);
  }
  assert.match(text, /"\.U1 > \.pin2"/, "the selector names the number; the end's point says which pad");
  assert.equal(constraintModel(graph).problems.length, 0);
});

test("the fabrication files: every pad is flashed, the paste windows on paste, each part once in the position file and BOM", async () => {
  const { graph } = await laidOut();
  const board = new DocumentBoard(graph);
  const gerbers = exportGerbers(board);
  const flashes = (layer: string) => (gerbers.find((g) => g.name.includes(layer))?.content.match(/D03\*/g) ?? []).length;
  // Every pad with copper on F.Cu, the further pads among them (U1's tab), is one flash; the paste windows are on paste.
  const onCopper = board.footprints().flatMap((f) => f.pads).filter((p) => p.layers.includes("F.Cu")).length;
  assert.equal(onCopper, PADS_ON_F_CU);
  // A via is a flash on each copper layer too.
  assert.equal(flashes("F_Cu"), PADS_ON_F_CU + board.vias().length, gerbers.map((g) => g.name).join(", "));
  assert.ok(flashes("F_Paste") >= 8, "the QFN's and the DPAK's four paste windows each");
  const pos = exportPickPlace(board);
  assert.equal(pos.split("\n").filter((l) => /^"?U1"?,/.test(l)).length, 1, pos);
  const bom = exportBom(board);
  assert.equal((bom.match(/\bU1\b/g) ?? []).length, 1, bom);
});

test("the KiCad export reads back with each pad on its net: two pads 2 of U1 on V3V3, pad 17 of U2 on GND", async () => {
  const { graph } = await laidOut();
  const files = kicadHandoff(graph, "Power")!;
  const pcb = files.find((f) => f.name === "Power.kicad_pcb")!.content;
  const again = importKicad({ pcbText: pcb }).graph;
  const u1 = part(again, "U1").params;
  const twos = u1.pins.filter((p) => p.number === "2");
  assert.equal(twos.length, 2);
  for (const p of twos) assert.equal(netOf(again, "U1", p.id), "V3V3");
  // The board declares every technical layer, so KiCad plots its mask and paste.
  for (const layer of ["F.Mask", "B.Mask", "F.Paste", "B.Paste", "F.CrtYd", "F.Fab"]) assert.match(pcb, new RegExp(`\\(\\d+ "${layer.replace(".", "\\.")}" user`));
});

const kicadCli = process.env.COMMANDAGI_KICAD_CLI || ["/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli"].find((p) => existsSync(p));
test("KiCad 10 referees the hand-off: DRC 0 errors, 0 unconnected, 0 parity issues; ERC 0; its Gerbers flash every pad", { skip: kicadCli ? false : "kicad-cli is not installed" }, async () => {
  const { graph } = await laidOut();
  const dir = await mkdtemp(path.join(os.tmpdir(), "commandagi-power-"));
  try {
    for (const f of kicadHandoff(graph, "Power", (library) => path.join(FOLDER, library))!) await writeFile(path.join(dir, f.name), f.content);
    const run = (args: string[]) => new Promise<number>((resolve) => execFile(kicadCli!, args, { cwd: dir }, (e) => resolve(e ? Number((e as { code?: number }).code ?? 1) : 0)));
    await run(["pcb", "drc", "--format", "json", "--severity-all", "--all-track-errors", "--schematic-parity", "--refill-zones", "-o", "drc.json", "Power.kicad_pcb"]);
    const drc = JSON.parse(await readFile(path.join(dir, "drc.json"), "utf8")) as { violations: { severity: string; type: string; description: string }[]; unconnected_items: unknown[]; schematic_parity: { type: string; description: string }[] };
    assert.deepEqual(drc.violations.filter((v) => v.severity === "error").map((v) => `${v.type}: ${v.description}`), []);
    assert.equal(drc.unconnected_items.length, 0);
    assert.deepEqual(drc.schematic_parity.map((v) => `${v.type}: ${v.description}`), []);
    await run(["sch", "erc", "--format", "json", "--severity-all", "-o", "erc.json", "Power.kicad_sch"]);
    const erc = JSON.parse(await readFile(path.join(dir, "erc.json"), "utf8")) as { sheets: { violations: { type: string; description: string }[] }[] };
    assert.deepEqual(erc.sheets.flatMap((s) => s.violations).map((v) => `${v.type}: ${v.description}`), [], "the pins left open carry no-connect flags");
    // KiCad plots mask and paste from the exported board, and flashes as many pads on F.Cu as we do.
    await run(["pcb", "export", "gerbers", "--layers", "F.Cu,F.Mask,F.Paste", "-o", "gerbers/", "Power.kicad_pcb"]);
    const plotted = async (layer: string) => {
      const { readdir } = await import("node:fs/promises");
      const name = (await readdir(path.join(dir, "gerbers"))).find((n) => n.includes(layer.replace(".", "_")));
      return name ? (await readFile(path.join(dir, "gerbers", name), "utf8")).match(/D03\*/g)?.length ?? 0 : -1;
    };
    assert.equal(await plotted("F.Cu"), PADS_ON_F_CU + new DocumentBoard(graph).vias().length, "KiCad flashes every pad and via, as we do");
    assert.ok((await plotted("F.Mask")) > 0, "KiCad plots the mask");
    assert.ok((await plotted("F.Paste")) > 0, "KiCad plots the paste");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
