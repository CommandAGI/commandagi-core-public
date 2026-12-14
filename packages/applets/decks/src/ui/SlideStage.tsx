"use client";

/**
 * SLIDE STAGE — the editable slide canvas.
 *
 * The slide itself is drawn ONCE, by {@link SlideSurface}, through the shared scene compiler and SVG
 * backend. This file adds only what editing needs on top of it: transparent hit boxes (which also
 * carry `data-element-id` for deixis), a selection outline with eight handles, pointer drag/resize in
 * SLIDE UNITS, a marquee, the drawing tools (a click places an element of its default size, a drag draws its box),
 * and a `contentEditable` overlay for in-place text editing.
 *
 * That division is the point: the stage knows about selection and pointers, and nothing about how a
 * gradient or a line break works, so the editor and the export cannot disagree.
 *
 * The slide keeps its aspect: it is fitted into the stage (or shown at the zoom asked for, the stage scrolling), and
 * centred; the panels around it move, the slide does not reflow.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "@commandagi/ui";
import { SlideSurface } from "./SlideSurface";
import { primaryFamily, resolvedTextStyleOf } from "../scene";
import { deckMetricsProvider } from "../fonts";
import { richTextToInlineHtml } from "../richtext";
import type { ImageBytes } from "../export";
import { DECK_NODE, DEFAULT_GUTTER, type DeckBox, type DeckTextParams, type ResolvedElement, type ResolvedSlide } from "../types";
import { SLIDE_GAP, adjacentSlideFocus, clampStagePan, panStage, resizeBox, slideOrigin, stageScale, stageView, wheelPinchFactor, zoomStageAt, type ResizeHandleId, type StagePan } from "./viewport";

/**
 * The 8 resize handles. The ids are the SHARED `HandleId`s, so `resizeBox` reads the same names the
 * substrate's geometry does and a typo here is a type error rather than a handle that silently does
 * nothing. The fractions and cursors are this stage's own CSS.
 */
const HANDLES: ReadonlyArray<{ id: ResizeHandleId; x: number; y: number; cursor: string }> = [
  { id: "nw", x: 0, y: 0, cursor: "nwse-resize" },
  { id: "n", x: 0.5, y: 0, cursor: "ns-resize" },
  { id: "ne", x: 1, y: 0, cursor: "nesw-resize" },
  { id: "e", x: 1, y: 0.5, cursor: "ew-resize" },
  { id: "se", x: 1, y: 1, cursor: "nwse-resize" },
  { id: "s", x: 0.5, y: 1, cursor: "ns-resize" },
  { id: "sw", x: 0, y: 1, cursor: "nesw-resize" },
  { id: "w", x: 0, y: 0.5, cursor: "ew-resize" },
];

/** The smallest an element may be dragged to, in slide units. */
const MIN_SIZE = 20;
/** The ground around the slide, in CSS pixels, on each side. */
const STAGE_PADDING = 32;
/** A pointer that travels less than this (CSS px) clicked rather than dragged. */
const CLICK_SLOP = 4;

/** What the pointer does on the slide: select and move, or draw a new element. */
export type StageTool = "select" | "text" | "rect" | "ellipse" | "triangle" | "line" | "image";

type Drag =
  | { mode: "move" | ResizeHandleId; x0: number; y0: number; orig: Record<string, DeckBox>; moved: boolean }
  | { mode: "marquee" | "draw"; x0: number; y0: number; from: { x: number; y: number }; to: { x: number; y: number }; moved: boolean; additive: boolean };

export interface SlideStageProps {
  slide: ResolvedSlide;
  /** The slide directly above the active slide in the deck, shown dimmed and non-interactable. */
  prevSlide?: ResolvedSlide | null;
  /** The slide directly below the active slide in the deck, shown dimmed and non-interactable. */
  nextSlide?: ResolvedSlide | null;
  /** Called when vertical scrolling brings the previous (-1) or next (+1) slide into the majority of the workspace. */
  onStepSlide?: (delta: -1 | 1) => void;
  editable: boolean;
  selectedIds: readonly string[];
  tool: StageTool;
  /** The stage's zoom; null fits the slide. */
  zoom: number | null;
  /** Called when trackpad pinch-zoom changes the stage zoom. */
  onZoomChange?: (zoom: number) => void;
  /** Incremented when the user asks to fit the slide, resetting any pan offset back to centre. */
  fitRevision?: number;
  /** Called when pan or zoom moves the slide on screen (so anchored overlays can re-measure). */
  onViewportChange?: () => void;
  images?: ImageBytes;
  /** The ids a click on `id` selects: its group's members, or itself. */
  expand: (id: string) => string[];
  onSelect: (ids: string[]) => void;
  /** Patch the boxes of several elements, in slide units, as one gesture step. */
  onPatchBoxes: (patches: Record<string, Partial<DeckBox>>) => void;
  /** A drawing tool placed its element: the box it drew, or its default size centred at the click (`at`). */
  onPlace: (tool: Exclude<StageTool, "select">, place: { box?: DeckBox; at: { x: number; y: number } }) => void;
  /** Commit edited rich text for one element. */
  onCommitText: (id: string, html: string) => void;
  /** A text box entered/left edit mode (so the parent can guard keyboard handlers). */
  onEditingChange?: (editing: boolean) => void;
  /** Start editing this text element (a text box just placed), its text selected. */
  editRequest?: string | null;
  /** The scale the slide is shown at, for the status bar. */
  onScale?: (scale: number) => void;
  /** Empty placeholders shown with their prompt: their editing starts empty. */
  promptIds?: ReadonlySet<string>;
  /** Whether an element's text is edited in place (default: every text). */
  canEditText?: (id: string) => boolean;
}

