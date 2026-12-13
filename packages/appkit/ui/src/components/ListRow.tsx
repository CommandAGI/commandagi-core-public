import * as React from "react";
import { cn } from "../cn";

/**
 * THE ONE LIST ROW: a 44px pressable line with a leading glyph slot, a label (and optional hint), and
 * a trailing slot. The audit of 2026-09-08 found three idioms for exactly this interaction — a
 * `rounded-md px-1` row in Settings sheets, a `px-3 py-1.5` row in the composer palette, a naked
 * `divide-y` row in the dock's empty state — differing in radius, inset and whether the hover plate
 * reached the edge. The hover plate is the HOUSE radius and inset 12px, so a row never hugs its text
 * or clips at a sheet's edge. Renders a `<button>` when `onClick` is given, a `<div>` otherwise.
 */
export function ListRow({
  icon,
  label,
  hint,
  trailing,
  active = false,
  className,
  onClick,
  ...props
}: Omit<React.HTMLAttributes<HTMLElement>, "onClick"> & {
  icon?: React.ReactNode;
  label: React.ReactNode;
  hint?: React.ReactNode;
  trailing?: React.ReactNode;
  active?: boolean;
  onClick?: React.MouseEventHandler<HTMLElement>;
}) {
  const cls = cn(
    "flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 py-1.5 text-left transition-colors",
    onClick && "hover:bg-panel-2 focus-visible:bg-panel-2 focus-visible:outline-none",
    active && "bg-panel-2",
    className,
  );
  const body = (
    <>
      {icon && (
        <span className="text-text-soft flex h-[18px] w-[18px] shrink-0 items-center justify-center [&>svg]:h-[18px] [&>svg]:w-[18px]">
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="text-text-strong block truncate text-sm font-medium">{label}</span>
        {hint && <span className="text-muted block truncate text-xs">{hint}</span>}
      </span>
      {trailing && <span className="shrink-0">{trailing}</span>}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        className={cls}
        onClick={onClick}
        {...(props as React.ButtonHTMLAttributes<HTMLButtonElement>)}
      >
        {body}
      </button>
    );
  }
  return (
    <div className={cls} {...(props as React.HTMLAttributes<HTMLDivElement>)}>
      {body}
    </div>
  );
}
