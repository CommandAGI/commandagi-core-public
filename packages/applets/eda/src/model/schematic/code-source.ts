/**
 * A SCHEMATIC WHOSE SOURCE OF TRUTH IS CODE — the edits the sheet makes, written back into the `.sch.tsx`, `.sch.py` or `.sch.rs`
 * that declares it (docs/formats.md § code nodes, "code is a source of truth").
 *
 * The file runs in the sandbox and declares the sheet's own nodes (the SDKs' `sheet.ts`, `schematic.py` and `sheet.rs`); each
 * node carries `meta.source`, the JSX element, Python call or Rust call it came from and the span of each attribute. The edits go
 * through the shared write-back (`@commandagi/document/code/write-back` `SourceEdits`, over `code/source`), so this file
 * does not know which language it writes, and its checks (a computed attribute, a loop, a moved element) are the ones
 * every format's are. The sheet edits that graph with its
 * usual gestures. `writeBackSheet` compares the graph as the file declared it with the edited one, by MEANING (parts by
 * reference, wires by the two pins they bind, labels by name and pin, junctions by name), and turns each difference
 * into the smallest text edit: a moved symbol rewrites its `schX` / `schY` literals (or adds them), a new part or wire
 * is a new element beside its kind, a removed one loses its lines. Nothing else in the file changes.
 *
 * A library part (`<part symbol="Device:R_Small" library="…kicad_sym">`) is compared by its refs and its pins as the
 * library gives them; each further unit it places is a `<unit part unit>` element; a code part (`<code source inputs>`)
 * is compared by its file, its inputs and whether it is suppressed (the node's `disabled`, `suppressed` in the file). A netlist circuit (one a board or a netlist brought in, with no sheet) lists each
 * part's pins (`<part name pins>`) and names the pins on each stored net (`<net name pins>`): a part by its reference
 * and pins, a net by its name and the pins on it. What a code part declares is not this file's (`isCodeDerived`): it is written into
 * that file (`../code-parts.ts` `writeDeclared`).
 *
 * What it refuses, by name, at the place of the edit — it never rewrites code it would break:
 *   - an attribute whose value is an expression ("R2's schX is computed by `i * 12.7` in line 6"): the file computes
 *     it, so a literal would silently replace the computation. Change the expression in the code instead.
 *   - an element that runs more than once (a `.map`), and a `<trace path>` that declares several wires: an edit to one
 *     of the nodes would change the others.
 *   - what the vocabulary has no words for yet: a library part whose library is not a file in the drive, the board.
 *
 * PURE: text and graphs in, text or a refusal out.
 */

import { CODE_META, CODE_OP, canonical, codeSource as codeSourceOf, codeWiredInputs, codeWiredMessage, isCodeDerived, wiresOf, wireOf, type GraphNode, type OpGraph, type PortBinding } from "@commandagi/document/graph";
import type { ElementSource, SourceElement } from "@commandagi/document/code/source-map";
import { codeSource, refuse, type NewElement, type SourceLanguage } from "@commandagi/document/code/source";
import { SIGNATURES } from "@commandagi/document/code/signatures";
import { CodeRefusal, SourceEdits, writeBack, type WriteBack } from "@commandagi/document/code/write-back";
import { NET_NODE_TYPE, SOURCE_NODE_TYPE, isPartType, partParams } from "../circuit";
import { NAMED_FIELDS, fieldsOf } from "../../lib/model/kicad-forms";
import { logisticsOfFields } from "@commandagi/world/logistics.js";

/** A part's logistics arguments, in the order the SDKs write their forms. */
const LOGISTICS_ARGS = ["suppliers", "alternates", "need", "datasheet", "lifecycle", "compliance", "shipping"] as const;
import {
  LABEL_PORT,
  SCH_JUNCTION_TYPE,
  SCH_LABEL_TYPE,
  SCH_WIRE_TYPE,
  WIRE_ENDS_PORT,
  isPlacementType,
  placementParams,
} from "./sheet";

/** The ideal symbols a schematic in code names, by tag, and the attribute that holds each one's value. */
const TAGS: Record<string, { tag: string; value: string | null; excitation?: boolean }> = {
  "Ideal:R": { tag: "resistor", value: "resistance" },
  "Ideal:C": { tag: "capacitor", value: "capacitance" },
  "Ideal:L": { tag: "inductor", value: "inductance" },
  "Ideal:V": { tag: "voltagesource", value: "voltage", excitation: true },
  "Ideal:I": { tag: "currentsource", value: "current", excitation: true },
  "Ideal:GND": { tag: "ground", value: null },
};
const ROOTS = new Set(["group", "board"]);
/** A part's inputs a schematic in code holds; another one changing is not written back. */
const PART_FIELDS = new Set(["ref", "reference", "value", "symbol", "library", "pins", "units", "powerSymbol", "symbolArtwork", "excitation", "spiceInstances", "noConnect", "foreign"]);
/**
 * A part's fields (`fieldsOf`) the SDKs have an argument for, by their KiCad property; any other field is said in
 * `attrs` by its own name (docs/eda-authoring.md § a part's engineering data).
 */
const FIELD_ARGS: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(NAMED_FIELDS).map(([arg, name]) => [name, arg]));
/** What a library part's library says besides (its footprint property): the file names the library, not these. */
const LIBRARY_FIELDS = new Set(["footprint"]);
const EPS = 1e-6;

