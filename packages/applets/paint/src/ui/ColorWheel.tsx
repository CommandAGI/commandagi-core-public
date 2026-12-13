"use client";

/**
 * A REAL, INTERACTIVE HSV COLOR WHEEL — no `ColorWheel` existed anywhere in the repo before this file
 * (checked before writing it); every other editor's color picker is a swatch row or a browser
 * `<input type="color">`. Hue is the angle around the wheel, saturation is the radius (0 at the center,
 * full at the rim), both drawn at a fixed `v=1` — exactly the classic "color wheel" look, where value
 * lives in the separate slider below (`ColorPanel.tsx` renders that; this component owns only the wheel).
 *
 * The gradient is computed once into an `ImageData` and redrawn only on resize (`size` change) — dragging
 * moves a small cursor dot via CSS transform, not a redraw, so a drag stays cheap regardless of `size`.
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import { hsvToRgb, rgbToRgb255, wrapHue, type Hsv } from "./color";

export interface ColorWheelProps {
  /** Hue/saturation come from here; `v` is read only to size the swatch — the wheel itself never edits it. */
  hsv: Hsv;
  /** Fired with a NEW `{h, s}` (the caller merges in its own `v`). */
  onChange: (hs: { h: number; s: number }) => void;
  size?: number;
  className?: string;
  /**
   * The wheel's accessible name. Required rather than a baked-in English default — this is a bare
   * internal component with no translator of its own (mirrors `@commandagi/ui`'s own house rule for
   * presentation-only components, e.g. `DropMenu`'s `label`), so the one caller that DOES have a
   * translator (`ColorPanel.tsx`) supplies it.
   */
  ariaLabel: string;
}

export function ColorWheel({ hsv, onChange, size = 176, className, ariaLabel }: ColorWheelProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragging = useRef(false);

  // The wheel's own device-pixel resolution — drawn once per size (and DPR) change, independent of drags.
  const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const px = useMemo(() => Math.max(1, Math.round(size * dpr)), [size, dpr]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const image = ctx.createImageData(px, px);
    const r = px / 2;
    for (let y = 0; y < px; y++) {
      const dy = y + 0.5 - r;
      for (let x = 0; x < px; x++) {
        const dx = x + 0.5 - r;
        const dist = Math.hypot(dx, dy);
        const i = (y * px + x) * 4;
        if (dist > r) {
          image.data[i + 3] = 0;
          continue;
        }
        const h = wrapHue((Math.atan2(dy, dx) * 180) / Math.PI);
        const s = Math.min(1, dist / r);
        const [rr, gg, bb] = rgbToRgb255(hsvToRgb({ h, s, v: 1 }));
        image.data[i] = rr;
        image.data[i + 1] = gg;
        image.data[i + 2] = bb;
        image.data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
  }, [px]);

  const pickFrom = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const dx = clientX - cx;
      const dy = clientY - cy;
      const r = rect.width / 2;
      const dist = Math.min(r, Math.hypot(dx, dy));
      const h = wrapHue((Math.atan2(dy, dx) * 180) / Math.PI);
      const s = r > 0 ? dist / r : 0;
      onChange({ h, s });
    },
    [onChange],
  );

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragging.current = true;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pickFrom(e.clientX, e.clientY);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragging.current) return;
    pickFrom(e.clientX, e.clientY);
  };
  const onPointerUp = () => {
    dragging.current = false;
  };

  // Cursor dot position, purely CSS — no canvas redraw for this.
  const angleRad = (hsv.h * Math.PI) / 180;
  const radiusFrac = Math.min(1, Math.max(0, hsv.s));
  const cursorLeft = 50 + Math.cos(angleRad) * radiusFrac * 50;
  const cursorTop = 50 + Math.sin(angleRad) * radiusFrac * 50;
  const [cr, cg, cb] = rgbToRgb255(hsvToRgb(hsv));

  return (
    <div className={className} style={{ position: "relative", width: size, height: size }}>
      <canvas
        ref={canvasRef}
        role="slider"
        aria-label={ariaLabel}
        aria-valuenow={Math.round(hsv.h)}
        style={{ width: size, height: size, borderRadius: "50%", display: "block", touchAction: "none" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
      />
      <div
        aria-hidden
        style={{
          position: "absolute",
          left: `${cursorLeft}%`,
          top: `${cursorTop}%`,
          width: 14,
          height: 14,
          borderRadius: "50%",
          border: "2px solid #fff",
          boxShadow: "0 0 0 1px rgba(0,0,0,0.35), 0 1px 3px rgba(0,0,0,0.4)",
          background: `rgb(${cr}, ${cg}, ${cb})`,
          transform: "translate(-50%, -50%)",
          pointerEvents: "none",
        }}
      />
    </div>
  );
}
