"use client";

// LoadingScreen — the ONE full-surface / centered / primary loading state for editor surfaces. It
// centers the canonical CommandAGI looped-square brand loader (LogoLoader) in its container, with an
// optional muted label beneath it.
//
// The rule this enforces (keep loaders consistent): use LoadingScreen (or a bare LogoLoader) for
// FULL-SURFACE / centered / primary loading states — the ones that fill a page, panel, or editor
// body while the surface boots. Keep SMALL INLINE spinners (in-flight buttons, table rows, chips)
// as `Icons.Spinner` + `animate-spin` — a 2s logo-draw at 14px inside a button reads wrong.
//
//   <LoadingScreen />                       → centered brand loader, no label
//   <LoadingScreen label="Loading graph…" /> → loader + muted caption
//   <LoadingScreen percent={42} />          → determinate draw-to-percent

import { LogoLoader } from "@commandagi/ui";
import { cn } from "@commandagi/ui";

export function LoadingScreen({
  label,
  size = 32,
  percent,
  className,
}: {
  /** Optional muted caption shown under the loader. */
  label?: string;
  /** Loader size in px. Default 32 for a full-surface loader. */
  size?: number;
  /** 0–100 for a determinate draw. Omit / null for the indeterminate loop. */
  percent?: number | null;
  className?: string;
}) {
  return (
    <div className={cn("grid h-full w-full place-items-center", className)}>
      <div className="flex flex-col items-center gap-3">
        <LogoLoader size={size} percent={percent} color="var(--accent, #111)" />
        {label ? <p className="text-muted text-sm">{label}</p> : null}
      </div>
    </div>
  );
}
