/**
 * Molecular-structure file-format parsers → 3D document {@link MoleculeFeature} objects.
 *
 * Pure, synchronous, dependency-free. Handles the chemistry/crystallography format zoo:
 *   - PDB / ENT (Protein Data Bank)   → {@link parsePdb}
 *   - XYZ (simple cartesian)          → {@link parseXyz}
 *   - MDL MOL / SDF V2000             → {@link parseMol}
 *   - Tripos MOL2                     → {@link parseMol2}
 *   - CIF / mmCIF (crystallography)   → {@link parseCif}
 *
 * All positions are ÅNGSTRÖM (kept as true coordinates; the viewport scales atoms into view).
 * No DOM, no async, no third-party deps. Malformed lines are skipped; a file yielding zero
 * atoms throws a clear Error (never NaN geometry). Atom count is capped (uniform stride
 * subsample) at {@link MAX_ATOMS}.
 *
 * EVERY PARSER HERE REPORTS WHAT THE FILE SAYS AND NOTHING ELSE. It does not fill implicit hydrogens
 * (that would mean inventing a position for each one), it does not infer bonds from coordinates
 * (`../chem/bonds.ts` does that, where the derivation can be labelled as one), and — since the
 * 2026-07 audit — it no longer substitutes carbon for an element symbol it cannot resolve. Four
 * defects fixed in that audit, each of which made a molecule's identity depend on how its file was
 * SPELLED rather than on what it contained:
 *
 *   • {@link elementFromAtomName} read a PDB `" CA "` as CALCIUM. The element symbol occupies columns
 *     13–14 RIGHT-JUSTIFIED (PDB v3.3 §9), so `" CA "` is a carbon named CA (an α-carbon) and `"CA  "`
 *     is calcium — the justification IS the discriminator, and taking "the first one or two letters"
 *     threw it away. Every backbone α-carbon in a file without the element column (76–78) was a metal.
 *   • {@link elementToZ} returned carbon for anything it could not resolve. A typo'd symbol in an XYZ
 *     silently changed the formula; it is a named error now.
 *   • {@link parseMol2} mapped the MOL2 `am` (AMIDE) bond type to 4, the aromatic code. That made
 *     `perceive()` type both ends aromatic, which is what the amide clause of the rotatable-bond test
 *     reads — so a MOL2 peptide decomposed differently from the same peptide written any other way.
 *     An amide is a single bond; its rigidity is perceived from the carbonyl, which is already how
 *     `../chem/topology.ts` finds it. `nc` (not connected) recorded a bond that the file says is not one.
 *   • {@link parseXyz} truncated silently when the count line promised more atoms than the file held.
 *
 * A fifth is a refusal rather than a fix: {@link parseCif} used to read a fractional-coordinate CIF's
 * ASYMMETRIC UNIT as though it were the structure, so a P2₁/c crystal came out as a quarter of its
 * contents with no indication. Symmetry expansion is not implemented, so that case is now a named error.
 */

import { newId } from "@commandagi/3d-core/ids";
import type { Feature, MoleculeFeature } from "@commandagi/3d-core/types";

/** Hard cap on atoms retained; larger structures are uniformly stride-subsampled. */
const MAX_ATOMS = 200_000;

/**
 * Element symbol → atomic number. Covers periods 1–4 in full plus common heavier bio/nano
 * elements (halogens, noble metals, lanthanide markers, etc.). A symbol that is not here is a
 * named error from {@link elementToZ}, never a substitution.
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
  GA: 31,
  GE: 32,
  AS: 33,
  SE: 34,
  BR: 35,
  KR: 36,
  RB: 37,
  SR: 38,
  Y: 39,
  ZR: 40,
  NB: 41,
  MO: 42,
  TC: 43,
  RU: 44,
  RH: 45,
  PD: 46,
  AG: 47,
  CD: 48,
  IN: 49,
  SN: 50,
  SB: 51,
  TE: 52,
  I: 53,
  XE: 54,
  CS: 55,
  BA: 56,
  LA: 57,
  CE: 58,
  PR: 59,
  ND: 60,
  PM: 61,
  SM: 62,
  EU: 63,
  GD: 64,
  TB: 65,
  DY: 66,
  HO: 67,
  ER: 68,
  TM: 69,
  YB: 70,
  LU: 71,
  HF: 72,
  TA: 73,
  W: 74,
  RE: 75,
  OS: 76,
  IR: 77,
  PT: 78,
  AU: 79,
  HG: 80,
  TL: 81,
  PB: 82,
  BI: 83,
  PO: 84,
  AT: 85,
  RN: 86,
  FR: 87,
  RA: 88,
  AC: 89,
  TH: 90,
  PA: 91,
  U: 92,
  NP: 93,
  PU: 94,
  AM: 95,
  CM: 96,
  // Common deuterium marker treated as hydrogen.
  D: 1,
};

/**
 * Map an element symbol (any case, possibly with a charge or isotope tag) to an atomic number.
 *
 * THROWS on a symbol it cannot resolve, and that is the point. It used to return carbon, which meant a
 * typo'd or exotic symbol in an XYZ became a carbon atom with no indication anywhere — the molecule's
 * formula, mass and decomposition were all quietly about a different substance. A reader that cannot
 * determine an element reports it; it does not pick the commonest one.
 */
