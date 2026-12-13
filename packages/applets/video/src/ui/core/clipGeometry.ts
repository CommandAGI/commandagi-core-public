// ---------------------------------------------------------------------------
// Clip on-screen geometry
// ---------------------------------------------------------------------------
// Replicates the compositor's fit + transform math so the UI can draw a gizmo
// that exactly tracks where a clip is rendered in the program frame.
// ---------------------------------------------------------------------------

import { Clip, Transform } from "../../types";

export interface SourceSize {
  w: number;
  h: number;
}

/** fit/stretch base scale, matching Compositor.baseScale. */
export function baseScale(
  sw: number,
  sh: number,
  fw: number,
  fh: number,
  fit: "fit" | "stretch" | "fill",
): { sx: number; sy: number } {
  sw = sw || fw;
  sh = sh || fh;
  if (fit === "stretch") return { sx: fw / sw, sy: fh / sh };
  const s = fit === "fill" ? Math.max(fw / sw, fh / sh) : Math.min(fw / sw, fh / sh);
  return { sx: s, sy: s };
}

export function fitForClip(clip: Clip): "fit" | "stretch" {
  return clip.kind === "text" || clip.kind === "shape" ? "stretch" : "fit";
}

/** Clip rectangle in project pixels: half-extents, center, rotation (radians). */
export function clipRect(
  transform: Transform,
  sw: number,
  sh: number,
  fw: number,
  fh: number,
  fit: "fit" | "stretch" | "fill",
) {
  const { sx, sy } = baseScale(sw, sh, fw, fh, fit);
  const w = sw * sx * transform.scaleX;
  const h = sh * sy * transform.scaleY;
  return {
    cx: fw / 2 + transform.x,
    cy: fh / 2 + transform.y,
    halfW: w / 2,
    halfH: h / 2,
    rot: (transform.rotation * Math.PI) / 180,
    unitW: sw * sx, // width at scale = 1
    unitH: sh * sy,
  };
}

/** The four corners (TL, TR, BR, BL) in project pixels. */
export function clipCorners(
  transform: Transform,
  sw: number,
  sh: number,
  fw: number,
  fh: number,
  fit: "fit" | "stretch" | "fill",
) {
  const r = clipRect(transform, sw, sh, fw, fh, fit);
  const cos = Math.cos(r.rot),
    sin = Math.sin(r.rot);
  const rotate = (lx: number, ly: number) => ({
    x: r.cx + lx * cos - ly * sin,
    y: r.cy + lx * sin + ly * cos,
  });
  return {
    rect: r,
    corners: [
      rotate(-r.halfW, -r.halfH),
      rotate(r.halfW, -r.halfH),
      rotate(r.halfW, r.halfH),
      rotate(-r.halfW, r.halfH),
    ],
    top: rotate(0, -r.halfH),
  };
}
