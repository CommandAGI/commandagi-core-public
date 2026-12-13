/**
 * PINS — a sketch point whose position the MODEL decides.
 *
 * ## What this is for
 *
 * "Make this rectangle run from that block's bottom-left corner to this boss's top-right corner, as
 * they would be when projected onto the sketch plane." That sentence is not expressible as a 2D
 * constraint, because neither corner is in the sketch: both are b-rep, and "bottom-left" is a fact
 * about how they FLATTEN onto this particular plane, not about 3D. So it cannot live in PlaneGCS.
 *
 * ## Why the solver still doesn't touch geometry
 *
 * The obvious move is to give the constraint solver access to the triangulation so it can evaluate a
 * projected-corner term while it iterates. That would make PlaneGCS depend on the b-rep kernel, on
 * the thin client's payload kernel, and on rebuild ordering — and buy nothing, because the term is
 * CONSTANT during a solve. A pin's target is upstream of the sketch in the feature timeline; it
 * cannot move while the sketch solves.
 *
 * So the split is: RESOLVE, then SOLVE. This module evaluates every pin against the b-rep, writes
 * the resulting (u,v) onto the point, and the solver reads it as a fixed point (see
 * `solveSketch`, which hands every pinned point to graphics' solve as its `fixed` set). PlaneGCS
 * stays a pure 2D solver. The associativity the user
 * wants comes from the fact that this runs on EVERY rebuild: move the block, and the rectangle's
 * corner follows on the next evaluation.
 *
 * ## What "projected onto the sketch plane" means, precisely
 *
 * A target is flattened by sampling its boundary — its vertices, plus its edges discretized into
 * polylines — projecting each sample into sketch (u,v), and taking the axis-aligned box of the
 * result. Every anchor except `vertex` reads off that box (or the sample centroid).
 *
 * Boundary sampling is the definition, not an approximation of something better: it is exactly what
 * the payload kernel can answer, so a pin resolves identically on the thin client and on the server.
 * The one thing it does NOT capture is a curved face's silhouette where that silhouette lies
 * strictly inside no edge — a sphere's equator seen edge-on, say. A true silhouette is a kernel-only
 * projection (`OccApi.project*`), it is view-dependent in general, and a sketch plane is not a view.
 * Anchoring to a sphere's flattened extent therefore reads its seam and pole edges. That is stated
 * here rather than papered over, because a pin that silently meant something else would be worse.
 */
import { pointToPlane, type Frame, type Vec2, type Vec3 } from "../../kernel/geom";
import type { OccApi, ShapeHandle } from "../../kernel/occ/api";
import type { Id } from "@commandagi/3d-core/ids";
import type { Sketch, SketchPin, SketchPinAnchor, SketchPinTarget } from "@commandagi/3d-core/sketch/types";
import { resolveEdge, resolveFace, resolveVertex } from "../topology";
import type { ThreeDDocument } from "@commandagi/3d-core/types";
import { referenceWouldCycle } from "@commandagi/3d-core/feature-graph";
import type { Pad, PadId } from "@commandagi/3d-core/terminals";
import { padPinPoint } from "@commandagi/3d-core/pad-projection";
import type { SketchFixer } from "@commandagi/2d-core/sketch";
import { pinnedPointIds } from "@commandagi/3d-core/sketch/pins";
import type { SketchMount } from "../ops/build";

/** How finely a curved edge is sampled when flattening it. Straight edges need only their ends. */
const EDGE_SAMPLES = 48;

/** A body as the resolver needs to see it: its shape, and the features that produced it. */
export interface PinBody {
  shape: ShapeHandle;
  featureIds: Id[];
}

export class SketchPinError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SketchPinError";
  }
}

/**
 * Resolve every pinned point in `sketch` against the current bodies, writing the derived (u,v) back
 * onto the points. Mutates `sketch`. Returns the number of points moved.
 *
 * Throws {@link SketchPinError} on a pin whose target no longer exists. A dangling pin is a real
 * failure of the document — the sketch is now claiming to follow something that is gone — and the
 * rebuild reports it against this feature the same way it reports a lost fillet edge. Leaving the
 * point at its stale coordinates would look like it still worked.
 */
export function resolveSketchPins(
  sketch: Sketch,
  frame: Frame,
  occ: OccApi,
  bodies: readonly PinBody[],
  pads?: ReadonlyMap<PadId, Pad>,
): number {
  let moved = 0;
  const failures: string[] = [];
  for (const id of sketch.pointOrder) {
    const p = sketch.points[id];
    if (!p?.pin) continue;
    let uv: Vec2;
    try {
      uv = resolvePin(p.pin, frame, occ, bodies, pads);
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
      continue;
    }
    if (Math.abs(uv[0] - p.x) > 1e-9 || Math.abs(uv[1] - p.y) > 1e-9) moved++;
    p.x = uv[0];
    p.y = uv[1];
  }
  if (failures.length) throw new SketchPinError(failures.join("; "));
  return moved;
}

