/**
 * THE NOTATIONS A MOLECULE MAY BE WRITTEN IN — and the strings that only POINT AT one.
 *
 * A `structure` node names a NOTATION and the reader for it is handed to the evaluation
 * (`model/stage-graph.ts` → `StageCtx.readers`). Exactly one notation used to be registered, SMILES,
 * while `../io/molecular.ts` already shipped five more readers that the studio's file-import path has
 * used all along. So most of this module is WIRING: the readers that existed become notations a user can
 * select and paste into, and every one of them is asserted against a published structure.
 *
 * ── THE DISTINCTION THIS MODULE IS ORGANISED AROUND ────────────────────────────────────────────────
 *
 * Not every string a chemist types is a structure. There are two kinds and conflating them is the exact
 * fabrication this package refuses:
 *
 *   NOTATIONS THAT CONTAIN THE STRUCTURE ({@link STRUCTURE_NOTATIONS}) — SMILES, MDL molfile/SDF, Tripos
 *   MOL2, XYZ, PDB, CIF. The bytes determine the atoms. Reading one is a local, pure computation, so it
 *   can be a `structure` node.
 *
 *   IDENTIFIERS THAT MERELY REFER TO A STRUCTURE ({@link IDENTIFIER_NOTATIONS}) — an InChIKey (a hash,
 *   deliberately not invertible), a CAS registry number, a PubChem CID, an IUPAC or trade name. NO local
 *   computation turns these into atoms. Each is listed, named, and REFUSED with the reason and with what
 *   would actually be needed, because the alternatives are both unacceptable: a silent empty bundle, or a
 *   guess. They are listed rather than omitted because a user WILL paste one — see the recognizer below.
 *
 * ── THE RECOGNIZER, AND THE SILENT WRONG MOLECULE IT PREVENTS ──────────────────────────────────────
 *
 * `parseSmiles("BSYNRYMUTXBXSQ-UHFFFAOYSA-N")` does not fail. Every character in an InChIKey is a legal
 * SMILES token — B is boron, S is sulfur, `-` is an explicit single bond — so an InChIKey pasted into the
 * structure box comes out as a twenty-five-atom molecule that exists nowhere in chemistry, with a formula,
 * a decomposition and a picture. That is the worst possible outcome: not an error, an answer. So
 * {@link identifierIn} runs BEFORE any reader and refuses text that is unmistakably an identifier, in
 * every notation (an InChIKey is not a molfile either).
 *
 * ── INCHI: REFUSED, AND WHY IT IS REFUSED RATHER THAN PARTIALLY READ ───────────────────────────────
 *
 * InChI genuinely contains a structure, so it is the one identifier-shaped string that could have been a
 * notation. It is refused anyway, and the reason is specific rather than a shrug about difficulty:
 *
 *   1. THE INCHI CONNECTION LAYER CARRIES NO BOND ORDERS. `/c` is a bare connection table and `/h` is a
 *      hydrogen count per atom; neither says which bonds are double, triple or aromatic. Recovering them
 *      is a valence-reconstruction algorithm (what the reference C library does on the way back), and its
 *      output for a conjugated or charged system is a CHOICE among Kekulé/tautomer forms. Every bond order
 *      this repository would have to write for an InChI would be one nobody stated — which is exactly
 *      "no guessed bond orders".
 *   2. STANDARD INCHI NORMALISES MOBILE HYDROGENS. A `/h` layer with `(H,7,8)` says a hydrogen is shared
 *      between two positions ON PURPOSE: the tautomer the user drew was deliberately destroyed on the way
 *      in. No parser recovers it, however correct.
 *
 * A partial parser reading `/c` and `/h` and dropping `/q`, `/p`, `/b`, `/t`, `/m`, `/s` would produce a
 * molecule with the wrong protonation and the wrong stereoisomer while looking entirely right — and it
 * would do so for exactly the molecules a chemist reaches for an InChI to be precise about. An InChI that
 * produces the wrong molecule is worse than one that is refused, so this refuses, and the refusal says
 * which layer is the obstacle so a later implementation knows what it has to earn.
 *
 * SMARTS is absent for a different reason and it is not a limitation: a SMARTS is a QUERY. It matches
 * molecules; it is not one, and it has no atoms of its own to put in a document.
 *
 * PURE: no DOM, no network, no solver. One reader per notation, in one place.
 */

import { inferBondsByDistance } from "./bonds";
import { smilesToMoleculeFeature, SMILES_SOURCE_FORMAT } from "./smiles";
import { parseCif, parseMol, parseMol2, parsePdb, parseXyz } from "../io/molecular";
import type { MoleculeFeature } from "@commandagi/3d-core/types";

