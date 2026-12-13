// SURFACE (d), END TO END — a solved temperature field, over the SAME SOLID the electrical solve used,
// projected onto a plane of the document, and unable to be saved.
//
// ══════════════════════════════════════════════════════════════════════════════════════════════════
// THE ANCHORS ARE NOT THIS CODE.
//
//   • the watts: the divider's closed form. I = 5/(42.5+82.5) = 40 mA, so the pass element drops
//     1.7 V and dissipates 68 mW. `board-thermal.test.ts` uses the same anchor one level down.
//   • the transfer: the coupled kernel's own discrete power identity, and the exact equality between
//     the watts the bridge SENT and the watts the field RECEIVED — a tolerance there would pass for a
//     path that quietly divided, rounded or redistributed.
//   • the placement: MOVE THE DISSIPATING BODY AND THE HOT SPOT MOVES. Same netlist, same watts.
//   • non-persistence: `serializeDocument(doc)` walks `doc`, and the codec round trip is asked whether
//     anything came back — by SHAPE, since a `DerivedAnnotation` is branded with a module-private
//     symbol and has no home in `ThreeDDocument` at all.
//
// THE GEOMETRY IS A FIXTURE AND SAYS SO. A real four-layer board's copper is 35 µm and the shipped
// uniform grid's finest cell is ~1 mm, so its foil claims no cell and the domain reads as "nothing
// conducts" — measured on `Demos/Rail monitor.edax` and recorded in
// docs/records/findings/2026-09-03-a-pcb-is-not-a-coupled-thermal-domain-and-four-walls-say-so.md — which
// measured, after C3 landed, that this is NOT lifted by the graded grid: the coupled family refuses a
// graded mesh outright, and the wall that survives is the foil and the laminate sharing cells. So the
// mechanism is proven on geometry the shipped grid CAN express and the real board's own surface
// reports the refusal by name.
// ══════════════════════════════════════════════════════════════════════════════════════════════════

import test from "node:test";
import assert from "node:assert/strict";
import type { DatumPlane, MeshBodyFeature, ThreeDDocument } from "@commandagi/3d-core/types";
import {
  DerivedAnnotationLayer,
  isDerivedAnnotation,
} from "@commandagi/3d-core/derived-annotations";
import { overlayLegend } from "@commandagi/3d-core/field-overlay";
import { deserializeDocument, serializeDocument } from "@commandagi/3d-core/io";
import {
  BoardThermalOverlay,
  THERMAL_PRODUCER_ID,
  solveBoardThermal,
  thermalOverlays,
  type BoardThermalBody,
  type BoardThermalInput,
} from "./board-thermal-overlay";
import type { Netlist } from "../lib/model/types";

const AMBIENT = 293.15;
/** Well under `ELECTRICALLY_SHORT`'s λ/10 window — the same figure `board-thermal.test.ts` states. */
const SHORT = 0.01;

/** An axis-aligned box as a `meshBody`, in world mm. */
function box(
  id: string,
  min: [number, number, number],
  max: [number, number, number],
): MeshBodyFeature {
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
  origin: [0, 0, 14],
  normal: [0, 0, 1],
  xAxis: [1, 0, 0],
};

/**
 * A slab that CONDUCTS with a package sitting beside it — the two-body domain the coupled family
 * needs, at a size the shipped uniform grid can hold. `packageAtX` is where the dissipating body is.
 */
function fixture(packageAtX: number): {
  doc: ThreeDDocument;
  bodies: BoardThermalBody[];
  packageId: string;
} {
  const slab = box("slab", [-30, -14, 0], [30, 14, 14]);
  const pkg = box("package", [packageAtX - 6, -6, 14], [packageAtX + 6, 6, 22]);
  const doc: ThreeDDocument = {
    id: "thermal-fixture",
    name: "Thermal fixture",
    units: "mm",
    planes: { board_plane: PLANE },
    features: { slab, package: pkg },
    presentation: { order: ["slab", "package"] },
    parameters: {},
    bodyMeta: {},
  };
  return {
    doc,
    packageId: "package",
    bodies: [
      // Copper: 5.8e7 S/m and 401 W/(m·K), the published figures for annealed copper at 300 K.
      { feature: "slab", material: { thermalConductivity: 401, conductivity: 5.8e7 } },
      // A moulded package: ~0.8 W/(m·K) for a standard epoxy moulding compound.
      { feature: "package", material: { thermalConductivity: 0.8 } },
    ],
  };
}

