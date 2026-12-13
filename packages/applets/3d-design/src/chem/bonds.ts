/**
 * BONDS INFERRED FROM DISTANCE — the one derivation a coordinate file leaves to the reader.
 *
 * Three of the notations a molecule can be written in state where the atoms are and say nothing at all
 * about what is bonded to what: XYZ never carries a bond table, CIF never carries one, and a PDB carries
 * one only when the file happens to include CONECT records. A structure read out of one of those and left
 * with an empty bond table is not "a molecule described coarsely" — `./topology.ts` would decompose it
 * into one connected component PER ATOM, and every count downstream (components, rigid units, rings)
 * would be confidently wrong in a way that looks like a very simple molecule.
 *
 * So the bond table is DERIVED, by the same rule the renderer has always drawn one by: two atoms are
 * bonded when the distance between them is at most the sum of their covalent radii times
 * {@link COVALENT_BOND_TOLERANCE}. That is a measurement of the coordinates the file states, not a guess
 * about the chemistry — but it is still a derivation, so every reading that uses it is LABELLED
 * `bonds: "inferred"` (see `./notations.ts`), and nothing downstream may read an inferred bond as one the
 * document asserted.
 *
 * WHAT IT DELIBERATELY DOES NOT DO: bond ORDERS. Distance alone does not separate a long double bond from
 * a short single one across the whole periodic table, and a table of per-element-pair order cutoffs is
 * exactly the kind of invented chemistry this package refuses. Every inferred bond is recorded as an
 * order-1 connection, `perceive()` in `sim/forcefield.ts` then reads aromaticity off ring membership
 * (which is precisely the case its ring rule exists for), and the reading says the orders were not stated.
 *
 * PURE: no DOM, no solver, no network. One implementation, in one place — `deployments/platform/cloudflare/web-app-worker/…/chemistry/lib/
 * molecule.ts` re-exports this rather than keeping a second copy of it, because two copies of a bond rule
 * eventually disagree about whether two atoms are joined.
 */

import { SMILES_ELEMENTS, symbolForZ } from "./smiles";

/**
 * How far past the sum of two covalent radii a pair may still be bonded.
 *
 * 1.28 is the factor the chemistry studio has always inferred connectivity with (and it is what
 * `deployments/platform/cloudflare/web-app-worker/…/chemistry/lib/molecule.ts` used for provider coordinates before this module existed):
 * generous enough for a long C–N in a strained ring, tight enough that a 2.8 Å hydrogen bond is not
 * recorded as a covalent one.
 */
export const COVALENT_BOND_TOLERANCE = 1.28;

/** The shortest separation two distinct atoms may have and still be considered a pair at all, in Å. */
const MIN_SEPARATION = 0.25;

/**
 * The ceiling on how many atoms a bond table may be inferred for.
 *
 * The search is the straightforward all-pairs one, which is exact and has nothing to get subtly wrong;
 * this cap is what keeps that honest choice from being a hang. A structure larger than this is a
 * macromolecule, its file almost certainly carries its own connectivity, and reading it as a `structure`
 * node's text was the wrong shape for it anyway — so exceeding the cap is a named error rather than a
 * silently truncated molecule.
 */
export const MAX_INFERRED_BOND_ATOMS = 6_000;

/** Covalent radius in Å per atomic number, from the same table `./smiles.ts` lays its atoms out with. */
const COVALENT_RADIUS: Record<number, number> = Object.fromEntries(
  Object.values(SMILES_ELEMENTS).map((entry) => [entry.z, entry.radius]),
);

/**
 * The radius used for an element the table carries no published value for.
 *
 * Carbon's. It is a stand-in and it is the historical one; what makes it acceptable rather than invented
 * is that it decides only whether two atoms are drawn joined, never what either atom IS.
 */
const FALLBACK_RADIUS = 0.77;

/**
 * Infer a bond table from coordinates: every pair closer than the sum of its covalent radii × the
 * tolerance, recorded as an order-1 connection.
 *
 * Deterministic and order-stable — pairs come out in ascending (i, j), so the same coordinates always
 * produce the same table in the same order, which is what lets a `structure` node be memoized.
 */
export function inferBondsByDistance(
  positions: readonly number[],
  elements: readonly number[],
): { bonds: number[]; bondOrders: number[] } {
  const count = Math.min(elements.length, Math.floor(positions.length / 3));
  if (count > MAX_INFERRED_BOND_ATOMS) {
    throw new Error(
      `this structure carries ${count} atoms and no bond table, and a bond table is inferred for at most ` +
        `${MAX_INFERRED_BOND_ATOMS}. Import it as a file whose own connectivity the document keeps, rather ` +
        `than reading it as the text of one structure node.`,
    );
  }
  const bonds: number[] = [];
  const bondOrders: number[] = [];
  for (let i = 0; i < count; i++) {
    const ri = COVALENT_RADIUS[elements[i]!] ?? FALLBACK_RADIUS;
    for (let j = i + 1; j < count; j++) {
      const dx = positions[i * 3]! - positions[j * 3]!;
      const dy = positions[i * 3 + 1]! - positions[j * 3 + 1]!;
      const dz = positions[i * 3 + 2]! - positions[j * 3 + 2]!;
      const distance = Math.hypot(dx, dy, dz);
      const threshold =
        (ri + (COVALENT_RADIUS[elements[j]!] ?? FALLBACK_RADIUS)) * COVALENT_BOND_TOLERANCE;
      if (distance > MIN_SEPARATION && distance <= threshold) {
        bonds.push(i, j);
        bondOrders.push(1);
      }
    }
  }
  return { bonds, bondOrders };
}

/** Element symbol for an atomic number — re-exported so a caller inferring bonds can name what it joined. */
export { symbolForZ };
