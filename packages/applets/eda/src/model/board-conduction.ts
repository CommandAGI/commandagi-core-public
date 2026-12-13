/**
 * (d) ON A BOARD — the temperature field over the SUBSTRATE, fed by the extraction stack's own answer.
 *
 * ── WHY THIS EXISTS BESIDE `./board-thermal-overlay` RATHER THAN INSTEAD OF IT ─────────────────────
 *
 * They are two ROUTES, chosen by precondition (`./thermal-method`), not two implementations of one
 * thing. The coupled route solves `div(sigma grad phi)=0` and `div(k grad T)+q=0` together over a
 * domain whose conductors it can mesh — a moulded interconnect, where the closed forms are refused
 * because `h` varies along the run. This route is for the domain where the electrical half CANNOT be
 * posed on any grid: a laminated board, where the thin-sheet window needs `h >= 0.35 mm` for 35 µm of
 * foil while a 0.25 mm trace needs `h <= 0.125 mm` — disjoint by 2.8x, and refining makes it worse.
 * [[2026-09-04-the-sheet-and-the-trace-width-have-disjoint-grid-windows-on-a-board]]
 *
 * ── THE DOMAIN IS BULK. THERE ARE NO COPPER BODIES, AND THAT IS THE POINT ──────────────────────────
 *
 * The substrate and the component packages, and nothing else — a domain with no 35 µm feature in it,
 * so not one of the four walls the coupled family put up applies. It is also FORCED: a 35 µm shell at
 * `h ~ 0.25 mm` claims a cell only if a cell CENTRE happens to fall in a 0.035 mm band, and every
 * column shares one z-grid, so it is all-or-nothing on grid alignment. A copper body here would be a
 * coin flip, not a model.
 *
 * ── THE WATTS COME FROM THE SPLICED NETLIST ────────────────────────────────────────────────────────
 *
 * `simulateBoard` cuts every net into its track graph and splices the extracted parasitics in. A
 * parasitic resistor's dissipation IS the copper's I²R, computed by the circuit solve from a
 * resistance `parasitics.ts` measured with a closed form whose precondition this board satisfies. So
 * the chain is: closed form -> R -> circuit solve -> watts -> this field. Nothing here computes a
 * resistance, a current or a temperature.
 *
 * ── WHERE EACH WATT LANDS ──────────────────────────────────────────────────────────────────────────
 *
 * A real component's watts go into its package body. A PARASITIC's go into the SUBSTRATE, with a
 * REGION at that net's own copper extent — never smeared over the slab, because "spreading it anywhere
 * else would produce a thermal field over a solid the electrical solve never saw" is the standing law
 * and this is the one place on a board where it is easy to break.
 *
 * ── AND THE DEGRADATION THAT MUST BE SAID OUT LOUD ─────────────────────────────────────────────────
 *
 * The copper's own thermal SPREADING is not in this domain. A plane spreads heat, so the peak here is
 * an UPPER bound on the spot and a LOWER bound on the spread. An overlay that is hot and plausible for
 * a reason nobody stated is the same failure as a cool one, so the direction is named.
 */

import type { FieldVolume } from "@commandagi/3d-core/field-volume";
import type { StepDegradation, StepReport } from "@commandagi/3d-core/step-report";
import { PlateThermalSolver } from "./plate-thermal";
import { projectFieldOntoPlane, type PlanePatch } from "@commandagi/3d-core/field-overlay";
import { planeIn } from "@commandagi/3d-core/datum-planes";
import type { DatumPlane, ThreeDDocument } from "@commandagi/3d-core/types";
import { applyBoardDissipation, type DissipationRegion, type DissipationTarget } from "./board-thermal";

/** The relative imbalance the two sides of the watts seam may show (rounding), and no more. */
const POWER_BALANCE_TOLERANCE = 1e-6;
import {
  AIR_W_M_K,
  BoardThermalError,
  boundingSphere,
  meshOf,
  peakOf,
  THERMAL_PRODUCER_ID,
  type BoardThermalRun,
} from "./board-thermal-overlay";
import type { Netlist } from "../lib/model/types";
import type { LoweredConductor } from "./conductor-lowering";

