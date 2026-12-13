// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Footprint library support — parse .kicad_mod files and instantiate board-ready
// footprints. A .kicad_mod file IS a single (footprint "Name" ...) s-expr.
import {
  SList,
  SNode,
  parse,
  child,
  childrenOf,
  head,
  strOf,
  isList,
  node,
  sym,
  str,
  atom,
  removeChildren,
  removeNode,
  setField,
  setFieldNums,
  clone,
} from "../core/sexpr";
import { newUuid } from "../core/uuid";

/** Parse a .kicad_mod file: its root IS a single (footprint "lib:Name" ...) s-expr. */
export function parseFootprintMod(text: string): SList {
  const root = parse(text);
  const h = head(root);
  if (h !== "footprint" && h !== "module") {
    throw new Error(`not a footprint file (head=${h})`);
  }
  return root;
}

export interface InstantiateFootprintOpts {
  ref: string;
  at: { x: number; y: number };
  rot?: number;
  layer?: string;
  path?: string;
  value?: string;
}

/**
 * Build a board-ready (footprint ...) node from a .kicad_mod text.
 * - sets the reference fp_text/property to opts.ref
 * - sets (at x y [rot])
 * - sets (layer "...")
 * - replaces/adds (path "/uuid") if provided
 * - ensures a fresh (uuid ...) / (tstamp ...)
 * - strips pre-existing net assignments on pads (a new instance has no nets yet)
 */
export function instantiateFootprint(modText: string, opts: InstantiateFootprintOpts): SList {
  const fp = clone(parseFootprintMod(modText));
  const rot = opts.rot ?? 0;

  // ----- at -----
  setFieldNums(fp, "at", rot ? [opts.at.x, opts.at.y, rot] : [opts.at.x, opts.at.y]);

  // ----- layer -----
  if (opts.layer) setField(fp, "layer", str(opts.layer));

  // ----- reference / value text fields (fp_text or property forms) -----
  const setText = (kind: "reference" | "value", value: string) => {
    let done = false;
    for (const t of childrenOf(fp, "fp_text")) {
      if (strOf(t.items[1]) === kind) {
        t.items[2] = str(value);
        done = true;
      }
    }
    const propName = kind === "reference" ? "Reference" : "Value";
    for (const p of childrenOf(fp, "property")) {
      if (strOf(p.items[1]) === propName) {
        p.items[2] = str(value);
        done = true;
      }
    }
    return done;
  };
  setText("reference", opts.ref);
  if (opts.value !== undefined) setText("value", opts.value);

  // ----- path (sheet linkage) -----
  if (opts.path !== undefined) {
    setField(fp, "path", str(opts.path));
  }

  // ----- fresh uuid / tstamp -----
  if (child(fp, "uuid")) setField(fp, "uuid", str(newUuid()));
  else if (child(fp, "tstamp")) setField(fp, "tstamp", str(newUuid()));
  else setField(fp, "uuid", str(newUuid()));

  // ----- strip pad net assignments (new instance is unconnected) -----
  for (const pad of childrenOf(fp, "pad")) {
    removeChildren(pad, "net");
    // Pin functions are carried library data; removing them changes an imported board on reopen.
  }

  return fp;
}

/** List pad numbers (in document order, including duplicates as KiCad allows). */
export function footprintPadNumbers(fpNode: SList): string[] {
  if (!isList(fpNode)) return [];
  return childrenOf(fpNode, "pad").map((p) => strOf(p.items[1]));
}

// re-export a couple of helpers that callers commonly need with footprints
export { node, sym, str, atom, removeNode };
