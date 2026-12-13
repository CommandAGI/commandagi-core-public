/**
 * A BOARD WHOSE SOURCE OF TRUTH IS CODE — a `.pcb.tsx` joined onto its schematic, and the board views' edits written
 * back into it (docs/formats.md § a board in code).
 *
 * The file runs in the sandbox and declares the board half of a circuit (the SDK's `pcb.ts`): the board (its layer
 * table, thickness, drawings and carried KiCad forms) and its cross-section, an `eda.footprint` per component (the
 * part's footprint, placement and uuid), the copper (runs, arcs, vias, pours, each with the net it realises), and the
 * KiCad net codes. `joinBoardCode` puts that onto the schematic the file names: the parts are the schematic's (found
 * by reference), the nets the schematic's (found by name), the board facts are the file's. Each joined node keeps
 * `meta.source`; a part keeps its component element's in `meta.boardSource`, a net its `<net>`'s, and the board node
 * the source of each drawing and of its `<kicad>` in `meta.sources`.
 *
 * `writeBackBoard` compares the circuit as the file declared it with the edited one by MEANING, and turns each
 * difference into the smallest text edit:
 *   - the board: its outline and cross-section (`width`, `height`, `core`, `copper`, `thickness`, `layers` on
 *     `<board>`; a `<stack>`), its IC mask layout (a `<masks>`: the polygons, the units and the library), its
 *     drawings (`<graphic>`, `<text>`, `<dimension>`, by id) and its `<kicad>` forms;
 *   - a component by reference: its footprint, placement and uuid;
 *   - copper by the conductor's id where both documents have it (below), else by geometry: a run is its straight
 *     segments, an arc its three points, a via its barrel, a pour its boundary. A new chain of segments is one new
 *     `<trace>`; a run that carries its own identity (a uuid, a net, KiCad forms) stays its own `<trace>`;
 *   - what the copper lands on, as clusters of joined ends (a pad, a via, the ends of runs and arcs, a pour's
 *     points). An end names one member of its cluster; the writer keeps an end that still lands in the cluster and
 *     rewrites one that does not. Which end of a junction states the joint does not change the meaning;
 *   - each net's code (`<net name code>`).
 *
 * A conductor the board view kept (its id is in both documents: a dragged trace end, a moved via, a leg cut from a run)
 * keeps its element, rewritten in place. Copper that lost its id (the board view drew it again) keeps its element where
 * the head of its run survives (the legs from where it started, under the conductor that holds them); other copper
 * drawn where the rest was is written as new copper.
 *
 * A library footprint is named by its ref and the `.pretty` folder it is in (`<component footprint="Package_SO:SOIC-8"
 * library="footprints.pretty">`); its pads, artwork, attributes and carried forms are read from that folder's
 * `.kicad_mod` (`footprintFile`). The library's own text uuids are not the board's: a footprint means what its
 * library says, with the part's reference and value.
 *
 * Refused, by name, at the place of the edit (it never rewrites code it would break): an attribute that is an
 * expression or may come from a spread, an element that runs more than once, a library footprint from a library that
 * is not a folder in the drive, copper on a curved surface (a mount), and an end in the middle of a trace that lands on
 * a pad or a via. Copper the board view drew again (it lost the file's conductor ids) is written where the legs that
 * survive say which run the element is: its run is rewritten in place, or its surviving head is, the rest new copper.
 *
 * The edits go through the shared write-back (`@commandagi/document/code/write-back` `SourceEdits`, over `codeSource`),
 * so this file does not write JSX itself, and its checks are the ones every format's are.
 *
 * PURE: text and graphs in, text, a graph or a refusal out.
 */

import { canonical, variadicInputs, wiresInto, type GraphNode, type OpGraph, type PortBinding } from "@commandagi/document/graph";
import { CodeRefusal as Refusal, SourceEdits, writeBack, type WriteBack } from "@commandagi/document/code/write-back";
import { codeSource, type CodeSource, type NewElement, type SourceLanguage } from "@commandagi/document/code/source";
import type { ElementSource, SourceElement } from "@commandagi/document/code/source-map";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import type { RoutingRule } from "@commandagi/2d-core/geometry/route";
import { parse, serialize, type SNode } from "../lib/core/sexpr";
import { rotate } from "../lib/core/geometry";
import {
  BOARD_NODE_TYPE,
  CONDUCTOR_NODE_TYPE,
  COPPER_PORT,
  FOOTPRINT_FIELDS,
  MASKS_NODE_TYPE,
  NET_NODE_TYPE,
  STACK_NODE_TYPE,
  WIRE_NODE_TYPE,
  readConductors,
  readNets,
  readParts,
  type EdaConductor,
  type EdaPart,
  type EdaPin,
} from "./circuit";
import { boardFormsOf, splitCircuit } from "./files";
import { hasSheet } from "./schematic/sheet";
import { INSTANCE_FORMS } from "./kicad-export";
import { assignFootprint, FOOTPRINTS, type FootprintChoice } from "./schematic/board-authoring";
import { assignLibraryFootprint } from "./schematic/library-authoring";
import { mirroredFootprint } from "../lib/model/board-view";
import { flipFootprintTexts, isFieldForm } from "../lib/model/kicad-forms";
import { footprintFieldAt, footprintReferenceRot, withFootprintFieldAt, withFootprintFieldRotation, type BoardArtwork } from "./board-graphics";

/** The node a board in code declares per component (the SDK's `BOARD_PART`). */
export const BOARD_PART_TYPE = "eda.footprint";
/** A board fact a `<graphic>`, `<text>`, `<dimension>`, `<kicad>` or `<net>` declares (the SDK's `BOARD_FACT`). */
export const BOARD_FACT_TYPE = "eda.boardfact";
/** Where a joined part, or a net, keeps the source of its board element. */
export const BOARD_SOURCE = "boardSource";
/**
 * The layout's constraints (`<netclass>`, `<diffpair>`, `<group>`, `<keepout>`, `<thermal>`, `<bus>`, `<objective>`) and how the
 * board is made (`<fab>`: the house and what it can make, docs/formats.md § logistics): board facts the join folds into
 * the board node's `constraints`, each `{ constraint: <tag>, …its attributes }` (`lib/layout/constraints.ts` and
 * `model/logistics.ts` read them). The board has one `<objective>` and one `<fab>`.
 */
export const CONSTRAINT_TAGS = new Set(["netclass", "diffpair", "group", "keepout", "thermal", "bus", "objective", "fab"]);
/** The constraints a board has one of, matched by their tag alone. */
const SINGLE_CONSTRAINTS = new Set(["objective", "fab"]);
/** The editor's blank board's layer table: a `<board>` that names none has it (the SDK's `BOARD_LAYERS`). */
export const BOARD_LAYERS = [
  { ordinal: 0, name: "F.Cu", type: "signal" },
  { ordinal: 31, name: "B.Cu", type: "signal" },
  { ordinal: 36, name: "B.SilkS", type: "user" },
  { ordinal: 37, name: "F.SilkS", type: "user" },
  { ordinal: 44, name: "Edge.Cuts", type: "user" },
];
const EPS = 1e-4;

export type { WriteBack };

// ── Carried KiCad forms, as text ──────────────────────────────────────────────────────────────────────────

const formHead = (f: SNode) => (f.kind === "list" && f.items[0]?.kind === "atom" ? f.items[0].v : "");
/** Carried forms as the s-expression text a board in code holds (`kicad="(stroke (type solid))"`). */
export function formsText(forms: readonly SNode[]): string {
  return forms.map((f) => (f.kind === "atom" ? serialize({ kind: "list", items: [f] }).trim().slice(1, -1) : serialize(f).replace(/\n$/, ""))).join("\n");
}
/** A microvia's word, first in its `kicad` text (`kicad="micro"`): the SDK's `<via>` has no prop for KiCad's via kinds. */
const MICRO: SNode = { kind: "atom", v: "micro", q: false };
/** The forms a board in code's s-expression text holds. */
export function formsOf(text: string): SNode[] {
  return parse(`(forms\n${text}\n)`).items.slice(1);
}

// ── Joining the board onto its schematic ────────────────────────────────────────────────────────────────

/** The schematic a board in code names (`<board schematic="…">`), or null (an empty file names none yet). */
export function boardSchematicRef(board: OpGraph): string | null {
  const s = board.meta?.schematic;
  return typeof s === "string" && s ? s : null;
}

/**
 * The `.kicad_mod` a library footprint is in, by path relative to the board file: `<library>/<name>.kicad_mod`, or the
 * file `library` names itself (a second variant of one footprint, `board.pretty/DIP-20_W7.62mm 2.kicad_mod`).
 */
export function footprintFile(library: string, footprint: string): string {
  if (/\.kicad_mod$/i.test(library)) return library;
  return `${library.replace(/\/$/, "")}/${footprint.slice(footprint.indexOf(":") + 1)}.kicad_mod`;
}

/**
 * A footprint's identity: what makes two parts' footprints one library file. It is the pads (number, shape, place,
 * size, drill, layers, the pad's forms) and the artwork and attributes as sets, in the footprint's own frame. A part's
 * side and turn, where its reference and value texts sit, the drawings' order and KiCad's uuids are the part's, not
 * the footprint's. The board's meaning compares the same (`boardMeaningKey`), so two parts of one identity read back
 * from one file are the board they were.
 */
export function footprintIdentity(part: EdaPart): { pads: string; body: string } {
  const p = part.params;
  const lib = p.placement?.side === "bottom" ? mirroredFootprint(p) : p;
  // The forms that say which instance it is (its schematic path) are the component's (`instance`), not its footprint's.
  const forms = boardFormsOf(part.node).filter((f) => !INSTANCE_FORMS.has(formHead(f)));
  return {
    pads: canonical(lib.pins.map((x) => [x.number, x.pad ? padMeaning(x.pad) : null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))),
    body: footprintBody(lib, lib === p ? forms : flipFootprintTexts(forms)),
  };
}

/** The library footprints a board names: each `.kicad_mod` to read, by path relative to the board file. */
export function footprintFilesNamed(board: OpGraph): string[] {
  const out = new Set<string>();
  for (const node of Object.values(board.nodes))
    if (node.type === BOARD_PART_TYPE && typeof node.inputs.library === "string") out.add(footprintFile(node.inputs.library, String(node.inputs.footprint)));
  return [...out];
}

type Artwork = { graphics: Record<string, unknown>[]; texts: Record<string, unknown>[]; dimensions?: Record<string, unknown>[] };

/**
 * THE IDENTITY OF A DRAWING WHOSE ELEMENT STATES NO `id`. Every drawing of a board has an identity (the board views
 * select and remove by it; a `.kicad_pcb` writes it as the drawing's uuid), and a `<graphic>`, `<text>` or
 * `<dimension>` may leave it unsaid. So the join gives such a drawing one, from its kind and its place among the
 * file's drawings, in this one reserved uuid range. It is not the file's: the writer never writes it, and two boards
 * mean the same whatever these ids are (`drawingProps`).
 */
const UNSTATED_ID = "c0de0000-0000-4000-8000-";
const DRAWING_KINDS = ["graphic", "text", "dimension"] as const;
const unstatedId = (kind: string, index: number) => `${UNSTATED_ID}${DRAWING_KINDS.indexOf(kind as (typeof DRAWING_KINDS)[number]) + 1}${index.toString(16).padStart(11, "0")}`;
/** The id a drawing's element states, or null (it states none: its id is the join's). */
const statedId = (d: Record<string, unknown>): string | null => (typeof d.id === "string" && d.id && !d.id.startsWith(UNSTATED_ID) ? d.id : null);
/** Where an element is in its file, for a refusal: ` (line 12)`. */
const lineOf = (node: GraphNode) => {
  const line = (node.meta?.source as { line?: unknown } | undefined)?.line;
  return typeof line === "number" ? ` (line ${line})` : "";
};

/**
 * The circuit: the schematic's graph with the board's facts on it. `schematicName` names the schematic in a refusal.
 * Every board fact must land on a schematic node. `footprints` holds the text of each library footprint the board
 * names (`footprintFilesNamed`), by its path.
 */
