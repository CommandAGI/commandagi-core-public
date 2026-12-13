// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): light spectra (black body, emission lines, CIE colour).
/**
 * THE FREQUENCY AXIS — one electromagnetic spectrum, carried as frequency, shared by every optical,
 * thermal and EM consumer in the document.
 *
 * ── WHY FREQUENCY AND NOT WAVELENGTH ────────────────────────────────────────────────────────────────
 *
 * Wavelength is the one people quote and it is the wrong thing to STORE, because it is not invariant.
 * A 532 nm beam entering BK7 is still 532 nm to everyone who talks about it and is physically 350 nm
 * inside the glass (λ = λ₀/n). Store wavelength and every interface crossing raises a question the type
 * cannot answer — is this the vacuum figure or the in-medium one — and the answer is wrong silently,
 * in the direction of the refractive index, which is exactly the size of the effect a dispersion
 * experiment is trying to measure. Frequency does not change at an interface. It is what the photon
 * actually carries and it is what stays true through the whole transport chain.
 *
 * So: ν in Hz is stored. λ₀ = c/ν is DERIVED for display and for the dispersion formulae, which are
 * tabulated in vacuum µm by convention ({@link ./optical}). In-medium wavelength is c/(nν) and is
 * never stored at all.
 *
 * ── WHY TOTAL POWER PER COMPONENT, NOT SPECTRAL DENSITY ─────────────────────────────────────────────
 *
 * Each component carries WATTS, not W/Hz and not W/nm. That is a deliberate refusal of the dλ↔dν
 * Jacobian: a spectral density expressed per unit wavelength and one expressed per unit frequency
 * differ by λ²/c, so any code that mixes the two conventions is wrong by a factor that varies across
 * the spectrum — the classic way spectral code is wrong while looking plausible (it is why the Wien
 * peak in frequency is not c divided by the Wien peak in wavelength; see {@link wienPeakHz}). Integrate
 * once, at construction, and every consumer downstream just sums.
 *
 * ── WHY SPARSE COMPONENTS AND NOT A FIXED BAND VECTOR ───────────────────────────────────────────────
 *
 * A laser IS a line. Binning 532.000 nm into a 25 nm bucket discards the experiment. A metal-salt
 * flame emission is a handful of lines. A blackbody is a smooth continuum. A fixed N-bin vector
 * represents the third well, the first two not at all, and costs N slots for a source that occupies
 * one. So a spectrum is a LIST: lines where physics gives lines, bands where it gives a continuum.
 * Fixed bins reappear at exactly one place — the CIE integral at the very end, which is a RENDERING
 * concern and never a storage one.
 *
 * Pure: no three.js, no store, no DOM. Units are SI throughout (Hz, W, m, K).
 */

// ── Physical constants (CODATA 2018, exact by SI definition where marked) ───────────────────────────

/** Speed of light in vacuum, m/s. Exact by SI definition. */
export const C_M_PER_S = 299_792_458;
/** Planck constant, J·s. Exact by SI definition. */
export const PLANCK_J_S = 6.626_070_15e-34;
/** Boltzmann constant, J/K. Exact by SI definition. */
export const BOLTZMANN_J_PER_K = 1.380_649e-23;
/** Stefan–Boltzmann constant, W·m⁻²·K⁻⁴. Derived: σ = 2π⁵k⁴/(15h³c²). */
export const STEFAN_BOLTZMANN_W_PER_M2_K4 = 5.670_374_419e-8;
/**
 * Maximum luminous efficacy of radiation, lm/W at 540 THz. Exact by SI definition (the candela is
 * defined by it), and the constant that converts a radiometric quantity into a photometric one.
 */
export const LUMINOUS_EFFICACY_LM_PER_W = 683;

/**
 * The root of x = 3(1 − e^(−x)), i.e. the dimensionless location of Planck's peak in FREQUENCY.
 * Its wavelength-form sibling solves x = 5(1 − e^(−x)) and is 4.965114…; the two are different
 * numbers because the peak of a density depends on what the density is per. See {@link wienPeakHz}.
 */
export const WIEN_FREQUENCY_X = 2.821_439_372_122_08;

/** Vacuum wavelength (nm) of a frequency. Display and dispersion-formula input only — never stored. */
export function wavelengthNm(nuHz: number): number {
  return (C_M_PER_S / nuHz) * 1e9;
}

/** Frequency (Hz) of a VACUUM wavelength in nm. The boundary where a quoted figure becomes storable. */
export function frequencyHz(vacuumNm: number): number {
  return C_M_PER_S / (vacuumNm * 1e-9);
}


