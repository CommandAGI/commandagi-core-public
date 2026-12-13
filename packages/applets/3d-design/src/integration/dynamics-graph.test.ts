// @ts-nocheck — test file: tight numeric indexing over typed arrays (matches the sim sources).
// Dynamics op-graph derivation: for a document with mixed solvers, nodes() must emit one node per active
// family with the correct in/out channels wired to the right feature/source ids.

import { test } from "node:test";
import assert from "node:assert/strict";
import { dynamicsNodes } from "@commandagi/3d-core/dynamics-graph";
import type { ThreeDDocument } from "@commandagi/3d-core/types";

function mixedDoc(): ThreeDDocument {
  // A solid body (rigid + collidable), a molecule, a fluid source and a heat source, plus a mated pair.
  const features: any = {
    solid1: { id: "solid1", name: "block", type: "extrude" },
    mesh1: { id: "mesh1", name: "flag", type: "meshBody" },
    mol1: {
      id: "mol1",
      name: "caffeine",
      type: "molecule",
      positions: [],
      elements: [],
      bonds: [],
    },
    partA: {
      id: "partA",
      name: "A",
      type: "externalPart",
      placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
      operation: "new",
    },
    partB: {
      id: "partB",
      name: "B",
      type: "externalPart",
      placement: { position: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
      operation: "new",
    },
  };
  return {
    id: "d",
    name: "mixed",
    features,
    assembly: { mates: [{ id: "m1", kind: "coincident", a: "partA", b: "partB", axis: "Z" }] },
    dynamics: {
      // Per-family activation levels (the 4-stop slider); any non-"off" level engages the family.
      activation: {
        rigid: "on",
        cloth: "on",
        fluid: "on",
        // `field` until 2026-09-03, when it was split into the four physics it had been running under
        // one name. `thermal` is what a bare `heat` source asks for, which is what this fixture drops.
        thermal: "on",
        molecular: "on",
        constraint: "on",
      },
      bindings: [{ feature: "mesh1", solver: "cloth" }],
      sources: [
        { id: "hose", kind: "fluid", at: [0, 0, 100] },
        { id: "burner", kind: "heat", at: [0, 0, 0] },
      ],
    },
  } as any;
}

test("nodes() derives one node per active solver with correct in/out channels", () => {
  const nodes = dynamicsNodes(mixedDoc());
  const by = new Map(nodes.map((n) => [n.solver, n]));

  // constraint: positions(mated components) → orientations(mated components).
  const c = by.get("constraint")!;
  assert.ok(c, "no constraint node");
  assert.deepEqual(c.inputs[0].channel, "positions");
  assert.deepEqual([...c.inputs[0].features].sort(), ["partA", "partB"]);
  assert.deepEqual(c.outputs[0].channel, "orientations");

  // fluid: colliders(solid-like) + sources(fluid emitters) → particles.
  const f = by.get("fluid")!;
  const colliders = f.inputs.find((i) => i.channel === "colliders")!;
  const fsources = f.inputs.find((i) => i.channel === "sources")!;
  assert.ok(colliders.features.includes("solid1"), "fluid colliders should include the solid");
  assert.ok(!colliders.features.includes("mol1"), "a molecule is not a collidable surface");
  assert.deepEqual(fsources.features, ["hose"]);
  assert.deepEqual(f.outputs[0].channel, "particles");

  // thermal: sources(heat) → field. The heat emitter must be wired in. (`field` was split into four
  // families on 2026-09-03; the output CHANNEL is still called `field`, which is a port name and a
  // third namespace again — it says what travels on the wire, not which kernel produced it.)
  const fld = by.get("thermal")!;
  assert.ok(fld.inputs[0].features.includes("burner"), "thermal should read the heat source");
  assert.equal(fld.outputs[0].channel, "field");

  // molecular: atoms(molecule ids) round-trip.
  const m = by.get("molecular")!;
  assert.deepEqual(m.inputs[0].channel, "atoms");
  assert.deepEqual(m.inputs[0].features, ["mol1"]);

  // cloth: bound to mesh1.
  const cl = by.get("cloth")!;
  assert.deepEqual(cl.inputs[0].features, ["mesh1"]);

  // rigid: falls back to all solid-like features when nothing is explicitly bound.
  const r = by.get("rigid")!;
  assert.ok(r.inputs[0].features.includes("solid1"));
});

test("an unlabelled stage falls back to its family name for both label and family", () => {
  // The default document graph authors no stage labels, so those rows must still read as the family.
  const nodes = dynamicsNodes(mixedDoc());
  const rigid = nodes.find((n) => n.solver === "rigid")!;
  assert.equal(rigid.label, "Rigid bodies");
  assert.equal(rigid.familyLabel, "Rigid bodies");
  // The id is the STAGE's, never the family key — even when only one stage of the family exists.
  assert.equal(new Set(nodes.map((n) => n.id)).size, nodes.length);
});

test("a plain design (no dynamics) yields an empty graph", () => {
  const doc: any = { id: "p", name: "plain", features: {}, order: [] };
  assert.deepEqual(dynamicsNodes(doc), []);
});
