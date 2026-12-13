// A synthetic library in the drive (`__fixtures__/opamps.kicad_sym`: a dual op-amp whose rails are common to both
// units, and a small resistor), and the sheet the code-form tests build from it with the sheet's own gestures.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { OpGraph } from "@commandagi/document/graph";
import { addLibraryPart, readSymbolLibrary, resolveLibrarySymbols } from "./library-authoring";
import { placeSymbolUnit } from "./commands";
import { sheetHost } from "./host";
import { pinPoint, readPlacements } from "./sheet";
import { partIndex } from "./bind";

export const LIBRARY = readFileSync(new URL("../__fixtures__/opamps.kicad_sym", import.meta.url), "utf8");
export const SYMBOLS = readSymbolLibrary(LIBRARY);
/** The library as the circuit's file names it. */
export const withLibrary = (g: OpGraph) => resolveLibrarySymbols(g, new Map([["opamps.kicad_sym", SYMBOLS]]));

export const placementOf = (g: OpGraph, ref: string, unit: number) =>
  readPlacements(g, partIndex(g)).find((p) => p.part?.params.ref === ref && p.params.unit === unit)!;
export const pinOf = (g: OpGraph, ref: string, unit: number, number: string) => {
  const p = placementOf(g, ref, unit);
  return pinPoint(p.pins.find((x) => x.number === number)!.sym!, p.params);
};
const ok = (r: { kind: string; graph?: OpGraph }) => {
  if (r.kind !== "ok") assert.fail(JSON.stringify(r));
  return r.graph!;
};

/** A dual op-amp from the drive's library with both units placed, and a library resistor wired between them. */
export function buffer(g: OpGraph): OpGraph {
  let a = addLibraryPart(g, SYMBOLS.get("OPAMP_DUAL")!, "opamps", 1, "opamps.kicad_sym");
  g = ok(placeSymbolUnit(a.graph, { part: a.part, unit: 1, at: { x: 50.8, y: 50.8 } }));
  g = ok(placeSymbolUnit(g, { part: a.part, unit: 2, at: { x: 101.6, y: 50.8 } }));
  a = addLibraryPart(g, SYMBOLS.get("R_Small")!, "opamps", 1, "opamps.kicad_sym");
  g = ok(placeSymbolUnit(a.graph, { part: a.part, at: { x: 76.2, y: 76.2 } }));
  const state = { graph: g };
  const host = sheetHost({ graph: () => state.graph, commit: (x) => void (state.graph = x), pendingSymbol: () => null });
  assert.equal(host.connect(pinOf(g, "U1", 1, "1"), pinOf(g, "R1", 1, "1")).kind, "ok");
  assert.equal(host.connect(pinOf(state.graph, "R1", 1, "2"), pinOf(state.graph, "U1", 2, "5")).kind, "ok");
  return state.graph;
}

/** A code part, as a schematic declares one: the graph's `code` node. */
export const CODE_PART: OpGraph = {
  id: "x",
  nodes: { divider: { id: "divider", type: "code", label: "Divider.sch.tsx", inputs: { source: "Divider.sch.tsx", scale: 2 } } },
};