// ── The spectral quantity ───────────────────────────────────────────────────────────────────────────

/**
 * One component of a spectrum. Both carry TOTAL power in watts (see the header on why not density).
 *
 * A `line` is monochromatic — all of its power at one frequency. `fwhmHz` is the physical linewidth
 * when it is known and is carried for the consumers that care (a grating's resolving power, a
 * coherence-length calculation); it does NOT spread the power, because for every purpose in a scene
 * of millimetres a laser line is a delta.
 *
 * A `band` spreads its power uniformly over [nuLoHz, nuHiHz]. That is what a sampled continuum is:
 * `blackbodySpectrum` integrates Planck over each band exactly and hands back the integral.
 */
export type SpectralComponent =
  | { kind: "line"; nuHz: number; powerW: number; fwhmHz?: number }
  | { kind: "band"; nuLoHz: number; nuHiHz: number; powerW: number };

/** A spectral power distribution: what an emitter emits, or what arrives somewhere. */
export interface Spectrum {
  components: SpectralComponent[];
}

/** The representative frequency of a component — the line itself, or a band's midpoint. */
export function componentNuHz(c: SpectralComponent): number {
  return c.kind === "line" ? c.nuHz : 0.5 * (c.nuLoHz + c.nuHiHz);
}

/** Total radiant power (W) across every component. */
export function totalPowerW(s: Spectrum): number {
  let sum = 0;
  for (const c of s.components) sum += c.powerW;
  return sum;
}

/** A monochromatic source — the honest representation of a laser. `vacuumNm` is how lasers are quoted. */
export function laserLine(vacuumNm: number, powerW: number, fwhmHz?: number): Spectrum {
  return {
    components: [
      {
        kind: "line",
        nuHz: frequencyHz(vacuumNm),
        powerW,
        ...(fwhmHz === undefined ? {} : { fwhmHz }),
      },
    ],
  };
}

/** Scale every component's power (attenuation, a splitter's ratio, an inverse-square falloff). */
export function scaleSpectrum(s: Spectrum, factor: number): Spectrum {
  return { components: s.components.map((c) => ({ ...c, powerW: c.powerW * factor })) };
}

/**
 * Attenuate each component by a frequency-DEPENDENT factor — the shape every optical interaction has
 * (Beer–Lambert absorption, a Fresnel coefficient, a filter, a detector's quantum efficiency).
 *
 * This is the function that makes frequency first-class rather than decorative: the response is
 * evaluated AT each component's own frequency, so dispersion through a prism is a real spread and not
 * three RGB channels bent by three hand-tuned amounts.
 */
export function attenuateSpectrum(s: Spectrum, factorAt: (nuHz: number) => number): Spectrum {
  return {
    components: s.components.map((c) => ({ ...c, powerW: c.powerW * factorAt(componentNuHz(c)) })),
  };
}

/** Sum spectra (several lights on one detector). Components are concatenated, not re-binned. */
export function addSpectra(...spectra: Spectrum[]): Spectrum {
  return { components: spectra.flatMap((s) => s.components) };
}

// ── Planck / blackbody ──────────────────────────────────────────────────────────────────────────────

/**
 * Planck's law in FREQUENCY form — spectral radiance B_ν = (2hν³/c²)/(exp(hν/kT) − 1),
 * in W·sr⁻¹·m⁻²·Hz⁻¹.
 */
export function planckSpectralRadiance(nuHz: number, temperatureK: number): number {
  if (temperatureK <= 0 || nuHz <= 0) return 0;
  const x = (PLANCK_J_S * nuHz) / (BOLTZMANN_J_PER_K * temperatureK);
  // exp overflows to Infinity past ~709; the ratio is legitimately zero long before that.
  if (x > 700) return 0;
  return (2 * PLANCK_J_S * nuHz ** 3) / C_M_PER_S ** 2 / Math.expm1(x);
}

/**
 * The frequency at which Planck's law peaks, ν = x·kT/h with x = {@link WIEN_FREQUENCY_X}.
 *
 * NOT `c / wienPeakWavelengthM(T)`. Those differ by 76% and the discrepancy is real physics, not a
 * unit slip: B_ν and B_λ are densities with respect to different variables, related by |dλ/dν| = c/ν²,
 * and a maximum is not preserved through a non-linear change of variable. An implementation that
 * converts one Wien constant into the other is wrong in a way that looks like a rounding problem and
 * is not — hence both are given here, and the test suite asserts they disagree.
 */
