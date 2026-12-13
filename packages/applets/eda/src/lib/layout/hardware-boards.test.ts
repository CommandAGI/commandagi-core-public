// THE ROUTED HARDWARE BOARDS STAY CLEAN (hardware): CommandAGI-Cam-001's base board
// and Centaur-001's bridge board, routed by Freerouting and written as code (scripts/workbench/route-board.mts). Each
// opens as the editor opens it, every declared contact lands (the ratsnest reads them: a contact 8 µm from its run
// point was refused until 2026-10-15, so `commandagi check` answered "pcb_drc failed"), and KiCad 10 referees the
// hand-off: no error, nothing unconnected, no parity issue. The footprints in each board's `.pretty` hold their pads'
// angles in the footprint; written with the board's angle (the import before 2026-10-15), every pad of a turned part
// was turned twice and its copper shorted (KiCad: 42 shorting items on Cam-001's).
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/layout/hardware-boards.test.ts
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
import { openCodeDocument } from "../../model/code-document";
import { documentNetlist, readParts } from "../../model/circuit";
import { checkCircuit } from "../../model/schematic/erc";
import { exportKicadPcb } from "../../model/kicad-export";
import { DocumentBoard } from "../model/board-view";
import { runDrc } from "../engine/drc";
import { boardDesignRules } from "./checks";
import { constraintModel, ruleOf } from "./constraints";
import { kicadHandoff, withKeepouts } from "./kicad";
import { kicadFindings, type KicadJsonReport } from "../../model/kicad-check";
import { routedBoardCode } from "./routed-board";
import { heatRises } from "./temperature";

const HARDWARE = fileURLToPath(new URL("../../../../../../hardware/", import.meta.url));
const BOARDS = ["CommandAGI-Cam-001/ee/Base board.pcb.tsx", "CommandAGI-Centaur-001/ee/Bridge board.pcb.tsx"];
const kicadCli = process.env.COMMANDAGI_KICAD_CLI || ["/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli"].find((p) => existsSync(p));

async function open(rel: string): Promise<OpGraph> {
  const file = path.join(HARDWARE, rel), folder = path.dirname(file);
  const deps = {
    read: async (p: string) => readFile(path.resolve(folder, p), "utf8").catch(() => null),
    run: async (p: string, text: string, inputs: Record<string, unknown> = {}) => runCodeSource({ path: p, source: text, inputs }).graph as OpGraph,
  };
  return (await openCodeDocument(path.basename(file), await readFile(file, "utf8"), deps)).graph;
}

