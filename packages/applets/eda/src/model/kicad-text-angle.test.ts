/**
 * A FOOTPRINT TEXT'S ANGLE, HELD TO KiCad'S OWN PLOT.
 *
 * Since KiCad 6 a `.kicad_pcb` states a footprint text's angle (`fp_text`, `property`) on the board, the footprint's
 * angle included, as it does a pad's: interf_u's footprints at -90° write their references `(at … 270)`. A part holds
 * the angle in its footprint, and each place that draws a text adds the footprint's angle once. When the import kept the
 * board's angle, the board view added the footprint's again (indicator's D1: 180 + 180 = 360).
 *
 * The boards: interf_u (KiCad's demo: footprints at 90°, -90° and 180°) and indicator (D1 at 180°), and indicator with
 * its parts turned in the board view (90°, 270°). KiCad plots each board's texts; it plots the board we export (and the
 * board read back from its code) with the same strokes, and each text we draw is at KiCad's angle and place.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCodeSource } from "@commandagi/document/code/runner";
import type { OpGraph } from "@commandagi/document/graph";
import { importKicad } from "./kicad-import";
import { exportKicadPcb } from "./kicad-export";
import { readParts } from "./circuit";
import { serialize } from "../lib/core/sexpr";
import { circuitToCode } from "./circuit-code";
import { openCodeDocument } from "./code-document";
import { admitBoardContacts } from "./conductor-bindings";
import { projectBoard } from "../lib/model/board-view";
import { drawnAngle, strokeText } from "../lib/export/stroke-font";

const here = path.dirname(fileURLToPath(import.meta.url));
const BOARDS = {
  interf_u: readFileSync(path.join(here, "__fixtures__/interf_u.kicad_pcb"), "utf8"),
  indicator: readFileSync(path.join(here, "../../../../../working/home+user-commandagi+examples/eda/examples/indicator.kicad_pcb"), "utf8"),
};
// D1's reference `(unlocked yes)`: KiCad does not keep it upright, so at 180° on the board it reads upside down.
const UNLOCKED = BOARDS.indicator.replace(/(\(property "Reference" "D1"\s*\(at 0 -1\.65 180\))/, "$1\n\t\t\t(unlocked yes)");
const LAYERS =["F.SilkS", "F.Fab", "B.SilkS", "B.Fab"] as const;

test("a footprint's text angle: the part holds it in the footprint, the export writes it on the board", () => {
  // interf_u: a footprint at -90° whose reference KiCad wrote `(at 7.5 -3.31 270)`.
  // X1, at -90°, KiCad wrote with its reference at 0°: turned 90° in its footprint.
  const referenceAngle = (text: string, ref: string) => {
    const at = text.slice(text.indexOf(`(property "Reference" "${ref}"`)).match(/\(at [-\d.]+ [-\d.]+(?: ([-\d.]+))?\)/)!;
    return Number(at[1] ?? 0);
  };
  const inFootprint = (graph: OpGraph, ref: string) => {
    const part = readParts(graph).find((p) => p.params.ref === ref)!;
    return { rot: part.params.placement!.rot, reference: referenceAngle((part.params.foreign ?? []).map((f) => serialize(f)).join("\n"), ref) };
  };
  const { graph } = importKicad({ pcbText: BOARDS.interf_u }, { id: "interf_u" });
  const turned = readParts(graph).filter((p) => p.params.placement?.rot === -90 && referenceAngle(BOARDS.interf_u, p.params.ref) === 270);
  assert.ok(turned.length > 0, "interf_u has footprints at -90° with their references at 270°");
  for (const p of turned) assert.deepEqual(inFootprint(graph, p.params.ref), { rot: -90, reference: 0 });
  assert.equal(referenceAngle(BOARDS.interf_u, "X1"), 0);
  assert.deepEqual(inFootprint(graph, "X1"), { rot: -90, reference: 90 });
  // The export writes each angle on the board, as KiCad did.
  const out = exportKicadPcb(graph)!;
  for (const ref of [...turned.map((p) => p.params.ref), "X1"]) assert.equal(referenceAngle(out, ref), referenceAngle(BOARDS.interf_u, ref), ref);
  assert.deepEqual(inFootprint(importKicad({ pcbText: out }, { id: "interf_u" }).graph, "X1"), { rot: -90, reference: 90 });
});

const cli = process.env.COMMANDAGI_KICAD_CLI || ["/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli"].find((p) => existsSync(p));
const skip = cli ? false : "kicad-cli is not installed";

type Plotted = { text: string; layer: string; angle: number; cx: number; cy: number; strokes: string };
/** Every text KiCad plots on the layers, from its SVG: the string, the angle drawn, its strokes and their box's centre. */
function plot(dir: string, name: string, pcbText: string): Plotted[] {
  const sub = path.join(dir, name);
  writeFileSync(`${sub}.kicad_pcb`, pcbText);
  execFileSync(cli!, ["pcb", "export", "svg", "--mode-multi", "--exclude-drawing-sheet", "--page-size-mode", "1", "-l", LAYERS.join(","), "-o", sub, `${sub}.kicad_pcb`], { stdio: "pipe" });
  const out: Plotted[] = [];
  for (const file of readdirSync(sub)) {
    const layer = LAYERS.find((l) => file.endsWith(`-${l.replace(".", "_")}.svg`) || file.endsWith(`-${l.replace(".SilkS", "_Silkscreen").replace(".", "_")}.svg`));
    assert.ok(layer, `a plot of a layer asked for: ${file}`);
    const svg = readFileSync(path.join(sub, file), "utf8");
    // KiCad writes each text twice: an invisible <text> (in a rotate(-angle) group when turned), then its strokes.
    const re = /(?:<g transform="rotate\(([-\d.]+) [-\d.]+ [-\d.]+\)">\s*)?<text [^>]*>([^<]*)<\/text>\s*(?:<\/g>\s*)?<g class="stroked-text"><desc>[^<]*<\/desc>([\s\S]*?)<\/g>/g;
    for (const m of svg.matchAll(re)) {
      const pts = [...m[3]!.matchAll(/([-\d.]+) ([-\d.]+)/g)].map((p) => [Number(p[1]), Number(p[2])] as const);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const angle = ((-Number(m[1] ?? 0) % 360) + 360) % 360;
      out.push({ text: m[2]!, layer, angle, cx: (Math.min(...xs) + Math.max(...xs)) / 2, cy: (Math.min(...ys) + Math.max(...ys)) / 2, strokes: m[3]!.replace(/\s+/g, " ").trim() });
    }
  }
  return out;
}
const strokeSet = (list: Plotted[]) => list.map((p) => `${p.layer} ${p.text} ${p.strokes}`).sort();

