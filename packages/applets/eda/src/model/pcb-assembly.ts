/** Electrical assembly relations live beside the mechanical mates in the ordinary 3D document. */
import {
  newAssemblyDocument,
  addExternalPart,
  setComponentPlacement,
} from "@commandagi/3d-core/assembly";
import { removeFeature } from "@commandagi/3d-core/document";
import type {
  ThreeDDocument,
  Placement,
  AssemblyElectricalTerminal,
} from "@commandagi/3d-core/types";
import { isBoardCodeFormat, linkedModelFormat } from "@commandagi/3d-core/linked-assets";
import { documentNetlist, readParts } from "./circuit";
import { resolveRelative } from "./files";
import { openCodeDocument, type CodeDeps } from "./code-document";
import type { EdaDocument } from "./package";
import type { Netlist } from "../lib/model/types";
import { isGroundNet } from "../lib/engine/ground";
import { runNetlistErc } from "../lib/engine/erc";
import { circuitFromNetlist } from "../lib/engine/netlist-circuit";
import { operatingPoint } from "../lib/engine/analysis";

export function newPcbAssembly(name = "Assembly"): ThreeDDocument {
  const document = newAssemblyDocument(name);
  return { ...document, assembly: { ...document.assembly!, electrical: { connections: [] } } };
}
export function addAssemblyBoard(
  doc: ThreeDDocument,
  path: string,
  name?: string,
  placement?: Placement,
): ThreeDDocument {
  const format = linkedModelFormat({ fileName: path });
  if (!isBoardCodeFormat(format))
    throw new Error("Choose a board file (.pcb.tsx, .pcb.jsx, .pcb.py or .pcb.rs).");
  const stem = path
    .split("/")
    .pop()!
    .replace(/\.pcb\.(tsx|jsx|py|rs)$/i, "");
  const used = new Set(Object.values(doc.features).map((feature) => feature.name));
  let label = name ?? stem;
  let index = 2;
  while (used.has(label)) label = `${name ?? stem} ${index++}`;
  const added = addExternalPart(doc, { fileName: path, name: label, placement });
  const feature = { ...added.feature, path, importer: format };
  return { ...added.doc, features: { ...added.doc.features, [feature.id]: feature } };
}
export function removeAssemblyBoard(doc: ThreeDDocument, id: string): ThreeDDocument {
  const next = removeFeature(doc, id);
  return {
    ...next,
    assembly: {
      ...next.assembly!,
      electrical: {
        connections: (doc.assembly?.electrical?.connections ?? []).filter(
          (c) => c.from.component !== id && c.to.component !== id,
        ),
      },
    },
  };
}
export function setBoardPlacement(
  doc: ThreeDDocument,
  id: string,
  placement: Placement,
): ThreeDDocument {
  if (
    ![...placement.position, ...placement.quaternion, placement.scale].every(Number.isFinite) ||
    placement.scale <= 0
  )
    throw new Error("Board placement must contain finite coordinates and a positive scale.");
  const norm = Math.hypot(...placement.quaternion);
  if (Math.abs(norm - 1) > 1e-6) throw new Error("Board orientation must be a unit quaternion.");
  return setComponentPlacement(doc, id, placement);
}
const terminalKey = (p: AssemblyElectricalTerminal) => JSON.stringify([p.component, p.ref, p.pin]);
export function connectAssemblyPins(
  doc: ThreeDDocument,
  from: AssemblyElectricalTerminal,
  to: AssemblyElectricalTerminal,
): ThreeDDocument {
  if (from.component === to.component)
    throw new Error("An assembly cable must connect two different boards.");
  for (const p of [from, to])
    if (doc.features[p.component]?.type !== "externalPart" || !p.ref || !p.pin)
      throw new Error("Choose both board terminals.");
  const connections = doc.assembly?.electrical?.connections ?? [];
  const a = terminalKey(from),
    b = terminalKey(to);
  if (
    connections.some(
      (c) =>
        (terminalKey(c.from) === a && terminalKey(c.to) === b) ||
        (terminalKey(c.from) === b && terminalKey(c.to) === a),
    )
  )
    throw new Error("These terminals are already connected.");
  return {
    ...doc,
    assembly: { ...doc.assembly!, electrical: { connections: [...connections, { from, to }] } },
  };
}
export function removeAssemblyConnection(doc: ThreeDDocument, index: number): ThreeDDocument {
  return {
    ...doc,
    assembly: {
      ...doc.assembly!,
      electrical: {
        connections: (doc.assembly?.electrical?.connections ?? []).filter((_, i) => i !== index),
      },
    },
  };
}
/** Each board the assembly places (a board in code, run with the schematic it names), by its component's id. */
export async function resolveAssemblyBoards(
  doc: ThreeDDocument,
  read: (path: string) => Promise<ArrayBuffer | null>,
  run: CodeDeps["run"],
): Promise<Map<string, EdaDocument>> {
  const boards = new Map<string, EdaDocument>();
  const text = async (path: string) => {
    const bytes = await read(path);
    return bytes ? new TextDecoder().decode(bytes) : null;
  };
  for (const feature of Object.values(doc.features)) {
    if (feature.type !== "externalPart" || feature.suppressed) continue;
    const path = feature.path ?? feature.fileName;
    if (!path || !isBoardCodeFormat(linkedModelFormat({ fileName: path }))) continue;
    const own = await text(path);
    if (own == null) throw new Error(`Cannot read board ${path}.`);
    const opened = await openCodeDocument(path.split("/").pop()!, own, { read: (relative) => text(resolveRelative(path, relative)), run });
    boards.set(feature.id, opened.graph);
  }
  return boards;
}

