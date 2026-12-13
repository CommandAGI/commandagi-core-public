/**
 * THE ANGLE RULE IS A PROPERTY OF THE OP, and this is its one writer.
 *
 * > Jacob: "we need to have choice of 45deg, 90deg, any angle when designing board layout."
 *
 * In a traditional PCB editor that choice is a TOOL MODE: it decides what the click-to-click
 * interaction emits, the emitted segments ARE the document, and changing your mind afterwards means
 * deleting the run and drawing it again. Here `rule` is a parameter of the `route` op
 * (`@commandagi/2d-core/geometry/route`), the AUTHORED POINTS are the document, and the corners are
 * derived — so switching 45 → 90 re-routes the same points and the user redraws nothing.
 *
 * That is why this module is one function that touches two fields: if changing the rule had to edit
 * `feature.path`, the rule would have escaped the op and become geometry again, and the next
 * question ("what were the points before you quantised them?") would have no answer. The test of
 * that name asserts `path` is REFERENTIALLY unchanged across all three rules, which is the only
 * assertion a deep-equal cannot be fooled about.
 *
 * It is a separate module from `conductor.ts` because that file DERIVES (plans, regions, body meta)
 * and this AUTHORS. `solve-chain.ts` draws the same line for the constraint door.
 */

import type { Id } from "./ids";
import type { PcbTraceFeature, ThreeDDocument } from "./types";
import {
  ROUTING_RULES,
  type RouteBias,
  type RoutingRule,
} from "@commandagi/2d-core/geometry/route";

/**
 * Change a run's routing rule (and optionally its bias). Nothing is redrawn.
 *
 * A rule outside the op's own alphabet is REFUSED here rather than passed down, because the refusal
 * `route` would give names a value it received rather than the gesture that produced it — and the
 * alphabet is READ from the op, so a fourth rule landing in `packages/domain/2d-core` is accepted here
 * without a second list to keep in step.
 */
export function setTraceRule(
  doc: ThreeDDocument,
  trace: Id,
  rule: RoutingRule,
  bias?: RouteBias,
): ThreeDDocument {
  const feature = doc.features[trace];
  if (!feature || feature.type !== "pcbTrace") {
    throw new Error(
      `"${trace}" is not a pcbTrace feature in this document, so it has no routing rule. The angle ` +
        `rule is a property of the ROUTE OP a conductor evaluates, not a mode of the editor.`,
    );
  }
  if (!ROUTING_RULES.includes(rule)) {
    throw new Error(
      `"${rule}" is not a routing rule. The alphabet is ${ROUTING_RULES.join(", ")} and it is owned ` +
        `by the route op in @commandagi/2d-core, which is the one place a fourth rule can be added.`,
    );
  }
  const next: PcbTraceFeature = { ...feature, rule };
  if (bias === undefined) delete (next as { bias?: RouteBias }).bias;
  else next.bias = bias;
  return { ...doc, features: { ...doc.features, [trace]: next } };
}
