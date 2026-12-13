/**
 * The pieces every lens compiler needs and none of them should own twice: palette → `Paint`, text →
 * an anchored `SceneText`, and the two path constructors the substrate's `geometry` module does not
 * ship (a circular arc, and a quadratic segment).
 *
 * This is deliberately NOT a mini renderer. It adds no drawing model of its own — every function here
 * returns a plain substrate value. The reason it exists is that six lenses were about to grow six
 * copies of "read a design token, throw if it is unreadable" and six different ideas of what
 * "vertically centred" means, which is the same failure the migration is undoing one level down.
 *
 * Portable: no React, no `next`, no `@/`. `make check-app-layout` enforces it.
 */

import { layoutText } from "@commandagi/2d-core/text";
import type { TextLayoutPlan } from "@commandagi/2d-core/text";
import { solid, textNode, type Paint, type SceneNode, type SceneText } from "@commandagi/2d-core/2d/scene";
import type { Path, PathSegment, Vec2 } from "@commandagi/2d-core/2d/geometry";
import { parseCssColor, type Rgba } from "@commandagi/2d-core/color";
import type { LensPalette } from "./contract.js";

export const LABEL_FAMILY = "ui-sans-serif, system-ui, sans-serif";

// ── colour ────────────────────────────────────────────────────────────────────────────────────────

/**
 * A palette token as an `Rgba`.
 *
 * THROWS when the token is unreadable. A palette is a small closed set of design tokens supplied by
 * the caller, so an unreadable one is a caller bug that must be loud — substituting a colour puts a
 * chart on screen in a shade nobody chose, and the browser-side `mix()` helper in `deployments/platform/cloudflare/web-app-worker` can only
 * warn-and-continue because a canvas draw call has nowhere to raise. A compiler does.
 */
export function token(palette: LensPalette, key: keyof LensPalette): Rgba {
  const raw = palette[key];
  // An ABSENT token and an unreadable one are the same failure to a compiler — it has no colour to
  // paint with — and both must be loud rather than substituted. Only `warn` can be absent today.
  const c = raw == null ? null : parseCssColor(raw);
  if (!c) throw new Error(`lens palette: "${key}" is not a readable colour (${raw})`);
  return c;
}

/** A palette token as a `Paint`, optionally scaled in alpha. */
export function paint(palette: LensPalette, key: keyof LensPalette, alpha = 1): Paint {
  const c = token(palette, key);
  return solid([c[0], c[1], c[2], c[3] * alpha]);
}

/**
 * Two palette tokens blended `t` of the way from `a` to `b`, as a `Paint`.
 *
 * The lens renderers reached for `mix(pal.panel, pal.accent, 0.85)` to get "a shade of the accent" out
 * of a strictly monochrome palette. That is a real design idea and it survives the migration — what
 * changes is that the blend happens in linear `Rgba` on the way into the scene rather than as a CSS
 * string handed to `fillStyle`.
 */
export function mixPaint(
  palette: LensPalette,
  a: keyof LensPalette,
  b: keyof LensPalette,
  t: number,
  alpha = 1,
): Paint {
  const ca = token(palette, a);
  const cb = token(palette, b);
  return solid([
    ca[0] + (cb[0] - ca[0]) * t,
    ca[1] + (cb[1] - ca[1]) * t,
    ca[2] + (cb[2] - ca[2]) * t,
    (ca[3] + (cb[3] - ca[3]) * t) * alpha,
  ]);
}

// ── paths ─────────────────────────────────────────────────────────────────────────────────────────

export const line = (from: Vec2, to: Vec2): Path => ({ subpaths: [{ start: from, segments: [{ to }] }] });

export const polyline = (points: readonly Vec2[], closed = false): Path => ({
  subpaths: [
    {
      start: points[0]!,
      segments: points.slice(1).map((to) => ({ to })),
      ...(closed ? { closed: true } : {}),
    },
  ],
});

/** The point at `angle` on a circle — the one bit of trigonometry every radial lens repeats. */
export const onCircle = (cx: number, cy: number, r: number, angle: number): Vec2 => ({
  x: cx + Math.cos(angle) * r,
  y: cy + Math.sin(angle) * r,
});

