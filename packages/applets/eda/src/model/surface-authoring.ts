import { insideTrim, trimIntersections, trimWitnesses } from "./surface-trim";
/** Surface copper keeps the schematic's terminal bindings and the CAD face's exact atlas. */
import { wire, type OpGraph } from "@commandagi/document/graph";
import {
  buildUnwrapDomain,
  edgePoint3D,
  liftPath,
  liftPoint,
  paramToDomain,
  domainToParam,
  tryDomainToParam,
  rectContains,
  v3,
  type UnwrapChart,
  type ChartEdge,
  type UnwrapIdentification,
} from "@commandagi/3d-core/unwrap";
import type { Vec2, Vec3 } from "@commandagi/3d-core/kernel/geom";
import {
  boardParams,
  stackOf,
  blankCircuit,
  readParts,
  readConductors,
  documentNetlist,
  type EdaSurfaceMount,
} from "./circuit";
export type SurfaceMount = EdaSurfaceMount;
export interface SurfaceTerminal {
  part: string;
  pin: string;
}
export interface SurfacePad extends SurfaceTerminal {
  ref: string;
  number: string;
  chart: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  net: string;
}
export interface SurfaceViolation {
  rule: string;
  message: string;
  subjects: string[];
}
export function readSurfaceMount(graph: OpGraph): SurfaceMount | null {
  return boardParams(graph)?.surfaceMount ?? null;
}
function edges(c: UnwrapChart): ChartEdge[] {
  const r = c.rect;
  return [
    { param: "u", at: r.uMin, from: r.vMin, to: r.vMax },
    { param: "u", at: r.uMax, from: r.vMin, to: r.vMax },
    { param: "v", at: r.vMin, from: r.uMin, to: r.uMax },
    { param: "v", at: r.vMax, from: r.uMin, to: r.uMax },
  ];
}
export function planarSurfaceAtlas(cadRef: string, input: UnwrapChart[]): SurfaceMount {
  if (!cadRef.trim() || !input.length)
    throw new Error("Choose a CAD file and at least one planar face.");
  if (input.some((c) => c.surface.kind !== "plane"))
    throw new Error("This authoring tool requires planar CAD faces.");
  const charts = input.map((c) => ({ ...c, placement: undefined as UnwrapChart["placement"] }));
  const links: UnwrapIdentification[] = [];
  const connected = new Map(charts.map((c) => [c.id, new Set<string>()]));
  for (let i = 0; i < charts.length; i++)
    for (let j = i + 1; j < charts.length; j++)
      for (const a of edges(charts[i]!))
        for (const raw of edges(charts[j]!)) {
          let b = raw;
          const p = edgePoint3D(charts[i]!, a, 0),
            q = edgePoint3D(charts[i]!, a, 1);
          if (
            v3.dist(p, edgePoint3D(charts[j]!, b, 1)) < 1e-7 &&
            v3.dist(q, edgePoint3D(charts[j]!, b, 0)) < 1e-7
          )
            b = { ...raw, from: raw.to, to: raw.from };
          if (
            v3.dist(p, edgePoint3D(charts[j]!, b, 0)) < 1e-7 &&
            v3.dist(q, edgePoint3D(charts[j]!, b, 1)) < 1e-7
          ) {
            links.push({
              id: `join_${i}_${j}_${links.length}`,
              a: { chart: charts[i]!.id, edge: a },
              b: { chart: charts[j]!.id, edge: b },
            });
            connected.get(charts[i]!.id)!.add(charts[j]!.id);
            connected.get(charts[j]!.id)!.add(charts[i]!.id);
          }
        }
  const seen = new Set<string>();
  let offset = 0;
  for (const c of charts) {
    if (seen.has(c.id)) continue;
    const queue = [c.id];
    while (queue.length) {
      const id = queue.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...connected.get(id)!);
    }
    c.placement = { origin: [offset - c.rect.uMin, -c.rect.vMin], angle: 0 };
    offset +=
      charts.reduce((n, x) => n + x.rect.uMax - x.rect.uMin + x.rect.vMax - x.rect.vMin, 0) + 10;
  }
  return {
    cadRef,
    domain: buildUnwrapDomain({
      id: "surface_copper",
      charts,
      identifications: links,
      isometric: true,
      bindTolerance: 1e-7,
      resolution: 8,
    }),
  };
}
export function setSurfaceMount(graph: OpGraph, mount: SurfaceMount): OpGraph {
  const before = readSurfaceMount(graph);
  if (
    before &&
    JSON.stringify(before) !== JSON.stringify(mount) &&
    (readParts(graph).some((p) => p.params.surfaceMount) ||
      readConductors(graph).some((c) => "mount" in c.params && c.params.mount))
  )
    throw new Error("Remove surface placements and traces before changing the selected faces.");
  const board =
    Object.values(graph.nodes).find((n) => n.type === "eda.board") ?? blankCircuit().nodes.board!;
  return {
    ...graph,
    nodes: {
      ...graph.nodes,
      [board.id]: { ...board, inputs: { ...board.inputs, surfaceMount: mount } },
    },
    outputs: Array.from(new Set([...(graph.outputs ?? []), board.id])),
  };
}
function mountOf(graph: OpGraph): SurfaceMount {
  const m = readSurfaceMount(graph);
  if (!m) throw new Error("Select CAD faces first.");
  return m;
}
function insideLoop(p: Vec2, loop: Vec2[]): boolean {
  let yes = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i]!,
      b = loop[j]!;
    const cross = (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0]);
    if (
      Math.abs(cross) < 1e-8 &&
      p[0] >= Math.min(a[0], b[0]) - 1e-8 &&
      p[0] <= Math.max(a[0], b[0]) + 1e-8 &&
      p[1] >= Math.min(a[1], b[1]) - 1e-8 &&
      p[1] <= Math.max(a[1], b[1]) + 1e-8
    )
      return true;
    if (
      a[1] > p[1] !== b[1] > p[1] &&
      p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
    )
      yes = !yes;
  }
  return yes;
}
function covered(m: SurfaceMount, p: Vec2, chartId?: string): boolean {
  return m.domain.charts.some((c) => {
    if (chartId && c.id !== chartId) return false;
    const uv = tryDomainToParam(c, p);
    if (!uv || !rectContains(c.rect, uv[0], uv[1])) return false;
    const curved = m.curvedTrims?.[c.id];
    if (curved) return insideTrim(uv, curved.loops);
    const loops = m.trims?.[c.id];
    return !loops?.length || loops.reduce((v, l) => v !== insideLoop(uv, l), false);
  });
}
function padCorners(p: SurfacePad): Vec2[] {
  const a = (p.rotation * Math.PI) / 180,
    c = Math.cos(a),
    s = Math.sin(a);
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([x, y]) => [
    p.x + ((x! * p.width) / 2) * c - ((y! * p.height) / 2) * s,
    p.y + ((x! * p.width) / 2) * s + ((y! * p.height) / 2) * c,
  ]);
}
export function surfacePads(graph: OpGraph): SurfacePad[] {
  const nets = documentNetlist(graph).nets;
  return readParts(graph).flatMap((p) => {
    const at = p.params.placement,
      m = p.params.surfaceMount;
    if (!at || !m) return [];
    const a = (at.rot * Math.PI) / 180,
      c = Math.cos(a),
      s = Math.sin(a);
    return p.params.pins
      .filter((pin) => pin.pad)
      .map((pin) => ({
        part: p.node.id,
        ref: p.params.ref,
        pin: pin.id,
        number: pin.number,
        chart: m.chart,
        x: at.x + pin.pad!.at.x * c - pin.pad!.at.y * s,
        y: at.y + pin.pad!.at.x * s + pin.pad!.at.y * c,
        width: pin.pad!.size.w,
        height: pin.pad!.size.h,
        rotation: at.rot + (pin.pad!.at.rot ?? 0),
        net:
          nets.find((n) => n.nodes.some((t) => t.ref === p.params.ref && t.pin === pin.number))
            ?.name ?? "",
      }));
  });
}
export function placeSurfacePart(
  graph: OpGraph,
  partId: string,
  chart: string,
  x: number,
  y: number,
  rot: number,
): OpGraph {
  const m = mountOf(graph),
    p = readParts(graph).find((p) => p.node.id === partId);
  if (!p || p.params.powerSymbol || !p.params.pins.length || p.params.pins.some((pin) => !pin.pad))
    throw new Error("Assign a footprint with pads before placing this component.");
  if (p.params.pins.some((pin) => pin.pad!.type !== "smd"))
    throw new Error(
      "Surface placement requires surface-mount pads; drilled footprints require a conventional PCB.",
    );
  if (![x, y, rot].every(Number.isFinite) || !m.domain.charts.some((c) => c.id === chart))
    throw new Error("Invalid surface placement.");
  if (
    readConductors(graph).some(
      (c) =>
        "terminals" in c.params &&
        c.params.terminals?.some((t) => "ref" in t && t.ref === p.params.ref),
    )
  )
    throw new Error("Remove attached traces before moving a surface component.");
  const next = {
    ...graph,
    nodes: {
      ...graph.nodes,
      [partId]: {
        ...p.node,
        inputs: {
          ...p.node.inputs,
          placement: { x, y, rot, side: "top" },
          surfaceMount: { chart },
        },
      },
    },
  };
  for (const pad of surfacePads(next).filter((p) => p.part === partId))
    if (!padFits(m, pad))
      throw new Error("Every pad must lie within the selected CAD face, outside its holes.");
  return next;
}
function terminalPad(graph: OpGraph, t: SurfaceTerminal): SurfacePad {
  const p = surfacePads(graph).find((p) => p.part === t.part && p.pin === t.pin);
  if (!p) throw new Error("The selected terminal has no surface pad.");
  return p;
}
export function routeSurfaceTrace(
  graph: OpGraph,
  from: SurfaceTerminal,
  to: SurfaceTerminal,
  waypoints: { x: number; y: number }[],
  widthMm: number,
): OpGraph {
  if (!readSurfaceStack(graph))
    throw new Error("Declare the copper and substrate stack before routing.");
  const m = mountOf(graph),
    a = terminalPad(graph, from),
    b = terminalPad(graph, to);
  if (!a.net || a.net !== b.net) throw new Error("Route between pads on the same schematic net.");
  if (a.part === b.part && a.pin === b.pin) throw new Error("Choose two different pads.");
  if (!Number.isFinite(widthMm) || widthMm <= 0) throw new Error("Trace width must be positive.");
  const points = [{ x: a.x, y: a.y }, ...waypoints, { x: b.x, y: b.y }];
  if (points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y)))
    throw new Error("Trace coordinates must be finite.");
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1]!,
      q = points[i]!,
      length = Math.hypot(q.x - p.x, q.y - p.y);
    for (const d of [-1, 0, 1]) {
      const dx = length ? (((-(q.y - p.y) / length) * widthMm) / 2) * d : 0,
        dy = length ? ((((q.x - p.x) / length) * widthMm) / 2) * d : 0;
      if (!coveredSegment(m, [p.x + dx, p.y + dy], [q.x + dx, q.y + dy]))
        throw new Error("The trace leaves the selected CAD faces or crosses a hole.");
    }
    if (length) {
      const normal: [number, number] = [-(q.y - p.y) / length, (q.x - p.x) / length];
      for (const chart of m.domain.charts) {
        const witnesses = m.curvedTrims?.[chart.id]
          ? trimWitnesses(m.curvedTrims[chart.id]!.loops)
          : (m.trims?.[chart.id] ?? []).flat();
        for (const uv of witnesses) {
          const xy = paramToDomain(chart, uv[0], uv[1]),
            dx = xy[0] - p.x,
            dy = xy[1] - p.y,
            along = (dx * (q.x - p.x) + dy * (q.y - p.y)) / length;
          if (
            along > 1e-9 &&
            along < length - 1e-9 &&
            Math.abs(dx * normal[0] + dy * normal[1]) < widthMm / 2 - 1e-9
          )
            throw new Error("The trace covers a hole or a face boundary.");
        }
      }
    }
  }
  const lifted = liftPath(m.domain, [points.map((p) => [p.x, p.y] as Vec2)]);
  if (lifted.conductors.length !== 1)
    throw new Error(
      "The trace crosses disconnected CAD faces. Select adjacent faces with a shared edge.",
    );
  let id = "surface_trace_1",
    i = 1;
  while (graph.nodes[id]) id = `surface_trace_${++i}`;
  return {
    ...graph,
    nodes: {
      ...graph.nodes,
      [id]: {
        id,
        type: "eda.conductor",
        inputs: {
          kind: "run",
          points,
          widthMm,
          layer: "F.Cu",
          rule: "any",
          mount: { kind: "unwrap", domain: m.domain },
          terminals: [
            { point: 0, ref: a.ref, pin: a.pin },
            { point: points.length - 1, ref: b.ref, pin: b.pin },
          ],
        },
      },
    },
    outputs: [...(graph.outputs ?? []), id],
  };
}
export function removeSurfaceTrace(graph: OpGraph, id: string): OpGraph {
  const c = readConductors(graph).find((c) => c.node.id === id);
  if (!c || !("mount" in c.params) || !c.params.mount) throw new Error("Choose a surface trace.");
  const nodes = { ...graph.nodes };
  delete nodes[id];
  return { ...graph, nodes, outputs: graph.outputs?.filter((x) => x !== id) };
}
export function removeSurfacePart(graph: OpGraph, id: string): OpGraph {
  const p = readParts(graph).find((p) => p.node.id === id);
  if (!p) return graph;
  let next = graph;
  for (const c of readConductors(graph))
    if (
      "terminals" in c.params &&
      c.params.terminals?.some((t) => "ref" in t && t.ref === p.params.ref)
    )
      next = removeSurfaceTrace(next, c.node.id);
  const inputs = { ...p.node.inputs };
  delete inputs.surfaceMount;
  delete inputs.placement;
  return { ...next, nodes: { ...next.nodes, [id]: { ...p.node, inputs } } };
}
/** Euclidean distance of finite 3D segments, including parallel and degenerate segments. */
function segmentDistance(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number {
  const u = v3.sub(b, a),
    v = v3.sub(d, c),
    w = v3.sub(a, c),
    aa = v3.dot(u, u),
    bb = v3.dot(u, v),
    cc = v3.dot(v, v),
    dd = v3.dot(u, w),
    ee = v3.dot(v, w),
    den = aa * cc - bb * bb;
  let s = den > 1e-18 ? Math.max(0, Math.min(1, (bb * ee - cc * dd) / den)) : 0;
  let t = cc > 1e-18 ? (bb * s + ee) / cc : 0;
  if (t < 0) {
    t = 0;
    s = aa > 1e-18 ? Math.max(0, Math.min(1, -dd / aa)) : 0;
  } else if (t > 1) {
    t = 1;
    s = aa > 1e-18 ? Math.max(0, Math.min(1, (bb - dd) / aa)) : 0;
  }
  return v3.len(v3.sub(v3.add(w, v3.scale(u, s)), v3.scale(v, t)));
}
export function checkSurfaceBoard(graph: OpGraph, clearanceMm: number): SurfaceViolation[] {
  const m = mountOf(graph);
  if (!Number.isFinite(clearanceMm) || clearanceMm < 0)
    throw new Error("Clearance must be a nonnegative number.");
  const issues: SurfaceViolation[] = readSurfaceStack(graph)
      ? []
      : [
          {
            rule: "stack",
            message: "Declare the copper and substrate stack before checking physical copper.",
            subjects: [],
          },
        ],
    pads = surfacePads(graph),
    parent = new Map(pads.map((p) => [`${p.ref}:${p.pin}`, `${p.ref}:${p.pin}`]));
  const root = (x: string): string => {
    const p = parent.get(x);
    return p && p !== x ? root(p) : x;
  };
  const links: { id: string; net: string; points: Vec3[]; radius: number }[] = [];
  for (const p of readParts(graph))
    if (!p.params.powerSymbol && !p.params.surfaceMount)
      issues.push({
        rule: "unplaced",
        message: `${p.params.ref} has no CAD surface placement.`,
        subjects: [p.node.id],
      });
  for (const p of pads) {
    if (!padFits(m, p))
      issues.push({
        rule: "edge",
        message: `${p.ref}.${p.number} leaves its CAD face.`,
        subjects: [p.part],
      });
  }
  for (const c of readConductors(graph)) {
    const run = c.params;
    if (run.kind !== "run" || !run.mount) {
      issues.push({
        rule: "unsupported",
        message: `${c.node.id} is not a surface trace.`,
        subjects: [c.node.id],
      });
      continue;
    }
    if (JSON.stringify(run.mount.domain) !== JSON.stringify(m.domain)) {
      issues.push({
        rule: "stale-mount",
        message: `${c.node.id} uses a different CAD atlas.`,
        subjects: [c.node.id],
      });
      continue;
    }
    const terminals = (run.terminals ?? []).filter(
      (t): t is typeof t & { ref: string; pin: string } => "ref" in t,
    );
    const ends = terminals.map((t) => pads.find((p) => p.ref === t.ref && p.pin === t.pin));
    if (ends.length !== 2 || ends.some((p) => !p)) {
      issues.push({
        rule: "unbound",
        message: `${c.node.id} has a missing pad binding.`,
        subjects: [c.node.id],
      });
      continue;
    }
    if (!ends[0]!.net || ends[0]!.net !== ends[1]!.net) {
      issues.push({
        rule: "short",
        message: `${c.node.id} joins different schematic nets.`,
        subjects: [c.node.id],
      });
      continue;
    }
    if (
      terminals.some((t, i) => {
        const p = run.points[t.point],
          e = ends[i]!;
        return !p || Math.hypot(p.x - e.x, p.y - e.y) > 1e-7;
      })
    ) {
      issues.push({
        rule: "detached",
        message: `${c.node.id} no longer reaches its bound pads.`,
        subjects: [c.node.id],
      });
      continue;
    }
    try {
      routeSurfaceTrace(graph, ends[0]!, ends[1]!, run.points.slice(1, -1), run.widthMm);
      const lifted = liftPath(m.domain, [run.points.map((p) => [p.x, p.y] as Vec2)]);
      if (lifted.conductors.length !== 1) throw new Error("disconnected faces");
      links.push({
        id: c.node.id,
        net: ends[0]!.net,
        points: lifted.conductors[0]!.vertices.map((v) => v.position),
        radius: run.widthMm / 2,
      });
      parent.set(root(`${ends[0]!.ref}:${ends[0]!.pin}`), root(`${ends[1]!.ref}:${ends[1]!.pin}`));
    } catch (e) {
      issues.push({
        rule: "surface",
        message: `${c.node.id}: ${String(e)}`,
        subjects: [c.node.id],
      });
    }
  }
  for (const net of documentNetlist(graph).nets) {
    const contacts = pads.filter((p) => p.net === net.name);
    if (new Set(contacts.map((p) => root(`${p.ref}:${p.pin}`))).size > 1)
      issues.push({
        rule: "unconnected",
        message: `${net.name} has unconnected surface pads.`,
        subjects: contacts.map((p) => p.part),
      });
  }
  for (let i = 0; i < links.length; i++)
    for (let j = i + 1; j < links.length; j++) {
      const a = links[i]!,
        b = links[j]!;
      if (a.net === b.net) continue;
      let gap = Infinity;
      for (let k = 1; k < a.points.length; k++)
        for (let l = 1; l < b.points.length; l++)
          gap = Math.min(
            gap,
            segmentDistance(a.points[k - 1]!, a.points[k]!, b.points[l - 1]!, b.points[l]!) -
              a.radius -
              b.radius,
          );
      if (gap < clearanceMm - 1e-9)
        issues.push({
          rule: "clearance",
          message: `${a.id} and ${b.id}: ${gap.toFixed(3)} mm copper clearance.`,
          subjects: [a.id, b.id],
        });
    }
  const polygons = pads.map((p) => ({
    pad: p,
    vertices: padCorners(p).map((v) => liftPoint(m.domain, v).position),
  }));
  for (let i = 0; i < polygons.length; i++) {
    const a = polygons[i]!;
    for (let j = i + 1; j < polygons.length; j++) {
      const b = polygons[j]!;
      if (a.pad.net && a.pad.net === b.pad.net) continue;
      let gap = Infinity;
      for (let k = 0; k < 4; k++) {
        gap = Math.min(
          gap,
          segmentPolygonDistance(a.vertices[k]!, a.vertices[(k + 1) % 4]!, b.vertices),
          segmentPolygonDistance(b.vertices[k]!, b.vertices[(k + 1) % 4]!, a.vertices),
        );
      }
      if (gap < clearanceMm - 1e-9)
        issues.push({
          rule: "pad-clearance",
          message: `${a.pad.ref}.${a.pad.number} and ${b.pad.ref}.${b.pad.number}: ${gap.toFixed(3)} mm pad clearance.`,
          subjects: [a.pad.part, b.pad.part],
        });
    }
    for (const trace of links) {
      if (a.pad.net === trace.net) continue;
      let gap = Infinity;
      for (let j = 1; j < trace.points.length; j++)
        gap = Math.min(
          gap,
          segmentPolygonDistance(trace.points[j - 1]!, trace.points[j]!, a.vertices) - trace.radius,
        );
      if (gap < clearanceMm - 1e-9)
        issues.push({
          rule: "pad-clearance",
          message: `${a.pad.ref}.${a.pad.number} and ${trace.id}: ${gap.toFixed(3)} mm clearance.`,
          subjects: [a.pad.part, trace.id],
        });
    }
  }

  return issues;
}

/** Exact segment-to-convex-pad distance, in the CAD frame rather than the unfolded picture. */
function segmentPolygonDistance(a: Vec3, b: Vec3, polygon: Vec3[]): number {
  const origin = polygon[0]!,
    normal = v3.normalize(v3.cross(v3.sub(polygon[1]!, origin), v3.sub(polygon[2]!, origin)));
  const contained = (p: Vec3) => {
    let sign = 0;
    for (let i = 0; i < polygon.length; i++) {
      const cross = v3.dot(
        normal,
        v3.cross(v3.sub(polygon[(i + 1) % polygon.length]!, polygon[i]!), v3.sub(p, polygon[i]!)),
      );
      if (Math.abs(cross) < 1e-9) continue;
      const next = Math.sign(cross);
      if (sign && sign !== next) return false;
      sign = next;
    }
    return true;
  };
  const da = v3.dot(v3.sub(a, origin), normal),
    db = v3.dot(v3.sub(b, origin), normal);
  if (da * db <= 0 && Math.abs(da - db) > 1e-12) {
    const p = v3.add(a, v3.scale(v3.sub(b, a), da / (da - db)));
    if (contained(p)) return 0;
  }
  let distance = Infinity;
  for (const [p, d] of [
    [a, da],
    [b, db],
  ] as [Vec3, number][]) {
    const projected = v3.sub(p, v3.scale(normal, d));
    if (contained(projected)) distance = Math.min(distance, Math.abs(d));
  }
  for (let i = 0; i < polygon.length; i++)
    distance = Math.min(
      distance,
      segmentDistance(a, b, polygon[i]!, polygon[(i + 1) % polygon.length]!),
    );
  return distance;
}

/** The complete segment must be covered; finite sampling can miss a narrow gap between faces. */
function coveredSegment(m: SurfaceMount, a: Vec2, b: Vec2): boolean {
  const cuts = [0, 1];
  const delta: [number, number] = [b[0] - a[0], b[1] - a[1]];
  for (const chart of m.domain.charts) {
    const curved = m.curvedTrims?.[chart.id];
    if (curved) {
      cuts.push(
        ...trimIntersections(domainToParam(chart, a), domainToParam(chart, b), curved.loops),
      );
      continue;
    }
    const r = chart.rect,
      loops = m.trims?.[chart.id] ?? [
        [
          [r.uMin, r.vMin],
          [r.uMax, r.vMin],
          [r.uMax, r.vMax],
          [r.uMin, r.vMax],
        ],
      ];
    for (const loop of loops) {
      const points = loop.map((p) => paramToDomain(chart, p[0]!, p[1]!));
      for (let i = 0; i < points.length; i++) {
        const p = points[i]!,
          q = points[(i + 1) % points.length]!,
          edge: [number, number] = [q[0] - p[0], q[1] - p[1]],
          den = delta[0] * edge[1] - delta[1] * edge[0];
        if (Math.abs(den) < 1e-12) continue;
        const x = p[0] - a[0],
          y = p[1] - a[1],
          t = (x * edge[1] - y * edge[0]) / den,
          v = (x * delta[1] - y * delta[0]) / den;
        if (t > 0 && t < 1 && v >= -1e-9 && v <= 1 + 1e-9) cuts.push(t);
      }
    }
  }
  cuts.sort((a, b) => a - b);
  if (!covered(m, a) || !covered(m, b)) return false;
  for (let i = 1; i < cuts.length; i++) {
    const t = (cuts[i - 1]! + cuts[i]!) / 2;
    if (!covered(m, [a[0] + delta[0] * t, a[1] + delta[1] * t])) return false;
  }
  return true;
}

function padFits(m: SurfaceMount, p: SurfacePad): boolean {
  const corners = padCorners(p),
    chart = m.domain.charts.find((c) => c.id === p.chart);
  if (!chart) return false;
  const local = { ...m, domain: { ...m.domain, charts: [chart] } };
  if (corners.some((v, i) => !coveredSegment(local, v, corners[(i + 1) % 4]!))) return false;
  const angle = (-p.rotation * Math.PI) / 180,
    c = Math.cos(angle),
    s = Math.sin(angle);
  const witnesses = m.curvedTrims?.[p.chart]
    ? trimWitnesses(m.curvedTrims[p.chart]!.loops)
    : (m.trims?.[p.chart] ?? []).flat();
  for (const uv of witnesses) {
    const xy = paramToDomain(chart, uv[0], uv[1]),
      dx = xy[0] - p.x,
      dy = xy[1] - p.y;
    if (
      Math.abs(dx * c - dy * s) < p.width / 2 - 1e-9 &&
      Math.abs(dx * s + dy * c) < p.height / 2 - 1e-9
    )
      return false;
  }
  return true;
}

export function clearSurfaceMount(graph: OpGraph): OpGraph {
  if (
    readParts(graph).some((p) => p.params.surfaceMount) ||
    readConductors(graph).some((c) => "mount" in c.params && c.params.mount)
  )
    throw new Error("Remove surface placements and traces before changing the selected faces.");
  const board = Object.values(graph.nodes).find((n) => n.type === "eda.board");
  if (!board) return graph;
  const inputs = { ...board.inputs };
  delete inputs.surfaceMount;
  return { ...graph, nodes: { ...graph.nodes, [board.id]: { ...board, inputs } } };
}

/** The cross-section of copper on CAD faces (its op panel, its agent tool: app-eda operations.ts). */
export interface SurfaceStackInput {
  /** The name of the copper's material. */
  copperMaterial: string;
  /** The thickness of the copper. @unit mm @widget scientific @exclusiveMinimum 0 */
  copperThicknessMm: number;
  /** The conductivity of the copper. @unit S/m @widget scientific @exclusiveMinimum 0 */
  copperConductivity: number;
  /** The thickness of the body under the copper. @unit mm @widget scientific @exclusiveMinimum 0 */
  substrateThicknessMm: number;
  /** The name of the body's material. */
  substrateMaterial: string;
}
/** What the check of copper on CAD faces takes. */
export interface SurfaceCheckOptions {
  /** The smallest gap allowed between copper of different nets. @unit mm @step 0.05 @minimum 0 @default 0.2 */
  clearance?: number;
}
export function readSurfaceStack(graph: OpGraph): SurfaceStackInput | null {
  const stack = stackOf(graph);
  if (!stack || stack.units !== "mm") return null;
  const copper = stack.layers.find((l) => l.name === "F.Cu" && l.role === "conductor"),
    substrate = stack.layers.find((l) => l.role === "substrate");
  if (
    !copper?.thickness ||
    !copper.material?.conductivity ||
    !copper.material.name ||
    !substrate?.thickness ||
    !substrate.material?.name
  )
    return null;
  return {
    copperThicknessMm: copper.thickness,
    copperConductivity: copper.material.conductivity,
    copperMaterial: copper.material.name,
    substrateThicknessMm: substrate.thickness,
    substrateMaterial: substrate.material.name,
  };
}
export function setSurfaceStack(graph: OpGraph, input: SurfaceStackInput): OpGraph {
  if (
    ![input.copperThicknessMm, input.copperConductivity, input.substrateThicknessMm].every(
      (n) => Number.isFinite(n) && n > 0,
    ) ||
    !input.copperMaterial.trim() ||
    !input.substrateMaterial.trim()
  )
    throw new Error("State positive thicknesses and conductivity, and name both materials.");
  const board = Object.values(graph.nodes).find((n) => n.type === "eda.board");
  if (!board?.inputs.surfaceMount)
    throw new Error("Select CAD faces before defining their cross-section.");
  const id = "surface_stack";
  return {
    ...graph,
    nodes: {
      ...graph.nodes,
      [board.id]: {
        ...board,
        inputs: {
          ...board.inputs,
          stack: wire(id, "stack"),
          thicknessMm: input.substrateThicknessMm + input.copperThicknessMm,
        },
      },
      [id]: {
        id,
        type: "eda.stack",
        inputs: {
          id,
          domain: "pcb",
          units: "mm",
          layers: [
            {
              name: "F.Cu",
              role: "conductor",
              thickness: input.copperThicknessMm,
              material: {
                name: input.copperMaterial.trim(),
                conductivity: input.copperConductivity,
              },
            },
            {
              name: "substrate",
              role: "substrate",
              thickness: input.substrateThicknessMm,
              material: { name: input.substrateMaterial.trim() },
            },
          ],
        },
      },
    },
  };
}