export function joinBoardCode(schematic: OpGraph, board: OpGraph, schematicName = "the schematic", footprints: ReadonlyMap<string, string> = new Map()): OpGraph {
  let graph: OpGraph = { ...schematic, nodes: structuredClone(schematic.nodes) };
  // The checks and accepts of both files are the circuit's (`model/declared-checks.ts`).
  for (const key of ["checks", "accepted"] as const) {
    const both = [...((schematic.meta?.[key] as unknown[] | undefined) ?? []), ...((board.meta?.[key] as unknown[] | undefined) ?? [])];
    if (both.length) graph = { ...graph, meta: { ...(graph.meta ?? {}), [key]: both } };
  }
  const parts = () => new Map(readParts(graph).map((p) => [p.params.ref, p]));
  const netByName = () => new Map(Object.values(graph.nodes).filter((n) => n.type === NET_NODE_TYPE).map((n) => [(n.label ?? "").trim(), n]));
  /**
   * The socket `.REF > .pinN` names. A pin with further pads (a tab, an exposed pad) is one number on several pads:
   * the end lands on the one nearest the point `at` (the selector names the number, the copper says which pad).
   */
  const pinOf = (ref: string, number: string, what: string, at?: { x: number; y: number }, layer?: unknown) => {
    const part = parts().get(ref);
    if (!part) throw new Error(`${what} lands on ${ref}, which ${schematicName} does not have`);
    const pins = part.params.pins.filter((p) => p.number === number);
    if (!pins.length) throw new Error(`${what} lands on pin ${number} of ${ref}, which it does not have`);
    const place = part.params.placement;
    if (pins.length === 1 || !at || !place) return pins[0]!.id;
    // Pads of one number on one spot (an exposed pad on the front, its thermal pads through the board): the one on the
    // copper's own layer.
    const off = (p: (typeof pins)[number]) => (typeof layer === "string" && p.pad?.layers && !p.pad.layers.some((l) => l === layer || l === "*.Cu" || l === "F&B.Cu") ? 1e6 : 0);
    const gap = (p: (typeof pins)[number]) => {
      if (!p.pad) return Infinity;
      const r = rotate({ x: p.pad.at.x, y: p.pad.at.y }, place.rot);
      return Math.hypot(place.x + r.x - at.x, place.y + r.y - at.y) + off(p);
    };
    return pins.reduce((a, b) => (gap(b) < gap(a) ? b : a)).id;
  };
  let hasBoard = false;
  const sheet = hasSheet(schematic);
  /** The schematic's nets by name (the board adds none); an authored sheet's are the ones its wires and labels make. */
  const netNames = new Set(sheet ? readNets(schematic).map((n) => n.name) : netByName().keys());
  const facts: GraphNode[] = [];
  const copper = new Map<string, PortBinding[]>();
  // Which end of a junction states the joint does not change the meaning: copper that states nothing itself and that
  // another element's end lands on (a leg after an arc: the arc's `to` names the leg's start) is joined there, so it
  // takes that joint as its own terminal too.
  const landedOn = new Map<string, Record<string, unknown>[]>();
  for (const node of Object.values(board.nodes)) {
    if (node.type !== CONDUCTOR_NODE_TYPE) continue;
    const ids = ((node.inputs.points ?? []) as { id?: string }[]).map((p) => p.id);
    for (const t of (node.inputs.terminals as Record<string, unknown>[] | undefined) ?? []) {
      const target = typeof t.run === "string" ? board.nodes[t.run] : undefined;
      const point = ((target?.inputs.points ?? []) as { id?: string }[]).findIndex((p) => p.id === t.runPoint);
      const runPoint = ids[Number(t.point)];
      if (!target || point < 0 || runPoint === undefined) continue;
      const had = landedOn.get(target.id) ?? [];
      // One joint per point: a third piece landed on the same point is joined through the first.
      if (had.some((x) => x.point === point)) continue;
      landedOn.set(target.id, [...had, { point, run: node.id, runPoint }]);
    }
  }
  // The components first: an end that names a pin lands on one of its pads, where the component puts it.
  const order = Object.values(board.nodes).sort((a, b) => Number(b.type === BOARD_PART_TYPE) - Number(a.type === BOARD_PART_TYPE));
  for (const node of order) {
    if (node.type === BOARD_PART_TYPE) {
      const ref = String(node.inputs.ref);
      const part = parts().get(ref);
      if (!part) throw new Error(`the board places ${ref}, which ${schematicName} does not have`);
      if (part.params.powerSymbol) throw new Error(`${ref} is a power symbol; it has no footprint`);
      const library = node.inputs.library;
      const footprintId = String(node.inputs.footprint);
      if (typeof library !== "string" && !footprintId.startsWith("Authored:")) {
        // A footprint named only (its pads are not on the board yet).
        graph.nodes[part.node.id] = { ...part.node, inputs: { ...part.node.inputs, footprint: footprintId } };
      } else if (typeof library === "string") {
        const footprint = String(node.inputs.footprint);
        const file = footprintFile(library, footprint);
        const text = footprints.get(file);
        if (text == null) throw new Error(`${ref}: its footprint ${footprint} is read from ${file}, which cannot be read`);
        try {
          graph = assignLibraryFootprint(graph, part.node.id, text, { footprint, library });
        } catch (e) {
          throw new Error(`${ref}: ${file}: ${e instanceof Error ? e.message : String(e)}`);
        }
      } else {
        const choice = String(node.inputs.footprint).replace(/^Authored:/, "") as FootprintChoice;
        try {
          graph = assignFootprint(graph, part.node.id, choice);
        } catch (e) {
          throw new Error(`${ref}: ${e instanceof Error ? e.message : String(e)} (${choice} has two pads)`);
        }
      }
      const assigned = graph.nodes[part.node.id]!;
      // A part on the bottom has its footprint flipped there, as KiCad flips one: pads, paste, mask and artwork on B.*.
      const bottom = (node.inputs.placement as { side?: string } | undefined)?.side === "bottom";
      const flipped = bottom ? { ...assigned, inputs: mirroredFootprint(assigned.inputs as unknown as EdaPart["params"]) as unknown as Record<string, unknown> } : assigned;
      // `refAt` and `valueAt` move the reference and the value text, in the footprint's own frame (mirrored with it on
      // the bottom); `refRot` turns the reference there, as its place is, and a bottom part's turn is KiCad's
      // (`180 − refRot`), as its library's text turns when it is flipped.
      const moved = (g: typeof flipped, field: "reference" | "value", at: [number, number] | undefined) =>
        at ? { ...g, inputs: withFootprintFieldAt(g.inputs as { boardArtwork?: BoardArtwork }, field, { x: at[0], y: bottom ? 0 - at[1] : at[1] }) as Record<string, unknown> } : g;
      const refAt = node.inputs.refAt as [number, number] | undefined;
      const refRot = typeof node.inputs.refRot === "number" ? node.inputs.refRot : undefined;
      const at = moved(moved(flipped, "reference", refAt), "value", node.inputs.valueAt as [number, number] | undefined);
      const placed =
        refRot !== undefined
          ? { ...at, inputs: withFootprintFieldRotation(at.inputs as { boardArtwork?: BoardArtwork }, "reference", bottom ? (((180 - refRot) % 360) + 360) % 360 : ((refRot % 360) + 360) % 360) as Record<string, unknown> }
          : at;
      // The forms that say which instance it is (its schematic path) are the component's, not its library's.
      const instance = typeof node.inputs.kicad === "string" ? formsOf(node.inputs.kicad) : [];
      graph.nodes[part.node.id] = {
        ...placed,
        inputs: {
          ...placed.inputs,
          ...(instance.length ? { foreign: [...((placed.inputs.foreign as SNode[] | undefined) ?? []), ...instance] } : {}),
          ...(node.inputs.placement ? { placement: node.inputs.placement } : {}),
          ...(node.inputs.surfaceMount ? { surfaceMount: node.inputs.surfaceMount } : {}),
          ...(typeof node.inputs.uuid === "string" ? { uuid: node.inputs.uuid } : {}),
          ...(node.inputs.locked === true ? { locked: true } : {}),
        },
        // A footprint that gave no fields records so: the part's fields are the schematic's (`schematicFieldTest`).
        meta: { ...(placed.meta ?? {}), [BOARD_SOURCE]: node.meta?.source, [FOOTPRINT_FIELDS]: placed.meta?.[FOOTPRINT_FIELDS] ?? {} },
      };
      continue;
    }
    if (node.type === BOARD_FACT_TYPE) {
      facts.push(node);
      continue;
    }
    if (graph.nodes[node.id]) throw new Error(`the board and ${schematicName} both define node ${node.id}`);
    if (node.type === BOARD_NODE_TYPE || node.type === STACK_NODE_TYPE || node.type === MASKS_NODE_TYPE) {
      hasBoard ||= node.type === BOARD_NODE_TYPE;
      // A circuit has one board: the board file's replaces a `board()` the schematic's code part declares (its
      // outline and layers were the starting point; the file holds the board now, with its constraints).
      if (node.type === BOARD_NODE_TYPE)
        for (const other of Object.values(graph.nodes)) if (other.type === BOARD_NODE_TYPE && other.id !== node.id) delete graph.nodes[other.id];
      graph.nodes[node.id] = structuredClone(node);
      continue;
    }
    if (node.type === WIRE_NODE_TYPE) {
      // A hand-soldered wire: its two pins must be the schematic's (it is drawn as a rod from pad to pad in 3D).
      const w = structuredClone(node);
      for (const k of ["from", "to"] as const) {
        const t = w.inputs[k] as { ref: string; number: string };
        pinOf(t.ref, t.number, `wire ${node.id}${lineOf(node)}`);
      }
      graph.nodes[node.id] = w;
      continue;
    }
    if (node.type !== CONDUCTOR_NODE_TYPE) throw new Error(`the board declares a ${node.type}, which a board does not hold`);
    const c = structuredClone(node);
    const what = c.inputs.kind === "pour" ? "a pour" : c.inputs.kind === "via" ? "a via" : "a trace";
    if (c.inputs.kind !== "via" && c.inputs.kind !== "pour" && !(c.inputs.terminals as unknown[] | undefined)?.length && landedOn.has(c.id))
      c.inputs.terminals = landedOn.get(c.id);
    const terminals = c.inputs.terminals as Record<string, unknown>[] | undefined;
    const points = (c.inputs.points ?? []) as { x: number; y: number }[];
    if (terminals)
      c.inputs.terminals = terminals.map((t) => ("number" in t ? { point: t.point, ref: t.ref, pin: pinOf(String(t.ref), String(t.number), what, points[Number(t.point)], c.inputs.layer) } : t));
    if (Array.isArray(c.inputs.pads)) c.inputs.pads = (c.inputs.pads as { ref: string; number: string }[]).map((p) => ({ ref: p.ref, pin: pinOf(p.ref, p.number, what, points[0]) }));
    if (typeof c.inputs.kicad === "string") {
      const forms = formsOf(c.inputs.kicad);
      // A via's `kicad` text may begin with KiCad's kind word `micro`: the via is a microvia.
      const micro = c.inputs.kind === "via" && forms[0]?.kind === "atom" && !forms[0].q && forms[0].v === "micro";
      if (micro) c.inputs.micro = true;
      const foreign = micro ? forms.slice(1) : forms;
      if (foreign.length) c.inputs.foreign = foreign;
      delete c.inputs.kicad;
    }
    // A schematic with a sheet states its nets by its wires, so copper says its net, or what an end lands on.
    if (sheet && c.inputs.kind !== "via" && !(c.inputs.terminals as unknown[] | undefined)?.length && typeof c.inputs.net !== "string")
      throw new Error(
        `${what}${lineOf(node)} names no net and lands on nothing it names, so it is on no net: ${schematicName} states its nets by its wires. ` +
          (c.inputs.kind === "pour" ? `Give it net="GND" (or terminals: [[0, ".R1 > .pin2"]])` : `Give it net="OUT" (or from or to: ".R1 > .pin2", ".V1", ".T1 > .end")`),
      );
    if (typeof c.inputs.net === "string") {
      const net = c.inputs.net;
      if (!netNames.has(net)) throw new Error(`${what}${lineOf(node)} is on net ${net}, which ${schematicName} does not have`);
      // A sheet has no net nodes to carry a copper fan-in: the conductor keeps the name it states.
      if (!sheet) {
        copper.set(net, [...(copper.get(net) ?? []), { node: c.id, port: COPPER_PORT }]);
        delete c.inputs.net;
      }
    }
    graph.nodes[c.id] = c;
  }
  if (facts.length) {
    const boardNode = graph.nodes.board;
    const sources: Record<string, unknown> = {};
    const art: Artwork = structuredClone((boardNode?.inputs.boardArtwork as Artwork | undefined) ?? { graphics: [], texts: [] });
    const extras = (inputs: Record<string, unknown>) => (typeof inputs.kicad === "string" ? { exchangeExtras: formsOf(inputs.kicad) } : {});
    const constraints: Record<string, unknown>[] = [];
    for (const fact of facts) {
      const { fact: kind, kicad: _k, ...rest } = fact.inputs as { fact: string; kicad?: string } & Record<string, unknown>;
      if (CONSTRAINT_TAGS.has(kind)) {
        if (!boardNode) throw new Error(`a <${kind}> needs the board`);
        sources[`constraints.${constraints.length}`] = fact.meta?.source;
        constraints.push({ constraint: kind, ...rest });
        continue;
      }
      if (kind === "net") {
        const net = netByName().get(String(rest.name));
        if (!net)
          throw new Error(
            sheet
              ? `<net name="${String(rest.name)}">${lineOf(fact)} gives a net its KiCad code, and ${schematicName} states its nets by its wires: it stores no net to carry a code (a net code is a netlist circuit's, one a KiCad board was brought in as). Remove the <net>`
              : `the board gives net ${String(rest.name)} a code${lineOf(fact)}, and ${schematicName} has no such net`,
          );
        graph.nodes[net.id] = { ...net, inputs: { ...net.inputs, code: rest.code }, meta: { ...(net.meta ?? {}), [BOARD_SOURCE]: fact.meta?.source } };
        continue;
      }
      if (!boardNode) throw new Error(`a <${kind}> needs the board`);
      if (kind === "kicad") {
        const inputs = boardNode.inputs;
        if (rest.version !== undefined) inputs.version = rest.version;
        if (rest.generator !== undefined) inputs.generator = rest.generator;
        if (typeof fact.inputs.kicad === "string") inputs.foreign = formsOf(fact.inputs.kicad);
        sources.kicad = fact.meta?.source;
        continue;
      }
      const list = kind === "graphic" ? art.graphics : kind === "text" ? art.texts : (art.dimensions ??= []);
      sources[`${kind}s.${list.length}`] = fact.meta?.source;
      list.push({ ...rest, ...(typeof rest.id === "string" && rest.id ? {} : { id: unstatedId(kind, list.length) }), ...extras(fact.inputs) });
    }
    if (boardNode)
      graph.nodes.board = { ...boardNode, inputs: { ...boardNode.inputs, boardArtwork: art, ...(constraints.length ? { constraints } : {}) }, meta: { ...(boardNode.meta ?? {}), sources } };
  }
  for (const [name, bindings] of copper) {
    const net = netByName().get(name)!;
    graph.nodes[net.id] = { ...net, inputs: { ...net.inputs, ...variadicInputs(COPPER_PORT, [...wiresInto(net, COPPER_PORT), ...bindings]) } };
  }
  if (hasBoard) graph = { ...graph, outputs: [...new Set([...(graph.outputs ?? []), "board"])] };
  return graph;
}

