import * as React from "react";
import { cn } from "../cn";

type Variant = "ghost" | "outline" | "solid";
type Size = "xs" | "sm" | "md";

const variants: Record<Variant, string> = {
  // The house grammar for a NAKED icon button: the icon and nothing else. State is carried entirely by
  // the icon's own weight — it firms on hover, deepens to the accent on press, and takes the same firmer
  // tone on keyboard focus. No background plate, no border, no focus ring: a rounded rectangle appearing
  // behind an icon on hover is a second shape competing with the icon, and a glow around it is a third.
  // (`outline`/`solid` keep their containers by design — they are buttons that happen to hold an icon.)
  ghost: "text-text-soft hover:text-text-strong active:text-accent focus-visible:text-text-strong",
  outline:
    "border border-line bg-panel text-text-soft hover:border-line-strong hover:text-text focus-visible:ring-2 focus-visible:ring-accent/50",
  solid:
    "bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] hover:opacity-90 focus-visible:ring-2 focus-visible:ring-accent/50",
};

/**
 * THE TOUCH FLOOR FOR `sm`, BUILT IN. `sm` is 36px on screen and 44px to a thumb: on a coarse pointer a
 * `before:` pseudo-element extends the hit area 4px on every side — the same mechanism `Chip` carries,
 * gated on `pointer-coarse` so a mouse keeps the 36px target it aims at and a dense desktop row never
 * grows invisible overlaps between neighbours. It lives HERE, not at call sites, because the app header,
 * every dock strip and every region row draw `sm` buttons, and a floor each caller has to remember was
 * met by two of them (the bottom-pane toggles) and missed by the rest (docs/product/DESIGN.md — "Three
 * control heights"). The visual box, and so the header row metric, is unchanged.
 *
 * `xs` deliberately gets none: 28px → 44 needs 8px a side, which in the dense clusters `xs` exists for
 * would overlap the neighbouring button and move where a tap lands.
 */
const SM_TOUCH_HIT =
  "pointer-coarse:before:absolute pointer-coarse:before:-inset-1 pointer-coarse:before:content-['']";

/** Square pill icon button on the control ladder: md = 44px (touch), sm = 36px (compact desktop, 44px
 *  hit area on touch — see {@link SM_TOUCH_HIT}), xs = 28px (dense — the hover actions on a message, a
 *  row's inline remove). */
export interface IconButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
}

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ className, variant = "ghost", size = "md", ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      className={cn(
        // `relative` anchors the touch hit box; a caller that positions the button itself (`absolute`,
        // `fixed`) still wins, because `cn` resolves the conflict in the caller's favour.
        "relative inline-grid place-items-center transition focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40",
        variant !== "ghost" && "active:scale-[.96]",
        size === "xs" ? "h-7 w-7" : size === "sm" ? cn("h-9 w-9", SM_TOUCH_HIT) : "h-11 w-11",
        // Square, so the pressed accent bar under it is straight (owner, 2026-10-28); only the boxed variants round.
        variant === "ghost" ? "rounded-none" : "rounded-pill",
        variants[variant],
        className,
      )}
      {...props}
    />
  ),
);
IconButton.displayName = "IconButton";
