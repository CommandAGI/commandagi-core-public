/**
 * SMILES → a molecule, and the reason this file is here rather than in the studio that used to own it.
 *
 * The chemistry stage graph now PARSES IN THE GRAPH: a text param node holds the SMILES and a `structure`
 * node turns it into members. That node's reader is code the graph evaluation calls, so it has to live
 * beside the graph — and there must be exactly ONE parser, because a second one would eventually disagree
 * with the first about what the user typed and the picture and the plan would be of two different
 * molecules. So the parser moved here and `deployments/platform/cloudflare/web-app-worker/…/chemistry/lib/molecule.ts` re-exports it; nothing
 * about the chemistry changed in the move, and nothing here was re-derived.
 *
 * WHAT THIS IS AND IS NOT. It is a dependency-free reader of the SMILES grammar's common core — atom
 * tokens, bracket atoms, branches, dot-separated components, bond orders, aromatic bonds, ring closures —
 * plus a deterministic 3D LAYOUT for the atoms it read. The layout is a force-directed embedding, not a
 * conformer: it produces a picture with the right connectivity and roughly the right bond lengths, and it
 * is labelled {@link SMILES_SOURCE_FORMAT} everywhere it travels precisely so nothing downstream reads it
 * as measured geometry. A conformer from PubChem or an optimised geometry from a provider REPLACES it, and
 * when one does, the document's coordinates are no longer this function's and the graph says so by having
 * no SMILES node in it at all.
 *
 * PURE: no DOM, no network, no solver. Deterministic — the same string yields the same atoms in the same
 * order with the same coordinates, which is what lets the graph memoize a `structure` node like any other.
 */

import { newId } from "@commandagi/3d-core/ids";
import type { MoleculeFeature } from "@commandagi/3d-core/types";

/**
 * The provenance tag a SMILES-derived geometry carries in `MoleculeFeature.source.format`.
 *
 * One exported constant rather than a string literal in four files: this tag is what tells a reader (and
 * `featureFor` in the studio) that the coordinates are a projection from connectivity rather than a
 * measurement, and a typo in one of the four copies would have silently made a projection look measured.
 */
export const SMILES_SOURCE_FORMAT = "smiles-layout";

export interface ParsedAtom {
  element: string;
  atomicNumber: number;
  aromatic: boolean;
  charge: number;
  explicitHydrogens: number | null;
}

export interface ParsedBond {
  a: number;
  b: number;
  order: number;
}

export interface SmilesGraph {
  atoms: ParsedAtom[];
  bonds: ParsedBond[];
  source: string;
}

/**
 * Element data the reader needs: atomic number, molar mass, the valence implicit hydrogens are filled to,
 * and the covalent radius the layout's springs rest at.
 *
 * Ordinary published constants, and deliberately a SHORT table: an element that is not here reads as
 * carbon, which is the historical behaviour of this parser and is visible in the formula it produces,
 * rather than a guess dressed up as knowledge.
 */
export const SMILES_ELEMENTS: Record<
  string,
  { z: number; mass: number; valence: number; radius: number }
> = {
  H: { z: 1, mass: 1.008, valence: 1, radius: 0.31 },
  He: { z: 2, mass: 4.0026, valence: 0, radius: 0.28 },
  Li: { z: 3, mass: 6.94, valence: 1, radius: 1.28 },
  Be: { z: 4, mass: 9.0122, valence: 2, radius: 0.96 },
  B: { z: 5, mass: 10.81, valence: 3, radius: 0.84 },
  C: { z: 6, mass: 12.011, valence: 4, radius: 0.76 },
  N: { z: 7, mass: 14.007, valence: 3, radius: 0.71 },
  O: { z: 8, mass: 15.999, valence: 2, radius: 0.66 },
  F: { z: 9, mass: 18.998, valence: 1, radius: 0.57 },
  Ne: { z: 10, mass: 20.18, valence: 0, radius: 0.58 },
  Na: { z: 11, mass: 22.99, valence: 1, radius: 1.66 },
  Mg: { z: 12, mass: 24.305, valence: 2, radius: 1.41 },
  Al: { z: 13, mass: 26.982, valence: 3, radius: 1.21 },
  Si: { z: 14, mass: 28.085, valence: 4, radius: 1.11 },
  P: { z: 15, mass: 30.974, valence: 3, radius: 1.07 },
  S: { z: 16, mass: 32.06, valence: 2, radius: 1.05 },
  Cl: { z: 17, mass: 35.45, valence: 1, radius: 1.02 },
  K: { z: 19, mass: 39.098, valence: 1, radius: 2.03 },
  Ca: { z: 20, mass: 40.078, valence: 2, radius: 1.76 },
  Fe: { z: 26, mass: 55.845, valence: 2, radius: 1.32 },
  Co: { z: 27, mass: 58.933, valence: 2, radius: 1.26 },
  Ni: { z: 28, mass: 58.693, valence: 2, radius: 1.24 },
  Cu: { z: 29, mass: 63.546, valence: 2, radius: 1.32 },
  Zn: { z: 30, mass: 65.38, valence: 2, radius: 1.22 },
  Br: { z: 35, mass: 79.904, valence: 1, radius: 1.2 },
  Ag: { z: 47, mass: 107.868, valence: 1, radius: 1.45 },
  I: { z: 53, mass: 126.904, valence: 1, radius: 1.39 },
  Pt: { z: 78, mass: 195.084, valence: 2, radius: 1.36 },
  Au: { z: 79, mass: 196.967, valence: 1, radius: 1.36 },
};

