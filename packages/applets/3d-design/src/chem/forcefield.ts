// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): atom typing for the 3D app's chemistry.
// FORCE FIELD — atom typing (topology perception) + the published parameter tables it keys.
//
// WHY THIS FILE EXISTS. `molecular.ts` used to key every parameter off two facts a bare topology carries:
// the central bond's ORDER and the two central atoms' COORDINATION. That buys the four qualitative torsion
// classes and nothing else, and it costs exactly the distinctions that make a force field a force field:
// one constant had to cover biphenyl (~2 kcal/mol), butadiene (~5) and the amide C–N (~19–21); an aromatic
// carbon was indistinguishable from an sp3 carbon; a C=O stretch used the same spring constant as a C–C;
// and an sp centre (CO₂, a nitrile) was bent to 109.5°. This module is the layer that removes those:
// it PERCEIVES atom types from the topology once at build time, then serves published OPLS-AA parameters
// keyed by those types.
//
// EVERY NUMBER IN THIS FILE IS A PUBLISHED PARAMETER, cited at its table entry to the row it came from.
// The source is the OPLS-AA distribution as shipped in GROMACS `share/top/oplsaa.ff/{ffbonded,ffnonbonded}.itp`
// (Jorgensen, Maxwell & Tirado-Rives, J. Am. Chem. Soc. 118 (1996) 11225 — "Development and Testing of the
// OPLS All-Atom Force Field on Conformational Energetics and Properties of Organic Liquids"), converted out
// of GROMACS units (kJ/mol, nm) into this module's kcal/mol/Å. Nothing here was fitted to make a test in
// this repository pass; where a class has no published row we fall through to a documented rule (Badger's
// rule for stretches) or to the nearest published class, and say so.
//
// UNIT CONVENTIONS — read these before comparing a number here to a paper.
//   • OPLS/AMBER publish stretches and bends as E = K(r − r₀)² and E = K(θ − θ₀)², i.e. K is HALF the
//     curvature. This module's `BondSpec.k` / `AngleSpec.k` are the CURVATURE (the `k` in ½k·x², which is
//     what molecular.ts integrates), so every table K below is doubled on the way out. A C–C with the
//     published K = 268 leaves here as k = 536.
//   • OPLS publishes torsions as the Fourier series
//         E = ½V₁(1 + cos φ) + ½V₂(1 − cos 2φ) + ½V₃(1 + cos 3φ)
//     with φ the IUPAC dihedral (cis/eclipsed = 0). That is exactly Σₙ (Vₙ/2)(1 + cos(n·φ − γₙ)) with
//     γ = 0 for odd n and γ = π for even n, which is the form molecular.ts already integrates — so V₁/V₂/V₃
//     are used verbatim, no refitting.
//   • GROMACS ships OPLS torsions in Ryckaert-Bellemans form; the V's below were converted back with
//     V₃ = −C₃/2, V₁ = 3V₃ − 2C₁, V₂ = −C₂ − C₄, V₄ = −C₄/4 (and every entry used here has V₄ = 0).

/** OPLS-AA atom types this module can perceive. `X` = an element we carry no typed parameters for. */
export type AtomType =
  | "CT" // sp3 carbon
  | "CA" // aromatic carbon
  | "CM" // sp2 carbon in a C=C (alkene / diene)
  | "C" //  carbonyl / thiocarbonyl carbon (bears a double bond to O or S)
  | "CZ" // sp carbon (nitrile, alkyne, cumulated double bonds — CO₂'s carbon is typed C but perceived sp)
  | "N" //  amide nitrogen (lone pair delocalised into an adjacent carbonyl) — PLANAR
  | "NA" // aromatic-ring nitrogen
  | "NT" // amine nitrogen (sp3, lone pair localised) — PYRAMIDAL. Aniline's nitrogen is NT.
  | "NZ" // nitrile / sp nitrogen
  | "O" //  carbonyl oxygen (double-bonded)
  | "OH" // hydroxyl oxygen
  | "OS" // ether / ester oxygen
  | "S" //  thioether sulfur
  | "SH" // thiol sulfur
  | "HC" // hydrogen on an aliphatic carbon
  | "HA" // hydrogen on an aromatic carbon
  | "H" //  hydrogen on nitrogen
  | "HO" // hydrogen on oxygen
  | "HS" // hydrogen on sulfur
  | "F"
  | "Cl"
  | "Br"
  | "I"
  | "P"
  | "Ar" // argon — a bare Lennard-Jones sphere; see the LJ_TYPE row for why it is here at all
  | "X";

/** Harmonic stretch. `k` is the CURVATURE (E = ½k(r − r₀)²), `r0` in Å. */
export interface BondSpec {
  r0: number;
  k: number;
}

/**
 * Harmonic (or, at a linear centre, cosine-harmonic) bend.
 * `k` is the CURVATURE at the minimum in both cases; `linear` selects the functional form because the
 * harmonic-in-θ form has a SINGULAR gradient at θ = 180° — see {@link AngleSpec.linear}.
 */
export interface AngleSpec {
  /** Equilibrium bond angle (rad). 180° exactly when `linear`. */
  theta0: number;
  /** Curvature at the minimum, kcal/mol/rad². */
  k: number;
  /**
   * True ⇒ this is an sp centre and the consumer MUST use the cosine-harmonic form E = k(1 + cos θ)
   * rather than ½k(θ − θ₀)². The harmonic form's gradient carries a 1/sin θ factor (∂θ/∂r is undefined
   * when the three atoms are collinear), so a genuinely linear CO₂ or nitrile evaluates 0/0 and produces
   * NaN or an arbitrarily large force. The cosine form differentiates through cos θ only, is analytic at
   * θ = π, and has curvature exactly `k` there (d²/dθ²[k(1 + cos θ)] = −k·cos π = k), so the same constant
   * means the same stiffness in both branches. This is the UFF linear-case device (Rappé et al.,
   * J. Am. Chem. Soc. 114 (1992) 10024, eq. 10 with n = 1).
   */
  linear: boolean;
}

/** OPLS Fourier torsion coefficients (kcal/mol) for one i-j-k-l quadruple. */
export interface TorsionSeries {
  v1: number;
  v2: number;
  v3: number;
}

