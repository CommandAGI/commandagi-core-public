/**
 * L3 — A SNAP MUST BIND, OR BE REFUSED. And the net is the connected component of the BINDING GRAPH.
 *
 * A trace endpoint that lands on a pad without binding to it is a design that LOOKS connected and is
 * not. That is the single most expensive failure mode in this domain, and it is entirely preventable
 * here **because binding is what creates the dependency edge anyway** — so the bind costs nothing the
 * graph did not already need.
 *
 * TWO STATES, NOT THREE. Snapping to a bindable target BINDS. Snapping to something not bindable is
 * REFUSED with the reason. There is no "visually coincident but unbound", which is precisely what
 * geometry-derived connectivity produces by construction.
 *
 * ── THERE IS NO COINCIDENCE TEST IN THIS FILE, AND THAT IS THE POINT ─────────────────────────────
 *
 * Realised connectivity is NOT derived from geometry. {@link realisedNets} is a union-find over
 * DECLARED bindings and the pads a barrel's own copper already joins. Grep this module for a
 * distance, a tolerance, a quantization or a rounding and you will not find one. Contrast the
 * mechanism it replaces: KiCad's union-find over quantized pin-tip COINCIDENCE, which is geometry
 * deciding electricity, and which shorted every multi-unit symbol in this tree until 2026-09-02 —
 * silently, in netlists that looked ordinary, with ERC reporting the engine's bug as the user's
 * design error.
 *
 * ── THE THREE-WAY SPLIT, AND WHY NEITHER SURFACE IS THE OTHER'S PROJECTION ───────────────────────
 *
 *   schematic       the NET RELATION — which pins are MEANT to be connected      AUTHORED INTENT
 *   PCB (here)      the BINDING GRAPH — which pads are actually joined by copper REALISED
 *   ratsnest / DRC  the DIFFERENCE between them                                  DERIVED, never stored
 *
 * An unrouted net is intent with no realisation; a short is realisation with no intent. Both are
 * named diffs rather than error classes someone invented. The intent half lives in `app-eda`
 * (`documentNetlist`, which reads `eda.net` bindings with no derivation and no second opinion); this
 * module is the realised half and must never grow a second reading of either.
 */

import type { Id } from "./ids";
import type { CopperPourFeature, PcbTraceFeature, ThreeDDocument } from "./types";
import type { Sketch } from "./sketch/types";
import {
  type Pad,
  type PadId,
  TERMINAL_PRODUCER_TYPES,
  TerminalError,
  conductorOwnedPads,
  padIndex,
} from "./terminals";
import { isConductor } from "./conductor";
import { referenceWouldCycle } from "./feature-graph";

/** What the user's snap actually hit. The three things a viewport can report, and nothing else. */
export type SnapHit =
  /** A pad, named exactly. The ONLY bindable hit. */
  | { kind: "pad"; pad: PadId }
  /** A body or face belonging to some feature — bindable only if that feature produced the pad. */
  | { kind: "feature"; feature: Id }
  /** A bare sketch point with no producer behind it. */
  | { kind: "point"; sketch: Id; point: Id };

export type BindRefusal = { kind: "refused"; code: string; detail: string };

export type BindOutcome = { kind: "bound"; doc: ThreeDDocument; pad: Pad } | BindRefusal;

const refused = (code: string, detail: string): BindRefusal => ({ kind: "refused", code, detail });

/**
 * THE CONDUCTORS THAT DECLARE BINDINGS — a run and a pour, and the pour is here for a reason.
 *
 * A pour that cannot be in a net is not a conductor: "which net pours this layer" decides the far
 * terminal of every trace's shunt capacitance, and getting it from geometry is the coincidence
 * derivation this file exists to refuse. So a pour binds through the same door a run does, and every
 * query below reads `path` + `bindings` rather than switching on the type — which is what makes "a
 * zone is not a special entity" true of the connectivity half as well as the geometry half.
 *
 * A BARREL is deliberately not here. Its pads are joined by its own copper (see {@link realisedNets}),
 * which is a fact about the metal and not a binding anyone authored.
 *
 * The PREDICATE is module-private on purpose: every question a caller has about it is answered by one
 * of the exported queries below, and an exported predicate whose only outside references are tests is
 * a well-tested pure function nothing calls.
 */
export type BoundConductor = PcbTraceFeature | CopperPourFeature;

function isBoundConductor(feature: { type: string } | undefined): feature is BoundConductor {
  return feature?.type === "pcbTrace" || feature?.type === "copperPour";
}