const SYMBOL_BY_Z = Object.fromEntries(
  Object.entries(SMILES_ELEMENTS).map(([symbol, info]) => [info.z, symbol]),
) as Record<number, string>;

/** Element symbol for an atomic number (e.g. 6 → "C"); `Z<n>` for anything off the table. */
export function symbolForZ(z: number): string {
  return SYMBOL_BY_Z[z] ?? `Z${z}`;
}

function normalizedElement(raw: string): string {
  if (!raw) return "C";
  const symbol = raw[0]!.toUpperCase() + raw.slice(1).toLowerCase();
  return SMILES_ELEMENTS[symbol] ? symbol : "C";
}

function bracketAtom(content: string): ParsedAtom {
  const isotopeStripped = content.replace(/^\d+/, "");
  const symbolMatch = isotopeStripped.match(/^([A-Z][a-z]?|[a-z])/);
  const raw = symbolMatch?.[1] ?? "C";
  const element = normalizedElement(raw);
  const hMatch = isotopeStripped.match(/H(\d*)/);
  const plus = isotopeStripped.match(/\+(\d*)/);
  const minus = isotopeStripped.match(/-(\d*)/);
  const charge = (plus ? Number(plus[1] || 1) : 0) - (minus ? Number(minus[1] || 1) : 0);
  return {
    element,
    atomicNumber: SMILES_ELEMENTS[element]!.z,
    aromatic: raw === raw.toLowerCase(),
    charge,
    explicitHydrogens: hMatch ? Number(hMatch[1] || 1) : 0,
  };
}

function plainAtom(raw: string): ParsedAtom {
  const element = normalizedElement(raw);
  return {
    element,
    atomicNumber: SMILES_ELEMENTS[element]!.z,
    aromatic: raw === raw.toLowerCase(),
    charge: 0,
    explicitHydrogens: null,
  };
}

/**
 * Dependency-free SMILES graph parser. It covers atom tokens, bracket atoms, branches, disconnected
 * fragments, bond orders, aromatic bonds, and ring closures. ChemBricks/PubChem remain the source for
 * canonical chemistry and 3D coordinates.
 */
