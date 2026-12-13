/**
 * **A DEGRADED INGEST THAT IS NOT REPORTED IS A LIE.** The third instance of a discipline this repo
 * already has twice.
 *
 * `packages/domain/2d-core` made every render return a `RenderReport` naming what it could NOT draw.
 * `packages/domain/sim-core` made every step return a `StepReport` naming what it could not solve.
 * `./render.ts` carries the geo instance of the first. **This module is the same rule applied to
 * INGESTION**, which is where a geo surface actually lies to people: the render is faithful, the
 * layer projects cleanly, and the data underneath it stopped arriving nine hours ago.
 *
 * `docs/architecture/platform/GEO_PARITY.md` row 60 is the audit that names this as the missing third instance,
 * and the sentence it takes from the surveyed project is the whole design: *"degraded states stay
 * visible in the chip **even while cached vessels are still drawn**."* A source can be both drawable
 * and untrustworthy at the same moment, and a report that cannot say both is useless — so
 * {@link SourceReport} carries `mayServe` and `mustDisplay` as INDEPENDENT fields, and
 * {@link sourceReportIsCoherent} asserts that anything not `live` says so out loud.
 *
 * ## Three things `./source.ts` deliberately does not know
 *
 * `sourceHealth` grades AGE. That is one of the four ways a source can fail to be usable, and the
 * other three are not age at all:
 *
 * 1. **A key that was never pushed.** `MATRIX_STREAMS` (`deployments/platform/cloudflare/api-worker/src/data/matrix-streams.ts`) types
 *    `keyless: true` as a LITERAL, on the stated grounds that "a keyed stream silently stops in an
 *    environment where the key was never pushed." That was the right constraint for a registry of
 *    public sources and it cannot express the keyed ones a geo surface also needs (AIS, FIRMS, EIA,
 *    Census). `GEO_PARITY.md` §3.3 obligation 2 says exactly what to do instead of relaxing the
 *    type: *a keyed source whose key is absent renders a visible `KEY REQUIRED` state in place of
 *    the layer, never an empty map.* {@link SourceCredential} is that state, and it names the env
 *    var, because "a key is missing" that does not say WHICH key is an alert nobody can action.
 * 2. **A licence nobody read.** §3.3 obligation 4: *"A source with an unread licence is blocked, not
 *    pending."* Five entries in that audit are `blocked until checked`. `SourceLicence` can already
 *    record terms; it cannot record that nobody has read them, and a plausible-looking `id` field is
 *    worse than an honest gap because it reads as clearance. {@link LicenceClearance} is a separate,
 *    required declaration for that reason: the licence says what the terms ARE, the clearance says
 *    whether anyone checked.
 * 3. **Serving stale on purpose.** Withdrawing a layer the moment its TTL lapses is not the honest
 *    behaviour either — it deletes real information. The surveyed project serves FIRMS stale for 30
 *    minutes and Radio for 45 with a 7-day hard limit, and keeps the degradation visible throughout.
 *    {@link StaleServingPolicy} is that pair of numbers, DECLARED rather than hardcoded, with the
 *    hard limit required so "serve stale" can never mean "serve forever".
 *
 * ## The precedence, and why licence beats everything
 *
 * A source can be in several bad states at once. {@link assessSource} resolves them in ONE order and
 * the order is a claim:
 *
 * ```
 * licence-blocked > licence-absent > licence-unread > key-required > failing > withdrawn > serving-stale > live | unknown
 * ```
 *
 * Licence outranks every operational fault because it is the only one where the data being perfectly
 * fresh makes things WORSE: a blocked source that is working is a redistribution we may not perform,
 * and an ingest that treats "it is arriving fine" as permission has inverted the question. Age comes
 * last because it is the only one that repairs itself.
 *
 * ## No clock, no fetch, no registry
 *
 * `now` is a parameter, every input is passed in, and nothing here performs I/O — the same property
 * `layer.ts` needs so a projection can be replayed. An availability assessment that read the clock
 * could not be replayed either, and "what did the map claim about its sources last Tuesday" would
 * join the questions this package exists to keep answerable.
 */

