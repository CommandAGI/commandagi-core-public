/**
 * THE BOARD'S ELECTROTHERMAL BRIDGE — the circuit's watts, on the bodies the placement puts them at.
 *
 * ── The seam this closes, stated as the acceptance clause states it ─────────────────────────────────
 *
 * *"A board with a regulator dissipating power produces a thermal field over the SAME SOLID the
 * electrical solve used — not two meshes that agree by construction."*
 *
 * Two halves make that true, and only one of them is here. The plate (./plate-thermal, on the one engine) owns
 * the other: one grid, one rasterization, one cell-to-body map. What is left for this
 * module is the part only the EDA document can answer — WHICH BODY dissipates HOW MANY WATTS — and the
 * one thing that can go wrong with it.
 *
 * ── The one thing that can go wrong, and what stops it ──────────────────────────────────────────────
 *
 * A wattage is a number, and a number computed from a different geometry looks exactly like one
 * computed from this one. So this module never computes a volumetric density, never divides by a
 * volume and never spreads a watt over a shape of its own: it produces WATTS, extensive, keyed by BODY
 * ID, and hands them to the kernel through `control({ kind: "device-dissipation" })`. The kernel then
 * divides by ITS OWN cell count, and REFUSES by name a body its grid never rasterized. A power number
 * from a different geometry cannot reach a temperature field through this path.
 *
 * And the watts themselves come from `deviceDissipation(circuit, x)` — from the operating point of the
 * circuit that this design's netlist built, with every device whose terminal current the MNA solution
 * does not carry reported as UNACCOUNTED rather than as zero.
 *
 * ── What this module is NOT ─────────────────────────────────────────────────────────────────────────
 *
 * It is not a second connectivity derivation: the netlist is the caller's, read from the op-graph the
 * way `board-simulation.ts` already does. It is not a placement engine: the body id a reference
 * designator maps to is the caller's too, because it is the 3D document's own body naming and this
 * package does not own it.
 */

import type { StepDegradation } from "@commandagi/3d-core/step-report";
import type { DissipationReport } from "../lib/engine/device-power";
import { solveCircuit, type CircuitAnswer } from "./circuit-kernel";
import type { Netlist } from "../lib/model/types";

/** Where inside a body a device's watts land: a ball (world mm). */
export interface DissipationRegion {
  at: [number, number, number];
  radiusMm: number;
}

/** Something that accepts the seam's imperative configuration — a `PlateThermalSolver` (./plate-thermal), in production. */
export interface DissipationSink {
  control?(command: unknown): boolean;
}

/**
 * WHERE ONE DEVICE'S WATTS GO — the body (or bodies), and optionally WHERE INSIDE IT.
 *
 * The body id is the whole answer for a real component whose footprint links exactly one 3D body: its
 * watts are dissipated in its package, and the kernel refuses by name a body its grid does not contain.
 *
 * `bodyId` IS AN ARRAY FOR A COMPONENT WITH MORE THAN ONE LINKED BODY, and that is not the rare case
 * this reads as: `PcbThreeDComponent.featureIds` pushes one feature id per LINKED 3D MODEL REFERENCE
 * on a footprint (`board-3d-bridge.ts`'s `linkedPartFeature` loop), so a footprint with two model
 * references is two bodies by construction, and `conductionDomain`/`thermalDomain` enroll every one of
 * them into the bulk domain at the package's own thermal conductivity. Picking one of those bodies and
 * silently discarding the rest leaves the discarded bodies meshed, solved and thermally coupled to
 * their neighbours with NO source term of their own — no refusal, no degradation, nothing a reader
 * could see — which is a component silently under-modelled by its own picture. So EVERY body a
 * component names shares the device's watts, split EVENLY: never all of them (that would multiply the
 * number the circuit solve computed) and never one of them chosen arbitrarily (that is the defect this
 * array exists to close).
 *
 * The REGION is for the case a board forced into existence. A parasitic element is the COPPER's own
 * I²R, and the copper is not in the thermal domain — 35 µm of foil claims a cell only if a cell CENTRE
 * happens to fall in a 0.035 mm band, and every column shares one z-grid, so a copper body here would
 * be a coin flip on grid alignment rather than a model. So a trace's watts are attributed to the
 * SUBSTRATE, at that net's own copper extent. Without the region they would be smeared over the whole
 * slab, which is "a thermal field over a solid the electrical solve never saw" — the standing law, in
 * the one place on a board where it is easy to break. A region is meaningless on a multi-body target —
 * a parasitic's copper extent names ONE substrate location, never several package bodies — and is
 * REFUSED rather than silently applied to the first body only.
 */
export interface DissipationTarget {
  bodyId: string | readonly string[];
  region?: DissipationRegion;
}

/** One reference designator's watts, and the body they are dissipated in. */
export interface BodyDissipation {
  ref: string;
  bodyId: string;
  watts: number;
  region?: DissipationRegion;
}

export interface BoardDissipationReport {
  /** What reached a body. */
  applied: BodyDissipation[];
  /** The circuit-level accounting, including Tellegen's imbalance and the unaccounted devices. */
  circuit: DissipationReport;
  /**
   * Devices that dissipate and have NO body — a part the 3D document does not place.
   *
   * Reported rather than dropped: their watts are real and they are not in the thermal answer, so a
   * reader comparing a peak temperature against a measurement needs to know the source term is short
   * by this much. Silently omitting them is how a thermal field comes out cool and plausible.
   */
  unplaced: { ref: string; watts: number }[];
  /** Watts actually handed to the kernel. */
  appliedW: number;
  /** What the circuit solve could not do, in the seam's own degradation vocabulary. */
  degradations: StepDegradation[];
}

