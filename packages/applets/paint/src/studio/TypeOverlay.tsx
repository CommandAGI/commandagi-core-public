"use client";

/**
 * THE TYPE TOOL (T), as Photoshop has it: a click starts a line of type, a drag draws a text box; the placeholder is
 * selected so the first key replaces it; a click on a type layer edits it there. The caret and the selection are drawn
 * from the very layout the renderer uses (`caretAt`, `selectionRects`), so they sit on the glyphs on the canvas. The
 * keys are a hidden text field's (arrows, word and line moves, Enter for a new line, the system's input methods).
 * Esc, Ctrl+Enter, a click outside or another tool commits. One typing session is one history step; the layer is named
 * after its words; a layer left empty is removed.
 */

import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import type { OpGraph } from "@commandagi/document/graph/types";
import { caretAt, indexAtPoint, selectionRects } from "@commandagi/2d-core/text";
import { patchLayer, stackLayers } from "../document";
import { addTypeLayer, TEXT_NODE, typeLayerName, typeLayout, typeParams, type TypeLayerParams } from "../type/text";
import type { PaintStore } from "../ui/store";

/** What a new type layer is set in (the options bar's Character). */
export type Character = Pick<TypeLayerParams, "font" | "weight" | "size" | "color" | "align" | "tracking" | "leading">;

export interface TypeSession {
  id: string;
  key: string;
  /** The layer was made in this session (it is named after its words, and removed if left empty). */
  fresh: boolean;
}

