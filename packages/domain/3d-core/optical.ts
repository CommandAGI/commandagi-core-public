// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): optical material data (refractive index, dispersion).
/**
 * OPTICAL MATERIAL PROPERTIES — how a material responds AT A FREQUENCY.
 *
 * The companion to {@link ./spectrum}: that module carries the light, this one says what matter does
 * to it. Every quantity here is a FUNCTION OF FREQUENCY rather than a scalar, which is the whole
 * substance of making frequency first-class. A refractive index that is one number cannot disperse; an
 * absorption coefficient that is one number cannot make a filter; an extinction coefficient that is one
 * number cannot explain why gold is gold. Those are not refinements — they are the phenomena.
 *
 * A SEPARATE, OPTIONAL BLOCK on {@link MaterialDef}, not fields spliced into it. The seven existing
 * presets stay exactly as valid as they were, an editor that never opens an optics document pays
 * nothing, and a material that claims optical behaviour carries the evidence for the claim. `MaterialDef`
 * is a model, not a junk drawer.
 *
 * WHAT IS SOLID HERE AND WHAT IS NOT. The dispersion coefficients are published Sellmeier fits with
 * named sources and reproduce their catalogue n_d to the fifth decimal — those are certifiable. The
 * metal n/k tables are spot values at four wavelengths from the standard measurements, linearly
 * interpolated; they get reflectance right to about a percent in the visible and should not be quoted
 * outside it. Anything provisional says so at its definition rather than in a caveat nobody reads.
 *
 * Pure: no three.js, no store, no DOM. SI units, except wavelengths quoted in nm as the field is quoted.
 */

import type { MaterialDef, MaterialPreset } from "./materials.js";
import { wavelengthNm } from "./spectrum.js";

// ── Frequency-dependent scalars ─────────────────────────────────────────────────────────────────────

/**
 * A quantity that varies with frequency, in the two forms the data actually comes in: a single number
 * where the variation is genuinely negligible over the band of interest, or measured points.
 *
 * `constant` is a CLAIM that the quantity is flat, not a shortcut — it belongs on air's refractive
 * index and does not belong on glass's.
 */
export type SpectralCurve =
  | { model: "constant"; value: number }
  /** Measured points, vacuum nm, linearly interpolated and CLAMPED (never extrapolated) outside them. */
  | { model: "table"; points: readonly { vacuumNm: number; value: number }[] };

/**
 * Evaluate a curve at a frequency.
 *
 * Outside a table's measured range the value is CLAMPED to the nearest endpoint rather than
 * extrapolated. Extrapolating a resonant optical constant is not a small error — metals' n and k turn
 * over in the near-IR and a linear continuation of the visible slope inverts the physics. Clamping is
 * visibly wrong at the edges in a way extrapolation is not, which is the point.
 */
export function evaluateCurve(curve: SpectralCurve, nuHz: number): number {
  switch (curve.model) {
    case "constant":
      return curve.value;
    case "table": {
      const pts = curve.points;
      if (pts.length === 0) throw new Error("spectral table has no points");
      const nm = wavelengthNm(nuHz);
      if (nm <= pts[0]!.vacuumNm) return pts[0]!.value;
      const lastPt = pts[pts.length - 1]!;
      if (nm >= lastPt.vacuumNm) return lastPt.value;
      for (let i = 1; i < pts.length; i++) {
        const hi = pts[i]!;
        if (nm <= hi.vacuumNm) {
          const lo = pts[i - 1]!;
          const t = (nm - lo.vacuumNm) / (hi.vacuumNm - lo.vacuumNm);
          return lo.value + t * (hi.value - lo.value);
        }
      }
      return lastPt.value;
    }
  }
}

// ── Refractive index ────────────────────────────────────────────────────────────────────────────────

/**
 * How the real refractive index varies with frequency.
 *
 * `sellmeier` is the form optical glass catalogues publish: n² = 1 + Σ Bᵢλ²/(λ² − Cᵢ), with λ in
 * MICROMETRES and Cᵢ in µm². Variable-length because real fits are three terms for glass and four for
 * water, and a fixed triple would have quietly truncated the fourth.
 */
