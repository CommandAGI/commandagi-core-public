/**
 * GENERATIVE OPERATORS — the rule that reopening a document must not re-run a model.
 *
 * `OperatorDef.requiresMaterialization` has existed since the registry was written, and the docblock
 * above it says the refusal "is enforced by `requiresMaterialization`, not left to a convention". It
 * was read by nothing. A caller could `select()` an `inpaint` implementation and run it, every time,
 * on every open, and get different pixels — which is the exact failure the flag was named for.
 *
 * This module is the enforcement, and the shape of it matters more than the code:
 *
 *   - a generative result is a PINNED RECORD plus an ASSET, not a function call;
 *   - re-evaluating a node that has a pinned record returns the ASSET and does not invoke anything;
 *   - a pinned record whose inputs no longer match is REPORTED as stale, never silently re-run;
 *   - running one in the first place is an explicit act, gated on a policy that says so.
 *
 * The distinction this preserves is the one the whole substrate turns on: acceleration may change how
 * a document is evaluated, and may not change what it means. A learned upscaler is a faster path to a
 * bigger image; a learned inpainter INVENTS content, and that content is now part of the document.
 */

import type { Surface2D } from "../image/surface.js";
import type { RenderPolicy } from "../2d/runtime.js";
import { digest } from "../digest.js";
import type { OperatorImplementation, OperatorRegistry } from "./index.js";

/**
 * What a document stores about one generative operation.
 *
 * Everything here is required to answer "where did these pixels come from" without re-running
 * anything, which is why none of it is optional: an entry missing its `artifactDigest` cannot tell a
 * model swap from a parameter change, and one missing `inputDigest` cannot tell whether it is stale.
 */
export interface GenerativeProvenance {
  /** The SEMANTIC operator, not the implementation — `inpaint`, not a vendor's endpoint name. */
  operator: string;
  /** The implementation that produced it, and its version. */
  implementation: string;
  implementationVersion: string;
  /**
   * The model artifact's identity. A new build of "the same" model must be a different provenance.
   *
   * Scheme-prefixed, because for a hosted vendor endpoint there is often no content digest to be had:
   * `replicate:owner/slug:hex` names an immutable, content-addressed version, while `fal:owner/slug`
   * names an ENDPOINT whose weights the vendor can change without telling us. Both are the best
   * identity available; they are not the same KIND of identity, which is what `artifactImmutable`
   * records — a reader of a stored record must not have to re-derive that from the prefix.
   */
  artifactDigest: string;
  /**
   * True when `artifactDigest` genuinely pins the artifact, false when it names something the vendor
   * can change underneath it.
   *
   * A false here is not a defect to be fixed by inventing a digest; it is the limit of what the
   * provider tells us, recorded. A consumer deciding whether a pinned result can be trusted to be
   * reproducible needs the difference, and a bare string cannot express it.
   */
  artifactImmutable: boolean;
  /** Digest of the input surface's samples. What makes staleness detectable. */
  inputDigest: string;
  /** The parameters as authored, seed included. Digested rather than stored, so a prompt is not
   *  duplicated into every consumer's cache index. */
  paramsDigest: string;
  /** Where the materialized output lives, and what it is. Reopening reads THIS. */
  output: { locator: string; digest: string };
  /** When it was produced. Not part of identity — an audit fact, and the one thing here that is. */
  producedAt: string;
}

/** Resolves a pinned output back to pixels. The caller owns storage; this module owns the rule. */
export type AssetResolver = (output: { locator: string; digest: string }) => Surface2D | null;

/** Invokes a generative implementation and stores its result, returning where it landed. */
export type GenerativeInvoke = (
  implementation: OperatorImplementation,
  input: Surface2D,
  params: Record<string, unknown>,
) => {
  surface: Surface2D;
  output: { locator: string; digest: string };
  /** Whether the implementation's artifact identity actually pins the artifact. Defaults to false —
   *  the conservative answer, since claiming reproducibility that does not hold is the worse error. */
  artifactImmutable?: boolean;
};

export interface GenerativeOutcome {
  surface: Surface2D | null;
  provenance: GenerativeProvenance | null;
  /** True only when a model was actually invoked. A reopen must never see this true. */
  invoked: boolean;
  /** Named, not narrated: `generative-not-pinned`, `generative-stale`, `generative-unresolved`, … */
  degradations: Array<{ code: string; detail: string; severity: string }>;
}