/** A feature id. */
type Id = string;

/** One body of the BULK domain: a mesh, and the one property this equation integrates. */
export interface BoardConductionBody {
  /** The `meshBody` feature id in `doc`. It is also the body id watts are keyed by. */
  feature: Id;
  /** W/(m·K). STATED, never defaulted — a field over an assumed material is a picture of the
   *  assumption, and it looks exactly like a picture of a board. */
  thermalConductivity: number;
}

export interface BoardConductionInput {
  doc: ThreeDDocument;
  /** The substrate and the component packages. NO copper — see this module's header. */
  bodies: readonly BoardConductionBody[];
  /**
   * The body a PARASITIC element's watts land in — the laminate.
   *
   * Required, and it must be one of {@link bodies}: a parasitic is copper that is not in this domain,
   * so its watts have to be attributed to the solid that IS there, at the region below. Without a
   * substrate there is nowhere honest to put them and the whole route is meaningless.
   */
  substrate: Id;
  /** The netlist AS BUILT — nets cut into their track graphs, parasitics spliced in. */
  netlist: Netlist;
  /** The design's electrical length in wavelengths — `ELECTRICALLY_SHORT`'s one fact. */
  electricalLength: number;
  /** ref → the body its watts land in and where inside it. `null` for a device this board does not place. */
  targetOf(ref: string): DissipationTarget | null;
  /**
   * REFS THAT ARE THE BENCH'S, NOT THE BOARD'S — a load resistor, a supply, anything the operating
   * condition brings with it.
   *
   * They dissipate and they have no body, so `applyBoardDissipation` reports them as UNPLACED, which
   * for a real part means "the field is cooler than the board by this much" at severity `dropped`.
   * That sentence is FALSE about a bench load: it is not on the board, so the board is not warmer by
   * its watts, and letting it float the annotation's trust to `unreliable` would make every board
   * overlay unreliable forever — a badge that is always on says nothing.
   *
   * Declared by the caller rather than inferred from a ref pattern: which elements the bench brought
   * is a fact the bench builder knows and nothing else does.
   */
  offBoard?: readonly string[];
  /** Ambient, K. The Dirichlet the domain boundary is held at. */
  ambientK: number;
  /** W/(m·K) for the medium the bodies sit IN. Defaulted to still air. */
  backgroundThermalConductivity?: number;
  /** The datum plane the field is drawn on, and the rectangle of it the overlay covers. */
  plane: Id;
  patch: PlanePatch;
  datums?: Readonly<Record<Id, DatumPlane>>;
  /**
   * THE RESOLUTION, AS A REQUEST. `computeGrid`'s 4..64 clamp is the interactive tier's policy, and a
   * board is the case that policy was not written for: an SOT-23 package is 1.1 mm tall in a domain
   * tens of millimetres across, so at the default 40 cells it claims cells only if a cell CENTRE
   * happens to fall inside it — and the kernel then REFUSES its watts by name, which is the correct
   * behaviour and a useless picture. Asking out loud is the mechanism `GridRequest` exists for.
   */
  gridCells?: number;
  gridMaxCells?: number;
  tolerance?: number;
  maxIterations?: number;
}

/**
 * A NET'S OWN COPPER EXTENT, in the projected document's world millimetres.
 *
 * Derived from the AUTHORED conductor points, which `EdaConductor` states are BOARD MILLIMETRES —
 * so this is a coordinate transform and not a second geometry derivation. The one transform it
 * applies is the y-flip `board-3d-bridge.ts` applies EVERYWHERE (`minY: min(-p.y)`), because KiCad's
 * board frame is y-down and the 3D document's is y-up. Getting that wrong mirrors every region about
 * the board's centre line, which on a symmetric board looks almost right.
 *
 * The ball is centred at the substrate's own mid-thickness and its radius carries the half-thickness,
 * so it spans the slab locally: a trace's heat enters the laminate under its whole footprint, through
 * the whole board, which is what a 1.6 mm slab under 35 µm of foil physically is.
 */
