// The timeline lens as a scene. Positions are asserted against the AXIS'S OWN definition — an event's x
// is where the linear map from [earliest, latest] onto the content box puts it — restated here rather
// than read off the compiler's output.
import { strict as assert } from "node:assert";
import { test } from "node:test";

import type { SceneNode } from "@commandagi/2d-core/2d/scene";
import {
  compileTimelineScene,
  parseEventDate,
  parseTimeline,
  shortDate,
  timelineContentWidth,
  timelinePositions,
} from "./timeline.js";
import { DEFAULT_LENS_PALETTE, type LensCompileInput } from "./contract.js";

const EVENTS = {
  events: [
    { id: "a", date: "2020-01-01", label: "start" },
    { id: "b", date: "2021-01-01", label: "middle" },
    { id: "c", date: "2030-01-01", label: "end" },
  ],
  links: [{ from: "a", to: "c" }],
};

const H = 200;
const input = (data: unknown, extra: Partial<LensCompileInput> = {}): LensCompileInput => ({
  data,
  extent: { width: timelineContentWidth(3, 600), height: H },
  palette: DEFAULT_LENS_PALETTE,
  ...extra,
});

const childrenOf = (n: SceneNode | undefined): SceneNode[] => (n?.kind === "group" ? n.children : []);
const find = (nodes: readonly SceneNode[], id: string) => nodes.find((n) => n.id === id);

test("every alias a saved document may use is still read", () => {
  const labels = (d: unknown) => parseTimeline(d)!.events.map((e) => e.label);
  // The event array is `events`, `items`, `points` — or the document itself.
  for (const key of ["events", "items", "points"]) {
    assert.deepEqual(labels({ [key]: [{ date: 1, label: "L" }] }), ["L"]);
  }
  assert.deepEqual(labels([{ date: 1, label: "L" }]), ["L"]);

  // The date is date/t/when/time/year…
  for (const key of ["date", "t", "when", "time", "year"]) {
    assert.equal(parseTimeline({ events: [{ [key]: 1999, label: "x" }] })!.events[0]!.ts, 1999);
  }
  // …the label is label/title/name, defaulting to the id…
  assert.deepEqual(labels({ events: [{ date: 1, title: "T" }] }), ["T"]);
  assert.deepEqual(labels({ events: [{ date: 1, name: "N" }] }), ["N"]);
  assert.deepEqual(labels({ events: [{ date: 1, id: "the-id" }] }), ["the-id"]);
  // …and the note is note/description.
  assert.equal(parseTimeline({ events: [{ date: 1, note: "n" }] })!.events[0]!.note, "n");
  assert.equal(parseTimeline({ events: [{ date: 1, description: "d" }] })!.events[0]!.note, "d");

  // Links come from links/causal/chain, with from/source/s and to/target/t.
  for (const key of ["links", "causal", "chain"]) {
    const d = { events: [{ id: "a", date: 1 }, { id: "b", date: 2 }], [key]: [{ from: "a", to: "b" }] };
    assert.deepEqual(parseTimeline(d)!.links, [[0, 1]]);
  }
  const alt = { events: [{ id: "a", date: 1 }, { id: "b", date: 2 }], links: [{ source: "a", target: "b" }] };
  assert.deepEqual(parseTimeline(alt)!.links, [[0, 1]]);

  assert.equal(parseTimeline({}), null);
  assert.equal(parseTimeline({ events: [] }), null);
  assert.equal(parseTimeline({ events: ["not an object"] }), null);
});

test("a date is read from anything Date.parse knows, or from a bare number", () => {
  assert.equal(parseEventDate("2020-01-01"), Date.parse("2020-01-01"));
  assert.equal(parseEventDate("1990"), Date.parse("1990"), "a bare year STRING is a date");
  // …but a bare year NUMBER is taken as epoch milliseconds, so `{year: 1990}` is 1.99 seconds after
  // 1970 while `{year: "1990"}` is the year 1990. Both are the renderer's existing behaviour and are
  // preserved; a set of numeric years still orders and spaces correctly among ITSELF, and `shortDate`
  // shows the raw text, which is why it has never been visible. Mixing the two forms in one document
  // is what it cannot survive.
  assert.equal(parseEventDate(1990), 1990);
  assert.notEqual(parseEventDate(1990), parseEventDate("1990"));
  assert.equal(parseEventDate("nonsense"), null);
  assert.equal(parseEventDate(null), null);
  // An undated event still shows — it just cannot be placed by time.
  assert.equal(parseTimeline({ events: [{ label: "whenever" }] })!.events[0]!.ts, null);
});

