/** Exact planar trim predicates. Display tessellation never decides where copper may be placed. */
import type { Vec2 } from "@commandagi/3d-core/kernel/geom";
import type { PlanarTrimSegment } from "@commandagi/3d-core/unwrap/trim";
const TAU = 2 * Math.PI;
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
export function trimPoint(segment: PlanarTrimSegment, t: number): Vec2 {
  if (segment.kind === "line")
    return [
      segment.from[0] + (segment.to[0] - segment.from[0]) * t,
      segment.from[1] + (segment.to[1] - segment.from[1]) * t,
    ];
  const a = segment.startAngle + segment.sweep * t;
  return [
    segment.center[0] + segment.radius * Math.cos(a),
    segment.center[1] + segment.radius * Math.sin(a),
  ];
}
function arcParameter(
  segment: Extract<PlanarTrimSegment, { kind: "arc" }>,
  angle: number,
): number | null {
  const sign = Math.sign(segment.sweep),
    travel = ((((angle - segment.startAngle) * sign) % TAU) + TAU) % TAU;
  return travel <= Math.abs(segment.sweep) + 1e-9 ? travel / Math.abs(segment.sweep) : null;
}
export function trimWitnesses(loops: PlanarTrimSegment[][]): Vec2[] {
  return loops.flatMap((loop) =>
    loop.flatMap((segment) => {
      const points = [trimPoint(segment, 0), trimPoint(segment, 1)];
      if (segment.kind === "arc")
        for (const angle of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
          const t = arcParameter(segment, angle);
          if (t !== null) points.push(trimPoint(segment, t));
        }
      return points;
    }),
  );
}
export function insideTrim(p: Vec2, loops: PlanarTrimSegment[][]): boolean {
  let inside = false;
  for (const loop of loops) {
    let crossings = 0,
      boundary = false;
    for (const edge of loop) {
      if (edge.kind === "line") {
        const delta = sub(edge.to, edge.from),
          offset = sub(p, edge.from),
          den = delta[0] * delta[0] + delta[1] * delta[1],
          t = den ? (offset[0] * delta[0] + offset[1] * delta[1]) / den : 0;
        if (
          Math.abs(cross(delta, offset)) <= 1e-9 * Math.max(1, Math.sqrt(den)) &&
          t >= -1e-9 &&
          t <= 1 + 1e-9
        ) {
          boundary = true;
          break;
        }
        if (
          edge.from[1] > p[1] !== edge.to[1] > p[1] &&
          p[0] <
            edge.from[0] +
              ((p[1] - edge.from[1]) * (edge.to[0] - edge.from[0])) / (edge.to[1] - edge.from[1])
        )
          crossings++;
      } else {
        const dx = p[0] - edge.center[0],
          dy = p[1] - edge.center[1];
        if (
          Math.abs(Math.hypot(dx, dy) - edge.radius) < 1e-9 &&
          arcParameter(edge, Math.atan2(dy, dx)) !== null
        ) {
          boundary = true;
          break;
        }
        const cuts = [0, 1];
        for (const angle of [Math.PI / 2, (3 * Math.PI) / 2]) {
          const t = arcParameter(edge, angle);
          if (t !== null && t > 1e-12 && t < 1 - 1e-12) cuts.push(t);
        }
        cuts.sort((a, b) => a - b);
        const discriminant = edge.radius * edge.radius - dy * dy;
        if (discriminant < 0) continue;
        for (let i = 1; i < cuts.length; i++) {
          const lo = cuts[i - 1]!,
            hi = cuts[i]!,
            a = trimPoint(edge, lo),
            b = trimPoint(edge, hi);
          if (a[1] - p[1] > 1e-10 === b[1] - p[1] > 1e-10) continue;
          for (const x of [
            edge.center[0] - Math.sqrt(discriminant),
            edge.center[0] + Math.sqrt(discriminant),
          ]) {
            let t = arcParameter(edge, Math.atan2(dy, x - edge.center[0]));
            if (t === 0 && hi === 1 && Math.abs(Math.abs(edge.sweep) - TAU) < 1e-9) t = 1;
            if (t !== null && t >= lo - 1e-9 && t <= hi + 1e-9 && x > p[0]) {
              crossings++;
              break;
            }
          }
        }
      }
    }
    if (boundary || crossings % 2 === 1) inside = !inside;
  }
  return inside;
}
/** Segment parameters where the authored segment meets the exact trim boundary. */
export function trimIntersections(a: Vec2, b: Vec2, loops: PlanarTrimSegment[][]): number[] {
  const delta = sub(b, a),
    out: number[] = [];
  for (const loop of loops)
    for (const edge of loop) {
      if (edge.kind === "line") {
        const e = sub(edge.to, edge.from),
          den = cross(delta, e);
        if (Math.abs(den) < 1e-15) continue;
        const offset = sub(edge.from, a),
          t = cross(offset, e) / den,
          v = cross(offset, delta) / den;
        if (t > 0 && t < 1 && v >= -1e-9 && v <= 1 + 1e-9) out.push(t);
      } else {
        const offset = sub(a, edge.center),
          aa = delta[0] ** 2 + delta[1] ** 2,
          bb = 2 * (offset[0] * delta[0] + offset[1] * delta[1]),
          cc = offset[0] ** 2 + offset[1] ** 2 - edge.radius ** 2,
          disc = bb * bb - 4 * aa * cc;
        if (aa === 0 || disc < 0) continue;
        for (const t of [(-bb - Math.sqrt(disc)) / (2 * aa), (-bb + Math.sqrt(disc)) / (2 * aa)])
          if (
            t > 0 &&
            t < 1 &&
            arcParameter(edge, Math.atan2(offset[1] + delta[1] * t, offset[0] + delta[0] * t)) !==
              null
          )
            out.push(t);
      }
    }
  return out;
}
