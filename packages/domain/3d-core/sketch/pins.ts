/**
 * WHAT A SKETCH'S PINS DEPEND ON — the portable half.
 *
 * Resolving a pin needs the b-rep kernel (see ui/model/sketch/external.ts). Knowing WHICH FEATURES a
 * pin names needs nothing at all: the reference carries the feature id. That distinction is why this
 * is a separate module rather than a couple of functions over there — the timeline UI, the agent
 * tools and the api can all ask "what does this sketch follow?" without a kernel anywhere near them.
 *
 * A pin is the FIRST reference in this document model with a dependency edge that is actually
 * reliable. Every other one is signature-matched (`TopoRef`: nearest centre/area/length) and carries
 * `feature` only as an optional hint that most callers never populate — `captureFaceRef(occ, f)` in
 * the store passes none. So the timeline can enforce ordering for pins and cannot, honestly, for
 * fillets. This module claims exactly the first and nothing more.
 */
import type { Id } from "../ids";
import type { Sketch } from "./types";

/**
 * The feature ids this sketch follows, deduplicated — from its pins AND from its live projections.
 * Empty for a sketch that follows nothing.
 *
 * Both are the same kind of edge: a reference that names its feature exactly, rather than a
 * signature that merely hints at one. The timeline treats them identically.
 */
export function sketchPinDependencies(sketch: Sketch): Id[] {
  const out = new Set<Id>();
  for (const id of sketch.pointOrder) {
    const pin = sketch.points[id]?.pin;
    if (!pin) continue;
    const feature =
      pin.target.kind === "body"
        ? pin.target.feature
        : pin.target.kind === "pad"
          ? // A PAD pin is the EDA half of L2: the trace's sketch is a descendant of the producer it
            // terminates on, by construction, which is why band ② precedes band ③ with no ordering rule.
            pin.target.producer
          : pin.target.ref.feature;
    if (feature) out.add(feature);
  }
  for (const id of sketch.projectionOrder ?? []) {
    const feature = sketch.projections?.[id]?.feature;
    if (feature) out.add(feature);
  }
  return [...out];
}

/**
 * The points a pin places — what the solve must hold still, handed to graphics' `solveSketch` as its
 * `fixed` set. A pin is resolved BEFORE the solve, so to the solver it is an ordinary fixed point.
 */
export function pinnedPointIds(sketch: Sketch): Set<Id> {
  const out = new Set<Id>();
  for (const id of sketch.pointOrder) if (sketch.points[id]?.pin) out.add(id);
  return out;
}

/*
 * `earliestIndexForPins(order, sketch)` USED TO LIVE HERE and is deleted, not moved.
 *
 * It answered "one past the last feature this sketch's pins follow, in the timeline" — a question that
 * only exists while a stored list is the model. A pin is a dependency EDGE now, so the equivalent
 * question is asked of the graph (`model/feature-graph.ts` → `presentationBounds`), and it is asked
 * about the PRESENTATION LIST rather than about evaluation: the pin cannot break whatever the list
 * does, and what the bound protects is the list's honesty, not the reference.
 */

/**
 * Each feature that sketches' pins follow → those sketches' ids, in the order given: what breaks if that feature is
 * deleted. One pass over the sketches for every feature at once (the feature tree asks it of each row).
 */
export function sketchesByPinnedFeature(sketches: readonly { id: Id; sketch: Sketch }[]): Map<Id, Id[]> {
  const out = new Map<Id, Id[]>();
  for (const { id, sketch } of sketches)
    for (const dep of new Set(sketchPinDependencies(sketch))) {
      const list = out.get(dep);
      if (list) list.push(id);
      else out.set(dep, [id]);
    }
  return out;
}