test("a fully dated timeline is REORDERED chronologically; a partly dated one keeps its order", () => {
  const shuffled = parseTimeline({
    events: [{ id: "c", date: "2030-01-01" }, { id: "a", date: "2020-01-01" }, { id: "b", date: "2021-01-01" }],
  })!;
  assert.deepEqual(shuffled.events.map((e) => e.id), ["a", "b", "c"]);

  const mixed = parseTimeline({ events: [{ id: "c", date: "2030-01-01" }, { id: "u" }, { id: "a", date: "2020-01-01" }] })!;
  assert.deepEqual(mixed.events.map((e) => e.id), ["c", "u", "a"], "one undated event and time ordering is off");
});

test("a link resolves against the REORDERED list — a documented quirk, pinned so it cannot drift", () => {
  // Named by id, a link means what it says whatever the order.
  const byId = parseTimeline({
    events: [{ id: "late", date: "2030-01-01" }, { id: "early", date: "2020-01-01" }],
    links: [{ from: "late", to: "early" }],
  })!;
  assert.deepEqual(byId.events.map((e) => e.id), ["early", "late"]);
  assert.deepEqual(byId.links, [[1, 0]], "late → early survives the reorder");

  // Named by NUMBER, it does not: `{from: 0}` is the earliest event, not the first one written. This is
  // the renderer's existing behaviour and changing it would silently re-point every saved document that
  // uses numeric refs — so it is preserved, and callers who mean a specific event should use its id.
  const byIndex = parseTimeline({
    events: [{ id: "late", date: "2030-01-01" }, { id: "early", date: "2020-01-01" }],
    links: [{ from: 0, to: 1 }],
  })!;
  assert.deepEqual(byIndex.links, [[0, 1]], "0 → 1 in CHRONOLOGICAL order, i.e. early → late");
  assert.equal(byIndex.events[0]!.id, "early");

  // A link to nowhere, or to itself, is dropped rather than drawn as a stub.
  assert.deepEqual(parseTimeline({ events: [{ id: "a", date: 1 }], links: [{ from: "a", to: "ghost" }] })!.links, []);
  assert.deepEqual(parseTimeline({ events: [{ id: "a", date: 1 }], links: [{ from: "a", to: "a" }] })!.links, []);
});

test("a dated event lands where the axis's own linear map puts it", () => {
  const events = parseTimeline({
    events: [{ date: "2000-01-01" }, { date: "2010-01-01" }, { date: "2020-01-01" }],
  })!.events;
  const contentW = 1000;
  const xs = timelinePositions(events, contentW);
  // Restated from the rule: 24px of padding each side, then proportional placement over the span.
  const min = events[0]!.ts!;
  const max = events[2]!.ts!;
  const span = contentW - 48;
  events.forEach((e, i) => {
    assert.ok(Math.abs(xs[i]! - (24 + ((e.ts! - min) / (max - min)) * span)) < 1e-9, `x${i}`);
  });
  // A decade is a decade: the middle event is not merely "second", it is where 2010 falls.
  assert.ok(Math.abs(xs[1]! - (xs[0]! + xs[2]!) / 2) < span * 0.01);
});

test("events that would collide are pushed apart, and undated ones are spaced evenly", () => {
  // Two events a day apart and one a century later: proportional placement would overlap the first two.
  const crowded = parseTimeline({
    events: [{ date: "2000-01-01" }, { date: "2000-01-02" }, { date: "2100-01-01" }],
  })!.events;
  const xs = timelinePositions(crowded, 1000);
  assert.ok(xs[1]! - xs[0]! >= 44 - 1e-9, `separated: ${xs[1]! - xs[0]!}`);
  assert.ok(Math.abs(xs[1]! - xs[0]! - 44) < 1e-6, "by exactly the floor, not by even spacing");

  // With any date missing, time ordering is meaningless and the axis becomes an ordinal one.
  const undated = parseTimeline({ events: [{ label: "a" }, { label: "b" }, { label: "c" }] })!.events;
  const even = timelinePositions(undated, 1000);
  assert.deepEqual(even, [24, 24 + (1000 - 48) / 2, 976]);

  // A single event is CENTRED — the degenerate case where a span of zero would otherwise divide.
  assert.deepEqual(timelinePositions(parseTimeline({ events: [{ date: 5 }] })!.events, 1000), [500]);
});

test("the content box grows until every event has label room, and never shrinks below the viewport", () => {
  // Restated: 24px padding each side, 96px per event, plus one more 96px of tail room.
  assert.equal(timelineContentWidth(3, 100), 24 * 2 + 2 * 96 + 96);
  assert.equal(timelineContentWidth(3, 5000), 5000, "a wide viewport is filled, not letterboxed");
});

