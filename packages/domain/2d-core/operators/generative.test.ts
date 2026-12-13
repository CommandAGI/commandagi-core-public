// GENERATIVE OPERATORS — "reopening a document must not re-run a model".
//
// `OperatorDef.requiresMaterialization` shipped with a docblock saying the refusal "is enforced by
// requiresMaterialization, not left to a convention", and it was read by nothing at all. These tests
// are the enforcement, and the sharpest of them counts INVOCATIONS: a rule about not running a model
// is only testable by asserting the model was not run.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import { createSurface, defaultDescriptor, setSample, type Surface2D } from "../image/surface.js";
import { fillSurface } from "../image/ops.js";
import { DRAFT_POLICY, FINAL_POLICY, type RenderPolicy } from "../2d/runtime.js";
import { OperatorRegistry, WHOLE_SURFACE, defineCoreOperators, type OperatorImplementation } from "./index.js";
import { digest } from "../digest.js";
import {
  decideGenerative,
  evaluateGenerative,
  evaluateGenerativeAsync,
  provenanceMatches,
  surfaceDigest,
  type GenerativeProvenance,
} from "./generative.js";

/** A stand-in for a provider's model: what the registry reads a generative implementation as. */
function learnedImplementation(
  descriptor: Pick<OperatorImplementation, "id" | "operator" | "version" | "sampleFormats" | "colorSpaces"> & { artifactDigest: string; locality: "local" | "remote"; validity?: OperatorImplementation["validity"]; cost?: OperatorImplementation["cost"] },
  run: OperatorImplementation["run"],
): OperatorImplementation {
  return {
    id: descriptor.id,
    operator: descriptor.operator,
    version: descriptor.version,
    backend: descriptor.locality === "remote" ? "learned-remote" : "learned-local",
    artifactDigest: descriptor.artifactDigest,
    sampleFormats: descriptor.sampleFormats,
    colorSpaces: descriptor.colorSpaces,
    ...(descriptor.validity ? { validity: descriptor.validity } : {}),
    // NOT CALIBRATED, and structurally so: there is no exact definition to measure a generated result
    // against. Declaring a number here would be inventing one.
    expectedError: null,
    deterministic: false,
    ...(descriptor.cost ? { cost: descriptor.cost } : {}),
    dataLocality: descriptor.locality,
    // GLOBAL, structurally. A learned model conditions on the whole image it is given: a window of it
    // produces a different result than a crop of the whole result, which is precisely why a generative
    // operation must be MATERIALIZED once rather than recomputed per tile. Declaring a radius here
    // would claim a locality no model has.
    support: () => "global",
    run,
  };
}

const ALLOW_LEARNED: RenderPolicy = { ...DRAFT_POLICY, allowLearned: true, allowRemote: true };

const surfaceOf = (v: number): Surface2D => {
  const s = createSurface(defaultDescriptor(4, 4));
  fillSurface(s, [v, v, v, 1]);
  return s;
};

/** A stand-in model, and a counter, because the load-bearing assertion is that it is NOT called. */
function stubModel() {
  let calls = 0;
  const registry = defineCoreOperators(new OperatorRegistry());
  registry.register(
    learnedImplementation(
      {
        id: "vendor/inpaint-xl",
        operator: "inpaint",
        version: "3",
        artifactDigest: "sha256:model-abc",
        locality: "remote",
        sampleFormats: ["rgba8", "rgba32f"],
        colorSpaces: ["srgb"],
        cost: { fixedMs: 900, perMegapixelMs: 400 },
      },
      (input) => {
        calls++;
        const out = createSurface(input.descriptor);
        fillSurface(out, [0.9, 0.1, 0.1, 1]);
        return out;
      },
    ),
  );
  const store = new Map<string, Surface2D>();
  const invoke = (impl: ReturnType<typeof learnedImplementation>, input: Surface2D, params: Record<string, unknown>) => {
    const surface = impl.run(input, params, WHOLE_SURFACE);
    const locator = `assets/gen-${store.size}.png`;
    store.set(locator, surface);
    return { surface, output: { locator, digest: surfaceDigest(surface) } };
  };
  const resolveAsset = (o: { locator: string }) => store.get(o.locator) ?? null;
  return { registry, invoke, resolveAsset, calls: () => calls };
}

