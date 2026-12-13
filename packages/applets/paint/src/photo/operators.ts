/**
 * PHOTO'S OPERATOR IMPLEMENTATIONS.
 *
 * An adjustment and a filter are not new NODE KINDS in the graphics runtime — that would be the
 * "generic compositor as a callback-filled switch over app node types" this refactor exists to avoid.
 * They are IMPLEMENTATIONS of semantic operators, registered in an `OperatorRegistry`, selected by
 * policy, and reported by name in every render report.
 *
 * Two of them are worth pointing at:
 *
 * - `blur` already has a core meaning, and graphics ships a three-box-pass implementation of it. Photo
 *   registers a SECOND implementation — a true separable Gaussian — because the ~3% deviation of the
 *   box approximation shows as faint ringing on a high-contrast photographic edge. Same operator, two
 *   implementations, one calibrated and one not, and `select()` prefers the exact one.
 * - `photo.adjust` and `photo.filter` are Photo's own operators. A domain may DEFINE operators; it may
 *   not redefine the core ones.
 */

import { OperatorRegistry, type OperatorImplementation } from "@commandagi/2d-core/operators";
import { builtinOperators } from "@commandagi/2d-core/operators/builtin";
import { cloneSurface, type Surface2D } from "@commandagi/2d-core/image";
import { applyAdjustment, developReach, type Adjustment } from "./adjust";
import { applyFilter, filterSupport, type Filter } from "./filters";

/** The operator id an adjustment layer compiles to. */
export const PHOTO_ADJUST_OPERATOR = "photo.adjust";
/** The operator id a filter node compiles to. */
export const PHOTO_FILTER_OPERATOR = "photo.filter";

const photoAdjust: OperatorImplementation = {
  id: "photo/adjust-cpu",
  operator: PHOTO_ADJUST_OPERATOR,
  version: "1",
  backend: "cpu-exact",
  sampleFormats: ["rgba32f"],
  colorSpaces: ["srgb"],
  expectedError: { metric: "max-abs-channel", value: 0 },
  deterministic: true,
  dataLocality: "local",
  // Every adjustment but a develop's Texture and Clarity is a per-pixel LUT or a per-pixel function of that pixel's
  // own colour, so a window of the input produces exactly the window of the output. Texture and Clarity read a
  // neighbourhood; their reach is declared so a tiled render inflates by it and crops back.
  support: (params) => {
    const a = params.adjustment as Adjustment | undefined;
    const extent = params.extent as { width: number; height: number } | undefined;
    return a?.type === "develop" && extent ? developReach(a, extent) : 0;
  },
  // An adjustment changes COLOUR, not coverage: `applyAdjustment` skips every sample whose alpha is
  // zero and never writes alpha at all. So outside its input's own footprint the output is the input,
  // which is what `"input"` claims — and it is what makes retuning a curve on a placed layer cost the
  // tiles that layer covers rather than the whole document.
  bounds: () => "input",
  // A develop's vignette and grain depend on where a pixel sits in the document, so it takes the window.
  run(input: Surface2D, params: Record<string, unknown>, context): Surface2D {
    const adjustment = params.adjustment as Adjustment | undefined;
    if (!adjustment) return input;
    const out = cloneSurface(input);
    const extent = params.extent as { width: number; height: number } | undefined;
    applyAdjustment(out, adjustment, extent ? { origin: context.origin, scale: context.scale, extent } : undefined);
    return out;
  },
};

const photoFilter: OperatorImplementation = {
  id: "photo/filter-cpu",
  operator: PHOTO_FILTER_OPERATOR,
  version: "1",
  backend: "cpu-exact",
  sampleFormats: ["rgba32f"],
  colorSpaces: ["srgb"],
  expectedError: { metric: "max-abs-channel", value: 0 },
  deterministic: true,
  dataLocality: "local",
  // Asked of the filter itself rather than restated here, so the reach and the kernel cannot drift.
  support: (params) => filterSupport(params.filter as Filter | undefined),
  // Every filter here is transparent-preserving past `input + support`: the blur premultiplies (so a
  // transparent region contributes nothing), unsharp is `a + (a - blur(a)) * amount` (both terms equal
  // out there), and `noise` skips any sample whose alpha is zero.
  bounds: () => "input",
  // `noise` is keyed by DOCUMENT position, so it needs the window; the rest ignore it.
  run(input: Surface2D, params: Record<string, unknown>, context): Surface2D {
    const filter = params.filter as Filter | undefined;
    return filter ? applyFilter(input, filter, context.origin) : input;
  },
};

/** Photo's operator catalog: the core operators plus Photo's own, with CPU implementations. */
export function photoOperators(): OperatorRegistry {
  // `builtinOperators()`, not a bare registry: it brings the substrate's own implementations of the
  // core operators — including BOTH blurs, the cheap three-box one and the true Gaussian this package
  // used to register itself. Starting from `defineCoreOperators` alone would DEFINE `blur` and leave it
  // with nothing to run.
  const registry = builtinOperators();
  registry.defineOperator({
    id: PHOTO_ADJUST_OPERATOR,
    summary: "Apply a non-destructive photographic adjustment (exposure, curves, HSL, ...).",
    params: { adjustment: "object" },
    intrinsicallyDeterministic: true,
  });
  registry.defineOperator({
    id: PHOTO_FILTER_OPERATOR,
    summary: "Apply a photographic filter (gaussian blur, unsharp mask, sharpen, noise).",
    params: { filter: "object" },
    intrinsicallyDeterministic: true,
  });
  registry.register(photoAdjust);
  registry.register(photoFilter);
  // No photo-specific `blur`: the true separable Gaussian this package used to register as
  // `photo/gaussian-blur-cpu` lives in the substrate now (`graphics/blur-gaussian-cpu`), so every
  // editor gets it and `select()` chooses between it and the cheap box passes by policy. Registering
  // a second, identical implementation here would only make the choice ambiguous.
  return registry;
}
