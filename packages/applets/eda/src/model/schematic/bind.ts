/**
 * L3 ON THE SHEET — a wire endpoint that lands on a pin BINDS to that pin, or the snap is refused.
 *
 * The law itself is `@commandagi/app-draw/schematic`'s and is domain-neutral: an endpoint names a
 * TERMINAL of a holder or a placed VERTEX, and carries no coordinate in either arm. This module is
 * the seam where the domain enters — it supplies the {@link TerminalCatalog} the law asks, and the
 * catalog answers with THE PINS OF THE UNIT THIS PLACEMENT SHOWS.
 *
 * That is the whole multi-unit story, and note where it is not: there is no `if (pin.unit === …)`
 * anywhere on this path. A placement's ports were decided when the node was built
 * ({@link import("./sheet").unitPins}), the law refuses a terminal the holder does not offer, and so
 * an LM358 placed as unit 2 cannot be wired to pin 1 — amp A's output — at all. Under the
 * geometry-derived mechanism this replaces, that wire was not merely allowed, it was created
 * automatically by coincidence, because every unit is drawn at identical local coordinates.
 *
 * ── THE ONE REFUSAL THIS LAYER ADDS, AND WHY IT IS A REFUSAL ────────────────────────────────────
 *
 * A pin whose connection point is off the 1.27 mm sheet pitch cannot be reached by a wire drawn on
 * the pitch in any other schematic tool. Here connectivity is structural, so binding to it would
 * WORK — and that is precisely why it is refused rather than reported: a design that only this
 * editor can read is a worse outcome than a design that cannot be drawn until its library is fixed.
 * The refusal carries the coordinate and the nearest grid point, and nothing is ever silently
 * snapped: moving a pin the author placed deliberately hides the library bug that produced it.
 *
 * PURE: graph reading and one graph rewrite. No DOM, no IO.
 */

import { type GraphNode, type OpGraph, type PortBinding } from "@commandagi/document/graph";
import {
  bindSchematicEndpoint,
  offGrid,
  type SchematicSnap,
  type TerminalCatalog,
} from "@commandagi/app-draw/schematic";
import { readParts, type EdaPart } from "../circuit";
import {
  SCH_JUNCTION_TYPE,
  SCH_WIRE_TYPE,
  VERTEX_PORT,
  WIRE_ENDS_PORT,
  isPlacementType,
  partOfPlacement,
  pinPoint,
  placementParams,
  unitPins,
  type SchJunctionParams,
} from "./sheet";

import { wiresInto, literals, variadicInputs } from "@commandagi/document/graph";
/** What the viewport says the snap hit. The domain-neutral vocabulary, unchanged. */
export type SheetSnap = SchematicSnap;

export interface SheetBindRefusal {
  kind: "refused";
  code: string;
  detail: string;
}

export type SheetBindOutcome =
  | { kind: "bound"; binding: PortBinding }
  | SheetBindRefusal;

/** The parts of a document, indexed the way this module needs them. */
export function partIndex(graph: OpGraph): ReadonlyMap<string, EdaPart> {
  return new Map(readParts(graph).map((p) => [p.node.id, p]));
}

/**
 * THE CATALOG — what each holder on this sheet offers, and nothing else.
 *
 * `terminalsOf` is the multi-unit filter, and it is the ONLY place the unit is consulted on the
 * binding path. Flatten it (return every pin of the part regardless of unit) and a wire to amp A's
 * output becomes bindable at amp B's placement, which is the short this package exists to delete.
 */
export function sheetCatalog(graph: OpGraph, parts: ReadonlyMap<string, EdaPart>): TerminalCatalog {
  return {
    terminalsOf(holder) {
      const node = graph.nodes[holder];
      if (!node || !isPlacementType(node.type)) return null;
      const part = partOfPlacement(graph, node, parts);
      if (!part) return [];
      const params = placementParams(node);
      return unitPins(part, params.unit, params.style).map((p) => p.id);
    },
    hasVertex(vertex) {
      return graph.nodes[vertex]?.type === SCH_JUNCTION_TYPE;
    },
  };
}