// ── What the sheet means, keyed so two graphs compare by meaning, not by node id ────────────────────────────────

interface Placed {
  node: GraphNode;
  at: { x: number; y: number };
  rot: number;
  mirror: string;
  /** The De Morgan body style the placement shows; 1 is the format's default. */
  style: number;
  unit: number;
}
interface PartEntity {
  kind: "part";
  key: string;
  ref: string;
  /** KiCad's reference when it is not the part's name (`reference="POLY"` on POLY_2). */
  reference?: string;
  node: GraphNode;
  symbol: string;
  /** The `.kicad_sym` a library part names (absent: an ideal part, or a library part that names no file). */
  library?: string;
  /** A library part's pins as its library gives them (number, name, unit, type and where each is drawn). */
  pins?: string;
  /** A netlist part's pins (it lists them; it has no symbol drawing): numbers, and names where it has them. */
  netlist?: { number: string; name?: string }[];
  value?: string;
  excitation?: unknown;
  /** Its SPICE package bindings as the code says them: each formal by pin number. */
  spice?: unknown;
  /** The pins it leaves open on purpose, by pin number (`noConnect`). */
  noConnect?: readonly string[];
  /** Its fields, by KiCad property name (`partNumber`, `manufacturer`, `mpn`, `rating`, `attrs` in code). */
  fields: Record<string, string>;
  rest: string;
  /** Where each unit is placed, by unit. */
  units: Map<number, Placed>;
}
interface CodeEntity {
  kind: "code";
  key: string;
  node: GraphNode;
  source: string;
  inputs: Record<string, unknown>;
  /** The node is disabled: the file says `suppressed`, and the part is not run. */
  suppressed: boolean;
}
interface WireEntity {
  kind: "wire";
  key: string;
  node: GraphNode;
  ends: [string, string];
}
interface LabelEntity {
  kind: "label";
  key: string;
  node: GraphNode;
  text: string;
  on: string;
}
interface JunctionEntity {
  kind: "junction";
  key: string;
  node: GraphNode;
  name: string;
  at: { x: number; y: number };
}
interface NetEntity {
  kind: "net";
  key: string;
  node: GraphNode;
  name: string;
  /** The pins on it, as selectors, in the order the net lists them (the order means nothing: compared sorted). */
  pins: string[];
  /** What else the net node says (a board's net code is the board's): it is not written into a schematic. */
  rest: string;
}
interface AttachmentEntity {
  kind: "attachment";
  key: string;
  node: GraphNode;
  name: string;
  /** Its element's attributes: role, mime and the file it carries (its text is that file's, written there). */
  props: [string, unknown][];
  text: string;
}
interface OtherEntity {
  kind: "other";
  key: string;
  node: GraphNode;
  substance: string;
}
export type SheetEntity = PartEntity | WireEntity | LabelEntity | JunctionEntity | CodeEntity | NetEntity | AttachmentEntity | OtherEntity;

/** A library part's pins, as one comparable value: what its library says of each, by number. */
function pinsMeaning(pins: readonly { number: string; name?: string; sym?: { unit: number; at: { x: number; y: number }; rot: number; length?: number; type?: string } }[]): string {
  return canonical(
    pins
      // A pad of no number with no pin drawn (a mounting hole's drill, a connector's locating peg) is no pin of the
      // symbol: the footprint gives it (`assignLibraryFootprint`), and the board half holds it.
      .filter((p) => p.number !== "" || p.sym)
      // A name that is the number, or KiCad's "~", names nothing (as `pinLabel` reads it).
      .map((p) => [p.number, (p.name ?? "").trim() === p.number || (p.name ?? "").trim() === "~" ? "" : (p.name ?? "").trim(), p.sym ? [p.sym.unit, round(p.sym.at.x), round(p.sym.at.y), p.sym.rot, p.sym.length ?? null, p.sym.type ?? null] : null])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );
}

/**
 * The sheet's entities by meaning: `part:R1`, `wire:.R1 > .pin2|.R2 > .pin1`, `label:OUT@.R1 > .pin2`, `junction:J1`,
 * `code:blinker`. What a code part declares is that file's, not this one's: it is left out.
 */
