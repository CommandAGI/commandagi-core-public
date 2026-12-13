/**
 * THE BUILT-IN OPERATOR IMPLEMENTATIONS — exact, local, deterministic, and calibrated.
 *
 * These are the floor every policy can fall back to: no GPU, no network, no model. A `determinism:
 * "required"` render resolves here; so does a `allowRemote: false` one. A domain registers sharper
 * implementations of the same semantic operators beside these (Photo's true separable Gaussian is a
 * second `blur`), and `select()` picks by policy — which is the whole point of splitting the operator
 * from its implementations.
 *
 * Each one declares its `expectedError` against the operator's DEFINITION, or `null` for NOT
 * CALIBRATED. `null` is the honest default and it has teeth: `select()` refuses an uncalibrated
 * non-exact implementation when the policy forbids approximation, which is what a print export sets.
 */

import {
  blurSupport,
  blurSurface,
  gaussianBlurSupport,
  gaussianBlurSurface,
  resampleSurface,
  type ResampleFilter,
} from "../image/ops.js";
import { luma } from "../color/srgb.js";
import { cloneSurface, getSample, setSample, type Sample, type Surface2D } from "../image/surface.js";
import { OperatorRegistry, defineCoreOperators, type OperatorImplementation } from "./index.js";

const boxBlur: OperatorImplementation = {
  id: "graphics/blur-box3",
  operator: "blur",
  version: "1",
  backend: "cpu-approximate",
  sampleFormats: ["rgba8", "rgba16f", "rgba32f"],
  colorSpaces: ["srgb", "linear-srgb", "display-p3", "rec2020"],
  // MEASURED, not assumed. `operators/operators.test.ts` convolves a delta and compares every sample
  // against a real Gaussian of the same sigma. Peak-relative error is 4.4%-10.4% across sigma
  // 1.5..24; RMS-relative is under 2% over the same range. The "~3%" this approximation is usually
  // quoted at is the RMS figure — the peak error is several times larger, and the first value written
  // here was that 3%, which the test rejected immediately.
  expectedError: { metric: "peak-rel-vs-gaussian", value: 0.11 },
  // BELOW sigma 1.5 the decomposition degenerates: the solved box widths collapse to 1 and the peak
  // error reaches 57%. That is not a bug to hide behind a bound, it is the edge of where this
  // implementation is valid, so `select()` refuses it there and a caller falls through to a true
  // small-kernel Gaussian (which app-photo registers).
  validity: { paramRanges: { radius: [1.5, 512] } },
  deterministic: true,
  dataLocality: "local",
  cost: { fixedMs: 0.05, perMegapixelMs: 12 },
  // From the SAME box-width solve the run uses, so the two cannot disagree.
  support: (params) => blurSupport(typeof params.radius === "number" ? params.radius : 0, 3),
  // Outside `input + support` a blur is convolving transparency against transparency, so its output IS
  // its input there. That is exactly what `"input"` claims.
  bounds: () => "input",
  run(input, params) {
    // `radius` is a STANDARD DEVIATION here, matching SVG's stdDeviation and CSS's blur(Npx).
    const radius = typeof params.radius === "number" ? params.radius : 0;
    return blurSurface(input, radius, 3);
  },
};

/**
 * The SECOND implementation of `blur`, and the reason the operator/implementation split exists.
 *
 * `graphics/blur-box3` is O(1) per pixel and refuses below sigma 1.5, where its decomposition
 * degenerates. This one is a direct separable convolution: O(sigma) per pixel per axis, valid all the
 * way down, and accurate to the truncation. `select()` picks between them by policy, so a UI shadow
 * still gets the cheap one and a photographic blur — or ANY blur below sigma 1.5, which previously had
 * no valid implementation at all unless app-photo happened to be loaded — gets this.
 */
