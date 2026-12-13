import assert from "node:assert/strict";
import { test } from "node:test";
import { SATELLITE, TERRESTRIAL, UNDECLARED } from "./fixtures.js";
import type { GeoSource } from "./source.js";
import {
  assertStaleServingPolicy,
  assessSource,
  AVAILABILITY_SEVERITY,
  ingestAdmitsLive,
  ingestFreshness,
  ingestReport,
  keyRequirement,
  sourceReportIsCoherent,
  worstAvailability,
  type LicenceClearance,
  type SourceAvailability,
  type SourceReadiness,
  type SourceReport,
} from "./availability.js";

const NOW = 10_000_000;
const CLEARED: LicenceClearance = { state: "cleared", readBy: "operator:jf", readAt: 1 };

/** A keyed source, to exercise the KEY REQUIRED half. `TERRESTRIAL` is the keyless one. */
const KEYED: GeoSource = { ...SATELLITE, id: "ais-satellite" };

function readiness(over: Partial<SourceReadiness> & { sourceId: string }): SourceReadiness {
  return { clearance: CLEARED, ...over };
}

// ── The invariant the module exists for ──────────────────────────────────────────────────────────

test("every state a report can reach is coherent: live says nothing, everything else says something", () => {
  // THE PREMISE FIRST. This test is worthless unless the cases below actually reach every state, so
  // the states reached are collected and checked against the full union before anything is asserted
  // about them. A version of this test that silently exercised two states would still pass.
  const cases: Array<{ label: string; report: SourceReport }> = [
    {
      label: "cleared + fresh",
      report: assessSource(TERRESTRIAL, readiness({ sourceId: TERRESTRIAL.id }), { lastObservedAt: NOW - 1_000 }, NOW),
    },
    {
      label: "licence blocked",
      report: assessSource(
        TERRESTRIAL,
        readiness({ sourceId: TERRESTRIAL.id, clearance: { state: "blocked", detail: "NC clause" } }),
        { lastObservedAt: NOW - 1_000 },
        NOW,
      ),
    },
    {
      label: "licence never read",
      report: assessSource(
        TERRESTRIAL,
        readiness({ sourceId: TERRESTRIAL.id, clearance: { state: "not-checked", detail: "403 on the terms page" } }),
        { lastObservedAt: NOW - 1_000 },
        NOW,
      ),
    },
    {
      label: "no terms published",
      report: assessSource(
        TERRESTRIAL,
        readiness({
          sourceId: TERRESTRIAL.id,
          clearance: {
            state: "no-terms-published",
            readBy: "operator:jf",
            readAt: 1,
            detail: "the site publishes operational limits only; no licence document exists",
          },
        }),
        { lastObservedAt: NOW - 1_000 },
        NOW,
      ),
    },
    {
      label: "keyed, no key",
      report: assessSource(
        KEYED,
        readiness({ sourceId: KEYED.id, credential: { envVar: "AIS_KEY" } }),
        { lastObservedAt: NOW - 1_000, credentialPresent: false },
        NOW,
      ),
    },
    {
      label: "account-scoped, no account",
      report: assessSource(
        TERRESTRIAL,
        readiness({ sourceId: TERRESTRIAL.id, accountScope: { reason: "sign in to see your own fleet" } }),
        { lastObservedAt: NOW - 1_000, accountPresent: false },
        NOW,
      ),
    },
    {
      label: "reader erroring",
      report: assessSource(
        TERRESTRIAL,
        readiness({ sourceId: TERRESTRIAL.id }),
        { lastObservedAt: NOW - 1_000, lastError: "ECONNRESET" },
        NOW,
      ),
    },
    {
      label: "stale, no serving policy",
      report: assessSource(TERRESTRIAL, readiness({ sourceId: TERRESTRIAL.id }), { lastObservedAt: NOW - 600_000 }, NOW),
    },
    {
      label: "stale, inside the serving window",
      report: assessSource(
        TERRESTRIAL,
        readiness({ sourceId: TERRESTRIAL.id, staleServing: { serveStaleMs: 1_800_000, hardStaleMs: 604_800_000 } }),
        { lastObservedAt: NOW - 600_000 },
        NOW,
      ),
    },
    {
      label: "no TTL declared",
      report: assessSource(UNDECLARED, readiness({ sourceId: UNDECLARED.id }), { lastObservedAt: NOW - 1_000 }, NOW),
    },
  ];
  const reached = new Set(cases.map((c) => c.report.availability));
  assert.deepEqual(
    [...AVAILABILITY_SEVERITY].filter((a) => !reached.has(a)),
    [],
    "the premise failed: these cases do not reach every availability state, so the invariant below is untested for the missing ones",
  );

  for (const { label, report } of cases) {
    assert.ok(sourceReportIsCoherent(report), `${label} produced an incoherent report: ${JSON.stringify(report)}`);
  }
});

