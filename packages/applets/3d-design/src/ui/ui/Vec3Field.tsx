"use client";
import { useEffect, useRef, useState } from "react";
import { fmtQuantity } from "@commandagi/appkit-ui/host";

/**
 * A VECTOR FIELD THAT TAKES ONE ROW (owner, 2026-11-21: "a vec3 picker component which pops open a vstack of 3 vec
 * number input entries to edit. like how blender had the color picker"). At rest the row shows the three values in one
 * compact field; a click opens a small popover under it with one number input per axis, stacked, the first focused.
 * Escape, Enter or a click outside closes it. Each edit commits at once, as the three inline inputs did.
 *
 * The axis inputs keep the names the inline ones had (`<label> x`), so a journey that typed into them still finds them
 * once it has opened the field (its button is named `<label>`).
 */
export function Vec3Field({
  label,
  value,
  onChange,
  step = 0.01,
  axes = ["x", "y", "z"],
  axisLabel = (axis) => `${label} ${axis}`,
  title,
  className = "field",
}: {
  label: string;
  value: readonly [number, number, number];
  onChange: (axis: number, value: string) => void;
  step?: number;
  axes?: readonly [string, string, string];
  /** An axis input's accessible name; `<label> x` unless the panel names its axes otherwise. */
  axisLabel?: (axis: string) => string;
  title?: string;
  /** The row's class: the inspector's `field`, or a panel's own row (`threed-dyn-row`). */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open]);

  return (
    <div className={`${className} threed-vec3`} ref={root} title={title}>
      <span>{label}</span>
      <button
        type="button"
        className="threed-vec3-value"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {value.map((v, i) => (
          <span key={axes[i]}>{fmtQuantity(v, "plain")}</span>
        ))}
      </button>
      {open && (
        <div
          className="threed-vec3-pop"
          role="dialog"
          aria-label={label}
          onKeyDown={(e) => {
            if (e.key === "Escape" || e.key === "Enter") {
              e.stopPropagation();
              setOpen(false);
            }
          }}
        >
          {axes.map((axis, index) => (
            <label key={axis} className="threed-vec3-axis">
              <span>{axis.toUpperCase()}</span>
              <input
                type="number"
                step={step}
                value={value[index]}
                aria-label={axisLabel(axis)}
                autoFocus={index === 0}
                onChange={(event) => onChange(index, event.target.value)}
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
