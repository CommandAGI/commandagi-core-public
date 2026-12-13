import type { Vec2, Vec3 } from "@commandagi/3d-core/kernel/geom";
import type { UnwrapChart } from "@commandagi/3d-core/unwrap/chart";
import { v3 } from "@commandagi/3d-core/unwrap/surface";
import type { OccApi, FaceHandle } from "../kernel/occ/api";
import type { DocumentObservation } from "@commandagi/3d-core/observation";
import { payloadKernel } from "../kernel/occ/payload";
import type { PlanarTrim } from "@commandagi/3d-core/unwrap/trim";
import { analyticPlanarFace, trimEnd, planarTrimBounds } from "./planar-trim";

export interface PlanarFacePick {
  bodyId: string;
  featureId?: string;
  point: Vec3;
  chart: UnwrapChart;
  trimLoops?: Vec2[][];
  curvedTrim?: PlanarTrim;
}

export const planarFaceChart = analyticPlanarFace;

/** A rectangular atlas patch must be proved from topology, never from the display mesh's bounds. */
export function rectangularFaceChart(
  occ: OccApi,
  face: FaceHandle,
  id: string,
  featureId?: string,
): UnwrapChart {
  if (occ.getFaceType(face) !== "plane") throw new Error("Select a planar face.");
  const edges = occ.getEdges(face);
  if (edges.length !== 4 || edges.some((edge) => occ.getEdgeType(edge) !== "line")) {
    throw new Error("Select a rectangular face with four straight edges and no holes.");
  }
  const { chart, trimLoops } = planarFaceChart(occ, face, id, featureId);
  const points = trimLoops![0]!;
  if (trimLoops!.length !== 1 || points.length !== 4)
    throw new Error("The face boundary is not a rectangle.");
  const rect = chart.rect;
  const width = rect.uMax - rect.uMin,
    height = rect.vMax - rect.vMin;
  const tolerance = 1e-7 * Math.max(1, width, height);
  const corners = new Set(
    points.map(([u, v]) => {
      const ui =
        Math.abs(u - rect.uMin) <= tolerance ? 0 : Math.abs(u - rect.uMax) <= tolerance ? 1 : -1;
      const vi =
        Math.abs(v - rect.vMin) <= tolerance ? 0 : Math.abs(v - rect.vMax) <= tolerance ? 1 : -1;
      if (ui < 0 || vi < 0) throw new Error("The face boundary is not a rectangle.");
      return `${ui},${vi}`;
    }),
  );
  if (
    width <= tolerance ||
    height <= tolerance ||
    corners.size !== 4 ||
    Math.abs(occ.faceArea(face) - width * height) > tolerance * Math.max(width, height)
  ) {
    throw new Error("The face has a cutout or is not a bounded rectangle.");
  }
  return chart;
}