/** 5 V across a 42.5 Ω pass element into an 82.5 Ω load: I = 40 mA, so the pass drops 1.7 V. */
function benchNetlist(): Netlist {
  return {
    nets: [
      {
        name: "VBENCH",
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
        name: "GND",
        code: 3,
        nodes: [
          { ref: "V1", pin: "2" },
          { ref: "R2", pin: "2" },
        ],
      },
    ],
    components: [
      { ref: "V1", value: "5", footprint: "", libId: "", uuidPath: "" },
      { ref: "R1", value: "42.5", footprint: "", libId: "", uuidPath: "" },
      { ref: "R2", value: "82.5", footprint: "", libId: "", uuidPath: "" },
    ],
  };
}

/**
 * A refresh request over the FIELD route — the overlay class does not choose the physics, so a caller
 * hands it the solve. See `BoardThermalOverlay`'s own docblock for why that is a callback.
 */
function refreshOf(input: BoardThermalInput) {
  return {
    doc: input.doc,
    bodies: input.bodies,
    plane: input.plane,
    solve: () => solveBoardThermal(input),
  };
}

function request(at: number, over: Partial<BoardThermalInput> = {}): BoardThermalInput {
  const { doc, bodies, packageId } = fixture(at);
  return {
    doc,
    bodies,
    netlist: benchNetlist(),
    electricalLength: SHORT,
    bodyOf: (ref) => (ref === "R1" ? packageId : null),
    // The rail enters one end of the slab and returns at the other. 1 mV across annealed copper is a
    // deliberately small IR drop, so the Joule term is negligible beside the package's 68 mW and the
    // hot spot is unambiguously the DEVICE's — which is what surface (d) claims to show.
    electrodes: [
      { id: "rail", at: [-28, 0, 7], radiusMm: 6, potentialV: 1e-3 },
      { id: "return", at: [28, 0, 7], radiusMm: 6, potentialV: 0 },
    ],
    ambientK: AMBIENT,
    plane: "board_plane",
    patch: { uMin: -25, uMax: 25, vMin: -10, vMax: 10, nu: 25, nv: 9 },
    maxIterations: 4000,
    ...over,
  };
}

test("the watts come from THIS netlist's operating point and land in THIS document's own body", () => {
  const run = solveBoardThermal(request(0));
  // THE CLOSED FORM: I = 5/(42.5+82.5) = 0.04 A, so the pass element dissipates 0.04^2 * 42.5 = 68 mW.
  assert.deepEqual(
    run.dissipation.applied.map((a) => `${a.ref}->${a.bodyId}`),
    ["R1->package"],
  );
  assert.ok(
    Math.abs(run.dissipation.applied[0]!.watts - 0.068) < 1e-6,
    `the pass element dissipates ${run.dissipation.applied[0]!.watts} W, not I^2 R = 0.068 W`,
  );
  // The LOAD is not placed on this board, and the overlay says so rather than running short quietly.
  assert.deepEqual(
    run.dissipation.unplaced.map((u) => u.ref),
    ["R2"],
  );
  assert.ok(
    run.report.degradations.some((d) => d.detail.includes("R2")),
    "an unplaced dissipating device must reach the overlay's own record",
  );
  // AND THE FIELD IS WARMER THAN AMBIENT, over the solid the watts were attributed to.
  assert.ok(run.peakK > AMBIENT + 0.01, `peak ${run.peakK} K against ${AMBIENT} K ambient`);
  assert.equal(run.overlay.field.quantity.unit, "K");
  assert.equal(run.overlay.field.values.length, 25 * 9);
});

test("MOVING THE DISSIPATING PART MOVES THE HOT SPOT — same netlist, same watts", () => {
  const left = solveBoardThermal(request(-18));
  const right = solveBoardThermal(request(18));
  assert.ok(
    Math.abs(left.dissipation.appliedW - right.dissipation.appliedW) < 1e-12,
    "the same netlist dissipated differently",
  );
  const moved = 36;
  assert.ok(
    Math.abs(right.hotSpotMm[0] - left.hotSpotMm[0]) > 0.5 * moved,
    `the hot spot barely moved: ${left.hotSpotMm[0]} -> ${right.hotSpotMm[0]} for a ${moved} mm move`,
  );
  // …and the OVERLAY moved with it, not just the kernel's own report.
  const peakAt = (run: ReturnType<typeof solveBoardThermal>): number => {
    const values = run.overlay.field.values;
    let best = 0;
    for (let i = 1; i < values.length; i++) if (values[i]! > values[best]!) best = i;
    const nu = 25;
    return -25 + ((best % nu) * 50) / (nu - 1);
  };
  assert.ok(
    peakAt(left) < 0 && peakAt(right) > 0,
    `overlay peaks at ${peakAt(left)} / ${peakAt(right)}`,
  );
});

