/**
 * THE GEOMETRY OPERATOR REGISTRY — beside the raster one, never folded into it.
 *
 * `packages/domain/2d-core` had an operator registry in which EVERY operator was raster: box blur, gaussian
 * blur, resize, sharpen, luminance matte. Pixels in, pixels out. `2d/geometry.ts` is 844 lines of
 * matrices, rects, paths and stroking — PRIMITIVES, not ops. So the vector geometry OPS were split
 * three ways above the substrate: Draw's node types, app-3d-design's sketch features, app-eda's
 * clipper. That is `six-2d-engines-not-six-apps` one level down, and the registry is justified by
 * three existing implementations rather than by a future need.
 *
 * ── WHY A SECOND REGISTRY AND NOT A DISCRIMINANT ──────────────────────────────────────────────────
 *
 * `OperatorImplementation` is typed around `Surface2D` in and out, with `support()` and `bounds()`
 * answering questions about PIXEL neighbourhoods. A geometry op is curves-in/curves-out and its
 * questions are about DIMENSION and about a solver relationship. One registry with a discriminant is
 * the nine-parallel-maps failure, and folding geometry in to reuse the types is how it starts.
 *
 * What IS shared is the RESOLUTION SHAPE, deliberately and to the letter:
 *   - one definition per operator, and implementations register against it;
 *   - `select(operator, params, input, policy)` chooses by policy and says why each rejection happened;
 *   - `expectedError: null` means NOT CALIBRATED and is the worst answer, never the best;
 *   - nothing admissible is a REFUSAL with a named code — never a nearest fit, never a silent
 *     substitution, never a fallback.
 *
 * ── THE THREE CLASSES ─────────────────────────────────────────────────────────────────────────────
 *
 *   A  pure and cheap        one implementation, runs anywhere, no roundtrip. Most of the catalog.
 *   B  pure and expensive    the SAME implementation; where it runs is a policy, not a fork.
 *   C  not portable          declares what it needs. The client waits or refuses; it does not
 *                            silently fall back, and it does not grow a second implementation.
 *
 * Only C is architectural. `packages/domain/2d-core` has exactly ONE runtime dependency (`fflate`), which is
 * what lets one build run in the browser, the api Worker under its 10 MiB gzip ceiling, a Lambda and
 * the agent tools. Portability is a stated CONSTRAINT on this catalog, not a happy accident — so a
 * class-C implementation is REGISTERED FROM OUTSIDE (app-eda's clipper-lib wrapper is the first) and
 * the substrate never acquires the dependency.
 *
 * `register()` enforces the half of that a comment cannot: a class-C implementation must NAME what it
 * requires, and a class-A/B one must require nothing. "Not portable" is a declaration with content.
 */

import type { Dim, GeometryValue } from "./values.js";

export type GeometryClass = "A" | "B" | "C";

/** What an operator MEANS. Stable across every implementation of it. */
export interface GeometryOperatorDef {
  id: string;
  /** One line, in the vocabulary of the person authoring the document. */
  summary: string;
  /**
   * The rungs it consumes and produces. Law 2 of the catalog, and the reason it is a FIELD: `offset`
   * (1D→2D), `offsetCurve` (1D→1D) and `inset` (2D→2D) are routinely confused, and a registry that
   * cannot state the difference invites all three to be registered under one name.
   */
  consumes: Dim;
  produces: Dim;
  params: Record<string, "number" | "string" | "boolean" | "enum" | "object">;
  intrinsicallyDeterministic: boolean;
  /**
   * For an operator whose only implementations are class C (`boolean`, `inset`, `outset`): WHAT a
   * build must inject before it can be evaluated at all, and through which registration. It is what a
   * refusal says when NOTHING is registered — "no implementation is registered" is true and useless,
   * and the whole point of a class-C refusal is that it names what is missing.
   */
  kernel?: string;
}

