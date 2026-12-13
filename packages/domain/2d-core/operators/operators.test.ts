// The operator/implementation split, on the properties that make it worth having.
//
// These assert about POLICY and PROVENANCE, not about pixels: that a document naming an operator gets
// a different implementation under a different policy, that an uncalibrated implementation is refused
// where approximation is not allowed, and — the one that matters most for a document format — that a
// pinned generative result is NEVER re-run when the document is reopened.

import { strict as assert } from "node:assert";
import { test } from "node:test";

import { builtinOperators, operatorResolver, operatorResolvers } from "./builtin.js";
import { OperatorRegistry, WHOLE_SURFACE, type OperatorImplementation } from "./index.js";
import { createSurface, defaultDescriptor, getSample, setSample, type Sample, type Surface2D } from "../image/surface.js";
import { fillSurface } from "../image/ops.js";
import { rectOfSize } from "../image/region.js";
import { effect, surfaceNode, type CompositionPlan2D } from "../2d/composition.js";
import {
  DRAFT_POLICY,
  FINAL_POLICY,
  FINAL_REMOTE_POLICY,
  SurfaceCache,
  executePlan,
  renderPlanTiled,
  type RenderRequest,
  type ResourceResolver,
} from "../2d/runtime.js";
import { renderSceneToSurface } from "../2d/backends/reference.js";
import type { Scene2D } from "../2d/scene.js";
import { emptyScene, imageNode } from "../2d/scene.js";

const surfaceOf = (w: number, h: number, c: Sample) => {
  const s = createSurface(defaultDescriptor(w, h));
  fillSurface(s, c);
  return s;
};

const px = (s: Parameters<typeof getSample>[0], x: number, y: number): Sample => {
  const out: Sample = [0, 0, 0, 0];
  return getSample(s, x, y, out);
};

test("an uncalibrated implementation is refused when approximation is not allowed", () => {
  const registry = builtinOperators();
  const input = createSurface(defaultDescriptor(8, 8));

  // `sharpen`'s only implementation declares expectedError: null — NOT CALIBRATED.
  const draft = registry.select("sharpen", { amount: 1 }, input.descriptor, DRAFT_POLICY);
  assert.equal(draft.implementation?.id, "graphics/sharpen-unsharp");

  const print = registry.select("sharpen", { amount: 1 }, input.descriptor, FINAL_POLICY);
  assert.equal(print.implementation, null);
  assert.ok(
    print.rejected.some((r) => r.reason === "uncalibrated and approximation is not allowed"),
    JSON.stringify(print.rejected),
  );
});

test("an exact implementation outranks an approximate one for the same operator", () => {
  const registry = builtinOperators();
  registry.register({
    id: "test/blur-exact",
    operator: "blur",
    version: "1",
    backend: "cpu-exact",
    sampleFormats: ["rgba32f"],
    colorSpaces: ["srgb"],
    // The metric MATCHES the built-in blurs', because accuracy is only comparable within one metric —
    // "max-abs-channel: 0.001" and "peak-rel-vs-gaussian: 0.11" are different questions, and ranking
    // them against each other would be arithmetic on incommensurable units.
    expectedError: { metric: "peak-rel-vs-gaussian", value: 0 },
    deterministic: true,
    dataLocality: "local",
    support: () => 0,
    run: (s) => s,
  });
  const chosen = registry.select("blur", { radius: 2 }, createSurface(defaultDescriptor(4, 4)).descriptor, FINAL_POLICY);
  assert.equal(chosen.implementation?.id, "test/blur-exact");
});

test("policy.quality decides, and it is not a comment on the type", () => {
  // "`draft` may use cheaper filters; `final` may not" is what RenderPolicy.quality DOCUMENTS, and for
  // as long as there was one blur it could be ignored without consequence. There are two now: a box
  // approximation at 12 ms/megapixel and a true Gaussian at 90. Picking the accurate one for a
  // viewport is a 7x regression nobody asked for; picking the cheap one for a print export is a
  // visibly ringing edge. The policy is the whole answer.
  const registry = builtinOperators();
  const input = createSurface(defaultDescriptor(64, 64));
  assert.equal(
    registry.select("blur", { radius: 4 }, input.descriptor, DRAFT_POLICY).implementation?.id,
    "graphics/blur-box3",
    "a draft render takes the cheap one",
  );
  assert.equal(
    registry.select("blur", { radius: 4 }, input.descriptor, FINAL_POLICY).implementation?.id,
    "graphics/blur-gaussian-cpu",
    "a final render takes the accurate one",
  );
});

