// SURFACE (d) AS THE BOARD VIEW SEES IT — including the one thing it has to be able to say about the
// board this product actually ships.
//
// The mechanism is proven in `model/board-thermal-overlay.test.ts` against geometry the shipped
// uniform grid can express. THIS file is about the real one: `Demos/Rail monitor.edax`, four copper
// layers, 35 um of foil. It asserts that the surface REFUSES by name rather than rendering an empty
// board, because "no overlay" and "no heat" are the same picture and only one of them is true.

import test from "node:test";
import assert from "node:assert/strict";
import { DerivedAnnotationLayer } from "@commandagi/3d-core/derived-annotations";
import { BoardThermalOverlay } from "../../model/board-thermal-overlay";
import { demoBoard } from "../../demoBoard";
import { projectPcbToThreeD } from "../../lib/model/board-3d-bridge";
import {
  benchFromBoard,
  boardPatch,
  conductionDomain,
  electrodesForPart,
  regulatorDissipationW,
  thermalDomain,
  thermalView,
  type BoardThermalFacts,
  type ProjectedBoard,
} from "./thermal-view";
import { demoBoard as demoBoardGraph } from "../../demoBoard";
import { boardThermalRoute, PLANAR_BOARD } from "../../model/thermal-method";
import type { Netlist } from "../../lib/model/types";
import { readParts, type EdaPart } from "../../model/circuit";
import { documentPads, type Pad } from "@commandagi/3d-core/terminals";
import {
  isDerivedAnnotation,
  surfaceFieldSamples,
  type SurfaceField,
} from "@commandagi/3d-core/derived-annotations";
import { overlayLegend, projectFieldOntoPlane } from "@commandagi/3d-core/field-overlay";
import { deserializeDocument, serializeDocument } from "@commandagi/3d-core/io";
import {
  solveBoardThermal,
  THERMAL_PRODUCER_ID,
  thermalProducer,
} from "../../model/board-thermal-overlay";
import type { FieldVolume } from "@commandagi/3d-core/field-volume";
import type { StepReport } from "@commandagi/3d-core/step-report";

import { literals } from "@commandagi/document/graph";
/** A standard epoxy moulding compound. Published range 0.6-1.0 W/(m.K); 0.8 is the middle of it. */
const EMC = { thermalConductivity: 0.8, source: "epoxy moulding compound, 0.6-1.0 W/(m.K)" };

function projected(): ProjectedBoard {
  const projection = projectPcbToThreeD(demoBoard(), { name: "Rail monitor" });
  return {
    document: projection.document,
    stack: projection.layers.stack,
    planeIds: projection.layers.planeIds,
    components: projection.components.map((c) => ({
      footprintRef: c.footprintRef,
      featureIds: c.featureIds,
    })),
    boardBounds: projection.boardBounds,
  };
}

/**
 * THE FACTS OF A MOULDED PART — `board: false`, which is the ONE clause whose failure routes to the
 * volumetric solver instead of refusing. Everything else is stated true so the route is decided by
 * that clause alone.
 */
const MOULDED_FACTS: BoardThermalFacts = {
  board: false,
  coplanar: false,
  referencePlaneContinuous: true,
  electricalLength: 0.01,
};