for (const rel of BOARDS)
  test(`${rel}: every declared contact lands, and KiCad's DRC with parity finds nothing`, { timeout: 300_000 }, async () => {
    const graph = await open(rel);
    const board = new DocumentBoard(graph);
    assert.doesNotThrow(() => board.routingTopology(), "each run's ends land on what they name");
    // The rules it was routed to are the board's own classes, the power nets' wider tracks included: our DRC reads them.
    const model = constraintModel(graph);
    assert.deepEqual(model.problems, []);
    const power = model.netClasses.find((c) => c.name === "Power")!;
    assert.ok(power?.width && power.width > model.defaultRule!.width, "the power nets' width is a class of the board");
    for (const net of power.nets) assert.equal(ruleOf(model, net).width, power.width, `${net} is laid at its class's width`);
    assert.deepEqual(runDrc(board, {}, boardDesignRules(graph)).filter((v) => v.rule !== "unconnected").map((v) => v.message), []);
    if (!kicadCli) return;
    const dir = await mkdtemp(path.join(os.tmpdir(), "commandagi-hardware-"));
    try {
      const folder = path.dirname(path.join(HARDWARE, rel));
      for (const f of kicadHandoff(graph, "board", (library) => path.join(folder, library))!) await writeFile(path.join(dir, f.name), f.content);
      await new Promise<void>((resolve) => execFile(kicadCli, ["pcb", "drc", "--format", "json", "--severity-error", "--schematic-parity", "-o", "drc.json", "board.kicad_pcb"], { cwd: dir }, () => resolve()));
      const drc = JSON.parse(await readFile(path.join(dir, "drc.json"), "utf8")) as KicadJsonReport;
      // A finding the board's own `<accept>` of its `kicad` check covers is suppressed, with its reason in the board.
      const found = kicadFindings(graph, "pcb", drc).findings.filter((f) => f.severity !== "suppressed");
      // The footprints are nominal (from memory), not KiCad's library: KiCad's library comparison is not the check here.
      assert.deepEqual(found.filter((f) => f.section === "violation" && !f.rule.startsWith("lib_footprint")).map((f) => `${f.rule}: ${f.message}`), []);
      assert.equal(found.filter((f) => f.section === "unconnected").length, 0);
      assert.deepEqual(found.filter((f) => f.section === "parity").map((f) => `${f.rule}: ${f.message}`), []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

// INT0/GPIO0 and INT1/GPIO1 come out of reset as GPIO inputs, and the firmware's driver keeps them so, so each needs its
// own pull-up or it floats. The ERC refuses an open pin, and it would also pass a tie to another net or to a bare
// rail, so this reads the circuit's own connections: one resistor from each pin to V3V3.
test("Centaur-001's bridge board: each MCP2518FD interrupt pin has its own 10 kΩ pull-up to V3V3", async () => {
  const graph = await open("CommandAGI-Centaur-001/ee/Bridge board.pcb.tsx");
  assert.deepEqual(checkCircuit(graph).filter((v) => v.severity === "error").map((v) => v.message), []);
  const parts = new Map(readParts(graph).map((p) => [p.params.ref, p.params]));
  const nets = documentNetlist(graph).nets;
  const netOf = (ref: string, pin: string) => nets.find((n) => n.nodes.some((x) => x.ref === ref && x.pin === pin));
  const pullUps = ["8", "9"].map((pin) => {
    const others = (netOf("U6", pin)?.nodes ?? []).filter((x) => x.ref !== "U6");
    assert.equal(others.length, 1, `U6 pin ${pin} meets its pull-up and nothing else`);
    const { ref, pin: end } = others[0]!;
    assert.match(ref, /^R\d+$/);
    assert.match(String(parts.get(ref)?.value), /^10 kΩ/);
    assert.equal(netOf(ref, end === "1" ? "2" : "1")?.name, "V3V3");
    return ref;
  });
  assert.equal(new Set(pullUps).size, 2, "each pin has its own resistor");
});

// The boards that carry heat state their stack (each layer's thickness and thermal conductivity), so the temperature
// check gives each heat source a rise over the air instead of saying why it has none. Each `<thermal>` is a figure its
// board's README or system file states; the rise is a design figure of a plate in still air, not a measurement.
for (const rel of ["CommandAGI-Cam-001/ee/Base board.pcb.tsx", "modules/UpperBody-001/ee/Base board.pcb.tsx"])
  test(`${rel}: its heat sources have a rise from its stack`, { timeout: 300_000 }, async () => {
    const graph = await open(rel);
    const model = constraintModel(graph);
    assert.ok(model.thermals.length > 0, "the board names its heat sources");
    const rises = heatRises(graph, new DocumentBoard(graph), model);
    assert.ok(Array.isArray(rises), `the board says no temperature: ${String(rises)}`);
    assert.deepEqual(rises.map((r) => r.ref).sort(), model.thermals.flatMap((t) => t.parts).sort());
    for (const r of rises) assert.ok(r.rise > 0 && Number.isFinite(r.rise), `${r.ref}: ${r.rise} K`);
  });

// A RE-ROUTE KEEPS THE BOARD'S RULES. Cam-001's circuit (`ee/base.circuit.ts`) is the source of its board's net classes
// (the 0.4 mm edge clearance its SIM holder needs), its USB pairs, the holder's six no-copper keep-outs, the modem's
// two forbidden areas; KiCad's routed board holds none of them. Until 2026-10-30 route-board.mts wrote only the routing's classes, so a full re-route
// dropped the keep-outs and the edge clearance. Here the board as it is goes through the writer route-board.mts runs
// (as the router hands it back: KiCad's file with the keep-outs as rule areas), and the board it writes states the
// circuit's constraints; the board file in the repository states them too.
test("Cam-001's base board written from its routing keeps the circuit's keep-outs, net classes and pairs", { timeout: 300_000 }, async () => {
  const folder = path.join(HARDWARE, "CommandAGI-Cam-001/ee");
  const deps = (files: { path: string; text: string }[] = []) => ({
    read: async (p: string) => files.find((f) => f.path === p)?.text ?? readFile(path.resolve(folder, p), "utf8").catch(() => null),
    run: async (p: string, text: string, inputs: Record<string, unknown> = {}) => runCodeSource({ path: p, source: text, inputs }).graph as OpGraph,
  });
  const circuit = runCodeSource({ path: "base.circuit.ts", source: await readFile(path.join(folder, "base.circuit.ts"), "utf8"), inputs: {} }).graph as OpGraph;
  const declared = constraintModel(circuit);
  assert.equal(declared.keepouts.length, 8, "the circuit declares J4's six no-copper areas and U4's two forbidden areas");
  assert.equal(declared.netClasses.find((c) => c.name === "Default")?.edgeClearance, 0.4);
  const board = await open("CommandAGI-Cam-001/ee/Base board.pcb.tsx");
  const routed = withKeepouts(exportKicadPcb(board)!, declared);
  const routing = [{ constraint: "netclass" as const, name: "Default", nets: ["*"], width: 0.1, clearance: 0.14 }];
  // The writer writes the board's footprint library anew, as route-board.mts does.
  const writing = { ...deps(), read: async (p: string) => (p.startsWith("Base board.pretty/") ? null : deps().read(p)) };
  const written = await routedBoardCode(routed, "Base board", circuit, routing, writing);
  assert.equal(written.kind, "ok", written.kind === "refused" ? written.reason : "");
  const files = written.kind === "ok" ? written.files : [];
  const pcb = files.find((f) => f.path === "Base board.pcb.tsx")!;
  assert.doesNotMatch(pcb.text, /<pour/, "the rule areas are keep-outs, not copper");
  // Opened as route-board.mts leaves it: the written board and library beside the circuit's own schematic.
  const again = await openCodeDocument("Base board.pcb.tsx", pcb.text, deps(files.filter((f) => !f.path.endsWith(".sch.tsx"))));
  const stated = (g: OpGraph) => {
    const m = constraintModel(g);
    return { netClasses: m.netClasses, keepouts: m.keepouts, diffPairs: m.diffPairs };
  };
  assert.deepEqual(stated(again.graph), stated(circuit), "the written board states the circuit's constraints");
  assert.deepEqual(stated(board), stated(circuit), "the board in the repository states the circuit's constraints");
});