export function sheetEntities(graph: OpGraph): Map<string, SheetEntity> {
  const out = new Map<string, SheetEntity>();
  const add = (e: SheetEntity) => {
    let key = e.key;
    for (let n = 2; out.has(key); n++) key = `${e.key}#${n}`;
    out.set(key, { ...e, key });
  };
  const parts = new Map<string, PartEntity>();
  const placements = new Map<string, { part: PartEntity; node: GraphNode }>();
  const own = Object.values(graph.nodes).filter((n) => !isCodeDerived(n));
  for (const node of own) {
    if (!isPartType(node.type)) continue;
    const p = partParams(node);
    const library = !!p.library && !TAGS[p.symbol ?? ""];
    const fields = fieldsOf(p.foreign);
    // A carried form that is no field (a footprint's) has no words in a schematic.
    const forms = (p.foreign ?? []).filter((f) => !fieldsOf([f]).size);
    const rest = canonical({
      ...Object.fromEntries(Object.entries(node.inputs).filter(([k]) => !PART_FIELDS.has(k) && !(library && LIBRARY_FIELDS.has(k)))),
      ...(forms.length ? { foreign: forms } : {}),
    });
    // A part with no symbol drawing and no library lists its pins: a netlist circuit's part. One with no pins and no
    // symbol is a board-only footprint (a logo: KiCad's `board_only`), `pins={[]}`.
    const netlist = !library && !TAGS[p.symbol ?? ""] && (p.pins.length > 0 || !p.symbol) && p.pins.every((x) => !x.sym);
    parts.set(node.id, {
      kind: "part",
      key: `part:${p.ref}`,
      ref: p.ref,
      ...(p.reference !== undefined && p.reference !== p.ref ? { reference: p.reference } : {}),
      node,
      symbol: p.symbol ?? "",
      ...(library ? { library: p.library, pins: pinsMeaning(p.pins) } : {}),
      ...(netlist ? { netlist: p.pins.map((x) => ({ number: x.number, ...(x.name !== undefined ? { name: x.name } : {}) })) } : {}),
      ...(p.value !== undefined ? { value: p.value } : {}),
      ...(p.excitation !== undefined ? { excitation: p.excitation } : {}),
      ...(p.spiceInstances !== undefined
        ? {
            spice: p.spiceInstances.map((b) => ({
              ...b,
              terminals: Object.fromEntries(Object.entries(b.terminals).map(([formal, id]) => [formal, p.pins.find((x) => x.id === id)?.number ?? `?${id}`])),
            })),
          }
        : {}),
      ...(p.noConnect?.length ? { noConnect: [...p.noConnect] } : {}),
      fields: Object.fromEntries([...fields].sort(([a], [b]) => a.localeCompare(b))),
      rest,
      units: new Map(),
    });
  }
  for (const node of own) {
    if (!isPlacementType(node.type)) continue;
    const part = parts.get(wireOf(node, "part")?.node ?? "");
    if (!part) {
      add({ kind: "other", key: `node:${node.id}`, node, substance: canonical(node.inputs) });
      continue;
    }
    const pp = placementParams(node);
    // One unit is placed once; a second placement of it is not something the vocabulary says.
    if (part.units.has(pp.unit)) add({ kind: "other", key: `node:${node.id}`, node, substance: canonical(node.inputs) });
    else part.units.set(pp.unit, { node, at: pp.at, rot: pp.rot, mirror: pp.mirror, style: pp.style, unit: pp.unit });
    placements.set(node.id, { part, node });
  }
  for (const part of parts.values()) add(part);
  const selector = (b: PortBinding | undefined): string | null => {
    if (!b) return null;
    const placed = placements.get(b.node);
    if (placed) {
      const pin = partParams(placed.part.node).pins.find((p) => p.id === b.port);
      return pin ? `.${placed.part.ref} > .pin${pin.number}` : null;
    }
    const target = graph.nodes[b.node];
    return target?.type === SCH_JUNCTION_TYPE ? `.${b.node}` : null;
  };
  for (const node of own) {
    if (node.type === CODE_OP) {
      const { source, ...inputs } = node.inputs as { source?: unknown };
      if (typeof source === "string") add({ kind: "code", key: `code:${node.id}`, node, source, inputs, suppressed: !!node.disabled });
      else add({ kind: "other", key: `node:${node.id}`, node, substance: canonical({ type: node.type, inputs: node.inputs, disabled: !!node.disabled }) });
    } else if (node.type === SCH_WIRE_TYPE) {
      const ends = wiresOf(node).filter((w) => w.port.startsWith(`${WIRE_ENDS_PORT}.`)).map((w) => selector(w.wire));
      if (ends.length === 2 && ends[0] && ends[1]) {
        const pair = [ends[0], ends[1]].sort() as [string, string];
        add({ kind: "wire", key: `wire:${pair.join("|")}`, node, ends: pair });
      } else add({ kind: "other", key: `node:${node.id}`, node, substance: canonical(node.inputs) });
    } else if (node.type === SCH_LABEL_TYPE) {
      const on = selector(wireOf(node, LABEL_PORT) ?? undefined);
      const text = String(node.inputs.text ?? "").trim();
      if (on && node.inputs.global !== true) add({ kind: "label", key: `label:${text}@${on}`, node, text, on });
      else add({ kind: "other", key: `node:${node.id}`, node, substance: canonical(node.inputs) });
    } else if (node.type === SCH_JUNCTION_TYPE) {
      const at = (node.inputs.at ?? { x: 0, y: 0 }) as { x: number; y: number };
      add({ kind: "junction", key: `junction:${node.id}`, node, name: node.id, at });
    } else if (node.type === SOURCE_NODE_TYPE) {
      const i = node.inputs as { name?: string; role?: string; mime?: string; file?: string; text?: string };
      const name = i.name ?? node.id;
      const props: [string, unknown][] = [["name", name], ["role", i.role ?? "other"], ...(i.file !== undefined ? ([["file", i.file]] as [string, unknown][]) : []), ...(i.mime !== undefined ? ([["mime", i.mime]] as [string, unknown][]) : [])];
      add({ kind: "attachment", key: `attachment:${name}`, node, name, props, text: i.text ?? "" });
    } else if (node.type === NET_NODE_TYPE) {
      const name = (node.label ?? "").trim();
      const pins = wiresOf(node)
        .filter((w) => w.port.startsWith("pins."))
        .map((w) => {
          const part = parts.get(w.wire.node);
          const pin = part && partParams(part.node).pins.find((x) => x.id === w.wire.port);
          return part && pin ? `.${part.ref} > .pin${pin.number}` : `?${w.wire.node}.${w.wire.port}`;
        });
      const rest = canonical(Object.fromEntries(Object.entries(node.inputs).filter(([k]) => !k.startsWith("pins."))));
      add({ kind: "net", key: `net:${name}`, node, name, pins, rest });
    } else if (!isPartType(node.type) && !isPlacementType(node.type)) {
      add({ kind: "other", key: `node:${node.id}`, node, substance: canonical({ type: node.type, inputs: node.inputs, disabled: !!node.disabled }) });
    }
  }
  return out;
}

