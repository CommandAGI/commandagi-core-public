/**
 * Library geometry is imported once; electrical identity remains the native part and its pins.
 *
 * A part may also NAME its library: `library` is the path of the `.kicad_sym` it came from (relative to the circuit's
 * file), beside `symbol` (`Device:R_Small`). A schematic in code holds only those refs; the editor reads the pins, units
 * and body from that file (`resolveLibrarySymbols`), exactly as `addLibraryPart` takes them, so a part placed from a
 * library in the drive and the same part declared in code are one part.
 */
import type { GraphNode, OpGraph, PortBinding } from "@commandagi/document/graph";
import { SchDocument, type LibSymbol } from "../../lib/model/sch-doc";
import {
  childrenOf,
  child,
  clone,
  fieldStr,
  head,
  node,
  parse,
  removeChildren,
  serialize,
  strOf,
  type SList,
} from "../../lib/core/sexpr";
import { importKicad } from "../kicad-import";
import { partTypeFor, readParts, withFootprintForms, type EdaPin, type EdaPartParams } from "../circuit";
import { isPlacementType, placementParams, schSymbolTypeFor, unitPins, PART_PORT } from "./sheet";
import { exportSymbolArtwork, importSymbolArtwork } from "./symbol-artwork";
import { instantiateFootprint } from "../../lib/model/footprint-lib";

export function readSymbolLibrary(text: string): Map<string, LibSymbol> {
  const root = parse(text);
  if (head(root) !== "kicad_symbol_lib")
    throw new Error("Choose a KiCad symbol library (.kicad_sym).");
  const symbols = new Map(childrenOf(root, "symbol").map((s) => [strOf(s.items[1]), s]));
  if (!symbols.size) throw new Error("This library contains no symbols.");
  const resolve = (name: string, ancestors = new Set<string>()): SList => {
    if (ancestors.has(name)) throw new Error(`Symbol inheritance cycle: ${name}.`);
    const original = symbols.get(name);
    if (!original) throw new Error(`Missing parent symbol: ${name}.`);
    const own = clone(original);
    const parent = fieldStr(own, "extends");
    if (!parent) return own;
    const inherited = resolve(parent, new Set([...ancestors, name]));
    const propertyNames = new Set(childrenOf(own, "property").map((p) => strOf(p.items[1])));
    // Derived symbols inherit geometry and override properties. Nested body names keep their unit/style suffix.
    own.items = [
      ...own.items.filter((item) => !(item.kind === "list" && head(item) === "extends")),
      ...inherited.items
        .slice(2)
        .filter(
          (item) =>
            item.kind === "list" &&
            (head(item) === "property"
              ? !propertyNames.has(strOf(item.items[1]))
              : !child(own, head(item) ?? "")),
        ),
    ];
    return own;
  };
  return SchDocument.parse(
    serialize(
      node("kicad_sch", node("lib_symbols", ...[...symbols.keys()].map((name) => resolve(name)))),
    ),
  ).libSymbols();
}

/** What a library symbol says a part is: its pins (body style `bodyStyle`), units, body, power flag and footprint. */
export function libraryPartParams(library: LibSymbol, symbol: string, bodyStyle = 1): Omit<EdaPartParams, "ref"> & { value: string; units: number } {
  const definition = library.node;
  const property = (name: string) =>
    childrenOf(definition, "property").find((p) => strOf(p.items[1]) === name);
  // A symbol with no pins (a mounting hole, a fiducial, a logo) is a part like any other: KiCad's own MountingHole has none.
  const chosenPins = library.pins.filter((pin) => pin.style === 0 || pin.style === bodyStyle);
  const numbers = new Set<string>();
  const pins: EdaPin[] = chosenPins.map((pin, i) => {
    if (!pin.number || numbers.has(pin.number))
      throw new Error(`Ambiguous symbol pin number: ${pin.number}.`);
    numbers.add(pin.number);
    return {
      id: `p${i + 1}`,
      number: pin.number,
      name: pin.name,
      sym: {
        unit: pin.unit,
        style: 1,
        at: { ...pin.at },
        rot: pin.rot,
        length: pin.length,
        type: pin.type,
        hide: pin.hide,
      },
    };
  });
  const graphics = library.graphics
    .filter((g) => g.style === 0 || g.style === bodyStyle)
    .map((g) => ({ ...g, style: 1 }));
  const footprint = strOf(property("Footprint")?.items[2]) || undefined;
  return {
    value: strOf(property("Value")?.items[2]) || library.id,
    symbol,
    ...(footprint ? { footprint } : {}),
    ...(library.powerSymbol ? { powerSymbol: true } : {}),
    pins,
    units: Math.max(1, ...chosenPins.map((p) => p.unit), ...graphics.map((g) => g.unit)),
    symbolArtwork: importSymbolArtwork({ ...library, graphics }),
  };
}

