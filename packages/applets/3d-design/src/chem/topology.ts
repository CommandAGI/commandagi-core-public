/**
 * WHAT A MOLECULE IS MADE OF — the perception the chemistry stage graph is built from.
 *
 * `bio/structures.ts` hands `bio/body-stage-graph.ts` a list of 117 named things and the body graph turns
 * them into groups, producers and stages. A molecule has no such list, and it does not need one: its parts
 * are already written down in the document, in its bond table. This module reads them out.
 *
 * NOTHING HERE IS INVENTED CHEMISTRY. Every decision below is either a graph property of the bond table
 * (connectivity, cycle membership, degree) or a read of `sim/forcefield.ts`'s `perceive()` — the SAME
 * topology perception the molecular-dynamics solver parameterises itself from, whose atom types come from
 * the published OPLS-AA distribution and whose consequences are measured in `sim/FORCEFIELD.md`. There is
 * no SMARTS table here, no element electronegativities, no bond-energy table, and no number that was
 * chosen to make an example come out nicely.
 *
 * ── THE DECOMPOSITION, AND WHY IT IS THE MOLECULE'S REAL STRUCTURE ──────────────────────────────────
 *
 * Three rungs, each a strict PARTITION of the atoms, each refining the one above:
 *
 *   whole      one object per molecule feature in the document.
 *   component  the connected components of the bond graph. Two atoms in different components are not
 *              joined by any chemistry at all — this is the rung at which a salt is two ions, a solvated
 *              solute is solute + solvent, and a dot-separated SMILES is the several species it names.
 *   fragment   a component cut at its ROTATABLE bonds. What survives a cut is a unit with no internal
 *              conformational freedom: its atoms' relative positions are fixed up to bond stretches and
 *              angle bends, so it is the thing that actually MOVES as one when a molecule changes shape.
 *
 * Partition is the load-bearing property and it is why rings and functional groups are NOT rungs here,
 * however genuine they are as sub-objects. A ring system does not cover the acyclic atoms and a functional
 * group overlaps its neighbours; making either a bundle member would put some atoms in the scene twice and
 * leave others in no member at all, and every count downstream — atoms, cost, the members a stage governs
 * — would then be quietly wrong. They are carried instead as facts ON the part that contains them
 * ({@link ChemPart.rings}, {@link ChemPart.aromaticRings}), where they can be read without being
 * double-counted.
 *
 * ── WHAT MAKES A BOND ROTATABLE, AND WHERE EACH CLAUSE COMES FROM ───────────────────────────────────
 *
 * A bond is rotatable when all four hold ({@link BondFacts}):
 *
 *   1. its order is single           — a double or aromatic bond has no torsional freedom to speak of;
 *                                      `sim/FORCEFIELD.md` §2 measures ethene's C=C twist at 55.9 kcal/mol
 *                                      against ethane's 2.94, an 18× separation the field produces itself.
 *   2. it is not in a ring           — cycle membership, computed exactly as "not a bridge". Rotating a
 *                                      ring bond does not separate the molecule into two pieces at all.
 *   3. neither end is terminal       — a bond whose end has one heavy neighbour turns that end's own
 *                                      substituents about their own axis and moves nothing relative to
 *                                      anything else. (This is also why toluene's methyl barrier is
 *                                      ~0.04 kcal/mol and cancels exactly by symmetry — FORCEFIELD.md §6.)
 *   4. it is not an amide C–N        — `perceive()` types a nitrogen next to a carbonyl carbon `N` rather
 *                                      than `NT`, precisely because its lone pair is delocalised into the
 *                                      C=O and it does not rotate. FORCEFIELD.md §2 measures that bond at
 *                                      22.2 kcal/mol (NMA) against ethane's 2.94. The exclusion is the
 *                                      force field's own statement, read off its own perception — not a
 *                                      rule of thumb this module decided on.
 *
 * The four clauses are reported SEPARATELY on every bond rather than collapsed into one boolean, so a test
 * can run the control arm — "what would the decomposition be if clause 4 were dropped?" — without this
 * module carrying a switch to run it with. See `topology.test.ts`.
 *
 * PURE: no solver, no renderer, no DOM. Reads a `MoleculeFeature` and returns data.
 */

import type { MoleculeFeature } from "@commandagi/3d-core/types";
import { perceive, type Perception } from "./forcefield";

/** The three rungs of the decomposition. Ordered coarsest → finest; each refines the one before it. */
export const CHEM_POPULATIONS = ["whole", "component", "fragment"] as const;
export type ChemPopulation = (typeof CHEM_POPULATIONS)[number];

