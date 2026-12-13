/**
 * THE SHEET'S EDIT VOCABULARY — the four gestures, and every one of them goes through the law.
 *
 * There is no path into this document that writes a connection without {@link resolveSnap}. That is
 * the difference between a law and a comment: `app-3d-design`'s `bindTraceEndpoint` shipped with the
 * store writing a pin and no binding beside it, which is exactly the third state the law forbids,
 * and the file asserted the opposite in prose. So the gestures live here, next to the law, and the
 * editor calls them rather than mutating nodes itself.
 *
 * PURE: graph in, graph out. No DOM, no IO, no mutation of the input.
 */

import { type GraphNode, type OpGraph, type PortBinding } from "@commandagi/document/graph";
import { snapPointToSheetGrid } from "@commandagi/app-draw/schematic";
import { NET_NODE_TYPE, uniqueSlugId, type EdaPart, type Pt2 } from "../circuit";
import { partIndex, resolveSnap, type SheetBindRefusal, type SheetSnap } from "./bind";
import { snapAt } from "./scene";
import { inSymbolBody } from "../../lib/model/sch-doc";
import {
  PART_BODY_PORT,
  PART_PORT,
  SCH_JUNCTION_TYPE,
  SCH_LABEL_TYPE,
  SCH_WIRE_TYPE,
  WIRE_ENDS_PORT,
  LABEL_PORT,
  assertSocketsDoNotShadowPartPort,
  isPlacementType,
  pinPoint,
  placementParams,
  schSymbolTypeFor,
  unitPins,
  type SchJunctionParams,
  type SchLabelParams,
  type SchPlacementParams,
} from "./sheet";

import { literals } from "@commandagi/document/graph";
import { variadicInputs, wire, wireOf, wiresOf } from "@commandagi/document/graph";
export type SheetEdit<T> = ({ kind: "ok"; graph: OpGraph } & T) | SheetBindRefusal;

const refused = (code: string, detail: string): SheetBindRefusal => ({
  kind: "refused",
  code,
  detail,
});

/** The only rotations a schematic placement has. KiCad writes exactly these and so does this model. */
const ORTHOGONAL: readonly number[] = [0, 90, 180, 270];
/** `""`, `"x"` or `"y"` — the three values `SchPlacementParams.mirror` may hold. */
const MIRRORS: readonly string[] = ["", "x", "y"];

/** Every node id already taken in this graph. */
function taken(graph: OpGraph): Set<string> {
  return new Set(Object.keys(graph.nodes));
}

export interface PlaceSymbolRequest {
  /** The part node this symbol shows a unit of. */
  part: string;
  /** 1-based unit index. A single-unit part is unit 1. */
  unit?: number;
  style?: number;
  at: Pt2;
  rot?: number;
  mirror?: string;
}

/**
 * PLACE ONE UNIT of a part on the sheet.
 *
 * A multi-unit part is placed once PER UNIT — two calls for a dual opamp — and each placement is an
 * independent node with its own position and its own ports. Flattening them into one node was the
 * defect: every unit is drawn at identical local coordinates, so the halves ended up superimposed
 * and, under a coincidence-derived netlist, shorted.
 *
 * The origin is snapped to the pitch, which is safe in a way snapping a PIN is not: the origin is a
 * placement the author is making right now, not a fact a library already stated.
 */
