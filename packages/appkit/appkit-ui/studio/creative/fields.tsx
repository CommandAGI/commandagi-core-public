"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@commandagi/ui";
import { useTranslations } from "../../messages";

/** The decimals a number shows: `precision`, else as many as `step` has. */
const placesOf = (precision: number | undefined, step: number) => precision ?? (Number.isInteger(step) ? 0 : Math.min(4, String(step).split(".")[1]?.length ?? 2));

/** How a number shows: fixed decimals from `precision`, else from `step`. */
export function formatNumber(value: number, { precision, step = 1 }: { precision?: number; step?: number } = {}): string {
  const places = placesOf(precision, step);
  return Number.isFinite(value) ? value.toFixed(places).replace(/^-0(\.0+)?$/, "0$1") : "";
}

/**
 * What one pixel of a scrub moves (before Shift ×10 and Alt ×0.1): about a hundredth of the value the scrub started
 * from, as 1, 2 or 5 of its decade; no finer than the field shows, no coarser than its step, and at most a two-hundredth
 * of its range when it has both bounds. A step a pixel drove a 2.1 mm fillet to 0 in 15 pixels (2026-11-22).
 */
export function scrubStep(start: number, { step, precision, min, max }: { step: number; precision?: number; min?: number; max?: number }): number {
  const fine = 10 ** -placesOf(precision, step);
  let per = start !== 0 && Number.isFinite(start) ? Math.abs(start) / 100 : step / 10;
  if (min !== undefined && max !== undefined && max > min) per = Math.min(per, (max - min) / 200);
  const decade = 10 ** Math.floor(Math.log10(per));
  const nice = [5, 2, 1].map((m) => m * decade).find((x) => x <= per * (1 + 1e-9)) ?? decade;
  return Math.min(step, Math.max(fine, nice));
}

const clamp = (v: number, min = -Infinity, max = Infinity) => Math.min(max, Math.max(min, v));

/** The step a key or a scrub pixel moves: Shift ×10, Alt ×0.1. */
const stepFor = (e: { shiftKey: boolean; altKey: boolean }, step: number) => step * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1);

/**
 * A number field: monospace, right-aligned, with its unit after it. Drag on the field (or on the label given as
 * `scrubTarget`) to scrub, arrows to step (Shift ×10, Alt ×0.1), type and Enter to set, Escape to go back.
 * `onChange` fires while scrubbing; `onCommit` once when the change ends (one history step).
 */
