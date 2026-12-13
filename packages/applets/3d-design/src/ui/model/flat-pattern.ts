/**
 * A FLAT PATTERN ON ITS PLANE: the developed sheet's face (the one the pattern is drawn from) read off the kernel as lines,
 * arcs and circles, and its bends as lines, in millimetres on the sheet's own plane with the pattern's corner at the
 * origin. `@commandagi/3d-core/sheet-metal` writes it as a DXF and a bend table; the studio draws it.
 */
import type { OccApi, ShapeHandle } from "../kernel/occ/api";
import { V, type Vec3 } from "../kernel/geom";
import type { FlatPattern2D } from "@commandagi/3d-core/sheet-metal";
import type { FlatPatternInfo, RebuildResult } from "./rebuild";
import type { FrameMemberCut } from "@commandagi/3d-core/weldment";

/** The flat body `shape` (an unfold's) as a pattern on its plane, with `info`'s bends. */
export function flatPattern2D(occ: OccApi, shape: ShapeHandle, info: FlatPatternInfo): FlatPattern2D {
  const n = V.normalize(info.normal);
  // The pattern's axes: the first bend runs along x, so a part's bends read across the drawing as it is built.
  const first = info.bends[0]?.lines[0];
  let u: Vec3 = first ? V.sub(first[1], first[0]) : Math.abs(n[2]) < 0.9 ? V.cross([0, 0, 1], n) : [1, 0, 0];
  u = V.normalize(V.sub(u, V.scale(n, V.dot(u, n))));
  const v = V.cross(n, u);
  const faces = occ.getFaces(shape).filter((f) => V.dot(V.normalize(occ.faceNormal(f)), n) > 0.9999);
  if (!faces.length) throw new Error("the flat pattern has no face toward its normal");
  const top = Math.max(...faces.map((f) => V.dot(occ.faceCenter(f), n)));
  const drawn = faces.filter((f) => Math.abs(V.dot(occ.faceCenter(f), n) - top) < 1e-6);
  const to2 = (p: Vec3): [number, number] => [V.dot(p, u), V.dot(p, v)];
  const outline: FlatPattern2D["outline"] = [];
  const angleOf = (c: [number, number], p: [number, number]) => ((Math.atan2(p[1] - c[1], p[0] - c[0]) * 180) / Math.PI + 360) % 360;
  for (const face of drawn)
    for (const e of occ.getEdges(face)) {
      const g = occ.getEdgeGeometryData(e);
      if (g.type === "line") outline.push({ type: "line", a: to2(g.start), b: to2(g.end) });
      else if (g.type === "circle") outline.push({ type: "circle", center: to2(g.center), radius: g.radius });
      else if (g.type === "arc") {
        // DXF arcs run counter-clockwise seen from +z: from the plane's side, an arc whose normal points away runs back.
        const c = to2(g.center), a = to2(g.start), b = to2(g.end);
        const ccw = V.dot(g.normal, n) > 0;
        outline.push({ type: "arc", center: c, radius: g.radius, start: angleOf(c, ccw ? a : b), end: angleOf(c, ccw ? b : a) });
      } else {
        const ends = occ.getVertices(e).map((x) => to2(occ.vertexPosition(x)));
        if (ends.length === 2) outline.push({ type: "line", a: ends[0]!, b: ends[1]! });
      }
    }
  // The pattern's corner at the origin.
  const xs = outline.flatMap((e) => (e.type === "line" ? [e.a[0], e.b[0]] : [e.center[0] - e.radius]));
  const ys = outline.flatMap((e) => (e.type === "line" ? [e.a[1], e.b[1]] : [e.center[1] - e.radius]));
  const ox = Math.min(...xs), oy = Math.min(...ys);
  const at = (p: [number, number]): [number, number] => [p[0] - ox, p[1] - oy];
  const at3 = (p: Vec3) => at(to2(p));
  return {
    outline: outline.map((e) => (e.type === "line" ? { ...e, a: at(e.a), b: at(e.b) } : { ...e, center: at(e.center) })),
    bends: info.bends.map((b) => ({
      name: b.name,
      angle: (b.angle * 180) / Math.PI,
      radius: b.radius,
      thickness: b.thickness,
      kFactor: b.kFactor,
      allowance: b.allowance,
      up: b.up,
      lines: [[at3(b.lines[0][0]), at3(b.lines[0][1])], [at3(b.lines[1][0]), at3(b.lines[1][1])]],
    })),
  };
}

/**
 * Every flat pattern of a rebuild on its plane, by its `unfold` feature's id: the service's (its observation) where the
 * page built none itself, else drawn from the kernel's flat body here. A pattern the kernel cannot read is left out.
 */
export function flatPatternsOf(result: Pick<RebuildResult, "occ" | "bodies" | "flatPatterns"> & { observation?: { flatPatterns?: Record<string, FlatPattern2D> } }): Record<string, FlatPattern2D> {
  if (result.observation?.flatPatterns) return result.observation.flatPatterns;
  const out: Record<string, FlatPattern2D> = {};
  for (const [id, info] of Object.entries(result.flatPatterns ?? {})) {
    const body = result.bodies.find((b) => b.featureIds.includes(id));
    if (!body) continue;
    try {
      out[id] = flatPattern2D(result.occ, body.shape, info);
    } catch {
      /* a kernel that cannot read the flat's face: the pattern is not drawn */
    }
  }
  return out;
}

/** Every frame's members as they were cut, by the `frameMember` feature's id: the service's, else this rebuild's. */
export function framesOf(result: Pick<RebuildResult, "frames"> & { observation?: { frames?: Record<string, FrameMemberCut[]> } }): Record<string, FrameMemberCut[]> {
  return result.observation?.frames ?? result.frames ?? {};
}
