/**
 * TERMINAL PRODUCERS — band ②, and the reason band ② precedes band ③ by CONSTRUCTION.
 *
 * A terminal producer is anything that produces PADS: a component placement, a via, a PLATED hole.
 * That shared output is the whole category — a trace terminates on a pad, terminating on a pad means
 * BINDING to it, a binding is a reference and a reference is a dependency edge (L2). So a trace
 * sketch is a descendant of every producer it terminates on and no ordering rule enforces it. A rule
 * that maintained the ordering would be evidence the bindings were not real edges.
 *
 * ── BOARD HOLES SPLIT, AND THE SPLIT IS THE POINT ─────────────────────────────────────────────────
 *
 * A PLATED hole is a terminal producer: it has a pad on every copper layer it passes through, and a
 * trace may bind to it. A MECHANICAL hole (`HoleFeature`, `type: "hole"`) is subtractive on the board
 * body and nothing else. They are DIFFERENT NODES IN DIFFERENT BANDS, and calling them one thing is
 * how a mounting hole ends up in a netlist. Here that is enforced by shape rather than by a check:
 * `hole` is not in {@link TERMINAL_PRODUCER_TYPES}, so {@link terminalPadsOf} returns `null` for it,
 * so {@link documentPads} never mints a pad id naming it, so no binding can reference one — and
 * `bindTraceEndpoint` refuses with the reason rather than silently doing nothing.
 *
 * ── A COMPONENT PRODUCES PADS BY DECLARATION, NOT BY TYPE ─────────────────────────────────────────
 *
 * `ExternalPartRef.footprint` is absent on every mechanical part. A placed part with no footprint
 * produces no pads for exactly the same reason a mechanical hole does not, which is the same law
 * stated once rather than twice.
 *
 * PURE and kernel-free: a pad's position is read off the sketch points and the datum planes the
 * document already carries. Nothing here calls OCCT, and nothing here tests coincidence.
 */

import type { Id } from "./ids";
import type {
  ComponentFootprint,
  CopperLayerRef,
  DatumPlane,
  Feature,
  FeatureType,
  FootprintPad,
  GenerateViaFeature,
  Placement,
  PlatedHoleFeature,
  ThreeDDocument,
  Vec3,
} from "./types";
import { placementApply, placementDirection } from "./placement";
import { planeIn, resolveDatumPlanes } from "./datum-planes";

/** A pad's document-unique identity. See {@link padId} for the shape and why it is derived. */
export type PadId = string;

/** What kind of producer made a pad. Presentation and diagnostics; the binding graph reads none of it. */
export type PadKind = "component" | "via" | "platedHole" | "trace";

/** One connection point a trace may terminate on. */
export interface Pad {
  id: PadId;
  /** The feature that produced it — the target of the dependency edge a binding creates. */
  producer: Id;
  kind: PadKind;
  /** The copper layer's name, as the design's planar geometry refers to it. */
  layer: string;
  /** The datum plane that layer's sketches are drawn on. */
  plane: Id;
  /** Pad centre in the layer plane's own (u,v) millimetres. */
  at: [number, number];
  /** The pin this pad is, when a component named it (`1`, `A2`, `GND`). Absent for a via or a hole. */
  terminal?: string;
}

/**
 * THE THREE FEATURE TYPES THAT CAN PRODUCE PADS.
 *
 * `hole` is deliberately absent and that absence is load-bearing — see this file's header. A fourth
 * entry here is a claim that a new node belongs in band ②, and it should be as hard to add as it
 * looks.
 */
export const TERMINAL_PRODUCER_TYPES: ReadonlySet<FeatureType> = new Set<FeatureType>([
  "externalPart",
  "generateVia",
  "platedHole",
  "pcbTrace",
]);

/**
 * The conductor feature types — the ones that produce a body of copper.
 *
 * `copperPour` is here and is NOT in {@link TERMINAL_PRODUCER_TYPES}: a pour is copper, so it has a
 * material and electrical properties and a body; it mints no pad, because nothing terminates ON a
 * plane at a named point. That asymmetry is the same one that keeps a mechanical `hole` out of band ②.
 */
export const CONDUCTOR_TYPES: ReadonlySet<FeatureType> = new Set<FeatureType>([
  "pcbTrace",
  "copperPour",
  "generateVia",
  "platedHole",
]);