export function placeSymbolUnit(
  graph: OpGraph,
  req: PlaceSymbolRequest,
  hitRadiusMm?: number,
): SheetEdit<{ placement: string }> {
  const parts = partIndex(graph);
  const part = parts.get(req.part);
  if (!part) {
    return refused("place-part-unknown", `"${req.part}" is not a part node in this document.`);
  }
  // THE FIRST PLACEMENT IS WHERE A STORED-NET DOCUMENT BECOMES UNREADABLE, SO IT IS REFUSED HERE.
  //
  // `readNets` throws on a document holding BOTH a sheet and stored `eda.net` nodes — two accounts of
  // one fact — and every consumer goes through `readNets`: `documentNetlist`, `wiredNets`,
  // `conductorNets`, the ratsnest, the KiCad exporter, the SPICE deck. So accepting this gesture on
  // an imported document made the file unreadable by all of them, with the refusal firing on the
  // victim rather than on the cause and no way back except deleting the placement.
  const stored = Object.values(graph.nodes).filter((n) => n.type === NET_NODE_TYPE);
  if (stored.length > 0) {
    return refused(
      "place-on-imported-nets",
      `this document already states its connectivity as ${stored.length} stored ${NET_NODE_TYPE} ` +
        `node(s) (${stored.map((n) => (n.label ?? "").trim() || n.id).join(", ")}) — it was imported, ` +
        `and its schematic rides as an attachment. A sheet AUTHORS that same relation, so placing a ` +
        `symbol here would give the document two accounts of one fact and every reader would refuse ` +
        `it. Start a sheet on a document with no net nodes, or delete them first.`,
    );
  }
  assertSocketsDoNotShadowPartPort(part);
  const unit = req.unit ?? 1;
  const style = req.style ?? 1;
  // A UNIT OUTSIDE THE DECLARED RANGE IS REFUSED BEFORE ITS PINS ARE COUNTED, and the order matters:
  // unit 0 pins are common to EVERY unit, so unit 3 of a two-unit LM358 would come out holding the
  // two rails and nothing else — a placement that looks legal, draws two pins, and is a symbol
  // nobody ever drew. Only the DECLARED unit count can catch that, which is one more fact the
  // library alone knows.
  const declared = part.params.units ?? 1;
  if (!Number.isInteger(unit) || unit < 1 || unit > declared) {
    return refused(
      "place-unit-out-of-range",
      `part "${part.params.ref}" declares ${declared} unit(s), so unit ${unit} does not exist. Units ` +
        `are 1-based; unit 0 means "common to every unit" and is placed as part of each of them, never ` +
        `on its own.`,
    );
  }
  // AND THE BODY STYLE IS THE ONE PLACEMENT PARAMETER THAT CHANGES *WHICH PINS EXIST*.
  //
  // `unit`, `rot` and `mirror` all earned a gesture-time refusal in this function; `style` did not,
  // and it is the one that does more than move the pins — it SELECTS them. `unitPins` filters through
  // `inSymbolBody`, i.e. `item.style === 0 || item.style === style`, so on a library whose pins are
  // drawn in the COMMON body style (style 0 — which is what most real symbols and every fixture in
  // this package are) an arbitrary integer was accepted verbatim and WRITTEN INTO THE DOCUMENT.
  // Measured: `{ style: 42 }` stored `{"unit":1,"style":42,…}` and returned ok.
  //
  // The `mirror` refusal's own words describe it exactly: "an unrecognised value would be STORED and
  // then treated as [the default] by the transform, so the document and the picture would disagree".
  // Here it is worse than the picture — a part that DOES carry an alternate body would draw the
  // common pins and silently drop every style-1 and style-2 pin, which is a symbol with holes in it.
  //
  // A part declares its styles the same way it declares its units: by what its pins or artwork carry. Style 1 is
  // the format's own default and always exists; anything else has to be declared by a pin or body.
  const styles = declaredStyles(part);
  if (!styles.includes(style)) {
    return refused(
      "place-style-unknown",
      `part "${part.params.ref}" is drawn in body style(s) ${styles.join(", ")}, so style ${style} ` +
        `does not exist. A body style is De Morgan's alternate rendering of the same unit — it ` +
        `SELECTS which pins are drawn, not where they sit, so an undeclared one would place a symbol ` +
        `holding only the pins common to every style and silently drop the rest. Style 0 means ` +
        `"common to every style" and is never placed on its own.`,
    );
  }
  const pins = unitPins(part, unit, style);
  if (
    pins.length === 0 &&
    !part.params.symbolArtwork?.some((body) => inSymbolBody(body, unit, style))
  ) {
    const withSymbol = part.params.pins.filter((p) => p.sym).length;
    return refused(
      "place-unit-has-no-pins",
      withSymbol === 0
        ? `part "${part.params.ref}" declares no schematic symbol for any of its ${part.params.pins.length} ` +
            `pin(s), so there is nothing to place on a sheet. A part imported from a board has footprint ` +
            `pads and no symbol; give it one rather than placing an empty body.`
        : `part "${part.params.ref}" has no pins in unit ${unit} / body style ${style}. It declares ` +
            `${describeUnits(part)}. Unit 0 means "common to every unit" and is never placed on its own.`,
    );
  }

  // ONE UNIT, ONE PLACEMENT. Two symbols showing the same unit of the same part draw one amplifier
  // twice, and a wire between them binds two different sockets of ONE unit — a legal-looking gesture
  // that shorts a part to itself. (The unit-0 rails ARE on every placement; that is a different
  // thing, and it is why this keys on the DECLARED unit rather than on the ports.)
  for (const node of Object.values(graph.nodes)) {
    if (!isPlacementType(node.type)) continue;
    if (wireOf(node, PART_PORT)?.node !== part.node.id) continue;
    if (placementParams(node).unit !== unit) continue;
    return refused(
      "place-unit-already-placed",
      `unit ${unit} of "${part.params.ref}" is already on this sheet as "${node.id}". A unit is one ` +
        `amplifier, one gate, one section — drawing it twice draws the same silicon in two places, ` +
        `and a wire between the two copies would join two pins of one unit while looking like an ` +
        `ordinary connection. Place a different unit, or move the one that is there.`,
    );
  }
  // ROTATION AND MIRROR MOVE THE PINS AS MUCH AS THE ORIGIN DOES, so they are checked here and not
  // documented in prose (L4: a specialised method proves its precondition).
  //
  // `at` was snapped and `rot` was taken verbatim, so `rot: 30` was accepted and then put EVERY pin
  // of that placement off the pitch — after which `resolveSnap` refused each one with `pin-off-grid`
  // and a message blaming the LIBRARY ("a symbol drawn off it cannot be wired on the grid by anyone
  // else's editor"). The library was correct; the rotation this gesture had just accepted was the
  // cause, and the error named the wrong thing.
  const rot = req.rot ?? 0;
  if (!ORTHOGONAL.includes(rot)) {
    return refused(
      "place-rotation-not-orthogonal",
      `a schematic symbol is placed at 0, 90, 180 or 270 degrees, not ${rot}. Every schematic tool ` +
        `fixes the 1.27 mm pitch and library symbols are drawn to it, so any other angle takes every ` +
        `pin of this placement off the grid at once — and the resulting off-grid refusal would blame ` +
        `the library for a rotation this gesture chose.`,
    );
  }
  const mirror = req.mirror ?? "";
  if (!MIRRORS.includes(mirror)) {
    return refused(
      "place-mirror-unknown",
      `"${mirror}" is not a mirror. A placement is mirrored in x, in y, or not at all — ` +
        `${MIRRORS.map((m) => `"${m}"`).join(", ")}, exactly as a .kicad_sch spells it. An ` +
        `unrecognised value would be STORED and then treated as "no mirror" by the transform, so the ` +
        `document and the picture would disagree about where every pin is.`,
    );
  }
  const params: SchPlacementParams = {
    unit,
    style,
    at: snapPointToSheetGrid(req.at),
    rot,
    mirror,
  };
  // A PIN OF THIS PLACEMENT MAY NOT LAND ON SOMETHING THAT IS ALREADY THERE — the same trap as a
  // junction on a pin, arriving from the other direction, and it was undetected and untested.
  //
  // Measured: a junction placed on empty sheet space, then a symbol placed so its pin 1 lands on that
  // junction, returned ok — and `snapAt` at that point answered `snap-is-ambiguous` for ever after.
  // Two things that were separately fine became one point no gesture can use, and `SchematicHost`
  // declares nothing that could take either of them back.
  //
  // The test is {@link snapAt} on the CURRENT graph, for the same reason `addJunction` uses it: the
  // state being prevented is defined by the reader, so the guard has to be the reader.
  //
  // What is NOT checked here is this placement's pins against EACH OTHER. That state is a FLATTENED
  // library symbol — every unit drawn at identical local coordinates, merged into one common body —
  // and it is one object that is wrong rather than two that collide. `snapAt` names it with the
  // sentence that can be acted on ("a placement is drawing pins of more than one unit"), and such a
  // document also arrives by IMPORT without passing through this gesture at all, so the read-path
  // refusal has to stay load-bearing regardless of what is refused here.
  for (const pin of pins) {
    if (!pin.sym) continue;
    const tip = pinPoint(pin.sym, params);
    const occupant = snapAt(graph, parts, tip, hitRadiusMm);
    if (occupant.kind === "empty") continue;
    const what = describeOccupant(occupant);
    return refused(
      "place-pin-lands-on-occupied-point",
      `pin ${pin.number} of "${part.params.ref}" would be drawn at (${tip.x}, ${tip.y}), where ${what} ` +
        `already is. On this sheet a connection is a BINDING and never a coincidence, so two things ` +
        `drawn on one point are not connected — they are a point no gesture can resolve, because ` +
        `picking one of them would be a coincidence deciding electricity. Move the placement, and ` +
        `join the two with a wire, which is what says they are one net.`,
    );
  }
  const id = uniqueSlugId(
    `sym_${part.params.ref}_${unit}`,
    `sym_${Object.keys(graph.nodes).length}`,
    taken(graph),
  );
  const node: GraphNode = {
    id,
    type: schSymbolTypeFor(pins.map((p) => p.id)),
    label: `${part.params.ref}${(part.params.units ?? 1) > 1 ? String.fromCharCode(64 + unit) : ""}`,
    inputs: { ...(params as unknown as Record<string, unknown>), [PART_PORT]: wire(part.node.id, PART_BODY_PORT) },
  };
  return { kind: "ok", placement: id, graph: { ...graph, nodes: { ...graph.nodes, [id]: node } } };
}

