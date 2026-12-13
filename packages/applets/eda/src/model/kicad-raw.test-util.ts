/**
 * A RAW READING OF `.kicad_pcb` TEXT for tests: the s-expression forms only, sharing no code with the
 * importer, so a test can check the importer and the exporter against something that is not themselves.
 */
import { child, childrenOf, head, numOf, parse, strOf, type SList } from "../lib/core/sexpr";
import { projectBoard, type DocumentBoard } from "../lib/model/board-view";
import { importKicad } from "./kicad-import";
import { admitBoardContacts } from "./conductor-bindings";

export interface RawPad {
  number: string;
  net: number;
  netName: string;
  /** Footprint-local, as the file states it. */
  at: { x: number; y: number; rot: number };
  /** On the board: KiCad's own `footprint at + rotate(local, footprint rot)`. */
  board: { x: number; y: number };
}
export interface RawFootprint {
  ref: string;
  uuid: string;
  layer: string;
  at: { x: number; y: number; rot: number };
  pads: RawPad[];
}
export interface RawBoard {
  root: SList;
  footprints: RawFootprint[];
  /** Net code by name, from the board's own `(net N "name")` table. */
  netCode: Map<string, number>;
  thickness: number | undefined;
  copperLayers: string[];
  /** How many top-level forms of each tag the board carries. */
  count(tag: string): number;
}

function at(form: SList): { x: number; y: number; rot: number } {
  const a = child(form, "at");
  return { x: numOf(a?.items[1]), y: numOf(a?.items[2]), rot: numOf(a?.items[3], 0) };
}

function refOf(fp: SList): string {
  for (const form of fp.items) {
    if (head(form) === "property" && strOf((form as SList).items[1]) === "Reference")
      return strOf((form as SList).items[2]);
    if (head(form) === "fp_text" && strOf((form as SList).items[1]) === "reference")
      return strOf((form as SList).items[2]);
  }
  return "";
}

export function rawKicadBoard(text: string): RawBoard {
  const root = parse(text) as SList;
  const general = child(root, "general");
  const thickness =
    general && child(general, "thickness")
      ? numOf(child(general, "thickness")!.items[1])
      : undefined;
  return {
    root,
    footprints: childrenOf(root, "footprint").map((fp) => {
      const place = at(fp);
      // KiCad's rotation is clockwise in its y-down frame.
      const r = (-place.rot * Math.PI) / 180;
      return {
        ref: refOf(fp),
        uuid: strOf(child(fp, "uuid")?.items[1]),
        layer: strOf(child(fp, "layer")?.items[1]),
        at: place,
        pads: childrenOf(fp, "pad").map((pad) => {
          const local = at(pad);
          // KiCad 9 writes a pad's net by name alone, `(net "GND")`; earlier versions `(net 3 "GND")`.
          const net = child(pad, "net");
          const byName = net?.items.length === 2;
          return {
            number: strOf(pad.items[1]),
            net: byName ? 0 : numOf(net?.items[1], 0),
            netName: strOf(net?.items[byName ? 1 : 2]),
            at: local,
            board: {
              x: place.x + local.x * Math.cos(r) - local.y * Math.sin(r),
              y: place.y + local.x * Math.sin(r) + local.y * Math.cos(r),
            },
          };
        }),
      };
    }),
    netCode: new Map(childrenOf(root, "net").map((n) => [strOf(n.items[2]), numOf(n.items[1])])),
    thickness,
    copperLayers: (child(root, "layers")?.items ?? [])
      .slice(1)
      .map((l) => strOf((l as SList).items[1]))
      .filter((name) => name.endsWith(".Cu")),
    count: (tag) => root.items.filter((n) => head(n) === tag).length,
  };
}

/**
 * `.kicad_pcb` text as the board the tools read: imported, its touching copper admitted as contacts
 * (what opening a KiCad file does, `importLooseEdaBytes`), then projected.
 */
export function importedBoard(text: string): DocumentBoard {
  return projectBoard(admitBoardContacts(importKicad({ pcbText: text }, { id: "test" }).graph));
}
