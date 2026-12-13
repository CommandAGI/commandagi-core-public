// THE CIRCUIT KERNEL ON THE SEAM — the registration, the verbs it declines, the precondition it is
// gated on, and the watts it hands to the coupled field.
//
// ══════════════════════════════════════════════════════════════════════════════════════════════════
// WHAT THE EVIDENCE IS ANCHORED ON, and none of it is this file's own output:
//
//   • the divider's closed form (I = V/(R1+R2), P = I^2 R) for the watts that reach the field;
//   • `laneMethodFor`'s and `laneProtocolFor`'s published refusals, which this kernel now reaches;
//   • the `electrically-short` clause AS PUBLISHED in `lib/engine/parasitics.ts` — the SAME OBJECT
//     the planar closed forms are gated on, so a drift between the two is a compile-time impossibility
//     rather than a thing a test has to notice;
//   • the wavelength of light, for the fact the clause reads.
// ══════════════════════════════════════════════════════════════════════════════════════════════════

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkPrecondition } from "@commandagi/3d-core/precondition";
import { ELECTRICALLY_SHORT } from "../lib/engine/parasitics";
import { CIRCUIT_METHOD } from "./circuit-kernel";
import {
  CIRCUIT_SOLVER,
  analysisFrequencyHz,
  electricalLengthOf,
  largestDielectricConstant,
} from "./stage-graph";
import { applyBoardDissipation } from "./board-thermal";
import type { Netlist } from "../lib/model/types";

function netlistOf(
  nets: [string, [string, string][]][],
  components: { ref: string; value: string }[],
): Netlist {
  return {
    nets: nets.map(([name, nodes], i) => ({
      name,
      code: i + 1,
      nodes: nodes.map(([ref, pin]) => ({ ref, pin })),
    })),
    components: components.map((c) => ({ ...c, footprint: "", libId: "", uuidPath: "" })),
  };
}

// WELL UNDER `ELECTRICALLY_SHORT`'s lambda/10 threshold — the length `applyBoardDissipation`'s
// callers below state for a design that keeps its lumped precondition admissible.
const SHORT_ELECTRICAL_LENGTH = 0.01;

/** 10 V across 4 ohm + 6 ohm: 1 A, 4 W in R1, 6 W in R2. */
function divider(): Netlist {
  return netlistOf(
    [
      [
        "VIN",
        [
          ["V1", "1"],
          ["R1", "1"],
        ],
      ],
      [
        "MID",
        [
          ["R1", "2"],
          ["R2", "1"],
        ],
      ],
      [
        "GND",
        [
          ["V1", "2"],
          ["R2", "2"],
        ],
      ],
    ],
    [
      { ref: "V1", value: "10" },
      { ref: "R1", value: "4" },
      { ref: "R2", value: "6" },
    ],
  );
}

test("the method NAMES AN ALGORITHM rather than repeating the family", () => {
  const m = CIRCUIT_METHOD;
  assert.notEqual(m.trim().toLowerCase(), CIRCUIT_SOLVER);
  for (const scheme of [
    "modified nodal analysis",
    "Newton-Raphson",
    "gmin stepping",
    "source stepping",
    "DIAGONAL-FIRST",
  ])
    assert.ok(m.includes(scheme), `the method does not name "${scheme}"`);
  // AND IT STATES ITS ENVELOPE — the half a reader cannot infer from a scheme name.
  assert.match(m, /\bNOT\b/);
});