/** Each text we draw where KiCad plots it: the same angle, its strokes' box centred within 0.3 mm of KiCad's. */
function drawnAsKicad(graph: OpGraph, kicad: Plotted[], what: string): number {
  const view = projectBoard(admitBoardContacts(graph));
  const ours = view.texts().filter((t) => (LAYERS as readonly string[]).includes(t.layer) && !t.hidden && t.text.trim() && t.size > 0 && t.kind !== "dimension");
  let checked = 0;
  for (const k of kicad) {
    // KiCad's font is not ours (docs/next.md): a text is held to KiCad's by its angle and the centre of its strokes.
    const candidates = ours.filter((t) => t.layer === k.layer && t.text === k.text);
    assert.ok(candidates.length > 0, `${what}: KiCad plots "${k.text}" on ${k.layer}; we draw it too`);
    const centre = (t: (typeof ours)[number]) => {
      const pts = strokeText(t).flat();
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    };
    const [t, c] = candidates.map((t) => [t, centre(t)] as const).sort((a, b) => Math.hypot(a[1].x - k.cx, a[1].y - k.cy) - Math.hypot(b[1].x - k.cx, b[1].y - k.cy))[0]!;
    const turn = Math.abs(((drawnAngle(t) - k.angle + 540) % 360) - 180);
    assert.ok(turn < 0.01, `${what}: "${k.text}" on ${k.layer} is drawn at ${drawnAngle(t)}°, KiCad draws it at ${k.angle}°`);
    assert.ok(Math.hypot(c.x - k.cx, c.y - k.cy) < 0.3, `${what}: "${k.text}" on ${k.layer} is centred at ${c.x.toFixed(3)},${c.y.toFixed(3)}, KiCad's at ${k.cx},${k.cy}`);
    checked++;
  }
  return checked;
}

