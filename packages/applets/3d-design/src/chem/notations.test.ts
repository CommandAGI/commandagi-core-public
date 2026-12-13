// EVERY NOTATION A MOLECULE CAN BE WRITTEN IN, ASSERTED AGAINST THE MOLECULE.
//
// Not one assertion here compares a reader with its own output. Each notation is handed a text spelling a
// PUBLISHED structure and is asked for that structure's atom count and Hill formula — benzene is C6H6 and
// caffeine is C8H10N4O2 however they are written, and a reader that disagrees is wrong no matter how
// consistently it disagrees. A test written from current output is what let `targetValence` cap every
// aromatic atom at three and turn `c1ccccc1` into six naked carbons while its Kekulé spelling was right;
// this file is shaped so that class of defect cannot pass.
//
// The COORDINATES in every fixture below are benzene's real D6h geometry — r(CC) = 1.397 Å,
// r(CH) = 1.084 Å (Tamagawa, Iijima & Kimura, J. Mol. Struct. 30 (1976) 243) — taken from
// `sim/condensed-phase.ts`, which cites them. Nothing here invents a coordinate; where a test does not
// need geometry it says so rather than filling in plausible numbers.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  IDENTIFIER_NOTATIONS,
  MAX_STRUCTURE_TEXT,
  STRUCTURE_NOTATIONS,
  identifierIn,
  notationForExtension,
  readStructureText,
  structureNotation,
} from "./notations";
import { hillFormula, moleculeTopology } from "./topology";
import { parseSmiles } from "./smiles";
import { BENZENE } from "./benzene.fixture";
import { perceive } from "./forcefield";

// ── Benzene, written six ways ──────────────────────────────────────────────────────────────────────

/** The twelve atoms of benzene: six carbons on the ring, then their six hydrogens, in that order. */
function benzeneAtoms(): Array<{ symbol: string; x: number; y: number; z: number }> {
  return BENZENE.elements.map((z, i) => ({
    symbol: z === 6 ? "C" : "H",
    x: BENZENE.positions[i * 3]!,
    y: BENZENE.positions[i * 3 + 1]!,
    z: BENZENE.positions[i * 3 + 2]!,
  }));
}

const SMILES = "c1ccccc1";
/** The same molecule spelled Kekulé — the control that caught the aromatic-valence defect. */
const KEKULE = "C1=CC=CC=C1";

const MOLFILE = (() => {
  const pad = (n: number) => n.toFixed(4).padStart(10);
  const atoms = benzeneAtoms().map(
    (a) => `${pad(a.x)}${pad(a.y)}${pad(a.z)} ${a.symbol.padEnd(3)} 0  0  0  0  0`,
  );
  const bonds: string[] = [];
  for (let i = 0; i < 6; i++)
    bonds.push(`${String(i + 1).padStart(3)}${String(((i + 1) % 6) + 1).padStart(3)}  4  0`);
  for (let i = 0; i < 6; i++)
    bonds.push(`${String(i + 1).padStart(3)}${String(i + 7).padStart(3)}  1  0`);
  return [
    "benzene",
    "  cagi-test",
    "",
    " 12 12  0  0  0  0  0  0  0  0999 V2000",
    ...atoms,
    ...bonds,
    "M  END",
  ].join("\n");
})();

const MOL2 = (() => {
  const atoms = benzeneAtoms().map(
    (a, i) =>
      `${String(i + 1).padStart(7)} ${(a.symbol + (i + 1)).padEnd(6)} ${a.x.toFixed(4).padStart(9)} ` +
      `${a.y.toFixed(4).padStart(9)} ${a.z.toFixed(4).padStart(9)} ${a.symbol === "C" ? "C.ar" : "H"}      1 BNZ  0.0000`,
  );
  const bonds: string[] = [];
  for (let i = 0; i < 6; i++)
    bonds.push(`${String(i + 1).padStart(6)} ${i + 1} ${((i + 1) % 6) + 1} ar`);
  for (let i = 0; i < 6; i++) bonds.push(`${String(i + 7).padStart(6)} ${i + 1} ${i + 7} 1`);
  return [
    "@<TRIPOS>MOLECULE",
    "benzene",
    " 12 12 1 0 0",
    "SMALL",
    "NO_CHARGES",
    "",
    "@<TRIPOS>ATOM",
    ...atoms,
    "@<TRIPOS>BOND",
    ...bonds,
  ].join("\n");
})();

