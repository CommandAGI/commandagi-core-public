// Our Gerber layers against KiCad's, from one real KiCad board (working/home+user-commandagi+examples/eda/examples/indicator.kicad_pcb: roundrect
// pads, rectangular test points, mounting holes, a board mask clearance of 0.1 mm, references on F.SilkS). What KiCad
// 10.0.6 plotted is recorded in __fixtures__/indicator/; where kicad-cli is installed it is plotted again, live.
//
// Pads and mask openings must be KiCad's shapes (each flash by its box). Text is drawn in our stroke font, not KiCad's,
// so a text is held to KiCad's by where it is and how large it is, within a tolerance.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importKicad } from "../../model/kicad-import";
import { admitBoardContacts } from "../../model/conductor-bindings";
import { projectBoard } from "../model/board-view";
import { exportGerbers, textOmissions } from "./gerber";
// @ts-expect-error the preview parser is plain JavaScript in the ontology package
import { parseGerber, boundsOf } from "../../../../../domain/world/gerber.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const boardFile = path.join(here, "../../../../../../working/home+user-commandagi+examples/eda/examples/indicator.kicad_pcb");
const recorded = path.join(here, "__fixtures__/indicator");
const LAYERS = { F_Cu: "gtl", F_Mask: "gts", F_Paste: "gtp", F_Silkscreen: "gto" } as const;

type Shape = { kind: string; x1?: number; y1?: number; x2?: number; y2?: number; w?: number };
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const box = (s: Shape) => {
  const b = boundsOf([s]);
  return `${r4(b.x0)},${r4(b.y0)} ${r4(b.x1)},${r4(b.y1)}`;
};
const flashes = (text: string) =>
  (parseGerber(text).shapes as Shape[]).filter((s) => s.kind !== "line" && s.kind !== "path" && s.kind !== "region").map(box).sort();
const strokes = (text: string) => (parseGerber(text).shapes as Shape[]).filter((s) => s.kind === "line");

const board = projectBoard(admitBoardContacts(importKicad({ pcbText: readFileSync(boardFile, "utf8") } as never, { id: "indicator" }).graph));
const ours = Object.fromEntries(exportGerbers(board).map((f) => [f.name.replace(/^board-|\.gbr$/g, ""), f.content]));

function compare(kicad: (layer: keyof typeof LAYERS) => string) {
  for (const layer of ["F_Cu", "F_Mask", "F_Paste"] as const)
    assert.deepEqual(flashes(ours[layer]!), flashes(kicad(layer)), `${layer}: every pad and opening is KiCad's shape`);
  // The silkscreen drawings are the same strokes in both files; what is left is text. Each reference KiCad draws is
  // drawn by us at the same place and about the same size: its box within 0.25 mm of KiCad's, its height within 20%.
  const key = (s: Shape) => [[r4(s.x1!), r4(s.y1!)], [r4(s.x2!), r4(s.y2!)]].sort().join(" ") + ` ${r4(s.w!)}`;
  const theirsAll = strokes(kicad("F_Silkscreen")), mineAll = strokes(ours.F_Silkscreen!);
  const shared = new Set(theirsAll.map(key).filter((k) => mineAll.some((s) => key(s) === k)));
  const theirs = theirsAll.filter((s) => !shared.has(key(s))), mine = mineAll.filter((s) => !shared.has(key(s)));
  assert.ok(shared.size > 0 && mine.length > 0 && theirs.length > 0);
  const refs = ["R1", "D1", "TP1", "TP2"];
  for (const fp of board.footprints().filter((f) => refs.includes(f.ref))) {
    const text = board.texts().find((t) => t.node === fp.id && t.text === fp.ref && t.layer === "F.SilkS")!;
    const near = (list: Shape[]) => {
      const b = boundsOf(list.filter((s) => Math.hypot((s.x1! + s.x2!) / 2 - text.at.x, (s.y1! + s.y2!) / 2 + text.at.y) < 1.5));
      return { cx: r4((b.x0 + b.x1) / 2), cy: r4((b.y0 + b.y1) / 2), h: r4(b.y1 - b.y0) };
    };
    const a = near(mine), b = near(theirs);
    assert.ok(Math.abs(a.cx - b.cx) < 0.25 && Math.abs(a.cy - b.cy) < 0.25 && Math.abs(a.h - b.h) < 0.2 * b.h, `${fp.ref}: ours ${JSON.stringify(a)}, KiCad's ${JSON.stringify(b)}`);
  }
}

test("our pads, mask openings and paste are KiCad's, and the references are on the silkscreen (recorded KiCad 10.0.6 plots)", () => {
  compare((layer) => readFileSync(path.join(recorded, `indicator-${layer}.${LAYERS[layer]}`), "utf8"));
  assert.deepEqual(textOmissions(board, "gerber"), [], "nothing on a written layer is left out");
});

const cli = process.env.COMMANDAGI_KICAD_CLI || ["/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli"].find((p) => existsSync(p));
test("live: KiCad plots the same board as we do", { skip: cli ? false : "kicad-cli is not installed" }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "commandagi-gerber-kicad-"));
  try {
    writeFileSync(path.join(dir, "indicator.kicad_pcb"), readFileSync(boardFile));
    execFileSync(cli!, ["pcb", "export", "gerbers", "-l", "F.Cu,F.Mask,F.Paste,F.SilkS", "-o", "plot", "indicator.kicad_pcb"], { cwd: dir, stdio: "pipe" });
    compare((layer) => readFileSync(path.join(dir, "plot", `indicator-${layer}.${LAYERS[layer]}`), "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
