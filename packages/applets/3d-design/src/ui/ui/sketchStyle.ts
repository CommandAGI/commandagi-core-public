/**
 * HOW THE SKETCH BEING EDITED IS DRAWN: its colours, widths and label lettering, in one table an editor that imports
 * this one may replace (`setSketchStyle`). The workbench keeps the defaults, which are the colours this viewport always
 * drew with; VibeCAD sets the drafting sheet's (blue dimensions on vellum, hairline construction, vermilion conflicts).
 *
 * `solverColours` turns on drawing each curve by what the solver says of it: still free, fully defined, fixed or in
 * conflict. Off, every authored curve is `profile`, as the workbench has always drawn it.
 */
export interface SketchStyle {
  profile: number;
  selected: number;
  construction: number;
  constructionOpacity: number;
  constructionWidth: number;
  derived: number;
  lineWidth: number;
  point: number;
  pointSelected: number;
  pinned: number;
  hover: number;
  cursor: number;
  ghost: number;
  /** A closed profile's fill in the sketch being edited; opacity 0 draws none. */
  fill: number;
  fillOpacity: number;
  solverColours: boolean;
  underConstrained: number;
  fullyConstrained: number;
  fixed: number;
  conflict: number;
  /** A dimension's label: its text, its plate (null: none) and its lettering (a CSS font family). */
  labelText: string;
  labelDrivenText: string;
  labelPlate: string | null;
  labelFont: string;
  /** A dimension label's height, as a share of the camera's distance (a glyph's is 0.7 of it). */
  labelScale: number;
  /** What is drawn besides the curves: dimension values, geometric constraints' marks, the points. */
  showDimensions: boolean;
  showGlyphs: boolean;
  showPoints: boolean;
  glyphText: string;
  /** The value boxes' and the readout's look; null leaves the inline defaults (a dark chip). */
  chip: { background: string; color: string; border: string; font: string; radius: string } | null;
}

export const DEFAULT_SKETCH_STYLE: Readonly<SketchStyle> = {
  profile: 0x38bdf8,
  selected: 0xffab40,
  construction: 0x8a97ab,
  constructionOpacity: 0.85,
  constructionWidth: 1.6,
  derived: 0xff8c42,
  lineWidth: 2.8,
  point: 0xdfe7f2,
  pointSelected: 0xffb454,
  pinned: 0xffab40,
  hover: 0xffab40,
  cursor: 0xdfe7f2,
  ghost: 0xffcc66,
  fill: 0x38bdf8,
  fillOpacity: 0,
  solverColours: false,
  underConstrained: 0x38bdf8,
  fullyConstrained: 0xe8eaee,
  fixed: 0x60cc74,
  conflict: 0xf06460,
  labelText: "#e6edf6",
  labelDrivenText: "#9aa6b8",
  labelPlate: "rgba(20, 24, 32, 0.85)",
  labelFont: "monospace",
  labelScale: 0.04,
  showDimensions: true,
  showGlyphs: false,
  showPoints: true,
  glyphText: "#c4b5fd",
  chip: null,
};

let current: SketchStyle = { ...DEFAULT_SKETCH_STYLE };
const listeners = new Set<() => void>();

/** Replace part of the style; every open viewport redraws its sketch. */
export function setSketchStyle(patch: Partial<SketchStyle>): void {
  current = { ...current, ...patch };
  for (const f of listeners) f();
}

export const sketchStyle = (): Readonly<SketchStyle> => current;

export function onSketchStyle(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}