const XYZ = [
  "12",
  "benzene — D6h, r(CC) = 1.397 Å, r(CH) = 1.084 Å",
  ...benzeneAtoms().map((a) => `${a.symbol} ${a.x.toFixed(6)} ${a.y.toFixed(6)} ${a.z.toFixed(6)}`),
].join("\n");

/**
 * A PDB with the element column (77–78) filled, which is the ordinary modern case.
 *
 * The atom NAMES are deliberately `C1 … H6` rather than anything protein-shaped; the file whose names
 * have to be read as elements is {@link PDB_NO_ELEMENT_COLUMN} below, and it is a separate test because
 * it is a separate rule.
 */
const PDB = benzeneAtoms()
  .map((a, i) => pdbAtom(i + 1, `${a.symbol}${(i % 6) + 1}`, a, a.symbol))
  .join("\n");

/** One fixed-column PDB ATOM record. `element` empty leaves columns 77–78 blank. */
function pdbAtom(
  serial: number,
  name: string,
  at: { x: number; y: number; z: number },
  element: string,
  rawName?: string,
): string {
  const coord = (n: number) => n.toFixed(3).padStart(8);
  // Columns 13–16 hold the atom name with the element symbol RIGHT-JUSTIFIED in 13–14, which for a
  // one-letter element means a leading space.
  const field = rawName ?? (name.length >= 4 ? name.slice(0, 4) : ` ${name}`.padEnd(4));
  return (
    "ATOM  " +
    String(serial).padStart(5) +
    " " +
    field.padEnd(4) +
    " BNZ A   1    " +
    coord(at.x) +
    coord(at.y) +
    coord(at.z) +
    "  1.00  0.00          " +
    element.padStart(2)
  );
}

/** An mmCIF-shaped CIF: cartesian coordinates, so no cell and no symmetry expansion are involved. */
const CIF = [
  "data_benzene",
  "loop_",
  "_atom_site.group_PDB",
  "_atom_site.id",
  "_atom_site.type_symbol",
  "_atom_site.label_atom_id",
  "_atom_site.label_asym_id",
  "_atom_site.Cartn_x",
  "_atom_site.Cartn_y",
  "_atom_site.Cartn_z",
  ...benzeneAtoms().map(
    (a, i) =>
      `ATOM ${i + 1} ${a.symbol} ${a.symbol}${(i % 6) + 1} A ${a.x.toFixed(3)} ${a.y.toFixed(3)} ${a.z.toFixed(3)}`,
  ),
].join("\n");

/** Every notation, with benzene written in it. The cross-check that no single reader can fake. */
const BENZENE_IN: Array<[notation: string, text: string]> = [
  ["smiles", SMILES],
  ["molfile", MOLFILE],
  ["mol2", MOL2],
  ["xyz", XYZ],
  ["pdb", PDB],
  ["cif", CIF],
];

// ── The cross-check ────────────────────────────────────────────────────────────────────────────────

test("ONE MOLECULE, SIX NOTATIONS — every reader produces benzene, C6H6", () => {
  for (const [notation, text] of BENZENE_IN) {
    const read = readStructureText(notation, text);
    const topology = moleculeTopology(read.feature);
    // Benzene is C6H6. Twelve atoms, six of them hydrogen, one connected molecule, one ring system.
    // These are facts about the SUBSTANCE, so every spelling of it owes all four.
    assert.equal(topology.formula, "C6H6", `${notation}: Hill formula`);
    assert.equal(topology.atoms, 12, `${notation}: atom count`);
    assert.equal(
      read.feature.elements.filter((z) => z === 1).length,
      6,
      `${notation}: six hydrogens`,
    );
    assert.equal(topology.components.length, 1, `${notation}: one connected molecule`);
    assert.equal(topology.ringSystems.length, 1, `${notation}: one ring system`);
    assert.equal(topology.ringSystems[0]!.aromatic, true, `${notation}: and it is aromatic`);
    assert.equal(topology.bondFacts.length, 12, `${notation}: six ring bonds and six C–H`);
    assert.equal(
      read.feature.source?.format,
      structureNotation(notation)!.sourceFormat,
      `${notation}: provenance tag`,
    );
  }
});

