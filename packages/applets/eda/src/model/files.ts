// THE CIRCUIT'S TWO HALVES — what the schematic says and what the board says, in memory.
//
// The engine's document is ONE op-graph (`./circuit`): parts, nets, the authored sheet, the board, its cross-section
// and its copper, all nodes of one graph, because that is what every engine in this package reads. On disk a circuit is
// code, a schematic and its board in two files (`<stem>.sch.tsx`, `<stem>.pcb.tsx`; docs/formats.md § circuits). The
// split below says which facts are whose:
//
//   the schematic   parts (what each part is and how it is drawn, and its fields: part number, maker, MPN, rating,
//                   free fields), nets, the authored sheet, attached KiCad files, SPICE bindings, the circuit's name.
//                   It stands alone: ERC, the netlist and SPICE read it.
//   the board       the board node (layers, outline, thickness), the cross-section, IC masks, every conductor (runs,
//                   arcs, vias, pours), and per part where it sits and what its footprint is (placement, footprint,
//                   pads, footprint artwork, KiCad attributes, uuid); per net its KiCad code and its copper.
//
// Splitting and joining are exact inverses (`files.test.ts`): join(split(g)) deep-equals g. A board in code is joined
// onto its schematic by `./board-code.ts`; `circuitHalf` there is this split's schematic.
//
// KiCad is an import (`importCircuitFile`) and an export (`./kicad-export.ts`); a KiCad file is never the storage.
//
// PURE: no IO. The editor and the tools hand in a reader for the files a KiCad file brings with it.

import type { GraphNode, OpGraph, PortBinding } from "@commandagi/document/graph";
import { normalizeBoardArtwork } from "./board-graphics";
import {
  BOARD_NODE_TYPE,
  CONDUCTOR_NODE_TYPE,
  COPPER_PORT,
  MASKS_NODE_TYPE,
  NET_NODE_TYPE,
  PART_TYPE_PREFIX,
  STACK_NODE_TYPE,
  schematicFieldTest,
  type EdaPad,
  type EdaPin,
} from "./circuit";
import { importLooseEdaBytes, type EdaDocument, type EdaImportOptions } from "./package";
import { looseKicadExtension } from "./kicad-import";

import { literals, variadicInputs, wiresInto, wiresOf } from "@commandagi/document/graph";
import type { SList } from "../lib/core/sexpr";
import { fieldsOf, withFields } from "../lib/model/kicad-forms";

/** Node types whose whole node belongs to the board. */
const BOARD_TYPES = new Set([BOARD_NODE_TYPE, STACK_NODE_TYPE, MASKS_NODE_TYPE, CONDUCTOR_NODE_TYPE]);
/**
 * The facts about a PART that are facts about the board: where it sits, which footprint it has and what that
 * footprint carries. Everything else a part says (reference, value, symbol, symbol artwork, pins and where they
 * are drawn, units, power-symbol flag, SPICE instances) is the circuit's and stays in the schematic.
 */
const BOARD_PART_KEYS = ["surfaceMount", "placement", "footprint", "footprintLibrary", "boardArtwork", "attr", "foreign", "uuid", "locked"] as const;

/** A part's carried forms that are its board's: its footprint's forms, without the schematic's fields. */
export function boardFormsOf(node: GraphNode): SList[] {
  const schematicField = schematicFieldTest(node);
  return (((literals(node) as { foreign?: SList[] }).foreign ?? []) as SList[]).filter((f) => !schematicField(f));
}

/** What the schematic says. */
export interface SchematicHalf {
  id: string;
  meta?: Record<string, unknown>;
  outputs?: string[];
  nodes: Record<string, GraphNode>;
}

/** The board half of one part, keyed by the part's node id in the schematic. */
export interface BoardPart {
  surfaceMount?: { chart: string };
  placement?: unknown;
  footprint?: string;
  /** The `.pretty` folder the footprint is in, relative to the circuit's file. */
  footprintLibrary?: string;
  boardArtwork?: unknown;
  attr?: string[];
  foreign?: unknown[];
  uuid?: string;
  /** KiCad's lock on the footprint. */
  locked?: boolean;
  /** Pad geometry by pin socket id. */
  pads?: Record<string, EdaPad>;
  /** The footprint's further pads of a pin (`EdaPin.padOf`): sockets the schematic does not have. */
  furtherPads?: EdaPin[];
}

/** The board half of one net, keyed by the net's node id in the schematic. */
export interface BoardNet {
  /** The KiCad net code, when the net came from a board. */
  code?: number;
  /** The conductor nodes that realise this net (the net node's `copper` channels, in order). */
  copper?: PortBinding[];
}

/** What the board says. */
export interface BoardHalf {
  nodes: Record<string, GraphNode>;
  parts: Record<string, BoardPart>;
  nets: Record<string, BoardNet>;
}

