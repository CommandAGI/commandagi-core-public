/**
 * (d) — THE THERMAL OVERLAY: a solved temperature field, projected onto the board it was solved over.
 *
 * ── What was missing, and where ─────────────────────────────────────────────────────────────────────
 *
 * Every piece of surface (d) existed and none of them was joined up. `applyBoardDissipation`
 * (`./board-thermal`) turns a circuit's operating point into WATTS keyed by BODY ID and hands them to
 * the plate (`./plate-thermal`, the one engine's potential grid with a loss) solves the temperature on one grid;
 * `app-3d-design`'s `projectFieldOntoPlane` turns a solved volume into a {@link DerivedFieldOverlay}
 * that reads its convergence off the run's own {@link StepReport}; and W11's `DerivedAnnotationLayer`
 * holds it for a session and cannot persist it. `ORPHAN_BASELINE.json` recorded the gap in one
 * sentence — *"what it lacks is a SURFACE that has both halves at once — an EDA design's netlist AND
 * the 3D document's rebuilt bodies with their body ids"* — and named who would close it: *"the EDA
 * studio's thermal view"*. This is that.
 *
 * ── THE THREE THINGS THIS MODULE REFUSES TO INVENT ──────────────────────────────────────────────────
 *
 *  1. **A MATERIAL.** Every body in the domain states its thermal conductivity or it is REFUSED by
 *     name. A field over a material nobody stated is a picture of an assumption, and it is a pretty
 *     one — which is the whole plausible-wrong-answer class this arc exists to close.
 *  2. **AN OPERATING CONDITION.** A board does not carry one. "5 V in, 40 mA out" is a fact about the
 *     BENCH, not about the design, so the netlist and the wavelength count are PARAMETERS and the
 *     overlay's own caption states them. See `docs/records/findings/2026-09-03-*` for why that is a real gap
 *     in the document model rather than an omission here.
 *  3. **CONVERGENCE.** It is read off the run's `StepReport` by `derivedFromStepReport`, which has no
 *     parameter that could override it. A diverged solve produces an `unreliable` overlay that says so
 *     in its own legend, and the severity floor is `derivedTrust`'s, not this module's.
 *
 * ── DOMAIN COMPLETENESS IS THE SUPPLIER'S CONTRACT ──────────────────────────────────────────────
 *
 * This low-level runner solves the explicitly supplied material meshes. The EDA thermal-domain
 * supplier refuses canonical conductor features without rebuilt meshes before calling it: rendered
 * pads alone are not a complete electrical path. NO_JOULE_TERM below only reports an entirely
 * insulating domain; it cannot prove that a caller supplied all of its subject's conductors.
 *
 * ── NOT PERSISTED, BY SHAPE ─────────────────────────────────────────────────────────────────────────
 *
 * The overlay is a `DerivedFieldOverlay`, branded with a module-private symbol and held in a
 * `DerivedAnnotationLayer` — a session object the document does not reference. `serializeDocument(doc)`
 * walks `doc`; `doc` does not walk this. Reopening a document therefore shows NO overlay rather than a
 * stale one, which is W11's whole law.
 */

import type { FieldVolume } from "@commandagi/3d-core/field-volume";
import type { StepDegradation, StepReport } from "@commandagi/3d-core/step-report";
import { PlateThermalSolver } from "./plate-thermal";
import {
  DerivedAnnotationLayer,
  type AnnotationProducer,
  type DerivedAnnotation,
  type DerivedFieldOverlay,
  type DerivedRead,
} from "@commandagi/3d-core/derived-annotations";
import { projectFieldOntoPlane, type PlanePatch } from "@commandagi/3d-core/field-overlay";
import { planeIn } from "@commandagi/3d-core/datum-planes";
import type { DatumPlane, ThreeDDocument } from "@commandagi/3d-core/types";
import { applyBoardDissipation, type BoardDissipationReport } from "./board-thermal";
import type { Netlist } from "../lib/model/types";

/** A feature id. `app-3d-design` keeps its `Id` alias module-private; it is a string. */
type Id = string;