const gaussianBlur: OperatorImplementation = {
  id: "graphics/blur-gaussian-cpu",
  operator: "blur",
  version: "1",
  backend: "cpu-exact",
  sampleFormats: ["rgba8", "rgba16f", "rgba32f"],
  colorSpaces: ["srgb", "linear-srgb", "display-p3", "rec2020"],
  // MEASURED, not assumed — 0.76% peak-relative, worst case over sigma 0.5..8, against a Gaussian
  // NUMERICALLY INTEGRATED over each pixel (32x32 midpoint quadrature, sharing no code and no closed
  // form with the erf the kernel uses). Two earlier declarations were rejected by that measurement
  // before this one: 0.1% (optimism) and then the same 0.1% measured against a POINT-SAMPLED
  // reference, which reported 27% at sigma 0.5 — not because the blur was wrong but because the
  // reference was, and choosing the instrument is half of making a claim.
  //
  // What is left is truncation at 3 sigma (renormalised over that support, so the shape of the tail
  // rather than a missing 0.27% of the weight) and the quadrature difference itself.
  expectedError: { metric: "peak-rel-vs-gaussian", value: 0.008 },
  // No lower bound: this is what box3 falls through TO. The upper bound is cost, not correctness —
  // the kernel is 6*sigma+1 wide, so sigma 256 convolves a 1537-tap kernel twice per pixel.
  validity: { paramRanges: { radius: [0.25, 256] } },
  deterministic: true,
  dataLocality: "local",
  // Linear in sigma, unlike box3's constant. At sigma 8 it is roughly an order of magnitude dearer,
  // which is exactly the trade `select()` exists to make explicitly rather than by accident.
  cost: { fixedMs: 0.05, perMegapixelMs: 90 },
  support: (params) => gaussianBlurSupport(typeof params.radius === "number" ? params.radius : 0),
  bounds: () => "input",
  run(input, params) {
    const radius = typeof params.radius === "number" ? params.radius : 0;
    return gaussianBlurSurface(input, radius);
  },
};

const resize: OperatorImplementation = {
  id: "graphics/resize-cpu",
  operator: "resize",
  version: "1",
  backend: "cpu-exact",
  sampleFormats: ["rgba8", "rgba16f", "rgba32f"],
  colorSpaces: ["srgb", "linear-srgb", "display-p3", "rec2020"],
  expectedError: { metric: "max-abs-channel", value: 0 },
  deterministic: true,
  dataLocality: "local",
  cost: { fixedMs: 0.05, perMegapixelMs: 8 },
  // GLOBAL, and not for want of trying to be cleverer. A resize is a geometric remap: the input region
  // an output tile needs is the tile scaled by the ratio, which is bounded — but the ratio comes from
  // `params.width` against an input extent the plan analysis does not have, so the honest declaration
  // is that the whole input is required. The runtime then evaluates this subtree whole and crops,
  // which is correct and merely not a saving.
  support: () => "global",
  run(input, params) {
    const width = typeof params.width === "number" ? params.width : input.descriptor.extent.width;
    const height = typeof params.height === "number" ? params.height : input.descriptor.extent.height;
    const filter = (typeof params.filter === "string" ? params.filter : "bilinear") as ResampleFilter;
    return resampleSurface(input, width, height, filter);
  },
};

const sharpen: OperatorImplementation = {
  id: "graphics/sharpen-unsharp",
  operator: "sharpen",
  version: "1",
  backend: "cpu-approximate",
  sampleFormats: ["rgba16f", "rgba32f"],
  colorSpaces: ["srgb", "linear-srgb"],
  // Uncalibrated on purpose: "how sharp is sharp" has no reference implementation to measure against,
  // and claiming a bound nobody measured is exactly what `null` exists to prevent.
  expectedError: null,
  deterministic: true,
  dataLocality: "local",
  // Unsharp masking subtracts a blur, so it reaches exactly as far as that blur does.
  support: (params) => blurSupport(typeof params.radius === "number" ? params.radius : 1, 3),
  // `a + (a - blur(a)) * amount`: past `input + support` both terms are the input, so the output is
  // the input.
  bounds: () => "input",
  run(input, params) {
    const amount = typeof params.amount === "number" ? params.amount : 1;
    const radius = typeof params.radius === "number" ? params.radius : 1;
    const blurred = blurSurface(input, radius, 3);
    const out = cloneSurface(input);
    const a: Sample = [0, 0, 0, 0];
    const b: Sample = [0, 0, 0, 0];
    const { width, height } = out.descriptor.extent;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        getSample(input, x, y, a);
        getSample(blurred, x, y, b);
        setSample(out, x, y, [
          a[0] + (a[0] - b[0]) * amount,
          a[1] + (a[1] - b[1]) * amount,
          a[2] + (a[2] - b[2]) * amount,
          a[3],
        ]);
      }
    return out;
  },
};

/**
 * `matting` from luminance — a LEVEL-0 implementation, and it says so.
 *
 * It is here because a level-0 fallback that names its own upgrade path is more useful than an
 * operator with no implementation at all: a caller gets something, the report says what it got, and
 * the interventional upgrade (a learned matte) registers beside it without the document changing.
 */
