/**
 * MD-simulation & DNA-nanostructure file-format parsers → 3D document {@link MoleculeFeature}
 * objects. Extends the molecular-structure zoo in {@link ./molecular} with the formats that come
 * out of simulation / nano-3D tooling:
 *
 *   - GROMACS `.gro` (coordinate snapshot, nm)      → {@link parseGro}
 *   - LAMMPS `data` / `.lmp` / `.lammps` (topology) → {@link parseLammpsData}
 *   - cadnano `.json` (DNA-origami design → geometry) → {@link parseCadnano}
 *
 * Pure, synchronous, dependency-free (no DOM / async / third-party deps). Positions are always
 * ÅNGSTRÖM in the emitted feature (GRO/cadnano convert nm→Å; LAMMPS metal/real units are already
 * Å). Malformed lines are skipped; a file yielding zero atoms throws a clear Error (never NaN
 * geometry). Atom count is capped (uniform stride subsample, dangling bonds dropped) at
 * {@link MAX_ATOMS}.
 */

import { newId } from "@commandagi/3d-core/ids";
import type { Feature, MoleculeFeature } from "@commandagi/3d-core/types";

/** Hard cap on atoms retained; larger structures are uniformly stride-subsampled. */
const MAX_ATOMS = 200_000;

const FALLBACK_Z = 6; // carbon

/**
 * Compact element symbol → atomic number map (H..Ca in full plus the common heavier bio/nano/MD
 * elements). {@link ./molecular} keeps its own private copy — it does not export one — so we
 * replicate a compact table here to stay dependency-free. Unknown symbols fall back to carbon.
 */
const ELEMENT_Z: Record<string, number> = {
  H: 1,
  HE: 2,
  LI: 3,
  BE: 4,
  B: 5,
  C: 6,
  N: 7,
  O: 8,
  F: 9,
  NE: 10,
  NA: 11,
  MG: 12,
  AL: 13,
  SI: 14,
  P: 15,
  S: 16,
  CL: 17,
  AR: 18,
  K: 19,
  CA: 20,
  // Common heavier elements that show up in MD force-fields / metals.
  SC: 21,
  TI: 22,
  V: 23,
  CR: 24,
  MN: 25,
  FE: 26,
  CO: 27,
  NI: 28,
  CU: 29,
  ZN: 30,
  BR: 35,
  MO: 42,
  AG: 47,
  SN: 50,
  I: 53,
  W: 74,
  PT: 78,
  AU: 79,
  HG: 80,
  PB: 82,
  U: 92,
  // Deuterium marker → hydrogen.
  D: 1,
};

/**
 * Atomic weights (u) for the common elements, keyed by atomic number. Used to map a LAMMPS
 * `Masses` entry (mass per atom TYPE) back to an element by nearest atomic mass.
 */
const ATOMIC_MASS: Record<number, number> = {
  1: 1.008,
  2: 4.0026,
  3: 6.94,
  4: 9.0122,
  5: 10.81,
  6: 12.011,
  7: 14.007,
  8: 15.999,
  9: 18.998,
  10: 20.18,
  11: 22.99,
  12: 24.305,
  13: 26.982,
  14: 28.085,
  15: 30.974,
  16: 32.06,
  17: 35.45,
  18: 39.948,
  19: 39.098,
  20: 40.078,
  21: 44.956,
  22: 47.867,
  23: 50.942,
  24: 51.996,
  25: 54.938,
  26: 55.845,
  27: 58.933,
  28: 58.693,
  29: 63.546,
  30: 65.38,
  35: 79.904,
  42: 95.95,
  47: 107.87,
  50: 118.71,
  53: 126.9,
  74: 183.84,
  78: 195.08,
  79: 196.97,
  80: 200.59,
  82: 207.2,
  92: 238.03,
};

/** Map an element symbol (any case, possibly with trailing digits) to an atomic number. */
function elementToZ(symbol: string): number {
  if (!symbol) return FALLBACK_Z;
  const clean = symbol.replace(/[^A-Za-z]/g, "").toUpperCase();
  if (!clean) return FALLBACK_Z;
  const exact = ELEMENT_Z[clean];
  if (exact !== undefined) return exact;
  const two = ELEMENT_Z[clean.slice(0, 2)];
  if (two !== undefined) return two;
  const one = ELEMENT_Z[clean.slice(0, 1)];
  if (one !== undefined) return one;
  return FALLBACK_Z;
}

