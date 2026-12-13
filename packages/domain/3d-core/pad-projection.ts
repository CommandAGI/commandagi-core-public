/**
 * THE KERNEL-FREE SEGMENT OF THE SOLVE CHAIN — a pad's position becomes a sketch point's position.
 *
 * ```
 *   mate parameters ──▶ placement ──▶ PAD (u,v) ──▶ pinned sketch point ──▶ route ──▶ extrude
 *                                    └────────── this module ──────────┘
 * ```
 *
 * `solve-chain.ts` states the law (3D → projection → 2D → route → extrude, and never backwards).
 * This is the part of it that needs no b-rep at all, because a pad is DECLARED by its producer
 * rather than sampled off a solid — which is what lets an agent tool, a headless netlist and a drag
 * commit all evaluate it without OCCT.
 *
 * ── WHY THIS IS NOT A SECOND PIN RESOLVER ────────────────────────────────────────────────────────
 *
 * `ui/model/sketch/external.ts`'s `resolvePin` is the rebuild's pin resolver and handles every pin
 * kind, four of which need the kernel. Its PAD arm is {@link padPinPoint}, which lives here and which
 * that function now calls — one implementation of "where is this pad pin", used by two walkers with
 * deliberately different scopes:
 *
 *   • the rebuild resolves ALL pins, because a pad can move for reasons a drag knows nothing about
 *     (a footprint edited, a via re-placed, a layer plane moved);
 *   • {@link projectPadPins} resolves only the pad pins, at COMMIT time, because that is the whole of
 *     what a component drag can have changed and re-running the kernel for it would be the
 *     interaction the brief rules out ("if a drag needs a graph re-run the interaction is wrong").
 */

import type { Id } from "./ids";
import type { Sketch, SketchPin } from "./sketch/types";
import type { ThreeDDocument, Vec3 } from "./types";
import { padIndex, type Pad, type PadId } from "./terminals";
import { planarDragBy, type PlanarMate, type PlanarProjection } from "./planar-mate";

/** Where a pad pin resolves to, or WHY it cannot. Never a stale coordinate left in place. */
export type PadPinResolution =
  | { kind: "at"; uv: [number, number] }
  | { kind: "lost"; code: string; detail: string };

/**
 * THE PAD ARM of pin resolution. Pure, kernel-free, and the only implementation.
 *
 * A pad has a centre and no projected extent, so `center` is the only anchor it can answer — asking
 * for `minU_maxV` of a point is a question with no answer, and returning the centre anyway would be
 * a silent nearest fit.
 */
export function padPinPoint(
  pin: SketchPin,
  pads: ReadonlyMap<PadId, Pad> | undefined,
): PadPinResolution {
  if (pin.target.kind !== "pad") {
    return {
      kind: "lost",
      code: "not-a-pad-pin",
      detail: `this pin follows a ${pin.target.kind}, not a pad.`,
    };
  }
  if (pin.anchor !== "center") {
    return {
      kind: "lost",
      code: "pad-anchor-not-centre",
      detail:
        `a pad has a centre and no projected extent, so the only anchor it answers is "center"; ` +
        `this pin asks for "${pin.anchor}".`,
    };
  }
  if (!pads) {
    return {
      kind: "lost",
      code: "no-pad-index",
      detail: "this resolution was given no pad index, so a pad pin cannot be resolved.",
    };
  }
  const pad = pads.get(pin.target.pad);
  if (!pad) {
    return {
      kind: "lost",
      code: "pad-gone",
      detail:
        `pad "${pin.target.pad}" no longer exists — its producer "${pin.target.producer}" is gone or ` +
        `stopped making it. DELETED is not MOVED: this is surfaced rather than dropped, because a ` +
        `silently unpinned endpoint leaves a trace that still routes and is no longer connected to ` +
        `anything.`,
    };
  }
  const off = pin.offset;
  return {
    kind: "at",
    uv: off ? [pad.at[0] + off[0], pad.at[1] + off[1]] : [pad.at[0], pad.at[1]],
  };
}

/** One point this projection moved, with where it came from — what a drag report is built out of. */
export interface MovedPadPoint {
  sketch: Id;
  point: Id;
  pad: PadId;
  from: [number, number];
  to: [number, number];
}

