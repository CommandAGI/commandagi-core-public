/**
 * **AN ALERT — a condition over streams, which must say what it does when it does not know.**
 *
 * ## The field with no default
 *
 * {@link GeoAlert.onUnknown} is required. An alert whose inputs are stale or missing has three
 * defensible behaviours and they are not interchangeable:
 *
 *  - `hold` — report `unknown` and change nothing. Right for a monitoring dashboard.
 *  - `fire` — treat not-knowing as the condition being met. Right for a safety interlock: a
 *    geofence that stops reporting is a geofence that must be assumed breached.
 *  - `suppress` — report `clear`. Right for a low-stakes notification nobody should be woken for.
 *
 * There is no correct default, and picking one silently is how a geofence that went dark at 02:00
 * reads as "all clear" for six hours. Making it a required field costs one line per alert and makes
 * the choice visible in the record.
 *
 * ## `unknown` is an outcome, not an error
 *
 * {@link AlertOutcome} has three arms for the same reason `Freshness` has three answers. `unknown`
 * carries a reason string naming what could not be evaluated, so the operator sees "AIS source
 * stale since 02:14" rather than an alert that simply stopped appearing.
 *
 * ## An alert names streams, never a snapshot
 *
 * Like a layer, an alert references sources and is re-evaluated. It holds no last-known position and
 * no cached truth value; {@link evaluateAlert} is pure over its context, so an alert's history is
 * reproducible from the same streams that produced the map beneath it.
 */

import type { GeoFootprint } from "./entity.js";
import { footprintContains } from "./entity.js";
import type { GeoEntityRef } from "./entity.js";
import type { Freshness } from "./source.js";
import { worstFreshness } from "./source.js";
import type { GeoPoint } from "./wgs84.js";
import { greatCircleDistanceM } from "./wgs84.js";

/**
 * THE CONDITION.
 *
 * `enters`/`exits` need a PREVIOUS position and so are evaluated against a transition, which is why
 * {@link AlertContext} carries `previous`. `within` needs only the current one. Keeping them distinct
 * variants rather than one `inside` with a flag is what stops a caller silently getting edge
 * semantics when it wanted level semantics.
 */
export type AlertPredicate =
  /** True on the transition outside → inside. */
  | { readonly kind: "enters"; readonly area: GeoFootprint }
  /** True on the transition inside → outside. */
  | { readonly kind: "exits"; readonly area: GeoFootprint }
  /** True whenever the position is inside. */
  | { readonly kind: "within"; readonly area: GeoFootprint }
  /** True when the position is within `radiusM` of a point. */
  | { readonly kind: "near"; readonly point: GeoPoint; readonly radiusM: number }
  /** True when a named observed attribute compares as stated. */
  | {
      readonly kind: "attribute";
      readonly name: string;
      readonly op: "gt" | "gte" | "lt" | "lte" | "eq" | "ne";
      readonly value: number;
    }
  /** True when a source has gone stale. The alert that watches the alerting. */
  | { readonly kind: "sourceStale"; readonly sourceId: string }
  | { readonly kind: "all"; readonly of: readonly AlertPredicate[] }
  | { readonly kind: "any"; readonly of: readonly AlertPredicate[] }
  | { readonly kind: "not"; readonly of: AlertPredicate };

/** What to do when the predicate cannot be evaluated. Required — see this module's header. */
export type UnknownPolicy = "hold" | "fire" | "suppress";

/** A condition watched over streams. */
export interface GeoAlert {
  readonly id: string;
  readonly label: string;
  /** The entity being watched. An alert is always about something. */
  readonly subject: GeoEntityRef;
  /** The sources whose freshness governs whether this alert can be evaluated at all. */
  readonly sourceIds: readonly string[];
  readonly predicate: AlertPredicate;
  /** Required. See this module's header. */
  readonly onUnknown: UnknownPolicy;
}

/** Everything {@link evaluateAlert} reads. Pure input — no clock, no stream access. */
export interface AlertContext {
  /** Where the subject is now, or `null` when that is not known. */
  readonly position: GeoPoint | null;
  /** Where it was at the previous evaluation. `null` on the first evaluation and after a gap. */
  readonly previous: GeoPoint | null;
  /** The subject's currently observed attributes. */
  readonly attributes: Readonly<Record<string, number>>;
  /** The freshness of each source the alert names, keyed by source id. */
  readonly freshness: Readonly<Record<string, Freshness>>;
}

/** What an evaluation concluded. `unknown` is a first-class answer with a reason. */
export type AlertOutcome =
  | { readonly kind: "fired"; readonly detail: string }
  | { readonly kind: "clear" }
  | { readonly kind: "unknown"; readonly reason: string };

/** A predicate's own tri-state answer, before {@link UnknownPolicy} is applied. */
type Tri = { readonly v: true } | { readonly v: false } | { readonly v: "unknown"; readonly why: string };

const TRUE: Tri = { v: true };
const FALSE: Tri = { v: false };
const unknown = (why: string): Tri => ({ v: "unknown", why });