export function netCopperExtent(
  conductors: readonly LoweredConductor[],
  substrate: { centreZMm: number; halfThicknessMm: number },
): DissipationRegion | null {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    n = 0;
  for (const c of conductors) {
    for (const p of c.source.points) {
      // THE ONE Y-FLIP, matching `board-3d-bridge.ts`.
      const y = -p.y;
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      n++;
    }
  }
  if (n === 0) return null;
  const inPlaneRadius = 0.5 * Math.hypot(maxX - minX, maxY - minY);
  return {
    at: [(minX + maxX) / 2, (minY + maxY) / 2, substrate.centreZMm],
    // A ZERO-RADIUS REGION SELECTS NOTHING and the kernel refuses it by name, so a single-point net —
    // a via with no run on it — takes the slab's own half-thickness as its extent rather than a zero
    // that would refuse. The floor is a geometric fact about the board, not a tuning constant.
    radiusMm: Math.max(inPlaneRadius + substrate.halfThicknessMm, substrate.halfThicknessMm),
  };
}

/** The z centre and half-thickness of one body of the document, from its own triangles. */
export function bodyThickness(
  doc: ThreeDDocument,
  feature: Id,
): { centreZMm: number; halfThicknessMm: number } {
  const mesh = meshOf(doc, feature);
  let min = Infinity;
  let max = -Infinity;
  for (let i = 2; i < mesh.positions.length; i += 3) {
    const z = mesh.positions[i]!;
    if (z < min) min = z;
    if (z > max) max = z;
  }
  return { centreZMm: (min + max) / 2, halfThicknessMm: Math.max((max - min) / 2, 0) };
}

/**
 * Stated once so its wording cannot drift between the places that would otherwise say it, and in the
 * shape `NO_JOULE_TERM` already uses — including the DIRECTION, which is the half that makes it a
 * degradation rather than a disclaimer.
 */
export const COPPER_NOT_IN_DOMAIN: StepDegradation = {
  // `resolution-not-reached`, and the vocabulary's own docblock is why: *"an iteration that stops
  // short reports a residual, while a grid that cannot represent the geometry converges beautifully to
  // the wrong problem."* That is this, exactly — 35 um cannot be a body at any cell this machine
  // holds, so the copper is absent from the DISCRETISATION rather than from the model.
  //
  // AND `approximation` RATHER THAN `dropped`, deliberately. `dropped` floors the annotation's trust
  // at `unreliable` (`derived-annotations.ts`'s `trustOf`), which would make EVERY board overlay
  // unreliable forever and leave a diverged solve indistinguishable from a converged one on the badge
  // — a label that is always on is a label that says nothing. What is missing here is a conduction
  // PATH with a known direction of error, not a coupling that silently went nowhere: the copper's
  // dissipation is present in full, and its spreading is not.
  code: "resolution-not-reached",
  severity: "approximation",
  solver: "conduction",
  detail:
    "the copper is not a body of this thermal domain, so its own in-plane SPREADING is not solved. " +
    "That is forced rather than chosen: 35 um of foil claims a cell only where a cell CENTRE falls " +
    "in a 0.035 mm band, and every column shares one z-grid, so a copper body here would be a coin " +
    "flip on grid alignment. Its DISSIPATION is present — every parasitic element's I2R enters the " +
    "substrate at that net's own copper extent — but a plane spreads heat, so the direction of the " +
    "error is known and is stated: this peak is an UPPER bound on the spot and a LOWER bound on the " +
    "spread. A real board runs flatter locally and warmer overall than this field says.",
};

/**
 * THE SEAM'S OWN CONSERVATION CHECK — two independent accounts of one number, and it REFUSES.
 *
 * `handedOverW` is what the bridge believes it sent; `receivedW` is what the kernel received and
 * divided by its own cell count. They are equal by construction, so a difference is a power that came
 * from somewhere else — the exact thing "a watt attributed to a body this domain does not contain is a
 * power computed from a different geometry" is about, checked on the OTHER side of the wire from where
 * that refusal lives. It caught a real one: a kernel ledger keyed by BODY collapsed seven parasitic
 * elements on one net to the last one written, and the 41 µW that vanished were the copper's entire
 * contribution to the picture.
 *
 * EXTRACTED, and for the reason `steadyConductionConverged` is: a check that only fires under another
 * defect has no test of its own, and a mutation then deletes it in silence. This one takes the two
 * numbers rather than computing them, so a test can state the divergence directly.
 *
 * It refuses rather than degrades, because there is no partial reading of it: a field fed by watts
 * nobody can account for is a picture of a different problem, not a coarser picture of this one.
 */