export function SlideStage({
  slide,
  prevSlide = null,
  nextSlide = null,
  onStepSlide,
  editable,
  selectedIds,
  tool,
  zoom,
  onZoomChange,
  fitRevision = 0,
  onViewportChange,
  images,
  expand,
  onSelect,
  onPatchBoxes,
  onPlace,
  onCommitText,
  onEditingChange,
  editRequest,
  onScale,
  promptIds,
  canEditText,
}: SlideStageProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const slideRef = useRef<HTMLDivElement | null>(null);
  const [wrap, setWrap] = useState({ width: 0, height: 0 });
  const [pan, setPan] = useState<StagePan>({ x: 0, y: 0 });
  const dragRef = useRef<Drag | null>(null);
  const lastPressRef = useRef<{ id: string; time: number; x: number; y: number } | null>(null);
  const [band, setBand] = useState<{ mode: "marquee" | "draw"; x: number; y: number; w: number; h: number } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const { width, height } = slide.size;
  const fit = stageScale(stageView(wrap, { width, height }, STAGE_PADDING));
  const scale = zoom ?? fit;
  useEffect(() => onScale?.(scale), [scale, onScale]);

  const hasPrev = Boolean(prevSlide && onStepSlide);
  const hasNext = Boolean(nextSlide && onStepSlide);
  // Tracks a slide id switched to via vertical strip scroll so pan stays continuous without snapping to 0.
  const scrollSwitchTargetRef = useRef<string | null>(null);
  const prevSlideIdRef = useRef(slide.id);

  // Reset pan when the user explicitly clicks Fit.
  useEffect(() => {
    setPan({ x: 0, y: 0 });
  }, [fitRevision]);

  // Center the slide when switching via thumbnail/keyboard, but keep continuous pan when scrolling the strip.
  useLayoutEffect(() => {
    if (prevSlideIdRef.current !== slide.id) {
      prevSlideIdRef.current = slide.id;
      if (scrollSwitchTargetRef.current === slide.id) {
        scrollSwitchTargetRef.current = null;
      } else {
        setPan({ x: 0, y: 0 });
      }
    }
  }, [slide.id]);

  // Keep pan clamped when the window resizes or zoom changes via StatusBar presets.
  useEffect(() => {
    setPan((p) => {
      const next = clampStagePan(wrap, { width, height }, scale, p, 96, { hasPrev, hasNext });
      return next.x === p.x && next.y === p.y ? p : next;
    });
  }, [wrap, width, height, scale, hasPrev, hasNext]);

  // Keep latest camera numbers in a ref so high-frequency wheel/gesture listeners never tear down mid-gesture.
  const camRef = useRef({ wrap, width, height, scale, pan, onZoomChange, hasPrev, hasNext, prevSlideId: prevSlide?.id ?? null, nextSlideId: nextSlide?.id ?? null, onStepSlide });
  camRef.current = { wrap, width, height, scale, pan, onZoomChange, hasPrev, hasNext, prevSlideId: prevSlide?.id ?? null, nextSlideId: nextSlide?.id ?? null, onStepSlide };

  useLayoutEffect(() => {
    onViewportChange?.();
  }, [pan, scale, onViewportChange]);

  // Two-finger trackpad pan (wheel) + two-finger pinch zoom (ctrl/meta+wheel on Chromium/Firefox, gesture* on Safari).
  // Attach on `window` so listeners survive workbench shell re-renders (which re-parent `.live-surface` into a fresh
  // `.pane`) and still pan & zoom seamlessly through the transparent `.pane-ann-canvas` annotation overlay.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;

    const overStage = (ev: Event): boolean => {
      if (!el.isConnected) return false;
      const t = ev.target instanceof Element ? ev.target : null;
      if (t?.closest(".pane-ann-rail, .pane-ann-composer, .pane-ann-bar")) return false;
      if (t && el.contains(t)) return true;
      if (t?.closest(".pane-ann-canvas, .pane-ann-marks")) {
        const myPane = el.closest(".pane");
        if (myPane && t.closest(".pane") !== myPane) return false;
        const me = ev as MouseEvent;
        if (typeof me.clientX === "number" && typeof me.clientY === "number") {
          const r = el.getBoundingClientRect();
          return me.clientX >= r.left && me.clientX <= r.right && me.clientY >= r.top && me.clientY <= r.bottom;
        }
        return true;
      }
      return false;
    };

    const currentWrap = () => {
      const w = camRef.current.wrap;
      return w.width > 0 && w.height > 0 ? w : { width: el.clientWidth, height: el.clientHeight };
    };

    const onWheel = (e: WheelEvent) => {
      if (!overStage(e)) return;
      // Prevent browser page zoom (on pinch) and horizontal back/forward navigation swipe (on pan).
      e.preventDefault();
      const w = currentWrap();
      const { width: sw, height: sh, scale: s, pan: p, onZoomChange: setZ } = camRef.current;
      if (e.ctrlKey || e.metaKey) {
        const rect = el.getBoundingClientRect();
        const cursor = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        const factor = wheelPinchFactor(e.deltaY, e.deltaMode);
        const next = zoomStageAt(w, { width: sw, height: sh }, s, p, factor, cursor);
        camRef.current.scale = next.zoom;
        camRef.current.pan = next.pan;
        setPan(next.pan);
        setZ?.(next.zoom);
        return;
      }
      const dx = e.deltaMode === 1 ? e.deltaX * 16 : e.deltaX;
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const { hasPrev: hp, hasNext: hn, prevSlideId, nextSlideId, onStepSlide: step } = camRef.current;
      let nextPan = panStage(w, { width: sw, height: sh }, s, p, dx, dy, { hasPrev: hp, hasNext: hn });
      if (step && (hp || hn)) {
        const focus = adjacentSlideFocus(w, { width: sw, height: sh }, s, nextPan, { hasPrev: hp, hasNext: hn });
        if (focus) {
          scrollSwitchTargetRef.current = focus.delta < 0 ? prevSlideId : nextSlideId;
          nextPan = { x: nextPan.x, y: focus.nextPanY };
          camRef.current.pan = nextPan;
          setPan(nextPan);
          step(focus.delta);
          return;
        }
      }
      camRef.current.pan = nextPan;
      setPan(nextPan);
    };

    // Safari trackpad pinch fires non-standard gesture* events instead of ctrl+wheel.
    let gestureBase: { scale: number; pan: StagePan; cursor: { x: number; y: number } } | null = null;
    type SafariGestureEvent = Event & { scale?: number; clientX?: number; clientY?: number };
    const onGestureStart = (ev: Event) => {
      if (!overStage(ev)) return;
      ev.preventDefault();
      const e = ev as SafariGestureEvent;
      const rect = el.getBoundingClientRect();
      const { scale: s, pan: p } = camRef.current;
      gestureBase = {
        scale: s,
        pan: p,
        cursor: {
          x: typeof e.clientX === "number" ? e.clientX - rect.left : rect.width / 2,
          y: typeof e.clientY === "number" ? e.clientY - rect.top : rect.height / 2,
        },
      };
    };
    const onGestureChange = (ev: Event) => {
      if (!gestureBase) return;
      ev.preventDefault();
      const e = ev as SafariGestureEvent;
      const factor = typeof e.scale === "number" && e.scale > 0 ? e.scale : 1;
      const w = currentWrap();
      const { width: sw, height: sh, onZoomChange: setZ } = camRef.current;
      const next = zoomStageAt(w, { width: sw, height: sh }, gestureBase.scale, gestureBase.pan, factor, gestureBase.cursor);
      camRef.current.scale = next.zoom;
      camRef.current.pan = next.pan;
      setPan(next.pan);
      setZ?.(next.zoom);
    };
    const onGestureEnd = (ev: Event) => {
      if (!gestureBase) return;
      ev.preventDefault();
      gestureBase = null;
    };

    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("gesturestart", onGestureStart, { passive: false });
    window.addEventListener("gesturechange", onGestureChange, { passive: false });
    window.addEventListener("gestureend", onGestureEnd, { passive: false });
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("gesturestart", onGestureStart);
      window.removeEventListener("gesturechange", onGestureChange);
      window.removeEventListener("gestureend", onGestureEnd);
    };
  }, []);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const read = () => setWrap({ width: el.clientWidth, height: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const setEditing = useCallback(
    (id: string | null) => {
      setEditingId(id);
      onEditingChange?.(id != null);
    },
    [onEditingChange],
  );

  // Leaving the slide (or losing the element) must not strand the editor in edit mode.
  useEffect(() => {
    if (editingId && !slide.elements.some((e) => e.id === editingId)) setEditing(null);
  }, [slide, editingId, setEditing]);
  useEffect(() => {
    if (editRequest && slide.elements.some((e) => e.id === editRequest)) setEditing(editRequest);
  }, [editRequest, slide, setEditing]);

  /** A text being edited commits (on its blur) before the press that ends it changes the selection. */
  const commitEditing = useCallback(() => {
    if (!editingId) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.isContentEditable) {
      active.blur();
    } else {
      const ce = slideRef.current?.querySelector<HTMLElement>('[contenteditable="true"]');
      if (ce) ce.blur();
      else setEditing(null);
    }
  }, [editingId, setEditing]);

  // Clicking outside the active text box or component (e.g., on the stage margin, another pane,
  // or empty chrome) immediately blurs text editing and clears element selection, while preserving
  // clicks inside the RHS inspector or floating selection toolbar that act on the selection.
  useEffect(() => {
    if (!editable || (!editingId && selectedIds.length === 0)) return;
    const onOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      if (slideRef.current?.contains(target)) return;
      if (
        target.closest(
          'aside.dock.rdock, [role="toolbar"], [role="menu"], [role="listbox"], [role="dialog"], [data-selection-palette-of], .focus-toolbar, .cagi-toolbar',
        )
      ) {
        return;
      }
      lastPressRef.current = null;
      commitEditing();
      if (selectedIds.length > 0) onSelect([]);
    };
    window.addEventListener("pointerdown", onOutsidePointerDown, true);
    return () => window.removeEventListener("pointerdown", onOutsidePointerDown, true);
  }, [editable, editingId, selectedIds.length, commitEditing, onSelect]);

  const selected = useMemo(() => slide.elements.filter((e) => selectedIds.includes(e.id)), [slide, selectedIds]);
  /** A client point in slide units. */
  const toSlide = useCallback(
    (clientX: number, clientY: number) => {
      const r = slideRef.current!.getBoundingClientRect();
      return { x: (clientX - r.left) / scale, y: (clientY - r.top) / scale };
    },
    [scale],
  );

  // Pointer move/up are bound to the window during a gesture so it survives leaving the element.
  useEffect(() => {
    if (!editable) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dxc = e.clientX - d.x0, dyc = e.clientY - d.y0;
      if (!d.moved && Math.hypot(dxc, dyc) < CLICK_SLOP) return;
      d.moved = true;
      if (d.mode === "marquee" || d.mode === "draw") {
        d.to = toSlide(e.clientX, e.clientY);
        setBand({ mode: d.mode, x: Math.min(d.from.x, d.to.x), y: Math.min(d.from.y, d.to.y), w: Math.abs(d.to.x - d.from.x), h: Math.abs(d.to.y - d.from.y) });
        return;
      }
      const delta = { x: dxc / scale, y: dyc / scale };
      const patches: Record<string, Partial<DeckBox>> = {};
      if (!("orig" in d)) return;
      if (d.mode === "move") {
        for (const [id, b] of Object.entries(d.orig)) patches[id] = { x: Math.round(b.x + delta.x), y: Math.round(b.y + delta.y) };
      } else {
        const [id, b] = Object.entries(d.orig)[0]!;
        const next = resizeBox(b, d.mode, delta, MIN_SIZE);
        patches[id] = { x: Math.round(next.x), y: Math.round(next.y), w: Math.round(next.w), h: Math.round(next.h) };
      }
      onPatchBoxes(patches);
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      dragRef.current = null;
      setBand(null);
      if (!d) return;
      if (d.mode === "draw") {
        const at = toSlide(e.clientX, e.clientY);
        const box = d.moved ? { x: Math.round(Math.min(d.from.x, at.x)), y: Math.round(Math.min(d.from.y, at.y)), w: Math.round(Math.abs(at.x - d.from.x)), h: Math.round(Math.abs(at.y - d.from.y)) } : undefined;
        onPlace(tool as Exclude<StageTool, "select">, { box: box && box.w >= MIN_SIZE && box.h >= (tool === "line" ? 0 : MIN_SIZE) ? box : undefined, at: { x: Math.round(d.from.x), y: Math.round(d.from.y) } });
        return;
      }
      if (d.mode === "marquee") {
        if (!d.moved) return void (d.additive || onSelect([]));
        const a = d.from, b = d.to;
        const r = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) };
        const hit = slide.elements.filter((el) => !(el.params as { locked?: boolean }).locked && el.box.x < r.x2 && el.box.x + el.box.w > r.x && el.box.y < r.y2 && el.box.y + el.box.h > r.y);
        const ids = [...new Set(hit.flatMap((el) => expand(el.id)))];
        onSelect(d.additive ? [...new Set([...selectedIds, ...ids])] : ids);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [editable, scale, tool, slide, selectedIds, expand, onSelect, onPatchBoxes, onPlace, toSlide]);

  /** A press on the slide's ground: immediately blurs/deselects any focused element, then starts a marquee or draw. */
  const pressSlide = (e: React.PointerEvent) => {
    e.stopPropagation();
    lastPressRef.current = null;
    if (!editable || e.button !== 0) return;
    commitEditing();
    if (!e.shiftKey && selectedIds.length > 0) onSelect([]);
    const from = toSlide(e.clientX, e.clientY);
    dragRef.current = { mode: tool === "select" ? "marquee" : "draw", x0: e.clientX, y0: e.clientY, from, to: from, moved: false, additive: e.shiftKey };
  };

  const pressElement = (e: React.PointerEvent, el: ResolvedElement, mode: "move" | ResizeHandleId) => {
      if (!editable || editingId === el.id || e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      commitEditing();
      if (tool !== "select") return pressSlide(e);
      const canEditThisText =
        el.type === DECK_NODE.text &&
        !(el.params as { locked?: boolean }).locked &&
        (canEditText?.(el.id) ?? true);
      // Enter text editing on ONE double-click even when click #1 just selected the element and
      // mounted SelectionChrome handles under the cursor before click #2 arrived.
      const now = performance.now();
      const prev = lastPressRef.current;
      const isDoubleClick =
        canEditThisText &&
        !e.shiftKey &&
        (e.detail >= 2 ||
          (prev !== null &&
            prev.id === el.id &&
            now - prev.time <= 500 &&
            Math.hypot(e.clientX - prev.x, e.clientY - prev.y) <= 8));
      if (isDoubleClick) {
        lastPressRef.current = null;
        dragRef.current = null;
        onSelect([el.id]);
        setEditing(el.id);
        return;
      }
      lastPressRef.current = canEditThisText ? { id: el.id, time: now, x: e.clientX, y: e.clientY } : null;
      const ids = expand(el.id);
      if (e.shiftKey && mode === "move") {
        const on = ids.every((id) => selectedIds.includes(id));
        onSelect(on ? selectedIds.filter((id) => !ids.includes(id)) : [...new Set([...selectedIds, ...ids])]);
        return;
      }
      const moving = selectedIds.includes(el.id) ? selectedIds : ids;
      if (!selectedIds.includes(el.id)) onSelect(ids);
      const orig: Record<string, DeckBox> = {};
      for (const x of slide.elements) if (moving.includes(x.id) && !(x.params as { locked?: boolean }).locked) orig[x.id] = { ...x.box };
      if (mode !== "move") for (const k of Object.keys(orig)) if (k !== el.id) delete orig[k];
      if (!Object.keys(orig).length) return;
      dragRef.current = { mode, x0: e.clientX, y0: e.clientY, orig, moved: false };
  };

  const origin = slideOrigin(wrap, { width, height }, scale, pan);
  const single = selected.length === 1 ? selected[0]! : null;
  const groupBox = selected.length > 1 ? boundsOf(selected) : null;

  return (
    <div
      ref={wrapRef}
      // Trackpad two-finger pan and pinch-zoom own the stage viewport directly, so native scrollbars and overscroll bounce stay off.
      className={cn("bg-panel-2 relative h-full w-full overflow-hidden overscroll-none", tool !== "select" && "cursor-crosshair")}
      onPointerDown={(e) => {
        if (!editable || e.button !== 0) return;
        commitEditing();
        onSelect([]);
      }}
    >
      {prevSlide && (
        <div
          aria-hidden="true"
          data-adjacent-slide="prev"
          className="pointer-events-none absolute select-none shadow-[0_0_0_1px_rgba(0,0,0,.06),0_2px_10px_rgba(0,0,0,.14)]"
          style={{
            left: origin.left,
            top: origin.top - (height * scale + SLIDE_GAP),
            width: prevSlide.size.width,
            height: prevSlide.size.height,
            transform: `scale(${scale})`,
            transformOrigin: "0 0",
            background: "#fff",
            opacity: 0.38,
          }}
        >
          <SlideSurface slide={prevSlide} images={images} />
          <div className="pointer-events-none absolute inset-0 bg-black/15" />
        </div>
      )}
      <div
        ref={slideRef}
        data-slide-stage=""
        className="absolute shadow-[0_0_0_1px_rgba(0,0,0,.08),0_2px_10px_rgba(0,0,0,.22)]"
        style={{ left: origin.left, top: origin.top, width, height, transform: `scale(${scale})`, transformOrigin: "0 0", background: "#fff" }}
        onPointerDown={pressSlide}
      >
          <SlideSurface slide={slide} images={images} skipId={editingId ?? undefined} />

          {slide.elements.map((el) => (
            <HitBox
              key={el.id}
              el={el}
              editable={editable}
              locked={!!(el.params as { locked?: boolean }).locked && tool === "select"}
              editing={el.id === editingId}
              onPress={pressElement}
              onStartEditing={() => el.type === DECK_NODE.text && (canEditText?.(el.id) ?? true) && setEditing(el.id)}
              selected={selectedIds.includes(el.id)}
            />
          ))}

          {editingId && (
            <TextOverlay
              key={editingId}
              el={slide.elements.find((e) => e.id === editingId)!}
              slide={slide}
              selectAll={editingId === editRequest}
              prompted={!!promptIds?.has(editingId)}
              onCommit={(html) => {
                onCommitText(editingId, html);
                setEditing(null);
              }}
            />
          )}

          {editable &&
            selected.map((el) => (
              <SelectionChrome
                key={el.id}
                el={el}
                onPress={pressElement}
                handles={el === single && el.id !== editingId && !(el.params as { locked?: boolean }).locked}
                scale={scale}
              />
            ))}
          {groupBox && (
            <div className="pointer-events-none absolute" style={{ left: groupBox.x, top: groupBox.y, width: groupBox.w, height: groupBox.h, outline: `${1 / scale}px dashed var(--accent)`, outlineOffset: 4 / scale }} />
          )}
          {band && (
            <div
              className="pointer-events-none absolute"
              style={{ left: band.x, top: band.y, width: band.w, height: band.h, border: `${1 / scale}px ${band.mode === "marquee" ? "dashed" : "solid"} var(--accent)`, background: band.mode === "marquee" ? "color-mix(in srgb, var(--accent) 8%, transparent)" : "transparent" }}
            />
          )}
      </div>
      {nextSlide && (
        <div
          aria-hidden="true"
          data-adjacent-slide="next"
          className="pointer-events-none absolute select-none shadow-[0_0_0_1px_rgba(0,0,0,.06),0_2px_10px_rgba(0,0,0,.14)]"
          style={{
            left: origin.left,
            top: origin.top + (height * scale + SLIDE_GAP),
            width: nextSlide.size.width,
            height: nextSlide.size.height,
            transform: `scale(${scale})`,
            transformOrigin: "0 0",
            background: "#fff",
            opacity: 0.38,
          }}
        >
          <SlideSurface slide={nextSlide} images={images} />
          <div className="pointer-events-none absolute inset-0 bg-black/15" />
        </div>
      )}
    </div>
  );
}