test("an out-of-range parameter takes an implementation out of its validity domain", () => {
  const registry = new OperatorRegistry();
  registry.defineOperator({
    id: "blur",
    summary: "Soften an image by a radius.",
    params: { radius: "number" },
    intrinsicallyDeterministic: true,
  });
  registry.register({
    id: "test/blur-small",
    operator: "blur",
    version: "1",
    backend: "cpu-exact",
    sampleFormats: ["rgba32f"],
    colorSpaces: ["srgb"],
    validity: { paramRanges: { radius: [0, 16] } },
    expectedError: { metric: "max-abs-channel", value: 0 },
    deterministic: true,
    dataLocality: "local",
    support: () => 0,
    run: (s) => s,
  });
  const input = createSurface(defaultDescriptor(4, 4));
  assert.equal(registry.select("blur", { radius: 8 }, input.descriptor, DRAFT_POLICY).implementation?.id, "test/blur-small");
  const wide = registry.select("blur", { radius: 64 }, input.descriptor, DRAFT_POLICY);
  assert.equal(wide.implementation, null);
  assert.ok(wide.rejected.some((r) => r.reason.includes("calibrated range")));
});

test("A PINNED GENERATIVE RESULT IS NEVER RE-RUN when the document is reopened", () => {
  // The invariant a document format cannot do without: reopening a file must not invoke a
  // nondeterministic model and produce different content than it did yesterday.
  let ran = 0;
  const materialized = surfaceOf(4, 4, [0, 1, 0, 1]); // what the author actually accepted
  const resolver: ResourceResolver = {
    image: (ref) => (ref.id === "asset:inpaint-result" ? materialized : null),
    resolveOperator: () => {
      ran++;
      return {
        kind: "execute-derived",
        identity: "test/never-called@1#none",
        implementation: "test/never-called",
        deterministic: false,
        support: 0,
        run: () => surfaceOf(4, 4, [1, 0, 0, 1]), // what re-running would produce today
      };
    },
  };

  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 4, height: 4 },
    target: defaultDescriptor(4, 4),
    root: effect("fx", surfaceNode("b", { surface: surfaceOf(4, 4, [0, 0, 1, 1]) }), {
      op: "operator",
      operator: "inpaint",
      params: { prompt: "a bird", seed: 7 },
      materialized: { id: "asset:inpaint-result", digest: "sha256:deadbeef" },
    }),
  };

  const { surface, report } = executePlan(
    plan,
    {
      region: rectOfSize(4, 4),
      scale: 1,
      target: defaultDescriptor(0, 0),
      policy: FINAL_POLICY,
    },
    {
      resolver,
      rasterizeScene: (scene: Scene2D, req) => renderSceneToSurface(scene, req, resolver),
    },
  );

  assert.equal(ran, 0, "the model was invoked on reopen");
  assert.ok(px(surface!, 2, 2)[1] > 0.9, "the pinned asset is what shows");
  assert.ok(
    report.assets.includes("sha256:deadbeef"),
    "the pinned asset's digest participates in cache identity",
  );
});

test("the runtime records which implementation ran, by name", () => {
  const registry = builtinOperators();
  const resolver: ResourceResolver = { image: () => null, resolveOperator: operatorResolver(registry) };
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 8, height: 8 },
    target: defaultDescriptor(8, 8),
    root: effect("fx", surfaceNode("b", { surface: surfaceOf(8, 8, [1, 0, 0, 1]) }), {
      op: "operator",
      operator: "blur",
      params: { radius: 2 },
    }),
  };
  const { report } = executePlan(
    plan,
    { region: rectOfSize(8, 8), scale: 1, target: defaultDescriptor(0, 0), policy: DRAFT_POLICY },
    { resolver, rasterizeScene: (scene, req) => renderSceneToSurface(scene, req, resolver) },
  );
  assert.deepEqual(report.operators, ["blur@graphics/blur-box3"]);
});

