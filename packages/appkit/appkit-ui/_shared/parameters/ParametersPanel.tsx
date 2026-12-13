"use client";

// ParametersPanel — the ONE editor-agnostic parameter editor. Renders a document's numeric PARAMETERS —
// an op graph's numeric inputs (@commandagi/document/graph `inputs.ts`) or a 3D document's parameters
// (@commandagi/3d-core `parameters.ts`) — as a compact list of numeric inputs. Editing a value calls `onChange(name, value)`; the host commits it
// (which reshapes the model on the next rebuild). Portable Tailwind (no editor-scoped CSS), so 3D, Draw,
// Video, Music, EDA, … all mount the SAME component. Returns null when there are no parameters, so an
// editor can mount it unconditionally.

import type { ReactNode } from "react";
import { cn } from "@commandagi/ui";
import { useTranslations } from "../../messages";

/** One numeric parameter as the panel shows it — a graph's numeric input, or a 3D document's parameter. */
export interface PanelParameter {
  name: string;
  value: number;
  unit?: string;
  comment?: string;
  min?: number;
  max?: number;
  step?: number;
}

export function ParametersPanel({
  params,
  onChange,
  title,
  className,
  frame,
}: {
  params: PanelParameter[];
  onChange: (name: string, value: number) => void;
  /** Overrides the panel heading. Undefined = the kit's own translated "Parameters". */
  title?: string;
  /** With `frame`, the rows' class; without, the panel's. */
  className?: string;
  /**
   * The editor's own section round the rows, given the heading: its title, its inset and its collapse (the 3D
   * inspector's `<Section>`). Absent: the panel draws its heading above the rows.
   */
  frame?: (heading: string, rows: ReactNode) => ReactNode;
}) {
  const t = useTranslations("editors.kit.params");
  // Hooks first: an early `return null` above `useTranslations` would break the hook order the moment a
  // document gains its first parameter.
  const heading = title ?? t("title");
  if (params.length === 0) return null;

  const rows = (
    <div className={cn("grid gap-1.5", frame && className)}>
      {params.map((p) => (
        <label
          key={p.name}
          title={p.comment || undefined}
          className="grid grid-cols-[1fr_88px] items-center gap-2"
        >
          <span className="text-text-soft min-w-0 truncate text-xs">
            {paramLabel(p)}
            {p.unit ? <span className="text-muted"> ({p.unit})</span> : null}
          </span>
          <input
            type="number"
            aria-label={paramLabel(p)}
            className="border-line bg-panel-2 text-text focus:border-accent w-full rounded-md border px-2 py-1 text-xs outline-none"
            value={p.value}
            step={p.step ?? "any"}
            min={p.min}
            max={p.max}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (Number.isFinite(v)) onChange(p.name, v);
            }}
          />
        </label>
      ))}
    </div>
  );
  if (frame) return <>{frame(heading, rows)}</>;
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {heading && (
        <div className="text-muted px-0.5 text-[10px] font-semibold uppercase tracking-wider">
          {heading}
        </div>
      )}
      {rows}
    </div>
  );
}

/** A parameter's display name: strip a `ns/` namespace prefix from merged sub-document params for the UI. */
function paramLabel(p: PanelParameter): string {
  const slash = p.name.lastIndexOf("/");
  return slash >= 0 ? p.name.slice(slash + 1) : p.name;
}