/**
 * A pad's id: the producer, the layer and the local terminal, joined.
 *
 * DERIVED rather than minted, so it survives a save/reload and a rebuild without a second table
 * mapping ids to producers. `#` and `@` cannot appear in a feature id (nanoid's alphabet) or in a
 * KiCad layer name, so the join is unambiguous.
 */
export function padId(producer: Id, layer: string, local: string): PadId {
  return `${producer}#${local}@${layer}`;
}

/** The producer named by a pad id, without consulting the document. */
export function padProducer(id: PadId): Id {
  const hash = id.indexOf("#");
  return hash < 0 ? id : id.slice(0, hash);
}

/* ── plane geometry, kernel-free ─────────────────────────────────────────────────────────────────── */

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return l < 1e-12 ? a : [a[0] / l, a[1] / l, a[2] / l];
};

/** The plane's (u, v) basis — `v = n × u`, matching `kernel/geom`'s frame convention. */
export function planeBasis(plane: DatumPlane): { u: Vec3; v: Vec3; n: Vec3 } {
  const n = norm(plane.normal);
  const u = norm(plane.xAxis);
  return { u, v: cross(n, u), n };
}

/** A world point's coordinates in a plane's own (u, v) millimetres. */
export function projectOntoPlane(plane: DatumPlane, p: Vec3): [number, number] {
  const { u, v } = planeBasis(plane);
  const d = sub(p, plane.origin);
  return [dot(d, u), dot(d, v)];
}

/**
 * A layer plane's signed elevation along its own normal, measured from the document origin.
 *
 * This is what makes a via barrel's LENGTH derivable without a kernel: the span between the
 * outermost and innermost layer planes it touches.
 */
export function planeElevation(plane: DatumPlane): number {
  return dot(plane.origin, norm(plane.normal));
}

/* ── the producers ───────────────────────────────────────────────────────────────────────────────── */

/** Named refusals. A caller that gets one has a sentence to show a user, never a nearest fit. */
export class TerminalError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "TerminalError";
  }
}

/**
 * THE RESOLVED DATUM PLANES of a document, as the ONE lookup — `doc.planes` and the `datumPlane`
 * FEATURES together.
 *
 * A caller that walks many producers resolves once and passes the map in; a caller with a single
 * feature lets this do it. Both answers are `model/datum-planes.ts`'s, which is the point: this used
 * to read `doc.planes` alone, and W4's copper layer planes are `datumPlane` FEATURES that only reach
 * `doc.planes` when something has run `withResolvedDatumPlanes` or a kernel rebuild first. A board
 * whose layers had been generated and not yet resolved therefore reported EVERY pad as a dangling
 * reference to a plane the document plainly holds — the refusal fired, and it named the wrong failure.
 */
export type DatumLookup = ReadonlyMap<Id, DatumPlane>;

function datumsOf(doc: ThreeDDocument): DatumLookup {
  return resolveDatumPlanes(doc);
}

function requirePlane(
  doc: ThreeDDocument,
  ref: CopperLayerRef,
  producer: Id,
  datums: DatumLookup,
): DatumPlane {
  // `planeIn` — `model/datum-planes.ts`'s ONE precedence, with the resolution hoisted out of the walk.
  // This read `doc.planes?.[ref.plane] ?? datums.get(ref.plane)`, which is the MATERIALISATION first
  // and therefore the OPPOSITE of `documentPlane`; see `planeIn`'s header for the pad that was minted
  // against one plane and drawn against the other.
  const plane = ref.plane === undefined ? null : planeIn(datums, doc, ref.plane);
  if (!plane) {
    throw new TerminalError(
      "layer-plane-missing",
      ref.plane === undefined
        ? `"${producer}" is on copper layer "${ref.name}", which names NO datum plane. A pad is a point in a ` +
            `plane, so a producer whose copper lies on an unwrapped curved surface cannot mint one, and a plane ` +
            `invented here would put the pad where the copper is not.`
        : `"${producer}" is on copper layer "${ref.name}", whose datum plane "${ref.plane}" is neither a named ` +
            `plane of this document nor a datum-plane feature in it. That is a DANGLING reference, not a ` +
            `placement to guess at: the layer generator produces these planes, and a conductor whose plane was ` +
            `deleted has lost the surface it was drawn on.`,
    );
  }
  return plane;
}