/** The digest of a surface's samples — what makes "the input changed" a decidable question. */
export function surfaceDigest(s: Surface2D): string {
  return digest({
    descriptor: s.descriptor,
    // The samples themselves, as an ordinary array: `digest` hashes structure, and a typed array is
    // not structurally enumerable in the way it needs.
    data: Array.from(s.data as ArrayLike<number>),
  });
}

/** Whether a pinned record still describes THIS input and THESE parameters. */
export function provenanceMatches(
  pinned: GenerativeProvenance,
  input: Surface2D,
  params: Record<string, unknown>,
): boolean {
  return pinned.inputDigest === surfaceDigest(input) && pinned.paramsDigest === digest(params);
}

/**
 * THE DECISION, as a pure function — no invocation, no I/O, no clock.
 *
 * Separating it from the doing is what lets a synchronous local kernel and an asynchronous hosted
 * model obey the SAME rule rather than two implementations of it that drift. It is also the only
 * shape in which the rule is directly testable: "would this reopen call a model" is answerable
 * without a model.
 *
 * The four outcomes, and none of them is "run the model because we happened to be rendering":
 *
 *   `use-pinned`  the asset is returned and nothing is invoked. This is the reopen path, and it is
 *                 the common one. A pinned record whose inputs no longer match still resolves HERE,
 *                 carrying a `generative-stale` note: the document says that is what it contains, and
 *                 re-running is an authoring decision, not a render one.
 *   `refuse`      nothing pinned and this policy does not permit generating; or the asset is gone; or
 *                 no implementation is usable; or the implementation cannot name its artifact. Each
 *                 with a named reason.
 *   `invoke`      an implementation was chosen and the caller may run it. The authoring path.
 */
export type GenerativeDecision =
  | { kind: "use-pinned"; provenance: GenerativeProvenance; degradations: GenerativeOutcome["degradations"] }
  | { kind: "invoke"; implementation: OperatorImplementation }
  | { kind: "refuse"; degradations: GenerativeOutcome["degradations"] };

export function decideGenerative(
  registry: OperatorRegistry,
  operator: string,
  params: Record<string, unknown>,
  input: Surface2D,
  policy: RenderPolicy,
  pinned: GenerativeProvenance | null,
): GenerativeDecision {
  const refuse = (code: string, detail: string, severity = "dropped"): GenerativeDecision => ({
    kind: "refuse",
    degradations: [{ code, detail, severity }],
  });

  const def = registry.operator(operator);
  if (!def) return refuse("operator-undefined", `"${operator}" is not a defined operator`);

  if (pinned) {
    const degradations: GenerativeOutcome["degradations"] = [];
    if (!provenanceMatches(pinned, input, params)) {
      degradations.push({
        code: "generative-stale",
        detail: `the input or parameters changed since ${pinned.implementation} produced ${pinned.output.digest}; the pinned result stands and was NOT regenerated`,
        severity: "info",
      });
    }
    return { kind: "use-pinned", provenance: pinned, degradations };
  }

  if (def.requiresMaterialization && !policy.allowLearned) {
    return refuse(
      "generative-not-pinned",
      `"${operator}" has no materialized result and this policy does not permit generating one`,
    );
  }

  const chosen = registry.select(operator, params, input.descriptor, policy);
  if (!chosen.implementation) {
    return refuse(
      "operator-unavailable",
      `no implementation of "${operator}" is usable: ${chosen.rejected.map((r) => `${r.id} (${r.reason})`).join("; ")}`,
    );
  }
  if (!chosen.implementation.artifactDigest) {
    // Without one there is no way to tell a model swap from a parameter change later, and an
    // unpinnable result is the thing this module exists to prevent.
    return refuse(
      "generative-unpinnable",
      `${chosen.implementation.id} declares no artifactDigest, so its output could not be attributed to a model version`,
    );
  }
  return { kind: "invoke", implementation: chosen.implementation };
}

