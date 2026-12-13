/**
 * THE SHEET AS A DRAW HOST — the seam that turns a pointer into a binding, and the only place a
 * coordinate is allowed to become a terminal name.
 *
 * `@commandagi/app-draw` declares the four schematic tools and cannot perform any of them: a wire binds
 * two TERMINALS and a symbol places a UNIT of a part, and terminals, units and parts are this
 * package's vocabulary, which sits above Draw and can never be imported from it. So Draw declares
 * `SchematicHost` and this implements it over the circuit op-graph.
 *
 * ── WHY EVERY METHOD TAKES A POINT AND NOT A SNAP ───────────────────────────────────────────────
 *
 * Because the step between them is the dangerous one. `terminalsAt` can return MORE THAN ONE
 * terminal — that is what a flattened multi-unit symbol draws — and an editor that resolved its own
 * snap would almost certainly have written `terminalsAt(...)[0]`, which is a coincidence deciding
 * electricity through the one door in this package that legitimately has coordinates in it. Keeping
 * the resolution here means it happens once, in `snapAt`, which refuses ambiguity by name.
 *
 * ── AND NOTHING HERE DOES NOTHING ───────────────────────────────────────────────────────────────
 *
 * Every method returns `ok` naming the node it made or `refused` naming what failed. That is the
 * same law {@link import("@commandagi/app-draw/schematic").bindSchematicEndpoint} states one layer down,
 * carried to the surface a user actually touches — and it is the half that was missing when the four
 * schematic tools fell through Draw's shape-drag path and produced silence.
 *
 * PURE apart from the `commit` callback: graph in, graph out, no DOM and no IO.
 */

import type { OpGraph } from "@commandagi/document/graph";
import type { SchematicGesture, SchematicHost, SheetPoint } from "@commandagi/app-draw/schematic";
import type { EdaPart } from "../circuit";
import { partIndex } from "./bind";
import { addJunction, connectPins, nameNet, placeSymbolUnit, removeSheetNode } from "./commands";
import { snapAt } from "./scene";
import type { SheetSnap } from "./bind";

export interface SheetHostOptions {
  /** The document as it is now. Read on every gesture, so a host outlives no edit. */
  graph(): OpGraph;
  /** Apply the produced graph. History, autosave and repaint are the editor's; this only produces. */
  commit(next: OpGraph): void;
  /**
   * WHAT THE `symbol` TOOL PLACES — the part node and which of its units.
   *
   * The choice belongs beside the library, not in a generic canvas, so the host is asked for it and
   * "nothing is chosen" is a refusal rather than a default. Placing "the first part in the document"
   * is exactly the nearest fit this arc exists to delete.
   */
  pendingSymbol(): { part: string; unit?: number; rot?: number; mirror?: string } | null;
  /** How close a pointer must be to a drawn terminal, mm. A HIT radius; never a connection test. */
  hitRadiusMm?: number;
}

const refused = (code: string, detail: string): SchematicGesture => ({ kind: "refused", code, detail });

export function sheetHost(opts: SheetHostOptions): SchematicHost {
  const resolve = (
    graph: OpGraph,
    parts: ReadonlyMap<string, EdaPart>,
    at: SheetPoint,
  ): { snap: SheetSnap } | { gesture: SchematicGesture } => {
    const snap = snapAt(graph, parts, { x: at.x, y: at.y }, opts.hitRadiusMm);
    return snap.kind === "refused" ? { gesture: refused(snap.code, snap.detail) } : { snap };
  };

  return {
    connect(a, b) {
      const graph = opts.graph();
      const parts = partIndex(graph);
      const sa = resolve(graph, parts, a);
      if ("gesture" in sa) return sa.gesture;
      const sb = resolve(graph, parts, b);
      if ("gesture" in sb) return sb.gesture;
      const r = connectPins(graph, sa.snap, sb.snap);
      if (r.kind === "refused") return refused(r.code, r.detail);
      opts.commit(r.graph);
      return { kind: "ok", node: r.wire };
    },
    placeVertex(at) {
      const r = addJunction(opts.graph(), { x: at.x, y: at.y }, opts.hitRadiusMm);
      if (r.kind === "refused") return refused(r.code, r.detail);
      opts.commit(r.graph);
      return { kind: "ok", node: r.junction };
    },
    placeSymbol(at) {
      const pending = opts.pendingSymbol();
      if (!pending) {
        return refused(
          "no-symbol-chosen",
          `no library symbol is selected, so there is nothing to place. Choose a part first — ` +
            `placing "the first part in the document" would be a guess, and a symbol nobody chose is ` +
            `a component nobody specified.`,
        );
      }
      const r = placeSymbolUnit(
        opts.graph(),
        {
          part: pending.part,
          ...(pending.unit !== undefined ? { unit: pending.unit } : {}),
          ...(pending.rot !== undefined ? { rot: pending.rot } : {}),
          ...(pending.mirror !== undefined ? { mirror: pending.mirror } : {}),
          at: { x: at.x, y: at.y },
        },
        opts.hitRadiusMm,
      );
      if (r.kind === "refused") return refused(r.code, r.detail);
      opts.commit(r.graph);
      return { kind: "ok", node: r.placement };
    },
    nameNet(at, text) {
      const graph = opts.graph();
      const parts = partIndex(graph);
      const snap = resolve(graph, parts, at);
      if ("gesture" in snap) return snap.gesture;
      const r = nameNet(graph, snap.snap, text);
      if (r.kind === "refused") return refused(r.code, r.detail);
      opts.commit(r.graph);
      return { kind: "ok", node: r.label };
    },
    // THE ONLY GESTURE THAT TAKES SOMETHING BACK, and its absence was load-bearing.
    //
    // `removeSheetNode` existed from this package's first commit with NO path to it: the contract
    // declared four CREATE gestures and Draw's own `deleteSelected` operates on Draw's op-graph,
    // where a sheet's nodes are not. So Delete on a sheet was a silent no-op, and every state a
    // gesture could wrongly create was UNRECOVERABLE rather than merely wrong — which is why
    // `addJunction` accepting a junction on a pin tip bricked that pin instead of being an undo.
    //
    // The refusals in `commands.ts` now stop those states being created at all; this is what makes
    // them a second line rather than the only one.
    remove(node) {
      const r = removeSheetNode(opts.graph(), node);
      if (r.kind === "refused") return refused(r.code, r.detail);
      opts.commit(r.graph);
      // The node the caller asked about. `removed` also names the wires and labels that pointed at
      // it and now say nothing — reported through the refusal-free arm because they are a
      // consequence of the edit, not a separate one.
      return { kind: "ok", node };
    },
  };
}