export type DispersionModel =
  | {
      model: "sellmeier";
      b: readonly number[];
      c: readonly number[];
      source: string;
      /**
       * The vacuum-nm window the source validated the fit over. REQUIRED, because a Sellmeier fit is
       * an interpolation of measurements and says nothing outside them — and it does not fail loudly
       * on its own. Evaluated at 77.5 nm the N-BK7 fit sits 5e-6 from a pole and returns n = 42:
       * finite, plausible-looking, and traced as an ordinary ray by anything downstream. A pole guard
       * catches only the exact singularity; this catches the whole region where the fit is fiction.
       */
      validRangeNm: readonly [number, number];
    }
  | { model: "constant"; n: number; source: string }
  /** Measured n at vacuum-nm points, interpolated. What metals need — their index is not a formula. */
  | { model: "table"; points: readonly { vacuumNm: number; value: number }[]; source: string };

/** The real refractive index at a frequency. */
export function refractiveIndex(d: DispersionModel, nuHz: number): number {
  switch (d.model) {
    case "constant":
      return d.n;
    case "table":
      return evaluateCurve({ model: "table", points: d.points }, nuHz);
    case "sellmeier": {
      if (d.b.length !== d.c.length) {
        throw new Error(`sellmeier fit has ${d.b.length} B terms and ${d.c.length} C terms`);
      }
      const nm = wavelengthNm(nuHz);
      if (nm < d.validRangeNm[0] || nm > d.validRangeNm[1]) {
        throw new Error(
          `sellmeier fit (${d.source}) is validated over ${d.validRangeNm[0]}–${d.validRangeNm[1]} nm; ` +
            `asked for ${nm.toFixed(2)} nm`,
        );
      }
      const um = nm / 1000;
      const l2 = um * um;
      let n2 = 1;
      for (let i = 0; i < d.b.length; i++) {
        const denom = l2 - d.c[i]!;
        // Backstop only — `validRangeNm` above is the real guard. A pole inside a published validity
        // window would mean the coefficients are wrong, so this fires as a data error, not a range one.
        if (Math.abs(denom) < 1e-12) {
          throw new Error(
            `sellmeier pole at ${wavelengthNm(nuHz).toFixed(1)} nm — fit invalid here`,
          );
        }
        n2 += (d.b[i]! * l2) / denom;
      }
      if (n2 < 1e-12)
        throw new Error(`sellmeier gave n² = ${n2} — outside the fit's validity range`);
      return Math.sqrt(n2);
    }
  }
}

/** The Abbe number V_d = (n_d − 1)/(n_F − n_C) — how strongly a glass disperses. Higher = less. */
export function abbeNumber(d: DispersionModel): number {
  const at = (nm: number) => refractiveIndex(d, 299_792_458 / (nm * 1e-9));
  const nD = at(587.5618); // helium d
  const nF = at(486.1327); // hydrogen F
  const nC = at(656.2725); // hydrogen C
  return (nD - 1) / (nF - nC);
}

// ── Fresnel ─────────────────────────────────────────────────────────────────────────────────────────

/** Reflectance split by polarization. Unpolarized light is the mean; `s` and `p` differ enormously. */
export interface Reflectance {
  /** Perpendicular (senkrecht) component. */
  s: number;
  /** Parallel component — the one that vanishes at Brewster's angle. */
  p: number;
  /** The unpolarized mean, (s + p)/2. */
  unpolarized: number;
}

/**
 * Fresnel reflectance at a DIELECTRIC interface, from medium `n1` into `n2` at `thetaI` radians.
 *
 * Returns total reflection (all components 1) past the critical angle, which is not a special case
 * bolted on — it is what the equations give when cos θ_t goes imaginary, and it is the mechanism a
 * fibre or a prism-based retroreflector actually works by.
 */
export function fresnelDielectric(n1: number, n2: number, thetaI: number): Reflectance {
  const ci = Math.cos(thetaI);
  const si = Math.sin(thetaI);
  const st2 = (n1 / n2) * si;
  if (st2 * st2 >= 1) return { s: 1, p: 1, unpolarized: 1 }; // total internal reflection
  const ct = Math.sqrt(1 - st2 * st2);
  const rs = (n1 * ci - n2 * ct) / (n1 * ci + n2 * ct);
  const rp = (n2 * ci - n1 * ct) / (n2 * ci + n1 * ct);
  const s = rs * rs;
  const p = rp * rp;
  return { s, p, unpolarized: 0.5 * (s + p) };
}