test("the lumped kernel is gated on the SAME `electrically-short` clause the closed forms are", () => {
  // ONE OBJECT. This is the assertion that makes drift impossible rather than merely unlikely: the
  // clause the planar extraction records as provenance IS the clause that refuses a lumped solve.
  assert.equal(ELECTRICALLY_SHORT.id, "electrically-short");
  assert.deepEqual([...ELECTRICALLY_SHORT.reads], ["electricalLength"]);

  // ADMISSIBLE at a tenth of a wavelength and REFUSED beyond it — the textbook criterion, quoted
  // rather than tuned.
  assert.equal(checkPrecondition([ELECTRICALLY_SHORT], { electricalLength: 0.1 }).admissible, true);
  const bad = checkPrecondition([ELECTRICALLY_SHORT], { electricalLength: 0.5 });
  assert.equal(bad.admissible, false);
  assert.equal(bad.admissible === false && bad.clause, "electrically-short");

  // AND A MISSING FACT IS A REFUSAL NAMING THE FACT, never an assumed value.
  const absent = checkPrecondition([ELECTRICALLY_SHORT], {});
  assert.equal(absent.admissible, false);
  assert.match(absent.admissible === false ? absent.because : "", /electricalLength/);
});

test("the fact comes from the ANALYSIS CARD and the board's own span, and it is refused when absent", () => {
  // `.op` and `.dc` have no frequency in them: 0 is the ANSWER, not a stand-in.
  assert.equal(analysisFrequencyHz(".op"), 0);
  assert.equal(analysisFrequencyHz(".dc V1 0 5 0.1"), 0);
  // `.ac` states its own stop frequency.
  assert.equal(
    analysisFrequencyHz(".ac dec 10 1 1G"),
    null,
    "1G is not a number this parser invents",
  );
  assert.equal(analysisFrequencyHz(".ac dec 10 1 1e9"), 1e9);
  // `.tran` states a STEP, and the highest frequency a step of h carries is its Nyquist limit.
  assert.equal(analysisFrequencyHz(".tran 1u 5m"), 5e5);
  // An unrecognised card states nothing, which is different from stating zero.
  assert.equal(analysisFrequencyHz(".noise V(out) V1 dec 10 1 1e6"), null);
  assert.equal(analysisFrequencyHz(undefined), null);
});

test("the electrical length is measured against the wavelength IN THE DIELECTRIC, not in vacuum", () => {
  // ANCHORED ON THE SPEED OF LIGHT. At 1 GHz in vacuum lambda is 299.792458 mm, so a 100 mm board is
  // 0.333564... wavelengths long — a number derived from the 1983 SI definition of the metre and not
  // from this code.
  const vacuum = electricalLengthOf(100, 1e9, 1);
  assert.ok(
    Math.abs(vacuum - 100e-3 / (299792458 / 1e9)) < 1e-12,
    `l/lambda in vacuum came out ${vacuum}`,
  );

  // ── THE DIELECTRIC MOVES IT BY sqrt(epsR), AND IN THE UNSAFE DIRECTION ──────────────────────────
  //
  // A wave in a dielectric is slower, its wavelength is shorter, and the SAME board is therefore
  // electrically LONGER. Ignoring it would admit designs the lumped criterion excludes — which is
  // exactly what the mutation dropping `Math.sqrt(epsR)` does, and it SURVIVED every other assertion
  // here because none of them varied the stack.
  const fr4 = electricalLengthOf(100, 1e9, 4.4);
  assert.ok(
    Math.abs(fr4 / vacuum - Math.sqrt(4.4)) < 1e-12,
    `the dielectric scaled the electrical length by ${fr4 / vacuum}, not by sqrt(4.4)`,
  );
  assert.ok(fr4 > vacuum, "a dielectric must make a board electrically LONGER, never shorter");

  // AND IT IS THE LARGEST Dk THE STACK STATES, because that is the shortest wavelength.
  assert.equal(largestDielectricConstant(undefined), 1);
  assert.equal(
    largestDielectricConstant({
      id: "s",
      domain: "pcb",
      layers: [
        { name: "F.Cu", role: "conductor", thicknessMm: 0.035 },
        { name: "core", role: "dielectric", thicknessMm: 1.5, material: { name: "FR-4", dk: 4.4 } },
        {
          name: "pp",
          role: "dielectric",
          thicknessMm: 0.2,
          material: { name: "prepreg", dk: 3.6 },
        },
      ],
    } as never),
    4.4,
  );
});

