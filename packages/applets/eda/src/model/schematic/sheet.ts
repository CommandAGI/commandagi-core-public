/**
 * THE SCHEMATIC SHEET — the surface that AUTHORS THE NET RELATION, on the one circuit op-graph.
 *
 * A schematic is not a picture of a netlist. It is where the netlist is SAID, and every other
 * surface reads what it said. The three-way split this half completes:
 *
 *     schematic (here)  the NET RELATION — which pins are MEANT to be connected   AUTHORED INTENT
 *     PCB               the BINDING GRAPH — which pads copper actually joins      REALISED
 *     ratsnest / DRC    the DIFFERENCE between them                               DERIVED, never stored
 *
 * ── FOUR NODE TYPES, AND EVERY CONNECTION IS A REAL GRAPH EDGE ──────────────────────────────────
 *
 *   `sch.symbol.<sig>`  ONE UNIT of a part, placed. Consumes the part on its `part` input (L2: a
 *                       reference is a dependency edge), and its OUTPUT PORTS ARE THE PINS OF THAT
 *                       UNIT — which is where the multi-unit correctness lives, in the substrate's
 *                       own vocabulary rather than in a check somebody has to remember to run. A
 *                       wire cannot bind to a port the placement does not declare.
 *   `sch.junction`      a vertex: the thing a wire ends at when it ends nowhere in particular.
 *   `sch.wire`          two ends, both PortBindings. It has no coordinates at all.
 *   `sch.label`         a name for whatever it is bound to. Same-named labels are ONE net.
 *
 * ── THE NET IS THE CONNECTED COMPONENT OF THE BINDING GRAPH ─────────────────────────────────────
 *
 * {@link sheetNets} takes a {@link SheetTopology}, and a `SheetTopology` HAS NO COORDINATES IN IT —
 * not on a pin, not on a vertex, not on a link. That is the enforcement of "no geometric coincidence
 * test anywhere in the schematic path", and it is enforcement by TYPE rather than by discipline: the
 * function cannot test proximity because no position ever reaches it. A future change that wanted to
 * would have to widen the type first, in a diff that says so.
 *
 * The mechanism this replaces is KiCad's union-find over quantized pin tips — geometry deciding
 * electricity — which shorted every multi-unit symbol in this tree until 2026-09-02, silently, in
 * netlists that looked ordinary, with ERC reporting the engine's bug as the user's design error.
 * `lib/engine/connectivity.ts` still contains that union-find and still should: it is an IMPORTER's
 * job, done once, on the way in from a `.kicad_sch`. It is not on this path.
 *
 * ── WHY A PIN'S NET IDENTITY IS THE PART'S SOCKET, NOT THE PLACEMENT'S PORT ─────────────────────
 *
 * An LM358 placed as two units is TWO placement nodes and ONE part. Its rails (unit 0, common to
 * every unit) appear on BOTH placements — they are the same physical package pin seen twice, and a
 * wire to either is a wire to that pin. Keying a net node on `(part node, pin socket)` collapses
 * them with no special case and no test of where either is drawn, while units 1 and 2 stay
 * independent because their pins are different sockets. The rails being shared and the amplifiers
 * being independent are then the SAME rule, stated once.
 *
 * PURE: graph reading and set arithmetic. No DOM, no IO, no geometry on the connectivity path.
 */

import {
  type GraphNode,
  type OpGraph,
  type PortBinding,
} from "@commandagi/document/graph";
import { offGrid } from "@commandagi/app-draw/schematic";
import { inSymbolBody } from "../../lib/model/sch-doc";
import { pinTip } from "../../lib/render/sch-render";
import type { EdaPart, EdaPin, EdaSymPin, Pt2 } from "../circuit";

import { wiresInto, literals } from "@commandagi/document/graph";
/** Part types are `sch.symbol.<hash of the unit's socket signature>` — see {@link schSymbolTypeFor}. */
export const SCH_SYMBOL_PREFIX = "sch.symbol.";
export const SCH_JUNCTION_TYPE = "sch.junction";
export const SCH_WIRE_TYPE = "sch.wire";
export const SCH_LABEL_TYPE = "sch.label";

