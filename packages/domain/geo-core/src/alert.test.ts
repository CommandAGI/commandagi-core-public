import assert from "node:assert/strict";
import { test } from "node:test";
import { VESSEL } from "./fixtures.js";
import {
  evaluateAlert,
  predicateWatchesStaleness,
  type AlertContext,
  type GeoAlert,
} from "./alert.js";

const PORT_AREA = { kind: "circle" as const, center: { lat: 51.95, lon: 4.14 }, radiusM: 8_000 };
const INSIDE = { lat: 51.95, lon: 4.16 };
const OUTSIDE = { lat: 52.4, lon: 4.9 };

function alert(over: Partial<GeoAlert> = {}): GeoAlert {
  return {
    id: "a1",
    label: "vessel in port",
    subject: VESSEL.ref,
    sourceIds: ["ais-terrestrial"],
    predicate: { kind: "within", area: PORT_AREA },
    onUnknown: "hold",
    ...over,
  };
}

function ctx(over: Partial<AlertContext> = {}): AlertContext {
  return {
    position: INSIDE,
    previous: null,
    attributes: {},
    freshness: { "ais-terrestrial": "fresh" },
    ...over,
  };
}

test("level and edge predicates are different things", () => {
  assert.equal(evaluateAlert(alert(), ctx()).kind, "fired");
  assert.equal(evaluateAlert(alert(), ctx({ position: OUTSIDE })).kind, "clear");

  const enters = alert({ predicate: { kind: "enters", area: PORT_AREA } });
  assert.equal(evaluateAlert(enters, ctx({ previous: OUTSIDE, position: INSIDE })).kind, "fired");
  assert.equal(evaluateAlert(enters, ctx({ previous: INSIDE, position: INSIDE })).kind, "clear");

  const exits = alert({ predicate: { kind: "exits", area: PORT_AREA } });
  assert.equal(evaluateAlert(exits, ctx({ previous: INSIDE, position: OUTSIDE })).kind, "fired");
  assert.equal(evaluateAlert(exits, ctx({ previous: OUTSIDE, position: OUTSIDE })).kind, "clear");
});

test("a transition with only one sample is UNKNOWN, never 'it did not enter'", () => {
  const enters = alert({ predicate: { kind: "enters", area: PORT_AREA } });
  const r = evaluateAlert(enters, ctx({ previous: null, position: INSIDE }));
  assert.equal(r.kind, "unknown");
  if (r.kind === "unknown") assert.match(r.reason, /needs two samples/);
});

test("onUnknown is applied ONCE, at the end, and all three policies are honoured", () => {
  const noPosition = ctx({ position: null });
  assert.equal(evaluateAlert(alert({ onUnknown: "hold" }), noPosition).kind, "unknown");
  assert.equal(evaluateAlert(alert({ onUnknown: "suppress" }), noPosition).kind, "clear");

  const fired = evaluateAlert(alert({ onUnknown: "fire" }), noPosition);
  assert.equal(fired.kind, "fired");
  if (fired.kind === "fired") assert.match(fired.detail, /onUnknown=fire/, "the reason survives into the outcome");
});

test("a STALE source makes an alert unevaluable, and the reason names the source", () => {
  const r = evaluateAlert(alert(), ctx({ freshness: { "ais-terrestrial": "stale" } }));
  assert.equal(r.kind, "unknown");
  if (r.kind === "unknown") assert.match(r.reason, /ais-terrestrial.*stale/);

  // UNKNOWN freshness is the third answer here too — it is not "fresh enough".
  const u = evaluateAlert(alert(), ctx({ freshness: { "ais-terrestrial": "unknown" } }));
  assert.equal(u.kind, "unknown");
  if (u.kind === "unknown") assert.match(u.reason, /unknown/);

  // A source with no freshness entry at all is unknown, not assumed fresh.
  assert.equal(evaluateAlert(alert(), ctx({ freshness: {} })).kind, "unknown");

  // A safety interlock reads that as breached.
  assert.equal(
    evaluateAlert(alert({ onUnknown: "fire" }), ctx({ freshness: { "ais-terrestrial": "stale" } })).kind,
    "fired",
  );
});

test("the alert that WATCHES staleness cannot be disabled by staleness", () => {
  const watcher = alert({
    label: "AIS feed down",
    predicate: { kind: "sourceStale", sourceId: "ais-terrestrial" },
  });
  assert.equal(predicateWatchesStaleness(watcher.predicate), true);
  assert.equal(evaluateAlert(watcher, ctx({ freshness: { "ais-terrestrial": "stale" } })).kind, "fired");
  assert.equal(evaluateAlert(watcher, ctx({ freshness: { "ais-terrestrial": "fresh" } })).kind, "clear");
  // `unknown` freshness is neither stale nor fresh, so the predicate itself cannot decide.
  const u = evaluateAlert(watcher, ctx({ freshness: { "ais-terrestrial": "unknown" } }));
  assert.equal(u.kind, "unknown");
});

test("attribute predicates, and an unobserved attribute is unknown rather than false", () => {
  const heavy = alert({
    predicate: { kind: "attribute", name: "draughtM", op: "gt", value: 12 },
  });
  assert.equal(evaluateAlert(heavy, ctx({ attributes: { draughtM: 13 } })).kind, "fired");
  assert.equal(evaluateAlert(heavy, ctx({ attributes: { draughtM: 11 } })).kind, "clear");
  const missing = evaluateAlert(heavy, ctx({ attributes: {} }));
  assert.equal(missing.kind, "unknown");
  if (missing.kind === "unknown") assert.match(missing.reason, /not observed/);
});

test("combinators are three-valued (Kleene), so a definite answer beats an unknown sibling", () => {
  const definiteFalse = { kind: "attribute" as const, name: "draughtM", op: "gt" as const, value: 100 };
  const undecidable = { kind: "attribute" as const, name: "absent", op: "gt" as const, value: 1 };
  const definiteTrue = { kind: "within" as const, area: PORT_AREA };

  // all: one definite false ⇒ false, even with an unknown present.
  assert.equal(
    evaluateAlert(alert({ predicate: { kind: "all", of: [definiteFalse, undecidable] } }), ctx({ attributes: { draughtM: 1 } })).kind,
    "clear",
  );
  // any: one definite true ⇒ true, even with an unknown present.
  assert.equal(
    evaluateAlert(alert({ predicate: { kind: "any", of: [undecidable, definiteTrue] } }), ctx()).kind,
    "fired",
  );
  // Otherwise the unknown propagates.
  assert.equal(
    evaluateAlert(alert({ predicate: { kind: "all", of: [definiteTrue, undecidable] } }), ctx()).kind,
    "unknown",
  );
  // not(unknown) stays unknown; not(true) is false.
  assert.equal(evaluateAlert(alert({ predicate: { kind: "not", of: undecidable } }), ctx()).kind, "unknown");
  assert.equal(evaluateAlert(alert({ predicate: { kind: "not", of: definiteTrue } }), ctx()).kind, "clear");
});

test("near() is distance, not containment", () => {
  const near = alert({ predicate: { kind: "near", point: { lat: 51.95, lon: 4.14 }, radiusM: 1_000 } });
  assert.equal(evaluateAlert(near, ctx({ position: { lat: 51.952, lon: 4.141 } })).kind, "fired");
  assert.equal(evaluateAlert(near, ctx({ position: INSIDE })).kind, "clear", "inside the port but >1 km away");
});
