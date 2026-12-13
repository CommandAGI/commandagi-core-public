/**
 * PCB PICKING — the shared spatial index, with EDA's own priority rules on top.
 *
 * What was here before was a linear scan: every mouse-move walked every via, then every pad of every
 * footprint, then every track, then every footprint again. A board carries tens of thousands of items,
 * and "the canvas feels slow when the board gets real" is what that costs. The scan is replaced by
 * `@commandagi/2d-core/2d/geometry`'s `SpatialIndex` — a uniform grid over labelled rects, shared with
 * every other editor rather than written once more here.
 *
 * What did NOT move is the part that is electrical: which layers a pad lives on, what a net is, that a
 * via wins a tie against a pad and a pad against a track, and what the status line says about the thing
 * under the cursor. A shared index answers "which rects are near this point"; EDA answers "and which of
 * them did the engineer mean".
 *
 * The exact test improved on the way through. The old `pointInPad` treated EVERY pad as a rectangle
 * except a circle — an oval or a roundrect picked in its clipped corners. Pads are now tested against
 * the same `padPath` the renderer draws, through `hitTestFill`, so what you can click is what you can
 * see.
 */

import {
  applyPoint,
  hitTestFill,
  hitTestStroke,
  invert,
  multiply,
  rotation,
  translation,
  SpatialIndex,
  type Mat2D,
  type Path,
  type Rect,
  type Vec2,
} from "@commandagi/2d-core/2d/geometry";
import type { BoardView } from "../model/board-view";
import { arcToPolyline, type Pt } from "../core/geometry";
import { padPath } from "./pcb-scene";

export type HitKind = "footprint" | "track" | "via" | "pad" | "zone";

export interface HitResult {
  kind: HitKind;
  /** The element's {@link ElementIdentity.id} — what an edit names. */
  id: string;
  net: number;
  label: string;
}

/** Smaller targets win ties, which is what makes a via inside a pad pickable at all. */
const PRIORITY: Record<HitKind, number> = { via: 0, pad: 1, track: 2, footprint: 3, zone: 4 };

interface Entry {
  kind: HitKind;
  id: string;
  net: number;
  label: string;
  /** Layers this item can be picked on. Empty means "any visible layer". */
  layers: string[];
  /** Exact test in document (mm) space, given the click tolerance in mm. */
  test(p: Vec2, tol: number): boolean;
}

export interface SnapTarget {
  x: number;
  y: number;
  net: number;
  kind: "pad" | "end" | "via";
}

interface SnapEntry extends SnapTarget {
  layers: string[];
}

/**
 * A grid cell of 5 mm.
 *
 * The default 256 is right for a document measured in pixels and useless for one measured in
 * millimetres: a 100 mm board would land entirely in one cell and the index would be a list again.
 * 5 mm is a few pads across on a dense board.
 */
const CELL_MM = 5;

/**
 * The smallest extent any rect handed to the index may have.
 *
 * `SpatialIndex.query` keeps an entry only when `intersectRects` is non-empty, and that helper
 * requires BOTH width and height to be strictly positive — so a zero-area entry (a snap point) and a
 * zero-area query (a click with no tolerance) both match nothing at all, silently. 0.1 µm is four
 * orders of magnitude below any PCB manufacturing tolerance, so inflating by it cannot change an
 * answer; it only stops the degenerate case from being invisible. Reported upstream as a substrate
 * fix (`query`/`at` should accept a degenerate rect), and this line goes when it lands.
 */
const EPS = 1e-4;

/**
 * The pickable index for one board revision.
 *
 * It is a SNAPSHOT: build a new one when the document changes. That is deliberate — an index that
 * tried to track edits would have to know every mutation path in `lib/edit`, and a stale hit test is a
 * far worse bug than a rebuild.
 */
export class PcbHitIndex {
  private readonly items = new SpatialIndex<Entry>(CELL_MM);
  private readonly snaps = new SpatialIndex<SnapEntry>(CELL_MM);

