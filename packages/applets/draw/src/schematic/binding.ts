/**
 * L3 IN THE SCHEMATIC MODE — A SNAP MUST BIND, OR BE REFUSED. Draw gains BINDING, not COINCIDENCE.
 *
 * ── WHY THIS IS IN DRAW AND WHY IT SAYS NOTHING ABOUT ELECTRICITY ────────────────────────────────
 *
 * The schematic mode is a Draw mode over the one shared canvas and selection engine. What Draw has
 * to gain for it is a CONNECTION MODEL, and the connection model is not electrical: it is
 * "an endpoint of a link names a terminal of a holder, and its position is that terminal's". Nets,
 * pins, units, copper and ERC are `@commandagi/app-eda`'s, over this.
 *
 * Draw's `connector` op is the near miss worth naming. Its ends bind to a NODE through a real graph
 * edge — and then resolve to `anchorPoint(bounds, …)`, with `dx`/`dy` used raw when the bound node is
 * missing. That is a geometric endpoint with a coordinate fallback, which is fine for a diagram edge
 * (where "near the left side of that box" is the whole meaning) and is exactly wrong for a wire,
 * where a coordinate that disagrees with the terminal is a design that LOOKS connected and is not.
 *
 * ── THE TWO STATES, AND THE THIRD ONE THAT CANNOT BE WRITTEN DOWN ────────────────────────────────
 *
 * A {@link SchematicEndpoint} is a terminal reference or a vertex reference. IT CARRIES NO
 * COORDINATE, in either arm. That is the whole enforcement of "a wire endpoint visually on a pin but
 * not bound cannot exist", and it is enforcement BY SHAPE rather than by a check: that state needs a
 * stored position that disagrees with the terminal's, and there is nowhere to put one. A caller
 * cannot forget to run a validator that does not exist.
 *
 * An endpoint that is going nowhere in particular is a VERTEX — an explicit, named, first-class
 * thing (a junction) that the author placed and that other links may also name. It is not "a loose
 * end at (x, y)": a wire hanging in space ends at a vertex the document knows about, so it can be
 * reported as dangling, moved, and bound to later.
 *
 * ── AND NO COINCIDENCE TEST ──────────────────────────────────────────────────────────────────────
 *
 * Grep this file for a distance, a tolerance, a quantization or a rounding and you will not find
 * one. {@link bindSchematicEndpoint} takes what the viewport says it HIT — a named terminal, a named
 * vertex, a holder with no terminal named, or empty space — and either binds it or refuses with the
 * reason. It never compares positions to decide anything. The mechanism it replaces is KiCad's
 * union-find over quantized pin tips, which is geometry deciding electricity, and which shorted
 * every multi-unit symbol in this tree until 2026-09-02, silently, with ERC blaming the user.
 *
 * PURE: references and strings. No DOM, no graph mutation, no IO.
 */

/** A terminal of a holder — a pin of a placed symbol, as the sheet addresses it. */
export interface TerminalRef {
  /** The placed thing that offers terminals (a symbol placement). */
  readonly holder: string;
  /** Which terminal of it, by the holder's own naming (a pin number). */
  readonly terminal: string;
}

/**
 * ONE END OF A LINK. Two arms, NO COORDINATE in either — see this file's header.
 */
export type SchematicEndpoint =
  | { readonly kind: "terminal"; readonly ref: TerminalRef }
  | { readonly kind: "vertex"; readonly vertex: string };

/** What the viewport reports the user's snap actually hit. These four, and nothing else. */
export type SchematicSnap =
  /** A terminal, named exactly. */
  | { readonly kind: "terminal"; readonly ref: TerminalRef }
  /** A placed vertex (a junction). */
  | { readonly kind: "vertex"; readonly vertex: string }
  /** A holder's body, with no terminal named. */
  | { readonly kind: "holder"; readonly holder: string }
  /** Empty sheet space. Carries the point ONLY so the refusal can quote it. */
  | { readonly kind: "empty"; readonly at: { readonly x: number; readonly y: number } };

export type BindRefusalCode =
  | "snap-holder-unknown"
  | "snap-terminal-unknown"
  | "snap-holder-offers-no-terminals"
  | "snap-holder-not-a-terminal"
  | "snap-vertex-unknown"
  | "snap-target-is-not-a-terminal";

