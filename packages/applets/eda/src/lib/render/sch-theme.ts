/**
 * A schematic in the shell's theme (owner decision 2026-10-10): white paper in KiCad's colours in the light theme, a
 * dark sheet in the dark theme. The one mapping, for the editor's canvases and the tile picture
 * (`packages/appkit/workbench/react/apps/eda-preview.js`) alike.
 *
 * The theme is a view setting: it changes what is drawn on the screen, never the document, a plot or an export
 * (`plot-sch.ts`, the KiCad files keep SCH_COLORS).
 */

import { SCH_COLORS } from "./sch-scene";

export type SheetTheme = "light" | "dark";
export type SheetPalette = { readonly [K in keyof typeof SCH_COLORS]: string };
/** A page token's colour as RGB, each 0..1, or null when the page does not define it. */
export type TokenRgb = (token: string) => readonly number[] | null;

/**
 * KiCad's schematic colours on a dark sheet: each is a page token, the first of its list that the page defines. The
 * workbench shell's tokens come first (`packages/appkit/workbench/style.css`), then the web app's
 * (`packages/appkit/ui/src/styles/tokens.css`), so one palette serves both pages. Colours that KiCad's table shares
 * (a wire, a label and a junction) share a token, so the swap of one hex stays one colour.
 */
export const DARK_SHEET: { readonly [K in keyof typeof SCH_COLORS]: readonly string[] } = {
  background: ["bg-3", "panel"],
  fillBg: ["bg-dock-3", "panel-2"],
  text: ["text-1", "text"],
  symbol: ["text-1", "text"],
  pin: ["text-1", "text"],
  wire: ["ok", "good"],
  label: ["ok", "good"],
  junction: ["ok", "good"],
  bus: ["ann-remark", "unread"],
  noConnect: ["ann-remark", "unread"],
  globalLabel: ["warn"],
  sheet: ["warn"],
  selected: ["brand", "accent"],
};

const hex = (rgb: readonly number[]) =>
  `#${rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;

/**
 * The sheet's colours in `theme`: SCH_COLORS in the light theme; in the dark theme, each one's token. A page without
 * the shell's tokens (the editor alone) has no dark sheet: it gets the white paper.
 */
export function sheetPalette(theme: SheetTheme, rgb: TokenRgb): SheetPalette {
  if (theme === "light") return SCH_COLORS;
  const out: Record<string, string> = {};
  for (const [name, tokens] of Object.entries(DARK_SHEET)) {
    const c = tokens.map(rgb).find(Boolean);
    if (!c) return SCH_COLORS;
    out[name] = hex(c);
  }
  return out as unknown as SheetPalette;
}

/**
 * A schematic's SVG (or SVG fragment) in a palette. The renderers write each colour as a quoted `#rrggbb` attribute;
 * each of KiCad's colours is swapped for the palette's. A colour a symbol carries of its own stays.
 */
export function sheetInTheme(svg: string, palette: SheetPalette): string {
  if (palette === SCH_COLORS) return svg;
  const swap = new Map(
    (Object.keys(SCH_COLORS) as (keyof typeof SCH_COLORS)[]).map((name) => [
      SCH_COLORS[name].toLowerCase(),
      palette[name],
    ]),
  );
  return svg.replace(/"#([0-9a-f]{6})"/gi, (m, c: string) => {
    const to = swap.get(`#${c.toLowerCase()}`);
    return to ? `"${to}"` : m;
  });
}

/**
 * A page token as RGB 0..1, or null when the page does not define it. The workbench writes a token as `H S% L%`
 * (style.css), the web app as a hex colour (tokens.css).
 */
export function pageTokenRgb(token: string): number[] | null {
  const root = globalThis.document?.documentElement;
  if (!root) return null;
  return tokenRgb(getComputedStyle(root).getPropertyValue(`--${token}`));
}

/** A token's value (`H S% L%`, `#rgb`, `#rrggbb`) as RGB 0..1, or null for any other value. */
export function tokenRgb(value: string): number[] | null {
  const v = value.trim();
  const hexed = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i)?.[1];
  if (hexed) {
    const full = hexed.length === 3 ? [...hexed].map((c) => c + c).join("") : hexed;
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  }
  const m = v.match(/^(-?[\d.]+)(?:deg)?[\s,]+([\d.]+)%[\s,]+([\d.]+)%$/);
  if (!m) return null;
  const [H, S, L] = [Number(m[1]), Number(m[2]) / 100, Number(m[3]) / 100];
  const k = (n: number) => (n + H / 30) % 12,
    a = S * Math.min(L, 1 - L);
  return [0, 8, 4].map((n) => L - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
}

/**
 * The page's theme as the page stamps it on `<html data-theme>`: the workbench's settings.js (`light`, `dark`) and the
 * web app's lib/theme.ts (`light`, `dark`, `light-hc`, `dark-hc`) alike.
 */
export function pageTheme(): SheetTheme {
  return globalThis.document?.documentElement.dataset.theme?.startsWith("light") ? "light" : "dark";
}