/**
 * Element symbols for a Hill formula. Chemistry's own names for the elements — data, not a model — and
 * deliberately short of the whole table: anything not here reads as `Z<n>`, which is honest about not
 * knowing rather than guessing a symbol.
 */
const SYMBOL: Record<number, string> = {
  1: "H",
  2: "He",
  3: "Li",
  4: "Be",
  5: "B",
  6: "C",
  7: "N",
  8: "O",
  9: "F",
  10: "Ne",
  11: "Na",
  12: "Mg",
  13: "Al",
  14: "Si",
  15: "P",
  16: "S",
  17: "Cl",
  18: "Ar",
  19: "K",
  20: "Ca",
  21: "Sc",
  22: "Ti",
  23: "V",
  24: "Cr",
  25: "Mn",
  26: "Fe",
  27: "Co",
  28: "Ni",
  29: "Cu",
  30: "Zn",
  31: "Ga",
  32: "Ge",
  33: "As",
  34: "Se",
  35: "Br",
  36: "Kr",
  47: "Ag",
  53: "I",
  78: "Pt",
  79: "Au",
  80: "Hg",
};

/** An element symbol, or `Z<n>` for one this module carries no symbol for. */
export function elementSymbol(z: number): string {
  return SYMBOL[z] ?? `Z${z}`;
}

/**
 * The Hill formula of a set of atoms: carbon first, hydrogen second, then every other element
 * alphabetically by symbol. The one universally agreed way to write a composition down, and composition
 * is a fact the document carries rather than anything this module decides.
 */
export function hillFormula(elements: readonly number[]): string {
  const counts = new Map<number, number>();
  for (const z of elements) counts.set(z, (counts.get(z) ?? 0) + 1);
  const rest = [...counts.keys()]
    .filter((z) => z !== 6 && z !== 1)
    .sort((a, b) => elementSymbol(a).localeCompare(elementSymbol(b)));
  const order = counts.has(6)
    ? [6, ...(counts.has(1) ? [1] : []), ...rest]
    : [...rest, ...(counts.has(1) ? [1] : [])];
  return order
    .map((z) => {
      const n = counts.get(z)!;
      return `${elementSymbol(z)}${n === 1 ? "" : n}`;
    })
    .join("");
}

/** One bond, with each clause of the rotatability test reported on its own. */
export interface BondFacts {
  /** Atom indices into the feature's flat arrays, `a < b`. */
  a: number;
  b: number;
  /** Bond order as the document states it (1/2/3, 4 = aromatic). Absent orders read as 1. */
  order: number;
  /** In a cycle — i.e. NOT a bridge of the bond graph. Exact for a ring of any size. */
  inRing: boolean;
  /** At least one end has fewer than two HEAVY neighbours (a hydrogen, a methyl, a hydroxyl). */
  terminal: boolean;
  /** A C–N bond whose nitrogen `perceive()` typed as an amide `N`. See the module header, clause 4. */
  amide: boolean;
  /** All four clauses together. This is the cut set the fragment rung is defined by. */
  rotatable: boolean;
}

/** A maximal set of atoms joined by ring bonds — one fused ring system, of any size. */
export interface RingSystem {
  atoms: number[];
  /** Every atom in the system was perceived aromatic. From `perceive()`, not from a ring-size rule here. */
  aromatic: boolean;
}

/** One member of a decomposition rung: what it is made of, and what it is a part of. */
export interface ChemPart {
  /** The bundle-member id this part is a part OF — an `expand` node mints `<parent>/<key>`. */
  parent: string;
  /** The part's own key within its parent. */
  key: string;
  name: string;
  /** The semantic visibility group: the CHAIN when the document declares chains, else the component. */
  layer: string;
  /** Atom indices into the feature's flat arrays, ascending. A partition of the parent's atoms. */
  atoms: number[];
  heavyAtoms: number;
  formula: string;
  /** Fused ring systems wholly inside this part. */
  rings: number;
  /** How many of those every atom of which was perceived aromatic. */
  aromaticRings: number;
  /** Rotatable bonds strictly INSIDE this part — always 0 for a fragment, by construction. */
  rotatableBonds: number;
}