/** The sketch points a conductor path names, in order, as (u,v) — refusing on a point that is gone. */
export function pathPoints(
  doc: ThreeDDocument,
  feature: Id,
  sketch: Id,
  points: readonly Id[],
): [number, number][] {
  const sketchFeature = doc.features[sketch];
  if (!sketchFeature || sketchFeature.type !== "sketch") {
    throw new TerminalError(
      "path-sketch-missing",
      `"${feature}" routes through sketch "${sketch}", which is not a sketch feature in this document.`,
    );
  }
  const out: [number, number][] = [];
  for (const id of points) {
    const p = sketchFeature.sketch.points[id];
    if (!p) {
      throw new TerminalError(
        "path-point-missing",
        `"${feature}" names sketch point "${id}" in "${sketch}", which no longer exists. A deleted target is a ` +
          `dangling reference and must be surfaced: dropping it silently leaves a run that still evaluates and no ` +
          `longer means what it said.`,
      );
    }
    out.push([p.x, p.y]);
  }
  return out;
}

/** Every pad a via or plated hole produces: one per placement point, per layer it touches. */
function barrelPads(
  doc: ThreeDDocument,
  feature: GenerateViaFeature | PlatedHoleFeature,
  kind: PadKind,
  datums: DatumLookup,
): Pad[] {
  if (feature.layers.length < 2) {
    throw new TerminalError(
      "barrel-spans-one-layer",
      `"${feature.id}" declares ${feature.layers.length} copper layer(s). A barrel joins layers; one layer joins ` +
        `nothing, and a zero-length barrel is a hole rather than a conductor.`,
    );
  }
  const at = pathPoints(doc, feature.id, feature.at.sketch, feature.at.points);
  const out: Pad[] = [];
  for (const [index, p] of at.entries()) {
    const local = feature.at.points[index]!;
    for (const layer of feature.layers) {
      out.push({
        id: padId(feature.id, layer.name, local),
        producer: feature.id,
        kind,
        layer: layer.name,
        plane: requirePlane(doc, layer, feature.id, datums).id,
        at: p,
      });
    }
  }
  return out;
}

/**
 * Every pad a placed component produces — THROUGH THE PLACEMENT, not beside it.
 *
 * A footprint pad's `at` is a 2D offset in the PART's own frame. Where it lands on copper is that
 * offset carried through the whole {@link Placement} — scale, rotation, translation — by the one
 * transform `rebuild.ts` uses for the part's body, and then projected into the layer plane. Reading
 * the translation alone (which is what this did until 2026-09-03) makes a rotated footprint report
 * pads the body is not at: measured, an 0805 at (10,0) rotated 90° about the board normal reported
 * [9,0] and [11,0] instead of [10,-1] and [10,1], and every bound trace endpoint followed the wrong
 * number while the body followed the right one.
 *
 * ── THE PRECONDITION, CHECKED (L4) ───────────────────────────────────────────────────────────────
 *
 * A footprint is PLANAR: its pads have no third coordinate, so they only mean anything when the
 * part's local XY lies in the copper plane. `projectOntoPlane` would otherwise drop an out-of-plane
 * component in silence and place the pad where the copper is not. So the part's transformed local Z
 * is required to be parallel to the layer normal, and a part tipped off its board is REFUSED naming
 * the angle rather than flattened into a plausible-looking coordinate.
 */
function componentPads(
  doc: ThreeDDocument,
  feature: Feature & { id: Id },
  footprint: ComponentFootprint,
  placement: Placement,
  datums: DatumLookup,
): Pad[] {
  const byName = new Map<string, CopperLayerRef>(footprint.layers.map((l) => [l.name, l]));
  const out: Pad[] = [];
  for (const pad of footprint.pads) {
    const layer = byName.get(pad.layer);
    if (!layer) {
      throw new TerminalError(
        "footprint-layer-undeclared",
        `"${feature.id}" has a pad "${pad.terminal}" on copper layer "${pad.layer}", which its footprint does not ` +
          `declare a plane for. A pad with no plane has no place to be, and guessing one would put it on the wrong side.`,
      );
    }
    const plane = requirePlane(doc, layer, feature.id, datums);
    const { n } = planeBasis(plane);
    const localUp = placementDirection(placement, [0, 0, 1]);
    const upLen = Math.hypot(localUp[0], localUp[1], localUp[2]);
    const alignment = upLen < 1e-12 ? 0 : Math.abs(dot(localUp, n) / upLen);
    if (alignment < 1 - 1e-6) {
      throw new TerminalError(
        "footprint-not-parallel-to-its-layer",
        `"${feature.id}" is placed with its local Z ${((Math.acos(Math.min(1, alignment)) * 180) / Math.PI).toFixed(2)}° ` +
          `off the normal of copper layer "${layer.name}", so its footprint does not lie in that plane. A footprint pad ` +
          `has two coordinates and only means something in the plane it was drawn for; projecting one from a tipped part ` +
          `would drop the out-of-plane component and put the pad where the copper is not.`,
      );
    }
    out.push({
      id: padId(feature.id, layer.name, pad.terminal),
      producer: feature.id,
      kind: "component",
      layer: layer.name,
      plane: plane.id,
      at: projectOntoPlane(plane, placementApply(placement, [pad.at[0], pad.at[1], 0])),
      terminal: pad.terminal,
    });
  }
  return out;
}

