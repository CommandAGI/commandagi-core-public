import * as React from "react";
import { cn } from "../cn";

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  interactive?: boolean;
  inset?: boolean;
}

/**
 * The surface primitive everything sits on, at the HOUSE radius (it was `.squircle` = 8px while every
 * popover and toast was 10px — three corner languages in one system). NAKED: the tonal fill is the edge
 * and nothing else draws one (docs/regions.md § naked components; `tile/chrome.tsx` says the same for
 * tiles — a container earns a border only when its contents would otherwise dissolve into the page).
 * It is a resting surface, not a float, so it takes no shadow either.
 */
export const Card = React.forwardRef<HTMLDivElement, CardProps>(
  ({ className, interactive, inset, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        "rounded-2xl",
        inset ? "bg-panel-2" : "bg-panel",
        interactive && "hover:bg-panel-2 cursor-pointer transition hover:-translate-y-0.5",
        className,
      )}
      {...props}
    />
  ),
);
Card.displayName = "Card";
