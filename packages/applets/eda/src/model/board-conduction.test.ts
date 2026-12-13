// SURFACE (d) ON A BOARD — the BULK route, on geometry a test can state exactly.
//
// The end-to-end claims are made on the shipped board in `ui/lib/thermal-view.test.ts`. THIS file is
// about the three things only a controlled fixture can isolate:
//
//   • WHERE a watt lands. Two dissipations of equal size in ONE body, at two named regions, must
//     produce two hot spots — and dropping the region must produce one, in the middle, which is the
//     smear the standing law forbids.
//   • THE ANCHOR for the watts is the datasheet's own closed form: 5 V across a 42.5 ohm pass element
//     into an 82.5 ohm load draws 40 mA, so the pass element dissipates (5 - 3.3) * 0.04 = 68 mW.
//     That number is computed here from the circuit and nowhere read off this code.
//   • THE REFUSALS this route adds, each of which is a state the coupled route cannot be in.

import test from "node:test";
import assert from "node:assert/strict";
import type { DatumPlane, ThreeDDocument } from "@commandagi/3d-core/types";
import type { MeshBodyFeature } from "@commandagi/3d-core/types";
import { surfaceFieldSamples } from "@commandagi/3d-core/derived-annotations";
import type { SurfaceField } from "@commandagi/3d-core/derived-annotations";
import { overlayLegend } from "@commandagi/3d-core/field-overlay";
import {
  bodyThickness,
  COPPER_NOT_IN_DOMAIN,
  netCopperExtent,
  refuseSeamImbalance,
  solveBoardConduction,
  type BoardConductionBody,
  type BoardConductionInput,
} from "./board-conduction";
import type { DissipationTarget } from "./board-thermal";
import type { Netlist } from "../lib/model/types";
import type { LoweredConductor } from "./conductor-lowering";

const SHORT = 0.01;
const AMBIENT = 293.15;
/** FR-4, through-plane. The figure every laminate datasheet quotes for a standard 370HR system. */
const KAPPA_FR4 = 0.3;
/** A standard epoxy moulding compound. Published range 0.6-1.0 W/(m·K). */
const KAPPA_EMC = 0.8;

function box(id: string, min: [number, number, number], max: [number, number, number]) {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  return {
    id,
    name: id,
    type: "meshBody",
    operation: "new",
    positions: [
      x0,
      y0,
      z0,
      x1,
      y0,
      z0,
      x1,
      y1,
      z0,
      x0,
      y1,
      z0,
      x0,
      y0,
      z1,
      x1,
      y0,
      z1,
      x1,
      y1,
      z1,
      x0,
      y1,
      z1,
    ],
    indices: [
      0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4, 1,
      5, 6, 1, 6, 2,
    ],
  } as unknown as MeshBodyFeature;
}

const PLANE: DatumPlane = {
  id: "board_plane",
  name: "Board",
  origin: [0, 0, 4],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
};

/** A laminate slab with two component packages on it. NO copper — that is the route. */
function fixture(): { doc: ThreeDDocument; bodies: BoardConductionBody[] } {
  const slab = box("substrate", [-30, -14, 0], [30, 14, 4]);
  const left = box("pkg_left", [-20, -5, 4], [-10, 5, 10]);
  const right = box("pkg_right", [10, -5, 4], [20, 5, 10]);
  return {
    doc: {
      id: "conduction-fixture",
      name: "Conduction fixture",
      units: "mm",
      planes: { board_plane: PLANE },
      features: { substrate: slab, pkg_left: left, pkg_right: right },
      presentation: { order: ["substrate", "pkg_left", "pkg_right"] },
      parameters: {},
      bodyMeta: {},
    } as unknown as ThreeDDocument,
    bodies: [
      { feature: "substrate", thermalConductivity: KAPPA_FR4 },
      { feature: "pkg_left", thermalConductivity: KAPPA_EMC },
      { feature: "pkg_right", thermalConductivity: KAPPA_EMC },
    ],
  };
}

/**
 * 5 V across a 42.5 ohm pass element into an 82.5 ohm load, PLUS two 10 ohm "traces" in the return —
 * so the netlist carries both a device and two elements whose watts belong to the laminate.
 */
function netlist(): Netlist {
  return {
    nets: [
      {
        name: "IN",
        code: 1,
        nodes: [
          { ref: "V1", pin: "1" },
          { ref: "R1", pin: "1" },
        ],
      },
      {
        name: "OUT",
        code: 2,
        nodes: [
          { ref: "R1", pin: "2" },
          { ref: "R2", pin: "1" },
        ],
      },
      {
        name: "MID",
        code: 3,
        nodes: [
          { ref: "R2", pin: "2" },
          { ref: "R_T_1", pin: "1" },
        ],
      },
      {
        name: "MID2",
        code: 4,
        nodes: [
          { ref: "R_T_1", pin: "2" },
          { ref: "R_T_2", pin: "1" },
        ],
      },
      {
        name: "GND",
        code: 5,
        nodes: [
          { ref: "V1", pin: "2" },
          { ref: "R_T_2", pin: "2" },
        ],
      },
    ],
    components: [
      { ref: "V1", value: "5", footprint: "", libId: "", uuidPath: "" },
      { ref: "R1", value: "42.5", footprint: "", libId: "", uuidPath: "" },
      { ref: "R2", value: "82.5", footprint: "", libId: "", uuidPath: "" },
      { ref: "R_T_1", value: "10", footprint: "", libId: "parasitic", uuidPath: "" },
      { ref: "R_T_2", value: "10", footprint: "", libId: "parasitic", uuidPath: "" },
    ],
  };
}

