/**
 * The parameter cascade — the properties that keep two scopes from becoming two copies.
 *
 * The failure this storage is designed against is a document in which every trial holds a snapshot of
 * the experiment's default: once that happens, moving the default moves nothing and the file records a
 * hundred facts that were only ever one. So the assertions are about what is NOT written as much as
 * about what resolves.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { StudioDocument, compareMatrix } from "@commandagi/primitives";
import {
  clearTrialOverride,
  countTrialOverrides,
  experimentDefaults,
  hasTrialOverride,
  omitPath,
  patchPath,
  resolveDocumentParams,
  resolveTrialParams,
  setExperimentDefaults,
} from "./paramScope";

function docWith(trials: Array<{ id: string; params?: Record<string, unknown> }>): StudioDocument {
  return StudioDocument.parse({
    kind: "human-body",
    trials: trials.map((t) => ({ id: t.id, name: t.id, params: t.params ?? {} })),
    view: { toggles: {}, options: {} },
  });
}

const trialOf = (doc: StudioDocument, id: string) => doc.trials.find((t) => t.id === id)!;

describe("a trial that has never overridden anything", () => {
  it("stores nothing, and an experiment with no defaults resolves by identity", () => {
    const doc = docWith([{ id: "a" }, { id: "b" }]);
    assert.deepEqual(trialOf(doc, "a").params, {});
    assert.deepEqual(experimentDefaults(doc), {});
    // Identity, not a copy: a studio stepping a solver allocates nothing for a feature it is not using.
    assert.equal(resolveTrialParams(doc, trialOf(doc, "a")), trialOf(doc, "a"));
    assert.equal(resolveDocumentParams(doc), doc);
  });

  it("computes with the experiment's default, without storing a word of it", () => {
    let doc = docWith([{ id: "a" }, { id: "b" }]);
    doc = setExperimentDefaults(doc, { condition: "healthy-rest", exertion: 0.05 });

    assert.deepEqual(trialOf(doc, "a").params, {});
    assert.deepEqual(resolveTrialParams(doc, trialOf(doc, "a")).params, {
      condition: "healthy-rest",
      exertion: 0.05,
    });
  });

  it("MOVES when the default moves", () => {
    let doc = docWith([{ id: "a" }, { id: "b", params: { exertion: 0.9 } }]);
    doc = setExperimentDefaults(doc, { condition: "healthy-rest", exertion: 0.05 });
    doc = setExperimentDefaults(doc, { exertion: 0.4 });

    assert.equal(resolveTrialParams(doc, trialOf(doc, "a")).params.exertion, 0.4);
    // …and the trial that stated its own value does not.
    assert.equal(resolveTrialParams(doc, trialOf(doc, "b")).params.exertion, 0.9);
    // The one that did override still follows the default for everything else.
    assert.equal(resolveTrialParams(doc, trialOf(doc, "b")).params.condition, "healthy-rest");
  });
});

describe("an override", () => {
  it("stores only the field that was edited, even inside a nested group", () => {
    let doc = docWith([{ id: "a" }]);
    doc = setExperimentDefaults(doc, { body: { gender: 0.5, height: 1.75, mass: 70 } });

    const own = trialOf(doc, "a").params;
    const patch = patchPath(own, "body.gender", 0.1);
    assert.deepEqual(patch, { body: { gender: 0.1 } });

    doc = { ...doc, trials: [{ ...trialOf(doc, "a"), params: { ...own, ...patch } }] };
    assert.deepEqual(trialOf(doc, "a").params, { body: { gender: 0.1 } });

    // Deep merge: the siblings of an overridden field still follow the experiment.
    assert.deepEqual(resolveTrialParams(doc, trialOf(doc, "a")).params, {
      body: { gender: 0.1, height: 1.75, mass: 70 },
    });
    assert.equal(hasTrialOverride(trialOf(doc, "a"), "body.gender"), true);
    assert.equal(hasTrialOverride(trialOf(doc, "a"), "body.height"), false);
    assert.equal(
      countTrialOverrides(trialOf(doc, "a"), ["body.gender", "body.height", "body.mass"]),
      1,
    );
  });

  it("replaces an array wholesale — half-inheriting a set is not a thing a user can reason about", () => {
    let doc = docWith([{ id: "a", params: { species: ["O2"] } }]);
    doc = setExperimentDefaults(doc, { species: ["O2", "CO2", "N2"] });
    assert.deepEqual(resolveTrialParams(doc, trialOf(doc, "a")).params.species, ["O2"]);
  });

  it("is erased completely when it is put back on the default", () => {
    let doc = docWith([{ id: "a", params: { body: { gender: 0.1 } } }]);
    doc = setExperimentDefaults(doc, { body: { gender: 0.5, height: 1.75 } });

    doc = clearTrialOverride(doc, "a", "body.gender");
    // Not `{ body: {} }`: an emptied ancestor is a record of nothing, and it is how a "stores nothing"
    // invariant quietly stops being true.
    assert.deepEqual(trialOf(doc, "a").params, {});
    assert.deepEqual(resolveTrialParams(doc, trialOf(doc, "a")).params, {
      body: { gender: 0.5, height: 1.75 },
    });
  });
});

describe("omitPath", () => {
  it("returns the same record when there is nothing to drop", () => {
    const values = { a: 1, b: { c: 2 } };
    assert.equal(omitPath(values, "z"), values);
    assert.equal(omitPath(values, "b.z"), values);
  });

  it("keeps siblings and drops only emptied ancestors", () => {
    assert.deepEqual(omitPath({ b: { c: 2, d: 3 } }, "b.c"), { b: { d: 3 } });
    assert.deepEqual(omitPath({ a: 1, b: { c: 2 } }, "b.c"), { a: 1 });
  });
});

describe("the whole document", () => {
  it("resolves every trial for readers while the file keeps the diffs", () => {
    let doc = docWith([{ id: "a" }, { id: "b", params: { exertion: 0.9 } }]);
    doc = setExperimentDefaults(doc, { condition: "healthy-rest", exertion: 0.05 });

    const read = resolveDocumentParams(doc);
    assert.deepEqual(
      read.trials.map((t) => t.params.exertion),
      [0.05, 0.9],
    );
    // The document itself is untouched — this is a read projection, never something to write back.
    assert.deepEqual(
      doc.trials.map((t) => t.params),
      [{}, { exertion: 0.9 }],
    );
  });

  it("carries a changed default into Compare, because a parameter IS an experimental difference", () => {
    let doc = docWith([{ id: "a" }, { id: "b", params: { exertion: 0.9 } }]);
    doc = setExperimentDefaults(doc, { exertion: 0.05 });

    const matrix = compareMatrix(resolveDocumentParams(doc).trials, (t) => [
      { id: "exertion", label: "Exertion", value: String(t.params.exertion) },
    ]);
    assert.deepEqual(
      matrix.rows[0]!.cells.map((c) => c?.value),
      ["0.05", "0.9"],
    );
  });
});