import type { Freshness, GeoSource, SourceHealth, SourceObservationState } from "./source.js";
import { sourceAttribution, sourceHealth } from "./source.js";

// ─── The credential ──────────────────────────────────────────────────────────

/**
 * A source that needs a key DECLARES WHICH KEY.
 *
 * There is no `required` boolean: the presence of this record IS the requirement, so a keyless
 * source cannot accidentally declare `required: false` and a keyed one cannot forget to. `envVar` is
 * required for the reason in this module's header — an operator seeing `KEY REQUIRED` needs the name
 * of the thing to push, not the news that something is missing.
 */
export interface SourceCredential {
  /** The name the operator must set, verbatim: an environment variable, or a service account's line (`"SVC__DATA_GOV__MAIN__API_KEY"`, docs/services.md). */
  readonly envVar: string;
  /** Where a key is obtained, for the person who has to go and get one. */
  readonly obtainedFrom?: string;
}

// ─── Licence clearance ───────────────────────────────────────────────────────

/**
 * HAS ANYBODY READ THIS SOURCE'S TERMS? Distinct from what the terms say.
 *
 * `not-checked` is a first-class answer and it BLOCKS, following `GEO_PARITY.md` §3.3 obligation 4:
 * "a `license` field reading 'not checked' is more useful than one left plausible, for exactly the
 * reason `MatrixStream.limits` is mandatory and an empty one is a red flag. A licence nobody read is
 * a `limits` field nobody wrote."
 *
 * `cleared` carries WHO and WHEN, because a clearance with no name on it is the same unfalsifiable
 * claim as an alias with no asserter (`entity.ts`). So does `no-terms-published`, for the same reason.
 *
 * FOUR answers, and the fourth is the one this type was missing until 2026-08-30: *we read, and the
 * publisher publishes nothing*. See {@link LicenceClearance}'s `no-terms-published` member.
 */
export type LicenceClearance =
  /** Someone read the terms and they permit this use. */
  | { readonly state: "cleared"; readonly readBy: string; readonly readAt: number }
  /** Nobody has read the terms. Blocks — see this type's doc. */
  | { readonly state: "not-checked"; readonly detail: string }
  /**
   * SOMEONE LOOKED, AND THE PUBLISHER PUBLISHES NO TERMS AT ALL.
   *
   * Not `not-checked`, and the difference is the whole reason this state exists. `not-checked` is a
   * fact about US — nobody has done the reading — and it is repaired by one person spending ten
   * minutes on a terms page. This is a fact about THE PUBLISHER: the reading was done, and there is
   * no licence document to read. `GEO_PARITY.md` §3.2 draws exactly that line ("this is not 'we
   * failed to find the page'"), and until 2026-08-30 the type could not draw it, so two sources whose
   * `detail` said in prose "the usage policy WAS read and publishes no licence grant at all" were
   * stored in the state that means the opposite.
   *
   * It BLOCKS, like the other two, and for a reason of its own: a licence is a GRANT, and the absence
   * of a document is the absence of a grant, not a permission. Silence is not a licence. The
   * remedies differ too, which is why a surface must be able to tell them apart — `not-checked` is
   * closed by reading, this is closed only by asking the publisher in writing and keeping the reply.
   *
   * Carries `readBy` and `readAt` for the same reason `cleared` does: a claim that somebody looked
   * and found nothing is exactly as unfalsifiable as a clearance with no name on it.
   */
  | {
      readonly state: "no-terms-published";
      readonly readBy: string;
      readonly readAt: number;
      readonly detail: string;
    }
  /** Someone read the terms and they forbid this use. Never a temporary state. */
  | { readonly state: "blocked"; readonly detail: string };

// ─── Serving stale ───────────────────────────────────────────────────────────

/**
 * HOW LONG MAY THE LAST GOOD FRAME KEEP BEING DRAWN once it is stale, and when is it withdrawn.
 *
 * Both numbers are measured from the observation's own `occurredAt`, not from expiry, so the policy
 * reads as an absolute age and does not change meaning when a source's TTL does.
 */
export interface StaleServingPolicy {
  /** Past the TTL but within this age, the data is still drawn — and still announced as stale. */
  readonly serveStaleMs: number;
  /** Past this age the data is WITHDRAWN. Required: "serve stale" must never mean "serve forever". */
  readonly hardStaleMs: number;
}