/** Derive an element symbol from an atom-name field: strip non-alpha, take a valid 1–2 char prefix. */
function elementFromAtomName(atomName: string): string {
  const alpha = atomName.replace(/[^A-Za-z]/g, "");
  if (!alpha) return "";
  const two = alpha.slice(0, 2).toUpperCase();
  if (ELEMENT_Z[two] !== undefined) return two;
  return alpha.slice(0, 1);
}

/** Map an atomic mass (u) to the nearest known element's atomic number. Fallback carbon. */
function massToZ(mass: number): number {
  if (!Number.isFinite(mass) || mass <= 0) return FALLBACK_Z;
  let best = FALLBACK_Z;
  let bestDiff = Infinity;
  for (const key of Object.keys(ATOMIC_MASS)) {
    const z = Number(key);
    const m = ATOMIC_MASS[z];
    if (m === undefined) continue;
    const diff = Math.abs(m - mass);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = z;
    }
  }
  return best;
}

function isFiniteNum(n: number): boolean {
  return typeof n === "number" && Number.isFinite(n);
}

// ---------------------------------------------------------------------------------------------
// Shared accumulator + finalize (mirrors molecular.ts, kept local to stay dependency-free)
// ---------------------------------------------------------------------------------------------

/** Interim accumulator before capping/subsampling. */
interface AtomAccum {
  positions: number[]; // 3N
  elements: number[]; // N
  chains: number[]; // N (small int, 0 default)
  bonds: number[]; // flat index pairs (0-based)
  bondOrders: number[]; // length = bonds/2
  title?: string;
  hasChains: boolean;
  hasBonds: boolean;
  cell?: [number, number, number, number, number, number];
}

function newAccum(): AtomAccum {
  return {
    positions: [],
    elements: [],
    chains: [],
    bonds: [],
    bondOrders: [],
    hasChains: false,
    hasBonds: false,
  };
}

/** Push one atom onto the accumulator, validating coordinates. Returns true if accepted. */
function pushAtom(
  acc: AtomAccum,
  x: number,
  y: number,
  z: number,
  zNum: number,
  chain: number,
): boolean {
  if (!isFiniteNum(x) || !isFiniteNum(y) || !isFiniteNum(z)) return false;
  acc.positions.push(x, y, z);
  acc.elements.push(zNum);
  acc.chains.push(chain);
  return true;
}

/**
 * Finalize an accumulator into a MoleculeFeature: enforce the atom cap (uniform stride subsample,
 * dropping bonds that reference removed atoms), attach source metadata. Throws on zero atoms.
 */
function finalize(acc: AtomAccum, format: string, name: string | undefined): MoleculeFeature {
  const nAtoms = acc.elements.length;
  if (nAtoms === 0) {
    throw new Error(`No atoms found while parsing ${format} file${name ? ` "${name}"` : ""}.`);
  }

  let positions = acc.positions;
  let elements = acc.elements;
  let chains = acc.chains;
  let bonds = acc.bonds;
  let bondOrders = acc.bondOrders;

  if (nAtoms > MAX_ATOMS) {
    const stride = Math.ceil(nAtoms / MAX_ATOMS);
    const keep = new Int32Array(nAtoms).fill(-1); // old index → new index, -1 = dropped
    const np: number[] = [];
    const ne: number[] = [];
    const nc: number[] = [];
    let ni = 0;
    for (let i = 0; i < nAtoms; i += stride) {
      keep[i] = ni++;
      np.push(positions[i * 3] ?? 0, positions[i * 3 + 1] ?? 0, positions[i * 3 + 2] ?? 0);
      ne.push(elements[i] ?? FALLBACK_Z);
      nc.push(chains[i] ?? 0);
    }
    const nb: number[] = [];
    const nbo: number[] = [];
    for (let b = 0; b < bonds.length; b += 2) {
      const bi = bonds[b];
      const bj = bonds[b + 1];
      if (bi === undefined || bj === undefined) continue;
      const a = keep[bi];
      const c = keep[bj];
      if (a !== undefined && c !== undefined && a >= 0 && c >= 0) {
        nb.push(a, c);
        nbo.push(bondOrders[b / 2] ?? 1);
      }
    }
    positions = np;
    elements = ne;
    chains = nc;
    bonds = nb;
    bondOrders = nbo;
  }

  const feature: MoleculeFeature = {
    id: newId("feat"),
    name: acc.title || name || "Molecule",
    type: "molecule",
    positions,
    elements,
    bonds,
  };
  if (acc.hasBonds && bondOrders.length === bonds.length / 2) {
    feature.bondOrders = bondOrders;
  }
  if (acc.hasChains) {
    feature.chains = chains;
  }
  if (acc.cell) {
    feature.cell = acc.cell;
  }
  feature.source = {
    format,
    fileName: name,
    title: acc.title,
    atomCount: elements.length,
  };
  return feature;
}

