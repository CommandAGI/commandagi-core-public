/**
 * THE SKIN — one committed bake plus a three-float tone, and the reason Blender is no longer in this path.
 *
 * Everything else about a body is arithmetic this package performs: geometry, joints, the armature,
 * MakeHuman's shipped skin weights. The skin was the exception. MPFB2 builds it as a Cycles procedural
 * node tree, `gen_one.py` baked that tree to a 1024² diffuse image because procedural materials do not
 * survive glTF export, and that single bake was the ONLY thing keeping Blender — and therefore an MPFB2
 * install, a provisioner host and a `vm` tier — in the human-body pipeline.
 *
 * ## Why ONE bake is enough, and how that was established
 *
 * The obvious worry is that the bake is a function of the macros, in which case a single committed image
 * would ship the wrong skin for every body but one. Two statistical attempts failed to settle it,
 * because the residual between real bakes (~3/255) was the same size as Cycles' own sampling noise and
 * the two could not be separated. `scripts/drive/accounts/user-commandagi/assets/humans/bake-macro-independence.sh`
 * settled it by removing the noise instead of modelling it: a COLOR-only diffuse pass is albedo with no
 * light transport, so `samples = 1` with denoising off is exact rather than approximate. With a CONTROL
 * run at identical parameters, measured on Blender 4.2.23 + MPFB2 2.0.6-rc2:
 *
 * - **Determinism**: two runs at identical parameters are BYTE-IDENTICAL — same SHA-256, and
 *   0 of 4,194,304 channel values differ. The noise floor is exactly zero, so every number below is signal.
 * - **Macro dependence is REAL**: the widest separation the macro space allows differs per-pixel by
 *   mean 4.07/255, max 65/255, over 95% of covered texels. A single PNG is NOT bit-exact.
 * - **…but it is not ALBEDO.** `bake-macro-residual.sh` moves one axis at a time. Every axis lands on
 *   the same residual (3.81–4.09 mean) — including `height`, a uniform scale that cannot change skin
 *   colour, and including `race`, the axis that would carry tone if anything did. Moving six axes at
 *   once (4.07) is no worse than moving one. And the residual is high-frequency: block-averaging the
 *   SIGNED difference collapses it from 66/255 at 1 px to **≤0.50/255 at 128 px** on every axis.
 *
 * A quantity that saturates instantly, is identical along axes with nothing in common, does not
 * accumulate, and vanishes under averaging is not a skin that varies with the body. It is one skin whose
 * DETAIL noise is sampled on a surface that moved: morph the mesh and the same pore field re-lands on
 * slightly different texels. The low-frequency content — the part a viewer sees — is preserved to under
 * a fifth of a quantisation step across the entire macro space.
 *
 * So: one bake, committed, at MakeHuman's own default macro point. Not a point the experiment happened
 * to visit — `gen_one.py` with no overrides, which is `TargetService.get_default_macro_info_dict()`
 * untouched.
 *
 * ## The tone is the parameter-dependent half, and it belongs HERE
 *
 * {@link skinTone} is `gen_one.py`'s `skin_tone` ported exactly: a three-float multiply over the
 * ethnicity simplex. In Blender it was a MULTIPLY node, and the glTF exporter **dropped it** rather than
 * folding it into the texture or the factor — which is why every human GLB the platform published before
 * 2026-08-26 carries the untoned bake. glTF defines base colour as `baseColorFactor × baseColorTexture`,
 * so emitting the tone as the factor is the same product, expressed in a form the format guarantees to
 * carry. That the bake is untoned is not a defect to work around here; it is what makes ONE bake
 * sufficient in the first place, since the only ethnicity-dependent term was always this multiply.
 */

import { RACE_TOKENS, type MacroParameters, type RaceToken } from "./macro";

/** The committed bake's edge length. Square, and `gen_one.py`'s `renderQuality: "high"` size. */
export const SKIN_BAKE_SIZE = 1024;

/**
 * The committed bake, under `data/`.
 *
 * Committed for the same reason as the base mesh and the skin weights (`provenance.ts`): unlike a macro
 * target, which one body in eighty needs, EVERY body needs this exact file. 721 KB of 8-bit RGB, and it
 * is losslessly re-encoded from Blender's output — verified pixel-identical, not merely similar.
 */
export const SKIN_BAKE_FILE = "skin-bake-1024.png";

/**
 * SHA-256 of `data/skin-bake-1024.png`.
 *
 * Pinned so that a re-bake, a re-encode, or a lossy "optimisation" pass is a visible change to this file
 * rather than a silent change to every body's skin. `skin.test.ts` checks the committed bytes against it.
 */
export const SKIN_BAKE_SHA256 = "c65ec412c225d510416190399b31a315c7337df8f0f9a06901b0ef5d21ebd0b9";

/** A linear RGB multiplier in 0..1, to be emitted as glTF's `baseColorFactor` (with alpha 1). */
export type SkinTone = readonly [number, number, number];

/**
 * The per-ethnicity tone at each corner of the race simplex — `gen_one.py`'s three literals, unchanged.
 *
 * `caucasian`'s red channel is 1.02, i.e. ABOVE one. That is not a typo to tidy: it is what the shipped
 * generator used, and the twelve published bodies were toned with it. Clamping happens once, in
 * {@link skinTone}, where the output range is actually required.
 */
export const RACE_SKIN_TONES: Readonly<Record<RaceToken, SkinTone>> = Object.freeze({
  caucasian: [1.0, 0.98, 0.95],
  african: [0.52, 0.4, 0.33],
  asian: [1.02, 0.9, 0.78],
});

/**
 * The skin tone for an ethnicity mix — the MULTIPLY node the glTF exporter dropped.
 *
 * Reads only the three race weights, exactly as `gen_one.py` did. It does NOT go through
 * {@link raceFactors}: that renormalises and throws on an all-zero mix, whereas `skin_tone` resolved
 * `caucasian` as `max(0, 1 − african − asian)` and therefore treated an all-zero mix as fully caucasian.
 * Reproducing the published bodies means reproducing that, not improving on it.
 *
 * Clamped into 0..1 on the way out because glTF defines `baseColorFactor` on that range, and 1.02 is not.
 */
export function skinTone(parameters: Pick<MacroParameters, RaceToken>): SkinTone {
  for (const token of RACE_TOKENS) {
    const value = parameters[token];
    if (!Number.isFinite(value) || value < 0)
      throw new Error(`ethnicity weight ${token}=${value} must be a finite number >= 0`);
  }
  const african = parameters.african;
  const asian = parameters.asian;
  const caucasian = Math.max(0, 1 - african - asian);
  const mix = (i: 0 | 1 | 2): number =>
    caucasian * RACE_SKIN_TONES.caucasian[i] +
    african * RACE_SKIN_TONES.african[i] +
    asian * RACE_SKIN_TONES.asian[i];
  return [
    Math.min(1, Math.max(0, mix(0))),
    Math.min(1, Math.max(0, mix(1))),
    Math.min(1, Math.max(0, mix(2))),
  ];
}