test("the aromatic and Kekulé SMILES are the same molecule, and so is the molfile of it", () => {
  // The regression this whole file is shaped around: a molecule whose atom count depends on how it was
  // spelled. All three of these are benzene.
  for (const [notation, text] of [
    ["smiles", SMILES],
    ["smiles", KEKULE],
    ["molfile", MOLFILE],
  ] as const) {
    assert.equal(hillFormula(readStructureText(notation, text).feature.elements), "C6H6");
  }

  // MUST-FAIL CONTROL — "C6H6 whatever you type" is worth nothing if the readers said that about
  // everything. Caffeine is C8H10N4O2, twenty-four atoms, and its fused bicycle is ONE ring system.
  const caffeine = moleculeTopology(
    readStructureText("smiles", "CN1C=NC2=C1C(=O)N(C)C(=O)N2C").feature,
  );
  assert.equal(caffeine.formula, "C8H10N4O2");
  assert.equal(caffeine.atoms, 24);
  assert.equal(caffeine.ringSystems.length, 1);
});

test("what each notation STATES and what it leaves to be derived is recorded, never assumed", () => {
  const provenance = Object.fromEntries(
    BENZENE_IN.map(([n, t]) => [n, readStructureText(n, t).provenance]),
  );
  assert.deepEqual(provenance, {
    // A SMILES carries connectivity and nothing else: the coordinates are this package's projection and
    // the hydrogens are filled to each atom's valence, which is why `c1ccccc1` is twelve atoms.
    smiles: { coordinates: "projected", bonds: "stated", hydrogens: "filled-by-valence" },
    // A molfile and a MOL2 carry both, so nothing is derived and nothing is filled — a hydrogen-suppressed
    // molfile stays suppressed, because adding hydrogens would mean inventing a position for each.
    molfile: { coordinates: "stated", bonds: "stated", hydrogens: "as-written" },
    mol2: { coordinates: "stated", bonds: "stated", hydrogens: "as-written" },
    // XYZ and CIF carry no bond table at all, and this PDB carries no CONECT records, so all three have
    // their connectivity DERIVED from the coordinates they do state.
    xyz: { coordinates: "stated", bonds: "inferred", hydrogens: "as-written" },
    pdb: { coordinates: "stated", bonds: "inferred", hydrogens: "as-written" },
    cif: { coordinates: "stated", bonds: "inferred", hydrogens: "as-written" },
  });

  // A PDB that DOES carry CONECT records is not second-guessed — the provenance follows the file, not
  // the format.
  const conect = [PDB, "CONECT    1    2    6    7", "END"].join("\n");
  assert.equal(readStructureText("pdb", conect).provenance.bonds, "stated");
});

test("a hydrogen-suppressed molfile reads as the six atoms it lists, and says why", () => {
  // MDL defines implicit hydrogens by a valence model, exactly as SMILES does, and this reader still does
  // not add them. The difference is not an oversight: a SMILES has no coordinates, so its hydrogens are
  // placed by the same projection as everything else, while a molfile HAS coordinates and every hydrogen
  // added here would need a position nobody measured. So the count is a fact about the TEXT, and the
  // reading says `as-written` so that nothing downstream reads it as a fact about the substance.
  const suppressed = (() => {
    const pad = (n: number) => n.toFixed(4).padStart(10);
    const atoms = benzeneAtoms()
      .slice(0, 6)
      .map((a) => `${pad(a.x)}${pad(a.y)}${pad(a.z)} C   0  0  0  0  0`);
    const bonds = Array.from(
      { length: 6 },
      (_, i) => `${String(i + 1).padStart(3)}${String(((i + 1) % 6) + 1).padStart(3)}  4  0`,
    );
    return [
      "benzene (H-suppressed)",
      "  cagi-test",
      "",
      "  6  6  0  0  0  0  0  0  0  0999 V2000",
      ...atoms,
      ...bonds,
      "M  END",
    ].join("\n");
  })();
  const read = readStructureText("molfile", suppressed);
  assert.equal(hillFormula(read.feature.elements), "C6");
  assert.equal(read.provenance.hydrogens, "as-written");
});

// ── The PDB element rule, which used to make every α-carbon a metal ────────────────────────────────