/** The circuit without its board: what the schematic says (for writing a schematic edit back into its own file). */
export function circuitHalf(graph: OpGraph): OpGraph {
  const { schematic } = splitCircuit(graph);
  const nodes = schematic.nodes;
  for (const node of Object.values(nodes))
    if (node.meta && (BOARD_SOURCE in node.meta || FOOTPRINT_FIELDS in node.meta)) {
      const { [BOARD_SOURCE]: _drop, [FOOTPRINT_FIELDS]: _given, ...meta } = node.meta;
      node.meta = meta;
    }
  return { id: graph.id, nodes, ...(graph.outputs ? { outputs: graph.outputs.filter((o) => nodes[o]) } : {}), ...(graph.meta ? { meta: graph.meta } : {}) };
}

/** The board an empty file declares: nothing yet. */
export function emptyBoard(name: string, schematic: string): OpGraph {
  return { id: `eda:${name}`, nodes: {}, meta: { domain: "eda", rung: "board", name, schematic } };
}

// ── What the board means, keyed so two graphs compare by meaning, not by node id ───────────────────────────

const r = (v: number) => (Math.round(v / EPS) * EPS).toFixed(4).replace(/\.?0+$/, "") || "0";
const at = (p: { x: number; y: number }) => `${r(p.x)},${r(p.y)}`;
const near = (a: number, b: number) => Math.abs(a - b) < EPS;

interface BoardShape {
  /** The `width` × `height` rectangle from (0, 0) the outline is, when it is that (else NaN). */
  width: number;
  height: number;
  /** The two-layer cross-section `core` and `copper` say, when it is that. */
  core?: number;
  copper?: number;
}
/** The board's own facts beyond its shape: everything a `<board>`, `<stack>`, drawing and `<kicad>` say. */
interface BoardFacts {
  layers: unknown;
  thickness: number | null;
  /** A `<stack>` (not core and copper): its node's inputs and label. */
  stack: { label: string; inputs: Record<string, unknown> } | null;
  version: number | null;
  generator: string | null;
  kicad: string | null;
  graphics: Drawing[];
  texts: Drawing[];
  dimensions: Drawing[];
  /** The CAD faces the board is on (`surface`). */
  surface: unknown;
  /** The layout's constraints, each its element's tag and attributes. */
  constraints: (Drawing & { tag: string })[];
  /** What the vocabulary cannot say, by input name. */
  rest: string[];
}
/** A drawing of the board: its element's attributes, and its index in the artwork. */
interface Drawing {
  key: string;
  index: number;
  props: [string, unknown][];
}
/**
 * The constraints, as the elements that say them. A constraint is matched by its tag and name (a keep-out with no name
 * by what it says); the board has one `<objective>`.
 */
function constraintsOf(list: unknown): (Drawing & { tag: string })[] {
  return ((Array.isArray(list) ? list : []) as Record<string, unknown>[]).map(({ constraint, ...rest }, index) => {
    const props = Object.entries(rest).filter(([, v]) => v !== undefined) as [string, unknown][];
    const tag = String(constraint);
    const key = SINGLE_CONSTRAINTS.has(tag) ? tag : typeof rest.name === "string" ? `${tag}:${rest.name}` : `${tag}=${canonical(props)}`;
    return { key, index, tag, props };
  });
}
interface Component {
  ref: string;
  part: EdaPart;
  footprint?: string;
  /** A library footprint's `.pretty` folder, and what the library gives it (pads by pin number, artwork, forms). */
  library?: string;
  pads?: string;
  /** What the footprint says besides its pads: its attributes, artwork and carried forms (a library's). */
  body?: string;
  /** The forms that say which instance it is (its schematic path), as text. */
  instance?: string;
  uuid?: string;
  /** KiCad's lock on it (`locked`). */
  locked?: boolean;
  placement?: { x: number; y: number; rot: number; side: "top" | "bottom" };
  /** The face of the board's surface it sits on. */
  chart?: string;
  /** Where its reference text sits, in its library footprint's frame (`refAt`). */
  refAt?: [number, number];
  /** Where its value text sits, in its library footprint's frame (`valueAt`). */
  valueAt?: [number, number];
  /** How far its reference text is turned there, degrees (`refRot`); 0, upright, when absent. */
  refRot?: number;
}
/** One straight piece of a run: its two points, by its run (which says the layer and width) and its index there. */
interface Segment {
  key: string;
  conductor: string;
  index: number;
  points: [{ x: number; y: number }, { x: number; y: number }];
}
interface Via {
  key: string;
  conductor: string;
  at: { x: number; y: number };
  drill: number;
  diameter: number;
  layers: string[];
}
/** An arc or a pour: its geometry key and its points (each one an atom). */
interface Shape {
  key: string;
  conductor: string;
  kind: "arc" | "pour";
  points: { x: number; y: number }[];
  layers: string[];
  widthMm?: number;
}
/** What a conductor carries besides its geometry and terminals. */
interface Extras {
  uuid?: string;
  net?: string;
  kicad?: string;
  segmentUuids?: string[];
  /** The pads a via is plated into, as selectors. */
  pads?: string[];
  /** A run on the board's surface (its points are in the unfolded charts). */
  surface?: true;
  /** A run's routing rule when it is not "any" (the default the file leaves out). */
  rule?: Exclude<RoutingRule, "any">;
}

export interface BoardMeaning {
  board: BoardShape | null;
  facts: BoardFacts | null;
  /** The IC mask layout (`<masks>`), which a circuit has apart from its board: a die layout may have no board. */
  masks: { id: string; label: string; inputs: Record<string, unknown> } | null;
  components: Map<string, Component>;
  segments: Map<string, Segment>;
  /** Each run's layer and width (a segment is one piece of a run), by conductor id. */
  runs: Map<string, { layer: string; widthMm: number }>;
  vias: Map<string, Via>;
  shapes: Map<string, Shape>;
  /** What each conductor carries besides its geometry, by conductor id. */
  extras: Map<string, Extras>;
  /** Each net's KiCad code, by net name, with the node that holds it. */
  codes: Map<string, { code: number; node: GraphNode }>;
  /** Copper the vocabulary cannot say (copper on a curved surface), by node id. */
  other: Map<string, GraphNode>;
  /** Each ATOM (a pad, a via, a segment's end, an arc's or a pour's point) → the atom that represents its cluster. */
  cluster: (atom: string) => string;
  /** Run point → its atom (`end:<segment>@<x,y>`), by conductor id and point index. */
  pointAtom: (conductor: string, point: number) => string | null;
  /** The clusters with more than one atom, canonical. */
  joints: string[][];
}

const padAtom = (ref: string, number: string) => `pad:${ref}.${number}`;
/**
 * A pad's name in a board's meaning: its number, and for a further pad of a number (`EdaPin.padOf`) which of that
 * number's pads it is, in the footprint's order. Not its socket id: an import names a further pad by its number
 * (`SH_2`), a library footprint by its first pin's (`p19_pad2`), and both are the same pad.
 */
const padName = (pins: readonly EdaPin[], pin: EdaPin) =>
  pin.padOf ? `${pin.number}@${pins.filter((p) => p.number === pin.number).indexOf(pin)}` : pin.number;
const endAtom = (segment: string, p: { x: number; y: number }) => `end:${segment}@${at(p)}`;
const shapeAtom = (key: string, i: number) => `shape:${key}#${i}`;

/** A form with KiCad's own uuids left out (a library's are not an instance's), and its reference and value text. */
const strip = (n: SNode): SNode | null => {
  if (n.kind === "atom") return n;
  const head = n.items[0]?.kind === "atom" ? n.items[0].v : "";
  if (head === "uuid" || head === "tstamp") return null;
  const items = n.items.map(strip).filter((x): x is SNode => !!x);
  const kind = items[1]?.kind === "atom" ? items[1].v : "";
  if ((head === "property" || head === "fp_text") && items[2]?.kind === "atom" && /^(reference|value)$/i.test(kind)) items[2] = { ...items[2], v: "" };
  // A text's mirror is its layer's (KiCad mirrors text on a back layer, `mirroredOnBack`), not a meaning of its own.
  if (head === "justify") {
    const words = items.filter((i) => !(i.kind === "atom" && i.v === "mirror"));
    return words.length > 1 ? { kind: "list", items: words } : null;
  }
  // Where the reference text sits is the component's (`refAt`), not its library's.
  if (isFieldForm(n, "Reference") || isFieldForm(n, "Value")) return { kind: "list", items: items.filter((i) => !(i.kind === "list" && i.items[0]?.kind === "atom" && i.items[0].v === "at")) };
  return { kind: "list", items };
};
/** Numbers to KiCad's own resolution (1 nm): a library file writes a pad's place as KiCad does. */
const nm = (v: unknown): unknown =>
  typeof v === "number" ? Math.round(v * 1e6) / 1e6 : Array.isArray(v) ? v.map(nm) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, nm(x)])) : v;
/** A pad, by what it means (its carried forms without KiCad's uuids). */
const padMeaning = (pad: { foreign?: SNode[] }) => nm({ ...pad, ...(pad.foreign ? { foreign: pad.foreign.map(strip) } : {}) });
/**
 * A footprint's carried forms, by what they mean: KiCad's own text uuids, the part's reference and value, and the
 * schematic's fields (`forms`: the board's own, `boardFormsOf`) left out.
 */
function footprintBody(p: EdaPart["params"], forms: readonly SNode[]): string {
  const art = p.boardArtwork as Artwork | undefined;
  // A footprint's drawings and forms are sets (an instance's own forms come after its library's); a drawing's id is
  // KiCad's uuid of it, an instance's.
  const drawings = (list: Record<string, unknown>[] | undefined) =>
    (list ?? []).map(({ id: _id, exchangeExtras, ...d }) => canonical(nm({ ...d, ...(Array.isArray(exchangeExtras) ? { exchangeExtras: (exchangeExtras as SNode[]).map(strip) } : {}) }))).sort();
  // Where the reference and the value text sit, and how far the reference turns, are the component's (`refAt`,
  // `valueAt`, `refRot`), in an older footprint's `fp_text reference`/`value` too.
  const texts = art?.texts?.map((t) => (t.field === "reference" ? { ...t, at: null, rot: null } : t.field ? { ...t, at: null } : t));
  const artwork = art ? [drawings(art.graphics), drawings(texts), drawings(art.dimensions)] : [[], [], []];
  return canonical({ attr: p.attr ?? [], artwork, forms: forms.map(strip).map((f) => canonical(f)).sort() });
}

const sameLayersAs = (a: unknown, b: unknown) => canonical(a) === canonical(b);
/** A part's `field` text's place, in its library footprint's frame, to 0.1 µm. */
function fieldAtOf(p: EdaPart["params"], field: "reference" | "value"): [number, number] | undefined {
  const at = footprintFieldAt(p as { foreign?: unknown[]; boardArtwork?: BoardArtwork }, field);
  return at ? [Math.round(at.x * 1e4) / 1e4, Math.round(at.y * 1e4) / 1e4] : undefined;
}
/** How far a part's reference text is turned, in its library footprint's frame: said only when it is not upright. */
function refRotOf(p: EdaPart["params"]): { refRot?: number } {
  const rot = footprintReferenceRot(p as { foreign?: unknown[]; boardArtwork?: BoardArtwork });
  const degrees = rot === undefined ? 0 : Math.round((((rot % 360) + 360) % 360) * 1e4) / 1e4;
  return degrees ? { refRot: degrees } : {};
}
/**
 * The board's artwork drawings, as the elements a board in code writes for them. A drawing is matched by its id (the
 * one its element states, or the join's); its attributes say only an id the element states.
 */