export function wienPeakHz(temperatureK: number): number {
  return (WIEN_FREQUENCY_X * BOLTZMANN_J_PER_K * temperatureK) / PLANCK_J_S;
}

/** Wien displacement in WAVELENGTH: λ_peak·T = 2.897771955e-3 m·K. The other peak. See above. */
export function wienPeakWavelengthM(temperatureK: number): number {
  return 2.897_771_955e-3 / temperatureK;
}

/** 4-point Gauss–Legendre nodes/weights on [-1, 1] — exact through degree 7, ample for Planck. */
const GL4_X = [
  -0.861_136_311_594_053, -0.339_981_043_584_856, 0.339_981_043_584_856, 0.861_136_311_594_053,
];
const GL4_W = [
  0.347_854_845_137_454, 0.652_145_154_862_546, 0.652_145_154_862_546, 0.347_854_845_137_454,
];

/** ∫ B_ν dν over [lo, hi] by 4-point Gauss–Legendre, W·sr⁻¹·m⁻². */
function integratePlanck(loHz: number, hiHz: number, temperatureK: number): number {
  const half = 0.5 * (hiHz - loHz);
  const mid = 0.5 * (hiHz + loHz);
  let sum = 0;
  for (let i = 0; i < 4; i++)
    sum += GL4_W[i]! * planckSpectralRadiance(mid + half * GL4_X[i]!, temperatureK);
  return sum * half;
}

export interface BlackbodyOptions {
  /** Number of bands to sample the continuum into. Log-spaced in frequency. Default 64. */
  bands?: number;
  /** Frequency window. Default is the full thermal range, [0.02, 20] × the Wien peak. */
  nuLoHz?: number;
  nuHiHz?: number;
}

/**
 * A blackbody's emitted spectrum from a Lambertian surface of `areaM2` at `temperatureK`.
 *
 * Exitance is M_ν = π·B_ν (integrating a Lambertian radiance over the hemisphere), so component power
 * is π·A·∫B_ν dν over the band. Bands are LOG-spaced in frequency because Planck spans decades and
 * uniform spacing wastes most of its samples on the exponential tail.
 *
 * Over the default full window this integrates to σAT⁴ (Stefan–Boltzmann) to within quadrature error,
 * which is the test that says the sampling is not merely plausible.
 */
export function blackbodySpectrum(
  temperatureK: number,
  areaM2: number,
  opts: BlackbodyOptions = {},
): Spectrum {
  if (temperatureK <= 0 || areaM2 <= 0) return { components: [] };
  const peak = wienPeakHz(temperatureK);
  const lo = opts.nuLoHz ?? 0.02 * peak;
  const hi = opts.nuHiHz ?? 20 * peak;
  const n = Math.max(1, Math.floor(opts.bands ?? 64));
  if (!(hi > lo)) return { components: [] };

  const ratio = Math.pow(hi / lo, 1 / n);
  const components: SpectralComponent[] = [];
  let edge = lo;
  for (let i = 0; i < n; i++) {
    const next = i === n - 1 ? hi : edge * ratio;
    const powerW = Math.PI * areaM2 * integratePlanck(edge, next, temperatureK);
    if (powerW > 0) components.push({ kind: "band", nuLoHz: edge, nuHiHz: next, powerW });
    edge = next;
  }
  return { components };
}

/** Total blackbody exitance σT⁴ × area, W — the closed form the sampled spectrum must reproduce. */
export function stefanBoltzmannPowerW(temperatureK: number, areaM2: number): number {
  return STEFAN_BOLTZMANN_W_PER_M2_K4 * areaM2 * temperatureK ** 4;
}

// ── The visible window, and colour ──────────────────────────────────────────────────────────────────


/** Asymmetric Gaussian lobe, the primitive of the Wyman et al. colour-matching fit. */
function lobe(x: number, mu: number, s1: number, s2: number): number {
  const t = (x - mu) / (x < mu ? s1 : s2);
  return Math.exp(-0.5 * t * t);
}

/**
 * The CIE 1931 2° colour-matching functions x̄ ȳ z̄ at a vacuum wavelength, via the published
 * multi-lobe analytic fit — Wyman, Sloan & Shirley, "Simple Analytic Approximations to the CIE XYZ
 * Color Matching Functions", Journal of Computer Graphics Techniques 2(2), 2013.
 *
 * The fit rather than the 471-row table because it is a CITED approximation with a stated error bound
 * (a few percent, worst case in the z̄ shoulder) that we can test against published anchors — ȳ is the
 * photopic luminosity function V(λ) and must peak at 1.0 at 555 nm; equal-energy white must land on
 * x = y = 1/3. A table would be more accurate and is a drop-in replacement behind this same function
 * if a photometric consumer ever needs the last percent.
 */