function elementToZ(symbol: string, where: string): number {
  // Strip anything that is not a letter (charges, isotope tags, position digits) and uppercase.
  const clean = symbol.replace(/[^A-Za-z]/g, "").toUpperCase();
  if (clean && ELEMENT_Z[clean] !== undefined) return ELEMENT_Z[clean];
  // A two-letter then one-letter prefix: "CL3" → CL, "C1" → C. This is a real spelling in every one of
  // these formats (a MOL2 atom type, a CIF label), so it is a reading rather than a fallback.
  const two = clean.slice(0, 2);
  if (ELEMENT_Z[two] !== undefined) return ELEMENT_Z[two];
  const one = clean.slice(0, 1);
  if (ELEMENT_Z[one] !== undefined) return ELEMENT_Z[one];
  throw new Error(
    `"${symbol.trim() || "(blank)"}" is not an element symbol this reader knows, in ${where}. It used to ` +
      `read as carbon, which changed the molecule without saying so.`,
  );
}

/**
 * The element symbol of a PDB atom-name field (columns 13–16) when the element column is absent.
 *
 * THE SYMBOL IS RIGHT-JUSTIFIED IN COLUMNS 13–14 (PDB format v3.3 §9), and that justification is the
 * ONLY thing separating a calcium from an α-carbon: calcium is written `CA  ` and an α-carbon ` CA `.
 * The old rule — "strip the spaces, take the first one or two letters that name an element" — read both
 * as calcium, so every backbone α-carbon in a file without the element column came out a metal, and with
 * it every atom type, every radius and every bond the renderer inferred.
 *
 * A leading digit is the hydrogen-naming convention (`1HB `), where columns 13–14 are `1H` → H.
 */
function elementFromAtomName(atomName: string): string {
  return atomName.slice(0, 2).replace(/[^A-Za-z]/g, "");
}

function isFiniteNum(n: number): boolean {
  return typeof n === "number" && Number.isFinite(n);
}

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

/**
 * Finalize an accumulator into a MoleculeFeature: enforce the atom cap (uniform stride
 * subsample, dropping bonds that reference removed atoms), attach source metadata.
 * Throws if there are zero atoms.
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
      ne.push(elements[i]!);
      nc.push(chains[i] ?? 0);
    }
    // Remap bonds; drop any referencing dropped atoms.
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

/** Push one atom onto the accumulator, validating coordinates. Returns true if accepted. */
function pushAtom(
  acc: AtomAccum,
  x: number,
  y: number,
  z: number,
  z_num: number,
  chain: number,
): boolean {
  if (!isFiniteNum(x) || !isFiniteNum(y) || !isFiniteNum(z)) return false;
  acc.positions.push(x, y, z);
  acc.elements.push(z_num);
  acc.chains.push(chain);
  return true;
}

// ---------------------------------------------------------------------------------------------
// PDB
// ---------------------------------------------------------------------------------------------

/**
 * Parse a PDB / ENT file. Fixed-column ATOM/HETATM records; CONECT bond records; title from
 * HEADER/COMPND/TITLE. Positions in Å. If no CONECT records, bonds are left empty (renderer
 * infers by distance).
 */