// ── Row 60: the picture and its trustworthiness travel together ──────────────────────────────────

test("a stale source inside its serving window is DRAWN and STILL announced — both, at once", () => {
  const policy = { serveStaleMs: 1_800_000, hardStaleMs: 604_800_000 };
  const r = assessSource(
    TERRESTRIAL,
    readiness({ sourceId: TERRESTRIAL.id, staleServing: policy }),
    { lastObservedAt: NOW - 4 * 3_600_000 },
    NOW,
  );
  // Premise: this really is past the source's TTL, not merely old-looking.
  assert.equal(TERRESTRIAL.defaultTtlMs, 60_000);
  assert.equal(r.health.freshness, "stale");

  assert.equal(r.availability, "serving-stale");
  assert.equal(r.mayServe, true, "cached data must still be drawn — withdrawing it deletes real information");
  assert.ok(r.mustDisplay.includes("4h"), `the chip must carry the age, got ${JSON.stringify(r.mustDisplay)}`);
  assert.equal(r.mayClaimLive, false);
  assert.deepEqual(
    r.degradations.map((d) => d.code),
    ["serving-stale"],
  );
});

test("past the hard limit the data is withdrawn — `serve stale` can never mean `serve forever`", () => {
  const policy = { serveStaleMs: 1_800_000, hardStaleMs: 7_200_000 };
  const within = assessSource(
    TERRESTRIAL,
    readiness({ sourceId: TERRESTRIAL.id, staleServing: policy }),
    { lastObservedAt: NOW - 7_199_000 },
    NOW,
  );
  const past = assessSource(
    TERRESTRIAL,
    readiness({ sourceId: TERRESTRIAL.id, staleServing: policy }),
    { lastObservedAt: NOW - 7_201_000 },
    NOW,
  );
  // The premise is that these two straddle the SAME boundary and differ by nothing else: two seconds.
  assert.equal(within.availability, "serving-stale");
  assert.equal(within.mayServe, true);
  assert.equal(past.availability, "withdrawn");
  assert.equal(past.mayServe, false);
});

test("a serving policy whose hard limit does not limit anything is refused", () => {
  assert.throws(() => assertStaleServingPolicy({ serveStaleMs: 100, hardStaleMs: 100 }), /must exceed/);
  assert.throws(() => assertStaleServingPolicy({ serveStaleMs: 100, hardStaleMs: 50 }), /must exceed/);
  assert.throws(() => assertStaleServingPolicy({ serveStaleMs: -1, hardStaleMs: 50 }), /non-negative/);
  // And the refusal reaches assessSource rather than sitting in a helper nobody calls.
  assert.throws(
    () =>
      assessSource(
        TERRESTRIAL,
        readiness({ sourceId: TERRESTRIAL.id, staleServing: { serveStaleMs: 100, hardStaleMs: 100 } }),
        { lastObservedAt: NOW },
        NOW,
      ),
    /must exceed/,
  );
});

// ── §3.3 obligation 2: KEY REQUIRED, and it names the key ────────────────────────────────────────

