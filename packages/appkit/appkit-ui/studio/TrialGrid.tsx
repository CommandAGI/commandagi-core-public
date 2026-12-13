"use client";

/**
 * The **main content area** of every experiment studio: a scrolling grid of live views, one per visible
 * trial, with a toolbar over all of them (docs/product/EXPERIMENT_STUDIOS.md).
 *
 * Two rules this file exists to enforce.
 *
 * **Nothing floats over a viewport except the pill.** The three studios previously stacked four to five
 * translucent rounded panes on top of their 3D views — a name plate, an environment segmented control, a
 * status badge row, a legend, a help card, a temperature slider — each sitting on top of the thing the
 * user opened the app to look at. Every one resolves to the grid toolbar, the per-view pill, or the
 * caption strip BELOW the view. The caption strip is not a compromise: it keeps the per-trial readouts
 * permanently legible in aligned tabular figures, which a translucent overlay over moving geometry never
 * was.
 *
 * **A view gets the height it needs.** The grid SCROLLS; it never divides the visible area among however
 * many trials there are. That rule is not expressible in grid track keywords — measured live, `auto` rows
 * under `content-start items-start` still resolved to an even share of the scroller's height, because a
 * grid item that is a scroll container (which every tile is: rounded corners over a live canvas) offers
 * an `auto` track nothing to size to. So the geometry is ARITHMETIC now, in `@/lib/studioGrid`: one
 * ResizeObserver on the grid gives its width, and the layout hands CSS definite pixel row tracks and a
 * definite view height. A definite track cannot be redistributed. See that module for the measurements.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "../messages";
import { Icons, cn } from "@commandagi/ui";
import type { StudioDocument, StudioEntity, StudioEnv, StudioTrial } from "@commandagi/primitives";
import { visibleTrials } from "@commandagi/primitives";
import {
  STUDIO_CAPTION_H,
  studioGridLayout,
  studioGridStyle,
  type StudioGridLayout,
} from "@commandagi/appkit-ui/studio/grid";
import { tileDocument } from "./tileView";
import { effectiveEnv, type StudioDefinition } from "./types";

export function TrialGrid({
  doc,
  definition,
  selectedId,
  onSelect,
  onPick,
  onOpenView,
  entity,
  emptyAction,
}: {
  doc: StudioDocument;
  definition: StudioDefinition;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onPick: (entity: StudioEntity | null) => void;
  /** Open the View sheet scoped to ONE tile (the tile's own gear), not the whole experiment. */
  onOpenView: (trialId: string) => void;
  /** The one live selection, routed to whichever tile owns it. */
  entity: StudioEntity | null;
  emptyAction?: React.ReactNode;
}) {
  const t = useTranslations("editors.kit.studio.trialGrid");
  const shown = visibleTrials(doc);
  /**
   * Full screen is the MAIN CONTENT AREA, not the display. Taking over the whole monitor threw away the
   * trial list, the details pane and the toolbar — every piece of context that makes the enlarged view
   * mean something — to gain the few dozen pixels the app chrome occupies.
   */
  const [fullscreenId, setFullscreenId] = useState<string | null>(null);
  const fullscreen = fullscreenId ? (shown.find((tr) => tr.id === fullscreenId) ?? null) : null;

  // The grid's own width — not the viewport's. The grid is squeezed by the nav rail and the right dock,
  // and the media queries this replaced could see neither of them.
  // A CALLBACK ref, because the grid element comes and goes with the empty / hidden / full-screen
  // branches below and a plain ref would leave the observer watching a detached node.
  const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    if (!gridEl) return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? 0;
      if (next > 0) setWidth(next);
    });
    observer.observe(gridEl);
    return () => observer.disconnect();
  }, [gridEl]);

  if (!doc.trials.length) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-8">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-text-strong text-sm font-medium">{t("nothingToObserveYet")}</p>
          <p className="text-muted mx-auto mt-1 max-w-sm text-xs leading-relaxed">
            {t("experimentHoldsTrials", {
              plural: definition.trialNoun.plural,
              singular: definition.trialNoun.singular,
            })}
          </p>
          {emptyAction && (
            <div className="mt-6 flex flex-wrap justify-center gap-1.5">{emptyAction}</div>
          )}
        </div>
      </div>
    );
  }

  if (!shown.length) {
    return (
      <div className="grid min-h-0 flex-1 place-items-center px-6 text-center">
        <p className="text-muted max-w-xs text-xs leading-relaxed">
          {t("everyTrialHidden", { noun: definition.trialNoun.singular })}
        </p>
      </div>
    );
  }

  if (fullscreen) {
    return (
      <div className="min-h-0 flex-1 p-2">
        <TrialTile
          key={fullscreen.id}
          trial={fullscreen}
          doc={doc}
          definition={definition}
          selected={fullscreen.id === selectedId}
          onSelect={() => onSelect(fullscreen.id)}
          onPick={onPick}
          onOpenView={() => onOpenView(fullscreen.id)}
          entity={entity}
          layout={null}
          fullscreen
          onToggleFullscreen={() => setFullscreenId(null)}
        />
      </div>
    );
  }

  const layout =
    width === null
      ? null
      : studioGridLayout({ width, columns: doc.view.columns, count: shown.length });

  return (
    // The SCROLLER and the grid are separate boxes: the scroller owns the overflow and the padding, the
    // grid owns the tracks. Its width is then the tracks' width with nothing subtracted, and a stable
    // scrollbar gutter keeps that width from moving when the scrollbar appears — which would otherwise
    // resize every tile, change the content height, and possibly remove the scrollbar again.
    <div
      className="min-h-0 flex-1 overflow-y-auto p-2"
      style={{ scrollbarGutter: "stable" }}
    >
      <div
        ref={setGridEl}
        className="grid content-start gap-2"
        style={layout ? studioGridStyle(layout) : undefined}
      >
        {layout &&
          shown.map((trial) => (
            <TrialTile
              key={trial.id}
              trial={trial}
              doc={doc}
              definition={definition}
              selected={trial.id === selectedId}
              onSelect={() => onSelect(trial.id)}
              onPick={onPick}
              onOpenView={() => onOpenView(trial.id)}
              entity={entity}
              layout={layout}
              fullscreen={false}
              onToggleFullscreen={() => setFullscreenId(trial.id)}
            />
          ))}
      </div>
    </div>
  );
}