export function parsePdb(text: string, name?: string): MoleculeFeature {
  const acc = newAccum();
  const lines = text.split(/\r?\n/);

  // serial (as written in the file) → 0-based atom index in acc.
  const serialToIndex = new Map<number, number>();
  const chainMap = new Map<string, number>();
  const conectPairs: Array<[number, number]> = []; // raw serials

  let title = "";

  for (const line of lines) {
    const rec = line.slice(0, 6).trim();
    if (rec === "ATOM" || rec === "HETATM") {
      // 1-indexed columns → 0-indexed slice.
      const serialStr = line.slice(6, 11).trim();
      const atomName = line.slice(12, 16);
      const chainId = line.slice(21, 22).trim();
      const xStr = line.slice(30, 38).trim();
      const yStr = line.slice(38, 46).trim();
      const zStr = line.slice(46, 54).trim();
      const elemCol = line.slice(76, 78).trim();

      const x = parseFloat(xStr);
      const y = parseFloat(yStr);
      const z = parseFloat(zStr);

      const symbol = elemCol || elementFromAtomName(atomName);
      const zNum = elementToZ(symbol, `the PDB ${rec} record "${line.slice(0, 30).trimEnd()}"`);

      let chain = 0;
      if (chainId) {
        if (!chainMap.has(chainId)) chainMap.set(chainId, chainMap.size);
        chain = chainMap.get(chainId)!;
        acc.hasChains = true;
      }

      const ok = pushAtom(acc, x, y, z, zNum, chain);
      if (ok) {
        const serial = parseInt(serialStr, 10);
        if (Number.isFinite(serial)) {
          serialToIndex.set(serial, acc.elements.length - 1);
        }
      }
    } else if (rec === "CONECT") {
      const a = parseInt(line.slice(6, 11).trim(), 10);
      if (!Number.isFinite(a)) continue;
      const cols = [line.slice(11, 16), line.slice(16, 21), line.slice(21, 26), line.slice(26, 31)];
      for (const c of cols) {
        const b = parseInt(c.trim(), 10);
        if (Number.isFinite(b)) conectPairs.push([a, b]);
      }
    } else if (rec === "HEADER" || rec === "TITLE" || rec === "COMPND") {
      if (!title) {
        const t = line.slice(10).trim();
        if (t) title = t;
      }
    }
  }

  // Resolve CONECT serials → 0-based indices; dedupe undirected pairs.
  const seen = new Set<string>();
  for (const [a, b] of conectPairs) {
    const ia = serialToIndex.get(a);
    const ib = serialToIndex.get(b);
    if (ia === undefined || ib === undefined || ia === ib) continue;
    const key = ia < ib ? `${ia}_${ib}` : `${ib}_${ia}`;
    if (seen.has(key)) continue;
    seen.add(key);
    acc.bonds.push(ia, ib);
    acc.bondOrders.push(1);
    acc.hasBonds = true;
  }

  if (title) acc.title = title;
  return finalize(acc, "pdb", name);
}

// ---------------------------------------------------------------------------------------------
// XYZ
// ---------------------------------------------------------------------------------------------

/**
 * Parse an XYZ file: line 1 = atom count, line 2 = comment (used as title), then N lines of
 * `Element x y z`. No bonds. Coordinates Å.
 *
 * THE COUNT LINE IS AUTHORITATIVE IN BOTH DIRECTIONS. Reading only the first `N` atom lines is what
 * makes a multi-frame trajectory read as its first frame rather than as one impossible molecule; and
 * reading FEWER than `N` means the file is truncated or malformed, which is now a named error. It used
 * to be a silent short read — a molecule missing however many atoms the damage cost, with a formula and
 * a decomposition that looked entirely ordinary.
 */
export function parseXyz(text: string, name?: string): MoleculeFeature {
  const acc = newAccum();
  const lines = text.split(/\r?\n/);

  let idx = 0;
  // Skip leading blank lines.
  while (idx < lines.length && (lines[idx] ?? "").trim() === "") idx++;

  const declared = parseInt((lines[idx] ?? "").trim(), 10);
  idx++;
  const comment = (lines[idx] ?? "").trim();
  idx++;
  if (comment) acc.title = comment;

  const limit = Number.isFinite(declared) && declared > 0 ? declared : Infinity;
  let read = 0;
  for (; idx < lines.length && read < limit; idx++) {
    const line = (lines[idx] ?? "").trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 4) continue;
    const zNum = elementToZ(parts[0] ?? "", `the XYZ atom line "${line}"`);
    const x = parseFloat(parts[1] ?? "");
    const y = parseFloat(parts[2] ?? "");
    const z = parseFloat(parts[3] ?? "");
    if (pushAtom(acc, x, y, z, zNum, 0)) read++;
  }

  if (Number.isFinite(limit) && read < limit) {
    throw new Error(
      `this XYZ file declares ${limit} atoms and only ${read} usable atom lines follow${
        name ? ` in "${name}"` : ""
      }. Reading the ${read} it has would be a different molecule from the one it says it is.`,
    );
  }

  return finalize(acc, "xyz", name);
}

// ---------------------------------------------------------------------------------------------
// MDL MOL / SDF V2000
// ---------------------------------------------------------------------------------------------

/**
 * Parse an MDL MOL or SDF (V2000) file. Only the FIRST record of a multi-record SDF is parsed
 * (up to `M  END`). Counts line (4th line): atoms at cols 1–3, bonds at cols 4–6. Atom lines
 * `x y z element`; bond lines `aaabbbttt`. Coordinates Å.
 *
 * HYDROGENS ARE THE FILE'S. A hydrogen-suppressed molfile stays hydrogen-suppressed here, even though
 * MDL defines the implicit count by a valence model and `../chem/smiles.ts` fills exactly that way for
 * SMILES. The difference is not an oversight: a SMILES has no coordinates, so its hydrogens are placed
 * by the same projection that placed everything else, while a molfile HAS coordinates — every hydrogen
 * added here would need a position nobody measured. Inventing six positions to make benzene read C6H6
 * is worse than reading the six carbons the block actually lists, so the reading says
 * `hydrogens: "as-written"` and lets the count be a fact about the text.
 *
 * V3000 is refused by name rather than misread: its counts line carries zeros, so the old code failed
 * with "invalid counts line" and left the reason to be guessed at.
 */