/** What a sheet means, as one comparable value (the round trip's invariant: a written file declares the edited sheet). */
export function sheetMeaning(graph: OpGraph): string {
  const rows: unknown[] = [];
  for (const e of sheetEntities(graph).values()) {
    if (e.kind === "part")
      rows.push([
        e.key,
        e.reference ?? null,
        e.symbol,
        e.value ?? null,
        canonical(e.excitation ?? null),
        canonical(e.spice ?? null),
        canonical([...(e.noConnect ?? [])].sort()),
        canonical(e.fields),
        e.rest,
        ...(e.library ? [e.library, e.pins] : []),
        ...(e.netlist ? [canonical(e.netlist)] : []),
        [...e.units.values()].sort((a, b) => a.unit - b.unit).map((p) => [p.unit, round(p.at.x), round(p.at.y), p.rot, p.mirror, p.style]),
      ]);
    else if (e.kind === "junction") rows.push([e.key, round(e.at.x), round(e.at.y)]);
    else if (e.kind === "code") rows.push([e.key, e.source, canonical(e.inputs), e.suppressed]);
    else if (e.kind === "net") rows.push([e.key, [...e.pins].sort(), e.rest]);
    else if (e.kind === "attachment") rows.push([e.key, canonical(e.props.filter(([k]) => k !== "file")), e.text]);
    else if (e.kind === "other") rows.push([e.key, e.substance]);
    else rows.push([e.key]);
  }
  return canonical(rows.sort((a, b) => String((a as unknown[])[0]).localeCompare(String((b as unknown[])[0]))));
}
const round = (v: number) => Math.round(v / EPS) * EPS;
const same = (a: number, b: number) => Math.abs(a - b) < EPS;

/**
 * The evaluated graph with the node ids of the edited one where both mean the same thing, so the view keeps its
 * selection when the file's run replaces the edit.
 */
export function adoptIds(evaluated: OpGraph, edited: OpGraph): OpGraph {
  const before = sheetEntities(edited);
  const rename = new Map<string, string>();
  for (const [key, e] of sheetEntities(evaluated)) {
    const twin = before.get(key);
    if (!twin || twin.kind !== e.kind) continue;
    if (twin.node.id !== e.node.id) rename.set(e.node.id, twin.node.id);
    if (e.kind === "part" && twin.kind === "part")
      for (const [unit, p] of e.units) {
        const t = twin.units.get(unit);
        if (t && t.node.id !== p.node.id) rename.set(p.node.id, t.node.id);
      }
  }
  if (!rename.size) return evaluated;
  const taken = new Set(Object.keys(evaluated.nodes).filter((id) => !rename.has(id)));
  for (const [from, to] of [...rename]) if (taken.has(to)) rename.delete(from);
  const id = (x: string) => rename.get(x) ?? x;
  const nodes: OpGraph["nodes"] = {};
  for (const node of Object.values(evaluated.nodes)) {
    const inputs: Record<string, unknown> = {};
    for (const [port, v] of Object.entries(node.inputs)) {
      const w = v as { wire?: PortBinding };
      inputs[port] = w && typeof w === "object" && w.wire && typeof w.wire.node === "string" ? { ...w, wire: { ...w.wire, node: id(w.wire.node) } } : v;
    }
    nodes[id(node.id)] = { ...node, id: id(node.id), inputs };
  }
  return { ...evaluated, nodes, ...(evaluated.outputs ? { outputs: evaluated.outputs.map(id) } : {}) };
}

// ── Writing the difference back ────────────────────────────────────────────────────────────────────────────────

/** The sheet an empty file declares: nothing yet (its first edit writes the file's schematic). */
export function emptySheet(name: string): OpGraph {
  return { id: `eda:${name}`, nodes: {}, meta: { domain: "eda", name } };
}

/**
 * The file's text with the edit `before` → `after` written into it, or why it cannot be. `before` is the graph the
 * file's text declared (each node's `meta.source` names its element in `text`; a Python file's run leaves the map of
 * its calls in `meta.sourceMap`); `after` is the sheet after the edit. `name` titles a file that was empty.
 */
export function writeBackSheet(text: string, before: OpGraph, after: OpGraph, name = "Schematic", language: SourceLanguage = "tsx"): WriteBack {
  return writeBack(() => write(text, before, after, name, language));
}

export type { WriteBack };