const REGION_LEFT = { at: [-20, 0, 2] as [number, number, number], radiusMm: 4 };
const REGION_RIGHT = { at: [20, 0, 2] as [number, number, number], radiusMm: 4 };

function request(over: Partial<BoardConductionInput> = {}): BoardConductionInput {
  const { doc, bodies } = fixture();
  return {
    doc,
    bodies,
    substrate: "substrate",
    netlist: netlist(),
    electricalLength: SHORT,
    targetOf: (ref) =>
      ref === "R1"
        ? { bodyId: "pkg_left" }
        : ref === "R_T_1"
          ? { bodyId: "substrate", region: REGION_LEFT }
          : ref === "R_T_2"
            ? { bodyId: "substrate", region: REGION_RIGHT }
            : null,
    ambientK: AMBIENT,
    // R2 IS THE BENCH'S LOAD, not a part this design failed to place — so it is reported at `info`
    // rather than floating the overlay's trust to `unreliable` forever. See `BoardConductionInput`.
    offBoard: ["R2"],
    plane: "board_plane",
    patch: { uMin: -28, uMax: 28, vMin: -12, vMax: 12, nu: 29, nv: 13 },
    maxIterations: 4000,
    ...over,
  } as BoardConductionInput;
}

/** The hottest sample's u, in the plane's own millimetres. */
function hottestU(field: SurfaceField): number {
  let peak = -Infinity;
  let u = NaN;
  for (const s of surfaceFieldSamples(field))
    if (s.value > peak) {
      peak = s.value;
      u = s.at[0]!;
    }
  return u;
}

test("the watts are the circuit's own, and every one of them reaches a body", () => {
  const run = solveBoardConduction(request());
  // THE CLOSED FORM: with 42.5 + 82.5 + 10 + 10 = 145 ohm across 5 V the current is 34.48 mA, so the
  // pass element dissipates I²R = 50.5 mW and each 10 ohm element 11.9 mW. Computed here from Ohm's
  // law over the netlist above, not read back off anything this module produced.
  const i = 5 / 145;
  const expected = i * i * (42.5 + 10 + 10);
  assert.ok(
    Math.abs(run.dissipation.appliedW - expected) / expected < 1e-6,
    `${run.dissipation.appliedW} W reached a body against the closed form ${expected} W`,
  );
  // The load is not placed and is REPORTED, never dropped.
  assert.deepEqual(
    run.dissipation.unplaced.map((u) => u.ref),
    ["R2"],
  );
  // AND THE COPPER'S ABSENCE IS STATED, with its direction.
  assert.ok(
    run.report.degradations.includes(COPPER_NOT_IN_DOMAIN),
    "the copper's absent spreading is not named, so a reader has no way to know which way the error runs",
  );
});

test("A REGION PUTS THE WATTS WHERE THE COPPER IS — and dropping it smears them to the middle", () => {
  // THE LOCALITY CLAIM, made twice so it cannot be satisfied by an accident of the grid: one region on
  // the left, one on the right, one at a time. The hot spot follows.
  const only = (region: { at: [number, number, number]; radiusMm: number }) => {
    const run = solveBoardConduction(
      request({
        targetOf: (ref: string): DissipationTarget | null =>
          ref === "R_T_1" ? { bodyId: "substrate", region } : null,
      }),
    );
    return hottestU((run.overlay as unknown as { field: SurfaceField }).field);
  };
  const left = only(REGION_LEFT);
  const right = only(REGION_RIGHT);
  assert.ok(left < -8, `the left region's hot spot is at u = ${left}, not on the left`);
  assert.ok(right > 8, `the right region's hot spot is at u = ${right}, not on the right`);
  assert.ok(right - left > 20, `the two regions produced hot spots ${right - left} mm apart`);

  // THE SMEAR, as a MUST-FAIL CONTROL: the same watts in the same body with NO region land everywhere,
  // so the hot spot is the slab's own centre and neither of the two answers above.
  const smeared = solveBoardConduction(
    request({
      targetOf: (ref: string): DissipationTarget | null =>
        ref === "R_T_1" ? { bodyId: "substrate" } : null,
    }),
  );
  const middle = hottestU((smeared.overlay as unknown as { field: SurfaceField }).field);
  assert.ok(
    Math.abs(middle) < 6,
    `a region-less dissipation should heat the whole slab evenly and peak near its centre; it peaked ` +
      `at u = ${middle}`,
  );
});

