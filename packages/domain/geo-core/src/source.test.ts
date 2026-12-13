import assert from "node:assert/strict";
import { test } from "node:test";
import { SATELLITE, TERRESTRIAL, UNDECLARED } from "./fixtures.js";
import {
  collectAttribution,
  observationFreshness,
  sourceAttribution,
  sourceHealth,
  sourceMayBackLive,
  sourceStreamPaths,
  STREAM_INTEGRAL_SUFFIX,
  STREAM_TAIL_SUFFIX,
  worstFreshness,
} from "./source.js";

test("a source is addressed as a stream: a .jsonl integral and a .latest.json tail", () => {
  const s = sourceStreamPaths("sources/ais-terrestrial", "positions");
  assert.equal(s.integral, "sources/ais-terrestrial/positions.jsonl");
  assert.equal(s.tail, "sources/ais-terrestrial/positions.latest.json");
  assert.ok(s.integral.endsWith(STREAM_INTEGRAL_SUFFIX));
  assert.ok(s.tail.endsWith(STREAM_TAIL_SUFFIX));
  // The two filenames share a channel stem and state their byte format.
  assert.equal(s.tail, s.integral.replace(/\.jsonl$/, ".latest.json"));
});

test("sourceStreamPaths refuses malformed inputs rather than producing a path that resolves to nothing", () => {
  assert.throws(() => sourceStreamPaths("sources/x/", "positions"), /trailing slash/);
  assert.throws(() => sourceStreamPaths("", "positions"), /non-empty/);
  assert.throws(() => sourceStreamPaths("sources/x", "positions.jsonl"), /bare id/);
  assert.throws(() => sourceStreamPaths("sources/x", "a/b"), /bare id/);
});

test("freshness has THREE answers, and unknown is not a rounding of the other two", () => {
  const now = 1_000_000;
  // With a TTL: fresh inside it, stale outside it.
  assert.equal(observationFreshness({ occurredAt: now - 30_000 }, now, 60_000), "fresh");
  assert.equal(observationFreshness({ occurredAt: now - 90_000 }, now, 60_000), "stale");
  // With NO TTL and no expiry: unknown. Not fresh (nobody promised), not stale (nothing expired).
  assert.equal(observationFreshness({ occurredAt: now - 30_000 }, now), "unknown");
  assert.equal(observationFreshness({ occurredAt: now - 9_000_000 }, now), "unknown");
  // An observation's own expiry WINS over the source's default, in both directions.
  assert.equal(
    observationFreshness({ occurredAt: now - 5_000_000, expiresAt: now + 1 }, now, 1_000),
    "fresh",
  );
  assert.equal(
    observationFreshness({ occurredAt: now, expiresAt: now - 1 }, now, 10_000_000),
    "stale",
  );
});

test("worstFreshness: stale beats unknown, and an empty set is unknown rather than fresh", () => {
  assert.equal(worstFreshness(["fresh", "fresh"]), "fresh");
  assert.equal(worstFreshness(["fresh", "unknown"]), "unknown");
  assert.equal(worstFreshness(["unknown", "stale"]), "stale");
  assert.equal(worstFreshness(["fresh", "stale", "unknown"]), "stale");
  assert.equal(worstFreshness([]), "unknown");
});

test("a source that has never reported is unknown; one that is erroring is stale", () => {
  const now = 1_000_000;
  const never = sourceHealth(TERRESTRIAL, {}, now);
  assert.equal(never.freshness, "unknown");
  assert.equal(never.lastObservedAt, undefined);

  const erroring = sourceHealth(
    TERRESTRIAL,
    { lastObservedAt: now - 1_000, lastError: "ECONNRESET" },
    now,
  );
  assert.equal(erroring.freshness, "stale", "a failing reader's newest datum is not current");
  assert.equal(erroring.lastError, "ECONNRESET");

  const healthy = sourceHealth(
    TERRESTRIAL,
    { lastObservedAt: now - 5_000, lastAttemptAt: now },
    now,
  );
  assert.equal(healthy.freshness, "fresh");
});

test("only a FRESH source may back a live claim — unknown fails too", () => {
  const now = 1_000_000;
  assert.equal(
    sourceMayBackLive(sourceHealth(TERRESTRIAL, { lastObservedAt: now - 5_000 }, now)),
    true,
  );
  assert.equal(
    sourceMayBackLive(sourceHealth(TERRESTRIAL, { lastObservedAt: now - 500_000 }, now)),
    false,
  );
  // UNDECLARED has no defaultTtlMs, so a recent observation still grades `unknown` — and unknown
  // does not earn a live badge. The remedy is for the source to declare a TTL, not for us to guess.
  const recentButUndeclared = sourceHealth(UNDECLARED, { lastObservedAt: now - 100 }, now);
  assert.equal(recentButUndeclared.freshness, "unknown");
  assert.equal(sourceMayBackLive(recentButUndeclared), false);
});

test("attribution is per-source, required when the licence says so, and deduplicated stably", () => {
  assert.equal(sourceAttribution(TERRESTRIAL), "© Terrestrial AIS Cooperative, CC BY 4.0");
  assert.equal(sourceAttribution(UNDECLARED), null, "CC0 requires no attribution");

  const credits = collectAttribution([TERRESTRIAL, SATELLITE, UNDECLARED, TERRESTRIAL]);
  assert.deepEqual(credits, [
    "© Terrestrial AIS Cooperative, CC BY 4.0",
    "Satellite AIS © Orbital Data Ltd",
  ]);
});
