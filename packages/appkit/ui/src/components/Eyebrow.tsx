import * as React from "react";
import { cn } from "../cn";

/**
 * THE ONE MICRO-LABEL. Every section label, rail header, palette group header and dock eyebrow in the
 * product is this: 12px, semibold, uppercase, tracked, muted. The audit of 2026-09-08 found it spelled
 * four ways (11/13px, medium/semibold, tracking-wide/wider) across the shell, the rails, the Drive
 * panel and the menus — four labels that were meant to be one. Use the component, or `EYEBROW_CLS`
 * where an element type is already fixed.
 */
export const EYEBROW_CLS = "text-muted text-xs font-semibold uppercase tracking-wider";

export function Eyebrow({
  as: Tag = "div",
  className,
  ...props
}: React.HTMLAttributes<HTMLElement> & { as?: "div" | "span" | "h2" | "h3" | "p" }) {
  return <Tag className={cn(EYEBROW_CLS, className)} {...props} />;
}