/**
 * A quadratic Bézier as the CUBIC the substrate's `PathSegment` speaks. The elevation is exact, not an
 * approximation: a degree-2 curve is a degree-3 curve with the control points at 2/3 of the way from
 * each endpoint to the quadratic control. Canvas and SVG both have a native `Q`; `Path` deliberately
 * has one segment type, so the conversion happens here rather than in every backend.
 */
export function quadSegment(from: Vec2, control: Vec2, to: Vec2): PathSegment {
  return {
    c1: { x: from.x + (2 / 3) * (control.x - from.x), y: from.y + (2 / 3) * (control.y - from.y) },
    c2: { x: to.x + (2 / 3) * (control.x - to.x), y: to.y + (2 / 3) * (control.y - to.y) },
    to,
  };
}

/**
 * A circular arc from `a0` to `a1` (signed sweep) as cubic segments, starting from the point already
 * at `a0` — so the caller has moved or drawn there. Split into at most quarter-turn pieces, which is
 * the standard bound that keeps the error under ~0.02% of the radius.
 */
export function arcSegments(cx: number, cy: number, r: number, a0: number, a1: number): PathSegment[] {
  const sweep = a1 - a0;
  if (!Number.isFinite(sweep) || sweep === 0) return [];
  const pieces = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
  const step = sweep / pieces;
  const k = (4 / 3) * Math.tan(step / 4);
  const out: PathSegment[] = [];
  let a = a0;
  for (let i = 0; i < pieces; i++) {
    const b = a + step;
    const p0 = onCircle(cx, cy, r, a);
    const p1 = onCircle(cx, cy, r, b);
    out.push({
      c1: { x: p0.x - k * r * Math.sin(a), y: p0.y + k * r * Math.cos(a) },
      c2: { x: p1.x + k * r * Math.sin(b), y: p1.y - k * r * Math.cos(b) },
      to: p1,
    });
    a = b;
  }
  return out;
}

/** A closed triangle, for the arrowheads a scene has to draw itself (there are no SVG markers here). */
export function trianglePath(a: Vec2, b: Vec2, c: Vec2): Path {
  return { subpaths: [{ start: a, segments: [{ to: b }, { to: c }], closed: true }] };
}

// ── text ──────────────────────────────────────────────────────────────────────────────────────────

export interface LabelStyle {
  sizePx: number;
  weight?: number;
  /** Wrap/ellipsis width in px. Present means the label is TRUNCATED BY MEASUREMENT, not by counting
   *  characters — the one thing a proportional font makes a character count unable to answer. */
  maxWidth?: number;
}

/** Horizontal anchoring of a measured plan against a point. */
export type HAlign = "left" | "center" | "right";

/**
 * Vertical anchoring, named for what the anchor point MEANS rather than for a canvas enum:
 *   top       the block's top edge sits on the anchor
 *   middle    the ink box (ascent..descent of the first line) is centred on the anchor
 *   baseline  the first line's baseline sits on the anchor — canvas's default, and what a chart means
 *             by "put the label at y"
 *   bottom    the block's bottom edge sits on the anchor
 */
export type VAlign = "top" | "middle" | "baseline" | "bottom";

const planCache = new Map<string, TextLayoutPlan>();

/**
 * Lay a single-line label out through the ONE text engine, memoized.
 *
 * The cache is not a micro-optimization: `radial` recompiles its whole scene every animation frame, so
 * without it a twenty-node ring pays for twenty bidi resolutions + itemizations sixty times a second
 * to place text that has not changed. `layoutText` is a pure function of the block, so memoizing it is
 * observationally invisible.
 */
export function measureLabel(text: string, style: LabelStyle): TextLayoutPlan {
  const key = `${style.sizePx}|${style.weight ?? 400}|${style.maxWidth ?? -1}|${text}`;
  const hit = planCache.get(key);
  if (hit) return hit;
  const plan = layoutText({
    runs: [
      {
        text,
        style: {
          font: { family: LABEL_FAMILY, weight: style.weight ?? 400, style: "normal" },
          sizePx: style.sizePx,
        },
      },
    ],
    align: "start",
    direction: "ltr",
    ...(style.maxWidth != null
      ? { width: style.maxWidth, height: style.sizePx * 1.35, overflow: "ellipsis" as const }
      : { overflow: "visible" as const }),
    verticalAlign: "top",
  });
  if (planCache.size > 4096) planCache.clear();
  planCache.set(key, plan);
  return plan;
}

