"use client";

/**
 * THE DERIVED-OVERLAY PANEL — the reader's half of viewer surfaces (c) and (d).
 *
 * Presentational and producer-agnostic: it renders `DerivedRead`s and hands back which producers are
 * visible. It computes nothing, owns no layer, and holds no document, so the SAME panel sits beside
 * the routing crosshairs the EDA app publishes (`@commandagi/app-eda/model/ratsnest`) and the
 * simulation heatmap a solve publishes. That is the point of W11 having one mechanism.
 *
 * ── WHY A STALE PRODUCER IS SHOWN AND NOT HIDDEN ────────────────────────────────────────────────────
 *
 * `DerivedRead` has two branches and this panel renders both. A `stale` producer keeps a row saying
 * WHAT MOVED, because "the overlay silently vanished" and "there is nothing to warn about" look
 * identical on screen and only one of them is true — the same reason `DerivedAnnotationLayer.read`
 * leaves a tombstone instead of deleting the entry.
 *
 * ── AND WHY THE FOOTER SENTENCE IS NOT DECORATION ───────────────────────────────────────────────────
 *
 * A user who believes an overlay is part of their document will read a missing one as data loss and a
 * present one as a saved record. Neither is true and the panel says so once, in the place the overlays
 * are listed.
 */

import { useMemo } from "react";
import {
  derivedTrust,
  derivedWarnings,
  type DerivedRead,
  type DerivedTrust,
} from "@commandagi/3d-core/derived-annotations";
import { useTranslations } from "../../messages";
import { Section } from "./Section";

export interface DerivedOverlayPanelProps {
  /** Every producer this session has something to say about — `layer.readAll(doc)`. */
  reads: readonly DerivedRead[];
  /**
   * Producer ids currently drawn. Absent means "all of them".
   *
   * `onToggle` is what decides whether the control EXISTS: a host that does not hide producers gets no
   * checkbox at all, rather than one it can never operate. It rendered a permanently `disabled`
   * checkbox before, on both hosts, which reads as "this overlay can be turned off and something is
   * stopping you" — a control that lies about what the surface can do.
   */
  visible?: readonly string[];
  onToggle?: (producerId: string, next: boolean) => void;
  /**
   * Forget a dead producer — the ONLY way a staleness notice stops being reported.
   *
   * There is deliberately no "recompute" here. Recomputing means re-running the producer, which needs
   * the producer's inputs (a schematic, a solve) that this panel does not have and must not pretend
   * to; a button that looked like it re-ran a solve and only cleared a row would be worse than none.
   * Absent hides the control.
   */
  onDismiss?: (producerId: string) => void;
}

/** The worst trust among a producer's annotations — a badge that averages would hide the bad one. */
function worstTrust(read: Extract<DerivedRead, { status: "fresh" }>): DerivedTrust {
  const rank: Record<DerivedTrust, number> = { trusted: 0, degraded: 1, unreliable: 2 };
  let worst: DerivedTrust = "trusted";
  for (const ann of read.annotations) {
    const t = derivedTrust(ann);
    if (rank[t] > rank[worst]) worst = t;
  }
  return worst;
}

/** Which of a delta's fields actually moved, as key suffixes the catalog names. */
export function movedFields(read: Extract<DerivedRead, { status: "stale" }>): string[] {
  const d = read.changed;
  const out: string[] = [];
  if (d.added.length) out.push("added");
  if (d.removed.length) out.push("removed");
  if (d.changed.length) out.push("changed");
  if (d.planes.length) out.push("planes");
  if (d.parameters.length) out.push("parameters");
  if (d.document.length) out.push("document");
  return out;
}

export function DerivedOverlayPanel({
  reads,
  visible,
  onToggle,
  onDismiss,
}: DerivedOverlayPanelProps) {
  const t = useTranslations("editors.3d-design.derivedOverlayPanel");
  const shown = useMemo(() => (visible ? new Set(visible) : null), [visible]);

  return (
    <Section id="derived-overlays" title={t("title")} defaultOpen bodyClassName="section-body">
      {reads.length === 0 ? (
        <p className="muted">{t("empty")}</p>
      ) : (
        <ul className="derived-overlay-list">
          {reads.map((read) => {
            const id = read.producer.id;
            const on = !shown || shown.has(id);
            if (read.status === "stale") {
              const moved = movedFields(read);
              return (
                <li key={id} className="derived-overlay-row is-stale">
                  <span className="derived-overlay-name">{read.producer.label}</span>
                  <span className="derived-overlay-badge badge-stale">{t("stale")}</span>
                  <span className="derived-overlay-detail">
                    {moved.map((field) => t(`moved.${field}`)).join(", ")}
                  </span>
                  {onDismiss && (
                    <button className="btn xs" onClick={() => onDismiss(id)}>
                      {t("dismiss")}
                    </button>
                  )}
                </li>
              );
            }
            const trust = worstTrust(read);
            const firstWarning = read.annotations
              .flatMap((a) => derivedWarnings(a))
              .find((w) => !!w);
            return (
              <li key={id} className={`derived-overlay-row trust-${trust}`}>
                {onToggle ? (
                  <label className="derived-overlay-name">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={(e) => onToggle(id, e.target.checked)}
                    />
                    {read.producer.label}
                  </label>
                ) : (
                  <span className="derived-overlay-name">{read.producer.label}</span>
                )}
                <span className={`derived-overlay-badge badge-${trust}`}>
                  {t(`trust.${trust}`)}
                </span>
                <span className="derived-overlay-detail">
                  {t("marks", { count: read.annotations.length })}
                  {firstWarning ? ` · ${firstWarning}` : ""}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <p className="muted derived-overlay-note">{t("neverSaved")}</p>
    </Section>
  );
}

export default DerivedOverlayPanel;