/**
 * Everything molecular.ts needs to parameterise one molecule's topology. The typed force field is what
 * fills it; the pre-typing field this module replaced is gone, so nothing here is an A/B pair.
 */
export interface ParamProvider {
  /** Lennard-Jones σ (Å) and ε (kcal/mol) for atom `i`. */
  lj(i: number): { sigma: number; eps: number };
  /** Harmonic stretch for the bonded pair (i, j) of the given bond order. */
  bond(i: number, j: number, order: number): BondSpec;
  /** Bend about centre `c` with neighbours `i` and `k`. */
  angle(i: number, c: number, k: number): AngleSpec;
  /** Fourier torsion for the quadruple i-j-k-l across the central bond j-k; null ⇒ no torsion term. */
  torsion(i: number, j: number, k: number, l: number, order: number): TorsionSeries | null;
  /** Out-of-plane improper barrier V (kcal/mol) for a trigonal centre `c`; 0 ⇒ no improper. */
  improper(c: number): number;
  /** Is `c` a trigonal-PLANAR centre (θ₀ = 120° and an explicit out-of-plane term)? */
  planar(c: number): boolean;
  /** Is `c` a LINEAR sp centre (θ₀ = 180°, cosine-harmonic bend, torsions across it degenerate)? */
  linear(c: number): boolean;
  /** Perceived type of atom `i` — exposed so tests can assert the perception itself, not just its effects. */
  typeOf(i: number): AtomType;
}

// ── Per-element data (masses, covalent radii, and the LEVEL-0 LJ table) ─────────────────────────────────

/** Atomic mass (amu). Fallback ≈ carbon for anything off-table. */
const MASS: Record<number, number> = {
  1: 1.008,
  6: 12.011,
  7: 14.007,
  8: 15.999,
  9: 18.998,
  11: 22.99,
  12: 24.305,
  15: 30.974,
  16: 32.06,
  17: 35.45,
  18: 39.948,
  19: 39.098,
  20: 40.078,
  26: 55.845,
  29: 63.546,
  30: 65.38,
  35: 79.904,
  53: 126.9,
};
/** Covalent radius (Å) — Cordero et al., Dalton Trans. (2008) 2832. */
const RCOV: Record<number, number> = {
  1: 0.31,
  6: 0.76,
  7: 0.71,
  8: 0.66,
  9: 0.57,
  11: 1.66,
  12: 1.41,
  15: 1.07,
  16: 1.05,
  17: 1.02,
  18: 1.06,
  19: 2.03,
  20: 1.76,
  26: 1.32,
  29: 1.32,
  30: 1.22,
  35: 1.2,
  53: 1.39,
};
export const massOf = (z: number): number => MASS[z] ?? 12.011;
export const rcovOf = (z: number): number => RCOV[z] ?? 0.77;

/**
 * PER-ELEMENT Lennard-Jones — the LEVEL-0 table the typed field replaces. Retained (not deleted) because
 * it is the control arm: "per-atom-type LJ is what fixes toluene" is only a claim until the identical
 * pipeline run on per-element LJ is shown to be worse. Generic OPLS/UFF-flavoured σ (Å) / ε (kcal/mol).
 */
const LJ_SIGMA_Z: Record<number, number> = {
  1: 2.5,
  6: 3.4,
  7: 3.25,
  8: 3.12,
  9: 2.95,
  11: 3.33,
  12: 2.69,
  15: 3.7,
  16: 3.55,
  17: 3.4,
  18: 3.405,
  19: 4.03,
  20: 3.03,
  26: 2.91,
  29: 3.11,
  30: 2.46,
  35: 3.52,
  53: 4.01,
};
const LJ_EPS_Z: Record<number, number> = {
  1: 0.03,
  6: 0.086,
  7: 0.17,
  8: 0.21,
  9: 0.061,
  11: 0.0028,
  12: 0.875,
  15: 0.32,
  16: 0.25,
  17: 0.3,
  18: 0.238,
  19: 0.0009,
  20: 0.5,
  26: 0.013,
  29: 0.005,
  30: 0.012,
  35: 0.32,
  53: 0.4,
};
export const elementLJ = (z: number): { sigma: number; eps: number } => ({
  sigma: LJ_SIGMA_Z[z] ?? 3.4,
  eps: LJ_EPS_Z[z] ?? 0.1,
});

// ── PER-ATOM-TYPE Lennard-Jones (OPLS-AA `ffnonbonded.itp`, σ nm→Å, ε kJ/mol→kcal/mol) ─────────────────
// This is the table that lets the field see that an aromatic C is not an sp3 C and that an H on an
// aromatic carbon is not an H on nitrogen. The OPLS type id each row came from is in the comment.
const LJ_TYPE: Record<AtomType, { sigma: number; eps: number }> = {
  CT: { sigma: 3.5, eps: 0.066 }, //   opls_135  alkane C
  CA: { sigma: 3.55, eps: 0.07 }, //   opls_145  aromatic C
  CM: { sigma: 3.55, eps: 0.076 }, //  opls_143  alkene C (and opls_150 conjugated C=)
  C: { sigma: 3.75, eps: 0.105 }, //   opls_235  amide/carbonyl C
  CZ: { sigma: 3.3, eps: 0.066 }, //   opls_754  nitrile C
  N: { sigma: 3.25, eps: 0.17 }, //    opls_237  amide N
  NA: { sigma: 3.25, eps: 0.17 }, //   opls_237-family aromatic N
  NT: { sigma: 3.3, eps: 0.17 }, //    opls_900  amine N
  NZ: { sigma: 3.2, eps: 0.17 }, //    opls_753  nitrile N
  O: { sigma: 2.96, eps: 0.21 }, //    opls_236  carbonyl O
  OH: { sigma: 3.12, eps: 0.17 }, //   opls_154  alcohol O
  OS: { sigma: 2.9, eps: 0.14 }, //    opls_180  ether O
  S: { sigma: 3.6, eps: 0.355 }, //    opls_202  sulfide S
  SH: { sigma: 3.6, eps: 0.425 }, //   opls_200  thiol S
  HC: { sigma: 2.5, eps: 0.03 }, //    opls_140  H on aliphatic C
  HA: { sigma: 2.42, eps: 0.03 }, //   opls_146  H on aromatic C  ← smaller than HC; this is the toluene fix
  H: { sigma: 0.0, eps: 0.0 }, //      opls_240  H on N — OPLS gives polar H NO LJ site at all
  HO: { sigma: 0.0, eps: 0.0 }, //     opls_155  H on O — likewise
  HS: { sigma: 0.0, eps: 0.0 }, //     opls_204  H on S — likewise
  F: { sigma: 2.94, eps: 0.061 }, //   opls_164  aromatic/alkyl F
  Cl: { sigma: 3.4, eps: 0.3 }, //     OPLS chloroalkane Cl
  Br: { sigma: 3.47, eps: 0.47 }, //   opls_730  alkyl Br
  I: { sigma: 3.67, eps: 0.58 }, //    opls_732  alkyl I
  P: { sigma: 3.74, eps: 0.2 }, //     OPLS phosphine/phosphate P
  // ARGON — σ = 3.405 Å, ε/k_B = 119.8 K ⇒ ε = 0.2381 kcal/mol. NOT an OPLS row: this is the canonical
  // liquid-argon Lennard-Jones pair of Rahman (Phys. Rev. 136 (1964) A405) and Verlet (Phys. Rev. 159 (1967)
  // 98), the parameters every molecular-dynamics textbook validates against. It is carried here for exactly
  // one reason: argon is the only liquid this force field can describe with NO missing physics — a closed
  // shell, no bonds, no angles, no torsions, no partial charges — so measuring its density, heat of
  // vaporisation and g(r) tests the PERIODIC MACHINERY (minimum image, cutoff, tail correction, virial,
  // barostat) in isolation. A molecular liquid tests the machinery and the missing electrostatics at once,
  // and a discrepancy there cannot be attributed to either. See sim/condensed-phase.test.ts.
  Ar: { sigma: 3.405, eps: 0.2381 },
  X: { sigma: 3.4, eps: 0.1 }, //      unknown element — the level-0 carbon-ish default
};