// ---------------------------------------------------------------------------------------------
// GROMACS .gro
// ---------------------------------------------------------------------------------------------

/**
 * Parse a GROMACS `.gro` coordinate snapshot. Fixed-column layout:
 *   line 1 = title, line 2 = atom count N, then N atom lines, then a box-vector line.
 * Atom columns (1-based): residue number 1–5, residue name 6–10, atom name 11–15, atom number
 * 16–20, x 21–28, y 29–36, z 37–44 — coordinates in NANOMETERS (×10 → Å). Element is derived from
 * the atom name. Chains come from residue-number grouping. No bonds (inferred by the renderer).
 */
export function parseGro(text: string, name?: string): MoleculeFeature {
  const acc = newAccum();
  const lines = text.split(/\r?\n/);

  const title = (lines[0] ?? "").trim();
  if (title) acc.title = title;

  const declared = parseInt((lines[1] ?? "").trim(), 10);
  const count = Number.isFinite(declared) && declared > 0 ? declared : 0;
  if (count <= 0) {
    throw new Error(`Invalid GRO atom count while parsing${name ? ` "${name}"` : ""}.`);
  }

  // Distinct residue number → chain index (in order of appearance).
  const resToChain = new Map<string, number>();

  const firstAtom = 2;
  for (let i = 0; i < count; i++) {
    const line = lines[firstAtom + i];
    if (line === undefined) break;

    const resNum = line.slice(0, 5).trim();
    const atomName = line.slice(10, 15);
    const xStr = line.slice(20, 28).trim();
    const yStr = line.slice(28, 36).trim();
    const zStr = line.slice(36, 44).trim();

    // nm → Å.
    const x = parseFloat(xStr) * 10;
    const y = parseFloat(yStr) * 10;
    const z = parseFloat(zStr) * 10;

    const zNum = elementToZ(elementFromAtomName(atomName));

    let chain = 0;
    if (resNum) {
      if (!resToChain.has(resNum)) resToChain.set(resNum, resToChain.size);
      chain = resToChain.get(resNum)!;
      acc.hasChains = true;
    }

    pushAtom(acc, x, y, z, zNum, chain);
  }

  // Box-vector line follows the atoms: first three floats are the diagonal (a,b,c) in nm.
  const boxLine = (lines[firstAtom + count] ?? "").trim();
  if (boxLine) {
    const box = boxLine.split(/\s+/).map((v) => parseFloat(v));
    const a = box[0];
    const b = box[1];
    const c = box[2];
    if (isFiniteNum(a ?? NaN) && isFiniteNum(b ?? NaN) && isFiniteNum(c ?? NaN)) {
      acc.cell = [(a as number) * 10, (b as number) * 10, (c as number) * 10, 90, 90, 90];
    }
  }

  return finalize(acc, "gro", name);
}

// ---------------------------------------------------------------------------------------------
// LAMMPS data
// ---------------------------------------------------------------------------------------------

/** LAMMPS section keywords that begin a body section (case-sensitive as LAMMPS writes them). */
const LAMMPS_SECTIONS = new Set([
  "Masses",
  "Atoms",
  "Velocities",
  "Bonds",
  "Angles",
  "Dihedrals",
  "Impropers",
  "Pair Coeffs",
  "PairIJ Coeffs",
  "Bond Coeffs",
  "Angle Coeffs",
  "Dihedral Coeffs",
  "Improper Coeffs",
  "Atom Type Labels",
  "Bond Type Labels",
]);

/** Strip a trailing `# comment` (LAMMPS allows inline comments) and trim. */
function stripLammpsComment(line: string): string {
  const hash = line.indexOf("#");
  return (hash >= 0 ? line.slice(0, hash) : line).trim();
}

/**
 * Parse a LAMMPS `data` file (topology + coordinates). Reads box bounds from the header, a
 * `Masses` section (type → mass, mapped to an element by nearest atomic mass), the `Atoms`
 * section (`full` and `atomic` atom_styles auto-detected by column count), and the `Bonds`
 * section (1-based atom ids → 0-based bonds). Coordinates are in Å (metal/real units).
 */
