"use client";

/**
 * The canvas's place in the pane (both editors): the document at its zoom on a quiet ground, panned by the Hand tool,
 * Space-drag or the middle button, zoomed about the pointer by the wheel or the Zoom tool (Alt: out). The document's
 * own pixels and the tool's pointer events are the editor's: this only places them.
 */

import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from "react";
import { cn } from "@commandagi/ui";
import { useTrackpadGestures } from "@commandagi/appkit-ui";
import { isTyping } from "@commandagi/appkit-ui/studio/creative";
import { clampZoom, fitZoom } from "../ui/viewport";

export interface View {
  zoom: number;
  pan: { x: number; y: number };
  setZoom: (z: number) => void;
  /** Fit the document in the stage (and centre it). */
  fit: () => void;
  zoomAt: (factor: number, clientX?: number, clientY?: number) => void;
  setPan: (p: { x: number; y: number }) => void;
  wrap: RefObject<HTMLDivElement | null>;
}

export function useView(doc: { width: number; height: number }): View {
  const wrap = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoomRaw] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const fit = useCallback(() => {
    const r = wrap.current?.getBoundingClientRect();
    if (!r) return;
    setZoomRaw(fitZoom(doc, { width: r.width, height: r.height }, 32));
    setPan({ x: 0, y: 0 });
  }, [doc.width, doc.height]); // eslint-disable-line react-hooks/exhaustive-deps
  const zoomAt = useCallback(
    (factor: number, clientX?: number, clientY?: number) => {
      const r = wrap.current?.getBoundingClientRect();
      setZoomRaw((z) => {
        const next = clampZoom(z * factor);
        const f = next / z;
        if (r && clientX !== undefined && clientY !== undefined) {
          const cx = clientX - (r.left + r.width / 2), cy = clientY - (r.top + r.height / 2);
          setPan((p) => ({ x: cx * (1 - f) + p.x * f, y: cy * (1 - f) + p.y * f }));
        } else setPan((p) => ({ x: p.x * f, y: p.y * f }));
        return next;
      });
    },
    [],
  );
  return { zoom, pan, setZoom: (z) => setZoomRaw(clampZoom(z)), fit, zoomAt, setPan, wrap };
}

export function Stage({
  view,
  doc,
  tool,
  cursor,
  children,
  overlay,
  className,
}: {
  view: View;
  doc: { width: number; height: number };
  /** "hand" and "zoom" are the stage's own; any other tool's pointer events reach the children. */
  tool: string;
  cursor?: string;
  children: ReactNode;
  /** Drawn over the document, in the stage's own coordinates (a brush outline, a crop frame). */
  overlay?: ReactNode;
  className?: string;
}) {
  const [space, setSpace] = useState(false);
  const over = useRef(false);
  const drag = useRef<{ pointer: number; x: number; y: number; pan: { x: number; y: number } } | null>(null);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key === " " && over.current && !isTyping(e.target)) {
        e.preventDefault();
        setSpace(true);
      }
    };
    const up = (e: KeyboardEvent) => e.key === " " && setSpace(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);
  const panning = tool === "hand" || space;

  const onPointerDownCapture = (e: PointerEvent<HTMLDivElement>) => {
    if (panning || e.button === 1) {
      e.stopPropagation();
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, pan: view.pan };
    } else if (tool === "zoom" && e.button === 0) {
      e.stopPropagation();
      view.zoomAt(e.altKey ? 1 / 1.5 : 1.5, e.clientX, e.clientY);
    }
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    view.setPan({ x: d.pan.x + e.clientX - d.x, y: d.pan.y + e.clientY - d.y });
  };
  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer === e.pointerId) drag.current = null;
  };
  useTrackpadGestures(view.wrap, {
    onZoom(factor, cursor) {
      view.zoomAt(factor, cursor.clientX, cursor.clientY);
    },
    onPan(dx, dy) {
      view.setPan({ x: view.pan.x + dx, y: view.pan.y + dy });
    },
  });
  const w = doc.width * view.zoom, h = doc.height * view.zoom;
  return (
    <div
      ref={view.wrap as RefObject<HTMLDivElement>}
      data-stage=""
      className={cn("bg-bg relative min-h-0 flex-1 touch-none overflow-hidden", className)}
      style={{ cursor: panning ? (drag.current ? "grabbing" : "grab") : tool === "zoom" ? "zoom-in" : cursor }}
      onPointerEnter={() => (over.current = true)}
      onPointerLeave={() => (over.current = false)}
      onPointerDownCapture={onPointerDownCapture}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    >
      <div
        className="absolute shadow-[0_0_0_1px_var(--line),0_8px_24px_rgba(0,0,0,0.25)]"
        data-artboard=""
        style={{
          width: w,
          height: h,
          left: `calc(50% - ${w / 2}px + ${view.pan.x}px)`,
          top: `calc(50% - ${h / 2}px + ${view.pan.y}px)`,
          // Transparency is the document's; the check is behind it, never painted into it.
          background: "repeating-conic-gradient(var(--panel-3) 0 25%, var(--panel) 0 50%) 0 0 / 16px 16px",
          pointerEvents: panning ? "none" : undefined,
        }}
      >
        {children}
      </div>
      {overlay}
    </div>
  );
}
