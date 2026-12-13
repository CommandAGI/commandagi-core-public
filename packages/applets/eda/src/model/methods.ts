/**
 * WHICH METHOD ANSWERS, AND WHAT IT REQUIRES — the choice a document records, made inspectable.
 *
 * ── The gap this closes ─────────────────────────────────────────────────────────────────────────────
 *
 * `Registration.method` and `solverMethods(kind)` have existed since kernels were made to name their
 * algorithms, and until now `solverMethods` was called by NOTHING but its own test. A declaration no
 * surface publishes is a declaration nobody can act on: "which algorithm produced this number" stayed a
 * question you answered by reading the registry in a debugger.
 *
 * The same was true, worse, of the closed forms in `lib/engine/parasitics.ts`. Their validity windows
 * were computed, recorded as provenance, and read by nobody — so an agent handed an extracted
 * inductance had no way to ask what had to be true for it to mean anything.
 *
 * ── What this reports, and the three things it deliberately keeps apart ─────────────────────────────
 *
 *   • THE VERB EACH AUTHORED ANALYSIS ASKS FOR. `.op` / `.tran` / `.ac` / `.dc` is a string a design
 *     writes, and it is three different protocols over one netlist. This is the table.
 *   • THE REGISTRY, as it stands IN THE PROCESS THAT ANSWERS. `methods` is a family's whole menu;
 *     `resolvedMethod` is the one that would actually run at a rung. Reporting only the first would let
 *     a reader conclude a family runs an algorithm that is registered at a different rung.
 *   • THE APPLET'S OWN SPECIALISED METHODS — the planar closed forms — with their precondition clauses.
 *     These are EXTRACTIONS, not kernels: they produce the R/L/C a network is made of and are applied
 *     inside `parasitics.ts` rather than dispatched through the seam, so they are invisible to the
 *     registry half however many kernels a process has registered. They are the specialised methods
 *     this arc is actually about, and the `circuit` KERNEL — registered since 2026-09-03, see
 *     `./circuit-kernel.ts` — is gated on the same `electrically-short` clause they are, from the same
 *     object, so the window a lumped extraction records and the window that refuses a lumped SOLVE
 *     cannot drift.
 *
 * THE KERNELS are this applet's own two, listed here as constants (wave G deleted old commandagi's sim-core solver
 * registry they used to be read from): the circuit solve (`./circuit-kernel.ts`, MNA, gated on `electrically-short`)
 * and the board's plate temperature (`./plate-thermal.ts`, on the one engine's potential grid). The list is the
 * same in every process, so `registry.populated` is always true and says why.
 *
 * PURE: reads constants. No IO, no document, no clock.
 */

import { preconditionWindow, type Precondition } from "@commandagi/3d-core/precondition";
import { CIRCUIT_METHOD, CIRCUIT_PRECONDITION } from "./circuit-kernel";
import { PLATE_MODEL } from "./plate-thermal";
import { NEAR_FIELD_METHOD } from "../lib/engine/near-field";
import { CROSS_SECTION_METHOD } from "../lib/engine/cross-section";
import { EMI_PRECONDITION } from "../lib/engine/board-emi";

/** One kernel this applet runs, and what has to hold before it may. */
export interface KernelMethodReport {
  family: string;
  rung: string;
  methods: readonly string[];
  resolvedMethod: string | null;
  protocols: readonly string[];
  /** `null` = unconditional. */
  admissibility: readonly { clause: string; requires: string; reads: readonly string[] }[] | null;
}
const describePrecondition = (p: Precondition | null) => (p === null ? null : p.map((c) => ({ clause: c.id, requires: c.requires, reads: [...c.reads] })));
/** The kernels this applet runs — the same list in every process. */
export function kernelMethods(): KernelMethodReport[] {
  return [
    { family: CIRCUIT_SOLVER, rung: CIRCUIT_RUNG, methods: [CIRCUIT_METHOD], resolvedMethod: CIRCUIT_METHOD, protocols: ["solve", "sweep"], admissibility: describePrecondition(CIRCUIT_PRECONDITION) },
    { family: "plate-thermal", rung: "part", methods: [PLATE_MODEL.detail], resolvedMethod: PLATE_MODEL.detail, protocols: ["solve"], admissibility: null },
    { family: "near-field", rung: "board", methods: [NEAR_FIELD_METHOD], resolvedMethod: NEAR_FIELD_METHOD, protocols: ["solve"], admissibility: describePrecondition(EMI_PRECONDITION) },
    { family: "cross-section", rung: "board", methods: [CROSS_SECTION_METHOD], resolvedMethod: CROSS_SECTION_METHOD, protocols: ["solve"], admissibility: describePrecondition(EMI_PRECONDITION) },
  ];
}
void preconditionWindow;

