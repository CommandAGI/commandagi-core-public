import * as React from "react";
import { cn } from "../cn";
import { NAKED_PRESSED } from "./naked";

/**
 * Pill toggle/filter. Naked at rest — the words and nothing else — and SELECTED is bright text over a 2px
 * accent line, the same line the shell's pressed toggle wears (docs/regions.md § naked components). It
 * used to be an outlined pill that filled in solid when chosen: an outline to ignore and a block to
 * fight the page's one accent for.
 *
 * 36px tall on screen, 44px to a thumb: the `before:` pseudo-element extends the hit area by 4px on
 * every side without widening the row (the same trick the composer's mic and send buttons use).
 */
export interface ChipProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  selected?: boolean;
}

export const Chip = React.forwardRef<HTMLButtonElement, ChipProps>(
  ({ className, selected, ...props }, ref) => (
    <button
      ref={ref}
      type="button"
      aria-pressed={selected}
      className={cn(
        "rounded-pill relative inline-flex h-9 items-center gap-1.5 px-3.5 text-sm font-medium transition before:absolute before:-inset-1 before:content-[''] active:scale-[.98]",
        selected ? NAKED_PRESSED : "text-text-soft hover:bg-panel-2 hover:text-text",
        className,
      )}
      {...props}
    />
  ),
);
Chip.displayName = "Chip";