/**
 * Which body styles a part actually draws, ascending. Style 1 is the format's default and always
 * exists; style 0 means "common to every style" and is never a style you place, so it is not listed.
 */
function declaredStyles(part: EdaPart): number[] {
  const out = new Set<number>([1]);
  for (const pin of part.params.pins) if (pin.sym && pin.sym.style > 0) out.add(pin.sym.style);
  for (const body of part.params.symbolArtwork ?? []) if (body.style > 0) out.add(body.style);
  return [...out].sort((a, b) => a - b);
}

/** What is standing on a point, for a refusal that can be acted on. */
function describeOccupant(occupant: SheetSnap | SheetBindRefusal): string {
  switch (occupant.kind) {
    case "vertex":
      return `junction "${occupant.vertex}"`;
    case "terminal":
      return `pin "${occupant.ref.terminal}" of "${occupant.ref.holder}"`;
    case "holder":
      return `the body of "${occupant.holder}"`;
    case "empty":
      return `nothing`;
    case "refused":
      return `more than one thing (${occupant.detail})`;
  }
}

/** Which units a part actually declares, for a refusal that can be acted on. */
function describeUnits(part: EdaPart): string {
  const units = [
    ...new Set(
      part.params.pins.map((p) => p.sym?.unit).filter((u): u is number => u !== undefined),
    ),
  ];
  units.sort((a, b) => a - b);
  return `pins in unit(s) ${units.join(", ")}`;
}

