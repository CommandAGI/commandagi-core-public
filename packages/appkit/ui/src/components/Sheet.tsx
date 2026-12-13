"use client";
import * as React from "react";
import { createPortal } from "react-dom";
import { cn } from "../cn";
import { Icons } from "./icons";

const isMobile = () =>
  typeof matchMedia !== "undefined" && matchMedia("(max-width: 639px)").matches;

/**
 * How long the dismiss takes. Exported because a caller that closes the sheet as part of a larger
 * gesture has to wait exactly this long before unmounting it, and a hand-copied 240 in that caller is
 * the number that goes stale first.
 */
export const SHEET_EXIT_MS = 240;

/**
 * One canonical overlay surface. On mobile it docks to the bottom as a bottom sheet that always
 * rests at the same height (~84% of the viewport) regardless of how much content it holds, with a
 * grab handle you can drag down to dismiss. The drag tracks your finger pixel-for-pixel and
 * rubber-bands when pulled up past rest; releasing dismisses on either a downward flick (velocity)
 * or a past-threshold pull, and otherwise springs back so it never stops dead. The scrim fades in
 * step with the drag, so you feel the dismiss as you pull. On desktop it centers as a plain card.
 * Flat dim scrim, no blur. Closes on scrim click or Escape. The body scrolls inside a fixed-height
 * frame so the handle/header stay put.
 */