/** The provenance a completed invocation pins. Shared by both executors so the record cannot differ. */
function pinOf(
  operator: string,
  impl: OperatorImplementation,
  input: Surface2D,
  params: Record<string, unknown>,
  output: { locator: string; digest: string },
  artifactImmutable: boolean,
): GenerativeProvenance {
  return {
    operator,
    implementation: impl.id,
    implementationVersion: impl.version,
    artifactDigest: impl.artifactDigest!,
    artifactImmutable,
    inputDigest: surfaceDigest(input),
    paramsDigest: digest(params),
    output,
    producedAt: new Date().toISOString(),
  };
}

/**
 * Evaluate a generative operator under the materialization rule — SYNCHRONOUS.
 *
 * For a local kernel. A hosted model cannot use this: `OperatorImplementation.run` returns a surface,
 * and a network call does not. Use {@link evaluateGenerativeAsync}, which takes an async `invoke`.
 */
export function evaluateGenerative(
  registry: OperatorRegistry,
  operator: string,
  params: Record<string, unknown>,
  input: Surface2D,
  policy: RenderPolicy,
  pinned: GenerativeProvenance | null,
  resolveAsset: AssetResolver,
  invoke: GenerativeInvoke,
): GenerativeOutcome {
  const decision = decideGenerative(registry, operator, params, input, policy, pinned);
  switch (decision.kind) {
    case "refuse":
      return { surface: null, provenance: null, invoked: false, degradations: decision.degradations };
    case "use-pinned": {
      const asset = resolveAsset(decision.provenance.output);
      if (!asset) {
        return {
          surface: null,
          provenance: decision.provenance,
          invoked: false,
          degradations: [
            ...decision.degradations,
            {
              code: "generative-unresolved",
              detail: `the materialized output ${decision.provenance.output.locator} could not be resolved; nothing is regenerated in its place`,
              severity: "dropped",
            },
          ],
        };
      }
      return {
        surface: asset,
        provenance: decision.provenance,
        invoked: false,
        degradations: decision.degradations,
      };
    }
    case "invoke": {
      const { surface, output, artifactImmutable } = invoke(decision.implementation, input, params);
      return {
        surface,
        provenance: pinOf(operator, decision.implementation, input, params, output, artifactImmutable ?? false),
        invoked: true,
        degradations: [],
      };
    }
  }
}

/**
 * The same rule, for an implementation that cannot be synchronous.
 *
 * A hosted model is submit, poll, fetch. `OperatorImplementation.run` returns a `Surface2D` and there
 * is no honest way for a network round trip to satisfy that signature — so a remote implementation
 * participates in SELECTION, POLICY and PROVENANCE through the registry, and its execution goes
 * through the caller's `invoke`, which is the caller's transport rather than the substrate's. The
 * decision above is shared verbatim, so the two paths cannot drift on when a model may run.
 */
export async function evaluateGenerativeAsync(
  registry: OperatorRegistry,
  operator: string,
  params: Record<string, unknown>,
  input: Surface2D,
  policy: RenderPolicy,
  pinned: GenerativeProvenance | null,
  resolveAsset: (output: { locator: string; digest: string }) => Promise<Surface2D | null> | Surface2D | null,
  invoke: (
    implementation: OperatorImplementation,
    input: Surface2D,
    params: Record<string, unknown>,
  ) => Promise<{ surface: Surface2D; output: { locator: string; digest: string }; artifactImmutable?: boolean }>,
): Promise<GenerativeOutcome> {
  const decision = decideGenerative(registry, operator, params, input, policy, pinned);
  switch (decision.kind) {
    case "refuse":
      return { surface: null, provenance: null, invoked: false, degradations: decision.degradations };
    case "use-pinned": {
      const asset = await resolveAsset(decision.provenance.output);
      if (!asset) {
        return {
          surface: null,
          provenance: decision.provenance,
          invoked: false,
          degradations: [
            ...decision.degradations,
            {
              code: "generative-unresolved",
              detail: `the materialized output ${decision.provenance.output.locator} could not be resolved; nothing is regenerated in its place`,
              severity: "dropped",
            },
          ],
        };
      }
      return { surface: asset, provenance: decision.provenance, invoked: false, degradations: decision.degradations };
    }
    case "invoke": {
      const { surface, output, artifactImmutable } = await invoke(decision.implementation, input, params);
      return {
        surface,
        provenance: pinOf(operator, decision.implementation, input, params, output, artifactImmutable ?? false),
        invoked: true,
        degradations: [],
      };
    }
  }
}