test("a PDB atom named CA is a CARBON when the name is right-justified, and calcium when it is not", () => {
  // The PDB element symbol occupies columns 13–14 RIGHT-JUSTIFIED (v3.3 §9), so ` CA ` is an α-carbon
  // and `CA  ` is calcium. That justification is the ONLY discriminator, and the old rule — "strip the
  // spaces and take the first one or two letters that name an element" — threw it away: every backbone
  // α-carbon in a file without the element column came out a calcium ion, and with it every atom type,
  // every radius and every bond inferred from them.
  const at = { x: 0, y: 0, z: 0 };
  const alpha = [
    pdbAtom(1, "", at, "", " CA "),
    pdbAtom(2, "", { x: 1.53, y: 0, z: 0 }, "", " C  "),
  ].join("\n");
  assert.deepEqual(
    [...readStructureText("pdb", alpha).feature.elements],
    [6, 6],
    "an α-carbon and a carbonyl C",
  );

  // MUST-FAIL CONTROL — the same two letters LEFT-justified really are calcium, and must still read as
  // calcium. A rule that fixed the α-carbon by never reading CA as a metal would break every ion.
  const ion = pdbAtom(1, "", at, "", "CA  ");
  assert.deepEqual([...readStructureText("pdb", ion).feature.elements], [20]);

  // …and a hydrogen named by the `1HB` convention has its element in columns 13–14 too.
  const hydrogen = pdbAtom(1, "", at, "", "1HB ");
  assert.deepEqual([...readStructureText("pdb", hydrogen).feature.elements], [1]);
});

test("an element symbol a reader cannot resolve is a named error, never a carbon", () => {
  // It used to read as carbon. A typo'd or exotic symbol in an XYZ silently changed the formula, the
  // molar mass and the decomposition, and nothing anywhere said so.
  const typo = ["2", "typo", "Xx 0.0 0.0 0.0", "C 1.5 0.0 0.0"].join("\n");
  assert.throws(() => readStructureText("xyz", typo), /not an element symbol/);

  // MUST-FAIL CONTROL — the spellings that ARE resolvable still resolve: a MOL2 atom type carries its
  // element before the dot, a CIF label carries it before its index, and deuterium is hydrogen.
  assert.deepEqual(
    [...readStructureText("xyz", ["1", "d", "D 0 0 0"].join("\n")).feature.elements],
    [1],
  );
  assert.equal(readStructureText("mol2", MOL2).feature.elements[0], 6);
});

// ── The MOL2 amide code, which used to change a molecule's decomposition ───────────────────────────

test("a MOL2 amide bond is a SINGLE bond, not an aromatic one", () => {
  // `am` used to map to 4 — the aromatic code — and that had a downstream consequence: `perceive()`
  // marks both ends of an explicit order-4 bond aromatic, so the nitrogen typed `NA` instead of `N`, and
  // the amide clause of the rotatable-bond test reads exactly that type. The same peptide therefore
  // decomposed differently depending on whether it arrived as a MOL2.
  //
  // N-methylacetamide, CC(=O)NC: four heavy atoms, and its C–N does not rotate. Coordinates are ZERO and
  // are not coordinates of anything — this test reads bond orders and types, never a geometry.
  const nma = [
    "@<TRIPOS>MOLECULE",
    "n-methylacetamide",
    " 5 4 1 0 0",
    "SMALL",
    "NO_CHARGES",
    "",
    "@<TRIPOS>ATOM",
    "      1 C1   0.0000 0.0000 0.0000 C.3      1 NMA  0.0000",
    "      2 C2   0.0000 0.0000 0.0000 C.2      1 NMA  0.0000",
    "      3 O1   0.0000 0.0000 0.0000 O.2      1 NMA  0.0000",
    "      4 N1   0.0000 0.0000 0.0000 N.am     1 NMA  0.0000",
    "      5 C3   0.0000 0.0000 0.0000 C.3      1 NMA  0.0000",
    "@<TRIPOS>BOND",
    "     1 1 2 1",
    "     2 2 3 2",
    "     3 2 4 am",
    "     4 4 5 1",
  ].join("\n");
  const feature = readStructureText("mol2", nma).feature;
  assert.deepEqual([...feature.bondOrders!], [1, 2, 1, 1], "the amide C–N is order 1");

  // MUST-FAIL CONTROL — `ar` still means aromatic, so the fix is about the amide code and not about
  // refusing order 4 in general.
  assert.ok(
    readStructureText("mol2", MOL2).feature.bondOrders!.includes(4),
    "benzene's ring bonds stay aromatic",
  );
});