test("SWAPPING A MODEL VERSION INVALIDATES THE CACHE — the staleness bug with no symptom", () => {
  // A cache key is computed BEFORE a render; an operator implementation is chosen DURING it. So until
  // `operatorIdentity` existed the key carried the operator's NAME and parameters and nothing about
  // the model that produced the pixels — and swapping a model for a new version served every consumer
  // the OLD version's tiles, forever, with no symptom but "the output never changed".
  const impl = (artifactDigest: string): OperatorImplementation => ({
    id: "test/matte",
    // `segment`, not `matting`: the substrate ships an exact `graphics/matting-luma`, and under a
    // final-quality policy an exact implementation now correctly outranks a learned one — so this
    // test's own model would never be selected and it would pass for a reason unrelated to caching.
    // `segment` is defined with no built-in implementation, so the registered model is the only
    // candidate and the identity in the key is unambiguously its.
    operator: "segment",
    version: "1",
    backend: "learned-local",
    artifactDigest,
    sampleFormats: ["rgba32f"],
    colorSpaces: ["srgb"],
    expectedError: { metric: "mIoU", value: 0.9 },
    deterministic: true,
    dataLocality: "local",
    support: () => 0,
    run: (s) => s,
  });

  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 128, height: 128 },
    target: { ...defaultDescriptor(128, 128), tileSize: 64 },
    root: effect("fx", surfaceNode("b", { surface: surfaceOf(128, 128, [1, 0, 0, 1]) }), {
      op: "operator",
      operator: "segment",
      params: { prompt: "subject" },
    }),
  };
  const request = {
    region: rectOfSize(128, 128),
    scale: 1,
    target: { ...defaultDescriptor(0, 0), tileSize: 64 },
    // This test is about CACHE IDENTITY, so the policy has to be one under which the learned matte is
    // actually selectable: `allowLearned` (final quality no longer implies permission to run a model)
    // and `allowApproximation` (a learned matte declares mIoU 0.9, and a policy forbidding
    // approximation refuses every approximate implementation, which is a different test).
    policy: { ...FINAL_REMOTE_POLICY, allowApproximation: true },
  };

  const ctxFor = (digest: string) => {
    const registry = builtinOperators();
    registry.register(impl(digest));
    const resolver: ResourceResolver = { image: () => null, ...operatorResolvers(registry) };
    return {
      resolver,
      rasterizeScene: (scene: Scene2D, req: RenderRequest) => renderSceneToSurface(scene, req, resolver),
    };
  };

  const cache = new SurfaceCache();
  const v1 = renderPlanTiled(plan, request, { ...ctxFor("sha256:model-v1"), cache }, { tileSize: 64, cache });
  assert.equal(v1.report.cache.misses, 4, "cold");

  // The SAME model again: every tile is served from cache, which is the point of the cache.
  const again = renderPlanTiled(plan, request, { ...ctxFor("sha256:model-v1"), cache }, { tileSize: 64, cache });
  assert.equal(again.report.cache.hits, 4, "the same model reuses its tiles");

  // A NEW model version, same document, same parameters: every tile must be recomputed.
  const v2 = renderPlanTiled(plan, request, { ...ctxFor("sha256:model-v2"), cache }, { tileSize: 64, cache });
  assert.equal(v2.report.cache.hits, 0, "a new model version served STALE tiles");
  assert.equal(v2.report.cache.misses, 4);
});

test("a resolver that cannot name its implementation SAYS SO rather than pretending", () => {
  // An incomplete cache identity is a fact about the render, so it belongs in the report. Silence here
  // would be indistinguishable from a complete key.
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 8, height: 8 },
    target: defaultDescriptor(8, 8),
    root: effect("fx", surfaceNode("b", { surface: surfaceOf(8, 8, [1, 0, 0, 1]) }), {
      op: "operator",
      operator: "blur",
      params: { radius: 2 },
    }),
  };
  // A resolver that cannot resolve the operator at all. The key then cannot name what would run, and
  // the render must be UNCACHEABLE rather than cached under an identity the runtime just admitted it
  // does not know.
  const resolver: ResourceResolver = { image: () => null, resolveOperator: () => ({ kind: "refuse", code: "operator-unavailable", detail: "no implementation" }) };
  const { report } = executePlan(
    plan,
    { region: rectOfSize(8, 8), scale: 1, target: defaultDescriptor(0, 0), policy: DRAFT_POLICY },
    { resolver, rasterizeScene: (scene, req) => renderSceneToSurface(scene, req, resolver) },
  );
  assert.ok(
    report.degradations.some((d) => d.code === "operator-identity-unknown"),
    JSON.stringify(report.degradations),
  );
});

