/**
 * An assembly house's rules (setting `eda.assemblyHouse`, `@commandagi/world/assembly-house.js`) applied to a circuit's
 * parts: the part picker and the placer refuse a part outside them, with the reason, and a board check lists what a
 * board already holds that the rules refuse (docs/eda-board-rules.md § assembly-house rules).
 */
import type { OpGraph } from "@commandagi/document/graph";
import { partRefusals, type AssemblyRules } from "@commandagi/world/assembly-house.js";
import { fieldsOf } from "../lib/model/kicad-forms";
import { readParts } from "./circuit";

/** The part number a part states for LCSC (JLCPCB's parts house): its `LCSC Part` field. */
export const LCSC_FIELD = "LCSC Part";

/** What the rules read of each bought part of the circuit: its reference, its LCSC number and its footprint's name. */
export function assemblyParts(graph: OpGraph) {
  return readParts(graph)
    .filter((p) => !p.params.powerSymbol)
    .map((p) => ({
      ref: p.params.ref,
      lcsc: fieldsOf(p.params.foreign).get(LCSC_FIELD),
      package: p.params.footprint,
    }));
}

/**
 * `change` applied to the circuit, refused when it leaves part `ref` outside the rules. The reasons are the error's
 * message, so the picker, the tool and the agent all say why. A part already outside the rules can still be edited
 * toward them: only the reasons the edit adds are refused.
 */
export function guardedByAssembly(graph: OpGraph, rules: AssemblyRules | null | undefined, ref: string, change: (g: OpGraph) => OpGraph): OpGraph {
  const next = change(graph);
  if (!rules) return next;
  const now = assemblyParts(next).find((p) => p.ref === ref);
  if (!now) return next;
  const was = new Set(partRefusals(rules, assemblyParts(graph).find((p) => p.ref === ref) ?? { ref }));
  const added = partRefusals(rules, now).filter((r) => !was.has(r));
  if (added.length) throw new Error(added.join("; "));
  return next;
}