export function parseMol(text: string, name?: string): MoleculeFeature {
  const acc = newAccum();
  const lines = text.split(/\r?\n/);

  // Header block: line 1 = molecule name/title, lines 2–3 = program/comment, line 4 = counts.
  const title = (lines[0] ?? "").trim();
  if (title) acc.title = title;

  const countsLine = lines[3] ?? "";
  if (/v3000/i.test(countsLine)) {
    throw new Error(
      `this is a V3000 molfile${name ? ` ("${name}")` : ""} and this reader implements V2000 only. Its ` +
        `atoms are in \`M  V30\` blocks that nothing here reads — export it as V2000, or as an SDF.`,
    );
  }
  const atomCount = parseInt(countsLine.slice(0, 3).trim(), 10);
  const bondCount = parseInt(countsLine.slice(3, 6).trim(), 10);

  if (!Number.isFinite(atomCount) || atomCount <= 0) {
    throw new Error(`Invalid MOL/SDF counts line while parsing${name ? ` "${name}"` : ""}.`);
  }

  const atomStart = 4;
  // 0-based atom index in acc for each MOL atom slot (some may be rejected → -1).
  const molIndexToAcc: number[] = [];

  for (let i = 0; i < atomCount; i++) {
    const line = lines[atomStart + i];
    if (line === undefined) break;
    // Fields are whitespace-separated in practice: x y z element … — but the format is fixed-width
    // (%10.4f×3 then the symbol at column 32), and a coordinate that fills its whole field runs into
    // the next one. So the whitespace reading is tried first (it tolerates the loose files most tools
    // write) and the COLUMNS are the fallback, rather than the atom being dropped.
    let parts = line.trim().split(/\s+/);
    if (parts.length < 4) {
      parts = [line.slice(0, 10), line.slice(10, 20), line.slice(20, 30), line.slice(31, 34)].map(
        (f) => f.trim(),
      );
    }
    if (parts.length < 4 || !parts[3]) {
      molIndexToAcc.push(-1);
      continue;
    }
    const x = parseFloat(parts[0] ?? "");
    const y = parseFloat(parts[1] ?? "");
    const z = parseFloat(parts[2] ?? "");
    const zNum = elementToZ(parts[3] ?? "", `the molfile atom line "${line.trim()}"`);
    if (pushAtom(acc, x, y, z, zNum, 0)) {
      molIndexToAcc.push(acc.elements.length - 1);
    } else {
      molIndexToAcc.push(-1);
    }
  }

  const bondStart = atomStart + atomCount;
  const bCount = Number.isFinite(bondCount) && bondCount > 0 ? bondCount : 0;
  for (let i = 0; i < bCount; i++) {
    const line = lines[bondStart + i];
    if (line === undefined) break;
    if (line.startsWith("M   END") || line.trim() === "M  END") break;
    // Fixed 3-wide fields; fall back to whitespace split if that yields junk.
    let a1 = parseInt(line.slice(0, 3).trim(), 10);
    let a2 = parseInt(line.slice(3, 6).trim(), 10);
    let bt = parseInt(line.slice(6, 9).trim(), 10);
    if (!Number.isFinite(a1) || !Number.isFinite(a2)) {
      const p = line.trim().split(/\s+/);
      a1 = parseInt(p[0] ?? "", 10);
      a2 = parseInt(p[1] ?? "", 10);
      bt = parseInt(p[2] ?? "", 10);
    }
    if (!Number.isFinite(a1) || !Number.isFinite(a2)) continue;
    const ia = molIndexToAcc[a1 - 1];
    const ib = molIndexToAcc[a2 - 1];
    if (ia === undefined || ib === undefined || ia < 0 || ib < 0 || ia === ib) continue;
    acc.bonds.push(ia, ib);
    acc.bondOrders.push(Number.isFinite(bt) && bt > 0 ? bt : 1);
    acc.hasBonds = true;
  }

  return finalize(acc, "mol", name);
}

// ---------------------------------------------------------------------------------------------
// Tripos MOL2
// ---------------------------------------------------------------------------------------------

/**
 * Parse a Tripos MOL2 file: `@<TRIPOS>ATOM` (id name x y z atom_type ...; element from the part
 * of atom_type before the '.') and `@<TRIPOS>BOND` (id origin target type; atoms 1-based).
 * Coordinates Å.
 */
