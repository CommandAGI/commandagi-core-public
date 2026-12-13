import assert from "node:assert/strict";
import test from "node:test";

import { newDocument } from "@commandagi/3d-core/document";
import { setMakeHumanCorpus } from "@commandagi/3d-core/makehuman/corpus";
import { createMakeHumanFeature } from "@commandagi/3d-core/makehuman/feature";
import {
  baseMesh,
  packedSkinWeights,
  packedTargetBytes,
  skeletonDeclaration,
  thoraxRibs,
} from "@commandagi/3d-core/makehuman/test-support";
import { normalizeSkinWeights } from "@commandagi/3d-core/makehuman/weights";
import { rebuild } from "./rebuild";
import { needsServerRebuild } from "./rebuild-thin";

function installFixtureCorpus() {
  setMakeHumanCorpus({
    base: baseMesh(),
    targetBytes: packedTargetBytes,
    skinWeights: normalizeSkinWeights(packedSkinWeights()),
    skeleton: skeletonDeclaration(),
    thoraxRibs: thoraxRibs(),
  });
}

function documentWithBody() {
  const feature = createMakeHumanFeature({ id: "human-rebuild" });
  const base = newDocument("Human body");
  return {
    feature,
    document: { ...base, features: { [feature.id]: feature }, order: [feature.id] },
  };
}

test("rebuild evaluates makeHuman into a first-class kernel-free mesh body", () => {
  installFixtureCorpus();
  const { feature, document } = documentWithBody();

  // Body generation is kernel-free. No OCC method should be touched for a makeHuman-only document —
  // which is why the kernel handed in here has no methods at all: reaching for one is a TypeError.
  const kernel = { occ: {}, gcs: {} } as unknown as import("../kernel").Kernel;
  const result = rebuild(document, kernel);
  assert.deepEqual(result.errors, {});
  assert.equal(result.bodies.length, 0);
  assert.equal(result.meshes.length, 0);
  assert.equal(result.meshBodies.length, 1);

  const body = result.meshBodies[0]!;
  assert.equal(body.featureId, feature.id);
  assert.equal(body.id, `makehuman_${feature.id}`);
  // The port emits 14,517 unique (vertex, uv) pairs — the count the Blender pipeline's GLBs also
  // report, arrived at from the other direction. `meshBodyDataFrom` then unwraps a PAINT atlas over the
  // soup and splits again at its own seams, so the count here is that floor and not that number: the
  // assertion is a floor plus the triangle count, which a re-topologised body would still fail.
  assert.ok(body.positions.length >= 14_517 * 3, `${body.positions.length / 3} vertices`);
  assert.equal(body.indices.length, 13_378 * 6);
  assert.equal(body.positions.length, body.normals.length);
  assert.ok(body.uv.length > 0, "the generated body receives the ordinary paint-atlas unwrap");
});

test("an unresolved corpus is an ERROR on the feature, never a stand-in body", () => {
  // The same contract `externalPart` has for an unloaded linked part. A placeholder body here is
  // precisely how the deleted parametric proxy would grow back under another name.
  setMakeHumanCorpus(null);
  const { feature, document } = documentWithBody();
  const kernel = { occ: {}, gcs: {} } as unknown as import("../kernel").Kernel;
  const result = rebuild(document, kernel);
  assert.equal(result.meshBodies.length, 0);
  assert.match(result.errors[feature.id] ?? "", /no MakeHuman corpus is installed/);
  installFixtureCorpus();
});

test("a document holding a body needs NO server rebuild — it is fully local", () => {
  // THIS WAS A LIVE DEFECT, not a hypothetical: `makeHuman` was missing from `LOCAL_ONLY` while the
  // proxy it replaced was in it, so every document containing a body answered "yes" here and took a
  // network round trip to a kernel with nothing to build. Nothing else in the suite saw it, because
  // the rebuild produced a correct body either way — it just produced it on the far side of a fetch.
  const { document } = documentWithBody();
  assert.equal(needsServerRebuild(document), false);

  // The control: a feature that genuinely needs the kernel still routes to the server, so the answer
  // above is a property of the body and not of `needsServerRebuild` having stopped saying yes.
  const base = newDocument("Solid");
  assert.equal(
    needsServerRebuild({
      ...base,
      features: {
        e1: {
          id: "e1",
          name: "pad",
          type: "extrude",
          profile: { sketch: "s1" },
          distance: 10,
          operation: "new",
        },
      },
    }),
    true,
  );
});