/** The box around several elements, in slide units. */
export function boundsOf(els: readonly { box: DeckBox }[]): DeckBox {
  const x = Math.min(...els.map((e) => e.box.x)), y = Math.min(...els.map((e) => e.box.y));
  return { x, y, w: Math.max(...els.map((e) => e.box.x + e.box.w)) - x, h: Math.max(...els.map((e) => e.box.y + e.box.h)) - y };
}

/**
 * A transparent box over one element: the pointer target, and the `data-element-id` anchor deixis
 * resolves a circled region against (docs/architecture/platform/SERVERLESS_OS.md §2g). The SVG the surface emits
 * has no per-element DOM, so this is where interaction lives. A locked element lets the pointer through.
 */
function HitBox({
  el,
  editable,
  locked,
  editing,
  selected,
  onPress,
  onStartEditing,
}: {
  el: ResolvedElement;
  editable: boolean;
  locked: boolean;
  editing: boolean;
  selected: boolean;
  onPress: (e: React.PointerEvent, el: ResolvedElement, mode: "move") => void;
  onStartEditing: () => void;
}) {
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  if (editing) return null;
  return (
    <div
      data-element-id={el.id}
      data-locked={locked || undefined}
      className={cn("absolute", editable && !locked && "cursor-move")}
      style={{
        left: el.box.x,
        top: el.box.y,
        width: el.box.w,
        height: el.box.h,
        ...(el.box.rotation ? { transform: `rotate(${el.box.rotation}deg)` } : {}),
        pointerEvents: locked ? "none" : "auto",
        background: "transparent",
      }}
      onPointerDown={(e) => {
        if (e.pointerType !== "mouse") pointerStart.current = { x: e.clientX, y: e.clientY };
        onPress(e, el, "move");
      }}
      onPointerUp={(e) => {
        const start = pointerStart.current;
        pointerStart.current = null;
        if (start && shouldBeginTouchTextEdit(e.pointerType, selected, el.type === DECK_NODE.text ? "text" : "other", e.clientX - start.x, e.clientY - start.y)) {
          e.stopPropagation();
          onStartEditing();
        }
      }}
      onPointerCancel={() => {
        pointerStart.current = null;
      }}
      onDoubleClick={(e) => {
        if (!editable) return;
        e.stopPropagation();
        onStartEditing();
      }}
    />
  );
}