export function parseMol2(text: string, name?: string): MoleculeFeature {
  const acc = newAccum();
  const lines = text.split(/\r?\n/);

  type Section = "none" | "molecule" | "atom" | "bond" | "other";
  let section: Section = "none";
  let moleculeNameLinePending = false;

  // MOL2 atom ids are 1-based and usually contiguous; map explicit id → acc index.
  const idToAcc = new Map<number, number>();

  for (const raw of lines) {
    const line = raw;
    const trimmed = line.trim();
    if (trimmed.startsWith("@<TRIPOS>")) {
      const tag = trimmed.slice("@<TRIPOS>".length).toUpperCase();
      if (tag === "ATOM") section = "atom";
      else if (tag === "BOND") section = "bond";
      else if (tag === "MOLECULE") {
        section = "molecule";
        moleculeNameLinePending = true;
      } else section = "other";
      continue;
    }
    if (!trimmed) continue;

    switch (section) {
      case "molecule": {
        if (moleculeNameLinePending) {
          if (!acc.title) acc.title = trimmed;
          moleculeNameLinePending = false;
        }
        break;
      }
      case "atom": {
        const parts = trimmed.split(/\s+/);
        if (parts.length < 6) break;
        const id = parseInt(parts[0] ?? "", 10);
        const x = parseFloat(parts[2] ?? "");
        const y = parseFloat(parts[3] ?? "");
        const z = parseFloat(parts[4] ?? "");
        const atomType = parts[5] ?? "";
        const symbol = atomType.split(".")[0] ?? "";
        const zNum = elementToZ(symbol, `the MOL2 atom line "${trimmed}"`);
        if (pushAtom(acc, x, y, z, zNum, 0)) {
          if (Number.isFinite(id)) idToAcc.set(id, acc.elements.length - 1);
        }
        break;
      }
      case "bond": {
        const parts = trimmed.split(/\s+/);
        if (parts.length < 4) break;
        const a = parseInt(parts[1] ?? "", 10);
        const b = parseInt(parts[2] ?? "", 10);
        const typeStr = parts[3] ?? "";
        const ia = idToAcc.get(a);
        const ib = idToAcc.get(b);
        if (ia === undefined || ib === undefined || ia === ib) break;
        const order = mol2BondOrder(typeStr);
        // `nc` and `du` are the two MOL2 codes that are not a chemical bond at all. Recording them as
        // one joined atoms the file says are not joined — which merges two components into one.
        if (order === null) break;
        acc.bonds.push(ia, ib);
        acc.bondOrders.push(order);
        acc.hasBonds = true;
        break;
      }
      default:
        break;
    }
  }

  return finalize(acc, "mol2", name);
}

/**
 * A MOL2 bond code as an order, or `null` for a code that is not a bond.
 *
 * `am` USED TO RETURN 4 — the aromatic code — and that was a real error with a downstream consequence,
 * not a cosmetic one. `perceive()` in `sim/forcefield.ts` marks both ends of an explicit order-4 bond
 * aromatic, so a MOL2 amide typed its nitrogen `NA` (aromatic-ring N) instead of `N` (amide N); and the
 * amide clause of the rotatable-bond test in `../chem/topology.ts` reads exactly that type. So the same
 * peptide decomposed into different rigid units depending on whether it arrived as a MOL2 or as anything
 * else — a molecule whose structure depended on how it was spelled.
 *
 * An amide is a SINGLE bond. Its rigidity is a perceived property (a nitrogen next to a carbonyl), which
 * is already how the decomposition finds it, and saying so here costs nothing and asserts nothing.
 */