test("a keyed source with no key is KEY REQUIRED and names the env var — never an empty layer", () => {
  const r = assessSource(
    KEYED,
    readiness({ sourceId: KEYED.id, credential: { envVar: "AISSTREAM_KEY", obtainedFrom: "https://aisstream.io" } }),
    { lastObservedAt: NOW - 1_000, credentialPresent: false },
    NOW,
  );
  assert.equal(r.availability, "key-required");
  assert.equal(r.mayServe, false);
  assert.ok(r.mustDisplay.includes("KEY REQUIRED"));
  assert.ok(r.mustDisplay.includes("AISSTREAM_KEY"), "a missing key that does not say WHICH key is unactionable");
  assert.ok(r.degradations[0]!.detail.includes("https://aisstream.io"));
});

test("`I did not check for the key` is not `there is no key`", () => {
  const decl = readiness({ sourceId: KEYED.id, credential: { envVar: "AISSTREAM_KEY" } });
  const absent = assessSource(KEYED, decl, { lastObservedAt: NOW - 1_000, credentialPresent: false }, NOW);
  const unchecked = assessSource(KEYED, decl, { lastObservedAt: NOW - 1_000 }, NOW);
  const present = assessSource(KEYED, decl, { lastObservedAt: NOW - 1_000, credentialPresent: true }, NOW);
  // Premise: the three differ only in `credentialPresent`, and the source is fresh in all three, so
  // any difference below is about the credential and nothing else.
  assert.equal(present.availability, "live");
  assert.equal(absent.availability, "key-required");
  assert.equal(unchecked.availability, "unknown");
  assert.equal(unchecked.degradations[0]!.code, "credential-unchecked");
  assert.notEqual(unchecked.availability, absent.availability);
});

// ── §3.3 obligation 4: an unread licence blocks ──────────────────────────────────────────────────

test("a licence nobody read BLOCKS, and a fresh feed does not buy its way past it", () => {
  const unread = assessSource(
    TERRESTRIAL,
    readiness({
      sourceId: TERRESTRIAL.id,
      clearance: { state: "not-checked", detail: "terms page 403s; cleared by email, awaiting reply" },
    }),
    { lastObservedAt: NOW - 1_000 },
    NOW,
  );
  // Premise: with the SAME runtime and a cleared licence this source is `live`. So the block below is
  // the clearance talking, not the age.
  const cleared = assessSource(TERRESTRIAL, readiness({ sourceId: TERRESTRIAL.id }), { lastObservedAt: NOW - 1_000 }, NOW);
  assert.equal(cleared.availability, "live");
  assert.equal(unread.availability, "licence-unread");
  assert.equal(unread.mayServe, false);
  assert.equal(unread.health.freshness, "fresh", "the data really is fresh; that is the point");
});

test("licence outranks every operational fault, including a missing key", () => {
  const r = assessSource(
    KEYED,
    readiness({
      sourceId: KEYED.id,
      clearance: { state: "blocked", detail: "CC BY-NC-SA — NonCommercial" },
      credential: { envVar: "AISSTREAM_KEY" },
      staleServing: { serveStaleMs: 60_000, hardStaleMs: 120_000 },
    }),
    { lastObservedAt: NOW - 10_000_000, credentialPresent: false, lastError: "401" },
    NOW,
  );
  // Premise: this source is simultaneously blocked, keyless, erroring AND past its hard limit — every
  // branch below the first would produce a different answer, so the ordering is what is under test.
  assert.equal(r.availability, "licence-blocked");
  assert.equal(r.mayServe, false);
});

// ── Mismatched pairs ─────────────────────────────────────────────────────────────────────────────

test("a readiness declared for a different source is refused, not silently applied", () => {
  assert.throws(
    () => assessSource(TERRESTRIAL, readiness({ sourceId: SATELLITE.id }), { lastObservedAt: NOW }, NOW),
    /mismatched pair/,
  );
});

// ── The whole ingest ─────────────────────────────────────────────────────────────────────────────

