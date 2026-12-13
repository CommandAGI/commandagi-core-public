/** Explicit ideal parts for blank-sheet authoring. Values and connectivity remain native graph data. */
import { wireOf, type OpGraph } from "@commandagi/document/graph";
import {
  partTypeFor,
  readParts,
  documentNetlist,
  type EdaPin,
  type EdaPartParams,
} from "../circuit";
import { importSymbolArtwork } from "./symbol-artwork";
import { placeSymbolUnit } from "./commands";
import { isPlacementType, placementParams, readPlacements } from "./sheet";
import { partIndex } from "./bind";
import { snapPointToSheetGrid } from "@commandagi/app-draw/schematic";
import type { LibSymbol, LibGraphic } from "../../lib/model/sch-doc";
import { checkCircuit } from "./erc";
import { circuitFromNetlist } from "../../lib/engine/netlist-circuit";
import { operatingPoint } from "../../lib/engine/analysis";

export const IDEAL_PARTS = ["R", "C", "L", "V", "I", "GND"] as const;
export type IdealPart = (typeof IDEAL_PARTS)[number];
const defaults = { R: "1k", C: "100n", L: "1m", V: "5", I: "1m", GND: "GND" };

export function addIdealPart(graph: OpGraph, kind: IdealPart) {
  const prefix = kind === "GND" ? "#PWR" : kind;
  const existing = new Set(readParts(graph).map((p) => p.params.ref));
  let n = 1;
  while (existing.has(`${prefix}${n}`) || graph.nodes[`${prefix}${n}`]) n++;
  const id = `${prefix}${n}`;
  const symbol = idealSymbol(kind);
  const params: EdaPartParams = {
    ref: id,
    value: defaults[kind],
    symbol: `Ideal:${kind}`,
    pins: symbol.pins,
    units: 1,
    ...(kind === "GND" ? { powerSymbol: true } : {}),
    symbolArtwork: symbol.symbolArtwork,
  };
  const next = {
    ...graph,
    nodes: {
      ...graph.nodes,
      [id]: {
        id,
        type: partTypeFor(symbol.pins),
        label: id,
        inputs: params as unknown as Record<string, unknown>,
      },
    },
  };
  return { graph: next, part: id };
}

/**
 * A part that names an ideal symbol (`Ideal:R`, as a schematic in code does) gets its pins' drawing and its body from
 * this library, as one added here has them. The file names the symbol; the editor draws it.
 */
export function resolveIdealSymbols(graph: OpGraph): OpGraph {
  let nodes: OpGraph["nodes"] | null = null;
  for (const part of readParts(graph)) {
    const kind = /^Ideal:(.+)$/.exec(part.params.symbol ?? "")?.[1] as IdealPart | undefined;
    if (!kind || !IDEAL_PARTS.includes(kind) || part.params.symbolArtwork) continue;
    const symbol = idealSymbol(kind);
    const pins = part.params.pins.map((pin) => ({ ...pin, sym: pin.sym ?? symbol.pins.find((p) => p.number === pin.number)?.sym }));
    nodes ??= { ...graph.nodes };
    nodes[part.node.id] = { ...part.node, inputs: { ...part.node.inputs, pins, symbolArtwork: symbol.symbolArtwork } };
  }
  return nodes ? { ...graph, nodes } : graph;
}

