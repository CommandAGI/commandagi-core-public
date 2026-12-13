/**
 * THE CHOICE A DOCUMENT RECORDS, INSPECTABLE BY THE THING THAT MADE IT.
 *
 * `solverMethods(kind)` existed for as long as kernels have named their algorithms and was called by
 * NOTHING outside its own test. The closed forms in `lib/engine/parasitics.ts` were worse: their
 * validity windows were computed, recorded as provenance and read by nobody, so an agent handed an
 * extracted inductance had no way to ask what had to be true for it to mean anything.
 *
 * The anchors here are not this module. The analysis→verb table is `ANALYSIS_PROTOCOL`, which
 * `edaStageGraph` uses to author the stage's protocol; the clause lists are `parasitics.ts`'s own
 * declarations, which are what REFUSE. If either drifted from what this report publishes, the report
 * would be describing a machine that is not there — so both are compared to their sources rather than
 * restated here.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { COPPER_CONDUCTIVITY_S_PER_M } from "@commandagi/3d-core/materials";


import {
  MICROSTRIP_EXTRACTION,
  MICROSTRIP_METHOD,
  STRIPLINE_EXTRACTION,
  STRIPLINE_METHOD,
  VIA_BARREL_METHOD,
  extractTrack,
} from "../lib/engine/parasitics";
import type { LayerStack } from "../model/layer-stack";
import { edaMethodReport } from "./methods";
import { PLANAR_BOARD } from "./thermal-method";
import { ANALYSIS_PROTOCOL, CIRCUIT_RUNG, CIRCUIT_SOLVER } from "./stage-graph";

test("the verb each authored analysis asks for is published, from the table the stage graph uses", () => {
  const r = edaMethodReport();
  // COMPARED TO THE TABLE, not restated. One netlist, four analyses, three protocols.
  for (const row of r.analyses) assert.equal(row.protocol, ANALYSIS_PROTOCOL[row.analysis]);
  assert.deepEqual(r.analyses.map((a) => a.analysis).sort(), ["ac", "dc", "op", "tran"]);
  assert.equal(new Set(r.analyses.map((a) => a.protocol)).size, 3);
  assert.equal(r.asked, null, "asking about no analysis reports none, rather than a default");
});

test("an authored card resolves to the verb the plan will be asked for", () => {
  assert.equal(edaMethodReport(".op").asked?.protocol, "solve");
  assert.equal(edaMethodReport(".tran 1u 5m").asked?.protocol, "advance");
  const ac = edaMethodReport(".ac dec 10 1 1G").asked!;
  assert.equal(ac.protocol, "sweep");
  // AND SAYS WHAT THAT COSTS. A sweep is a job over a point set, not a lane a clock drives, so the
  // stage lowers to nothing and reports it — which is what `lowering.test.ts` asserts independently.
  assert.match(ac.note, /a sweep is a JOB over a point set/);
});

test("AN UNRECOGNISED CARD RESOLVES TO NOTHING — the report does not guess a verb either", () => {
  const noise = edaMethodReport(".noise V(out) V1 dec 10 1 1G").asked!;
  assert.equal(noise.recognised, null);
  assert.equal(noise.protocol, null);
  assert.match(noise.note, /The verb is NOT guessed/);
  assert.equal(noise.authored, ".noise V(out) V1 dec 10 1 1G", "the card is echoed verbatim");
});

test("THE SPECIALISED CLOSED FORMS PUBLISH THE CLAUSES THAT REFUSE — the same lists, not a copy", () => {
  const r = edaMethodReport();
  const microstrip = r.extraction.find((m) => m.method === MICROSTRIP_METHOD)!;
  assert.ok(microstrip, "the method is NAMED — 'Hammerstad-Jensen microstrip', never 'the fit'");
  // THE SAME DECLARATION THAT REFUSES. A report built from a second hand-written list is exactly the
  // drift this whole arc is about: parasitics.ts already carried a window string beside a window
  // boolean, and the string outlived every attempt to act on the boolean.
  assert.deepEqual(
    microstrip.admissibility.map((c) => c.clause),
    MICROSTRIP_EXTRACTION.map((c) => c.id),
  );
  for (const c of MICROSTRIP_EXTRACTION) {
    assert.ok(microstrip.admissibility.some((p) => p.clause === c.id && p.requires === c.requires));
  }
  // Every extraction method carries at least one clause. A specialised method with none is not cheap,
  // it is unaudited.
  for (const m of r.extraction)
    assert.ok(m.admissibility.length > 0, `${m.method} declares nothing`);
  assert.ok(r.extraction.some((m) => m.method === VIA_BARREL_METHOD));
});

test("the kernel list is the applet's own, the same in every process: the circuit solve, the plate and the two EMI solves", () => {
  const r = edaMethodReport();
  assert.equal(r.circuit.family, CIRCUIT_SOLVER);
  assert.equal(r.circuit.rung, CIRCUIT_RUNG);
  assert.ok(r.circuit.registeredMethods.some((m) => m.includes("modified nodal analysis")));
  assert.deepEqual(r.kernels.map((k) => k.family), [CIRCUIT_SOLVER, "plate-thermal", "near-field", "cross-section"]);
  for (const k of r.kernels.slice(2)) assert.deepEqual(k.admissibility!.map((c) => c.clause), ["electrically-short"], `${k.family} is quasi-static and says so`);
  assert.equal(r.registry.populated, true);
  assert.equal(r.registry.registered, r.kernels.length);
  assert.deepEqual(r.kernels[0]!.admissibility!.map((c) => c.clause), ["electrically-short"]);
});

test("THE STRIPLINE METHOD THIS SURFACE ADVERTISES IS ONE A CALL PATH CAN ACTUALLY SELECT", () => {
  // The surface published the narrow-stripline form as the method for "a track buried between two
  // reference planes" while `extractTrack` called `microstrip()` unconditionally and `stripline()` had
  // ZERO non-test callers in the repository. So `eda_simulate_board` could never reach it and could
  // never refuse on its clauses, while the wrong method answered with a confident in-window number.
  const r = edaMethodReport();
  const strip = r.extraction.find((m) => m.method === STRIPLINE_METHOD)!;
  assert.ok(strip, "the surface must publish it");
  // It carries the FULL extraction precondition now — the cross-section clauses as well as the fit —
  // because it is a method the extraction dispatches to, not a bare closed form nobody calls.
  assert.deepEqual(
    strip.admissibility.map((c) => c.clause),
    STRIPLINE_EXTRACTION.map((c) => c.id),
  );
  assert.ok(strip.admissibility.some((c) => c.clause === "planes-both-sides"));

  // AND THE PATH EXISTS. This is the anchor the surface's claim needs: a buried track really does
  // reach it, and reports it as the method that answered.
  const buried: LayerStack = {
    id: "s5",
    domain: "pcb",
    units: "mm",
    layers: [
      { name: "F.Cu", role: "conductor", thickness: 0.035 },
      { name: "pre1", role: "dielectric", thickness: 0.2, material: { name: "FR-4", dk: 4.4 } },
      { name: "In1.Cu", role: "conductor", thickness: 0.035 },
      { name: "pre2", role: "dielectric", thickness: 0.2, material: { name: "FR-4", dk: 4.4 } },
      { name: "B.Cu", role: "conductor", thickness: 0.035 },
    ],
    overallThickness: 1.6,
  };
  const e = extractTrack(
    {
      lengthMm: 50,
      widthMm: 0.1,
      layer: "In1.Cu",
      // The conductor's OWN declaration — `extractTrack` computes R from this rather than re-reading
      // the layer stack, which is what made the electrical block write-only.
      electrical: {
        conductivitySPerM: COPPER_CONDUCTIVITY_S_PER_M,
        finishedThicknessMm: 0.035,
        dielectricEpsR: 4.4,
      },
    },
    buried,
    "F.Cu",
    1e6,
    {},
    { coplanar: true, referencePlaneContinuous: true },
  );
  assert.equal(e.provenance.validity.method, STRIPLINE_METHOD);
});

test("the method report publishes the BOARD THERMAL ROUTE and its window", () => {
  // An agent handed a temperature field over a board otherwise has no way to ask which of the two
  // solvers produced it, and they are different claims about the same picture: only one of them has
  // the copper's own Joule term in it.
  const { thermalRoute } = edaMethodReport();
  assert.match(thermalRoute.method, /BULK/);
  assert.match(thermalRoute.method, /REFUSAL naming the failing clause/);
  // THE CLAUSES ARE THE ONES THAT DECIDE, not a restatement: every id of `PLANAR_BOARD` is here.
  const ids = thermalRoute.admissibility.map((c) => c.clause).sort();
  assert.deepEqual(ids, [...PLANAR_BOARD.map((c) => c.id)].sort());
  // …and the published WINDOW is that same list rendered, so provenance and enforcement are one text.
  for (const clause of PLANAR_BOARD)
    assert.ok(
      thermalRoute.window.includes(clause.requires),
      `${clause.id} is missing from the window`,
    );
});