/** 5 V in, 3.3 V out at 40 mA — the LDO's pass element as what it electrically IS, a resistance. */
function bench(board: ProjectedBoard) {
  const bodyOfRef = new Map(board.components.map((c) => [c.footprintRef, c.featureIds[0]!]));
  const netlist: Netlist = {
    nets: [
      {
        name: "+5V",
        code: 1,
        nodes: [
          { ref: "V1", pin: "1" },
          { ref: "R1", pin: "1" },
        ],
      },
      {
        name: "+3V3",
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
  return {
    // THE FIELD ROUTE, taken deliberately: this fixture is about what the COUPLED solve does with a
    // real four-layer board's geometry, which is still the answer for a moulded interconnect.
    facts: MOULDED_FACTS,
    netlist,
    electricalLength: 0.01,
    targetOf: (ref: string) => {
      const bodyId = ref === "R1" ? (bodyOfRef.get("U2") ?? null) : null;
      return bodyId === null ? null : { bodyId };
    },
    electrodes: [
      { id: "rail", at: [2.19, -15, 1.62] as [number, number, number], radiusMm: 1, potentialV: 5 },
      {
        id: "return",
        at: [4.73, -15, 1.62] as [number, number, number],
        radiusMm: 1,
        potentialV: 0,
      },
    ],
    ambientK: 293.15,
    packages: EMC,
    maxIterations: 200,
  };
}

test("the domain is assembled from the projection's OWN declarations, never from a feature name", () => {
  const board = projected();
  const { bodies, refusal } = thermalDomain(board, EMC);
  assert.match(
    refusal ?? "",
    /unrebuilt conductor/,
    "materials exist but canonical copper is not yet meshed",
  );
  assert.ok(bodies.length >= 10, `only ${bodies.length} bodies in the domain`);
  // Every placed component is in it, keyed by the body the PROJECTION says it produced.
  for (const component of board.components)
    for (const feature of component.featureIds)
      assert.ok(
        bodies.some((b) => b.feature === feature),
        `${component.footprintRef}'s body ${feature} is not in the thermal domain`,
      );
  // A package takes the CALLER's stated conductivity; the board structure takes the STACK's.
  const pkg = bodies.find((b) => b.feature === board.components[0]!.featureIds[0]);
  assert.equal(pkg!.material.thermalConductivity, EMC.thermalConductivity);
  const copper = bodies.find((b) => /copper/i.test(b.feature));
  assert.equal(copper!.material.thermalConductivity, 401, "copper's own W/(m.K), from the stack");
  assert.equal(copper!.material.conductivity, 5.8e7);
  // …and nothing else conducts electrically. A mask is an insulator by having NO conductivity stated.
  for (const body of bodies)
    if (!/copper|barrel/i.test(body.feature))
      assert.equal(
        body.material.conductivity,
        undefined,
        `${body.feature} conducts and should not`,
      );
});

test("a stack that states no thermal conductivity is REFUSED, naming which plies", () => {
  const board = projected();
  const stripped = {
    ...board,
    stack: {
      ...board.stack!,
      layers: board.stack!.layers.map((l) => ({ ...l, material: undefined })),
    },
  };
  const { bodies, refusal } = thermalDomain(stripped, EMC);
  assert.deepEqual(bodies, []);
  assert.match(refusal ?? "", /conductor plies/);
  assert.match(refusal ?? "", /picture of the assumption/);
});

// ── THE FOIL ENTERS AS A SHEET, AND THE TWO FACTS THAT COSTS ────────────────────────────────────────
//
// Every number below is anchored on something that is NOT this code: the oz→thickness conversion is
// arithmetic over the stack's OWN copper weight and the CRC's density for copper, and the sheet
// resistance is the figure every sheet-resistance layout guide prints for 1 oz copper.

/** 1 oz avoirdupois, in kg. */
const OZ_KG = 0.028349523125;
/** 1 ft², in m². */
const FT2_M2 = 0.09290304;

test("the copper plies are handed over as SHEETS at the cross-section's OWN finished thickness", () => {
  const board = projected();
  const { bodies, refusal } = thermalDomain(board, EMC);
  assert.match(refusal ?? "", /unrebuilt conductor/);
  const ply = board.stack!.layers.find((l) => l.role === "conductor")!;
  const foil = bodies.filter((b) => b.material.sheetThicknessM !== undefined);
  assert.equal(foil.length, 2, "the two outer copper bodies, and nothing else, are sheets");
  for (const body of foil) assert.match(body.feature, /^eda_(top|bottom)_copper$/);

  // THE ANCHOR IS THE COPPER WEIGHT, not the number beside it. A ply quoted at 1 oz/ft² of a metal of
  // density rho is t = (1 oz / 1 ft²) / rho thick — 34.06 µm for copper at 8960 kg/m³ (CRC). The
  // process table states 0.035 mm, which is 2.8% above that nominal and is what a real 1 oz foil
  // finishes at. A window of 5% therefore admits the real figure and excludes, for instance, the
  // 0.5 oz inner ply (a factor of 2.3 away) being picked up instead.
  const fromWeight = OZ_KG / FT2_M2 / ply.material!.density!;
  const perOz = fromWeight * ply.copperWeightOz!;
  for (const body of foil)
    assert.ok(
      Math.abs(body.material.sheetThicknessM! - perOz) / perOz < 0.05,
      `${body.feature} declares ${body.material.sheetThicknessM} m of copper against ${perOz} m for ` +
        `${ply.copperWeightOz} oz/ft²`,
    );

  // AND THE SHEET RESISTANCE THAT IMPLIES IS THE PUBLISHED ONE. R_s = 1/(sigma t); every layout guide
  // quotes ~0.49 mΩ/square for 1 oz copper. That is the number the kernel divides by, so getting the
  // units wrong by 1000 (mm where metres were asked for) moves it by 1000 and this catches it.
  for (const body of foil) {
    const rs = 1 / (body.material.conductivity! * body.material.sheetThicknessM!);
    assert.ok(Math.abs(rs - 4.9e-4) / 4.9e-4 < 0.05, `R_s = ${rs} Ω/square, published ~4.9e-4`);
  }

  // THE PERMEABILITY IS A MEASUREMENT AND NOT THE CONVENTION 1. Copper is diamagnetic: the CRC's
  // volume susceptibility is chi = -9.63e-6, so mu_r = 1 + chi is just BELOW one. A stack that wrote
  // the convention instead would pass "is a number" and fail this.
  for (const body of foil) {
    const mur = body.material.relativePermeability!;
    assert.ok(mur < 1, `mu_r = ${mur}; copper is diamagnetic, so it is below 1`);
    assert.ok(Math.abs(mur - 1) < 2e-5, `mu_r = ${mur} is not a copper-like susceptibility`);
  }
});

test("TOP and BOTTOM copper are DIFFERENT PLIES, and each body's sheet thickness is its OWN — never the other's", () => {
  // A routine real-world spec states DIFFERENT copper weights top vs bottom (1 oz signal top / 2 oz
  // power plane bottom, say). Before this fix, `thermalDomain` bound BOTH `eda_top_copper` and
  // `eda_bottom_copper` to the FIRST conductor ply array-order finds (always `F.Cu`), so on an
  // asymmetric stack the bottom body's own declared thickness was silently discarded in favour of the
  // top ply's — no refusal, no warning, a physically wrong sheet resistance. This is anchored on the
  // stack's OWN declared thickness for each named ply, not on this code's current output.
  const board = projected();
  const stack = board.stack!;
  const topStated = stack.layers.find((l) => l.name === "F.Cu")!.thickness!;
  const bottomStated = topStated * 2; // a 2 oz bottom plane against a 1 oz top — genuinely asymmetric
  const asymmetric: ProjectedBoard = {
    ...board,
    stack: {
      ...stack,
      layers: stack.layers.map((l) =>
        l.name === "B.Cu" ? { ...l, thickness: bottomStated, copperWeightOz: 2 } : l,
      ),
    },
  };
  const { bodies, refusal } = thermalDomain(asymmetric, EMC);
  assert.match(refusal ?? "", /unrebuilt conductor/);
  const top = bodies.find((b) => b.feature === "eda_top_copper")!;
  const bottom = bodies.find((b) => b.feature === "eda_bottom_copper")!;
  assert.notEqual(
    top.material.sheetThicknessM,
    bottom.material.sheetThicknessM,
    "an asymmetric stack must not produce two identical sheet thicknesses",
  );
  assert.equal(
    top.material.sheetThicknessM,
    topStated * 1e-3,
    "eda_top_copper must read F.Cu's OWN declared thickness",
  );
  assert.equal(
    bottom.material.sheetThicknessM,
    bottomStated * 1e-3,
    "eda_bottom_copper must read B.Cu's OWN (doubled) thickness, not F.Cu's",
  );
});

test("a PLATED BARREL is copper THERMALLY and is not an electrical conductor, because no wall thickness is stated", () => {
  // The cross-section states the finished thickness of every copper PLY and says nothing about the
  // wall of a plated through-hole; the projection draws that barrel at a hard-coded 0.04 mm. A sheet
  // admitted on that number would be a sheet resistance derived from how the viewer draws a cylinder.
  const board = projected();
  const { bodies } = thermalDomain(board, EMC);
  const barrel = bodies.find((b) => b.feature === "eda_plated_barrels");
  assert.ok(
    barrel,
    "the demo board has plated through holes and they must be in the thermal domain",
  );
  assert.equal(barrel!.material.thermalConductivity, 401, "it is copper, and copper conducts heat");
  assert.equal(barrel!.material.conductivity, undefined);
  assert.equal(barrel!.material.sheetThicknessM, undefined);
});

test("a cross-section that states no ply thickness, or no permeability, is REFUSED and says which", () => {
  const board = projected();
  type Ply = NonNullable<ProjectedBoard["stack"]>["layers"][number];
  const strip = (over: (l: Ply) => Ply): ProjectedBoard => ({
    ...board,
    stack: {
      ...board.stack!,
      layers: board.stack!.layers.map((l) => (l.role === "conductor" ? over(l) : l)),
    },
  });
  const noThickness = thermalDomain(
    strip((l) => ({ ...l, thickness: undefined })),
    EMC,
  );
  assert.deepEqual(noThickness.bodies, []);
  assert.match(noThickness.refusal ?? "", /a finished thickness/);
  assert.match(noThickness.refusal ?? "", /skin depth|thin against the width/);

  const noMu = thermalDomain(
    strip((l) => ({ ...l, material: { ...l.material!, relativePermeability: undefined } })),
    EMC,
  );
  assert.deepEqual(noMu.bodies, []);
  assert.match(noMu.refusal ?? "", /a relative permeability/);
  assert.match(noMu.refusal ?? "", /nobody wrote down|nobody supplied/);
});

test("the patch is the board's own outline, inset, and it is a lattice rather than a point", () => {
  const board = projected();
  const patch = boardPatch(board);
  assert.ok(patch.uMax - patch.uMin > 30 && patch.vMax - patch.vMin > 20);
  assert.ok(patch.nu > 1 && patch.nv > 1);
});

test("the field surface reports omitted conductor meshes before attempting a partial solve", () => {
  // The material stack is declared, but the projection's canonical conductor features have no
  // rebuilt meshes in this consumer. A pad-only field must never stand in for the complete board.
  const board = projected();
  const view = thermalView({
    overlay: new BoardThermalOverlay(new DerivedAnnotationLayer()),
    board,
    bench: bench(board),
  });
  assert.deepEqual(view.annotations, []);
  assert.equal(view.legend, null);
  assert.ok(
    view.refusal,
    "the surface rendered nothing and said nothing, which reads as 'no heat'",
  );
  assert.match(view.refusal!, /unrebuilt conductor/);
  assert.match(view.refusal!, /pcbTrace/);
});

test("a direct pad-only solve (the copper alone, no substrate) is still refused", () => {
  // Bypassing the EDA completeness boundary cannot produce a picture of the board. The old 3-D field refused the copper's
  // disconnected islands; the plate (sim-core went in wave G) conducts through the medium between them, so what refuses
  // now is the domain: the copper alone does not cover the board the overlay is asked for.
  const board = projected();
  const { bodies } = thermalDomain(board, EMC);
  const foil = bodies.find((b) => b.feature === "eda_top_copper")!;
  const dielectric = board.stack!.layers.find((l) => l.role === "dielectric")!.material!;
  assert.throws(
    () =>
      solveBoardThermal({
        doc: board.document,
        bodies: [foil],
        netlist: bench(board).netlist,
        electricalLength: 0.01,
        bodyOf: () => null,
        electrodes: bench(board).electrodes,
        ambientK: 293.15,
        backgroundThermalConductivity: dielectric.thermalConductivity!,
        plane: board.planeIds[0]!,
        patch: boardPatch(board),
        maxIterations: 50,
      }),
    (error: Error) => {
      assert.match(error.message, /outside the solved domain/);
      return true;
    },
  );
});

test("no bench condition is a REAL STATE and is not a refusal", () => {
  const view = thermalView({
    overlay: new BoardThermalOverlay(new DerivedAnnotationLayer()),
    board: projected(),
    bench: undefined,
  });
  assert.deepEqual(view.annotations, []);
  assert.equal(view.refusal, null);
});

// ── The bench condition: four numbers a person states, and the datasheet's own closed form ──────────

/**
 * The bench over the real seeded board, on its planar route.
 *
 * `entry` is a CONTROL now (`BoardBench.entry`'s own docblock) — this is the exact `(ref, pin)`
 * `defaultSupplyEntry` used to choose silently for U2's own supply net on this board, stated once
 * here rather than re-derived per test.
 */
const boardBench = (over: Record<string, unknown> = {}) => ({
  graph: demoBoardGraph(),
  ref: "U2",
  supplyV: 5,
  outputV: 3.3,
  loadA: 0.04,
  ambientK: 293.15,
  packages: EMC,
  referencePlaneLayer: "In1.Cu",
  frequencyHz: 1e3,
  electricalLength: 0.01,
  entry: { ref: "J1", pin: "1" },
  electrodes: [] as never[],
  maxIterations: 400,
  ...over,
});

test("the regulator's watts are (Vin - Vout) * I, and the bench splices that into the BOARD's netlist", () => {
  // THE ANCHOR IS THE DATASHEET, not this code: a linear regulator dissipates the drop times the load
  // current. An AP2112K at 5 V in / 3.3 V out / 40 mA dissipates 68 mW, which is the number a thermal
  // example in its own datasheet states.
  assert.ok(
    Math.abs(regulatorDissipationW({ supplyV: 5, outputV: 3.3, loadA: 0.04 }) - 0.068) < 1e-12,
  );

  const board = projected();
  const built = benchFromBoard(board, boardBench());
  assert.ok(!("refusal" in built), `the bench refused: ${"refusal" in built ? built.refusal : ""}`);
  const pass = built.netlist.components.find((c) => c.ref === "R_BENCH_PASS")!;
  // (5 - 3.3) / 0.04 = 42.5 ohm, and 0.04^2 * 42.5 = 68 mW. The two spellings of one number.
  assert.ok(Math.abs(Number(pass.value) - 42.5) < 1e-9, `the pass element is ${pass.value} ohm`);
  assert.ok(Math.abs(0.04 * 0.04 * Number(pass.value) - 0.068) < 1e-12);
  // The watts land in U2's OWN body, and nowhere else.
  const u2 = board.components.find((c) => c.footprintRef === "U2")!.featureIds[0];
  assert.deepEqual(built.targetOf("R_BENCH_PASS"), { bodyId: u2 });
  assert.equal(
    built.targetOf("R_BENCH_LOAD"),
    null,
    "the load is not on this board and must not be given a body",
  );

  // ── THE NETLIST IS THE SPLICED ONE, and that is the whole of clause 1 ──────────────────────────
  //
  // Every `R_<net>_<n>` in it is a resistance `parasitics.ts` MEASURED with a closed form whose
  // precondition this board satisfies. A bench over a three-element toy netlist would produce a
  // picture that looks the same and is a picture of something else.
  const parasitics = built.netlist.components.filter((c) => c.libId === "parasitic");
  assert.ok(parasitics.length > 10, `only ${parasitics.length} parasitic elements were spliced in`);
  assert.ok(
    parasitics.some((c) => c.ref.startsWith("R_") && Number(c.value) > 0),
    "no parasitic RESISTANCE reached the netlist, so no copper can dissipate",
  );
  // And the supply enters at the FAR end of the rail rather than at the regulator's own pad, or the
  // copper between them would be shorted out of the problem.
  const vbenchNet = built.netlist.nets.find((n) =>
    n.nodes.some((x) => x.ref === "V_BENCH" && x.pin === "1"),
  )!;
  const rpassNet = built.netlist.nets.find((n) =>
    n.nodes.some((x) => x.ref === "R_BENCH_PASS" && x.pin === "1"),
  )!;
  assert.notEqual(
    vbenchNet.name,
    rpassNet.name,
    "the bench supply landed on the regulator's own input net, which shorts out every millimetre of " +
      "rail copper — the exact resistance this route exists to put in the picture",
  );
});

test("A COMPONENT WHOSE FOOTPRINT LINKS MORE THAN ONE 3D BODY gets ALL of them, not just the first", () => {
  // THE MUST-FAIL CONTROL FOR "silently dropping every body but the first". A footprint with two
  // linked 3D model references is two bodies by construction (`board-3d-bridge.ts`'s `linkedPartFeature`
  // loop pushes one feature id per reference), and `conductionDomain`/`thermalDomain` mesh EVERY one of
  // them into the domain at the package's own thermal conductivity — so a target that names only
  // `featureIds[0]` leaves the rest meshed, solved, and thermally coupled to their neighbours with NO
  // source term of their own. No refusal fires and total watts still balance at the seam (the watts
  // are on A body of the right component, just not all of them), which is exactly why this defect
  // shipped with 26/26 and 10/10 narrow runs green: the shipped demo's own components each happen to
  // have exactly one body.
  const board = projected();
  // U2 (the regulator) IS a real placed component of this board — clone it with a second body appended
  // rather than inventing an unplaced ref, so this exercises the exact map `benchFromBoard` builds from
  // `board.components`, not a synthetic path nothing production reaches.
  const u2 = board.components.find((c) => c.footprintRef === "U2")!;
  const twoBody = {
    ...board,
    components: board.components.map((c) =>
      c.footprintRef === "U2"
        ? { ...c, featureIds: [...c.featureIds, `${c.featureIds[0]}_lead`] }
        : c,
    ),
  };
  const built = benchFromBoard(twoBody, boardBench());
  assert.ok(!("refusal" in built), `the bench refused: ${"refusal" in built ? built.refusal : ""}`);
  const target = built.targetOf("R_BENCH_PASS");
  assert.ok(target !== null, "the regulator's pass element must land somewhere");
  assert.deepEqual(
    target!.bodyId,
    [u2.featureIds[0], `${u2.featureIds[0]}_lead`],
    `only the first of U2's two bodies received the regulator's watts: ${JSON.stringify(target)}`,
  );

  // A THIRD-PARTY REAL COMPONENT, not the regulator and not a parasitic, exercises the OTHER branch of
  // `targetOf` — the plain `bodyOfRef.get(ref)` lookup at the tail of the function.
  const withExtra = {
    ...board,
    components: [...board.components, { footprintRef: "U_MULTI", featureIds: ["bodyA", "bodyB"] }],
  };
  const built2 = benchFromBoard(withExtra, boardBench());
  assert.ok(!("refusal" in built2));
  assert.deepEqual(
    built2.targetOf("U_MULTI"),
    { bodyId: ["bodyA", "bodyB"] },
    "a real component's SECOND body was silently dropped",
  );
});

test("a parasitic's watts land in the SUBSTRATE at its own net's extent, never smeared over the slab", () => {
  const board = projected();
  const built = benchFromBoard(board, boardBench());
  assert.ok(!("refusal" in built));
  const substrate = built.substrate!;
  assert.equal(substrate, "eda_board_substrate");

  const parasitic = built.netlist.components.find(
    (c) => c.libId === "parasitic" && c.ref.startsWith("R_"),
  )!;
  const target = built.targetOf(parasitic.ref)!;
  assert.equal(
    target.bodyId,
    substrate,
    "a trace's I2R belongs to the laminate, not to a copper body",
  );
  assert.ok(target.region, "it was smeared over the whole slab — the standing law, broken");

  // TWO DIFFERENT NETS GET TWO DIFFERENT REGIONS. One region for the whole board is a smear wearing a
  // region's clothes, and nothing else in this file could tell the two apart.
  const byNet = new Map<string, { x: number; y: number; r: number }>();
  for (const c of built.netlist.components) {
    if (c.libId !== "parasitic") continue;
    const t = built.targetOf(c.ref);
    if (!t?.region) continue;
    const net = c.ref.split("_").slice(1, -1).join("_");
    byNet.set(net, { x: t.region.at[0], y: t.region.at[1], r: t.region.radiusMm });
  }
  assert.ok(byNet.size >= 2, `only ${byNet.size} net(s) produced a region`);
  const centres = [...byNet.values()];
  assert.ok(
    centres.some((a) => centres.some((b) => Math.hypot(a.x - b.x, a.y - b.y) > 1)),
    `every net's region is at the same point, which is a smear: ${JSON.stringify(centres)}`,
  );
  // AND EVERY REGION IS INSIDE THE BOARD. A region off the board selects no cell and the kernel
  // refuses it by name — which is right, and would mean the y-flip was dropped.
  for (const [net, c] of byNet)
    assert.ok(
      c.x >= board.boardBounds.minX - 1 &&
        c.x <= board.boardBounds.maxX + 1 &&
        c.y >= board.boardBounds.minY - 1 &&
        c.y <= board.boardBounds.maxY + 1,
      `${net}'s region at (${c.x}, ${c.y}) is off the board ${JSON.stringify(board.boardBounds)} — ` +
        `the board-to-world y-flip has been dropped`,
    );
});

test("a bench that cannot dissipate is REFUSED before a solve is paid for", () => {
  const board = projected();
  const noLoad = benchFromBoard(board, boardBench({ loadA: 0 }));
  assert.match("refusal" in noLoad ? noLoad.refusal : "", /dissipates nothing/);
  const boosting = benchFromBoard(board, boardBench({ outputV: 9 }));
  assert.match("refusal" in boosting ? boosting.refusal : "", /cannot output/);
  const absent = benchFromBoard(board, boardBench({ ref: "U9" }));
  assert.match("refusal" in absent ? absent.refusal : "", /not a placed component/);
});

// ══════════════════════════════════════════════════════════════════════════════════════════════════
// SURFACE (d) ON THE SHIPPED BOARD — the acceptance clauses, driven end to end.
// ══════════════════════════════════════════════════════════════════════════════════════════════════

function planarView(over: Record<string, unknown> = {}, board = projected()) {
  const built = benchFromBoard(board, boardBench(over));
  assert.ok(!("refusal" in built), `the bench refused: ${"refusal" in built ? built.refusal : ""}`);
  return {
    board,
    view: thermalView({
      overlay: new BoardThermalOverlay(new DerivedAnnotationLayer()),
      board,
      bench: built,
    }),
  };
}

test("CLAUSE 1 — Rail monitor renders a real thermal field, from the extraction stack's own numbers", () => {
  const { view } = planarView();
  assert.equal(view.refusal, null, `the surface refused: ${view.refusal}`);
  assert.equal(view.route, "planar-extraction", "the board did not earn the closed form");
  assert.equal(view.annotations.length, 1, "no overlay was produced");
  assert.ok(view.legend, "an overlay with no legend");

  // A REAL FIELD, not a flat one: the board is warmer somewhere than everywhere.
  assert.ok(
    view.legend!.max - view.legend!.min > 1,
    `the field spans ${view.legend!.min} .. ${view.legend!.max} K, which is a picture of nothing`,
  );
  // THE WATTS ARE THE CIRCUIT'S. 5 V in, 3.3 V out at 40 mA is 68 mW through the pass element — the
  // datasheet's own closed form — plus the copper's own I2R on top of it.
  assert.ok(
    view.appliedW > 0.068 && view.appliedW < 0.0685,
    `${view.appliedW} W reached a body; the regulator alone is 0.068 W and the copper adds to it`,
  );
  assert.ok(
    view.appliedW - 0.068 > 1e-6,
    `the copper contributed ${(view.appliedW - 0.068).toExponential(3)} W — the extraction stack's ` +
      `resistances reached no current at all`,
  );
  // AND THE TWO SIDES OF THE WIRE AGREE. `solveBoardConduction` REFUSES when the watts the bridge
  // handed over and the watts the kernel received differ, so reaching an overlay at all is that check
  // passing — and every parasitic element of every net attributes its I²R to the ONE substrate, which
  // is precisely the case a body-keyed ledger silently collapses.
  assert.equal(view.refusal, null);
  // AND THE DEGRADATION THAT MUST BE SAID: the copper's own SPREADING is not in the domain, WITH the
  // direction of the error. An overlay that is hot and plausible for a reason nobody stated is the
  // same failure as a cool one.
  const copper = view.degradations.find((d) => /in-plane SPREADING/.test(d.detail));
  assert.ok(
    copper,
    `no degradation named the absent copper: ${JSON.stringify(view.degradations.map((d) => d.code))}`,
  );
  assert.match(copper!.detail, /UPPER bound on the spot/);
  assert.match(copper!.detail, /LOWER bound on the spread/);
});

test("THE BULK DOMAIN HAS NO COPPER IN IT — that is the route, and it is forced", () => {
  // A 35 um shell claims a cell only where a cell CENTRE falls in a 0.035 mm band, and every column
  // shares one z-grid, so admitting copper here is a coin flip on grid alignment rather than a model —
  // and on a board where the flip lands heads it would also contest cells with the laminate under it.
  // Nothing else in this file notices the difference, because on THIS board the planes are large
  // enough to rasterize and the answer stays plausible either way. That is exactly why the domain's
  // COMPOSITION is asserted rather than inferred from the picture.
  const board = projected();
  const { bodies, substrate, refusal } = conductionDomain(board, EMC);
  assert.equal(refusal, null, `the domain refused: ${refusal}`);
  assert.equal(substrate, "eda_board_substrate");
  const ids = bodies.map((b) => b.feature);
  for (const excluded of [
    "eda_top_copper",
    "eda_bottom_copper",
    "eda_plated_barrels",
    "eda_drills",
  ])
    assert.ok(
      !ids.includes(excluded),
      `"${excluded}" is a body of the bulk domain and must not be`,
    );
  // …and everything that IS bulk is there: the laminate, both masks, and every placed package.
  assert.ok(ids.includes("eda_board_substrate"));
  assert.ok(ids.includes("eda_top_mask") && ids.includes("eda_bottom_mask"));
  for (const component of board.components)
    assert.ok(
      ids.includes(component.featureIds[0]!),
      `${component.footprintRef}'s package is not in the domain, so its watts have nowhere to land`,
    );
  // The laminate's own material, not an invented one, and the packages' the CALLER's.
  assert.equal(bodies.find((b) => b.feature === substrate)!.thermalConductivity, 0.3);
  assert.equal(
    bodies.find((b) => b.feature === board.components[0]!.featureIds[0])!.thermalConductivity,
    EMC.thermalConductivity,
  );
});

test("CLAUSE 2 — MOVING THE REGULATOR MOVES THE HOT SPOT, driven by the solve", () => {
  // The same netlist, the same watts, one placement changed. Nothing about the picture is cached: W11
  // digests the producer's inputs, and the regulator's body is one of them.
  const at = (dx: number) => {
    const graph = demoBoardGraph();
    const u2 = readParts(graph).find((p) => p.params.ref === "U2")!;
    const placement = u2.params.placement!;
    u2.node.inputs.placement = { ...placement, x: placement.x + dx };
    const projection = projectPcbToThreeD(graph, { name: "Rail monitor" });
    const board: ProjectedBoard = {
      document: projection.document,
      stack: projection.layers.stack,
      planeIds: projection.layers.planeIds,
      components: projection.components.map((c) => ({
        footprintRef: c.footprintRef,
        featureIds: c.featureIds,
      })),
      boardBounds: projection.boardBounds,
    };
    const built = benchFromBoard(board, boardBench({ graph }));
    assert.ok(
      !("refusal" in built),
      `the bench refused: ${"refusal" in built ? built.refusal : ""}`,
    );
    const view = thermalView({
      overlay: new BoardThermalOverlay(new DerivedAnnotationLayer()),
      board,
      bench: built,
    });
    assert.equal(view.refusal, null, `the surface refused: ${view.refusal}`);
    // THE HOTTEST SAMPLE OF THE OVERLAY ITSELF — the thing a user sees, not an intermediate.
    const ann = view.annotations.find((a) => a.type === "derivedFieldOverlay")!;
    let peak = -Infinity;
    let u = NaN;
    // WORLD POSITIONS, from the annotation's own sampler — the same one the viewport draws with.
    for (const sample of surfaceFieldSamples((ann as { field: SurfaceField }).field))
      if (sample.value > peak) {
        peak = sample.value;
        u = sample.at[0]!;
      }
    return u;
  };
  const a = at(0);
  const b = at(12);
  assert.ok(
    b - a > 6,
    `moving U2 12 mm along +x moved the hottest sample from x=${a.toFixed(2)} to x=${b.toFixed(2)} mm`,
  );
});

test("CLAUSE 5 — a NON-PLANAR board is REFUSED naming the clause, and a moulded part still routes to the FIELD", () => {
  // BOTH PATHS IN ONE TEST, because the claim is about the ROUTER and not about either solver: the
  // same surface, the same board, two different sets of facts.
  const board = projected();
  const built = benchFromBoard(board, boardBench());
  assert.ok(!("refusal" in built));

  // (a) A BOARD whose conductors are not coplanar — one run on an unwrapped atlas is enough.
  const nonPlanar = thermalView({
    overlay: new BoardThermalOverlay(new DerivedAnnotationLayer()),
    board,
    bench: { ...built, facts: { ...built.facts, coplanar: false } },
  });
  assert.equal(nonPlanar.route, "refused");
  assert.equal(nonPlanar.clause, "coplanar");
  assert.deepEqual(nonPlanar.annotations, []);
  assert.match(nonPlanar.refusal!, /NOT THE ANSWER/);
  assert.match(
    nonPlanar.refusal!,
    /0\.35 mm/,
    "the refusal does not carry the arithmetic that makes it one",
  );

  // (b) A MOULDED subject — `board: false` — routes to the volumetric solver, which is what it is for.
  const moulded = thermalView({
    overlay: new BoardThermalOverlay(new DerivedAnnotationLayer()),
    board,
    bench: { ...built, facts: { ...built.facts, board: false } },
  });
  assert.equal(
    moulded.route,
    "field",
    "a moulded interconnect was refused instead of being solved in 3D",
  );
  assert.equal(moulded.clause, null);
});

test("CLAUSE 3 — the seeded board's SOLVED overlay is not persisted: save and reopen shows none", () => {
  const board = projected();
  const built = benchFromBoard(board, boardBench());
  assert.ok(!("refusal" in built));
  const layer = new DerivedAnnotationLayer();
  const view = thermalView({ overlay: new BoardThermalOverlay(layer), board, bench: built });
  assert.equal(view.refusal, null, `the surface refused: ${view.refusal}`);
  assert.equal(layer.read(board.document, THERMAL_PRODUCER_ID)?.status, "fresh");

  const reopened = deserializeDocument(serializeDocument(board.document));
  const serialized = JSON.stringify(reopened);
  assert.ok(!serialized.includes(THERMAL_PRODUCER_ID), "the producer id reached the saved board");
  assert.ok(
    !serialized.includes("derivedFieldOverlay"),
    "a derived overlay reached the saved board",
  );
  assert.equal(
    new DerivedAnnotationLayer().read(reopened, THERMAL_PRODUCER_ID),
    undefined,
    "reopening Rail monitor produced an overlay, which can only be last session's answer",
  );
  // POSITIVE CONTROL: the reopened document really is this board.
  assert.ok(serialized.includes("eda_board_substrate"), "the reopened document is not the board");
});

test("CLAUSE 4 — a NON-CONVERGED solve over the seeded board is LABELLED on its own legend", () => {
  // One iteration cannot solve an elliptic problem over a hundred thousand cells. The two pictures are
  // otherwise the SAME picture, which is exactly why the label has to be there.
  const good = planarView().view;
  assert.equal(
    good.legend!.trust,
    "degraded",
    "a converged board overlay should read `degraded` — the " +
      "copper's absent spreading is a stated approximation, and a badge that is always `unreliable` says nothing",
  );
  assert.ok(
    !good.legend!.warnings.some((w) => /converge/i.test(w)),
    `a converged solve is labelled as unconverged: ${JSON.stringify(good.legend!.warnings)}`,
  );

  const bad = planarView({ maxIterations: 1 }).view;
  assert.equal(
    bad.refusal,
    null,
    `the one-iteration run refused instead of degrading: ${bad.refusal}`,
  );
  assert.equal(bad.legend!.trust, "unreliable", "a diverged solve presented as a trusted picture");
  assert.ok(
    bad.legend!.warnings.some((w) => /converge/i.test(w)),
    `the legend says nothing about convergence: ${JSON.stringify(bad.legend!.warnings)}`,
  );
});

// ── The electrodes: read off the DECLARED PIN FUNCTION, never off a pad-id sort ───────────────────────
//
// The board view used to sort a part's pads lexicographically by pad id and take the first/last as
// "in"/"out". That is right for U2 (an AP2112K, five one-digit terminal numbers, so a string sort and
// a numeric sort agree) purely by coincidence — and wrong for the first part with ten-plus pins, since
// string sort puts "10" before "2". These tests anchor on the SYMBOL's own declared pin function
// instead, which is a fact about the part rather than an accident of how its pad ids print.

function symPin(type: string) {
  return { unit: 0, style: 0, at: { x: 0, y: 0 }, rot: 0, length: 1, type };
}

function padOf(producer: string, terminal: string, plane = "plane1"): Pad {
  return {
    id: `${producer}#${terminal}@F.Cu`,
    producer,
    kind: "component",
    layer: "F.Cu",
    plane,
    at: [0, 0],
    terminal,
  };
}

test("electrodesForPart finds U2's VIN/VOUT on the real seeded board by DECLARED TYPE, not pad order", () => {
  const graph = demoBoard();
  const projection = projectPcbToThreeD(graph, { name: "Rail monitor" });
  const u2 = projection.components.find((c) => c.footprintRef === "U2")!;
  const pads = documentPads(projection.document).filter((p) => p.producer === u2.placementId);
  assert.ok(pads.length >= 2, "U2 must have placed pads to run this test at all");
  const part = readParts(graph).find((p) => p.params.ref === "U2");
  const result = electrodesForPart("U2", part, pads);
  assert.ok(!("refusal" in result), `U2 was refused: ${"refusal" in result ? result.refusal : ""}`);
  assert.equal(
    result.supplyPad.terminal,
    "1",
    "VIN is pin 1 on the AP2112K, and it is power_in, not GND (pin 2, also power_in)",
  );
  assert.equal(result.outputPad.terminal, "5", "VOUT is pin 5, the AP2112K's only power_out pin");
});

test("electrodesForPart disagrees with a pad-id sort on a part whose terminal numbers are not one digit", () => {
  // pin "2" is declared power_out; pin "10" is declared power_in. A lexicographic sort of their pad
  // ids puts "10" before "2" (character-by-character, "1" < "2"), so the OLD first/last control would
  // have called "10" the supply and "2" the output — exactly backwards from what the symbol declares.
  const part: EdaPart = {
    node: {} as unknown as EdaPart["node"],
    params: {
      ref: "X1",
      pins: [
        { id: "p2", number: "2", name: "VOUT", sym: symPin("power_out") },
        { id: "p10", number: "10", name: "VIN", sym: symPin("power_in") },
      ],
    },
  };
  const pads = [padOf("X1", "2"), padOf("X1", "10")];
  const naiveFirst = [...pads].sort((a, b) => a.id.localeCompare(b.id))[0]!;
  assert.equal(
    naiveFirst.terminal,
    "10",
    "the pad-id sort this replaces puts terminal 10 first — the premise of the bug",
  );

  const result = electrodesForPart("X1", part, pads);
  assert.ok(!("refusal" in result), `X1 was refused: ${"refusal" in result ? result.refusal : ""}`);
  assert.equal(
    result.supplyPad.terminal,
    "10",
    "the supply is the declared power_in pin, whatever its terminal number sorts as",
  );
  assert.equal(
    result.outputPad.terminal,
    "2",
    "the output is the declared power_out pin, whatever its terminal number sorts as",
  );
});

test("electrodesForPart REFUSES a part with more than one non-ground power_in pin, rather than picking one", () => {
  const part: EdaPart = {
    node: {} as unknown as EdaPart["node"],
    params: {
      ref: "X2",
      pins: [
        { id: "p1", number: "1", name: "VIN_A", sym: symPin("power_in") },
        { id: "p2", number: "2", name: "VIN_B", sym: symPin("power_in") },
        { id: "p3", number: "3", name: "VOUT", sym: symPin("power_out") },
      ],
    },
  };
  const pads = [padOf("X2", "1"), padOf("X2", "2"), padOf("X2", "3")];
  const result = electrodesForPart("X2", part, pads);
  assert.ok(
    "refusal" in result,
    "two non-ground supply candidates must not be resolved by guessing",
  );
  assert.match(result.refusal, /2 non-ground power-input/);
});

test("electrodesForPart treats a declared ground name as NOT a supply candidate, on any part", () => {
  const part: EdaPart = {
    node: {} as unknown as EdaPart["node"],
    params: {
      ref: "X3",
      pins: [
        { id: "p1", number: "1", name: "VIN", sym: symPin("power_in") },
        { id: "p2", number: "2", name: "AGND", sym: symPin("power_in") },
        { id: "p3", number: "3", name: "VOUT", sym: symPin("power_out") },
      ],
    },
  };
  const pads = [padOf("X3", "1"), padOf("X3", "2"), padOf("X3", "3")];
  const result = electrodesForPart("X3", part, pads);
  assert.ok(!("refusal" in result), `X3 was refused: ${"refusal" in result ? result.refusal : ""}`);
  assert.equal(result.supplyPad.terminal, "1");
});

test("electrodesForPart REFUSES a part this document does not declare, and a part whose pin produced no pad", () => {
  const missing = electrodesForPart("U99", undefined, []);
  assert.ok("refusal" in missing);
  assert.match(missing.refusal, /not a part this document declares/);

  const part: EdaPart = {
    node: {} as unknown as EdaPart["node"],
    params: {
      ref: "X4",
      pins: [
        { id: "p1", number: "1", name: "VIN", sym: symPin("power_in") },
        { id: "p2", number: "2", name: "VOUT", sym: symPin("power_out") },
      ],
    },
  };
  const noPads = electrodesForPart("X4", part, []);
  assert.ok("refusal" in noPads);
  assert.match(noPads.refusal, /produced no pad/);
});

// ── W11's TWO LAWS, ON THE SEEDED BOARD'S OWN DOCUMENT ──────────────────────────────────────────────
//
// A real board routes to the closed-form extraction (CLAUSE 1, above) rather than the coupled
// mesh/field solve at all — `thermal-method.ts`'s three-outcome router, built once the DISJOINT grid
// window (sheet-BC-valid vs in-plane-resolved) proved unfixable by any cell size. The COUPLED solve
// specifically is what these two laws stay independent of: even with the board's copper widened to
// clear the sheet method's own `t/w <= 0.1` admissibility (2026-09-09, `demoBoard.ts`'s `SIG`), a real
// board is never routed to it, and testing W11's document/codec behaviour should not depend on which
// method happens to answer surface (d) today. The FIELD is synthetic and says so; what is under test
// is the document and the codec, not the physics, and the physics is anchored one level down in
// `model/board-thermal-overlay.test.ts` on geometry the shipped grid can express.

/** A solved-looking volume over a board's own extent. Its VALUES are not what these tests are about. */
function volumeOverBoard(board: ProjectedBoard, hotAtX: number): FieldVolume {
  const dims: [number, number, number] = [16, 12, 4];
  const origin: [number, number, number] = [board.boardBounds.minX, board.boardBounds.minY, 0];
  const spacing: [number, number, number] = [
    (board.boardBounds.maxX - board.boardBounds.minX) / (dims[0] - 1),
    (board.boardBounds.maxY - board.boardBounds.minY) / (dims[1] - 1),
    0.6,
  ];
  const data = new Float32Array(dims[0] * dims[1] * dims[2]);
  for (let k = 0; k < dims[2]; k++)
    for (let j = 0; j < dims[1]; j++)
      for (let i = 0; i < dims[0]; i++) {
        const x = origin[0] + i * spacing[0];
        data[i + dims[0] * (j + dims[1] * k)] = 293.15 + 30 / (1 + (x - hotAtX) ** 2);
      }
  return { dims, origin, spacing, data };
}

function report(converged: boolean): StepReport {
  return {
    requested: 0,
    advanced: 0,
    solvers: ["electrothermal"],
    deterministic: true,
    degradations: converged
      ? []
      : [
          {
            code: "solve-not-converged",
            severity: "approximation",
            solver: "electrothermal",
            detail: "the coupled fixed point stopped at a residual of 3.4e-2 after 1 iteration",
          },
        ],
  };
}

function overlayOverSeededBoard(board: ProjectedBoard, converged: boolean) {
  return projectFieldOntoPlane({
    id: `${THERMAL_PRODUCER_ID}:field`,
    producer: THERMAL_PRODUCER_ID,
    doc: board.document,
    plane: board.planeIds[0]!,
    patch: boardPatch(board),
    volume: volumeOverBoard(board, 13.05),
    quantity: { name: "temperature", unit: "K" },
    report: report(converged),
    text: "0.068 W over 1 device(s), at 293.15 K ambient",
  });
}

test("THE SEEDED BOARD'S OVERLAY IS NOT PERSISTED — save and reopen Rail monitor and there is none", () => {
  const board = projected();
  const layer = new DerivedAnnotationLayer();
  const live = overlayOverSeededBoard(board, true);
  assert.ok(
    isDerivedAnnotation(live),
    "the projection did not produce a derived annotation at all",
  );
  // THE PRODUCER IS THE PRODUCTION ONE, not a literal written here — including the fact this test
  // exists to pin: it names the PLANE. Publishing with the bodies alone throws on this board, because
  // a real layer plane is a generated FEATURE rather than a `doc.planes` entry.
  const producer = thermalProducer(
    board.document,
    thermalDomain(board, EMC).bodies.slice(0, 1),
    board.planeIds[0]!,
  );
  assert.ok(
    producer.inputs.includes(board.planeIds[0]!),
    "the producer does not name the generated layer plane the field is painted on, so the overlay " +
      "would outlive a change to the cross-section that moved it",
  );
  layer.publish(board.document, producer, [live]);
  assert.equal(layer.read(board.document, THERMAL_PRODUCER_ID)?.status, "fresh");

  // BY SHAPE, NOT BY A FILTER: the brand is a module-private `unique symbol` and `JSON.stringify`
  // drops symbol-keyed properties unconditionally, so nothing that has been through any JSON — the
  // the document's graph included — can satisfy `isDerivedAnnotation`, however it got in.
  assert.equal(isDerivedAnnotation(JSON.parse(JSON.stringify(live))), false);

  // SAVE AND REOPEN THE REAL DOCUMENT. `Demos/Rail monitor.edax` projects to this `ThreeDDocument`;
  // the codec walks it, and it does not reference the session layer at all.
  const reopened = deserializeDocument(serializeDocument(board.document));
  const serialized = JSON.stringify(reopened);
  assert.ok(!serialized.includes(THERMAL_PRODUCER_ID), "the producer id reached the saved board");
  assert.ok(
    !serialized.includes("derivedFieldOverlay"),
    "a derived overlay reached the saved board",
  );
  assert.equal(
    new DerivedAnnotationLayer().read(reopened, THERMAL_PRODUCER_ID),
    undefined,
    "reopening Rail monitor produced an overlay, which can only be last session's answer",
  );
  // POSITIVE CONTROL: the reopened document really is this board, so the absence above is an ABSENCE
  // and not a scan of an empty object.
  assert.ok(serialized.includes("eda_board_substrate"), "the reopened document is not the board");
});

test("A NON-CONVERGED SOLVE OVER THE SEEDED BOARD IS LABELLED, on the overlay's own legend", () => {
  const board = projected();
  const good = overlayLegend(overlayOverSeededBoard(board, true));
  assert.equal(good.trust, "trusted");
  assert.deepEqual(good.warnings, []);

  const bad = overlayLegend(overlayOverSeededBoard(board, false));
  assert.equal(bad.trust, "unreliable", "a diverged solve presented as a trusted picture");
  assert.ok(
    bad.warnings.some((w) => /converge/i.test(w)),
    `the legend says nothing about convergence: ${JSON.stringify(bad.warnings)}`,
  );
  // The two pictures are otherwise the SAME picture — which is exactly why the label has to be there.
  assert.equal(bad.min, good.min);
  assert.equal(bad.max, good.max);
});

test("the coupled field consumer refuses canonical conductors without rebuilt material meshes", () => {
  const board = projected();
  const domain = thermalDomain(board, EMC);
  assert.match(domain.refusal ?? "", /unrebuilt conductor.*pcbTrace|pcbTrace.*unrebuilt/i);
  const view = thermalView({
    overlay: new BoardThermalOverlay(new DerivedAnnotationLayer()),
    board,
    bench: bench(board),
  });
  assert.match(view.refusal ?? "", /unrebuilt conductor/i);
  assert.deepEqual(view.annotations, []);
  assert.equal(view.legend, null);
});

test("drill visualization is not a material body and a complete mesh-only input remains admissible", () => {
  const board = projected();
  const meshOnly = {
    ...board,
    document: {
      ...board.document,
      features: Object.fromEntries(
        Object.entries(board.document.features).filter(
          ([, f]) => !["pcbTrace", "copperPour", "generateVia"].includes(f.type),
        ),
      ),
    },
  };
  const domain = thermalDomain(meshOnly, EMC);
  assert.equal(domain.refusal, null);
  assert.ok(
    !domain.bodies.some((b) => b.feature === "eda_drills"),
    "a drilled void acquired dielectric material",
  );
  assert.ok(domain.bodies.some((b) => b.feature === "eda_board_substrate"));
});
