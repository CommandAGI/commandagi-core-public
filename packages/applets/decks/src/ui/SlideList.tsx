"use client";

/**
 * THE SLIDE SORTER — the left dock's strip of slides (Keynote's navigator): each thumbnail is the REAL slide, rendered
 * by the one {@link SlideSurface} and scaled down (a thumbnail that lies about the slide is worse than none). Click a
 * slide to show it, drag it to restack, ⋯ for duplicate and delete; the empty slot at the end adds a slide. A slide
 * skipped in the presentation is dimmed.
 */

import { useState } from "react";
import { DropMenu, Icons, cn, type DropMenuItem } from "@commandagi/ui";
import { SlideSurface } from "./SlideSurface";
import type { ImageBytes } from "../export";
import type { ResolvedSlide } from "../types";
import { thumbnailScale } from "./viewport";
import { useTranslations } from "../messages";

const THUMB_W = 184;

export interface SlideListProps {
  slides: ResolvedSlide[];
  currentIndex: number;
  editable: boolean;
  images?: ImageBytes;
  onSelectSlide: (index: number) => void;
  onAddSlide: () => void;
  onDuplicateSlide: (index: number) => void;
  onDeleteSlide: (index: number) => void;
  /** Move the slide at `from` so it lands at `to` (its index after the move). */
  onMoveSlide: (from: number, to: number) => void;
}

export function SlideList({ slides, currentIndex, editable, images, onSelectSlide, onAddSlide, onDuplicateSlide, onDeleteSlide, onMoveSlide }: SlideListProps) {
  const t = useTranslations("editors.decks.slideList");
  const size = slides[0]?.size ?? { width: 1280, height: 720 };
  const k = thumbnailScale(size, THUMB_W);
  const thumbH = size.height * k;
  const [dragging, setDragging] = useState<number | null>(null);
  const [drop, setDrop] = useState<number | null>(null);

  return (
    <div className="cagi-scroll h-full min-h-0 overflow-y-auto py-3 pl-2 pr-3" data-slide-sorter="">
      <ol className="flex flex-col gap-2.5" aria-label={t("title")}>
        {slides.map((slide, i) => {
          const active = i === currentIndex;
          const actions: DropMenuItem[] = [
            { label: t("duplicateSlide"), icon: <Icons.Copy className="h-4 w-4" />, onSelect: () => onDuplicateSlide(i) },
            { label: t("deleteSlide"), icon: <Icons.Trash className="h-4 w-4" />, tone: "danger", disabled: slides.length <= 1, onSelect: () => onDeleteSlide(i) },
          ];
          return (
            <li
              key={slide.id}
              className="group relative flex items-start gap-1.5"
              draggable={editable}
              onDragStart={(e) => {
                setDragging(i);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                if (dragging === null) return;
                e.preventDefault();
                const r = e.currentTarget.getBoundingClientRect();
                setDrop(e.clientY < r.top + r.height / 2 ? i : i + 1);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging !== null && drop !== null) {
                  const to = drop > dragging ? drop - 1 : drop;
                  if (to !== dragging) onMoveSlide(dragging, to);
                }
                setDragging(null);
                setDrop(null);
              }}
              onDragEnd={() => {
                setDragging(null);
                setDrop(null);
              }}
            >
              {drop === i && <span aria-hidden className="bg-accent absolute -top-1.5 left-6 right-0 h-0.5" />}
              {drop === i + 1 && i === slides.length - 1 && <span aria-hidden className="bg-accent absolute -bottom-1.5 left-6 right-0 h-0.5" />}
              <span className={cn("w-5 pt-0.5 text-right font-mono text-[10.5px] tabular-nums", active ? "text-text" : "text-muted")}>{i + 1}</span>
              <button
                type="button"
                onClick={() => onSelectSlide(i)}
                className={cn(
                  "relative block shrink-0 overflow-hidden rounded-[2px] transition-shadow",
                  active ? "shadow-[0_0_0_2px_var(--accent)]" : "shadow-[0_0_0_1px_var(--line)] hover:shadow-[0_0_0_1px_var(--line-strong)]",
                  slide.hidden && "opacity-45",
                )}
                style={{ width: THUMB_W, height: thumbH }}
                aria-current={active ? "true" : undefined}
                aria-label={t("slideAriaLabel", { number: i + 1 })}
              >
                <div style={{ width: size.width, height: size.height, transform: `scale(${k})`, transformOrigin: "top left", position: "absolute", top: 0, left: 0 }}>
                  <SlideSurface slide={slide} images={images} />
                </div>
              </button>
              {editable && (
                <DropMenu
                  emptySubmenuLabel={t("emptySubmenu")}
                  items={actions}
                  label={t("actionsForSlide", { number: i + 1 })}
                  size="sm"
                  triggerClassName={cn("!h-6 !w-6", active ? "opacity-70" : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-70 group-focus-within:pointer-events-auto group-focus-within:opacity-70")}
                />
              )}
            </li>
          );
        })}
        {editable && (
          <li className="flex items-start gap-1.5">
            <span className="w-5" />
            <button
              type="button"
              onClick={onAddSlide}
              aria-label={t("addSlide")}
              title={t("addSlide")}
              className="border-line text-muted hover:border-line-strong hover:text-text grid shrink-0 place-items-center rounded-[2px] border border-dashed transition-colors"
              style={{ width: THUMB_W, height: Math.round(thumbH * 0.6) }}
            >
              <Icons.Plus className="h-4 w-4" />
            </button>
          </li>
        )}
      </ol>
    </div>
  );
}