function idealSymbol(kind: IdealPart): { pins: EdaPin[]; symbolArtwork: EdaPartParams["symbolArtwork"] } {
  const pins: EdaPin[] = (kind === "GND" ? [1] : [1, 2]).map((pin) => ({
    id: `p${pin}`,
    number: String(pin),
    sym: {
      unit: 1,
      style: 1,
      at: { x: pin === 1 ? -2.54 : 2.54, y: 0 },
      rot: pin === 1 ? 180 : 0,
      length: 2.54,
      type: "passive",
    },
  }));
  const body = (graphic: Omit<LibGraphic, "unit" | "style">) =>
    ({ ...graphic, unit: 1, style: 1 }) as LibGraphic;
  const line = (pts: { x: number; y: number }[]) =>
    body({ kind: "poly", pts, fill: "none" } as LibGraphic);
  const graphics: LibGraphic[] =
    kind === "R"
      ? [
          body({
            kind: "rect",
            a: { x: -2.54, y: -1.27 },
            b: { x: 2.54, y: 1.27 },
            fill: "none",
          } as LibGraphic),
        ]
      : kind === "C"
        ? [
            line([
              { x: -2.54, y: 0 },
              { x: -1.27, y: 0 },
            ]),
            line([
              { x: 1.27, y: 0 },
              { x: 2.54, y: 0 },
            ]),
            line([
              { x: -1.27, y: -2.54 },
              { x: -1.27, y: 2.54 },
            ]),
            line([
              { x: 1.27, y: -2.54 },
              { x: 1.27, y: 2.54 },
            ]),
          ]
        : kind === "GND"
          ? [
              line([
                { x: -2.54, y: 0 },
                { x: 0, y: 0 },
                { x: 0, y: -1.27 },
              ]),
              line([
                { x: -2.54, y: -1.27 },
                { x: 2.54, y: -1.27 },
              ]),
              line([
                { x: -1.27, y: -2.54 },
                { x: 1.27, y: -2.54 },
              ]),
            ]
          : kind === "L"
            ? Array.from({ length: 4 }, (_, i) => {
                const x = -2.54 + i * 1.27;
                return body({
                  kind: "arc",
                  start: { x, y: 0 },
                  mid: { x: x + 0.635, y: 0.635 },
                  end: { x: x + 1.27, y: 0 },
                } as LibGraphic);
              })
            : [
                body({
                  kind: "circle",
                  center: { x: 0, y: 0 },
                  radius: 2.54,
                  fill: "none",
                } as LibGraphic),
                ...(kind === "V"
                  ? [
                      line([
                        { x: -1.6, y: 0 },
                        { x: -0.6, y: 0 },
                      ]),
                      line([
                        { x: -1.1, y: -0.5 },
                        { x: -1.1, y: 0.5 },
                      ]),
                      line([
                        { x: 0.6, y: 0 },
                        { x: 1.6, y: 0 },
                      ]),
                    ]
                  : [
                      line([
                        { x: -1.5, y: 0 },
                        { x: 1.5, y: 0 },
                      ]),
                      line([
                        { x: 0.7, y: 0.6 },
                        { x: 1.5, y: 0 },
                        { x: 0.7, y: -0.6 },
                      ]),
                    ]),
              ];
  return {
    pins,
    symbolArtwork: importSymbolArtwork({
      id: `Ideal:${kind}`,
      graphics,
      pins: [],
      powerSymbol: kind === "GND",
    } as unknown as LibSymbol),
  };
}

export function editPartValue(graph: OpGraph, id: string, value: string): OpGraph {
  const part = readParts(graph).find((p) => p.node.id === id);
  if (!part) throw new Error("Select a component first.");
  if (!value.trim()) throw new Error("A component value cannot be empty.");
  if (part.params.powerSymbol) throw new Error("Use a net label to name a net.");
  return {
    ...graph,
    nodes: {
      ...graph.nodes,
      [id]: { ...part.node, inputs: { ...part.node.inputs, value: value.trim() } },
    },
  };
}

/**
 * Moving, turning or mirroring a symbol retains pin bindings. Reject states that would make electrical picking
 * ambiguous. `mirror` is `""` (none), `"x"` — left to right — or `"y"` (top to bottom), as a `.kicad_sch` spells it;
 * the mirrors move every pin, so the placement goes back through `placeSymbolUnit` before it is written.
 */
export function moveSheetSymbol(
  graph: OpGraph,
  id: string,
  at: { x: number; y: number },
  rot?: number,
  mirror?: string,
): OpGraph {
  const node = graph.nodes[id];
  if (!node || !isPlacementType(node.type)) throw new Error("Select a placed symbol first.");
  const params = placementParams(node);
  const nextParams = { ...params, at: snapPointToSheetGrid(at), rot: rot ?? params.rot, mirror: mirror ?? params.mirror };
  if (![0, 90, 180, 270].includes(nextParams.rot)) throw new Error("Use a quarter-turn rotation.");
  if (!["", "x", "y"].includes(nextParams.mirror)) throw new Error('A symbol is mirrored in x, in y, or not at all.');
  const without = { ...graph, nodes: { ...graph.nodes } };
  delete without.nodes[id];
  const part = wireOf(node, "part")?.node;
  if (!part) throw new Error("The symbol has no component binding.");
  const validation = placeSymbolUnit(without, { ...nextParams, part });
  if (validation.kind === "refused") throw new Error(validation.detail);
  return {
    ...graph,
    nodes: {
      ...graph.nodes,
      [id]: { ...node, inputs: { ...node.inputs, at: nextParams.at, rot: nextParams.rot, mirror: nextParams.mirror } },
    },
  };
}

export function simulateSheet(graph: OpGraph) {
  const netlist = documentNetlist(graph);
  if (!netlist.components.length) throw new Error("Place and wire components before simulation.");
  const checks = checkCircuit(graph);
  if (checks.length) throw new Error(checks.map((c) => c.message).join("\n"));
  const circuit = circuitFromNetlist(netlist);
  if (circuit.unsupported.length)
    throw new Error(circuit.unsupported.map((c) => `${c.ref}: ${c.reason}`).join("\n"));
  const result = operatingPoint(circuit);
  return {
    method: result.method,
    voltages: [...circuit.nodeIndex].map(([name, index]) => ({
      name,
      volts: index < 0 ? 0 : result.x[index]!,
    })),
  };
}
