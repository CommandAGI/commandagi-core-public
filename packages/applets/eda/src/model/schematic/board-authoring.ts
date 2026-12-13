/** Physical geometry is explicitly assigned before a schematic part can be placed on a board. */
import { wire, type OpGraph } from "@commandagi/document/graph";
import { FOOTPRINT_FIELDS, blankCircuit, footprintFieldsOf, readParts, type EdaPad } from "../circuit";
import type { BoardArtwork } from "../board-graphics";
export const FOOTPRINTS = ["smd-0805", "axial-7.62", "header-2.54"] as const;
export type FootprintChoice = (typeof FOOTPRINTS)[number];
/** What giving a part a built-in footprint takes (its op panel, its agent tool: app-eda operations.ts). */
export interface AssignFootprintOptions {
  /** The two-pin part that gets the footprint. @pick part */
  part: string;
  /** The pad pattern: an 0805 chip, an axial part on 7.62 mm, or a 2.54 mm header. @default "smd-0805" */
  footprint?: "smd-0805" | "axial-7.62" | "header-2.54";
}
/** What a new board takes: its outline and the thicknesses of its two-layer stack. */
export interface CreateBoardOptions {
  /** The width of the board's outline. @unit mm @step 0.01 @exclusiveMinimum 0 @default 40 */
  width?: number;
  /** The height of the board's outline. @unit mm @step 0.01 @exclusiveMinimum 0 @default 30 */
  height?: number;
  /** The thickness of the core between the two copper layers. @unit mm @widget scientific @exclusiveMinimum 0 */
  coreThickness: number;
  /** The thickness of the copper on each face. @unit mm @widget scientific @exclusiveMinimum 0 */
  copperThickness: number;
}
export function assignFootprint(graph: OpGraph, id: string, choice: FootprintChoice): OpGraph {
  const part = readParts(graph).find((p) => p.node.id === id);
  if (!part || part.params.powerSymbol || part.params.pins.length !== 2)
    throw new Error("Choose a two-pin component.");
  const smd = choice === "smd-0805";
  const pitch = smd ? 2 : choice === "axial-7.62" ? 7.62 : 2.54;
  const pins = part.params.pins.map((pin, i) => ({
    ...pin,
    pad: {
      type: smd ? "smd" : "thru_hole",
      shape: smd ? "rect" : "circle",
      at: { x: (i - 0.5) * pitch, y: 0 },
      size: { w: smd ? 1.2 : 1.8, h: smd ? 1.4 : 1.8 },
      layers: smd ? ["F.Cu", "F.Paste", "F.Mask"] : ["*.Cu", "*.Mask"],
      ...(smd ? {} : { drill: { w: 1, h: 1, oval: false } }),
    } satisfies EdaPad,
  }));
  // The reference designator on the silkscreen, 1 mm above the pads: KiCad's library footprints carry one (1 mm high,
  // 0.15 mm strokes), and a land pattern of the editor's carries the same.
  const reference: BoardArtwork["texts"][number] = {
    id: "reference",
    kind: "reference",
    field: "reference",
    at: { x: 0, y: -((smd ? 1.4 : 1.8) / 2 + 1) },
    rot: 0,
    layer: "F.SilkS",
    size: 1,
    sizeX: 1,
    thickness: 0.15,
  };
  return {
    ...graph,
    nodes: {
      ...graph.nodes,
      [id]: {
        ...part.node,
        inputs: {
          ...Object.fromEntries(Object.entries(part.node.inputs).filter(([k]) => k !== "footprintLibrary" && k !== "boardArtwork")),
          pins,
          footprint: `Authored:${choice}`,
          boardArtwork: { graphics: [], texts: [reference] } satisfies BoardArtwork,
        },
        // On the board, the part's fields stay whose they were (`schematicFieldTest`).
        meta: { ...(part.node.meta ?? {}), [FOOTPRINT_FIELDS]: footprintFieldsOf(part.node) },
      },
    },
  };
}
export function createBoard(
  graph: OpGraph,
  width: number,
  height: number,
  core: number,
  copper: number,
): OpGraph {
  if (![width, height, core, copper].every((n) => Number.isFinite(n) && n > 0))
    throw new Error("Board dimensions and layer thicknesses must be positive.");
  if (graph.nodes.board) throw new Error("This circuit already has a board.");
  const board = blankCircuit().nodes.board!;
  return {
    ...graph,
    outputs: [...(graph.outputs ?? []), "board"],
    nodes: {
      ...graph.nodes,
      board: {
        ...board,
        inputs: {
          ...board.inputs,
          thicknessMm: core + 2 * copper,
          stack: wire("stack", "stack"),
          boardArtwork: {
            graphics: [
              {
                id: "outline",
                kind: "rect",
                points: [
                  { x: 0, y: 0 },
                  { x: width, y: height },
                ],
                widthMm: 0.05,
                layer: "Edge.Cuts",
                filled: false,
              },
            ],
            texts: [],
          },
        },
      },
      stack: {
        id: "stack",
        type: "eda.stack",
        label: "Cross-section",
        inputs: {
          id: "stack",
          domain: "pcb",
          units: "mm",
          layers: [
            { name: "F.Cu", role: "conductor", thickness: copper },
            { name: "core", role: "dielectric", thickness: core },
            { name: "B.Cu", role: "conductor", thickness: copper },
          ],
        },
      },
    },
  };
}
export function placeBoardPart(
  graph: OpGraph,
  id: string,
  x: number,
  y: number,
  rot: number,
  side: "top" | "bottom",
): OpGraph {
  const part = readParts(graph).find((p) => p.node.id === id);
  if (!part?.params.footprint || part.params.pins.some((p) => !p.pad))
    throw new Error("Assign a physical footprint first.");
  if (![x, y, rot].every(Number.isFinite)) throw new Error("Placement coordinates must be finite.");
  return {
    ...graph,
    nodes: {
      ...graph.nodes,
      [id]: { ...part.node, inputs: { ...part.node.inputs, placement: { x, y, rot, side } } },
    },
  };
}