// ── Bond stretches (OPLS-AA `bondtypes`; K is the PUBLISHED K in E = K(r−r₀)², doubled on the way out) ──
const BOND_TABLE: Record<string, { r0: number; K: number }> = {
  "CT|CT": { r0: 1.529, K: 268 }, //  CHARMM22-derived, OPLS CT-CT
  "CT|HC": { r0: 1.09, K: 340 }, //   OPLS CT-HC
  "CA|CT": { r0: 1.51, K: 317 }, //   OPLS CA-CT (PHE, TYR)
  "CA|CA": { r0: 1.4, K: 469 }, //    OPLS CA-CA (TRP, TYR, PHE)
  "CA|HA": { r0: 1.08, K: 367 }, //   OPLS CA-HA
  "CA|CM": { r0: 1.433, K: 427 }, //  OPLS CA-CM (styrene)
  "CA|F": { r0: 1.354, K: 420 }, //   OPLS CA-F
  "CA|Cl": { r0: 1.725, K: 300 }, //  OPLS CA-Cl
  "CA|Br": { r0: 1.87, K: 300 }, //   OPLS CA-Br
  "CA|N": { r0: 1.381, K: 427 }, //   OPLS CA-N
  "CA|NT": { r0: 1.34, K: 481 }, //   OPLS CA-NT (anilines)
  "C|CT": { r0: 1.522, K: 317 }, //   OPLS C-CT
  "C|N": { r0: 1.335, K: 490 }, //    OPLS C-N (the amide bond)
  "C|O": { r0: 1.229, K: 570 }, //    OPLS C-O (carbonyl)
  "C|OH": { r0: 1.364, K: 450 }, //   OPLS C-OH (carboxylic acid)
  "C|OS": { r0: 1.327, K: 214 }, //   OPLS C-OS (ester)
  "C|HC": { r0: 1.09, K: 340 }, //    OPLS HC-C (aldehyde C–H)
  "C|C": { r0: 1.51, K: 350 }, //     OPLS C-C (oxalic acid etc.)
  "CM|CM": { r0: 1.34, K: 549 }, //   OPLS CM-CM (the C=C double bond)
  "CM|CT": { r0: 1.51, K: 317 }, //   OPLS CM-CT
  "CM|HC": { r0: 1.08, K: 340 }, //   OPLS CM-HC
  "CT|N": { r0: 1.449, K: 337 }, //   OPLS CT-N
  "CT|NT": { r0: 1.448, K: 382 }, //  OPLS CT-NT
  "CT|OH": { r0: 1.41, K: 320 }, //   OPLS CT-OH
  "CT|OS": { r0: 1.41, K: 320 }, //   OPLS CT-OS
  "CT|S": { r0: 1.81, K: 222 }, //    OPLS CT-S
  "CT|SH": { r0: 1.81, K: 222 }, //   OPLS CT-S (thiol)
  "CT|F": { r0: 1.332, K: 367 }, //   OPLS CT-F
  "CT|Cl": { r0: 1.781, K: 245 }, //  OPLS CT-Cl
  "CT|Br": { r0: 1.945, K: 245 }, //  OPLS CT-Br
  "CT|P": { r0: 1.843, K: 212 }, //   OPLS CT-P
  "CT|CZ": { r0: 1.47, K: 390 }, //   OPLS CT-CZ
  "CZ|CZ": { r0: 1.21, K: 1150 }, //  OPLS CZ-CZ (the C≡C triple bond)
  "CZ|NZ": { r0: 1.157, K: 650 }, //  OPLS CZ-NZ (the C≡N nitrile)
  "H|N": { r0: 1.01, K: 434 }, //     OPLS H-N
  "H|NT": { r0: 1.01, K: 434 }, //    OPLS H-NT
  "H|NA": { r0: 1.01, K: 434 }, //    OPLS H-N family
  "HO|OH": { r0: 0.945, K: 553 }, //  OPLS HO-OH
  "HS|SH": { r0: 1.336, K: 274 }, //  OPLS HS-SH
  "S|S": { r0: 2.038, K: 166 }, //    OPLS S-S (disulfide)
};