/**
 * Add a part from a library. `libraryName` is the library's nickname (`Device`), the first half of the part's symbol
 * ref. `libraryPath`, when the library is a file in the drive, is that file's path relative to the circuit's file: the
 * part names it (`library`), so a circuit in code can name the symbol by ref instead of copying it.
 */
export function addLibraryPart(
  graph: OpGraph,
  library: LibSymbol,
  libraryName: string,
  bodyStyle = 1,
  libraryPath?: string,
) {
  const property = (name: string) =>
    childrenOf(library.node, "property").find((p) => strOf(p.items[1]) === name);
  const prefix = strOf(property("Reference")?.items[2]).replace(/[?\d]+$/g, "") || "U";
  const existing = new Set(readParts(graph).map((p) => p.params.ref));
  let index = 1;
  while (existing.has(`${prefix}${index}`) || graph.nodes[`${prefix}${index}`]) index++;
  const id = `${prefix}${index}`;
  const params: EdaPartParams = {
    ref: id,
    ...libraryPartParams(library, `${libraryName}:${library.id}`, bodyStyle),
    ...(libraryPath ? { library: libraryPath } : {}),
  };
  return {
    part: id,
    graph: {
      ...graph,
      nodes: {
        ...graph.nodes,
        [id]: {
          id,
          type: partTypeFor(params.pins),
          label: id,
          inputs: params as unknown as Record<string, unknown>,
        },
      },
    },
  };
}

/** A library-part wire end a schematic in code declares before its library is read: the part, and a pin by number. */
export const LIBRARY_PIN_PORT = "pin:";

/** The libraries a circuit's parts name and has not read yet (their paths, relative to the circuit's file). */
export function librariesNamed(graph: OpGraph): string[] {
  const out = new Set<string>();
  for (const part of readParts(graph)) if (part.params.library && !part.params.pins.length) out.add(part.params.library);
  return [...out];
}

/**
 * Each part that names its library and has no pins yet gets them from that library, as `addLibraryPart` gives them:
 * its pins, units, body, power flag and footprint (its value is the library's when it declares none). Each of its
 * placements gets the type and label of the unit it shows, and each wire end that names a pin by number (`pin:5`,
 * the SDK's) lands on the placement of the unit that has that pin; a pin common to every unit lands on the lowest unit
 * placed. `libraries` are the read libraries by path. A library or symbol that is not there, a unit the symbol does
 * not have, or a pin on no placed unit is an error that names it.
 */