/** The producer id every thermal annotation belongs to. One per document; a second would be two answers. */
export const THERMAL_PRODUCER_ID = "eda.thermal";

/** A thermal overlay could not be produced at all. Distinct from one that reports a degraded run. */
export class BoardThermalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BoardThermalError";
  }
}

/** What one body of the thermal domain is made of. STATED, never defaulted. */
export interface BoardBodyMaterial {
  /** W/(m·K). The number the conduction equation integrates. */
  thermalConductivity: number;
  /** S/m, for a body the electrical half also solves in. Absent means an insulator. */
  conductivity?: number;
  /**
   * FINISHED THICKNESS IN METRES, for a conductor too thin for the grid to hold as a volume.
   *
   * A 35 µm foil in a millimetre cell contains no cell centres at all, so the volume rasterisation
   * returns ZERO cells for a real trace and the domain reads as "nothing conducts" — measured on this
   * board before this field existed. `sim-core`'s thin-conductor sheet boundary condition is the
   * answer, and it takes the thickness in METRES to match `conductivity`'s S/m: a mixed-unit pair on
   * one binding is how a factor of 1000 gets into an answer that still looks plausible.
   */
  sheetThicknessM?: number;
  /**
   * RELATIVE PERMEABILITY, dimensionless. Read by the sheet boundary condition's skin-depth clause.
   *
   * Absent is MISSING, not 1: `checkPrecondition` refuses a specialised method admitted on a fact
   * nobody supplied, and copper being non-magnetic is a statement about copper rather than a default
   * this module is entitled to make on any material's behalf.
   */
  relativePermeability?: number;
}

/** One body of the domain: the mesh the field is solved over, and what it is made of. */
export interface BoardThermalBody {
  /** The feature id in `doc` — a `meshBody`. It is also the body id the watts are keyed by. */
  feature: Id;
  material: BoardBodyMaterial;
}

export interface BoardThermalInput {
  doc: ThreeDDocument;
  /** The bodies the field is solved over, in the document's own feature ids. */
  bodies: readonly BoardThermalBody[];
  /**
   * THE OPERATING CONDITION, and it is a parameter because a board does not carry one.
   *
   * `netlist` is the circuit AS OPERATED — a supply and a load are facts about the bench. The caller
   * states it and the overlay's caption repeats it, so a reader is never left inferring a condition
   * from a picture.
   */
  netlist: Netlist;
  /** The design's electrical length in wavelengths — `ELECTRICALLY_SHORT`'s one fact. */
  electricalLength: number;
  /**
   * Reference designator → the body (or bodies) its watts land in. `null` for a part the document
   * does not place. An array is a component whose footprint links MORE THAN ONE 3D body — every one
   * of them is a body of this domain (see `DissipationTarget`'s docblock in `./board-thermal`), and
   * `applyBoardDissipation` splits that component's watts evenly across all of them rather than
   * dropping every body past the first.
   */
  bodyOf(ref: string): Id | readonly Id[] | null;
  /**
   * THE ELECTRODES — where the current enters and leaves the copper, and at what potential.
   *
   * The coupled family solves `div(sigma grad phi) = 0` as its electrical half, and a steady-current
   * problem with fewer than two distinct potentials has every potential as a solution. So this is
   * REQUIRED, and it is part of the operating condition rather than of the board: which pad is held at
   * the rail and which at the return is a fact about how the thing is being driven. The kernel refuses
   * fewer than two by name; this module does not second-guess it.
   */
  electrodes: readonly {
    id: string;
    at: [number, number, number];
    radiusMm: number;
    potentialV: number;
  }[];
  /** Ambient, K. The Dirichlet the domain boundary is held at. */
  ambientK: number;
  /**
   * W/(m·K) for everything that is not one of {@link bodies} — the medium they sit IN.
   *
   * For a board that is the laminate, and stating it is what lets a caller put only the SEPARABLE
   * solids in the domain: two bodies whose meshes share a cell are REFUSED by the kernel (which body a
   * contested cell belongs to is a reference, and the only thing available to resolve it would be
   * their order in a list), and at a millimetre cell a 35 µm foil shares a cell with the substrate
   * under it. Defaulted to still air, which is the honest medium for a part in free space.
   */
  backgroundThermalConductivity?: number;
  /** The datum plane the field is drawn on, and the rectangle of it the overlay covers. */
  plane: Id;
  patch: PlanePatch;
  /** The rebuild's resolved datum planes, when the caller holds them. */
  datums?: Readonly<Record<Id, DatumPlane>>;
  /** Iteration budget for the coupled fixed point. */
  tolerance?: number;
  maxIterations?: number;
}