/** Everything the stage graph needs to know about one molecule feature. */
export interface MoleculeTopology {
  /** The feature id — and the bundle-member id of the molecule as one object. */
  feature: string;
  name: string;
  /** Where the coordinates came from (`feature.source.format`), carried onto every representation. */
  source: string;
  atoms: number;
  heavyAtoms: number;
  bonds: number;
  formula: string;
  /** Distinct chain ids the document declares. 0 when it declares none. */
  chains: number;
  /** The periodic unit cell the document declares, or null. The ONLY licence for a condensed-phase stage. */
  cell: readonly [number, number, number, number, number, number] | null;
  /** The perception the MD solver would build from this same topology. */
  perception: Perception;
  bondFacts: BondFacts[];
  ringSystems: RingSystem[];
  /** Rung 2. Parent = the feature id. */
  components: ChemPart[];
  /** Rung 3. Parent = a component's member id (`<feature>/<component key>`). */
  fragments: ChemPart[];
}

/** Pack an unordered atom pair into one integer key. */
const pack = (n: number, i: number, j: number): number => (i < j ? i * n + j : j * n + i);

/** The molecule's adjacency list, built from the flat `bonds` pair array. */
function adjacencyOf(feature: MoleculeFeature, n: number): number[][] {
  const adj: number[][] = Array.from({ length: n }, () => [] as number[]);
  const seen = new Set<number>();
  for (let e = 0; e + 1 < feature.bonds.length; e += 2) {
    const i = feature.bonds[e]!;
    const j = feature.bonds[e + 1]!;
    if (i === j || i < 0 || j < 0 || i >= n || j >= n) continue;
    const key = pack(n, i, j);
    if (seen.has(key)) continue;
    seen.add(key);
    adj[i]!.push(j);
    adj[j]!.push(i);
  }
  return adj;
}

/**
 * The BRIDGES of the bond graph — the bonds whose removal disconnects the two atoms they join.
 *
 * A bond is in a ring exactly when it is NOT a bridge, which is why this is the ring test rather than a
 * ring search: it is exact for a cycle of any size and any fusion pattern, where a bounded ring finder
 * (`perceive()`'s own, capped at six for aromaticity) is not. Tarjan's algorithm, written iteratively
 * because a macromolecule's bond graph is deeper than the JS stack.
 */
function bridgesOf(adj: number[][], n: number): Set<number> {
  const disc = new Array<number>(n).fill(0);
  const low = new Array<number>(n).fill(0);
  const parent = new Array<number>(n).fill(-1);
  const cursor = new Array<number>(n).fill(0);
  const out = new Set<number>();
  let timer = 0;

  for (let root = 0; root < n; root++) {
    if (disc[root] !== 0) continue;
    timer += 1;
    disc[root] = timer;
    low[root] = timer;
    parent[root] = -1;
    cursor[root] = 0;
    const stack: number[] = [root];
    while (stack.length > 0) {
      const u = stack[stack.length - 1]!;
      const nb = adj[u]!;
      const at = cursor[u]!;
      if (at < nb.length) {
        cursor[u] = at + 1;
        const v = nb[at]!;
        if (v === parent[u]) continue;
        if (disc[v] !== 0) {
          low[u] = Math.min(low[u]!, disc[v]!);
          continue;
        }
        timer += 1;
        parent[v] = u;
        disc[v] = timer;
        low[v] = timer;
        cursor[v] = 0;
        stack.push(v);
        continue;
      }
      stack.pop();
      const p = parent[u]!;
      if (p === -1) continue;
      low[p] = Math.min(low[p]!, low[u]!);
      if (low[u]! > disc[p]!) out.add(pack(n, p, u));
    }
  }
  return out;
}

/** Connected components of a graph given as an adjacency list, as a per-atom component index. */
function componentsOf(adj: number[][], n: number): { label: number[]; count: number } {
  const label = new Array<number>(n).fill(-1);
  let count = 0;
  for (let s = 0; s < n; s++) {
    if (label[s] !== -1) continue;
    const queue = [s];
    label[s] = count;
    for (let q = 0; q < queue.length; q++) {
      const u = queue[q]!;
      for (const v of adj[u]!) {
        if (label[v] !== -1) continue;
        label[v] = count;
        queue.push(v);
      }
    }
    count += 1;
  }
  return { label, count };
}

/**
 * Classify every bond. Exported so a test can assert each clause on its own and run the control arm the
 * module header describes — recombining the clauses differently is exactly how you show that clause 4,
 * and not something else, is what keeps an amide in one piece.
 */
export function bondClassification(feature: MoleculeFeature): BondFacts[] {
  const n = feature.elements.length;
  const adj = adjacencyOf(feature, n);
  const orderOf = bondOrderLookup(feature, n);
  const perception = perceive([...feature.elements], adj, orderOf);
  const bridges = bridgesOf(adj, n);
  return classify(feature, n, adj, orderOf, perception, bridges);
}

