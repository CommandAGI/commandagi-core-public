/**
 * WHERE THE BOARD IS — its Edge.Cuts outline and the cutouts inside it, read once.
 *
 * Two projections draw the board: the STEP assembly (`export/board-step.ts`) and the board's 3D view
 * (`model/board-3d-bridge.ts`). Each read Edge.Cuts itself, and they did not agree: the STEP's reader
 * chained lines and arcs into loops and took the largest as the outline; the 3D view's stopped at the
 * first rectangle, circle or polygon it met and stitched only lines, so a board with an arc outline
 * or a cutout was two different boards in the two pictures. One reader, here, so a board is one shape
 * wherever it is drawn.
 *
 * World coordinates: KiCad's (x, y) is (x, -y), millimetres (the frame of `board-step.ts` and
 * `model3d.ts`). A caller with the board's own frame turns it back (the 3D view's meshes flip y in
 * `polygonMesh`).
 */
import type { BoardView } from "./board-view";
import { circleFrom3, dist, distSegSeg, pointInPoly, type Pt } from "../core/geometry";
import {
  circleLoop,
  loopArea,
  loopPolygon,
  polygonLoop,
  reversedLoop,
  type P2,
  type ProfileLoop,
  type ProfileSegment,
} from "../export/step-assembly";

/** KiCad board point -> world (Z-up viewer) XY. Y is flipped. */
export const toWorld = (p: Pt): P2 => ({ x: p.x, y: -p.y });

/** How near two Edge.Cuts ends are to be one corner (mm). */
const JOIN = 0.05;

/** The board's profile: its outline, and the cutouts inside it, in world coordinates. */
export interface BoardProfile {
  /** Counter-clockwise. */
  outer: ProfileLoop;
  cutouts: ProfileLoop[];
  /** Where the outline is from: the Edge.Cuts drawings, or (when they close no loop) the rectangle around the board's elements. */
  source: "edge cuts" | "bounding rectangle";
  /** Edge.Cuts drawings that are in no loop of the profile, each with the reason. */
  omitted: { what: string; reason: string }[];
}

/** Whether two closed polygons come within `gap` of each other. */
function ringsTouch(a: readonly P2[], b: readonly P2[], gap: number): boolean {
  for (let i = 0; i < a.length; i++)
    for (let j = 0; j < b.length; j++) if (distSegSeg(a[i]!, a[(i + 1) % a.length]!, b[j]!, b[(j + 1) % b.length]!) <= gap) return true;
  return false;
}

/**
 * The loops the Edge.Cuts drawings close. Lines and arcs are chained end to end (ends within 0.05 mm are one corner,
 * and the later one is moved onto the earlier); a rectangle, a circle and a polygon are each a loop. An arc stays an
 * arc. The loop with the largest area is the outline; a loop inside it is a cutout.
 */
export function boardProfile(doc: BoardView): BoardProfile {
  const omitted: BoardProfile["omitted"] = [];
  const loops: ProfileLoop[] = [];
  type Piece = { a: P2; b: P2; mid?: P2 };
  const open: Piece[] = [];
  for (const g of doc.graphics()) {
    if (g.layer !== "Edge.Cuts") continue;
    if (g.kind === "line") open.push({ a: toWorld(g.points[0]), b: toWorld(g.points[1]) });
    else if (g.kind === "arc") open.push({ a: toWorld(g.points[0]), mid: toWorld(g.points[1]), b: toWorld(g.points[2]) });
    else if (g.kind === "rect") {
      const [s, e] = g.points;
      loops.push(polygonLoop([toWorld(s), toWorld({ x: e.x, y: s.y }), toWorld(e), toWorld({ x: s.x, y: e.y })]));
    } else if (g.kind === "circle") loops.push(circleLoop(toWorld(g.points[0]), dist(g.points[0], g.points[1])));
    else if (g.kind === "poly" && g.points.length >= 3) loops.push(polygonLoop(g.points.map(toWorld)));
  }
  const segment = (s: Piece): ProfileSegment | null => {
    const circle = s.mid ? circleFrom3(s.a, s.mid, s.b) : null;
    if (!s.mid || !circle) return dist(s.a, s.b) < 1e-9 ? null : { kind: "line", a: s.a, b: s.b };
    // The middle point on the right of the chord: the arc runs counter-clockwise.
    const cross = (s.b.x - s.a.x) * (s.mid.y - s.a.y) - (s.b.y - s.a.y) * (s.mid.x - s.a.x);
    return { kind: "arc", a: s.a, b: s.b, centre: circle.c, radius: circle.r, ccw: cross < 0 };
  };
  const used = new Array<boolean>(open.length).fill(false);
  for (let first = 0; first < open.length; first++) {
    if (used[first]) continue;
    used[first] = true;
    const chain: Piece[] = [{ ...open[first]! }];
    const closed = () => chain.length > 1 && dist(chain[chain.length - 1]!.b, chain[0]!.a) <= JOIN;
    while (!closed()) {
      const tail = chain[chain.length - 1]!.b;
      const i = open.findIndex((s, k) => !used[k] && (dist(tail, s.a) <= JOIN || dist(tail, s.b) <= JOIN));
      if (i < 0) break;
      const s = open[i]!;
      used[i] = true;
      chain.push(dist(tail, s.a) <= JOIN ? { ...s, a: tail } : { a: tail, b: s.a, ...(s.mid ? { mid: s.mid } : {}) });
    }
    if (!closed()) {
      omitted.push({ what: chain.length === 1 ? "an Edge.Cuts drawing" : `${chain.length} Edge.Cuts drawings`, reason: "they close no loop" });
      continue;
    }
    chain[chain.length - 1]!.b = chain[0]!.a;
    const loop = chain.map(segment).filter((s): s is ProfileSegment => s !== null);
    if (loop.length >= 2) loops.push(loop);
  }
  const ccw = (loop: ProfileLoop) => (loopArea(loop) > 0 ? loop : reversedLoop(loop));
  const sized = loops
    .map((loop) => ({ loop, area: Math.abs(loopArea(loop)) }))
    .filter((l) => l.area > 1e-9)
    .sort((a, b) => b.area - a.area);
  if (!sized.length) {
    const b = doc.bbox();
    const corners = [{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.maxX, y: b.maxY }, { x: b.minX, y: b.maxY }].map(toWorld);
    return { outer: ccw(polygonLoop(corners)), cutouts: [], source: "bounding rectangle", omitted };
  }
  const outer = ccw(sized[0]!.loop);
  const outline = loopPolygon(outer);
  const cutouts: ProfileLoop[] = [];
  for (const { loop } of sized.slice(1)) {
    const polygon = loopPolygon(loop);
    const inside = polygon.every((p) => pointInPoly(p, outline)) && !ringsTouch(polygon, outline, 1e-6);
    const clear = cutouts.every((c) => !ringsTouch(polygon, loopPolygon(c), 1e-6) && !pointInPoly(polygon[0]!, loopPolygon(c)));
    if (inside && clear) cutouts.push(ccw(loop));
    else omitted.push({ what: "an Edge.Cuts loop", reason: inside ? "it crosses another cutout" : "it is not wholly inside the outline" });
  }
  return { outer, cutouts, source: "edge cuts", omitted };
}
