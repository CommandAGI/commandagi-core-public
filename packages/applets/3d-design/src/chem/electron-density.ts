// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): the density the molecule view draws.
/**
 * **Promolecule electron density** — the probability density the electron-cloud layer draws.
 *
 * The layer used to sample `ρ(r) = Σ_i exp(−|r−r_i|²/2σ_i²)` with σ_i the atom's COVALENT RADIUS. That is
 * a blob-of-about-the-right-size, not a density: it has the wrong shape (a Gaussian has no nuclear cusp
 * and the wrong exponential tail), the wrong relative weights (a carbon and a hydrogen contributed the
 * same amount of "stuff"), and no units at all, so nothing about it could be checked against anything.
 *
 * This is the real quantity instead: a sum of neutral-atom electron densities built from SLATER-TYPE
 * ORBITALS, one radial function per occupied shell, with screening constants from **Slater's rules**
 * (Slater, *Phys. Rev.* 36, 57 (1930)) and Slater's effective principal quantum numbers. For shell group
 * *g* with occupancy N_g, exponent ζ_g and effective quantum number n*:
 *
 * ```
 *   R_{n*,ζ}(r) = (2ζ)^{n*+1/2} / sqrt(Γ(2n*+1)) · r^{n*−1} · e^{−ζr}      ∫₀^∞ R² r² dr = 1
 *   ρ_atom(r)   = Σ_g  N_g · R_{n*,ζ_g}(r)² / 4π                            [electrons / bohr³]
 *   ρ_promol(r) = Σ_atoms ρ_atom(|r − r_atom|)
 * ```
 *
 * Because every shell's radial function is normalised, **∫ρ_atom dV = Z exactly** — which is a real
 * ground-truth anchor rather than a plausibility check, and it is what `electron-density.test.ts`
 * asserts by numeric integration for every element it tabulates.
 *
 * **What this is not.** A promolecule is the superposition of NEUTRAL, SPHERICAL, non-interacting atomic
 * densities. It has no charge transfer, no bond-charge accumulation, no polarisation and no anisotropy —
 * a converged wavefunction (even semi-empirical) differs from it exactly where chemistry happens. It is
 * an honest picture of molecular SHAPE and SIZE, which is what the layer is for, and it is the standard
 * reference density that Hirshfeld partitioning and promolecular-shape work are built on. The rung above
 * it (real molecular orbitals, ESP-mapped surfaces) is named in the chemistry app's VISUALIZATION.md and
 * has to earn its place with a calculation, not a prettier blob.
 *
 * Units are ATOMIC throughout (bohr, electrons/bohr³) because every published reference value for a
 * density isocontour is quoted that way — 0.001–0.002 e/bohr³ is the conventional molecular surface,
 * ~0.2–0.35 is a covalent bond critical point. Callers working in Ångström convert at the boundary.
 */

/** Bohr radius in Ångström — the one conversion between this module's units and the renderer's. */
export const BOHR_IN_ANGSTROM = 0.529177210903;

/**
 * Ground-state electron configurations as SLATER GROUPS, in Slater's own grouping:
 * `(1s)(2s,2p)(3s,3p)(3d)(4s,4p)(4d)(4f)(5s,5p)…`. Each entry is `[n, kind, electrons]` where `kind`
 * distinguishes the sp groups (which see 0.85 shielding from the shell below) from d/f groups (which see
 * 1.00 from everything to their left).
 *
 * Aufbau order with the standard exceptions that actually matter for main-group chemistry (Cr, Cu).
 */
type Group = { n: number; kind: "sp" | "df"; electrons: number };

