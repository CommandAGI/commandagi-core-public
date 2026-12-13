"use client";

import { useCallback, useRef, useState } from "react";

export interface Camera {
  x: number;
  y: number;
  scale: number;
}

const MIN_SCALE = 0.2;
const MAX_SCALE = 2.5;

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

/**
 * Pan/zoom camera for the transformed node layer. The transform is `translate(x,y) scale(scale)` with
 * `transform-origin: 0 0`, so world→screen is `s = w*scale + {x,y}` and the inverse is
 * `w = (s - {x,y})/scale`. Screen coords passed in are relative to the editor wrapper.
 */
export function usePanZoom(initial?: Partial<Camera>) {
  const [camera, setCamera] = useState<Camera>({
    x: initial?.x ?? 0,
    y: initial?.y ?? 0,
    scale: initial?.scale ?? 1,
  });
  const ref = useRef(camera);
  ref.current = camera;

  const screenToWorld = useCallback((sx: number, sy: number) => {
    const c = ref.current;
    return { x: (sx - c.x) / c.scale, y: (sy - c.y) / c.scale };
  }, []);

  const worldToScreen = useCallback((wx: number, wy: number) => {
    const c = ref.current;
    return { x: wx * c.scale + c.x, y: wy * c.scale + c.y };
  }, []);

  /** Cursor-anchored zoom: the world point under (sx,sy) stays fixed. */
  const zoomAt = useCallback((factor: number, sx: number, sy: number) => {
    setCamera((c) => {
      const next = clamp(c.scale * factor, MIN_SCALE, MAX_SCALE);
      if (next === c.scale) return c;
      const wx = (sx - c.x) / c.scale;
      const wy = (sy - c.y) / c.scale;
      return { scale: next, x: sx - wx * next, y: sy - wy * next };
    });
  }, []);

  const panBy = useCallback((dx: number, dy: number) => {
    setCamera((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
  }, []);

  /** Fit a world-bounds rect into a viewport of the given pixel size (with padding). */
  const fitTo = useCallback(
    (
      bounds: { minX: number; minY: number; maxX: number; maxY: number },
      vw: number,
      vh: number,
      pad = 60,
    ) => {
      const bw = Math.max(1, bounds.maxX - bounds.minX);
      const bh = Math.max(1, bounds.maxY - bounds.minY);
      // A short viewport (the graph dock in the bottom region) keeps a margin in proportion, not a fixed 60px that
      // would leave nothing to fit into and send the zoom to its minimum.
      const px = Math.min(pad, vw / 8), py = Math.min(pad, vh / 8);
      const scale = clamp(Math.min((vw - px * 2) / bw, (vh - py * 2) / bh), MIN_SCALE, MAX_SCALE);
      const cx = (bounds.minX + bounds.maxX) / 2;
      const cy = (bounds.minY + bounds.maxY) / 2;
      setCamera({ scale, x: vw / 2 - cx * scale, y: vh / 2 - cy * scale });
    },
    [],
  );

  return {
    camera,
    cameraRef: ref,
    setCamera,
    screenToWorld,
    worldToScreen,
    zoomAt,
    panBy,
    fitTo,
    MIN_SCALE,
    MAX_SCALE,
  };
}
