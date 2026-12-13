/**
 * WHAT EACH CHEMISTRY STAGE WOULD BE CLAIMING — the honesty label that travels with the stage.
 *
 * `bio/solver-coverage.ts` exists because a stage graph named after organs reads like physiology whether or
 * not any of it is. A stage graph named after molecules has the same problem twice over: "molecular
 * dynamics", "electron density" and "condensed phase" are all names of real, well-defined things, and the
 * fact that a box is labelled with one says nothing whatsoever about whether it computes it.
 *
 * So every solver stage the chemistry graph builds carries the row below in its params, and every row is
 * TRANSCRIBED from a measurement that already exists in this repository:
 *
 *   • `sim/FORCEFIELD.md` §2 — conformational energetics and vibrational frequencies against experiment,
 *     each with the control arm that shows the mechanism is what produces the agreement.
 *   • `sim/FORCEFIELD.md` §3 — the condensed-phase ladder (argon → cyclohexane → benzene → water), whose
 *     error is monotone in the missing electrostatics.
 *   • `sim/FORCEFIELD.md` §4 — what is still wrong, ordered by how much it matters.
 *   • `sim/electron-density.ts` — the promolecule density's exact ∫ρ = Z anchor, and what a promolecule
 *     is not.
 *
 * NOTHING IN THIS FILE IS A NEW MEASUREMENT. If a number here disagrees with the document it cites, the
 * document is right and this file is a bug. There is deliberately no row for anything nobody measured:
 * a capability with no evidence is `unearned` with the blocker named, never `partial` with a hopeful
 * sentence — see `polar-condensed-phase` and `macromolecular-dynamics`, both of which are blocked on the
 * same missing partial charges and say so.
 */

/**
 * How much of the phenomenon the stage is named after it actually computes.
 *
 *   `measured`  — compared against an external experimental value, with the deviation stated.
 *   `exact`     — an identity the implementation satisfies by construction and a test verifies numerically.
 *   `partial`   — right in sign and order, wrong by a stated amount, with the reason known.
 *   `unearned`  — the stage runs and its output must not be read as the quantity it is named after. The
 *                 blocker is named; the number that measures the size of the hole is quoted.
 */
export type ChemCoverageLevel = "exact" | "measured" | "partial" | "unearned";

export interface ChemCapability {
  id: ChemCapabilityId;
  /** What the stage would be claiming if its name were taken at face value. */
  claim: string;
  level: ChemCoverageLevel;
  /** What it actually does, in one sentence a reader can act on. */
  semantics: string;
  /** The measurement that licenses `level`, quoted from the document in `source`. */
  evidence: string;
  /** Where that measurement lives. */
  source: string;
}

export type ChemCapabilityId =
  | "conformational-energetics"
  | "vibrational-spectra"
  | "electrostatics"
  | "nonpolar-condensed-phase"
  | "polar-condensed-phase"
  | "promolecule-density"
  | "molecular-shape"
  | "macromolecular-dynamics"
  | "topology-perception";