export function refuseSeamImbalance(parts: {
  handedOverW: number;
  receivedW: number;
  elements: number;
}): void {
  const { handedOverW, receivedW, elements } = parts;
  const imbalance = Math.abs(handedOverW - receivedW) / Math.max(Math.abs(handedOverW), 1e-15);
  if (!(handedOverW > 0) || imbalance <= POWER_BALANCE_TOLERANCE) return;
  throw new BoardThermalError(
    `the bridge handed over ${handedOverW.toExponential(6)} W across ${elements} device(s) and the ` +
      `kernel received ${receivedW.toExponential(6)} W, a relative ${imbalance.toExponential(3)}. ` +
      `These are the same watts counted on the two sides of one wire, so a difference is not ` +
      `discretisation — it is a power computed from a different geometry reaching a temperature ` +
      `field, which is the one thing this whole route exists to make impossible.`,
  );
}

/**
 * SOLVE THE BOARD'S TEMPERATURE FIELD OVER ITS BULK, AND PROJECT IT ONTO ONE OF ITS PLANES.
 *
 * Every link is somebody else's: the extraction stack decided the resistances, the circuit solve
 * decided the watts (`applyBoardDissipation`, through the solver seam), the placement decided which
 * body they land in, and the kernel divides by ITS OWN cell count on the grid IT rasterized. Nothing
 * here computes a temperature.
 */
