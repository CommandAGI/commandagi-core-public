"use client";

/**
 * PRESENT — the fullscreen slideshow.
 *
 * The same {@link SlideSurface} the editor and the thumbnails use, scaled to the viewport, so a deck
 * presents exactly as it edits.
 *
 * A slide's TRANSITION is honoured here — it is the one surface that can. A static export cannot,
 * which is why every static backend reports `transition-dropped` rather than pretending.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { View2D } from "@commandagi/2d-core/2d/view";
import { isAnnotating, isTyping } from "@commandagi/appkit-ui/studio/creative";
import { IconButton, Icons } from "@commandagi/ui";
import { SlideSurface } from "./SlideSurface";
import type { ImageBytes } from "../export";
import type { ResolvedSlide, SlideTransition } from "../types";
import { stageScale, stageView } from "./viewport";
import { useTranslations } from "../messages";

/** The CSS a transition becomes. `push`/`wipe`/`zoom` are directional; `fade` is not. */
function transitionStyle(t: SlideTransition, direction: 1 | -1): React.CSSProperties {
  if (t.kind === "none" || t.durationMs <= 0) return {};
  const ms = `${t.durationMs}ms`;
  switch (t.kind) {
    case "fade":
      return { animation: `cagi-deck-fade ${ms} ease-out` };
    case "zoom":
      return { animation: `cagi-deck-zoom ${ms} ease-out` };
    case "push":
    case "wipe":
      return {
        animation: `${direction > 0 ? "cagi-deck-push-next" : "cagi-deck-push-prev"} ${ms} ease-out`,
      };
    default:
      return {};
  }
}

const KEYFRAMES = `
@keyframes cagi-deck-fade{from{opacity:0}to{opacity:1}}
@keyframes cagi-deck-zoom{from{opacity:0;transform:scale(var(--k)) scale(1.06)}to{opacity:1;transform:scale(var(--k))}}
@keyframes cagi-deck-push-next{from{transform:scale(var(--k)) translateX(8%)}to{transform:scale(var(--k)) translateX(0)}}
@keyframes cagi-deck-push-prev{from{transform:scale(var(--k)) translateX(-8%)}to{transform:scale(var(--k)) translateX(0)}}
`;

export function Present({
  slides,
  start = 0,
  images,
  onExit,
}: {
  slides: ResolvedSlide[];
  start?: number;
  images?: ImageBytes;
  onExit: () => void;
}) {
  const t = useTranslations("editors.decks.present");
  // A hidden slide is skipped in Present — the same decision every static export reports.
  const visible = slides.filter((s) => !s.hidden);
  const [index, setIndex] = useState(Math.min(Math.max(0, start), Math.max(0, visible.length - 1)));
  const [direction, setDirection] = useState<1 | -1>(1);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState<View2D | null>(null);
  const scale = stageScale(view);

  const last = visible.length - 1;
  const slide = visible[Math.min(index, Math.max(0, last))];
  const size = slide?.size ?? { width: 1280, height: 720 };
  const { width: slideW, height: slideH } = size;

  useEffect(() => {
    const next = () => {
      setDirection(1);
      setIndex((i) => Math.min(last, i + 1));
    };
    const prev = () => {
      setDirection(-1);
      setIndex((i) => Math.max(0, i - 1));
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isAnnotating(e) || isTyping(e)) return;
      if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") {
        e.preventDefault();
        next();
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        prev();
      } else if (e.key === "Escape") {
        e.preventDefault();
        onExit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [last, onExit]);

  // Present fills the viewport, so the fit has no margin — but it is the SAME fit the editing stage
  // uses, which is what keeps a slide from being framed differently in the two places it is shown.
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const compute = () =>
      setView(
        stageView(
          { width: wrap.clientWidth, height: wrap.clientHeight },
          { width: slideW, height: slideH },
        ),
      );
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [slideW, slideH]);

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black">
      <style>{KEYFRAMES}</style>
      <div
        ref={wrapRef}
        className="relative grid flex-1 place-items-center overflow-hidden"
        onClick={() => {
          setDirection(1);
          setIndex((i) => Math.min(last, i + 1));
        }}
      >
        {slide && (
          <div
            key={slide.id}
            style={{
              width: size.width,
              height: size.height,
              transform: `scale(${scale})`,
              transformOrigin: "center center",
              position: "relative",
              flexShrink: 0,
              background: "#fff",
              ["--k" as string]: String(scale),
              ...transitionStyle(slide.transition, direction),
            }}
          >
            <SlideSurface slide={slide} images={images} />
          </div>
        )}
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between p-3">
        <div className="rounded-pill bg-panel/80 text-text pointer-events-auto flex items-center gap-1 px-2 py-1 text-xs backdrop-blur">
          <IconButton
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              setDirection(-1);
              setIndex((i) => Math.max(0, i - 1));
            }}
            disabled={index === 0}
            aria-label={t("previousSlide")}
          >
            <Icons.ChevronLeft className="h-5 w-5" />
          </IconButton>
          <span className="min-w-[3rem] text-center tabular-nums">
            {index + 1} / {visible.length}
          </span>
          <IconButton
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              setDirection(1);
              setIndex((i) => Math.min(last, i + 1));
            }}
            disabled={index === last}
            aria-label={t("nextSlide")}
          >
            <Icons.ChevronRight className="h-5 w-5" />
          </IconButton>
        </div>
      </div>
      <div className="pointer-events-none absolute right-3 top-3">
        <IconButton
          size="sm"
          onClick={(e) => {
            e.stopPropagation();
            onExit();
          }}
          aria-label={t("exitPresent")}
          className="bg-panel/80 pointer-events-auto backdrop-blur"
        >
          <Icons.Minimize className="h-5 w-5" />
        </IconButton>
      </div>
    </div>
  );
}
