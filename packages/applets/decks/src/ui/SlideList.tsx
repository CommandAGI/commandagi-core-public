"use client";

/**
 * THE SLIDE SORTER — the left dock's strip of slides (Keynote's navigator): each thumbnail is the REAL slide, rendered
 * by the one {@link SlideSurface} and scaled down (a thumbnail that lies about the slide is worse than none). Click a
 * slide to show it, drag it to restack, ⋯ for duplicate and delete; the empty slot at the end adds a slide. A slide
 * skipped in the presentation is dimmed.
 */

import { useLayoutEffect, useRef, useState } from "react";
import { DropMenu, Icons, cn, type DropMenuItem } from "@commandagi/ui";
import { SlideSurface } from "./SlideSurface";
import type { ImageBytes } from "../export";
import type { ResolvedSlide } from "../types";
import { thumbnailScale } from "./viewport";
import { useTranslations } from "../messages";

const DEFAULT_THUMB_W = 216;
const MIN_THUMB_W = 120;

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
  const listRef = useRef<HTMLOListElement | null>(null);
  const [thumbW, setThumbW] = useState(DEFAULT_THUMB_W);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) setThumbW(Math.max(MIN_THUMB_W, Math.floor(w)));
    };
    measure();
    if (typeof ResizeObserver !== "function") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const size = slides[0]?.size ?? { width: 1280, height: 720 };
  const k = thumbnailScale(size, thumbW);
  const thumbH = size.height * k;
  const [dragging, setDragging] = useState<number | null>(null);
  const [drop, setDrop] = useState<number | null>(null);

  return (
    <div className="cagi-scroll h-full min-h-0 overflow-y-auto px-2.5 py-2.5" data-slide-sorter="">
      <ol ref={listRef} className="flex flex-col gap-2.5" aria-label={t("title")}>
        {slides.map((slide, i) => {
          const active = i === currentIndex;
          const actions: DropMenuItem[] = [
            { label: t("duplicateSlide"), icon: <Icons.Copy className="h-4 w-4" />, onSelect: () => onDuplicateSlide(i) },
            { label: t("deleteSlide"), icon: <Icons.Trash className="h-4 w-4" />, tone: "danger", disabled: slides.length <= 1, onSelect: () => onDeleteSlide(i) },
          ];
          return (
            <li
              key={slide.id}
              className="group relative"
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
              {drop === i && <span aria-hidden className="bg-accent absolute -top-1.5 left-0 right-0 h-0.5" />}
              {drop === i + 1 && i === slides.length - 1 && <span aria-hidden className="bg-accent absolute -bottom-1.5 left-0 right-0 h-0.5" />}
              <button
                type="button"
                onClick={() => onSelectSlide(i)}
                className={cn(
                  "relative block w-full overflow-hidden rounded-[3px] transition-shadow",
                  active ? "shadow-[0_0_0_2px_var(--accent)]" : "shadow-[0_0_0_1px_var(--line)] hover:shadow-[0_0_0_1px_var(--line-strong)]",
                  slide.hidden && "opacity-45",
                )}
                style={{ width: thumbW, height: thumbH }}
                aria-current={active ? "true" : undefined}
                aria-label={t("slideAriaLabel", { number: i + 1 })}
              >
                <div style={{ width: size.width, height: size.height, transform: `scale(${k})`, transformOrigin: "top left", position: "absolute", top: 0, left: 0 }}>
                  <SlideSurface slide={slide} images={images} />
                </div>
              </button>
              <span
                data-slide-badge=""
                className={cn(
                  "pointer-events-none absolute top-1.5 left-1.5 z-10 rounded-[3px] px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none tabular-nums backdrop-blur-[2px]",
                  active ? "bg-accent text-white" : "bg-black/60 text-white/95",
                )}
              >
                {i + 1}
              </span>
              {editable && (
                <div className="absolute top-1 right-1 z-10">
                  <DropMenu
                    emptySubmenuLabel={t("emptySubmenu")}
                    items={actions}
                    label={t("actionsForSlide", { number: i + 1 })}
                    size="sm"
                    triggerClassName={cn(
                      "!h-5 !w-5 !rounded-[3px] bg-black/55 !text-white backdrop-blur-[2px] hover:bg-black/75",
                      active ? "opacity-85 hover:opacity-100" : "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-90 group-focus-within:pointer-events-auto group-focus-within:opacity-90",
                    )}
                  />
                </div>
              )}
            </li>
          );
        })}
        {editable && (
          <li>
            <button
              type="button"
              onClick={onAddSlide}
              aria-label={t("addSlide")}
              title={t("addSlide")}
              className="border-line text-muted hover:border-line-strong hover:text-text grid w-full place-items-center rounded-[3px] border border-dashed transition-colors"
              style={{ width: thumbW, height: Math.round(thumbH * 0.55) }}
            >
              <Icons.Plus className="h-4 w-4" />
            </button>
          </li>
        )}
      </ol>
    </div>
  );
}