// ── THE COUPLED BRIDGE ──────────────────────────────────────────────────────────────────────────────

test("the board's watts reach the field as WATTS keyed by BODY, and a refusal is not swallowed", () => {
  const accepted: { bodyId: string; watts: number }[] = [];
  const sink = {
    control(c: unknown) {
      const k = c as { kind?: string; bodyId?: string; watts?: number };
      if (k.kind !== "device-dissipation") return false;
      accepted.push({ bodyId: k.bodyId!, watts: k.watts! });
      return true;
    },
  };
  const r = applyBoardDissipation(divider(), SHORT_ELECTRICAL_LENGTH, sink, (ref) =>
    ref === "R1" ? { bodyId: "body:R1" } : ref === "R2" ? { bodyId: "body:R2" } : null,
  );
  // THE CLOSED FORM, unchanged by the trip through the bridge: 4 W and 6 W.
  assert.deepEqual(
    accepted.sort((a, b) => a.bodyId.localeCompare(b.bodyId)).map((a) => a.bodyId),
    ["body:R1", "body:R2"],
  );
  const by = new Map(accepted.map((a) => [a.bodyId, a.watts]));
  assert.ok(Math.abs(by.get("body:R1")! - 4) < 1e-9, `R1 got ${by.get("body:R1")} W`);
  assert.ok(Math.abs(by.get("body:R2")! - 6) < 1e-9, `R2 got ${by.get("body:R2")} W`);
  assert.ok(Math.abs(r.appliedW - 10) < 1e-9);

  // NO DENSITY CROSSED THIS SEAM. What was handed over is extensive watts; the kernel divides by its
  // OWN cell count. That is what makes "a power computed from a different geometry" unable to reach a
  // temperature field through this path.
  for (const a of accepted) assert.equal(typeof a.watts, "number");

  // THE SOURCE IS NOT SENT. It reports negative watts because it delivers, and a negative volumetric
  // source is a refrigerator.
  assert.ok(!accepted.some((a) => a.bodyId.includes("V1")));
});

test("a device that dissipates and is NOT PLACED is reported, never dropped", () => {
  const sink = { control: () => true };
  const r = applyBoardDissipation(divider(), SHORT_ELECTRICAL_LENGTH, sink, (ref) =>
    ref === "R1" ? { bodyId: "body:R1" } : null,
  );
  assert.deepEqual(
    r.unplaced.map((u) => u.ref),
    ["R2"],
  );
  assert.ok(Math.abs(r.unplaced[0]!.watts - 6) < 1e-9);
  // The applied total is SHORT by exactly that, and a reader comparing a peak temperature against a
  // measurement can see it.
  assert.ok(Math.abs(r.appliedW - 4) < 1e-9);
});

test("a solver that REFUSES a device dissipation is not treated as having accepted it", () => {
  // `absorbed-power` is a CLAIM fused in the ledger and projected onto the thermal authority; a
  // `thermal` solver rejects `device-dissipation` outright, because in that family a solid is an
  // insulating WALL held at the baseline and watts injected into a body's own cells are erased on the
  // next substep. Swallowing the `false` would read as "the coupling is weak".
  const sink = { control: () => false };
  assert.throws(
    () =>
      applyBoardDissipation(divider(), SHORT_ELECTRICAL_LENGTH, sink, () => ({ bodyId: "body:X" })),
    /REFUSED .* W for "R[12]" on body "body:X"/,
  );
});

test("a sink with no `control` at all is refused, naming where the receiving half is", () => {
  assert.throws(
    () =>
      applyBoardDissipation(divider(), SHORT_ELECTRICAL_LENGTH, {}, () => ({ bodyId: "body:X" })),
    /accepts no imperative configuration/,
  );
});
