// The layer-blend dropdown's options: which modes it offers, the value a drawing holds for each, and
// the catalog key that words it. Pure (no React) so the catalog claim can be tested without a DOM.
//
// The MEMBERSHIP of this list is not ours to decide — it is the W3C compositing set, and
// `BLEND_MODES` from `@commandagi/2d-core/color` is the one declaration of it. Adding a seventeenth
// mode there must not leave a dropdown quietly missing it, so the list is DERIVED and only the
// label keys are local.
//
// `key` is a bare suffix under `layersPanel.blends` (no translation lives here — this is module scope,
// which cannot call useTranslations). The render site in `./panels/LayersPanel.tsx` resolves it via
// `t(`blends.${b.key}`)`, a template literal with the hole written at the call site so
// check-catalog-freshness.mjs's static resolver can see every `blends.*` leaf it reaches. That resolver
// reads a wildcard, so it cannot tell a MISSING leaf — `blendLabels.test.ts` is the guard that can.
import { BLEND_MODES, type BlendMode } from "@commandagi/2d-core/color";

export const BLEND_LABEL_KEY: Record<BlendMode, string> = {
  normal: "normal",
  multiply: "multiply",
  screen: "screen",
  overlay: "overlay",
  darken: "darken",
  lighten: "lighten",
  "color-dodge": "dodge",
  "color-burn": "burn",
  "hard-light": "hardLight",
  "soft-light": "softLight",
  difference: "difference",
  exclusion: "exclusion",
  hue: "hue",
  saturation: "saturation",
  color: "color",
  luminosity: "luminosity",
};

/** Canvas spells "normal" as "source-over", and a drawing holds the canvas spelling. */
export const BLENDS: { v: string; key: string }[] = BLEND_MODES.map((m) => ({
  v: m === "normal" ? "source-over" : m,
  key: BLEND_LABEL_KEY[m],
}));
