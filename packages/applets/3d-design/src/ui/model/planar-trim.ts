import type { Vec2, Vec3 } from "@commandagi/3d-core/kernel/geom";
import type { UnwrapChart } from "@commandagi/3d-core/unwrap/chart";
import type { PlanarTrim, PlanarTrimSegment } from "@commandagi/3d-core/unwrap/trim";
import { v3 } from "@commandagi/3d-core/unwrap/surface";
import type { OccApi, FaceHandle } from "../kernel/occ/api";
import { captureFaceRef } from "./topology";

export function trimEnd(segment: PlanarTrimSegment, end = false): Vec2 {
  if (segment.kind === "line") return end ? segment.to : segment.from;
  const angle = segment.startAngle + (end ? segment.sweep : 0);
  return [
    segment.center[0] + segment.radius * Math.cos(angle),
    segment.center[1] + segment.radius * Math.sin(angle),
  ];
}
function reverse(segment: PlanarTrimSegment): PlanarTrimSegment {
  return segment.kind === "line"
    ? { kind: "line", from: segment.to, to: segment.from }
    : { ...segment, startAngle: segment.startAngle + segment.sweep, sweep: -segment.sweep };
}
function area(loop: PlanarTrimSegment[]): number {
  return loop.reduce((sum, segment) => {
    const from = trimEnd(segment),
      to = trimEnd(segment, true);
    return (
      sum +
      (segment.kind === "line"
        ? from[0] * to[1] - to[0] * from[1]
        : segment.center[0] * (to[1] - from[1]) -
          segment.center[1] * (to[0] - from[0]) +
          segment.radius ** 2 * segment.sweep) /
        2
    );
  }, 0);
}
const close = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
const tau = 2 * Math.PI;
const positive = (angle: number) => ((angle % tau) + tau) % tau;

/** Exact elementary BREP boundaries. Display polylines never define an authored trim. */
export function analyticPlanarFace(
  occ: OccApi,
  face: FaceHandle,
  id: string,
  featureId?: string,
): {
  chart: UnwrapChart;
  curvedTrim: PlanarTrim;
  trimLoops?: Vec2[][];
} {
  if (occ.getFaceType(face) !== "plane") throw new Error("Select a planar face.");
  const geometry = occ.getEdges(face).map((edge) => occ.getEdgeGeometryData(edge));
  if (!geometry.length || geometry.some((edge) => !["line", "circle", "arc"].includes(edge.type))) {
    throw new Error("The planar face has a boundary curve whose exact trim is not supported.");
  }
  const origin = occ.faceCenter(face),
    axis = v3.normalize(occ.faceNormal(face));
  const firstLine = geometry.find((edge) => edge.type === "line");
  const xAxis =
    firstLine?.type === "line"
      ? v3.normalize(v3.sub(firstLine.end, firstLine.start))
      : v3.normalize(v3.cross(Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0], axis));
  const yAxis = v3.normalize(v3.cross(axis, xAxis));
  const project = (point: Vec3): Vec2 => {
    const delta = v3.sub(point, origin);
    if (Math.abs(v3.dot(delta, axis)) > 1e-6) throw new Error("The face boundary is not planar.");
    return [v3.dot(delta, xAxis), v3.dot(delta, yAxis)];
  };
  const segments: PlanarTrimSegment[] = geometry.map((edge) => {
    if (edge.type === "line")
      return { kind: "line", from: project(edge.start), to: project(edge.end) };
    if (edge.type !== "circle" && edge.type !== "arc")
      throw new Error("Unsupported boundary curve.");
    if (
      Math.abs(Math.abs(v3.dot(v3.normalize(edge.normal), axis)) - 1) > 1e-7 ||
      !(edge.radius > 0)
    )
      throw new Error("The circular boundary is not planar.");
    const center = project(edge.center);
    if (edge.type === "circle")
      return { kind: "arc", center, radius: edge.radius, startAngle: 0, sweep: tau };
    const start = project(edge.start);
    const sweep = edge.angle * (v3.dot(edge.normal, axis) >= 0 ? 1 : -1);
    const result: PlanarTrimSegment = {
      kind: "arc",
      center,
      radius: edge.radius,
      startAngle: Math.atan2(start[1] - center[1], start[0] - center[0]),
      sweep,
    };
    if (
      !Number.isFinite(sweep) ||
      Math.abs(sweep) > tau + 1e-7 ||
      !close(trimEnd(result, true), project(edge.end))
    )
      throw new Error("The circular trim has inconsistent endpoints.");
    return result;
  });
  const remaining = new Set(segments.map((_, i) => i));
  const loops: PlanarTrimSegment[][] = [];
  while (remaining.size) {
    const first = remaining.values().next().value!;
    remaining.delete(first);
    const loop = [segments[first]!];
    const start = trimEnd(loop[0]!);
    let end = trimEnd(loop[0]!, true);
    while (!close(start, end)) {
      const candidates = [...remaining].filter(
        (i) => close(trimEnd(segments[i]!), end) || close(trimEnd(segments[i]!, true), end),
      );
      if (candidates.length !== 1) throw new Error("The face boundary branches or is open.");
      const next = candidates[0]!;
      remaining.delete(next);
      const segment = close(trimEnd(segments[next]!), end)
        ? segments[next]!
        : reverse(segments[next]!);
      loop.push(segment);
      end = trimEnd(segment, true);
    }
    loops.push(loop);
  }
  loops.sort((a, b) => Math.abs(area(b)) - Math.abs(area(a)));
  for (let i = 0; i < loops.length; i++) {
    if (area(loops[i]!) > 0 !== (i === 0)) loops[i] = loops[i]!.reverse().map(reverse);
  }
  const totalArea = loops.reduce((sum, loop) => sum + area(loop), 0);
  if (!(totalArea > 0) || Math.abs(totalArea - occ.faceArea(face)) > 1e-6 * Math.max(1, totalArea))
    throw new Error("The face boundary does not describe one bounded planar region.");
  const rect = planarTrimBounds({ loops });
  return {
    chart: {
      id,
      source: captureFaceRef(occ, face, featureId),
      surface: { kind: "plane", origin, axis, xAxis, yAxis },
      rect,
    },
    curvedTrim: { loops },
    ...(segments.every((segment) => segment.kind === "line")
      ? { trimLoops: loops.map((loop) => loop.map((segment) => trimEnd(segment))) }
      : {}),
  };
}

export function planarTrimBounds(trim: PlanarTrim) {
  const points = trim.loops.flat().flatMap((segment) => {
    const ends = [trimEnd(segment), trimEnd(segment, true)];
    if (segment.kind === "arc")
      for (const angle of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
        const distance = positive((angle - segment.startAngle) * Math.sign(segment.sweep));
        if (distance <= Math.abs(segment.sweep) + 1e-9)
          ends.push([
            segment.center[0] + segment.radius * Math.cos(angle),
            segment.center[1] + segment.radius * Math.sin(angle),
          ]);
      }
    return ends;
  });
  const us = points.map((p) => p[0]),
    vs = points.map((p) => p[1]);
  return {
    uMin: Math.min(...us),
    uMax: Math.max(...us),
    vMin: Math.min(...vs),
    vMax: Math.max(...vs),
  };
}