/** What `select` knows about the value it is about to be handed. Never the value itself. */
export interface GeometryInputDescriptor {
  dim: Dim;
  vertexCount: number;
  /** 1D only. A closed chain has no ends and therefore no caps. */
  closed?: boolean;
  /** 1D only, and DECIDED (see `chainIsSimple`), never assumed. */
  simple?: boolean;
}

/** What may run at all. The geometry counterpart of `RenderPolicy`, not a reuse of it. */
export interface GeometryPolicy {
  /**
   * Whether a class-C implementation may be chosen. `false` is the honest default for a build that
   * cannot load a kernel: it produces a REFUSAL naming what was missing, rather than a wrong answer
   * from a portable implementation that was never valid for this input.
   */
  allowNonPortable: boolean;
  allowRemote: boolean;
  determinism: "required" | "any";
  /** Wall-clock budget. An implementation whose declared cost model exceeds it is rejected. */
  deadlineMs?: number;
}

export interface GeometryRefusal {
  kind: "refuse";
  /** Named, not narrated — `no-admissible-implementation`, `rule-cannot-satisfy-constraint`, … */
  code: string;
  detail: string;
}

export type GeometryResult = { kind: "value"; value: GeometryValue } | GeometryRefusal;

export const refuse = (code: string, detail: string): GeometryRefusal => ({
  kind: "refuse",
  code,
  detail,
});

export interface GeometryImplementation {
  id: string;
  operator: string;
  version: string;
  class: GeometryClass;
  /**
   * What this implementation needs that `@commandagi/2d-core` does not carry — a WASM kernel, a
   * third-party library, a service. Required to be non-empty for class C and empty for A/B.
   */
  requires: readonly string[];
  deterministic: boolean;
  /** `remote` means the geometry leaves the machine. A privacy fact, not a performance one. */
  dataLocality: "local" | "remote";
  /**
   * Expected error against the operator's exact definition, or `null` for NOT CALIBRATED. `null` is
   * the honest default and it has teeth: it sorts LAST, never first.
   */
  expectedError: { metric: string; value: number } | null;
  validity?: {
    maxVertices?: number;
    /** Rejects a closed input. A cap treatment has no meaning on a loop. */
    requiresOpenChain?: boolean;
    /** Rejects a self-intersecting input — the case only a polygon boolean resolves. */
    requiresSimple?: boolean;
    paramRanges?: Record<string, [number, number]>;
  };
  cost?: { fixedMs: number; perVertexMs: number };
  run(input: GeometryValue, params: Record<string, unknown>): GeometryResult;
  /**
   * INTERACTION PREVIEWS; COMMIT EVALUATES.
   *
   * A drag manipulates already-computed geometry and does NOT re-run the graph. That is why 3D feels
   * smooth today with a server-side OCCT kernel, and it is why where an op runs can stay a policy: if
   * a drag needs a roundtrip, the INTERACTION is wrong, not the placement.
   *
   * Given the previous OUTPUT and the parameter change, return what the drag should show — or `null`
   * for "there is no honest preview of this change". `null` is not a failure: it means the UI shows
   * the last committed geometry until commit, which is strictly better than showing a wrong one.
   */
  preview?(
    previous: GeometryValue,
    from: { input: GeometryValue; params: Record<string, unknown> },
    to: { input: GeometryValue; params: Record<string, unknown> },
  ): GeometryValue | null;
}

export class GeometryOperatorRegistry {
  private readonly operators = new Map<string, GeometryOperatorDef>();
  private readonly implementations = new Map<string, GeometryImplementation[]>();

  defineOperator(def: GeometryOperatorDef): this {
    this.operators.set(def.id, def);
    return this;
  }

