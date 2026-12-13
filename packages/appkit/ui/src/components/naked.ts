/**
 * THE NAKED CONTROL — the shell's one button grammar, spelled once
 * (docs/regions.md § naked components; docs/wave-j.md §2; owner, 2026-09-30).
 *
 * The shell taught this in CSS (`packages/appkit/workbench/style.css`: `button`, `button:hover`,
 * `button[aria-pressed=true]`). The old React pages draw their buttons, chips and pills here in Tailwind
 * instead, so the same states are spelled here — once, for the pages and the shell's React editors alike.
 * A second transcription of `inset 0 -2px 0 var(--accent)` is how the pages drifted from the shell in the
 * first place.
 */

/**
 * A control that is ON: bright text over a 2px accent line, NOT a filled block. The fill was the old
 * "pressed" look (a yellow block); the line is what a pressed tab or toggle reads as now, and it is the
 * same line the shell's `[aria-pressed=true]` and its active tab wear. Square, because an inset shadow
 * follows the corners: on a rounded control the line curves up at both ends (owner, 2026-10-28).
 */
export const NAKED_PRESSED = "rounded-none bg-transparent text-text-strong shadow-[inset_0_-2px_0_var(--accent)]";

/**
 * {@link NAKED_PRESSED} as an `aria-pressed` variant, for a control whose pressed state arrives from the
 * markup rather than a prop (a `<button aria-pressed>` built by a page, or the kit's own `Button` used as
 * a toggle). Spelled out rather than derived: Tailwind reads source text, so a class assembled by string
 * concatenation at runtime is a class it never emits. `check-naked-components` holds the two in lockstep.
 */
export const NAKED_PRESSED_ARIA =
  "aria-pressed:rounded-none aria-pressed:bg-transparent aria-pressed:text-text-strong aria-pressed:shadow-[inset_0_-2px_0_var(--accent)]";

/** The soft plate a naked control lifts under the pointer, as the shell's `button:hover` does. */
export const NAKED_HOVER_PLATE = "hover:bg-panel-2";