/**
 * The output port a PART offers a placement, so "this symbol shows that part" is a graph EDGE.
 *
 * `@` is deliberately outside `circuit.ts`'s `ID_SAFE` alphabet, so a pin socket id can never
 * collide with it — the reservation is enforced by the id rule that already exists rather than by a
 * second one. {@link assertSocketsDoNotShadowPartPort} states it anyway, because a rule nothing
 * checks is a rule that is one import away from being false.
 */
export const PART_BODY_PORT = "@part";

/** A junction's one port. */
export const VERTEX_PORT = "v";

/** `params` of a `sch.symbol.*` node. */
export interface SchPlacementParams {
  /** Which unit of the part this symbol shows. 1-based; a single-unit part is unit 1. */
  unit: number;
  /** Which De Morgan body style. 1 is the format's own default. */
  style: number;
  /** Where the symbol origin sits on the sheet, mm, y-down. */
  at: Pt2;
  /** Rotation in degrees. */
  rot: number;
  /** `""`, `"x"` or `"y"`, exactly as a `.kicad_sch` spells it. */
  mirror: string;
}

/** `params` of a `sch.junction` node. */
export interface SchJunctionParams {
  at: Pt2;
}

/** `params` of a `sch.label` node. The text IS the net name it forces. */
export interface SchLabelParams {
  text: string;
  /** A global label spans sheets. Local and global merge identically within one sheet. */
  global?: boolean;
}

/* ── the coordinate-blind topology ───────────────────────────────────────────────────────────── */

/**
 * A node of the binding graph, as a string key.
 *
 * `pin:<part node id> <pin socket id>` or `vertex:<junction node id>`. An IDENTITY, never a
 * position: two endpoints share a key when they name the same thing.
 */
export type NetNodeKey = string;

export const pinKey = (part: string, socket: string): NetNodeKey => `pin:${part} ${socket}`;
export const vertexKey = (junction: string): NetNodeKey => `vertex:${junction}`;

/** One pin the sheet places, with everything a netlist row needs and NOTHING a position. */
export interface TopologyPin {
  key: NetNodeKey;
  /** The part node that owns this pin. */
  part: string;
  /** The pin's socket id on that part — the port a binding names. */
  socket: string;
  ref: string;
  number: string;
  name?: string;
  /** KiCad electrical type, carried through for ERC. */
  type?: string;
  /** A power symbol's pin FORCES this net name. */
  power?: string;
}

export interface TopologyVertex {
  key: NetNodeKey;
  junction: string;
}

/** One authored connection. `wire` is carried so a report can name the wire, never to compare it. */
export interface TopologyLink {
  wire: string;
  a: NetNodeKey;
  b: NetNodeKey;
}

export interface TopologyLabel {
  label: string;
  text: string;
  on: NetNodeKey;
  global: boolean;
}

/** A wire end whose binding names something the sheet no longer has. It joins NOTHING. */
export interface DanglingEnd {
  wire: string;
  /** The binding as stored, so the report can say what it pointed at. */
  binding: PortBinding | null;
  reason: string;
}

/**
 * EVERYTHING CONNECTIVITY IS ALLOWED TO SEE. Read the fields: there is not a number among them.
 */
export interface SheetTopology {
  pins: TopologyPin[];
  vertices: TopologyVertex[];
  links: TopologyLink[];
  labels: TopologyLabel[];
  dangling: DanglingEnd[];
}

/* ── reading the sheet off the graph ──────────────────────────────────────────────────────────── */

export function isPlacementType(type: string): boolean {
  return type.startsWith(SCH_SYMBOL_PREFIX);
}

/** Does this document carry an authored schematic sheet at all? */
export function hasSheet(graph: OpGraph): boolean {
  for (const node of Object.values(graph.nodes))
    if (
      isPlacementType(node.type) ||
      node.type === SCH_JUNCTION_TYPE ||
      node.type === SCH_WIRE_TYPE ||
      node.type === SCH_LABEL_TYPE
    )
      return true;
  return false;
}