test("a default policy will not reach for a learned implementation at all", () => {
  const { registry } = stubModel();
  const chosen = registry.select("inpaint", { prompt: "sky", seed: 1 }, surfaceOf(0.5).descriptor, DRAFT_POLICY);
  assert.equal(chosen.implementation, null);
  assert.ok(
    chosen.rejected.some((r) => r.reason.includes("remote")),
    JSON.stringify(chosen.rejected),
  );

  // The two gates are INDEPENDENT and both are real: data locality is a privacy fact (do these bytes
  // leave the machine) and learned-ness is a semantics fact (can this answer differ next time). A
  // local learned model passes the first and must still fail the second.
  const local = defineCoreOperators(new OperatorRegistry());
  local.register(
    learnedImplementation(
      { id: "local/matte", operator: "matting", version: "1", artifactDigest: "sha256:m",
        locality: "local", sampleFormats: ["rgba8", "rgba32f"], colorSpaces: ["srgb"] },
      (s) => s,
    ),
  );
  const localChoice = local.select("matting", {}, surfaceOf(0.5).descriptor, { ...DRAFT_POLICY, allowRemote: true });
  assert.equal(localChoice.implementation, null);
  assert.ok(
    localChoice.rejected.some((r) => r.reason.includes("learned")),
    JSON.stringify(localChoice.rejected),
  );
  // …and a print export, which forbids approximation, will not take an UNCALIBRATED one either.
  const final = registry.select("inpaint", { prompt: "sky", seed: 1 }, surfaceOf(0.5).descriptor, {
    ...FINAL_POLICY,
    allowLearned: true,
    allowRemote: true,
  });
  assert.equal(final.implementation, null, "uncalibrated + no approximation allowed = refused");
});

test("a render will NOT generate: an unpinned generative operator is refused, not run", () => {
  const { registry, invoke, resolveAsset, calls } = stubModel();
  const out = evaluateGenerative(
    registry,
    "inpaint",
    { prompt: "sky", seed: 7 },
    surfaceOf(0.5),
    DRAFT_POLICY,
    null,
    resolveAsset,
    invoke,
  );
  assert.equal(out.surface, null);
  assert.equal(out.invoked, false);
  assert.equal(calls(), 0, "the model was not called");
  assert.equal(out.degradations[0]!.code, "generative-not-pinned");
});

test("authoring one pins its provenance — model, input, params, seed and output", () => {
  const { registry, invoke, resolveAsset, calls } = stubModel();
  const input = surfaceOf(0.5);
  const params = { prompt: "a clear sky", seed: 7 };
  const out = evaluateGenerative(
    registry, "inpaint", params, input, ALLOW_LEARNED, null, resolveAsset, invoke,
  );
  assert.equal(out.invoked, true);
  assert.equal(calls(), 1);
  const p = out.provenance!;
  assert.equal(p.operator, "inpaint", "the SEMANTIC operator, not the vendor's endpoint name");
  assert.equal(p.implementation, "vendor/inpaint-xl");
  assert.equal(p.artifactDigest, "sha256:model-abc");
  assert.equal(p.inputDigest, surfaceDigest(input));
  assert.ok(p.output.locator.length > 0 && p.output.digest.length > 0);
  // The prompt is digested, not copied: a cache index should not carry a copy of every prompt.
  assert.ok(!JSON.stringify(p).includes("a clear sky"));
});

test("REOPENING returns the pinned asset and does not invoke the model — the whole point", () => {
  const { registry, invoke, resolveAsset, calls } = stubModel();
  const input = surfaceOf(0.5);
  const params = { prompt: "a clear sky", seed: 7 };
  const first = evaluateGenerative(
    registry, "inpaint", params, input, ALLOW_LEARNED, null, resolveAsset, invoke,
  );
  assert.equal(calls(), 1);

  // Reopen: same document, same input, same params, and a policy that WOULD permit generating.
  const reopened = evaluateGenerative(
    registry, "inpaint", params, input, ALLOW_LEARNED, first.provenance, resolveAsset, invoke,
  );
  assert.equal(reopened.invoked, false);
  assert.equal(calls(), 1, "still one — reopening ran nothing");
  assert.deepEqual(reopened.degradations, []);
  assert.equal(reopened.surface, first.surface, "and returned the materialized bytes");
});