test("an image with no content digest is reported, because a cache cannot notice it changing", () => {
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 8, height: 8 },
    target: defaultDescriptor(8, 8),
    root: surfaceNode("b", { image: { id: "asset:photo" } }),
  };
  const resolver: ResourceResolver = { image: () => surfaceOf(8, 8, [0, 1, 0, 1]) };
  const { report } = executePlan(
    plan,
    { region: rectOfSize(8, 8), scale: 1, target: defaultDescriptor(0, 0), policy: DRAFT_POLICY },
    { resolver, rasterizeScene: (scene, req) => renderSceneToSurface(scene, req, resolver) },
  );
  assert.ok(report.degradations.some((d) => d.code === "asset-digest-missing"));
});

test("the box blur is within its DECLARED error of a true gaussian, across its validity domain", () => {
  // The reference is the DEFINITION of the operator — a Gaussian of exactly the requested sigma —
  // not this implementation's own output. `radius` is a standard deviation here (SVG stdDeviation /
  // CSS blur(Npx)), so there is nothing to calibrate against ourselves.
  const registry = builtinOperators();
  const declared = registry.listImplementations("blur").find((i) => i.id === "graphics/blur-box3")!;
  const bound = declared.expectedError!.value;

  let worstSeen = 0;
  for (const sigma of [1.5, 2, 3, 4, 6, 8, 10, 16, 24]) {
    // The canvas must hold the whole kernel: past its edge the clamp discards energy, and that is an
    // artifact of the TEST, not of the blur. 8 sigma of half-width is comfortably outside the support
    // of the three-box kernel.
    const size = Math.max(129, 2 * Math.ceil(sigma * 8) + 1);
    const centre = (size - 1) / 2;
    const src = createSurface(defaultDescriptor(size, size));
    setSample(src, centre, centre, [1, 1, 1, 1]);
    const blurred = declared.run(src, { radius: sigma }, WHOLE_SURFACE);

    const peak = 1 / (2 * Math.PI * sigma * sigma);
    let worst = 0;
    let energy = 0;
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const d2 = (x - centre) ** 2 + (y - centre) ** 2;
        const g = Math.exp(-d2 / (2 * sigma * sigma)) / (2 * Math.PI * sigma * sigma);
        const a = px(blurred, x, y)[3];
        energy += a;
        worst = Math.max(worst, Math.abs(a - g));
      }
    const relative = worst / peak;
    worstSeen = Math.max(worstSeen, relative);
    assert.ok(
      relative <= bound,
      `sigma ${sigma}: peak-relative error ${relative.toFixed(4)} exceeds the DECLARED ${bound}`,
    );
    // A blur must not create or destroy light: the kernel is normalised, so a delta stays a delta's
    // worth of energy. This is the property that catches an un-normalised box pass.
    assert.ok(Math.abs(energy - 1) < 2e-3, `sigma ${sigma}: energy ${energy.toFixed(5)} != 1`);
  }

  // ...and the declaration has to stay a CLAIM. An implementation that declared 50% would satisfy
  // every assertion above while telling a caller nothing.
  assert.ok(bound <= 2 * worstSeen, `declared ${bound} is loose against the measured worst ${worstSeen.toFixed(4)}`);
});

