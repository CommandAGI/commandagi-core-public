"use client";
import * as React from "react";
import { cn } from "../cn";

export interface SheetTab {
  id: string;
  label: string;
  icon?: React.ReactNode;
  content: React.ReactNode;
}

/**
 * Tabs for use inside a {@link Sheet}: underlined labels (not pills) over a horizontally-swipeable
 * panel track. On touch you can swipe left/right between panels — the gesture is axis-locked
 * (`touch-action: pan-y`) so vertical scrolling still works, and it rubber-bands at the ends. The
 * label row tracks the active panel. Pure pointer events, no dependency.
 *
 * The swipe track is **full-bleed**: it breaks out of the host's horizontal padding by `bleed`px
 * (the Sheet body's `p-5` = 20px) so a swiped panel slides clear to the screen edge with no clipped
 * gutter, while each panel restores `bleed`px of inner padding so content still rests inset.
 */
export function SheetTabs({
  tabs,
  className,
  bleed = 20,
  initialId,
}: {
  tabs: SheetTab[];
  className?: string;
  /** Horizontal padding of the host surface to break out of, in px. Sheet body is `p-5` (20px). */
  bleed?: number;
  /** Which tab opens first, by id. Lets a caller open the sheet straight on the pane the user asked
   *  for (an "Add a file" pill opens Files, not Computers). Unknown/absent id ⇒ the first tab. */
  initialId?: string;
}) {
  const [active, setActive] = React.useState(() => {
    const i = initialId ? tabs.findIndex((t) => t.id === initialId) : -1;
    return i >= 0 ? i : 0;
  });
  const [dragX, setDragX] = React.useState(0);
  const [dragging, setDragging] = React.useState(false);
  const viewport = React.useRef<HTMLDivElement>(null);
  const drag = React.useRef<{
    x: number;
    y: number;
    w: number;
    axis: "h" | "v" | null;
    on: boolean;
  }>({
    x: 0,
    y: 0,
    w: 1,
    axis: null,
    on: false,
  });

  const clampActive = (i: number) => Math.max(0, Math.min(tabs.length - 1, i));

  const onPointerDown = (e: React.PointerEvent) => {
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      w: viewport.current?.getBoundingClientRect().width ?? 1,
      axis: null,
      on: true,
    };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d.on) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.axis && Math.abs(dx) + Math.abs(dy) > 8)
      d.axis = Math.abs(dx) > Math.abs(dy) ? "h" : "v";
    if (d.axis !== "h") return;
    if (!dragging) setDragging(true);
    // Resist when there's no neighbor in the drag direction.
    const atStart = active === 0 && dx > 0;
    const atEnd = active === tabs.length - 1 && dx < 0;
    setDragX(atStart || atEnd ? dx * 0.3 : dx);
  };
  const endDrag = () => {
    const d = drag.current;
    if (!d.on) return;
    d.on = false;
    setDragging(false);
    if (d.axis === "h" && Math.abs(dragX) > d.w * 0.22) {
      setActive((i) => clampActive(i + (dragX < 0 ? 1 : -1)));
    }
    setDragX(0);
  };

  return (
    <div className={cn("flex flex-col", className)}>
      {/* Underlined label row */}
      <div className="border-line flex gap-5 border-b">
        {tabs.map((t, i) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActive(i)}
            className={cn(
              "-mb-px flex items-center gap-1.5 border-b-2 pb-2.5 text-sm font-medium transition",
              i === active
                ? "border-text-strong text-text-strong"
                : "text-muted hover:text-text border-transparent",
            )}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* Swipeable panel track — full-bleed past the host padding so panels reach the screen edge. */}
      <div
        ref={viewport}
        className="overflow-hidden"
        style={{ touchAction: "pan-y", marginLeft: -bleed, marginRight: -bleed }}
      >
        <div
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          className={cn(
            "flex",
            dragging ? "transition-none" : "transition-transform duration-300 ease-out",
          )}
          style={{ transform: `translateX(calc(${-active * 100}% + ${dragX}px))` }}
        >
          {tabs.map((t) => (
            <div
              key={t.id}
              className="w-full shrink-0 pt-4"
              style={{ paddingLeft: bleed, paddingRight: bleed }}
              aria-hidden={tabs[active]!.id !== t.id}
            >
              {t.content}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