export interface BindRequest {
  /** The trace whose endpoint is being snapped. */
  trace: Id;
  /**
   * WHICH POINT OF {@link PcbTraceFeature.path} — by the sketch point's own id.
   *
   * A caller holding an INDEX (a viewport hit test naturally does) reads `trace.path.points[i]`
   * itself; what crosses this boundary and what is STORED is always the id. See
   * {@link import("./types").TerminalBinding} for the drift an array index produced on an ordinary
   * path edit, measured.
   */
  point: Id;
  hit: SnapHit;
}

/**
 * SNAP AN ENDPOINT. Bind, or refuse naming what failed.
 *
 * A successful bind writes TWO things, and both halves are the same fact seen from two sides:
 *
 *   • the ELECTRICAL edge — a {@link TerminalBinding} on the trace, which is what
 *     {@link realisedNets} reads and what makes the trace a descendant of the producer (L2);
 *   • the GEOMETRIC edge — a `pad` {@link SketchPin} on the endpoint's sketch point, so the endpoint
 *     FOLLOWS the pad when the component's placement moves. That is the one-directional solve chain:
 *     assembly mates (3D) → the projected pad → the 2D solve → route → extrude.
 *
 * Writing only the pin is exactly the failure this law exists to prevent: the trace would sit on the
 * pad, look connected, and be absent from the net.
 */
export function bindTraceEndpoint(doc: ThreeDDocument, req: BindRequest): BindOutcome {
  const trace = doc.features[req.trace];
  if (!isBoundConductor(trace)) {
    return refused(
      "bind-target-not-a-conductor",
      `"${req.trace}" is not a pcbTrace or copperPour feature in this document.`,
    );
  }
  const pointId = req.point;
  if (!trace.path.points.includes(pointId)) {
    return refused(
      "trace-point-not-on-this-run",
      `trace "${trace.id}" runs through ${trace.path.points.length} point(s) ` +
        `(${trace.path.points.join(", ")}) and "${pointId}" is not one of them. A binding names the point it ` +
        `holds, so a point the run does not pass through has nothing to bind.`,
    );
  }

  // TWO STATES, AND THAT INCLUDES THE PAD CENSUS.
  //
  // `padIndex` walks every producer in the document and THROWS a `TerminalError` on a malformed one —
  // a via declaring one layer, a footprint pad on an undeclared layer, a deleted layer plane. That is
  // the right answer for a document query and the wrong shape for this door: one bad producer
  // elsewhere on the board would take out every snap as an exception rather than as one of the two
  // outcomes this function promises. MEASURED before this catch existed: one unrelated malformed via
  // made `bindTraceEndpoint` on a healthy trace throw instead of returning a `BindOutcome`. The code
  // and message come straight from the refusal that was raised, so nothing is generalised away.
  let pads: ReadonlyMap<PadId, Pad>;
  try {
    pads = padIndex(doc);
  } catch (e) {
    if (e instanceof TerminalError) return refused(e.code, e.message);
    throw e;
  }
  const pad = resolveHit(doc, pads, req.hit);
  if (pad.kind === "refused") return pad;

  if (pad.pad.layer !== trace.layer.name) {
    return refused(
      "snap-target-on-another-layer",
      `pad "${pad.pad.id}" is on copper layer "${pad.pad.layer}" and trace "${trace.id}" runs on ` +
        `"${trace.layer.name}". A trace cannot terminate on a pad it does not touch — change layer through a ` +
        `via, which is its own conductor and its own body.`,
    );
  }

  const cycle = referenceWouldCycle(doc, trace.path.sketch, pad.pad.producer);
  if (cycle) {
    return refused(
      "snap-would-cycle",
      `binding trace "${trace.id}" to pad "${pad.pad.id}" would make sketch "${trace.path.sketch}" a descendant ` +
        `of "${pad.pad.producer}", which already descends from it: ${cycle.join(" → ")}. A binding is a dependency ` +
        `edge, and a graph with a loop has no evaluation order.`,
    );
  }

  const sketchFeature = doc.features[trace.path.sketch];
  if (!sketchFeature || sketchFeature.type !== "sketch") {
    return refused(
      "path-sketch-missing",
      `trace "${trace.id}" routes through "${trace.path.sketch}", which is not a sketch feature.`,
    );
  }
  if (!sketchFeature.sketch.points[pointId]) {
    return refused(
      "path-point-missing",
      `trace "${trace.id}" names sketch point "${pointId}", which no longer exists in "${trace.path.sketch}".`,
    );
  }

  const nextSketch: Sketch = {
    ...sketchFeature.sketch,
    points: {
      ...sketchFeature.sketch.points,
      [pointId]: {
        ...sketchFeature.sketch.points[pointId]!,
        pin: {
          target: { kind: "pad", pad: pad.pad.id, producer: pad.pad.producer },
          anchor: "center",
          ...(pad.pad.terminal ? { label: `${pad.pad.producer} pad ${pad.pad.terminal}` } : {}),
        },
      },
    },
  };

  const order = new Map(trace.path.points.map((id, i) => [id, i]));
  const nextTrace: BoundConductor = {
    ...trace,
    bindings: [
      ...(trace.bindings ?? []).filter((b) => b.point !== pointId),
      { point: pointId, pad: pad.pad.id },
    ].sort((a, b) => (order.get(a.point) ?? 0) - (order.get(b.point) ?? 0)),
  };

  return {
    kind: "bound",
    pad: pad.pad,
    doc: {
      ...doc,
      features: {
        ...doc.features,
        [trace.id]: nextTrace,
        [sketchFeature.id]: { ...sketchFeature, sketch: nextSketch },
      },
    },
  };
}