export function Sheet({
  open,
  onClose,
  title,
  closeLabel,
  children,
  className,
  headerClassName,
  bodyClassName,
  size = "md",
  dismissible = true,
  padded = true,
  morphFrom,
  exiting: exitingProp = false,
  floatingHeader = false,
}: {
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  /**
   * Accessible name for the header's dismiss button — the ONLY word this component renders, and so
   * the caller's to supply. It has no default on purpose: `packages/appkit/ui` is presentation-only and can
   * never reach a translator, so a baked-in "Close" would render English inside an otherwise
   * translated page and fail invisibly (the button still works; only a screen-reader user in another
   * locale ever hears it). Required rather than optional because "forgot to pass it" and "chose not
   * to" must not look the same.
   */
  closeLabel: string;
  children: React.ReactNode;
  className?: string;
  /** Override the title-row classes (e.g. tighter `py-*` padding) — merged over the defaults. */
  headerClassName?: string;
  /**
   * Classes merged onto the SCROLLING BODY — for a sheet whose body has to be a layout and not just a
   * scroll.
   *
   * The one case is `flex flex-col`, which is what lets a caller anchor something to the sheet's lower
   * edge (a composer) with `mt-auto` while it still scrolls with the content once there is more
   * content than sheet. `sticky bottom-0` alone cannot do that: sticky pins an element inside its
   * scrollport but never MOVES it down, so with short content it sits wherever the content ended —
   * halfway up a tall sheet.
   */
  bodyClassName?: string;
  /** sm / md / lg are widths. `launcher` is the app launcher's sheet: wider (3xl) and taller (80dvh
   *  on desktop) with a tighter header, so a grid of tiles gets the room and the chrome does not — a
   *  variant here rather than three per-instance overrides of the one canonical overlay. */
  size?: "sm" | "md" | "lg" | "launcher";
  /** When false the scroll body gets no inner padding — for flush content (lists) that bring their
   *  own row padding. The mobile safe-area inset is still honored. */
  padded?: boolean;
  /** When false the sheet behaves like a hard modal: no scrim-click close, no Escape, no drag-to-
   *  dismiss, and the header X is hidden. Use for steps the user must explicitly finish or cancel
   *  (e.g. a embodiment mid-connect) instead of flicking away. The caller supplies its own Cancel/Back. */
  dismissible?: boolean;
  /** A viewport rect (the element the sheet conceptually "is", e.g. a folder tile): the sheet
   *  zoom-expands from it on open and zoom-shrinks back into it on close, instead of the default
   *  slide/pop entrance. Capture it at click time with getBoundingClientRect. */
  morphFrom?: { x: number; y: number; w: number; h: number } | null;
  /**
   * Play the dismiss NOW, without the sheet's own controls having been used — for a caller whose
   * submit both closes the sheet and does something else, and needs the two to look like one gesture
   * (the app welcome hands its typed prompt to the agent sidebar as the sheet leaves).
   *
   * The caller unmounts the sheet when the dismiss has played; {@link SHEET_EXIT_MS} is how long that
   * is, exported so the wait is the animation's own number rather than a second copy of it.
   */
  exiting?: boolean;
  /**
   * THE HEADER FLOATS OVER THE BODY — sticky at the top of the scroll, frosted, with the content
   * passing underneath it rather than stopping below it.
   *
   * The default is a header docked ABOVE the scroll area, which is right for a sheet whose body is a
   * form or a short list: nothing passes behind it, so a solid band is the
   * honest drawing. It is wrong for a sheet whose body is a long scroll of pictures (the app welcome
   * launcher), where a solid band eats a fixed strip of a fixed-height sheet and the scroll appears to
   * begin below the sheet's own top edge.
   *
   * Pair it with `padded={false}`: a header that floats over content needs the content to reach the
   * sheet's edges, and a padded body would inset the header away from them.
   */
  floatingHeader?: boolean;
}) {
  const [dragY, setDragY] = React.useState(0);
  // Upward over-pull grows the sheet taller (bottom stays glued to the screen) instead of sliding it
  // up and exposing a gap beneath it.
  const [growY, setGrowY] = React.useState(0);
  const [dragging, setDragging] = React.useState(false);
  // The `.ca-sheet` entrance animation uses `fill-mode: both`, which pins `transform: translateY(0)`
  // and would otherwise win over our inline drag transform (so the sheet wouldn't follow the finger).
  // Once the entrance finishes we drop the animation and let the inline transform take over.
  const [entered, setEntered] = React.useState(false);
  // Portal to <body> only after mount: the Sheet is the one canonical modal, so it must escape ANY
  // parent stacking context (e.g. opened from inside the `fixed z-40` sidebar — otherwise its scrim is
  // trapped beneath the sticky header). SSR renders nothing; the client mounts it onto document.body.
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  const sheetRef = React.useRef<HTMLDivElement>(null);
  // ── zoom morph (morphFrom): inline transform drives the open/close instead of `.ca-sheet` ──────
  const [morphStyle, setMorphStyle] = React.useState<React.CSSProperties | null>(null);
  const [selfExiting, setSelfExiting] = React.useState(false);
  const closingRef = React.useRef(false);
  const morphRef = React.useRef(morphFrom);
  morphRef.current = morphFrom;

  const morphTransform = React.useCallback(
    (from: { x: number; y: number; w: number; h: number }) => {
      const el = sheetRef.current;
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return `translate(${from.x - r.left}px, ${from.y - r.top}px) scale(${from.w / r.width}, ${from.h / r.height})`;
    },
    [],
  );

  React.useLayoutEffect(() => {
    const from = morphRef.current;
    if (!open || !from) return;
    closingRef.current = false;
    setSelfExiting(false);
    const t0 = morphTransform(from);
    if (!t0) return;
    setMorphStyle({
      transform: t0,
      opacity: 0.15,
      transformOrigin: "top left",
      transition: "none",
    });
    let settle = 0;
    const raf = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        setMorphStyle({
          transform: "translate(0px, 0px) scale(1, 1)",
          opacity: 1,
          transformOrigin: "top left",
          transition: "transform 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out",
        });
        settle = window.setTimeout(() => {
          setMorphStyle(null);
          setEntered(true); // no `.ca-sheet` animationend fires under a morph — hand off drag control here
        }, 320);
      }),
    );
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(settle);
    };
  }, [open, morphTransform]);

  /**
   * Close via the reverse morph when one is configured; otherwise play the dismiss and then close.
   *
   * Every dismissal comes through here — the header X, Escape, a scrim click, a drag flick — so the
   * sheet leaves the same way whichever one you used. It used to call `onClose()` synchronously, which
   * meant the one canonical overlay in the product animated IN and vanished OUT: a 320ms entrance
   * answered by a single frame, which reads as a crash rather than a dismissal.
   */
  const requestClose = React.useCallback(() => {
    const from = morphRef.current;
    if (!from || closingRef.current) {
      if (!from && !closingRef.current) {
        closingRef.current = true;
        setSelfExiting(true);
        window.setTimeout(onClose, SHEET_EXIT_MS);
      }
      return;
    }
    const t1 = morphTransform(from);
    if (!t1) {
      onClose();
      return;
    }
    closingRef.current = true;
    setSelfExiting(true);
    setMorphStyle({
      transform: t1,
      opacity: 0,
      transformOrigin: "top left",
      transition: "transform 240ms cubic-bezier(0.4, 0, 0.2, 1), opacity 200ms ease-in",
    });
    window.setTimeout(() => {
      setMorphStyle(null);
      onClose();
    }, 235);
  }, [onClose, morphTransform]);
  // y/t0 anchor the drag; lastY/lastT/v track instantaneous velocity (px/ms, +down) for flick;
  // height snapshots the sheet so the scrim can fade in proportion to how far it's pulled down.
  const drag = React.useRef({
    y: 0,
    lastY: 0,
    lastT: 0,
    v: 0,
    height: 1,
    active: false,
  });

  React.useEffect(() => {
    if (!open || !dismissible) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && requestClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, requestClose, dismissible]);

  // Reset drag offset + entrance/exit state whenever the sheet (re)opens.
  React.useEffect(() => {
    if (open) {
      setDragY(0);
      setGrowY(0);
      setEntered(false);
      setSelfExiting(false);
      closingRef.current = false;
    }
  }, [open]);

  // The sheet is on its way out — by its own controls, or because the caller said so.
  const leaving = selfExiting || exitingProp;

  if (!open || !mounted) return null;

  const maxW =
    size === "sm"
      ? "sm:max-w-sm"
      : size === "lg"
        ? "sm:max-w-2xl"
        : size === "launcher"
          ? "sm:h-[80dvh] sm:max-w-3xl"
          : "sm:max-w-lg";

  // A bottom sheet leaves the way it arrived — down and out. A desktop card has no edge to leave by,
  // so it recedes: the same "this is gone" without a card sliding off a screen it never came from.
  const mobileNow = isMobile();
  const exitTransform = mobileNow ? "translateY(100%)" : "translateY(8px) scale(0.97)";

  const onPointerDown = (e: React.PointerEvent) => {
    if (!isMobile() || !dismissible) return;
    drag.current = {
      y: e.clientY,
      lastY: e.clientY,
      lastT: e.timeStamp,
      v: 0,
      height: sheetRef.current?.offsetHeight || 1,
      active: true,
    };
    setDragging(true);
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d.active) return;
    const dt = e.timeStamp - d.lastT;
    if (dt > 0) d.v = (e.clientY - d.lastY) / dt; // px/ms, positive = downward
    d.lastY = e.clientY;
    d.lastT = e.timeStamp;
    const dy = e.clientY - d.y;
    if (dy >= 0) {
      // Pulling down tracks the finger 1:1 (toward dismiss).
      setDragY(dy);
      setGrowY(0);
    } else {
      // Pulling up: keep the bottom glued and grow the sheet taller with rubber-band resistance,
      // capped near the full viewport — so no gap ever opens below the sheet.
      const vh = typeof window !== "undefined" ? window.innerHeight : d.height;
      const maxGrow = Math.max(0, vh * 0.97 - d.height);
      setGrowY(Math.min(Math.pow(-dy, 0.82), maxGrow));
      setDragY(0);
    }
  };
  const endDrag = () => {
    const d = drag.current;
    if (!d.active) return;
    d.active = false;
    setDragging(false);
    // Dismiss on a downward flick (velocity) or a past-threshold pull; else spring back (and any
    // upward growth relaxes back to the resting height).
    const flungDown = d.v > 0.5 && dragY > 4;
    if (dragY > 110 || flungDown) requestClose();
    else {
      setDragY(0);
      setGrowY(0);
    }
  };

  // Fade the scrim as the sheet is pulled down (only on mobile, where dragY moves) — and out during
  // a reverse morph, in step with the sheet shrinking away.
  const scrimOpacity = leaving
    ? 0
    : 0.4 * Math.max(0, 1 - Math.max(0, dragY) / drag.current.height);

  const header = title !== undefined && (
    <div
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      className={cn(
        // No rule under the title and a short row (owner, 2026-11-18): the title sits on the sheet's own paper.
        "flex touch-none items-center justify-between gap-3 pe-3 ps-nest pb-1 pt-3",
        floatingHeader
          ? // Frosted, and rounded to the sheet's own corner: the header is the topmost painted thing
            // on desktop, and a square tint over a 26px radius shows as a nub at each corner.
            // `shrink-0` is inert unless the caller made the body a flex column (`bodyClassName`),
            // where it stops the header being compressed by content taller than the sheet.
            "bg-bg-elev/85 supports-[backdrop-filter]:bg-bg-elev/55 rounded-t-sheet sticky top-0 z-20 shrink-0 backdrop-blur-xl backdrop-saturate-150"
          : "shrink-0",
        size === "launcher" && "py-2.5",
        headerClassName,
      )}
    >
      <div className="text-text-strong text-lg font-semibold">{title}</div>
      {dismissible && (
        <button
          type="button"
          onClick={requestClose}
          aria-label={closeLabel}
          className="rounded-pill text-muted hover:bg-panel-2 hover:text-text grid h-9 w-9 place-items-center transition"
        >
          <Icons.X className="h-5 w-5" />
        </button>
      )}
    </div>
  );

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center"
      onClick={dismissible ? requestClose : undefined}
      role="dialog"
      aria-modal="true"
    >
      {/* Scrim — fades in step with the downward drag so the dismiss is felt as you pull. */}
      <div
        aria-hidden
        className="absolute inset-0 bg-black"
        style={{
          opacity: scrimOpacity,
          transition: dragging ? "none" : "opacity 300ms var(--ease-out)",
        }}
      />
      <div
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
        onAnimationEnd={(e) => {
          // Only the sheet's own entrance hands off control (animationend bubbles from children).
          if (e.target === e.currentTarget) setEntered(true);
        }}
        style={{
          // A live morph owns the transform outright; then the DISMISS, which is an inline transition
          // rather than a keyframe on purpose — it has to start from wherever the sheet currently is,
          // which after a drag is an arbitrary `translateY`, and a keyframe from 0 would snap the
          // sheet back up before sliding it away. Otherwise, once entered, the inline transform is
          // authoritative (drag/spring-back); killing the animation removes its fill-mode override so
          // the finger-tracking translate actually takes effect.
          transform: morphStyle
            ? morphStyle.transform
            : leaving
              ? exitTransform
              : entered
                ? `translateY(${dragY}px)`
                : undefined,
          opacity: morphStyle ? morphStyle.opacity : leaving && !mobileNow ? 0 : undefined,
          transformOrigin: morphStyle?.transformOrigin,
          transition: morphStyle
            ? morphStyle.transition
            : leaving
              ? `transform ${SHEET_EXIT_MS}ms cubic-bezier(0.4, 0, 0.2, 1), opacity ${SHEET_EXIT_MS - 40}ms ease-in`
              : undefined,
          // Upward over-pull grows the sheet from its resting height; bottom stays anchored.
          height: growY > 0 ? `${drag.current.height + growY}px` : undefined,
          // morphFrom replaces the `.ca-sheet` entrance entirely, and a dismiss must not be fighting
          // the entrance's `fill-mode: both`.
          animation: entered || morphFrom || leaving ? "none" : undefined,
        }}
        className={cn(
          "ca-sheet bg-bg-elev relative flex w-full flex-col shadow-sheet",
          // Mobile: fixed-height bottom sheet that always rests at the same spot. Desktop: card.
          // A true float: `shadow-sheet` is deep enough to lift the card off the scrim (owner,
          // 2026-10-31) and carries its own 1px ring, so no hairline on top of it.
          "rounded-t-sheet sm:rounded-sheet h-[84dvh] sm:h-auto sm:max-h-[88dvh]",
          dragging
            ? "transition-none"
            : "transition-[transform,height] duration-300 [transition-timing-function:cubic-bezier(0.22,1.2,0.36,1)]",
          maxW,
          className,
        )}
      >
        {/* Grab handle — the drag-to-dismiss target on mobile; invisible on desktop. Hidden when the
            sheet is non-dismissible (there's nothing to drag away to). */}
        {dismissible && (
          <div
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className="flex shrink-0 cursor-grab touch-none justify-center pt-2.5 active:cursor-grabbing sm:hidden"
            aria-hidden
          >
            <span className="bg-line-strong h-1 w-9 rounded-full" />
          </div>
        )}

        {!floatingHeader && header}
        <div
          className={cn(
            // Down only: `overflow-y: auto` alone makes x auto too, and one wide child drew a sideways bar (owner,
            // 2026-11-21: no modal has a horizontal scroll bar; workbench style.css § overlays says the cause).
            "min-h-0 flex-1 overflow-y-auto overflow-x-hidden",
            // The nest gap (tokens.css § corners nest): a house-radius box that fills the sheet's width, such as its
            // last button, then shares a centre with the sheet's own corner.
            padded ? "pb-safe-2 p-nest sm:pb-nest" : "pb-safe sm:pb-0",
            bodyClassName,
          )}
        >
          {/* A floating header lives INSIDE the scroll, which is the only way content can pass behind
              it — `position: sticky` sticks to the scrollport, and a sibling above the scrollport has
              no scrollport to stick to. */}
          {floatingHeader && header}
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