export function parseSmiles(smiles: string): SmilesGraph {
  const source = smiles.trim();
  if (!source) throw new Error("Enter a SMILES structure.");
  if (source.length > 2_000) throw new Error("That SMILES structure is too long.");

  const atoms: ParsedAtom[] = [];
  const bonds: ParsedBond[] = [];
  const branches: number[] = [];
  const rings = new Map<string, { atom: number; order: number | null }>();
  let current: number | null = null;
  let pendingOrder: number | null = null;

  const connect = (atom: ParsedAtom) => {
    const next = atoms.length;
    atoms.push(atom);
    if (current !== null) {
      const previous = atoms[current]!;
      const order = pendingOrder ?? (previous.aromatic && atom.aromatic ? 1.5 : 1);
      bonds.push({ a: current, b: next, order });
    }
    current = next;
    pendingOrder = null;
  };

  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (char === "(") {
      if (current === null) throw new Error("A branch appears before the first atom.");
      branches.push(current);
      continue;
    }
    if (char === ")") {
      const parent = branches.pop();
      if (parent === undefined) throw new Error("The SMILES branches are unbalanced.");
      current = parent;
      continue;
    }
    if (char === ".") {
      current = null;
      pendingOrder = null;
      continue;
    }
    if (char === "-" || char === "=" || char === "#" || char === ":") {
      pendingOrder = char === "=" ? 2 : char === "#" ? 3 : char === ":" ? 1.5 : 1;
      continue;
    }
    if (char === "/" || char === "\\" || char === "@" || char === "+" || char === "-") {
      continue;
    }
    if (/\d/.test(char) || char === "%") {
      if (current === null) throw new Error("A ring closure appears before the first atom.");
      const key = char === "%" ? source.slice(i + 1, i + 3) : char;
      if (char === "%") {
        if (!/^\d{2}$/.test(key)) throw new Error("A percent ring closure needs two digits.");
        i += 2;
      }
      const opened = rings.get(key);
      if (!opened) {
        rings.set(key, { atom: current, order: pendingOrder });
      } else {
        if (opened.atom === current) throw new Error("A ring cannot close onto the same atom.");
        const left = atoms[opened.atom]!;
        const right = atoms[current]!;
        bonds.push({
          a: opened.atom,
          b: current,
          order: pendingOrder ?? opened.order ?? (left.aromatic && right.aromatic ? 1.5 : 1),
        });
        rings.delete(key);
      }
      pendingOrder = null;
      continue;
    }
    if (char === "[") {
      const end = source.indexOf("]", i + 1);
      if (end < 0) throw new Error("A bracket atom is missing its closing bracket.");
      connect(bracketAtom(source.slice(i + 1, end)));
      i = end;
      continue;
    }
    if (/[A-Z]/.test(char)) {
      const pair = source.slice(i, i + 2);
      if (SMILES_ELEMENTS[pair]) {
        connect(plainAtom(pair));
        i++;
      } else {
        connect(plainAtom(char));
      }
      continue;
    }
    if (/[bcnops]/.test(char)) {
      connect(plainAtom(char));
      continue;
    }
    throw new Error(`Unsupported SMILES token “${char}”.`);
  }

  if (branches.length) throw new Error("The SMILES branches are unbalanced.");
  if (rings.size) throw new Error("A ring closure is unfinished.");
  if (!atoms.length) throw new Error("No atoms were found in that SMILES.");
  return { atoms, bonds, source };
}

/**
 * The valence implicit hydrogens are filled UP TO.
 *
 * AROMATIC ATOMS ARE NOT SPECIAL HERE, and saying they were is what made `c1ccccc1` a bare hexagon.
 * The old line read `atom.aromatic ? (element === "N" ? 3 : 3) : …` — both arms of that ternary are 3,
 * which is the shape of an intention that was never finished. It capped an aromatic CARBON at 3, and an
 * aromatic carbon in a ring already spends exactly 3 on its two ring bonds (1.5 each, the Kekulé average
 * this reader writes), so the subtraction came out at zero and benzene rendered as six naked carbons —
 * while `C1=CC=CC=C1`, the same molecule spelled Kekulé, correctly got its six hydrogens.
 *
 * The element's own valence is the right answer for every aromatic case, which is why the special case
 * disappears rather than being corrected:
 *   • aromatic C — 4 against 3 spent ⇒ ONE hydrogen (benzene is C6H6);
 *   • a fused bridgehead C — 4 against 4.5 spent on three ring bonds ⇒ none, by the clamp below;
 *   • pyridine-type N — 3 against 3 ⇒ none, which is right;
 *   • pyrrole-type N — written `[nH]`, so it never reaches here at all (explicit wins);
 *   • furan-type O — 2 against 3 ⇒ none, by the clamp.
 *
 * A charged nitrogen still gets 4: ammonium is the one place the neutral table is the wrong question.
 */
function targetValence(atom: ParsedAtom): number {
  if (atom.element === "N" && atom.charge > 0) return 4;
  return SMILES_ELEMENTS[atom.element]?.valence ?? 0;
}

function implicitHydrogens(graph: SmilesGraph, atomIndex: number): number {
  const atom = graph.atoms[atomIndex]!;
  if (atom.explicitHydrogens !== null) return atom.explicitHydrogens;
  if (atom.element === "H") return 0;
  const used = graph.bonds.reduce(
    (sum, bond) => (bond.a === atomIndex || bond.b === atomIndex ? sum + bond.order : sum),
    0,
  );
  return Math.max(0, Math.round(targetValence(atom) - used));
}

