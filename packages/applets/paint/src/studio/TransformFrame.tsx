"use client";

/**
 * THE FREE TRANSFORM FRAME — eight handles scale the layer about the frame's centre, the handle above the frame turns
 * it, and dragging inside moves it. The frame is drawn in the overlay's document pixels (its viewBox is the canvas),
 * so it sits on the picture at every zoom. Enter commits the numbers as one `<freeTransform>`; Escape puts the
 * picture back and writes nothing.
 *
 * The numbers are the transform's own: the pivot is the layer's box centre, and each handle only changes the scale,
 * the angle or the move. A scale never crosses zero (a flip is not offered), and a handle at the centre would divide
 * the frame away, so a scale bottoms out at 0.01.
 */

import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslations } from "../messages";

export interface TransformBox {
  /** The layer's box, in document pixels, where the frame started. */
  x: number;
  y: number;
  width: number;
  height: number;
  dx: number;
  dy: number;
  scaleX: number;
  scaleY: number;
  /** Degrees, clockwise. */
  angle: number;
}

type Edge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw" | "move" | "rotate";
const HANDLES: Edge[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const MIN_SCALE = 0.01;

export function TransformFrame({
  box,
  zoom,
  doc,
  onChange,
}: {
  box: TransformBox;
  /** Device pixels per document pixel: what a handle's screen size is measured in. */
  zoom: number;
  doc: { width: number; height: number };
  onChange: (b: TransformBox) => void;
}) {
  const t = useTranslations("editors.paint.selectTools");
  const drag = useRef<{ edge: Edge; pointer: number; x: number; y: number; start: TransformBox; grab: number } | null>(null);
  const centre = { x: box.x + box.width / 2 + box.dx, y: box.y + box.height / 2 + box.dy };
  const turn = (box.angle * Math.PI) / 180;
  const at = (e: ReactPointerEvent<SVGElement>): { x: number; y: number } => {
    const svg = e.currentTarget.ownerSVGElement!;
    const r = svg.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / Math.max(1, r.width)) * doc.width, y: ((e.clientY - r.top) / Math.max(1, r.height)) * doc.height };
  };
  const down = (edge: Edge) => (e: ReactPointerEvent<SVGElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as SVGElement).setPointerCapture?.(e.pointerId);
    const p = at(e);
    drag.current = { edge, pointer: e.pointerId, x: p.x, y: p.y, start: box, grab: Math.atan2(p.y - centre.y, p.x - centre.x) };
  };
  const move = (e: ReactPointerEvent<SVGElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const p = at(e);
    const s = d.start;
    const c = { x: s.x + s.width / 2 + s.dx, y: s.y + s.height / 2 + s.dy };
    if (d.edge === "move") return onChange({ ...s, dx: s.dx + p.x - d.x, dy: s.dy + p.y - d.y });
    if (d.edge === "rotate") {
      const a = (Math.atan2(p.y - c.y, p.x - c.x) - d.grab) * (180 / Math.PI);
      return onChange({ ...s, angle: s.angle + a });
    }
    const qx = p.x - c.x, qy = p.y - c.y;
    const lx = qx * Math.cos(-turn) - qy * Math.sin(-turn);
    const ly = qx * Math.sin(-turn) + qy * Math.cos(-turn);
    return onChange({
      ...s,
      scaleX: d.edge.includes("e") || d.edge.includes("w") ? Math.max(MIN_SCALE, Math.abs(lx) / (s.width / 2)) : s.scaleX,
      scaleY: d.edge.includes("n") || d.edge.includes("s") ? Math.max(MIN_SCALE, Math.abs(ly) / (s.height / 2)) : s.scaleY,
    });
  };
  const up = (e: ReactPointerEvent<SVGElement>) => {
    if (drag.current?.pointer === e.pointerId) drag.current = null;
  };
  const w = Math.max(1, box.width * box.scaleX), h = Math.max(1, box.height * box.scaleY);
  const size = 9 / Math.max(0.01, zoom);
  const rotate = { x: 0, y: -h / 2 - 26 / Math.max(0.01, zoom) };
  const handle = (id: Edge) => {
    const x = id.includes("w") ? -w / 2 : id.includes("e") ? w / 2 : 0;
    const y = id.includes("n") ? -h / 2 : id.includes("s") ? h / 2 : 0;
    const cursor = id === "n" || id === "s" ? "ns-resize" : id === "e" || id === "w" ? "ew-resize" : id === "ne" || id === "sw" ? "nesw-resize" : "nwse-resize";
    return (
      <rect
        key={id}
        data-transform-handle={id}
        x={x - size / 2}
        y={y - size / 2}
        width={size}
        height={size}
        fill="#ffffff"
        stroke="#000000"
        strokeWidth={1 / Math.max(0.01, zoom)}
        style={{ cursor }}
        pointerEvents="all"
        onPointerDown={down(id)}
        onPointerMove={move}
        onPointerUp={up}
      />
    );
  };
  return (
    <g data-transform-frame="" aria-label={t("transformFrame")} pointerEvents="auto">
      <g transform={`translate(${centre.x} ${centre.y}) rotate(${box.angle})`}>
        <rect x={-w / 2} y={-h / 2} width={w} height={h} fill="none" stroke="#ffffff" strokeWidth={1 / Math.max(0.01, zoom)} pointerEvents="all" style={{ cursor: "move" }} onPointerDown={down("move")} onPointerMove={move} onPointerUp={up} />
        <line x1={0} y1={-h / 2} x2={0} y2={rotate.y + 8 / Math.max(0.01, zoom)} stroke="#ffffff" strokeWidth={1 / Math.max(0.01, zoom)} pointerEvents="none" />
        <circle data-transform-handle="rotate" cx={rotate.x} cy={rotate.y} r={size / 1.6} fill="#ffffff" stroke="#000000" strokeWidth={1 / Math.max(0.01, zoom)} style={{ cursor: "grab" }} pointerEvents="all" onPointerDown={down("rotate")} onPointerMove={move} onPointerUp={up} />
        {HANDLES.map(handle)}
      </g>
    </g>
  );
}