test("a MOL2 `nc` records the ABSENCE of a bond, which is what the file says", () => {
  const pair = [
    "@<TRIPOS>MOLECULE",
    "two carbons",
    " 2 1 1 0 0",
    "SMALL",
    "NO_CHARGES",
    "",
    "@<TRIPOS>ATOM",
    "      1 C1   0.0000 0.0000 0.0000 C.3      1 X  0.0000",
    "      2 C2   1.5000 0.0000 0.0000 C.3      1 X  0.0000",
    "@<TRIPOS>BOND",
    "     1 1 2 nc",
  ].join("\n");
  const feature = readStructureText("mol2", pair).feature;
  assert.equal(
    feature.bonds.length,
    0,
    "`nc` is not connected — recording it joined two separate species",
  );

  // MUST-FAIL CONTROL — the same file with a real bond code has the bond.
  assert.equal(readStructureText("mol2", pair.replace(" nc", " 1")).feature.bonds.length, 2);
});

// ── The refusals ──────────────────────────────────────────────────────────────────────────────────

test("MUST-FAIL CONTROL, one per notation: a text that is not that notation is refused", () => {
  const nonsense: Array<[notation: string, text: string, pattern: RegExp]> = [
    ["smiles", "((((", /branch appears before the first atom/],
    ["molfile", "not a molfile at all", /counts line/],
    ["mol2", "no tripos sections here", /No atoms found/],
    ["xyz", "just a sentence", /No atoms found/],
    ["pdb", "REMARK nothing here", /No atoms found/],
    ["cif", "data_empty\n_cell_length_a 1.0", /No atoms found/],
  ];
  for (const [notation, text, pattern] of nonsense) {
    assert.throws(() => readStructureText(notation, text), pattern, notation);
  }

  // A truncated XYZ is the case that used to pass SILENTLY: the count line promised twelve atoms and the
  // reader took however many it found.
  assert.throws(
    () => readStructureText("xyz", XYZ.split("\n").slice(0, 8).join("\n")),
    /declares 12 atoms/,
  );
  // A V3000 molfile is refused by name rather than as an "invalid counts line".
  assert.throws(
    () =>
      readStructureText(
        "molfile",
        ["x", "", "", "  0  0  0     0  0            999 V3000"].join("\n"),
      ),
    /V3000/,
  );
  // An empty text is a prompt, not a crash.
  assert.throws(() => readStructureText("smiles", "   "), /Enter a SMILES structure/);
  // …and a text past the node ceiling names the ceiling and the shape that fits it.
  assert.throws(
    () => readStructureText("xyz", "x".repeat(MAX_STRUCTURE_TEXT + 1)),
    /imported FILE/,
  );
});

test("a CIF whose atoms are ONE ASYMMETRIC UNIT is refused rather than read as a fraction of a crystal", () => {
  // A small-molecule CIF states fractional coordinates for the asymmetric unit and its space group for
  // the rest. In P2₁/c that is a quarter of the cell's contents, and reading those atoms as the structure
  // produced a molecule with three quarters of it missing and no sign that anything was.
  const p21c = [
    "data_something",
    "_cell_length_a 7.44",
    "_cell_length_b 9.55",
    "_cell_length_c 6.92",
    "_cell_angle_alpha 90",
    "_cell_angle_beta 95.2",
    "_cell_angle_gamma 90",
    "_symmetry_space_group_name_H-M 'P 21/c'",
    "loop_",
    "_atom_site_label",
    "_atom_site_type_symbol",
    "_atom_site_fract_x",
    "_atom_site_fract_y",
    "_atom_site_fract_z",
    "C1 C 0.1000 0.2000 0.3000",
    "C2 C 0.2000 0.3000 0.4000",
  ].join("\n");
  assert.throws(() => readStructureText("cif", p21c), /asymmetric unit|ASYMMETRIC UNIT/i);
  assert.throws(() => readStructureText("cif", p21c), /P 21\/c/);

  // MUST-FAIL CONTROL — the same file in P1 IS the cell's contents, and is read.
  const p1 = p21c.replace("'P 21/c'", "'P 1'");
  assert.equal(readStructureText("cif", p1).feature.elements.length, 2);

  // …and an mmCIF is unaffected: its cartesian coordinates are the modelled assembly, not a recipe.
  assert.equal(readStructureText("cif", CIF).feature.elements.length, 12);
});