export function parseLammpsData(text: string, name?: string): MoleculeFeature {
  const acc = newAccum();
  const lines = text.split(/\r?\n/);

  const title = (lines[0] ?? "").trim();
  if (title) acc.title = title;

  // Box bounds → cell.
  let xlo = NaN,
    xhi = NaN,
    ylo = NaN,
    yhi = NaN,
    zlo = NaN,
    zhi = NaN;

  // Deferred parse: gather section bodies first, then process.
  const typeToMass = new Map<number, number>();
  interface RawAtom {
    id: number;
    type: number;
    x: number;
    y: number;
    z: number;
  }
  const rawAtoms: RawAtom[] = [];
  const rawBonds: Array<[number, number]> = []; // 1-based atom ids

  let section = "";
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i] ?? "";
    const line = stripLammpsComment(rawLine);
    if (line === "") continue;

    // Section header?
    if (LAMMPS_SECTIONS.has(line)) {
      section = line;
      continue;
    }

    // Header (pre-section) key/value + box bounds.
    if (section === "") {
      const parts = line.split(/\s+/);
      if (line.endsWith("xlo xhi") && parts.length >= 2) {
        xlo = parseFloat(parts[0] ?? "");
        xhi = parseFloat(parts[1] ?? "");
      } else if (line.endsWith("ylo yhi") && parts.length >= 2) {
        ylo = parseFloat(parts[0] ?? "");
        yhi = parseFloat(parts[1] ?? "");
      } else if (line.endsWith("zlo zhi") && parts.length >= 2) {
        zlo = parseFloat(parts[0] ?? "");
        zhi = parseFloat(parts[1] ?? "");
      }
      continue;
    }

    const parts = line.split(/\s+/);
    switch (section) {
      case "Masses": {
        const type = parseInt(parts[0] ?? "", 10);
        const mass = parseFloat(parts[1] ?? "");
        if (Number.isFinite(type) && Number.isFinite(mass)) typeToMass.set(type, mass);
        break;
      }
      case "Atoms": {
        // Detect atom_style by numeric column count:
        //   full   : id mol type charge x y z   (≥7 cols) → x,y,z at 4,5,6 (0-based)
        //   atomic : id type x y z              (5 cols)  → x,y,z at 2,3,4
        const id = parseInt(parts[0] ?? "", 10);
        if (!Number.isFinite(id)) break;
        let type: number, x: number, y: number, z: number;
        if (parts.length >= 7) {
          type = parseInt(parts[2] ?? "", 10);
          x = parseFloat(parts[4] ?? "");
          y = parseFloat(parts[5] ?? "");
          z = parseFloat(parts[6] ?? "");
        } else if (parts.length >= 5) {
          type = parseInt(parts[1] ?? "", 10);
          x = parseFloat(parts[2] ?? "");
          y = parseFloat(parts[3] ?? "");
          z = parseFloat(parts[4] ?? "");
        } else {
          break;
        }
        rawAtoms.push({ id, type: Number.isFinite(type) ? type : 0, x, y, z });
        break;
      }
      case "Bonds": {
        // bond-ID bond-type atom1 atom2
        const a1 = parseInt(parts[2] ?? "", 10);
        const a2 = parseInt(parts[3] ?? "", 10);
        if (Number.isFinite(a1) && Number.isFinite(a2)) rawBonds.push([a1, a2]);
        break;
      }
      default:
        break;
    }
  }

  if (
    isFiniteNum(xlo) &&
    isFiniteNum(xhi) &&
    isFiniteNum(ylo) &&
    isFiniteNum(yhi) &&
    isFiniteNum(zlo) &&
    isFiniteNum(zhi)
  ) {
    acc.cell = [xhi - xlo, yhi - ylo, zhi - zlo, 90, 90, 90];
  }

  // Emit atoms; remember LAMMPS atom-ID → acc index for bond resolution.
  const idToIndex = new Map<number, number>();
  for (const a of rawAtoms) {
    const mass = typeToMass.get(a.type);
    const zNum = mass !== undefined ? massToZ(mass) : FALLBACK_Z;
    if (pushAtom(acc, a.x, a.y, a.z, zNum, 0)) {
      idToIndex.set(a.id, acc.elements.length - 1);
    }
  }

  // Resolve bonds (1-based ids → 0-based indices), dedupe undirected pairs.
  const seen = new Set<string>();
  for (const [a1, a2] of rawBonds) {
    const ia = idToIndex.get(a1);
    const ib = idToIndex.get(a2);
    if (ia === undefined || ib === undefined || ia === ib) continue;
    const key = ia < ib ? `${ia}_${ib}` : `${ib}_${ia}`;
    if (seen.has(key)) continue;
    seen.add(key);
    acc.bonds.push(ia, ib);
    acc.bondOrders.push(1);
    acc.hasBonds = true;
  }

  return finalize(acc, "lammps", name);
}

