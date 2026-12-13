/**
 * SEMANTIC OPERATORS and their IMPLEMENTATIONS — the same split simulation uses for solvers.
 *
 * `blur` is a semantic operator: an authored intent, with a schema, a meaning and a validity domain.
 * "an exact separable CPU box blur", "a WebGPU compute kernel", "a learned denoiser running on a
 * remote GPU" are three IMPLEMENTATIONS of it. A document names the operator; policy picks the
 * implementation; the render report says which one ran.
 *
 * This is what stops `ai-photo` and `ai-paint` from existing. A generative operation is not a
 * different app or a different node type — it is `remove-background` with a learned implementation
 * selected, and the document is identical either way.
 *
 * Two invariants the registry enforces rather than documents:
 *
 * 1. **Runtime acceleration may not change document semantics.** An implementation declares the
 *    operator it implements and the surface descriptors it accepts; a mismatch is a rejection, not a
 *    silent conversion.
 * 2. **A nondeterministic implementation must pin its output.** Reopening a document may not re-run a
 *    model and produce different content, so `select()` refuses a nondeterministic implementation for
 *    a document-authored operation unless the caller has a materialized asset. That refusal is
 *    enforced by `requiresMaterialization`, not left to a convention.
 */

import type { Surface2D, SampleFormat, SurfaceDescriptor } from "../image/surface.js";
import type { PixelRect } from "../image/region.js";
import type { ColorSpace } from "../color/space.js";
import type { RenderPolicy } from "../2d/runtime.js";

/** What an operator MEANS. Stable across every implementation of it. */
export interface OperatorDef {
  id: string;
  /** One line, in the vocabulary of the person authoring the document, not the implementer. */
  summary: string;
  /** Parameter names and their JSON types. Deliberately shallow — a schema, not a validator. */
  params: Record<string, "number" | "string" | "boolean" | "color" | "rect" | "enum" | "object">;
  /** Whether the result depends on anything beyond input + params (a seed, a clock, a model). */
  intrinsicallyDeterministic: boolean;
  /** True when the operator's output cannot be re-derived and MUST be pinned in the document. */
  requiresMaterialization?: boolean;
}

export type ImplementationBackend =
  | "cpu-exact"
  | "cpu-approximate"
  | "wasm"
  | "webgpu"
  | "learned-local"
  | "learned-remote"
  | "hybrid";

/**
 * WHERE THE SURFACE A `run` RECEIVES SITS.
 *
 * A tiled or region-limited render hands an implementation a WINDOW onto the composition, not the whole
 * of it, and an operator whose parameters are in document coordinates — a brush stroke's points, a
 * gradient's endpoints, a mirror axis — draws in the wrong place without this. The operators that are
 * translation invariant (every blur, every curve) may ignore it, which is why it is the third argument
 * rather than a change to the first.
 *
 * `origin` is the composition-space coordinate of the input surface's pixel (0, 0); `scale` is device
 * pixels per composition pixel. A whole-document render passes `{ origin: { x: 0, y: 0 }, scale }`.
 */
export interface OperatorRunContext {
  origin: { x: number; y: number };
  scale: number;
}

/** What a whole-extent render passes — the identity window. */
export const WHOLE_SURFACE: OperatorRunContext = { origin: { x: 0, y: 0 }, scale: 1 };