/** A hit resolved to a pad, or the named reason it is not bindable. */
function resolveHit(
  doc: ThreeDDocument,
  pads: ReadonlyMap<PadId, Pad>,
  hit: SnapHit,
): { kind: "pad"; pad: Pad } | BindRefusal {
  switch (hit.kind) {
    case "pad": {
      const pad = pads.get(hit.pad);
      if (!pad) {
        return refused(
          "snap-target-pad-unknown",
          `no pad "${hit.pad}" exists in this document. A pad id is DERIVED from its producer, so an id that ` +
            `resolves to nothing means the producer is gone or never made that pad.`,
        );
      }
      return { kind: "pad", pad };
    }
    case "feature": {
      const feature = doc.features[hit.feature];
      if (!feature) {
        return refused(
          "snap-target-missing",
          `"${hit.feature}" is not a feature in this document.`,
        );
      }
      if (!TERMINAL_PRODUCER_TYPES.has(feature.type)) {
        const holeNote =
          feature.type === "hole"
            ? ` A "hole" is a MECHANICAL hole: subtractive on the board body and nothing else. A hole a trace ` +
              `may terminate on is a "platedHole", which is a different node in a different band — that split is ` +
              `what keeps a mounting hole out of a netlist.`
            : "";
        return refused(
          "snap-target-produces-no-pads",
          `"${hit.feature}" is a ${feature.type}, which is not a terminal producer, so there is nothing here to ` +
            `bind to.${holeNote}`,
        );
      }
      const candidates = [...pads.values()].filter((p) => p.producer === hit.feature);
      if (candidates.length === 0) {
        return refused(
          "snap-target-declares-no-pads",
          `"${hit.feature}" is a ${feature.type} but declares no pads. A placed part with no footprint produces ` +
            `no connection points, for the same reason a mechanical hole does not.`,
        );
      }
      return refused(
        "snap-target-pad-not-named",
        `"${hit.feature}" has ${candidates.length} pads (${candidates
          .slice(0, 6)
          .map((p) => p.id)
          .join(
            ", ",
          )}${candidates.length > 6 ? ", …" : ""}); the snap must name WHICH one. Binding to "the part" ` +
          `would short every pad on it.`,
      );
    }
    case "point":
      return refused(
        "snap-target-is-not-a-terminal",
        `sketch point "${hit.point}" in "${hit.sketch}" is a position, not a connection point. There is no ` +
          `"visually coincident but unbound" state to fall back to: a snap either binds to a pad or is refused.`,
      );
  }
}

/* ── the net: a connected component of the binding graph ─────────────────────────────────────────── */

/** One realised net: the pads copper actually joins, and the conductors that join them. */
export interface RealisedNet {
  /** Deterministic: the lexicographically smallest pad id in the component. */
  id: string;
  pads: PadId[];
  conductors: Id[];
}

/**
 * THE REALISED CONNECTIVITY — the connected components of the binding graph.
 *
 * Nodes are CONDUCTORS and PADS. Edges come from exactly two places, and neither is geometry:
 *
 *   1. a conductor's DECLARED bindings (`trace.bindings`), written only by {@link bindTraceEndpoint};
 *   2. the pads a barrel's own copper already joins — a via is ONE piece of metal touching several
 *      layers, so its pads are connected by the barrel and not by anything a user authored.
 *
 * A COMPONENT is deliberately not a conductor. A resistor's two pads are emphatically not shorted,
 * and treating a placement as a conductor would short every part on the board — which is the same
 * class of defect as the pin-tip union-find, arriving from the other direction.
 */