  constructor(doc: BoardView) {
    const nets = doc.nets();

    for (const v of doc.vias()) {
      const r = v.size / 2;
      this.items.insert(box(v.at, r), {
        kind: "via",
        id: v.id,
        net: v.net,
        label: `Via net ${v.net} ${nets.get(v.net) || ""} drill ${v.drill}mm`,
        layers: [],
        test: (p, tol) => Math.hypot(v.at.x - p.x, v.at.y - p.y) <= r + tol,
      });
      this.snaps.insert(box(v.at, 0), {
        x: v.at.x,
        y: v.at.y,
        net: v.net,
        kind: "via",
        layers: v.layers,
      });
    }

    for (const f of doc.footprints()) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const pd of f.pads) {
        const frame = multiply(translation(pd.at.x, pd.at.y), rotation((-pd.rot * Math.PI) / 180));
        const toLocal = invert(frame);
        const path = padPath(pd);
        const half = Math.max(pd.size.w, pd.size.h) / 2;
        minX = Math.min(minX, pd.at.x - half);
        minY = Math.min(minY, pd.at.y - half);
        maxX = Math.max(maxX, pd.at.x + half);
        maxY = Math.max(maxY, pd.at.y + half);
        this.items.insert(box(pd.at, half), {
          kind: "pad",
          id: pd.id,
          net: pd.net ?? 0,
          label: `${f.ref || f.libId} pad ${pd.number} ${
            pd.netName ? `net ${pd.net} ${pd.netName}` : "no net"
          }`,
          layers: pd.layers,
          test: (p, tol) => padHit(path, toLocal, p, tol),
        });
        this.snaps.insert(box(pd.at, 0), {
          x: pd.at.x,
          y: pd.at.y,
          net: pd.net ?? 0,
          kind: "pad",
          layers: pd.layers,
        });
      }
      if (!Number.isFinite(minX)) {
        minX = f.at.x - 1;
        minY = f.at.y - 1;
        maxX = f.at.x + 1;
        maxY = f.at.y + 1;
      }
      const pads = f.pads;
      const at = f.at;
      this.items.insert(
        { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
        {
          kind: "footprint",
          id: f.id,
          net: -1,
          label: `${f.ref || f.libId} ${f.value} (${f.layer})`,
          layers: [],
          // Unchanged rule: inside any pad's box, or within a millimetre of the placement origin.
          test: (p, tol) => {
            for (const pd of pads) {
              const hw = Math.max(pd.size.w, pd.size.h) / 2 + tol;
              if (Math.abs(p.x - pd.at.x) <= hw && Math.abs(p.y - pd.at.y) <= hw) return true;
            }
            return Math.hypot(at.x - p.x, at.y - p.y) <= 1 + tol;
          },
        },
      );
    }

    for (const t of doc.tracks()) {
      const [tStart, tEnd] = t.points;
      // The copper as it lies: the leg's route under its run's rule (its corners stay inside the ends' box).
      const path: Path = {
        subpaths: [
          { start: { x: tStart.x, y: tStart.y }, segments: t.route.slice(1).map((p) => ({ to: { x: p.x, y: p.y } })) },
        ],
      };
      const half = t.widthMm / 2;
      this.items.insert(segmentBox(tStart, tEnd, half), {
        kind: "track",
        id: t.id,
        net: t.net,
        label: `Track ${t.layer} net ${t.net} ${nets.get(t.net) || ""} ${t.widthMm}mm`,
        layers: [t.layer],
        test: (p, tol) => hitTestStroke(path, p, t.widthMm, tol),
      });
      for (const end of t.points)
        this.snaps.insert(box(end, 0), {
          x: end.x,
          y: end.y,
          net: t.net,
          kind: "end",
          layers: [t.layer],
        });
    }

