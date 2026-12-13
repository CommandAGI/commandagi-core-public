/**
 * CLUSTER SPANS — the one way a backend that draws CHARACTERS reads a plan that contains GLYPHS.
 *
 * Two of the three backends cannot draw a glyph id. Canvas2D has no API for it at all, and SVG `<text>`
 * has none that does not require embedding the face. They draw characters and let the platform pick
 * the glyphs. The reference backend, which owns the outlines, draws glyph ids directly.
 *
 * That difference is fine — "they may rasterize glyphs differently" is the contract. What was NOT fine
 * is how the character-drawing backends found their characters: `String.fromCodePoint(glyph.codepoint)`,
 * one glyph at a time. A glyph's `codepoint` is the FIRST codepoint of its cluster, so the moment
 * shaping fused anything, every other character in that cluster was never drawn at all — measured on
 * a face with a real `fi` ligature, the plan held one glyph, the canvas drew `f`, and the `i`
 * disappeared from the picture and from the SVG export while the deterministic backend drew both.
 *
 * So: a plan is consumed by CLUSTER. Each span carries the cluster's source text and the position the
 * plan put it at. The platform then shapes WITHIN a cluster, which is the only part it can do — line
 * breaking, face selection, cluster order and cluster position all stay the plan's, which is the whole
 * of what "they may not independently decide line breaks, fallback fonts or glyph placement" means.
 */

import type { GlyphRun, PositionedGlyph, TextLayoutPlan } from "./types.js";

export interface ClusterSpan {
  /** The cluster's source characters, from the plan's `plainText`. */
  text: string;
  /** Start of the cluster in the plan's plain text (UTF-16 code units). */
  start: number;
  end: number;
  /** Where the plan put the cluster: the pen of its first drawn glyph. */
  x: number;
  y: number;
  /** The cluster's total advance, so a caller can size or underline it. */
  advance: number;
  /** The glyphs the plan produced for it, in drawing order. */
  glyphs: PositionedGlyph[];
}

/**
 * One span per cluster of `run`, in DRAWING order.
 *
 * Extents are derived, never declared: the run's distinct cluster starts sorted ascending, each running
 * to the next and the last to the run's end. A plan cannot then state an extent that disagrees with its
 * own glyphs.
 */
export function clusterSpans(run: GlyphRun, plainText: string): ClusterSpan[] {
  if (!run.glyphs.length) return [];
  const starts = [...new Set(run.glyphs.map((g) => g.cluster))].sort((a, b) => a - b);
  const endOf = new Map<number, number>();
  for (let i = 0; i < starts.length; i++) {
    endOf.set(starts[i]!, i + 1 < starts.length ? starts[i + 1]! : Math.max(run.end, starts[i]! + 1));
  }

  const out: ClusterSpan[] = [];
  const seen = new Map<number, ClusterSpan>();
  for (const g of run.glyphs) {
    const existing = seen.get(g.cluster);
    if (existing) {
      existing.glyphs.push(g);
      existing.advance += g.advance;
      continue;
    }
    const start = g.cluster;
    const end = endOf.get(start)!;
    const span: ClusterSpan = {
      text: plainText.slice(start, end),
      start,
      end,
      // The PEN, not the ink: `x` on an attached mark already carries its attachment offset, and a
      // backend handing characters to a platform must not apply it twice.
      x: g.x - g.markDx,
      y: g.y - g.markDy,
      advance: g.advance,
      glyphs: [g],
    };
    seen.set(start, span);
    out.push(span);
  }
  return out;
}

/**
 * True when this run's glyphs are not one-per-character — a ligature fused, a cluster produced several
 * glyphs, or a contextual form was chosen.
 *
 * A backend that draws characters must REPORT this, because from that point the platform's own shaper
 * is deciding something the plan already decided, and two shapers agreeing is a hope rather than a
 * guarantee. Named rather than narrated, like every other degradation here.
 */
export function runIsReshapedByPlatform(run: GlyphRun, plainText: string): boolean {
  const spans = clusterSpans(run, plainText);
  return spans.some((s) => s.glyphs.length !== 1 || [...s.text].length !== 1);
}

/** Every cluster of every run of a plan, in drawing order. */
export function planClusterSpans(plan: TextLayoutPlan): ClusterSpan[] {
  return plan.lines.flatMap((l) => l.runs.flatMap((r) => clusterSpans(r, plan.plainText)));
}