function evalPredicate(p: AlertPredicate, ctx: AlertContext): Tri {
  switch (p.kind) {
    case "within":
      if (!ctx.position) return unknown("no current position");
      return footprintContains(p.area, ctx.position) ? TRUE : FALSE;
    case "near":
      if (!ctx.position) return unknown("no current position");
      return greatCircleDistanceM(p.point, ctx.position) <= p.radiusM ? TRUE : FALSE;
    case "enters":
    case "exits": {
      if (!ctx.position) return unknown("no current position");
      if (!ctx.previous) {
        // A transition needs two positions. Reporting `false` here would mean "it did not enter",
        // which is a claim we cannot make on the first sample — and would silently swallow the
        // entry that happened during the gap.
        return unknown(`no previous position; a ${p.kind} transition needs two samples`);
      }
      const before = footprintContains(p.area, ctx.previous);
      const after = footprintContains(p.area, ctx.position);
      const entered = !before && after;
      const exited = before && !after;
      return (p.kind === "enters" ? entered : exited) ? TRUE : FALSE;
    }
    case "attribute": {
      const v = ctx.attributes[p.name];
      if (v === undefined) return unknown(`attribute "${p.name}" is not observed`);
      switch (p.op) {
        case "gt":
          return v > p.value ? TRUE : FALSE;
        case "gte":
          return v >= p.value ? TRUE : FALSE;
        case "lt":
          return v < p.value ? TRUE : FALSE;
        case "lte":
          return v <= p.value ? TRUE : FALSE;
        case "eq":
          return v === p.value ? TRUE : FALSE;
        case "ne":
          return v !== p.value ? TRUE : FALSE;
      }
      return unknown(`unreachable op`);
    }
    case "sourceStale": {
      const f = ctx.freshness[p.sourceId];
      if (f === undefined) return unknown(`no freshness recorded for source ${p.sourceId}`);
      // `unknown` freshness is NOT stale, and it is not fresh either — the predicate cannot decide.
      if (f === "unknown") return unknown(`source ${p.sourceId} freshness is unknown`);
      return f === "stale" ? TRUE : FALSE;
    }
    case "not": {
      const inner = evalPredicate(p.of, ctx);
      if (inner.v === "unknown") return inner;
      return inner.v ? FALSE : TRUE;
    }
    case "all": {
      // Kleene: one definite false makes the conjunction false even with unknowns present.
      let sawUnknown: string | null = null;
      for (const q of p.of) {
        const r = evalPredicate(q, ctx);
        if (r.v === false) return FALSE;
        if (r.v === "unknown") sawUnknown ??= r.why;
      }
      return sawUnknown === null ? TRUE : unknown(sawUnknown);
    }
    case "any": {
      // Kleene: one definite true makes the disjunction true even with unknowns present.
      let sawUnknown: string | null = null;
      for (const q of p.of) {
        const r = evalPredicate(q, ctx);
        if (r.v === true) return TRUE;
        if (r.v === "unknown") sawUnknown ??= r.why;
      }
      return sawUnknown === null ? FALSE : unknown(sawUnknown);
    }
  }
}

/**
 * EVALUATE an alert.
 *
 * Freshness is checked FIRST, over every source the alert names: an alert reading a stale source is
 * unevaluable regardless of what its predicate would say about the last numbers to arrive. The one
 * exception is a `sourceStale` predicate, which is ABOUT staleness and would otherwise be unable to
 * ever fire — the alert that watches the pipeline cannot be disabled by the pipeline failing.
 *
 * Then the predicate runs three-valued (Kleene), and only at the very end does {@link UnknownPolicy}
 * turn a remaining `unknown` into an outcome — so the policy applies once, visibly, rather than at
 * every leaf.
 */
export function evaluateAlert(alert: GeoAlert, ctx: AlertContext): AlertOutcome {
  const watchesStaleness = predicateWatchesStaleness(alert.predicate);
  if (!watchesStaleness) {
    const graded = alert.sourceIds.map((id) => ctx.freshness[id] ?? "unknown");
    const worst = worstFreshness(graded);
    if (worst !== "fresh") {
      const offending = alert.sourceIds.filter((id) => (ctx.freshness[id] ?? "unknown") !== "fresh");
      return applyUnknownPolicy(
        alert,
        `sources ${offending.join(", ")} are ${worst}; the alert cannot be evaluated`,
      );
    }
  }
  const r = evalPredicate(alert.predicate, ctx);
  if (r.v === "unknown") return applyUnknownPolicy(alert, r.why);
  return r.v ? { kind: "fired", detail: alert.label } : { kind: "clear" };
}

function applyUnknownPolicy(alert: GeoAlert, why: string): AlertOutcome {
  switch (alert.onUnknown) {
    case "hold":
      return { kind: "unknown", reason: why };
    case "fire":
      return { kind: "fired", detail: `${alert.label} (onUnknown=fire: ${why})` };
    case "suppress":
      return { kind: "clear" };
  }
}

/** Does this predicate tree contain a `sourceStale` leaf? See {@link evaluateAlert}'s exception. */
export function predicateWatchesStaleness(p: AlertPredicate): boolean {
  switch (p.kind) {
    case "sourceStale":
      return true;
    case "not":
      return predicateWatchesStaleness(p.of);
    case "all":
    case "any":
      return p.of.some(predicateWatchesStaleness);
    default:
      return false;
  }
}