/** `orderOf(i, j)` over the document's own `bondOrders`; an absent order reads as a single bond. */
function bondOrderLookup(feature: MoleculeFeature, n: number): (i: number, j: number) => number {
  const orders = new Map<number, number>();
  const declared = feature.bondOrders;
  for (let e = 0, b = 0; e + 1 < feature.bonds.length; e += 2, b += 1) {
    const i = feature.bonds[e]!;
    const j = feature.bonds[e + 1]!;
    if (i < 0 || j < 0 || i >= n || j >= n) continue;
    orders.set(pack(n, i, j), declared?.[b] ?? 1);
  }
  return (i, j) => orders.get(pack(n, i, j)) ?? 1;
}

function classify(
  feature: MoleculeFeature,
  n: number,
  adj: number[][],
  orderOf: (i: number, j: number) => number,
  perception: Perception,
  bridges: Set<number>,
): BondFacts[] {
  const z = feature.elements;
  const heavyDegree = adj.map((nb) => nb.filter((j) => z[j] !== 1).length);
  const out: BondFacts[] = [];
  const seen = new Set<number>();
  for (let e = 0; e + 1 < feature.bonds.length; e += 2) {
    const i = feature.bonds[e]!;
    const j = feature.bonds[e + 1]!;
    if (i === j || i < 0 || j < 0 || i >= n || j >= n) continue;
    const key = pack(n, i, j);
    if (seen.has(key)) continue;
    seen.add(key);
    const a = Math.min(i, j);
    const b = Math.max(i, j);
    const order = orderOf(a, b);
    const inRing = !bridges.has(key);
    const terminal = z[a] === 1 || z[b] === 1 || heavyDegree[a]! < 2 || heavyDegree[b]! < 2;
    const ta = perception.type[a];
    const tb = perception.type[b];
    const amide = (ta === "C" && tb === "N") || (ta === "N" && tb === "C");
    out.push({
      a,
      b,
      order,
      inRing,
      terminal,
      amide,
      rotatable: order === 1 && !inRing && !terminal && !amide,
    });
  }
  return out;
}

/** A part's layer: the chain it lies in when the document declares chains, else its component. */
function layerFor(
  feature: MoleculeFeature,
  atoms: number[],
  componentIndex: number,
  chainCount: number,
): string {
  const chains = feature.chains;
  if (chains && chainCount > 1) {
    const first = chains[atoms[0]!];
    if (first !== undefined && atoms.every((i) => chains[i] === first))
      return `chem:chain:${first}`;
  }
  return `chem:component:${componentIndex}`;
}

/** Ring systems (fused rings) as maximal connected sets under the RING bonds. */
function ringSystemsOf(n: number, facts: BondFacts[], perception: Perception): RingSystem[] {
  const ringAdj: number[][] = Array.from({ length: n }, () => [] as number[]);
  let any = false;
  for (const f of facts) {
    if (!f.inRing) continue;
    any = true;
    ringAdj[f.a]!.push(f.b);
    ringAdj[f.b]!.push(f.a);
  }
  if (!any) return [];
  const { label, count } = componentsOf(ringAdj, n);
  const buckets: number[][] = Array.from({ length: count }, () => [] as number[]);
  for (let i = 0; i < n; i++) if (ringAdj[i]!.length > 0) buckets[label[i]!]!.push(i);
  return buckets
    .filter((atoms) => atoms.length > 0)
    .map((atoms) => ({ atoms, aromatic: atoms.every((i) => perception.aromatic[i] === true) }));
}

/** How many of `systems` lie wholly inside `atoms`, and how many of those are aromatic. */
function ringsInside(
  systems: RingSystem[],
  atoms: number[],
): { rings: number; aromaticRings: number } {
  const set = new Set(atoms);
  let rings = 0;
  let aromaticRings = 0;
  for (const s of systems) {
    if (!s.atoms.every((i) => set.has(i))) continue;
    rings += 1;
    if (s.aromatic) aromaticRings += 1;
  }
  return { rings, aromaticRings };
}

/**
 * Read a molecule feature's whole structure out of its bond table.
 *
 * Throws rather than returning an empty decomposition for a feature with no atoms: a molecule with nothing
 * in it is not a molecule described coarsely, it is a document that failed to parse, and a stage graph
 * built over an empty bundle looks exactly like a stage graph over a molecule that happens to be simple.
 */