  register(impl: GeometryImplementation): this {
    const def = this.operators.get(impl.operator);
    if (!def) {
      throw new Error(
        `implementation "${impl.id}" claims operator "${impl.operator}", which is not defined — define the SEMANTICS before an implementation of them`,
      );
    }
    // "Not portable" must be a declaration with content, and portable must be a claim the registry
    // can hold you to. Without this a class-C implementation registers with `requires: []` and the
    // refusal it is supposed to produce says nothing about what was missing.
    if (impl.class === "C" && impl.requires.length === 0) {
      throw new Error(
        `implementation "${impl.id}" is class C but names nothing in \`requires\` — a refusal that cannot say WHAT is missing is not a refusal`,
      );
    }
    if (impl.class !== "C" && impl.requires.length > 0) {
      throw new Error(
        `implementation "${impl.id}" is class ${impl.class} but requires ${impl.requires.join(", ")} — an implementation with an external requirement is class C`,
      );
    }
    const list = this.implementations.get(impl.operator) ?? [];
    list.push(impl);
    this.implementations.set(impl.operator, list);
    return this;
  }

  operator(id: string): GeometryOperatorDef | null {
    return this.operators.get(id) ?? null;
  }

  listOperators(): GeometryOperatorDef[] {
    return [...this.operators.values()];
  }

  listImplementations(operator: string): GeometryImplementation[] {
    return this.implementations.get(operator) ?? [];
  }

  /**
   * Choose an implementation under a policy, and say why every rejected one was rejected. The reasons
   * are the point: "why did my offset refuse" must have an answer that is not "read the code".
   */
  select(
    operator: string,
    params: Record<string, unknown>,
    input: GeometryInputDescriptor,
    policy: GeometryPolicy,
  ): {
    implementation: GeometryImplementation | null;
    rejected: Array<{ id: string; reason: string }>;
  } {
    const rejected: Array<{ id: string; reason: string }> = [];
    const def = this.operators.get(operator);
    if (!def)
      return {
        implementation: null,
        rejected: [{ id: operator, reason: "operator is not defined" }],
      };
    if (input.dim !== def.consumes) {
      return {
        implementation: null,
        rejected: [
          {
            id: operator,
            reason: `consumes ${def.consumes} and was handed ${input.dim} — the ladder rung is wrong`,
          },
        ],
      };
    }

    const candidates = [...(this.implementations.get(operator) ?? [])];
    // Portable first, then calibrated, then cheap. A class-C implementation is a deliberate opt-in,
    // never something a default evaluation wanders into.
    const rank: Record<GeometryClass, number> = { A: 0, B: 1, C: 2 };
    const costOf = (i: GeometryImplementation): number =>
      i.cost ? i.cost.fixedMs + i.cost.perVertexMs * input.vertexCount : Number.POSITIVE_INFINITY;
    const cmp = (x: number, y: number): number => (x === y ? 0 : x < y ? -1 : 1);
    candidates.sort((a, b) => {
      const byClass = rank[a.class] - rank[b.class];
      if (byClass !== 0) return byClass;
      // A NULL expectedError is NOT CALIBRATED — the WORST answer to "how accurate is this", never
      // the best. So it sorts after every calibrated implementation, and it does so BEFORE cost is
      // consulted: the first version of this comparator only ranked by error when BOTH sides declared
      // one, which made the `null` branch dead code and let a cheap unmeasured implementation win on
      // price. Its own test caught that ("a NULL expectedError sorts LAST") on the first run.
      const calibrated = (i: GeometryImplementation): number => (i.expectedError ? 0 : 1);
      const byCalibration = calibrated(a) - calibrated(b);
      if (byCalibration !== 0) return byCalibration;
      // Only where the numbers MEAN the same thing. Two implementations declaring different metrics
      // are not comparable, and ranking them would be arithmetic on incommensurable units.
      if (a.expectedError && b.expectedError && a.expectedError.metric === b.expectedError.metric) {
        const byError = cmp(a.expectedError.value, b.expectedError.value);
        if (byError !== 0) return byError;
      }
      return cmp(costOf(a), costOf(b));
    });

    for (const impl of candidates) {
      if (impl.class === "C" && !policy.allowNonPortable) {
        rejected.push({
          id: impl.id,
          reason: `is class C (requires ${impl.requires.join(", ")}) and policy forbids non-portable implementations`,
        });
        continue;
      }
      if (impl.dataLocality === "remote" && !policy.allowRemote) {
        rejected.push({ id: impl.id, reason: "policy forbids remote execution" });
        continue;
      }
      if (policy.determinism === "required" && !impl.deterministic) {
        rejected.push({ id: impl.id, reason: "policy requires determinism" });
        continue;
      }
      const v = impl.validity;
      if (v) {
        if (v.maxVertices !== undefined && input.vertexCount > v.maxVertices) {
          rejected.push({
            id: impl.id,
            reason: `input has ${input.vertexCount} vertices, more than ${v.maxVertices}`,
          });
          continue;
        }
        if (v.requiresOpenChain && input.closed) {
          rejected.push({
            id: impl.id,
            reason: "input is a closed chain and this implementation handles open chains only",
          });
          continue;
        }
        if (v.requiresSimple && input.simple === false) {
          rejected.push({
            id: impl.id,
            reason: "input crosses itself, which only a polygon boolean resolves",
          });
          continue;
        }
        if (v.requiresSimple && input.simple === undefined) {
          // "Not decided" is not "fine". A descriptor that never answered the question cannot be used
          // to admit an implementation whose validity depends on the answer.
          rejected.push({
            id: impl.id,
            reason:
              "the input descriptor does not say whether the chain is simple, and this implementation's validity depends on it",
          });
          continue;
        }
        let outOfRange: string | null = null;
        for (const [key, range] of Object.entries(v.paramRanges ?? {})) {
          const value = params[key];
          if (typeof value === "number" && (value < range[0] || value > range[1])) {
            outOfRange = `${key}=${value} is outside its valid range [${range[0]}, ${range[1]}]`;
            break;
          }
        }
        if (outOfRange) {
          rejected.push({ id: impl.id, reason: outOfRange });
          continue;
        }
      }
      if (policy.deadlineMs !== undefined && costOf(impl) > policy.deadlineMs) {
        rejected.push({
          id: impl.id,
          reason: `costs ~${costOf(impl).toFixed(1)}ms, past the ${policy.deadlineMs}ms deadline`,
        });
        continue;
      }
      return { implementation: impl, rejected };
    }
    return { implementation: null, rejected };
  }
}