/**
 * Place a JUNCTION — the vertex a wire ends at when it ends nowhere in particular.
 *
 * A POINT THAT ALREADY CARRIES A CANDIDATE IS REFUSED, and the guard is {@link snapAt} ITSELF rather
 * than a second rule written here. That is not economy, it is correctness: the state being prevented
 * is "a point `snapAt` will refuse forever", so the only test that cannot drift from it is `snapAt`'s
 * own. Three ways this went wrong, all three MEASURED before this call replaced them:
 *
 *   • A JUNCTION ON A PIN TIP was ACCEPTED, and the pin was then permanently unbindable — every
 *     gesture in `sheetHost` resolves through `snapAt`, which answered `snap-is-ambiguous` at that
 *     point ever after, and `SchematicHost` declares no gesture that could take the junction back.
 *     The refusal fired on the VICTIM (the next person to wire that pin) rather than on the cause.
 *   • A SECOND JUNCTION AT AN OCCUPIED POINT was accepted: one drawn dot, two vertices of the binding
 *     graph, and wires drawn "to the dot" landed on whichever node id sorted first.
 *   • The guard that closed the second case compared floats with `!==` against `snapPointToSheetGrid`'s
 *     output, and a junction whose `at` did NOT come from that function — an import, a merge, the
 *     registered `sch.junction` op — defeated it at 83 of the ~945 on-grid coordinates inside an A0
 *     sheet. Measured: a document holding a junction at (41.91, 62.23) accepted a second at
 *     (41.910000000000004, 62.230000000000004). Every other grid decision in this arc uses
 *     `GRID_EPSILON_MM`; an exact float compare was the one that did not, in the newest guard.
 *
 * `snapAt` has none of those blind spots because it asks the question the reader asks — is there a
 * candidate WITHIN THE HIT RADIUS — and the hit radius is the same number the reader will use. A
 * junction that cannot be told apart from what is already there is not a junction the author wanted.
 */
