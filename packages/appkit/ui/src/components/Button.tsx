import * as React from "react";
import { cn } from "../cn";
import { NAKED_PRESSED_ARIA } from "./naked";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "good";
type Size = "sm" | "md" | "lg";

const base = cn(
  "inline-flex items-center justify-center gap-2 font-medium transition active:scale-[.98] disabled:opacity-50 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 select-none",
  // A button that carries a state (`aria-pressed`) is a toggle, and a toggle is bright text over an accent
  // line — never a filled block (docs/regions.md § naked components).
  NAKED_PRESSED_ARIA,
);

const variants: Record<Variant, string> = {
  primary: "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] hover:opacity-90",
  /** Naked: ink text at rest, a soft plate under the pointer. It used to be a bordered, panel-filled box,
   *  which made every second button on a page an outline (docs/next.md § 15). */
  secondary: "text-text hover:bg-panel-2 hover:text-text-strong",
  ghost: "text-text-soft hover:bg-panel-2",
  danger: "bg-bad text-white hover:brightness-105",
  /** The one deliberate exception to monochrome buttons: a "Start" (open a session — screen sharing)
   *  or "Connect" (begin a pairing) action whose affirmative, go-ahead nature is itself the signal —
   *  docs/product/DESIGN.md "good/warn/bad are the only colours". Mirrors `danger`'s pairing with
   *  `--bad`. */
  good: "bg-good text-white hover:brightness-105",
};

const sizes: Record<Size, string> = {
  sm: "h-9 px-3.5 text-sm",
  md: "h-11 px-5 text-base",
  lg: "h-13 px-7 text-base",
};

/**
 * A button's corner. A content-width button is a pill; a button that fills its row (a sheet's Cancel and Approve)
 * is never one (DESIGN.md "One scale") and takes the house radius, which nests inside a `rounded-sheet p-nest`
 * frame (tokens.css § corners nest).
 */
type Shape = "pill" | "row";
const shapes: Record<Shape, string> = { pill: "rounded-pill", row: "rounded-2xl" };

/**
 * The button's LOOK, without the `<button>`.
 *
 * For the one case a `<Button>` cannot serve: an action that is genuinely a navigation and must be an
 * anchor (right-click, middle-click, "open in new tab" — none of which a button has). Those existed
 * anyway; they just copied the class string out of this file by hand, so the floating "New site" pill
 * was `h-13 px-7 text-base` frozen at whatever `size="lg"` happened to be on the day it was written,
 * and would not follow a change here. Use this, never a transcription.
 */
export function buttonClass(opts?: { variant?: Variant; size?: Size; shape?: Shape; className?: string }): string {
  return cn(base, variants[opts?.variant ?? "primary"], sizes[opts?.size ?? "md"], shapes[opts?.shape ?? "pill"], opts?.className);
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  shape?: Shape;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = "primary", size = "md", shape = "pill", ...props }, ref) => (
    <button ref={ref} className={cn(base, variants[variant], sizes[size], shapes[shape], className)} {...props} />
  ),
);
Button.displayName = "Button";