/** Re-check saved charts against today's source file before treating mounted copper as located. */
export function validatePlanarFaceCharts(
  observation: unknown,
  charts: readonly UnwrapChart[],
  trims: Readonly<Record<string, readonly (readonly Vec2[])[]>> = {},
  curvedTrims: Readonly<Record<string, PlanarTrim>> = {},
): string[] {
  if (charts.length === 0) return [];
  const near = (a: number, b: number) =>
    Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-6;
  const samePoint = (a: Vec3, b: Vec3) =>
    a.length === 3 && b.length === 3 && a.every((x, i) => near(x, b[i]!));
  const corners = (chart: UnwrapChart): Vec3[] => {
    if (chart.surface.kind !== "plane") throw new Error("The stored chart is not planar.");
    const { origin, xAxis, yAxis, axis } = chart.surface;
    if (
      !near(v3.len(xAxis), 1) ||
      !near(v3.len(yAxis), 1) ||
      !near(v3.len(axis), 1) ||
      !near(v3.dot(xAxis, yAxis), 0) ||
      !samePoint(v3.cross(xAxis, yAxis), axis)
    ) {
      throw new Error("The stored plane frame is invalid.");
    }
    const { uMin, uMax, vMin, vMax } = chart.rect;
    if (![uMin, uMax, vMin, vMax].every(Number.isFinite) || uMax <= uMin || vMax <= vMin) {
      throw new Error("The stored face bounds are invalid.");
    }
    return [
      [uMin, vMin],
      [uMax, vMin],
      [uMax, vMax],
      [uMin, vMax],
    ].map(([u, v]) => v3.add(origin, v3.add(v3.scale(xAxis, u!), v3.scale(yAxis, v!))));
  };
  try {
    const observed = observation as DocumentObservation;
    if (
      !observed ||
      !Array.isArray(observed.bodies) ||
      !observed.errors ||
      Object.keys(observed.errors).length
    ) {
      return [
        "The CAD source has no successful geometry observation. Rebuild it before using mounted copper.",
      ];
    }
    const { occ, bodyHandles } = payloadKernel(observed);
    return charts.flatMap((chart) => {
      try {
        const source = chart.source;
        if (
          !source ||
          source.kind !== "face" ||
          !source.feature ||
          !source.signature.normal ||
          source.signature.area == null
        ) {
          throw new Error("The stored chart has no complete source face reference.");
        }
        const expectedCorners = corners(chart);
        const segmentsOf = (frame: UnwrapChart, loops: readonly (readonly Vec2[])[]) =>
          loops.flatMap((loop) => {
            if (loop.length < 3) throw new Error("The stored trim is not a closed region.");
            const points = loop.map(([u, v]) =>
              v3.add(
                frame.surface.origin,
                v3.add(v3.scale(frame.surface.xAxis, u), v3.scale(frame.surface.yAxis, v)),
              ),
            );
            return points.map((point, i) => [point, points[(i + 1) % points.length]!] as const);
          });
        const expectedSegments = trims[chart.id] ? segmentsOf(chart, trims[chart.id]!) : null;
        if (trims[chart.id]) {
          const points = trims[chart.id]!.flat();
          const us = points.map((p) => p[0]),
            vs = points.map((p) => p[1]);
          if (
            !near(Math.min(...us), chart.rect.uMin) ||
            !near(Math.max(...us), chart.rect.uMax) ||
            !near(Math.min(...vs), chart.rect.vMin) ||
            !near(Math.max(...vs), chart.rect.vMax)
          ) {
            throw new Error("The stored face bounds disagree with its trims.");
          }
        }
        const curvedTrim = curvedTrims[chart.id];
        const worldPoint = (frame: UnwrapChart, [u, v]: Vec2): Vec3 =>
          v3.add(
            frame.surface.origin,
            v3.add(v3.scale(frame.surface.xAxis, u), v3.scale(frame.surface.yAxis, v)),
          );
        const curvesOf = (frame: UnwrapChart, trim: PlanarTrim) =>
          trim.loops.flatMap((loop) => {
            if (!loop.length) throw new Error("The stored trim loop is empty.");
            for (let i = 0; i < loop.length; i++) {
              if (
                !samePoint(
                  worldPoint(frame, trimEnd(loop[i]!, true)),
                  worldPoint(frame, trimEnd(loop[(i + 1) % loop.length]!)),
                )
              ) {
                throw new Error("The stored trim loop is open.");
              }
            }
            return loop.map((segment) => ({
              segment,
              from: worldPoint(frame, trimEnd(segment)),
              to: worldPoint(frame, trimEnd(segment, true)),
              ...(segment.kind === "arc"
                ? {
                    center: worldPoint(frame, segment.center),
                    middle: worldPoint(
                      frame,
                      trimEnd({ ...segment, startAngle: segment.startAngle + segment.sweep / 2 }),
                    ),
                  }
                : {}),
            }));
          });
        const expectedCurves = curvedTrim ? curvesOf(chart, curvedTrim) : null;
        if (curvedTrim) {
          const bounds = planarTrimBounds(curvedTrim);
          if (
            !Object.entries(bounds).every(([key, value]) =>
              near(value, chart.rect[key as keyof typeof bounds]),
            )
          ) {
            throw new Error("The stored face bounds disagree with its curved trims.");
          }
        }
        const matching: UnwrapChart[] = [];
        for (let index = 0; index < observed.bodies.length; index++) {
          if (!observed.bodies[index]!.featureIds.includes(source.feature)) continue;
          for (const face of occ.getFaces(bodyHandles[index]!)) {
            if (
              !samePoint(occ.faceCenter(face), source.signature.point) ||
              !samePoint(occ.faceNormal(face), source.signature.normal) ||
              !near(occ.faceArea(face), source.signature.area)
            )
              continue;
            try {
              const picked = planarFaceChart(occ, face, chart.id, source.feature);
              const current =
                expectedCurves || expectedSegments
                  ? picked.chart
                  : rectangularFaceChart(occ, face, chart.id, source.feature);
              const currentCorners = corners(current);
              const currentSegments = picked.trimLoops ? segmentsOf(current, picked.trimLoops) : [];
              const currentCurves = curvesOf(current, picked.curvedTrim);
              const sameCurves =
                !expectedCurves ||
                (expectedCurves.length === currentCurves.length &&
                  expectedCurves.every((a) =>
                    currentCurves.some((b) => {
                      if (a.segment.kind !== b.segment.kind) return false;
                      if (a.segment.kind === "arc" && b.segment.kind === "arc") {
                        if (
                          !(a.segment.radius > 0) ||
                          !near(a.segment.radius, b.segment.radius) ||
                          !near(Math.abs(a.segment.sweep), Math.abs(b.segment.sweep)) ||
                          !samePoint(a.center!, b.center!)
                        )
                          return false;
                        if (near(Math.abs(a.segment.sweep), 2 * Math.PI)) return true;
                        if (!samePoint(a.middle!, b.middle!)) return false;
                      }
                      return (
                        (samePoint(a.from, b.from) && samePoint(a.to, b.to)) ||
                        (samePoint(a.from, b.to) && samePoint(a.to, b.from))
                      );
                    }),
                  ));

              const sameTrims =
                !expectedSegments ||
                (expectedSegments.length === currentSegments.length &&
                  expectedSegments.every(([a, b]) =>
                    currentSegments.some(
                      ([c, d]) =>
                        (samePoint(a, c) && samePoint(b, d)) ||
                        (samePoint(a, d) && samePoint(b, c)),
                    ),
                  ));
              if (
                (expectedCurves ||
                  expectedSegments ||
                  expectedCorners.every((p) => currentCorners.some((q) => samePoint(p, q)))) &&
                samePoint(current.surface.axis, chart.surface.axis) &&
                sameTrims &&
                sameCurves
              )
                matching.push(current);
            } catch {
              // A former rectangle can now contain a hole. Its old bounding box does not admit it.
            }
          }
        }
        if (matching.length !== 1) {
          throw new Error(
            matching.length > 1
              ? "The source face is ambiguous. Select it again."
              : "The source face changed or was removed. Select it again before using mounted copper.",
          );
        }
        return [];
      } catch (error) {
        return [`${chart.id}: ${error instanceof Error ? error.message : String(error)}`];
      }
    });
  } catch {
    return ["The CAD source observation is incomplete. Rebuild it before using mounted copper."];
  }
}