/**
 * THE TYPE OF A PLACEMENT IS THE SIGNATURE OF THE UNIT IT SHOWS.
 *
 * The same rule as {@link import("../circuit").partTypeFor}, for the same reason: an `OpDef` declares
 * its ports per TYPE, so two placements can share a type only when they offer the same sockets. Two
 * units of one part therefore get DIFFERENT types, which is the multi-unit split expressed in the
 * substrate rather than in a filter.
 */
export function schSymbolTypeFor(sockets: readonly string[]): string {
  const signature = sockets.join("\u0000");
  let h = 0x811c9dc5;
  for (let i = 0; i < signature.length; i++) {
    h ^= signature.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${SCH_SYMBOL_PREFIX}${h.toString(16).padStart(8, "0")}`;
}

/** A placement's params, with the defaults the format itself uses. */
export function placementParams(node: GraphNode): SchPlacementParams {
  const p = literals(node) as Partial<SchPlacementParams>;
  return {
    unit: typeof p.unit === "number" ? p.unit : 1,
    style: typeof p.style === "number" ? p.style : 1,
    at: p.at ?? { x: 0, y: 0 },
    rot: typeof p.rot === "number" ? p.rot : 0,
    mirror: typeof p.mirror === "string" ? p.mirror : "",
  };
}

/**
 * THE PINS ONE PLACEMENT OFFERS — the unit's, and never the flattened union of every unit.
 *
 * A pin with no {@link EdaSymPin} is not on the sheet at all: the part carries no symbol geometry for
 * it, so there is nothing to draw and nothing to snap to. That is a real state (a part imported from
 * a board has footprint pads and no symbol) and it is reported by {@link placementRefusal}, not
 * silently treated as a pin at the origin.
 */
export function unitPins(part: EdaPart, unit: number, style: number): EdaPin[] {
  return part.params.pins.filter(
    (pin) => pin.sym !== undefined && inSymbolBody(pin.sym, unit, style),
  );
}

/** The part a placement shows, resolved through its `part` input edge, or `null`. */
export function partOfPlacement(
  graph: OpGraph,
  node: GraphNode,
  parts: ReadonlyMap<string, EdaPart>,
): EdaPart | null {
  const bound = wiresInto(node, PART_PORT)[0];
  if (!bound) return null;
  if (bound.port !== PART_BODY_PORT) return null;
  return parts.get(bound.node) ?? null;
}

/** The input port a placement consumes its part on. */
export const PART_PORT = "part";

/** Every placement on the sheet, in a stable order (by node id). */
export function readPlacements(
  graph: OpGraph,
  parts: ReadonlyMap<string, EdaPart>,
): SheetPlacement[] {
  const out: SheetPlacement[] = [];
  for (const id of Object.keys(graph.nodes).sort()) {
    const node = graph.nodes[id]!;
    if (!isPlacementType(node.type)) continue;
    const params = placementParams(node);
    const part = partOfPlacement(graph, node, parts);
    out.push({
      node,
      params,
      part,
      pins: part ? unitPins(part, params.unit, params.style) : [],
    });
  }
  return out;
}

export interface SheetPlacement {
  node: GraphNode;
  params: SchPlacementParams;
  /** `null` when the placement's `part` edge names a node that is gone or is not a part. */
  part: EdaPart | null;
  /** The pins of the unit this placement shows. Empty when the part is missing. */
  pins: EdaPin[];
}

/** Every junction, by node id. */
export function readJunctions(graph: OpGraph): GraphNode[] {
  return Object.keys(graph.nodes)
    .sort()
    .map((id) => graph.nodes[id]!)
    .filter((n) => n.type === SCH_JUNCTION_TYPE);
}

/**
 * BUILD THE TOPOLOGY — and drop every coordinate on the way through.
 *
 * `parts` is passed in rather than read here so this module never imports `circuit.ts` at runtime:
 * `circuit.ts` calls INTO this one (`readNets` answers off the sheet when there is a sheet), and a
 * value cycle between them would be a real one.
 */
export function sheetTopology(graph: OpGraph, parts: ReadonlyMap<string, EdaPart>): SheetTopology {
  const placements = readPlacements(graph, parts);

  const pins: TopologyPin[] = [];
  const seenPin = new Set<NetNodeKey>();
  /** placement node id → (port id → the pin it names). Only ports the placement actually declares. */
  const portsOf = new Map<string, Map<string, TopologyPin>>();

  for (const placement of placements) {
    const part = placement.part;
    const ports = new Map<string, TopologyPin>();
    portsOf.set(placement.node.id, ports);
    if (!part) continue;
    for (const pin of placement.pins) {
      const key = pinKey(part.node.id, pin.id);
      const row: TopologyPin = {
        key,
        part: part.node.id,
        socket: pin.id,
        ref: part.params.ref,
        number: pin.number,
        ...(pin.name ? { name: pin.name } : {}),
        ...(pin.sym?.type ? { type: pin.sym.type } : {}),
        // KiCad's rule: a power symbol's pin names its net by the symbol's value, except a power output. A PWR_FLAG
        // (power_out) tells ERC that its net is driven; it names nothing, so two flags do not join two rails.
        ...(part.params.powerSymbol && pin.sym?.type !== "power_out"
          ? { power: part.params.value ?? "" }
          : {}),
      };
      ports.set(pin.id, row);
      // A unit-0 pin is on several placements and is ONE pin. Deduped by identity, not by position.
      if (!seenPin.has(key)) {
        seenPin.add(key);
        pins.push(row);
      }
    }
  }

  const vertices: TopologyVertex[] = readJunctions(graph).map((n) => ({
    key: vertexKey(n.id),
    junction: n.id,
  }));
  const vertexIds = new Set(vertices.map((v) => v.junction));

  const resolve = (b: PortBinding | undefined): { key: NetNodeKey } | { reason: string } => {
    if (!b) return { reason: "the end is not bound to anything" };
    if (vertexIds.has(b.node)) {
      return b.port === VERTEX_PORT
        ? { key: vertexKey(b.node) }
        : { reason: `junction "${b.node}" has no port "${b.port}"` };
    }
    const ports = portsOf.get(b.node);
    if (!ports) return { reason: `"${b.node}" is not a placement or a junction on this sheet` };
    const pin = ports.get(b.port);
    if (!pin) {
      return {
        reason:
          `placement "${b.node}" does not offer pin "${b.port}" — it shows a unit that does not ` +
          `include it, or its part is gone`,
      };
    }
    return { key: pin.key };
  };

  const links: TopologyLink[] = [];
  const dangling: DanglingEnd[] = [];
  for (const id of Object.keys(graph.nodes).sort()) {
    const node = graph.nodes[id]!;
    if (node.type !== SCH_WIRE_TYPE) continue;
    const ends = wiresInto(node, WIRE_ENDS_PORT);
    // A WIRE HAS EXACTLY TWO ENDS, AND THE READ PATH SAYS SO TOO.
    //
    // `ends` is an ARRAY fan-in, and the substrate's own doctrine for one (packages/domain/document/graph/
    // variadic.ts) is that "an ARRAY input says 'these combine and the order is not mine to state'".
    // So a generic node-graph edit, a merge, or a hand-written document can legally put a THIRD
    // binding on this port — and reading only `ends[0]` and `ends[1]` silently dropped it: a real
    // dependency edge the author drew, ignored by the netlist, with no link, no dangling entry and
    // no refusal. That is the same "looks connected and is not" state this whole mode exists to
    // delete, arriving through the graph instead of through a coordinate.
    //
    // `bindWireEnd` already refuses exactly this (`wire-is-malformed`) — but that is the one WRITE
    // path W13 owns, and every consumer reads through here. So the malformed wire connects NOTHING
    // and says why, per end: joining two of three bindings would be a nearest fit chosen by index.
    if (ends.length !== 2) {
      const reason =
        `wire "${id}" has ${ends.length} bound end(s), not 2, so it joins nothing. A wire binds ` +
        `exactly two terminals; "ends" is an array fan-in, so a graph edit can put more on it, and ` +
        `linking two of them would be a nearest fit chosen by array index.`;
      if (ends.length === 0) dangling.push({ wire: id, binding: null, reason });
      else for (const binding of ends) dangling.push({ wire: id, binding, reason });
      continue;
    }
    const a = resolve(ends[0]);
    const b = resolve(ends[1]);
    if ("reason" in a) dangling.push({ wire: id, binding: ends[0] ?? null, reason: a.reason });
    if ("reason" in b) dangling.push({ wire: id, binding: ends[1] ?? null, reason: b.reason });
    if ("key" in a && "key" in b) links.push({ wire: id, a: a.key, b: b.key });
  }

  const labels: TopologyLabel[] = [];
  for (const id of Object.keys(graph.nodes).sort()) {
    const node = graph.nodes[id]!;
    if (node.type !== SCH_LABEL_TYPE) continue;
    const p = literals(node) as Partial<SchLabelParams>;
    const on = resolve(wiresInto(node, LABEL_PORT)[0]);
    if ("reason" in on) {
      dangling.push({
        wire: id,
        binding: wiresInto(node, LABEL_PORT)[0] ?? null,
        reason: on.reason,
      });
      continue;
    }
    labels.push({
      label: id,
      text: (p.text ?? "").trim(),
      on: on.key,
      global: p.global === true,
    });
  }

  return { pins, vertices, links, labels, dangling };
}

/** The fan-in port a wire's two ends arrive on. */
export const WIRE_ENDS_PORT = "ends";
/** The port a label binds its carrier on. */
export const LABEL_PORT = "on";

/* ── the net: the connected component of that graph ───────────────────────────────────────────── */

export interface SheetNet {
  /** The net's name: a power symbol's value, else a label, else the derived `Net-(REF-PadN)`. */
  name: string;
  /** 1-based, in the order the nets are emitted. */
  code: number;
  pins: TopologyPin[];
}

/**
 * THE NETS. Union-find over DECLARED links, then a merge over shared NAMES.
 *
 * Both are structural. The link half is what the author drew as wires; the name half is the author
 * writing the same name twice, which in every schematic tool ever built means "these are one net" —
 * a declaration, not a measurement. Neither consults a position, and there are none to consult.
 */
export function sheetNets(topology: SheetTopology): SheetNet[] {
  const parent = new Map<NetNodeKey, NetNodeKey>();
  const find = (x: NetNodeKey): NetNodeKey => {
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
  const union = (a: NetNodeKey, b: NetNodeKey): void => {
    const ra = find(a);
    const rb = find(b);
    // Deterministic: the lexicographically smaller key always wins, so the component's
    // representative does not depend on the order nodes happened to be visited in.
    if (ra !== rb) parent.set(ra > rb ? ra : rb, ra > rb ? rb : ra);
  };

  for (const pin of topology.pins) find(pin.key);
  for (const v of topology.vertices) find(v.key);
  for (const link of topology.links) union(link.a, link.b);

  // The NAME merge. Same text — a label written twice, or two power symbols of one rail — is the
  // author saying "one net". Case-sensitive, exactly as KiCad treats it, and empty names never merge.
  const byName = new Map<string, NetNodeKey[]>();
  const nameCarrier = (text: string, key: NetNodeKey) => {
    if (!text) return;
    const list = byName.get(text);
    if (list) list.push(key);
    else byName.set(text, [key]);
  };
  for (const label of topology.labels) nameCarrier(label.text, label.on);
  for (const pin of topology.pins) if (pin.power) nameCarrier(pin.power, pin.key);
  for (const keys of byName.values())
    for (let i = 1; i < keys.length; i++) union(keys[0]!, keys[i]!);

  const groups = new Map<NetNodeKey, TopologyPin[]>();
  for (const pin of topology.pins) {
    const root = find(pin.key);
    const g = groups.get(root);
    if (g) g.push(pin);
    else groups.set(root, [pin]);
  }

  /** Which name each root has been given, in the one priority order. */
  const named = new Map<NetNodeKey, string>();
  // Power first: a rail's name is not negotiable, and a stray label on it does not rename it.
  for (const pin of topology.pins) {
    if (!pin.power) continue;
    const root = find(pin.key);
    if (!named.has(root)) named.set(root, pin.power);
  }
  // Then labels, global before local — a global label is the author naming the net across sheets.
  for (const label of [...topology.labels].sort((a, b) => Number(b.global) - Number(a.global))) {
    if (!label.text) continue;
    const root = find(label.on);
    if (!groups.has(root)) continue; // a label on a net with no pins names nothing
    if (!named.has(root)) named.set(root, label.text);
  }

  const nets: SheetNet[] = [];
  for (const [root, pins] of groups) {
    const sorted = [...pins].sort((a, b) => a.key.localeCompare(b.key));
    const first = sorted[0]!;
    nets.push({
      name: named.get(root) ?? `Net-(${first.ref}-Pad${first.number})`,
      code: 0,
      pins: sorted,
    });
  }
  nets.sort((a, b) => a.name.localeCompare(b.name));
  return nets.map((net, i) => ({ ...net, code: i + 1 }));
}

/* ── clause 5: the pins land on the pitch, or it is a named error ─────────────────────────────── */

/**
 * Where a pin's connection point is on the sheet. GEOMETRY — and no connectivity path calls it.
 *
 * THE TRANSFORM IS `lib/render/sch-render.ts`'s, not a second one. That module's `pinTip` was
 * declared over `SymbolInstance` — a view of a parsed `.kicad_sch` — and its parameter is widened to
 * the three fields the arithmetic reads, so the native sheet and the KiCad reader share one copy.
 * This transform has already been three copies once (here, the SVG plotter, and the editor's JSX),
 * which is how a schematic ends up meaning two different circuits.
 */
export function pinPoint(pin: EdaSymPin, placement: SchPlacementParams): Pt2 {
  return pinTip(pin, placement);
}

/** One off-grid thing, named. */
export interface GridViolation {
  /** The placement or junction node it belongs to. */
  node: string;
  detail: string;
}

/**
 * EVERY PIN AND JUNCTION THAT IS NOT ON THE 1.27 mm PITCH.
 *
 * In a geometry-derived tool this is the silent killer: the wire looks attached and the netlist omits
 * it. Here connectivity is structural, so an off-grid pin does NOT silently fail to connect — which
 * is a better outcome and not a reason to stop reporting it. A sheet whose pins wander off the pitch
 * cannot be wired on the grid by any other tool, and half a millimetre is invisible on screen.
 */
export function sheetGridReport(
  graph: OpGraph,
  parts: ReadonlyMap<string, EdaPart>,
): GridViolation[] {
  const out: GridViolation[] = [];
  for (const placement of readPlacements(graph, parts)) {
    const ref = placement.part?.params.ref ?? placement.node.id;
    for (const pin of placement.pins) {
      if (!pin.sym) continue;
      const detail = offGrid(`pin ${pin.number} of ${ref}`, pinPoint(pin.sym, placement.params));
      if (detail) out.push({ node: placement.node.id, detail });
    }
  }
  for (const junction of readJunctions(graph)) {
    const at = (literals(junction) as Partial<SchJunctionParams>).at ?? { x: 0, y: 0 };
    const detail = offGrid(`junction "${junction.id}"`, at);
    if (detail) out.push({ node: junction.id, detail });
  }
  return out;
}

/**
 * A part's pin sockets must not shadow {@link PART_BODY_PORT}.
 *
 * `@` is outside the id alphabet `circuit.ts` slugs with, so this cannot happen through any path
 * that package owns — but a pin id can also arrive verbatim from an import, and a socket called
 * `@part` would make a placement's `part` edge ambiguous with a wire to that pin. Stated, so it
 * cannot become false quietly.
 */
export function assertSocketsDoNotShadowPartPort(part: EdaPart): void {
  for (const pin of part.params.pins) {
    if (pin.id !== PART_BODY_PORT) continue;
    throw new Error(
      `part "${part.params.ref}" has a pin whose socket id is "${PART_BODY_PORT}", which is the port a ` +
        `schematic placement consumes the part on. A wire to that pin and the placement's own part ` +
        `edge would be the same edge.`,
    );
  }
}
