import * as React from "react";
import { cn } from "../cn";

type Tone = "neutral" | "accent" | "good" | "warn" | "bad" | "unread";

/** A badge is a SOFT PLATE, never an outline (docs/regions.md § naked components): the tint alone says
 *  what it is, so it draws no edge. */
const tones: Record<Tone, string> = {
  neutral: "bg-panel-2 text-text-soft",
  accent: "bg-accent-soft text-accent",
  good: "bg-good-soft text-good",
  warn: "bg-warn-soft text-warn",
  bad: "bg-bad-soft text-bad",
  unread: "bg-unread-soft text-unread",
};

export function Badge({
  tone = "neutral",
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement> & { tone?: Tone }) {
  return (
    <span
      className={cn(
        "rounded-pill inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-medium",
        tones[tone],
        className,
      )}
      {...props}
    />
  );
}

/** Small live status dot. `pulse` is cosmetic only — `motion-reduce:animate-none` drops the ping
 *  ring under prefers-reduced-motion, leaving the solid dot (the actual state) fully legible. */
export function Dot({ tone = "good", pulse }: { tone?: Tone; pulse?: boolean }) {
  const color =
    tone === "good"
      ? "bg-good"
      : tone === "warn"
        ? "bg-warn"
        : tone === "bad"
          ? "bg-bad"
          : tone === "unread"
            ? "bg-unread"
            : tone === "accent"
              ? "bg-accent"
              : "bg-muted";
  return (
    <span className="relative inline-flex h-2 w-2">
      {pulse && (
        <span
          className={cn(
            "motion-reduce:animate-none absolute inline-flex h-full w-full animate-ping rounded-full opacity-60",
            color,
          )}
        />
      )}
      <span className={cn("relative inline-flex h-2 w-2 rounded-full", color)} />
    </span>
  );
}
