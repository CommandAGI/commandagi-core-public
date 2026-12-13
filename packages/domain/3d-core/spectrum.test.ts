// Every assertion here is anchored to something that is NOT this code: an SI-defined constant, a
// published catalogue value, a closed-form limit, or a measured spectral line. A test written from
// this module's own output would lock in whatever it does today, which for spectral code is exactly
// the failure mode — wrong spectral code produces beautiful, plausible pictures.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOLTZMANN_J_PER_K,
  C_M_PER_S,
  LUMINOUS_EFFICACY_LM_PER_W,
  addSpectra,
  attenuateSpectrum,
  blackbodySpectrum,
  cieXYZBar,
  emissionSpectrum,
  frequencyHz,
  laserLine,
  luminousFluxLm,
  planckSpectralRadiance,
  spectrumToDisplayRgb,
  spectrumToXYZ,
  stefanBoltzmannPowerW,
  totalPowerW,
  wavelengthNm,
  wienPeakHz,
  wienPeakWavelengthM,
} from "./spectrum";

/** Relative closeness — the right comparison when the quantities span 30 orders of magnitude. */
const rel = (actual: number, expected: number, tol: number, what: string) =>
  assert.ok(
    Math.abs(actual / expected - 1) <= tol,
    `${what}: got ${actual}, expected ${expected} (rel tol ${tol})`,
  );