    for (const a of doc.arcs()) {
      const [aStart, aMid, aEnd] = a.points;
      const poly = arcToPolyline(aStart, aMid, aEnd);
      const path: Path = {
        subpaths: [{ start: poly[0] ?? aStart, segments: poly.slice(1).map((p) => ({ to: p })) }],
      };
      let r: Rect = segmentBox(aStart, aEnd, a.widthMm / 2);
      for (const p of poly) r = grow(r, p, a.widthMm / 2);
      this.items.insert(r, {
        kind: "track",
        id: a.id,
        net: a.net,
        label: `Arc ${a.layer} net ${a.net} ${nets.get(a.net) || ""} ${a.widthMm}mm`,
        layers: [a.layer],
        test: (p, tol) => hitTestStroke(path, p, a.widthMm, tol),
      });
    }
    // A zone is picked by its outline: its inside is where the board's other copper is picked.
    for (const z of doc.zones()) {
      if (z.outline.length < 3) continue;
      const [first, ...rest] = z.outline;
      const path: Path = { subpaths: [{ start: first!, segments: rest.map((p) => ({ to: p })), closed: true }] };
      let r: Rect = segmentBox(first!, first!, 0);
      for (const p of z.outline) r = grow(r, p, 0);
      this.items.insert(r, {
        kind: "zone",
        id: z.id,
        net: z.net,
        label: `Zone ${z.layers.join(", ")} net ${z.net} ${nets.get(z.net) || ""}`,
        layers: z.layers,
        test: (p, tol) => hitTestStroke(path, p, 0, tol),
      });
    }
  }

  /**
   * The item under `world`, or null. `tol` is in DOCUMENT millimetres — pass
   * `View2D.clientTolerance(6)` so a 6-px grab stays 6 px at every zoom.
   */
  hit(world: Vec2, tol: number, visible: Set<string>): HitResult | null {
    const near = this.items.query(around(world, tol));
    let best: Entry | null = null;
    for (const e of near) {
      if (e.layers.length && !e.layers.some((l) => visible.has(l))) continue;
      if (best && PRIORITY[e.kind] >= PRIORITY[best.kind]) continue;
      if (!e.test(world, tol)) continue;
      best = e;
    }
    return best ? { kind: best.kind, id: best.id, net: best.net, label: best.label } : null;
  }

  /** The nearest magnetic snap point (pad centre / track end / via centre) within `tol` millimetres. */
  snap(world: Vec2, tol: number, layer?: string): SnapTarget | null {
    const near = this.snaps.query(around(world, tol));
    let best: SnapTarget | null = null;
    let bestD = tol;
    for (const s of near) {
      if (layer && s.layers.length && !s.layers.some((l) => l === layer || l === "*.Cu")) continue;
      const d = Math.hypot(s.x - world.x, s.y - world.y);
      if (d < bestD) {
        bestD = d;
        best = { x: s.x, y: s.y, net: s.net, kind: s.kind };
      }
    }
    return best;
  }
}

function padHit(path: Path, toLocal: Mat2D | null, p: Vec2, tol: number): boolean {
  const local = toLocal ? applyPoint(toLocal, p) : p;
  if (hitTestFill(path, local)) return true;
  // The tolerance ring around the outline, so a click just outside a small pad still picks it.
  return tol > 0 && hitTestStroke(path, local, 0, tol);
}

function box(p: Pt, r: number): Rect {
  const e = Math.max(r, EPS);
  return { x: p.x - e, y: p.y - e, width: e * 2, height: e * 2 };
}

/** A click's query rect, never degenerate. */
function around(p: Vec2, tol: number): Rect {
  const e = Math.max(tol, EPS);
  return { x: p.x - e, y: p.y - e, width: e * 2, height: e * 2 };
}

function segmentBox(a: Pt, b: Pt, r: number): Rect {
  const e = Math.max(r, EPS);
  const x = Math.min(a.x, b.x) - e;
  const y = Math.min(a.y, b.y) - e;
  return { x, y, width: Math.abs(b.x - a.x) + e * 2, height: Math.abs(b.y - a.y) + e * 2 };
}

function grow(rect: Rect, p: Pt, r: number): Rect {
  const x = Math.min(rect.x, p.x - r);
  const y = Math.min(rect.y, p.y - r);
  return {
    x,
    y,
    width: Math.max(rect.x + rect.width, p.x + r) - x,
    height: Math.max(rect.y + rect.height, p.y + r) - y,
  };
}