test("the true gaussian is within ITS declared error, against numerically integrated truth", () => {
  // THE REFERENCE MATTERS, and it is a different reference from the box blur's above.
  //
  // A pixel is an AREA. Blurring a unit of light in one pixel spreads it, and what lands in output
  // pixel (x,y) is the Gaussian's INTEGRAL over that pixel's square — not `g()` evaluated at its
  // centre. Above sigma 2 the two agree to three decimals and the distinction is academic; at sigma
  // 0.5 they differ by 27% of peak, because point-sampling a curve that turns inside one pixel is
  // simply the wrong quadrature. The box blur is only valid at sigma >= 1.5, so its test could use
  // the cheaper reference without noticing; this one is valid below 1 and cannot.
  //
  // So the truth here is computed by MIDPOINT QUADRATURE over each pixel — 32 x 32 sub-samples — which
  // shares no code and no closed form with the implementation (which uses erf). If the kernel were
  // wrong, this would not be wrong with it.
  const registry = builtinOperators();
  const declared = registry
    .listImplementations("blur")
    .find((i) => i.id === "graphics/blur-gaussian-cpu")!;
  const bound = declared.expectedError!.value;
  const [lo, hi] = declared.validity!.paramRanges!.radius!;

  const N = 32;
  /** The Gaussian's integral over the pixel centred at (dx, dy), by midpoint rule. */
  const integrated = (dx: number, dy: number, sigma: number): number => {
    const norm = 1 / (2 * Math.PI * sigma * sigma);
    const h = 1 / N;
    let acc = 0;
    for (let i = 0; i < N; i++)
      for (let j = 0; j < N; j++) {
        const x = dx - 0.5 + (i + 0.5) * h;
        const y = dy - 0.5 + (j + 0.5) * h;
        acc += Math.exp(-(x * x + y * y) / (2 * sigma * sigma)) * norm;
      }
    return acc * h * h;
  };

  let worstSeen = 0;
  for (const sigma of [0.5, 1, 1.5, 2, 4, 8]) {
    assert.ok(sigma >= lo && sigma <= hi, `sigma ${sigma} is inside the DECLARED range [${lo}, ${hi}]`);
    const size = Math.max(65, 2 * Math.ceil(sigma * 8) + 1);
    const centre = (size - 1) / 2;
    const src = createSurface(defaultDescriptor(size, size));
    setSample(src, centre, centre, [1, 1, 1, 1]);
    const blurred = declared.run(src, { radius: sigma }, WHOLE_SURFACE);

    const peak = integrated(0, 0, sigma);
    let worst = 0;
    let energy = 0;
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const a = px(blurred, x, y)[3];
        energy += a;
        worst = Math.max(worst, Math.abs(a - integrated(x - centre, y - centre, sigma)));
      }
    const relative = worst / peak;
    worstSeen = Math.max(worstSeen, relative);
    assert.ok(
      relative <= bound,
      `sigma ${sigma}: peak-relative error ${relative.toFixed(5)} exceeds the DECLARED ${bound}`,
    );
    // Renormalising over the truncated support is what makes this exactly 1 rather than 0.9973. An
    // unrenormalised truncation darkens the whole image uniformly, which reads as a colour-management
    // problem for a week rather than as a blur bug.
    assert.ok(Math.abs(energy - 1) < 1e-4, `sigma ${sigma}: energy ${energy.toFixed(6)} != 1`);
  }
  // And the declaration has to stay a CLAIM rather than a comfortable margin.
  assert.ok(
    bound <= 20 * worstSeen,
    `declared ${bound} is loose against the measured worst ${worstSeen.toExponential(2)}`,
  );
});

test("below its validity floor the box blur is REFUSED, not silently wrong", () => {
  // Measured: at sigma 0.5 the solved box widths collapse to 1 and the peak error is 57%. The
  // implementation declares [1.5, 512] rather than pretending its bound holds there.
  const registry = builtinOperators();
  const input = createSurface(defaultDescriptor(16, 16));
  const inside = registry.select("blur", { radius: 2 }, input.descriptor, DRAFT_POLICY);
  assert.equal(inside.implementation?.id, "graphics/blur-box3");

  // Below the floor box3 is REFUSED BY NAME — and, since `graphics/blur-gaussian-cpu` exists, there
  // is now something to fall through to. Before it there was not: a sigma-1 blur had no valid
  // implementation at all unless app-photo happened to be loaded, which made "the substrate can blur"
  // depend on which application was in the bundle.
  const outside = registry.select("blur", { radius: 0.5 }, input.descriptor, DRAFT_POLICY);
  assert.ok(
    outside.rejected.some((r) => r.id === "graphics/blur-box3" && r.reason.includes("calibrated range")),
    JSON.stringify(outside.rejected),
  );
  assert.equal(outside.implementation?.id, "graphics/blur-gaussian-cpu");
});