const near = (actual: number, expected: number, tol: number, what: string) =>
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${what}: got ${actual}, expected ${expected} ± ${tol}`,
  );

// ── frequency is the stored quantity ────────────────────────────────────────────────────────────────

test("frequency round-trips a quoted wavelength", () => {
  // 532 nm is the frequency-doubled Nd:YAG line every green laser pointer is.
  near(wavelengthNm(frequencyHz(532)), 532, 1e-9, "532 nm round trip");
});

test("the sodium D line lands at its measured frequency", () => {
  // 589.158 nm vacuum → 508.85 THz. An independent arithmetic check on c/λ.
  near(frequencyHz(589.158) / 1e12, 508.85, 0.05, "Na D frequency");
});

test("a laser line carries all its power at one frequency", () => {
  const s = laserLine(532, 0.005);
  assert.equal(s.components.length, 1);
  assert.equal(s.components[0]!.kind, "line");
  rel(totalPowerW(s), 0.005, 1e-12, "laser power");
});

// ── Planck ──────────────────────────────────────────────────────────────────────────────────────────

test("Planck reproduces the Rayleigh-Jeans limit at low frequency", () => {
  // hν ≪ kT ⇒ B_ν → 2ν²kT/c². An independent closed form, not a re-derivation of the code.
  const T = 5000;
  const nu = 1e11; // hν/kT ≈ 0.001
  const rayleighJeans = (2 * nu * nu * BOLTZMANN_J_PER_K * T) / C_M_PER_S ** 2;
  rel(planckSpectralRadiance(nu, T), rayleighJeans, 1e-3, "Rayleigh-Jeans limit");
});

test("the sampled blackbody integrates to Stefan-Boltzmann", () => {
  // THE test that says the band sampling is not merely plausible: σT⁴ is measured physics and the
  // sampled spectrum has to reproduce it without ever being told what it is.
  for (const T of [1000, 2500, 5778]) {
    rel(
      totalPowerW(blackbodySpectrum(T, 1, { bands: 96 })),
      stefanBoltzmannPowerW(T, 1),
      5e-3,
      `σT⁴ at ${T}K`,
    );
  }
});

test("blackbody power scales as T⁴ and linearly with area", () => {
  const a = totalPowerW(blackbodySpectrum(1000, 1));
  rel(totalPowerW(blackbodySpectrum(2000, 1)) / a, 16, 0.01, "T⁴ scaling");
  rel(totalPowerW(blackbodySpectrum(1000, 3)) / a, 3, 1e-9, "area scaling");
});

test("MUST-FAIL CONTROL: the frequency Wien peak is NOT c over the wavelength Wien peak", () => {
  // B_ν and B_λ are densities with respect to different variables, so their maxima are different
  // physical frequencies. An implementation that converted one Wien constant into the other passes
  // every other test in this file and fails only this one. The ratio is 5.0996/2.8978 = 1.7598.
  const T = 3000;
  const naive = C_M_PER_S / wienPeakWavelengthM(T);
  rel(naive / wienPeakHz(T), 1.7598, 1e-3, "the two Wien peaks disagree by this much");
  assert.ok(Math.abs(naive / wienPeakHz(T) - 1) > 0.5, "the two peaks must not coincide");
});

test("Wien puts the Sun's peak in the visible", () => {
  // 5778 K ⇒ λ_peak = 2.898e-3/5778 = 501.5 nm. Green. Independently known.
  near(wienPeakWavelengthM(5778) * 1e9, 501.5, 1, "solar peak wavelength");
});

// ── CIE 1931 ────────────────────────────────────────────────────────────────────────────────────────

test("ȳ IS the photopic luminosity function: peak 1.0 at 555 nm", () => {
  // V(λ) is defined to be exactly 1 at its 555 nm peak — an external definition, not a fit artifact.
  near(cieXYZBar(555)[1], 1.0, 0.02, "V(555)");
  for (const nm of [450, 500, 600, 650]) {
    assert.ok(cieXYZBar(nm)[1] < cieXYZBar(555)[1], `V(${nm}) must be below the 555 nm peak`);
  }
});

test("equal-energy white lands on x = y = 1/3", () => {
  // Illuminant E's chromaticity is (1/3, 1/3) by definition — the sharpest available check that the
  // three colour-matching functions are correctly balanced against each other.
  const flat = {
    components: Array.from({ length: 80 }, (_, i) => ({
      kind: "line" as const,
      nuHz: frequencyHz(385 + i * 5),
      powerW: 1,
    })),
  };
  const [X, Y, Z] = spectrumToXYZ(flat);
  const sum = X + Y + Z;
  near(X / sum, 1 / 3, 0.02, "illuminant E x");
  near(Y / sum, 1 / 3, 0.02, "illuminant E y");
});

test("1 W at 555 nm is 683 lm, and 1 W at 1064 nm is none of it", () => {
  // The SI definition of the candela. And the Nd:YAG fundamental — invisible, and the wavelength that
  // blinds people precisely because they cannot see it coming.
  near(luminousFluxLm(laserLine(555, 1)), LUMINOUS_EFFICACY_LM_PER_W, 15, "555 nm luminous flux");
  assert.equal(luminousFluxLm(laserLine(1064, 1)), 0);
});

test("lasers come out the colour they are known to be", () => {
  const [r532, g532, b532] = spectrumToDisplayRgb(laserLine(532, 1));
  assert.ok(g532 > r532 && g532 > b532, "532 nm must read green");
  const [r633, g633, b633] = spectrumToDisplayRgb(laserLine(633, 1)); // HeNe
  assert.ok(r633 > g633 && r633 > b633, "633 nm must read red");
  const [r450, g450, b450] = spectrumToDisplayRgb(laserLine(450, 1));
  assert.ok(b450 > r450 && b450 > g450, "450 nm must read blue");
});

test("colour is independent of power", () => {
  // A 5 mW and a 5 W green laser are the same green. Intensity belongs to tone mapping, not to hue.
  assert.deepEqual(
    spectrumToDisplayRgb(laserLine(532, 0.005)),
    spectrumToDisplayRgb(laserLine(532, 5)),
  );
});

// ── flame emission: a firework's colour comes from its chemistry ────────────────────────────────────

test("each pyrotechnic salt lands on the right side of the spectrum", () => {
  const hue = (species: string) => spectrumToDisplayRgb(emissionSpectrum(species, 1));
  const [rSr, gSr] = hue("Sr");
  assert.ok(rSr > gSr, "strontium must read red");
  const [rBa, gBa, bBa] = hue("Ba");
  assert.ok(gBa > rBa && gBa > bBa, "barium must read green");
  const [rCu, gCu, bCu] = hue("Cu");
  assert.ok(bCu > rCu && bCu > gCu, "copper must read blue");
});

test("an emission spectrum conserves the power it was given", () => {
  rel(totalPowerW(emissionSpectrum("Na", 12)), 12, 1e-9, "Na power");
});

test("an unknown species is refused, not given a colour", () => {
  assert.throws(() => emissionSpectrum("Unobtainium", 1), /no flame emission lines/);
});

test("a star is its blackbody continuum PLUS its lines", () => {
  // The physical model: a burning particle radiates as a blackbody at its burn temperature and the
  // salt paints lines on top. Barium on a 2200 K star must read greener than the bare star.
  const star = blackbodySpectrum(2200, 1e-6, { bands: 32 });
  const greenness = (s: Parameters<typeof spectrumToDisplayRgb>[0]) => {
    const rgb = spectrumToDisplayRgb(s);
    return rgb[1] - rgb[0];
  };
  assert.ok(
    greenness(addSpectra(star, emissionSpectrum("Ba", totalPowerW(star) * 3))) > greenness(star),
    "adding barium must shift the star green",
  );
});

// ── frequency-dependent attenuation is the point of all this ────────────────────────────────────────

test("a filter reshapes a spectrum rather than dimming it", () => {
  const white = addSpectra(laserLine(450, 1), laserLine(550, 1), laserLine(650, 1));
  const redPass = attenuateSpectrum(white, (nu) => (wavelengthNm(nu) > 600 ? 1 : 0.01));
  const [r, g, b] = spectrumToDisplayRgb(redPass);
  assert.ok(r > g && r > b, "a red-pass filter must leave red");
  rel(totalPowerW(redPass), 1.02, 1e-9, "surviving power");
});