/**
 * The ceiling on the text of ONE structure node, in characters.
 *
 * A notation's text is a PARAM on a graph node — it is serialized with the document, hashed on every
 * evaluation and shown in a dock — so it is bounded like every other authored thing in a graph. Past this
 * the right shape is a FILE whose feature the document carries (the import path), not a string in a node,
 * and exceeding it is a named error saying so rather than a document that is slow for no visible reason.
 */
export const MAX_STRUCTURE_TEXT = 64 * 1024;

/** Where a reading's coordinates came from. */
export type CoordinateProvenance =
  /** The notation states them — they are the file's own numbers. */
  | "stated"
  /** This package computed them from connectivity. A picture, never a conformer. */
  | "projected";

/** Where a reading's bond table came from. */
export type BondProvenance =
  /** The notation carries one. */
  | "stated"
  /** Derived from the stated coordinates by covalent radius — see `./bonds.ts`. */
  | "inferred";

/** Which hydrogens a reading holds. */
export type HydrogenProvenance =
  /** Exactly the atoms the text lists. A text that suppresses hydrogens yields a structure without them. */
  | "as-written"
  /** Filled up to each atom's valence, because the notation defines them implicitly. */
  | "filled-by-valence";

/**
 * The three things a reader is REQUIRED to state about what it read.
 *
 * Published on the `structure` node's signal and shown in the studio's Definition facts, because all
 * three change what the numbers downstream mean: an inferred bond is not an asserted one, a projected
 * coordinate is not a measured one, and a molecule whose text suppressed its hydrogens has a different
 * atom count from the same molecule spelled with them. Stating them is what keeps the difference a FACT
 * ABOUT THE TEXT rather than a defect hiding in a formula.
 */
export interface ReadingProvenance {
  coordinates: CoordinateProvenance;
  bonds: BondProvenance;
  hydrogens: HydrogenProvenance;
}

/** A molecule read out of a notation, with the provenance of everything in it. */
export interface StructureRead {
  feature: MoleculeFeature;
  provenance: ReadingProvenance;
}

/** A notation that CONTAINS a structure — one a `structure` node can name. */
export interface StructureNotation {
  /** The key a `structure` node names and `StageCtx.readers` is looked up by. */
  key: string;
  label: string;
  /** The `MoleculeFeature.source.format` this notation's reader stamps. The provenance check keys on it. */
  sourceFormat: string;
  /** A single line (typed) or a multi-line block (pasted). Decides which control the studio offers. */
  shape: "line" | "block";
  /** File extensions this notation is normally carried in, without dots. */
  extensions: string[];
  /** One sentence a user reads before choosing it. States the limit, not the sales pitch. */
  hint: string;
  placeholder: string;
  read: (text: string, name?: string) => StructureRead;
}

/** A string that merely REFERS to a structure. Listed so it can be refused by name, never read. */
export interface IdentifierNotation {
  key: string;
  label: string;
  /** Why no local computation turns this into atoms, and what would be needed instead. */
  reason: string;
  /** Recognize the string form, so a paste into a structure box is refused rather than mis-read. */
  matches: (text: string) => boolean;
  example: string;
}

// ── The identifiers, and why each one cannot become a molecule here ─────────────────────────────────
//
// The one resolver this application has is the PubChem proxy behind `/chemistry/structure`, and it is
// keyed by SMILES (`/compound/smiles/…`). So there is genuinely nothing in this system that turns any of
// the strings below into atoms — which is what each `reason` says, in the words a user can act on.

const LOOKUP_NOTE =
  "Resolving one needs a lookup against a compound database. The only structure resolver this app has is " +
  "keyed by SMILES, so nothing here can turn this string into atoms — paste the structure itself instead.";

