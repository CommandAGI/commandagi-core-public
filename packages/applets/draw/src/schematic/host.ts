/**
 * WHO PERFORMS A BINDING GESTURE — the seam between the schematic TOOLBAR and the document that
 * actually holds nets.
 *
 * ── WHY THIS EXISTS AT ALL ──────────────────────────────────────────────────────────────────────
 *
 * `TOOLS_BY_MODE.schematic` declares four tools — wire, symbol, junction, netlabel — and each of them
 * is a BINDING gesture rather than a drawing one. Draw cannot perform any of them: a wire binds two
 * TERMINALS and a symbol places a UNIT of a part, and terminals, units and parts are
 * `@commandagi/app-eda`'s vocabulary, which sits ABOVE this package and can never be imported from
 * it. So the toolbar declares the gesture and a HOST performs it.
 *
 * This is not a nicety. Without it the four tools fell through Draw's `create` path, which builds a
 * SHAPE from a drag — and a shape is exactly what a wire must not be. The result was a toolbar
 * button that looked armed, a drag between two pins that produced nothing, and no message: the
 * "looks connected and is not" state, arriving through the UI instead of through the netlist.
 *
 * ── THE CONTRACT IS POINT-IN, OUTCOME-OUT, AND THAT IS DELIBERATE ───────────────────────────────
 *
 * The editor hands over DOCUMENT POINTS and never a snap, a terminal name or a node id. Everything
 * between "the pointer was here" and "these two terminals are bound" — the hit test, the ambiguity
 * refusal when two terminals are drawn at one point, the grid check, the binding law itself — is the
 * host's, in one place, next to the document it writes. An editor that resolved the snap itself
 * would be a second implementation of the one thing this whole mode exists to state once.
 *
 * ── AND A REFUSAL IS A RESULT ───────────────────────────────────────────────────────────────────
 *
 * Every method returns an outcome, never `void` and never a thrown string. A gesture that cannot be
 * performed says WHICH one and WHY, and the editor shows that sentence. "Nothing happened" is not a
 * state this contract can express — which is the same law {@link bindSchematicEndpoint} states one
 * layer down, carried up to the surface the user actually touches.
 *
 * PURE INTERFACE: no DOM, no graph, no IO. See `packages/applets/eda/src/model/schematic/host.ts` for
 * the implementation over the circuit op-graph.
 */

import type { SheetPoint } from "./grid.js";

/** What a gesture did, or what stopped it. There is no third answer and no silent no-op. */
export type SchematicGesture =
  | { readonly kind: "ok"; /** What the gesture produced, for the editor to select. */ readonly node: string }
  | { readonly kind: "refused"; readonly code: string; readonly detail: string };

/**
 * THE BINDING GESTURES, as the schematic toolbar performs them — four that CREATE and one that UNDOES.
 *
 * One method per declared tool, and {@link import("../ui/modes.js").TOOLS_BY_MODE}'s schematic
 * entry is checked against these names by `modes.test.ts` — a tool with no method here is a button
 * that cannot act, which is the defect this file was added to delete.
 *
 * {@link SchematicHost.remove} is the one method that is NOT a tool: Delete is a key, not a toolbar
 * button, so it has no `TOOLS_BY_MODE` entry and is deliberately absent from
 * {@link SCHEMATIC_GESTURE_OF}. It is here because a contract of four CREATE gestures and no removal
 * is a document that can only grow — and because `deleteSelected` operates on Draw's OWN op-graph,
 * so on a sheet, whose nodes live in the host's document, the Delete key was a SILENT NO-OP. That is
 * the same defect this file was written to delete ("a button that looked armed and produced
 * nothing"), arriving through the keyboard instead of through the toolbar.
 */
export interface SchematicHost {
  /** WIRE: bind the terminals under two points. Refuses when either end is not a terminal. */
  connect(a: SheetPoint, b: SheetPoint): SchematicGesture;
  /** JUNCTION: place the vertex a wire may end at. */
  placeVertex(at: SheetPoint): SchematicGesture;
  /**
   * SYMBOL: place the host's currently chosen library symbol. The CHOICE is the host's — a picker
   * belongs beside the library, not in a generic canvas — and "nothing is chosen" is a refusal.
   */
  placeSymbol(at: SheetPoint): SchematicGesture;
  /** NETLABEL: name whatever is under the point. Refuses on empty space and on an empty name. */
  nameNet(at: SheetPoint, text: string): SchematicGesture;
  /**
   * DELETE one node of the sheet, and everything that named it.
   *
   * Not a tool — the Delete key — and the only gesture that takes something back. Removing a wire
   * SPLITS the nets it was holding together with nothing to re-derive, because the nets were never
   * stored; that property is why the topology is the model and a net table is not.
   *
   * Returns the node it removed, so a refusal ("that is not a node in this document") is a sentence
   * rather than nothing happening.
   */
  remove(node: string): SchematicGesture;
}

/** The gesture each schematic tool performs, so "declared" and "performable" cannot drift apart. */
export const SCHEMATIC_GESTURE_OF = {
  wire: "connect",
  junction: "placeVertex",
  symbol: "placeSymbol",
  netlabel: "nameNet",
} as const satisfies Record<string, keyof SchematicHost>;

/** The tool ids this contract covers. */
export type SchematicToolId = keyof typeof SCHEMATIC_GESTURE_OF;

/**
 * The refusal an editor states when a schematic tool is used with NO host attached.
 *
 * It is a refusal and not a disabled button on purpose: the mode is real, the document just is not
 * one that holds nets. Saying so names what failed; graying the button out says nothing.
 */
export const NO_SCHEMATIC_HOST = (tool: string): SchematicGesture => ({
  kind: "refused",
  code: "schematic-host-absent",
  detail:
    `the "${tool}" tool binds terminals of a document that holds nets, and this canvas has no ` +
    `schematic host attached. Open a circuit (.sch.tsx) to draw a sheet; a .draw.tsx has no terminals to ` +
    `bind, and drawing a wire-shaped line on one would connect nothing.`,
});