/** Refuse a policy whose hard limit does not actually limit anything. */
export function assertStaleServingPolicy(p: StaleServingPolicy): void {
  if (!Number.isFinite(p.serveStaleMs) || p.serveStaleMs < 0) {
    throw new Error(`assertStaleServingPolicy: serveStaleMs must be a non-negative number (got ${p.serveStaleMs})`);
  }
  if (!Number.isFinite(p.hardStaleMs) || p.hardStaleMs <= p.serveStaleMs) {
    throw new Error(
      `assertStaleServingPolicy: hardStaleMs (${p.hardStaleMs}) must exceed serveStaleMs (${p.serveStaleMs}) — ` +
        `a hard limit at or below the serving window either withdraws data that was never served or never fires`,
    );
  }
}

// ─── What a registry declares, beyond the source itself ──────────────────────

/**
 * THE READINESS DECLARATION for one source: the three things `GeoSource` does not carry.
 *
 * `clearance` is required and has no default. A registry that has not decided whether anyone read a
 * source's terms declares `not-checked` with a reason, which blocks — it does not get to stay silent
 * and be read as cleared.
 */
export interface SourceReadiness {
  readonly sourceId: string;
  /** Present iff the source needs a key. See {@link SourceCredential}. */
  readonly credential?: SourceCredential;
  /** Required. Absent is not a state; `not-checked` is. */
  readonly clearance: LicenceClearance;
  /** Absent means data is withdrawn the moment it is stale, which is the strict default. */
  readonly staleServing?: StaleServingPolicy;
  /**
   * Present iff this source can only be read on behalf of an ACCOUNT.
   *
   * The same shape of declaration as {@link SourceCredential} and for the same argument: the presence
   * of the record IS the requirement, so a source cannot declare `requiresAccount: false` by accident
   * or forget to declare it at all. It exists because the platform's own economic sources — a
   * viewer's open asks, their located jobs, their fleet — are legitimately scoped, and a scoped
   * source read with no account returns nothing. An empty layer is indistinguishable from *there are
   * no asks anywhere in the world*, which is the exact conflation this whole module exists to
   * prevent; `account-required` is the third answer.
   *
   * `reason` is what the viewer must do about it, in the registry's own words — the analogue of
   * `SourceCredential.obtainedFrom`.
   */
  readonly accountScope?: { readonly reason: string };
}

/**
 * WHAT A CALLER KNOWS RIGHT NOW. `SourceObservationState` plus the one runtime fact only the caller
 * can answer.
 *
 * `credentialPresent` is `boolean | undefined` and the third case is real: `undefined` means the
 * caller did not check (a browser that never sees the key; a planner reasoning about a registry
 * offline). It is NOT read as `false`, because "there is no key" and "I cannot see from here whether
 * there is a key" are the same conflation `unknown` freshness exists to prevent — one is an operator
 * action, the other is a caller limitation.
 */
export interface SourceRuntime extends SourceObservationState {
  readonly credentialPresent?: boolean;
  /**
   * Whether the reader was acting for an account. `undefined` is the third case, exactly as it is for
   * `credentialPresent`: the caller did not check, which is not evidence that there is no account.
   */
  readonly accountPresent?: boolean;
}

// ─── The verdict ─────────────────────────────────────────────────────────────

/**
 * WHAT STATE IS THIS SOURCE IN? Seven answers, resolved in the precedence given in this module's
 * header.
 */