function TrialTile({
  trial,
  doc,
  definition,
  selected,
  onSelect,
  onPick,
  onOpenView,
  entity,
  layout,
  fullscreen,
  onToggleFullscreen,
}: {
  trial: StudioTrial;
  doc: StudioDocument;
  definition: StudioDefinition;
  selected: boolean;
  onSelect: () => void;
  onPick: (entity: StudioEntity | null) => void;
  onOpenView: () => void;
  entity: StudioEntity | null;
  /** `null` is the in-area full screen: the tile takes the whole content box instead of a grid row. */
  layout: StudioGridLayout | null;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
}) {
  const t = useTranslations("editors.kit.studio.trialGrid");
  const [resetNonce, setResetNonce] = useState(0);
  // The document this tile is DRAWN from: the real one, unless the tile has its own view config. Every
  // studio reads `doc.view`, so per-tile settings work in all of them without a definition changing.
  const tileDoc = tileDocument(doc, trial.id);
  const env: StudioEnv = effectiveEnv(tileDoc, definition.env);
  const readouts = definition.captionReadouts(trial, tileDoc);
  // A studio may say NOTHING here — chemistry's caption is the molecule's name and its formula and
  // deliberately nothing else. An empty string still rendered an empty span, and the strip's `gap-2`
  // then opened a stray 8px hole between the name and the readouts, so the emptiness has to be
  // answered by not rendering the element rather than by rendering it with no text in it.
  const meta = definition.captionMeta(trial, tileDoc);

  return (
    <div
      onClick={onSelect}
      // What a gesture over this tile RESOLVES TO, for the deixis channel the agent reads
      // (`../editorDeixis`). A lasso across three tiles is "you circled Rest, Light 30%, Moderate 60%"
      // rather than a rectangle in screen coordinates — which is what every other editor in the product
      // already answers with, and what the studios alone did not.
      data-studio-trial={trial.id}
      data-studio-trial-name={trial.name}
      className={cn(
        // The tile fills its row exactly (the row is a definite height computed from the tile's width),
        // so the view below takes whatever the caption strip leaves — no second source of truth.
        "bg-surface flex h-full min-h-0 flex-col overflow-hidden rounded-xl border transition",
        selected ? "border-accent/60" : "border-line",
      )}
    >
      <div className="bg-bg relative min-h-0 flex-1">
        {definition.renderTrial({
          trial,
          doc: tileDoc,
          selected,
          fullscreen,
          resetNonce,
          env,
          entity: entity?.trialId === trial.id ? entity : null,
          onPick,
        })}

        {/* The one thing allowed to float over a viewport. Naked icons — no plates, no hover rectangles:
            the affordance is the icon's own weight (see the house grammar in @commandagi/ui IconButton).
            The hit areas are 44px and butt against each other, so the icons keep their spacing while
            every one of them is reachable with a thumb. */}
        <div className="absolute right-1 top-1 flex items-center">
          <PillButton label={t("reframe")} onClick={() => setResetNonce((n) => n + 1)}>
            <Icons.Crosshair className="h-4 w-4" />
          </PillButton>
          <PillButton label={t("viewSettingsFor", { name: trial.name })} onClick={onOpenView}>
            <Icons.Settings className="h-4 w-4" />
          </PillButton>
          <PillButton label={t("detailsFor", { name: trial.name })} onClick={onSelect}>
            <Icons.Info className="h-4 w-4" />
          </PillButton>
          <PillButton
            label={fullscreen ? t("backToTheGrid") : t("fillTheViewArea")}
            onClick={onToggleFullscreen}
          >
            {fullscreen ? (
              <Icons.Minimize className="h-4 w-4" />
            ) : (
              <Icons.Maximize className="h-4 w-4" />
            )}
          </PillButton>
        </div>
      </div>

      {/* Pinned height, so every strip in the cohort aligns and the tile's total height is arithmetic
          rather than a text measurement. See STUDIO_CAPTION_H. */}
      <div
        className="border-line flex shrink-0 items-center gap-3 border-t px-3 py-2"
        style={{ height: layout ? STUDIO_CAPTION_H : undefined }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className="h-1.5 w-1.5 shrink-0 rounded-full"
              style={{ background: trial.color }}
              aria-hidden
            />
            <span
              className="text-text-strong line-clamp-2 text-sm font-semibold leading-5"
              title={trial.name}
            >
              {trial.name}
            </span>
          </div>
          {meta && (
            <p className="text-muted mt-1 truncate text-[11px] leading-4" title={meta}>
              {meta}
            </p>
          )}
        </div>
        <div
          className={cn(
            "grid max-w-[60%] shrink-0 items-start gap-x-3 gap-y-2",
            readouts.length > 2 ? "grid-cols-2" : "auto-cols-auto grid-flow-col",
          )}
        >
          {readouts.map((r) => (
            <div key={r.id} className="flex min-w-0 flex-col items-end gap-1 leading-tight">
              {r.label && <span className="text-muted text-[10px]">{r.label}</span>}
              <strong
                className={cn(
                  "font-mono text-[13px] font-medium tabular-nums",
                  r.tone === "good"
                    ? "text-good"
                    : r.tone === "warn"
                      ? "text-warn"
                      : r.tone === "bad"
                        ? "text-bad"
                        : "text-text-strong",
                )}
              >
                {r.value}
                {r.unit && (
                  <span className="text-muted ml-1 text-[10px] font-normal">{r.unit}</span>
                )}
              </strong>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function PillButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="text-text-soft/70 hover:text-text-strong active:text-accent focus-visible:text-text-strong grid h-11 w-11 place-items-center transition-colors focus-visible:outline-none"
    >
      {children}
    </button>
  );
}