/**
 * In-place text editing: a `contentEditable` positioned exactly over the element's box, styled from
 * the SAME resolved typography the scene compiler used, and committed back through the inline-HTML
 * INGEST path. The DOM lays this out while it is focused — which is why the element is hidden in the
 * scene meanwhile, so there is never a moment where two layouts are on screen at once.
 */
function TextOverlay({ el, slide, selectAll, prompted, onCommit }: { el: ResolvedElement; slide: ResolvedSlide; selectAll: boolean; prompted: boolean; onCommit: (html: string) => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const style = useMemo(() => resolvedTextStyleOf(el, slide.theme), [el, slide.theme]);
  // The text as it was when editing began: the box is the person's while they type. A run of the file shown meanwhile
  // (an autosave's round trip, an outside write) spells the same text anew and must not set it back under the caret.
  // One object for the life of the box: React sets innerHTML again whenever this prop is a new object.
  const [html] = useState(() => ({ __html: prompted ? "" : richTextToInlineHtml((el.params as DeckTextParams).text) }));
  const frame = el.params as DeckTextParams;
  const columns = Math.max(1, Math.floor(frame.columns ?? 1));

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    node.focus();
    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.selectNodeContents(node);
    if (!selectAll) range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const rgba = style.color;
  // Align the DOM contentEditable baseline to the exact SVG TextLayoutPlan baseline so text
  // does not shift down when entering edit mode: layoutText() places line 0's baseline at
  // `afmAscent` with zero top half-leading, whereas CSS splits `(lineHeight - fontBox) / 2`
  // above the font ascent.
  const { exactLineHeight, baselineShift } = useMemo(() => {
    const provider = deckMetricsProvider();
    const fm = provider.metrics({
      family: primaryFamily(style.fontFamily, style.fontFamily),
      weight: style.bold ? 700 : 400,
      style: style.italic ? "italic" : "normal",
    });
    const naturalRatio = fm.ascent + fm.descent + fm.lineGap;
    const lh = style.lineHeight ?? naturalRatio;
    const lineH = lh * style.fontSizePx;
    const afmAscent = fm.ascent * style.fontSizePx;
    let cssAscent = 0.77 * style.fontSizePx;
    let cssDescent = 0.23 * style.fontSizePx;
    if (typeof document !== "undefined") {
      const cv = document.createElement("canvas");
      const ctx = cv.getContext("2d");
      if (ctx) {
        ctx.font = `${style.italic ? "italic " : ""}${style.bold ? "700 " : "400 "}${style.fontSizePx}px ${style.fontFamily}`;
        const m = ctx.measureText("Hg");
        if (Number.isFinite(m.fontBoundingBoxAscent) && m.fontBoundingBoxAscent > 0 && Number.isFinite(m.fontBoundingBoxDescent) && m.fontBoundingBoxDescent >= 0) {
          cssAscent = m.fontBoundingBoxAscent;
          cssDescent = m.fontBoundingBoxDescent;
        }
      }
    }
    const cssBaselineInLineBox = (lineH - (cssAscent + cssDescent)) / 2 + cssAscent;
    return { exactLineHeight: lh, baselineShift: afmAscent - cssBaselineInLineBox };
  }, [style.fontFamily, style.fontSizePx, style.bold, style.italic, style.lineHeight]);

  return (
    <div
      ref={ref}
      contentEditable
      suppressContentEditableWarning
      spellCheck
      data-element-id={el.id}
      // The scene lays this box out with `direction: "auto"` (one base direction from the text's own run); the DOM
      // under the person typing must do the same, or an English phrase in an Arabic shell edits mirrored from how it
      // is drawn.
      dir="auto"
      onBlur={(e) => onCommit(e.currentTarget.innerHTML)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") (e.preventDefault(), e.currentTarget.blur());
      }}
      style={{
        position: "absolute",
        left: el.box.x,
        top: el.box.y + baselineShift,
        width: el.box.w,
        minHeight: el.box.h,
        height: style.valign === "top" ? undefined : el.box.h,
        ...(el.box.rotation ? { transform: `rotate(${el.box.rotation}deg)` } : {}),
        padding: Math.max(0, frame.inset ?? 0),
        boxSizing: "border-box",
        // Columns flow as the scene pours them: down one, then the next (multi-column is a block, not a flex box).
        ...(columns > 1
          ? { display: "block", columnCount: columns, columnGap: Math.max(0, frame.gutter ?? DEFAULT_GUTTER), columnFill: "auto" as const }
          : { display: "flex", flexDirection: "column" as const, justifyContent: style.valign === "middle" ? "center" : style.valign === "bottom" ? "flex-end" : "flex-start" }),
        fontFamily: style.fontFamily,
        fontSize: style.fontSizePx,
        lineHeight: exactLineHeight,
        textAlign: style.align,
        fontWeight: style.bold ? 700 : 400,
        fontStyle: style.italic ? "italic" : "normal",
        color: `rgba(${Math.round(rgba[0] * 255)},${Math.round(rgba[1] * 255)},${Math.round(rgba[2] * 255)},${rgba[3]})`,
        outline: "none",
        overflow: "visible",
      }}
      dangerouslySetInnerHTML={html}
    />
  );
}

