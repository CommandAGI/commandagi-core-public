/**
 * A ROUTED BOARD AS CODE: what `scripts/workbench/route-board.mts` writes beside a circuit (`<x>.circuit.ts`) after
 * Freerouting routed it. KiCad's routed `.kicad_pcb` holds the parts and the copper; it does not hold the layout's
 * constraints, so the board as code takes them from the circuit, which is their source (the SDK's `constraint()`):
 *
 * - every constraint the circuit's board declares (`<netclass>`, `<keepout>`, `<diffpair>` …), as it declares it;
 * - each of the routing's own net classes (`routing`: what the router was told) whose name the circuit does not declare.
 *
 * The keep-outs went to the router as KiCad rule areas (`withKeepouts`); they are taken out of the routed board here,
 * so the board as code states each one once, as its `<keepout>`. KiCad's file carries each part's fields (maker, MPN,
 * offers …) on its footprint; the circuit states them, so they are the schematic's (`FOOTPRINT_FIELDS`), not the
 * library's: two parts on one footprint with other fields share one library footprint.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { literals } from "@commandagi/document/graph";
import { boardNode, FOOTPRINT_FIELDS, readNets, readParts } from "../../model/circuit";
import { circuitToCode } from "../../model/circuit-code";
import type { CodeDeps } from "../../model/code-document";
import { importCircuitFile } from "../../model/files";
import { parse, serialize, type SList, type SNode } from "../core/sexpr";
import { fieldsOf } from "../model/kicad-forms";
import { readConstraints, type Constraint, type NetClass } from "./constraints";

const head = (n: unknown) => {
  const l = n as SList;
  return l?.kind === "list" && l.items[0]?.kind === "atom" ? l.items[0].v : "";
};

/** A `.kicad_pcb`'s text without its rule areas (each `zone` that holds `keepout`). */
export function withoutRuleAreas(pcbText: string): string {
  const tree = parse(pcbText);
  const before = tree.items.length;
  tree.items = tree.items.filter((item) => !(head(item) === "zone" && (item as SList).items.some((x) => head(x) === "keepout")));
  return tree.items.length === before ? pcbText : serialize(tree);
}

/** The board's constraints: the circuit's, then each routing class the circuit does not name. */
export function routedConstraints(circuit: OpGraph, routing: readonly NetClass[]): Constraint[] {
  const declared = readConstraints(circuit);
  const named = new Set(declared.filter((c): c is NetClass => c.constraint === "netclass").map((c) => c.name));
  return [...declared, ...routing.filter((c) => !named.has(c.name))];
}

/**
 * The files of the board as code (`<stem>.pcb.tsx`, `<stem>.pretty/…`, and the netlist sheet the check reads it
 * against) from a routed `.kicad_pcb` and the circuit it was routed from; or why they cannot be written.
 */
export async function routedBoardCode(
  routedPcb: string,
  stem: string,
  circuit: OpGraph,
  routing: readonly NetClass[],
  deps: CodeDeps,
): Promise<{ kind: "ok"; files: { path: string; text: string }[] } | { kind: "refused"; reason: string }> {
  const doc = await importCircuitFile(new TextEncoder().encode(withoutRuleAreas(routedPcb)), `${stem}.kicad_pcb`);
  const board = boardNode(doc);
  if (!board) return { kind: "refused", reason: "the routed board has no board" };
  const stated = new Map(readParts(circuit).map((p) => [p.params.ref, new Set(fieldsOf(literals(p.node).foreign as SNode[] | undefined).keys())]));
  for (const part of readParts(doc)) {
    const own = stated.get(part.params.ref);
    if (!own) continue;
    const given = [...fieldsOf(literals(part.node).foreign as SNode[] | undefined)].filter(([name]) => !own.has(name));
    doc.nodes[part.node.id] = { ...part.node, meta: { ...(part.node.meta ?? {}), [FOOTPRINT_FIELDS]: Object.fromEntries(given) } };
  }
  // KiCad names a pin on no net for itself (`unconnected-(J1-IO4-Pad8)`); the circuit leaves it open, so the board
  // gives that name no code.
  const named = new Set(readNets(circuit).map((n) => n.name));
  for (const net of readNets(doc)) if (!named.has(net.name) && /^(unconnected|Net)-\(/.test(net.name)) delete doc.nodes[net.node.id];
  const constraints = routedConstraints(circuit, routing);
  doc.nodes[board.id] = { ...board, inputs: { ...board.inputs, ...(constraints.length ? { constraints } : {}) } };
  return circuitToCode(doc, stem, deps);
}
