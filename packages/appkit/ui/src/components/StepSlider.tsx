"use client";
import * as React from "react";
import { cn } from "../cn";

/** The knob's width; a stop's centre stays half of it inside the track, so the knob never leaves the pill. */
const KNOB = 36;

/**
 * A slider over a few named steps (an account's level: Ask first … Everything): a pill track with a dot at every
 * step, filled in the accent up to a round knob. The control is a native range input laid over the track, so a
 * drag, a click on the track, the arrow keys and a screen reader all work as a slider does. `value` null draws no
 * knob (several things with different values): the first choice sets one.
 */
export function StepSlider<T extends string>({
  steps,
  value,
  onChange,
  disabled,
  label,
  valueText,
  className,
}: {
  steps: readonly T[];
  value: T | null;
  onChange: (next: T) => void;
  disabled?: boolean;
  /** The slider's accessible name. */
  label: string;
  /** The step in words, read with the position ("Low risk"). */
  valueText?: (step: T) => string;
  className?: string;
}) {
  // Whether the press now ending already chose a step through the input's own change.
  const chose = React.useRef(false);
  const last = Math.max(1, steps.length - 1);
  const at = value == null ? -1 : steps.indexOf(value);
  const centre = (i: number) => `calc(${KNOB / 2}px + (100% - ${KNOB}px) * ${i / last})`;
  return (
    <span
      className={cn("rounded-pill bg-text-strong/[0.08] relative block h-9 w-full", disabled && "opacity-60", className)}
      data-step-slider
      data-value={value ?? undefined}
    >
      {at >= 0 ? (
        <span
          aria-hidden
          className="rounded-pill bg-accent absolute inset-y-0 left-0 transition-[width] duration-150"
          style={{ width: `calc(${centre(at)} + ${KNOB / 2}px)` }}
        />
      ) : null}
      {steps.map((step, i) => (
        <span
          key={step}
          aria-hidden
          className={cn(
            "absolute top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full",
            i < at ? "bg-accent-on/60" : "bg-text-strong/25",
          )}
          style={{ left: centre(i) }}
        />
      ))}
      {at >= 0 ? (
        <span
          aria-hidden
          className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-md ring-1 ring-black/10 transition-[left] duration-150"
          style={{ left: centre(at), width: KNOB, height: KNOB }}
        />
      ) : null}
      <input
        type="range"
        min={0}
        max={steps.length - 1}
        step={1}
        value={at >= 0 ? at : 0}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={at >= 0 ? (valueText?.(steps[at]!) ?? steps[at]) : undefined}
        onChange={(e) => {
          const next = steps[Number(e.target.value)];
          chose.current = true;
          if (next !== undefined && next !== value) onChange(next);
        }}
        // With no knob, a press on the first step changes nothing in the input: it still chooses that step.
        onClick={() => {
          if (!chose.current && at < 0 && steps[0] !== undefined) onChange(steps[0]);
          chose.current = false;
        }}
        className="peer absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-wait"
      />
      <span aria-hidden className="rounded-pill peer-focus-visible:ring-accent/50 pointer-events-none absolute inset-0 peer-focus-visible:ring-2" />
    </span>
  );
}
