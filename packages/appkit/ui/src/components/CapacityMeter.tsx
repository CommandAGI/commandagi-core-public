import * as React from "react";
import { cn } from "../cn";
import { Dot } from "./Badge";

/**
 * Visual capacity indicator — "3 of 8 available". Capacity is first-class in the product, so
 * it gets a real, honest UI element everywhere environments are shown.
 */
export function CapacityMeter({
  available,
  total,
  queueDepth = 0,
  availableLabel,
  queuedLabel,
  atCapacityLabel,
  className,
}: {
  available: number;
  total: number;
  queueDepth?: number;
  /**
   * The healthy reading — English `"{available} of {total} available"`, with the count emphasized.
   *
   * A function rather than a string because the numbers are this component's arithmetic while the
   * sentence around them is the caller's translated ICU message, and word order differs by locale:
   * `availableLabel={({ available, total, strong }) => t.rich("capacity.available", { available, total, b: strong })}`.
   * `strong` is the meter's own emphasis style, so the caller never has to name a class to get it.
   *
   * Required, with no default: `packages/appkit/ui` cannot reach a translator, so anything baked in here
   * would render English in every locale while looking like working software.
   */
  availableLabel: (fmt: {
    available: number;
    total: number;
    strong: (chunks: React.ReactNode) => React.ReactNode;
  }) => React.ReactNode;
  /** Nothing free but a queue is forming — English `"Full · {queueDepth} in queue"`. */
  queuedLabel: (queueDepth: number) => React.ReactNode;
  /** Nothing free and nobody waiting — English `"At capacity"`. */
  atCapacityLabel: React.ReactNode;
  className?: string;
}) {
  const used = Math.max(0, total - available);
  const pct = total > 0 ? Math.round((used / total) * 100) : 100;
  const tone = available > 0 ? (available <= 1 ? "warn" : "good") : "bad";

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-center justify-between text-xs">
        <span className="text-text-soft flex items-center gap-1.5">
          <Dot tone={tone} pulse={available > 0} />
          {available > 0 ? (
            <span>
              {availableLabel({
                available,
                total,
                strong: (chunks) => <span className="text-text font-semibold">{chunks}</span>,
              })}
            </span>
          ) : queueDepth > 0 ? (
            <span>{queuedLabel(queueDepth)}</span>
          ) : (
            <span>{atCapacityLabel}</span>
          )}
        </span>
      </div>
      <div className="rounded-pill bg-panel-2 h-1.5 w-full overflow-hidden">
        <div
          className={cn(
            "rounded-pill h-full transition-all",
            tone === "good" ? "bg-good" : tone === "warn" ? "bg-warn" : "bg-bad",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