function drawingsOf(list: Record<string, unknown>[] | undefined, kind: "graphic" | "text" | "dimension"): Drawing[] {
  return (list ?? []).map((d, index) => {
    const props = drawingProps(d, kind);
    return { key: typeof d.id === "string" && d.id ? `${kind}:${d.id}` : `${kind}=${canonical(props)}`, index, props };
  });
}
const pts = (points: unknown) => ((points ?? []) as { x: number; y: number }[]).map((p) => [p.x, p.y]);
function drawingProps(d: Record<string, unknown>, kind: "graphic" | "text" | "dimension"): [string, unknown][] {
  const extras = Array.isArray(d.exchangeExtras) && d.exchangeExtras.length ? ([["kicad", formsText(d.exchangeExtras as SNode[])]] as [string, unknown][]) : [];
  const stated = statedId(d);
  const id = stated ? ([["id", stated]] as [string, unknown][]) : [];
  const known = (keys: string[]) => {
    const rest = Object.keys(d).filter((k) => !keys.includes(k));
    if (rest.length) throw new Refusal(`a board ${kind} with ${rest.join(", ")} is not written into code yet`);
  };
  if (kind === "graphic") {
    known(["id", "kind", "points", "arcStarts", "widthMm", "layer", "filled", "exchangeExtras"]);
    // A polygon's arcs are the indices in `points` where an arc's start, mid and end begin.
    const arcs = Array.isArray(d.arcStarts) && d.arcStarts.length ? ([["arcs", d.arcStarts]] as [string, unknown][]) : [];
    return [["kind", d.kind], ["layer", d.layer], ["points", pts(d.points)], ...arcs, ["width", d.widthMm], ...(d.filled !== undefined ? ([["filled", d.filled]] as [string, unknown][]) : []), ...id, ...extras];
  }
  if (kind === "text") {
    known(["id", "text", "field", "at", "rot", "layer", "size", "sizeX", "thickness", "kind", "exchangeExtras"]);
    const a = d.at as { x: number; y: number };
    return [
      ...(d.field !== undefined ? ([["field", d.field]] as [string, unknown][]) : ([["text", d.text]] as [string, unknown][])),
      ["at", [a.x, a.y]],
      ...(d.rot ? ([["rotation", d.rot]] as [string, unknown][]) : []),
      ["layer", d.layer],
      ["size", d.size],
      ...(d.sizeX !== d.size ? ([["sizeX", d.sizeX]] as [string, unknown][]) : []),
      ["thickness", d.thickness],
      ...(d.kind !== "text" ? ([["kind", d.kind]] as [string, unknown][]) : []),
      ...id,
      ...extras,
    ];
  }
  known(["id", "points", "height", "layer", "widthMm", "textSize", "exchangeExtras"]);
  return [["points", pts(d.points)], ["height", d.height], ["layer", d.layer], ["width", d.widthMm], ["textSize", d.textSize], ...id, ...extras];
}

/**
 * The `layers` a `<board>` writes: its table when it is not the blank board's. A `<board>` with no other board fact
 * declares no board at all (the SDK's `declareBoardFile`), so a board that is only its layer table (a new circuit's
 * board, before it has an outline) writes the table even when it is the blank board's.
 */
function layersAttr(b: BoardShape | null, x: BoardFacts | null): unknown {
  if (!b || !x || x.layers === null) return undefined;
  if (!sameLayersAs(x.layers, BOARD_LAYERS)) return x.layers;
  const otherwise =
    (Number.isFinite(b.width) && Number.isFinite(b.height)) || b.core !== undefined || x.thickness !== null || x.surface !== null || x.stack !== null ||
    x.kicad !== null || x.graphics.length > 0 || x.texts.length > 0 || x.dimensions.length > 0;
  return otherwise ? undefined : x.layers;
}

/** The board's meaning: outline, components, copper geometry, what each conductor carries, and which ends are joined. */
export function boardMeaning(graph: OpGraph): BoardMeaning {
  const boardNode = Object.values(graph.nodes).find((n) => n.type === BOARD_NODE_TYPE);
  const stackRef = (boardNode?.inputs.stack as { wire?: { node: string } } | null | undefined)?.wire?.node;
  const stack = stackRef ? graph.nodes[stackRef] : undefined;
  let board: BoardShape | null = null;
  let facts: BoardFacts | null = null;
  if (boardNode) {
    const art = boardNode.inputs.boardArtwork as Artwork | undefined;
    const graphics = [...(art?.graphics ?? [])];
    // The outline a `width` × `height` say: one rectangle from (0, 0) on Edge.Cuts, as the SDK and the board view draw it.
    const rect = graphics.findIndex(
      (g) =>
        g.layer === "Edge.Cuts" && g.kind === "rect" && g.id === "outline" && g.widthMm === 0.05 && g.filled === false && !(g.exchangeExtras as unknown[] | undefined)?.length &&
        near((g.points as { x: number }[])[0]!.x, 0) && near((g.points as { y: number }[])[0]!.y, 0),
    );
    const outline = rect >= 0 ? graphics.splice(rect, 1)[0]! : undefined;
    const layers = (stack?.inputs.layers ?? []) as { name: string; role?: string; thickness?: number }[];
    // Core and copper say a two-layer cross-section, exactly as the SDK and the placement panel make it.
    const simple =
      stack && stack.id === "stack" && stack.label === "Cross-section" && stack.inputs.id === "stack" && stack.inputs.domain === "pcb" && stack.inputs.units === "mm" && stack.inputs.process === undefined &&
      canonical(layers.map((l) => [l.name, l.role])) === canonical([["F.Cu", "conductor"], ["core", "dielectric"], ["B.Cu", "conductor"]]) &&
      layers.every((l) => Object.keys(l).every((k) => ["name", "role", "thickness"].includes(k))) &&
      layers[0]!.thickness === layers[2]!.thickness;
    const copper = simple ? layers[0]!.thickness : undefined, core = simple ? layers[1]!.thickness : undefined;
    board = {
      width: outline ? Math.abs((outline.points as { x: number }[])[1]!.x) : NaN,
      height: outline ? Math.abs((outline.points as { y: number }[])[1]!.y) : NaN,
      ...(core !== undefined && copper !== undefined ? { core, copper } : {}),
    };
    const { layers: table, thicknessMm, version, generator, foreign, surfaceMount, constraints, boardArtwork: _a, stack: _s, ...rest } = boardNode.inputs as Record<string, unknown>;
    const derived = core !== undefined && copper !== undefined ? core + 2 * copper : undefined;
    facts = {
      layers: table ?? null,
      thickness: typeof thicknessMm === "number" && (derived === undefined || !near(thicknessMm, derived)) ? thicknessMm : null,
      stack: stack && !simple ? { label: stack.label ?? "", inputs: stack.inputs } : null,
      version: typeof version === "number" ? version : null,
      generator: typeof generator === "string" ? generator : null,
      kicad: Array.isArray(foreign) && foreign.length ? formsText(foreign as SNode[]) : null,
      graphics: drawingsOf(graphics, "graphic"),
      texts: drawingsOf(art?.texts, "text"),
      dimensions: drawingsOf(art?.dimensions, "dimension"),
      surface: surfaceMount ?? null,
      constraints: constraintsOf(constraints),
      rest: Object.keys(rest).filter((k) => rest[k] !== undefined).sort(),
    };
  }
  const parts = readParts(graph);
  const components = new Map<string, Component>();
  for (const part of parts) {
    const p = part.params;
    if (p.powerSymbol || (p.footprint === undefined && p.placement === undefined)) continue;
    // A footprint is compared in the frame it is drawn in: a part on the bottom is its footprint's flipped, so a part
    // turned over is the same footprint (`layer="bottom"`), not an edit of its library file nor a new place for its
    // reference text.
    const lib = p.placement?.side === "bottom" ? mirroredFootprint(p) : p;
    components.set(p.ref, {
      ref: p.ref,
      part,
      ...(p.footprint !== undefined ? { footprint: p.footprint } : {}),
      ...(p.footprintLibrary
        ? { library: p.footprintLibrary, ...footprintIdentity(part) }
        : {}),
      ...(p.uuid !== undefined ? { uuid: p.uuid } : {}),
      ...(p.locked ? { locked: true } : {}),
      ...(p.placement ? { placement: p.placement } : {}),
      // Where its texts sit is the part's, on a land pattern of the editor's too: the silkscreen pass moves a text and
      // the move must reach the code, or the file puts the text back over copper.
      ...(fieldAtOf(lib, "reference") ? { refAt: fieldAtOf(lib, "reference") } : {}),
      ...(fieldAtOf(lib, "value") ? { valueAt: fieldAtOf(lib, "value") } : {}),
      ...refRotOf(lib),
      ...(p.surfaceMount ? { chart: p.surfaceMount.chart } : {}),
      ...(p.foreign?.some((f) => INSTANCE_FORMS.has(formHead(f))) ? { instance: formsText(p.foreign.filter((f) => INSTANCE_FORMS.has(formHead(f)))) } : {}),
    });
  }
  const numberOf = (ref: string, socket: string) => parts.find((p) => p.params.ref === ref)?.params.pins.find((x) => x.id === socket)?.number ?? socket;
  /** A pad's atom key: its number, and for a further pad of a pin (a tab) its socket too, so the two are two pads. */
  const padKey = (ref: string, socket: string) => {
    const pins = parts.find((p) => p.params.ref === ref)?.params.pins ?? [];
    const pin = pins.find((x) => x.id === socket);
    return pin ? padName(pins, pin) : socket;
  };

  const segments = new Map<string, Segment>();
  const runs = new Map<string, { layer: string; widthMm: number }>();
  const vias = new Map<string, Via>();
  const shapes = new Map<string, Shape>();
  const extras = new Map<string, Extras>();
  const other = new Map<string, GraphNode>();
  const masksNode = Object.values(graph.nodes).find((n) => n.type === MASKS_NODE_TYPE);
  const masks = masksNode ? { id: masksNode.id, label: masksNode.label ?? "", inputs: masksNode.inputs } : null;
  /** conductor id → its run's points' atoms, or its via atom. */
  const runAtoms = new Map<string, { atoms: string[]; ids: (string | undefined)[] }>();
  const viaAtom = new Map<string, string>();
  const unique = (map: Map<string, unknown>, key: string) => {
    let k = key;
    for (let n = 2; map.has(k); n++) k = `${key}#${n}`;
    return k;
  };
  const netOf = new Map<string, string>();
  for (const node of Object.values(graph.nodes)) if (node.type === NET_NODE_TYPE) for (const b of wiresInto(node, COPPER_PORT)) netOf.set(b.node, (node.label ?? "").trim());
  const conductors = readConductors(graph);
  // A run on the board's surface is in its unfolded charts: `surface` says the board's domain, and nothing else.
  const surfaceDomain = canonical((facts?.surface as { domain?: unknown } | null)?.domain ?? null);
  const onSurface = (mount: unknown) => {
    const m = mount as { kind?: unknown; domain?: unknown } | null | undefined;
    return !!m && m.kind === "unwrap" && Object.keys(m).length === 2 && canonical(m.domain) === surfaceDomain;
  };
  for (const c of conductors) {
    const p = c.params as EdaConductor & { mount?: unknown };
    const surface = p.kind === "run" && "mount" in p && !!p.mount && onSurface(p.mount);
    const ex: Extras = {
      ...(p.uuid !== undefined ? { uuid: p.uuid } : {}),
      ...(netOf.has(c.node.id) ? { net: netOf.get(c.node.id) } : p.net !== undefined ? { net: p.net } : {}),
      ...(p.foreign?.length || (p.kind === "via" && p.micro) ? { kicad: formsText([...(p.kind === "via" && p.micro ? [MICRO] : []), ...(p.foreign ?? [])]) } : {}),
      ...(p.kind === "run" && p.segmentUuids ? { segmentUuids: p.segmentUuids } : {}),
      ...(p.kind === "via" && p.pads?.length ? { pads: p.pads.map((x) => `.${x.ref} > .pin${numberOf(x.ref, x.pin)}`) } : {}),
      ...(surface ? { surface: true as const } : {}),
      ...(p.kind === "run" && p.rule !== "any" ? { rule: p.rule } : {}),
    };
    if (Object.keys(ex).length) extras.set(c.node.id, ex);
    if ("mount" in p && p.mount && !surface) other.set(c.node.id, c.node);
    else if (p.kind === "run") {
      const atoms: string[] = [];
      runs.set(c.node.id, { layer: p.layer, widthMm: p.widthMm });
      for (let i = 1; i < p.points.length; i++) {
        const a = p.points[i - 1]!, b = p.points[i]!;
        const [lo, hi] = [at(a), at(b)].sort();
        const key = unique(segments, `seg|${p.layer}|${r(p.widthMm)}|${lo}|${hi}`);
        segments.set(key, { key, conductor: c.node.id, index: i - 1, points: [a, b] });
        if (i === 1) atoms.push(endAtom(key, a));
        atoms.push(endAtom(key, b));
      }
      runAtoms.set(c.node.id, { atoms, ids: p.points.map((x) => x.id) });
    } else if (p.kind === "via") {
      const key = unique(vias, `via|${at(p.points[0])}|${r(p.drillMm)}|${r(p.padDiameterMm)}|${[...p.layers].sort().join("+")}`);
      vias.set(key, { key, conductor: c.node.id, at: p.points[0], drill: p.drillMm, diameter: p.padDiameterMm, layers: p.layers });
      viaAtom.set(c.node.id, `via:${key}`);
    } else if (p.kind === "arc" || p.kind === "pour") {
      const layers = p.kind === "arc" ? [p.layer] : p.layers;
      const key = unique(shapes, `${p.kind}|${layers.join("+")}|${p.kind === "arc" ? r(p.widthMm) : ""}|${p.points.map(at).join(";")}`);
      shapes.set(key, { key, conductor: c.node.id, kind: p.kind, points: p.points, layers, ...(p.kind === "arc" ? { widthMm: p.widthMm } : {}) });
      runAtoms.set(c.node.id, { atoms: p.points.map((_, i) => shapeAtom(key, i)), ids: p.points.map((x) => (x as { id?: string }).id) });
    } else other.set(c.node.id, c.node);
  }
  const codes = new Map<string, { code: number; node: GraphNode }>();
  for (const node of Object.values(graph.nodes))
    if (node.type === NET_NODE_TYPE && typeof node.inputs.code === "number" && boardNode) codes.set((node.label ?? "").trim(), { code: node.inputs.code, node });

  const parent = new Map<string, string>();
  const find = (k: string): string => {
    if (!parent.has(k)) parent.set(k, k);
    let x = k;
    while (parent.get(x) !== x) x = parent.get(x)!;
    parent.set(k, x);
    return x;
  };
  const union = (a: string, b: string) => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra > rb ? ra : rb, ra > rb ? rb : ra);
  };
  // A run's interior point is one point of two segments: its atom is the later segment's start.
  const byConductor = new Map<string, Segment[]>();
  for (const s of segments.values()) byConductor.set(s.conductor, [...(byConductor.get(s.conductor) ?? []), s]);
  for (const [, segs] of byConductor) {
    segs.sort((a, b) => a.index - b.index);
    for (let i = 1; i < segs.length; i++) union(endAtom(segs[i - 1]!.key, segs[i - 1]!.points[1]), endAtom(segs[i]!.key, segs[i]!.points[0]));
  }
  for (const run of runAtoms.values()) for (const a of run.atoms) find(a);
  const pointAtom = (conductor: string, point: number): string | null => runAtoms.get(conductor)?.atoms[point] ?? null;
  for (const c of conductors) {
    const p = c.params as EdaConductor;
    if (p.kind === "via" || !("terminals" in p)) continue;
    for (const t of p.terminals ?? []) {
      const self = pointAtom(c.node.id, t.point);
      if (!self) continue;
      if ("ref" in t) union(self, padAtom(t.ref, padKey(t.ref, t.pin)));
      else if ("via" in t) {
        const v = viaAtom.get(t.via);
        if (v) union(self, v);
      } else if ("run" in t) {
        const target = runAtoms.get(t.run);
        const index = target ? target.ids.indexOf(t.runPoint) : -1;
        const other = index >= 0 ? target!.atoms[index] : null;
        if (other) union(self, other);
      }
    }
  }
  const groups = new Map<string, string[]>();
  for (const k of parent.keys()) groups.set(find(k), [...(groups.get(find(k)) ?? []), k]);
  const joints = [...groups.values()].filter((g) => g.length > 1).map((g) => g.sort()).sort((a, b) => a[0]!.localeCompare(b[0]!));
  return { board, facts, masks, components, segments, runs, vias, shapes, extras, codes, other, cluster: find, pointAtom, joints };
}