export type SourceAvailability =
  /** Cleared, keyed-if-needed, and fresh. The only state that may back a live claim. */
  | "live"
  /** Stale but inside its declared serving window: still drawn, still announced. */
  | "serving-stale"
  /** A keyed source with no key. `GEO_PARITY.md` §3.3 obligation 2 — visible, never an empty layer. */
  | "key-required"
  /**
   * An account-scoped source read with no account. The viewer's remedy, not the operator's.
   *
   * Ranked BELOW `key-required` deliberately: a source that is both un-keyed and un-scoped will still
   * be broken after the viewer signs in, so the operator's fault is the one worth surfacing first.
   */
  | "account-required"
  /** Terms were read and forbid this use. */
  | "licence-blocked"
  /**
   * The terms were read and the publisher publishes none. Blocks — silence is not a grant.
   *
   * Ranked ABOVE `licence-unread` in {@link AVAILABILITY_SEVERITY} on this module's own stated rule
   * that definite beats indefinite: we KNOW there is no grant here, whereas an unread licence might
   * turn out to permit everything the moment somebody reads it.
   */
  | "licence-absent"
  /** Nobody read the terms. Blocks. §3.3 obligation 4. */
  | "licence-unread"
  /** The reader errored. Distinct from stale: a quiet source and a broken reader are different faults. */
  | "failing"
  /** Past the hard-stale limit, or stale with no serving policy. Not drawn. */
  | "withdrawn"
  /** Nothing has ever arrived, or the source declared no TTL. No age to measure. */
  | "unknown";

/** Something the ingest could not do. Same two-field shape as `LayerDegradation` and `RenderDegradation`. */
export interface SourceDegradation {
  readonly code: string;
  readonly detail: string;
}

/**
 * THE REPORT for one source.
 *
 * `mayServe` and `mustDisplay` are independent ON PURPOSE, and that independence is the whole point
 * of the module: `serving-stale` is `mayServe: true` with a non-empty `mustDisplay`, which is the
 * "cached vessels still drawn, chip still degraded" case stated in data. A consumer that renders the
 * data and drops the chip has produced a confident picture of nine-hour-old vessels.
 */
export interface SourceReport {
  readonly sourceId: string;
  readonly availability: SourceAvailability;
  /** The age half, unchanged, so a caller can still ask the narrower question. */
  readonly health: SourceHealth;
  /** Age of the most recent observation in ms, when there is one. */
  readonly ageMs?: number;
  readonly degradations: readonly SourceDegradation[];
  /** May this source's most recent data be DRAWN? */
  readonly mayServe: boolean;
  /** May it back a layer that claims to be `live`? Only `live` does. */
  readonly mayClaimLive: boolean;
  /**
   * The line a surface is OBLIGED to show alongside the data. Empty string iff `availability` is
   * `"live"`; non-empty in every other state, asserted by {@link sourceReportIsCoherent}.
   */
  readonly mustDisplay: string;
  /** The credit this source requires, or `null` when its licence asks for none. */
  readonly attribution: string | null;
}

function age(state: SourceObservationState, now: number): number | undefined {
  return state.lastObservedAt === undefined ? undefined : now - state.lastObservedAt;
}

/**
 * ASSESS ONE SOURCE.
 *
 * Pure and total: same inputs and same `now` produce the same report. The precedence is the one in
 * this module's header, applied top to bottom, and every branch that is not `live` produces at least
 * one degradation AND a non-empty `mustDisplay` — there is no state in which this function knows
 * something is wrong and returns a report that looks clean.
 */
