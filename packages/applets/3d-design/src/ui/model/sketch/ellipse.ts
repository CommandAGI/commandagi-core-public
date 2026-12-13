/**
 * Ellipse geometry, over the kernel's `[x, y]` tuples.
 *
 * THE MATH IS `@commandagi/2d-core/geometry/curves/ellipse` (moved 2026-09-11, S2): the
 * centre/focus/minor-radius derivation, the ellipse parameter, sampling and the Newton closest point.
 * This is the tuple adapter for the kernel-side callers (loops, ops, edit, build, projections, the
 * viewport), so they are unchanged — including the ones that read `frame.majorDir[0]`.
 */
import {
  closestOnEllipse as closestOnEllipse2D,
  ellipseFrame as ellipseFrame2D,
  ellipseParam as ellipseParam2D,
  ellipsePoint as ellipsePoint2D,
  focusFor as focusFor2D,
  sampleEllipse as sampleEllipse2D,
  sampleEllipseArc as sampleEllipseArc2D,
  type EllipseFrame as EllipseFrame2D,
} from "@commandagi/2d-core/geometry/curves";
import type { Vec2 } from "../../kernel/geom";
import { fromXY, toXY } from "./curve-adapter";

/** An ellipse in the form every consumer actually wants. See graphics' `EllipseFrame`. */
export interface EllipseFrame {
  center: Vec2;
  /** Unit vector along the major axis. */
  majorDir: Vec2;
  /** Unit vector along the minor axis (majorDir rotated +90 deg). */
  minorDir: Vec2;
  /** Semi-major axis length. */
  a: number;
  /** Semi-minor axis length. */
  b: number;
  /** Rotation of the major axis from +u, in radians. */
  rotation: number;
}

const frameFromXY = (f: EllipseFrame2D): EllipseFrame => ({
  center: fromXY(f.center),
  majorDir: fromXY(f.majorDir),
  minorDir: fromXY(f.minorDir),
  a: f.a,
  b: f.b,
  rotation: f.rotation,
});
const frameToXY = (f: EllipseFrame): EllipseFrame2D => ({
  center: toXY(f.center),
  majorDir: toXY(f.majorDir),
  minorDir: toXY(f.minorDir),
  a: f.a,
  b: f.b,
  rotation: f.rotation,
});

export function ellipseFrame(center: Vec2, focus: Vec2, minorRadius: number): EllipseFrame {
  return frameFromXY(ellipseFrame2D(toXY(center), toXY(focus), minorRadius));
}

export function focusFor(center: Vec2, a: number, b: number, rotation: number): Vec2 {
  return fromXY(focusFor2D(toXY(center), a, b, rotation));
}

export function ellipsePoint(f: EllipseFrame, theta: number): Vec2 {
  return fromXY(ellipsePoint2D(frameToXY(f), theta));
}

export function ellipseParam(f: EllipseFrame, p: Vec2): number {
  return ellipseParam2D(frameToXY(f), toXY(p));
}

export function sampleEllipse(f: EllipseFrame, n = 64): Vec2[] {
  return sampleEllipse2D(frameToXY(f), n).map(fromXY);
}

export function sampleEllipseArc(f: EllipseFrame, start: Vec2, end: Vec2, n = 32): Vec2[] {
  return sampleEllipseArc2D(frameToXY(f), toXY(start), toXY(end), n).map(fromXY);
}

export function closestOnEllipse(f: EllipseFrame, p: Vec2): Vec2 {
  return fromXY(closestOnEllipse2D(frameToXY(f), toXY(p)));
}
