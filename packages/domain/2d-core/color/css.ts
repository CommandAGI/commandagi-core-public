/**
 * THE ONE CSS COLOUR PARSER.
 *
 * Every domain had its own before this: Draw's `parseColor` (hex only, silently opaque black on
 * anything else), Decks' `normalizeColor` (hex + rgb() + 23 names, gradients collapsed to a stop),
 * Video's raw pass-through to `ctx.fillStyle`. Three answers to "what colour is `#369`", and only one
 * of them could say it had failed.
 *
 * Output is always straight-alpha RGBA in 0..1, sRGB-ENCODED — the same convention the surface layer
 * and the blend module use, so a parsed colour needs no adaptor to be composited.
 *
 * Parsing NEVER falls back. `parseCssColor` returns `null` for input it does not understand, and the
 * caller decides what that means; a parser that answers "black" for a typo is how a whole deck exports
 * in the wrong colour with nothing in the log.
 */

import { CSS_NAMED_COLORS } from "./named.js";
import { hslToRgb } from "./hsl.js";

/** Straight-alpha RGBA, 0..1, sRGB-encoded. */
export type Rgba = [number, number, number, number];

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function fromHex24(n: number, a = 1): Rgba {
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, a];
}

/** A number, a percentage, or `none` (CSS Color 4's missing component, which resolves to 0). */
function component(token: string, scale: number): number | null {
  const t = token.trim();
  if (!t || t === "none") return 0;
  if (t.endsWith("%")) {
    const v = Number.parseFloat(t.slice(0, -1));
    return Number.isFinite(v) ? (v / 100) * scale : null;
  }
  const v = Number.parseFloat(t);
  return Number.isFinite(v) ? v : null;
}

/** An angle in deg / grad / rad / turn -> turns (0..1, unwrapped). */
function angleTurns(token: string): number | null {
  const t = token.trim().toLowerCase();
  const m = t.match(/^(-?[\d.]+(?:e-?\d+)?)(deg|grad|rad|turn)?$/);
  if (!m) return null;
  const v = Number.parseFloat(m[1]!);
  if (!Number.isFinite(v)) return null;
  switch (m[2]) {
    case "grad":
      return v / 400;
    case "rad":
      return v / (Math.PI * 2);
    case "turn":
      return v;
    default:
      return v / 360;
  }
}

/** Split a CSS function's argument list on commas AND slashes AND spaces (both legacy and modern syntax). */
function splitArgs(inner: string): { parts: string[]; alpha: string | null } {
  const slash = inner.indexOf("/");
  const alpha = slash >= 0 ? inner.slice(slash + 1) : null;
  const head = slash >= 0 ? inner.slice(0, slash) : inner;
  const parts = head
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (alpha === null && parts.length === 4) return { parts: parts.slice(0, 3), alpha: parts[3]! };
  return { parts, alpha };
}

/**
 * Parse a CSS colour. Supports `#rgb`/`#rgba`/`#rrggbb`/`#rrggbbaa`, `rgb()`/`rgba()` in both legacy
 * comma and modern space/slash syntax, `hsl()`/`hsla()`, all 148 CSS named colours, and `transparent`.
 * Returns `null` when it does not understand the input — including for a gradient, which is a PAINT and
 * belongs to {@link parseCssGradient}, not to a colour parser.
 */
export function parseCssColor(input: string | null | undefined): Rgba | null {
  if (typeof input !== "string") return null;
  const s = input.trim();
  if (!s) return null;
  const lower = s.toLowerCase();

  if (lower === "transparent") return [0, 0, 0, 0];
  if (lower === "none") return null;

  const named = CSS_NAMED_COLORS[lower];
  if (named !== undefined) return fromHex24(named);

  if (s.startsWith("#")) {
    const h = s.slice(1);
    if (!/^[0-9a-fA-F]+$/.test(h)) return null;
    if (h.length === 3 || h.length === 4) {
      const r = Number.parseInt(h[0]! + h[0]!, 16) / 255;
      const g = Number.parseInt(h[1]! + h[1]!, 16) / 255;
      const b = Number.parseInt(h[2]! + h[2]!, 16) / 255;
      const a = h.length === 4 ? Number.parseInt(h[3]! + h[3]!, 16) / 255 : 1;
      return [r, g, b, a];
    }
    if (h.length === 6 || h.length === 8) {
      const r = Number.parseInt(h.slice(0, 2), 16) / 255;
      const g = Number.parseInt(h.slice(2, 4), 16) / 255;
      const b = Number.parseInt(h.slice(4, 6), 16) / 255;
      const a = h.length === 8 ? Number.parseInt(h.slice(6, 8), 16) / 255 : 1;
      return [r, g, b, a];
    }
    return null;
  }

  const fn = lower.match(/^([a-z]+)\(([\s\S]*)\)$/);
  if (!fn) return null;
  const name = fn[1]!;
  const { parts, alpha } = splitArgs(fn[2]!);
  const a = alpha === null ? 1 : (component(alpha, 1) ?? 1);

  switch (name) {
    case "rgb":
    case "rgba": {
      if (parts.length < 3) return null;
      const r = component(parts[0]!, 255);
      const g = component(parts[1]!, 255);
      const b = component(parts[2]!, 255);
      if (r === null || g === null || b === null) return null;
      return [clamp01(r / 255), clamp01(g / 255), clamp01(b / 255), clamp01(a)];
    }
    case "hsl":
    case "hsla": {
      if (parts.length < 3) return null;
      const h = angleTurns(parts[0]!);
      const sat = component(parts[1]!, 100);
      const li = component(parts[2]!, 100);
      if (h === null || sat === null || li === null) return null;
      const hue = ((h % 1) + 1) % 1;
      const [r, g, b] = hslToRgb(hue, clamp01(sat / 100), clamp01(li / 100));
      return [clamp01(r), clamp01(g), clamp01(b), clamp01(a)];
    }
    default:
      return null;
  }
}

