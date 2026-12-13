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
import { resolvedTextStyleOf } from "../scene";
import { richTextToInlineHtml } from "../richtext";
import type { ImageBytes } from "../export";
import { DECK_NODE, DEFAULT_GUTTER, type DeckBox, type DeckTextParams, type ResolvedElement, type ResolvedSlide } from "../types";
import { resizeBox, stageScale, stageView, type ResizeHandleId } from "./viewport";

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
  editable: boolean;
  selectedIds: readonly string[];
  tool: StageTool;
  /** The stage's zoom; null fits the slide. */
  zoom: number | null;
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
  editable,
  selectedIds,
  tool,
  zoom,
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
  const dragRef = useRef<Drag | null>(null);
  const [band, setBand] = useState<{ mode: "marquee" | "draw"; x: number; y: number; w: number; h: number } | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const { width, height } = slide.size;
  const fit = stageScale(stageView(wrap, { width, height }, STAGE_PADDING));
  const scale = zoom ?? fit;
  useEffect(() => onScale?.(scale), [scale, onScale]);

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
  const commitEditing = () => {
    if (editingId && document.activeElement instanceof HTMLElement && document.activeElement.isContentEditable) document.activeElement.blur();
  };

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

  /** A press on the slide's ground: a drawing tool draws, the select tool starts a marquee. */
  const pressSlide = (e: React.PointerEvent) => {
    e.stopPropagation();
    if (!editable || e.button !== 0) return;
    commitEditing();
    const from = toSlide(e.clientX, e.clientY);
    dragRef.current = { mode: tool === "select" ? "marquee" : "draw", x0: e.clientX, y0: e.clientY, from, to: from, moved: false, additive: e.shiftKey };
  };

  const pressElement = (e: React.PointerEvent, el: ResolvedElement, mode: "move" | ResizeHandleId) => {
      if (!editable || editingId === el.id || e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      commitEditing();
      if (tool !== "select") return pressSlide(e);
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

  const shown = { width: width * scale, height: height * scale };
  const single = selected.length === 1 ? selected[0]! : null;
  const groupBox = selected.length > 1 ? boundsOf(selected) : null;

  return (
    <div
      ref={wrapRef}
      // Fitted, the slide never needs a scrollbar; zoomed in, the stage scrolls.
      className={cn("cagi-scroll bg-panel-2 relative flex h-full w-full", zoom === null ? "overflow-hidden" : "overflow-auto", tool !== "select" && "cursor-crosshair")}
      onPointerDown={(e) => {
        if (!editable || e.button !== 0) return;
        commitEditing();
        onSelect([]);
      }}
    >
      {/* `margin: auto` centres the slide and still lets it scroll from its left edge when it is wider than the stage. */}
      <div className="relative m-auto shrink-0" style={{ width: shown.width + 2 * STAGE_PADDING, height: shown.height + 2 * STAGE_PADDING }}>
        <div
          ref={slideRef}
          data-slide-stage=""
          className="absolute shadow-[0_0_0_1px_rgba(0,0,0,.08),0_2px_10px_rgba(0,0,0,.22)]"
          style={{ left: STAGE_PADDING, top: STAGE_PADDING, width, height, transform: `scale(${scale})`, transformOrigin: "0 0", background: "#fff" }}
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
      </div>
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
        top: el.box.y,
        width: el.box.w,
        height: el.box.h,
        ...(el.box.rotation ? { transform: `rotate(${el.box.rotation}deg)` } : {}),
        padding: Math.max(0, frame.inset ?? 0),
        boxSizing: "border-box",
        // Columns flow as the scene pours them: down one, then the next (multi-column is a block, not a flex box).
        ...(columns > 1
          ? { display: "block", columnCount: columns, columnGap: Math.max(0, frame.gutter ?? DEFAULT_GUTTER), columnFill: "auto" as const }
          : { display: "flex", flexDirection: "column" as const, justifyContent: style.valign === "middle" ? "center" : style.valign === "bottom" ? "flex-end" : "flex-start" }),
        fontFamily: style.fontFamily,
        fontSize: style.fontSizePx,
        lineHeight: style.lineHeight ?? 1.25,
        textAlign: style.align,
        fontWeight: style.bold ? 700 : 400,
        fontStyle: style.italic ? "italic" : "normal",
        color: `rgba(${Math.round(rgba[0] * 255)},${Math.round(rgba[1] * 255)},${Math.round(rgba[2] * 255)},${rgba[3]})`,
        outline: "none",
        overflow: "hidden",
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
        HANDLES.map((hh) => (
          <button
            type="button"
            key={hh.id}
            onPointerDown={(e) => onPress(e, el, hh.id)}
            aria-label={`Resize ${hh.id}`}
            style={{
              position: "absolute",
              pointerEvents: "auto",
              left: `calc(${hh.x * 100}% - ${metrics.hitSize / 2}px)`,
              top: `calc(${hh.y * 100}% - ${metrics.hitSize / 2}px)`,
              width: metrics.hitSize,
              height: metrics.hitSize,
              cursor: hh.cursor,
              touchAction: "none",
            }}
            className="grid place-items-center bg-transparent"
          >
            <span className="border-accent bg-bg rounded-[1px] border" style={{ width: metrics.dotSize, height: metrics.dotSize, borderWidth: metrics.outlineWidth }} />
          </button>
        ))}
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