function localHeavyAtomPositions(graph: SmilesGraph): number[] {
  const n = graph.atoms.length;
  const positions = new Float64Array(n * 3);
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const radius = 1.2 * Math.sqrt(i + 0.5);
    const angle = i * golden;
    positions[i * 3] = radius * Math.cos(angle);
    positions[i * 3 + 1] = radius * Math.sin(angle);
    positions[i * 3 + 2] = ((i % 5) - 2) * 0.18;
  }

  const edge = new Set(
    graph.bonds.flatMap((bond) => [`${bond.a}:${bond.b}`, `${bond.b}:${bond.a}`]),
  );
  const iterations = n > 150 ? 80 : 220;
  for (let iteration = 0; iteration < iterations; iteration++) {
    const forces = new Float64Array(n * 3);
    if (n <= 220) {
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const dx = positions[i * 3]! - positions[j * 3]!;
          const dy = positions[i * 3 + 1]! - positions[j * 3 + 1]!;
          const dz = positions[i * 3 + 2]! - positions[j * 3 + 2]!;
          const d2 = Math.max(0.16, dx * dx + dy * dy + dz * dz);
          const strength = (edge.has(`${i}:${j}`) ? 0.015 : 0.055) / d2;
          forces[i * 3] = forces[i * 3]! + dx * strength;
          forces[i * 3 + 1] = forces[i * 3 + 1]! + dy * strength;
          forces[i * 3 + 2] = forces[i * 3 + 2]! + dz * strength;
          forces[j * 3] = forces[j * 3]! - dx * strength;
          forces[j * 3 + 1] = forces[j * 3 + 1]! - dy * strength;
          forces[j * 3 + 2] = forces[j * 3 + 2]! - dz * strength;
        }
      }
    }
    for (const bond of graph.bonds) {
      const ai = bond.a * 3;
      const bi = bond.b * 3;
      const dx = positions[bi]! - positions[ai]!;
      const dy = positions[bi + 1]! - positions[ai + 1]!;
      const dz = positions[bi + 2]! - positions[ai + 2]!;
      const distance = Math.max(0.01, Math.hypot(dx, dy, dz));
      const ra = SMILES_ELEMENTS[graph.atoms[bond.a]!.element]?.radius ?? 0.75;
      const rb = SMILES_ELEMENTS[graph.atoms[bond.b]!.element]?.radius ?? 0.75;
      const target = (ra + rb) * (bond.order >= 2 ? 0.88 : 1);
      const spring = (distance - target) * 0.08;
      const sx = (dx / distance) * spring;
      const sy = (dy / distance) * spring;
      const sz = (dz / distance) * spring;
      forces[ai] = forces[ai]! + sx;
      forces[ai + 1] = forces[ai + 1]! + sy;
      forces[ai + 2] = forces[ai + 2]! + sz;
      forces[bi] = forces[bi]! - sx;
      forces[bi + 1] = forces[bi + 1]! - sy;
      forces[bi + 2] = forces[bi + 2]! - sz;
    }
    const cooling = 0.65 * (1 - iteration / iterations) + 0.08;
    for (let i = 0; i < positions.length; i++) {
      positions[i] = positions[i]! * 0.997 + Math.max(-0.2, Math.min(0.2, forces[i]!)) * cooling;
    }
  }
  return Array.from(positions);
}

/** Create a complete, deterministic local 3D preview while provider coordinates are loading. */
export function smilesToMoleculeFeature(smiles: string): MoleculeFeature {
  const graph = parseSmiles(smiles);
  const positions = localHeavyAtomPositions(graph);
  const elements = graph.atoms.map((atom) => atom.atomicNumber);
  const bonds = graph.bonds.flatMap((bond) => [bond.a, bond.b]);
  const bondOrders = graph.bonds.map((bond) => bond.order);

  for (let parent = 0; parent < graph.atoms.length; parent++) {
    const count = implicitHydrogens(graph, parent);
    const px = positions[parent * 3]!;
    const py = positions[parent * 3 + 1]!;
    const pz = positions[parent * 3 + 2]!;
    for (let h = 0; h < count; h++) {
      const angle = (2 * Math.PI * h) / Math.max(3, count) + parent * 1.618;
      const z = count === 1 ? (parent % 2 ? 0.42 : -0.42) : h % 2 ? 0.42 : -0.42;
      const index = elements.length;
      positions.push(px + Math.cos(angle) * 0.92, py + Math.sin(angle) * 0.92, pz + z);
      elements.push(1);
      bonds.push(parent, index);
      bondOrders.push(1);
    }
  }

  return {
    id: newId("feat"),
    name: "SMILES molecule",
    type: "molecule",
    positions,
    elements,
    bonds,
    bondOrders,
    source: {
      format: SMILES_SOURCE_FORMAT,
      title: smiles,
      atomCount: elements.length,
    },
  };
}