/**
 * The pads THIS feature produces, or `null` when it is not a terminal producer at all.
 *
 * `null` and `[]` are different answers and the difference matters: `null` is "this is not in band ②"
 * (a mechanical hole, an extrude, a fillet) and `[]` is "it is, and it declared none" (a placed part
 * whose footprint has an empty pad list). Only the second is a document a user can fix by adding pads.
 */
export function terminalPadsOf(
  doc: ThreeDDocument,
  feature: Feature,
  datums: DatumLookup = datumsOf(doc),
): Pad[] | null {
  switch (feature.type) {
    case "pcbTrace": {
      // Surface-atlas points have no planar terminal; no datum may be invented for them.
      if (feature.layer.plane === undefined) return [];
      const sketch = doc.features[feature.path.sketch];
      if (
        sketch?.type !== "sketch" ||
        sketch.plane.type !== "datum" ||
        sketch.plane.plane !== feature.layer.plane
      )
        throw new TerminalError(
          "trace-terminal-plane-mismatch",
          `Trace "${feature.id}" does not name a sketch on its copper layer plane.`,
        );
      if (new Set(feature.path.points).size !== feature.path.points.length)
        throw new TerminalError(
          "trace-terminal-point-ambiguous",
          `Trace "${feature.id}" repeats an authored point identity.`,
        );
      const plane = requirePlane(doc, feature.layer, feature.id, datums);
      const points = pathPoints(doc, feature.id, feature.path.sketch, feature.path.points);
      return feature.path.points.map((point, i) => ({
        id: padId(feature.id, feature.layer.name, point),
        producer: feature.id,
        kind: "trace" as const,
        layer: feature.layer.name,
        plane: plane.id,
        at: points[i]!,
      }));
    }
    case "generateVia":
      return barrelPads(doc, feature, "via", datums);
    case "platedHole":
      return barrelPads(doc, feature, "platedHole", datums);
    case "externalPart":
      return feature.footprint
        ? componentPads(doc, feature, feature.footprint, feature.placement, datums)
        : null;
    default:
      return null;
  }
}

/** Every pad in the document, in a deterministic order (producer id, then declaration order). */
export function documentPads(doc: ThreeDDocument): Pad[] {
  // Resolved ONCE for the whole walk: `resolveDatumPlanes` is a pass over every feature, and asking it
  // per producer would make this quadratic on exactly the documents it matters on (a board).
  const datums = datumsOf(doc);
  const out: Pad[] = [];
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!feature) continue;
    const pads = terminalPadsOf(doc, feature, datums);
    if (pads) out.push(...pads);
  }
  return out;
}

/** Index of {@link documentPads} by id — what a binding resolves against. */
export function padIndex(doc: ThreeDDocument): Map<PadId, Pad> {
  return new Map(documentPads(doc).map((p) => [p.id, p]));
}

/**
 * THE PADS ONE CONDUCTOR OWNS — the pads its own copper already joins, before any binding.
 *
 * A via barrel is ONE piece of copper touching several layers, so its pads are joined by the barrel
 * itself and not by a binding anyone authored. A component is NOT a conductor: a resistor's two pads
 * are emphatically not shorted, and returning them here would short every part on the board.
 */
export function conductorOwnedPads(
  doc: ThreeDDocument,
  feature: Feature,
  datums: DatumLookup = datumsOf(doc),
): Pad[] {
  switch (feature.type) {
    case "pcbTrace":
    case "generateVia":
    case "platedHole":
      return terminalPadsOf(doc, feature, datums) ?? [];
    default:
      return [];
  }
}
