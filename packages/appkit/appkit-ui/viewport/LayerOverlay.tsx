"use client";

/**
 * WHAT AM I LOOKING AT, AND CAN I SEE INSIDE IT — the one thing allowed to float over a viewport.
 *
 * A single small button pinned to the viewport's bottom-left. Pressed, it opens a list of what the
 * document declares — copper layers, bodies, structures, semantic groups — each a tick you can turn
 * off, plus whatever extra toggles the editor adds under a rule (a cross-section, a ratsnest).
 *
 * ## Why this shape, and why over the viewport rather than in a dock
 *
 * A dock is the right home for a panel you WORK in. Visibility is not that: it is a thing you flick
 * while looking at the model, several times a minute, and the answer is only meaningful next to the
 * picture. Putting it in the right dock costs the dock's width on every surface that has one and is
 * unreachable in a `3x3` cell, where each pane needs its own answer. So it lives on the pane.
 *
 * It is deliberately ONE affordance, closed by default, collapsing to a single 20px-tall button — the
 * shape `docs/product/EXPERIMENT_STUDIOS.md` allows ("nothing floats over a viewport except the pill").
 * The failure it replaces is the opposite: a generated panel of nineteen controls in five groups, or
 * four translucent plates stacked over the thing the user opened the app to look at.
 *
 * ## Three things that look like details and are not
 *
 * 1. **The column is full height, and the popover is its flex child.** A popover sized only by its own
 *    `max-height` has its TOP silently cut off inside a small pane, because the pane clips overflow.
 *    Being a flex child of something exactly as tall as the pane, with `min-h-0`, makes it shrink and
 *    scroll instead.
 * 2. **A real backdrop element, not a document listener.** The canvas underneath captures the pointer
 *    for its own orbit and drag gestures, and one of those must never double as "dismiss the menu".
 * 3. **The list is HIDDEN-set driven, and the caller reads it at click time.** A list of what is hidden
 *    (rather than of what is shown) is what makes a document that gains a layer DRAW it. And two ticks
 *    in one tick both computing their patch from the same render-time snapshot is a real bug with a
 *    real symptom — switching five things off leaves exactly one off — so `onToggle` hands back only
 *    the id, and the caller must read the live set from whatever owns it.
 */

import { useEffect, useState, type ReactNode } from "react";
import { Icons, cn } from "@commandagi/ui";
import { useTranslations } from "../messages";

export type LayerItem = {
  id: string;
  label: string;
  /** A swatch drawn before the label — a PCB layer's colour, a group's tint. */
  color?: string;
  /** Right-aligned count/meta (a layer's object count). Never a control. */
  meta?: string;
  hint?: string;
};

export type LayerGroup = {
  id: string;
  /** Section heading. Omit for the leading group, whose heading would just repeat the button. */
  label?: string;
  items: readonly LayerItem[];
};

