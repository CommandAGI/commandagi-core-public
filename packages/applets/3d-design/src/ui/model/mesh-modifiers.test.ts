import assert from "node:assert/strict";
import { test } from "node:test";
import { newDocument, addFeature, updateFeature } from "@commandagi/3d-core/document";
import { deserializeDocument, serializeDocument } from "@commandagi/3d-core/io";
import { featureDependencies } from "@commandagi/3d-core/feature-graph";
import type { MeshBodyFeature, Feature } from "@commandagi/3d-core/types";
import { rebuild } from "./rebuild";

function plane(id = "source", z = 0): MeshBodyFeature {
  return {
    id,
    name: id,
    type: "meshBody",
    positions: [0, 0, z, 2, 0, z, 2, 2, z, 0, 2, z],
    indices: [0, 1, 2, 0, 2, 3],
  };
}
function documentWith(
  modifier: Record<string, unknown>,
  source = plane(),
  target?: MeshBodyFeature,
) {
  let doc = addFeature(newDocument("Editable mesh"), source);
  if (target) doc = addFeature(doc, target);
  return addFeature(doc, {
    id: "modified",
    name: "Modifier",
    type: "meshModifier",
    input: source.id,
    ...modifier,
  } as unknown as Feature);
}
function mesh(doc: ReturnType<typeof documentWith>) {
  const result = rebuild(doc, null);
  assert.equal(result.errors.modified, undefined, JSON.stringify(result.errors));
  const output = result.meshBodies.find((body) => body.featureId === "modified");
  assert.ok(output, "the actual kernel-free rebuild must emit the modifier's mesh");
  return output;
}

test("a saved displacement node rebuilds from its source and reacts to later parameter edits", () => {
  const doc = documentWith({ modifier: { kind: "displace", distance: 3 } });
  const before = JSON.stringify(doc.features.source);
  const out = mesh(deserializeDocument(serializeDocument(doc)));
  assert.ok(
    Array.from(out.positions)
      .filter((_, index) => index % 3 === 2)
      .every((z) => Math.abs(z - 3) < 1e-6),
  );
  assert.deepEqual(featureDependencies(doc.features.modified!), ["source"]);
  const changed = updateFeature(doc, "modified", {
    modifier: { kind: "displace", distance: 5 },
  } as never);
  assert.ok(
    Array.from(mesh(changed).positions)
      .filter((_, index) => index % 3 === 2)
      .every((z) => Math.abs(z - 5) < 1e-6),
  );
  assert.equal(
    JSON.stringify(doc.features.source),
    before,
    "derived geometry cannot overwrite the source",
  );
  assert.deepEqual(
    rebuild(doc, null).meshBodies.map((body) => body.featureId),
    ["modified"],
    "only the consumed display output is replaced",
  );
});

test("a modifier chain uses graph dependencies rather than insertion order", () => {
  const doc = documentWith({ modifier: { kind: "displace", distance: 1 } });
  const chained = addFeature(doc, {
    id: "a-second",
    name: "Second",
    type: "meshModifier",
    input: "modified",
    modifier: { kind: "displace", distance: 2 },
  } as unknown as Feature);
  const result = rebuild(chained, null);
  assert.deepEqual(
    result.meshBodies.map((body) => body.featureId),
    ["a-second"],
  );
  assert.ok(
    Array.from(result.meshBodies[0]!.positions)
      .filter((_, index) => index % 3 === 2)
      .every((z) => Math.abs(z - 3) < 1e-6),
  );
});

test("shrinkwrap uses an exact target surface and retains the target as its own visible body", () => {
  const doc = documentWith(
    { target: "target", modifier: { kind: "shrinkwrap", offset: 0 } },
    plane("source", 4),
    plane("target", 1),
  );
  const out = mesh(doc);
  assert.ok(
    Array.from(out.positions)
      .filter((_, index) => index % 3 === 2)
      .every((z) => Math.abs(z - 1) < 1e-6),
  );
  assert.deepEqual(featureDependencies(doc.features.modified!).sort(), ["source", "target"]);
  assert.ok(rebuild(doc, null).meshBodies.some((body) => body.featureId === "target"));
});