function mol2BondOrder(type: string): number | null {
  switch (type.toLowerCase()) {
    case "1":
      return 1;
    case "2":
      return 2;
    case "3":
      return 3;
    case "ar":
      return 4; // aromatic — the convention `MoleculeFeature.bondOrders` documents
    case "am":
      return 1; // amide: a single bond whose rigidity is perceived, never a fractional order
    case "nc": // "not connected" — the file is stating the absence of a bond
    case "du": // a dummy bond, which is not a chemical one
      return null;
    default: {
      const n = parseInt(type, 10);
      // `un` (unknown) and anything unrecognised read as a single connection: the file asserts the two
      // atoms are joined, and single is the only order that claims nothing beyond that.
      return Number.isFinite(n) && n > 0 ? n : 1;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// CIF / mmCIF
// ---------------------------------------------------------------------------------------------

/**
 * Parse a CIF / mmCIF file. Supports:
 *   (a) small-molecule CIF: `_atom_site_fract_x/y/z` + `_cell_length_*` + `_cell_angle_*`
 *       (fractional → cartesian via the cell), element from `_atom_site_type_symbol`/`_atom_site_label`.
 *   (b) mmCIF: `_atom_site.Cartn_x/y/z` + `_atom_site.type_symbol` + `_atom_site.label_asym_id`.
 * Bonds are left empty (inferred by distance). Throws if no atoms are found.
 *
 * SYMMETRY EXPANSION IS NOT IMPLEMENTED, AND THE CASE THAT NEEDS IT IS NOW REFUSED. A small-molecule CIF
 * states its atoms as the ASYMMETRIC UNIT and its space group as the recipe for the rest: in P2₁/c that
 * is a quarter of the cell's contents. Reading those atoms as though they were the structure produced a
 * molecule with a quarter of its parts, a wrong formula and a decomposition full of fragments that are
 * fragments of nothing — with no indication anywhere that anything was missing. So a FRACTIONAL-coordinate
 * CIF whose space group is not P1 is a named error naming the group.
 *
 * An mmCIF is unaffected and deliberately so: its `_atom_site.Cartn_*` records are the deposited
 * coordinates of the whole modelled assembly, and its space group describes the crystal the assembly was
 * measured in rather than a recipe its atom list is missing pieces of.
 */
export function parseCif(text: string, name?: string): MoleculeFeature {
  const acc = newAccum();
  const lines = text.split(/\r?\n/);

  // --- pass 1: scalar cell params + a data_ title ---
  let a = NaN,
    b = NaN,
    c = NaN,
    alpha = NaN,
    beta = NaN,
    gamma = NaN;
  let title = "";
  let spaceGroup = "";
  /** Set when an atom's position came from FRACTIONAL coordinates — the case symmetry expansion is for. */
  let usedFractional = false;

  const scalar = (line: string, key: string): string | undefined => {
    const t = line.trim();
    if (t.toLowerCase().startsWith(key.toLowerCase())) {
      const rest = t.slice(key.length).trim();
      return rest;
    }
    return undefined;
  };

  const stripUncertainty = (s: string | undefined): number => {
    if (s === undefined) return NaN;
    // Remove trailing "(3)" standard-uncertainty and quotes.
    const cleaned = s
      .replace(/\(.*?\)/g, "")
      .replace(/['"]/g, "")
      .trim();
    return parseFloat(cleaned);
  };

  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith("data_")) {
      if (!title) title = t.slice("data_".length).trim();
      continue;
    }
    let v: string | undefined;
    if ((v = scalar(t, "_cell_length_a")) !== undefined) a = stripUncertainty(v);
    else if ((v = scalar(t, "_cell_length_b")) !== undefined) b = stripUncertainty(v);
    else if ((v = scalar(t, "_cell_length_c")) !== undefined) c = stripUncertainty(v);
    else if ((v = scalar(t, "_cell_angle_alpha")) !== undefined) alpha = stripUncertainty(v);
    else if ((v = scalar(t, "_cell_angle_beta")) !== undefined) beta = stripUncertainty(v);
    else if ((v = scalar(t, "_cell_angle_gamma")) !== undefined) gamma = stripUncertainty(v);
    else if (!spaceGroup && (v = scalar(t, "_symmetry_space_group_name_H-M")) !== undefined)
      spaceGroup = v;
    else if (!spaceGroup && (v = scalar(t, "_space_group_name_H-M_alt")) !== undefined)
      spaceGroup = v;
  }

  const symmetryOps = countCifSymmetryOps(lines);

  const hasCell =
    isFiniteNum(a) &&
    isFiniteNum(b) &&
    isFiniteNum(c) &&
    isFiniteNum(alpha) &&
    isFiniteNum(beta) &&
    isFiniteNum(gamma);
  if (hasCell) {
    acc.cell = [a, b, c, alpha, beta, gamma];
  }

  // Fractional → cartesian conversion matrix (standard crystallographic convention).
  const fractToCart = hasCell ? buildFractToCart(a, b, c, alpha, beta, gamma) : null;

  // --- pass 2: find the atom_site loop and read rows ---
  // Tags we care about → an internal role.
  type Role =
    | "fract_x"
    | "fract_y"
    | "fract_z"
    | "cart_x"
    | "cart_y"
    | "cart_z"
    | "symbol"
    | "label"
    | "chain";

  const TAG_ROLE: Record<string, Role> = {
    _atom_site_fract_x: "fract_x",
    _atom_site_fract_y: "fract_y",
    _atom_site_fract_z: "fract_z",
    "_atom_site.cartn_x": "cart_x",
    "_atom_site.cartn_y": "cart_y",
    "_atom_site.cartn_z": "cart_z",
    "_atom_site.type_symbol": "symbol",
    _atom_site_type_symbol: "symbol",
    "_atom_site.label_atom_id": "label",
    _atom_site_label: "label",
    "_atom_site.label_asym_id": "chain",
    "_atom_site.auth_asym_id": "chain",
  };

  const chainMap = new Map<string, number>();

  let i = 0;
  while (i < lines.length) {
    const t = (lines[i] ?? "").trim();
    if (t.toLowerCase() !== "loop_") {
      i++;
      continue;
    }
    // Collect the tag header of this loop.
    i++;
    const tags: string[] = [];
    while (i < lines.length) {
      const tt = (lines[i] ?? "").trim();
      if (tt.startsWith("_")) {
        tags.push(tt.split(/\s+/)[0] ?? tt);
        i++;
      } else {
        break;
      }
    }

    // Is this an atom_site loop?
    const roleOfCol: (Role | null)[] = tags.map((tag) => TAG_ROLE[tag.toLowerCase()] ?? null);
    const isAtomLoop =
      roleOfCol.some((r) => r !== null) &&
      tags.some((tag) => tag.toLowerCase().startsWith("_atom_site"));

    if (!isAtomLoop) {
      // Not our loop; continue scanning from current position (don't consume rows).
      continue;
    }

    // Read data rows until the next loop_/tag/data_/blank-terminator.
    const nCols = tags.length;
    while (i < lines.length) {
      const rowLine = lines[i] ?? "";
      const rt = rowLine.trim();
      if (
        rt === "" ||
        rt.startsWith("_") ||
        rt.toLowerCase() === "loop_" ||
        rt.startsWith("data_") ||
        rt.startsWith("#")
      ) {
        break;
      }
      i++;
      const fields = tokenizeCifRow(rt);
      if (fields.length < nCols) continue;

      let fx = NaN,
        fy = NaN,
        fz = NaN,
        cx = NaN,
        cy = NaN,
        cz = NaN;
      let symbol = "";
      let label = "";
      let chainKey = "";

      for (let col = 0; col < nCols; col++) {
        const role = roleOfCol[col];
        if (!role) continue;
        const raw = fields[col] ?? "";
        switch (role) {
          case "fract_x":
            fx = parseCifNum(raw);
            break;
          case "fract_y":
            fy = parseCifNum(raw);
            break;
          case "fract_z":
            fz = parseCifNum(raw);
            break;
          case "cart_x":
            cx = parseCifNum(raw);
            break;
          case "cart_y":
            cy = parseCifNum(raw);
            break;
          case "cart_z":
            cz = parseCifNum(raw);
            break;
          case "symbol":
            symbol = raw === "." || raw === "?" ? "" : raw;
            break;
          case "label":
            label = raw;
            break;
          case "chain":
            chainKey = raw;
            break;
        }
      }

      let x: number, y: number, z: number;
      if (isFiniteNum(cx) && isFiniteNum(cy) && isFiniteNum(cz)) {
        x = cx;
        y = cy;
        z = cz;
      } else if (isFiniteNum(fx) && isFiniteNum(fy) && isFiniteNum(fz) && fractToCart) {
        [x, y, z] = fractToCart(fx, fy, fz);
        usedFractional = true;
      } else {
        continue; // no usable coordinate
      }

      const sym = symbol || label;
      const zNum = elementToZ(sym, `the CIF atom_site row "${rt}"`);

      let chain = 0;
      if (chainKey && chainKey !== "." && chainKey !== "?") {
        if (!chainMap.has(chainKey)) chainMap.set(chainKey, chainMap.size);
        chain = chainMap.get(chainKey)!;
        acc.hasChains = true;
      }

      pushAtom(acc, x, y, z, zNum, chain);
    }
    // Continue scanning for further loops (unlikely to be another atom loop, but safe).
  }

  if (usedFractional && needsSymmetryExpansion(spaceGroup, symmetryOps)) {
    const what =
      symmetryOps > 1
        ? `${symmetryOps} symmetry operations`
        : `the space group ${spaceGroup.trim()}`;
    throw new Error(
      `this CIF states its atoms as fractional coordinates in an ASYMMETRIC UNIT and declares ${what}, so ` +
        `the ${acc.elements.length} atoms it lists are a fraction of the cell's contents. Symmetry ` +
        `expansion is not implemented here, and reading the fraction would be a molecule with pieces ` +
        `missing and no sign that anything was. Export it as a P1 CIF, or as an XYZ / molfile of the ` +
        `molecule itself.`,
    );
  }

  if (title) acc.title = title;
  return finalize(acc, "cif", name);
}

/**
 * How many symmetry operations a CIF's `_symmetry_equiv_pos_as_xyz` / `_space_group_symop_operation_xyz`
 * loop lists. Zero when the file has no such loop (the space-group NAME is then the only evidence).
 */
function countCifSymmetryOps(lines: string[]): number {
  const OP_TAGS = ["_symmetry_equiv_pos_as_xyz", "_space_group_symop_operation_xyz"];
  let count = 0;
  let i = 0;
  while (i < lines.length) {
    if ((lines[i] ?? "").trim().toLowerCase() !== "loop_") {
      i++;
      continue;
    }
    i++;
    const tags: string[] = [];
    while (i < lines.length && (lines[i] ?? "").trim().startsWith("_")) {
      tags.push(((lines[i] ?? "").trim().split(/\s+/)[0] ?? "").toLowerCase());
      i++;
    }
    if (!tags.some((t) => OP_TAGS.includes(t))) continue;
    while (i < lines.length) {
      const row = (lines[i] ?? "").trim();
      if (
        row === "" ||
        row.startsWith("_") ||
        row.startsWith("#") ||
        row.toLowerCase() === "loop_" ||
        row.startsWith("data_")
      )
        break;
      count++;
      i++;
    }
  }
  return count;
}

/**
 * Whether the atoms a CIF lists are only part of its cell's contents.
 *
 * An explicit operation loop is the direct evidence and settles it. Failing that, the space-group NAME
 * does: P1 is the one group whose asymmetric unit IS the cell, so anything else — including P-1, which
 * looks harmless and has two operations — means the file is stating half or less of what it contains.
 */
function needsSymmetryExpansion(spaceGroup: string, symmetryOps: number): boolean {
  if (symmetryOps > 1) return true;
  const normalized = spaceGroup.replace(/['"\s]/g, "").toLowerCase();
  if (!normalized) return false;
  return normalized !== "p1";
}

/** Parse a CIF numeric value, stripping standard-uncertainty parentheses. */
function parseCifNum(s: string): number {
  if (s === undefined || s === null) return NaN;
  const cleaned = s
    .replace(/\(.*?\)/g, "")
    .replace(/['"]/g, "")
    .trim();
  if (cleaned === "" || cleaned === "." || cleaned === "?") return NaN;
  return parseFloat(cleaned);
}

/** Tokenize a CIF data row honoring single/double-quoted multi-word tokens. */
function tokenizeCifRow(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = line.length;
  const isWs = (ch: string | undefined) => ch !== undefined && /\s/.test(ch);
  while (i < n) {
    // Skip whitespace.
    while (i < n && isWs(line[i])) i++;
    if (i >= n) break;
    const ch = line[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      const start = i;
      while (i < n) {
        if (line[i] === quote && (i + 1 >= n || isWs(line[i + 1]))) {
          break;
        }
        i++;
      }
      out.push(line.slice(start, i));
      i++; // skip closing quote
    } else {
      const start = i;
      while (i < n && !isWs(line[i])) i++;
      out.push(line.slice(start, i));
    }
  }
  return out;
}

/**
 * Build a fractional→cartesian conversion function from unit-cell parameters
 * (a,b,c in Å; α,β,γ in degrees) using the standard crystallographic matrix.
 */
function buildFractToCart(
  a: number,
  b: number,
  c: number,
  alphaDeg: number,
  betaDeg: number,
  gammaDeg: number,
): (fx: number, fy: number, fz: number) => [number, number, number] {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const al = toRad(alphaDeg);
  const be = toRad(betaDeg);
  const ga = toRad(gammaDeg);
  const cosAl = Math.cos(al);
  const cosBe = Math.cos(be);
  const cosGa = Math.cos(ga);
  const sinGa = Math.sin(ga);

  const volFactor = Math.sqrt(
    Math.max(0, 1 - cosAl * cosAl - cosBe * cosBe - cosGa * cosGa + 2 * cosAl * cosBe * cosGa),
  );

  // Matrix columns map (fx,fy,fz) → (x,y,z).
  const m00 = a;
  const m01 = b * cosGa;
  const m02 = c * cosBe;
  const m11 = b * sinGa;
  const m12 = c * ((cosAl - cosBe * cosGa) / (sinGa || 1));
  const m22 = c * (volFactor / (sinGa || 1));

  return (fx: number, fy: number, fz: number): [number, number, number] => {
    const x = m00 * fx + m01 * fy + m02 * fz;
    const y = m11 * fy + m12 * fz;
    const z = m22 * fz;
    return [x, y, z];
  };
}

// ---------------------------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------------------------

/**
 * Import a molecular-structure file by (lowercased) extension. Returns null for unrecognized
 * extensions. Throws (via the underlying parser) if a recognized format yields zero atoms.
 */
export function importMolecularFile(name: string, text: string): Feature | null {
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  switch (ext) {
    case "pdb":
    case "ent":
      return parsePdb(text, name);
    case "xyz":
      return parseXyz(text, name);
    case "mol":
    case "sdf":
      return parseMol(text, name);
    case "mol2":
      return parseMol2(text, name);
    case "cif":
    case "mmcif":
      return parseCif(text, name);
    default:
      return null;
  }
}
