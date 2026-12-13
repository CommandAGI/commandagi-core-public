import assert from "node:assert/strict";
import { test } from "node:test";
import { addEntityAlias, entityAliasSources } from "./entity.js";
import { OTHER_VESSEL } from "./fixtures.js";
import {
  assertCrosswalkTargets,
  buildCrosswalk,
  crosswalkAliases,
  crosswalkBatch,
  crosswalkCoverage,
  resolveCrosswalk,
  type CrosswalkDecl,
} from "./crosswalk.js";

const ASSERTED_AT = 1_756_000_000_000;

/**
 * The real divergence, from `packages/applets/geoeconomics/src/world.ts:206-210`: Comtrade's codes are
 * M49-BASED but diverge — USA is 842 and not 840, France 251 and not 250 — and `490` is Comtrade's
 * stand-in for Taiwan. `899` ("Areas, nes") is the aggregate the applet drops. Using the true table
 * rather than an invented one is what makes this a test of a fact and not of my own arithmetic.
 */
const COMTRADE: CrosswalkDecl = {
  id: "comtrade-reporter->iso3166-a2",
  sourceId: "un-comtrade",
  label: "UN Comtrade reporter code",
  entityKind: "country",
  assertedBy: "operator:jf",
  assertedAt: ASSERTED_AT,
  entries: { "842": "US", "251": "FR", "490": "TW", "156": "CN" },
  excluded: { "899": "Areas, nes — an aggregate, not a place" },
};

/** The US Census Schedule-C space over the same countries, so two id spaces meet one universe. */
const CENSUS: CrosswalkDecl = {
  id: "census-schedule-c->iso3166-a2",
  sourceId: "us-census",
  label: "US Census Schedule C country code",
  entityKind: "country",
  assertedBy: "operator:jf",
  assertedAt: ASSERTED_AT,
  entries: { "5700": "CN", "4279": "FR", "5830": "TW" },
};

// ── The three answers ────────────────────────────────────────────────────────────────────────────

test("an excluded code and an unmapped code are DIFFERENT answers", () => {
  const x = buildCrosswalk(COMTRADE);
  // The premise: the applet's line was `if (!iso2) continue`, which collapses exactly these two.
  const excluded = resolveCrosswalk(x, "899");
  const unmapped = resolveCrosswalk(x, "643");
  assert.equal(excluded.state, "excluded");
  assert.equal(unmapped.state, "unmapped");
  assert.notEqual(excluded.state, unmapped.state);
  assert.ok(excluded.state === "excluded" && excluded.reason.includes("aggregate"));
});

test("a resolution carries an ASSERTER, so an id binding is a claim somebody signed", () => {
  const x = buildCrosswalk(COMTRADE);
  const r = resolveCrosswalk(x, "842");
  assert.equal(r.state, "mapped");
  assert.ok(r.state === "mapped");
  assert.equal(r.entityId, "US");
  assert.deepEqual(r.alias, {
    sourceId: "un-comtrade",
    externalId: "842",
    assertedBy: "operator:jf",
    assertedAt: ASSERTED_AT,
  });
  // 840 is the ISO numeric for the US and is NOT Comtrade's code. A table that quietly accepted it
  // would be asserting a binding nobody made.
  assert.equal(resolveCrosswalk(x, "840").state, "unmapped");
});

test("a batch HANDS BACK the unmapped set instead of swallowing it", () => {
  const x = buildCrosswalk(COMTRADE);
  const rows = ["842", "899", "643", "156", "643", "842"];
  // Premise: the input really does contain all three categories and a duplicate of each.
  assert.equal(new Set(rows).size, 4);

  const b = crosswalkBatch(x, rows);
  assert.deepEqual([...b.mapped], [
    ["842", "US"],
    ["156", "CN"],
  ]);
  assert.deepEqual([...b.excluded.keys()], ["899"]);
  assert.deepEqual(b.unmapped, ["643"], "deduplicated, and in first-seen order");
});

// ── Table validation ─────────────────────────────────────────────────────────────────────────────

test("a table that maps a code AND excludes it contradicts itself and is refused", () => {
  assert.throws(
    () => buildCrosswalk({ ...COMTRADE, excluded: { "842": "also an aggregate?" } }),
    /contradicts itself/,
  );
});

test("an exclusion with no reason is refused — it is indistinguishable from a gap", () => {
  assert.throws(() => buildCrosswalk({ ...COMTRADE, excluded: { "899": "" } }), /no reason/);
});

