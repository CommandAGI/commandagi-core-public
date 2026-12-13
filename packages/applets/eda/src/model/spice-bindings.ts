/** Author native package bindings through the same exact mapping the circuit converter consumes. */
import type { SpiceLibrary } from "../lib/engine/spice-model";
import { flattenSubcircuits } from "../lib/engine/subcircuit";
import type { SpiceInstanceBinding } from "../lib/model/types";
import { documentNetlist, readParts } from "./circuit";
import type { OpGraph } from "@commandagi/document/graph/types";

import { literals } from "@commandagi/document/graph";
export function bindSpiceInstances(
  graph: OpGraph,
  partId: string,
  instances: unknown,
  library?: SpiceLibrary,
): OpGraph {
  const parts = readParts(graph);
  const part = parts.find((p) => p.node.id === partId);
  if (!part)
    throw new Error(`No native part has id "${partId}"; choose a partId from sch_netlist.`);
  if (parts.filter((p) => p.params.ref === part.params.ref).length !== 1)
    throw new Error(`Reference "${part.params.ref}" is ambiguous in this document.`);
  if (!Array.isArray(instances))
    throw new Error("instances must be an array; [] removes the binding.");
  const params: Record<string, any> = { ...part.node.inputs };
  if (instances.length === 0) delete params.spiceInstances;
  else {
    if (!library) throw new Error("A readable SPICE library is required to validate a binding.");
    const pins = new Set(part.params.pins.map((p) => p.id));
    if (pins.size !== part.params.pins.length)
      throw new Error("The part has ambiguous native pin IDs.");
    for (const instance of instances) {
      if (
        !instance ||
        !instance.terminals ||
        typeof instance.terminals !== "object" ||
        Array.isArray(instance.terminals)
      )
        throw new Error("Every instance needs a formal-to-native-pin-ID terminals map.");
      for (const id of Object.values(instance.terminals))
        if (typeof id !== "string" || !pins.has(id))
          throw new Error(
            `Unknown native pin ID "${String(id)}" on ${part.params.ref}; pin numbers are not pin IDs.`,
          );
    }
    params.spiceInstances = structuredClone(instances) as SpiceInstanceBinding[];
  }
  const next = { ...graph, nodes: { ...graph.nodes, [partId]: { ...part.node, inputs: params } } };
  if (instances.length) {
    const flat = flattenSubcircuits(documentNetlist(next), library!);
    const refusal = flat.refusals.find((r) => r.ref === part.params.ref);
    if (refusal) throw new Error(refusal.reason);
    if (flat.instances.filter((i) => i.ref === part.params.ref).length !== instances.length)
      throw new Error("The declared package instances did not all expand; no binding was saved.");
  }
  return next;
}

/** Attached-text ngspice/export does not consume native package bindings. Never simulate a silently
 * different package there; the canonical board converter consumes the declaration and library. */
export function attachedSpiceRefusal(graph: OpGraph | null | undefined): string | undefined {
  const declared = graph
    ? readParts(graph).filter((p) => p.params.spiceInstances !== undefined)
    : [];
  return declared.length
    ? `The attached schematic SPICE path does not consume native vendor bindings (${declared.map((p) => p.params.ref).join(", ")}). Use eda_simulate_board with the intended spiceLibraryFileId, or explicitly remove those bindings first.`
    : undefined;
}
