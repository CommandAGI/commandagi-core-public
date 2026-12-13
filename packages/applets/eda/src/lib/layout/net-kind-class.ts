/**
 * A NET'S KIND AS A CLASS OF ITS KIND — the layout panel's kind chips (noisy, sensitive …), its criticality and its
 * current, written into the board as `<netclass>` elements. A net joins ONE class per kind (`Noisy`, `Sensitive` …),
 * never a class named after the net: a class per net repeats one rule many times, one class per kind is how KiCad
 * boards are set up and keeps the file short (decided 2026-10-24). A net is in at most one such class; when its kind
 * changes it leaves the old class (which goes with its last net) and joins the new one. A net of kind `signal` is in
 * no class unless it has a criticality of its own (then `Signal` holds it).
 *
 * The criticality and the current belong to the class, so they are the kind's, for every net in it.
 *
 * PURE: a graph in, a new graph out.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { constraintModel, removeConstraint, setConstraint, type NetClass, type NetKind } from "./constraints";

/** The class name of a kind: `noisy` → `Noisy`. */
export const kindClassName = (kind: NetKind): string => kind[0]!.toUpperCase() + kind.slice(1);

const KINDS: readonly NetKind[] = ["signal", "power", "ground", "noisy", "sensitive", "highspeed"];
/** The class of a kind that holds the net by its own name, or undefined. */
function kindClassOf(classes: readonly NetClass[], net: string): NetClass | undefined {
  return classes.find((c) => KINDS.some((k) => c.name === kindClassName(k) && c.kind === k) && c.nets.includes(net));
}

export interface NetKindChange { kind?: NetKind; criticality?: number; current?: number }

/** The board with the net's kind, criticality or current set as its kind's class says. */
export function withNetKindRule(graph: OpGraph, net: string, change: NetKindChange): OpGraph {
  const classes = constraintModel(graph).netClasses;
  const old = kindClassOf(classes, net);
  const kind: NetKind = change.kind ?? old?.kind ?? "signal";
  let next = graph;
  // Leave the old class when the kind changes (or the net goes back to a plain signal): the class goes with its last net.
  if (old && old.kind !== kind) {
    const rest = old.nets.filter((n) => n !== net);
    next = rest.length ? setConstraint(next, { ...old, nets: rest }) : removeConstraint(next, "netclass", old.name);
  }
  const wantsClass = kind !== "signal" || change.criticality !== undefined || change.current !== undefined || old?.kind === "signal";
  if (!wantsClass) return next;
  const name = kindClassName(kind);
  const own = constraintModel(next).netClasses.find((c) => c.name === name);
  const nets = own?.nets.includes(net) ? own.nets : [...(own?.nets ?? []), net];
  const { criticality, current } = change;
  return setConstraint(next, {
    ...(own ?? { constraint: "netclass", name }),
    kind,
    nets,
    ...(criticality !== undefined ? { criticality } : {}),
    ...(current !== undefined ? { current } : {}),
  } as NetClass);
}