test("a stale pin is REPORTED and still shows the pinned result, never silently regenerated", () => {
  // The document says it contains these pixels. Re-running is an authoring decision; a render that
  // quietly made a different picture because an input moved would be the same class of failure as
  // re-running on open, one step later.
  const { registry, invoke, resolveAsset, calls } = stubModel();
  const params = { prompt: "sky", seed: 7 };
  const first = evaluateGenerative(
    registry, "inpaint", params, surfaceOf(0.5), ALLOW_LEARNED, null, resolveAsset, invoke,
  );

  const edited = surfaceOf(0.5);
  setSample(edited, 0, 0, [0, 0, 0, 1]); // one pixel
  const after = evaluateGenerative(
    registry, "inpaint", params, edited, ALLOW_LEARNED, first.provenance, resolveAsset, invoke,
  );
  assert.equal(after.invoked, false);
  assert.equal(calls(), 1);
  assert.equal(after.surface, first.surface);
  assert.equal(after.degradations[0]!.code, "generative-stale");

  // A parameter change is equally stale — the seed alone is enough.
  const reseeded = evaluateGenerative(
    registry, "inpaint", { prompt: "sky", seed: 8 }, surfaceOf(0.5), ALLOW_LEARNED, first.provenance, resolveAsset, invoke,
  );
  assert.equal(reseeded.degradations[0]!.code, "generative-stale");
  assert.equal(calls(), 1);
});

test("a model that cannot name its artifact cannot be pinned, so it is refused", () => {
  // Without an artifact digest there is no way to tell a model swap from a parameter change later,
  // and an unpinnable result is precisely what this module exists to prevent.
  const registry = defineCoreOperators(new OperatorRegistry());
  registry.register({
    ...learnedImplementation(
      { id: "vendor/anon", operator: "inpaint", version: "1", artifactDigest: "x", locality: "local",
        sampleFormats: ["rgba8", "rgba32f"], colorSpaces: ["srgb"] },
      (s) => s,
    ),
    artifactDigest: undefined,
  });
  const out = evaluateGenerative(
    registry, "inpaint", { seed: 1 }, surfaceOf(0.5), ALLOW_LEARNED, null,
    () => null,
    () => { throw new Error("must not be invoked"); },
  );
  assert.equal(out.invoked, false);
  assert.equal(out.degradations[0]!.code, "generative-unpinnable");
});

test("a pinned asset that cannot be resolved reports, and invents nothing in its place", () => {
  const pinned: GenerativeProvenance = {
    operator: "inpaint",
    implementation: "vendor/inpaint-xl",
    implementationVersion: "3",
    artifactDigest: "sha256:model-abc",
    artifactImmutable: true,
    inputDigest: "whatever",
    paramsDigest: "whatever",
    output: { locator: "assets/gone.png", digest: "sha256:gone" },
    producedAt: "2026-08-28T00:00:00.000Z",
  };
  const { registry, invoke, calls } = stubModel();
  const out = evaluateGenerative(
    registry, "inpaint", { seed: 1 }, surfaceOf(0.5), ALLOW_LEARNED, pinned, () => null, invoke,
  );
  assert.equal(out.surface, null);
  assert.equal(calls(), 0, "a missing asset is not a licence to regenerate");
  const codes = out.degradations.map((d) => d.code);
  assert.ok(codes.includes("generative-unresolved"), JSON.stringify(codes));
  // This pin is ALSO stale (its inputDigest is a placeholder), and both facts are reported rather
  // than the first one winning. A caller deciding what to show the author needs both.
  assert.ok(codes.includes("generative-stale"), JSON.stringify(codes));
});

test("provenanceMatches is exactly 'same input, same params'", () => {
  const { registry, invoke, resolveAsset } = stubModel();
  const input = surfaceOf(0.25);
  const params = { prompt: "x", seed: 3 };
  const p = evaluateGenerative(
    registry, "inpaint", params, input, ALLOW_LEARNED, null, resolveAsset, invoke,
  ).provenance!;
  assert.equal(provenanceMatches(p, input, params), true);
  assert.equal(provenanceMatches(p, surfaceOf(0.26), params), false);
  assert.equal(provenanceMatches(p, input, { prompt: "x", seed: 4 }), false);
});