export function NumberField({
  value,
  onChange,
  onCommit,
  min,
  max,
  step = 1,
  precision,
  unit,
  label,
  disabled,
  width = 56,
  className,
  typedBounds = "clamp",
  minOpen = false,
  maxOpen = false,
  "aria-label": ariaLabel,
}: {
  value: number;
  onChange: (v: number) => void;
  onCommit?: (v: number) => void;
  min?: number;
  max?: number;
  /** "report": a typed value past `min` or `max` is given as typed, for a form that says why it does not fit. */
  typedBounds?: "clamp" | "report";
  /** `min` (`max`) is exclusive: a scrub stops one shown digit inside it, where the value still fits. */
  minOpen?: boolean;
  maxOpen?: boolean;
  step?: number;
  precision?: number;
  unit?: string;
  /** A visible label that scrubs too ("X", "W"). */
  label?: ReactNode;
  disabled?: boolean;
  /** The box's width: pixels, or a CSS length ("100%": the field fills its row's value column). */
  width?: number | string;
  className?: string;
  "aria-label"?: string;
}) {
  const t = useTranslations("editors.kit.creative");
  const shown = formatNumber(value, { precision, step });
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const drag = useRef<{ x: number; start: number; moved: boolean; id: number; last: number; per: number } | null>(null);
  // The bound a scrub stopped at, said beside the field until the next scrub or key.
  const [limit, setLimit] = useState<{ at: "min" | "max"; value: number } | null>(null);
  const fine = 10 ** -placesOf(precision, step);
  const low = min === undefined ? undefined : minOpen ? min + fine : min;
  const high = max === undefined ? undefined : maxOpen ? max - fine : max;
  const set = (v: number, commit: boolean, bounded = true) => {
    const rounded = Number(formatNumber(v, { precision, step }));
    const next = bounded ? clamp(rounded, min, max) : rounded;
    onChange(next);
    if (commit) onCommit?.(next);
  };
  const commitDraft = () => {
    if (draft === null) return;
    const parsed = parseFloat(draft.replace(",", "."));
    setDraft(null);
    if (Number.isFinite(parsed) && parsed !== value) set(parsed, true, typedBounds === "clamp");
  };

  const scrubProps = disabled
    ? {}
    : {
        onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
          if (e.button !== 0 || document.activeElement === input.current) return;
          drag.current = { x: e.clientX, start: value, moved: false, id: e.pointerId, last: value, per: scrubStep(value, { step, precision, min, max }) };
          setLimit(null);
          e.currentTarget.setPointerCapture(e.pointerId);
          e.preventDefault();
        },
        onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          const dx = e.clientX - d.x;
          if (!d.moved && Math.abs(dx) < 3) return;
          d.moved = true;
          const free = Number(formatNumber(d.start + dx * stepFor(e, d.per), { precision, step }));
          const next = Number(formatNumber(clamp(free, low, high), { precision, step }));
          setLimit(free < next ? { at: "min", value: next } : free > next ? { at: "max", value: next } : null);
          if (next !== d.last) (d.last = next, onChange(next));
        },
        onPointerUp: (e: React.PointerEvent<HTMLElement>) => {
          const d = drag.current;
          if (!d || d.id !== e.pointerId) return;
          drag.current = null;
          if (d.moved) onCommit?.(d.last);
          else {
            input.current?.focus();
            input.current?.select();
          }
        },
      };

  return (
    <span data-field-box="" className={cn("inline-flex min-w-0 items-center gap-1", className)}>
      {label !== undefined && (
        <span {...scrubProps} className={cn("text-muted shrink-0 select-none text-[11px]", !disabled && "cursor-ew-resize")}>
          {label}
        </span>
      )}
      <span
        data-field-frame=""
        className={cn(
          // Naked (owner, 2026-11-21): one line under the value, stronger under the pointer, the accent and twice as
          // thick with the caret in it; no box, no fill, no corners, no inset at the sides.
          "border-line-strong hover:border-text-soft focus-within:border-accent focus-within:shadow-[inset_0_-1px_0_var(--accent)] border-0 border-b bg-transparent inline-flex h-6 items-center",
          disabled && "opacity-50",
        )}
        style={{ width }}
      >
        <input
          ref={input}
          {...scrubProps}
          type="text"
          inputMode="decimal"
          role="spinbutton"
          aria-label={ariaLabel ?? (typeof label === "string" ? label : undefined)}
          aria-valuenow={value}
          aria-valuemin={min}
          aria-valuemax={max}
          title={t("scrub")}
          disabled={disabled}
          value={draft ?? shown}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            setLimit(null);
            if (e.key === "Enter") (e.preventDefault(), commitDraft(), input.current?.blur());
            else if (e.key === "Escape") (e.preventDefault(), setDraft(null), input.current?.blur());
            else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              setDraft(null);
              set(value + (e.key === "ArrowUp" ? 1 : -1) * stepFor(e, step), true);
            }
          }}
          className={cn(
            "text-text min-w-0 flex-1 border-0 bg-transparent p-0 text-right font-mono text-[11px] tabular-nums outline-none",
            !disabled && "cursor-ew-resize focus:cursor-text",
          )}
        />
        {unit && <span className="text-muted ml-0.5 shrink-0 font-mono text-[10px]">{unit}</span>}
      </span>
      {limit && (
        <span role="status" data-field-limit={limit.at} className="text-warn shrink-0 text-[10px]">
          {t(limit.at === "min" ? "scrubAtMin" : "scrubAtMax", { value: `${formatNumber(limit.value, { precision, step })}${unit ? ` ${unit}` : ""}` })}
        </span>
      )}
    </span>
  );
}

/**
 * A slider row (lightcraft, Lumetri): the label at the left, the value at the right (an editable number), the track
 * under both. A range that crosses zero fills from zero. Double-click the label to go back to `defaultValue`.
 */