export function addJunction(
  graph: OpGraph,
  at: Pt2,
  hitRadiusMm?: number,
): SheetEdit<{ junction: string }> {
  // A junction is enough to author a sheet, even before its first symbol. Enforce the same single
  // connectivity account as placeSymbolUnit before creating that first native node.
  if (Object.values(graph.nodes).some((node) => node.type === NET_NODE_TYPE))
    return refused(
      "junction-on-imported-nets",
      "This document already stores imported nets. A native junction would create a second connectivity account; use its imported schematic editor.",
    );
  const snapped = snapPointToSheetGrid(at);
  const point = { x: snapped.x, y: snapped.y };
  const occupant = snapAt(graph, partIndex(graph), point, hitRadiusMm);
  switch (occupant.kind) {
    case "vertex":
      return refused(
        "junction-already-here",
        `"${occupant.vertex}" is already a junction at (${point.x}, ${point.y}). A junction is a NODE ` +
          `of the binding graph, so a second one at the same point is a second vertex drawn as one ` +
          `dot — wires bound to either would look like one connection and be two nets, which is the ` +
          `state this sheet exists to make unrepresentable. Bind to the one that is there.`,
      );
    case "terminal":
      return refused(
        "junction-on-a-pin",
        `(${point.x}, ${point.y}) is where pin "${occupant.ref.terminal}" of "${occupant.ref.holder}" ` +
          `is drawn. A junction there is a SEPARATE vertex with no binding to the pin under it, so ` +
          `the two are different nets while the picture shows one dot — and the point becomes ` +
          `permanently ambiguous, which is to say that pin can never be wired again. A wire binds to ` +
          `the pin directly; a junction is for ending a wire where there is nothing to bind to.`,
      );
    case "refused":
      return refused(
        "junction-on-an-ambiguous-point",
        `(${point.x}, ${point.y}) already carries more than one thing, so a junction there would be ` +
          `the third. ${occupant.detail}`,
      );
    case "empty":
      break;
  }
  const id = uniqueSlugId(`j_${Object.keys(graph.nodes).length}`, "j", taken(graph));
  const params: SchJunctionParams = { at: snapped };
  const node: GraphNode = {
    id,
    type: SCH_JUNCTION_TYPE,
    label: "Junction",
    inputs: params as unknown as Record<string, unknown>,
  };
  return { kind: "ok", junction: id, graph: { ...graph, nodes: { ...graph.nodes, [id]: node } } };
}

/**
 * DRAW A WIRE — which is to say, BIND two terminals.
 *
 * Both ends are resolved through the law before the node exists, so a refused snap produces no wire
 * at all rather than a half-connected one. The refusal names WHICH end failed, because "the snap was
 * refused" is not actionable on a two-ended gesture.
 */