/**
 * THE CIRCUIT SOLVE, with its precondition checked on the way in (`solveCircuit`): `electricalLength` is the one fact
 * `ELECTRICALLY_SHORT` reads, handed in by the caller because an absent fact is a refusal, never an assumption.
 */
function solveThroughSeam(
  netlist: Netlist,
  electricalLength: number,
): {
  answer: CircuitAnswer;
  degradations: StepDegradation[];
} {
  return { answer: solveCircuit(netlist, electricalLength), degradations: [] };
}

/**
 * Compute each device's dissipation from THIS netlist's operating point and hand it to the solver.
 *
 * `targetOf` maps a reference designator to the body id the 3D document gave its placement (and, for a
 * parasitic, the region inside it), and returns `null` for a part that is not placed. It is a parameter
 * rather than a lookup because the body naming belongs to `app-3d-design`'s rebuild, and a table here
 * keyed by ref would be a second account of it.
 *
 * `electricalLength` is the ONE fact `ELECTRICALLY_SHORT` reads (`lib/engine/parasitics.ts`), stated
 * in wavelengths at the design's own extraction frequency — `designElectricalLength(design)` in
 * `stage-graph.ts` is how the ordinary 3D document's pipeline computes it, at the stack's LARGEST Dk, and a
 * caller of this bridge states the same number for the same design. Required rather than defaulted:
 * an absent fact is what the precondition refuses, not a value this module is entitled to assume.
 *
 * ONLY DISSIPATING DEVICES ARE SENT. A source at a normal operating point reports NEGATIVE watts
 * because it is delivering, and a negative volumetric source is a refrigerator — the kernel refuses a
 * negative wattage outright, so filtering here is what makes the refusal mean "a sign error reached
 * the seam" rather than "an ordinary battery did".
 */
export function applyBoardDissipation(
  netlist: Netlist,
  electricalLength: number,
  solver: DissipationSink,
  targetOf: (ref: string) => DissipationTarget | null,
): BoardDissipationReport {
  if (!solver.control)
    throw new Error(
      `applyBoardDissipation: the solver accepts no imperative configuration (\`control\` is absent), ` +
        `so there is nowhere for a device's watts to go. The receiving half is the plate (./plate-thermal).`,
    );
  const { answer, degradations } = solveThroughSeam(netlist, electricalLength);
  const report = answer.dissipation;
  const applied: BodyDissipation[] = [];
  const unplaced: { ref: string; watts: number }[] = [];
  let appliedW = 0;
  for (const d of report.devices) {
    if (!(d.watts > 0)) continue;
    const target = targetOf(d.ref);
    if (target === null) {
      unplaced.push({ ref: d.ref, watts: d.watts });
      continue;
    }
    const { bodyId, region } = target;
    const bodies = Array.isArray(bodyId) ? bodyId : [bodyId as string];
    if (bodies.length === 0)
      throw new Error(
        `applyBoardDissipation: "${d.ref}" names ZERO bodies for its ${d.watts} W. An empty array is ` +
          `not "no body" — that is \`null\`, which \`unplaced\` already accounts for — it is a ` +
          `component whose own body list was built empty, which is a defect in the caller's mapping ` +
          `rather than a part this board does not place.`,
      );
    // A REGION NAMES ONE LOCATION INSIDE ONE BODY. On a multi-body target it cannot say which of the
    // several bodies it narrows, and applying it to the first only would be exactly the silent,
    // arbitrary pick this array exists to end. Refused rather than guessed.
    if (bodies.length > 1 && region)
      throw new Error(
        `applyBoardDissipation: "${d.ref}" names ${bodies.length} bodies (${bodies.join(", ")}) AND a ` +
          `region. A region narrows where inside a SINGLE body watts land; a multi-body target already ` +
          `answers "which part of the package" by naming the bodies, and combining both is ambiguous ` +
          `about which body the region belongs to.`,
      );
    // EVERY BODY THE COMPONENT NAMES SHARES ITS WATTS, EVENLY — never all of them (that would multiply
    // the number the circuit solve computed) and never one of them picked arbitrarily while the rest go
    // dark with no source term of their own, which is the defect this split exists to close.
    const share = d.watts / bodies.length;
    for (const [i, one] of bodies.entries()) {
      // THE DECLARATION IS THE DEVICE, and the key has to say so. Keyed by BODY, two devices
      // dissipating in one body collapse to the last one written — which on a board is not an edge
      // case: every parasitic element of every net attributes its I²R to the one substrate. A
      // multi-body device needs one id PER BODY for the same reason: `d.ref` alone would collapse its
      // own bodies to the last one written, exactly as a bare body key once collapsed devices.
      const id = bodies.length > 1 ? `${d.ref}#${i}` : d.ref;
      const accepted = solver.control({
        kind: "device-dissipation",
        id,
        bodyId: one,
        watts: share,
        ...(region ? { region } : {}),
      });
      if (!accepted)
        throw new Error(
          `applyBoardDissipation: the solver REFUSED ${share} W for "${d.ref}" on body "${one}"` +
            `${region ? ` within ${region.radiusMm} mm of [${region.at.join(", ")}] mm` : ""}. ` +
            `The plate refuses watts for a body it never rasterized (no cell of it), for a region that ` +
            `covers none of the body's cells, and a second declaration under one id. A malformed region is ` +
            `refused the same way, and is never dropped to a whole-body smear.`,
        );
      applied.push({ ref: d.ref, bodyId: one, watts: share, ...(region ? { region } : {}) });
    }
    appliedW += d.watts;
  }
  return { applied, circuit: report, unplaced, appliedW, degradations };
}