export function realisedNets(doc: ThreeDDocument): RealisedNet[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let root = parent.get(x) ?? x;
    if (!parent.has(x)) parent.set(x, x);
    while (root !== (parent.get(root) ?? root)) root = parent.get(root)!;
    let cur = x;
    while (cur !== root) {
      const next = parent.get(cur) ?? cur;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };
  const union = (a: string, b: string): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra > rb ? ra : rb, ra > rb ? rb : ra);
  };

  const pads = padIndex(doc);
  for (const id of pads.keys()) find(`pad:${id}`);

  // A PLATED THROUGH-HOLE PIN IS ONE BARREL, AND ITS OWN FOOTPRINT SAYS SO.
  //
  // A component pad that appears on SEVERAL copper layers got there exactly one way: its footprint
  // pad declared several (`*.Cu`), which is what a plated through-hole is. The barrel is one piece of
  // metal touching every one of those layers — the same fact `conductorOwnedPads` already reads off a
  // `generateVia` — so its layer copies are joined by the METAL and not by a binding anyone authored.
  //
  // This is not the resistor case and cannot become it: the union is over one `(producer, terminal)`
  // pair, and a resistor's two pads are two DIFFERENT terminals. A single-layer SMD pad has one entry
  // and unions with nothing.
  //
  // Measured before this existed, on a four-layer board with a 1x04 through-hole header: every net
  // reaching the connector reported THREE spurious airwires between the layer copies of ONE pin, and
  // no amount of routing could remove them — so surface (c) drew crosshairs on a finished board and a
  // reader could not tell them from real ones. `ratsnest.ts` already stated the intent half of this
  // ("a through-hole pin declares a pad per layer under ONE terminal") and the realised half did not
  // follow.
  {
    const barrel = new Map<string, PadId[]>();
    for (const [id, pad] of pads) {
      if (pad.kind !== "component" || pad.terminal === undefined) continue;
      const key = `${pad.producer}#${pad.terminal}`;
      const list = barrel.get(key);
      if (list) list.push(id);
      else barrel.set(key, [id]);
    }
    for (const ids of barrel.values())
      for (let i = 1; i < ids.length; i++) union(`pad:${ids[0]!}`, `pad:${ids[i]!}`);
  }

  const conductorIds: Id[] = [];
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!feature || !isConductor(feature)) continue;
    conductorIds.push(id);
    find(`cond:${id}`);
    for (const pad of conductorOwnedPads(doc, feature)) union(`cond:${id}`, `pad:${pad.id}`);
    if (isBoundConductor(feature)) {
      for (const binding of feature.bindings ?? []) {
        // A binding naming a pad that is GONE is a dangling reference. It joins nothing (there is no
        // node to join) and it is reported by `danglingBindings`, not silently treated as a connection.
        if (feature.path.points.includes(binding.point) && pads.has(binding.pad))
          union(`cond:${id}`, `pad:${binding.pad}`);
      }
    }
  }

  const byRoot = new Map<string, { pads: PadId[]; conductors: Id[] }>();
  const bucket = (root: string) => {
    let b = byRoot.get(root);
    if (!b) byRoot.set(root, (b = { pads: [], conductors: [] }));
    return b;
  };
  for (const id of [...pads.keys()].sort()) bucket(find(`pad:${id}`)).pads.push(id);
  for (const id of conductorIds) bucket(find(`cond:${id}`)).conductors.push(id);

  return [...byRoot.values()]
    .filter((b) => b.pads.length > 0)
    .map((b) => ({ id: b.pads[0]!, pads: b.pads, conductors: b.conductors }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The net a pad is on, or `null` when the pad does not exist. */
export function netOfPad(doc: ThreeDDocument, pad: PadId): RealisedNet | null {
  return realisedNets(doc).find((n) => n.pads.includes(pad)) ?? null;
}

/** Whether two pads are joined by copper. The question DRC and the ratsnest actually ask. */
export function padsAreConnected(doc: ThreeDDocument, a: PadId, b: PadId): boolean {
  const net = netOfPad(doc, a);
  return !!net && net.pads.includes(b);
}

/**
 * Bindings that name a pad which no longer exists.
 *
 * DELETED is not MOVED. A `TopoRef` signature match covers a target that moved; a target that is GONE
 * is a dangling reference and must be surfaced — silently dropping it leaves a design that still
 * evaluates, still routes, and quietly has an open in it that nobody drew.
 */
export function danglingBindings(doc: ThreeDDocument): { trace: Id; point: Id; pad: PadId }[] {
  const pads = padIndex(doc);
  const out: { trace: Id; point: Id; pad: PadId }[] = [];
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!isBoundConductor(feature)) continue;
    for (const b of feature.bindings ?? []) {
      if (!pads.has(b.pad)) out.push({ trace: id, point: b.point, pad: b.pad });
    }
  }
  return out;
}

