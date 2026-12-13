"use client";
import * as React from "react";
import { cn } from "../cn";

/** On/off switch. Monochrome: the "on" track uses the configurable accent. */
export function Toggle({
  checked,
  onChange,
  disabled,
  label,
  className,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      // The TRACK is 28×48; the BUTTON is 44px tall so a thumb has a real target (DESIGN.md: ≥44px on
      // a phone). The track is drawn by the inner span, which is what the focus ring wraps.
      className={cn(
        "group/toggle relative inline-grid h-11 shrink-0 place-items-center transition focus-visible:outline-none disabled:opacity-50",
        className,
      )}
    >
      <span
        className={cn(
          "rounded-pill relative block h-7 w-12 border border-transparent transition",
          "group-focus-visible/toggle:ring-accent/50 group-focus-visible/toggle:ring-2",
          checked ? "bg-accent" : "bg-line-strong",
        )}
      >
        <span
          className={cn(
            "absolute top-1/2 h-5 w-5 -translate-y-1/2 rounded-full bg-white shadow-sm transition-all",
            checked ? "left-[calc(100%-1.375rem)]" : "left-0.5",
          )}
        />
      </span>
    </button>
  );
}
