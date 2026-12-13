/**
 * Per-tile view overrides — the properties that keep the feature from rotting.
 *
 * The failure mode this storage is designed against is a document that fills with per-tile copies of the
 * current default: once every tile holds its own snapshot, changing the experiment's setting moves
 * nothing, and the file records a hundred facts that were only ever one fact. So the assertions are about
 * what is NOT written as much as what is.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { StudioDocument, compareMatrix } from "@commandagi/primitives";
import {
  clearTileFields,
  displayControlFields,
  patchTileView,
  pruneTileViews,
  resolveTileView,
  setTileUsesDefault,
  tileDocument,
  tileHasOwnView,
  tileOverridesAny,
  tileOverridesField,
} from "./tileView";
import type { StudioDisplayControl } from "./types";

function docWith(trialIds: string[]): StudioDocument {
  return StudioDocument.parse({
    kind: "chemistry",
    trials: trialIds.map((id) => ({ id, name: id, params: { smiles: "c1ccccc1" } })),
    view: {
      mode: "bonds",
      toggles: { cloud: true },
      options: { bonds: "ball" },
      env: { lighting: "studio", skybox: "auto" },
    },
  });
}

const tileKeys = (doc: StudioDocument) =>
  [...Object.keys(doc.view.toggles), ...Object.keys(doc.view.options)].filter((k) =>
    k.startsWith("tile:"),
  );

describe("a tile that has never been customised", () => {
  it("stores nothing and resolves to the document's own view object", () => {
    const doc = docWith(["a", "b"]);
    assert.deepEqual(tileKeys(doc), []);
    assert.equal(tileHasOwnView(doc.view, "a"), false);
    // Identity, not a copy: a studio stepping a solver allocates nothing for a feature it is not using.
    assert.equal(resolveTileView(doc.view, "a"), doc.view);
    assert.equal(tileDocument(doc, "a"), doc);
  });

  it("follows the document when the document's default moves", () => {
    let doc = docWith(["a", "b"]);
    doc = patchTileView(doc, "a", { kind: "env", field: "lighting", value: "dramatic" });
    doc = { ...doc, view: { ...doc.view, env: { ...doc.view.env, skybox: "space" } } };

    assert.deepEqual(resolveTileView(doc.view, "b").env, { ...doc.view.env, skybox: "space" });
    // …and so does every field the CUSTOMISED tile did not personally override.
    assert.equal(resolveTileView(doc.view, "a").env.skybox, "space");
    assert.equal(resolveTileView(doc.view, "a").env.lighting, "dramatic");
  });
});

describe("unchecking 'use default'", () => {
  it("writes exactly one key and changes nothing about how the tile draws", () => {
    const doc = docWith(["a", "b"]);
    const next = setTileUsesDefault(doc, "a", false);

    assert.deepEqual(tileKeys(next), ["tile:a"]);
    assert.equal(tileHasOwnView(next.view, "a"), true);
    const resolved = resolveTileView(next.view, "a");
    assert.equal(resolved.mode, doc.view.mode);
    assert.deepEqual(resolved.toggles, doc.view.toggles);
    assert.deepEqual(resolved.options, doc.view.options);
    assert.deepEqual(resolved.env, doc.view.env);
  });

  it("is idempotent", () => {
    const doc = setTileUsesDefault(docWith(["a"]), "a", false);
    assert.equal(setTileUsesDefault(doc, "a", false), doc);
  });
});

describe("an override", () => {
  it("stores only the field that was edited, and touches only its own tile", () => {
    let doc = docWith(["a", "b"]);
    doc = patchTileView(doc, "a", { kind: "toggle", id: "cloud", value: false });
    doc = patchTileView(doc, "a", { kind: "mode", value: "electrons" });

    assert.deepEqual(tileKeys(doc).sort(), ["tile:a", "tile:a:mode", "tile:a:t:cloud"]);

    const a = resolveTileView(doc.view, "a");
    assert.equal(a.mode, "electrons");
    assert.equal(a.toggles.cloud, false);
    assert.equal(a.options.bonds, "ball"); // untouched → still the document's

    const b = resolveTileView(doc.view, "b");
    assert.equal(b.mode, "bonds");
    assert.equal(b.toggles.cloud, true);
  });

  it("never leaks another tile's keys into a renderer's view", () => {
    let doc = docWith(["a", "b"]);
    doc = patchTileView(doc, "a", { kind: "option", id: "bonds", value: "stick" });
    for (const id of ["a", "b"]) {
      const view = resolveTileView(doc.view, id);
      assert.equal(
        Object.keys(view.toggles).some((k) => k.startsWith("tile:")),
        false,
      );
      assert.equal(
        Object.keys(view.options).some((k) => k.startsWith("tile:")),
        false,
      );
    }
    assert.equal(resolveTileView(doc.view, "a").options.bonds, "stick");
    assert.equal(resolveTileView(doc.view, "b").options.bonds, "ball");
  });

  it("is erased completely when 'use default' goes back on", () => {
    const clean = docWith(["a", "b"]);
    let doc = patchTileView(clean, "a", { kind: "envFlag", field: "ground", value: true });
    doc = patchTileView(doc, "a", { kind: "env", field: "skybox", value: "space" });
    assert.equal(tileKeys(doc).length, 3);

    doc = setTileUsesDefault(doc, "a", true);
    assert.deepEqual(tileKeys(doc), []);
    assert.deepEqual(doc.view.toggles, clean.view.toggles);
    assert.deepEqual(doc.view.options, clean.view.options);
    assert.equal(resolveTileView(doc.view, "a"), doc.view);
  });
});

/**
 * The Parameters panel edits LAYERS at this scope: a trial's own "what stratum am I looking at". Being
 * per-trial must not turn a display choice into an experimental variable — which is the whole reason it
 * is stored here rather than in `trial.params`.
 */
