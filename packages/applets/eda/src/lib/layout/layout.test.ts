// THE LAYOUT, END TO END ON THE BENCHMARK BOARD (docs/eda-layout.md § the benchmark): the operator panel of
// examples/eda/layout (72 parts, 45 nets, 100 x 60 mm, two layers, official KiCad footprints) opened from its
// files as the editor opens them, laid out by its constraint model, written back into code by the editor's own
// write-back, read again, and checked by our checks and, where kicad-cli is installed, by KiCad 10's DRC with
// schematic parity. Then the agent's loop: the same board driven one operation at a time, as `pcb_<id>` tools run.
//
// Run:  cd packages/applets/eda && node --import tsx --test src/lib/layout/layout.test.ts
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
import { codeMeaning, openCodeDocument, writeBackCode, type CircuitCode } from "../../model/code-document";
import { exportKicadPcb } from "../../model/kicad-export";
import { readParts } from "../../model/circuit";
import { DocumentBoard } from "../model/board-view";
import { edaOperation } from "../../operations";
import { constraintModel, constraintOf, setConstraint } from "./constraints";
import { layoutChecks, layoutScore, measureLayout } from "./checks";
import { netClassProject, netClassRules, netLabelSchematic, withKeepouts } from "./kicad";
import { layoutBoard } from "./layout";
import { routeLayout } from "./route";
import { placeReferences, textFaults } from "./silk";

const FOLDER = fileURLToPath(new URL("../../../../../../working/home+user-commandagi+examples/eda/layout/", import.meta.url));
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
const open = async (text?: string) => openCodeDocument("Panel.pcb.tsx", text ?? (await readFile(path.join(FOLDER, "Panel.pcb.tsx"), "utf8")), deps);
const verdict = (graph: OpGraph) => {
  const model = constraintModel(graph);
  const m = measureLayout(graph, new DocumentBoard(graph), model);
  return { m, checks: layoutChecks(m), score: layoutScore(m, model), model };
};
const errors = (checks: ReturnType<typeof layoutChecks>) => checks.filter((c) => c.severity === "error" && !c.pass).map((c) => `${c.check}: ${c.findings.slice(0, 3).map((f) => f.message).join("; ")}`);

/** The benchmark laid out once (each test that reads it awaits the same run), and its board written into code. */
let layoutRun: Promise<{ doc: CircuitCode; result: ReturnType<typeof layoutBoard>; text: string }> | null = null;
const laidOut = () =>
  (layoutRun ??= (async () => {
    const doc = await open();
    const result = layoutBoard(doc.graph, { attempts: 4, budgetMinutes: 4 });
    const written = writeBackCode(doc, result.graph);
    if (written.kind !== "ok") throw new Error(written.reason);
    assert.deepEqual(written.writes.map((w) => w.path), ["Panel.pcb.tsx"], "the layout writes the board file only");
    return { doc, result, text: written.writes[0]!.text };
  })());

test("the benchmark board is the size of the microfab panel: 72 parts, 45 nets, 100 x 60 mm, two copper layers, its constraints resolved", async () => {
  const doc = await open();
  assert.equal(readParts(doc.graph).length, 72);
  const board = new DocumentBoard(doc.graph);
  assert.equal(board.nets().size, 45);
  assert.deepEqual(board.copperLayers(), ["F.Cu", "B.Cu"]);
  const { model, m } = verdict(doc.graph);
  assert.deepEqual(model.problems, []);
  assert.equal(model.rules.get("P24")!.width, 0.5);
  assert.equal(model.rules.get("FIN3")!.clearance, 0.25, "a pattern (FIN*) names the net");
  assert.equal(model.conviction.get("J1"), 1);
  assert.equal(m.unplaced.length, 65, "only the mechanical parts have a place before layout");
});

