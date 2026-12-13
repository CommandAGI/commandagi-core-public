// Moved here from old commandagi's sim-core (deleted in wave G finish, sim): which solver families a document's activation levels switch on in a phase.
// WHEN each solver family runs — the one activation ladder, portable to every tier.
//
// This is the whole difference between "design", "animation" and "simulation": not three documents, not
// three engines, not three pipelines — the SAME 3D document with a different set of solver FAMILIES live.
// Authored in Studio → Dynamics as one 4-stop slider per family (Off · Anim · Sim · On), which is
// exactly the ladder below. Assembly (constraint) defaults to `always`, so mates stay satisfied while
// you edit; Collision (rigid) and the rest default to `simulation`, so they switch on at Play.
//
// PRECISELY: gravity and ground are world PARAMS on `doc.dynamics`, not families — they are always
// carried in the spec and are never gated by phase. What a phase gates is which SOLVERS run, and
// Collision is the one that makes gravity observable. Compiling a design for a headless run is
// therefore just `activeSolvers(doc.dynamics, "simulation")` — nothing is injected, nothing is
// rewritten; a different subset of the document's own authored solvers is switched on.
//
// Lives in `sim/` (pure, server-safe) rather than the editor's store because the BACKEND needs it too:
// the headless compiler in the 3d-design-eval service resolves the same phase the browser does, so a sim
// launched by an agent is the same sim a user would have launched. `ui/store/dynamicsHelpers` re-exports
// these so editor call sites are unchanged.
//
// Imports ONE runtime symbol and it is from `./dynamics.ts`, the vocabulary module — no kernel, no
// registry, no editor. `assertKnownFamilies` has to be reachable from here because `activationOf` is
// the single accessor for `dynamics.activation`, one of the places a document names a family.

import { assertKnownFamilies } from "./dynamics.js";
import type { DynamicsSpec, DynamicsSolver, DynamicsActivation } from "./dynamics.js";

/** Every solver family, in the taxonomy order the Dynamics panel presents. */
export const ALL_SOLVERS: DynamicsSolver[] = [
  "constraint",
  "rigid",
  "soft",
  "cloth",
  "rod",
  "fluid",
  "em",
  "thermal",
  "scalar-transport",
  "electroquasistatic",
  "molecular",
  "physiology",
  "particles",
  "vessel",
  "muscle",
  "neural",
  "reaction",
  "optics",
  "pyro",
  "choreography",
];

/** The runtime CONTEXT the world is stepping in. `edit` = just editing (the always-on live loop);
 *  `animation` = the timeline is playing; `simulation` = the Play transport / a launched backend sim. */
export type DynPhase = "edit" | "animation" | "simulation";

const ACTIVATION_RANK: Record<DynamicsActivation, number> = {
  off: 0,
  animation: 1,
  simulation: 2,
  always: 3,
};

/** The default activation for a family when the doc doesn't set one: assembly constraints are ALWAYS on
 *  (mates stay satisfied as you edit); rigid + everything else defaults to "during simulation" (on Play). */
export function defaultActivation(family: DynamicsSolver): DynamicsActivation {
  return family === "constraint" ? "always" : "simulation";
}

/**
 * The authored (or defaulted) activation level for a family.
 *
 * The vocabulary check is here because this is the funnel: {@link activeSolvers} filters
 * {@link ALL_SOLVERS} and never asks about an unknown key, and the editor's `defaultStageGraph` calls
 * this function family by family.
 */
export function activationOf(
  dyn: DynamicsSpec | undefined | null,
  family: DynamicsSolver,
): DynamicsActivation {
  assertKnownFamilies(dyn);
  return dyn?.activation?.[family] ?? defaultActivation(family);
}

/** Whether a family at `level` runs in a given phase — the monotonic ladder off < animation < simulation
 *  < always. `edit` runs only "always"; `animation` runs animation/simulation/always; `simulation` runs
 *  simulation/always. */
export function familyActiveInPhase(level: DynamicsActivation, phase: DynPhase): boolean {
  if (level === "off") return false;
  switch (phase) {
    case "edit":
      return level === "always";
    case "animation":
      return ACTIVATION_RANK[level] >= ACTIVATION_RANK.animation;
    case "simulation":
      return ACTIVATION_RANK[level] >= ACTIVATION_RANK.simulation;
  }
}

/** The solver families that should be LIVE in the given phase — the set the world is built from. */
/**
 * FAMILIES WHOSE CLOCK IS AUTHORITATIVE TIME, and may therefore only be advanced by the authoritative
 * phase — never by an edit-time preview or an animation timeline, whatever activation a document
 * carries.
 *
 * This was `if (family === "physiology")` inside {@link activeSolvers}, which was two problems at once.
 * It made a rule about a KIND of family look like a fact about one name, so a second such family would
 * be a second branch rather than a row. And the substrate was special-casing a family whose kernel it
 * no longer hosts — `physiology` registers from `@commandagi/app-human-body` now.
 *
 * It stays HERE, beside the family vocabulary, rather than moving onto the registration, and the reason
 * is the direction it fails. A restriction declared by a kernel is absent when that kernel has not been
 * imported — and `activeSolvers` filters the whole `DynamicsSolver` enum, so a family with no loaded
 * kernel would quietly lose its restriction and start being advanced at edit time. That is a fail-OPEN
 * on a safety rule. A table beside the vocabulary is always loaded, so the restriction cannot go
 * missing; what the kernel's location changes is who implements the physics, not who may run it.
 *
 * The reason is per family, because a reader deciding whether to add one needs the argument and not
 * the list.
 */
export const SIMULATION_ONLY_FAMILIES: ReadonlyMap<DynamicsSolver, string> = new Map([
  [
    "physiology",
    "elapsed biological time. A subject's cardiac cycle, oxygen debt and cumulative blood loss are " +
      "integrals over a run; advancing them from a scrub bar or an edit-time preview would put a " +
      "reading on screen that no elapsed time produced.",
  ],
]);

export function activeSolvers(
  dyn: DynamicsSpec | undefined | null,
  phase: DynPhase,
): DynamicsSolver[] {
  return ALL_SOLVERS.filter((family) => {
    const activation = activationOf(dyn, family);
    // A family whose clock is AUTHORITATIVE time may only be advanced by the authoritative phase —
    // never by an edit-time preview or an animation timeline, whatever the document says.
    if (SIMULATION_ONLY_FAMILIES.has(family)) return phase === "simulation" && activation !== "off";
    return familyActiveInPhase(activation, phase);
  });
}

/** Any family authored to a real activation (not "off") — used to list solver nodes / whether dynamics
 *  exist at all, independent of the current phase. */
export function anySolverAuthored(dyn: DynamicsSpec | undefined | null): boolean {
  return ALL_SOLVERS.some((f) => activationOf(dyn, f) !== "off");
}

/** True when at least one family is "always" — i.e. the edit-time live loop should run (given geometry). */
export function hasAlwaysOn(dyn: DynamicsSpec | undefined | null): boolean {
  return ALL_SOLVERS.some((f) => activationOf(dyn, f) === "always");
}