/**
 * PINS AS A MOUNT FIXER (graphics' `SketchFixer`, S8). A sketch DECLARES pins on its POINTS — which is
 * the fact the rebuild's own atlas guard got wrong: it read `sketch.pins`, a field no sketch has, so a
 * pinned sketch on an unwrapped domain was never refused and its pins silently stopped following the
 * model. `declaredIn` reads the points, through the same `pinnedPointIds` the solve holds.
 *
 * `pads` is a thunk because a pad index costs a document walk and only a plane-mounted sketch with pins
 * needs one.
 */
export function sketchPinFixer(
  sketchLabel: string,
  occ: OccApi,
  bodies: readonly PinBody[],
  pads?: () => ReadonlyMap<PadId, Pad>,
): SketchFixer<SketchMount, Sketch> {
  return {
    name: "pins",
    declaredIn: (sketch) => pinnedPointIds(sketch).size > 0,
    refuses: (mount) =>
      mount.kind === "plane"
        ? null
        : `${sketchLabel} is mounted on the unwrapped domain "${mount.domain.id}" and declares pinned ` +
          `points. A pin projects a point of the model through ONE plane's frame, and an atlas of ` +
          `curved charts has none — use the atlas's own reverse map`,
    apply: (sketch, mount) => {
      if (mount.kind === "plane") resolveSketchPins(sketch, mount.frame, occ, bodies, pads?.());
    },
    fixedBy: (sketch) => pinnedPointIds(sketch),
  };
}

/** The sketch-space point a single pin names. */
export function resolvePin(
  pin: SketchPin,
  frame: Frame,
  occ: OccApi,
  bodies: readonly PinBody[],
  pads?: ReadonlyMap<PadId, Pad>,
): Vec2 {
  // A PAD is not a b-rep sub-shape: its producer DECLARED it, so its position is already known in the
  // layer plane's own (u,v) and there is nothing to flatten. That is why it short-circuits above
  // `sampleTarget` rather than being another arm inside it — and why a pad pin resolves identically
  // with no kernel at all, which is what a headless netlist or an agent tool needs.
  if (pin.target.kind === "pad") {
    // ONE implementation of "where is this pad pin", and it lives in the MODEL because it needs no
    // kernel: a headless netlist, an agent tool and a component drag's commit all resolve it the
    // same way. See `model/pad-projection.ts`.
    const resolved = padPinPoint(pin, pads);
    if (resolved.kind === "lost") throw new SketchPinError(pinLost(pin, resolved.detail));
    return resolved.uv;
  }
  const samples = sampleTarget(pin.target, occ, bodies);
  if (samples.length === 0) throw new SketchPinError(pinLost(pin, "flattened to nothing"));
  const flat = samples.map((s) => pointToPlane(frame, s));
  const uv = anchorOf(flat, pin.anchor, pin);
  const off = pin.offset;
  return off ? [uv[0] + off[0], uv[1] + off[1]] : uv;
}

/** The 3D points that define a target's flattened extent. */
function sampleTarget(
  target: Exclude<SketchPinTarget, { kind: "pad" }>,
  occ: OccApi,
  bodies: readonly PinBody[],
): Vec3[] {
  switch (target.kind) {
    case "vertex": {
      for (const b of bodies) {
        const v = resolveVertex(occ, b.shape, target.ref);
        if (v != null) return [occ.vertexPosition(v)];
      }
      throw new SketchPinError(
        `pinned vertex not found on any body (was near ${fmt(target.ref.signature.point)})`,
      );
    }
    case "edge": {
      for (const b of bodies) {
        const e = resolveEdge(occ, b.shape, target.ref);
        if (e != null) return occ.discretizeEdge(e, EDGE_SAMPLES);
      }
      throw new SketchPinError(
        `pinned edge not found on any body (was near ${fmt(target.ref.signature.point)})`,
      );
    }
    case "face": {
      for (const b of bodies) {
        const f = resolveFace(occ, b.shape, target.ref);
        if (f != null) return boundarySamples(occ, f);
      }
      throw new SketchPinError(
        `pinned face not found on any body (was near ${fmt(target.ref.signature.point)})`,
      );
    }
    case "body": {
      const body = bodyForFeature(bodies, target.feature);
      if (!body)
        throw new SketchPinError(`pinned body from feature ${target.feature} no longer exists`);
      return boundarySamples(occ, body.shape);
    }
  }
}

/**
 * Which body a `{kind: "body"}` pin means. Lineage, not geometry: the pin names the feature that
 * produced the solid, so the pin survives the solid being moved, resized or filleted — which is the
 * entire reason to have a pin. When several bodies carry the feature in their lineage (a split, a
 * pattern) the one that ENDS with it is the body that feature produced; the others merely descend
 * from it.
 */