export const IDENTIFIER_NOTATIONS: readonly IdentifierNotation[] = Object.freeze([
  {
    key: "inchi",
    label: "InChI",
    example: "InChI=1S/C6H6/c1-2-4-6-5-3-1/h1-6H",
    reason:
      "An InChI does contain a structure, and it is refused for a specific reason rather than for " +
      "difficulty: its connection layer carries NO BOND ORDERS (recovering them is a valence " +
      "reconstruction that CHOOSES among Kekulé and tautomer forms), and standard InChI normalises mobile " +
      "hydrogens, which destroys the tautomer on the way in. A reader that filled either in would produce " +
      "a molecule nobody stated, for exactly the molecules an InChI is used to be precise about.",
    matches: (t) => /^InChI=1S?\//i.test(t),
  },
  {
    key: "inchikey",
    label: "InChIKey",
    example: "UHOVQNZJYSORNB-UHFFFAOYSA-N",
    reason:
      "An InChIKey is a HASH of an InChI. It is not invertible by design — the structure is not in the " +
      "string at all. " +
      LOOKUP_NOTE,
    matches: (t) => /^[A-Z]{14}-[A-Z]{10}-[A-Z]$/.test(t),
  },
  {
    key: "cas",
    label: "CAS registry number",
    example: "71-43-2",
    reason: "A CAS number is a registry index; it encodes nothing about the atoms. " + LOOKUP_NOTE,
    matches: (t) => /^\d{2,7}-\d{2}-\d$/.test(t),
  },
  {
    key: "pubchem-cid",
    label: "PubChem CID",
    example: "CID 241",
    reason: "A CID is a database row number; it encodes nothing about the atoms. " + LOOKUP_NOTE,
    matches: (t) => /^(cid[\s:_-]*)\d{1,9}$/i.test(t),
  },
  {
    key: "name",
    label: "Chemical name (IUPAC or common)",
    example: "acetylsalicylic acid",
    reason:
      "A name is resolved by a naming service or a dictionary, not by parsing. There is no name-to-" +
      "structure resolver in this application, and inventing atoms for a spelling would be the worst " +
      "possible kind of guess. " +
      LOOKUP_NOTE,
    // Deliberately never matched: any prose could be a name, and a recognizer that guessed would refuse
    // structures. It is listed so it can be CHOSEN and refused by name, which is the honest surface.
    matches: () => false,
  },
]);

/**
 * The identifier a string unmistakably is, or null.
 *
 * Strict patterns only. The cost of a false positive is refusing a real structure, so nothing here
 * matches on "looks a bit like": an InChIKey is 14-10-1 uppercase letters with two dashes, a CAS number
 * is the exact 2-7/2/1 digit form, and a chemical NAME is never matched at all because any prose could be
 * one.
 */
export function identifierIn(text: string): IdentifierNotation | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  return IDENTIFIER_NOTATIONS.find((id) => id.matches(trimmed)) ?? null;
}

// ── The structure notations ────────────────────────────────────────────────────────────────────────

/** A coordinate file's reading: the file's own atoms, with its bond table or one inferred from it. */
function fromCoordinates(feature: MoleculeFeature): StructureRead {
  if (feature.bonds.length >= 2) {
    return {
      feature,
      provenance: { coordinates: "stated", bonds: "stated", hydrogens: "as-written" },
    };
  }
  const { bonds, bondOrders } = inferBondsByDistance(feature.positions, feature.elements);
  return {
    feature: { ...feature, bonds, bondOrders },
    provenance: { coordinates: "stated", bonds: "inferred", hydrogens: "as-written" },
  };
}

export const STRUCTURE_NOTATIONS: readonly StructureNotation[] = Object.freeze([
  {
    key: "smiles",
    label: "SMILES",
    sourceFormat: SMILES_SOURCE_FORMAT,
    shape: "line",
    extensions: ["smi"],
    hint:
      "Connectivity only. Hydrogens are filled to each atom's valence and the coordinates are a " +
      "force-directed projection — a picture with the right connectivity, never a conformer.",
    placeholder: "c1ccccc1",
    read: (text) => ({
      feature: smilesToMoleculeFeature(text),
      provenance: { coordinates: "projected", bonds: "stated", hydrogens: "filled-by-valence" },
    }),
  },
  {
    key: "molfile",
    label: "MDL molfile / SDF",
    sourceFormat: "mol",
    shape: "block",
    extensions: ["mol", "sdf"],
    hint:
      "V2000 connection table with coordinates. The atoms are exactly the ones the block lists — a " +
      "hydrogen-suppressed molfile stays hydrogen-suppressed, because filling it in would mean inventing " +
      "a position for every hydrogen added.",
    placeholder: "  Mrv  \n\n\n  2  1  0  0  0  0            999 V2000\n…",
    read: (text, name) => ({
      feature: parseMol(text, name),
      provenance: { coordinates: "stated", bonds: "stated", hydrogens: "as-written" },
    }),
  },
  {
    key: "mol2",
    label: "Tripos MOL2",
    sourceFormat: "mol2",
    shape: "block",
    extensions: ["mol2"],
    hint: "Atom block with coordinates and an explicit bond block, including aromatic and amide bond types.",
    placeholder: "@<TRIPOS>MOLECULE\n…",
    read: (text, name) => ({
      feature: parseMol2(text, name),
      provenance: { coordinates: "stated", bonds: "stated", hydrogens: "as-written" },
    }),
  },
  {
    key: "xyz",
    label: "XYZ",
    sourceFormat: "xyz",
    shape: "block",
    extensions: ["xyz"],
    hint:
      "Cartesian coordinates and nothing else. XYZ carries no bond table, so the connectivity is DERIVED " +
      "from the coordinates by covalent radius and the reading says so.",
    placeholder: "3\nwater\nO  0.000  0.000  0.000\n…",
    read: (text, name) => fromCoordinates(parseXyz(text, name)),
  },
  {
    key: "pdb",
    label: "PDB",
    sourceFormat: "pdb",
    shape: "block",
    extensions: ["pdb", "ent"],
    hint:
      "ATOM/HETATM coordinates, with chains. Bonds come from CONECT records when the file has them and " +
      "are derived from the coordinates when it does not; PDB carries no bond orders either way.",
    placeholder: "ATOM      1  N   MET A   1      …",
    read: (text, name) => fromCoordinates(parsePdb(text, name)),
  },
  {
    key: "cif",
    label: "CIF / mmCIF",
    sourceFormat: "cif",
    shape: "block",
    extensions: ["cif", "mmcif"],
    hint:
      "Crystallographic coordinates and a unit cell. CIF carries no bond table, so connectivity is derived " +
      "from the coordinates; a fractional-coordinate CIF whose atoms are one asymmetric unit of a larger " +
      "cell is refused rather than read as a fraction of the structure.",
    placeholder: "data_benzene\n_cell_length_a  7.44\n…",
    read: (text, name) => fromCoordinates(parseCif(text, name)),
  },
]);