// ── Bends (OPLS-AA `angletypes`; K is the published K in E = K(θ−θ₀)², doubled on the way out) ──────────
const ANGLE_TABLE: Record<string, { t0: number; K: number }> = {
  "CT|CT|CT": { t0: 112.7, K: 58.35 },
  "CT|CT|HC": { t0: 110.7, K: 37.5 },
  "HC|CT|HC": { t0: 107.8, K: 33.0 },
  "C|CT|CT": { t0: 111.1, K: 63.0 },
  "C|CT|HC": { t0: 109.5, K: 35.0 },
  "CT|CT|OH": { t0: 109.5, K: 50.0 },
  "CT|CT|NT": { t0: 109.47, K: 56.2 },
  "CT|CT|F": { t0: 109.5, K: 50.0 },
  "F|CT|F": { t0: 109.1, K: 77.0 },
  "F|CT|HC": { t0: 107.0, K: 40.0 },
  "CT|CT|Cl": { t0: 109.8, K: 69.0 },
  "CT|CT|Br": { t0: 110.0, K: 69.0 },
  "CT|CT|S": { t0: 114.7, K: 50.0 },
  "CT|CT|SH": { t0: 108.6, K: 50.0 },
  "CT|CT|CZ": { t0: 112.7, K: 58.35 },
  "CA|CA|CA": { t0: 120.0, K: 63.0 },
  "CA|CA|CT": { t0: 120.0, K: 70.0 },
  "CA|CA|HA": { t0: 120.0, K: 35.0 },
  "CA|CA|NT": { t0: 120.1, K: 70.0 },
  "CA|CA|N": { t0: 120.0, K: 70.0 },
  "CA|CA|F": { t0: 120.0, K: 80.0 },
  "CA|CA|Cl": { t0: 120.0, K: 75.0 },
  "CA|CA|Br": { t0: 120.0, K: 75.0 },
  "CM|CM|CT": { t0: 124.0, K: 70.0 },
  "CM|CM|HC": { t0: 120.0, K: 35.0 },
  "HC|CM|HC": { t0: 117.0, K: 35.0 },
  "CT|C|N": { t0: 116.6, K: 70.0 },
  "CT|C|O": { t0: 120.4, K: 80.0 },
  "CT|C|CT": { t0: 116.0, K: 70.0 },
  "HC|C|N": { t0: 114.0, K: 40.0 },
  "HC|C|O": { t0: 123.0, K: 35.0 },
  "N|C|O": { t0: 122.9, K: 80.0 },
  "O|C|O": { t0: 126.0, K: 80.0 }, //  OPLS O2-C_3-O2 carboxylate
  "C|N|CT": { t0: 121.9, K: 50.0 },
  "C|N|H": { t0: 119.8, K: 35.0 },
  "CT|N|H": { t0: 118.4, K: 38.0 },
  "H|N|H": { t0: 120.0, K: 35.0 },
  "CT|NT|H": { t0: 109.5, K: 35.0 },
  "H|NT|H": { t0: 106.4, K: 43.6 }, // OPLS H-NT-H — this is what keeps aniline's NH₂ pyramidal
  "CA|NT|H": { t0: 111.0, K: 35.0 }, // OPLS CA-NT-H (anilines)
  "CT|OH|HO": { t0: 108.5, K: 55.0 },
  "CT|S|CT": { t0: 98.9, K: 62.0 },
  "CT|CZ|NZ": { t0: 180.0, K: 150.0 }, // LINEAR — OPLS CT-CZ-NZ (nitrile)
  "CT|CZ|CZ": { t0: 180.0, K: 150.0 }, // LINEAR — OPLS CT-CZ-CZ (alkyne)
  "CZ|CZ|HC": { t0: 180.0, K: 112.0 }, // LINEAR — OPLS HC-CZ-CZ
};

/** Bend fallbacks keyed by the CENTRE's type only, used when the (i, centre, k) triple has no row. */
const ANGLE_BY_CENTRE: Record<AtomType, { t0: number; K: number }> = {
  CT: { t0: 109.5, K: 50.0 },
  CA: { t0: 120.0, K: 63.0 }, //  OPLS CA-CA-CA
  CM: { t0: 120.0, K: 70.0 }, //  OPLS CM-CM-CT family
  C: { t0: 120.0, K: 70.0 }, //   OPLS CT-C-N family
  CZ: { t0: 180.0, K: 150.0 }, // OPLS CT-CZ-NZ — sp, LINEAR
  N: { t0: 120.0, K: 40.0 }, //   OPLS C-N-H / H-N-H (planar amide N)
  NA: { t0: 120.0, K: 70.0 },
  NT: { t0: 107.2, K: 43.6 }, //  OPLS H-NT-H — pyramidal
  NZ: { t0: 180.0, K: 150.0 },
  O: { t0: 120.0, K: 70.0 },
  OH: { t0: 108.5, K: 55.0 }, //  OPLS CT-OH-HO
  OS: { t0: 109.5, K: 60.0 }, //  OPLS CT-OS-CT
  S: { t0: 98.9, K: 62.0 }, //    OPLS CT-S-CT
  SH: { t0: 96.0, K: 44.0 }, //   OPLS CT-SH-HS
  HC: { t0: 109.5, K: 35.0 },
  HA: { t0: 109.5, K: 35.0 },
  H: { t0: 109.5, K: 35.0 },
  HO: { t0: 109.5, K: 35.0 },
  HS: { t0: 109.5, K: 35.0 },
  F: { t0: 109.5, K: 35.0 },
  Cl: { t0: 109.5, K: 35.0 },
  Br: { t0: 109.5, K: 35.0 },
  I: { t0: 109.5, K: 35.0 },
  P: { t0: 109.5, K: 45.0 },
  Ar: { t0: 109.5, K: 0.0 }, // a noble gas forms no bonds; the row exists only to keep the record total
  X: { t0: 109.5, K: 50.0 },
};