export function connectPins(
  graph: OpGraph,
  a: SheetSnap,
  b: SheetSnap,
): SheetEdit<{ wire: string }> {
  const parts = partIndex(graph);
  const ra = resolveSnap(graph, parts, a);
  if (ra.kind === "refused") return { ...ra, detail: `the wire's first end: ${ra.detail}` };
  const rb = resolveSnap(graph, parts, b);
  if (rb.kind === "refused") return { ...rb, detail: `the wire's second end: ${rb.detail}` };
  if (ra.binding.node === rb.binding.node && ra.binding.port === rb.binding.port) {
    return refused(
      "wire-joins-a-terminal-to-itself",
      `both ends resolve to "${ra.binding.node}" port "${ra.binding.port}". A wire from a pin to ` +
        `itself states nothing, and it would be indistinguishable in the netlist from no wire at all.`,
    );
  }
  const id = uniqueSlugId(`w_${Object.keys(graph.nodes).length}`, "w", taken(graph));
  const ends: PortBinding[] = [ra.binding, rb.binding];
  const node: GraphNode = {
    id,
    type: SCH_WIRE_TYPE,
    label: "Wire",
    inputs: variadicInputs(WIRE_ENDS_PORT, ends),
  };
  return { kind: "ok", wire: id, graph: { ...graph, nodes: { ...graph.nodes, [id]: node } } };
}

/**
 * NAME A NET — a label bound to a terminal or a junction.
 *
 * The name is a DECLARATION: writing the same text twice says "these are one net", which is what a
 * label has meant in every schematic tool ever built. It is structural (string identity), and it is
 * the only merge on this path that is not a wire.
 */
export function nameNet(
  graph: OpGraph,
  on: SheetSnap,
  text: string,
  global = false,
): SheetEdit<{ label: string }> {
  const trimmed = text.trim();
  if (!trimmed) {
    return refused(
      "label-has-no-text",
      `a net label with no text names nothing, and an empty name cannot merge with another empty ` +
        `name without joining every unnamed net on the sheet.`,
    );
  }
  const parts = partIndex(graph);
  const r = resolveSnap(graph, parts, on);
  if (r.kind === "refused") return r;
  const id = uniqueSlugId(`lbl_${trimmed}`, `lbl_${Object.keys(graph.nodes).length}`, taken(graph));
  const params: SchLabelParams = { text: trimmed, ...(global ? { global: true } : {}) };
  const node: GraphNode = {
    id,
    type: SCH_LABEL_TYPE,
    label: trimmed,
    inputs: { ...(params as unknown as Record<string, unknown>), [LABEL_PORT]: wire(r.binding.node, r.binding.port) },
  };
  return { kind: "ok", label: id, graph: { ...graph, nodes: { ...graph.nodes, [id]: node } } };
}

/**
 * REMOVE a wire, a junction, a label or a placement, and everything that named it.
 *
 * Deleting a wire SPLITS the nets it was holding together, with no re-derivation step and nothing to
 * keep in sync: the nets were never stored, so removing the edge is the whole edit. That property is
 * the reason the topology is the model and a net table is not.
 */
export function removeSheetNode(graph: OpGraph, id: string): SheetEdit<{ removed: string[] }> {
  const node = graph.nodes[id];
  if (!node) return refused("remove-node-unknown", `"${id}" is not a node in this document.`);
  const doomed = new Set<string>([id]);
  // A wire or a label that named a placement or a junction that is going has nothing left to say.
  for (const other of Object.values(graph.nodes)) {
    if (other.type !== SCH_WIRE_TYPE && other.type !== SCH_LABEL_TYPE) continue;
    if (wiresOf(other).some(({ wire: b }) => doomed.has(b.node))) doomed.add(other.id);
  }
  const nodes: Record<string, GraphNode> = {};
  for (const [k, v] of Object.entries(graph.nodes)) if (!doomed.has(k)) nodes[k] = v;
  return { kind: "ok", removed: [...doomed].sort(), graph: { ...graph, nodes } };
}