const isPart = (node: GraphNode) => node.type.startsWith(PART_TYPE_PREFIX);
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Does this circuit have a board at all? A netlist-only or sheet-only circuit is a schematic alone. */
export function circuitHasBoard(graph: EdaDocument): boolean {
  for (const node of Object.values(graph.nodes)) {
    if (BOARD_TYPES.has(node.type)) return true;
    if (isPart(node)) {
      const foreign = (literals(node).foreign ?? []) as SList[];
      // A part's fields are the schematic's when it has nothing else of a board.
      if (BOARD_PART_KEYS.some((k) => k !== "foreign" && has(literals(node), k)) || foreign.length > fieldsOf(foreign).size) return true;
      const pins = (literals(node).pins ?? []) as { pad?: unknown }[];
      if (pins.some((p) => p.pad !== undefined)) return true;
    }
    if (node.type === NET_NODE_TYPE && (has(node.inputs, "code") || wiresInto(node, COPPER_PORT).length > 0))
      return true;
  }
  return false;
}

/** Split the circuit into what its schematic says and what its board says (`board` is null when it has none). */
export function splitCircuit(graph: EdaDocument): { schematic: SchematicHalf; board: BoardHalf | null } {
  const withBoard = circuitHasBoard(graph);
  const schNodes: Record<string, GraphNode> = {};
  const boardNodes: Record<string, GraphNode> = {};
  const parts: Record<string, BoardPart> = {};
  const nets: Record<string, BoardNet> = {};

  for (const [id, original] of Object.entries(graph.nodes)) {
    const node = structuredClone(original);
    if (BOARD_TYPES.has(node.type)) {
      boardNodes[id] = node;
      continue;
    }
    if (isPart(node)) {
      const half: BoardPart = {};
      const params = node.inputs;
      const schematicField = schematicFieldTest(original);
      for (const key of BOARD_PART_KEYS) {
        if (!has(params, key)) continue;
        if (key === "foreign") {
          // The schematic's fields stay with the part; the footprint's forms are the board's.
          const forms = params.foreign as SList[];
          const own = forms.filter(schematicField), board = forms.filter((f) => !schematicField(f));
          if (board.length) half.foreign = board;
          if (own.length) params.foreign = own;
          else delete params.foreign;
          continue;
        }
        (half as Record<string, unknown>)[key] = params[key];
        delete params[key];
      }
      const further = ((params.pins ?? []) as EdaPin[]).filter((p) => p.padOf !== undefined);
      if (further.length) {
        half.furtherPads = further;
        params.pins = (params.pins as EdaPin[]).filter((p) => p.padOf === undefined);
      }
      const pins = (params.pins ?? []) as { id: string; pad?: EdaPad }[];
      for (const pin of pins) {
        if (!has(pin, "pad")) continue;
        (half.pads ??= {})[pin.id] = pin.pad!;
        delete pin.pad;
      }
      if (Object.keys(half).length) parts[id] = half;
    }
    if (node.type === NET_NODE_TYPE) {
      const half: BoardNet = {};
      if (has(node.inputs, "code")) {
        half.code = node.inputs.code as number;
        delete node.inputs.code;
      }
      const copperPorts = Object.keys(node.inputs).filter((k) => k.startsWith(COPPER_PORT + "."));
      if (copperPorts.length) {
        half.copper = wiresInto(node, COPPER_PORT);
        for (const k of copperPorts) delete node.inputs[k];
      }
      if (Object.keys(half).length) nets[id] = half;
    }
    schNodes[id] = node;
  }

  // A binding may cross from the board into the schematic (a conductor's terminal names a part), never the
  // other way except through the net halves above. Anything else is a fact this split would lose.
  for (const node of Object.values(schNodes))
    for (const { port, wire: b } of wiresOf(node))
      if (boardNodes[b.node]) throw new Error(`${node.id}.${port} binds board node ${b.node}; a schematic node cannot depend on the board`);

  if (!withBoard && (Object.keys(boardNodes).length || Object.keys(parts).length || Object.keys(nets).length))
    throw new Error("internal: board facts found in a circuit without a board");

  const schematic: SchematicHalf = {
    id: graph.id,
    ...(graph.meta ? { meta: structuredClone(graph.meta) } : {}),
    ...(graph.outputs ? { outputs: [...graph.outputs] } : {}),
    nodes: schNodes,
  };
  return { schematic, board: withBoard ? { nodes: boardNodes, parts, nets } : null };
}