// ── Torsions ────────────────────────────────────────────────────────────────────────────────────────────
// Keyed `ti|tj<sep>tk|tl` where <sep> encodes the CENTRAL BOND: "-" single, "=" double, "#" triple,
// ":" aromatic. `X` is a wildcard on an OUTER position only — the two central types and the bond character
// are always matched exactly, exactly as OPLS's own dihedral table is organised. A quadruple and its
// reverse are the same torsion, so lookup tries both directions.
//
// THE POINT OF THIS TABLE is that "conjugated sp2–sp2 single bond" is not one class. Compare the rows:
// an amide C–N carries V₂ ≈ 4.9–6.1 PER QUADRUPLE (four of them ⇒ ~20 kcal/mol), a 1,3-diene's central
// bond carries V₂ = 4.055 on ONE quadruple (⇒ ~5), and an aryl–methyl bond carries EXACTLY ZERO (toluene's
// methyl is a free rotor: V₆ = 13.8 cal/mol, below anything a 3-term Fourier series represents).
const TORSION_TABLE: Record<string, TorsionSeries> = {
  // sp3–sp3 hydrocarbon (OPLS "hydrocarbon all-atom", 11/99 revision).
  "X|CT-CT|X": { v1: 0, v2: 0, v3: 0.3 },
  "HC|CT-CT|HC": { v1: 0, v2: 0, v3: 0.3 },
  "CT|CT-CT|HC": { v1: 0, v2: 0, v3: 0.3 },
  "CT|CT-CT|CT": { v1: 1.3, v2: -0.05, v3: 0.2 },
  // 1,2-difluoroethane. V₁ is NEGATIVE: at anti (φ=180) ½V₁(1+cos φ) = 0, at gauche (φ=60) it is
  // ½(−2.5)(1.5) = −1.875 kcal/mol. This single sign is the entire GAUCHE EFFECT — a field with only
  // V₃ terms is 3-fold symmetric and cannot prefer gauche over anti at all. OPLS "1,2-difluoride".
  "F|CT-CT|F": { v1: -2.5, v2: 0, v3: 0 },
  "F|CT-CT|HC": { v1: 0, v2: 0, v3: 0.4 },
  // Alcohols / ethers / amines (OPLS "alcohols AA", "amine all-atom").
  "CT|CT-CT|OH": { v1: 1.711, v2: -0.5, v3: 0.663 },
  "HC|CT-CT|OH": { v1: 0, v2: 0, v3: 0.468 },
  "CT|CT-OH|HO": { v1: -0.356, v2: -0.174, v3: 0.492 },
  "HC|CT-OH|HO": { v1: 0, v2: 0, v3: 0.45 },
  "CT|CT-NT|H": { v1: -0.19, v2: -0.417, v3: 0.418 },
  "HC|CT-NT|H": { v1: 0, v2: 0, v3: 0.4 },
  // THE AMIDE / PEPTIDE C–N. OPLS rows "amides": CT-C-N-CT and CT-C-N-H (and their O- counterparts).
  // N-methylacetamide's four quadruples sum to V₂ = 6.089 + 4.900 + 6.089 + 4.900 = 21.98 kcal/mol,
  // which is the barrier to twisting the amide 90° out of plane — against a measured 19.4 kcal/mol in
  // the gas phase and 19.1–21.1 in solution for N,N-dimethylformamide by dynamic NMR.
  "CT|C-N|CT": { v1: 2.3, v2: 6.089, v3: 0 },
  "CT|C-N|H": { v1: 0, v2: 4.9, v3: 0 },
  "O|C-N|CT": { v1: 0, v2: 6.089, v3: 0 },
  "O|C-N|H": { v1: 0, v2: 4.9, v3: 0 },
  "HC|C-N|CT": { v1: 2.3, v2: 6.089, v3: 0 },
  "HC|C-N|H": { v1: 0, v2: 4.9, v3: 0 },
  // Generic amide, for an outer type with no row of its own — OPLS's own most generic amide row
  // (H-N-C-O, "amides wlj 6/20/97"). Four of these give 19.6, still inside the measured band.
  "X|C-N|X": { v1: 0, v2: 4.9, v3: 0 },
  // The bond from a carbonyl to its sp3 neighbour (OPLS "all carbonyls" ⇒ zero; the specific rows are
  // the propanamide fits).
  "X|CT-C|X": { v1: 0, v2: 0, v3: 0 },
  "CT|CT-C|N": { v1: 3.25, v2: -0.402, v3: -0.136 },
  "CT|CT-C|O": { v1: 0, v2: 1.166, v3: 0 },
  "HC|CT-C|O": { v1: 0, v2: 0, v3: 0 },
  // Peptide φ (OPLS "N-ethylformamide").
  "C|N-CT|CT": { v1: -1.396, v2: -0.427, v3: 0 },
  "X|N-CT|X": { v1: 0, v2: 0, v3: 0 },
  // ARYL SUBSTITUENTS. OPLS "ethyl benzene" gives CA-CA-CT-HC all-zero: an aryl–alkyl bond has NO
  // torsional term, and toluene's residual barrier is 1-4 sterics alone. That is the correct physics —
  // a 6-fold barrier of 13.8 cal/mol is two orders of magnitude below any V₃ this series could carry.
  "X|CA-CT|X": { v1: 0, v2: 0, v3: 0 },
  // ANILINE. OPLS "aniline": V₂ = 2.03 on CA-CA-NT-H. Note the nitrogen stays type NT — OPLS does NOT
  // flatten aniline's nitrogen; it keeps a pyramidal NT centre and adds a WEAK 2-fold conjugation term.
  "CA|CA-NT|H": { v1: 0, v2: 2.03, v3: 0 },
  "X|CA-NT|X": { v1: 0, v2: 2.03, v3: 0 },
  // π bonds and aromatic rings (OPLS wildcard rows X-CM-CM-X and X-CA-CA-X).
  "X|CM=CM|X": { v1: 0, v2: 14.0, v3: 0 },
  "X|CA:CA|X": { v1: 0, v2: 7.25, v3: 0 },
  "X|CA:NA|X": { v1: 0, v2: 7.25, v3: 0 },
  "X|NA:NA|X": { v1: 0, v2: 7.25, v3: 0 },
  // 1,3-DIENE. OPLS "diene C=C-C=C" on the CM-C=-C=-CM quadruple; the H/alkyl quadruples across the same
  // bond get the generic diene row. s-trans → perpendicular comes out at ½V₁ + V₂ + ½V₃·(1+cos 270°)
  // ≈ 5.2 kcal/mol on the one substituted quadruple, against a measured ~5 kcal/mol.
  "CM|CM-CM|CM": { v1: 1.423, v2: 4.055, v3: 0.858 },
  "X|CM-CM|X": { v1: 0, v2: 0, v3: -0.372 },
  // Aryl–vinyl (OPLS "styrene").
  "X|CA-CM|X": { v1: 1.241, v2: 3.353, v3: -0.286 },
};

