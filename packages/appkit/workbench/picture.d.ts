// Types of picture.js, for the bundled editors' previews (TypeScript) that draw with it.
export interface Palette {
  bg: string; surface: string; line: string; faint: string; text: string; muted: string; dim: string; accent: string;
  paper: string; ink: string; theme: "dark" | "light";
  /** HSL components of each hue (`HUES`), for `hsl(<hue> / <alpha>)`. */
  hues: Readonly<Record<HueName, string>>;
}
export type HueName = "red" | "orange" | "green" | "teal" | "blue" | "violet" | "pink";
export const HUES: Readonly<Record<"dark" | "light", Readonly<Record<HueName, string>>>>;
export type Canvas = OffscreenCanvas | HTMLCanvasElement;
export type Context = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
export interface Surface { canvas: Canvas; g: Context; width: number; height: number }
export interface Rect { x: number; y: number; w: number; h: number; scale: number }
export interface GridCell { text: string; bold?: boolean; align?: "left" | "right" | "center" }
/** Series k > 0 is drawn in ink with DASHES[k % 8] (series 0: the accent, solid). */
export const DASHES: readonly (string | null)[];
export const SANS: string;
export const MONO: string;
export const DENSITY: number;
export function palette(theme?: string): Palette;
export function surface(width: number, height: number): Surface;
/** A surface whose context records SVG (the Drive's plain pictures): `svg()` is the picture. */
export function svgSurface(width: number, height: number): { g: Context; width: number; height: number; svg(): string };
export function fit(sw: number, sh: number, dw: number, dh: number, opts?: { mode?: "contain" | "cover"; pad?: number }): Rect;
export function decodeImage(bytes: ArrayBuffer | Uint8Array | Blob, type: string | undefined, size: { width: number; height: number }): Promise<ImageBitmap>;
export function drawFitted(s: Surface, source: CanvasImageSource, sw: number, sh: number, opts?: { background?: string; mode?: "contain" | "cover"; pad?: number }): Rect;
export function clip(g: Context, text: string, max: number): string;
export function columnLetter(c: number): string;
export function drawGrid(s: Surface, rows: readonly (readonly (GridCell | string | number | null | undefined)[])[], opts: { colors: Palette; widths?: readonly number[] | null; header?: boolean; frozenRows?: number; font?: number; title?: string | null }): Surface;
export function peaksOf(samples: Float32Array, columns: number): Float32Array;
export function drawWaveform(s: Surface, channels: readonly Float32Array[], opts: { colors: Palette; label?: string | null }): Surface;
export function drawLines(s: Surface, series: readonly { label?: string; points: readonly (readonly [number, number])[] }[], opts: { colors: Palette; pad?: number; each?: boolean }): Surface | null;
export function xml(v: unknown): string;
export function htmlPage(html: string, opts: { width: number; height: number; pageWidth: number; pageHeight: number; background?: string; crop?: "top" | "fit"; backdrop?: string | null; pad?: number }): string;
export function sheetRules(url: string | URL, test: RegExp): Promise<string>;
export function viewPage(html: string, opts: { css?: string; vars?: string; width: number; height: number; pageWidth: number; background: string; backdrop?: string | null; pad?: number; padding?: string; font?: number }): string;
export function dataUrl(bytes: ArrayBuffer | Uint8Array | Blob, type: string): Promise<string>;
export function firstLines(text: string, opts?: { lines?: number; width?: number }): string;
export function svgPicture(opts: { width: number; height: number; box: { x: number; y: number; w: number; h: number }; body: string; ground: string; margin?: number }): string;
export function svgDocumentPicture(markup: string, opts: { width: number; height: number; ground: string; margin?: number }): string | null;
export function staged<M extends { positions: ArrayLike<number> }>(meshes: readonly M[]): M[];

/** What an editor's `preview(file, ctx)` gets (docs/suggestions.md § previews). */
export interface PreviewFile { address: string; path: string; name: string; bytes: ArrayBuffer; version: string | null }
export interface PreviewContext {
  width: number; height: number; values: Record<string, unknown> | null; at: number | null; theme: "dark" | "light";
  read(ref: string): Promise<PreviewFile | null>;
}
export type Picture = Canvas | ImageBitmap | Blob | string | { text: string } | null;