import type { SpiceAnalysis } from "../lib/export/spice-netlist";
import {
  MICROSTRIP_EXTRACTION,
  MICROSTRIP_METHOD,
  STRIPLINE_EXTRACTION,
  STRIPLINE_METHOD,
  VIA_BARREL_METHOD,
  VIA_BARREL_PRECONDITION,
} from "../lib/engine/parasitics";
import { ANALYSIS_PROTOCOL, CIRCUIT_RUNG, CIRCUIT_SOLVER, analysisOf } from "./stage-graph";
import { PLANAR_BOARD, PLANAR_BOARD_WINDOW } from "./thermal-method";

/** A named method and the clauses that must hold before it may be applied. */
export interface DeclaredMethod {
  method: string;
  /** Where it is applied. */
  appliesTo: string;
  admissibility: readonly { clause: string; requires: string; reads: readonly string[] }[];
}

export interface EdaMethodReport {
  /** Which verb each authored analysis asks for. A document records one of these strings. */
  analyses: readonly { analysis: SpiceAnalysis; protocol: string }[];
  /** The analysis the caller asked about, resolved. `null` when it asked about none. */
  asked: {
    authored: string;
    /** `null` when the card is none of the four — never guessed. */
    recognised: SpiceAnalysis | null;
    /** The verb that analysis asks for, or `null` when the card was not recognised. */
    protocol: string | null;
    /** Why the plan can or cannot serve it, in words. */
    note: string;
  } | null;
  /** The circuit family a circuit stages, and what the registry says about it HERE. */
  circuit: { family: string; rung: string; registeredMethods: readonly string[] };
  /**
   * WHETHER THE REGISTRY HALF OF THIS REPORT MEANS ANYTHING IN THIS PROCESS — and it is here because
   * an empty array is not an answer.
   *
   * `kernels: []` was being returned on the ONLY surface that serves this tool. Read as data that is
   * "no kernels declare a method anywhere", which is false; read correctly it is "this process has
   * registered none", which is a statement about the process and cannot be inferred from the array.
   * A refusal names what failed, and so does an absence.
   */
  registry: {
    /** How many kernels are registered in the process that answered. */
    registered: number;
    /** False when the answering process registered none, so the `kernels` list says nothing. */
    populated: boolean;
    note: string;
  };
  /** Every kernel registered in this process, with its resolved method and admissibility. */
  kernels: readonly KernelMethodReport[];
  /** The applet's own specialised closed forms. Registered on no solver seam. */
  extraction: readonly DeclaredMethod[];
  /**
   * WHICH METHOD ANSWERS A BOARD'S THERMAL QUESTION, and what has to hold before it may.
   *
   * A ROUTE rather than a kernel: `model/thermal-method.ts` decides between the planar extraction
   * chain, the volumetric field solve and a refusal, from facts about the subject. It is published
   * here for the same reason the extractions are — an agent handed a temperature field over a board
   * otherwise has no way to ask which of the two it is looking at, and they are different claims
   * about the same picture (only one of them has the copper's own Joule term in it).
   */
  thermalRoute: DeclaredMethod & { window: string };
}

