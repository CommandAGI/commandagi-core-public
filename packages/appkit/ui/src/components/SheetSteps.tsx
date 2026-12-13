"use client";
import * as React from "react";
import { cn } from "../cn";
import { Button } from "./Button";
import { Icons } from "./icons";

export interface SheetStep {
  /** The step's heading, shown under the progress bar. */
  title: string;
  /** Optional one-line subtitle under the title. */
  hint?: React.ReactNode;
  content: React.ReactNode;
  /** Gate advancing past this step (e.g. require a key minted first). Default true. */
  canAdvance?: boolean;
}

/**
 * A standardized multi-step (1-2-3) layout for use inside a {@link Sheet} — the companion to
 * {@link SheetTabs} for flows the user moves through in order rather than freely. Shows exactly ONE
 * step at a time so no single screen overwhelms: a segmented progress bar + "Step X of N" up top,
 * the active step's title/hint and content in a scrolling middle, and a pinned Back / Next (→ Done
 * on the last step) footer. Steps cross-fade as you move between them.
 *
 * Designed to be the sole child of a `Sheet` with `padded={false}` and no `title` (this owns the
 * header). It fills the sheet body and pins its own footer so the progress + actions stay put while
 * the step body scrolls.
 */
export function SheetSteps({
  steps,
  onDone,
  onStepChange,
  initialStep = 0,
  busy = false,
  stepLabel,
  backLabel,
  nextLabel,
  doneLabel,
  className,
}: {
  steps: SheetStep[];
  /** Called when the user finishes the last step (the footer's Done). Usually closes the Sheet. */
  onDone?: () => void;
  /**
   * The progress counter, e.g. `"Step 2 of 4"`. A function rather than a string because the numbers
   * are this component's state, and the sentence they sit in is the caller's translated ICU message:
   * `stepLabel={(current, total) => t("stepOf", { current, total })}`.
   *
   * Every word below is required for the same reason `Sheet.closeLabel` is — `packages/appkit/ui` cannot
   * reach a translator, so any default here would be English in every locale, silently.
   */
  stepLabel: (current: number, total: number) => string;
  /** The footer's back control, e.g. "Back". */
  backLabel: string;
  /** The footer's advance control on every step but the last, e.g. "Next". */
  nextLabel: string;
  /** The footer's advance control on the LAST step — the flow's own word ("Done", "Mount", "Create"). */
  doneLabel: string;
  /**
   * Fired after every move, with the new 0-based index. For flows whose step must survive leaving the
   * page — an OAuth hand-off that redirects to a provider and back is the motivating case — the caller
   * mirrors this into the URL and feeds it back as {@link initialStep}.
   */
  onStepChange?: (index: number) => void;
  /**
   * Where to start, 0-based. Clamped, so a stale or hand-edited value resolves to a real step rather
   * than a blank body. Read ONCE, at mount: this is a resume point, not a controlled value, and
   * treating it as controlled would fight the user's own Back button.
   */
  initialStep?: number;
  /**
   * Block advancing while the current step's own async work is in flight (a save, a mint, a redirect
   * being prepared). Distinct from `canAdvance:false`, which means "this step is not satisfied yet":
   * `busy` means "it is satisfied and something is happening", and a flow needs both — the Done button
   * on a final step that is posting must not be pressable twice.
   */
  busy?: boolean;
  className?: string;
}) {
  const [i, setI] = React.useState(() =>
    Math.max(0, Math.min(steps.length - 1, Math.trunc(initialStep) || 0)),
  );
  const clamp = (n: number) => Math.max(0, Math.min(steps.length - 1, n));
  const step = steps[clamp(i)]!;
  const first = i === 0;
  const last = i === steps.length - 1;
  const blocked = step.canAdvance === false;

  const go = (to: number) => {
    const at = clamp(to);
    setI(at);
    onStepChange?.(at);
  };
  const back = () => go(i - 1);
  const next = () => {
    if (last) onDone?.();
    else go(i + 1);
  };

  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      {/* Progress: a segmented bar (filled through the current step) + the step counter. */}
      <div className="shrink-0 px-5 pt-5">
        <div className="flex items-center gap-3">
          <div className="flex flex-1 gap-1.5" role="presentation">
            {steps.map((_, n) => (
              <span
                key={n}
                className={cn(
                  "h-1 flex-1 rounded-full transition-colors duration-300",
                  n <= i ? "bg-accent" : "bg-line",
                )}
              />
            ))}
          </div>
          <span className="text-muted shrink-0 text-xs font-medium tabular-nums">
            {stepLabel(i + 1, steps.length)}
          </span>
        </div>
        <h3 className="text-text-strong mt-3 text-base font-semibold">{step.title}</h3>
        {step.hint && <p className="text-muted mt-0.5 text-sm leading-snug">{step.hint}</p>}
      </div>

      {/* Step body — one step at a time, cross-fading on change (keyed remount triggers the anim). */}
      <div className="cagi-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div key={i} className="animate-fade">
          {step.content}
        </div>
      </div>

      {/* Pinned footer: Back (hidden on the first step) + Next / Done. */}
      <div className="border-line pb-safe-2 flex shrink-0 items-center justify-between gap-3 border-t px-5 py-3.5 sm:pb-3.5">
        {first ? (
          <span />
        ) : (
          <Button variant="ghost" size="sm" onClick={back} disabled={busy}>
            <Icons.ChevronLeft className="h-4 w-4" />
            {backLabel}
          </Button>
        )}
        <Button size="sm" onClick={next} disabled={blocked || busy}>
          {last ? (
            doneLabel
          ) : (
            <>
              {nextLabel}
              <Icons.ChevronRight className="h-4 w-4" />
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
