/**
 * The Vec2 boundary between the kernel and the 2D substrate.
 *
 * `@commandagi/2d-core` speaks `{x, y}` points; this package's kernel geometry (`kernel/geom.ts`)
 * speaks `[x, y]` tuples. The curve math lives in graphics (`geometry/curves`), and the adapters in
 * this directory convert at the call, so nothing on either side re-derives a curve.
 */
import type { Vec2 as XY } from "@commandagi/2d-core";
import type { Vec2 } from "../../kernel/geom";

export const toXY = (p: Vec2): XY => ({ x: p[0], y: p[1] });
export const fromXY = (p: XY): Vec2 => [p.x, p.y];