export interface BoardThermalRun {
  overlay: DerivedFieldOverlay;
  /** The circuit-level accounting: what dissipated, what was unplaced, what was unaccounted. */
  dissipation: BoardDissipationReport;
  /** The record the overlay's convergence and trust are read OFF. */
  report: StepReport;
  /** Where the field is hottest, in world mm — the answer a reader checks against the placement. */
  hotSpotMm: [number, number, number];
  /** Peak temperature, K. */
  peakK: number;
}

/** Interleaved positions + triangle indices, as a `meshBody` carries them. */
export interface MeshLike {
  positions: number[];
  indices: number[];
}

export function meshOf(doc: ThreeDDocument, feature: Id): MeshLike {
  const found = doc.features[feature];
  if (!found)
    throw new BoardThermalError(
      `the thermal domain names body "${feature}", which this document does not hold. A field solved ` +
        `over a body that is not there is a field over a different board.`,
    );
  if (found.type !== "meshBody")
    throw new BoardThermalError(
      `the thermal domain names "${feature}", which is a ${found.type} rather than a meshBody. The ` +
        `coupled kernel rasterizes COLLIDERS, so a body with no triangles claims no cell and its ` +
        `watts would be refused by name at the seam.`,
    );
  const mesh = found as unknown as MeshLike;
  if (!mesh.positions?.length || !mesh.indices?.length)
    throw new BoardThermalError(
      `body "${feature}" carries no triangles, so it rasterizes to nothing.`,
    );
  return mesh;
}

export function boundingSphere(positions: readonly number[]): {
  center: [number, number, number];
  radius: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return {
    center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
    radius: 0.5 * Math.hypot(maxX - minX, maxY - minY, maxZ - minZ),
  };
}

/**
 * SOLVE THE BOARD'S TEMPERATURE FIELD AND PROJECT IT ONTO ONE OF ITS PLANES.
 *
 * One chain, and every link is somebody else's: the netlist's operating point decides the watts
 * (`applyBoardDissipation`, through the solver seam), the placement decides which body they land in,
 * the coupled kernel divides by ITS OWN cell count on the grid IT rasterized, and the sampler refuses
 * a patch that leaves the solved domain. Nothing here computes a temperature.
 */