/** A conductor's geometry, as one key: its segments, its barrel, or its shape. */
function geometryOf(m: BoardMeaning): Map<string, string> {
  const out = new Map<string, string[]>();
  for (const s of m.segments.values()) out.set(s.conductor, [...(out.get(s.conductor) ?? []), s.key]);
  for (const v of m.vias.values()) out.set(v.conductor, [v.key]);
  for (const s of m.shapes.values()) out.set(s.conductor, [s.key]);
  return new Map([...out].map(([id, keys]) => [id, keys.sort().join("+")]));
}

/** What a board means, as one comparable value (the round trip's invariant: a written file declares the edited board). */
export function boardMeaningKey(graph: OpGraph): string {
  const m = boardMeaning(graph);
  const geometry = geometryOf(m);
  return canonical({
    board: m.board && [r(m.board.width), r(m.board.height), m.board.core ?? null, m.board.copper ?? null],
    facts: m.facts && {
      ...m.facts,
      graphics: m.facts.graphics.map((d) => canonical(d.props)).sort(),
      texts: m.facts.texts.map((d) => canonical(d.props)).sort(),
      dimensions: m.facts.dimensions.map((d) => canonical(d.props)).sort(),
      constraints: m.facts.constraints.map((d) => canonical([d.tag, d.props])).sort(),
    },
    components: [...m.components.values()]
      .map((c) => [
        c.ref,
        c.footprint ?? null,
        ...(c.library ? [c.library, c.pads, c.body] : []),
        c.uuid ?? null,
        c.locked ?? false,
        c.instance ?? null,
        c.placement ? [r(c.placement.x), r(c.placement.y), rot(c.placement.rot), c.placement.side] : null,
        c.chart ?? null,
      ])
      .sort(),
    segments: [...m.segments.keys()].sort(),
    vias: [...m.vias.keys()].sort(),
    shapes: [...m.shapes.keys()].sort(),
    // A conductor's extras by its geometry. Copper drawn over itself (one leg laid there and back) has one geometry
    // twice, told apart only by the order it is read in (`#2`): which of the two holds which uuid means nothing.
    extras: [...m.extras].map(([id, ex]) => [(geometry.get(id) ?? id).replace(/#\d+(?=\+|$)/g, ""), canonical(ex)]).sort(),
    codes: [...m.codes].map(([name, c]) => [name, c.code]).sort(),
    masks: m.masks && [m.masks.id, m.masks.label, canonical(m.masks.inputs)],
    other: [...m.other.values()].map((n) => canonical(n.inputs)).sort(),
    // So too a joint's: two runs that begin with one leg (a router's two branches from one pad's stub) hold its two
    // copies in the order they are read, and a file read back may hold the runs in the other order (the hub, 2026-11-13).
    joints: m.joints.map((j) => j.map((a) => (a.startsWith("end:") ? a.replace(/#\d+(?=@)/, "") : a)).sort()).sort((a, b) => a.join(" ").localeCompare(b.join(" "))),
  });
}
const rot = (v: number) => ((Math.round(v * 1000) / 1000) % 360 + 360) % 360;

/**
 * The evaluated circuit with the conductor ids of the edited one where both are the same copper, so the views keep
 * their selection when the file's run replaces an edit.
 */
export function adoptBoardIds(evaluated: OpGraph, edited: OpGraph): OpGraph {
  const runKey = (g: OpGraph) => {
    const geometry = geometryOf(boardMeaning(g));
    const by = new Map<string, string>();
    for (const c of readConductors(g)) by.set(geometry.get(c.node.id) ?? `id:${c.node.id}`, c.node.id);
    return by;
  };
  const before = runKey(edited);
  const rename = new Map<string, string>();
  for (const [key, id] of runKey(evaluated)) {
    const twin = before.get(key);
    if (twin && twin !== id) rename.set(id, twin);
  }
  if (!rename.size) return evaluated;
  const taken = new Set(Object.keys(evaluated.nodes).filter((id) => !rename.has(id)));
  for (const [from, to] of [...rename]) if (taken.has(to)) rename.delete(from);
  const id = (x: string) => rename.get(x) ?? x;
  const nodes: OpGraph["nodes"] = {};
  for (const node of Object.values(evaluated.nodes)) {
    let inputs = node.inputs;
    if (node.type === CONDUCTOR_NODE_TYPE && Array.isArray(node.inputs.terminals))
      inputs = {
        ...node.inputs,
        terminals: (node.inputs.terminals as Record<string, unknown>[]).map((t) =>
          "run" in t ? { ...t, run: id(String(t.run)) } : "via" in t ? { ...t, via: id(String(t.via)) } : t,
        ),
      };
    if (node.type === NET_NODE_TYPE)
      inputs = Object.fromEntries(
        Object.entries(inputs).map(([k, v]) => {
          const w = v as { wire?: PortBinding };
          return [k, k.startsWith(`${COPPER_PORT}.`) && w?.wire ? { ...w, wire: { ...w.wire, node: id(w.wire.node) } } : v];
        }),
      );
    nodes[id(node.id)] = { ...node, id: id(node.id), inputs };
  }
  return { ...evaluated, nodes };
}

// ── Writing the difference back ────────────────────────────────────────────────────────────────────────────

/**
 * The file's text with the edit `before` → `after` written into it, or why it cannot be. `before` is the circuit as
 * the file's text declared it (its board nodes' `meta.source` name elements of `text`); `after` is the circuit after
 * the edit. `schematic` is the schematic's path as the file names it, and `name` titles a file that was empty.
 */
export function writeBackBoard(text: string, before: OpGraph, after: OpGraph, opts: BoardWriteOptions): WriteBack {
  return writeBack(() => write(text, before, after, opts));
}
export interface BoardWriteOptions {
  schematic: string;
  name: string;
  /** The board file's language (`tsx` when not given). */
  language?: SourceLanguage;
  /** A Python or Rust board's run's map (the joined graph's meta is the schematic's). */
  map?: unknown;
}

/** One copper element of the file as it will be after the edit: the element it is (or the text of a new one). */
interface CopperElement {
  kind: "trace" | "arc" | "via" | "pour";
  el: SourceElement | null;
  /** A new element's attributes, in order (written when the element is made). */
  attrs?: [string, unknown][];
  /** Its points' atoms (a trace, an arc, a pour), or its barrel's atom (a via). */
  atoms: string[];
  name: string | null;
  /** What each point lands on as the file says it now (atom), by point index. */
  declared: Map<number, string | null>;
  /** What the writer decides each point lands on. */
  want: Map<number, string | null>;
  /** The conductor whose extras it carries (a chain of runs with none carries none). */
  conductor: string | null;
  /**
   * A new trace that holds only some legs of its run (the run is cut where a branch joins its middle): their indices.
   * Each leg's exchange uuid goes with its leg, so no two traces name one leg.
   */
  legs?: number[];
}

/** The attributes an element writes for what a conductor carries besides its geometry. */
const extraAttrs = (ex: Extras | undefined, kind: CopperElement["kind"]): [string, unknown][] => [
  ...(kind === "via" && ex?.pads ? ([["pads", ex.pads]] as [string, unknown][]) : []),
  ...(ex?.net !== undefined ? ([["net", ex.net]] as [string, unknown][]) : []),
  ...(ex?.uuid !== undefined ? ([["uuid", ex.uuid]] as [string, unknown][]) : []),
  ...(kind === "trace" && ex?.segmentUuids ? ([["segmentUuids", ex.segmentUuids]] as [string, unknown][]) : []),
  ...(kind === "trace" && ex?.surface ? ([["surface", true]] as [string, unknown][]) : []),
  ...(kind === "trace" && ex?.rule ? ([["rule", ex.rule]] as [string, unknown][]) : []),
  ...(ex?.kicad !== undefined ? ([["kicad", ex.kicad]] as [string, unknown][]) : []),
];
/** A run's extras as a trace that holds only the legs `legs` of it carries them: the uuids of those legs alone. */
const legsOf = (ex: Extras | undefined, legs: number[] | undefined): Extras | undefined =>
  ex?.segmentUuids && legs ? { ...ex, segmentUuids: legs.map((i) => ex.segmentUuids![i]!) } : ex;
const EXTRA_PROPS = ["pads", "net", "uuid", "segmentUuids", "surface", "rule", "kicad"];

function write(text: string, before: OpGraph, after: OpGraph, opts: BoardWriteOptions): string {
  const was = boardMeaning(before);
  const now = boardMeaning(after);
  const language = opts.language ?? "tsx";
  // The checks (where the run saw it, run once, a literal, no spread) and the text edits are the shared write-back's.
  const e = new SourceEdits(text, { language, map: opts.map ?? before.meta?.sourceMap, signatures: SIGNATURES.pcb, module: "pcb" });
  const f: CodeSource = e.file;
  const elements = f.elements;
  const elementOf = (node: GraphNode, what: string, source = node.meta?.source as ElementSource | undefined) => e.element(source, what, node.id);
  const writeProp = (el: SourceElement, what: string, prop: string, value: unknown, node?: string) => e.setAttr(el, what, prop, value, node);
  const remove = (el: SourceElement, what: string) => e.removeElement(el, what);

  for (const [id, node] of now.other) {
    if (was.other.has(id) && canonical(was.other.get(id)!.inputs) === canonical(node.inputs)) continue;
    throw new Refusal("copper mounted on faces other than the board's surface is not written into code yet", id);
  }
  for (const [id] of was.other) if (!now.other.has(id)) throw new Refusal("removing copper the file cannot say is not written into code yet", id);

  // The root: the element every board fact is a child of.
  const root = elements.find((e) => e.parent === null && e.tag === "board") ?? null;
  if (!root && text.trim()) throw new Refusal("the file has no <board schematic=…> to write the board into");
  const rootAttrs: [string, unknown][] = [["schematic", opts.schematic]];
  /** New elements by kind, written in this order, each after the last element of its kind. */
  const added: Record<"stack" | "masks" | "kicad" | "drawing" | "net" | "constraint" | "component" | "copper", NewElement[]> = { stack: [], masks: [], kicad: [], drawing: [], net: [], constraint: [], component: [], copper: [] };

  // ── the board ──
  const nb = now.facts, wb = was.facts;
  if (now.board && nb) {
    if (nb.rest.length) throw new Refusal(`a board with ${nb.rest.join(", ")} is not written into code yet`, "board");
    const b = now.board;
    const rect = Number.isFinite(b.width) && Number.isFinite(b.height);
    const shape: [string, unknown][] = [
      ...(rect ? ([["width", b.width], ["height", b.height]] as [string, unknown][]) : []),
      ...(b.core !== undefined ? ([["core", b.core], ["copper", b.copper]] as [string, unknown][]) : []),
      ...(nb.thickness !== null ? ([["thickness", nb.thickness]] as [string, unknown][]) : []),
      ...(layersAttr(b, nb) !== undefined ? ([["layers", nb.layers]] as [string, unknown][]) : []),
      ...(nb.surface !== null ? ([["surface", nb.surface]] as [string, unknown][]) : []),
    ];
    if (!root) rootAttrs.push(...shape);
    else {
      const old = was.board;
      const oldRect = !!old && Number.isFinite(old.width) && Number.isFinite(old.height);
      if (rect !== oldRect && (rect || oldRect)) {
        if (rect) for (const [k, v] of [["width", b.width], ["height", b.height]] as const) writeProp(root, "the board", k, v);
        else for (const k of ["width", "height"]) writeProp(root, "the board", k, undefined);
      } else if (rect && old && (!near(old.width, b.width) || !near(old.height, b.height))) {
        writeProp(root, "the board", "width", b.width);
        writeProp(root, "the board", "height", b.height);
      }
      if (canonical([b.core ?? null, b.copper ?? null]) !== canonical([old?.core ?? null, old?.copper ?? null])) {
        writeProp(root, "the board", "core", b.core);
        writeProp(root, "the board", "copper", b.copper);
      }
      if (canonical(nb.thickness) !== canonical(wb?.thickness ?? null)) writeProp(root, "the board", "thickness", nb.thickness ?? undefined);
      if (canonical(layersAttr(b, nb) ?? null) !== canonical(layersAttr(old, wb) ?? null)) writeProp(root, "the board", "layers", layersAttr(b, nb));
      if (canonical(nb.surface) !== canonical(wb?.surface ?? null)) writeProp(root, "the board", "surface", nb.surface ?? undefined);
    }
  } else if (was.board && !now.board) throw new Refusal("removing the board is not written into code yet; delete the <board>'s width and height in the code");

  /** A record element: its attributes now, its attributes as the file says them, and its element. */
  const record = (tag: string, list: NewElement[], el: SourceElement | null, what: string, now: [string, unknown][] | null, then: [string, unknown][] | null, node?: string) => {
    if (!now) {
      if (el) remove(el, what);
      return;
    }
    if (!el) {
      list.push({ tag, props: now });
      return;
    }
    const a = new Map(now), b = new Map(then ?? []);
    for (const k of new Set([...a.keys(), ...b.keys()])) if (canonical(a.get(k) ?? null) !== canonical(b.get(k) ?? null)) writeProp(el, what, k, a.get(k), node);
  };
  const boardNode = Object.values(before.nodes).find((n) => n.type === BOARD_NODE_TYPE);
  const factEl = (key: string, what: string) => {
    const src = (boardNode?.meta?.sources as Record<string, ElementSource> | undefined)?.[key];
    return src ? e.element(src, what, "board") : null;
  };
  // The cross-section, when it is more than core and copper.
  const stackNode = (g: OpGraph) => Object.values(g.nodes).find((n) => n.type === STACK_NODE_TYPE);
  const stackProps = (s: BoardFacts["stack"]): [string, unknown][] | null =>
    s && [
      ["name", s.inputs.id],
      ...(s.label !== "Cross-section" ? ([["label", s.label]] as [string, unknown][]) : []),
      ...(s.inputs.domain !== "pcb" ? ([["domain", s.inputs.domain]] as [string, unknown][]) : []),
      ...(s.inputs.units !== "mm" ? ([["units", s.inputs.units]] as [string, unknown][]) : []),
      ...(s.inputs.process !== undefined ? ([["process", s.inputs.process]] as [string, unknown][]) : []),
      ["layers", s.inputs.layers],
      ...(s.inputs.overallThickness !== undefined ? ([["overallThickness", s.inputs.overallThickness]] as [string, unknown][]) : []),
    ];
  if (canonical(nb?.stack ?? null) !== canonical(wb?.stack ?? null)) {
    const node = wb?.stack ? stackNode(before) : undefined;
    for (const k of Object.keys(nb?.stack?.inputs ?? {})) if (!["id", "domain", "units", "process", "layers", "overallThickness"].includes(k)) throw new Refusal(`a cross-section with ${k} is not written into code yet`, "stack");
    record("stack", added.stack, node ? elementOf(node, "the cross-section") : null, "the cross-section", stackProps(nb?.stack ?? null), stackProps(wb?.stack ?? null), node?.id);
  }
  // The IC mask layout, when the circuit has one.
  const masksProps = (m: BoardMeaning["masks"]): [string, unknown][] | null =>
    m && [
      ...(m.id !== "masks" ? ([["name", m.id]] as [string, unknown][]) : []),
      ...(m.label !== (typeof m.inputs.libName === "string" ? m.inputs.libName : "Masks") ? ([["label", m.label]] as [string, unknown][]) : []),
      ...(m.inputs.libName !== undefined ? ([["libName", m.inputs.libName]] as [string, unknown][]) : []),
      ["unitUmPerDb", m.inputs.unitUmPerDb],
      ["polygons", m.inputs.polygons],
    ];
  if (canonical(now.masks ?? null) !== canonical(was.masks ?? null)) {
    const node = was.masks ? Object.values(before.nodes).find((n) => n.type === MASKS_NODE_TYPE) : undefined;
    for (const k of Object.keys(now.masks?.inputs ?? {})) if (!["polygons", "libName", "unitUmPerDb"].includes(k)) throw new Refusal(`a mask layout with ${k} is not written into code yet`, "masks");
    record("masks", added.masks, node ? elementOf(node, "the mask layout") : null, "the mask layout", masksProps(now.masks), masksProps(was.masks), node?.id);
  }
  const kicadProps = (x: BoardFacts | null): [string, unknown][] | null =>
    x && (x.version !== null || x.generator !== null || x.kicad !== null)
      ? [...(x.version !== null ? ([["version", x.version]] as [string, unknown][]) : []), ...(x.generator !== null ? ([["generator", x.generator]] as [string, unknown][]) : []), ...(x.kicad !== null ? ([["forms", x.kicad]] as [string, unknown][]) : [])]
      : null;
  if (canonical(kicadProps(nb)) !== canonical(kicadProps(wb))) record("kicad", added.kicad, kicadProps(wb) ? factEl("kicad", "the board's KiCad forms") : null, "the board's KiCad forms", kicadProps(nb), kicadProps(wb));
  // Drawings, matched by id (else by what they are).
  for (const kind of ["graphic", "text", "dimension"] as const) {
    const list = (x: BoardFacts | null) => (x ? x[`${kind}s`] : []);
    const then = new Map(list(wb).map((d) => [d.key, d]));
    const fresh = new Map(list(nb).map((d) => [d.key, d]));
    for (const [key, d] of then) {
      const n = fresh.get(key);
      if (n && canonical(n.props) === canonical(d.props)) continue;
      record(kind, added.drawing, factEl(`${kind}s.${d.index}`, `the board ${kind}`), `the board ${kind}`, n?.props ?? null, d.props);
    }
    for (const [key, d] of fresh) if (!then.has(key)) added.drawing.push({ tag: kind, props: d.props });
  }
  // The layout's constraints, matched by tag and name.
  {
    const then = new Map((wb?.constraints ?? []).map((d) => [d.key, d]));
    const fresh = new Map((nb?.constraints ?? []).map((d) => [d.key, d]));
    for (const [key, d] of then) {
      const n = fresh.get(key);
      if (n && canonical(n.props) === canonical(d.props)) continue;
      const name = d.props.find(([k]) => k === "name")?.[1];
      const what = `the <${d.tag}>${typeof name === "string" ? ` ${name}` : ""}`;
      record(d.tag, added.constraint, factEl(`constraints.${d.index}`, what), what, n?.props ?? null, d.props);
    }
    for (const [key, d] of fresh) if (!then.has(key)) added.constraint.push({ tag: d.tag, props: d.props });
  }
  // Net codes.
  for (const name of new Set([...was.codes.keys(), ...now.codes.keys()])) {
    const a = now.codes.get(name), b = was.codes.get(name);
    if (a && b && a.code === b.code) continue;
    const src = b?.node.meta?.[BOARD_SOURCE] as ElementSource | undefined;
    if (b && !src) throw new Refusal(`net ${name}'s code is not one the file says`, b.node.id);
    record("net", added.net, b ? e.element(src, `net ${name}'s code`, b.node.id) : null, `net ${name}'s code`, a ? [["name", name], ["code", a.code]] : null, b ? [["name", name], ["code", b.code]] : null);
  }

  // ── components ──
  /** The attributes that say a component's footprint: one of the editor's land patterns, or a library's by ref. */
  const footprintOf = (c: Component): [string, unknown][] => {
    if (c.library) return [["footprint", c.footprint], ["library", c.library]];
    // A footprint named only: no pads on the board, no place.
    if (c.footprint && !c.placement && !c.part.params.pins.some((p) => p.pad) && /^[^:]+:[^:/]+$/.test(c.footprint)) return [["footprint", c.footprint]];
    const choice = c.footprint?.replace(/^Authored:/, "");
    if (!c.footprint?.startsWith("Authored:") || !(FOOTPRINTS as readonly string[]).includes(choice!))
      throw new Refusal(
        `${c.ref}'s footprint ${c.footprint ?? "(none)"} is from a library that is not a folder in the drive; a board in code names one of ` +
          `the editor's land patterns (${FOOTPRINTS.join(", ")}) or a library footprint in a .pretty folder by its path. Open the footprint from the drive`,
        c.part.node.id,
      );
    return [["footprint", choice!]];
  };
  const placementAttrs = (p: Component["placement"]): [string, unknown][] =>
    p ? [["pcbX", p.x], ["pcbY", p.y], ...(rot(p.rot) ? ([["pcbRotation", rot(p.rot)]] as [string, unknown][]) : []), ...(p.side === "bottom" ? ([["layer", "bottom"]] as [string, unknown][]) : [])] : [];
  for (const [ref, b] of was.components) {
    const a = now.components.get(ref);
    const source = b.part.node.meta?.[BOARD_SOURCE] as ElementSource | undefined;
    if (!a || a.footprint === undefined) {
      remove(elementOf(b.part.node, ref, source), ref);
      continue;
    }
    const el = elementOf(b.part.node, ref, source);
    // A library footprint's pads, artwork, attributes and forms are its library file's; this file names it.
    if (a.library && a.footprint === b.footprint && a.library === b.library && (a.pads !== b.pads || a.body !== b.body))
      throw new Refusal(`${ref}'s footprint is ${footprintFile(a.library, a.footprint!)}; its pads and properties are written there. Edit that file`, b.part.node.id);
    if (a.footprint !== b.footprint || a.library !== b.library || a.pads !== b.pads || a.body !== b.body) {
      const attrs = footprintOf(a);
      for (const [k, v] of attrs) writeProp(el, ref, k, v, b.part.node.id);
      if (!a.library && b.library) writeProp(el, ref, "library", undefined, b.part.node.id);
    }
    const pa = a.placement, pb = b.placement;
    if (!pa && pb) for (const prop of ["pcbX", "pcbY", "pcbRotation", "layer", "refAt", "valueAt", "refRot"]) writeProp(el, ref, prop, undefined, b.part.node.id);
    else if (pa) {
      if (!pb || !near(pa.x, pb.x)) writeProp(el, ref, "pcbX", pa.x, b.part.node.id);
      if (!pb || !near(pa.y, pb.y)) writeProp(el, ref, "pcbY", pa.y, b.part.node.id);
      if (rot(pa.rot) !== rot(pb?.rot ?? 0)) writeProp(el, ref, "pcbRotation", rot(pa.rot), b.part.node.id);
      if (pa.side !== (pb?.side ?? "top")) writeProp(el, ref, "layer", pa.side, b.part.node.id);
    }
    if (a.chart !== b.chart) writeProp(el, ref, "chart", a.chart, b.part.node.id);
    for (const prop of ["refAt", "valueAt"] as const) {
      const mine = a[prop], was = b[prop];
      // The code admits a text position only on a placed part (refAt needs pcbX and pcbY).
      if (mine && pa && (!was || !near(mine[0], was[0]) || !near(mine[1], was[1]))) writeProp(el, ref, prop, mine, b.part.node.id);
    }
    if (pa && (a.refRot ?? 0) !== (b.refRot ?? 0)) writeProp(el, ref, "refRot", a.refRot, b.part.node.id);
    if (a.uuid !== b.uuid) writeProp(el, ref, "uuid", a.uuid, b.part.node.id);
    if ((a.locked ?? false) !== (b.locked ?? false)) writeProp(el, ref, "locked", a.locked ? true : undefined, b.part.node.id);
    if (a.instance !== b.instance) writeProp(el, ref, "kicad", a.instance, b.part.node.id);
  }
  for (const [ref, a] of now.components) {
    if (was.components.has(ref) || a.footprint === undefined) continue;
    added.component.push({
      tag: "component",
      props: [["name", ref], ...footprintOf(a), ...placementAttrs(a.placement), ...(a.placement && a.refAt ? ([["refAt", a.refAt]] as [string, unknown][]) : []), ...(a.placement && a.valueAt ? ([["valueAt", a.valueAt]] as [string, unknown][]) : []), ...(a.placement && a.refRot ? ([["refRot", a.refRot]] as [string, unknown][]) : []), ...(a.chart !== undefined ? ([["chart", a.chart]] as [string, unknown][]) : []), ...(a.uuid !== undefined ? ([["uuid", a.uuid]] as [string, unknown][]) : []), ...(a.locked ? ([["locked", true]] as [string, unknown][]) : []), ...(a.instance !== undefined ? ([["kicad", a.instance]] as [string, unknown][]) : [])],
    });
  }

  // ── copper ──
  // Each element of the file that declared copper, with the segments, the via or the shape it declared.
  const copper: CopperElement[] = [];
  const byElement = new Map<number, { node: GraphNode; segments: Segment[]; via: Via | null; shape: Shape | null }>();
  const segsOf = (m: BoardMeaning) => {
    const out = new Map<string, Segment[]>();
    for (const s of m.segments.values()) out.set(s.conductor, [...(out.get(s.conductor) ?? []), s]);
    for (const list of out.values()) list.sort((a, b) => a.index - b.index);
    return out;
  };
  const wasSegs = segsOf(was), nowSegs = segsOf(now);
  const viaBy = (m: BoardMeaning) => new Map([...m.vias.values()].map((v) => [v.conductor, v]));
  const shapeBy = (m: BoardMeaning) => new Map([...m.shapes.values()].map((s) => [s.conductor, s]));
  const wasVia = viaBy(was), nowVia = viaBy(now), wasShape = shapeBy(was), nowShape = shapeBy(now);
  for (const c of readConductors(before)) {
    if (was.other.has(c.node.id)) continue;
    const segs = wasSegs.get(c.node.id) ?? [];
    const via = wasVia.get(c.node.id) ?? null, shape = wasShape.get(c.node.id) ?? null;
    if (!segs.length && !via && !shape) continue;
    const what = via ? `the via at ${at(via.at)}` : shape ? `the ${shape.kind} at ${at(shape.points[0]!)}` : `the trace from ${at(segs[0]!.points[0])}`;
    const el = elementOf(c.node, what);
    byElement.set(el.index, { node: c.node, segments: segs, via, shape });
  }
  const kept = new Set<string>();
  const runOf = (id: string) => nowSegs.get(id) ?? [];
  /** What the element's points land on as the file says it, by the point's index now (a trace's last point is its end). */
  const declaredOf = (node: GraphNode, atoms: string[]) => {
    const terms = (node.inputs.terminals ?? []) as { point: number }[];
    const last = ((node.inputs.points ?? []) as unknown[]).length - 1;
    const pour = node.inputs.kind === "pour";
    const out = new Map<number, string | null>();
    for (const t of terms) {
      const index = pour ? t.point : t.point === 0 ? 0 : t.point === last ? atoms.length - 1 : -1;
      if (index >= 0 && index < atoms.length) out.set(index, otherMember(was, was.pointAtom(node.id, t.point)!, t as never, before));
    }
    return out;
  };
  /** The element keeps what its conductor carries; a change to that is written in place. */
  const keepExtras = (el: SourceElement, kind: CopperElement["kind"], id: string, what: string, own: string = id) => {
    const a = new Map(extraAttrs(now.extras.get(id), kind)), b = new Map(extraAttrs(was.extras.get(own), kind));
    for (const k of EXTRA_PROPS) if (canonical(a.get(k) ?? null) !== canonical(b.get(k) ?? null)) writeProp(el, what, k, a.get(k), id);
  };
  const keptTrace = (el: SourceElement, node: GraphNode, segs: Segment[]) => {
    for (const s of segs) kept.add(s.key);
    const atoms = [endAtom(segs[0]!.key, segs[0]!.points[0]), ...segs.map((s) => endAtom(s.key, s.points[1]))];
    // The conductor that holds this copper now: the element's own, or the copper laid where it was (a route again).
    const holder = now.segments.get(segs[0]!.key)?.conductor ?? node.id;
    copper.push({ kind: "trace", el, atoms, name: nameOf(el), declared: declaredOf(node, atoms), want: new Map(), conductor: holder });
    keepExtras(el, "trace", holder, `the trace in line ${el.line}`, node.id);
  };
  // THE SAME ELEMENT OF THE BOARD: the board view keeps a conductor's id through an edit (a moved via, a dragged
  // trace end, a leg cut from a run). Its element is rewritten in place, not removed and written again. Those come
  // first: the copper they hold now is theirs, and an element whose conductor is gone does not take it by its shape.
  // An id is the same conductor only while its identity holds: copper the router minted after ripping one up can take
  // a ripped-up conductor's id (the next free `cu_<n>`), with fresh uuids. That is new copper, not the element's own
  // edited (microfab: `layout --place none` on a laid-out board kept a ripped-up FIN3 trace's net on LEDA1's new run).
  const uuidsOf = (m: BoardMeaning, id: string) => {
    const e = m.extras.get(id);
    return [e?.uuid, ...(e?.segmentUuids ?? [])].filter((u): u is string => typeof u === "string");
  };
  const sameCopper = (id: string) => {
    const mine = uuidsOf(now, id);
    if (!mine.length) return true;
    const had = new Set(uuidsOf(was, id));
    return mine.some((u) => had.has(u));
  };
  const keptRun = (id: string) => (sameCopper(id) ? runOf(id) : []);
  const keptVia = (id: string) => (sameCopper(id) ? nowVia.get(id) : undefined);
  const keptShape = (id: string) => (sameCopper(id) ? nowShape.get(id) : undefined);
  const twinned = (id: string) => keptRun(id).length > 0 || !!keptVia(id) || !!keptShape(id);
  const order = [...byElement].sort(([, a], [, b]) => Number(twinned(b.node.id)) - Number(twinned(a.node.id)));
  for (const [index, { node, segments, via, shape }] of order) {
    const el = elements[index]!;
    if (shape) {
      const twin = keptShape(node.id) ?? (now.shapes.has(shape.key) && !kept.has(shape.key) ? now.shapes.get(shape.key)! : null);
      const what = `the ${shape.kind} in line ${el.line}`;
      if (!twin || twin.kind !== shape.kind) {
        remove(el, what);
        continue;
      }
      kept.add(twin.key);
      if (twin.key !== shape.key) {
        writeProp(el, what, "points", twin.points.map((p) => [p.x, p.y]), node.id);
        if (shape.kind === "pour" ? canonical(twin.layers) !== canonical(shape.layers) : twin.layers[0] !== shape.layers[0])
          writeProp(el, what, shape.kind === "pour" ? "layers" : "layer", shape.kind === "pour" ? twin.layers : twin.layers[0], node.id);
        if (twin.widthMm !== undefined && !near(twin.widthMm, shape.widthMm!)) writeProp(el, what, "width", twin.widthMm, node.id);
      }
      const atoms = twin.points.map((_, i) => shapeAtom(twin.key, i));
      copper.push({ kind: shape.kind, el, atoms, name: nameOf(el), declared: declaredOf(node, atoms), want: new Map(), conductor: twin.conductor });
      keepExtras(el, shape.kind, twin.conductor, what, node.id);
      continue;
    }
    if (via) {
      const twin = keptVia(node.id);
      const moved = !now.vias.has(via.key) && twin;
      const what = `the via in line ${el.line}`;
      const where = moved || via;
      if (moved) {
        if (!near(moved.at.x, via.at.x)) writeProp(el, what, "pcbX", moved.at.x, node.id);
        if (!near(moved.at.y, via.at.y)) writeProp(el, what, "pcbY", moved.at.y, node.id);
        if (!near(moved.drill, via.drill)) writeProp(el, what, "drill", moved.drill, node.id);
        if (!near(moved.diameter, via.diameter)) writeProp(el, what, "diameter", moved.diameter, node.id);
        if (!sameLayers(moved.layers, via.layers)) writeProp(el, what, "layers", sameLayers(moved.layers, ["F.Cu", "B.Cu"]) ? undefined : moved.layers, node.id);
      }
      if ((now.vias.has(via.key) && !kept.has(via.key)) || moved) {
        kept.add(where.key);
        const conductor = moved ? moved.conductor : now.vias.get(via.key)!.conductor;
        copper.push({ kind: "via", el, atoms: [`via:${where.key}`], name: nameOf(el), declared: new Map(), want: new Map(), conductor });
        keepExtras(el, "via", conductor, what, node.id);
      } else remove(el, what);
      continue;
    }
    const still = segments.filter((s) => now.segments.has(s.key) && !kept.has(s.key));
    const reshaped = keptRun(node.id);
    if (still.length === segments.length && reshaped.every((s) => segments.some((x) => x.key === s.key))) keptTrace(el, node, segments);
    else if (reshaped.length) {
      const what = `the trace in line ${el.line}`;
      const run = now.runs.get(node.id)!, had = was.runs.get(node.id)!;
      const pts = [reshaped[0]!.points[0], ...reshaped.map((s) => s.points[1])];
      writeProp(el, what, "points", pts.map((p) => [p.x, p.y]), node.id);
      if (run.layer !== had.layer) writeProp(el, what, "layer", run.layer, node.id);
      if (!near(run.widthMm, had.widthMm)) writeProp(el, what, "width", run.widthMm, node.id);
      keptTrace(el, node, reshaped);
    } else if (still.length) {
      // COPPER THAT LOST THIS ELEMENT'S CONDUCTOR: the board view drew it again, so the id it kept through an edit is
      // gone. When one conductor now holds every leg that survives (and no leg of another element's), it is this
      // element's run: its points are rewritten in place, as a leg the view moved says. Otherwise the element keeps
      // the head of its run that survives (the part that still starts where it started) where one conductor now holds
      // exactly that head; other copper drawn where the rest was is new copper, and the loop below writes it. A run
      // whose first leg is gone leaves no element to rewrite.
      const holder = now.segments.get(still[0]!.key)?.conductor;
      const runSegs = holder ? runOf(holder) : [];
      const elsewhere = new Set(
        [...byElement.values()].filter((e) => e.node.id !== node.id).flatMap((e) => e.segments.map((s) => s.key)),
      );
      const holdsRun =
        runSegs.length > 0 &&
        still.every((s) => runSegs.some((x) => x.key === s.key)) &&
        runSegs.every((s) => still.some((x) => x.key === s.key) || !elsewhere.has(s.key));
      if (holder && holdsRun) {
        const had = was.runs.get(node.id)!, nowRun = now.runs.get(holder)!;
        const what = `the trace in line ${el.line}`;
        const pts = (list: Segment[]) => [list[0]!.points[0], ...list.map((s) => s.points[1])].map((p) => [p.x, p.y]);
        if (canonical(pts(runSegs)) !== canonical(pts(segments))) writeProp(el, what, "points", pts(runSegs), node.id);
        if (nowRun.layer !== had.layer) writeProp(el, what, "layer", nowRun.layer, node.id);
        if (!near(nowRun.widthMm, had.widthMm)) writeProp(el, what, "width", nowRun.widthMm, node.id);
        keptTrace(el, node, runSegs);
        continue;
      }
      const head: Segment[] = [];
      const first = segments[0] ? now.segments.get(segments[0].key) : undefined;
      if (first) {
        const headHolder = first.conductor, run = runOf(headHolder);
        for (let i = 0; i < segments.length; i++) {
          const s = segments[i]!, where = now.segments.get(s.key);
          if (!where || where.conductor !== headHolder || run[i]?.key !== s.key) break;
          head.push(s);
        }
      }
      if (!head.length) remove(el, `the trace in line ${el.line}`);
      else {
        const had = was.runs.get(node.id)!, nowRun = now.runs.get(now.segments.get(head[0]!.key)!.conductor)!;
        const what = `the trace in line ${el.line}`;
        const pts = (list: Segment[]) => [list[0]!.points[0], ...list.map((s) => s.points[1])].map((p) => [p.x, p.y]);
        if (canonical(pts(head)) !== canonical(pts(segments))) writeProp(el, what, "points", pts(head), node.id);
        if (nowRun.layer !== had.layer) writeProp(el, what, "layer", nowRun.layer, node.id);
        if (!near(nowRun.widthMm, had.widthMm)) writeProp(el, what, "width", nowRun.widthMm, node.id);
        keptTrace(el, node, head);
      }
    } else remove(el, `the trace in line ${el.line}`);
  }

  // Each cluster of joined atoms, by its representative (computed once: a board holds thousands of segments).
  const members = new Map<string, string[]>();
  for (const a of allAtoms(now)) members.set(now.cluster(a), [...(members.get(now.cluster(a)) ?? []), a]);
  // New copper, in the order of its conductors: vias, arcs, pours, and segments chained into traces where one simply
  // continues the last and neither carries an identity of its own.
  let chain: Segment[] = [];
  const flush = () => {
    if (!chain.length) return;
    const pts = [chain[0]!.points[0], ...chain.map((s) => s.points[1])];
    const id = chain[0]!.conductor;
    const run = now.runs.get(id)!;
    const own = chain.every((s) => s.conductor === id) ? id : null;
    const legs = own && chain.length < runOf(own).length ? chain.map((s) => s.index) : undefined;
    copper.push({
      ...(legs ? { legs } : {}),
      kind: "trace",
      el: null,
      attrs: [["layer", run.layer], ["width", run.widthMm], ["points", pts.map((p) => [p.x, p.y])]],
      atoms: [endAtom(chain[0]!.key, chain[0]!.points[0]), ...chain.map((s) => endAtom(s.key, s.points[1]))],
      name: null,
      declared: new Map(),
      want: new Map(),
      conductor: own,
    });
    chain = [];
  };
  for (const c of readConductors(after)) {
    const via = nowVia.get(c.node.id), shape = nowShape.get(c.node.id);
    if (via) {
      if (kept.has(via.key)) continue;
      flush();
      copper.push({
        kind: "via",
        el: null,
        attrs: [["pcbX", via.at.x], ["pcbY", via.at.y], ["drill", via.drill], ["diameter", via.diameter], ...(sameLayers(via.layers, ["F.Cu", "B.Cu"]) ? [] : ([["layers", via.layers]] as [string, unknown][]))],
        atoms: [`via:${via.key}`],
        name: null,
        declared: new Map(),
        want: new Map(),
        conductor: c.node.id,
      });
      continue;
    }
    if (shape) {
      if (kept.has(shape.key)) continue;
      flush();
      copper.push({
        kind: shape.kind,
        el: null,
        attrs:
          shape.kind === "arc"
            ? [["layer", shape.layers[0]], ["width", shape.widthMm], ["points", shape.points.map((p) => [p.x, p.y])]]
            : [["layers", shape.layers], ["points", shape.points.map((p) => [p.x, p.y])]],
        atoms: shape.points.map((_, i) => shapeAtom(shape.key, i)),
        name: null,
        declared: new Map(),
        want: new Map(),
        conductor: c.node.id,
      });
      continue;
    }
    for (const s of runOf(c.node.id)) {
      if (kept.has(s.key)) continue;
      const prev = chain.at(-1);
      // A segment continues the chain when it starts where the last one ended and nothing else is joined there; a
      // run that carries a uuid, a net or KiCad forms is its own trace.
      const sameRun = prev?.conductor === s.conductor;
      const plain = !now.extras.has(s.conductor) && (!prev || !now.extras.has(prev.conductor));
      const [was0, is0] = prev ? [now.runs.get(prev.conductor)!, now.runs.get(s.conductor)!] : [];
      const joint =
        prev && (sameRun || plain) && at(prev.points[1]) === at(s.points[0]) && was0!.layer === is0!.layer && near(was0!.widthMm, is0!.widthMm)
          ? (members.get(now.cluster(endAtom(prev.key, prev.points[1]))) ?? [])
          : null;
      if (joint && joint.length === 2 && joint.includes(endAtom(s.key, s.points[0]))) chain.push(s);
      else {
        flush();
        chain.push(s);
      }
    }
  }
  flush();

  // ── what the ends land on ──
  // Every atom a copper element has. A trace's or an arc's point that is not its first or last is in its middle (and
  // says no terminal); every point of a pour may say one.
  const owner = new Map<string, { item: CopperElement; point: number }>();
  for (const item of copper) item.atoms.forEach((a, point) => owner.set(a, { item, point }));
  const interiorJoint = (item: CopperElement, point: number) => (item.kind === "trace" || item.kind === "arc") && point > 0 && point < item.atoms.length - 1;
  const canSay = (item: CopperElement) => item.kind !== "via";
  /** The atom a cluster's other members point at: a pad, else a via, else a trace's middle point, else the lowest end. */
  const rootOf = (cluster: string[]): string => {
    const pads = cluster.filter((a) => a.startsWith("pad:")).sort();
    if (pads.length) return pads[0]!;
    const vias = cluster.filter((a) => a.startsWith("via:")).sort();
    if (vias.length) return vias[0]!;
    const middles = cluster.filter((a) => {
      const o = owner.get(a);
      return o && interiorJoint(o.item, o.point);
    });
    if (middles.length) return middles.sort()[0]!;
    return [...cluster].sort()[0]!;
  };
  for (const cluster of members.values()) {
    if (cluster.length < 2) continue;
    const root = rootOf(cluster);
    // A middle point of a trace says nothing: anything else joined there must point at it.
    const middles = new Set(
      cluster
        .map((a) => owner.get(a))
        .filter((o): o is { item: CopperElement; point: number } => !!o && interiorJoint(o.item, o.point))
        .map((o) => o.item),
    );
    if (middles.size > 1 || (middles.size === 1 && !owner.get(root))) {
      const item = [...middles][0]!;
      throw new Refusal(
        `a point in the middle of ${item.el ? `the ${f.label(item.kind)} in line ${item.el.line}` : `a new ${item.kind}`} is joined to ${root.startsWith("pad:") ? `the pad ${root.slice(4)}` : root.startsWith("via:") ? "a via" : "another trace's middle"}; ` +
          `a trace says what its first and last points land on. Split it into two traces in the code`,
      );
    }
    for (const a of cluster) {
      if (a === root) continue;
      const o = owner.get(a);
      if (!o || !canSay(o.item) || interiorJoint(o.item, o.point)) continue;
      // A 2-point trace's two ends are different atoms; keep what the file says while it lands in this cluster.
      const declared = o.item.declared.get(o.point);
      o.item.want.set(o.point, declared && declared !== a && now.cluster(declared) === now.cluster(a) && members.has(now.cluster(declared)) ? declared : root);
    }
  }
  // Pointing within the cluster is not enough: the links must reach its root. Repoint what does not.
  for (const cluster of members.values()) {
    if (cluster.length < 2) continue;
    const root = rootOf(cluster);
    const parent = new Map<string, string>();
    const find = (k: string): string => {
      if (!parent.has(k)) parent.set(k, k);
      let x = k;
      while (parent.get(x) !== x) x = parent.get(x)!;
      return x;
    };
    const link = (a: string, b: string) => parent.set(find(a), find(b));
    for (const a of cluster) {
      const o = owner.get(a);
      if (!o || !canSay(o.item) || interiorJoint(o.item, o.point)) continue;
      const w = o.item.want.get(o.point);
      if (w) link(a, w);
    }
    // Middle points of one trace are one point: joined by the trace itself.
    for (const a of cluster) {
      const o = owner.get(a);
      if (o && interiorJoint(o.item, o.point)) link(a, root);
    }
    for (const a of cluster) {
      if (find(a) === find(root)) continue;
      const o = owner.get(a);
      if (!o || !canSay(o.item) || interiorJoint(o.item, o.point)) continue;
      o.item.want.set(o.point, root);
      link(a, root);
    }
  }

  // Names: an element an end points at must have one.
  const taken = new Set<string>([...now.components.keys(), ...copper.map((c) => c.name).filter((n): n is string => !!n)]);
  const freeName = (base: string) => {
    let n = 1;
    while (taken.has(`${base}${n}`)) n++;
    taken.add(`${base}${n}`);
    return `${base}${n}`;
  };
  const selector = (target: string): string => {
    if (target.startsWith("pad:")) {
      // A further pad is named by its number; the end's point says which pad of the number it is.
      const [ref, number] = target.slice(4).replace(/@[^.]*$/, "").split(/\.(?=[^.]*$)/) as [string, string];
      return `.${ref} > .pin${number}`;
    }
    const o = owner.get(target);
    if (!o) throw new Refusal(`an end lands on copper the file does not declare (${target})`);
    if (o.item.kind === "pour") throw new Refusal("an end lands on a pour's boundary; a pour says what its own points land on");
    if (!o.item.name) {
      o.item.name = freeName(o.item.kind === "via" ? "VIA" : o.item.kind === "arc" ? "A" : "T");
      if (o.item.el) writeProp(o.item.el, `the ${o.item.kind} in line ${o.item.el.line}`, "name", o.item.name);
    }
    if (o.item.kind === "via") return `.${o.item.name}`;
    const last = o.item.atoms.length - 1;
    return `.${o.item.name} > .${o.point === 0 ? "start" : o.point === last ? "end" : o.point}`;
  };
  /** The attributes that say what an element's points land on (`from` and `to`, or a pour's `terminals`). */
  const landing = (item: CopperElement, of: "want" | "declared"): [string, unknown][] => {
    const m = item[of];
    if (item.kind === "pour") {
      const list = [...m].filter(([, a]) => a).sort(([x], [y]) => x - y);
      return list.length ? [["terminals", list.map(([i, a]) => [i, of === "want" ? selector(a!) : a])]] : [];
    }
    const last = item.atoms.length - 1;
    const from = m.get(0), to = m.get(last);
    return [...(from ? ([["from", of === "want" ? selector(from) : from]] as [string, unknown][]) : []), ...(to ? ([["to", of === "want" ? selector(to) : to]] as [string, unknown][]) : [])];
  };
  // Selectors first (they may name elements), then each element's ends.
  const ends = copper.map((item) => ({ item, attrs: canSay(item) ? landing(item, "want") : [] }));
  for (const { item, attrs } of ends) {
    if (item.el) {
      const what = `the ${item.kind} in line ${item.el.line}`;
      if (!canSay(item)) continue;
      const changed = (point: number) => (item.want.get(point) ?? null) !== (item.declared.get(point) ?? null);
      if (item.kind === "pour") {
        if ([...new Set([...item.want.keys(), ...item.declared.keys()])].some(changed)) writeProp(item.el, what, "terminals", attrs[0]?.[1]);
      } else {
        const last = item.atoms.length - 1;
        const value = (k: string) => attrs.find(([x]) => x === k)?.[1];
        if (changed(0)) writeProp(item.el, what, "from", value("from"));
        if (changed(last)) writeProp(item.el, what, "to", value("to"));
      }
      continue;
    }
    const props: [string, unknown][] = [
      ...(item.name ? ([["name", item.name]] as [string, unknown][]) : []),
      ...item.attrs!,
      ...attrs,
      ...(item.conductor ? extraAttrs(legsOf(now.extras.get(item.conductor), item.legs), item.kind) : []),
    ];
    added.copper.push({ tag: item.kind, props });
  }

  const order2 = ["stack", "masks", "kicad", "drawing", "net", "constraint", "component", "copper"] as const;
  const news = order2.flatMap((k) => added[k]);
  if (!root) {
    const file = codeSource(language, "", { signatures: SIGNATURES.pcb, module: "pcb" });
    if ("error" in file) throw new Refusal(file.error);
    return file.file({ tag: "board", props: rootAttrs, children: news }, [`${opts.name}: a board in code. The circuit editor writes each edit to this file; edit it here as well.`]);
  }
  if (news.length) {
    const children = e.childrenOf(root);
    const lastOf = (tags: string[]) => children.filter((el) => tags.includes(el.tag)).at(-1) ?? null;
    const stack = lastOf(["stack"]);
    const masks = lastOf(["masks"]) ?? stack;
    const kicad = lastOf(["kicad"]) ?? masks;
    const drawing = lastOf(["graphic", "text", "dimension"]) ?? kicad;
    const net = lastOf(["net"]) ?? drawing;
    const constraint = lastOf([...CONSTRAINT_TAGS]) ?? net;
    const component = lastOf(["component"]) ?? constraint;
    const anchors = { stack, masks, kicad, drawing, net, constraint, component, copper: lastOf(["trace", "arc", "via", "pour"]) ?? component };
    // With nothing to follow, each kind goes in at the start, in order, before what the file has.
    for (const kind of order2) for (const n of added[kind]) e.insert(root, anchors[kind], n);
  }
  return e.text();
}

/** Every atom of a board: each pad a terminal names, each via, each end of each segment, each point of a shape. */
function allAtoms(m: BoardMeaning): string[] {
  const out = new Set<string>();
  for (const joint of m.joints) for (const a of joint) out.add(a);
  for (const s of m.segments.values()) out.add(endAtom(s.key, s.points[0])).add(endAtom(s.key, s.points[1]));
  for (const v of m.vias.values()) out.add(`via:${v.key}`);
  for (const s of m.shapes.values()) s.points.forEach((_, i) => out.add(shapeAtom(s.key, i)));
  return [...out];
}

/** The atom a terminal of the declared circuit points at (its pad, via or other run point). */
function otherMember(m: BoardMeaning, self: string, t: Record<string, unknown>, graph: OpGraph): string | null {
  if ("ref" in t) {
    const part = readParts(graph).find((p) => p.params.ref === t.ref);
    const pin = part?.params.pins.find((p) => p.id === t.pin);
    return pin ? padAtom(String(t.ref), padName(part!.params.pins, pin)) : null;
  }
  if ("via" in t) {
    const via = [...m.vias.values()].find((v) => v.conductor === t.via);
    return via ? `via:${via.key}` : null;
  }
  if ("run" in t) {
    const run = graph.nodes[String(t.run)];
    const points = (run?.inputs.points ?? []) as { id?: string }[];
    const index = points.findIndex((p) => p.id === t.runPoint);
    return index >= 0 ? m.pointAtom(String(t.run), index) : null;
  }
  return self;
}

const nameOf = (el: SourceElement) => {
  const p = el.props.find((x) => x.name === "name");
  return p?.literal && typeof p.value === "string" ? p.value : null;
};
const sameLayers = (a: string[], b: string[]) => canonical([...a].sort()) === canonical([...b].sort());