export interface PadProjection {
  doc: ThreeDDocument;
  moved: MovedPadPoint[];
  /** Pins whose pad is gone. Reported, never dropped — see {@link padPinPoint}. */
  lost: { sketch: Id; point: Id; detail: string }[];
}

/**
 * WRITE EVERY PAD-PINNED SKETCH POINT TO ITS PAD'S CURRENT (u, v).
 *
 * Pure and idempotent: running it twice on an unchanged document returns a deep-equal one, and the
 * second run reports zero moves. That is what lets it sit inside a drag commit without the commit
 * having to know whether anything actually moved.
 */
export function projectPadPins(doc: ThreeDDocument): PadProjection {
  const pads = padIndex(doc);
  const moved: MovedPadPoint[] = [];
  const lost: { sketch: Id; point: Id; detail: string }[] = [];
  let features = doc.features;

  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!feature || feature.type !== "sketch") continue;
    let sketch: Sketch | null = null;
    for (const pointId of feature.sketch.pointOrder) {
      const point = feature.sketch.points[pointId];
      const pin = point?.pin;
      if (!point || !pin || pin.target.kind !== "pad") continue;
      const resolved = padPinPoint(pin, pads);
      if (resolved.kind === "lost") {
        lost.push({ sketch: id, point: pointId, detail: resolved.detail });
        continue;
      }
      const [x, y] = resolved.uv;
      if (Math.abs(x - point.x) <= 1e-9 && Math.abs(y - point.y) <= 1e-9) continue;
      sketch ??= {
        ...feature.sketch,
        points: { ...feature.sketch.points },
      };
      sketch.points[pointId] = { ...point, x, y };
      moved.push({
        sketch: id,
        point: pointId,
        pad: pin.target.pad,
        from: [point.x, point.y],
        to: [x, y],
      });
    }
    if (sketch) features = { ...features, [id]: { ...feature, sketch } };
  }

  return { doc: features === doc.features ? doc : { ...doc, features }, moved, lost };
}

/* ── the commit ──────────────────────────────────────────────────────────────────────────────────── */

/**
 * WHAT A COMPONENT DRAG COMMITS — the whole of it, and the reason it is ONE function.
 *
 * ```
 *   world delta ──▶ planarDragBy ──▶ mate (u, v, θ) ──▶ placement ──▶ pads ──▶ projectPadPins ──▶ route
 * ```
 *
 * Both halves already existed and every caller was spelling them out itself: the editor store's
 * `dragComponentInPlaneBy` wrote `planarDragBy` then `projectPadPins`, and EDA's 3D board tab was
 * about to write the identical pair a package away. Two spellings of one chain is how the second one
 * eventually drops the projection and a trace stops following its pad with nothing to notice.
 *
 * The pad projection is NOT optional and NOT a convenience: `projectPadPins`'s own docblock says why
 * it exists at commit time rather than in the rebuild — moving a component is the whole of what a
 * drag can have changed, so the kernel does not have to run for a trace to follow its pad. That is
 * the brief's "interaction previews; commit evaluates" made mechanical.
 */
export interface PlanarDragCommit {
  doc: ThreeDDocument;
  mate: PlanarMate;
  /**
   * WHAT THE CONSTRAINT DISCARDED. For a drag taken on the mate's own plane this is zero by
   * construction (`model/planar-drag-gesture.ts` says why); it is carried anyway because the same
   * door serves the transform gizmo, whose delta is free in three axes.
   */
  residual: PlanarProjection;
  /** Pad-pinned sketch points that followed the pads this move carried. */
  moved: MovedPadPoint[];
  /** Pins whose pad is gone — reported, never dropped. */
  lost: { sketch: Id; point: Id; detail: string }[];
}

export function planarDragCommit(
  doc: ThreeDDocument,
  component: Id,
  delta: { translation: Vec3; rotation?: [number, number, number, number] },
): PlanarDragCommit {
  const held = planarDragBy(doc, component, delta);
  const projected = projectPadPins(held.doc);
  return {
    doc: projected.doc,
    mate: held.mate,
    residual: held.projection,
    moved: projected.moved,
    lost: projected.lost,
  };
}
