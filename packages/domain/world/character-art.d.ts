/** Types for character-art.js (the one renderer Glyphloom's studio, the local host and the Worker share; docs/organization.md § Glyphloom). */
export type Charset = "simple" | "detailed" | "blocks" | "binary" | "braille" | "custom";
export type Dither = "none" | "floyd-steinberg" | "atkinson" | "ordered";
export type ColorMode = "none" | "ansi16" | "ansi256" | "truecolor";

export declare const CHARSETS: Record<"simple" | "detailed" | "blocks" | "binary", string>;
export declare const DITHERS: Dither[];
export declare const COLORS: ColorMode[];
export declare const EFFECTS: ("scanlines" | "bloom" | "halftone" | "vignette" | "crt" | "grain")[];
export declare const ANSI16: number[][];

/** The picture a render reads: its pixels, RGBA in a row-major order. */
export interface Picture {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

export interface RenderOptions {
  columns?: number;
  charAspect?: number;
  charset?: Charset | string;
  custom?: string;
  paper?: "dark" | "light";
  invert?: boolean;
  brightness?: number;
  contrast?: number;
  gamma?: number;
  dither?: Dither;
  color?: ColorMode;
  colorTarget?: "fg" | "bg";
  scanlines?: number;
  bloom?: number;
  halftone?: number;
  vignette?: number;
  crt?: number;
  grain?: number;
}

export declare const DEFAULTS: Required<RenderOptions>;

/** A named look: a starting point for the options, which every option can change after it. */
export interface Preset {
  id: string;
  name: string;
  about: string;
  options: RenderOptions;
}
export declare const PRESETS: Preset[];
export declare function presetOptions(id: string): RenderOptions | null;

/** A picture as characters: one string per row, each cell's colour and its escape code beside it. */
export interface Grid {
  columns: number;
  rows: number;
  chars: string[];
  colors: number[][];
  codes: number[];
  options: Required<RenderOptions>;
}

export declare function render(image: Picture, options?: RenderOptions): Grid;
export declare function toText(grid: Grid): string;
export declare function toAnsi(grid: Grid): string;
export declare function toSpans(grid: Grid): string;
export declare function toHtml(grid: Grid, options?: { title?: string; fontSize?: number }): string;
export declare function toAnimatedHtml(
  grids: Grid[],
  options?: { title?: string; fontSize?: number; fps?: number },
): string;
export declare function effectCss(options: RenderOptions, sel?: string): string;
export declare function effectSvg(options: RenderOptions): string;
export declare function nearest16(rgb: number[]): number;
export declare function color256(i: number): number[];
export declare function nearest256(rgb: number[]): number;
export declare function paint(ctx: CanvasRenderingContext2D, grid: Grid, options?: { cell?: number }): void;