test("the layout loop places and routes every net with no DRC error and no failed check, and says each attempt", async () => {
  const r = (await laidOut()).result;
  assert.equal(r.complete, true, JSON.stringify(r.unrouted.slice(0, 5)));
  assert.equal(r.drcErrors, 0);
  const best = r.steps[r.best]!;
  assert.equal(best.unrouted, 0);
  assert.equal(best.checkErrors, 0, JSON.stringify(r.checks.filter((c) => !c.pass)));
  assert.ok(best.placeMs >= 0 && best.routeMs > 0 && best.vias > 0 && best.length > 0);
  // The score says every term, with the board's weights.
  assert.deepEqual(r.score.terms.find((t) => t.term === "unrouted"), { term: "unrouted", value: 0, weight: 1000, weighted: 0 });
  assert.ok(r.score.total > 0);
});

test("the laid-out board, written into code and read again, is the same board and still clean", async () => {
  const { text } = await laidOut();
  const again = await open(text);
  const { m, checks } = verdict(again.graph);
  assert.deepEqual(errors(checks), []);
  assert.equal(m.unrouted.length, 0);
  assert.equal(m.drc.filter((d) => d.severity === "error").length, 0);
  // Every run lands on what it touches (a pad, a via, the end of another run): the file says it with from or to (one
  // end of a joint states it), and no trace is joined in its middle.
  const traces = text.replace(/\n\s*/g, " ").match(/<trace .*?\/>/g) ?? [];
  assert.ok(traces.length > 100);
  assert.deepEqual(traces.filter((t) => !/\b(from|to)=/.test(t)), [], "every <trace> lands on something");
  assert.deepEqual(traces.filter((t) => /\.T\d+ > \.(?!start|end)\d+/.test(t)), [], "no trace lands in another trace's middle");
  assert.match(text, /<netclass name="supply" nets=\{\["P24_IN", "P24"\]\}/, "the constraints stay as they were written");
  // Reading the written text again gives the board the layout made (the round trip of the write-back).
  const third = writeBackCode(again, again.graph);
  assert.equal(third.kind, "ok");
  assert.equal(codeMeaning("pcb", (await open(text)).graph), codeMeaning("pcb", again.graph));
});