export function TypeOverlay({
  active,
  zoom,
  store,
  character,
  placeholder,
  session,
  onSession,
  onSelect,
  onCommit,
}: {
  active: boolean;
  zoom: number;
  store: PaintStore;
  character: Character;
  placeholder: string;
  session: TypeSession | null;
  onSession: (s: TypeSession | null) => void;
  onSelect: (id: string | null) => void;
  /** End the session (an empty layer goes). */
  onCommit: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number; pointer: number } | null>(null);
  const [range, setRange] = useState<[number, number]>([0, 0]);
  const graph = store.graph;
  const node = session ? graph.nodes[session.id] : undefined;
  const params = node?.type === TEXT_NODE ? typeParams(node) : null;
  const laid = useMemo(() => (params ? typeLayout(params) : null), [node]); // eslint-disable-line react-hooks/exhaustive-deps

  // A session whose layer went (undo, an agent's edit) ends.
  useEffect(() => {
    if (session && !node) onSession(null);
  }, [session, node]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!session) return;
    const el = field.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const sync = () => setRange([el.selectionStart, el.selectionEnd]);
    document.addEventListener("selectionchange", sync);
    sync();
    return () => document.removeEventListener("selectionchange", sync);
  }, [session?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = onCommit;
  // Another tool, or leaving the pane's canvas, commits.
  useEffect(() => {
    if (!active && session) commit();
  }, [active]); // eslint-disable-line react-hooks/exhaustive-deps

  const begin = (id: string, fresh: boolean, select: [number, number]) => {
    const s = { id, key: `type-${id}-${Date.now()}`, fresh };
    onSelect(id);
    onSession(s);
    requestAnimationFrame(() => {
      const el = field.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(select[0], select[1]);
      setRange(select);
    });
  };

  const docPoint = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - r.left) / zoom, y: (e.clientY - r.top) / zoom };
  };
  const hit = (x: number, y: number): string | null => {
    const g = store.ref.current;
    for (const id of stackLayers(g).slice().reverse()) {
      const n = g.nodes[id];
      if (n?.type !== TEXT_NODE) continue;
      const p = typeParams(n);
      if (!p.visible || p.locked) continue;
      const { rect } = typeLayout(p);
      if (x >= rect.x - 4 && x <= rect.x + rect.width + 4 && y >= rect.y - 4 && y <= rect.y + rect.height + 4) return id;
    }
    return null;
  };
  const indexAt = (id: string, x: number, y: number) => {
    const { layout, origin } = typeLayout(typeParams(store.ref.current.nodes[id]));
    return indexAtPoint(layout, x - origin.x, y - origin.y);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const p = docPoint(e);
    const on = hit(p.x, p.y);
    if (session && on === session.id) {
      const i = indexAt(on, p.x, p.y);
      field.current?.setSelectionRange(i, i);
      setRange([i, i]);
      field.current?.focus({ preventScroll: true });
      return;
    }
    if (session) commit();
    if (on) {
      const i = indexAt(on, p.x, p.y);
      return begin(on, false, [i, i]);
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y, pointer: e.pointerId });
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag || drag.pointer !== e.pointerId) return;
    const p = docPoint(e);
    setDrag({ ...drag, x1: p.x, y1: p.y });
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag || drag.pointer !== e.pointerId) return;
    setDrag(null);
    const w = Math.abs(drag.x1 - drag.x0), h = Math.abs(drag.y1 - drag.y0);
    const box = w * zoom > 6 && h * zoom > 6;
    const at = box ? { x: Math.round(Math.min(drag.x0, drag.x1)), y: Math.round(Math.min(drag.y0, drag.y1)), width: Math.round(w), height: Math.round(h) } : { x: Math.round(drag.x0), y: Math.round(drag.y0) };
    let made = "";
    const key = `type-new-${Date.now()}`;
    store.mutate((g) => {
      const r = addTypeLayer(g, { ...character, text: placeholder, name: typeLayerName(placeholder), ...at });
      made = r.id;
      return r.graph;
    }, { coalesce: key });
    if (!made) return;
    const s = { id: made, key, fresh: true };
    onSelect(made);
    onSession(s);
    requestAnimationFrame(() => {
      const el = field.current;
      if (!el) return;
      el.value = placeholder;
      el.focus({ preventScroll: true });
      el.select();
      setRange([0, placeholder.length]);
    });
  };

  const onInput = () => {
    const el = field.current;
    if (!el || !session) return;
    const text = el.value;
    store.mutate((g: OpGraph) => patchLayer(g, session.id, { text, ...(session.fresh && typeLayerName(text) ? { name: typeLayerName(text) } : {}) }), { coalesce: session.key });
    setRange([el.selectionStart, el.selectionEnd]);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation();
    if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
      e.preventDefault();
      commit();
    }
  };

  const z = zoom;
  const caret = laid && range[0] === range[1] ? caretAt(laid.layout, range[0]) : null;
  const marks = laid && range[0] !== range[1] ? selectionRects(laid.layout, range[0], range[1]) : [];
  const box = params && typeof params.width === "number" ? laid?.rect : null;
  const first = laid?.layout.lines[0];
  return (
    <div
      data-type-overlay=""
      className="absolute inset-0"
      style={{ cursor: active ? "text" : undefined, pointerEvents: active ? "auto" : "none" }}
      onPointerDown={active ? onPointerDown : undefined}
      onPointerMove={active ? onPointerMove : undefined}
      onPointerUp={active ? onPointerUp : undefined}
    >
      {drag && (
        <span
          aria-hidden
          className="border-accent pointer-events-none absolute border border-dashed"
          style={{ left: Math.min(drag.x0, drag.x1) * z, top: Math.min(drag.y0, drag.y1) * z, width: Math.abs(drag.x1 - drag.x0) * z, height: Math.abs(drag.y1 - drag.y0) * z }}
        />
      )}
      {laid && session && (
        <>
          {box ? (
            <span aria-hidden className="border-accent pointer-events-none absolute border border-dashed" style={{ left: box.x * z, top: box.y * z, width: box.width * z, height: box.height * z }} />
          ) : first ? (
            // Point text: its baseline, as Photoshop underlines the line being typed.
            <span aria-hidden className="bg-accent pointer-events-none absolute h-px" style={{ left: laid.rect.x * z, top: (laid.origin.y + first.y + first.baseline) * z, width: Math.max(8, laid.rect.width) * z }} />
          ) : null}
          {marks.map((m, i) => (
            <span key={i} aria-hidden className="bg-accent/35 pointer-events-none absolute" style={{ left: (laid.origin.x + m.x) * z, top: (laid.origin.y + m.y) * z, width: m.width * z, height: m.height * z }} />
          ))}
          {caret && (
            <span aria-hidden data-caret="" className="bg-text-strong pointer-events-none absolute w-px animate-pulse" style={{ left: (laid.origin.x + caret.x) * z, top: (laid.origin.y + caret.y) * z, height: Math.max(8, caret.height * z) }} />
          )}
        </>
      )}
      {session && params && (
        <textarea
          ref={field}
          data-type-field=""
          aria-label={params.name}
          defaultValue={params.text}
          key={session.key}
          onInput={onInput}
          onKeyDown={onKeyDown}
          onSelect={() => field.current && setRange([field.current.selectionStart, field.current.selectionEnd])}
          spellCheck={false}
          className="pointer-events-none absolute h-px w-px resize-none overflow-hidden opacity-0"
          style={{ left: (laid?.rect.x ?? 0) * z, top: (laid?.rect.y ?? 0) * z }}
        />
      )}
    </div>
  );
}