/**
 * Fallback when no table row matches — a CLASS default, keyed by the central bond's character and whether
 * the two central atoms are trigonal. Each is an OPLS wildcard row, so even the fallback is a published
 * number; what it cannot know is which member of the class it is looking at (see the biaryl note in the
 * module docs).
 */
function torsionClassDefault(
  sep: string,
  planarJ: boolean,
  planarK: boolean,
): TorsionSeries | null {
  switch (sep) {
    case "#":
      return null; // a triple bond's centres are linear ⇒ the dihedral is geometrically degenerate
    case "=":
      return { v1: 0, v2: 14.0, v3: 0 }; // OPLS X-CM-CM-X
    case ":":
      return { v1: 0, v2: 7.25, v3: 0 }; // OPLS X-CA-CA-X
    default:
      // A formally single bond between two trigonal centres = conjugation. With no row of its own the
      // best published stand-in is OPLS's styrene aryl–vinyl fit; that is right to ~1 kcal/mol for a
      // conjugated C–C but is roughly 2× too stiff for a BIARYL (biphenyl's real 90° barrier is ~1.6
      // kcal/mol), which is a class OPLS-AA carries a dedicated parameter set for and we do not.
      return planarJ && planarK ? { v1: 1.241, v2: 3.353, v3: -0.286 } : { v1: 0, v2: 0, v3: 0.3 }; // OPLS X-CT-CT-X
  }
}

/**
 * Out-of-plane improper barrier V (kcal/mol) by centre type, in the E = (V/2)(1 + cos(2φ − π)) form the
 * solver evaluates. OPLS ships these as `#define improper_*` rows in kJ/mol with E = k(1 + cos(2φ + π)),
 * so V = 2k/4.184. The spread matters: a carbonyl carbon is an order of magnitude harder to pyramidalise
 * than an aromatic ring carbon, and the old single 2.2 constant could not say so.
 */
const IMPROPER_V: Partial<Record<AtomType, number>> = {
  C: 21.0, //  OPLS improper_O_C_X_Y   43.932 kJ/mol
  CM: 30.0, // OPLS improper_Z_CM_X_Y  62.760 kJ/mol
  CA: 2.2, //  OPLS improper_Z_CA_X_Y   4.6024 kJ/mol
  N: 2.0, //   OPLS improper_Z_N_X_Y    4.1840 kJ/mol
  NA: 2.0,
};
/** AMBER ff94/ff14SB's catch-all X-X-C-X improper, PK = 1.1 kcal/mol ⇒ V = 2.2 in the (V/2) convention. */
const IMPROPER_V_DEFAULT = 2.2;

// ── Badger's rule — the principled stretch fallback ─────────────────────────────────────────────────────
// Used ONLY for element pairs with no published OPLS row. Badger (J. Chem. Phys. 2 (1934) 128; 3 (1935)
// 710) is an empirical relation between a bond's equilibrium length and its SPECTROSCOPIC force constant,
//     kₑ [mdyn/Å] = 1.86 / (rₑ − d_ij)³ ,  rₑ in Å,
// with d_ij a constant per periodic-table ROW PAIR. It is the right fallback here precisely because it is
// derived from vibrational spectra: a stretch constant invented any other way has no reason to put a bond
// at the right frequency, which is the anchor sim/vibrations.ts measures against.
// Sanity, both against published OPLS rows: C–C at 1.529 Å ⇒ 3.03 mdyn/Å ⇒ curvature 436 kcal/mol/Å²
// (OPLS: 536); C–H at 1.09 Å ⇒ 4.32 mdyn/Å ⇒ 622 (OPLS: 680). Within ~20% — which is the accuracy claim.
const BADGER_D: Record<string, number> = {
  "1|1": 0.025,
  "1|2": 0.335,
  "2|2": 0.68,
  "2|3": 0.9,
  "3|3": 1.18,
};
/** 1 mdyn/Å = 100 N/m, and 1 kcal/mol/Å² = 0.6947694 N/m ⇒ 143.93 kcal/mol/Å² per mdyn/Å. */
const MDYN_PER_A_TO_KCAL = 100 / 0.6947694;

function periodicRow(z: number): number {
  if (z <= 2) return 1;
  if (z <= 10) return 2;
  if (z <= 18) return 3;
  return 4;
}

function badgerBond(za: number, zb: number, order: number, r0: number): number {
  const ra = Math.min(periodicRow(za), 3);
  const rb = Math.min(periodicRow(zb), 3);
  const d = BADGER_D[`${Math.min(ra, rb)}|${Math.max(ra, rb)}`] ?? 1.18;
  const gap = Math.max(0.2, r0 - d); // floor: a pathological r0 below d would give a negative cube
  const mdyn = 1.86 / (gap * gap * gap);
  // Badger is calibrated on the actual (already shortened) multiple-bond length, so `order` enters only
  // through r0, which the caller has already shrunk. No extra order factor.
  void order;
  return mdyn * MDYN_PER_A_TO_KCAL;
}

// ── Topology perception ─────────────────────────────────────────────────────────────────────────────────

/** Bond-order shrink applied to Σ covalent radii when no published r₀ exists. */
function shrinkFor(order: number): number {
  const ord = order === 4 ? 1.5 : order;
  return ord >= 3 ? 0.78 : ord >= 2 ? 0.86 : ord >= 1.5 ? 0.9 : 1;
}