// ---------------------------------------------------------------------------------------------
// cadnano JSON (DNA origami)
// ---------------------------------------------------------------------------------------------

interface CadnanoVstrand {
  num?: number;
  row?: number;
  col?: number;
  scaf?: unknown[];
  stap?: unknown[];
}
interface CadnanoDoc {
  vstrands?: CadnanoVstrand[];
  name?: string;
}

/** Rise per base along the helix axis (nm). */
const DNA_RISE_NM = 0.34;
/** Inter-helix distance on the lattice (nm). */
const HELIX_DIAM_NM = 2.5;
const P_ELEMENT = 15; // phosphorus — colors like a backbone

/**
 * Realize a cadnano `.json` DNA-origami design as geometry. Each virtual strand (helix) sits on a
 * honeycomb lattice at (row, col) → an X/Y position; the helix axis runs along Z with each base
 * offset by {@link DNA_RISE_NM}. One pseudo-backbone bead (element P) is placed per base position
 * and consecutive beads along a helix are bonded — yielding a recognizable bundle of parallel
 * helices. Coordinates nm → Å. Throws if the JSON is not cadnano-shaped.
 */
export function parseCadnano(text: string, name?: string): MoleculeFeature {
  let doc: CadnanoDoc;
  try {
    doc = JSON.parse(text) as CadnanoDoc;
  } catch {
    throw new Error(`Not a valid cadnano JSON${name ? ` "${name}"` : ""}: malformed JSON.`);
  }
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.vstrands)) {
    throw new Error(`Not a cadnano design${name ? ` "${name}"` : ""}: missing "vstrands" array.`);
  }

  const acc = newAccum();
  if (doc.name) acc.title = String(doc.name);

  // Honeycomb lattice → (x,y) in nm. A staggered layout so neighbouring helices interlock.
  const lattice = (row: number, col: number): [number, number] => {
    const x = col * HELIX_DIAM_NM * (Math.sqrt(3) / 2);
    const parity = (((row + col) % 2) + 2) % 2;
    const y = row * HELIX_DIAM_NM * 1.5 + parity * HELIX_DIAM_NM * 0.5;
    return [x, y];
  };

  let chainIdx = 0;
  for (const vs of doc.vstrands) {
    if (!vs || typeof vs !== "object") continue;
    const row = Number.isFinite(vs.row) ? (vs.row as number) : 0;
    const col = Number.isFinite(vs.col) ? (vs.col as number) : 0;
    const scafLen = Array.isArray(vs.scaf) ? vs.scaf.length : 0;
    const stapLen = Array.isArray(vs.stap) ? vs.stap.length : 0;
    const nBases = Math.max(scafLen, stapLen);
    if (nBases <= 0) continue;

    const [xnm, ynm] = lattice(row, col);
    const x = xnm * 10;
    const y = ynm * 10;

    let prevIndex = -1;
    const chain = chainIdx++;
    acc.hasChains = true;
    for (let base = 0; base < nBases; base++) {
      if (acc.elements.length >= MAX_ATOMS) break;
      const z = base * DNA_RISE_NM * 10;
      if (pushAtom(acc, x, y, z, P_ELEMENT, chain)) {
        const idx = acc.elements.length - 1;
        if (prevIndex >= 0) {
          acc.bonds.push(prevIndex, idx);
          acc.bondOrders.push(1);
          acc.hasBonds = true;
        }
        prevIndex = idx;
      }
    }
    if (acc.elements.length >= MAX_ATOMS) break;
  }

  return finalize(acc, "cadnano", name);
}

// ---------------------------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------------------------

/**
 * Import an MD-simulation / DNA-nanostructure file by (lowercased) extension. `.json` is
 * ambiguous (also used by many other formats) — we attempt cadnano and return null if it is not
 * cadnano-shaped, letting the caller fall through to other JSON parsers. Returns null for
 * unrecognized extensions.
 */
export function importMolecularSimFile(name: string, text: string): Feature | null {
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  switch (ext) {
    case "gro":
      return parseGro(text, name);
    case "data":
    case "lmp":
    case "lammps":
      return parseLammpsData(text, name);
    case "json":
      try {
        return parseCadnano(text, name);
      } catch {
        return null;
      }
    default:
      return null;
  }
}
