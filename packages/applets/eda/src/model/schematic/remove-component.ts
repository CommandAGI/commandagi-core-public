import { wiresOf, type OpGraph } from "@commandagi/document/graph";
import { CONDUCTOR_NODE_TYPE, NET_NODE_TYPE, readParts, readConductors } from "../circuit";

/** Remove a native component and the drawing/copper that depends on its terminals as one undoable edit. */
export function removeSheetComponent(graph: OpGraph, id: string): OpGraph {
  const part = readParts(graph).find((p) => p.node.id === id);
  if (!part) throw new Error("Select a component first.");
  if (Object.values(graph.nodes).some((node) => node.type === NET_NODE_TYPE))
    throw new Error("Delete imported netlist components in their source schematic.");
  const removed = new Set([id]);
  const conductors = new Map(readConductors(graph).map((c) => [c.node.id, c.params]));
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of Object.values(graph.nodes)) {
      const conductor = conductors.get(node.id);
      if (removed.has(node.id)) {
        if (conductor && conductor.kind !== "via") {
          for (const terminal of conductor.terminals ?? []) {
            const target =
              "via" in terminal ? terminal.via : "run" in terminal ? terminal.run : null;
            if (target && conductors.has(target) && !removed.has(target)) {
              removed.add(target);
              changed = true;
            }
          }
        }
        continue;
      }
      const terminals = conductor && conductor.kind !== "via" ? (conductor.terminals ?? []) : [];
      const attached = terminals.some((t) =>
        "ref" in t
          ? t.ref === part.params.ref
          : "run" in t
            ? removed.has(t.run)
            : removed.has(t.via),
      );
      if (attached || wiresOf(node).some(({ wire }) => removed.has(wire.node))) {
        if (!node.type.startsWith("sch.") && node.type !== CONDUCTOR_NODE_TYPE)
          throw new Error(`Remove ${node.id}, which depends on this component, first.`);
        removed.add(node.id);
        changed = true;
      }
    }
  }
  return {
    ...graph,
    nodes: Object.fromEntries(Object.entries(graph.nodes).filter(([key]) => !removed.has(key))),
    ...(graph.outputs ? { outputs: graph.outputs.filter((key) => !removed.has(key)) } : {}),
  };
}
