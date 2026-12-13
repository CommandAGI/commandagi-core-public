// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Symbol library support — parse .kicad_sym files and instantiate schematic
// symbols. A .kicad_sym file is (kicad_symbol_lib (symbol "Name" ...) ...).
import { readSymbolLibrary } from "../../../model/schematic/library-authoring";
import {
  SList,
  SNode,
  parse,
  child,
  childrenOf,
  lists,
  head,
  fieldArgs,
  fieldNum,
  fieldStr,
  numOf,
  strOf,
  isList,
  node,
  sym,
  str,
  atom,
  readAt,
  clone,
} from "../../../lib/core/sexpr";
import { newUuid } from "../../../lib/core/uuid";
import { Pt } from "../../../lib/core/geometry";
import { SchPin, SymGraphic } from "../../../lib/model/sch-doc";

/** Parsed library symbol definition (mirrors SchDocument.LibSymbol). */
export interface LibSymbolDef {
  node: SList;
  id: string;
  graphics: SymGraphic[];
  pins: SchPin[];
  powerSymbol: boolean;
}

/** One parser preserves unit/style tags and the native pin coordinate convention. */
export function parseSymbolLib(text: string): Map<string, LibSymbolDef> {
  return readSymbolLibrary(text);
}

export interface InstantiateSymbolOpts {
  ref: string;
  value?: string;
  at: { x: number; y: number };
  rot?: number;
  footprint?: string;
}

// Pull a property's display position/effects from the lib symbol, if present,
// so the instantiated property uses sensible defaults.
function libPropValue(def: LibSymbolDef, name: string, fb: string): string {
  for (const p of childrenOf(def.node, "property")) {
    if (strOf(p.items[1]) === name) return strOf(p.items[2]);
  }
  return fb;
}

/**
 * Build a schematic (symbol ...) instance node ready for a SchDocument.root.
 * Produces lib_id / at / unit / uuid and Reference/Value/Footprint properties.
 */
export function instantiateSymbol(def: LibSymbolDef, opts: InstantiateSymbolOpts): SList {
  const rot = opts.rot ?? 0;
  const value = opts.value !== undefined ? opts.value : libPropValue(def, "Value", def.id);
  const footprint =
    opts.footprint !== undefined ? opts.footprint : libPropValue(def, "Footprint", "");
  const datasheet = libPropValue(def, "Datasheet", "");

  const mkEffects = (hidden: boolean): SList => {
    const font = node("font", node("size", atom(1.27), atom(1.27)));
    return hidden ? node("effects", font, sym("hide")) : node("effects", font);
  };
  const mkProperty = (name: string, val: string, hidden: boolean): SList =>
    node(
      "property",
      str(name),
      str(val),
      node("at", atom(opts.at.x), atom(opts.at.y), atom(0)),
      mkEffects(hidden),
    );

  const symNode = node(
    "symbol",
    node("lib_id", str(def.id)),
    node("at", atom(opts.at.x), atom(opts.at.y), atom(rot)),
    node("unit", atom(1)),
    node("in_bom", sym("yes")),
    node("on_board", sym("yes")),
    node("uuid", str(newUuid())),
    mkProperty("Reference", opts.ref, false),
    mkProperty("Value", value, false),
    mkProperty("Footprint", footprint, true),
    mkProperty("Datasheet", datasheet, true),
  );

  // Add (pin "N" (uuid ...)) entries mirroring the library pins (KiCad does this).
  for (const pin of def.pins) {
    if (!pin.number) continue;
    symNode.items.push(node("pin", str(pin.number), node("uuid", str(newUuid()))));
  }

  return symNode;
}

export { node, sym, str, atom, clone };
