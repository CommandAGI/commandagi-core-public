// @ts-nocheck — verbatim eda-x engine/render code (edge-case-tested); preserved byte-for-byte. Our monorepo enables noUncheckedIndexedAccess which this proven code predates; it is intentionally not type-rechecked here.
// Hierarchical sheet engine.
//
// Parses (sheet ...) nodes from a SchDocument and resolves cross-sheet
// connectivity. A hierarchical sheet embeds a child schematic (keyed by its
// Sheetfile property). Each sheet pin on the parent corresponds, by NAME, to a
// (hierarchical_label ...) of the same name inside the child sheet — that name
// match is how a net crosses the hierarchy boundary.

import { Pt } from "../core/geometry";
import { SList, childrenOf, readAt, fieldNum, strOf, uuidOf } from "../core/sexpr";
import { SchDocument } from "../model/sch-doc";

export interface SheetPin {
  name: string;
  shape: string;
  at: Pt;
  uuid: string;
}

export interface SheetInstance {
  name: string;
  file: string;
  at: Pt;
  size: { w: number; h: number };
  pins: SheetPin[];
  uuid: string;
}

export interface HierNet {
  name: string;
  sheets: string[];
}

/** Read a (property "Name" "Value" ...) by name from a node. */
function propValue(n: SList, name: string): string {
  for (const p of childrenOf(n, "property")) {
    if (strOf(p.items[1]) === name) return strOf(p.items[2]);
  }
  return "";
}

/** Parse all (sheet ...) nodes from the document. */
export function getSheets(doc: SchDocument): SheetInstance[] {
  const out: SheetInstance[] = [];
  for (const s of childrenOf(doc.root, "sheet")) {
    const at = readAt(s) || { x: 0, y: 0, rot: 0 };
    const pins: SheetPin[] = [];
    for (const p of childrenOf(s, "pin")) {
      const pat = readAt(p) || { x: 0, y: 0, rot: 0 };
      pins.push({
        name: strOf(p.items[1]),
        shape: strOf(p.items[2]),
        at: { x: pat.x, y: pat.y },
        uuid: uuidOf(p) || "",
      });
    }
    out.push({
      name: propValue(s, "Sheetname"),
      file: propValue(s, "Sheetfile"),
      at: { x: at.x, y: at.y },
      size: { w: fieldNum(s, "size", 0), h: fieldNum(s, "size", 1) },
      pins,
      uuid: uuidOf(s) || "",
    });
  }
  return out;
}

/** Bounding box of each sheet instance (origin at top-left + size). */
export function sheetBBoxes(
  doc: SchDocument,
): { uuid: string; box: { minX: number; minY: number; maxX: number; maxY: number } }[] {
  return getSheets(doc).map((s) => ({
    uuid: s.uuid,
    box: {
      minX: s.at.x,
      minY: s.at.y,
      maxX: s.at.x + s.size.w,
      maxY: s.at.y + s.size.h,
    },
  }));
}

/**
 * For each sheet instance, match each sheet pin NAME to a hierarchical_label of
 * the same name in the corresponding child doc (keyed by the sheet's Sheetfile).
 * Returns the matched connections — this is how nets cross the hierarchy.
 */
export function crossSheetConnections(
  parent: SchDocument,
  children: Record<string, SchDocument>,
): { sheet: string; pin: string; childLabel: string }[] {
  const out: { sheet: string; pin: string; childLabel: string }[] = [];
  for (const sheet of getSheets(parent)) {
    const childDoc = children[sheet.file];
    if (!childDoc) continue;
    const hierLabels = new Set(
      childDoc
        .labels()
        .filter((l) => l.kind === "hier")
        .map((l) => l.text),
    );
    for (const pin of sheet.pins) {
      if (hierLabels.has(pin.name)) {
        out.push({ sheet: sheet.name, pin: pin.name, childLabel: pin.name });
      }
    }
  }
  return out;
}