export function LayerOverlay({
  groups,
  isHidden,
  onToggle,
  onSetAll,
  extras,
  label,
  className,
}: {
  groups: readonly LayerGroup[];
  /** Read from the live authority, never from a copy the caller snapshotted for this render. */
  isHidden: (id: string) => boolean;
  onToggle: (id: string) => void;
  /** Show-all / hide-all. Omit to leave the two buttons out — worth it above ~8 items (a board's
   *  stackup has thirty), pointless below. */
  onSetAll?: (hidden: boolean) => void;
  /** Editor-specific toggles under a rule — a cross-section, a ratsnest, footprints. */
  extras?: ReactNode;
  /** The button's word. Defaults to "layers"; the 3D editor says "bodies", a brain atlas "structures". */
  label?: string;
  className?: string;
}) {
  const t = useTranslations("editors.kit.viewport");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const total = groups.reduce((n, g) => n + g.items.length, 0);
  const word = label ?? t("layers");

  return (
    <>
      {/* Detail 2 — a real element, so the canvas's own pointer capture can never dismiss the menu. */}
      {open && (
        <div
          aria-hidden
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-40 cursor-default"
        />
      )}
      {/* Detail 1 — the full-height column that BOUNDS the popover. `pointer-events-none` so the empty
          space above the button is not an invisible sheet over the viewport; restored on the children. */}
      <div
        className={cn(
          "pointer-events-none absolute inset-2 z-40 flex flex-col items-start justify-end gap-1",
          className,
        )}
      >
        {open && (
          <div
            role="group"
            aria-label={word}
            className="border-line bg-glass-raise shadow-pop pointer-events-auto flex min-h-0 w-56 max-w-full flex-col overflow-hidden rounded-xl border backdrop-blur"
          >
            {onSetAll && total > 0 && (
              <div className="border-line flex shrink-0 items-center gap-1 border-b px-1.5 py-1">
                <span className="text-muted flex-1 text-[10px] uppercase tracking-wide">
                  {t("layerCount", { count: total })}
                </span>
                <button
                  type="button"
                  onClick={() => onSetAll(false)}
                  className="text-text-soft hover:text-text-strong rounded px-1.5 py-0.5 text-[11px] transition"
                >
                  {t("showAll")}
                </button>
                <button
                  type="button"
                  onClick={() => onSetAll(true)}
                  className="text-text-soft hover:text-text-strong rounded px-1.5 py-0.5 text-[11px] transition"
                >
                  {t("hideAll")}
                </button>
              </div>
            )}
            <div className="cagi-scroll min-h-0 flex-1 overflow-y-auto py-1">
              {groups.map((g, gi) => (
                <div key={g.id}>
                  {g.label && (
                    <div
                      className={cn(
                        "text-muted px-2.5 pb-0.5 text-[10px] uppercase tracking-wide",
                        gi > 0 && "border-line mt-1 border-t pt-1.5",
                      )}
                    >
                      {g.label}
                    </div>
                  )}
                  {g.items.map((item) => {
                    const on = !isHidden(item.id);
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="checkbox"
                        aria-checked={on}
                        title={item.hint}
                        onClick={() => onToggle(item.id)}
                        className={cn(
                          "flex w-full items-center gap-2 px-2.5 py-[5px] text-left text-[12px] transition-colors",
                          on ? "text-text-strong" : "text-muted",
                        )}
                      >
                        <span className="grid h-3.5 w-3.5 shrink-0 place-items-center">
                          {on ? <Icons.Check className="h-3 w-3" /> : null}
                        </span>
                        {item.color && (
                          <span
                            aria-hidden
                            className="border-line h-2.5 w-2.5 shrink-0 rounded-[3px] border"
                            style={{ background: item.color, opacity: on ? 1 : 0.35 }}
                          />
                        )}
                        <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        {item.meta && (
                          <span className="text-muted shrink-0 text-[10px] tabular-nums">
                            {item.meta}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              ))}
              {total === 0 && !extras && (
                <p className="text-muted px-2.5 py-3 text-[11px]">{t("noLayers")}</p>
              )}
              {extras && <div className="border-line mt-1 border-t pt-1">{extras}</div>}
            </div>
          </div>
        )}

        <button
          type="button"
          aria-haspopup="true"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="border-line bg-glass-raise text-text-soft hover:text-text-strong pointer-events-auto inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] backdrop-blur transition"
        >
          <Icons.Layers className="h-3.5 w-3.5" />
          <span>{word}</span>
        </button>
      </div>
    </>
  );
}

/**
 * One extra toggle for {@link LayerOverlay}'s `extras` slot, drawn exactly like a layer row so the two
 * halves of the popover read as one list.
 */
export function LayerToggle({
  on,
  label,
  hint,
  onToggle,
}: {
  on: boolean;
  label: string;
  hint?: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={on}
      title={hint}
      onClick={onToggle}
      className={cn(
        "flex w-full items-center gap-2 px-2.5 py-[5px] text-left text-[12px] transition-colors",
        on ? "text-text-strong" : "text-muted",
      )}
    >
      <span className="grid h-3.5 w-3.5 shrink-0 place-items-center">
        {on ? <Icons.Check className="h-3 w-3" /> : null}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}