const CAPABILITIES: Record<ChemCapabilityId, ChemCapability> = {
  "topology-perception": {
    id: "topology-perception",
    claim: "This document knows what its molecule is made of.",
    level: "measured",
    semantics:
      "OPLS-AA atom types perceived from element, coordination, bond order, ring membership and " +
      "aromaticity, once, at build time — the same perception the molecular-dynamics solver parameterises " +
      "itself from. The decomposition below is read off it and off the bond graph; nothing is guessed.",
    evidence:
      "The perception's consequences are measured, not assumed: the amide C–N barrier is 22.2 kcal/mol " +
      "with typing on and 3.6 with it off (experiment 19.4); aniline's nitrogen wags 47° with typing on " +
      "and 0.3° — flat — with it off (experiment 37.5°); CO₂ is 179.9° with typing on and 109.6° with it off.",
    source: "sim/FORCEFIELD.md §2",
  },
  "conformational-energetics": {
    id: "conformational-energetics",
    claim: "The relative energies of a molecule's conformers.",
    level: "measured",
    semantics:
      "Classical all-atom molecular dynamics on an OPLS-AA-parameterised force field: harmonic stretches " +
      "and bends, a full Fourier torsion series, sp2 impropers, and Lennard-Jones. Gas phase. No charges.",
    evidence:
      "Ethane rotation 2.94 vs 2.9 experimental; butane gauche dihedral 69.9° vs ~65°; amide C–N barrier " +
      "22.2 vs 19.4; 1,2-difluoroethane gauche−anti −1.82 vs −0.57 ± 0.09 (right sign, 3× too deep, " +
      "because the F···F dipole repulsion that cancels most of it needs charges).",
    source: "sim/FORCEFIELD.md §2",
  },
  "vibrational-spectra": {
    id: "vibrational-spectra",
    claim: "A molecule's infrared band positions.",
    level: "partial",
    semantics:
      "Normal modes from the same force field's Hessian. Usable for mode SHAPES and for relative motion; " +
      "band origins are systematically soft because OPLS's stretch constants were fitted to geometries and " +
      "liquid thermodynamics, not to spectra.",
    evidence:
      "Formaldehyde against NIST/Shimanouchi: RMS relative deviation 15%, and the C=O stretch is 1249 cm⁻¹ " +
      "against a measured 1746 — 28.5% low. The rock/wag ordering is inverted against experiment.",
    source: "sim/FORCEFIELD.md §2, §4 items 1 and 6",
  },
  electrostatics: {
    id: "electrostatics",
    claim: "Coulomb interactions between partial charges.",
    level: "unearned",
    semantics:
      "There are no partial charges. The `coulomb` switch exists but runs on a per-element " +
      "electronegativity guess, which is not a charge model, and it is off by default. Nothing in this " +
      "graph reports a dipole, an electrostatic potential, a charge or a solvation energy.",
    evidence:
      "This is the single largest missing piece of physics and its size is measured: liquid water gets 10% " +
      "of its heat of vaporisation and sits at +11700 bar at its own experimental density.",
    source: "sim/FORCEFIELD.md §3.2, §4 item 2",
  },
  "nonpolar-condensed-phase": {
    id: "nonpolar-condensed-phase",
    claim: "The density and cohesive energy of a nonpolar liquid.",
    level: "measured",
    semantics:
      "A periodic orthorhombic cell with minimum image, a smooth switch at the cutoff, an analytic tail " +
      "correction and a virial checked against −3V(∂U/∂V). Berendsen barostat, so the mean volume is right " +
      "and its fluctuations are not — nothing fluctuation-derived may be quoted.",
    evidence:
      "Argon +0.6% density, ΔHvap +4.3%, g(r) first peak 3.72 Å against a measured 3.7 Å. Cyclohexane " +
      "−1.3% density, ΔHvap +6.3%. Benzene −5.9% / −7.0%, low in exactly the direction its missing " +
      "quadrupole predicts.",
    source: "sim/FORCEFIELD.md §3",
  },
  "polar-condensed-phase": {
    id: "polar-condensed-phase",
    claim: "The behaviour of a hydrogen-bonded or polar liquid.",
    level: "unearned",
    semantics:
      "Refused rather than approximated. Without partial charges a polar liquid is a Lennard-Jones fluid " +
      "with the wrong critical temperature; with charges added it would still need Ewald or a reaction " +
      "field before a density meant anything.",
    evidence:
      "Water at its experimental density: +11709 ± 168 bar, ΔHvap 1.037 kcal/mol against 10.51 — it is not " +
      "a slightly-wrong liquid, it is a supercritical gas being crushed. Its g_OO first peak sits at the " +
      "Lennard-Jones σ (3.11 Å) rather than at the 2.8 Å hydrogen bond.",
    source: "sim/FORCEFIELD.md §3.2, §4 item 8",
  },
  "promolecule-density": {
    id: "promolecule-density",
    claim: "The molecule's electron density.",
    level: "exact",
    semantics:
      "A superposition of NEUTRAL, SPHERICAL, non-interacting atomic densities built from Slater-type " +
      "orbitals with Slater's screening rules. No charge transfer, no bond-charge accumulation, no " +
      "polarisation, no anisotropy — a converged wavefunction differs from it exactly where chemistry " +
      "happens. It is the standard reference density, and it is a picture of shape and size, not of bonding.",
    evidence:
      "Every shell's radial function is normalised, so ∫ρ_atom dV = Z exactly — verified by numeric " +
      "integration for every element tabulated. The visible envelope is the conventional 0.002 e/bohr³ " +
      "molecular surface.",
    source: "sim/electron-density.ts",
  },
  "molecular-shape": {
    id: "molecular-shape",
    claim: "How big the molecule is and what shape it has.",
    level: "measured",
    semantics:
      "Van der Waals spheres on the perceived atom types — an EXACT analytic surface (a union of spheres " +
      "with a centre and a radius, which is why the stage graph describes it as a `brep` and not as some " +
      "tessellation of one), and the cheap envelope in the sense that it needs no grid, where the density's " +
      "0.002 e/bohr³ contour does.",
    evidence:
      "The Lennard-Jones σ these radii come from are OPLS-AA's own, fitted to liquid densities and heats " +
      "of vaporisation, and §3 measures what they reproduce: nonpolar liquid densities within 0.6–1.3%.",
    source: "sim/FORCEFIELD.md §1, §3.2",
  },
  "macromolecular-dynamics": {
    id: "macromolecular-dynamics",
    claim: "A protein or nucleic acid's dynamics and fold.",
    level: "unearned",
    semantics:
      "The decomposition into chains and rigid units is real topology and is safe to read. The DYNAMICS " +
      "are not: a fold is held by backbone hydrogen bonds and salt bridges, and this field has neither.",
    evidence:
      "The water box measures the missing hydrogen-bond cohesion directly at ~10% of the real value, so a " +
      "protein run here would not merely have a different RMSD from a reference — its secondary structure " +
      "would come apart. Blocked on partial charges and long-range electrostatics, in that order.",
    source: "sim/FORCEFIELD.md §4 item 9",
  },
};

/** The coverage row for a capability. */
export function chemCapability(id: ChemCapabilityId): ChemCapability {
  const hit = CAPABILITIES[id];
  if (!hit) throw new Error(`no chemistry coverage row for "${id}"`);
  return hit;
}

/** Every row, for a test that wants to walk them. */
export function chemCapabilities(): ChemCapability[] {
  return Object.values(CAPABILITIES);
}

/**
 * The label a stage carries in its `params`, so the claim travels with the stage into the compiled plan
 * and the Graph pane rather than living in a document a reader may not have opened.
 */
export function chemClaim(id: ChemCapabilityId): {
  capability: ChemCapabilityId;
  coverage: ChemCoverageLevel;
  semantics: string;
  evidence: string;
  source: string;
} {
  const cap = chemCapability(id);
  return {
    capability: cap.id,
    coverage: cap.level,
    semantics: cap.semantics,
    evidence: cap.evidence,
    source: cap.source,
  };
}