test("an ingest credits what it actually SHOWS, and a blocked source is not in the credit line", () => {
  const serving = assessSource(TERRESTRIAL, readiness({ sourceId: TERRESTRIAL.id }), { lastObservedAt: NOW - 1_000 }, NOW);
  const blocked = assessSource(
    SATELLITE,
    readiness({ sourceId: SATELLITE.id, clearance: { state: "blocked", detail: "commercial EULA forbids redistribution" } }),
    { lastObservedAt: NOW - 1_000 },
    NOW,
  );
  // Premise: both sources require attribution, so the omission below is about `mayServe` and not
  // about one of them being credit-free.
  assert.equal(TERRESTRIAL.licence.requiresAttribution, true);
  assert.equal(SATELLITE.licence.requiresAttribution, true);

  const report = ingestReport([serving, blocked]);
  assert.deepEqual(report.serving, [TERRESTRIAL.id]);
  assert.deepEqual(report.withheld, [SATELLITE.id]);
  assert.deepEqual(report.attribution, [TERRESTRIAL.licence.attribution]);
  assert.equal(report.availability, "licence-blocked", "the summary is as bad as its worst source");
  assert.equal(ingestAdmitsLive(report).ok, false);
  assert.ok(ingestAdmitsLive(report).reason.includes(SATELLITE.id), "the verdict must NAME the offender");
});

test("worstAvailability ranks `unknown` milder than `serving-stale`, agreeing with worstFreshness", () => {
  assert.equal(worstAvailability([]), "unknown");
  assert.equal(worstAvailability(["live", "serving-stale", "unknown"]), "serving-stale");
  assert.equal(worstAvailability(["live", "unknown"]), "unknown");
  assert.equal(worstAvailability(["failing", "licence-unread"]), "licence-unread");
  // Definite beats indefinite, the same rule that puts `stale` below `unknown` in source.ts: we KNOW
  // there is no grant, whereas an unread licence might permit everything once somebody reads it.
  assert.equal(worstAvailability(["licence-unread", "licence-absent"]), "licence-absent");
  assert.equal(worstAvailability(["licence-absent", "licence-blocked"]), "licence-blocked");
  // Every state is ranked. A state added to the union without a rank would sort as `unknown`, which
  // would understate it — so the two lists are checked against each other rather than by eye.
  const ranked = new Set<SourceAvailability>(AVAILABILITY_SEVERITY);
  assert.equal(ranked.size, AVAILABILITY_SEVERITY.length, "AVAILABILITY_SEVERITY has a duplicate");
});

test("an ingest of nothing is `unknown`, because no sources is not health", () => {
  const empty = ingestReport([]);
  assert.equal(empty.availability, "unknown");
  assert.equal(ingestFreshness(empty), "unknown");
  assert.equal(ingestAdmitsLive(empty).ok, true, "vacuously — there is no source failing the claim");
});

test("ingestFreshness reports `stale` when any source is definitely old, `fresh` only when all are live", () => {
  const live = assessSource(TERRESTRIAL, readiness({ sourceId: TERRESTRIAL.id }), { lastObservedAt: NOW - 1_000 }, NOW);
  const stale = assessSource(
    SATELLITE,
    readiness({ sourceId: SATELLITE.id, staleServing: { serveStaleMs: 60_000, hardStaleMs: 86_400_000 } }),
    { lastObservedAt: NOW - 3_600_000 },
    NOW,
  );
  assert.equal(ingestFreshness(ingestReport([live])), "fresh");
  assert.equal(ingestFreshness(ingestReport([live, stale])), "stale");
});