test("a body with no stated material is REFUSED, and the refusal names it", () => {
  const base = request(0);
  assert.throws(
    () =>
      solveBoardThermal({
        ...base,
        bodies: [
          ...base.bodies.slice(0, 1),
          { feature: "package", material: { thermalConductivity: 0 } },
        ],
      }),
    (e: Error) => /package/.test(e.message) && /picture of an assumption/.test(e.message),
  );
});

test("a body the document does not hold is REFUSED rather than skipped", () => {
  const base = request(0);
  assert.throws(
    () =>
      solveBoardThermal({
        ...base,
        bodies: [...base.bodies, { feature: "heatsink", material: { thermalConductivity: 200 } }],
      }),
    (e: Error) => /heatsink/.test(e.message) && /different board/.test(e.message),
  );
});

test("a solve that does not converge SAYS SO, and the overlay's own legend carries it", () => {
  // THE MUST-FAIL CONTROL for "presented identically to one that did". One iteration cannot reach a
  // coupled fixed point, and the answer that comes back is a real field of real numbers — which is
  // exactly why the convergence claim has to be read off the run rather than off the picture.
  const run = solveBoardThermal(request(0, { maxIterations: 1, tolerance: 1e-14 }));
  assert.ok(
    run.report.degradations.some((d) => d.code === "solve-not-converged"),
    `a 1-iteration coupled solve reported ${JSON.stringify(run.report.degradations.map((d) => d.code))}`,
  );
  assert.equal(run.overlay.provenance.kind, "solved");
  assert.equal(
    run.overlay.provenance.kind === "solved" ? run.overlay.provenance.converged : true,
    false,
  );
  const legend = overlayLegend(run.overlay);
  assert.equal(legend.trust, "unreliable");
  assert.ok(
    legend.warnings.length > 0,
    "an unreliable overlay whose legend says nothing is the lie",
  );
  assert.equal(run.overlay.severity, "error");
});

test("THE OVERLAY IS NOT PERSISTED — reopening the document shows none rather than a stale one", () => {
  const base = request(0);
  const layer = new DerivedAnnotationLayer();
  const overlay = new BoardThermalOverlay(layer);
  const refreshed = overlay.refresh(refreshOf(base));
  assert.equal(refreshed.republished, true);
  assert.equal(thermalOverlays(refreshed.read).length, 1);
  assert.ok(isDerivedAnnotation(thermalOverlays(refreshed.read)[0]));

  // SAVE AND REOPEN. The codec walks the document; the document does not reference the layer, and a
  // `DerivedAnnotation` is branded with a module-private symbol that no JSON can carry — so this is a
  // question about SHAPE and the round trip has nothing to drop.
  const reopened = deserializeDocument(serializeDocument(base.doc));
  const serialized = JSON.stringify(reopened);
  assert.ok(
    !serialized.includes(THERMAL_PRODUCER_ID),
    "the producer id reached the saved document",
  );
  assert.ok(
    !serialized.includes("derivedFieldOverlay"),
    "a derived overlay reached the saved document",
  );
  assert.equal(
    new DerivedAnnotationLayer().read(reopened, THERMAL_PRODUCER_ID),
    undefined,
    "a fresh session over the reopened document must hold no overlay at all",
  );
});

test("the overlay DIES when a body of its domain moves — it is never last run's answer", () => {
  const layer = new DerivedAnnotationLayer();
  const overlay = new BoardThermalOverlay(layer);
  const first = overlay.refresh(refreshOf(request(-18)));
  assert.equal(thermalOverlays(first.read).length, 1);

  // The same producer, over a document whose dissipating body has MOVED. W11 digests the producer's
  // inputs, so this is the graph answering rather than a heuristic.
  const moved = request(18);
  const read = layer.read(moved.doc, THERMAL_PRODUCER_ID);
  assert.equal(read?.status, "stale");
  assert.deepEqual(thermalOverlays(read), []);
});

test("a second refresh over an unchanged document does NOT pay for another coupled solve", () => {
  const layer = new DerivedAnnotationLayer();
  const overlay = new BoardThermalOverlay(layer);
  const input = request(0);
  assert.equal(overlay.refresh(refreshOf(input)).republished, true);
  const again = overlay.refresh(refreshOf(input));
  assert.equal(again.republished, false);
  assert.equal(again.run, null);
  assert.equal(thermalOverlays(again.read).length, 1);
});
