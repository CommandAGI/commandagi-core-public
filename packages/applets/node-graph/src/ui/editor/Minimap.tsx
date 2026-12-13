"use client";

import * as React from "react";
import type { NGNode } from "../types";
import { NODE_WIDTH, graphBounds, nodeHeight } from "./layout";
import type { Camera } from "./usePanZoom";

/**
 * Bottom-right overview: a scaled map of all node bounds with a viewport rectangle. Click/drag to
 * recenter the camera on that world point. Strictly monochrome (panel/line/text tokens).
 *
 * It is SMALLER than it was, and it is now TOGGLEABLE (off by default on a coarse pointer — see
 * `NodeGraphEditor`). A 168×112 panel parked in the corner of a 240px-tall pane was covering a fifth of
 * the canvas to show a picture of the canvas, which on a phone is most of the reason there was nothing
 * left to look at. Small enough to orient by, small enough to ignore.
 */
export function Minimap({
  nodes,
  selectedIds,
  camera,
  viewportW,
  viewportH,
  onJump,
}: {
  nodes: NGNode[];
  selectedIds: Set<string>;
  camera: Camera;
  viewportW: number;
  viewportH: number;
  onJump: (worldX: number, worldY: number) => void;
}) {
  const W = 124;
  const H = 82;
  const PAD = 6;

  const { scale, offX, offY, bounds } = React.useMemo(() => {
    const b = graphBounds(nodes);
    // include the current viewport in the mapped area so the box is always visible.
    const vMinX = -camera.x / camera.scale;
    const vMinY = -camera.y / camera.scale;
    const vMaxX = (viewportW - camera.x) / camera.scale;
    const vMaxY = (viewportH - camera.y) / camera.scale;
    const minX = Math.min(b.minX, vMinX);
    const minY = Math.min(b.minY, vMinY);
    const maxX = Math.max(b.maxX, vMaxX);
    const maxY = Math.max(b.maxY, vMaxY);
    const bw = Math.max(1, maxX - minX);
    const bh = Math.max(1, maxY - minY);
    const s = Math.min((W - PAD * 2) / bw, (H - PAD * 2) / bh);
    return {
      scale: s,
      offX: PAD - minX * s + (W - PAD * 2 - bw * s) / 2,
      offY: PAD - minY * s + (H - PAD * 2 - bh * s) / 2,
      bounds: { minX, minY, maxX, maxY },
    };
  }, [nodes, camera, viewportW, viewportH]);

  const mapX = (wx: number) => wx * scale + offX;
  const mapY = (wy: number) => wy * scale + offY;

  const jumpFromEvent = (e: React.PointerEvent) => {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    onJump((px - offX) / scale, (py - offY) / scale);
  };

  if (!nodes.length) return null;

  return (
    <svg
      width={W}
      height={H}
      className="border-line bg-panel/90 rounded-2xl border backdrop-blur"
      style={{ touchAction: "none", cursor: "pointer" }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        jumpFromEvent(e);
      }}
      onPointerMove={(e) => {
        if (e.buttons) jumpFromEvent(e);
      }}
    >
      {nodes.map((n) => (
        <rect
          key={n.id}
          x={mapX(n.x)}
          y={mapY(n.y)}
          width={Math.max(2, NODE_WIDTH * scale)}
          height={Math.max(2, nodeHeight(n) * scale)}
          rx={1.5}
          fill={selectedIds.has(n.id) ? "var(--accent)" : "var(--text-soft)"}
          fillOpacity={selectedIds.has(n.id) ? 0.9 : 0.5}
        />
      ))}
      {/* viewport rectangle */}
      <rect
        x={mapX(-camera.x / camera.scale)}
        y={mapY(-camera.y / camera.scale)}
        width={(viewportW / camera.scale) * scale}
        height={(viewportH / camera.scale) * scale}
        fill="none"
        stroke="var(--text)"
        strokeWidth={1.2}
        rx={2}
      />
    </svg>
  );
}