export function SliderRow({
  label,
  value,
  onChange,
  onCommit,
  min,
  max,
  step = 1,
  precision,
  unit,
  defaultValue,
  disabled,
  track,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  onCommit?: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  precision?: number;
  unit?: string;
  defaultValue?: number;
  disabled?: boolean;
  /** A CSS background for the track (a temperature or hue gradient). */
  track?: string;
}) {
  const id = useId();
  const bar = useRef<HTMLDivElement | null>(null);
  const dragging = useRef<{ id: number; last: number } | null>(null);
  const frac = (v: number) => (clamp(v, min, max) - min) / (max - min || 1);
  const zero = min < 0 && max > 0 ? frac(0) : 0;
  const at = frac(value);
  const valueAt = (clientX: number) => {
    const r = bar.current!.getBoundingClientRect();
    return clamp(Number(formatNumber(min + ((clientX - r.left) / (r.width || 1)) * (max - min), { precision, step })), min, max);
  };
  return (
    <div className={cn("grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-0.5 py-1", disabled && "opacity-50")} data-slider-row={label}>
      <label
        htmlFor={id}
        className="text-text-soft truncate text-[11.5px]"
        onDoubleClick={() => defaultValue !== undefined && !disabled && (onChange(defaultValue), onCommit?.(defaultValue))}
      >
        {label}
      </label>
      <NumberField value={value} onChange={onChange} onCommit={onCommit} min={min} max={max} step={step} precision={precision} unit={unit} disabled={disabled} width={unit ? 60 : 52} aria-label={label} className="justify-self-end [&>span]:border-transparent" />
      <div
        ref={bar}
        id={id}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-disabled={disabled || undefined}
        className="focus-visible:ring-accent group relative col-span-2 h-3 cursor-pointer touch-none outline-none focus-visible:ring-1"
        onPointerDown={(e) => {
          if (disabled || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const v = valueAt(e.clientX);
          dragging.current = { id: e.pointerId, last: v };
          onChange(v);
        }}
        onPointerMove={(e) => {
          const d = dragging.current;
          if (!d || d.id !== e.pointerId) return;
          const v = valueAt(e.clientX);
          if (v !== d.last) (d.last = v, onChange(v));
        }}
        onPointerUp={(e) => {
          const d = dragging.current;
          if (!d || d.id !== e.pointerId) return;
          dragging.current = null;
          onCommit?.(d.last);
        }}
        onDoubleClick={() => defaultValue !== undefined && !disabled && (onChange(defaultValue), onCommit?.(defaultValue))}
        onKeyDown={(e) => {
          if (disabled) return;
          const dir = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
          if (dir) {
            e.preventDefault();
            const v = clamp(Number(formatNumber(value + dir * stepFor(e, step), { precision, step })), min, max);
            onChange(v);
            onCommit?.(v);
          } else if (e.key === "Home" || e.key === "End") {
            e.preventDefault();
            const v = e.key === "Home" ? min : max;
            onChange(v);
            onCommit?.(v);
          }
        }}
      >
        <span className="bg-line-strong absolute inset-x-0 top-1/2 h-[2px] -translate-y-1/2 rounded-full" style={track ? { background: track, height: 3 } : undefined} />
        {!track && <span className="bg-text-soft absolute top-1/2 h-[2px] -translate-y-1/2 rounded-full" style={{ left: `${Math.min(zero, at) * 100}%`, width: `${Math.abs(at - zero) * 100}%` }} />}
        <span
          aria-hidden
          className="border-text bg-panel group-hover:border-text-strong absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border"
          style={{ left: `${at * 100}%` }}
        />
      </div>
    </div>
  );
}

/**
 * A property: the label column, then a value column of fixed share (docs/regions.md § property rows). The fields in
 * the value column (a number, a select, a colour, an input) share it, so every field of a section has the same width
 * and the same right edge (tokens.css § property rows); a toggle or a segmented choice keeps its own width at the end.
 */
export function FieldRow({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("cagi-field-row grid min-h-7 grid-cols-[var(--rdock-cols,minmax(0,1fr)_minmax(0,48%))] items-center gap-2 py-0.5", className)}>
      <span className="text-text-soft truncate text-[11.5px]">{label}</span>
      <div className="cagi-field-value flex min-w-0 items-center justify-end gap-1.5">{children}</div>
    </div>
  );
}