function declared(method: string, appliesTo: string, p: Precondition): DeclaredMethod {
  return { method, appliesTo, admissibility: describePrecondition(p) ?? [] };
}

/**
 * The method report, optionally resolving one authored analysis string.
 *
 * `analysis` is exactly what a design writes into `EdaDesign.analysis` and what `edaStageGraph` turns
 * into `SolverStage.protocol` — so passing the same string an editor saved answers "what did my
 * document just ask the plan for" without loading the document.
 */
export function edaMethodReport(analysis?: string): EdaMethodReport {
  const kernels = kernelMethods();
  const recognised = analysis === undefined ? null : analysisOf(analysis);
  const protocol = recognised === null ? null : ANALYSIS_PROTOCOL[recognised];
  return {
    analyses: (Object.keys(ANALYSIS_PROTOCOL) as SpiceAnalysis[]).map((a) => ({
      analysis: a,
      protocol: ANALYSIS_PROTOCOL[a],
    })),
    asked:
      analysis === undefined
        ? null
        : {
            authored: analysis,
            recognised,
            protocol,
            note:
              recognised === null
                ? `this card is none of .op / .tran / .ac / .dc. The verb is NOT guessed — a DC ` +
                  `operating point, a transient and an AC sweep are three different protocols over one ` +
                  `netlist — so the stage authors no protocol and the lowering reports it.`
                : protocol === "sweep"
                  ? `a sweep is a JOB over a point set, not a lane a clock drives. The stage asks for ` +
                    `it, the lowering reports \`sweep-stage-not-lowered\`, and no state is minted — ` +
                    `which is the honest answer rather than a fabricated periodic clock.`
                  : `the stage authors protocol "${protocol}", and the lowering puts its state on the ` +
                    `clock that verb implies.`,
          },
    circuit: {
      family: CIRCUIT_SOLVER,
      rung: CIRCUIT_RUNG,
      registeredMethods: kernelMethods()
        .filter((k) => k.family === CIRCUIT_SOLVER)
        .flatMap((k) => k.methods),
    },
    registry: {
      registered: kernels.length,
      populated: true,
      note:
        `${kernels.length} kernel(s): the circuit solve and the board's plate temperature, which this applet ` +
        `runs itself. The list is the same in every process.`,
    },
    kernels,
    // WHICH ONE ANSWERS IS DECIDED BY THE STACK. `extractTrack` reads the layers around the track and
    // dispatches; naming a plane that is not the nearest conductor is refused. Until this repair it
    // called microstrip unconditionally, so `stripline()` had zero non-test callers in the repository
    // while this surface published it as the method for a buried track — a method no code path could
    // select, advertised beside a wrong answer that looked in-window.
    extraction: [
      declared(
        MICROSTRIP_METHOD,
        "a track with copper on ONE side only — an outer layer over a reference plane",
        MICROSTRIP_EXTRACTION,
      ),
      declared(
        STRIPLINE_METHOD,
        "a track buried between two conductor layers — selected by extractTrack from the stack",
        STRIPLINE_EXTRACTION,
      ),
      declared(VIA_BARREL_METHOD, "a plated through-via barrel", VIA_BARREL_PRECONDITION),
    ],
    thermalRoute: {
      ...declared(
        THERMAL_ROUTE_METHOD,
        "a board's temperature field: which of the two solvers answers, and whether either may",
        PLANAR_BOARD,
      ),
      // THE WINDOW AS ONE TEXT, rendered from the SAME clause list that decides admissibility. A
      // second hand-kept string is the state `parasitics.ts` was in for as long as it existed.
      window: PLANAR_BOARD_WINDOW,
    },
  };
}

/** The route's own name. NAME THE METHOD, never the subject. */
export const THERMAL_ROUTE_METHOD =
  "steady conduction over the board's BULK, sourced by the circuit solve over the planar extraction " +
  "stack's R — with the volumetric field solve as the baseline for a subject that is not a laminated " +
  "planar board, and a REFUSAL naming the failing clause for one that is and does not satisfy it";