/** Rings of size ≤ 6 that could be aromatic, as sorted member lists. Build time only. */
function smallRings(adj: number[][], n: number, cap: number): number[][] {
  const rings: number[][] = [];
  const seen = new Set<string>();
  let budget = cap;
  for (let start = 0; start < n && budget > 0; start++) {
    // BFS from `start`, tracking the first neighbour taken, so a meeting of two different branches closes
    // a cycle through `start` of the size we can read off the two depths.
    const depth = new Int32Array(n).fill(-1);
    const parent = new Int32Array(n).fill(-1);
    depth[start] = 0;
    const queue = [start];
    for (let qi = 0; qi < queue.length; qi++) {
      const u = queue[qi]!;
      if (depth[u]! >= 3) continue; // half of the max ring size
      for (const v of adj[u]!) {
        if (v === parent[u]) continue;
        if (depth[v] === -1) {
          depth[v] = depth[u]! + 1;
          parent[v] = u;
          queue.push(v);
        } else if (depth[v]! >= depth[u]! && depth[u]! + depth[v]! + 1 <= 6 && v > start && u > start) {
          // Close the ring: walk both branches back to `start`.
          const members: number[] = [];
          for (let a: number = u; a !== -1; a = parent[a]!) members.push(a);
          for (let b: number = v; b !== start; b = parent[b]!) members.push(b);
          const uniq = [...new Set(members)];
          if (uniq.length < 3 || uniq.length > 6) continue;
          const key = [...uniq].sort((p, q) => p - q).join(",");
          if (seen.has(key)) continue;
          seen.add(key);
          rings.push(uniq);
          if (--budget <= 0) break;
        }
      }
      if (budget <= 0) break;
    }
  }
  return rings;
}

/** Can this atom sit in an aromatic ring at all (planar, one π-capable orbital)? */
function aromaticCandidate(z: number, coordination: number): boolean {
  switch (z) {
    case 6:
      return coordination === 3; // an sp3 ring carbon (4-coordinate) breaks the ring's conjugation
    case 7:
      return coordination === 2 || coordination === 3;
    case 8:
    case 16:
      return coordination === 2;
    default:
      return false;
  }
}

/** Cap on the ring search so a pathological structure cannot burn unbounded build time. */
const MAX_RINGS = 20_000;

export interface Perception {
  type: AtomType[];
  aromatic: boolean[];
  /** Trigonal-planar centres (θ₀ = 120°, carry an out-of-plane improper). */
  planar: boolean[];
  /** sp centres (θ₀ = 180°, cosine-harmonic bend, no torsions across them). */
  linear: boolean[];
  /** Packed-pair keys of bonds that lie inside a perceived aromatic ring. */
  aromaticBonds: Set<number>;
}

/**
 * Perceive OPLS-AA atom types from the topology alone — element, coordination, bond orders, ring
 * membership and aromaticity, and (the discriminator that matters most) whether an sp2 partner bears a
 * carbonyl oxygen.
 *
 * Ordered in three passes because the later ones depend on the earlier: carbon/oxygen/sulfur/halogen types
 * depend only on their own bonds; NITROGEN needs to know whether a neighbouring carbon is a carbonyl
 * (that is the amide-vs-amine test, and it is what finally separates a peptide N from aniline's N);
 * HYDROGEN needs its heavy neighbour's finished type.
 */
export function perceive(
  z: number[],
  adj: number[][],
  orderOf: (i: number, j: number) => number,
): Perception {
  const n = z.length;
  const type: AtomType[] = new Array(n).fill("X");
  const aromatic: boolean[] = new Array(n).fill(false);
  const planar: boolean[] = new Array(n).fill(false);
  const linear: boolean[] = new Array(n).fill(false);
  const aromaticBonds = new Set<number>();
  const pack = (i: number, j: number) => Math.min(i, j) * n + Math.max(i, j);

  // Per-atom bond statistics.
  const maxOrder = new Float64Array(n);
  const nDouble = new Int32Array(n);
  const hasPi: boolean[] = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    for (const j of adj[i]!) {
      const raw = orderOf(i, j);
      const ord = raw === 4 ? 1.5 : raw;
      if (ord > maxOrder[i]!) maxOrder[i] = ord;
      if (ord >= 1.75 && ord < 2.5) nDouble[i] = nDouble[i]! + 1;
      if (ord >= 1.25) hasPi[i] = true;
    }
  }

  // Aromaticity: explicit order-4 bonds, plus 5-/6-rings whose every member could be aromatic. The ring
  // rule is what carries a PDB/XYZ import, where `bondOrders` is absent and every bond arrives an
  // implicit single — without it every aromatic carbon in the library would be typed CT and puckered.
  for (let i = 0; i < n; i++) {
    for (const j of adj[i]!) {
      if (orderOf(i, j) === 4) {
        aromatic[i] = true;
        aromatic[j] = true;
        aromaticBonds.add(pack(i, j));
      }
    }
  }
  for (const ring of smallRings(adj, n, MAX_RINGS)) {
    if (ring.length !== 5 && ring.length !== 6) continue;
    if (!ring.every((a) => aromaticCandidate(z[a]!, adj[a]!.length))) continue;
    for (const a of ring) aromatic[a] = true;
    // Mark the ring's own bonds so a bond order of 1 (an order-less import) still reads as aromatic.
    const set = new Set(ring);
    for (const a of ring) for (const b of adj[a]!) if (set.has(b)) aromaticBonds.add(pack(a, b));
  }

  // sp perception. Two topological signatures, both requiring coordination ≤ 2:
  //   • a triple bond (nitrile, alkyne), or
  //   • two double bonds on the same centre (CO₂, allene, ketene's central carbon).
  for (let i = 0; i < n; i++) {
    const coord = adj[i]!.length;
    if (coord > 2) continue;
    if (maxOrder[i]! >= 2.5 || nDouble[i]! >= 2) linear[i] = coord === 2;
  }

  // Pass 1 — heavy atoms other than nitrogen.
  for (let i = 0; i < n; i++) {
    const coord = adj[i]!.length;
    switch (z[i]) {
      case 6: {
        const carbonylish = adj[i]!.some(
          (j) => (z[j] === 8 || z[j] === 16) && orderOf(i, j) >= 1.75,
        );
        if (linear[i] || (coord <= 2 && maxOrder[i]! >= 2.5)) type[i] = carbonylish ? "C" : "CZ";
        else if (aromatic[i]) type[i] = "CA";
        else if (carbonylish) type[i] = "C";
        else if (maxOrder[i]! >= 1.75 || (coord === 3 && maxOrder[i]! >= 1.25)) type[i] = "CM";
        else if (coord === 3)
          type[i] = "CM"; // 3-coordinate C with no orders: trigonal (see planar[] below)
        else type[i] = "CT";
        break;
      }
      case 8:
        if (maxOrder[i]! >= 1.75) type[i] = "O";
        else if (aromatic[i]) type[i] = "OS";
        else if (adj[i]!.some((j) => z[j] === 1)) type[i] = "OH";
        else if (coord >= 2) type[i] = "OS";
        else type[i] = "OH";
        break;
      case 16:
        type[i] = adj[i]!.some((j) => z[j] === 1) ? "SH" : "S";
        break;
      case 9:
        type[i] = "F";
        break;
      case 17:
        type[i] = "Cl";
        break;
      case 35:
        type[i] = "Br";
        break;
      case 53:
        type[i] = "I";
        break;
      case 15:
        type[i] = "P";
        break;
      case 18:
        type[i] = "Ar";
        break;
      case 7:
        break; // pass 2
      case 1:
        break; // pass 3
      default:
        type[i] = "X";
    }
  }

  // Pass 2 — nitrogen. THE amide-vs-amine discriminator, and the single most consequential line in this
  // module: a nitrogen bonded to a CARBONYL carbon has its lone pair delocalised into the C=O, is planar,
  // and resists rotation by ~20 kcal/mol (the peptide bond). A nitrogen bonded merely to an sp2 or
  // aromatic carbon does NOT — aniline's nitrogen is measurably pyramidal, 37.5° out of the ring plane
  // (Lister, Tyler, Høg & Larsen, J. Mol. Struct. 23 (1974) 253, microwave substitution structure), with
  // only a ~2 kcal/mol conjugation term. The previous rule flattened both because it asked the weaker
  // question "does a neighbour carry any π bond?".
  for (let i = 0; i < n; i++) {
    if (z[i] !== 7) continue;
    const coord = adj[i]!.length;
    if (linear[i] || maxOrder[i]! >= 2.5) type[i] = "NZ";
    else if (aromatic[i]) type[i] = "NA";
    else if (coord >= 3 && adj[i]!.some((j) => type[j] === "C")) type[i] = "N";
    else if (maxOrder[i]! >= 1.75)
      type[i] = "NA"; // imine / azo — trigonal, conjugated
    else type[i] = "NT";
  }

  // Pass 3 — hydrogen, typed by what it hangs off. This is the other half of the toluene fix: an H on an
  // aromatic carbon is a smaller LJ site (σ 2.42 Å) than an H on an sp3 carbon (σ 2.50 Å), and a POLAR H
  // (on N, O or S) carries no LJ site at all in OPLS.
  for (let i = 0; i < n; i++) {
    if (z[i] !== 1) continue;
    const j = adj[i]![0];
    if (j === undefined) {
      type[i] = "HC";
      continue;
    }
    switch (z[j]) {
      case 6:
        type[i] = aromatic[j] ? "HA" : "HC";
        break;
      case 7:
        type[i] = "H";
        break;
      case 8:
        type[i] = "HO";
        break;
      case 16:
        type[i] = "HS";
        break;
      default:
        type[i] = "HC";
    }
  }

  // Trigonal-planar centres. Every sp2 carbon/nitrogen type is planar; NT (amine, aniline) is NOT, which
  // is exactly the aniline repair. A 3-coordinate carbon is planar even with no bond orders at all,
  // because `bondOrders` is optional on a MolecularStructure and a π-only rule would pucker every imported
  // aromatic carbon that arrived as implicit singles.
  for (let i = 0; i < n; i++) {
    if (adj[i]!.length !== 3) continue;
    switch (type[i]) {
      case "CA":
      case "CM":
      case "C":
      case "N":
      case "NA":
        planar[i] = true;
        break;
      case "CT":
        planar[i] = z[i] === 6; // a 3-coordinate carbon with no π information: trigonal by default
        break;
      default:
        planar[i] = false;
    }
  }

  return { type, aromatic, planar, linear, aromaticBonds };
}

