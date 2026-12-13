// The FEATURE-TREE SUMMARY of a document's dynamics: one row per live solver STAGE, with typed input and
// output channels naming the feature/source ids that flow through it — "assembly node: positions(components)
// → orientations(components)", "fluid node: colliders + sources → particles".
//
// This is a PROJECTION, not a second model. The routing itself (which bodies a solver governs, at what
// fidelity, in what order, and where the result comes out) lives in the STAGE GRAPH — `./stage-graph.ts`,
// an ordinary op-graph hanging off the end of the feature tree. `dynamicsNodes` compiles that graph via
// `documentStagePlan` and renames each stage's member set into the channel vocabulary the feature tree
// speaks. Documents with no authored `doc.graph` get the graph they imply (`defaultStageGraph`), so the
// flat `DynamicsSpec` is read in exactly one place and the tree can never disagree with the runtime.
//
// It is intentionally DECLARATIVE and cheap: it never steps anything.

import type { ThreeDDocument, DynamicsSolver } from "./types";
import type { Id } from "./ids";
import { type SolverStage, type StageSolverKind } from "@commandagi/document/stage";
import { documentStagePlan } from "./stage-graph";

/** One channel of a dynamics node: a named port carrying a set of feature ids. */
export interface DynamicsChannel {
  /** Port name — "positions", "orientations", "poses", "colliders", "sources", "particles", "field", … */
  channel: string;
  /** The document feature (or source) ids flowing through this port. */
  features: Id[];
}

/** One node in the dynamics op graph — a single solver STAGE over a set of the document's features. */
export interface DynamicsGraphNode {
  /**
   * Stable node id — the STAGE's id, not the family's.
   *
   * A plan legitimately contains two stages of the same family: a body running `soft-tissue` and
   * `respiration` compiles two `soft` stages ("Tissue deformation" and "Lung volume"), which are
   * different members, at a different point in the chain, meaning different things. Keying on the
   * family collapsed them into one id, which duplicated React keys and made the two stages
   * indistinguishable to any consumer.
   */
  id: string;
  /** The solver FAMILY this stage belongs to — what kind of physics runs here. */
  solver: StageSolverKind;
  /** What THIS stage is: its authored label when it has one, else the family's name. */
  label: string;
  /**
   * The family's display name ("Soft bodies"), always — so a reader of a stage-labelled row can still
   * tell what kind of solver is behind it without decoding the `solver` key.
   */
  familyLabel: string;
  inputs: DynamicsChannel[];
  outputs: DynamicsChannel[];
  enabled: boolean;
}

const LABELS: Record<DynamicsSolver, string> = {
  rigid: "Rigid bodies",
  soft: "Soft bodies",
  cloth: "Cloth",
  rod: "Rods",
  particles: "Particles",
  fluid: "Fluid",
  molecular: "Molecular",
  // The four families the removed `field` became. Each names its own physics now, which is the whole
  // reason these labels can be specific instead of "Field".
  thermal: "Heat conduction",
  "scalar-transport": "Passive scalar transport",
  electroquasistatic: "Electroquasistatic current",
  // W9/W10's COUPLED pair, and the label says so rather than naming one half: it is one kernel
  // iterating a residual over both, not a thermal stage that happens to read a current.
  electrothermal: "Joule heating (coupled)",
  // The THERMAL half alone, over sources a caller declares. Labelled by what a reader is looking at —
  // a temperature field — and by where the watts came from, because "heat conduction" is already
  // `thermal`'s label and the difference between the two is precisely that one is transient with
  // solids as walls and this one is steady with solids as the subject.
  conduction: "Steady heat conduction (declared sources)",
  constraint: "Assembly (constraints)",
  em: "Electromagnetics",
  physiology: "Physiology (educational)",
  vessel: "Vessel network (1D flow)",
  muscle: "Muscle actuation",
  neural: "Neural dynamics",
  reaction: "Chemical reaction",
  optics: "Optics (light transport)",
  pyro: "Pyrotechnics",
  choreography: "Fleet choreography",
};

/**
 * Rename one compiled stage into the feature tree's channel vocabulary.
 *
 * The switch names the 3D physics families. A stage graph's solver kind is deliberately open — a geo
 * trial's stages are `impact`/`flow`/`game` — so an unrecognised family is described GENERICALLY by what
 * the plan already knows about it (its members, colliders and sources) rather than being dropped from
 * the summary or asserted into a family it is not.
 */