export function resolveLibrarySymbols(graph: OpGraph, libraries: ReadonlyMap<string, ReadonlyMap<string, LibSymbol>>): OpGraph {
  const todo = readParts(graph).filter((p) => p.params.library && !p.params.pins.length);
  if (!todo.length) return graph;
  const nodes: Record<string, GraphNode> = { ...graph.nodes };
  /** part id → pin number → where a wire to it lands. */
  const ends = new Map<string, Map<string, PortBinding>>();
  for (const part of todo) {
    const { ref, library, symbol } = part.params;
    const lib = libraries.get(library!);
    if (!lib) throw new Error(`${ref}: its library ${library} cannot be read`);
    const name = /^[^:]+:(.+)$/.exec(symbol ?? "")?.[1] ?? "";
    const sym = lib.get(name);
    if (!sym) throw new Error(`${ref}: ${library} has no symbol ${name || "(none)"} (${symbol ?? "no symbol"})`);
    const own = libraryPartParams(sym, symbol!);
    const inputs = { ...own, ...part.node.inputs, pins: own.pins, units: own.units, symbolArtwork: own.symbolArtwork, value: part.params.value ?? own.value };
    const resolved = { ...part.node, type: partTypeFor(own.pins), inputs };
    nodes[part.node.id] = resolved;
    const placed = new Map<number, GraphNode>();
    for (const node of Object.values(graph.nodes)) {
      if (!isPlacementType(node.type)) continue;
      const bound = (node.inputs[PART_PORT] as { wire?: PortBinding } | undefined)?.wire;
      if (bound?.node !== part.node.id) continue;
      const pp = placementParams(node);
      if (pp.unit < 1 || pp.unit > own.units) throw new Error(`${ref}: ${symbol} has ${own.units === 1 ? "one unit" : `units 1 to ${own.units}`}, not unit ${pp.unit}`);
      const pins = unitPins({ node: resolved, params: inputs as unknown as EdaPartParams } as never, pp.unit, pp.style);
      nodes[node.id] = { ...node, type: schSymbolTypeFor(pins.map((p) => p.id)), label: `${ref}${own.units > 1 ? String.fromCharCode(64 + pp.unit) : ""}` };
      placed.set(pp.unit, node);
    }
    const lowest = [...placed.keys()].sort((a, b) => a - b)[0];
    const byNumber = new Map<string, PortBinding>();
    for (const pin of own.pins) {
      const unit = pin.sym?.unit ?? 0;
      const at = placed.get(unit === 0 ? (lowest ?? -1) : unit);
      if (at) byNumber.set(pin.number, { node: at.id, port: pin.id });
    }
    ends.set(part.node.id, byNumber);
  }
  const rebind = (b: PortBinding, onPart: boolean): PortBinding => {
    const pins = ends.get(b.node);
    if (!pins || !b.port.startsWith(LIBRARY_PIN_PORT)) return b;
    const number = b.port.slice(LIBRARY_PIN_PORT.length);
    // A stored net names the part's own pin; a wire lands on the placement of the unit that has it.
    if (onPart) {
      const pin = (nodes[b.node]!.inputs.pins as EdaPin[]).find((p) => p.number === number);
      if (!pin) throw new Error(`${String(nodes[b.node]!.inputs.ref)} (${String(nodes[b.node]!.inputs.symbol)}) has no pin ${number}`);
      return { node: b.node, port: pin.id };
    }
    const to = pins.get(number);
    if (to) return to;
    const part = readParts({ ...graph, nodes }).find((p) => p.node.id === b.node)!;
    const pin = part.params.pins.find((p) => p.number === number);
    throw new Error(
      pin
        ? `${part.params.ref}'s pin ${number} is on unit ${pin.sym?.unit}, which is not placed`
        : `${part.params.ref} (${part.params.symbol}) has no pin ${number}`,
    );
  };
  for (const node of Object.values(nodes)) {
    let changed = false;
    const inputs: Record<string, unknown> = {};
    for (const [port, v] of Object.entries(node.inputs)) {
      const w = v as { wire?: PortBinding };
      if (w && typeof w === "object" && w.wire && ends.has(w.wire.node)) {
        inputs[port] = { ...w, wire: rebind(w.wire, node.type === "eda.net") };
        changed = true;
      } else inputs[port] = v;
    }
    if (changed) nodes[node.id] = { ...node, inputs };
  }
  return { ...graph, nodes };
}

