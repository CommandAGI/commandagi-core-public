/**
 * PAINT SAMPLING — one implementation of "what colour is this pixel of this paint".
 *
 * It lives on its own because BOTH the composition runtime (a `paint` plan node) and the reference
 * backend (a path's fill) need it, and writing it twice is precisely the duplication this package
 * exists to remove. Any backend that cannot express a paint natively falls back to this and reports
 * that it did.
 */

import type { Rgba } from "../color/css.js";
import { getSample, type Sample, type Surface2D } from "../image/surface.js";
import { applyPoint, invert, type Mat2D, type Vec2 } from "./geometry.js";
import type { GradientSpread, ImageRef, Paint } from "./scene.js";

/** Writes the colour at a device pixel into `out`; returns false when the paint does not cover it. */
export type PaintSampler = (x: number, y: number, out: Sample) => boolean;

export interface PaintSamplerContext {
  /** device pixel -> paint space. Absent means device space IS paint space. */
  deviceToPaint: Mat2D | null;
  resolveImage: (ref: ImageRef) => Surface2D | null;
  /** Called when an asset could not be resolved, so the caller can record a degradation. */
  onUnresolved?: (ref: ImageRef) => void;
  /** Called with the digest of every asset actually read. */
  onAsset?: (digest: string) => void;
}

export function spreadOffset(t: number, mode: GradientSpread | undefined): number {
  switch (mode) {
    case "repeat":
      return ((t % 1) + 1) % 1;
    case "reflect": {
      const m = ((t % 2) + 2) % 2;
      return m > 1 ? 2 - m : m;
    }
    default:
      return t < 0 ? 0 : t > 1 ? 1 : t;
  }
}

/** Linear interpolation between the two stops bracketing `t`. Stops need not be pre-sorted. */
export function sampleStops(
  stops: readonly { offset: number; color: Rgba }[],
  t: number,
  out: Sample,
): void {
  if (!stops.length) {
    out[0] = out[1] = out[2] = out[3] = 0;
    return;
  }
  const sorted = stops.length > 1 && stops.some((s, i) => i > 0 && s.offset < stops[i - 1]!.offset)
    ? [...stops].sort((a, b) => a.offset - b.offset)
    : stops;
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  let a = first;
  let b = last;
  if (t <= first.offset) {
    a = b = first;
  } else if (t >= last.offset) {
    a = b = last;
  } else {
    for (let i = 0; i + 1 < sorted.length; i++) {
      if (t >= sorted[i]!.offset && t <= sorted[i + 1]!.offset) {
        a = sorted[i]!;
        b = sorted[i + 1]!;
        break;
      }
    }
  }
  const span = b.offset - a.offset;
  const u = span > 0 ? (t - a.offset) / span : 0;
  out[0] = a.color[0] + (b.color[0] - a.color[0]) * u;
  out[1] = a.color[1] + (b.color[1] - a.color[1]) * u;
  out[2] = a.color[2] + (b.color[2] - a.color[2]) * u;
  out[3] = a.color[3] + (b.color[3] - a.color[3]) * u;
}

export function makePaintSampler(paint: Paint, ctx: PaintSamplerContext): PaintSampler | null {
  const toPaint = (x: number, y: number): Vec2 =>
    ctx.deviceToPaint ? applyPoint(ctx.deviceToPaint, { x: x + 0.5, y: y + 0.5 }) : { x: x + 0.5, y: y + 0.5 };

  switch (paint.kind) {
    case "none":
      return null;

    case "solid": {
      const c = paint.color;
      return (_x, _y, out) => {
        out[0] = c[0];
        out[1] = c[1];
        out[2] = c[2];
        out[3] = c[3];
        return true;
      };
    }

    case "linear": {
      const gi = paint.transform ? invert(paint.transform) : null;
      const dx = paint.to.x - paint.from.x;
      const dy = paint.to.y - paint.from.y;
      const len2 = dx * dx + dy * dy || 1;
      return (x, y, out) => {
        let p = toPaint(x, y);
        if (gi) p = applyPoint(gi, p);
        const t = ((p.x - paint.from.x) * dx + (p.y - paint.from.y) * dy) / len2;
        sampleStops(paint.stops, spreadOffset(t, paint.spread), out);
        return true;
      };
    }

    case "radial": {
      const gi = paint.transform ? invert(paint.transform) : null;
      const r = Math.max(1e-6, paint.radius);
      const f = paint.focal ?? paint.center;
      const cdx = f.x - paint.center.x;
      const cdy = f.y - paint.center.y;
      const concentric = Math.hypot(cdx, cdy) < 1e-9;
      return (x, y, out) => {
        let p = toPaint(x, y);
        if (gi) p = applyPoint(gi, p);
        let t: number;
        if (concentric) {
          t = Math.hypot(p.x - paint.center.x, p.y - paint.center.y) / r;
        } else {
          // SVG's focal radial: cast a ray from the focus through the point and find where it meets the
          // end circle. The offset is the reciprocal of that parameter — 0 at the focus, 1 on the circle.
          const ddx = p.x - f.x;
          const ddy = p.y - f.y;
          const a = ddx * ddx + ddy * ddy;
          const b = 2 * (cdx * ddx + cdy * ddy);
          const c = cdx * cdx + cdy * cdy - r * r;
          const disc = b * b - 4 * a * c;
          if (a < 1e-12 || disc < 0) {
            t = 0;
          } else {
            const tPrime = (-b + Math.sqrt(disc)) / (2 * a);
            t = tPrime > 1e-9 ? 1 / tPrime : 1;
          }
        }
        sampleStops(paint.stops, spreadOffset(t, paint.spread), out);
        return true;
      };
    }

    case "conic": {
      const gi = paint.transform ? invert(paint.transform) : null;
      return (x, y, out) => {
        let p = toPaint(x, y);
        if (gi) p = applyPoint(gi, p);
        const a = Math.atan2(p.y - paint.center.y, p.x - paint.center.x) - paint.startAngle;
        sampleStops(paint.stops, ((a / (Math.PI * 2)) % 1 + 1) % 1, out);
        return true;
      };
    }

    case "pattern": {
      const tile = ctx.resolveImage(paint.image);
      if (!tile) {
        ctx.onUnresolved?.(paint.image);
        return null;
      }
      if (paint.image.digest) ctx.onAsset?.(paint.image.digest);
      const tw = tile.descriptor.extent.width;
      const th = tile.descriptor.extent.height;
      if (!tw || !th) return null;
      const gi = paint.transform ? invert(paint.transform) : null;
      const opacity = paint.opacity ?? 1;
      const repeat = paint.repeat ?? "repeat";
      return (x, y, out) => {
        let p = toPaint(x, y);
        if (gi) p = applyPoint(gi, p);
        const ix = Math.floor(p.x);
        const iy = Math.floor(p.y);
        if (repeat === "no-repeat" && (ix < 0 || iy < 0 || ix >= tw || iy >= th)) return false;
        const sx = repeat === "repeat-y" ? ix : ((ix % tw) + tw) % tw;
        const sy = repeat === "repeat-x" ? iy : ((iy % th) + th) % th;
        if (sx < 0 || sy < 0 || sx >= tw || sy >= th) return false;
        getSample(tile, sx, sy, out);
        out[3] *= opacity;
        return true;
      };
    }
  }
}