function write(text: string, before: OpGraph, after: OpGraph, name: string, language: SourceLanguage): string {
  const was = sheetEntities(before);
  const now = sheetEntities(after);
  /** The file's checked edits; a Python file that has not run to a map is refused when an edit needs it. */
  let opened: SourceEdits | null = null;
  const edits = (): SourceEdits => (opened ??= new SourceEdits(text, { language, map: before.meta?.sourceMap, signatures: SIGNATURES.schematic, module: "schematic" }));
  /** New elements by kind, written beside the last element of their kind. */
  const added: { parts: NewElement[]; units: NewElement[]; codes: NewElement[]; junctions: NewElement[]; links: NewElement[]; nets: NewElement[] } = {
    parts: [],
    units: [],
    codes: [],
    junctions: [],
    links: [],
    nets: [],
  };
  const pinList = (pins: { number: string; name?: string }[]) => (pins.some((p) => p.name !== undefined) ? pins : pins.map((p) => p.number));
  /**
   * The code part and file that declare the node a wire's or a label's end names, when one does. A selector names a
   * part of THIS file (`.R1 > .pin2`); a part a code part declares is named in that part's file, so an edit that
   * binds one here cannot be written.
   */
  const declaredEnd = (end: PortBinding | undefined | null): { ref: string; file: string } | null => {
    const node = end ? after.nodes[end.node] : undefined;
    if (!node || !isCodeDerived(node)) return null;
    const code = String(node.meta?.[CODE_META] ?? "").split("/")[0];
    if (!code) return null;
    const holder = isPlacementType(node.type) ? after.nodes[wireOf(node, "part")?.node ?? ""] : node;
    return { ref: String(holder?.inputs.ref ?? node.id), file: codeSourceOf(after.nodes[code]) ?? code };
  };
  /** Why a wire or a label that binds a declared part cannot be written into this file, or null when it binds none. */
  const declaredJoin = (e: OtherEntity): string | null => {
    const ends =
      e.node.type === SCH_WIRE_TYPE
        ? wiresOf(e.node).filter((w) => w.port.startsWith(`${WIRE_ENDS_PORT}.`)).map((w) => w.wire)
        : e.node.type === SCH_LABEL_TYPE
          ? [wireOf(e.node, LABEL_PORT)]
          : [];
    const end = ends.map(declaredEnd).find((x) => x !== null);
    if (!end) return null;
    const what = e.node.type === SCH_WIRE_TYPE ? "the wire joins" : `the label ${String(e.node.inputs.text ?? "").trim()} is on`;
    return `${what} ${end.ref}, which ${end.file} declares: no selector names a declared part from outside its file`;
  };

  /** The element that declared `e`, checked to be where the run saw it. */
  const sourceOf = (e: SheetEntity) => edits().place(e.node.meta?.source, describe(e), e.node.id);
  /** Write (or, `value` undefined, remove) attribute `prop` of the element that declared `node`. */
  const writeAt = (node: GraphNode, what: string, prop: string, value: unknown) => edits().setProp(node.meta?.source, what, prop, value, node.id);
  const writeProp = (e: SheetEntity, prop: string, value: unknown) => writeAt(e.node, describe(e), prop, value);
  /** Remove the element that declared `node` (a part and its own symbol are one element). */
  const removeNode = (node: GraphNode, what: string, kind: SheetEntity["kind"]) => {
    const el = edits().element(node.meta?.source, what, node.id);
    if (edits().isRemoved(el)) return;
    const src = node.meta!.source as ElementSource;
    // What else the element declared and the edit keeps: removing the element would take that with it.
    const others = Object.values(before.nodes).filter(
      (n) => (n.meta?.source as ElementSource | undefined)?.element === src.element && n.id !== node.id && after.nodes[n.id],
    );
    if (others.length)
      throw refuse("edaDeclaresMany", { tag: edits().file.label(src.tag), line: src.line, count: others.length + 1, kind: kind === "part" ? "nodes" : "wires and labels", what }, node.id);
    edits().remove(src, what, node.id);
  };
  const removeOf = (e: SheetEntity) => removeNode(e.node, describe(e), e.kind);
  const unitName = (ref: string, unit: number) => `${ref}${String.fromCharCode(64 + unit)}`;
  const placeAttrs = (p: Placed): [string, unknown][] => [
    ["schX", p.at.x],
    ["schY", p.at.y],
    ...(p.rot ? ([["schRotation", p.rot]] as [string, unknown][]) : []),
    ...(p.mirror ? ([["schMirror", p.mirror]] as [string, unknown][]) : []),
    ...(p.style !== 1 ? ([["schStyle", p.style]] as [string, unknown][]) : []),
  ];
  const newUnit = (ref: string, p: Placed): NewElement => ({ tag: "unit", props: [["part", ref], ["unit", p.unit], ...placeAttrs(p)] });
  /** The part's own element says where unit 1 is; a `<unit>` element each further unit. */
  const writeUnits = (part: PartEntity, a: Map<number, Placed>, b: Map<number, Placed>) => {
    for (const unit of new Set([...a.keys(), ...b.keys()])) {
      const pa = a.get(unit), pb = b.get(unit);
      if (unit === 1) {
        if (pa && !pb) for (const [k, v] of placeAttrs(pa)) writeProp(part, k, v);
        else if (!pa && pb) for (const prop of ["schX", "schY", "schRotation", "schMirror", "schStyle"]) writeProp(part, prop, undefined);
      } else if (pa && !pb) added.units.push(newUnit(part.ref, pa));
      else if (!pa && pb) removeNode(pb.node, unitName(part.ref, unit), "part");
      if (!pa || !pb) continue;
      const at = (prop: string, value: unknown) => writeAt(pb.node, unit === 1 ? part.ref : unitName(part.ref, unit), prop, value);
      if (!same(pa.at.x, pb.at.x)) at("schX", pa.at.x);
      if (!same(pa.at.y, pb.at.y)) at("schY", pa.at.y);
      if (pa.rot !== pb.rot) at("schRotation", pa.rot || undefined);
      if (pa.mirror !== pb.mirror) at("schMirror", pa.mirror || undefined);
      if (pa.style !== pb.style) at("schStyle", pa.style === 1 ? undefined : pa.style);
    }
  };
  /**
   * A part's fields as attributes of its element: each named one, `attrs` with the free ones, then its logistics
   * (`suppliers`, `alternates`, `need`, `datasheet`, `lifecycle`, `compliance`, `shipping`: docs/formats.md § logistics).
   */
  const fieldAttrs = (part: PartEntity): [string, unknown][] => {
    if (Object.keys(part.fields).length && TAGS[part.symbol]?.tag === "ground") throw refuse("edaGroundNoFields", { ref: part.ref }, part.node.id);
    const { data, rest } = logisticsOfFields(Object.fromEntries(Object.entries(part.fields).filter(([name]) => !FIELD_ARGS[name])));
    return [
      ...Object.entries(FIELD_ARGS).flatMap(([name, arg]): [string, unknown][] => (part.fields[name] !== undefined ? [[arg, part.fields[name]]] : [])),
      ...(Object.keys(rest).length ? ([["attrs", rest]] as [string, unknown][]) : []),
      ...LOGISTICS_ARGS.flatMap((arg): [string, unknown][] => (data[arg] !== undefined ? [[arg, data[arg]]] : [])),
    ];
  };
  const writeFields = (b: PartEntity, a: PartEntity) => {
    if (canonical(a.fields) === canonical(b.fields)) return;
    const was = new Map(fieldAttrs(b)), now = new Map(fieldAttrs(a));
    for (const prop of [...Object.values(FIELD_ARGS), "attrs", ...LOGISTICS_ARGS]) if (canonical(was.get(prop) ?? null) !== canonical(now.get(prop) ?? null)) writeProp(b, prop, now.get(prop));
  };
  /** What a part holds that a schematic in code has no words for, by name. */
  const unsaid = (a: PartEntity) => {
    const fields = Object.keys(JSON.parse(a.rest) as object);
    return refuse("edaFieldsNotWritten", { ref: a.ref, fields: fields.join(", "), count: fields.length }, a.node.id);
  };
  /** A library part must name its library by path to be said in code. */
  const libraryOf = (a: PartEntity) => {
    if (!a.symbol) throw refuse("edaNoSymbol", { ref: a.ref }, a.node.id);
    if (!a.library) throw refuse("edaLibraryNotAFile", { ref: a.ref, symbol: a.symbol || "(none)" }, a.node.id);
    return a.library;
  };

  for (const [key, b] of was) {
    const a = now.get(key);
    if (!a) {
      if (b.kind === "other") throw refuse("edaRemoveNotWritten", { what: describe(b) }, b.node.id);
      if (b.kind === "part") for (const [unit, p] of b.units) if (unit !== 1) removeNode(p.node, unitName(b.ref, unit), "part");
      removeOf(b);
      continue;
    }
    if (b.kind === "other" && a.kind === "other") {
      if (a.substance !== b.substance) {
        const declared = declaredJoin(a);
        throw declared ? new CodeRefusal(declared, b.node.id) : refuse("edaChangeNotWritten", { what: describe(b) }, b.node.id);
      }
      continue;
    }
    if (b.kind === "code" && a.kind === "code") {
      // Its inputs are the file's parameter VALUES: a wire has no line in a code file, so it is reported here.
      const wired = codeWiredInputs(a.inputs);
      if (wired.length) throw new CodeRefusal(codeWiredMessage(a.source, wired), a.node.id);
      if (a.source !== b.source) writeProp(b, "source", a.source);
      if (canonical(a.inputs) !== canonical(b.inputs)) writeProp(b, "inputs", Object.keys(a.inputs).length ? a.inputs : undefined);
      if (a.suppressed !== b.suppressed) writeProp(b, "suppressed", a.suppressed || undefined);
      continue;
    }
    if (b.kind === "attachment" && a.kind === "attachment") {
      // Its text is its file's (written there); its element says where that file is.
      const pa = new Map(a.props), pb = new Map(b.props);
      for (const k of new Set([...pa.keys(), ...pb.keys()])) if (canonical(pa.get(k) ?? null) !== canonical(pb.get(k) ?? null)) writeProp(b, k, pa.get(k));
      continue;
    }
    if (b.kind === "net" && a.kind === "net") {
      if (a.rest !== b.rest) throw refuse("edaNetIsBoard", { name: a.name }, a.node.id);
      if (canonical([...a.pins].sort()) !== canonical([...b.pins].sort())) {
        writeProp(b, "pins", a.pins);
      }
      continue;
    }
    if (b.kind === "part" && a.kind === "part" && (a.netlist || b.netlist)) {
      if (a.rest !== b.rest) throw unsaid(a);
      if (a.library !== b.library || !a.netlist || !b.netlist) throw refuse("edaSymbolNotWritten", { ref: a.ref }, a.node.id);
      if (a.reference !== b.reference) writeProp(b, "reference", a.reference);
      if (a.value !== b.value) writeProp(b, "value", a.value);
      if (a.symbol !== b.symbol) writeProp(b, "symbol", a.symbol || undefined);
      if (canonical(a.netlist) !== canonical(b.netlist)) writeProp(b, "pins", pinList(a.netlist));
      if (canonical(a.spice ?? null) !== canonical(b.spice ?? null)) writeProp(b, "spice", a.spice);
      if (canonical(a.noConnect ?? null) !== canonical(b.noConnect ?? null)) writeProp(b, "noConnect", a.noConnect);
      writeFields(b, a);
      continue;
    }
    if (b.kind === "part" && a.kind === "part") {
      if (a.symbol !== b.symbol || a.library !== b.library || a.pins !== b.pins) throw refuse("edaSymbolNotWritten", { ref: a.ref }, a.node.id);
      if (a.rest !== b.rest) throw unsaid(a);
      const t = TAGS[b.symbol];
      const changed =
        a.value !== b.value ||
        a.reference !== b.reference ||
        canonical(a.excitation ?? null) !== canonical(b.excitation ?? null) ||
        canonical(a.spice ?? null) !== canonical(b.spice ?? null) ||
        canonical(a.noConnect ?? null) !== canonical(b.noConnect ?? null) ||
        canonical(a.fields) !== canonical(b.fields) ||
        canonical([...a.units.values()].map((p) => [p.unit, p.at, p.rot, p.mirror, p.style])) !== canonical([...b.units.values()].map((p) => [p.unit, p.at, p.rot, p.mirror, p.style]));
      if (changed && !t && !b.library) {
        sourceOf(b);
        throw refuse("edaNotADeclaredPart", { ref: a.ref, symbol: b.symbol || "no symbol" }, a.node.id);
      }
      if (a.value !== b.value) {
        if (t && !t.value) throw refuse("edaNoValueToWrite", { ref: a.ref }, a.node.id);
        writeProp(b, t ? t.value! : "value", a.value);
      }
      if (a.reference !== b.reference) writeProp(b, "reference", a.reference);
      if (canonical(a.excitation ?? null) !== canonical(b.excitation ?? null)) writeProp(b, "excitation", a.excitation);
      if (canonical(a.spice ?? null) !== canonical(b.spice ?? null)) writeProp(b, "spice", a.spice);
      if (canonical(a.noConnect ?? null) !== canonical(b.noConnect ?? null)) writeProp(b, "noConnect", a.noConnect);
      writeFields(b, a);
      if (t) for (const p of a.units.values()) if (p.unit !== 1) throw refuse("edaIdealOneUnit", { ref: a.ref }, p.node.id);
      writeUnits(b, a.units, b.units);
      continue;
    }
    if (b.kind === "junction" && a.kind === "junction") {
      if (!same(a.at.x, b.at.x)) writeProp(b, "schX", a.at.x);
      if (!same(a.at.y, b.at.y)) writeProp(b, "schY", a.at.y);
    }
  }
  for (const [key, a] of now) {
    if (was.has(key)) continue;
    switch (a.kind) {
      case "part": {
        const t = TAGS[a.symbol];
        if (a.rest !== canonical({})) throw unsaid(a);
        const spice: [string, unknown][] = [...(a.spice !== undefined ? ([["spice", a.spice]] as [string, unknown][]) : []), ...(a.noConnect ? ([["noConnect", a.noConnect]] as [string, unknown][]) : []), ...fieldAttrs(a)];
        if (a.netlist) {
          added.parts.push({
            tag: "part",
            props: [["name", a.ref], ...(a.reference !== undefined ? ([["reference", a.reference]] as [string, unknown][]) : []), ...(a.value !== undefined ? ([["value", a.value]] as [string, unknown][]) : []), ...(a.symbol ? ([["symbol", a.symbol]] as [string, unknown][]) : []), ["pins", pinList(a.netlist)], ...spice],
          });
          break;
        }
        const one = a.units.get(1);
        const props: [string, unknown][] = [["name", a.ref], ...(a.reference !== undefined ? ([["reference", a.reference]] as [string, unknown][]) : [])];
        if (t) {
          for (const p of a.units.values()) if (p.unit !== 1) throw refuse("edaIdealOneUnit", { ref: a.ref }, p.node.id);
          if (t.value && a.value !== undefined) props.push([t.value, a.value]);
          if (t.excitation && a.excitation !== undefined) props.push(["excitation", a.excitation]);
        } else {
          props.push(["symbol", a.symbol], ["library", libraryOf(a)]);
          if (a.value !== undefined) props.push(["value", a.value]);
          if (a.excitation !== undefined) throw refuse("edaExcitationOnLibrary", { ref: a.ref }, a.node.id);
        }
        props.push(...spice);
        if (one) props.push(...placeAttrs(one));
        added.parts.push({ tag: t ? t.tag : "part", props });
        for (const p of [...a.units.values()].sort((x, y) => x.unit - y.unit)) if (p.unit !== 1) added.units.push(newUnit(a.ref, p));
        break;
      }
      case "code": {
        const wired = codeWiredInputs(a.inputs);
        if (wired.length) throw new CodeRefusal(codeWiredMessage(a.source, wired), a.node.id);
        added.codes.push({
          tag: "code",
          props: [
            ["name", a.node.id],
            ["source", a.source],
            ...(Object.keys(a.inputs).length ? ([["inputs", a.inputs]] as [string, unknown][]) : []),
            ...(a.suppressed ? ([["suppressed", true]] as [string, unknown][]) : []),
          ],
        });
        break;
      }
      case "junction":
        added.junctions.push({ tag: "junction", props: [["name", a.name], ["schX", a.at.x], ["schY", a.at.y]] });
        break;
      case "wire":
        added.links.push({ tag: "trace", props: [["from", a.ends[0]], ["to", a.ends[1]]] });
        break;
      case "label":
        added.links.push({ tag: "netlabel", props: [["net", a.text], ["connection", a.on]] });
        break;
      case "attachment":
        if (!a.props.some(([k]) => k === "file")) throw refuse("edaCarriedNoFile", { name: a.name }, a.node.id);
        added.nets.push({ tag: "attachment", props: a.props });
        break;
      case "net":
        if (a.rest !== canonical({})) throw refuse("edaNetIsBoard", { name: a.name }, a.node.id);
        if (a.pins.some((p) => p.startsWith("?"))) throw refuse("edaNetUnknownPin", { name: a.name }, a.node.id);
        added.nets.push({ tag: "net", props: [["name", a.name], ["pins", a.pins]] });
        break;
      case "other":
        {
          const declared = declaredJoin(a);
          throw declared ? new CodeRefusal(declared, a.node.id) : refuse("edaAddNotWritten", { what: describe(a) }, a.node.id);
        }
    }
  }
  const order = ["parts", "units", "codes", "junctions", "links", "nets"] as const;
  // A whole file is written in one order whatever order the circuit holds its nodes in: each kind by name.
  if (!text.trim()) {
    const key = (n: NewElement) => n.props.map(([, v]) => (typeof v === "string" ? v : JSON.stringify(v))).join("\u0000");
    for (const k of order) added[k].sort((a, b) => key(a).localeCompare(key(b), "en", { numeric: true }));
  }
  const news = order.flatMap((k) => added[k]);
  // Only edits that touched the file opened it (a Python file needs its map then).
  const touched = opened as SourceEdits | null;
  if (!news.length) return touched ? touched.text() : text;

  if (!text.trim()) {
    const file = codeSource(language, "", { signatures: SIGNATURES.schematic, module: "schematic" });
    if ("error" in file) throw new CodeRefusal(file.error, undefined, file.said);
    return file.file({ tag: "group", props: [["name", name]], children: news }, [`${name}: a schematic in code. The circuit editor writes each edit to this file; edit it here as well.`]);
  }
  const e = edits();
  const root = rootOf(e.elements, before);
  if (!root) throw refuse("noRoot", { tag: e.file.label("group") });
  // Each new element goes after the last element of its kind still in the file, else after the kinds before it.
  const children = e.childrenOf(root);
  const lastOf = (tags: (t: string) => boolean) => children.filter((el) => tags(el.tag)).at(-1) ?? null;
  const isPart = (t: string) => t === "part" || Object.values(TAGS).some((x) => x.tag === t);
  const parts = lastOf(isPart);
  const units = lastOf((t) => t === "unit") ?? parts;
  const codes = lastOf((t) => t === "code") ?? units;
  const junctions = lastOf((t) => t === "junction") ?? codes;
  const links = lastOf((t) => t === "trace" || t === "netlabel") ?? junctions;
  const anchors = { parts, units, codes, junctions, links, nets: lastOf((t) => t === "net") ?? links };
  // A file with no children yet takes all of them as its last children, in order.
  if (!children.length) for (const n of news) e.insert(root, null, n);
  else for (const kind of order) for (const n of added[kind]) e.insert(root, anchors[kind], n);
  return e.text();
}

function describe(e: SheetEntity): string {
  switch (e.kind) {
    case "part":
      return e.ref;
    case "wire":
      return `the wire ${e.ends[0]} – ${e.ends[1]}`;
    case "label":
      return `the label ${e.text} on ${e.on}`;
    case "junction":
      return `junction ${e.name}`;
    case "code":
      return `the code part ${e.node.id} (${e.source})`;
    case "net":
      return `net ${e.name}`;
    case "attachment":
      return `the attached ${e.name}`;
    case "other":
      return e.node.label ?? e.node.id;
  }
}

/** The element the schematic is declared in: the parent of a declared element, else the file's one root. */
function rootOf(elements: readonly SourceElement[], before: OpGraph): SourceElement | null {
  for (const node of Object.values(before.nodes)) {
    const src = node.meta?.source as ElementSource | undefined;
    const parent = src && elements[src.element]?.parent;
    if (typeof parent === "number") return elements[parent] ?? null;
  }
  return elements.find((el) => el.parent === null && ROOTS.has(el.tag)) ?? null;
}
