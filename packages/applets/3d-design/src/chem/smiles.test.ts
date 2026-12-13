// The SMILES reader's IMPLICIT HYDROGENS, which are the atoms nobody types and everybody expects.
//
// This file exists because of one defect and is shaped to catch its whole family. `targetValence` capped
// every AROMATIC atom at 3, so an aromatic carbon — which already spends 3 on its two ring bonds, at the
// 1.5 Kekulé average this reader writes — was filled to exactly zero hydrogens. `c1ccccc1` came out as
// six naked carbons. The tell was that `C1=CC=CC=C1`, the SAME MOLECULE spelled Kekulé, was correct all
// along: a molecule whose atom count depends on how it was spelled is the signature of a valence rule
// that treats a notation as a fact about the substance.
//
// So every case below is a COUNT AGAINST THE KNOWN FORMULA, not against what the reader currently emits.
// A test asserting today's output would have locked the bug in.

import { test } from "node:test";
import assert from "node:assert/strict";
import { parseSmiles, smilesToMoleculeFeature } from "./smiles";

/** Total atoms and hydrogens the reader produces for a SMILES string. */
function counts(smiles: string): { atoms: number; h: number } {
  const f = smilesToMoleculeFeature(smiles);
  return { atoms: f.elements.length, h: f.elements.filter((z) => z === 1).length };
}

test("aromatic and Kekulé spellings of one molecule agree, and both match the formula", () => {
  // Benzene is C6H6 however it is written. This is the regression: the first of these gave 6 atoms and
  // no hydrogens at all, while the second was already right.
  assert.deepEqual(counts("c1ccccc1"), { atoms: 12, h: 6 }, "aromatic benzene is C6H6");
  assert.deepEqual(
    counts("C1=CC=CC=C1"),
    { atoms: 12, h: 6 },
    "Kekulé benzene is the same molecule",
  );
});

test("a fused bridgehead carbon takes no hydrogen, because it has no room for one", () => {
  // Naphthalene is C10H8: eight CH, and TWO shared carbons carrying three ring bonds each. Those spend
  // 4.5 of a valence of 4, so the clamp — not a special case — is what keeps them bare. A rule that
  // filled every aromatic carbon to one hydrogen would give C10H10 and pass a naive benzene-only test.
  assert.deepEqual(counts("c1ccc2ccccc2c1"), { atoms: 18, h: 8 });
});

test("aromatic heteroatoms are filled by their OWN valence, not by a shared aromatic rule", () => {
  // Pyridine's nitrogen spends 3 on two ring bonds against a valence of 3 — no hydrogen, correctly.
  assert.deepEqual(counts("c1ccncc1"), { atoms: 11, h: 5 }, "pyridine is C5H5N");
  // Pyrrole's NH is written explicitly, so the explicit count wins and never consults the valence table.
  assert.deepEqual(counts("c1cc[nH]c1"), { atoms: 10, h: 5 }, "pyrrole is C4H5N");
  // Furan's oxygen is over its valence at 3-against-2; the clamp holds and it does not go negative.
  assert.deepEqual(counts("c1ccoc1"), { atoms: 9, h: 4 }, "furan is C4H4O");
});

test("saturated chains and the studio's own starters match their formulae", () => {
  assert.deepEqual(counts("CC"), { atoms: 8, h: 6 }, "ethane C2H6");
  assert.deepEqual(counts("CCO"), { atoms: 9, h: 6 }, "ethanol C2H6O");
  assert.deepEqual(
    counts("CN1C=NC2=C1C(=O)N(C)C(=O)N2C"),
    { atoms: 24, h: 10 },
    "caffeine C8H10N4O2",
  );
  assert.deepEqual(counts("CC(=O)OC1=CC=CC=C1C(=O)O"), { atoms: 21, h: 8 }, "aspirin C9H8O4");
});

test("a charged nitrogen is filled to four, where the neutral table would be the wrong question", () => {
  // Ammonium is NH4+. Reading its valence off the neutral table would give NH3 and silently drop a proton.
  assert.deepEqual(counts("[NH4+]"), { atoms: 5, h: 4 });
});

test("MUST-FAIL CONTROL: the heavy-atom graph is unchanged — hydrogens are added downstream", () => {
  // `parseSmiles` returns what was written; `smilesToMoleculeFeature` is what fills valences. Collapsing
  // the two would make every consumer of the graph disagree about how many atoms a molecule has, and this
  // control is what stops a future "fix" from adding hydrogens one level too early.
  assert.equal(
    parseSmiles("c1ccccc1").atoms.length,
    6,
    "six carbons were written, so six were parsed",
  );
  assert.equal(parseSmiles("CC").atoms.length, 2);
});
