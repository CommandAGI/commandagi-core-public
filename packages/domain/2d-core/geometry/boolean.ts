/**
 * `boolean` — 2D → 2D. DECLARED HERE; SOLVED ELSEWHERE. The catalog says MOVE and MOVE is wrong.
 *
 * `GEOMETRY_2D_OPS.md` marks `boolean` a MOVE on the argument that it is "implemented three times
 * today" and is "the single clearest case for the registry". The COUNT is right and the conclusion
 * does not survive looking at the three:
 *
 *   packages/applets/draw/src/graph/ops.ts:536-570      NOT a vector boolean. `union` composites RASTERS;
 *                                               `subtract`/`intersect` combine per-pixel ALPHA MASKS.
 *                                               Its own docblock says "raster result, honestly".
 *   packages/applets/eda/src/lib/core/clipper.ts    the ONLY real polygon boolean in the tree — 35 lines
 *                                               over `clipper-lib`, integer nm coordinates, the
 *                                               algorithm KiCad uses.
 *   app-3d-design sketches                      none. `BooleanMode` is a SOLID feature mode executed
 *                                               by OCCT — a different operator entirely.
 *
 * So there is exactly ONE 2D polygon boolean and it is an adapter over a third-party library. Moving
 * Draw's version down would move a raster compositor into a geometry registry; moving EDA's down would
 * give `packages/domain/2d-core` a second runtime dependency, and its one-dependency property is what lets
 * ONE build run in the browser, in the api Worker under its 10 MiB gzip ceiling, in a Lambda and in
 * the agent tools. Portability is a stated CONSTRAINT on this catalog, not a happy accident.
 *
 * Hence CLASS C: the declaration is data and lives in the substrate; the solve is a pluggable
 * implementation behind the resolver. That is what Family 6 already does for PlaneGCS, so it needs no
 * new mechanism — and it is the same reason 2D ops must not become kernel artifacts. 3D pays that cost
 * deliberately (`evaluate` is a no-op because geometry is a kernel artifact); keeping 2D ops pure
 * op-graph VALUES is precisely what makes placement a policy instead of an architecture.
 *
 * With no adapter registered, evaluating `boolean` REFUSES, naming what is missing. It does not fall
 * back to a raster composite, and it does not return one of its operands.
 *
 * ── WHERE THE ADAPTER LIVES (2026-09-11) ───────────────────────────────────────────────────────────
 *
 * `packages/kernels/polygon-core` — `registerClipperKernel(registry)` registers this operator's
 * implementation (plus `inset`/`outset` and the class-C `offset`) over `clipper-lib`. It is a shared
 * package rather than a file in app-eda because more than one domain evaluates a polygon boolean, and
 * an applet importing another applet for a geometry kernel is the layering REPO_LAYOUT.md forbids.
 * app-eda's `lib/core/clipper.ts` evaluates its union/intersect/difference THROUGH this operator, so
 * there is one boolean path in the tree, not a registered one beside a direct one.
 */

import type { Ring } from "./values.js";
import { type GeometryValue, regionValue } from "./values.js";
import { type GeometryImplementation, type GeometryOperatorDef, refuse } from "./index.js";

export type BooleanOp = "union" | "difference" | "intersect" | "xor";

export const booleanOperator: GeometryOperatorDef = {
  id: "boolean",
  summary: "Combine two regions by union, difference, intersection or exclusive-or.",
  consumes: "2D",
  produces: "2D",
  params: { op: "enum", clip: "object" },
  intrinsicallyDeterministic: true,
  kernel:
    "an injected polygon-boolean kernel — register externalBooleanImplementation(<a PolygonBooleanAdapter>), e.g. @commandagi/polygon-core's registerClipperKernel",
};

/** What an external polygon-boolean kernel must provide. A plain object; nothing here imports one. */
export interface PolygonBooleanAdapter {
  id: string;
  version: string;
  /** What it needs that graphics does not carry, e.g. `["clipper-lib"]`. Must be non-empty. */
  requires: readonly string[];
  union(subject: readonly Ring[], clip: readonly Ring[]): Ring[];
  difference(subject: readonly Ring[], clip: readonly Ring[]): Ring[];
  intersect(subject: readonly Ring[], clip: readonly Ring[]): Ring[];
  /** Optional: a kernel without XOR says so, and `boolean` with `op: "xor"` refuses rather than
   *  being emulated as `(A∪B) − (A∩B)` behind the caller's back with different degeneracy handling. */
  xor?(subject: readonly Ring[], clip: readonly Ring[]): Ring[];
}

export function externalBooleanImplementation(adapter: PolygonBooleanAdapter): GeometryImplementation {
  return {
    id: adapter.id,
    operator: "boolean",
    version: adapter.version,
    class: "C",
    requires: adapter.requires,
    deterministic: true,
    dataLocality: "local",
    // NOT CALIBRATED. An integer-coordinate clipper quantises its input, and nobody here has measured
    // by how much for this adapter.
    expectedError: null,
    cost: { fixedMs: 1, perVertexMs: 0.05 },
    run(input, params) {
      if (input.dim !== "2D") return refuse("wrong-rung", `boolean consumes a 2D region, got ${input.dim}`);
      const op = params.op;
      if (op !== "union" && op !== "difference" && op !== "intersect" && op !== "xor") {
        return refuse("invalid-parameter", `boolean.op must be union, difference, intersect or xor, got ${String(op)}`);
      }
      // ABSENT and EMPTY are different answers. An absent `clip` on a binary op is a caller that
      // forgot an operand, and is refused. An EMPTY region is a real operand with a well-defined
      // result (A − ∅ = A, A ∩ ∅ = ∅, A ⊕ ∅ = A), and refusing it made every caller special-case
      // "nothing to subtract" before calling — which is how a second boolean path starts.
      const clipParam = params.clip;
      let clip: readonly Ring[] = [];
      if (clipParam !== undefined) {
        const rings = (clipParam as { rings?: unknown } | null)?.rings;
        if (!clipParam || typeof clipParam !== "object" || !Array.isArray(rings)) {
          return refuse("invalid-parameter", `boolean.clip must be a region ({ rings: Ring[] }), got ${JSON.stringify(clipParam)}`);
        }
        clip = rings as Ring[];
      } else if (op !== "union") {
        return refuse("missing-clip", `boolean.${op} needs a clip region; none was supplied`);
      }
      if (op === "xor" && !adapter.xor) {
        return refuse(
          "kernel-cannot-do-this-op",
          `${adapter.id} does not implement xor. Emulating it as (A∪B)−(A∩B) would handle degeneracies differently from the kernel's own answer, so it is refused rather than approximated.`,
        );
      }
      const subject = input.region.rings;
      const rings =
        op === "union"
          ? adapter.union(subject, clip)
          : op === "difference"
            ? adapter.difference(subject, clip)
            : op === "intersect"
              ? adapter.intersect(subject, clip)
              : adapter.xor!(subject, clip);
      return { kind: "value", value: regionValue({ rings }) as GeometryValue };
    },
  };
}