/** Board-local names never join boards. Only a saved cable merges their nets. */
export function assemblyNetlist(doc: ThreeDDocument, boards: Map<string, EdaDocument>): Netlist {
  if (!boards.size) throw new Error("Add at least one circuit board.");
  const nets: Netlist["nets"] = [];
  const components: Netlist["components"] = [];
  const endpoints = new Map<string, number>();
  const parent: number[] = [];
  let ground: number | undefined;
  const namedRef = (id: string, ref: string) => `${ref}__${id}`;
  for (const [id, board] of boards) {
    if (doc.features[id]?.type !== "externalPart")
      throw new Error(`Board ${id} is not an assembly component.`);
    const nl = documentNetlist(board);
    const powers = new Set(
      readParts(board)
        .filter((p) => p.params.powerSymbol)
        .map((p) => p.params.ref),
    );
    components.push(
      ...nl.components
        .filter((c) => !powers.has(c.ref))
        .map((c) => ({ ...c, ref: namedRef(id, c.ref) })),
    );
    for (const net of nl.nets) {
      const index = nets.length;
      parent.push(index);
      if (ground === undefined && isGroundNet(net.name)) ground = index;
      nets.push({
        ...net,
        name: `${id}/${net.name}`,
        code: index + 1,
        nodes: net.nodes.map((n) => ({ ...n, ref: namedRef(id, n.ref) })),
      });
      for (const node of net.nodes) {
        const key = terminalKey({ component: id, ref: node.ref, pin: node.pin });
        if (endpoints.has(key))
          throw new Error(`Ambiguous pin ${node.ref}.${node.pin} on board ${id}.`);
        endpoints.set(key, index);
      }
    }
  }
  const root = (i: number): number => (parent[i] === i ? i : (parent[i] = root(parent[i]!)));
  for (const connection of doc.assembly?.electrical?.connections ?? []) {
    const a = endpoints.get(terminalKey(connection.from)),
      b = endpoints.get(terminalKey(connection.to));
    if (a === undefined || b === undefined)
      throw new Error(`Cable names a missing or unconnected pin: ${JSON.stringify(connection)}.`);
    parent[root(b)] = root(a);
  }
  const merged = new Map<number, Netlist["nets"][number]>();
  for (const [i, net] of nets.entries()) {
    const key = root(i),
      existing = merged.get(key);
    if (existing) existing.nodes.push(...net.nodes);
    else merged.set(key, { ...net, nodes: [...net.nodes] });
  }
  if (ground !== undefined) merged.get(root(ground))!.name = "0";
  return { components, nets: [...merged.values()] };
}
export function checkAssembly(doc: ThreeDDocument, boards: Map<string, EdaDocument>): string[] {
  try {
    return runNetlistErc(assemblyNetlist(doc, boards)).map((issue) => issue.message);
  } catch (error) {
    return [error instanceof Error ? error.message : String(error)];
  }
}
export function simulateAssembly(doc: ThreeDDocument, boards: Map<string, EdaDocument>) {
  const checks = checkAssembly(doc, boards);
  if (checks.length) throw new Error(checks.join("\n"));
  const netlist = assemblyNetlist(doc, boards);
  const grounded = netlist.nets.findIndex((n) => n.name === "0");
  if (grounded < 0) throw new Error("The assembly needs an explicit ground reference.");
  const reached = new Set([grounded]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const component of netlist.components) {
      const attached = netlist.nets.flatMap((net, index) =>
        net.nodes.some((pin) => pin.ref === component.ref) ? [index] : [],
      );
      if (attached.some((index) => reached.has(index)))
        for (const index of attached) {
          if (!reached.has(index)) {
            reached.add(index);
            changed = true;
          }
        }
    }
  }
  if (reached.size !== netlist.nets.length)
    throw new Error(
      "Some board nets are electrically isolated from the assembly reference. Connect their return paths explicitly.",
    );
  const circuit = circuitFromNetlist(netlist);
  if (circuit.unsupported.length)
    throw new Error(circuit.unsupported.map((c) => `${c.ref}: ${c.reason}`).join("\n"));
  const result = operatingPoint(circuit);
  return {
    voltages: [...circuit.nodeIndex].map(([name, index]) => ({
      name,
      volts: index < 0 ? 0 : result.x[index]!,
    })),
  };
}