// ── Identifiers: the category that has no local answer ─────────────────────────────────────────────

test("an IDENTIFIER is refused with what it is and what would be needed — never read, never empty", () => {
  const pastes: Array<[label: RegExp, text: string]> = [
    [/InChIKey/, "UHOVQNZJYSORNB-UHFFFAOYSA-N"],
    [/CAS registry number/, "71-43-2"],
    [/PubChem CID/, "CID 241"],
    [/InChI/, "InChI=1S/C6H6/c1-2-4-6-5-3-1/h1-6H"],
  ];
  for (const [label, text] of pastes) {
    // The refusal is in EVERY notation, not just SMILES: an InChIKey is not a molfile either.
    for (const notation of ["smiles", "molfile", "xyz"]) {
      assert.throws(() => readStructureText(notation, text), label, `${notation} ← ${text}`);
      assert.throws(
        () => readStructureText(notation, text),
        /lookup|bond orders/i,
        `${notation} ← ${text}`,
      );
    }
  }

  // THE DEFECT THIS PREVENTS. Every character of an InChIKey is a legal SMILES token — B is boron, S is
  // sulfur, `-` is an explicit single bond — so without the recognizer the paste above becomes a molecule
  // with a formula, a decomposition and a picture. Not an error: an answer. This asserts the parser
  // really would have taken it, so the recognizer is load-bearing rather than belt-and-braces.
  assert.ok(parseSmiles("UHOVQNZJYSORNB-UHFFFAOYSA-N").atoms.length > 10);
});

test("the recognizer is strict, because refusing a real structure costs more than missing a paste", () => {
  // MUST-FAIL CONTROLS — none of these is an identifier, and every one of them reads.
  assert.equal(identifierIn("CCCCCCCCCCCCCC"), null, "fourteen carbons is not an InChIKey");
  assert.equal(identifierIn("c1ccccc1"), null);
  assert.equal(identifierIn("CC(=O)OC1=CC=CC=C1C(=O)O"), null);
  assert.equal(readStructureText("smiles", "CCCCCCCCCCCCCC").feature.elements.length, 44, "C14H30");

  // …and the shapes that ARE identifiers are caught by name.
  assert.equal(identifierIn("UHOVQNZJYSORNB-UHFFFAOYSA-N")?.key, "inchikey");
  assert.equal(identifierIn("71-43-2")?.key, "cas");
  assert.equal(identifierIn("InChI=1S/CH4/h1H4")?.key, "inchi");
});

test("INCHI IS REFUSED FOR A NAMED REASON, and the reason is the connection layer, not the difficulty", () => {
  const inchi = IDENTIFIER_NOTATIONS.find((n) => n.key === "inchi")!;
  // The two facts the decision rests on, stated where a later implementation can read them: the /c layer
  // carries no bond orders, and standard InChI normalises mobile hydrogens (so the tautomer the user drew
  // is destroyed on the way in). A partial parser reading /c and /h and dropping /q /p /b /t /m /s would
  // produce a molecule with the wrong protonation and the wrong stereoisomer while looking right — for
  // exactly the molecules an InChI is reached for to be precise about.
  assert.match(inchi.reason, /NO BOND ORDERS/i);
  assert.match(inchi.reason, /mobile\s+hydrogens/i);

  // It is an identifier here, not a notation with a missing reader: nothing offers it as readable.
  assert.equal(structureNotation("inchi"), null);
  assert.ok(!STRUCTURE_NOTATIONS.some((n) => n.key === "inchi"));
  // …and asking the registry for it says what it is rather than "unknown notation".
  assert.throws(
    () => readStructureText("inchi", "InChI=1S/CH4/h1H4"),
    /IDENTIFIER, not a notation/,
  );
});

test("every identifier carries a reason, and no identifier is offered as a structure notation", () => {
  const structureKeys = new Set(STRUCTURE_NOTATIONS.map((n) => n.key));
  for (const id of IDENTIFIER_NOTATIONS) {
    assert.ok(id.reason.length > 40, `${id.key}: a refusal without a reason is a shrug`);
    assert.ok(
      !structureKeys.has(id.key),
      `${id.key} is listed as readable and as an identifier at once`,
    );
  }
  // SMARTS is absent from BOTH lists on purpose: a SMARTS is a query. It matches molecules; it is not
  // one, and it has no atoms of its own to put in a document.
  assert.ok(!structureKeys.has("smarts"));
  assert.ok(!IDENTIFIER_NOTATIONS.some((n) => n.key === "smarts"));
});