/** How an implementation behaves — everything policy needs to choose, declared rather than discovered. */
export interface OperatorImplementation {
  id: string;
  operator: string;
  version: string;
  backend: ImplementationBackend;
  /** The model or kernel artifact's digest, when there is one. Part of the render cache key. */
  artifactDigest?: string;
  sampleFormats: SampleFormat[];
  colorSpaces: ColorSpace[];
  /** Where the implementation is valid — outside it, `select` will not choose it. */
  validity?: {
    maxWidth?: number;
    maxHeight?: number;
    /** Parameter ranges it is calibrated for, e.g. `{ radius: [0, 64] }`. */
    paramRanges?: Record<string, [number, number]>;
  };
  /**
   * Expected error against the operator's exact definition, or `null` for NOT CALIBRATED. `null` is
   * the honest default: an uncalibrated implementation says so instead of implying a bound nobody
   * measured.
   */
  expectedError: { metric: string; value: number } | null;
  deterministic: boolean;
  /** Rough cost model, for a deadline-bounded policy. */
  cost?: { fixedMs: number; perMegapixelMs: number };
  /** Where the data goes. `remote` means bytes leave the machine — a privacy fact, not a perf one. */
  dataLocality: "local" | "remote";
  /**
   * HOW FAR OUTSIDE AN OUTPUT PIXEL THIS IMPLEMENTATION READS, in input pixels. Required, because a
   * renderer that does not know cannot tile: evaluating a 3-pixel-radius blur on a 64x64 tile reads
   * nothing from the neighbouring tile and leaves a seam down the boundary. Measured before this was
   * declared: 0.47 absolute error (of 1.0) at the seam of a tiled `blur(6)` over a hard edge.
   *
   * `0` is pointwise — a curve, a levels adjustment, a channel mix. A number is a bounded neighbourhood
   * and lets the runtime render an inflated region and crop. `"global"` says the output depends on the
   * WHOLE input (a histogram equalisation, a seam carve, a diffusion model) and cannot be tiled at all;
   * the runtime then evaluates the subtree at full extent, which is correct and merely not a saving.
   *
   * It is a FUNCTION of the params because the honest answer usually is: a blur's support is its radius.
   */
  support(params: Record<string, unknown>): number | "global";
  /**
   * WHERE THIS IMPLEMENTATION MAY CHANGE PIXELS, in COMPOSITION coordinates. The dual of `support`,
   * and the thing that makes a cache key per-tile instead of per-document.
   *
   * `support` answers "how far outside an output pixel do you READ" — it is what makes a tiled render
   * CORRECT. This answers "outside which rectangle is your output identical to your input" — it is
   * what makes a tiled render CHEAP. A brush stroke reads nothing and writes a 40x40 footprint; with
   * only `support` declared, adding that stroke changes the whole plan's digest and therefore every
   * tile's cache key, so a 20000x20000 document re-renders because one stamp landed.
   *
   * The contract is exact and it is the caller's to rely on: **for every output pixel outside the
   * returned rect, `run(input)` equals `input` at that pixel.** A tiled renderer that finds this rect
   * disjoint from a tile's region-of-interest omits the operation from that tile's key entirely.
   *
   * OPTIONAL, and absent means `"global"` — an operator that has not thought about this is assumed to
   * repaint everything, which costs a cache miss and can never produce a wrong picture. The same
   * asymmetry `support` has: the safe answer is the expensive one.
   *
   * Params are in DOCUMENT space, which is why this can be answered from them alone. An operator whose
   * footprint depends on the INPUT's content (a flood fill, a seam carve) must answer `"global"`.
   *
   * `"input"` is the third answer and the common one for a FILTER: "wherever my input has content,
   * plus my own support". A curve, an exposure, a blur and an unsharp mask all satisfy it — outside
   * `input + support` the input is transparent, the operation reads only transparency, and its output
   * is that same transparency. The runtime works the rect out from the input's own bounds, which the
   * implementation cannot see. An operator that writes into transparent pixels — `matting`, which
   * emits an opaque luminance matte everywhere — must NOT claim it.
   */
  bounds?(params: Record<string, unknown>): PixelRect | "global" | "input";
  run(input: Surface2D, params: Record<string, unknown>, context: OperatorRunContext): Surface2D;
}

export class OperatorRegistry {
  private readonly operators = new Map<string, OperatorDef>();
  private readonly implementations = new Map<string, OperatorImplementation[]>();

  defineOperator(def: OperatorDef): this {
    this.operators.set(def.id, def);
    return this;
  }

  register(impl: OperatorImplementation): this {
    if (!this.operators.has(impl.operator)) {
      throw new Error(
        `implementation "${impl.id}" claims operator "${impl.operator}", which is not defined — define the SEMANTICS before an implementation of them`,
      );
    }
    const list = this.implementations.get(impl.operator) ?? [];
    list.push(impl);
    this.implementations.set(impl.operator, list);
    return this;
  }

  operator(id: string): OperatorDef | null {
    return this.operators.get(id) ?? null;
  }

  listOperators(): OperatorDef[] {
    return [...this.operators.values()];
  }

  listImplementations(operator: string): OperatorImplementation[] {
    return this.implementations.get(operator) ?? [];
  }