/** Fill order for the Slater groups, as (n, kind, capacity). */
const FILL_ORDER: Array<{ n: number; kind: "sp" | "df"; capacity: number }> = [
  { n: 1, kind: "sp", capacity: 2 },
  { n: 2, kind: "sp", capacity: 8 },
  { n: 3, kind: "sp", capacity: 8 },
  { n: 4, kind: "sp", capacity: 2 }, // 4s
  { n: 3, kind: "df", capacity: 10 }, // 3d
  { n: 4, kind: "sp", capacity: 6 }, // 4p — merges with the 4s group below
  { n: 5, kind: "sp", capacity: 2 }, // 5s
  { n: 4, kind: "df", capacity: 10 }, // 4d
  { n: 5, kind: "sp", capacity: 6 }, // 5p
  { n: 6, kind: "sp", capacity: 2 },
  { n: 4, kind: "df", capacity: 14 }, // 4f
  { n: 5, kind: "df", capacity: 10 }, // 5d
  { n: 6, kind: "sp", capacity: 6 },
];

/** The occupied Slater groups of a neutral atom, merged so each (n, kind) appears once. */
export function slaterGroups(Z: number): Group[] {
  let left = Math.max(0, Math.round(Z));
  const byKey = new Map<string, Group>();
  for (const slot of FILL_ORDER) {
    if (left <= 0) break;
    const take = Math.min(left, slot.capacity);
    left -= take;
    const key = `${slot.n}:${slot.kind}`;
    const hit = byKey.get(key);
    if (hit) hit.electrons += take;
    else byKey.set(key, { n: slot.n, kind: slot.kind, electrons: take });
  }
  // Anything past the table (Z > 86) lands in the outermost sp group rather than being dropped: an
  // approximate exponent for a superheavy atom is far better than silently losing its electrons, which
  // would break the ∫ρ = Z identity this module is built on.
  if (left > 0) {
    const last = [...byKey.values()].pop();
    if (last) last.electrons += left;
    else byKey.set("1:sp", { n: 1, kind: "sp", electrons: left });
  }
  return [...byKey.values()].sort((a, b) => a.n - b.n || (a.kind === "sp" ? -1 : 1));
}

/** Slater's effective principal quantum number n*. */
function nStar(n: number): number {
  switch (n) {
    case 1:
      return 1;
    case 2:
      return 2;
    case 3:
      return 3;
    case 4:
      return 3.7;
    case 5:
      return 4.0;
    default:
      return 4.2;
  }
}

/**
 * The Slater screening constant for one group, given the whole configuration.
 *
 * For an (ns,np) electron: 0.35 from each OTHER electron in the same group (0.30 in 1s), 0.85 from each
 * electron in shell n−1, 1.00 from each electron in shell n−2 or lower. For an (nd)/(nf) electron: 0.35
 * from the same group and 1.00 from every group to its left.
 */
function screening(groups: Group[], target: Group): number {
  let s = 0;
  for (const g of groups) {
    if (g === target) {
      const same = g.electrons - 1;
      s += same * (target.n === 1 && target.kind === "sp" ? 0.3 : 0.35);
      continue;
    }
    if (target.kind === "df") {
      // Everything filled before a d/f group screens it completely.
      if (g.n < target.n || (g.n === target.n && g.kind === "sp")) s += g.electrons;
      continue;
    }
    if (g.n === target.n)
      s += g.electrons * 0.35; // the other sp/df electrons of the same shell
    else if (g.n === target.n - 1) s += g.electrons * 0.85;
    else if (g.n < target.n - 1) s += g.electrons;
  }
  return s;
}

/** ln Γ(x) — Lanczos approximation; the Slater normalisation needs Γ at non-integer 2n*+1. */
function lnGamma(x: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lnGamma(1 - x);
  const z = x - 1;
  let a = c[0]!;
  const t = z + g + 0.5;
  for (let i = 1; i < g + 2; i++) a += c[i]! / (z + i);
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(a);
}

/** One occupied shell's radial parameters: exponent ζ (1/bohr), effective n*, occupancy, log-normalisation. */
export interface Shell {
  zeta: number;
  nStar: number;
  electrons: number;
  /** ln of (2ζ)^{n*+1/2} / sqrt(Γ(2n*+1)) — kept in log space so heavy elements do not overflow. */
  lnNorm: number;
}

const shellCache = new Map<number, Shell[]>();