/**
 * Bindings that name a point the run no longer passes through — the other half of DELETED-is-not-MOVED.
 *
 * A binding is keyed on a point ID precisely so this question has an answer. Under the array index it
 * replaced there was none: an insert renamed which point a binding meant and every query kept
 * reporting a healthy connection to a point the copper had left behind.
 */
export function strandedBindings(doc: ThreeDDocument): { trace: Id; point: Id; pad: PadId }[] {
  const out: { trace: Id; point: Id; pad: PadId }[] = [];
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!isBoundConductor(feature)) continue;
    const on = new Set<Id>(feature.path.points);
    for (const b of feature.bindings ?? []) {
      if (!on.has(b.point)) out.push({ trace: id, point: b.point, pad: b.pad });
    }
  }
  return out;
}

/**
 * Trace ENDS with no binding at all — a run that ends in mid-air.
 *
 * RUNS ONLY, and the exclusion is the point rather than an oversight: a pour's boundary is CLOSED, so
 * its first and last points are the same corner and it has no ends. Reporting them as unbound would
 * flag every correctly-drawn pour on the board, which is how a real signal becomes noise.
 */
export function unboundEndpoints(doc: ThreeDDocument): { trace: Id; point: Id }[] {
  const out: { trace: Id; point: Id }[] = [];
  const incoming = new Set<string>();
  for (const feature of Object.values(doc.features)) {
    if (!isBoundConductor(feature)) continue;
    for (const binding of feature.bindings ?? [])
      if (feature.path.points.includes(binding.point)) incoming.add(binding.pad);
  }
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (feature?.type !== "pcbTrace") continue;
    const bound = new Set((feature.bindings ?? []).map((b) => b.point));
    const pts = feature.path.points;
    if (pts.length === 0) continue;
    const ends = pts.length === 1 ? [pts[0]!] : [pts[0]!, pts[pts.length - 1]!];
    for (const p of ends)
      if (!bound.has(p) && !incoming.has(`${id}#${p}@${feature.layer.name}`))
        out.push({ trace: id, point: p });
  }
  return out;
}

/**
 * REMOVE A BINDING AND ITS PIN TOGETHER — the door out, and it has to exist for the same reason the
 * door in does.
 *
 * A snap writes TWO halves: the electrical `TerminalBinding` and the geometric `pad` pin. Removing
 * only one of them re-creates exactly the state L3 forbids — the pin alone is "coincident and not in
 * the net", the binding alone is "in the net and not on the pad". So there is one function that
 * removes both, and `unpinSketchPoint` in the store routes through it rather than deleting the pin.
 */
export function unbindTracePoint(doc: ThreeDDocument, trace: Id, point: Id): ThreeDDocument {
  const feature = doc.features[trace];
  if (!isBoundConductor(feature)) return doc;
  const sketchFeature = doc.features[feature.path.sketch];
  const nextFeatures: ThreeDDocument["features"] = {
    ...doc.features,
    [trace]: { ...feature, bindings: (feature.bindings ?? []).filter((b) => b.point !== point) },
  };
  if (
    sketchFeature?.type === "sketch" &&
    sketchFeature.sketch.points[point]?.pin?.target.kind === "pad"
  ) {
    const { pin: _dropped, ...rest } = sketchFeature.sketch.points[point]!;
    nextFeatures[sketchFeature.id] = {
      ...sketchFeature,
      sketch: {
        ...sketchFeature.sketch,
        points: { ...sketchFeature.sketch.points, [point]: rest },
      },
    };
  }
  return { ...doc, features: nextFeatures };
}

/**
 * Every conductor whose path passes through `point` in `sketch`.
 *
 * The question the STORE asks when a pin is authored or removed: a pad pin on a point some run passes
 * through is half of a binding, and the store must write or remove the other half rather than leave
 * the third state behind.
 */
export function conductorsThrough(doc: ThreeDDocument, sketch: Id, point: Id): BoundConductor[] {
  const out: BoundConductor[] = [];
  for (const id of Object.keys(doc.features).sort()) {
    const feature = doc.features[id];
    if (!isBoundConductor(feature)) continue;
    if (feature.path.sketch === sketch && feature.path.points.includes(point)) out.push(feature);
  }
  return out;
}