export function solveBoardThermal(input: BoardThermalInput): BoardThermalRun {
  if (input.bodies.length === 0)
    throw new BoardThermalError(
      `the thermal domain is empty. A field over no body has no material, no source and no boundary; ` +
        `it is not a degenerate answer, it is the absence of a question.`,
    );
  for (const body of input.bodies) {
    if (!(body.material.thermalConductivity > 0))
      throw new BoardThermalError(
        `body "${body.feature}" states a thermal conductivity of ` +
          `${body.material.thermalConductivity}. Every body in the domain states one or this refuses: a ` +
          `field over a material nobody stated is a picture of an assumption, and it looks exactly like ` +
          `a picture of a board.`,
      );
  }

  // THE PLATE (./plate-thermal): each body's triangles projected into the board's plane, its conductivity x
  // thickness summed per cell, both faces losing heat to the ambient. The electrodes' Joule half of the old coupled
  // solve is not computed on this route, and the report says so.
  const solver = new PlateThermalSolver(
    input.bodies.map((body) => {
      const mesh = meshOf(input.doc, body.feature);
      return { id: body.feature, positions: mesh.positions, indices: mesh.indices, thermalConductivity: body.material.thermalConductivity };
    }),
    {
      ambientK: input.ambientK,
      backgroundThermalConductivity: input.backgroundThermalConductivity ?? AIR_W_M_K,
      ...(input.tolerance !== undefined ? { tolerance: input.tolerance } : {}),
      ...(input.maxIterations !== undefined ? { maxIterations: input.maxIterations } : {}),
    },
  );
  const degradations: StepDegradation[] = [];
  const dissipation = applyBoardDissipation(
    input.netlist,
    input.electricalLength,
    solver,
    (ref) => {
      const bodyId = input.bodyOf(ref);
      return bodyId === null ? null : { bodyId };
    },
  );
  degradations.push(...dissipation.degradations);
  if (dissipation.unplaced.length > 0)
    degradations.push({
      code: "coupling-dropped",
      severity: "dropped",
      detail:
        `${dissipation.unplaced.length} dissipating device(s) are not placed on this board ` +
        `(${dissipation.unplaced.map((u) => `${u.ref} ${u.watts.toFixed(3)} W`).join(", ")}), so the ` +
        `source term is short by ${dissipation.unplaced
          .reduce((n, u) => n + u.watts, 0)
          .toFixed(3)} W. The field is cooler than the board by that much.`,
    });
  degradations.push(NO_JOULE_TERM);
  const result = solver.solve();
  degradations.push(...result.degradations);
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
    // THE CAPTION IS THE OPERATING CONDITION AND THE MEASURED SPLIT, because a heat map with no
    // numbers beside it invites a reader to supply their own. `jouleW` is the kernel's own figure for
    // the copper's share, not an estimate made here.
    text:
      `${dissipation.appliedW.toFixed(3)} W over ${dissipation.applied.length} device(s), no Joule heating ` +
      `computed (a plate), at ${input.ambientK.toFixed(2)} K ambient`,
  });

  return {
    overlay,
    dissipation,
    report,
    hotSpotMm: result.hotSpotMm,
    peakK: peakOf(volume),
  };
}

/** Still air, W/(m·K) at 300 K — the background the board sits in. A published constant, not a tuning. */
export const AIR_W_M_K = 0.026;

/** Stated once so its wording cannot drift between the two places that would otherwise say it. */
const NO_JOULE_TERM: StepDegradation = {
  code: "coupling-dropped",
  severity: "dropped",
  solver: "plate-thermal",
  detail:
    "the plate computes no Joule heating (its electrical half was the old voxel solve's), so the field is " +
    "of the DEVICES alone. A board's copper carries the current that " +
    "heats it and spreads what the devices make, so a real board runs hotter overall and flatter " +
    "locally than this: the peak here is an upper bound on the spot and a lower bound on the spread.",
};

export function peakOf(volume: FieldVolume): number {
  let peak = -Infinity;
  for (const v of volume.data) if (v > peak) peak = v;
  return peak;
}

/**
 * WHAT THE THERMAL OVERLAY READ, as W11's producer.
 *
 * Every body of the domain, so the overlay dies when any of them moves — which is exactly the claim
 * surface (d) makes: move the regulator and the hot spot moves. An overlay that survived the move
 * would be last run's answer drawn over this run's board.
 *
 * ── AND THE PLANE IT IS DRAWN ON, WHEN THAT PLANE IS A FEATURE — which was missing, and is not a
 *    formality ────────────────────────────────────────────────────────────────────────────────────
 *
 * `DerivedAnnotationLayer.publish` refuses an annotation anchored to something that is neither a plane
 * of the document nor inside the producer's input closure, because such an annotation would survive
 * every edit to the geometry it is drawn on. A plane reaches the digest by exactly one of two roads
 * and they are mutually exclusive:
 *
 *   • it is a `doc.planes` entry — `annotationPlaneRefs` finds it off the annotation itself and
 *     digests it, and naming it in `inputs` would REFUSE, because `inputs` names FEATURES;
 *   • it is a generated `datumPlane` FEATURE — `annotationPlaneRefs` skips it (it checks
 *     `!doc.features[ref]`), so the closure is the only road and `inputs` must name it.
 *
 * The bodies alone satisfied this on a hand-built fixture because its plane was a `doc.planes` entry.
 * **A REAL BOARD'S LAYER PLANE IS A GENERATED FEATURE**, so on `Demos/Rail monitor.pcb.tsx` the same
 * publish throws `DerivedProducerError` — measured 2026-09-03, and it sits directly BEHIND the grid
 * refusal, where no test could reach it. The plane belongs in the digest on the merits either way: it
 * is derived from the cross-section, so changing a ply thickness moves the surface the field is
 * painted on, and an overlay that outlived that would be a field drawn at the wrong elevation.
 */