/** A parsed CSS gradient: enough to build a real gradient paint, never collapsed to one stop. */
export interface CssGradient {
  kind: "linear" | "radial";
  /** For a linear gradient: the gradient line's angle in turns, 0 = to top, clockwise (the CSS convention). */
  angleTurns: number;
  stops: Array<{ offset: number; color: Rgba }>;
}

/**
 * Parse `linear-gradient(...)` / `radial-gradient(...)` into real stops. Stops with no explicit position
 * are distributed evenly across the gaps, exactly as CSS specifies. Returns `null` when the input is not
 * a gradient or a stop colour does not parse — the caller reports that, rather than inventing a colour.
 */
export function parseCssGradient(input: string | null | undefined): CssGradient | null {
  if (typeof input !== "string") return null;
  const m = input.trim().match(/^(repeating-)?(linear|radial)-gradient\(([\s\S]*)\)$/i);
  if (!m) return null;
  const kind = m[2]!.toLowerCase() as "linear" | "radial";
  const args = splitTopLevel(m[3]!);
  if (!args.length) return null;

  let angle = 0.5; // CSS default: `to bottom`.
  let first = 0;
  const head = args[0]!.trim().toLowerCase();
  const headAngle = angleTurns(head);
  if (headAngle !== null) {
    angle = headAngle;
    first = 1;
  } else if (head.startsWith("to ")) {
    angle = sideToTurns(head.slice(3).trim());
    first = 1;
  } else if (kind === "radial" && !parseCssColor(head.split(/\s+/)[0] ?? "")) {
    first = 1; // a radial shape/size/position prelude we do not model; the stops are what matter.
  }

  const raw: Array<{ offset: number | null; color: Rgba }> = [];
  for (const arg of args.slice(first)) {
    const t = arg.trim();
    if (!t) continue;
    const pos = t.match(/\s(-?[\d.]+)%$/);
    const colorText = pos ? t.slice(0, t.length - pos[0]!.length).trim() : t;
    const color = parseCssColor(colorText);
    if (!color) return null;
    raw.push({ offset: pos ? Number.parseFloat(pos[1]!) / 100 : null, color });
  }
  if (raw.length < 2) return null;

  // CSS stop-position resolution: the ends default to 0 and 1, and any run of unpositioned stops is
  // spread evenly between its bracketing positions.
  if (raw[0]!.offset === null) raw[0]!.offset = 0;
  if (raw[raw.length - 1]!.offset === null) raw[raw.length - 1]!.offset = 1;
  let i = 0;
  while (i < raw.length) {
    if (raw[i]!.offset !== null) {
      i++;
      continue;
    }
    let j = i;
    while (j < raw.length && raw[j]!.offset === null) j++;
    const before = raw[i - 1]!.offset!;
    const after = raw[j]!.offset!;
    const span = (after - before) / (j - i + 1);
    for (let k = i; k < j; k++) raw[k]!.offset = before + span * (k - i + 1);
    i = j;
  }

  return {
    kind,
    angleTurns: angle,
    stops: raw.map((s) => ({ offset: clamp01(s.offset!), color: s.color })),
  };
}

/** Split on top-level commas (a nested `rgb(1, 2, 3)` must not be split by its own separators). */
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

/** `to bottom` / `to top right` / ... -> the gradient line angle in turns (0 = to top, clockwise). */
function sideToTurns(side: string): number {
  const has = (w: string): boolean => side.split(/\s+/).includes(w);
  const top = has("top");
  const bottom = has("bottom");
  const left = has("left");
  const right = has("right");
  if (top && right) return 0.125;
  if (bottom && right) return 0.375;
  if (bottom && left) return 0.625;
  if (top && left) return 0.875;
  if (right) return 0.25;
  if (bottom) return 0.5;
  if (left) return 0.75;
  return 0; // top
}

const hex2 = (v: number): string =>
  Math.max(0, Math.min(255, Math.round(v * 255)))
    .toString(16)
    .padStart(2, "0");

/** `#rrggbb`, or `#rrggbbaa` when alpha < 1. The one spelling every backend that wants a string gets. */
export function formatHex(c: Rgba): string {
  const base = `#${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}`;
  return c[3] >= 1 ? base : `${base}${hex2(c[3])}`;
}

/** Uppercase `RRGGBB` with no `#` — what PPTX and PDF backends want. */
export function formatHex6(c: Rgba): string {
  return `${hex2(c[0])}${hex2(c[1])}${hex2(c[2])}`.toUpperCase();
}

/** `rgba(r, g, b, a)` — what a Canvas2D `fillStyle` wants. */
export function formatCssRgba(c: Rgba): string {
  const b255 = (v: number): number => Math.max(0, Math.min(255, Math.round(v * 255)));
  return `rgba(${b255(c[0])}, ${b255(c[1])}, ${b255(c[2])}, ${Math.round(clamp01(c[3]) * 1000) / 1000})`;
}
