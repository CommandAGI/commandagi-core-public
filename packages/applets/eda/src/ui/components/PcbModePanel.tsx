"use client";

import { useMemo, useState } from "react";
import type { Id } from "@commandagi/3d-core/ids";
import { useTranslations } from "../../messages";
import type { PcbModeView } from "../lib/pcb-mode-view";

/**
 * W7's MODE, ON SCREEN — the four bands, what the mode could not hold, and the three numbers a
 * placement actually has.
 *
 * ── THE PANEL AND THE DRAG ARE ONE MECHANISM, TYPED AND POINTED AT ──────────────────────────────────
 *
 * This comment used to say that a 3D drag "is a work package of its own and is named as NOT DONE
 * rather than approximated", and it was the sentence that correctly named W7/W8 clause 3's one
 * remaining gap. That gap is closed: `ui/lib/pcb-drag.ts` builds the drag surface, `Viewport` reports
 * the gesture, and the commit goes through the SAME `setPlanarMateParams` these three fields do.
 *
 * One thing in the old sentence was wrong and is worth correcting rather than deleting. "A store this
 * embed's document is not in" is false — `ThreeDScene` pushes its `document` prop straight into
 * `useStore`. What is actually true is stronger and is why the gesture is a callback rather than a
 * store write: this embed re-derives that document from the `.kicad_pcb` on every keystroke, so a
 * store write would be overwritten by the next render. The document's OWNER is the only thing that
 * can persist a placement.
 *
 * So the numbers below are the typed door and the drag is the pointed one, onto one mechanism: these
 * three values ARE the mate parameters, every edit goes through `setPlanarMateParams`, and the result
 * is written back into the `.kicad_pcb` so the pads, the bodies and the routed traces follow on the
 * next projection. What the panel adds that a viewport cannot is the REFUSAL: a component whose
 * package cannot follow a drag is listed here by name, because a grab that silently did nothing is
 * the failure this arc exists to delete.
 */
export interface PcbModePanelProps {
  view: PcbModeView;
  /** Placement feature id → the reference designator a human knows it by ("R5", "C6"). */
  labelOf: ReadonlyMap<Id, string>;
  /** The mate parameters of every held component, read off the held document. */
  paramsOf: ReadonlyMap<Id, { u: number; v: number; rotationDeg: number; plane: Id }>;
  canEdit: boolean;
  /** Move ONE component. The surface turns this into a mate write and a board save. */
  onMove: (component: Id, params: { u: number; v: number; rotationDeg: number }) => void;
  /** Optimise every component held on this plane. */
  onAutoplace: (plane: Id) => void;
  /** How many held components the 3D viewport will let you drag. */
  draggable: number;
  /** Held components the viewport will NOT drag, each with the sentence saying why. */
  undraggable: readonly { component: Id; label: string; reason: string }[];
  /** What the last gesture said, success or refusal. */
  status: { kind: "ok" | "error"; message: string } | null;
}

export default function PcbModePanel({
  view,
  labelOf,
  paramsOf,
  canEdit,
  onMove,
  onAutoplace,
  draggable,
  undraggable,
  status,
}: PcbModePanelProps) {
  const t = useTranslations("editors.eda.board3d.pcbMode");
  const held = view.held;
  const [selected, setSelected] = useState<Id | null>(null);
  const current = selected && paramsOf.has(selected) ? selected : (held[0]?.component ?? null);
  const params = current ? paramsOf.get(current) : undefined;

  const sorted = useMemo(
    () =>
      [...held].sort((a, b) =>
        (labelOf.get(a.component) ?? a.component).localeCompare(
          labelOf.get(b.component) ?? b.component,
        ),
      ),
    [held, labelOf],
  );

  if (!view.doc && !view.refusal) return null;

  const write = (patch: Partial<{ u: number; v: number; rotationDeg: number }>) => {
    if (!current || !params) return;
    onMove(current, { u: params.u, v: params.v, rotationDeg: params.rotationDeg, ...patch });
  };

  return (
    <div className="eda-pcb-mode cagi-stage-safe-right">
      <div className="panel-h">{t("title")}</div>
      {view.refusal && <div className="eda-pcb-mode-refusal">{view.refusal}</div>}

      {/* CLAUSE 1 — the four bands, drawn as bands, from the document's own presentation groups. */}
      {view.bands.map((band) => (
        <div key={band.id} className="eda-pcb-mode-band">
          <span className="name">{band.name}</span>
          <span className="badge">{band.count}</span>
        </div>
      ))}

      <div className="muted">
        {t("counts", {
          held: held.length,
          bodies: view.bodyCount,
          mechanical: view.mechanical.length,
        })}
      </div>
      {view.unmovableBodyCount > 0 && (
        <div className="muted">{t("unmovable", { count: view.unmovableBodyCount })}</div>
      )}
      {/* CLAUSE 3 — the gesture, and the components it does not reach, by name. */}
      {draggable > 0 && <div className="muted">{t("drag.hint", { count: draggable })}</div>}
      {undraggable.map((entry) => (
        <div key={entry.component} className="eda-pcb-mode-skipped">
          {entry.label}: {entry.reason}
        </div>
      ))}
      {view.skipped.map((entry) => (
        <div key={entry.component} className="eda-pcb-mode-skipped">
          {labelOf.get(entry.component) ?? entry.component}: {entry.reason}
        </div>
      ))}

      {params && current && (
        <>
          <div className="panel-h">{t("placement.title")}</div>
          <select
            value={current}
            aria-label={t("placement.componentAriaLabel")}
            onChange={(event) => setSelected(event.target.value)}
          >
            {sorted.map((entry) => (
              <option key={entry.component} value={entry.component}>
                {labelOf.get(entry.component) ?? entry.component} · {entry.layer}
              </option>
            ))}
          </select>
          <label>
            <span>{t("placement.u")}</span>
            <input
              type="number"
              step="0.01"
              value={params.u}
              disabled={!canEdit}
              onChange={(event) => write({ u: Number(event.target.value) })}
            />
          </label>
          <label>
            <span>{t("placement.v")}</span>
            <input
              type="number"
              step="0.01"
              value={params.v}
              disabled={!canEdit}
              onChange={(event) => write({ v: Number(event.target.value) })}
            />
          </label>
          <label>
            <span>{t("placement.rotation")}</span>
            <input
              type="number"
              step="90"
              value={params.rotationDeg}
              disabled={!canEdit}
              onChange={(event) => write({ rotationDeg: Number(event.target.value) })}
            />
          </label>
          <button
            type="button"
            className="btn sm"
            disabled={!canEdit}
            title={t("autoplace.title")}
            onClick={() => onAutoplace(params.plane)}
          >
            {t("autoplace.label")}
          </button>
        </>
      )}
      {status && (
        <div
          className={status.kind === "error" ? "eda-pcb-mode-refusal" : "muted"}
          aria-live="polite"
        >
          {status.message}
        </div>
      )}
    </div>
  );
}