test("a HOSTED model obeys the same rule, through the async path", () => {
  // `OperatorImplementation.run` returns a `Surface2D`, and a network round trip does not — so a
  // hosted model cannot satisfy that signature and there is no honest way to make it. It participates
  // in SELECTION, POLICY and PROVENANCE through the registry, and its execution goes through the
  // caller's transport. The decision is shared verbatim between the two paths, which is what this
  // asserts: the async executor refuses, pins and reopens identically.
  return (async () => {
    const registry = defineCoreOperators(new OperatorRegistry());
    registry.register(
      learnedImplementation(
        { id: "hosted/bg-remove", operator: "remove-background", version: "1",
          artifactDigest: "fal:fal-ai/birefnet", locality: "remote",
          sampleFormats: ["rgba8", "rgba32f"], colorSpaces: ["srgb"] },
        () => {
          throw new Error("a hosted model has no synchronous run");
        },
      ),
    );
    let calls = 0;
    const store = new Map<string, Surface2D>();
    const invoke = async (impl: { id: string }, input: Surface2D) => {
      calls++;
      await Promise.resolve();
      const out = createSurface(input.descriptor);
      fillSurface(out, [0, 0, 0, 0]);
      const locator = `drive:${impl.id}-${store.size}`;
      store.set(locator, out);
      // The vendor names an ENDPOINT, not a content-addressed version, so this says so.
      return { surface: out, output: { locator, digest: "sha256:out" }, artifactImmutable: false };
    };
    const resolveAsset = async (o: { locator: string }) => store.get(o.locator) ?? null;

    const input = surfaceOf(0.5);
    const params = {};

    // A render still refuses.
    const refused = await evaluateGenerativeAsync(
      registry, "remove-background", params, input, DRAFT_POLICY, null, resolveAsset, invoke,
    );
    assert.equal(refused.invoked, false);
    assert.equal(calls, 0);

    const authored = await evaluateGenerativeAsync(
      registry, "remove-background", params, input, ALLOW_LEARNED, null, resolveAsset, invoke,
    );
    assert.equal(authored.invoked, true);
    assert.equal(calls, 1);
    assert.equal(authored.provenance!.artifactDigest, "fal:fal-ai/birefnet");
    // The honest half: this identity does NOT pin the artifact, and the record says so rather than
    // leaving a reader to infer it from a prefix.
    assert.equal(authored.provenance!.artifactImmutable, false);

    const reopened = await evaluateGenerativeAsync(
      registry, "remove-background", params, input, ALLOW_LEARNED, authored.provenance, resolveAsset, invoke,
    );
    assert.equal(reopened.invoked, false);
    assert.equal(calls, 1, "reopening a hosted result calls nothing");

    // And rule 1 of the module: a surface format the implementation does not accept is a REJECTION,
    // not a silent conversion. Acceleration may not change what the document means, and quietly
    // re-encoding an author's 32-bit working surface to 8-bit on the way to a model would.
    const narrow = defineCoreOperators(new OperatorRegistry());
    narrow.register(
      learnedImplementation(
        { id: "hosted/8bit-only", operator: "remove-background", version: "1",
          artifactDigest: "fal:x", locality: "remote",
          sampleFormats: ["rgba8"], colorSpaces: ["srgb"] },
        () => { throw new Error("unreachable"); },
      ),
    );
    const float = createSurface({ ...surfaceOf(0.5).descriptor, sampleFormat: "rgba32f" });
    const mismatched = await evaluateGenerativeAsync(
      narrow, "remove-background", {}, float, ALLOW_LEARNED, null, resolveAsset, invoke,
    );
    assert.equal(mismatched.invoked, false);
    assert.match(mismatched.degradations[0]!.detail, /rgba32f/);
  })();
});

test("the DECISION is testable without a model, which is what makes the rule checkable", () => {
  const { registry } = stubModel();
  const input = surfaceOf(0.5);
  assert.equal(
    decideGenerative(registry, "inpaint", { seed: 1 }, input, DRAFT_POLICY, null).kind,
    "refuse",
  );
  assert.equal(
    decideGenerative(registry, "inpaint", { seed: 1 }, input, ALLOW_LEARNED, null).kind,
    "invoke",
  );
  const pinned: GenerativeProvenance = {
    operator: "inpaint", implementation: "vendor/inpaint-xl", implementationVersion: "3",
    artifactDigest: "sha256:model-abc", artifactImmutable: true,
    inputDigest: surfaceDigest(input), paramsDigest: digest({ seed: 1 }),
    output: { locator: "a", digest: "b" }, producedAt: "2026-08-28T00:00:00.000Z",
  };
  const d = decideGenerative(registry, "inpaint", { seed: 1 }, input, ALLOW_LEARNED, pinned);
  assert.equal(d.kind, "use-pinned");
  assert.deepEqual(d.kind === "use-pinned" ? d.degradations : null, [], "current, so nothing to say");
});