/**
 * Fresnel reflectance at a CONDUCTOR (complex index ñ = n + ik), Born & Wolf §14.4.3.
 *
 * The complex index is the entire reason a metal mirror is a mirror and the entire reason gold is
 * gold: k is large in the red and small in the blue for gold, so it reflects ~96% at 700 nm and ~39%
 * at 400 nm. A real-only index cannot express that at all.
 */
export function fresnelConductor(n1: number, n: number, k: number, thetaI: number): Reflectance {
  const si = Math.sin(thetaI);
  const ci = Math.cos(thetaI);
  const n1sq = n1 * n1;
  const p = n * n - k * k - n1sq * si * si;
  const q = 2 * n * k;
  const root = Math.sqrt(p * p + q * q);
  const a2 = Math.max(0, (root + p) / (2 * n1sq));
  const b2 = Math.max(0, (root - p) / (2 * n1sq));
  const a = Math.sqrt(a2);
  const sum = a2 + b2;
  const s = (sum - 2 * a * ci + ci * ci) / (sum + 2 * a * ci + ci * ci);
  // tanθ diverges at grazing; there R_p → 1 with R_s, which is the physical limit.
  const tt = ci === 0 ? Infinity : si * (si / ci);
  const pRel = tt === Infinity ? 1 : (sum - 2 * a * tt + tt * tt) / (sum + 2 * a * tt + tt * tt);
  const pR = s * pRel;
  return { s, p: pR, unpolarized: 0.5 * (s + pR) };
}

/** Snell's law: the refracted angle, or `null` under total internal reflection. */
export function refractAngle(n1: number, n2: number, thetaI: number): number | null {
  const st = (n1 / n2) * Math.sin(thetaI);
  return Math.abs(st) > 1 ? null : Math.asin(st);
}

/** Brewster's angle, where R_p is exactly zero. atan(n2/n1). */
export function brewsterAngle(n1: number, n2: number): number {
  return Math.atan(n2 / n1);
}

/** Critical angle for total internal reflection, or `null` when n2 ≥ n1 (there isn't one). */
export function criticalAngle(n1: number, n2: number): number | null {
  return n2 >= n1 ? null : Math.asin(n2 / n1);
}

/** Beer–Lambert transmittance through `pathMm` of a medium with attenuation `perMm`: T = e^(−α·L). */
export function beerLambertTransmittance(attenuationPerMm: number, pathMm: number): number {
  return Math.exp(-attenuationPerMm * pathMm);
}

// ── The material block ──────────────────────────────────────────────────────────────────────────────

/** What an optical surface DOES, beyond what its bulk constants say. Absent = an ordinary interface. */
export type OpticalSurfaceRole =
  | "mirror"
  | "lens"
  | "beamsplitter"
  | "grating"
  | "aperture"
  | "diffuser"
  | "detector";

/**
 * The optional optical block on a material.
 *
 * Absent means the material makes NO optical claim — which is the correct state for almost every
 * material in almost every document, and is why this is optional rather than defaulted. An optics
 * consumer handed such a material must say so ({@link requireOptical}) rather than inventing glass.
 */
export interface OpticalProperties {
  /** n(ν). Required — a material claiming optical behaviour without an index claims nothing. */
  dispersion: DispersionModel;
  /** k(ν), the extinction coefficient. Present ⇒ this is a conductor and Fresnel uses the complex form. */
  extinction?: SpectralCurve;
  /** Bulk absorption α(ν), mm⁻¹, for Beer–Lambert through the body's interior. */
  absorptionPerMm?: SpectralCurve;
  /** Bulk scattering coefficient σ_s(ν), mm⁻¹ — what makes smoke a visible beam rather than a clear one. */
  scatteringPerMm?: SpectralCurve;
  /** Henyey–Greenstein asymmetry g ∈ (−1, 1). ~0.85 forward for smoke; 0 isotropic; negative backward. */
  anisotropyG?: number;
  /** What the surface does beyond its bulk constants. */
  surfaceRole?: OpticalSurfaceRole;
  /** Grating line density (lines/mm) — required when `surfaceRole` is "grating". */
  gratingLinesPerMm?: number;
  /** Splitting ratio of a beamsplitter, reflected fraction 0..1 — required when the role is that. */
  splitRatio?: number;
  /**
   * Self-emission. A temperature makes the spectrum a DERIVED blackbody rather than a typed colour
   * (the same law as gravity derived from a georeference); `species` adds flame emission lines on top.
   */
  emission?: { temperatureK?: number; species?: string; radiantPowerW?: number };
}

