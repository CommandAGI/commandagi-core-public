/**
 * LENS SCENE COMPILERS — the portable half of a `.vizx`.
 *
 * A lens renderer in `deployments/platform/cloudflare/web-app-worker/src/components/lenses/` is a React component that owns hover, resize
 * and pointer behaviour. That interactive half belongs in the DOM and stays there. What did NOT belong
 * there is the DRAWING: eight hand-rolled `CanvasRenderingContext2D` walks, each with its own axis
 * ticks, its own number formatting and its own idea of how text is placed, reachable only from a
 * browser. A `.vizx` is a saved document with a preview surface and no headless path at all — no
 * thumbnail, no export, no eval — which is exactly the test `docs/architecture/platform/GRAPHICS_2D.md` gives for
 * moving something onto the substrate: authored visual media, consumed across render targets.
 *
 * So a lens compiles to a `Scene2D` and the substrate draws it. The component still owns interaction;
 * it just stops owning a renderer. The same scene goes to Canvas2D in the browser, to the reference
 * backend for a deterministic thumbnail, and to SVG for an export — from ONE description.
 *
 * This lives in the applet package rather than in `deployments/platform/cloudflare/web-app-worker` because it is portable engine code with a
 * consumer outside the web app, which is what `docs/operations/REPO_LAYOUT.md` means by an app earning a
 * package. No React, no `next`, no `@/` imports, transitively — `make check-app-layout` enforces it.
 */

import type { Scene2D } from "@commandagi/2d-core/2d/scene";

/**
 * The design tokens a lens paints with, as resolved COLOUR STRINGS.
 *
 * Passed in rather than read here: the values come from `getComputedStyle` in the browser and from a
 * theme table headlessly, and a compiler that reached for `getComputedStyle` itself would be a browser
 * module wearing a portable name. `good` and `bad` are the one deliberate exception to the house
 * monochrome rule — an up candle and a down candle are semantic status, not decoration.
 */
export interface LensPalette {
  bg: string;
  panel: string;
  line: string;
  lineStrong: string;
  text: string;
  /** `--text-strong`: the emphatic ink. A treemap tile's name and a graph node's label are set in it,
   *  and they are unreadable in `text` against a heavily inked tile. */
  textStrong: string;
  textSoft: string;
  muted: string;
  accent: string;
  good: string;
  bad: string;
  /**
   * `--warn`: the middle status colour, for a state that is neither settled nor wrong — the graph
   * lens's `contested` verification ring.
   *
   * It arrived optional, because it came with the graph lens after the browser-side palette reader
   * was written, and a compiler handed a palette without it THROWS rather than inventing a colour.
   * `readLensPalette` supplies it now, so the reason for the exception is gone and it is required
   * like every other token — an optional field kept past its cause is how a type stops describing
   * what callers actually pass.
   */
  warn: string;
}

/** The box the lens is drawn into, in CSS pixels. Device pixel ratio is the BACKEND's business. */
export interface LensExtent {
  width: number;
  height: number;
}

/**
 * What the interactive half tells the compiler about itself.
 *
 * Hover and highlight are INPUTS to a scene rather than a separate overlay pass, so a thumbnail and a
 * hovered chart differ by a value and not by a code path.
 */
export interface LensInteraction {
  /** Index of the hovered datum, or null. */
  hover?: number | null;
  /** Indices the caller's annotations marked as highlighted. */
  highlighted?: readonly number[];
  /**
   * The ANIMATION PHASE, in radians, for a lens that has a moving part (the radial lens's turning
   * centre hub). Absent means zero.
   *
   * It lives here for the same reason `hover` does: an animation is a value the interactive half owns,
   * and a compiler that reached for `performance.now()` itself could not be rendered headlessly at all.
   * A thumbnail is the phase-0 frame of the same scene, not a different code path.
   */
  phase?: number;
}

export interface LensCompileInput {
  data: unknown;
  spec?: Record<string, unknown>;
  extent: LensExtent;
  palette: LensPalette;
  interaction?: LensInteraction;
}

/**
 * A compiler returns null when the DATA cannot be read — which is a different answer from an empty
 * scene, and the caller shows its own "no data" state rather than a blank chart that looks like a
 * successful render of nothing.
 */
export type LensSceneCompiler = (input: LensCompileInput) => Scene2D | null;

/** The neutral fallback palette, for a headless render with no theme to read. Matches the light tokens
 *  in `packages/appkit/ui/src/styles/tokens.css`; a caller with a theme passes its own. */
export const DEFAULT_LENS_PALETTE: LensPalette = {
  bg: "#ffffff",
  panel: "#f4f4f5",
  line: "#e4e4e7",
  lineStrong: "#d4d4d8",
  text: "#3f3f46",
  textStrong: "#18181b",
  textSoft: "#71717a",
  muted: "#87867d",
  accent: "#18181b",
  good: "#16a34a",
  bad: "#dc2626",
  warn: "#d97706",
};