/**
 * Where a measured plan's ORIGIN goes so that the requested anchor lands on `at`.
 *
 * The plan measures; the caller anchors. That split is why this is arithmetic on the plan's own line
 * box rather than a `textAlign`/`textBaseline` pair: "right-aligned against a 40px gutter" and
 * "centred on a gridline" are chart facts, and a typographic API that answered them would have to know
 * about gutters.
 */
export function anchorOrigin(plan: TextLayoutPlan, at: Vec2, h: HAlign, v: VAlign): Vec2 {
  const dx = h === "right" ? -plan.width : h === "center" ? -plan.width / 2 : 0;
  const first = plan.lines[0];
  const baseline = first?.baseline ?? 0;
  const ascent = first?.ascent ?? 0;
  const descent = first?.descent ?? 0;
  let dy: number;
  switch (v) {
    case "top":
      dy = 0;
      break;
    case "baseline":
      // The block's top is `baseline` above the first baseline, so put the top that far up.
      dy = -baseline;
      break;
    case "middle":
      // Centre the INK box (baseline-ascent .. baseline+descent), not the line box: a line box carries
      // leading that is not visible, so centring it leaves the glyphs looking low.
      dy = -(baseline - ascent + (ascent + descent) / 2);
      break;
    case "bottom":
      dy = -plan.height;
      break;
  }
  return { x: at.x + dx, y: at.y + dy };
}

/** A laid-out, anchored label as a scene node. */
export function label(
  id: string,
  text: string,
  at: Vec2,
  h: HAlign,
  v: VAlign,
  fill: Paint,
  style: LabelStyle,
  props: Partial<SceneText> = {},
): SceneNode {
  const plan = measureLabel(text, style);
  return textNode(id, plan, anchorOrigin(plan, at, h, v), { fill, role: "presentation", ...props });
}

/**
 * Truncate a label to at most `max` CHARACTERS, with an ellipsis.
 *
 * This is a content rule, not a width measurement, and the distinction matters: the lens renderers cap
 * a category name at 12–20 characters so a long id cannot dominate a ring or a column, and that cap is
 * the same on every backend. Where the old code instead estimated PIXELS from a character count (the
 * treemap's `floor(width / 6)`), the replacement passes `maxWidth` to {@link measureLabel} and lets the
 * layout engine ellipsize against a real advance sum.
 */
export function clipChars(s: string, max: number): string {
  if (max < 2) return "";
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

// ── shared parsing ────────────────────────────────────────────────────────────────────────────────

/**
 * `n` labels out of whatever the caller sent — a string array, an array of `{label}` objects, or
 * nothing at all, in which case a label is its 1-based position.
 *
 * Copied from the renderers verbatim (chord, radial and matrix each had their own identical copy)
 * because these compilers REPLACE those renderers: narrowing what they read would silently break saved
 * `.vizx` documents rather than refactor them.
 */
export function labelsOf(raw: unknown, n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const l = Array.isArray(raw) ? raw[i] : undefined;
    out.push(
      l == null ? `${i + 1}` : typeof l === "string" ? l : String((l as { label?: unknown }).label ?? l),
    );
  }
  return out;
}

/** A square numeric matrix out of `raw`, or null. `clampNegative` is chord's rule (a flow cannot be
 *  negative); radial keeps the sign, because a correlation of −0.8 is not a correlation of 0.8. */
export function squareMatrix(raw: unknown, clampNegative: boolean): number[][] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const n = raw.length;
  const matrix: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row = raw[i];
    if (!Array.isArray(row)) return null;
    const r: number[] = [];
    for (let j = 0; j < n; j++) {
      const val = Number(row[j]);
      const ok = Number.isFinite(val) ? val : 0;
      r.push(clampNegative ? Math.max(0, ok) : ok);
    }
    matrix.push(r);
  }
  return matrix;
}

/** The set of indices the caller wants emphasised: annotation highlights and the hovered datum, merged
 *  into ONE mechanism so a thumbnail and a hovered chart differ by a value and not by a code path. */
export function markedIndices(interaction: { hover?: number | null; highlighted?: readonly number[] } | undefined): {
  hover: number | null;
  highlighted: ReadonlySet<number>;
} {
  return {
    hover: interaction?.hover ?? null,
    highlighted: new Set(interaction?.highlighted ?? []),
  };
}