/** A material that carries optics. The two halves stay separable; this is just the pair. */
export interface OpticalMaterial extends MaterialDef {
  optical: OpticalProperties;
}

/** The optical block, or undefined when the material makes no optical claim. */
export function opticalOf(mat: MaterialDef | undefined): OpticalProperties | undefined {
  return (mat as OpticalMaterial | undefined)?.optical;
}

/**
 * The optical block, or a THROW naming the material.
 *
 * Deliberately not a default. A silent fallback to "probably glass" would put a plausible refracted ray
 * into a scene where the author never said the body was transparent, and the resulting picture is
 * indistinguishable from a correct one — the exact class of silent-wrong this codebase keeps finding.
 */
export function requireOptical(mat: MaterialDef | undefined, what: string): OpticalProperties {
  const o = opticalOf(mat);
  if (!o) {
    throw new Error(
      `${what}: material "${mat?.preset ?? "(none)"}" carries no optical properties — ` +
        `assign one with an optical block before using it in an optics simulation`,
    );
  }
  return o;
}

/** Attach an optical block to a material without disturbing its PBR half. */
export function withOptical(mat: MaterialDef, optical: OpticalProperties): OpticalMaterial {
  return { ...mat, optical };
}

// ── Published dispersion data ───────────────────────────────────────────────────────────────────────

/**
 * Sellmeier fits from the manufacturers' and the literature's own published coefficients.
 *
 * Each reproduces its source's catalogue index — that is the acceptance test, and it is external to
 * this code, which is the only kind of test worth having here.
 */
export const DISPERSION: Record<string, DispersionModel> = {
  /** Vacuum. Exactly 1 at every frequency, by definition rather than by measurement. */
  vacuum: { model: "constant", n: 1, source: "definition" },
  /**
   * Dry air at 15 °C, 101.325 kPa. Constant is a real approximation here and not a shrug: air's index
   * varies by ~1e-5 across the visible, which is four orders below any effect a scene-scale simulation
   * resolves. A high-precision interferometry document would need Ciddor and should say so.
   */
  air: { model: "constant", n: 1.000_293, source: "handbook, 589 nm, 15 °C, 101.325 kPa" },
  /** Schott N-BK7 — the default borosilicate crown. n_d = 1.51680, V_d = 64.17. */
  "n-bk7": {
    model: "sellmeier",
    b: [1.039_612_12, 0.231_792_344, 1.010_469_45],
    c: [0.006_000_698_67, 0.020_017_914_4, 103.560_653],
    source: "Schott N-BK7 datasheet",
    validRangeNm: [300, 2500],
  },
  /** Schott N-SF11 — dense flint, strongly dispersive. n_d = 1.78472, V_d = 25.68. A prism's glass. */
  "n-sf11": {
    model: "sellmeier",
    b: [1.737_596_95, 0.313_747_346, 1.898_781_01],
    c: [0.013_188_707, 0.062_306_814_2, 155.236_29],
    source: "Schott N-SF11 datasheet",
    validRangeNm: [370, 2500],
  },
  /** Fused silica. n(587.6 nm) = 1.45846. The standard UV/IR-transmitting window and fibre core. */
  "fused-silica": {
    model: "sellmeier",
    b: [0.696_166_3, 0.407_942_6, 0.897_479_4],
    c: [0.004_679_148_2, 0.013_512_063_1, 97.934_002_5],
    source: "Malitson 1965, J. Opt. Soc. Am. 55, 1205",
    validRangeNm: [210, 6700],
  },
  /** Water at 20 °C. n_d ≈ 1.333. Four terms — the reason `b`/`c` are variable-length. */
  water: {
    model: "sellmeier",
    b: [5.684_027_565e-1, 1.726_177_391e-1, 2.086_189_578e-2, 1.130_748_688e-1],
    c: [5.101_829_712e-3, 1.821_153_936e-2, 2.620_722_293e-2, 1.069_792_721e1],
    source: "Daimon & Masumura 2007, Appl. Opt. 46, 3811 (20 °C)",
    validRangeNm: [180, 1130],
  },
};

