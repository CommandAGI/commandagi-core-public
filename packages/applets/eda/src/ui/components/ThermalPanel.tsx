"use client";

/**
 * (d) — WHAT THE THERMAL RUN FOUND, IN WORDS, BESIDE THE FIELD IT DREW.
 *
 * The legend is `overlayLegend`'s, which derives its range from the SAMPLES and its trust from the
 * same single derivation the annotation's own severity is floored by — so the picture, the badge and
 * the legend cannot disagree. Nothing here recomputes any of it.
 *
 * ── WHY THE REFUSAL IS THE FIRST THING ──────────────────────────────────────────────────────────────
 *
 * A surface that rendered an empty board would be saying "no heat" about a board nobody has solved,
 * which is the same picture as a cool one and only one of them is true. So the refusal is rendered, in
 * its own words, above everything else — and when it is a PRECONDITION refusal the failing CLAUSE is
 * named beside it, because that clause is the thing a reader goes and fixes.
 *
 * ── AND WHY THE METHOD IS NAMED ─────────────────────────────────────────────────────────────────────
 *
 * A temperature field over a board can come from two places now: the volumetric solve, or the planar
 * extraction stack that a laminated board's precondition earns (`model/thermal-method.ts`). They are
 * different claims about the same picture — only one of them has the copper's own Joule term in it —
 * so which one answered is stated rather than left to be inferred from the shape of the plot.
 */

import type { ThermalView } from "../lib/thermal-view";
import { useTranslations } from "../../messages";

export interface ThermalPanelProps {
  view: ThermalView;
}

export default function ThermalPanel({ view }: ThermalPanelProps) {
  const t = useTranslations("editors.eda.thermal");
  if (view.refusal === null && view.legend === null) return null;
  return (
    <div className="eda-thermal-panel" aria-live="polite">
      {view.route !== "none" && (
        <div className="eda-thermal-method">{t(`method.${view.route}`)}</div>
      )}
      {view.refusal && (
        <p className="eda-thermal-refusal">
          {t("refused")} {view.refusal}
        </p>
      )}
      {view.clause && <p className="eda-thermal-clause">{t("clause", { clause: view.clause })}</p>}
      {view.legend && (
        <>
          <div className="eda-thermal-title">
            {view.legend.title}
            <span className={`eda-thermal-trust is-${view.legend.trust}`}>
              {t(`trust.${view.legend.trust}`)}
            </span>
          </div>
          <div className="eda-thermal-range">
            {t("range", { min: view.legend.min.toFixed(2), max: view.legend.max.toFixed(2) })}
          </div>
          <div className="eda-thermal-power">
            {t("applied", { watts: view.appliedW.toFixed(3) })}
          </div>
          {view.legend.note && <div className="eda-thermal-note">{view.legend.note}</div>}
          <ul className="eda-thermal-warnings">
            {view.legend.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
            {view.unplaced.map((device) => (
              <li key={device.ref}>
                {t("unplaced", { ref: device.ref, watts: device.watts.toFixed(3) })}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
