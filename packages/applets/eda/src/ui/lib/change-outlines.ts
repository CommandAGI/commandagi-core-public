/**
 * What changed in a circuit (`circuitMarks`, `@commandagi/world/design-diff.js`) → the boxes the sheet outlines, in
 * sheet coordinates, each with its change: every placement of a part added, changed or rewired (a pin of it on another
 * net; a part moved on the board only is the board's to paint), and every wire of a net added, renamed or changed. The marks name parts by reference and nets by name, so the
 * sheet finds them by the same names its own nets have (`sheetNets`); a wire is on the net of the pins it joins.
 */
import type { OpGraph } from "@commandagi/document/graph";
import { wireOf } from "@commandagi/document/graph";
import type { Rect } from "@commandagi/2d-core/2d/geometry";
import type { CircuitMarks } from "@commandagi/world/design-diff.js";
import { partIndex } from "../../model/schematic/bind";
import { isPlacementType, sheetTopology } from "../../model/schematic/sheet";
import { readParts } from "../../model/circuit";
import { sheetNodeRects } from "./peer-outlines";
import type { SheetView } from "./sheet-view";

export interface SheetChangeOutline {
  /** The graph node outlined: a placement or a wire. */
  node: string;
  rect: Rect;
  change: string;
  /** The part's reference, or the net's name. */
  name: string;
  kind: "part" | "net";
}

export function sheetChangeOutlines(marks: CircuitMarks, view: SheetView, graph: OpGraph): SheetChangeOutline[] {
  const rects = sheetNodeRects(view.scene);
  const out: SheetChangeOutline[] = [];
  const partByRef = new Map(readParts(graph).map((p) => [p.params.ref, p.node.id]));
  for (const [ref, change] of Object.entries(marks.parts)) {
    const part = partByRef.get(ref);
    // A part moved on the board only is the same on the sheet: the board paints it.
    if (!part || change === "moved") continue;
    for (const n of Object.values(graph.nodes))
      if (isPlacementType(n.type) && wireOf(n, "part")?.node === part && rects.has(n.id))
        out.push({ node: n.id, rect: rects.get(n.id)!, change, name: ref, kind: "part" });
  }
  if (!Object.keys(marks.nets).length) return out;
  // Each end of a link on a net: from the pins the sheet's nets hold, across the links until nothing more is learned.
  const netOf = new Map<string, string>();
  for (const net of view.nets) for (const pin of net.pins) netOf.set(pin.key, net.name);
  const links = sheetTopology(graph, partIndex(graph)).links;
  for (let learned = true; learned; ) {
    learned = false;
    for (const l of links) {
      const a = netOf.get(l.a), b = netOf.get(l.b);
      if (a && !b) (netOf.set(l.b, a), (learned = true));
      else if (b && !a) (netOf.set(l.a, b), (learned = true));
    }
  }
  const seen = new Set<string>();
  for (const l of links) {
    const name = netOf.get(l.a) ?? netOf.get(l.b);
    const change = name !== undefined ? marks.nets[name] : undefined;
    if (!change || seen.has(l.wire) || !rects.has(l.wire)) continue;
    seen.add(l.wire);
    out.push({ node: l.wire, rect: rects.get(l.wire)!, change, name: name!, kind: "net" });
  }
  return out;
}