export function cieXYZBar(vacuumNm: number): [number, number, number] {
  const l = vacuumNm;
  const x =
    1.056 * lobe(l, 599.8, 37.9, 31.0) +
    0.362 * lobe(l, 442.0, 16.0, 26.7) -
    0.065 * lobe(l, 501.1, 20.4, 26.2);
  const y = 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
  const z = 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
  return [x, y, z];
}

/**
 * Integrate a spectrum against the CIE observer → tristimulus XYZ.
 *
 * THIS is the only place a fixed basis appears, and it is a rendering step. Because components carry
 * total power rather than density, each one is simply evaluated at its own wavelength and weighted —
 * no dλ↔dν Jacobian anywhere, which is the whole reason the storage convention is what it is.
 *
 * A band wider than a few tens of nm is subdivided, because the CMFs curve sharply and a single
 * midpoint sample across, say, the whole visible range would report white light as green.
 */
export function spectrumToXYZ(s: Spectrum): [number, number, number] {
  let X = 0;
  let Y = 0;
  let Z = 0;
  const accumulate = (nuHz: number, powerW: number) => {
    const nm = wavelengthNm(nuHz);
    if (nm < 360 || nm > 830) return; // outside the observer; carries no colour (it may carry heat)
    const [xb, yb, zb] = cieXYZBar(nm);
    X += xb * powerW;
    Y += yb * powerW;
    Z += zb * powerW;
  };
  for (const c of s.components) {
    if (c.kind === "line") {
      accumulate(c.nuHz, c.powerW);
      continue;
    }
    const loNm = wavelengthNm(c.nuHiHz);
    const hiNm = wavelengthNm(c.nuLoHz);
    const steps = Math.min(64, Math.max(1, Math.ceil((hiNm - loNm) / 5)));
    const share = c.powerW / steps;
    for (let i = 0; i < steps; i++) {
      const nm = loNm + ((i + 0.5) * (hiNm - loNm)) / steps;
      accumulate(frequencyHz(nm), share);
    }
  }
  return [X, Y, Z];
}

/**
 * Luminous flux (lumens) of a spectrum: Φ_v = K_m ∫ V(λ)·Φ_e,λ dλ, with V(λ) = ȳ(λ).
 *
 * The photometric half of the units contract. A detector reading in watts answers "how much energy";
 * this answers "how bright does it look", and a firework-show or laser-safety question needs the
 * second. They are not interchangeable — 1 W at 555 nm is 683 lm and 1 W at 1064 nm is 0 lm while
 * being just as capable of burning a retina.
 */
export function luminousFluxLm(s: Spectrum): number {
  return LUMINOUS_EFFICACY_LM_PER_W * spectrumToXYZ(s)[1];
}

/** Linear-sRGB (D65 primaries) from CIE XYZ. May be negative/greater than one — out of gamut. */
export function xyzToLinearSrgb([X, Y, Z]: [number, number, number]): [number, number, number] {
  return [
    3.240_454_2 * X - 1.537_138_5 * Y - 0.498_531_4 * Z,
    -0.969_266_0 * X + 1.876_010_8 * Y + 0.041_556_0 * Z,
    0.055_643_4 * X - 0.204_025_9 * Y + 1.057_225_2 * Z,
  ];
}