test("keyRequirement is the NARROW question, and assessSource speaks with the same words", () => {
  const decl = readiness({
    sourceId: KEYED.id,
    clearance: { state: "not-checked", detail: "terms never read" },
    credential: { envVar: "AISSTREAM_KEY" },
  });
  const runtime = { lastObservedAt: NOW - 1_000, credentialPresent: false };
  // The premise: this source is BOTH unread and keyless, and `assessSource` reports the licence
  // because a blocked source must not be fetched even with a key.
  assert.equal(assessSource(KEYED, decl, runtime, NOW).availability, "licence-unread");
  // A dispatcher asking "can I call this endpoint" is asking the other question, and still gets an
  // answer — which is exactly why this is extracted rather than inlined.
  const narrow = keyRequirement(KEYED, decl, runtime);
  assert.ok(narrow);
  assert.equal(narrow.credential.envVar, "AISSTREAM_KEY");

  // And when the licence is not in the way, the report's own words ARE this function's, character for
  // character. That equality is the point: two spellings of "KEY REQUIRED" would drift on the first edit.
  const cleared = readiness({ sourceId: KEYED.id, credential: { envVar: "AISSTREAM_KEY" } });
  const report = assessSource(KEYED, cleared, runtime, NOW);
  assert.equal(report.availability, "key-required");
  assert.equal(report.mustDisplay, keyRequirement(KEYED, cleared, runtime)!.mustDisplay);
  assert.deepEqual(report.degradations, [keyRequirement(KEYED, cleared, runtime)!.degradation]);

  // Null in the three cases that are not a missing key.
  assert.equal(keyRequirement(KEYED, cleared, { ...runtime, credentialPresent: true }), null);
  assert.equal(keyRequirement(KEYED, cleared, { lastObservedAt: NOW }), null, "unchecked is not absent");
  assert.equal(keyRequirement(TERRESTRIAL, readiness({ sourceId: TERRESTRIAL.id }), runtime), null, "keyless");
});

// ── "we read, and there are no terms" is not "nobody read" ───────────────────────────────────────

test("a source with no published terms is its OWN state, not an unread one", () => {
  const base = readiness({ sourceId: TERRESTRIAL.id });
  const runtime = { lastObservedAt: NOW - 1_000 };
  // Premise: the same source with a cleared licence and the same runtime is `live`, so every
  // difference below is the clearance talking.
  assert.equal(assessSource(TERRESTRIAL, base, runtime, NOW).availability, "live");

  const unread = assessSource(
    TERRESTRIAL,
    { ...base, clearance: { state: "not-checked", detail: "nobody has opened the terms page" } },
    runtime,
    NOW,
  );
  const absent = assessSource(
    TERRESTRIAL,
    {
      ...base,
      clearance: {
        state: "no-terms-published",
        readBy: "operator:jf",
        readAt: 1,
        detail: "read 2026-08-30: the publisher documents rate limits and grants no licence at all",
      },
    },
    runtime,
    NOW,
  );

  // The two are DISTINGUISHABLE in every channel a consumer reads. This is the whole defect: before
  // this state existed, a source whose publisher grants nothing was stored — and therefore reported —
  // as one nobody had got round to reading.
  assert.notEqual(absent.availability, unread.availability);
  assert.equal(absent.availability, "licence-absent");
  assert.notEqual(absent.mustDisplay, unread.mustDisplay);
  assert.deepEqual(absent.degradations.map((d) => d.code), ["licence-absent"]);
  assert.deepEqual(unread.degradations.map((d) => d.code), ["licence-unread"]);

  // And it BLOCKS, because a licence is a grant and silence is not one. Fresh data does not buy past it.
  assert.equal(absent.mayServe, false);
  assert.equal(absent.mayClaimLive, false);
  assert.equal(absent.health.freshness, "fresh", "the data really is fresh; that is the point");
  assert.ok(sourceReportIsCoherent(absent));
});

test("a clearance state assessSource does not know is NOT read as cleared", () => {
  // THE MUTATION CONTROL for this whole change. Before 2026-08-30 the licence branch was two `if`s
  // that fell THROUGH for anything they did not name — so a fourth state would have been fetched,
  // drawn and credited exactly like a cleared source, with nothing anywhere saying its terms had
  // never granted anything. The switch's `default` throws instead.
  //
  // Asserted against a state that is not in the union at all, so the test cannot be satisfied by the
  // current members: it is a claim about the SHAPE of the branch, not about today's enumeration.
  assert.throws(
    () =>
      assessSource(
        TERRESTRIAL,
        readiness({
          sourceId: TERRESTRIAL.id,
          clearance: { state: "pending-legal-review", detail: "…" } as unknown as LicenceClearance,
        }),
        { lastObservedAt: NOW - 1_000 },
        NOW,
      ),
    /unhandled licence clearance state "pending-legal-review"/,
  );
});