/** Join the two halves back into the engine's document. Every board fact must land on a schematic node. */
export function joinCircuit(schematic: SchematicHalf, board: BoardHalf | null): EdaDocument {
  const nodes: Record<string, GraphNode> = structuredClone(schematic.nodes);
  if (board) {
    for (const [id, node] of Object.entries(board.nodes)) {
      if (nodes[id]) throw new Error(`the board and the schematic both define node ${id}`);
      if (!BOARD_TYPES.has(node.type)) throw new Error(`board node ${id} has type ${node.type}, which belongs in the schematic`);
      nodes[id] = structuredClone(node);
    }
    for (const [id, half] of Object.entries(board.parts)) {
      const node = nodes[id];
      if (!node || !isPart(node)) throw new Error(`the board places part ${id}, which the schematic does not have`);
      const { pads, furtherPads, ...rest } = structuredClone(half);
      const fields = node.inputs.foreign as SList[] | undefined;
      Object.assign(node.inputs, rest);
      // The footprint's forms, under the part's own fields.
      if (fields && rest.foreign) node.inputs.foreign = withFields(rest.foreign as SList[], fields);
      const pins = (literals(node).pins ?? []) as { id: string; pad?: EdaPad }[];
      for (const [pinId, pad] of Object.entries(pads ?? {})) {
        const pin = pins.find((p) => p.id === pinId);
        if (!pin) throw new Error(`the board gives ${id} a pad for pin ${pinId}, which the part does not have`);
        pin.pad = pad;
      }
      if (furtherPads?.length) node.inputs.pins = [...((node.inputs.pins ?? []) as EdaPin[]), ...furtherPads];
    }
    for (const [id, half] of Object.entries(board.nets)) {
      const node = nodes[id];
      if (!node || node.type !== NET_NODE_TYPE) throw new Error(`the board routes net ${id}, which the schematic does not have`);
      if (half.code !== undefined) node.inputs.code = half.code;
      if (half.copper !== undefined) Object.assign(node.inputs, variadicInputs(COPPER_PORT, half.copper));
    }
  }
  const graph: OpGraph = {
    id: schematic.id,
    nodes,
    ...(schematic.outputs ? { outputs: [...schematic.outputs] } : {}),
    ...(schematic.meta ? { meta: structuredClone(schematic.meta) } : {}),
  };
  return normalizeBoardArtwork(graph);
}

// ── Names and paths ─────────────────────────────────────────────────────────────────────────────────

/** `Sensor board.kicad_pcb` → `Sensor board`; `Divider.pcb.tsx` → `Divider`. */
export function circuitStem(fileName: string): string {
  const base = fileName.split("/").pop() ?? fileName;
  return base.replace(/(?:\.(?:sch|pcb)\.(?:tsx|jsx|py|rs)|\.kicad_sch|\.kicad_pcb|\.kicad_pro)$/i, "") || "Circuit";
}

/**
 * A stem whose files collide with nothing in `existingNames` (an import's first save never writes over a file): its
 * schematic and board in code, and the libraries beside them.
 */
export function availableCircuitStem(fileName: string, existingNames: Iterable<string>): string {
  const stem = circuitStem(fileName);
  const taken = new Set([...existingNames].map((n) => n.toLowerCase()));
  const free = (s: string) => [".sch.tsx", ".pcb.tsx", ".kicad_sym", ".pretty"].every((ext) => !taken.has(`${s}${ext}`.toLowerCase()));
  let candidate = stem;
  for (let n = 2; !free(candidate); n++) candidate = `${stem} ${n}`;
  return candidate;
}

/** Resolve `rel` against the folder of `fromFile` (both slash paths). Refuses to climb above the root. */
export function resolveRelative(fromFile: string, rel: string): string {
  if (rel.startsWith("/")) throw new Error(`${rel}: references are relative paths`);
  const parts = fromFile.split("/").slice(0, -1);
  for (const seg of rel.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (!parts.length) throw new Error(`${rel} climbs above the project from ${fromFile}`);
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join("/");
}

/** The path of `toFile` relative to the folder of `fromFile`. */
export function relativePath(fromFile: string, toFile: string): string {
  const from = fromFile.split("/").slice(0, -1);
  const to = toFile.split("/");
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  return [...from.slice(i).map(() => ".."), ...to.slice(i)].join("/");
}

// ── KiCad, imported ─────────────────────────────────────────────────────────────────────────────────

/** Reads a file by a path relative to the opened file's folder; null when it does not exist. */
export type ReadRelative = (relativePath: string) => Promise<ArrayBuffer | Uint8Array | null>;

/**
 * A loose KiCad file (`.kicad_sch`, `.kicad_pcb`, `.kicad_pro`) imported with its same-stem companions. Its first save
 * writes the circuit in code beside it (`./circuit-code.ts`), and never writes over the KiCad files.
 */
export async function importCircuitFile(bytes: ArrayBuffer | Uint8Array, fileName: string, readRelative?: ReadRelative, importOptions?: EdaImportOptions): Promise<EdaDocument> {
  const base = fileName.split("/").pop() ?? fileName;
  if (!looseKicadExtension(fileName)) throw new Error(`${base} is not a KiCad file (expected .kicad_sch, .kicad_pcb or .kicad_pro)`);
  return importLooseEdaBytes(
    bytes,
    base,
    readRelative
      ? async (name) => {
          const b = await readRelative(name);
          return b ? (b instanceof Uint8Array ? b.slice().buffer : b) : null;
        }
      : undefined,
    importOptions,
  );
}