function bodyForFeature(bodies: readonly PinBody[], feature: Id): PinBody | null {
  const carrying = bodies.filter((b) => b.featureIds.includes(feature));
  if (carrying.length === 0) return null;
  return carrying.find((b) => b.featureIds[b.featureIds.length - 1] === feature) ?? carrying[0]!;
}

/** Vertices + discretized edges of a shape — everything that bounds it. */
function boundarySamples(occ: OccApi, shape: ShapeHandle): Vec3[] {
  const out: Vec3[] = [];
  for (const v of occ.getVertices(shape)) out.push(occ.vertexPosition(v));
  for (const e of occ.getEdges(shape)) {
    for (const p of occ.discretizeEdge(e, EDGE_SAMPLES)) out.push(p);
  }
  return out;
}

/** Read the requested anchor off a set of already-flattened samples. */
function anchorOf(flat: readonly Vec2[], anchor: SketchPinAnchor, pin: SketchPin): Vec2 {
  if (anchor === "vertex") {
    if (flat.length !== 1) {
      throw new SketchPinError(
        pinLost(pin, `the "vertex" anchor needs a vertex target, got ${pin.target.kind}`),
      );
    }
    return flat[0]!;
  }
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let sumU = 0;
  let sumV = 0;
  for (const [u, v] of flat) {
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    sumU += u;
    sumV += v;
  }
  const midU = (minU + maxU) / 2;
  const midV = (minV + maxV) / 2;
  switch (anchor) {
    case "centroid":
      return [sumU / flat.length, sumV / flat.length];
    case "center":
      return [midU, midV];
    case "minU":
      return [minU, midV];
    case "maxU":
      return [maxU, midV];
    case "minV":
      return [midU, minV];
    case "maxV":
      return [midU, maxV];
    case "minU_minV":
      return [minU, minV];
    case "maxU_minV":
      return [maxU, minV];
    case "minU_maxV":
      return [minU, maxV];
    case "maxU_maxV":
      return [maxU, maxV];
  }
}

function pinLost(pin: SketchPin, why: string): string {
  return `pin to ${pin.label ?? pin.target.kind} (${pin.anchor}): ${why}`;
}

function fmt(p: Vec3): string {
  return `[${p.map((n) => Number(n.toFixed(2))).join(", ")}]`;
}

/** The anchors a given target kind can answer. A vertex is a point; it has no box to read corners off. */
export function anchorsFor(kind: SketchPinTarget["kind"]): SketchPinAnchor[] {
  if (kind === "vertex") return ["vertex"];
  // A pad is a declared point, not a projected silhouette: there is no box to read a corner off.
  if (kind === "pad") return ["center"];
  return [
    "minU_minV",
    "maxU_minV",
    "minU_maxV",
    "maxU_maxV",
    "center",
    "centroid",
    "minU",
    "maxU",
    "minV",
    "maxV",
  ];
}

/**
 * Whether `feature` may be pinned to from the sketch feature `sketchId`.
 *
 * A pin is a dependency edge, and the only thing that can make one illegal is a CYCLE: naming a
 * feature that (transitively) depends on this sketch — the extrude of this very sketch, say, or a body
 * built from it. There is no longer a "later in the timeline" case to check, because there is no
 * timeline: referencing a body MAKES it an ancestor, so a pin to anything that is not already
 * downstream is legal by construction and stays legal however the left-hand list is arranged.
 *
 * Refused at the moment of the PICK, where it is actionable, rather than reported by the rebuild as
 * "that body does not exist" — which reads like a bug rather than like the user's mistake.
 * {@link import("@commandagi/3d-core/feature-graph").referenceWouldCycle} names the path that closes.
 */
export function pinTargetIsLegal(doc: ThreeDDocument, sketchId: Id, feature: Id): boolean {
  if (!doc.features[feature] || !doc.features[sketchId]) return false;
  return referenceWouldCycle(doc, sketchId, feature) === null;
}

/**
 * Whether a rebuilt body may be pinned to from `sketchId`: no feature in its lineage may be the sketch
 * itself or anything downstream of it.
 *
 * The old rule also excluded a body that gets MODIFIED later, on the grounds that the pin would resolve
 * against the earlier shape while the user clicked the final one. That case is gone rather than
 * unhandled: the pin binds the producing feature, and binding it makes its whole `consumes` chain an
 * ancestor of the sketch — so the shape the pin resolves against IS the one on screen.
 */
export function bodyIsPinnable(doc: ThreeDDocument, sketchId: Id, lineage: readonly Id[]): boolean {
  return lineage.every((f) => pinTargetIsLegal(doc, sketchId, f));
}