test("a blur premultiplies, so transparent pixels cannot bleed their colour", () => {
  // The failure this pins: a surface whose transparent region carries a colour — which is ordinary,
  // an eraser leaves alpha 0 over whatever was underneath — blurred WITHOUT premultiplying mixes that
  // invisible colour into the visible pixels. It shows as a halo in the wrong hue, and it looks like a
  // colour-management problem rather than a blur bug. `SurfaceDescriptor.alphaMode` records the
  // convention, and until now both blurs here ignored the field their own input carried.
  //
  // Setup: an opaque WHITE dot on a field of fully transparent RED. Straight-alpha blurring drags the
  // red in; premultiplied blurring cannot, because red * 0 contributes nothing.
  const size = 33;
  const centre = (size - 1) / 2;
  const src = createSurface(defaultDescriptor(size, size));
  assert.equal(src.descriptor.alphaMode, "straight", "the default convention is what is at issue");
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) setSample(src, x, y, [1, 0, 0, 0]);
  setSample(src, centre, centre, [1, 1, 1, 1]);

  for (const id of ["graphics/blur-box3", "graphics/blur-gaussian-cpu"]) {
    const impl = builtinOperators().listImplementations("blur").find((i) => i.id === id)!;
    const out = impl.run(src, { radius: 2 }, WHOLE_SURFACE);
    // One pixel off centre: alpha has spread, and whatever colour is there must still be WHITE.
    const [r, g, b, a] = px(out, centre + 1, centre);
    assert.ok(a > 0.01, `${id}: the blur reached this pixel (alpha ${a})`);
    assert.ok(
      Math.abs(g - r) < 1e-3 && Math.abs(b - r) < 1e-3,
      `${id}: transparent red bled in — rgb ${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)}`,
    );
  }
});

test("A MISSING PINNED ASSET IS NOT A LICENCE TO REGENERATE — the second door", () => {
  // `executePlan` used to do: pinned asset resolves -> use it; pinned asset does NOT resolve -> fall
  // through to the operator. That fall-through was a second door onto the generative path, and it did
  // not consult `requiresMaterialization` at all: an `inpaint` whose asset had gone missing would be
  // RE-RUN, and the document would come back with content nobody authored — the exact failure the
  // whole materialization rule exists to prevent, reachable from an ordinary render.
  let ran = 0;
  const resolver: ResourceResolver = {
    image: () => null, // the pinned asset is GONE
    resolveOperator: () => {
      ran++;
      return {
        kind: "execute-derived",
        identity: "test/should-never-run@1#none",
        implementation: "test/should-never-run",
        deterministic: false,
        support: 0,
        run: () => surfaceOf(4, 4, [1, 0, 0, 1]),
      };
    },
  };
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 4, height: 4 },
    target: defaultDescriptor(4, 4),
    root: effect("fx", surfaceNode("b", { surface: surfaceOf(4, 4, [0, 0, 1, 1]) }), {
      op: "operator",
      operator: "inpaint",
      params: { prompt: "sky", seed: 3 },
      materialized: { id: "asset:gone", digest: "sha256:gone", width: 4, height: 4 },
    }),
  };
  const { report } = executePlan(
    plan,
    { region: rectOfSize(4, 4), scale: 1, target: defaultDescriptor(0, 0), policy: DRAFT_POLICY },
    { resolver, rasterizeScene: (scene, req) => renderSceneToSurface(scene, req, resolver) },
  );
  assert.equal(ran, 0, "nothing was invoked to replace the missing asset");
  assert.ok(
    report.degradations.some((d) => d.code === "operator-materialized-unresolved"),
    JSON.stringify(report.degradations.map((d) => d.code)),
  );
});

test("A RENDER CANNOT RUN A GENERATIVE OPERATOR, whatever the document asks", () => {
  // The other half: no `materialized` at all, so there is nothing to fall back FROM. The resolver
  // refuses because the operator declares `requiresMaterialization`, and that refusal lives in the
  // resolver rather than in each call site — `executePlan` and the reference backend both go through
  // it, so neither has a path to a model.
  const registry = builtinOperators();
  let ran = 0;
  registry.register({
    id: "test/inpainter",
    operator: "inpaint",
    version: "1",
    backend: "learned-local",
    artifactDigest: "sha256:m",
    sampleFormats: ["rgba8", "rgba32f"],
    colorSpaces: ["srgb"],
    expectedError: null,
    deterministic: false,
    dataLocality: "local",
    support: () => 0,
    run: (s) => {
      ran++;
      return s;
    },
  });
  const decision = operatorResolver(registry)(
    "inpaint",
    { prompt: "sky", seed: 1 },
    defaultDescriptor(8, 8),
    // Even a policy that permits learned execution: permission to RUN a model is not permission to
    // run one during a RENDER. Authoring goes through `evaluateGenerative`.
    { ...DRAFT_POLICY, allowLearned: true, allowRemote: true },
  );
  assert.equal(decision.kind, "refuse");
  assert.equal(decision.kind === "refuse" ? decision.code : null, "generative-not-pinned");
  assert.equal(ran, 0);
});