// ── Providers ───────────────────────────────────────────────────────────────────────────────────────────

/** The hydrogen types, for the "a bend with an H on it is softer" fallback rule. */
const HYDROGEN_TYPES = new Set<AtomType>(["HC", "HA", "H", "HO", "HS"]);

const key2 = (a: string, b: string) => (a <= b ? `${a}|${b}` : `${b}|${a}`);
const key3 = (a: string, c: string, b: string) => (a <= b ? `${a}|${c}|${b}` : `${b}|${c}|${a}`);
const DEG = Math.PI / 180;

function torsionKey(a: string, b: string, sep: string, c: string, d: string): string {
  return `${a}|${b}${sep}${c}|${d}`;
}

/** Look a torsion up in both directions, exact first then outer wildcards — OPLS's own resolution order. */
function torsionLookup(
  ti: string,
  tj: string,
  sep: string,
  tk: string,
  tl: string,
): TorsionSeries | undefined {
  const forms: Array<[string, string, string, string]> = [
    [ti, tj, tk, tl],
    [ti, tj, tk, "X"],
    ["X", tj, tk, tl],
    ["X", tj, tk, "X"],
  ];
  for (const [a, b, c, d] of forms) {
    const hit =
      TORSION_TABLE[torsionKey(a, b, sep, c, d)] ?? TORSION_TABLE[torsionKey(d, c, sep, b, a)];
    if (hit) return hit;
  }
  return undefined;
}


// ── The level-0 provider: the pre-typing force field, kept as the control arm ───────────────────────────
//
// This is NOT a fallback path and nothing selects it automatically. It is the force field molecular.ts had
// BEFORE atom typing — one LJ pair per element, one stretch constant, one bend constant, θ₀ by coordination
// alone, and one torsion constant per bond-order class — reproduced exactly so that every claim of the form
// "typing is what fixes X" can be run as a MUST-FAIL CONTROL through the identical pipeline. If a number
// here ever has to change to make a control pass, the control has stopped being a control.

/** The single generic stretch curvature the pre-typing field used for every bond, scaled by order. */
const GENERIC_K_BOND = 340;
/** The single generic bend curvature. */
const GENERIC_K_ANGLE = 60;
/** Elements whose 3-coordinate form is pyramidal unless the lone pair is delocalised into a neighbour's π. */
const PYRAMIDAL_LONE_PAIR = new Set([7, 8, 15, 16, 33, 34, 51]);
const V_SP3 = 0.318;
const V_PI = 14.0;
const V_AROMATIC = 7.25;
const V_CONJ_SINGLE = 1.3;
const V_IMPROPER_GENERIC = 2.2;