export interface BindRefusal {
  readonly kind: "refused";
  readonly code: BindRefusalCode;
  readonly detail: string;
}

export type BindOutcome = { readonly kind: "bound"; readonly endpoint: SchematicEndpoint } | BindRefusal;

const refused = (code: BindRefusalCode, detail: string): BindRefusal => ({
  kind: "refused",
  code,
  detail,
});

/**
 * WHAT THE SHEET OFFERS, asked by name.
 *
 * The catalog is the seam where the domain enters. `terminalsOf` returns the terminals a holder
 * ACTUALLY offers — which, for a multi-unit symbol, is the terminals of the unit this placement
 * shows, and never the flattened union of every unit. That filter is the caller's, and it is the
 * whole of the multi-unit correctness story; this module only insists that a terminal the holder
 * does not offer cannot be bound.
 */
export interface TerminalCatalog {
  /** The terminals this holder offers, or `null` when there is no such holder. */
  terminalsOf(holder: string): readonly string[] | null;
  /** Does this vertex exist on the sheet? */
  hasVertex(vertex: string): boolean;
}

/** At most this many terminal names are quoted in a refusal before it elides. */
const QUOTE_LIMIT = 12;

/**
 * BIND, OR REFUSE NAMING WHAT FAILED. There is no third answer and no nearest fit.
 */
export function bindSchematicEndpoint(catalog: TerminalCatalog, snap: SchematicSnap): BindOutcome {
  switch (snap.kind) {
    case "terminal": {
      const offered = catalog.terminalsOf(snap.ref.holder);
      if (offered === null) {
        return refused(
          "snap-holder-unknown",
          `"${snap.ref.holder}" is not on this sheet, so it offers no terminal "${snap.ref.terminal}" ` +
            `to bind to. A binding names the thing it holds; a name that resolves to nothing means the ` +
            `holder was deleted or never placed.`,
        );
      }
      if (!offered.includes(snap.ref.terminal)) {
        return refused(
          "snap-terminal-unknown",
          `"${snap.ref.holder}" does not offer a terminal "${snap.ref.terminal}". It offers ` +
            `${quote(offered)}. A terminal it does not offer cannot be bound, and there is no nearest ` +
            `match: binding to the wrong terminal is a circuit that converges and is not the one drawn.`,
        );
      }
      return { kind: "bound", endpoint: { kind: "terminal", ref: snap.ref } };
    }
    case "vertex": {
      if (!catalog.hasVertex(snap.vertex)) {
        return refused(
          "snap-vertex-unknown",
          `"${snap.vertex}" is not a vertex on this sheet. A wire end that goes nowhere in particular ` +
            `still ends at a vertex the document holds, so it can be reported as dangling and bound later.`,
        );
      }
      return { kind: "bound", endpoint: { kind: "vertex", vertex: snap.vertex } };
    }
    case "holder": {
      const offered = catalog.terminalsOf(snap.holder);
      if (offered === null) {
        return refused("snap-holder-unknown", `"${snap.holder}" is not on this sheet.`);
      }
      if (offered.length === 0) {
        return refused(
          "snap-holder-offers-no-terminals",
          `"${snap.holder}" offers no terminals, so there is nothing here to bind to.`,
        );
      }
      return refused(
        "snap-holder-not-a-terminal",
        `"${snap.holder}" has ${offered.length} terminal(s) (${quote(offered)}); the snap must name ` +
          `WHICH one. Binding to "the symbol" would join every terminal on it — which is the same ` +
          `defect as a flattened multi-unit symbol, arriving from the other direction.`,
      );
    }
    case "empty":
      return refused(
        "snap-target-is-not-a-terminal",
        `(${snap.at.x}, ${snap.at.y}) is empty sheet space: a position, not a connection point. There ` +
          `is no "visually coincident but unbound" state to fall back to — a snap either binds to a ` +
          `terminal or to a placed vertex, or it is refused. Place a junction there to end a wire in ` +
          `space.`,
      );
  }
}

function quote(names: readonly string[]): string {
  const shown = names
    .slice(0, QUOTE_LIMIT)
    .map((n) => `"${n}"`)
    .join(", ");
  return names.length > QUOTE_LIMIT ? `${shown}, … (${names.length} in all)` : shown;
}
