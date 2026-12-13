"use client";

/**
 * The crop frame over the whole photograph (Lightroom's Crop): the picture outside it dimmed, the rule of thirds in
 * it, a handle at each corner and edge. Drag a handle to resize (held to the aspect when one is set), drag inside to
 * move. Coordinates are the document's pixels; the frame may reach outside the picture, which grows the canvas (a
 * crop is a new canvas around the pixels, and a later crop can take the empty part back).
 */

import { useRef, type PointerEvent } from "react";
import type { CropRect } from "../photo/document";
import { useTranslations } from "../photo/messages";

type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw" | "move";
const HANDLES: Edge[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const MIN = 16;

export function CropFrame({
  rect,
  zoom,
  aspect,
  onChange,
}: {
  rect: CropRect;
  zoom: number;
  /** Width over height to hold, or null for a free crop. */
  aspect: number | null;
  onChange: (r: CropRect) => void;
}) {
  const t = useTranslations("editors.photo.studio");
  const drag = useRef<{ edge: Edge; pointer: number; x: number; y: number; start: CropRect } | null>(null);
  const down = (edge: Edge) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { edge, pointer: e.pointerId, x: e.clientX, y: e.clientY, start: rect };
  };
  const move = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const dx = (e.clientX - d.x) / zoom, dy = (e.clientY - d.y) / zoom;
    onChange(resize(d.start, d.edge, dx, dy, aspect));
  };
  const up = (e: PointerEvent<HTMLElement>) => {
    if (drag.current?.pointer === e.pointerId) drag.current = null;
  };
  const box = { left: rect.x * zoom, top: rect.y * zoom, width: rect.width * zoom, height: rect.height * zoom };
  return (
    <div
      role="group"
      aria-label={t("cropFrame", { width: Math.round(rect.width), height: Math.round(rect.height) })}
      data-crop-frame=""
      className="absolute cursor-move touch-none border border-white"
      style={{ ...box, boxShadow: "0 0 0 100000px rgba(0, 0, 0, 0.55)" }}
      onPointerDown={down("move")}
      onPointerMove={move}
      onPointerUp={up}
    >
      {[1, 2].map((i) => (
        <span key={`v${i}`} aria-hidden className="pointer-events-none absolute inset-y-0 w-px bg-white/40" style={{ left: `${(i * 100) / 3}%` }} />
      ))}
      {[1, 2].map((i) => (
        <span key={`h${i}`} aria-hidden className="pointer-events-none absolute inset-x-0 h-px bg-white/40" style={{ top: `${(i * 100) / 3}%` }} />
      ))}
      {HANDLES.map((h) => (
        <span
          key={h}
          data-crop-handle={h}
          onPointerDown={down(h)}
          onPointerMove={move}
          onPointerUp={up}
          className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 border border-black/40 bg-white"
          style={{
            left: h.includes("w") ? 0 : h.includes("e") ? "100%" : "50%",
            top: h.includes("n") ? 0 : h.includes("s") ? "100%" : "50%",
            cursor: `${h === "n" || h === "s" ? "ns" : h === "e" || h === "w" ? "ew" : h === "ne" || h === "sw" ? "nesw" : "nwse"}-resize`,
          }}
        />
      ))}
    </div>
  );
}

/**
 * The rect `start` with `edge` dragged by (dx, dy), held to `aspect`. A handle is held only to the frame's own edges:
 * the frame may reach outside the picture, and the crop then makes a canvas larger than it was.
 */
export function resize(start: CropRect, edge: Edge, dx: number, dy: number, aspect: number | null): CropRect {
  if (edge === "move") return { ...start, x: start.x + dx, y: start.y + dy };
  let x0 = start.x, y0 = start.y, x1 = start.x + start.width, y1 = start.y + start.height;
  if (edge.includes("w")) x0 = Math.min(x1 - MIN, x0 + dx);
  if (edge.includes("e")) x1 = Math.max(x0 + MIN, x1 + dx);
  if (edge.includes("n")) y0 = Math.min(y1 - MIN, y0 + dy);
  if (edge.includes("s")) y1 = Math.max(y0 + MIN, y1 + dy);
  if (aspect) {
    // The dragged dimension leads; the other follows from the opposite side.
    let w = x1 - x0, h = y1 - y0;
    if (edge === "n" || edge === "s") w = h * aspect;
    else h = w / aspect;
    if (edge.includes("w")) x0 = x1 - w;
    else if (edge.includes("e")) x1 = x0 + w;
    else { const cx = (x0 + x1) / 2; x0 = cx - w / 2; x1 = x0 + w; }
    if (edge.includes("n")) y0 = y1 - h;
    else if (edge.includes("s")) y1 = y0 + h;
    else { const cy = (y0 + y1) / 2; y0 = cy - h / 2; y1 = y0 + h; }
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** The largest rect of `aspect` centred in `r` (a new aspect applied to a frame). */
export function fitAspect(r: CropRect, aspect: number | null): CropRect {
  if (!aspect) return r;
  const w = Math.min(r.width, r.height * aspect), h = w / aspect;
  return { x: r.x + (r.width - w) / 2, y: r.y + (r.height - h) / 2, width: w, height: h };
}