export function assessSource(
  source: GeoSource,
  readiness: SourceReadiness,
  runtime: SourceRuntime,
  now: number,
): SourceReport {
  if (readiness.sourceId !== source.id) {
    throw new Error(
      `assessSource: readiness is for ${JSON.stringify(readiness.sourceId)} but the source is ` +
        `${JSON.stringify(source.id)} — a report assembled from a mismatched pair would credit and clear ` +
        `the wrong upstream`,
    );
  }
  if (readiness.staleServing) assertStaleServingPolicy(readiness.staleServing);

  const health = sourceHealth(source, runtime, now);
  const ageMs = age(runtime, now);
  const attribution = sourceAttribution(source);
  const base = {
    sourceId: source.id,
    health,
    ...(ageMs !== undefined ? { ageMs } : {}),
    attribution,
  };
  const verdict = (
    availability: SourceAvailability,
    mayServe: boolean,
    mustDisplay: string,
    degradations: readonly SourceDegradation[],
  ): SourceReport => ({
    ...base,
    availability,
    mayServe,
    mayClaimLive: availability === "live",
    mustDisplay,
    degradations,
  });

  // 1. Licence. Outranks every operational fault — see this module's header.
  //
  // A SWITCH, not a chain of `if`s, and that is the fix rather than the style. The chain this
  // replaces tested `blocked` and `not-checked` and fell THROUGH for anything else — so the day the
  // union gained a fourth state, a source in it would have been treated exactly like a cleared one:
  // fetched, drawn, credited, with nothing anywhere saying its terms had never granted anything. The
  // `default` below throws instead, which turns "somebody added a state and forgot this file" from a
  // silent clearance into a loud failure.
  switch (readiness.clearance.state) {
    case "blocked":
      return verdict("licence-blocked", false, `${source.label}: licence blocks this use`, [
        { code: "licence-blocked", detail: readiness.clearance.detail },
      ]);
    case "no-terms-published":
      return verdict(
        "licence-absent",
        false,
        `${source.label}: no licence published — checked, and there are no terms to grant one`,
        [
          {
            code: "licence-absent",
            detail: readiness.clearance.detail,
          },
        ],
      );
    case "not-checked":
      return verdict("licence-unread", false, `${source.label}: licence not checked`, [
        { code: "licence-unread", detail: readiness.clearance.detail },
      ]);
    case "cleared":
      break;
    default: {
      // The `never` binding makes this compile-checked as well as loud: a state added to
      // `LicenceClearance` without a case above does not build.
      const unhandled: never = readiness.clearance;
      throw new Error(
        `assessSource: unhandled licence clearance state ` +
          `${JSON.stringify((unhandled as { state: string }).state)} for ${source.id} — ` +
          `a state this function does not know is NOT a clearance`,
      );
    }
  }

  // 2. The key. `undefined` is NOT `false` — see `SourceRuntime.credentialPresent`.
  const missingKey = keyRequirement(source, readiness, runtime);
  if (missingKey) {
    return verdict("key-required", false, missingKey.mustDisplay, [missingKey.degradation]);
  }
  if (readiness.credential && runtime.credentialPresent === undefined) {
    return verdict("unknown", false, `${source.label}: key presence not checked (${readiness.credential.envVar})`, [
      {
        code: "credential-unchecked",
        detail:
          `${source.id} is keyed on ${readiness.credential.envVar} and the caller did not report whether the ` +
          `key is present; that is not evidence it is`,
      },
    ]);
  }

  // 2b. The account. Same three-valued discipline as the key, one rank lower — see the state's doc.
  if (readiness.accountScope) {
    if (runtime.accountPresent === false) {
      return verdict(
        "account-required",
        false,
        `${source.label}: sign in to see this layer`,
        [
          {
            code: "account-required",
            detail: readiness.accountScope.reason,
          },
        ],
      );
    }
    if (runtime.accountPresent === undefined) {
      return verdict("unknown", false, `${source.label}: account scope not checked`, [
        {
          code: "account-unchecked",
          detail:
            `${source.id} is account-scoped and the caller did not report whether it was acting for an ` +
            `account; that is not evidence it was`,
        },
      ]);
    }
  }

  // 3. The reader. A failing reader's newest datum is not current even if it arrived a second ago.
  if (runtime.lastError !== undefined) {
    const servable = withinServingWindow(readiness, ageMs);
    return verdict(
      "failing",
      servable,
      `${source.label}: reader failing${ageMs === undefined ? "" : ` — showing data ${formatAge(ageMs)} old`}`,
      [{ code: "reader-error", detail: runtime.lastError }],
    );
  }

  // 4. Age.
  switch (health.freshness) {
    case "fresh":
      return verdict("live", true, "", []);
    case "unknown":
      return verdict(
        "unknown",
        runtime.lastObservedAt !== undefined,
        runtime.lastObservedAt === undefined
          ? `${source.label}: no data yet`
          : `${source.label}: freshness unknown — ${source.id} declares no TTL`,
        [
          {
            code: runtime.lastObservedAt === undefined ? "never-observed" : "no-ttl-declared",
            detail:
              runtime.lastObservedAt === undefined
                ? `${source.id} has produced no observation, so there is no age to grade`
                : `${source.id} declares no defaultTtlMs, so how long its data stays good is its own to state`,
          },
        ],
      );
    case "stale": {
      if (!readiness.staleServing) {
        return verdict("withdrawn", false, `${source.label}: stale, withdrawn (no serving policy)`, [
          {
            code: "withdrawn-stale",
            detail: `${source.id} is stale and declares no StaleServingPolicy, so its last frame is not drawn`,
          },
        ]);
      }
      if (ageMs !== undefined && ageMs > readiness.staleServing.hardStaleMs) {
        return verdict("withdrawn", false, `${source.label}: ${formatAge(ageMs)} old — past hard limit, withdrawn`, [
          {
            code: "withdrawn-hard-stale",
            detail: `${source.id} is ${ageMs} ms old, past its hardStaleMs of ${readiness.staleServing.hardStaleMs}`,
          },
        ]);
      }
      return verdict("serving-stale", true, `${source.label}: ${formatAge(ageMs)} old`, [
        {
          code: "serving-stale",
          detail:
            `${source.id} is past its TTL and inside its declared serving window; the data is drawn and this ` +
            `degradation must be drawn with it`,
        },
      ]);
    }
  }
}