test("an INCOMPLETE cache key means uncacheable, not 'cache under an incomplete key'", () => {
  // The soft version of this cached anyway and recorded an info degradation, which asserts two renders
  // are the same at exactly the moment the runtime has admitted it cannot tell. The failure is
  // permanent and symptomless; recomputation is the cheap side of the trade.
  const undigested = { id: "asset:no-digest", width: 4, height: 4 }; // no `digest`
  const scene = emptyScene({ x: 0, y: 0, width: 8, height: 8 });
  scene.nodes.push(imageNode("i", undigested, { x: 0, y: 0, width: 8, height: 8 }));
  const plan: CompositionPlan2D = {
    id: "p",
    extent: { width: 8, height: 8 },
    target: { ...defaultDescriptor(8, 8), tileSize: 8 },
    root: { kind: "scene", id: "s", scene },
  };
  const pixels = surfaceOf(4, 4, [1, 0, 0, 1]);
  const resolver: ResourceResolver = { image: () => pixels };
  const ctx = {
    resolver,
    rasterizeScene: (s2: Scene2D, req: RenderRequest) => renderSceneToSurface(s2, req, resolver),
  };
  const request = {
    region: rectOfSize(8, 8),
    scale: 1,
    target: { ...defaultDescriptor(0, 0), tileSize: 8 },
    policy: DRAFT_POLICY,
  };
  const cache = new SurfaceCache();
  renderPlanTiled(plan, request, ctx, { cache });
  const second = renderPlanTiled(plan, request, ctx, { cache });
  assert.equal(second.report.cache.hits, 0, "an undigested asset must not be served from cache");
  assert.ok(
    second.report.degradations.some((d) => d.code === "asset-digest-missing"),
    "and the reason is reported",
  );
});

/**
 * THE RASTER COMPARATOR HAD THE SAME DEAD `null` BRANCH THE GEOMETRY ONE DID.
 *
 * `errorOf()` returned POSITIVE_INFINITY for an uncalibrated implementation and was reached only from
 * inside `if (a.expectedError && b.expectedError)` — so the branch was unreachable and a `null`
 * expectedError fell through to COST. On a `final` render, a CHEAP UNMEASURED implementation therefore
 * beat a calibrated one of the same backend rank, which is the exact failure `expectedError: null` is
 * declared to prevent: NOT CALIBRATED is the worst answer to "how accurate is this", never the best.
 *
 * `draft` is unchanged and deliberately so — its stated policy is "cheapest that is still valid", and
 * making accuracy win there would be a different decision wearing this one's clothes.
 */
test("a NULL expectedError sorts LAST at final quality, even when it is the cheaper implementation", () => {
  const registry = new OperatorRegistry();
  registry.defineOperator({
    id: "blur",
    summary: "Soften an image by a radius.",
    params: { radius: "number" },
    intrinsicallyDeterministic: true,
  });
  const base = {
    operator: "blur",
    version: "1",
    backend: "cpu-exact" as const,
    sampleFormats: ["rgba32f" as const],
    colorSpaces: ["srgb" as const],
    deterministic: true,
    dataLocality: "local" as const,
    support: () => 0,
    run: (s: Surface2D) => s,
  };
  registry.register({
    ...base,
    id: "test/uncalibrated-and-cheap",
    expectedError: null,
    cost: { fixedMs: 0.1, perMegapixelMs: 0.1 },
  });
  registry.register({
    ...base,
    id: "test/calibrated-and-dear",
    expectedError: { metric: "max-abs-channel", value: 0.001 },
    cost: { fixedMs: 10, perMegapixelMs: 10 },
  });
  const input = createSurface(defaultDescriptor(64, 64));
  const final = registry.select("blur", { radius: 4 }, input.descriptor, {
    ...DRAFT_POLICY,
    quality: "final",
  });
  assert.equal(
    final.implementation?.id,
    "test/calibrated-and-dear",
    "a measured bound must beat an unmeasured one on a final render, whatever it costs",
  );
  // And the draft path is untouched: there, cheapest still wins.
  const draft = registry.select("blur", { radius: 4 }, input.descriptor, { ...DRAFT_POLICY, quality: "draft" });
  assert.equal(draft.implementation?.id, "test/uncalibrated-and-cheap");
});
