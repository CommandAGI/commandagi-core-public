/**
 * The named skybox presets as CSS gradients.
 *
 * A studio's skybox choice means the same thing whatever renders the trial: in a 3D viewport it is the
 * scene background (`@commandagi/app-3d-design` `backgrounds.ts`), and on an SVG map it is the backdrop behind the
 * sphere. Both read from the same table so "Space" is the same space in either.
 *
 * Kept as a small local table rather than importing the 3D module: that one builds a canvas TEXTURE, which
 * is exactly what an SVG map does not want, and pulling the whole three.js background module into the geo
 * bundle to read seven pairs of hex would be the wrong trade.
 */
const STOPS: Record<string, [string, string]> = {
  studio: ["#e9ebef", "#c6cad1"],
  natural: ["#a9d2ff", "#eef2e6"],
  home: ["#efe7db", "#d6caba"],
  store: ["#f5f5f7", "#e0e0e5"],
  warehouse: ["#9aa3ad", "#6d7681"],
  factory: ["#5b616a", "#383d44"],
  space: ["#0b0d16", "#050609"],
};

/** A `linear-gradient(...)` for a resolved skybox id, or undefined when the choice is "no backdrop". */
export function skyboxGradient(id: string | null | undefined): string | undefined {
  if (!id) return undefined;
  const stops = STOPS[id];
  return stops ? `linear-gradient(to bottom, ${stops[0]}, ${stops[1]})` : undefined;
}
