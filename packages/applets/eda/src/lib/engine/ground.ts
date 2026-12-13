/**
 * WHICH NET NAMES MEAN GROUND. One table, because there were FOUR and they disagreed.
 *
 * ── The four, as found on 2026-08-29 ────────────────────────────────────────────────────────────────
 *
 *   `lib/export/spice-netlist.ts`  `{GND, GNDA, GNDD, GNDPWR, 0, EARTH}` upper-cased, plus `/^GND/`.
 *                                  This one decides which nets collapse to SPICE node `0`.
 *   `ui/lib/engine/spice.ts`       byte-identical to the above. A copy, not a variant.
 *   `lib/engine/netlist-circuit.ts` `{gnd, 0, vss, agnd, dgnd, earth, gnda, gndd}` lower-cased, with a
 *                                  leading `/` stripped for hierarchical sheet paths. This one decides
 *                                  which node is the MNA REFERENCE, and REFUSES a design that names
 *                                  none of them — correctly, because picking a node arbitrarily
 *                                  "produces a circuit that solves with every voltage offset by an
 *                                  unknown constant, where the differences are all still right".
 *   `sim-core/lower-eda.ts`        `{0, gnd, gnd!, vss, ground, agnd, dgnd}` — a fifth spelling, in
 *                                  another repository, written by a lowering that could not import
 *                                  this package at all. It decided which nets got an addressable node
 *                                  voltage and which got none.
 *
 * ── Why the disagreement is not cosmetic ────────────────────────────────────────────────────────────
 *
 * These are not four opinions about a label. They are four answers to "is this net an unknown", and a
 * net can be an unknown to one and the reference to another **for the same schematic**:
 *
 *   `AGND`   ground to the MNA engine, an ordinary node to the SPICE exporter. One design, two
 *            different circuits, and the deck the user reads is not the circuit the engine solved.
 *   `VSS`    the same, and it is the standard CMOS spelling of the ground rail.
 *   `EARTH`  ground to both SPICE paths and to the MNA engine, an ordinary node to the lowering — so a
 *            SimulationDefinition minted a node voltage for a node that has none.
 *   `GNDPWR` ground to the exporter by its `/^GND/` rule, an unknown to the MNA engine, absent from the
 *            lowering.
 *
 * So the union is not a merge of preferences; it is the only set under which the exported deck, the
 * solved system and the lowered definition describe the same circuit. Every name in it appeared in at
 * least one of the four and every one is a real KiCad ground-symbol name.
 *
 * The `/^gnd/` PREFIX rule comes from the exporter and is kept, because the KiCad power-symbol library
 * spells sub-ground rails by suffixing (`GNDA`, `GNDD`, `GNDPWR`, `GNDREF`) and enumerating them is a
 * list that goes stale silently. `AGND`/`DGND` prefix the other way and are enumerated.
 */

/**
 * The enumerated names, lower-cased. `/^gnd/` covers the suffixing family; these are the ones that do
 * not start with `gnd` (plus `gnd` itself, so the set reads completely on its own).
 */
export const GROUND_NET_NAMES: ReadonlySet<string> = new Set([
  // The SPICE global reference. Not a name a schematic uses; a name the deck does.
  "0",
  "gnd",
  // Analog / digital grounds, spelled prefix-first. `GNDA`/`GNDD` are the same rails suffix-first and
  // are caught by the prefix rule below.
  "agnd",
  "dgnd",
  // The CMOS negative rail. Standard, and missing from two of the four tables.
  "vss",
  "ground",
  "earth",
]);

/**
 * Is this net name the reference node?
 *
 * Normalisation, and each step earned its place in one of the four tables this replaces: `trim` and
 * lower-case (the exporter compared upper-cased, the engine lower-cased), and a stripped leading `/`,
 * which is how `netlist-circuit.ts` reaches a ground net named on a hierarchical sheet path — without
 * it, `/GND` on a sub-sheet is an ordinary unknown and the MNA conversion refuses the whole design.
 */
export function isGroundNet(name: string): boolean {
  const n = name.trim().toLowerCase().replace(/^\/+/, "");
  return GROUND_NET_NAMES.has(n) || n.startsWith("gnd");
}

/** The names, for an error message that has to tell a user what was looked for. */
export const groundNetNamesForMessage = (): string =>
  [...GROUND_NET_NAMES].join(", ") + ", or any name starting with GND";
