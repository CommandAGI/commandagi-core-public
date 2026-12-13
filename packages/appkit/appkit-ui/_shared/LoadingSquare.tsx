/// <reference path="../css-modules.d.ts" />
"use client";

// LoadingSquare — the one loader for "a heavy dependency is loading" (3D/OCC kernel, an editor
// bundle, a WASM engine…). The CommandAGI looped-square mark draws itself + a "Loading XX%" line.
// Nothing else, on purpose: no logo text, no stage text, no marketing hint. It delegates the mark
// to @commandagi/ui's LogoLoader so there is ONE source of truth for the logo path/animation.
//
//   <LoadingSquare percent={progress} />            → mark drawn to 42% + "Loading 42%"
//   <LoadingSquare />                                → mark loop + "Loading…" (indeterminate)
//   <LoadingSquare percent={p} label="Booting" />    → mark drawn to 42% + "Booting 42%"

import { LogoLoader } from "@commandagi/ui";
import styles from "./LoadingSquare.module.css";

export function LoadingSquare({
  percent,
  label = "Loading",
  size = 40,
  className,
}: {
  /** 0–100. Omit / null for an indeterminate "Loading…". */
  percent?: number | null;
  label?: string;
  size?: number;
  className?: string;
}) {
  const pct =
    percent != null && Number.isFinite(percent)
      ? Math.max(0, Math.min(100, Math.round(percent)))
      : null;
  return (
    <div className={className ? `${styles.wrap} ${className}` : styles.wrap}>
      {/* Accent-driven brand mark; determinate when a percent is passed, looping otherwise. */}
      <LogoLoader size={size} percent={pct} color="var(--accent, #111)" />
      <div className={styles.label}>{pct != null ? `${label} ${pct}%` : `${label}…`}</div>
    </div>
  );
}
