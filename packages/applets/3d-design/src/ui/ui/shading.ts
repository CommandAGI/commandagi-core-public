/**
 * Shade-mode helpers for the 3D viewport: the "temperature" colormap and the analytic scalar-field
 * samplers that drive **field** shading (thermal / EMI / gradient), plus the display-mode vocabulary.
 *
 * Honesty note: these fields are ANALYTIC visualizations (closed-form functions of position), NOT a
 * physics/FEA solve. They let you paint a body by a chosen scalar so you can read where a nominal
 * heat/EMI source or a spatial gradient lands on the geometry — useful for eyeballing hotspot
 * placement, not for engineering sign-off. The UI labels them as such.
 */

import { hslToRgb } from "@commandagi/2d-core/color";

/** How a body's surface is shaded in the viewport. */
export type ShadeMode = "material" | "flat" | "wireframe" | "field" | "density";

/** Which analytic scalar field drives {@link ShadeMode} "field". */
export type FieldKind = "thermalRadial" | "emiPoint" | "gradientZ" | "gradientX" | "gradientY";

export interface FieldConfig {
  kind: FieldKind;
  /** Source point in model space (mm) for radial fields. Defaults to the model centroid when null. */
  source: [number, number, number] | null;
  /** Falloff scale (mm) for radial fields — the distance over which the field decays to ~1/e. */
  falloff: number;
}

export const DEFAULT_FIELD: FieldConfig = { kind: "thermalRadial", source: null, falloff: 60 };

export const SHADE_MODES: { id: ShadeMode; label: string; hint: string }[] = [
  { id: "material", label: "Material", hint: "Physically-based material shading" },
  { id: "flat", label: "Flat", hint: "Matte faceted shading (no reflections)" },
  { id: "wireframe", label: "Wire", hint: "Wireframe only" },
  { id: "field", label: "Field", hint: "Color surface by an analytic thermal/EMI field" },
  { id: "density", label: "Density", hint: "Color each body by its material density" },
];

export const FIELD_KINDS: { id: FieldKind; label: string }[] = [
  { id: "thermalRadial", label: "Thermal (radial)" },
  { id: "emiPoint", label: "EMI (point source)" },
  { id: "gradientZ", label: "Gradient Z" },
  { id: "gradientX", label: "Gradient X" },
  { id: "gradientY", label: "Gradient Y" },
];

/**
 * The "temperature" colormap: maps t∈[0,1] to an [r,g,b] (0..1) sweeping violet (cold) → blue → cyan →
 * green → yellow → red (hot) via an HSL hue rotation from 270° down to 0°. Matches the classic
 * red↔violet field-intersection look; perceptually smooth and reads at a glance.
 */
export function temperatureColor(t: number): [number, number, number] {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  const hue = (1 - clamped) * 270; // 270°=violet (cold) → 0°=red (hot)
  // `hslToRgb` takes hue in turns, so the degrees above are divided out here rather than converted
  // by a second local copy of the conversion.
  return hslToRgb(hue / 360, 0.85, 0.5);
}

/**
 * Evaluate a field at a model-space point and return a NORMALIZED scalar in [0,1] (1 = hot/near).
 * `bbox` (model bounding box) is used to normalize the linear-gradient fields.
 */
export function sampleField(
  cfg: FieldConfig,
  x: number,
  y: number,
  z: number,
  src: [number, number, number],
  bbox: { min: [number, number, number]; max: [number, number, number] },
): number {
  switch (cfg.kind) {
    case "thermalRadial": {
      const d = Math.hypot(x - src[0], y - src[1], z - src[2]);
      return Math.exp(-d / Math.max(1e-3, cfg.falloff)); // 1 at source, decays to ~0 far away
    }
    case "emiPoint": {
      // Inverse-square-ish field magnitude from a point source, softened to avoid a singularity.
      const d = Math.hypot(x - src[0], y - src[1], z - src[2]);
      const f = Math.max(1e-3, cfg.falloff);
      return 1 / (1 + (d * d) / (f * f));
    }
    case "gradientZ":
      return norm(z, bbox.min[2], bbox.max[2]);
    case "gradientX":
      return norm(x, bbox.min[0], bbox.max[0]);
    case "gradientY":
      return norm(y, bbox.min[1], bbox.max[1]);
  }
}

function norm(v: number, lo: number, hi: number): number {
  if (hi - lo < 1e-6) return 0.5;
  const t = (v - lo) / (hi - lo);
  return t < 0 ? 0 : t > 1 ? 1 : t;
}