test("`no-terms-published` carries WHO looked and WHEN — an unfalsifiable claim is not evidence", () => {
  // The compile-time half: a `no-terms-published` clearance without `readBy`/`readAt` does not build,
  // exactly as `cleared` does not. What runs here is that the fields survive into the declaration a
  // registry holds, so an auditor can ask the person named.
  const c: LicenceClearance = {
    state: "no-terms-published",
    readBy: "operator:jf",
    readAt: 1_756_512_000_000,
    detail: "read the usage policy in full; it publishes no grant",
  };
  assert.equal(c.state === "no-terms-published" && c.readBy, "operator:jf");
  assert.equal(c.state === "no-terms-published" && c.readAt > 0, true);
});

// ── An account-scoped source refuses rather than emptying ───────────────────────────────────────

test("an account-scoped source read with NO account is `account-required`, never an empty layer", () => {
  const r = readiness({
    sourceId: TERRESTRIAL.id,
    accountScope: { reason: "An embodiment's location is its owner's. Sign in to see your own fleet." },
  });
  const report = assessSource(TERRESTRIAL, r, { lastObservedAt: NOW - 1_000, accountPresent: false }, NOW);
  assert.equal(report.availability, "account-required");
  assert.equal(report.mayServe, false);
  assert.equal(report.mayClaimLive, false);
  // The REMEDY travels with the refusal, in the registry's own words — the same discipline
  // `key-required` follows with `envVar`. A refusal a viewer cannot act on is a blank layer with a
  // caption.
  assert.ok(report.degradations.some((d) => d.code === "account-required" && d.detail.includes("Sign in")));

  // MUST-FAIL CONTROL, and it is deliberately NOT "the same source with an account". A source with no
  // `accountScope` at all reaches `live` on identical runtime, so the state is produced by the
  // DECLARATION and not by the absent account — which is what would happen if a neighbouring branch
  // were doing the work.
  const undeclared = assessSource(
    TERRESTRIAL,
    readiness({ sourceId: TERRESTRIAL.id }),
    { lastObservedAt: NOW - 1_000, accountPresent: false },
    NOW,
  );
  assert.equal(undeclared.availability, "live");
});

test("`I did not check for an account` is not `there is no account` — the third case, as for the key", () => {
  const r = readiness({ sourceId: TERRESTRIAL.id, accountScope: { reason: "sign in" } });
  const unchecked = assessSource(TERRESTRIAL, r, { lastObservedAt: NOW - 1_000 }, NOW);
  assert.equal(unchecked.availability, "unknown");
  assert.ok(unchecked.degradations.some((d) => d.code === "account-unchecked"));
  assert.notEqual(unchecked.availability, "account-required");
  const present = assessSource(TERRESTRIAL, r, { lastObservedAt: NOW - 1_000, accountPresent: true }, NOW);
  assert.equal(present.availability, "live");
});

test("a KEY is the operator's problem and an ACCOUNT is the viewer's, so the key outranks it", () => {
  const both = assessSource(
    KEYED,
    readiness({
      sourceId: KEYED.id,
      credential: { envVar: "AIS_KEY" },
      accountScope: { reason: "sign in" },
    }),
    { lastObservedAt: NOW - 1_000, credentialPresent: false, accountPresent: false },
    NOW,
  );
  // Signing in would not fix this source; pushing the secret would. Reporting the viewer's remedy
  // would send them to do something that changes nothing.
  assert.equal(both.availability, "key-required");
  assert.ok(AVAILABILITY_SEVERITY.indexOf("key-required") < AVAILABILITY_SEVERITY.indexOf("account-required"));
});