function SelectionChrome({
  el,
  onPress,
  handles,
  scale,
}: {
  el: ResolvedElement;
  onPress: (e: React.PointerEvent, el: ResolvedElement, mode: ResizeHandleId) => void;
  handles: boolean;
  scale: number;
}) {
  const metrics = selectionHandleMetrics(scale);
  return (
    <div
      className="pointer-events-none absolute"
      style={{ left: el.box.x, top: el.box.y, width: el.box.w, height: el.box.h, ...(el.box.rotation ? { transform: `rotate(${el.box.rotation}deg)` } : {}) }}
    >
      <div className="pointer-events-none absolute" style={{ inset: -metrics.outlineInset, border: `${metrics.outlineWidth}px solid var(--accent)` }} />
      {handles &&
        HANDLES.map((hh) => {
          // Keep handle hit zones from swallowing the interior of small/short text boxes so the
          // center of a label or heading stays directly clickable.
          const hitW = hh.x === 0.5 ? Math.min(metrics.hitSize, Math.max(metrics.dotSize * 1.5, el.box.w * 0.45)) : Math.min(metrics.hitSize, Math.max(metrics.dotSize * 1.5, el.box.w * 0.35));
          const hitH = hh.y === 0.5 ? Math.min(metrics.hitSize, Math.max(metrics.dotSize * 1.5, el.box.h * 0.45)) : Math.min(metrics.hitSize, Math.max(metrics.dotSize * 1.5, el.box.h * 0.35));
          return (
            <button
              type="button"
              key={hh.id}
              onPointerDown={(e) => onPress(e, el, hh.id)}
              aria-label={`Resize ${hh.id}`}
              style={{
                position: "absolute",
                pointerEvents: "auto",
                left: `calc(${hh.x * 100}% - ${hitW / 2}px)`,
                top: `calc(${hh.y * 100}% - ${hitH / 2}px)`,
                width: hitW,
                height: hitH,
                cursor: hh.cursor,
                touchAction: "none",
              }}
              className="grid place-items-center bg-transparent"
            >
              <span className="border-accent bg-bg rounded-[1px] border" style={{ width: metrics.dotSize, height: metrics.dotSize, borderWidth: metrics.outlineWidth }} />
            </button>
          );
        })}
    </div>
  );
}

/** Keep resize chrome at a usable screen-pixel size even when a slide is heavily scaled down. */
export function selectionHandleMetrics(scale: number) {
  const safeScale = scale > 0 && Number.isFinite(scale) ? scale : 1;
  return {
    hitSize: 44 / safeScale,
    dotSize: 8 / safeScale,
    outlineWidth: 1.5 / safeScale,
    outlineInset: 1 / safeScale,
  };
}

/** A second deliberate touch/pen tap edits selected text; mouse and scroll gestures do not. */
export function shouldBeginTouchTextEdit(pointerType: string, selected: boolean, elementKind: string, deltaX: number, deltaY: number) {
  return pointerType !== "mouse" && selected && elementKind === "text" && Math.hypot(deltaX, deltaY) <= 8;
}
