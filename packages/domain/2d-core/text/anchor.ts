/**
 * ANCHORING a laid-out line — the arithmetic beside `layoutText`, not inside it.
 *
 * A `TextLayoutPlan` measures. Where the measured box goes relative to a point is the caller's
 * question — "right-aligned against a gutter", "centred under a tick" — and every caller that has
 * asked it has answered it by hand, from `ctx.textAlign`/`textBaseline` habits that a plan does not
 * have. Getting the VERTICAL half wrong is silent and was wrong in the first lens migrated: value
 * labels sat 6.58px below their gridline and axis baselines pushed descenders out of the frame.
 *
 * The distinction that makes `middle` correct is that a LINE BOX carries leading, and leading is not
 * ink. Centring the line box leaves glyphs looking low by half the leading; centring the INK box
 * (ascent above the baseline to descent below it) is what "vertically centred" means to the eye.
 */

import type { Vec2 } from "../2d/geometry.js";
import type { TextLayoutPlan } from "./types.js";

export type HAlign = "left" | "center" | "right";
/** `baseline` is the typographic one; `top`/`bottom` are the block's, `middle` centres the INK. */
export type VAlign = "top" | "middle" | "baseline" | "bottom";

/**
 * The origin a `SceneText` needs so its FIRST LINE lands anchored at `at`.
 *
 * Single-line by design: multi-line alignment is `TextBlock.align` and `verticalAlign`, which the
 * layout already owns. This is for a label.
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
      // The block's top sits `baseline` above the first baseline, so put the top that far up.
      dy = -baseline;
      break;
    case "middle":
      dy = -(baseline - ascent + (ascent + descent) / 2);
      break;
    case "bottom":
      dy = -plan.height;
      break;
  }
  return { x: at.x + dx, y: at.y + dy };
}