const kicadCli = process.env.COMMANDAGI_KICAD_CLI || ["/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli"].find((p) => existsSync(p));
test("KiCad 10's DRC with schematic parity finds no error, no unconnected item and no parity issue on the laid-out board", { skip: kicadCli ? false : "kicad-cli is not installed" }, async () => {
  const graph = (await open((await laidOut()).text)).graph;
  const model = constraintModel(graph);
  const dir = await mkdtemp(path.join(os.tmpdir(), "commandagi-layout-"));
  try {
    await writeFile(path.join(dir, "Panel.kicad_pcb"), withKeepouts(exportKicadPcb(graph)!, model));
    await writeFile(path.join(dir, "Panel.kicad_sch"), netLabelSchematic(graph, "Panel"));
    await writeFile(path.join(dir, "Panel.kicad_pro"), JSON.stringify(netClassProject(model, "Panel")));
    // The router's copper meets each class's least width as the hand-off's rules state it (neck-downs at fine-pitch parts only).
    await writeFile(path.join(dir, "Panel.kicad_dru"), netClassRules(model, new DocumentBoard(graph).footprints())!);
    const run = (args: string[]) => new Promise<number>((resolve) => execFile(kicadCli!, args, { cwd: dir }, (e) => resolve(e ? Number((e as { code?: number }).code ?? 1) : 0)));
    await run(["pcb", "drc", "--format", "json", "--severity-all", "--all-track-errors", "--schematic-parity", "--refill-zones", "-o", "drc.json", "Panel.kicad_pcb"]);
    const drc = JSON.parse(await readFile(path.join(dir, "drc.json"), "utf8")) as { violations: { severity: string; type: string; description: string }[]; unconnected_items: unknown[]; schematic_parity: { type: string; description: string }[] };
    const bad = drc.violations.filter((v) => v.severity === "error").map((v) => `${v.type}: ${v.description}`);
    assert.deepEqual(bad, []);
    assert.equal(drc.unconnected_items.length, 0);
    assert.deepEqual(drc.schematic_parity.map((v) => `${v.type}: ${v.description}`), []);
    // The checks can fail: a pad moved onto another net is a parity issue KiCad reports.
    // The net table names LA1 first; the next mention is a pad's, which goes to LA2.
    const text = await readFile(path.join(dir, "Panel.kicad_pcb"), "utf8");
    const la2 = /\(net \d+ "LA2"\)/.exec(text)![0];
    let seen = 0;
    const broken = text.replace(/\(net \d+ "LA1"\)/g, (m) => (++seen === 2 ? la2 : m));
    assert.equal(seen > 1, true);
    await writeFile(path.join(dir, "Broken.kicad_pcb"), broken);
    await writeFile(path.join(dir, "Broken.kicad_sch"), netLabelSchematic(graph, "Broken"));
    await run(["pcb", "drc", "--format", "json", "--schematic-parity", "-o", "broken.json", "Broken.kicad_pcb"]);
    const b = JSON.parse(await readFile(path.join(dir, "broken.json"), "utf8")) as { schematic_parity: unknown[] };
    assert.ok(b.schematic_parity.length > 0, "KiCad reports the pad on another net");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("an agent's loop, one operation at a time: constrain, place a group, route its nets, score, check", async () => {
  const doc = await open();
  const board = new DocumentBoard(doc.graph);
  const ctx = { edit: <R>(_label: string, change: (b: DocumentBoard) => R) => change(board), read: <R>(look: (b: DocumentBoard) => R) => look(board) };
  const run = (id: string, params: Record<string, unknown>) => edaOperation(id)!.run(params, ctx as never) as Record<string, unknown>;
  // A constraint the agent adds is the model's at once, and written back as its element.
  run("constrain", { constraint: "netclass", name: "status", attributes: { nets: ["LA3"], kind: "sensitive", criticality: 0.2 } });
  const rules = constraintModel(board.graph).rules;
  assert.equal(rules.get("LA3")!.kind, "sensitive", "a class that names the net itself wins over logic's pattern LA*");
  assert.equal(rules.get("LA3")!.width, 0.25, "a property the class does not state comes from the next class that names the net");
  assert.equal(rules.get("LA4")!.kind, "signal");
  const w = writeBackCode(doc, board.graph);
  if (w.kind !== "ok") assert.fail(w.reason);
  assert.match(w.writes[0]!.text, /<netclass name="status" nets=\{\["LA3"\]\} kind="sensitive" criticality=\{0\.2\} \/>/);
  assert.throws(() => run("constrain", { constraint: "group", name: "g", attributes: { parts: ["R1"], size: 3 } }), /does not read size/);
  // Place everything, group by group, then route all nets.
  for (const g of ["entry", "logic supply", "inputs", "outputs", "status", "bond"]) {
    const placed = run("placeGroup", { group: g });
    assert.deepEqual(placed.illegal, [], g);
  }
  const score0 = run("layoutScore", {}) as { total: number; terms: { term: string; value: number }[] };
  assert.equal(score0.terms.find((t) => t.term === "unrouted")!.value > 0, true, "nothing is routed yet");
  const routed = run("routeNets", {}) as { complete: boolean; unrouted: unknown[] };
  assert.equal(routed.complete, true, JSON.stringify(routed.unrouted));
  const checked = run("checkLayout", {}) as { pass: boolean; checks: { check: string; pass: boolean; severity: string; findings: { message: string }[] }[] };
  assert.equal(checked.pass, true, JSON.stringify(checked.checks.filter((c) => !c.pass)));
  // Rip one net up: the score says it, the check names it.
  run("ripUp", { nets: ["IN3"] });
  const after = run("checkLayout", { only: ["routed"] }) as { checks: { findings: { net?: string }[] }[] };
  assert.ok(after.checks[0]!.findings.every((f) => f.net === "IN3") && after.checks[0]!.findings.length > 0);
  const again = run("routeNets", { nets: ["IN3"] }) as { complete: boolean };
  assert.equal(again.complete, true);
});

test("routing one net again around the others leaves no copper that names removed copper (the ten nets of most runs, in turn)", async () => {
  const { result } = await laidOut();
  const model = constraintModel(result.graph);
  let graph = result.graph;
  // A rip-up that removed copper while walking the board's own list skipped every other run: a net of many runs shows it.
  const board0 = new DocumentBoard(graph);
  const runs = new Map<string, number>();
  for (const t of board0.tracks()) runs.set(board0.netName(t.net), (runs.get(board0.netName(t.net)) ?? 0) + 1);
  for (const [net] of [...runs].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
    const board = new DocumentBoard(graph);
    routeLayout(board, model, { nets: [net], ripUp: true, rounds: 0, edgeClearance: 0.5 });
    // A fresh projection resolves every run's declared contacts, or throws naming the one it cannot.
    assert.doesNotThrow(() => new DocumentBoard(board.graph).routingTopology(), net);
    graph = board.graph;
  }
});

// The router aims for the score's bends: a turn costs the search the length a bend is worth (the `<objective>`'s bends
// weight over its wirelength weight). On the benchmark's placement, routed whole with turns nearly free and at the
// score's worth, DRC-clean both ways (2026-10-24, a track ending inside its pad: 174 bends nearly free, 80 paid).
test("the router pays the score's worth of each bend: the benchmark routed again has a fifth fewer bends and no worse score", async () => {
  const { result } = await laidOut();
  const routed = (bendCost?: number) => {
    const board = new DocumentBoard(result.graph);
    const model = constraintModel(board.graph);
    const r = routeLayout(board, model, { ripUp: true, layers: ["F.Cu", "B.Cu"], ...(bendCost === undefined ? {} : { bendCost }) });
    assert.equal(r.complete, true);
    const v = verdict(board.graph);
    assert.equal(v.m.drc.length, 0);
    return { bends: v.m.bends, score: v.score.total };
  };
  const free = routed(0), paid = routed();
  assert.ok(paid.bends < free.bends * 0.85, `bends: ${paid.bends} at the score's worth, ${free.bends} nearly free`);
  assert.ok(paid.score <= free.score, `score: ${paid.score} at the score's worth, ${free.score} nearly free`);
});

test("the checks catch what the constraints forbid: a part outside its region, a via in a keep-out, a supply track narrower than its class", async () => {
  const doc = await open((await laidOut()).text);
  const board = new DocumentBoard(doc.graph);
  const r1 = board.footprints().find((f) => f.ref === "R1")!;
  board.setFootprintPlacement(r1.id, 90, 40, 0);
  board.addVia({ x: 80, y: 27 }, 0.6, 0.3, ["F.Cu", "B.Cu"], 0);
  const p24 = board.tracks().find((t) => board.netName(t.net) === "P24")!;
  board.addRun([p24.points[0], p24.points[1]], 0.2, p24.layer, p24.net);
  const { checks } = verdict(board.graph);
  const failed = (name: string) => checks.find((c) => c.check === name)!;
  assert.ok(failed("region").findings.some((f) => f.ref === "R1"), "R1 is outside the inputs' region");
  assert.ok(failed("keepout").findings.some((f) => /a via of no net is in legend/.test(f.message)));
  assert.ok(failed("width").findings.some((f) => f.net === "P24"), "a 0.2 mm track of P24, whose class asks 0.5 mm");
  assert.ok(failed("drc").findings.length > 0, "R1's pads now sit on other copper");
});

// A bus in the board's code (`<bus>`): its nets where they run side by side are parallel at its pitch, and each runs
// beside the bus. Copper drawn by hand on the unrouted benchmark, measured by the layout checks.
test("a <bus> is written into the board's code and read back, and the bus check finds a net off its pitch, a leg not parallel and a net that runs apart", async () => {
  const doc = await open();
  const withBus = setConstraint(doc.graph, constraintOf("bus", "inputs", { nets: ["IN*"], pitch: 0.6 }));
  const written = writeBackCode(doc, withBus);
  assert.equal(written.kind, "ok", written.kind === "refused" ? written.reason : "");
  if (written.kind !== "ok") return;
  assert.match(written.writes[0]!.text, /<bus name="inputs" nets=\{\["IN\*"\]\} pitch=\{0\.6\} \/>/);
  const again = await open(written.writes[0]!.text);
  assert.deepEqual(constraintModel(again.graph).buses, [{ constraint: "bus", name: "inputs", nets: ["IN*"], pitch: 0.6 }]);

  const board = new DocumentBoard(again.graph);
  const net = (name: string) => [...board.nets()].find(([, n]) => n === name)![0];
  const run = (name: string, y0: number, y1 = y0, x0 = 40, x1 = 60) => board.addRun([{ x: x0, y: y0 }, { x: x1, y: y1 }], 0.25, "B.Cu", net(name));
  run("IN1", 3);
  run("IN2", 3.6);
  run("IN3", 4.2);
  const bus = () => verdict(board.graph).checks.find((c) => c.check === "bus")!;
  assert.ok(bus().pass, bus().findings.map((f) => f.message).join("; "));
  assert.equal(bus().severity, "warning");

  run("IN4", 5.1);
  run("IN5", 5.7, 6.0);
  run("IN6", 40, 40, 10, 30);
  const messages = bus().findings.map((f) => f.message);
  assert.ok(messages.some((m) => /IN3 and IN4 run 0\.9 mm apart on B\.Cu for 20 mm; the bus's pitch is 0\.6 mm/.test(m)), messages.join("\n"));
  assert.ok(messages.some((m) => /IN4 and IN5 run side by side on B\.Cu .* not parallel/.test(m)), messages.join("\n"));
  assert.ok(messages.some((m) => /IN6 runs beside the bus for 0 of its 20 mm/.test(m)), messages.join("\n"));
});

// The placer's choices in the board's code: a group free to sit on either side, and a terminal block held against
// the bottom edge. Placed by the agent's operation, written back, and read again from the text.
test("a group placed on either side and a connector held on its edge are written into the board's code and read back", async () => {
  const source = (await readFile(path.join(FOLDER, "Panel.pcb.tsx"), "utf8"))
    .replace('parts={["H1", "H2", "H3", "H4", "J1", "X1", "X2"]} conviction={1} />', 'parts={["H1", "H2", "H3", "H4", "J1", "X2"]} conviction={1} />\n    <group name="terminals" parts={["X1"]} edge="bottom" mating="bottom" />')
    .replace(/(<component name="X1" [^>]*?) pcbX=\{11\} pcbY=\{53\.5\}/, "$1")
    // The status LEDs and their resistors in a region a third the size: they fit only on two sides.
    .replace('region={[68, 12, 92, 24]} />', 'region={[68, 12, 80, 20]} side="any" />');
  assert.match(source, /edge="bottom"/);
  assert.match(source, /side="any"/);
  const doc = await open(source);
  const board = new DocumentBoard(doc.graph);
  const ctx = { edit: <R>(_label: string, change: (b: DocumentBoard) => R) => change(board), read: <R>(look: (b: DocumentBoard) => R) => look(board) };
  const run = (id: string, params: Record<string, unknown>) => edaOperation(id)!.run(params, ctx as never) as Record<string, unknown>;
  for (const g of ["status", "terminals"]) assert.deepEqual(run("placeGroup", { group: g }).illegal, [], g);
  const w = writeBackCode(doc, board.graph);
  if (w.kind !== "ok") assert.fail(w.reason);
  const text = w.writes[0]!.text;
  const status = ["R27", "R28", "R29", "R30", "R31", "R32", "D10", "D11", "D12", "D13", "D14", "D15"];
  const line = (ref: string) => text.match(new RegExp(`<component name="${ref}" [^\\n]*`))![0];
  const under = status.filter((r) => /layer="bottom"/.test(line(r)));
  assert.ok(under.length > 0 && under.length < status.length, `turned over: ${under.join(", ")}`);
  assert.match(line("X1"), /pcbX=\{[\d.]+\} pcbY=\{[\d.]+\}/);
  // Read again: the turned parts' pads are on the back copper, the terminal block is on its edge, nothing overlaps.
  const again = await open(text);
  for (const p of readParts(again.graph).filter((x) => status.includes(x.params.ref))) {
    const back = under.includes(p.params.ref);
    assert.equal(p.params.placement?.side, back ? "bottom" : "top", p.params.ref);
    for (const pin of p.params.pins) if (pin.pad) assert.ok(pin.pad.layers.includes(back ? "B.Cu" : "F.Cu"), `${p.params.ref}.${pin.number} on ${pin.pad.layers}`);
  }
  const { checks } = verdict(again.graph);
  const check = (name: string) => checks.find((c) => c.check === name)!;
  assert.equal(check("edge").pass, true, JSON.stringify(check("edge").findings));
  assert.deepEqual(check("courtyard").findings.filter((f) => [...status, "X1"].includes(f.ref ?? "")), []);
  // Moved off its edge, the terminal block is named.
  const x1 = readParts(again.graph).find((p) => p.params.ref === "X1")!;
  const moved = new DocumentBoard(again.graph);
  moved.setFootprintPlacement(x1.node.id, x1.params.placement!.x, x1.params.placement!.y - 6, x1.params.placement!.rot);
  assert.ok(verdict(moved.graph).checks.find((c) => c.check === "edge")!.findings.some((f) => f.ref === "X1"));
});

// Silkscreen (KiCad warned 127 times on the laid-out benchmark, all silkscreen): the placer moves each reference text
// off copper, off the other references and onto the board, and the board's code says where (`<component refAt>`).
test("the laid-out board's reference texts are over no pad, no other reference and no edge, in its code and read back", async () => {
  const { text } = await laidOut();
  const again = await open(text);
  assert.deepEqual(textFaults(again.graph), []);
  const placedRefs = (text.match(/<component [^\n]*pcbX=/g) ?? []).length;
  const said = (text.match(/<component [^\n]*refAt=\{\[[-\d.]+, [-\d.]+\]\}/g) ?? []).length;
  assert.ok(said > 0 && said <= placedRefs, `${said} of ${placedRefs} parts say where their reference is`);
  // The same parts, taken as the library draws them (each reference where its footprint puts it), have faults the
  // pass removes.
  const plain = await open(text.replace(/ refAt=\{\[[-\d.]+, [-\d.]+\]\}/g, ""));
  assert.ok(textFaults(plain.graph).length > 0, "the library's places put some references over copper or each other");
  assert.deepEqual(textFaults(placeReferences(plain.graph).graph), []);
});

// A land pattern of the editor's has no library file to hold its pads and drawings, and before 2026-10-25 the pass
// found a reference of one at fault, moved it inside the layout, and wrote nothing: the file put the text back over
// the edge when it was read again. Every placed part's reference place is the component's (`refAt`).
test("a reference text of an authored land pattern moves, and its place reaches the code and is read again", async () => {
  const source = `export default () => (
  <board schematic="Divider.sch.tsx" width={40} height={30} core={1.5} copper={0.035}>
    <component name="R1" footprint="smd-0805" pcbX={10} pcbY={1.2} />
    <component name="R2" footprint="smd-0805" pcbX={25} pcbY={15} />
  </board>
);
`;
  const fdeps = { read: async (p: string) => (p === "Divider.sch.tsx" ? readFile(path.join(FOLDER, "..", "code", "Divider.sch.tsx"), "utf8") : null), run: deps.run };
  const doc = await openCodeDocument("Divider.pcb.tsx", source, fdeps);
  assert.deepEqual(textFaults(doc.graph).map((f) => f.over), ["edge"], "R1's reference is off the board");
  const placed = placeReferences(doc.graph);
  assert.deepEqual([placed.moved.map((m) => m.ref), placed.stuck], [["R1"], []]);
  const written = writeBackCode(doc, placed.graph);
  if (written.kind !== "ok") assert.fail(written.reason);
  assert.deepEqual(written.writes.map((w) => w.path), ["Divider.pcb.tsx"]);
  const text = written.writes[0]!.text;
  assert.match(text, /<component name="R1" [^\n]*refAt=\{\[[-\d.]+, -?[\d.]+\]\}/);
  assert.deepEqual(textFaults((await openCodeDocument("Divider.pcb.tsx", text, fdeps)).graph), []);
});

// A footprint in KiCad's older form keeps its reference as `fp_text reference`, not a `property` (the microfab
// library's): before 2026-10-23 the pass found its faults and wrote nothing, and on the microfab axis node KiCad gave
// 43 silkscreen warnings, every one a reference text. A QFN near the board's top edge: its reference is off the board.
test("a reference text of an older footprint (fp_text reference) moves too, and its place is the component's refAt", async () => {
  const fixture = fileURLToPath(new URL("../../../../../../tests/workbench/fixtures/eda-pour/", import.meta.url));
  const fdeps = { read: async (p: string) => readFile(path.join(fixture, p), "utf8").catch(() => null), run: deps.run };
  const source = (await readFile(path.join(fixture, "Qfn.pcb.tsx"), "utf8")).replace("pcbX={10} pcbY={10}", "pcbX={10} pcbY={3}").replace(/\n\s*<trace[^\n]*\n/, "\n");
  const doc = await openCodeDocument("Qfn.pcb.tsx", source, fdeps);
  assert.deepEqual(textFaults(doc.graph).map((f) => f.over), ["edge"]);
  const placed = placeReferences(doc.graph);
  assert.deepEqual([placed.moved.map((m) => m.ref), placed.stuck], [["U1"], []]);
  const written = writeBackCode(doc, placed.graph);
  if (written.kind !== "ok") assert.fail(written.reason);
  assert.deepEqual(written.writes.map((w) => w.path), ["Qfn.pcb.tsx"], "the library file is not edited");
  const text = written.writes[0]!.text;
  assert.match(text, /<component name="U1" [^\n]*refAt=\{\[[-\d.]+, [-\d.]+\]\}/);
  assert.deepEqual(textFaults((await openCodeDocument("Qfn.pcb.tsx", text, fdeps)).graph), []);
});

// THE SILKSCREEN PASS'S LEFTOVERS IN THE ANSWER (the microfab axis node's C14 and R10). `pcb_layout`, the editor's op,
// MCP and the CLI all answer through `layoutAnswer`, so a person reads the stuck references there, not only in KiCad.
test("the layout's answer names the references its silkscreen pass moved and those no free place took", async () => {
  // The 72-part crowd of silk.test.ts, the last part with no place of its own (so the placer puts it and the pass runs).
  const grid = { x0: 6, y0: 6, dx: 3.2, dy: 2.6, nx: 9, ny: 8, width: 40, height: 30 };
  const at = Array.from({ length: grid.nx * grid.ny }, (_, i) => ({
    x: Math.round((grid.x0 + (i % grid.nx) * grid.dx) * 1e4) / 1e4,
    y: Math.round((grid.y0 + Math.floor(i / grid.nx) * grid.dy) * 1e4) / 1e4,
  }));
  const sch = `export default () => (\n  <group name="Crowd">\n${at.map((_, i) => `    <resistor name="R${i + 1}" resistance="1k" schX={10} schY={10} />`).join("\n")}\n  </group>\n);\n`;
  const source = `export default () => (
  <board schematic="Crowd.sch.tsx" width={${grid.width}} height={${grid.height}} core={1.5} copper={0.035}>
${at.map((p, i) => `    <component name="R${i + 1}" footprint="smd-0805"${i < at.length - 1 ? ` pcbX={${p.x}} pcbY={${p.y}}` : ""} />`).join("\n")}
  </board>
);
`;
  const doc = await openCodeDocument("Crowd.pcb.tsx", source, { read: async (p: string) => (p === "Crowd.sch.tsx" ? sch : null), run: deps.run });
  const board = new DocumentBoard(doc.graph);
  const ctx = { edit: <R>(_label: string, change: (b: DocumentBoard) => R) => change(board), read: <R>(look: (b: DocumentBoard) => R) => look(board) };
  const answer = edaOperation("layout")!.run({}, ctx as never) as { silk?: { moved: string[]; stuck: string[] } };
  assert.ok(answer.silk, "the layout answers its silkscreen pass");
  assert.ok(answer.silk.stuck.length > 0, "the crowd leaves references with no free place");
  assert.ok(answer.silk.moved.length > 0, "the pass moved the texts that had a place");
  // Its list is every reference still at fault: the pass's own reading is the answer's.
  assert.deepEqual([...new Set(textFaults(board.graph).map((f) => f.ref))].sort(), [...answer.silk.stuck].sort());
});