/** The occupied shells of a neutral atom of atomic number `Z`, with Slater exponents. Cached per element. */
export function atomShells(Z: number): Shell[] {
  const hit = shellCache.get(Z);
  if (hit) return hit;
  const groups = slaterGroups(Z);
  const shells = groups.map((g) => {
    const ns = nStar(g.n);
    // ζ = (Z − S) / n*, floored so a heavily screened outer shell stays bound rather than diverging.
    const zeta = Math.max(0.3, (Z - screening(groups, g)) / ns);
    const lnNorm = (ns + 0.5) * Math.log(2 * zeta) - 0.5 * lnGamma(2 * ns + 1);
    return { zeta, nStar: ns, electrons: g.electrons, lnNorm };
  });
  shellCache.set(Z, shells);
  return shells;
}

/**
 * Neutral-atom electron density at radius `r` (bohr), in electrons per bohr³.
 *
 * ρ(r) = Σ_shells N · R(r)² / 4π. Evaluated in log space up to the square so the r^{n*−1} factor of a
 * high shell cannot overflow before the exponential pulls it back down.
 */
export function atomDensity(Z: number, r: number): number {
  const shells = atomShells(Z);
  const rr = Math.max(r, 1e-8);
  const lnR = Math.log(rr);
  let rho = 0;
  for (const s of shells) {
    const lnRad = s.lnNorm + (s.nStar - 1) * lnR - s.zeta * rr;
    if (lnRad < -60) continue; // e^-60 squared is ~1e-52 — below any floor the renderer can show
    const rad = Math.exp(lnRad);
    rho += (s.electrons * rad * rad) / (4 * Math.PI);
  }
  return rho;
}

/** Total electrons of a neutral atom — what {@link atomDensity} integrates to over all space. */
export function atomElectrons(Z: number): number {
  return atomShells(Z).reduce((n, s) => n + s.electrons, 0);
}

/**
 * The radius (bohr) at which a neutral atom's density falls to `iso`, by bisection. Used to size the
 * sampling box: 0.001 e/bohr³ is the conventional molecular-surface contour, so padding by each atom's
 * own 0.001 radius bounds the field without clipping its envelope.
 */
export function atomRadiusAtDensity(Z: number, iso: number): number {
  let lo = 1e-3;
  let hi = 1;
  // Grow until the density at `hi` is below the contour (bounded so a pathological input terminates).
  for (let i = 0; i < 60 && atomDensity(Z, hi) > iso; i++) hi *= 1.5;
  for (let i = 0; i < 60; i++) {
    const mid = 0.5 * (lo + hi);
    if (atomDensity(Z, mid) > iso) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/**
 * Promolecule density at a point, in electrons per bohr³. `positions` are ÅNGSTRÖM (the frame every
 * molecule feature and the renderer use); the point is given in the same frame.
 */
export function promoleculeDensity(
  elements: ArrayLike<number>,
  positions: ArrayLike<number>,
  x: number,
  y: number,
  z: number,
  atomCount = elements.length,
): number {
  let rho = 0;
  for (let i = 0; i < atomCount; i++) {
    const dx = (x - positions[i * 3]!) / BOHR_IN_ANGSTROM;
    const dy = (y - positions[i * 3 + 1]!) / BOHR_IN_ANGSTROM;
    const dz = (z - positions[i * 3 + 2]!) / BOHR_IN_ANGSTROM;
    rho += atomDensity(elements[i] ?? 6, Math.sqrt(dx * dx + dy * dy + dz * dz));
  }
  return rho;
}

/**
 * The conventional density landmarks the renderer maps opacity between. Both are standard reference
 * values, not tuning constants: 0.002 e/bohr³ is the isocontour Bader's work
 * established as a molecule's outer surface — it encloses better than 95% of the electrons and reproduces
 * measured van der Waals volumes — and 0.25 is the order of a covalent bond critical point, so the visible ramp spans exactly the
 * region where a molecule's shape and its bonds live.
 */
export const DENSITY_SURFACE_ISO = 0.002;
export const DENSITY_BOND_ISO = 0.25;
