"use client";

/**
 * (c) — WHAT THE RATSNEST FOUND, IN WORDS, BESIDE THE CROSSHAIRS IT DREW.
 *
 * ── WHY THIS COMPONENT HAD TO EXIST ─────────────────────────────────────────────────────────────────
 *
 * `ratsnestDiff` computes six named lists and, until this file, every one of them was thrown away:
 * `Board3D` read `refresh().diff` and discarded it, and `DerivedOverlayPanel` renders a producer
 * label, a trust badge and a mark count and nothing else. So a board with two placements claiming one
 * schematic part, a board whose copper joins two nets, and a fully routed board all rendered the same
 * row — and a board with NO pads at all rendered "Ratsnest · trusted · 0 marks", which is what a
 * finished board looks like. An empty overlay reading as "nothing to warn about" is the exact failure
 * the derived-annotation layer exists to prevent, arriving through the front door.
 *
 * ── AND WHY IT SAYS THINGS A CROSSHAIR CANNOT ───────────────────────────────────────────────────────
 *
 * A crosshair is drawn AT a pad. Three of the diff's findings have no pad to be drawn at:
 * `unrealised` (intent whose placement or terminal does not exist — there is nowhere to put a mark),
 * `undeclared` (a placement naming no schematic part), and `unbound` (copper that declares no binding,
 * which is why an IMPORTED board reads entirely unrouted). Those are exactly the states in which the
 * picture is least trustworthy, so they are the ones the picture cannot show.
 */

import type { RatsnestDiff } from "../../model/ratsnest";
import { useTranslations } from "../../messages";

export interface RatsnestPanelProps {
  /** The last diff computed, or `null` when the ratsnest could not be derived at all. */
  diff: RatsnestDiff | null;
  /**
   * Why no diff exists — a named refusal from `ratsnestDiff` / `padPoint` / the derived layer.
   *
   * Rendered rather than swallowed: `Board3D` caught these with a bare `catch {}` and returned an
   * empty overlay, so an ambiguous correspondence ("placements X and Y both declare that they realise
   * schematic part Z") looked identical to a clean board.
   */
  refusal: string | null;
  /** Footprints the projection could mint no pads for, and why. */
  padRefusals: readonly { footprint: string; reason: string }[];
  /**
   * Components PCB MODE could not hold on a layer plane, and why.
   *
   * Same family as `padRefusals` and shown beside them: both are "this board states something the
   * cross-section cannot place". A footprint on a copper layer the stackup does not declare, or on a
   * layer that earns no plane, is a real defect in the document — and until this line existed it
   * rendered identically to a clean board, which is the difference between "there are no components
   * on this board" and "your four components are all on a layer that does not exist".
   */
  unheld: readonly { component: string; reason: string }[];
}

/** One line, or nothing at all when the list is empty. Absence is not a row. */
function Line({ tone, children }: { tone: "bad" | "warn" | "muted"; children: React.ReactNode }) {
  return <li className={`eda-ratsnest-line is-${tone}`}>{children}</li>;
}

export default function RatsnestPanel({
  diff,
  refusal,
  padRefusals,
  unheld,
}: RatsnestPanelProps) {
  const t = useTranslations("editors.eda.ratsnest");
  const lines: React.ReactNode[] = [];

  if (refusal)
    lines.push(
      <Line key="refusal" tone="bad">
        {t("refused")} {refusal}
      </Line>,
    );

  for (const entry of padRefusals)
    lines.push(
      <Line key={`pad:${entry.footprint}`} tone="bad">
        {t("noPads", { footprint: entry.footprint })} {entry.reason}
      </Line>,
    );

  for (const entry of unheld)
    lines.push(
      <Line key={`unheld:${entry.component}`} tone="bad">
        {t("unheld", { component: entry.component })} {entry.reason}
      </Line>,
    );

  if (diff) {
    if (diff.airwires.length)
      lines.push(
        <Line key="airwires" tone="warn">
          {t("toRoute", { count: diff.airwires.length })}
        </Line>,
      );
    for (const short of diff.shorts)
      lines.push(
        <Line key={`short:${short.pads[0]}`} tone="bad">
          {t("short", { pads: short.pads.length, nets: short.nets.join(", ") })}
        </Line>,
      );
    for (const pin of diff.unrealised)
      lines.push(
        <Line key={`unrealised:${pin.net}:${pin.ref}:${pin.pin}`} tone="bad">
          {t("unrealised", { ref: pin.ref, pin: pin.pin, net: pin.net })} {pin.reason}
        </Line>,
      );
    if (diff.undeclared.length)
      lines.push(
        <Line key="undeclared" tone="bad">
          {t("undeclared", { count: diff.undeclared.length, ids: diff.undeclared.join(", ") })}
        </Line>,
      );
    if (diff.unbound.length)
      lines.push(
        <Line key="unbound" tone="warn">
          {t("unbound", { count: diff.unbound.length })}
        </Line>,
      );
    if (diff.unclaimed.length)
      lines.push(
        <Line key="unclaimed" tone="muted">
          {t("unclaimed", { count: diff.unclaimed.length })}
        </Line>,
      );
    if (diff.routedNets.length)
      lines.push(
        <Line key="routed" tone="muted">
          {t("routed", { count: diff.routedNets.length })}
        </Line>,
      );
    if (lines.length === 0)
      lines.push(
        <Line key="clean" tone="muted">
          {t("clean")}
        </Line>,
      );
  }

  if (lines.length === 0) return null;
  return (
    <div className="eda-ratsnest-panel" aria-live="polite">
      <ul>{lines}</ul>
    </div>
  );
}