function withinServingWindow(readiness: SourceReadiness, ageMs: number | undefined): boolean {
  if (!readiness.staleServing) return false;
  if (ageMs === undefined) return false;
  return ageMs <= readiness.staleServing.hardStaleMs;
}

/**
 * IS THIS SOURCE'S KEY MISSING? The NARROW question, asked on its own.
 *
 * {@link assessSource} calls this and so may a caller that needs the answer without the precedence —
 * a tool dispatcher deciding whether to attempt a keyed fetch, say. That distinction is real: a source
 * can be `licence-unread` AND missing its key, and `assessSource` reports the licence because a
 * blocked source must not be fetched even with a key. A dispatcher asking "can I call this endpoint"
 * is asking the other question, and before this was extracted it would have had to re-spell the
 * message and immediately drift from the one the chip shows.
 *
 * Returns `null` when the source is keyless, when the key is present, and when the caller did not
 * check (`credentialPresent === undefined`) — the last because not looking is not evidence of absence,
 * and `assessSource` reports that separately as `credential-unchecked`.
 */
export function keyRequirement(
  source: Pick<GeoSource, "id" | "label">,
  readiness: SourceReadiness,
  runtime: SourceRuntime,
): { readonly credential: SourceCredential; readonly mustDisplay: string; readonly degradation: SourceDegradation } | null {
  if (!readiness.credential || runtime.credentialPresent !== false) return null;
  const credential = readiness.credential;
  return {
    credential,
    mustDisplay: `${source.label}: KEY REQUIRED (${credential.envVar})`,
    degradation: {
      code: "key-required",
      detail:
        `${source.id} needs ${credential.envVar}` +
        (credential.obtainedFrom ? ` — obtain one at ${credential.obtainedFrom}` : ""),
    },
  };
}

