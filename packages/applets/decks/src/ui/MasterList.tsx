"use client";

/**
 * THE MASTER SORTER — the left dock in master view (PowerPoint's Slide Master pane): the master's card, then each of
 * its layouts a little smaller under it, each drawn by the one {@link SlideSurface}. A click shows that card on the
 * stage.
 */

import { cn } from "@commandagi/ui";
import { SlideSurface } from "./SlideSurface";
import type { ResolvedSlide } from "../types";
import { thumbnailScale } from "./viewport";
import { useTranslations } from "../messages";

const MASTER_W = 184;
const LAYOUT_W = 160;

export interface MasterCard {
  id: string;
  /** The layout's name; null for the master. */
  layout: string | null;
  slide: ResolvedSlide;
}

export function MasterList({ cards, current, onSelect }: { cards: MasterCard[]; current: string; onSelect: (id: string) => void }) {
  const t = useTranslations("editors.decks.slideList");
  return (
    <div className="cagi-scroll h-full min-h-0 overflow-y-auto py-3 pl-2 pr-3" data-master-sorter="">
      <ol className="flex flex-col gap-2.5" aria-label={t("masterTitle")}>
        {cards.map((card) => {
          const w = card.layout === null ? MASTER_W : LAYOUT_W;
          const k = thumbnailScale(card.slide.size, w);
          const on = card.id === current;
          const name = card.layout ?? t("master");
          return (
            <li key={card.id} className={cn("flex flex-col gap-1", card.layout !== null && "pl-6")}>
              <button
                type="button"
                onClick={() => onSelect(card.id)}
                aria-current={on ? "true" : undefined}
                aria-label={name}
                data-master-card={card.layout ?? "master"}
                className={cn("relative block shrink-0 overflow-hidden rounded-[2px] transition-shadow", on ? "shadow-[0_0_0_2px_var(--accent)]" : "shadow-[0_0_0_1px_var(--line)] hover:shadow-[0_0_0_1px_var(--line-strong)]")}
                style={{ width: w, height: card.slide.size.height * k }}
              >
                <div style={{ width: card.slide.size.width, height: card.slide.size.height, transform: `scale(${k})`, transformOrigin: "top left", position: "absolute", top: 0, left: 0 }}>
                  <SlideSurface slide={card.slide} />
                </div>
              </button>
              <span className={cn("truncate text-[11px]", on ? "text-text" : "text-muted")}>{name}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