test("missing input and unrecognized operators report errors without presenting original geometry as success", () => {
  for (const modifier of [
    { input: "missing", modifier: { kind: "displace", distance: 1 } },
    { modifier: { kind: "unknown" } },
  ]) {
    const result = rebuild(documentWith(modifier), null);
    assert.ok(result.errors.modified);
    assert.equal(
      result.meshBodies.some((body) => body.featureId === "modified"),
      false,
    );
  }
});

test("solidify closes an open sheet with the declared thickness", () => {
  const out = mesh(documentWith({ modifier: { kind: "solidify", thickness: 2 } }));
  const zs = Array.from(out.positions).filter((_, index) => index % 3 === 2);
  assert.equal(Math.min(...zs), -1);
  assert.equal(Math.max(...zs), 1);
  let volume = 0;
  for (let i = 0; i < out.indices.length; i += 3) {
    const a = out.indices[i]! * 3,
      b = out.indices[i + 1]! * 3,
      c = out.indices[i + 2]! * 3,
      p = out.positions;
    volume +=
      (p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) +
        p[a + 1]! * (p[b + 2]! * p[c]! - p[b]! * p[c + 2]!) +
        p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!)) /
      6;
  }
  assert.ok(Math.abs(volume - 8) < 1e-6, "a 2×2 sheet with thickness2 encloses8 cubic units");
});

test("subdivision refines actual triangle topology and smoothing respects a pinned boundary", () => {
  const refined = mesh(documentWith({ modifier: { kind: "subdivide", levels: 1 } }));
  assert.equal(refined.indices.length / 3, 12);
  const source: MeshBodyFeature = {
    id: "source",
    name: "tent",
    type: "meshBody",
    positions: [0, 0, 0, 2, 0, 0, 2, 2, 0, 0, 2, 0, 1, 1, 2],
    indices: [0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4],
  };
  const smooth = mesh(
    documentWith(
      { modifier: { kind: "smooth", iterations: 1, factor: 1, preserveBoundary: true } },
      source,
    ),
  );
  assert.ok(
    Array.from(smooth.positions)
      .filter((_, index) => index % 3 === 2)
      .every((z) => Math.abs(z) < 1e-6),
  );
  const xy = Array.from(smooth.positions).filter((_, index) => index % 3 !== 2);
  assert.equal(Math.min(...xy), 0);
  assert.equal(Math.max(...xy), 2);
});

test("invalid parameters and inconsistent manifold input refuse without fake geometry", () => {
  for (const modifier of [
    { kind: "subdivide", levels: 1.5 },
    { kind: "smooth", iterations: 101, factor: 1 },
    { kind: "solidify", thickness: -1 },
    { kind: "displace", distance: NaN },
  ]) {
    const result = rebuild(documentWith({ modifier }), null);
    assert.ok(result.errors.modified);
    assert.equal(
      result.meshBodies.some((body) => body.featureId === "modified"),
      false,
    );
  }
  const source = plane();
  source.indices.push(0, 1, 3);
  assert.match(
    rebuild(documentWith({ modifier: { kind: "solidify", thickness: 1 } }, source), null).errors
      .modified!,
    /manifold|oriented/,
  );
});

test("actual graph ports rewire mesh dependencies and refuse cycles", async () => {
  const { featureDocToOpGraph, create3DFeatureRegistry, applyOpGraphEdit } =
    await import("./opgraph-projection");
  const { needsServerRebuild } = await import("./rebuild-thin");
  let doc = documentWith({ modifier: { kind: "displace", distance: 1 } });
  doc = addFeature(doc, plane("other", 3));
  assert.equal(needsServerRebuild(doc), false, "mesh operators never require an OCC/network path");
  const before = featureDocToOpGraph(doc);
  assert.deepEqual(before.nodes.modified!.inputs.mesh, { wire: { node: "source", port: "out" } });
  const registry = create3DFeatureRegistry();
  assert.ok(registry.get("meshModifier"), "the real node registry exposes the operator family");
  const after = structuredClone(before);
  after.nodes.modified!.inputs.mesh = { wire: { node: "other", port: "out" } };
  const rewired = applyOpGraphEdit(doc, before, after);
  assert.ok(
    Array.from(mesh(rewired).positions)
      .filter((_, index) => index % 3 === 2)
      .every((z) => Math.abs(z - 4) < 1e-6),
  );
  const cycle = structuredClone(before);
  cycle.nodes.modified!.inputs.mesh = { wire: { node: "modified", port: "out" } };
  assert.throws(() => applyOpGraphEdit(doc, before, cycle), /cycle|itself|self/i);
});

