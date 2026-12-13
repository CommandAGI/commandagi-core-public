// THE ROUTE — three outcomes, and the one that is NOT a refusal is the one that matters most.
//
// The anchor is not this code: `PLANAR_BOARD` is built from `PLANAR_CROSS_SECTION`, the very object
// `extractTrack` admits a Hammerstad-Jensen microstrip on, so these tests are asserting that the
// thermal route and the extraction agree by CONSTRUCTION rather than by two hand-kept lists.

import test from "node:test";
import assert from "node:assert/strict";
import { checkPrecondition } from "@commandagi/3d-core/precondition";
import {
  boardThermalRoute,
  LAMINATED_BOARD,
  PLANAR_BOARD,
  PLANAR_BOARD_WINDOW,
} from "./thermal-method";
import { ELECTRICALLY_SHORT, PLANAR_CROSS_SECTION } from "../lib/engine/parasitics";

const PLANAR = {
  board: true,
  coplanar: true,
  referencePlaneContinuous: true,
  electricalLength: 0.01,
};

test("PLANAR_BOARD IS the extraction's own precondition plus one clause — not a second list", () => {
  // IDENTITY, not equality of text. The same clause OBJECTS, so a change to `extractTrack`'s window
  // reaches the thermal route with nothing to remember — which is the only reason a board can be
  // routed to a chain whose first link is the closed form.
  for (const clause of PLANAR_CROSS_SECTION)
    assert.ok(
      PLANAR_BOARD.includes(clause),
      `"${clause.id}" is in the extraction's precondition and not in the thermal route's, so the two ` +
        `can disagree about the same board`,
    );
  assert.ok(
    PLANAR_BOARD.includes(ELECTRICALLY_SHORT),
    "the lumped criterion is the same object too",
  );
  assert.deepEqual(
    PLANAR_BOARD.map((c) => c.id).sort(),
    [...PLANAR_CROSS_SECTION.map((c) => c.id), LAMINATED_BOARD.id].sort(),
    "the route added or dropped a clause beside the extraction's",
  );
  // The published window is the same list that decides, rendered — never a second string.
  for (const clause of PLANAR_BOARD)
    assert.ok(
      PLANAR_BOARD_WINDOW.includes(clause.requires),
      `${clause.id} is missing from the window`,
    );
});

test("a board that satisfies every clause EARNS the closed form", () => {
  assert.deepEqual(boardThermalRoute(PLANAR), { route: "planar-extraction" });
  assert.equal(checkPrecondition(PLANAR_BOARD, PLANAR).admissible, true);
});

test("a subject that is NOT a laminated board routes to the FIELD solver, and is not refused", () => {
  // The one clause whose failure means "a different method is right" rather than "no method is". A
  // moulded interconnect's `h` varies along the run, which is exactly what the volumetric solver was
  // built for — 3D solving is the baseline and this is its case.
  const route = boardThermalRoute({ ...PLANAR, board: false, coplanar: false });
  assert.deepEqual(route, { route: "field" });
});

test("a BOARD that fails a clause is REFUSED, naming the clause — and the field solver is not offered", () => {
  for (const [key, bad, clause] of [
    ["coplanar", false, "coplanar"],
    ["referencePlaneContinuous", false, "reference-plane"],
    ["electricalLength", 0.5, "electrically-short"],
  ] as const) {
    const route = boardThermalRoute({ ...PLANAR, [key]: bad });
    assert.equal(route.route, "refused", `${key} = ${bad} did not refuse`);
    if (route.route !== "refused") continue;
    assert.equal(route.clause, clause, `the refusal named "${route.clause}" for a bad ${key}`);
    // AND IT SAYS WHY THE OTHER ROUTE IS NOT THE ANSWER, with the arithmetic. A refusal that leaves a
    // reader thinking "just use the 3D solver then" has not refused, it has deferred.
    assert.match(route.detail, /NOT THE ANSWER/);
    assert.match(route.detail, /0\.35 mm/);
    assert.match(route.detail, /0\.125 mm/);
    assert.match(route.detail, /6\.1e10/);
  }
});

test("an ABSENT fact is a refusal naming the fact, never a default", () => {
  // `precondition.ts`'s own contract: "Absent is MISSING and not 'fine': a method admitted on a fact
  // nobody supplied is admitted on nothing." The route inherits it rather than restating it.
  const noBoard = boardThermalRoute({
    coplanar: true,
    referencePlaneContinuous: true,
    electricalLength: 0.01,
  });
  assert.equal(noBoard.route, "refused");
  if (noBoard.route === "refused") assert.equal(noBoard.clause, "laminated-board");

  const noLength = boardThermalRoute({
    board: true,
    coplanar: true,
    referencePlaneContinuous: true,
  });
  assert.equal(noLength.route, "refused");
  if (noLength.route === "refused") {
    assert.equal(noLength.clause, "electrically-short");
    assert.match(noLength.detail, /states electricalLength nowhere/);
  }
});

test("a refusal that fails several clauses lists all of them", () => {
  const route = boardThermalRoute({ ...PLANAR, coplanar: false, referencePlaneContinuous: false });
  assert.equal(route.route, "refused");
  if (route.route !== "refused") return;
  assert.match(route.detail, /2 clauses fail here/);
  assert.match(route.detail, /reference-plane/);
  assert.match(route.detail, /coplanar/);
});