/**
 * RESOLVE A SNAP TO A BINDING, or refuse naming what failed.
 *
 * Two states. There is no third, and specifically no "visually coincident but unbound" — a snap
 * either names a terminal this placement offers (or a placed junction), or it is refused.
 */
export function resolveSnap(graph: OpGraph, parts: ReadonlyMap<string, EdaPart>, snap: SheetSnap): SheetBindOutcome {
  const outcome = bindSchematicEndpoint(sheetCatalog(graph, parts), snap);
  if (outcome.kind === "refused") return outcome;
  const endpoint = outcome.endpoint;
  if (endpoint.kind === "vertex") {
    const node = graph.nodes[endpoint.vertex]!;
    const at = (literals(node) as Partial<SchJunctionParams>).at ?? { x: 0, y: 0 };
    const detail = offGrid(`junction "${endpoint.vertex}"`, at);
    if (detail) return { kind: "refused", code: "vertex-off-grid", detail };
    return { kind: "bound", binding: { node: endpoint.vertex, port: VERTEX_PORT } };
  }
  const holder = graph.nodes[endpoint.ref.holder]!;
  const part = partOfPlacement(graph, holder, parts)!;
  const params = placementParams(holder);
  const pin = unitPins(part, params.unit, params.style).find((p) => p.id === endpoint.ref.terminal)!;
  const detail = offGrid(`pin ${pin.number} of ${part.params.ref}`, pinPoint(pin.sym!, params));
  if (detail) {
    return {
      kind: "refused",
      code: "pin-off-grid",
      detail:
        `${detail} Binding to it would work HERE — connectivity on this sheet is structural — and ` +
        `that is why it is refused rather than reported: a design only this editor can read is worse ` +
        `than one that cannot be drawn until its library is fixed.`,
    };
  }
  return { kind: "bound", binding: { node: endpoint.ref.holder, port: endpoint.ref.terminal } };
}

/**
 * BIND ONE END OF AN EXISTING WIRE.
 *
 * Writes the binding INTO the graph as a real edge, which is the only account of the connection —
 * there is no coordinate written beside it that could disagree.
 */
export function bindWireEnd(
  graph: OpGraph,
  req: { wire: string; end: 0 | 1; snap: SheetSnap },
): { kind: "bound"; graph: OpGraph; binding: PortBinding } | SheetBindRefusal {
  const wire = graph.nodes[req.wire];
  if (!wire || wire.type !== SCH_WIRE_TYPE) {
    return {
      kind: "refused",
      code: "bind-target-not-a-wire",
      detail: `"${req.wire}" is not a wire on this sheet.`,
    };
  }
  const parts = partIndex(graph);
  const outcome = resolveSnap(graph, parts, req.snap);
  if (outcome.kind === "refused") return outcome;

  // A WIRE ALWAYS HAS EXACTLY TWO ENDS. A half-bound wire is not a state this model holds — it is
  // what a drag looks like BEFORE it is committed, and an uncommitted drag is not in the document.
  // Refusing here rather than padding the array is what keeps that true: a one-ended wire in the
  // graph is a malformed node, and silently filling the gap would make it a permanent one.
  const ends = wiresInto(wire, WIRE_ENDS_PORT).slice();
  if (ends.length !== 2) {
    return {
      kind: "refused",
      code: "wire-is-malformed",
      detail:
        `wire "${req.wire}" has ${ends.length} bound end(s), not 2. A wire is created with both ends ` +
        `bound (see connectPins); one with fewer is a node no gesture can produce.`,
    };
  }
  ends[req.end] = outcome.binding;
  const next: GraphNode = {
    ...wire,
    inputs: { ...wire.inputs, ...variadicInputs(WIRE_ENDS_PORT, ends) },
  };
  return {
    kind: "bound",
    binding: outcome.binding,
    graph: { ...graph, nodes: { ...graph.nodes, [wire.id]: next } },
  };
}
