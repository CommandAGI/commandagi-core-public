// The Graph pane's central claim is "this stage runs / this one only looks like it does". It used to be
// a hand-maintained per-studio list; these tests pin the cross-check that turns it into a checkable one.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { stageExecutionCounts, stageExecutions, unregisteredDeclarations } from "./stageExecution";

const stage = (id: string, solver: string) => ({ id, solver });

describe("stageExecutions", () => {
  it("a declared family with a registered factory is executing", () => {
    const [fact] = stageExecutions([stage("solver_molecular", "molecular")], {
      declared: ["molecular"],
      registered: ["molecular", "fluid"],
      errors: {},
    });
    assert.equal(fact!.state, "executing");
  });

  it("an undeclared family is declared-not-executing even when a factory is registered elsewhere", () => {
    // The registry is a process-wide singleton another surface can populate, so registration alone is
    // never evidence THIS studio steps the family.
    const [fact] = stageExecutions([stage("solver_fluid", "fluid")], {
      declared: [],
      registered: ["fluid"],
      errors: {},
    });
    assert.equal(fact!.state, "not-executing");
    assert.equal(fact!.registered, true);
  });

  it("a declared family with NO registered factory is an unsupported claim, not a running stage", () => {
    // This is the drift the whole cross-check exists for: the studio says it steps physiology, the
    // registry has never heard of it, and the old panel would have drawn a solid "running" pill.
    const [fact] = stageExecutions([stage("solver_physiology", "physiology")], {
      declared: ["physiology"],
      registered: [],
      errors: {},
    });
    assert.equal(fact!.state, "unsupported-claim");
    assert.equal(fact!.solver, "physiology");
  });

  it("a compile error outranks the declaration — an unsatisfiable stage is never reported as executing", () => {
    const [fact] = stageExecutions([stage("solver_soft", "soft")], {
      declared: ["soft"],
      registered: ["soft"],
      errors: { solver_soft: "no representation at tissue scale" },
    });
    assert.equal(fact!.state, "unsatisfiable");
    assert.equal(fact!.error, "no representation at tissue scale");
  });

  it("classifies per STAGE, so two stages of one family can differ", () => {
    // Same family, two nodes: one compiles, one does not. A per-family verdict could not say this.
    const facts = stageExecutions(
      [stage("solver_soft", "soft"), stage("solver_respiration", "soft")],
      {
        declared: ["soft"],
        registered: ["soft"],
        errors: { solver_respiration: "no members" },
      },
    );
    assert.deepEqual(
      facts.map((f) => f.state),
      ["executing", "unsatisfiable"],
    );
  });

  it("every stage is classified, in plan order", () => {
    const facts = stageExecutions(
      [stage("a", "constraint"), stage("b", "rigid"), stage("c", "molecular")],
      { declared: ["molecular"], registered: ["molecular"], errors: {} },
    );
    assert.deepEqual(
      facts.map((f) => f.id),
      ["a", "b", "c"],
    );
  });
});

describe("stageExecutionCounts", () => {
  it("rolls the four states up separately", () => {
    const facts = stageExecutions(
      [stage("a", "rigid"), stage("b", "molecular"), stage("c", "physiology"), stage("d", "soft")],
      { declared: ["molecular", "physiology"], registered: ["molecular"], errors: { d: "cycle" } },
    );
    assert.deepEqual(stageExecutionCounts(facts), {
      executing: 1,
      notExecuting: 1,
      unsupportedClaims: 1,
      unsatisfiable: 1,
    });
  });
});

describe("unregisteredDeclarations", () => {
  it("names a declared family that is neither registered nor staged", () => {
    assert.deepEqual(
      unregisteredDeclarations({
        declared: ["vessel", "molecular"],
        registered: ["molecular"],
        staged: ["molecular"],
      }),
      ["vessel"],
    );
  });

  it("does not double-report a family the stage rows already flag", () => {
    assert.deepEqual(
      unregisteredDeclarations({
        declared: ["physiology"],
        registered: [],
        staged: ["physiology"],
      }),
      [],
    );
  });

  it("is empty when a studio declares nothing", () => {
    assert.deepEqual(
      unregisteredDeclarations({ declared: [], registered: ["fluid"], staged: ["impact"] }),
      [],
    );
  });
});