/**
 * A `.kicad_sym` holding the symbols these parts name, as each part holds its library's copy: its pins (number, name,
 * type, unit, where each is drawn), its drawn body (`exportSymbolArtwork`) and its power flag. It is a circuit's own
 * library when the library a part came from is not a file in the drive (an import copies a library symbol into the
 * part): written once, beside the circuit, so code can name the symbol by ref. Refused, naming the part: a pin with
 * no drawing, two parts that name one symbol with other pins.
 */
export function writeSymbolLibrary(parts: readonly EdaPartParams[]): string {
  const bySymbol = new Map<string, EdaPartParams>();
  /** The drawn bodies of each symbol, by its name. */
  const drawn = new Map<string, NonNullable<EdaPartParams["symbolArtwork"]>>();
  const pinKey = (p: EdaPartParams) => JSON.stringify(p.pins.map((x) => [x.number, x.name ?? "", x.sym?.unit, x.sym?.at, x.sym?.rot, x.sym?.length, x.sym?.type]));
  for (const part of parts) {
    const name = /^[^:]+:(.+)$/.exec(part.symbol ?? "")?.[1];
    if (!name) throw new Error(`${part.ref} names no library symbol`);
    const bare = part.pins.find((p) => !p.sym);
    if (bare) throw new Error(`${part.ref}'s pin ${bare.number} has no drawing on the sheet, so its symbol (${part.symbol}) cannot be a library symbol`);
    const seen = bySymbol.get(name);
    if (seen && pinKey(seen) !== pinKey(part)) throw new Error(`${seen.ref} and ${part.ref} both name the symbol ${name} with other pins`);
    bySymbol.set(name, part);
    // The symbol's drawn body, once (a second part of one symbol has the same body).
    if (!drawn.has(name)) drawn.set(name, part.symbolArtwork ?? []);
  }
  const q = (s: string) => JSON.stringify(s);
  const n = (v: number) => String(Math.round(v * 1e4) / 1e4);
  const out = ["(kicad_symbol_lib (version 20231120) (generator commandagi)"];
  for (const [name, part] of [...bySymbol].sort(([a], [b]) => a.localeCompare(b))) {
    const prefix = part.ref.replace(/[?\d]+$/g, "").replace(/^#/, "") || "U";
    out.push(`  (symbol ${q(name)}${part.powerSymbol ? " (power)" : ""} (in_bom yes) (on_board yes)`);
    out.push(`    (property "Reference" ${q(prefix)} (at 0 0 0) (effects (font (size 1.27 1.27))))`);
    out.push(`    (property "Value" ${q(name)} (at 0 0 0) (effects (font (size 1.27 1.27))))`);
    const bodies = new Map<string, string[]>();
    for (const pin of part.pins) {
      const s = pin.sym!;
      // The part holds the body end and the outward direction; KiCad, the connection point and the way to the body.
      const a = (s.rot * Math.PI) / 180, length = s.length ?? 2.54;
      const x = s.at.x + Math.cos(a) * length, y = s.at.y + Math.sin(a) * length;
      const key = `${name}_${s.unit}_${s.style ?? 0}`;
      bodies.set(key, [
        ...(bodies.get(key) ?? []),
        `      (pin ${s.type ?? "passive"} line (at ${n(x)} ${n(y)} ${(s.rot + 180) % 360}) (length ${n(length)})${s.hide ? " hide" : ""} (name ${q(pin.name ?? "")}) (number ${q(pin.number)}))`,
      ]);
    }
    // The drawn body goes in the body of its unit and style, with that body's pins.
    for (const artwork of drawn.get(name) ?? []) {
      const key = `${name}_${artwork.unit}_${artwork.style}`;
      bodies.set(key, [...(bodies.get(key) ?? []), ...exportSymbolArtwork(artwork)]);
    }
    for (const [key, pins] of [...bodies].sort(([a], [b]) => a.localeCompare(b))) out.push(`    (symbol ${q(key)}`, ...pins, "    )");
    out.push("  )");
  }
  out.push(")", "");
  return out.join("\n");
}

/**
 * A symbol library chosen on this computer, written beside the circuit under its own name (`Device.kicad_sym`): a
 * library's nickname is its file's name (the part's symbol ref is `<name>:<symbol>`), so the file keeps it. The part
 * then names that path, as it names a library in the drive, and a circuit in code names the symbol by its ref instead
 * of copying it.
 */
export function writtenLibrary(fileName: string): { library: string; path: string } {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  if (!/\.kicad_sym$/i.test(base)) throw new Error(`${base} is not a .kicad_sym file.`);
  const name = base.slice(0, -".kicad_sym".length);
  // The nickname may hold neither half of a path: it is also what a part's `symbol` ref starts with.
  if (!name || /[:\\/]/.test(name)) throw new Error(`${base} names no library.`);
  return { library: base, path: base };
}

/**
 * What the schematic's library panel does with a library chosen on this computer when the circuit is code: write the
 * file beside the circuit (the panel's `writeSibling`) unless a file of that name is there with the same text. A file
 * of that name with other text is not overwritten: the caller says so (`exists`), naming the path. `read` is the
 * panel's `readSibling`, by a path from the circuit's file.
 */
export async function libraryBeside(input: {
  fileName: string;
  text: string;
  read: (path: string) => Promise<ArrayBuffer | Uint8Array | string | null | undefined>;
  write: (path: string, data: string, mime?: string) => Promise<unknown>;
}): Promise<{ exists: true; path: string } | { exists: false; library: string; path: string }> {
  const named = writtenLibrary(input.fileName);
  const there = await input.read(named.path);
  const text = typeof there === "string" ? there : there == null ? null : new TextDecoder().decode(there);
  if (text != null && text !== input.text) return { exists: true, path: named.path };
  if (text == null) await input.write(named.path, input.text, "text/plain");
  return { exists: false, ...named };
}

/**
 * A footprint file chosen on this computer, written beside the circuit: `<stem>.pretty/<name>.kicad_mod`. The part
 * then names it by its ref (`<stem>:<name>`) and that folder, as a footprint in the drive is named, so a board in
 * code says it and the file's pads and artwork are read from beside the circuit (docs/formats.md § a board in code).
 */
export function writtenFootprint(stem: string, fileName: string): { footprint: string; library: string; path: string } {
  const base = fileName.split(/[\\/]/).pop() ?? fileName;
  if (!/\.kicad_mod$/i.test(base)) throw new Error(`${base} is not a .kicad_mod file.`);
  const name = base.slice(0, -".kicad_mod".length);
  // A footprint's file name is its name, and its ref is `<library>:<name>`: neither half may hold a path.
  if (!name || /[:\\/]/.test(name)) throw new Error(`${base} names no footprint.`);
  const library = `${stem}.pretty`;
  return { footprint: `${stem}:${name}`, library, path: `${library}/${name}.kicad_mod` };
}

const withoutKey = (o: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/**
 * A footprint from a library's `.kicad_mod` text. `named`, when the library is a `.pretty` folder in the drive: the
 * part names the footprint by its ref (`Package_SO:SOIC-8`) and that folder, so a board in code says it by ref.
 */
export function assignLibraryFootprint(graph: OpGraph, id: string, text: string, named?: { footprint: string; library: string }): OpGraph {
  const part = readParts(graph).find((p) => p.node.id === id);
  if (!part || part.params.powerSymbol) throw new Error("Select a physical component first.");
  const footprint = instantiateFootprint(text, {
    ref: part.params.ref,
    value: part.params.value,
    at: { x: 0, y: 0 },
    layer: "F.Cu",
  });
  // A library file's own version and generator say what wrote the library, not what the footprint is (KiCad drops
  // them when it places one on a board).
  for (const tag of ["version", "generator", "generator_version"]) removeChildren(footprint, tag);
  // Some library footprints omit display text. The import boundary still needs the exact component reference; the
  // footprint does not gain it.
  const reference = parse(`(property "Reference" ${JSON.stringify(part.params.ref)})`);
  const unnamed =
    !childrenOf(footprint, "property").some((p) => strOf(p.items[1]) === "Reference") &&
    !childrenOf(footprint, "fp_text").some((p) => strOf(p.items[1]) === "reference");
  if (unnamed) footprint.items.push(reference);
  const imported = importKicad({ pcbText: serialize(node("kicad_pcb", footprint)) });
  const physical = readParts(imported.graph)[0];
  if (!physical) throw new Error("The footprint contains no physical pads.");
  if (unnamed && physical.params.foreign) {
    const added = physical.params.foreign.findIndex((f) => serialize(f) === serialize(reference));
    if (added >= 0) physical.params.foreign = physical.params.foreign.filter((_, i) => i !== added);
  }
  // Pads by number, in the file's order. A number may repeat (KiCad's mechanical pads have none): the part's pins of
  // that number take its pads in order, so a part brought in from a board finds its own pads again.
  const pads = new Map<string, (typeof physical.params.pins)[number][]>();
  for (const pin of physical.params.pins) pads.set(pin.number, [...(pads.get(pin.number) ?? []), pin]);
  // The part's own pins: a footprint assigned before left its further pads, which this footprint replaces.
  const own = part.params.pins.filter((p) => p.padOf === undefined);
  const pinsOf = new Map<string, number>();
  for (const pin of own) pinsOf.set(pin.number, (pinsOf.get(pin.number) ?? 0) + 1);
  for (const [number, list] of pads) {
    if (number === "") continue;
    if (!pinsOf.has(number)) throw new Error(`Footprint pad ${number} has no matching symbol pin.`);
    // Fewer pads than pins of a number (more than one pad): which pin takes which pad is not said.
    if (list.length > 1 && list.length < pinsOf.get(number)!) throw new Error(`Ambiguous footprint pad number: ${number}.`);
  }
  const used = new Map<string, number>();
  const pins: EdaPin[] = own.map((pin) => {
    const list = pads.get(pin.number) ?? [];
    const k = used.get(pin.number) ?? 0;
    used.set(pin.number, k + 1);
    const pad = (list.length > 1 ? list[k] : list[0])?.pad;
    if (!pad) throw new Error(`Symbol pin ${pin.number} has no matching footprint pad.`);
    return { ...pin, pad };
  });
  // More pads of a number than pins of it (a tab, an exposed pad): the rest are further pads of its first pin, on its
  // net (KiCad's rule: pads of one number are one net).
  const taken = new Set(pins.map((p) => p.id));
  for (const [number, list] of pads) {
    if (number === "") {
      // A pad with no number (a paste window, a mechanical pad) is on no pin and no net. A part brought in from a
      // board already has a socket for each (its pins of no number take them, above); the rest are the board's.
      list.slice(pinsOf.get("") ?? 0).forEach((x, i) => {
        let id = `pad${i + 1}`;
        for (let n = 2; taken.has(id); n++) id = `pad${i + 1}_${n}`;
        taken.add(id);
        pins.push({ id, number: "", pad: x.pad!, padOf: "" });
      });
      continue;
    }
    const k = pinsOf.get(number)!;
    if (list.length <= k) continue;
    const first = pins.find((p) => p.number === number)!;
    list.slice(k).forEach((x, i) => {
      let id = `${first.id}_pad${k + i + 1}`;
      for (let n = 2; taken.has(id); n++) id = `${first.id}_pad${k + i + 1}_${n}`;
      taken.add(id);
      pins.push({ id, number, ...(first.name ? { name: first.name } : {}), pad: x.pad!, padOf: first.id });
    });
  }
  const inputs = {
    ...withoutKey(part.node.inputs, "footprintLibrary"),
    pins,
    footprint: named?.footprint ?? physical.params.footprint,
    ...(named ? { footprintLibrary: named.library } : {}),
    boardArtwork: physical.params.boardArtwork,
    attr: physical.params.attr,
  };
  // The footprint's forms under the part's own fields (its MPN stays the schematic's).
  return { ...graph, nodes: { ...graph.nodes, [id]: withFootprintForms(part.node, inputs, physical.params.foreign ?? []) } };
}