export function solveBoardConduction(input: BoardConductionInput): BoardThermalRun {
  if (input.bodies.length === 0)
    throw new BoardThermalError(
      `the thermal domain is empty. A field over no body has no material, no source and no boundary; ` +
        `it is not a degenerate answer, it is the absence of a question.`,
    );
  if (!input.bodies.some((b) => b.feature === input.substrate))
    throw new BoardThermalError(
      `the substrate "${input.substrate}" is not a body of this thermal domain, so the copper's own ` +
        `watts have nowhere to land. On this route the copper is deliberately absent from the domain ` +
        `and every parasitic element's dissipation is attributed to the laminate instead — a laminate ` +
        `the field is not solved over would be watts attributed to a body this domain does not contain.`,
    );
  for (const body of input.bodies)
    if (!(body.thermalConductivity > 0))
      throw new BoardThermalError(
        `body "${body.feature}" states a thermal conductivity of ${body.thermalConductivity}. Every ` +
          `body in the domain states one or this refuses: a field over a material nobody stated is a ` +
          `picture of an assumption, and it looks exactly like a picture of a board.`,
      );

  // THE PLATE (./plate-thermal): the bulk bodies projected into the board's plane, both faces losing heat to the
  // ambient; the copper is absent from the domain on this route and its parasitic watts land in the substrate.
  const solver = new PlateThermalSolver(
    input.bodies.map((body) => {
      const mesh = meshOf(input.doc, body.feature);
      return { id: body.feature, positions: mesh.positions, indices: mesh.indices, thermalConductivity: body.thermalConductivity };
    }),
    {
      ambientK: input.ambientK,
      backgroundThermalConductivity: input.backgroundThermalConductivity ?? AIR_W_M_K,
      ...(input.gridCells !== undefined ? { cellsAcross: Math.min(input.gridCells, input.gridMaxCells ?? 256) } : {}),
      ...(input.tolerance !== undefined ? { tolerance: input.tolerance } : {}),
      ...(input.maxIterations !== undefined ? { maxIterations: input.maxIterations } : {}),
    },
  );
  const degradations: StepDegradation[] = [];
  const dissipation = applyBoardDissipation(
    input.netlist,
    input.electricalLength,
    solver,
    input.targetOf,
  );
  degradations.push(...dissipation.degradations);
  const offBoard = new Set(input.offBoard ?? []);
  const strayed = dissipation.unplaced.filter((u) => !offBoard.has(u.ref));
  const benchOnly = dissipation.unplaced.filter((u) => offBoard.has(u.ref));
  if (strayed.length > 0)
    degradations.push({
      code: "coupling-dropped",
      severity: "dropped",
      detail:
        `${strayed.length} dissipating device(s) are not placed on this board ` +
        `(${strayed.map((u) => `${u.ref} ${u.watts.toFixed(3)} W`).join(", ")}), so the ` +
        `source term is short by ${strayed.reduce((n, u) => n + u.watts, 0).toFixed(3)} W. The field ` +
        `is cooler than the board by that much.`,
    });
  if (benchOnly.length > 0)
    degradations.push({
      code: "coupling-dropped",
      // `info`, and the difference from the line above is the whole reason both exist: a part the
      // design failed to place means the board is hotter than this picture, and a bench load means
      // nothing at all about the board. Reporting them at one severity would make the second one
      // permanently float the overlay's trust.
      severity: "info",
      detail:
        `the bench's own ${benchOnly.map((u) => `${u.ref} (${u.watts.toFixed(3)} W)`).join(", ")} ` +
        `dissipate off this board and are deliberately absent from the field. They are part of the ` +
        `operating condition, not of the design.`,
    });
  degradations.push(COPPER_NOT_IN_DOMAIN);

  const result = solver.solve();
  degradations.push(...result.degradations);

  // ── CONSERVATION, ACROSS THE SEAM ──────────────────────────────────────────────────────────────
  //
  // Two independent accounts of the same number: `appliedW` is what this side believes it handed over,
  // `deviceW` is what the kernel received and divided by its own cell count. They are equal by
  // construction, so a difference is a power that came from somewhere else — the exact thing "a watt
  // attributed to a body this domain does not contain is a power computed from a different geometry"
  // is about, checked on the OTHER side of the wire from where that refusal lives.
  //
  // It REFUSES rather than degrades, because there is no partial reading of it: a field fed by watts
  // nobody can account for is a picture of a different problem, not a coarser picture of this one.
  refuseSeamImbalance({
    handedOverW: dissipation.applied.reduce((n, a) => n + a.watts, 0),
    receivedW: result.deviceW,
    elements: dissipation.applied.length,
  });

  const report: StepReport = {
    requested: 0,
    advanced: 0,
    solvers: ["plate-thermal"],
    deterministic: true,
    degradations,
  };

  const volume: FieldVolume = result.volume;

  const plane = planeIn(input.datums, input.doc, input.plane);
  if (!plane)
    throw new BoardThermalError(
      `neither this rebuild's datum planes nor this document's own name a plane "${input.plane}" to ` +
        `draw the temperature field on.`,
    );

  const parasiticW = dissipation.applied
    .filter((a) => a.region !== undefined)
    .reduce((n, a) => n + a.watts, 0);
  const overlay = projectFieldOntoPlane({
    id: `${THERMAL_PRODUCER_ID}:field`,
    producer: THERMAL_PRODUCER_ID,
    doc: input.doc,
    plane: input.plane,
    ...(input.datums ? { datums: input.datums } : {}),
    patch: input.patch,
    volume,
    quantity: { name: "temperature", unit: "K" },
    report,
    // THE CAPTION IS THE OPERATING CONDITION AND THE MEASURED SPLIT. The copper's share is the sum of
    // the PARASITIC elements' watts — the ones the extraction stack's resistances produced — and it is
    // named separately from the devices' because they are two different claims about the board.
    text:
      `${dissipation.appliedW.toFixed(3)} W over ${dissipation.applied.length} element(s), of which ` +
      `${parasiticW.toExponential(2)} W is the copper's own I2R from the extraction stack, at ` +
      `${input.ambientK.toFixed(2)} K ambient`,
  });

  return {
    overlay,
    dissipation,
    report,
    hotSpotMm: result.hotSpotMm,
    peakK: peakOf(volume),
  };
}
