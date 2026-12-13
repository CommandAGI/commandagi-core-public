/**
 * WHICH METHOD ANSWERS A BOARD'S THERMAL QUESTION — decided by PRECONDITION, never by document type.
 *
 * ── The law, and the arithmetic that makes it bite here ────────────────────────────────────────────
 *
 * [[2026-09-02-three-d-solving-is-the-baseline-and-the-closed-form-is-earned]]: a 3D solve over the
 * real geometry is what an unqualified question gets, and a cheaper closed form is an optimisation
 * that must PROVE its precondition. On a PCB that inverts in practice, and not because the closed form
 * is nicer:
 *
 *   sheet BC valid          h >= t / 0.1      = 35 um / 0.1  = 0.350 mm
 *   in-plane resolution     h <= width / 2    = 0.25 mm / 2  = 0.125 mm
 *                                                ── DISJOINT by 2.8x ──
 *
 * There is no `h` that satisfies both, and REFINING MAKES IT WORSE: the thin-sheet window `t/w <= 0.1`
 * measures `w` as THE CELL, so as the grid refines `w` shrinks toward `t`. Volume-resolving the foil
 * instead is 6.1e10 cells, because on a board the conductors ARE the domain (two full planes over most
 * of a 40 x 30 mm area) and grading refines AROUND conductors.
 * [[2026-09-04-the-sheet-and-the-trace-width-have-disjoint-grid-windows-on-a-board]]
 *
 * A laminated planar board, meanwhile, satisfies Hammerstad-Jensen's precondition EXACTLY — planar,
 * coplanar conductors, a return plane at fixed height — so its R comes from `lib/engine/parasitics.ts`
 * and its watts from the circuit solve over that extracted netlist. That is L4 working as designed.
 *
 * ── WHY THIS IS A ROUTE WITH THREE OUTCOMES AND NOT A FALLBACK ─────────────────────────────────────
 *
 * A fallback answers a question it cannot answer, quietly, with the nearest thing to hand. This
 * refuses. The three outcomes are three different STATES OF THE SUBJECT, not three levels of effort:
 *
 *   planar-extraction  every clause holds — the board EARNED the closed form.
 *   field              the subject DECLARES it is not a laminated planar board (`board: false`) — a
 *                      moulded interconnect, where the closed forms are genuinely inapplicable
 *                      (`h` varies along the run) and the 3D solve is the baseline it always was.
 *   refused            the subject IS a board and a clause FAILS. Naming the clause is the whole
 *                      answer; routing it to the field solver instead is not available, because the
 *                      arithmetic above says that solver cannot represent this geometry either.
 *
 * PURE: reads facts, returns a verdict. No document, no IO, no clock.
 */

import {
  checkPrecondition,
  preconditionWindow,
  type Precondition,
  type PreconditionClause,
  type PreconditionFacts,
} from "@commandagi/3d-core/precondition";
import { PLANAR_CROSS_SECTION } from "../lib/engine/parasitics";

/**
 * IS THE SUBJECT A LAMINATED PLANAR BOARD AT ALL — the clause that separates "refuse" from "solve it
 * in 3D", and the only one whose failure is NOT a refusal.
 *
 * A moulded interconnect declares its copper on an unwrapped atlas of a curved surface and has no
 * laminate cross-section. It is not a degraded board; it is a different subject, and the volumetric
 * solver is the right answer for it — which is why {@link boardThermalRoute} reads this fact BEFORE
 * it checks anything else. Absent is still MISSING and still a refusal: a caller that has not said
 * what kind of thing it is holding has not earned either route.
 */
export const LAMINATED_BOARD: PreconditionClause = {
  id: "laminated-board",
  requires: "the subject is a laminated planar board (a stated cross-section of parallel plies)",
  reads: ["board"],
  holds: (f) =>
    f.board === true ||
    "the subject declares no laminated cross-section, so there are no parallel plies for a planar " +
      "closed form to integrate a cross-section over",
};

/**
 * WHAT A BOARD MUST BE FOR ITS THERMAL ANSWER TO COME FROM THE EXTRACTION STACK.
 *
 * BUILT FROM {@link PLANAR_CROSS_SECTION} — the very object `extractTrack` admits a microstrip or a
 * stripline on — rather than restated beside it, exactly as `ELECTRICALLY_SHORT` is one object in two
 * places. The point is not tidiness: if the thermal route could drift from the extraction's own
 * window, a board could be routed to a chain whose FIRST link had refused.
 */
export const PLANAR_BOARD: Precondition = [LAMINATED_BOARD, ...PLANAR_CROSS_SECTION];

/** The window {@link PLANAR_BOARD} describes, as one text — the same list that decides. */
export const PLANAR_BOARD_WINDOW = preconditionWindow(PLANAR_BOARD);

export type BoardThermalRoute =
  /** The board earned the closed form: R from the extraction stack, watts from the circuit solve. */
  | { route: "planar-extraction" }
  /** Not a laminated planar board. The volumetric solve is the baseline and this is its case. */
  | { route: "field" }
  /** It IS a board and a clause failed. Named, with why the field solver is not the answer. */
  | { route: "refused"; clause: string; detail: string };

/**
 * THE ROUTE, from the facts alone.
 *
 * The order is load-bearing. `board === false` is answered FIRST and separately, because it is the one
 * clause whose failure means "a different method is right" rather than "no method is". Folding it into
 * the precondition check would turn every moulded interconnect into a refusal, which is the opposite
 * of true: 3D solving is the baseline, and a part whose `h` varies along the run is precisely what it
 * was built for.
 */
export function boardThermalRoute(facts: PreconditionFacts): BoardThermalRoute {
  if (facts.board === false) return { route: "field" };
  const verdict = checkPrecondition(PLANAR_BOARD, facts);
  if (verdict.admissible) return { route: "planar-extraction" };
  return {
    route: "refused",
    clause: verdict.clause,
    detail:
      `this board does not satisfy the planar precondition: the clause "${verdict.clause}" requires ` +
      `${verdict.requires}, and ${verdict.because}` +
      (verdict.failed.length > 1
        ? ` (${verdict.failed.length} clauses fail here: ${verdict.failed.join(", ")})`
        : "") +
      `. THE VOLUMETRIC SOLVER IS NOT THE ANSWER TO THAT, and this is not a fallback: on a board of ` +
      `35 um foil the thin-sheet boundary condition needs cells of at least 0.35 mm while resolving ` +
      `a 0.25 mm trace needs cells of at most 0.125 mm — disjoint by 2.8x, and refining makes it ` +
      `worse, because the sheet's t/w <= 0.1 window measures w as THE CELL. Volume-resolving the ` +
      `foil instead is 6.1e10 cells, since on a board the conductors ARE the domain. Fix the clause ` +
      `— it names what is actually wrong with this design — rather than asking a solver whose ` +
      `formulation cannot express this geometry.`,
  };
}