/**
 * THE ONE ENTRY POINT. Select, then run — and refuse, naming what was rejected and why.
 *
 * There is no path through here that substitutes a different operator, widens a validity window or
 * returns a nearest fit. A caller that gets a `refuse` has an actionable sentence; a caller that got a
 * quiet approximation would have a wrong region and no way to know.
 */
export function evaluateGeometry(
  registry: GeometryOperatorRegistry,
  operator: string,
  params: Record<string, unknown>,
  input: GeometryValue,
  descriptor: GeometryInputDescriptor,
  policy: GeometryPolicy,
): GeometryResult {
  const def = registry.operator(operator);
  if (!def) return refuse("operator-undefined", `"${operator}" is not a defined geometry operator`);
  const { implementation, rejected } = registry.select(operator, params, descriptor, policy);
  if (!implementation) {
    const why = rejected.length
      ? rejected.map((r) => `${r.id}: ${r.reason}`).join("; ")
      : `no implementation is registered for it${def.kernel ? ` — it needs ${def.kernel}` : ""}`;
    return refuse(
      "no-admissible-implementation",
      `"${operator}" has no admissible implementation under this policy — ${why}`,
    );
  }
  const out = implementation.run(input, params);
  if (out.kind === "refuse") return out;
  if (out.value.dim !== def.produces) {
    // Acceleration may not change what a document MEANS. An implementation that returns the wrong
    // rung is a defect in the implementation, and it must not reach the caller as geometry.
    return refuse(
      "implementation-changed-the-rung",
      `"${implementation.id}" returned ${out.value.dim} where "${operator}" produces ${def.produces}`,
    );
  }
  return out;
}

export { arcThroughThreePoints } from "./arc.js";