/** A colour: the swatch opens the system picker, the hex is typed (monospace). */
export function ColorField({ value, onChange, label, className }: { value: string; onChange: (hex: string) => void; label: string; className?: string }) {
  const t = useTranslations("editors.kit.creative");
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => setDraft(null), [value]);
  const commit = () => {
    if (draft === null) return;
    const v = draft.trim().replace(/^#?/, "#");
    setDraft(null);
    if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v) && v.toLowerCase() !== value.toLowerCase()) onChange(v.toLowerCase());
  };
  return (
    <span data-field-box="" className={cn("border-line-strong hover:border-text-soft focus-within:border-accent focus-within:shadow-[inset_0_-1px_0_var(--accent)] border-0 border-b bg-transparent inline-flex h-6 items-center gap-1.5", className)}>
      <label className="border-line relative h-[18px] w-[18px] shrink-0 cursor-pointer rounded-[1px] border" style={{ background: value }} title={t("pickColor")}>
        <input type="color" aria-label={label} value={/^#[0-9a-f]{6}$/i.test(value) ? value : "#000000"} onChange={(e) => onChange(e.target.value)} className="sr-only" />
      </label>
      <input
        aria-label={label}
        value={draft ?? value.replace(/^#/, "").toUpperCase()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), commit())}
        spellCheck={false}
        className="text-text w-[52px] min-w-0 flex-1 border-0 bg-transparent p-0 font-mono text-[11px] uppercase outline-none"
      />
    </span>
  );
}

/** A choice from a short list: the system select, drawn quiet. */
export function SelectField<V extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: V;
  options: readonly { value: V; label: string }[];
  onChange: (v: V) => void;
  label: string;
  className?: string;
}) {
  return (
    <span data-field-box="" data-select-field="" className={cn("border-line-strong hover:border-text-soft focus-within:border-accent focus-within:shadow-[inset_0_-1px_0_var(--accent)] border-0 border-b bg-transparent relative inline-flex h-6 min-w-0 items-center", className)}>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value as V)}
        className="text-text h-full w-full min-w-0 cursor-pointer appearance-none border-0 bg-transparent py-0 pl-0 pr-5 text-[11.5px] outline-none"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <svg data-select-chevron="" aria-hidden width="10" height="10" viewBox="0 0 24 24" className="text-muted pointer-events-none absolute right-1.5" fill="none" stroke="currentColor" strokeWidth="2.5">
        <path d="m6 9 6 6 6-6" />
      </svg>
    </span>
  );
}

/** A row of segmented choices (alignment, a units switch): one pressed. */
export function SegmentedField<V extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: V;
  options: readonly { value: V; label: string; icon?: ReactNode }[];
  onChange: (v: V) => void;
  label: string;
}) {
  // One tab stop; the arrows move the choice (WAI-ARIA radio group).
  const group = useRef<HTMLSpanElement | null>(null);
  const current = Math.max(0, options.findIndex((o) => o.value === value));
  const step = (from: number, dir: number) => {
    const i = (from + dir + options.length) % options.length;
    onChange(options[i]!.value);
    group.current?.querySelectorAll<HTMLButtonElement>("[role=radio]")[i]?.focus();
  };
  return (
    <span ref={group} role="radiogroup" aria-label={label} className="border-line inline-flex h-6 overflow-hidden rounded-[4px] border">
      {options.map((o, i) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          aria-label={o.label}
          title={o.label}
          tabIndex={i === current ? 0 : -1}
          onKeyDown={(e) => {
            const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
            if (dir) (e.preventDefault(), step(i, dir));
          }}
          onClick={() => onChange(o.value)}
          className={cn(
            "border-line grid min-w-6 place-items-center border-l px-1.5 text-[11px] first:border-l-0",
            o.value === value ? "bg-accent-soft text-text-strong" : "text-text-soft hover:bg-panel-3",
          )}
        >
          {o.icon ?? o.label}
        </button>
      ))}
    </span>
  );
}

/**
 * A file from this computer (a library, a footprint): the chosen name in a field box, truncated, and a folder icon
 * that opens the system's chooser. The browser's own control ("Choose File · No file chosen") wraps in a dock and
 * cannot be styled; this keeps the property row one line. `name` is what the panel says it holds; else the name of
 * the last file chosen here.
 */
export function FileField({
  accept,
  label,
  onFile,
  name,
  disabled,
  className,
}: {
  accept?: string;
  label: string;
  onFile: (file: File) => void | Promise<void>;
  name?: string;
  disabled?: boolean;
  className?: string;
}) {
  const t = useTranslations("editors.kit.creative");
  const input = useRef<HTMLInputElement | null>(null);
  const [chosen, setChosen] = useState("");
  const shown = name || chosen;
  return (
    <span data-field-box="" className={cn("inline-flex h-6 w-full min-w-0 items-center gap-1", className)}>
      <span
        title={shown || undefined}
        className={cn(
          "border-line flex h-6 min-w-0 flex-1 items-center truncate rounded-sm border px-1.5 text-[11.5px]",
          shown ? "text-text" : "text-muted",
        )}
      >
        <span className="truncate">{shown || t("noFile")}</span>
      </span>
      <button
        type="button"
        aria-label={t("chooseFile", { name: label })}
        title={t("chooseFile", { name: label })}
        disabled={disabled}
        onClick={() => input.current?.click()}
        className="text-text-soft hover:bg-panel-3 hover:text-text-strong grid h-6 w-6 shrink-0 place-items-center rounded-sm disabled:opacity-40"
      >
        <svg aria-hidden width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" />
        </svg>
      </button>
      <input
        ref={input}
        type="file"
        accept={accept}
        aria-label={label}
        disabled={disabled}
        tabIndex={-1}
        className="sr-only"
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          setChosen(file.name);
          await onFile(file);
        }}
      />
    </span>
  );
}