test("modifier outputs inherit current source appearance through the production metadata resolver", async () => {
  const { effectiveBodyMeta } = await import("./body-meta");
  const doc = documentWith({ modifier: { kind: "displace", distance: 1 } });
  doc.bodyMeta.mesh_source = {
    name: "Painted part",
    visible: false,
    material: { preset: "custom", color: "#ff0000", metalness: 0, roughness: 0.8, envIntensity: 1 },
  };
  assert.deepEqual(
    effectiveBodyMeta(doc, rebuild(doc, null)).mesh_modified,
    doc.bodyMeta.mesh_source,
  );
});

test("shrinkwrap respects target and input placement in the real viewport coordinate system", () => {
  const doc = documentWith(
    { target: "target", modifier: { kind: "shrinkwrap", offset: 0 } },
    plane("source", 4),
    plane("target", 0),
  );
  doc.bodyMeta.mesh_source = {
    transform: { position: [0, 0, 1], pivot: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
  };
  doc.bodyMeta.mesh_target = {
    transform: { position: [0, 0, 2], pivot: [0, 0, 0], quaternion: [0, 0, 0, 1], scale: 1 },
  };
  assert.ok(
    Array.from(mesh(doc).positions)
      .filter((_, index) => index % 3 === 2)
      .every((z) => Math.abs(z - 1) < 1e-6),
  );
});

test("topology changes refuse painted or textured input and any rig binding instead of dropping authored data", () => {
  const textured = plane();
  textured.sourceUv = [0, 0, 1, 0, 1, 1, 0, 1];
  assert.match(
    rebuild(documentWith({ modifier: { kind: "subdivide", levels: 1 } }, textured), null).errors
      .modified!,
    /textur/,
  );
  const painted = documentWith({ modifier: { kind: "solidify", thickness: 1 } });
  painted.bodyMeta.mesh_source = { paint: {} as never };
  assert.match(rebuild(painted, null).errors.modified!, /paint/);
  const rigged = documentWith({ modifier: { kind: "displace", distance: 1 } });
  rigged.skins = [{ targetFeature: "source", armatureId: "arm" } as never];
  assert.match(rebuild(rigged, null).errors.modified!, /skin|rig/);
});

test("the graph add-node consumer creates an operator and suppression restores the source", async () => {
  const { featureDocToOpGraph, applyOpGraphEdit } = await import("./opgraph-projection");
  const doc = addFeature(newDocument("Graph"), plane());
  const before = featureDocToOpGraph(doc),
    after = structuredClone(before);
  after.nodes.mod = {
    id: "mod",
    type: "meshModifier",
    inputs: { modifier: { kind: "displace", distance: 2 }, mesh: { wire: { node: "source", port: "out" } } },
  };
  const added = applyOpGraphEdit(doc, before, after);
  assert.equal(rebuild(added, null).meshBodies[0]!.positions[2], 2);
  const suppressed = updateFeature(added, "mod", { suppressed: true });
  assert.deepEqual(
    rebuild(suppressed, null).meshBodies.map((body) => body.featureId),
    ["source"],
  );
});

test("the production stage reader classifies modifier output as native mesh rather than fabricated B-rep", async () => {
  const { featureReader } = await import("@commandagi/3d-core/stage-graph");
  const doc = documentWith({ modifier: { kind: "displace", distance: 1 } });
  assert.equal(featureReader(doc)("modified")!.representations[0]!.kind, "mesh");
});