test("an empty table, an empty code and a code mapping to nothing are all refused", () => {
  assert.throws(() => buildCrosswalk({ ...COMTRADE, entries: {} }), /entries is empty/);
  assert.throws(() => buildCrosswalk({ ...COMTRADE, entries: { "": "US" } }), /empty external id/);
  assert.throws(() => buildCrosswalk({ ...COMTRADE, entries: { "842": "" } }), /belongs in `excluded`/);
  assert.throws(() => buildCrosswalk({ ...COMTRADE, assertedBy: "" }), /assertedBy must be a non-empty/);
});

test("targets are checked against the universe ONCE, and every offender is named at once", () => {
  const x = buildCrosswalk({ ...COMTRADE, entries: { "842": "US", "251": "FR", "490": "TW", "156": "CN" } });
  const universe = new Set(["US", "FR", "CN"]);
  // Premise: exactly one target is outside this universe, so the message below is about TW alone.
  assert.equal([...new Set(Object.values(x.entries))].filter((id) => !universe.has(id)).length, 1);
  assert.throws(() => assertCrosswalkTargets(x, universe), /TW/);
  // And it passes against the universe that does contain it.
  assert.doesNotThrow(() => assertCrosswalkTargets(x, new Set(["US", "FR", "CN", "TW"])));
});

// ── Coverage: the silent half ────────────────────────────────────────────────────────────────────

test("a source that cannot talk about an entity says so, rather than reporting a smaller total", () => {
  const x = buildCrosswalk(COMTRADE);
  const universe = ["US", "FR", "TW", "CN", "RU", "DE"];
  const { covered, uncovered } = crosswalkCoverage(x, universe);
  // The premise this matters for: Comtrade genuinely has no Russia reporter row here, and today
  // nothing in the tree can distinguish "Russia traded nothing" from "we cannot ask about Russia".
  assert.deepEqual(covered, ["CN", "FR", "TW", "US"]);
  assert.deepEqual(uncovered, ["DE", "RU"]);
  assert.equal(covered.length + uncovered.length, universe.length, "coverage partitions the universe");
});

// ── One entity, three id spaces ──────────────────────────────────────────────────────────────────

test("several id spaces naming ONE entity become one alias list with each table's asserter attached", () => {
  const comtrade = buildCrosswalk(COMTRADE);
  const census = buildCrosswalk({ ...CENSUS, assertedBy: "operator:ab" });
  // The premise: Taiwan is `490` to Comtrade and `5830` to Census, two codes with nothing in common,
  // and this is the knowledge that lives only in prose in three separate files today.
  assert.equal(comtrade.entries["490"], "TW");
  assert.equal(census.entries["5830"], "TW");

  const aliases = crosswalkAliases([comtrade, census], "TW");
  assert.deepEqual(aliases, [
    { sourceId: "un-comtrade", externalId: "490", assertedBy: "operator:jf", assertedAt: ASSERTED_AT },
    { sourceId: "us-census", externalId: "5830", assertedBy: "operator:ab", assertedAt: ASSERTED_AT },
  ]);
  assert.deepEqual(crosswalkAliases([comtrade, census], "DE"), [], "an entity nobody's table names has no aliases");
});

test("the aliases a crosswalk produces are the ones `entity.ts` already accepts", () => {
  const comtrade = buildCrosswalk(COMTRADE);
  const census = buildCrosswalk(CENSUS);
  let e = OTHER_VESSEL;
  for (const alias of crosswalkAliases([comtrade, census], "CN")) e = addEntityAlias(e, alias);
  assert.deepEqual(entityAliasSources(e), ["un-comtrade", "us-census"]);
  // And `addEntityAlias`'s own refusal still fires through this path: a second, different Comtrade
  // code for the same entity is a split-or-merge decision, not an append.
  assert.throws(
    () => addEntityAlias(e, { sourceId: "un-comtrade", externalId: "158", assertedBy: "x", assertedAt: 1 }),
    /split or merge/,
  );
});

test("the inverse index lists several codes for one entity, sorted rather than as written", () => {
  const x = buildCrosswalk({
    ...COMTRADE,
    // A real shape: a source reporting one territory under two codes across a boundary change.
    entries: { "842": "US", "841": "US", "156": "CN" },
    excluded: undefined,
  });
  // The premise, and the reason `inverse` is sorted at all: these keys are integer-like, so the
  // object enumerates them ascending no matter what order the literal is written in. A "declaration
  // order" guarantee would be unmeetable here and meetable for a name-keyed table — the worst kind.
  assert.deepEqual(Object.keys(x.entries), ["156", "841", "842"]);
  assert.deepEqual(x.inverse.get("US"), ["841", "842"]);
  assert.deepEqual(x.inverse.get("CN"), ["156"]);
  assert.equal(x.inverse.get("TW"), undefined);
});