test("a date reads as a date, and a bare year stays a bare year", () => {
  assert.equal(shortDate({ id: "a", ts: Date.parse("2020-03-04"), raw: "2020-03-04", label: "" }), "2020-03-04");
  assert.equal(shortDate({ id: "a", ts: 1999, raw: "1999", label: "" }), "1999", "not 1970-01-01");
  assert.equal(shortDate({ id: "a", ts: null, raw: "sometime in the third age", label: "" }), "sometime in ");
});

test("the scene draws an axis, a stem per event, and an arrowhead the substrate owns", () => {
  const scene = compileTimelineScene(input(EVENTS))!;
  const axis = find(scene.nodes, "axis")!;
  assert.equal(axis.kind, "path");
  if (axis.kind === "path") {
    const sp = axis.path.subpaths[0]!;
    assert.equal(sp.start.y, H / 2, "the axis is the vertical middle of the box");
    assert.equal(sp.start.x, 8);
  }

  // The SVG `<marker>` is gone: an arrowhead is a real closed triangle, so a rasterizer gets one too.
  const links = childrenOf(find(scene.nodes, "links"));
  assert.deepEqual(links.map((n) => n.id), ["link-0", "link-arrow-0"]);
  const arrow = links[1]!;
  assert.equal(arrow.kind, "path");
  if (arrow.kind === "path") {
    const sp = arrow.path.subpaths[0]!;
    assert.equal(sp.closed, true);
    assert.equal(sp.segments.length, 2, "three points");
  }

  // Events alternate above and below the axis so two labels can never collide.
  const events = childrenOf(find(scene.nodes, "events"));
  assert.equal(events.length, 3);
  const stemY = (i: number) => {
    const stem = childrenOf(events[i]).find((n) => n.id === `stem-${i}`)!;
    return stem.kind === "path" ? stem.path.subpaths[0]!.start.y : NaN;
  };
  assert.ok(stemY(0) < H / 2, "the first is above");
  assert.ok(stemY(1) === H / 2, "the second's stem starts at the axis and runs down");
});

test("a label is centred on its event and anchored clear of the axis", () => {
  const scene = compileTimelineScene(input(EVENTS))!;
  const xs = timelinePositions(parseTimeline(EVENTS)!.events, timelineContentWidth(3, 600));
  childrenOf(find(scene.nodes, "events")).forEach((g, i) => {
    const name = childrenOf(g).find((n) => n.id === `label-${i}`)!;
    assert.equal(name.kind, "text");
    if (name.kind !== "text") return;
    assert.ok(name.layout.digest.length > 0, "a real TextLayoutPlan");
    assert.ok(Math.abs(name.origin.x + name.layout.width / 2 - xs[i]!) < 1e-9, "horizontally centred");
    const first = name.layout.lines[0]!;
    const baseline = name.origin.y + first.baseline;
    const above = i % 2 === 0;
    const labelY = above ? H / 2 - 16 : H / 2 + 16;
    if (above) assert.ok(Math.abs(baseline - (labelY - 4)) < 1e-9, "it SITS on the anchor above the axis");
    else assert.ok(name.origin.y >= labelY + 4 - 1e-9, "and hangs from it below");
  });
});

test("hover and highlight are INPUTS: the same nodes, different values", () => {
  const plain = compileTimelineScene(input(EVENTS))!;
  const hovered = compileTimelineScene(input(EVENTS, { interaction: { hover: 1 } }))!;
  const groupOpacity = (s: typeof plain, i: number) =>
    childrenOf(find(s.nodes, "events")).find((n) => n.id === `event-${i}`)?.opacity;
  assert.equal(groupOpacity(plain, 0), 1);
  assert.equal(groupOpacity(hovered, 0), 0.4, "an unrelated event recedes");
  assert.equal(groupOpacity(hovered, 1), 1);
  // The a→c link does not touch event 1, so it dims too.
  assert.equal(childrenOf(find(hovered.nodes, "links")).find((n) => n.id === "link-0")?.opacity, 0.12);
  assert.deepEqual(
    childrenOf(find(plain.nodes, "events")).map((n) => n.id),
    childrenOf(find(hovered.nodes, "events")).map((n) => n.id),
  );
  assert.equal(groupOpacity(compileTimelineScene(input(EVENTS, { interaction: { hover: 1, highlighted: [0] } }))!, 0), 1);
});

test("a box too small for the padding returns null rather than a negative axis", () => {
  assert.equal(compileTimelineScene(input(EVENTS, { extent: { width: 40, height: H } })), null);
  assert.equal(compileTimelineScene(input(EVENTS, { extent: { width: 600, height: 0 } })), null);
});

test("an unreadable palette token THROWS instead of drawing the wrong colour", () => {
  assert.throws(
    () => compileTimelineScene(input(EVENTS, { palette: { ...DEFAULT_LENS_PALETTE, lineStrong: "#gg" } })),
    /lineStrong/,
  );
});