/** The sRGB electro-optical transfer curve (linear → encoded), IEC 61966-2-1. */
export function srgbEncode(linear: number): number {
  const c = Math.max(0, Math.min(1, linear));
  return c <= 0.003_130_8 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/**
 * A displayable colour for a spectrum: normalize to the brightest channel, desaturate toward white
 * only as far as needed to bring an out-of-gamut chromaticity inside sRGB, then encode.
 *
 * Deliberately separates COLOUR from INTENSITY — a 5 mW and a 5 W green laser are the same colour and
 * differ by four orders of magnitude in power, and conflating the two is how a renderer ends up
 * unable to show a bright beam and a dim one in the same frame. Intensity belongs to the exposure /
 * tone-mapping step, which owns the whole scene's dynamic range; this owns only the hue.
 */
export function spectrumToDisplayRgb(s: Spectrum): [number, number, number] {
  const xyz = spectrumToXYZ(s);
  if (xyz[0] + xyz[1] + xyz[2] <= 0) return [0, 0, 0];
  let rgb = xyzToLinearSrgb(xyz);
  // Desaturate out-of-gamut chromaticities toward equal-energy white rather than clipping a channel,
  // which would shift the hue (a saturated 532 nm clipped in blue reads yellow-green).
  const minC = Math.min(rgb[0], rgb[1], rgb[2]);
  if (minC < 0) rgb = [rgb[0] - minC, rgb[1] - minC, rgb[2] - minC];
  const maxC = Math.max(rgb[0], rgb[1], rgb[2]);
  if (maxC <= 0) return [0, 0, 0];
  return [srgbEncode(rgb[0] / maxC), srgbEncode(rgb[1] / maxC), srgbEncode(rgb[2] / maxC)] as [
    number,
    number,
    number,
  ];
}

/** `#rrggbb` for a spectrum — what the UI paints a beam, a star or a detector readout. */
export function spectrumToHex(s: Spectrum): string {
  const [r, g, b] = spectrumToDisplayRgb(s);
  const h = (v: number) =>
    Math.round(Math.max(0, Math.min(1, v)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

// ── Emission lines ──────────────────────────────────────────────────────────────────────────────────

/**
 * Persistent flame-emission lines of the metal salts pyrotechnics actually uses, vacuum nm.
 *
 * This is the table that makes a firework's colour DERIVED FROM ITS COMPOSITION rather than painted.
 * A star is a hot particle: its continuum is {@link blackbodySpectrum} at its burn temperature and its
 * character is these lines on top. Choose strontium and you get red because strontium emits at 605–682
 * nm, not because someone typed `#ff2200`.
 *
 * Wavelengths are the standard persistent lines (NIST ASD / handbook flame-test values). Relative
 * intensities are nominal and are the weakest figures here — they depend on flame temperature and
 * chemistry, so they are a starting distribution to be calibrated against a measured spectrum, not a
 * claim. The WAVELENGTHS are solid; the WEIGHTS are provisional and are labelled so.
 */
export interface EmissionLine {
  vacuumNm: number;
  /** Nominal relative intensity within this species. Provisional — see above. */
  weight: number;
}

export const FLAME_EMISSION_LINES: Record<string, readonly EmissionLine[]> = {
  /** Sodium D doublet — the most precisely known line pair in flame chemistry. Yellow. */
  Na: [
    { vacuumNm: 589.158, weight: 1.0 },
    { vacuumNm: 589.755, weight: 0.5 },
  ],
  /** Strontium (SrCl/SrOH bands) — the red of a red star. */
  Sr: [
    { vacuumNm: 605.0, weight: 0.6 },
    { vacuumNm: 636.0, weight: 1.0 },
    { vacuumNm: 662.0, weight: 0.8 },
    { vacuumNm: 682.0, weight: 0.5 },
  ],
  /** Barium (BaCl/BaOH bands) — green. */
  Ba: [
    { vacuumNm: 511.0, weight: 0.7 },
    { vacuumNm: 515.0, weight: 1.0 },
    { vacuumNm: 524.0, weight: 0.8 },
    { vacuumNm: 535.0, weight: 0.6 },
  ],
  /** Copper(I) chloride bands — the hardest colour to make, and the blue of a blue star. */
  Cu: [
    { vacuumNm: 435.0, weight: 0.6 },
    { vacuumNm: 450.0, weight: 1.0 },
    { vacuumNm: 460.0, weight: 0.9 },
    { vacuumNm: 476.0, weight: 0.5 },
  ],
  /** Potassium — the pale violet of a KNO₃ oxidizer, usually a contaminant rather than a choice. */
  K: [
    { vacuumNm: 766.7, weight: 1.0 },
    { vacuumNm: 770.1, weight: 0.5 },
  ],
};

/** The line spectrum of a named species carrying `powerW` total, split by relative weight. */
export function emissionSpectrum(species: string, powerW: number): Spectrum {
  const lines = FLAME_EMISSION_LINES[species];
  if (!lines || lines.length === 0) {
    throw new Error(
      `no flame emission lines for species "${species}" — known: ${Object.keys(FLAME_EMISSION_LINES).join(", ")}`,
    );
  }
  const total = lines.reduce((a, l) => a + l.weight, 0);
  return {
    components: lines.map((l) => ({
      kind: "line" as const,
      nuHz: frequencyHz(l.vacuumNm),
      powerW: (powerW * l.weight) / total,
    })),
  };
}