describe("a layer chosen for one trial", () => {
  const SYSTEMS: StudioDisplayControl = {
    kind: "multi",
    id: "system",
    label: "Anatomy systems",
    options: [
      { value: "circulatory", label: "Circulatory" },
      { value: "nervous", label: "Nervous" },
    ],
  };
  const BONDS: StudioDisplayControl = {
    kind: "mode",
    id: "bonds",
    label: "Bonds",
    options: [
      { value: "ball-stick", label: "Ball & stick" },
      { value: "spacefill", label: "Spacefill" },
    ],
  };

  it("resolves per trial, and leaves every other trial on the experiment's", () => {
    let doc = docWith(["a", "b"]);
    doc = patchTileView(doc, "a", { kind: "toggle", id: "system:nervous", value: true });
    doc = patchTileView(doc, "a", { kind: "mode", value: "spacefill" });

    const a = resolveTileView(doc.view, "a");
    const b = resolveTileView(doc.view, "b");
    assert.equal(a.toggles["system:nervous"], true);
    assert.equal(a.mode, "spacefill");
    assert.equal(b.toggles["system:nervous"], undefined);
    assert.equal(b.mode, "bonds");

    // The experiment's default still moves the trial that did not override it.
    doc = {
      ...doc,
      view: { ...doc.view, toggles: { ...doc.view.toggles, "system:nervous": true } },
    };
    assert.equal(resolveTileView(doc.view, "b").toggles["system:nervous"], true);
  });

  it("never appears in Compare as a difference between trials", () => {
    const clean = docWith(["a", "b"]);
    const readouts = (t: (typeof clean.trials)[number]) => [
      { id: "smiles", label: "Structure", value: String(t.params.smiles ?? "—") },
    ];
    const before = compareMatrix(clean.trials, readouts);

    let doc = patchTileView(clean, "a", { kind: "toggle", id: "system:nervous", value: true });
    doc = patchTileView(doc, "a", { kind: "mode", value: "spacefill" });

    // Not one byte of any trial moved: the whole array is the same objects it was.
    assert.deepEqual(doc.trials, clean.trials);
    assert.deepEqual(compareMatrix(doc.trials, readouts), before);
  });

  it("reports which family is the trial's own, per control", () => {
    let doc = docWith(["a", "b"]);
    doc = patchTileView(doc, "a", { kind: "toggle", id: "system:nervous", value: true });

    assert.deepEqual(displayControlFields(SYSTEMS), ["t:system:circulatory", "t:system:nervous"]);
    assert.equal(tileOverridesAny(doc.view, "a", displayControlFields(SYSTEMS)), true);
    assert.equal(tileOverridesAny(doc.view, "a", displayControlFields(BONDS)), false);
    assert.equal(tileOverridesAny(doc.view, "b", displayControlFields(SYSTEMS)), false);
    assert.equal(tileOverridesField(doc.view, "a", "t:system:nervous"), true);
  });
});

describe("clearTileFields", () => {
  it("puts one family back on the experiment and leaves the trial's other settings alone", () => {
    let doc = docWith(["a"]);
    doc = patchTileView(doc, "a", { kind: "toggle", id: "cloud", value: false });
    doc = patchTileView(doc, "a", { kind: "env", field: "lighting", value: "dramatic" });

    doc = clearTileFields(doc, "a", ["t:cloud"]);
    assert.deepEqual(tileKeys(doc).sort(), ["tile:a", "tile:a:e:lighting"]);
    assert.equal(resolveTileView(doc.view, "a").toggles.cloud, true);
    assert.equal(resolveTileView(doc.view, "a").env.lighting, "dramatic");
  });

  it("drops the marker with the LAST field, so a reset trial stores nothing at all", () => {
    const clean = docWith(["a"]);
    let doc = patchTileView(clean, "a", { kind: "mode", value: "spacefill" });
    doc = clearTileFields(doc, "a", ["mode"]);

    assert.deepEqual(tileKeys(doc), []);
    assert.equal(tileHasOwnView(doc.view, "a"), false);
    assert.equal(resolveTileView(doc.view, "a"), doc.view);
    // Nothing to do → the same document back, so a reset button can never churn autosave.
    assert.equal(clearTileFields(doc, "a", ["mode"]), doc);
  });
});

describe("pruneTileViews", () => {
  it("drops overrides for trials that no longer exist and leaves live ones alone", () => {
    let doc = docWith(["a", "b"]);
    doc = patchTileView(doc, "a", { kind: "mode", value: "electrons" });
    doc = patchTileView(doc, "b", { kind: "mode", value: "surface" });
    doc = { ...doc, trials: doc.trials.filter((t) => t.id !== "a") };

    const pruned = pruneTileViews(doc);
    assert.deepEqual(tileKeys(pruned).sort(), ["tile:b", "tile:b:mode"]);
    // Nothing to do → the same document back, so this can sit on every removal without churning autosave.
    assert.equal(pruneTileViews(pruned), pruned);
  });
});