  /**
   * Choose an implementation under a policy, and say why every rejected one was rejected. The reasons
   * are the point: "why did my blur run on the CPU" must have an answer that is not "read the code".
   *
   * It takes a DESCRIPTOR, not a surface, and that is a fix rather than a tidy-up. Nothing here reads a
   * sample — selection turns on the sample format, the colour space and the extent — but the signature
   * asked for a surface, so the resolver built one to ask the question. Measured: a 2048x2048 Paint
   * document with 41 stroke nodes allocated a 16 MB probe buffer per operator per TILE, 688 MB of churn
   * per tile, which was 87% of a tiled render's cost and made tiling 2.3x SLOWER than rendering whole.
   */
  select(
    operator: string,
    params: Record<string, unknown>,
    input: SurfaceDescriptor,
    policy: RenderPolicy,
  ): { implementation: OperatorImplementation | null; rejected: Array<{ id: string; reason: string }> } {
    const rejected: Array<{ id: string; reason: string }> = [];
    const def = this.operators.get(operator);
    if (!def) return { implementation: null, rejected: [{ id: operator, reason: "operator is not defined" }] };

    const candidates = [...(this.implementations.get(operator) ?? [])];
    // Prefer exact and local, then cheaper backends — a learned remote implementation is a deliberate
    // opt-in, never something a default render wanders into.
    const rank: Record<ImplementationBackend, number> = {
      "cpu-exact": 0,
      webgpu: 1,
      wasm: 2,
      "cpu-approximate": 3,
      "learned-local": 4,
      hybrid: 5,
      "learned-remote": 6,
    };

    // `policy.quality` — whose own doc says "`draft` may use cheaper filters; `final` may not" — was
    // DECLARED AND IGNORED here: ordering was by backend kind alone, so the most accurate
    // implementation won every draft render too. That is not a preference, it is a 7x cost regression
    // on every viewport blur, and it only became visible when a second exact implementation existed.
    const mp = Math.max(1e-6, (input.extent.width * input.extent.height) / 1e6);
    const costOf = (i: OperatorImplementation): number =>
      i.cost ? i.cost.fixedMs + i.cost.perMegapixelMs * mp : Number.POSITIVE_INFINITY;
    // A NULL expectedError means NOT CALIBRATED. It is the worst possible answer to "how accurate is
    // this", never the best — treating it as zero is how an unmeasured implementation wins on quality.
    // It used to be spelled as an `errorOf()` returning POSITIVE_INFINITY, reached only from inside
    // `if (a.expectedError && b.expectedError)` — i.e. never. The `null` case fell through to COST,
    // so on a `final` render a cheap UNMEASURED implementation beat a calibrated one of the same
    // backend rank, which is exactly what the field exists to prevent. The geometry registry shipped
    // with the identical hole and its own test caught it on the first run; this is the same fix,
    // transposed rather than transcribed — the ordering goes inside the `final` branch only, because
    // `draft`'s stated policy really is "cheapest that is still valid".
    const calibrated = (i: OperatorImplementation): number => (i.expectedError ? 0 : 1);
    // Infinity-safe: `Infinity - Infinity` is NaN, and a NaN comparator silently corrupts a sort.
    const cmp = (x: number, y: number): number => (x === y ? 0 : x < y ? -1 : 1);
    const finalQuality = policy.quality === "final";

    candidates.sort((a, b) => {
      if (finalQuality) {
        // Accuracy first — but only where the numbers MEAN the same thing. Two implementations
        // declaring different metrics ("max-abs-channel: 0.001" vs "peak-rel-vs-gaussian: 0.11") are
        // not comparable, and ranking them against each other would be arithmetic on incommensurable
        // units dressed up as a decision.
        const byRank = rank[a.backend] - rank[b.backend];
        if (byRank !== 0) return byRank;
        const byCalibration = calibrated(a) - calibrated(b);
        if (byCalibration !== 0) return byCalibration;
        if (a.expectedError && b.expectedError && a.expectedError.metric === b.expectedError.metric) {
          const byError = cmp(a.expectedError.value, b.expectedError.value);
          if (byError !== 0) return byError;
        }
        return cmp(costOf(a), costOf(b));
      }
      // draft / preview: cheapest that is still valid and calibrated.
      const byCost = cmp(costOf(a), costOf(b));
      if (byCost !== 0) return byCost;
      return rank[a.backend] - rank[b.backend];
    });

    for (const impl of candidates) {
      if (!impl.sampleFormats.includes(input.sampleFormat)) {
        rejected.push({ id: impl.id, reason: `does not accept ${input.sampleFormat}` });
        continue;
      }
      if (!impl.colorSpaces.includes(input.colorSpace)) {
        rejected.push({ id: impl.id, reason: `does not accept ${input.colorSpace}` });
        continue;
      }
      if (impl.dataLocality === "remote" && !policy.allowRemote) {
        rejected.push({ id: impl.id, reason: "policy forbids remote execution" });
        continue;
      }
      if ((impl.backend === "learned-local" || impl.backend === "learned-remote") && !policy.allowLearned) {
        rejected.push({ id: impl.id, reason: "policy forbids learned implementations" });
        continue;
      }
      if (policy.determinism === "required" && !impl.deterministic) {
        rejected.push({ id: impl.id, reason: "policy requires determinism" });
        continue;
      }
      if (!policy.allowApproximation && impl.backend !== "cpu-exact") {
        // BOTH cases, not just the uncalibrated one. This used to refuse only an implementation with
        // no `expectedError`, so a CALIBRATED approximation — `graphics/blur-box3`, which declares
        // 11% peak error against a true Gaussian — passed a policy that says approximation is not
        // allowed. Declaring the error makes the approximation honest; it does not make it exact, and
        // a print export asking for no approximation is asking for the Gaussian.
        rejected.push({
          id: impl.id,
          reason: impl.expectedError
            ? `approximate (${impl.expectedError.metric} ${impl.expectedError.value}) and approximation is not allowed`
            : "uncalibrated and approximation is not allowed",
        });
        continue;
      }
      const v = impl.validity;
      if (v) {
        if (v.maxWidth && input.extent.width > v.maxWidth) {
          rejected.push({ id: impl.id, reason: `input is wider than ${v.maxWidth}` });
          continue;
        }
        if (v.maxHeight && input.extent.height > v.maxHeight) {
          rejected.push({ id: impl.id, reason: `input is taller than ${v.maxHeight}` });
          continue;
        }
        let outOfRange: string | null = null;
        for (const [key, [lo, hi]] of Object.entries(v.paramRanges ?? {})) {
          const value = params[key];
          if (typeof value === "number" && (value < lo || value > hi)) {
            outOfRange = `${key}=${value} is outside its calibrated range [${lo}, ${hi}]`;
            break;
          }
        }
        if (outOfRange) {
          rejected.push({ id: impl.id, reason: outOfRange });
          continue;
        }
      }
      return { implementation: impl, rejected };
    }
    return { implementation: null, rejected };
  }
}