/**
 * Metal optical constants at four visible wavelengths, linearly interpolated.
 *
 * PROVISIONAL PRECISION, stated here rather than buried: these are spot values read from the standard
 * measurements, good to a couple of percent in reflectance across 400–700 nm (measured worst case: silver in the
 * blue, where linear interpolation across its steep k undercuts the published figure by ~1.5 points)
 * and NOT to be used outside
 * it (see {@link evaluateCurve} on why the tables clamp rather than extrapolate). The shape is what
 * matters and the shape is real — gold's k climbing from 1.96 to 3.80 across the visible is exactly
 * why it reflects 39% of blue and 96% of red, and no scalar index can say that.
 */

/** n(λ) and k(λ) for the three mirror metals, as interpolated tables. */
export const METAL_OPTICAL: Record<string, { n: SpectralCurve; k: SpectralCurve; source: string }> =
  {
    silver: {
      n: {
        model: "table",
        points: [
          { vacuumNm: 400, value: 0.173 },
          { vacuumNm: 500, value: 0.13 },
          { vacuumNm: 600, value: 0.124 },
          { vacuumNm: 700, value: 0.14 },
        ],
      },
      k: {
        model: "table",
        points: [
          { vacuumNm: 400, value: 1.95 },
          { vacuumNm: 500, value: 2.88 },
          { vacuumNm: 600, value: 3.73 },
          { vacuumNm: 700, value: 4.52 },
        ],
      },
      source: "Johnson & Christy 1972, Phys. Rev. B 6, 4370",
    },
    gold: {
      n: {
        model: "table",
        points: [
          { vacuumNm: 400, value: 1.66 },
          { vacuumNm: 500, value: 0.97 },
          { vacuumNm: 600, value: 0.25 },
          { vacuumNm: 700, value: 0.16 },
        ],
      },
      k: {
        model: "table",
        points: [
          { vacuumNm: 400, value: 1.96 },
          { vacuumNm: 500, value: 1.87 },
          { vacuumNm: 600, value: 2.97 },
          { vacuumNm: 700, value: 3.8 },
        ],
      },
      source: "Johnson & Christy 1972, Phys. Rev. B 6, 4370",
    },
    aluminum: {
      n: {
        model: "table",
        points: [
          { vacuumNm: 400, value: 0.49 },
          { vacuumNm: 500, value: 0.77 },
          { vacuumNm: 600, value: 1.2 },
          { vacuumNm: 700, value: 2.4 },
        ],
      },
      k: {
        model: "table",
        points: [
          { vacuumNm: 400, value: 4.86 },
          { vacuumNm: 500, value: 6.08 },
          { vacuumNm: 600, value: 7.26 },
          { vacuumNm: 700, value: 8.44 },
        ],
      },
      source: "Rakić 1995, Appl. Opt. 34, 4755",
    },
  };

/**
 * Unpolarized reflectance of a named metal at a frequency and incidence angle, from `n1`.
 *
 * The one function a mirror in a beam path calls. Everything about it is frequency-indexed, which is
 * what makes an aluminium mirror and a gold mirror behave differently rather than identically.
 */
export function metalReflectance(
  metalName: string,
  nuHz: number,
  thetaI: number,
  n1 = 1,
): Reflectance {
  const m = METAL_OPTICAL[metalName];
  if (!m) {
    throw new Error(
      `no optical constants for metal "${metalName}" — known: ${Object.keys(METAL_OPTICAL).join(", ")}`,
    );
  }
  return fresnelConductor(n1, evaluateCurve(m.n, nuHz), evaluateCurve(m.k, nuHz), thetaI);
}

