import * as React from "react";
import { cn } from "../cn";

type Tone = "neutral" | "good" | "warn" | "bad";
const dot: Record<Tone, string> = {
  neutral: "bg-muted",
  good: "bg-good",
  warn: "bg-warn",
  bad: "bg-bad",
};

/**
 * A small resting status — "Reconnecting…", "Voice only", "3 agents". It is a BADGE, so it is a soft
 * plate rather than an outline (docs/regions.md § naked components); it is not a float either, so it
 * takes no shadow (the two byte-identical pills in ThreadChat carried `border` + `shadow-sm` at once,
 * which is the doubled depth cue DESIGN.md forbids). `tone` paints the leading dot only — the text stays
 * monochrome. Content-width; centre it with `mx-auto`.
 */
export function StatusPill({
  tone,
  pulse = false,
  className,
  children,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { tone?: Tone; pulse?: boolean }) {
  return (
    <div
      className={cn(
        "rounded-pill bg-panel-2 text-muted inline-flex min-h-7 w-fit items-center gap-1.5 px-3 text-xs font-medium",
        className,
      )}
      {...props}
    >
      {tone && (
        <span
          className={cn("h-1.5 w-1.5 shrink-0 rounded-full", dot[tone], pulse && "animate-pulse")}
        />
      )}
      {children}
    </div>
  );
}