test("a domain with no substrate body is REFUSED — the copper's watts have nowhere to land", () => {
  const { doc, bodies } = fixture();
  assert.throws(
    () =>
      solveBoardConduction(
        request({ doc, bodies: bodies.filter((b) => b.feature !== "substrate") }),
      ),
    /the substrate "substrate" is not a body of this thermal domain/,
  );
});

test("a body that states no thermal conductivity is REFUSED by name", () => {
  const { bodies } = fixture();
  assert.throws(
    () =>
      solveBoardConduction(
        request({
          bodies: bodies.map((b) =>
            b.feature === "pkg_left" ? { ...b, thermalConductivity: 0 } : b,
          ),
        }),
      ),
    /body "pkg_left" states a thermal conductivity of 0/,
  );
});

test("an empty domain is the ABSENCE OF A QUESTION, and says so", () => {
  assert.throws(() => solveBoardConduction(request({ bodies: [] })), /absence of a question/);
});

test("a NON-CONVERGED run is labelled rather than refused", () => {
  const run = solveBoardConduction(request({ maxIterations: 1, tolerance: 1e-14 }));
  const legend = overlayLegend(run.overlay);
  assert.equal(legend.trust, "unreliable");
  assert.ok(
    legend.warnings.some((w) => /converge/i.test(w)),
    JSON.stringify(legend.warnings),
  );
  // …and a CONVERGED one is not, so the label carries information.
  assert.equal(overlayLegend(solveBoardConduction(request()).overlay).trust, "degraded");
});

// ── The extent a net's copper occupies ─────────────────────────────────────────────────────────────

const conductor = (points: { x: number; y: number }[]): LoweredConductor =>
  ({
    id: "c",
    featureId: "f",
    source: { kind: "run", points, widthMm: 0.25, layer: "F.Cu", rule: "any" },
  }) as unknown as LoweredConductor;

test("a net's extent is its own copper, Y-FLIPPED into the projection's frame", () => {
  // THE FLIP IS THE HALF THAT IS EASY TO GET WRONG AND IMPOSSIBLE TO NOTICE. `board-3d-bridge.ts` maps
  // board millimetres to world by negating y (`minY: min(-p.y)`), because KiCad's board frame is
  // y-down. Dropping it mirrors every region about the board's centre line, which on a symmetric board
  // looks almost right.
  const region = netCopperExtent(
    [
      conductor([
        { x: 0, y: 4 },
        { x: 10, y: 8 },
      ]),
    ],
    { centreZMm: 0.8, halfThicknessMm: 0.8 },
  )!;
  assert.deepEqual(region.at, [5, -6, 0.8]);
  // The radius spans the run AND the slab's thickness, so the ball reaches through the laminate.
  const inPlane = 0.5 * Math.hypot(10, 4);
  assert.ok(Math.abs(region.radiusMm - (inPlane + 0.8)) < 1e-12, `radius ${region.radiusMm}`);
});

test("a net with no copper at all produces NO region rather than a zero-radius one", () => {
  // A zero-radius region selects no cell, and the kernel refuses it by name. `null` is what makes the
  // caller report the element as UNPLACED instead — a different and true statement.
  assert.equal(netCopperExtent([], { centreZMm: 0, halfThicknessMm: 1 }), null);
  // A single point — a via with no run on it — takes the slab's own half-thickness rather than zero.
  const point = netCopperExtent([conductor([{ x: 2, y: 2 }])], {
    centreZMm: 0,
    halfThicknessMm: 0.8,
  })!;
  assert.equal(point.radiusMm, 0.8);
});

test("bodyThickness reads the slab's own triangles", () => {
  const { doc } = fixture();
  assert.deepEqual(bodyThickness(doc, "substrate"), { centreZMm: 2, halfThicknessMm: 2 });
});

// ── The seam's own conservation check ──────────────────────────────────────────────────────────────

test("THE SEAM REFUSES watts the two sides of the wire do not agree on", () => {
  // TAKEN AS NUMBERS rather than coaxed out of a solve, for the reason the check was extracted: it
  // only ever fires under ANOTHER defect, so without a direct test a mutation deletes it in silence
  // and every one of its neighbours still passes. Measured: it did exactly that.
  assert.doesNotThrow(() =>
    refuseSeamImbalance({ handedOverW: 0.068, receivedW: 0.068, elements: 8 }),
  );
  // Floating-point equality is not the bar; the tolerance is the discrete power identity's own.
  assert.doesNotThrow(() =>
    refuseSeamImbalance({ handedOverW: 0.068, receivedW: 0.068 * (1 + 1e-9), elements: 8 }),
  );
  // THE REAL CASE: seven parasitic elements collapsed to one, so 41 uW of 68 mW never arrived.
  assert.throws(
    () => refuseSeamImbalance({ handedOverW: 0.06801308, receivedW: 0.06797219, elements: 8 }),
    (e: Error) => {
      assert.match(e.message, /the bridge handed over/);
      assert.match(e.message, /computed from a different geometry/);
      return true;
    },
  );
  // A run that handed over NOTHING is not a mismatch — there is no scale to be relative to.
  assert.doesNotThrow(() => refuseSeamImbalance({ handedOverW: 0, receivedW: 0, elements: 0 }));
});