test("the registry is the one place a notation exists — extensions and formats resolve through it", () => {
  assert.equal(notationForExtension("sdf")?.key, "molfile");
  assert.equal(notationForExtension(".SMI")?.key, "smiles");
  assert.equal(notationForExtension("ent")?.key, "pdb");
  assert.equal(notationForExtension("docx"), null);
  // Every notation's `sourceFormat` really is the tag its reader stamps — the provenance check in
  // `chem-stage-graph.ts` compares exactly those two, and a drifting pair would refuse every document.
  for (const [notation, text] of BENZENE_IN) {
    assert.equal(
      readStructureText(notation, text).feature.source?.format,
      structureNotation(notation)!.sourceFormat,
    );
  }
});

// ── The aromatic bond-order conventions, which are two ─────────────────────────────────────────────

test("RECORDED DIVERGENCE: bond order 4 and bond order 1.5 both mean aromatic, and are not interchangeable", () => {
  // `MoleculeFeature.bondOrders` documents "aromatic = 4", and that is what the FILE readers write: an
  // MDL bond type 4 and a MOL2 `ar` both come through as 4. The SMILES reader writes 1.5 — the Kekulé
  // average — instead. `perceive()` in `sim/forcefield.ts` recognises the explicit marker at 4 only
  // (`orderOf(i, j) === 4`), and separately marks any 5- or 6-ring whose members could all be aromatic.
  //
  // For every ordinary aromatic the two agree, because the RING RULE catches what the explicit marker
  // misses — which is why benzene comes out identical through all six notations above. They come apart
  // where the ring search cannot reach: it is bounded at six members.
  /** A CH ring of `n` carbons: carbons 0…n-1 around the ring, then one hydrogen on each. */
  const chRing = (n: number) => {
    const z = [...new Array<number>(n).fill(6), ...new Array<number>(n).fill(1)];
    const adj: number[][] = [];
    for (let i = 0; i < n; i++) adj.push([(i + n - 1) % n, (i + 1) % n, n + i]);
    for (let i = 0; i < n; i++) adj.push([i]);
    // Ring bonds carry the aromatic marker; the C–H bonds are ordinary singles.
    const ringBond = (i: number, j: number) => i < n && j < n;
    return { z, adj, ringBond };
  };

  const seven = chRing(7);
  const asFour = perceive([...seven.z], seven.adj, (i, j) => (seven.ringBond(i, j) ? 4 : 1));
  const asOnePointFive = perceive([...seven.z], seven.adj, (i, j) =>
    seven.ringBond(i, j) ? 1.5 : 1,
  );
  assert.deepEqual(
    [...asFour.aromatic].slice(0, 7),
    new Array(7).fill(true),
    "order 4 IS the explicit marker",
  );
  assert.deepEqual(
    [...asOnePointFive.aromatic].slice(0, 7),
    new Array(7).fill(false),
    "order 1.5 is not one",
  );

  // The CONTROL that shows the divergence is about the MARKER and not about seven-membered rings: at six
  // members the ring rule fires and the two conventions agree again — which is why every ordinary
  // aromatic, including all six spellings of benzene above, comes out identical either way.
  const six = chRing(6);
  const six4 = perceive([...six.z], six.adj, (i, j) => (six.ringBond(i, j) ? 4 : 1));
  const six15 = perceive([...six.z], six.adj, (i, j) => (six.ringBond(i, j) ? 1.5 : 1));
  assert.deepEqual([...six4.aromatic].slice(0, 6), new Array(6).fill(true));
  assert.deepEqual([...six15.aromatic].slice(0, 6), new Array(6).fill(true));

  // This test pins the divergence rather than papering over it. Normalising one convention into the other
  // inside a reader would be the wrong place: it would silently disable `perceive()`'s explicit-aromatic
  // branch for every file import, which is the branch that carries an aromatic bond the bounded ring
  // search cannot see. If a later change unifies them, this test fails and says exactly what changed.
});