/** The notation with this key, or null. */
export function structureNotation(key: string): StructureNotation | null {
  return STRUCTURE_NOTATIONS.find((n) => n.key === key) ?? null;
}

/** Every structure-notation key, in the order the studio offers them. */
export const STRUCTURE_NOTATION_KEYS: readonly string[] = Object.freeze(
  STRUCTURE_NOTATIONS.map((n) => n.key),
);

/** The notation a file extension is normally written in, or null. */
export function notationForExtension(ext: string): StructureNotation | null {
  const lower = ext.replace(/^\./, "").toLowerCase();
  return STRUCTURE_NOTATIONS.find((n) => n.extensions.includes(lower)) ?? null;
}

/** The `MoleculeFeature.source.format` a notation's reader stamps — what the provenance check compares. */
export function sourceFormatFor(key: string): string {
  const notation = structureNotation(key);
  if (!notation) throw new Error(unknownNotation(key));
  return notation.sourceFormat;
}

function unknownNotation(key: string): string {
  const identifier = IDENTIFIER_NOTATIONS.find((id) => id.key === key);
  if (identifier) {
    return (
      `"${identifier.label}" is an IDENTIFIER, not a notation a structure can be read out of. ` +
      identifier.reason
    );
  }
  return (
    `there is no reader for the notation "${key}". This app reads: ` +
    `${STRUCTURE_NOTATIONS.map((n) => n.key).join(", ")}.`
  );
}

/**
 * Read a text in a named notation into a molecule, with the provenance of everything in it.
 *
 * The ONE entry point — the studio's picture, the graph's `structure` node and every test go through it,
 * so a molecule cannot be read one way for the screen and another way for the plan. Throws, always with a
 * named reason: an unknown notation, an identifier that needs a lookup, a text past the ceiling, or
 * whatever the notation's own reader could not make sense of.
 */
export function readStructureText(notationKey: string, text: string, name?: string): StructureRead {
  const notation = structureNotation(notationKey);
  if (!notation) throw new Error(unknownNotation(notationKey));

  const trimmed = text.trim();
  if (!trimmed) throw new Error(`Enter a ${notation.label} structure.`);
  if (text.length > MAX_STRUCTURE_TEXT) {
    throw new Error(
      `this ${notation.label} text is ${text.length} characters and the ceiling for one structure node is ` +
        `${MAX_STRUCTURE_TEXT}. A structure that large belongs in the document as an imported FILE, whose ` +
        `own atoms the document keeps, rather than as the text of a node.`,
    );
  }

  // The recognizer runs FIRST, and for every notation. An InChIKey parses as a SMILES (see the header),
  // and it is not a molfile either — so the refusal cannot live inside one reader.
  const identifier = identifierIn(trimmed);
  if (identifier) {
    throw new Error(
      `that is ${article(identifier.label)} ${identifier.label}, not ${article(notation.label)} ` +
        `${notation.label}. ${identifier.reason}`,
    );
  }

  const read = notation.read(trimmed, name);
  if (read.feature.elements.length === 0) {
    throw new Error(`that ${notation.label} text declares no atoms.`);
  }
  return read;
}

function article(word: string): string {
  return /^[AEIOU]/i.test(word) ? "an" : "a";
}