const luminanceMatte: OperatorImplementation = {
  id: "graphics/matting-luma",
  operator: "matting",
  version: "1",
  backend: "cpu-approximate",
  sampleFormats: ["rgba16f", "rgba32f"],
  colorSpaces: ["srgb"],
  expectedError: null,
  deterministic: true,
  dataLocality: "local",
  // Luminance of the pixel itself and nothing else.
  support: () => 0,
  // NO `bounds`, and the omission is a decision. A matte is written for EVERY pixel — `[v, v, v, 1]` —
  // so a fully transparent pixel outside the input's footprint comes back opaque black. "Wherever my
  // input has content" would be false, and it is exactly the kind of false that shows up only at a
  // tile boundary. The default, `"global"`, is the honest answer.
  run(input) {
    const out = cloneSurface(input);
    const c: Sample = [0, 0, 0, 0];
    const { width, height } = out.descriptor.extent;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        getSample(input, x, y, c);
        const v = luma(c[0], c[1], c[2]);
        setSample(out, x, y, [v, v, v, 1]);
      }
    return out;
  },
};

/** The core operator catalog with its built-in local implementations. */
export function builtinOperators(): OperatorRegistry {
  const registry = defineCoreOperators(new OperatorRegistry());
  registry.register(boxBlur);
  registry.register(gaussianBlur);
  registry.register(resize);
  registry.register(sharpen);
  registry.register(luminanceMatte);
  return registry;
}

/**
 * The resolver a runtime needs, over an operator registry.
 *
 * A MATERIALIZED result short-circuits before this is ever called (see `executePlan`) — an authored
 * generative operation must not be re-run when a document is reopened.
 */
/**
 * The render-time operator resolver: ONE decision, used for both the cache key and the execution.
 *
 * It replaces a pair — "which would you choose" for the key, "now choose and run" during the render —
 * that asked the same question twice and was free to answer differently each time. A key naming an
 * implementation other than the one that made the pixels is worse than no key.
 *
 * It also enforces the rule a render must not be able to break: an operator whose result cannot be
 * re-derived is REFUSED. `executePlan` therefore has no path that reaches a model, whatever a
 * document or a resolver asks for. Materialization is an authoring act (`operators/generative.ts`),
 * and this is the render side reading its result.
 */
export function operatorResolver(
  registry: OperatorRegistry,
): NonNullable<import("../2d/runtime.js").ResourceResolver["resolveOperator"]> {
  return (operator, params, descriptor, policy) => {
    const def = registry.operator(operator);
    if (!def) {
      return { kind: "refuse", code: "operator-undefined", detail: `"${operator}" is not a defined operator` };
    }
    if (def.requiresMaterialization) {
      return {
        kind: "refuse",
        code: "generative-not-pinned",
        detail:
          `"${operator}" cannot be re-derived, so a render may not produce it. It has no materialized ` +
          `result, and generating one is an authoring act — see operators/generative.ts.`,
      };
    }

    // Selection probes with the REAL params and the REAL input descriptor, because that is what
    // selection depends on. The old identity probe passed empty params and a 1x1 surface, so an
    // implementation chosen by parameter range or by sample format was reported wrong before the
    // render and then chosen correctly during it — a key that disagreed with its own pixels.
    //
    // The descriptor goes in DIRECTLY now. It used to be materialized into a surface first, which
    // allocated the document's whole extent to ask a question about its metadata: 16 MB per operator
    // per tile on a 2048x2048 Paint document, 87% of a tiled render's cost.
    const { implementation, rejected } = registry.select(operator, params, descriptor, policy);
    if (!implementation) {
      return {
        kind: "refuse",
        code: "operator-unavailable",
        detail: `no implementation of "${operator}" is usable: ${rejected.map((r) => `${r.id} (${r.reason})`).join("; ")}`,
      };
    }
    return {
      kind: "execute-derived",
      identity: `${implementation.id}@${implementation.version}#${implementation.artifactDigest ?? "no-artifact"}`,
      implementation: implementation.id,
      deterministic: implementation.deterministic,
      support: implementation.support(params),
      // Absent means "global" at the far end. Passing the implementation's answer through unchanged
      // keeps the ONE-DECISION rule: the rect the key is pruned with is the rect the implementation
      // itself declared, asked with the same params the run will use.
      bounds: implementation.bounds?.(params) ?? "global",
      run: (input, context) => implementation.run(input, params, context) as Surface2D,
    };
  };
}

/** The operator half of a resolver over a catalog. One entry point now, not two. */
export function operatorResolvers(
  registry: OperatorRegistry,
): Pick<import("../2d/runtime.js").ResourceResolver, "resolveOperator"> {
  return { resolveOperator: operatorResolver(registry) };
}