export function moleculeTopology(feature: MoleculeFeature): MoleculeTopology {
  const n = feature.elements.length;
  if (n === 0) {
    throw new Error(
      `the molecule feature "${feature.id}" carries no atoms, so there is nothing to decompose — a bundle ` +
        `built from it would be empty, which reads exactly like a molecule that is simply very simple`,
    );
  }
  const z = feature.elements;
  const adj = adjacencyOf(feature, n);
  const orderOf = bondOrderLookup(feature, n);
  const perception = perceive([...z], adj, orderOf);
  const bridges = bridgesOf(adj, n);
  const bondFacts = classify(feature, n, adj, orderOf, perception, bridges);
  const ringSystems = ringSystemsOf(n, bondFacts, perception);

  const chainIds = feature.chains ? new Set(feature.chains.slice(0, n)) : new Set<number>();
  const chainCount = chainIds.size;

  // Rung 2 — the connected components of the whole bond graph.
  const comp = componentsOf(adj, n);
  const componentAtoms: number[][] = Array.from({ length: comp.count }, () => [] as number[]);
  for (let i = 0; i < n; i++) componentAtoms[comp.label[i]!]!.push(i);

  const components: ChemPart[] = componentAtoms.map((atoms, index) => {
    const inside = ringsInside(ringSystems, atoms);
    const set = new Set(atoms);
    return {
      parent: feature.id,
      key: `component_${index}`,
      name: `Component ${index + 1} · ${hillFormula(atoms.map((i) => z[i]!))}`,
      layer: layerFor(feature, atoms, index, chainCount),
      atoms,
      heavyAtoms: atoms.filter((i) => z[i] !== 1).length,
      formula: hillFormula(atoms.map((i) => z[i]!)),
      rings: inside.rings,
      aromaticRings: inside.aromaticRings,
      rotatableBonds: bondFacts.filter((f) => f.rotatable && set.has(f.a)).length,
    };
  });

  // Rung 3 — the same graph with the rotatable bonds cut. Every fragment lies inside exactly one
  // component (cutting edges never joins anything), so the parent is that component's member id.
  const rigidAdj: number[][] = Array.from({ length: n }, () => [] as number[]);
  for (const f of bondFacts) {
    if (f.rotatable) continue;
    rigidAdj[f.a]!.push(f.b);
    rigidAdj[f.b]!.push(f.a);
  }
  const frag = componentsOf(rigidAdj, n);
  const fragmentAtoms: number[][] = Array.from({ length: frag.count }, () => [] as number[]);
  for (let i = 0; i < n; i++) fragmentAtoms[frag.label[i]!]!.push(i);

  /** Fragment index → its ordinal WITHIN its component, so keys read `fragment_0, fragment_1, …`. */
  const ordinal = new Map<number, number>();
  const perComponent = new Array<number>(comp.count).fill(0);
  fragmentAtoms.forEach((atoms, index) => {
    const c = comp.label[atoms[0]!]!;
    ordinal.set(index, perComponent[c]!);
    perComponent[c] = perComponent[c]! + 1;
  });

  const fragments: ChemPart[] = fragmentAtoms.map((atoms, index) => {
    const componentIndex = comp.label[atoms[0]!]!;
    const inside = ringsInside(ringSystems, atoms);
    const k = ordinal.get(index)!;
    return {
      parent: `${feature.id}/component_${componentIndex}`,
      key: `fragment_${k}`,
      name: `Rigid unit ${k + 1} · ${hillFormula(atoms.map((i) => z[i]!))}`,
      layer: layerFor(feature, atoms, componentIndex, chainCount),
      atoms,
      heavyAtoms: atoms.filter((i) => z[i] !== 1).length,
      formula: hillFormula(atoms.map((i) => z[i]!)),
      rings: inside.rings,
      aromaticRings: inside.aromaticRings,
      // Zero by construction: a fragment is what remains when the rotatable bonds are cut.
      rotatableBonds: 0,
    };
  });

  return {
    feature: feature.id,
    name: feature.name ?? feature.source?.title ?? "Molecule",
    source: feature.source?.format ?? "document",
    atoms: n,
    heavyAtoms: [...z].filter((e) => e !== 1).length,
    bonds: bondFacts.length,
    formula: hillFormula([...z]),
    chains: chainCount,
    cell: feature.cell ?? null,
    perception,
    bondFacts,
    ringSystems,
    components,
    fragments,
  };
}

/** The parts a rung contributes. `whole` contributes none — the molecule member is already the whole. */
export function partsAt(topology: MoleculeTopology, rung: ChemPopulation): ChemPart[] {
  switch (rung) {
    case "whole":
      return [];
    case "component":
      return topology.components;
    case "fragment":
      return topology.fragments;
  }
}
