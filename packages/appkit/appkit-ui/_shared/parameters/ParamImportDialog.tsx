"use client";

// ParamImportDialog — the ONE editor-agnostic "import with parameters" dialog. When an editor imports a
// PARAMETRIC document of its kind (a `.3d.tsx` primitive, another `.draw.tsx`, a `.vid.tsx` clip, …), this exposes
// every numeric input as an editable field; on Insert it hands back the chosen values (keyed by input
// name) so the caller can `mergeSubGraph(host, sub, { values })` (or 3D's feature merge) and drop the
// reshaped content in. Portable Tailwind (no editor-scoped CSS) so every editor uses the same dialog. See
// @commandagi/document/graph `inputs.ts` / `instance.ts`.

import { useState } from "react";
import type { PanelParameter } from "./ParametersPanel";
import { Button } from "@commandagi/ui";
import { useTranslations } from "../../messages";

export function ParamImportDialog({
  title,
  params,
  onInsert,
  onCancel,
}: {
  title: string;
  params: PanelParameter[];
  /** Chosen values keyed by parameter name (every parameter present; unedited → its current value). */
  onInsert: (overrides: Record<string, number>) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("editors.kit.params");
  // String state per field (so a half-typed "-" / "." doesn't clobber the input); parsed on Insert,
  // falling back to the parameter's current value when left un-parseable.
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(params.map((p) => [p.name, String(p.value)])),
  );

  const confirm = () => {
    const overrides: Record<string, number> = {};
    for (const p of params) {
      const n = Number(values[p.name]);
      overrides[p.name] = Number.isFinite(n) ? n : p.value;
    }
    onInsert(overrides);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onCancel}
    >
      <div
        className="border-line bg-panel flex max-h-[80vh] w-full max-w-sm flex-col gap-3 overflow-hidden rounded-xl border p-4 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-text text-sm font-semibold">{title}</div>
        {params.length === 0 ? (
          <div className="text-muted text-xs">{t("none")}</div>
        ) : (
          <div className="cagi-scroll grid gap-2 overflow-y-auto pr-0.5">
            {params.map((p) => (
              <label
                key={p.name}
                className="grid grid-cols-[1fr_96px] items-center gap-2"
                title={p.comment || p.name}
              >
                <span className="text-text-soft min-w-0 truncate text-xs">
                  {paramLabel(p)}
                  {p.unit ? <span className="text-muted"> ({p.unit})</span> : null}
                </span>
                <input
                  type="number"
                  className="border-line bg-panel-2 text-text focus:border-accent w-full rounded-md border px-2 py-1 text-xs outline-none"
                  value={values[p.name] ?? ""}
                  step={p.step ?? "any"}
                  min={p.min}
                  max={p.max}
                  autoFocus={params[0]?.name === p.name}
                  onChange={(e) => setValues((v) => ({ ...v, [p.name]: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") confirm();
                    if (e.key === "Escape") onCancel();
                  }}
                />
              </label>
            ))}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {t("cancel")}
          </Button>
          <Button size="sm" onClick={confirm}>
            {t("insert")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Strip a `ns/` namespace prefix (present on merged sub-document params) for the label. */
function paramLabel(p: PanelParameter): string {
  const slash = p.name.lastIndexOf("/");
  return slash >= 0 ? p.name.slice(slash + 1) : p.name;
}