function channelsFor(stage: SolverStage): Pick<DynamicsGraphNode, "inputs" | "outputs"> {
  const members = stage.members.map((m) => m.id);
  const colliders = stage.colliders.map((c) => c.id);
  const sources = stage.sources.map((s) => s.id);
  switch (stage.solver) {
    // The assembly node: takes in the mated components' positions, emits new orientations.
    case "constraint":
      return {
        inputs: [{ channel: "positions", features: members }],
        outputs: [{ channel: "orientations", features: members }],
      };
    case "rigid":
      return {
        inputs: [{ channel: "poses", features: members }],
        outputs: [{ channel: "poses", features: members }],
      };
    case "soft":
    case "cloth":
    case "rod":
      return {
        inputs: [{ channel: "vertices", features: members }],
        outputs: [{ channel: "vertices", features: members }],
      };
    case "particles":
      return {
        inputs: [{ channel: "particles", features: members }],
        outputs: [{ channel: "particles", features: members }],
      };
    case "fluid":
      return {
        inputs: [
          { channel: "colliders", features: colliders },
          { channel: "sources", features: sources },
        ],
        outputs: [{ channel: "particles", features: [] }],
      };
    // The four families of the continuum voxel kernel, plus `em`. They share a port shape because they
    // share an implementation — sources in, a scalar volume out — which is the one thing that really
    // was common to the removed `field` family. `"field"` on the output CHANNEL is a PORT name and is
    // a third namespace again: it says what travels on the wire, not which kernel produced it.
    case "thermal":
    case "scalar-transport":
    case "electroquasistatic":
    case "em":
      return {
        inputs: [{ channel: "sources", features: sources }],
        outputs: [{ channel: "field", features: [] }],
      };
    case "molecular":
      return {
        inputs: [{ channel: "atoms", features: members }],
        outputs: [{ channel: "atoms", features: members }],
      };
    case "physiology":
      return {
        inputs: [
          { channel: "environment", features: [] },
          { channel: "subjects", features: members },
        ],
        outputs: [{ channel: "educational probes", features: members }],
      };
    // A vessel's inlet is a pressure/flow boundary; its output is pressure, flow AND CALIBRE, because
    // radius is state here rather than fixed geometry.
    case "vessel":
      return {
        inputs: [{ channel: "boundaries", features: members }],
        outputs: [{ channel: "pressure · flow · calibre", features: members }],
      };
    case "muscle":
      return {
        inputs: [{ channel: "excitation", features: members }],
        outputs: [{ channel: "tendon force", features: members }],
      };
    // Named for what holds at EVERY rung of the ladder — emitters and geometry in, arriving light out —
    // because a graph reader should not have to know whether a closed form or a ray trace is behind the
    // stage to read the wires. The receivers are the bound features; the emitters are world sources.
    case "optics":
      return {
        inputs: [{ channel: "emitters · occluders", features: members }],
        outputs: [{ channel: "irradiance · detector readings", features: members }],
      };
    // Composition in, radiating matter out. A star's colour is not an input to this stage — it is
    // derived from the burn temperature the stage itself evolves, which is why the wires say
    // "composition" and not "colour".
    case "pyro":
      return {
        inputs: [{ channel: "composition · ignition", features: members }],
        outputs: [{ channel: "burning stars · emission", features: members }],
      };
    // Intent in, force out. The waypoints are what an author writes; what the stage produces is the
    // thrust that tracks them, so the fleet's motion stays a consequence of dynamics rather than a
    // pose written directly onto the bodies.
    case "choreography":
      return {
        inputs: [{ channel: "waypoints · separation envelope", features: members }],
        outputs: [{ channel: "tracking thrust", features: members }],
      };
    case "reaction":
      // Species in, species out, at BOTH rungs — the molecular kernel moves discrete populations and
      // the continuum one moves concentration fields, and a graph reader should not need to know which
      // is behind the stage to read the wires.
      return {
        inputs: [{ channel: "species", features: members }],
        outputs: [{ channel: "species", features: members }],
      };
    case "neural":
      // Named in terms that hold at BOTH rungs of the family — drive in, activity out — because a
      // spiking kernel and a population kernel are two descriptions of one subject and a graph reader
      // should not have to know which one is behind the stage to read the wires.
      return {
        inputs: [{ channel: "drive", features: members }],
        outputs: [{ channel: "activity", features: members }],
      };
    default:
      // A family this module does not name. Describe it from what the plan already carries rather than
      // guessing at its semantics or omitting it from the summary.
      return {
        inputs: [
          { channel: "members", features: members },
          ...(colliders.length ? [{ channel: "colliders", features: colliders }] : []),
          ...(sources.length ? [{ channel: "sources", features: sources }] : []),
        ],
        outputs: [{ channel: "state", features: members }],
      };
  }
}

/**
 * Derive the dynamics summary for a document — one {@link DynamicsGraphNode} per solver STAGE in the
 * compiled {@link import("@commandagi/document/stage").StagePlan}, in that plan's EXECUTION order. A design that has
 * engaged no solver family yields an empty list.
 */
export function dynamicsNodes(doc: ThreeDDocument): DynamicsGraphNode[] {
  return documentStagePlan(doc).stages.map((stage) => {
    // An unnamed family shows its own key rather than `undefined` — a reader seeing "impact" learns more
    // than a reader seeing a blank.
    const familyLabel = LABELS[stage.solver as keyof typeof LABELS] ?? stage.solver;
    return {
      id: stage.id,
      solver: stage.solver,
      // The STAGE's own label wins: two rows both reading "Soft bodies" teach a reader nothing, whereas
      // "Tissue deformation" and "Lung volume" say which is which. The default document graph authors no
      // stage labels, so those rows still read as the family.
      label: stage.label ?? familyLabel,
      familyLabel,
      ...channelsFor(stage),
      enabled: true,
    };
  });
}
