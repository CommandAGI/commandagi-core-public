// The /observe result cache: a hit is the same payload with the caller's digest, a different text
// rebuilds, and neither bound (entries, bytes) is ever exceeded.
//
// The rebuild is injected, so this runs without the OCCT kernel — what is under test is the cache's
// contract, which is independent of what a rebuild produces.
import { test } from "node:test";
import assert from "node:assert/strict";
import { observeThreeD, payloadBytes, type ObserveResult } from "../src/observe.js";
import { ObserveCache, documentKey } from "../src/observe-cache.js";

function fakeBuild() {
  const calls: string[] = [];
  const build = async (docText: string): Promise<ObserveResult> => {
    calls.push(docText);
    return {
      observation: {
        documentId: `doc:${docText.length}`,
        digest: "",
        bodies: [],
        errors: {},
        rebuildMs: 37,
      },
      meshes: [{ id: "b1", positions: "AAAA", normals: "BBBB", indices: "CCCC" }],
      glb: Buffer.from(`glb:${docText}`),
      meshTris: 12,
    };
  };
  return { calls, build };
}

test("a hit returns the identical payload, stamped with THIS caller's digest, and says it was cached", async () => {
  const cache = new ObserveCache<ObserveResult>();
  const { calls, build } = fakeBuild();
  const first = await observeThreeD('{"a":1}', "digest-A", { cache, build });
  const second = await observeThreeD('{"a":1}', "digest-B", { cache, build });
  assert.equal(calls.length, 1, "the second call did not rebuild");
  assert.equal(first.observation.cached, undefined, "a rebuilt answer is not marked cached");
  assert.equal(first.observation.rebuildMs, 37);
  assert.equal(first.observation.digest, "digest-A");
  assert.equal(second.observation.cached, true);
  assert.equal(second.observation.rebuildMs, 0, "no rebuild ran for the cached answer");
  assert.equal(
    second.observation.digest,
    "digest-B",
    "the digest is the caller's, never the cached one",
  );
  assert.deepEqual(second.meshes, first.meshes);
  assert.ok(second.glb.equals(first.glb));
  assert.equal(second.meshTris, first.meshTris);
  const { digest: _a, rebuildMs: _b, cached: _c, ...restFirst } = first.observation;
  const { digest: _d, rebuildMs: _e, cached: _f, ...restSecond } = second.observation;
  assert.deepEqual(restSecond, restFirst);
  assert.deepEqual([cache.hits, cache.misses], [1, 1]);
});

test("different text rebuilds, even under the same client digest — the key is the text, not the claim", async () => {
  const cache = new ObserveCache<ObserveResult>();
  const { calls, build } = fakeBuild();
  await observeThreeD('{"a":1}', "same", { cache, build });
  const other = await observeThreeD('{"a":2}', "same", { cache, build });
  assert.equal(calls.length, 2);
  assert.equal(other.observation.cached, undefined);
  assert.ok(
    other.glb.equals(Buffer.from('glb:{"a":2}')),
    "the answer is for the text that was sent",
  );
  // One byte of difference is a different document.
  assert.notEqual(documentKey('{"a":1}'), documentKey('{"a":1} '));
});

test("the entry bound evicts the least recently USED document", async () => {
  const cache = new ObserveCache<ObserveResult>({ maxEntries: 2, maxBytes: 1 << 30 });
  const { calls, build } = fakeBuild();
  await observeThreeD("one", "", { cache, build });
  await observeThreeD("two", "", { cache, build });
  await observeThreeD("one", "", { cache, build }); // touch: "two" is now the oldest
  await observeThreeD("three", "", { cache, build }); // evicts "two"
  assert.equal(cache.size, 2);
  await observeThreeD("one", "", { cache, build });
  assert.deepEqual(calls, ["one", "two", "three"], "'one' survived because it was used");
  await observeThreeD("two", "", { cache, build });
  assert.deepEqual(calls, ["one", "two", "three", "two"], "'two' was evicted and rebuilt");
});

test("the byte bound holds after every insert, and an entry larger than the bound is not kept", () => {
  const cache = new ObserveCache<string>({ maxEntries: 100, maxBytes: 1000 });
  for (let i = 0; i < 50; i++) {
    cache.set(`k${i}`, "v", 90 + (i % 7) * 10);
    assert.ok(cache.bytes <= 1000, `after insert ${i}: ${cache.bytes} bytes`);
  }
  assert.ok(cache.size < 50 && cache.size > 0);
  cache.set("huge", "v", 1001);
  assert.equal(cache.get("huge"), undefined, "an oversize entry is never stored");
  assert.ok(cache.bytes <= 1000);
  // Replacing a key re-counts it rather than adding to it.
  const c2 = new ObserveCache<string>({ maxEntries: 10, maxBytes: 1000 });
  c2.set("k", "a", 600);
  c2.set("k", "b", 700);
  assert.equal(c2.bytes, 700);
  assert.equal(c2.get("k"), "b");
});

test("payloadBytes counts the GLB, the mesh strings and the observation", () => {
  const r: ObserveResult = {
    observation: { documentId: "d", digest: "", bodies: [], errors: {}, rebuildMs: 1 },
    meshes: [
      { id: "m", positions: "x".repeat(400), normals: "y".repeat(400), indices: "z".repeat(200) },
    ],
    glb: Buffer.alloc(5000),
    meshTris: 0,
  };
  assert.ok(payloadBytes(r) >= 5000 + 1000, `${payloadBytes(r)}`);
});