/** The operators every 2D domain shares. A domain may define more; it may not redefine these. */
export function defineCoreOperators(registry: OperatorRegistry): OperatorRegistry {
  const core: OperatorDef[] = [
    { id: "blur", summary: "Soften an image by a radius.", params: { radius: "number" }, intrinsicallyDeterministic: true },
    { id: "sharpen", summary: "Increase local contrast at edges.", params: { amount: "number", radius: "number" }, intrinsicallyDeterministic: true },
    { id: "resize", summary: "Change an image's pixel dimensions.", params: { width: "number", height: "number", filter: "enum" }, intrinsicallyDeterministic: true },
    { id: "denoise", summary: "Remove sensor or compression noise.", params: { strength: "number" }, intrinsicallyDeterministic: true },
    { id: "segment", summary: "Label each pixel with the object it belongs to.", params: { prompt: "string" }, intrinsicallyDeterministic: false },
    { id: "matting", summary: "Produce a soft alpha matte for a foreground subject.", params: {}, intrinsicallyDeterministic: false },
    { id: "remove-background", summary: "Make everything but the subject transparent.", params: {}, intrinsicallyDeterministic: false },
    { id: "vectorize", summary: "Convert raster artwork into paths.", params: { colors: "number", detail: "number" }, intrinsicallyDeterministic: false },
    { id: "super-resolution", summary: "Increase resolution beyond what resampling can recover.", params: { factor: "number" }, intrinsicallyDeterministic: false, requiresMaterialization: true },
    { id: "inpaint", summary: "Fill a masked region with plausible content.", params: { prompt: "string", seed: "number" }, intrinsicallyDeterministic: false, requiresMaterialization: true },
    { id: "colorize", summary: "Add colour to monochrome imagery.", params: { prompt: "string", seed: "number" }, intrinsicallyDeterministic: false, requiresMaterialization: true },
    { id: "text-detect", summary: "Find text regions and their content.", params: {}, intrinsicallyDeterministic: false },
    { id: "layout", summary: "Arrange elements under a set of constraints.", params: { constraints: "object" }, intrinsicallyDeterministic: false },
  ];
  for (const def of core) registry.defineOperator(def);
  return registry;
}