export function thermalProducer(
  doc: ThreeDDocument,
  bodies: readonly { feature: Id }[],
  plane: Id,
): AnnotationProducer {
  const features = bodies.map((b) => b.feature);
  if (doc.features[plane]) features.push(plane);
  return {
    id: THERMAL_PRODUCER_ID,
    label: "Thermal",
    inputs: [...new Set(features)].sort(),
  };
}

/** What a refresh did, so a surface can say whether it recomputed or is reading a cached answer. */
export interface ThermalRefresh {
  read: DerivedRead;
  /** The run this refresh performed, or `null` when nothing had moved and nothing was recomputed. */
  run: BoardThermalRun | null;
  republished: boolean;
}

/**
 * A LIVE THERMAL OVERLAY over one document.
 *
 * The same shape `RatsnestOverlay` has and for the same reason: W11 decides staleness from the
 * producer's inputs, and this only decides WHEN to pay for a solve. A coupled electrothermal fixed
 * point is not free, so it is run when the producer's inputs have moved and not on every render.
 */
/**
 * WHAT A REFRESH IS OF — the producer's closure, and the solve to run when it has moved.
 *
 * THE SOLVE IS A CALLBACK, and that is the one thing this class must not decide. There are two
 * physics behind surface (d) now — the coupled field solve (`./board-thermal-overlay`) and the steady
 * conduction solve over the extraction stack's answer (`./board-conduction`) — and WHICH of them a
 * board gets is decided by PRECONDITION, in `ui/lib/thermal-view.ts`, which is where the facts are.
 * A class whose job is "when to pay for a solve" that also chose the physics would be a second router,
 * and the two would disagree the first time a clause moved.
 */
export interface ThermalRefreshRequest {
  doc: ThreeDDocument;
  /** The bodies of the domain — the producer's closure, and what staleness is decided from. */
  bodies: readonly { feature: Id }[];
  /** The datum plane the field is drawn on. Part of the closure: it moves when the stack does. */
  plane: Id;
  /** Run the solve. Called ONLY when the closure has moved — an elliptic solve is not free. */
  solve(): BoardThermalRun;
}

export class BoardThermalOverlay {
  constructor(private readonly layer: DerivedAnnotationLayer) {}

  refresh(request: ThermalRefreshRequest): ThermalRefresh {
    const producer = thermalProducer(request.doc, request.bodies, request.plane);
    const before = this.layer.read(request.doc, THERMAL_PRODUCER_ID);
    if (before && before.status === "fresh" && sameInputs(before.producer.inputs, producer.inputs))
      return { read: before, run: null, republished: false };
    const run = request.solve();
    this.layer.publish(request.doc, producer, [run.overlay]);
    return { read: this.layer.read(request.doc, THERMAL_PRODUCER_ID)!, run, republished: true };
  }

  read(doc: ThreeDDocument): DerivedRead | undefined {
    return this.layer.read(doc, THERMAL_PRODUCER_ID);
  }

  drop(): void {
    this.layer.drop(THERMAL_PRODUCER_ID);
  }
}

function sameInputs(a: readonly Id[], b: readonly Id[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The annotations of a fresh read, or `[]` — the shape a viewer surface consumes. */
export function thermalOverlays(read: DerivedRead | undefined): readonly DerivedAnnotation[] {
  return read && read.status === "fresh" ? read.annotations : [];
}
