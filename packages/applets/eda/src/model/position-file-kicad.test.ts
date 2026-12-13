// THE POSITION FILE, HELD TO KICAD'S. A board in code gives its pick-and-place file (`exportPickPlace`, what Fabricate
// writes); `kicad-cli pcb export pos` reads the same board written as a `.kicad_pcb` and gives KiCad's. An assembler
// reads either beside the Gerbers, so each part's X, Y and rotation must be the same in both (Y up, as the Gerbers).
//
// Run:  cd packages/applets/eda && node --import tsx --test src/model/position-file-kicad.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCodeSource } from "@commandagi/document/code/runner";
import { DocumentBoard } from "../lib/model/board-view";
import { exportPickPlace } from "../lib/export/pickplace";
import { exportKicadPcb } from "./kicad-export";
import { openCodeDocument, type CodeDeps } from "./code-document";

const kicadCli = process.env.COMMANDAGI_KICAD_CLI || ["/usr/bin/kicad-cli", "/usr/local/bin/kicad-cli"].find((p) => existsSync(p));

const FILES: Record<string, string> = {
  "Pos.sch.tsx": `export default () => (
  <group name="Pos">
    <resistor name="R1" resistance="1k" schX={50.8} schY={50.8} />
    <resistor name="R2" resistance="2k" schX={76.2} schY={50.8} />
    <capacitor name="C1" capacitance="1u" schX={101.6} schY={50.8} />
    <trace from=".R1 > .pin2" to=".R2 > .pin1" />
    <trace from=".R2 > .pin2" to=".C1 > .pin1" />
  </group>
);
`,
  "Pos.pcb.tsx": `export default () => (
  <board schematic="Pos.sch.tsx" width={30} height={20} core={1.5} copper={0.035}>
    <component name="R1" footprint="smd-0805" pcbX={5} pcbY={4} />
    <component name="R2" footprint="smd-0805" pcbX={15} pcbY={12.5} pcbRotation={270} />
    <component name="C1" footprint="smd-0805" pcbX={24} pcbY={8} pcbRotation={180} />
  </board>
);
`,
};
const deps: CodeDeps = {
  read: async (p) => FILES[p] ?? null,
  run: async (p, source, inputs) => runCodeSource({ path: p, source, inputs: inputs ?? {} }).graph,
};

/** Each row of a position CSV as `ref → [x, y, rot]`, whichever header it has. */
function rows(csv: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const line of csv.trim().split("\n").slice(1)) {
    const cells = line.split(",").map((c) => c.replace(/^"|"$/g, ""));
    const [ref, , ...rest] = cells;
    const nums = rest.map(Number).filter((n) => !Number.isNaN(n));
    out.set(ref!, nums.slice(0, 3));
  }
  return out;
}

test("each part's X, Y and rotation in our position file are KiCad's for the same board", { skip: kicadCli ? false : "kicad-cli is not installed" }, async () => {
  const doc = await openCodeDocument("Pos.pcb.tsx", FILES["Pos.pcb.tsx"]!, deps);
  const ours = rows(exportPickPlace(new DocumentBoard(doc.graph)));
  const dir = mkdtempSync(path.join(os.tmpdir(), "cagi-pos-"));
  try {
    writeFileSync(path.join(dir, "Pos.kicad_pcb"), exportKicadPcb(doc.graph)!);
    execFileSync(kicadCli!, ["pcb", "export", "pos", "--format", "csv", "--units", "mm", "-o", path.join(dir, "pos.csv"), path.join(dir, "Pos.kicad_pcb")], { stdio: "pipe" });
    const kicad = rows(readFileSync(path.join(dir, "pos.csv"), "utf8"));
    assert.deepEqual([...ours.keys()].sort(), [...kicad.keys()].sort());
    for (const [ref, [x, y, rot]] of kicad) assert.deepEqual(ours.get(ref), [x, y, rot], ref);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
