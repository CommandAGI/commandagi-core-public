"use client";
/**
 * THE SHEET — one piece of stock, drawn to scale, with the parts where the nester put them.
 *
 * SVG rather than canvas or WebGL, and it is not a shortcut. The thing on screen IS the thing that gets
 * cut: closed outlines, hairline strokes, exact millimetres. That is SVG's native subject, it stays
 * crisp at any zoom without a redraw, it prints at 1:1, and it needs no context loss handling on a
 * phone. A `<canvas>` here would be a raster approximation of a vector fact.
 *
 * The whole drawing sits inside one `translate(0,H) scale(1,-1)` so the geometry can be written in BED
 * coordinates — origin at the lower-left corner, Y up, exactly as the placements and the G-code speak
 * it. Doing the flip per point instead would put a subtraction between the document and the picture,
 * and the day those two disagree is the day the picture stops being evidence.
 *
 * Strokes carry `vector-effect="non-scaling-stroke"`, so a 0.1 mm kerf line stays a visible hairline on
 * a 1220 mm sheet on a phone. Without it, the whole layout renders as a grey smudge at exactly the
 * scale a person most needs to see it.
 */
import { useMemo } from "react";
import type { PlacedPart } from "@commandagi/fab/nest/emit";
import type { NestDoc, NestDocEngrave } from "@commandagi/fab/nest/doc";
import type { Polygon } from "@commandagi/fab/nest/nest";
import { useTranslations } from "./messages.js";

/** An engrave on this sheet, with the picture of the dots it burns when its plan is made. */
export interface EngraveShown {
  engrave: NestDocEngrave;
  preview?: string;
}

export interface SheetCanvasProps {
  doc: NestDoc;
  placed: PlacedPart[];
  engraves?: EngraveShown[];
  highlightEngraveId?: string | null;
  onSelectEngrave?: (id: string) => void;
  /** The part id the parts list is pointing at — inked, so the two halves of the screen agree. */
  highlightPartId?: string | null;
  onSelectPart?: (partId: string) => void;
}

const points = (poly: Polygon): string => poly.map(([x, y]) => `${x},${y}`).join(" ");

export function SheetCanvas({ doc, placed, engraves = [], highlightEngraveId, onSelectEngrave, highlightPartId, onSelectPart }: SheetCanvasProps) {
  const t = useTranslations("editors.nest.sheetCanvas");
  const { widthMm: w, heightMm: h, marginMm: m } = doc.sheet;

  // The margin is drawn as a dashed inset rather than a shaded band: it is not a second material, it is
  // the part of this one the clamps and the honeycomb frame take, and shading it would read as an
  // object on the sheet.
  const usable = useMemo(
    () => ({ x: m, y: m, w: Math.max(0, w - 2 * m), h: Math.max(0, h - 2 * m) }),
    [m, w, h],
  );

  return (
    <div className="bg-bg flex h-full w-full min-w-0 items-center justify-center overflow-auto p-3 sm:p-6">
      <svg
        role="img"
        aria-label={t("label", { width: w, height: h, parts: placed.length })}
        viewBox={`0 0 ${w} ${h}`}
        // `max-w-full` with a viewBox-driven aspect ratio is what keeps the bed inside the column on a
        // phone. The page must never scroll sideways because a 1220 mm sheet was opened.
        className="h-auto max-h-full w-full max-w-full"
        preserveAspectRatio="xMidYMid meet"
      >
        <g transform={`translate(0,${h}) scale(1,-1)`}>
          {/* The stock. */}
          <rect
            x={0}
            y={0}
            width={w}
            height={h}
            fill="var(--panel)"
            stroke="var(--line-strong)"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
          {m > 0 && usable.w > 0 && usable.h > 0 && (
            <rect
              x={usable.x}
              y={usable.y}
              width={usable.w}
              height={usable.h}
              fill="none"
              stroke="var(--line-strong)"
              strokeWidth={1}
              strokeDasharray="4 4"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {engraves.map(({ engrave: e, preview }) => (
            <g
              key={`engrave:${e.id}`}
              data-engrave-shown={e.id}
              onClick={onSelectEngrave ? () => onSelectEngrave(e.id) : undefined}
              className={onSelectEngrave ? "cursor-pointer" : undefined}
            >
              <title>{t("engrave", { id: e.id, src: e.src })}</title>
              {preview && (
                // An image is drawn Y down: flipped back inside the bed's Y-up frame, at the engrave's lower-left corner.
                <image
                  href={preview}
                  x={0}
                  y={0}
                  width={e.widthMm}
                  height={e.heightMm}
                  preserveAspectRatio="none"
                  transform={`translate(${e.xMm},${e.yMm + e.heightMm}) scale(1,-1)`}
                />
              )}
              <rect
                x={e.xMm}
                y={e.yMm}
                width={e.widthMm}
                height={e.heightMm}
                fill="none"
                stroke="var(--accent)"
                strokeWidth={highlightEngraveId === e.id ? 2 : 1}
                strokeDasharray="3 2"
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}
          {placed.map((part, i) => {
            const on = highlightPartId === part.partId;
            return (
              <g
                // A placement has no id of its own — two instances of one part are the same part in two
                // places — so the index is the only honest key here.
                key={`${part.partId}:${i}`}
                onClick={onSelectPart ? () => onSelectPart(part.partId) : undefined}
                className={onSelectPart ? "cursor-pointer" : undefined}
              >
                <title>{part.label}</title>
                <polygon
                  points={points(part.outline)}
                  fill={on ? "var(--accent-soft)" : "var(--surface-2)"}
                  stroke="var(--accent)"
                  strokeWidth={on ? 2 : 1}
                  vectorEffect="non-scaling-stroke"
                />
                {part.holes.map((hole, j) => (
                  <polygon
                    key={j}
                    points={points(hole)}
                    // The sheet colour, not "no fill": a hole is stock that stays behind, and painting
                    // it as the part would hide a small part nested inside it.
                    fill="var(--panel)"
                    stroke="var(--accent)"
                    strokeWidth={1}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              </g>
            );
          })}
        </g>
      </svg>
    </div>
  );
}
