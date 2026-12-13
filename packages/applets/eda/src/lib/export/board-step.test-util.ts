// A board in code for the tests of the board's STEP: its schematic, its board, the footprint library it names and the
// part model beside it (`__fixtures__/Chips.3dshapes/Chip_0805.step`, written by OpenCascade's own STEP writer: a
// 2.4 x 1.25 x 0.5 mm body whose X runs from -1 to 1.4, so a wrong turn or a wrong side shows in its bounds).
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { runCodeSource } from "@commandagi/document/code/runner";
import { footprintFilesNamed, joinBoardCode } from "../../model/board-code";
import { resolveIdealSymbols } from "../../model/schematic/authoring";

export const CHIP_MODEL = readFileSync(new URL("./__fixtures__/Chips.3dshapes/Chip_0805.step", import.meta.url), "utf8");

const pads = `(pad "1" smd rect (at -0.95 0) (size 1 1.3) (layers "F.Cu" "F.Paste" "F.Mask"))
  (pad "2" smd rect (at 0.95 0) (size 1 1.3) (layers "F.Cu" "F.Paste" "F.Mask"))`;
const footprint = (name: string, body: string) => `(footprint "${name}" (version 20240108) (generator commandagi-test) (layer "F.Cu") (attr smd)\n  ${body})\n`;

/** The footprint library the board names, by path from the board's file. */
export const FOOTPRINTS: Record<string, string> = {
  // KiCad's usual form: the mesh under the library variable. The STEP file is beside it under the same name.
  "Chips.pretty/Chip.kicad_mod": footprint("Chip", `${pads}\n  (model "\${KICAD8_3DMODEL_DIR}/Chips.3dshapes/Chip_0805.wrl" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))`),
  "Chips.pretty/Turned.kicad_mod": footprint("Turned", `${pads}\n  (model "Chips.3dshapes/Chip_0805.step" (offset (xyz 0.5 0.25 0.1)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 90)))`),
  "Chips.pretty/Missing.kicad_mod": footprint("Missing", `${pads}\n  (model "\${KICAD8_3DMODEL_DIR}/Chips.3dshapes/Nowhere.wrl" (offset (xyz 0 0 0)) (scale (xyz 1 1 1)) (rotate (xyz 0 0 0)))`),
  "Chips.pretty/Scaled.kicad_mod": footprint("Scaled", `${pads}\n  (model "Chips.3dshapes/Chip_0805.step" (offset (xyz 0 0 0)) (scale (xyz 2 2 2)) (rotate (xyz 0 0 0)))`),
  "Chips.pretty/Slot.kicad_mod": `(footprint "Slot" (version 20240108) (generator commandagi-test) (layer "F.Cu") (attr through_hole)
  (pad "1" thru_hole oval (at -2.5 0) (size 1.8 3) (drill oval 1 2.2) (layers "*.Cu" "*.Mask"))
  (pad "2" thru_hole oval (at 2.5 0) (size 1.8 3) (drill oval 1 2.2) (layers "*.Cu" "*.Mask")))\n`,
};

const REFS = ["R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8"];
export const SCHEMATIC = `export default () => (
  <group name="Carrier">
${REFS.map((ref, i) => `    <resistor name="${ref}" resistance="1k" schX={${25.4 * (i + 1)}} schY={50.8} />`).join("\n")}
${REFS.slice(1).map((ref, i) => `    <trace from=".${REFS[i]} > .pin2" to=".${ref} > .pin1" />`).join("\n")}
  </group>
);
`;

/**
 * A 60 x 40 mm board, 1.6 mm thick: one corner is a 5 mm arc, and a 6 mm round cutout is in the outline. R1 has a
 * built-in land pattern (no model). R2 and R3 name a model that is beside the board: R2 turned 90° on top, R3 on the
 * bottom. R4 has slots, turned 30°. R5 is an axial part (two 1 mm holes), turned 90°. R6 names a model that is not
 * there; R7 names a scaled one. R8 is an axial part with one hole over the board's edge. One via goes through, one
 * is blind.
 */
export const BOARD = `export default () => (
  <board
    schematic="Carrier.sch.tsx"
    thickness={1.6}
    layers={[{ ordinal: 0, name: "F.Cu", type: "signal" }, { ordinal: 1, name: "In1.Cu", type: "signal" }, { ordinal: 2, name: "In2.Cu", type: "signal" }, { ordinal: 31, name: "B.Cu", type: "signal" }, { ordinal: 44, name: "Edge.Cuts", type: "user" }]}
  >
    <graphic kind="line" layer="Edge.Cuts" points={[[0, 0], [60, 0]]} width={0.1} id="e1" />
    <graphic kind="line" layer="Edge.Cuts" points={[[60, 0], [60, 35]]} width={0.1} id="e2" />
    <graphic kind="arc" layer="Edge.Cuts" points={[[60, 35], [58.535533906, 38.535533906], [55, 40]]} width={0.1} id="e3" />
    <graphic kind="line" layer="Edge.Cuts" points={[[0, 40], [55, 40]]} width={0.1} id="e4" />
    <graphic kind="line" layer="Edge.Cuts" points={[[0, 40], [0, 0]]} width={0.1} id="e5" />
    <graphic kind="circle" layer="Edge.Cuts" points={[[30, 30], [33, 30]]} width={0.1} filled={false} id="e6" />
    <component name="R1" footprint="smd-0805" pcbX={10} pcbY={10} />
    <component name="R2" footprint="Chips:Chip" library="Chips.pretty" pcbX={20} pcbY={10} pcbRotation={90} />
    <component name="R3" footprint="Chips:Turned" library="Chips.pretty" pcbX={30} pcbY={10} layer="bottom" />
    <component name="R4" footprint="Chips:Slot" library="Chips.pretty" pcbX={45} pcbY={10} pcbRotation={30} />
    <component name="R5" footprint="axial-7.62" pcbX={10} pcbY={25} pcbRotation={90} />
    <component name="R6" footprint="Chips:Missing" library="Chips.pretty" pcbX={20} pcbY={25} />
    <component name="R7" footprint="Chips:Scaled" library="Chips.pretty" pcbX={45} pcbY={25} />
    <component name="R8" footprint="axial-7.62" pcbX={56} pcbY={20} />
    <via name="V1" pcbX={40} pcbY={34} drill={0.4} diameter={0.8} />
    <via name="V2" pcbX={44} pcbY={34} drill={0.3} diameter={0.6} layers={["F.Cu", "In1.Cu"]} />
  </board>
);
`;

/** The circuit the board file declares, joined onto its schematic as the editor joins it. */
export function carrier(board = BOARD): OpGraph {
  const sheet = resolveIdealSymbols(runCodeSource({ path: "Carrier.sch.tsx", source: SCHEMATIC, inputs: {} }).graph);
  const declared = runCodeSource({ path: "Carrier.pcb.tsx", source: board, inputs: {} }).graph;
  const footprints = new Map(footprintFilesNamed(declared).map((file) => [file, FOOTPRINTS[file]!]));
  return joinBoardCode(sheet, declared, "Carrier.sch.tsx", footprints);
}

/** The model files of the drive beside the board: only the chip's. */
export const modelFile = (path: string): string | null => (path === "Chips.3dshapes/Chip_0805.step" ? CHIP_MODEL : null);