/** Ages as a short human string. Whole units only — a chip does not need a second decimal. */
function formatAge(ageMs: number | undefined): string {
  if (ageMs === undefined) return "unknown age";
  const s = Math.floor(ageMs / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/**
 * THE INVARIANT, stated as a function so a test can assert it rather than a reviewer having to.
 *
 * A report is coherent iff: `live` shows nothing and reports nothing, and every other state both
 * says something displayable and records at least one degradation. This is the mechanical form of
 * "a degradation that is not reported is a lie" — a state that knows it is degraded and produces an
 * empty chip is the exact failure, and it cannot be introduced without failing here.
 */
export function sourceReportIsCoherent(r: SourceReport): boolean {
  if (r.availability === "live") {
    return r.mustDisplay === "" && r.degradations.length === 0 && r.mayServe && r.mayClaimLive;
  }
  return r.mustDisplay.length > 0 && r.degradations.length > 0 && !r.mayClaimLive;
}

// ─── The whole ingest ────────────────────────────────────────────────────────

/**
 * The order availability states are ranked in when summarizing several sources: WORST FIRST.
 *
 * It is the precedence of {@link assessSource} with `live` appended, and it is exported because a
 * consumer that needs to sort or compare states must not re-derive the order — two orderings that
 * disagree is how a summary ends up milder than the thing it summarizes.
 *
 * `unknown` sits BELOW `serving-stale` for the same reason `worstFreshness` puts `stale` below
 * `unknown` in `source.ts`: definite beats indefinite. A source we know is four hours old is a
 * sharper problem than one we cannot grade, and the two orderings agree by construction rather than
 * by coincidence.
 */
export const AVAILABILITY_SEVERITY: readonly SourceAvailability[] = [
  "licence-blocked",
  "licence-absent",
  "licence-unread",
  "key-required",
  "account-required",
  "failing",
  "withdrawn",
  "serving-stale",
  "unknown",
  "live",
];

/** The worst of a set. An empty set is `unknown` — no sources is not health. */
export function worstAvailability(all: readonly SourceAvailability[]): SourceAvailability {
  if (all.length === 0) return "unknown";
  for (const a of AVAILABILITY_SEVERITY) if (all.includes(a)) return a;
  return "unknown";
}

/**
 * WHAT A WHOLE INGEST DID, and what it could not do.
 *
 * `serving` and `withheld` partition every source id, so "which of my sources is actually behind
 * this picture" has an answer that cannot be inferred wrongly from a count.
 */
export interface IngestReport {
  /** The worst state among the sources. */
  readonly availability: SourceAvailability;
  readonly reports: readonly SourceReport[];
  readonly degradations: readonly SourceDegradation[];
  /** The distinct credit lines the SERVING sources require, in stable order. */
  readonly attribution: readonly string[];
  /** Every non-empty `mustDisplay`, in source order. */
  readonly mustDisplay: readonly string[];
  /** Source ids whose data may be drawn. */
  readonly serving: readonly string[];
  /** Source ids whose data may NOT be drawn. Their reasons are in `degradations`. */
  readonly withheld: readonly string[];
}

/**
 * Assemble the whole-ingest answer.
 *
 * Attribution is collected from the SERVING sources only — the same rule `layer.ts` applies to
 * cells: a surface credits what it actually shows, so a blocked source does not appear in the credit
 * line of a picture it contributed nothing to.
 */
export function ingestReport(reports: readonly SourceReport[]): IngestReport {
  const serving: string[] = [];
  const withheld: string[] = [];
  const degradations: SourceDegradation[] = [];
  const mustDisplay: string[] = [];
  const credits: string[] = [];
  const seenCredit = new Set<string>();
  for (const r of reports) {
    (r.mayServe ? serving : withheld).push(r.sourceId);
    degradations.push(...r.degradations);
    if (r.mustDisplay) mustDisplay.push(r.mustDisplay);
    if (r.mayServe && r.attribution && !seenCredit.has(r.attribution)) {
      seenCredit.add(r.attribution);
      credits.push(r.attribution);
    }
  }
  return {
    availability: worstAvailability(reports.map((r) => r.availability)),
    reports,
    degradations,
    attribution: credits,
    mustDisplay,
    serving,
    withheld,
  };
}

/**
 * MAY a layer that claims `currency: "live"` be backed by these sources?
 *
 * The availability-aware counterpart of `layerAdmitsLive` in `layer.ts`, which asks the narrower
 * age-only question. It lives here rather than there because `layer.ts` is deliberately below this
 * module: a projection must be computable from observations alone, and whether an operator pushed a
 * key is not a property of the observations.
 *
 * The verdict NAMES the offending sources and their states, because "the layer is not live" without
 * a reason is the empty-map failure with an extra step.
 */
export function ingestAdmitsLive(report: IngestReport): { ok: boolean; reason: string } {
  const offending = report.reports.filter((r) => !r.mayClaimLive);
  if (offending.length === 0) return { ok: true, reason: "" };
  return {
    ok: false,
    reason: offending.map((r) => `${r.sourceId} is ${r.availability}`).join(", "),
  };
}

/**
 * The freshness a consumer should show for the ingest as a whole, so a caller summarizing an ingest
 * beside a `LayerProjection` uses one vocabulary rather than two.
 */
export function ingestFreshness(report: IngestReport): Freshness {
  if (report.reports.length === 0) return "unknown";
  if (report.reports.every((r) => r.availability === "live")) return "fresh";
  if (report.reports.some((r) => r.health.freshness === "stale")) return "stale";
  return "unknown";
}