test("live: KiCad plots our export with the original's text strokes, and we draw each text where KiCad does", { skip, timeout: 240_000 }, async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "commandagi-text-angle-"));
  try {
    assert.notEqual(UNLOCKED, BOARDS.indicator);
    for (const [name, original] of Object.entries({ ...BOARDS, "indicator-unlocked": UNLOCKED })) {
      const kicad = plot(dir, name, original);
      assert.ok(kicad.length > 0);
      if (name === "interf_u") assert.ok(kicad.some((k) => k.angle === 90), "KiCad draws some of interf_u's texts at 90°");
      if (name === "indicator-unlocked") assert.ok(kicad.some((k) => k.text === "D1" && k.layer === "F.SilkS" && k.angle === 180), "KiCad draws D1 upside down");
      const { graph } = importKicad({ pcbText: original }, { id: name });
      assert.deepEqual(strokeSet(plot(dir, `${name}-export`, exportKicadPcb(graph)!)), strokeSet(kicad), `${name}: the export's texts are the original's`);
      assert.equal(drawnAsKicad(graph, kicad, name), kicad.length);
    }

    // The same board through its code (`.pcb.tsx` naming each footprint in a `.pretty` library): the texts read back
    // from the library are the footprint's, and the board turns them.
    const { graph } = importKicad({ pcbText: BOARDS.indicator }, { id: "indicator" });
    const disk = new Map<string, string>();
    const deps = { read: async (p: string) => disk.get(p) ?? null, run: async (p: string, source: string) => runCodeSource({ path: p, source, inputs: {} }).graph };
    const written = await circuitToCode(graph, "Indicator", deps);
    assert.equal(written.kind, "ok", written.kind === "refused" ? written.reason : "");
    for (const f of written.kind === "ok" ? written.files : []) disk.set(f.path, f.text);
    const { graph: doc } = await openCodeDocument("Indicator.pcb.tsx", disk.get("Indicator.pcb.tsx")!, deps);
    const original = plot(dir, "indicator-original", BOARDS.indicator);
    assert.deepEqual(strokeSet(plot(dir, "indicator-code", exportKicadPcb(doc)!)), strokeSet(original), "the board read from its code has the original's texts");

    // Parts turned in the board view: KiCad turns their texts with them, as we draw them.
    const view = projectBoard(admitBoardContacts(graph));
    const turns: Record<string, number> = { D1: 90, R1: 270, TP1: 180 };
    for (const fp of view.footprints().filter((f) => f.ref in turns)) view.setFootprintPlacement(fp.id, fp.at.x, fp.at.y, turns[fp.ref]!);
    const turned = plot(dir, "indicator-turned", exportKicadPcb(view.graph)!);
    // KiCad keeps a footprint's text upright: 270° reads at 90°, 180° at 0°.
    const upright: Record<string, number> = { D1: 90, R1: 90, TP1: 0 };
    for (const ref of Object.keys(turns)) assert.ok(turned.some((k) => k.text === ref && k.layer === "F.SilkS" && k.angle === upright[ref]), `KiCad draws ${ref} at ${upright[ref]}°`);
    assert.equal(drawnAsKicad(view.graph, turned, "indicator turned"), turned.length);

    // A modern footprint stores its reference as a property, which must follow the part to the back.
    for (const fp of view.footprints().filter((f) => f.ref in turns)) view.flipFootprint(fp.id);
    const flipped = plot(dir, "indicator-flipped", exportKicadPcb(view.graph)!);
    for (const ref of Object.keys(turns)) assert.ok(flipped.some((k) => k.text === ref && k.layer === "B.SilkS"), `KiCad draws ${ref} on the back`);
    assert.equal(drawnAsKicad(view.graph, flipped, "indicator flipped"), flipped.length);
    for (const fp of view.footprints().filter((f) => f.ref in turns)) view.flipFootprint(fp.id);
    assert.deepEqual(strokeSet(plot(dir, "indicator-flipped-twice", exportKicadPcb(view.graph)!)), strokeSet(turned), "flipping twice restores each text");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
