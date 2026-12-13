// The generative node's PROVENANCE SLOT — the document half of "reopening must not re-run a model".
//
// `@commandagi/2d-core/operators/generative` owns the RULE: given a pinned record, return the asset
// and invoke nothing. This owns the SLOT the record lives in: one record per node.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import {
  GEN_NODE_PROVENANCE_KEY,
  adoptGenOutputs,
  genNodeFreshness,
  genNodeOutputFileId,
  genNodeProvenance,
  genOutputRecord,
  type GenProvenanceRecord,
} from "./genmodels.js";
import { graphFromDocument } from "./package/nodes.js";
import type { GraphNode, OpGraph } from "./graph/types.js";

const PIN: GenProvenanceRecord = {
  operator: "remove-background",
  implementation: "bg-remove.birefnet",
  implementationVersion: "1",
  artifactDigest: "fal:fal-ai/birefnet",
  artifactImmutable: false,
  inputDigest: "sha-in",
  paramsDigest: "sha-params",
  output: { locator: "drive:file-123", digest: "sha-out" },
  producedAt: "2026-08-28T00:00:00.000Z",
};

const nodeWith = (params: Record<string, unknown>): GraphNode =>
  ({ id: "n", type: "gen:bg-remove.birefnet", inputs: params }) as GraphNode;

test("the output fileId comes from the one record, with or without provenance", () => {
  assert.equal(genNodeOutputFileId(nodeWith({ [GEN_NODE_PROVENANCE_KEY]: PIN })), "file-123");
  assert.equal(genNodeOutputFileId(nodeWith({ [GEN_NODE_PROVENANCE_KEY]: genOutputRecord("f-9") })), "f-9");
  // A node that has never been run has no output, which is not an error.
  assert.equal(genNodeOutputFileId(nodeWith({})), null);
});

test("a locator naming a store this reader does not know is NOT treated as a fileId", () => {
  const remote = { ...PIN, output: { locator: "s3://bucket/obj", digest: "d" } };
  assert.equal(genNodeOutputFileId(nodeWith({ [GEN_NODE_PROVENANCE_KEY]: remote })), null);
});

test("freshness distinguishes stale from UNPINNED, which are different things to tell an author", () => {
  const current = { inputDigest: "sha-in", paramsDigest: "sha-params" };
  assert.equal(genNodeFreshness(nodeWith({ [GEN_NODE_PROVENANCE_KEY]: PIN }), current), "current");
  assert.equal(
    genNodeFreshness(nodeWith({ [GEN_NODE_PROVENANCE_KEY]: PIN }), { ...current, inputDigest: "other" }),
    "stale",
  );
  assert.equal(
    genNodeFreshness(nodeWith({ [GEN_NODE_PROVENANCE_KEY]: PIN }), { ...current, paramsDigest: "other" }),
    "stale",
  );
  // A record with only a locator says where the bytes are and nothing about what made them.
  assert.equal(
    genNodeFreshness(nodeWith({ [GEN_NODE_PROVENANCE_KEY]: genOutputRecord("f-9") }), current),
    "unpinned",
  );
});

test("a malformed record reads as absent rather than throwing", () => {
  for (const bad of [null, "a string", 42, undefined, { output: {} }]) {
    const n = nodeWith({ [GEN_NODE_PROVENANCE_KEY]: bad });
    assert.equal(genNodeProvenance(n), null, `${JSON.stringify(bad)}`);
    assert.equal(genNodeOutputFileId(n), null);
    assert.equal(genNodeFreshness(n, { inputDigest: "a", paramsDigest: "b" }), "unpinned");
  }
});

test("a file whose gen node holds the bare __genOut fileId reads it as the record", () => {
  const body: OpGraph = {
    id: "g",
    nodes: {
      a: { id: "a", type: "gen:bg-remove.birefnet", inputs: { prompt: "p", __genOut: "f-old" } },
      b: { id: "b", type: "gen:bg-remove.birefnet", inputs: { __genOut: "f-stale", [GEN_NODE_PROVENANCE_KEY]: PIN } },
    },
    outputs: [],
  } as unknown as OpGraph;
  const graph = graphFromDocument({ format: "commandagi-document", kind: "draw", body } as never);
  assert.deepEqual(graph.nodes.a!.inputs, { prompt: "p", [GEN_NODE_PROVENANCE_KEY]: genOutputRecord("f-old") });
  // The record wins over the bare key: it is the one that can be checked for staleness.
  assert.equal(genNodeOutputFileId(graph.nodes.b!), "file-123");
  assert.equal("__genOut" in graph.nodes.b!.inputs, false);
  // Reading twice changes nothing more.
  const again = structuredClone(graph);
  adoptGenOutputs(again);
  assert.deepEqual(again, graph);
});
