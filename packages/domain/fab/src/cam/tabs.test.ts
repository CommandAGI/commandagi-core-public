/**
 * Holding tabs, tested on the two things that decide whether the part survives: WHERE the tabs land,
 * and whether the lift happens at exactly the tab boundary.
 *
 * The second one is the subtle bug. A tab that begins mid-segment and is only applied at the following
 * vertex is a tab of the wrong length in the wrong place — and every coordinate in the program is still
 * on the profile, so nothing looks wrong until the part comes off the machine with a cut through what
 * was supposed to hold it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { planTabs, tabbedLengthMm, tabbedPass, type Polygon } from "./tabs.js";

/** A 100×60 rectangle, perimeter 320 mm. Written out so the expectations below are arithmetic. */
const RECT: Polygon = [
  [0, 0],
  [100, 0],
  [100, 60],
  [0, 60],
];

/** A regular polygon — no segment long enough to be a "straight" at a useful tab length. */
function circle(r: number, n: number): Polygon {
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return [r * Math.cos(a), r * Math.sin(a)] as [number, number];
  });
}

test("the perimeter is the perimeter", () => {
  // Not this code's output: 2×(100+60) = 320.
  assert.equal(planTabs(RECT, { count: 4, lengthMm: 5, heightMm: 1 }).perimeterMm, 320);
});

test("four tabs on a rectangle land ONE PER SIDE, at the middle of each", () => {
  // The whole reason placement is not even spacing. A rectangle's four longest segments are its four
  // sides, and the midpoint of each is where a person would put a tab by hand.
  const plan = planTabs(RECT, { count: 4, lengthMm: 5, heightMm: 1 });
  assert.equal(plan.tabs.length, 4);
  assert.deepEqual(
    plan.tabs.map((t) => t.segment),
    [0, 1, 2, 3],
    "one tab per side",
  );
  assert.ok(plan.tabs.every((t) => t.onStraight));
  // Midpoints: side 0 is 0–100 so 50; side 1 is 100–160 so 130; side 2 is 160–260 so 210; side 3 is
  // 260–320 so 290.
  assert.deepEqual(
    plan.tabs.map((t) => t.atMm),
    [50, 130, 210, 290],
  );
  assert.deepEqual(plan.warnings, []);
});

test("EVEN SPACING would put a tab on a corner — this does not", () => {
  // The must-fail control for the placement rule. Evenly spaced tabs on a 320 mm rectangle sit at 40,
  // 120, 200 and 280; the second and fourth of those are 20 mm from a corner on a 60 mm side, and the
  // naive rule has no reason to avoid one at all. Prove the naive answer differs from ours, so this
  // test cannot pass for an implementation that just spaced them out.
  const plan = planTabs(RECT, { count: 4, lengthMm: 5, heightMm: 1 });
  const evenly = [0, 1, 2, 3].map((k) => (320 * (k + 0.5)) / 4);
  assert.deepEqual(evenly, [40, 120, 200, 280]);
  assert.notDeepEqual(
    plan.tabs.map((t) => t.atMm),
    evenly,
    "if these matched, the straight-segment rule is not running",
  );

  // And no tab is within the corner margin of an end of its segment.
  const sides = [
    { from: 0, to: 100 },
    { from: 100, to: 160 },
    { from: 160, to: 260 },
    { from: 260, to: 320 },
  ];
  for (const t of plan.tabs) {
    const s = sides[t.segment]!;
    assert.ok(t.startMm - s.from >= 1, `tab at ${t.atMm} is against the start of its side`);
    assert.ok(s.to - t.endMm >= 1, `tab at ${t.atMm} is against the end of its side`);
  }
});

test("a rounded part falls back to even spacing AND says so", () => {
  // A 40-sided polygon of radius 30 has segments about 4.7 mm long; a 5 mm tab plus corner margins
  // does not fit on one. Silently placing them anyway would leave nubs on the visible profile.
  const plan = planTabs(circle(30, 40), { count: 3, lengthMm: 5, heightMm: 1 });
  assert.equal(plan.tabs.length, 3);
  assert.ok(
    plan.warnings.some((w) => /nub on the finished edge/.test(w)),
    plan.warnings.join(" | "),
  );

  // THE CONTROL: the same part with SHORT tabs finds real straights and warns about nothing.
  const short = planTabs(circle(30, 40), { count: 3, lengthMm: 1.5, heightMm: 1 });
  assert.deepEqual(short.warnings, []);
  assert.ok(short.tabs.every((t) => t.onStraight));
});

test("a tab too short to hold is REFUSED, not shrunk", () => {
  // It breaks while the cutter is still in the slot — which is the exact failure tabs exist to prevent,
  // so accepting it would be worse than having no tabs at all.
  assert.throws(() => planTabs(RECT, { count: 4, lengthMm: 0.5, heightMm: 1 }), /under 1.5 mm/);
});

test("tabs that would leave the part attached are REFUSED", () => {
  // Eight 25 mm tabs on a 320 mm profile is 200 mm uncut. That is not a part with tabs.
  assert.throws(
    () => planTabs(RECT, { count: 8, lengthMm: 25, heightMm: 1 }),
    /more than half the loop would be uncut/,
  );
});

test("a tab too tall to snap out is a WARNING, not a refusal", () => {
  // It works; it just has to be sawn off, which is where the part usually gets damaged. That is the
  // operator's call, so it is a sentence rather than a locked control.
  const plan = planTabs(RECT, { count: 4, lengthMm: 5, heightMm: 5 });
  assert.equal(plan.tabs.length, 4);
  assert.ok(
    plan.warnings.some((w) => /snap out by hand/.test(w)),
    plan.warnings.join(" | "),
  );
});

test("the lift happens AT the tab boundary, not at the next vertex", () => {
  // THE BUG THIS FILE EXISTS FOR. A tab from 47.5 to 52.5 on side 0 must produce points at exactly
  // those two distances — x = 47.5 and x = 52.5 — with the Z change between them. An implementation
  // that only changed Z at a vertex would cut straight through the tab and every coordinate would
  // still be on the profile.
  const plan = planTabs(RECT, { count: 4, lengthMm: 5, heightMm: 1 });
  const moves = tabbedPass(RECT, plan, -3, -2);

  const xs = moves.filter((m) => Math.abs(m.y) < 1e-9).map((m) => m.x);
  assert.ok(
    xs.some((x) => Math.abs(x - 47.5) < 1e-9),
    `no point at the tab's leading edge; got ${xs.join(", ")}`,
  );
  assert.ok(
    xs.some((x) => Math.abs(x - 52.5) < 1e-9),
    "no point at the tab's trailing edge",
  );

  // Between them the tool is lifted; on either side it is at depth.
  const at = (x: number) => moves.find((m) => Math.abs(m.x - x) < 1e-9 && Math.abs(m.y) < 1e-9)!;
  assert.equal(at(52.5).z, -2, "the move ARRIVING at the trailing edge rides over the tab");
  assert.equal(at(52.5).overTab, true);
  assert.equal(at(47.5).z, -3, "the move arriving at the leading edge is still cutting");
  assert.equal(at(47.5).overTab, false);
  assert.equal(at(100).z, -3, "and it is back at depth by the corner");
});

test("the pass returns to depth after every tab, and visits every vertex", () => {
  const plan = planTabs(RECT, { count: 4, lengthMm: 5, heightMm: 1 });
  const moves = tabbedPass(RECT, plan, -3, -2);
  // Four corners plus two boundaries per tab plus the start.
  assert.equal(moves.filter((m) => m.overTab).length, 4, "one lifted move per tab");
  for (const corner of RECT) {
    assert.ok(
      moves.some((m) => Math.abs(m.x - corner[0]) < 1e-9 && Math.abs(m.y - corner[1]) < 1e-9),
      `corner ${corner} was skipped`,
    );
  }
});

test("a tab straddling the loop's seam is still one tab, in two pieces", () => {
  // The seam is where distance wraps from perimeter back to 0. A tab centred on it has a negative
  // start, and an implementation that did not normalise would either drop it or lift for the whole
  // loop. One tab, placed deliberately at the seam.
  const plan = {
    tabs: [{ atMm: 0, startMm: -2.5, endMm: 2.5, segment: 0, onStraight: true }],
    perimeterMm: 320,
    warnings: [],
  };
  const moves = tabbedPass(RECT, plan, -3, -2);

  // The tab covers 317.5→320 (the end of side 3, running down x=0 toward the origin) and 0→2.5 (the
  // start of side 0). BOTH pieces must lift. Without the wrap normalisation the span stays -2.5→2.5,
  // the second piece is found and the FIRST is not — the part is held by half a tab and the program
  // looks correct.
  // A move's z is the z of the move ARRIVING at its point, so the piece before the seam is the LAST
  // move — from (0, 2.5) down to the origin — and the piece after it is the move arriving at (2.5, 0).
  // The boundary point (0, 2.5) is correctly still at depth: that is where the tab begins.
  const last = moves[moves.length - 1]!;
  assert.equal(
    last.overTab,
    true,
    "the piece BEFORE the seam did not lift — the tab was cut in half",
  );
  assert.ok(
    Math.abs(last.x) < 1e-9 && Math.abs(last.y) < 1e-9,
    "the loop did not close at its start",
  );
  assert.ok(
    moves.some((m) => m.overTab && Math.abs(m.y) < 1e-9 && Math.abs(m.x - 2.5) < 1e-9),
    "the piece after the seam did not lift",
  );
  assert.ok(
    moves.some((m) => !m.overTab && Math.abs(m.x) < 1e-9 && Math.abs(m.y - 2.5) < 1e-9),
    "the tab's far boundary should still be a cutting move",
  );
});

test("uncut length is the number an operator judges", () => {
  const plan = planTabs(RECT, { count: 4, lengthMm: 5, heightMm: 1 });
  // Four 5 mm tabs on a 320 mm profile: 20 mm, i.e. 6.25% of the outline.
  assert.equal(tabbedLengthMm(plan), 20);
  assert.ok(Math.abs(tabbedLengthMm(plan) / plan.perimeterMm - 0.0625) < 1e-9);
});

test("degenerate inputs throw rather than producing a tabless pass that looks fine", () => {
  assert.throws(() => planTabs([[0, 0]], { count: 1, lengthMm: 5, heightMm: 1 }), /three points/);
  assert.throws(() => planTabs(RECT, { count: 0, lengthMm: 5, heightMm: 1 }), /at least one/);
  assert.throws(() => planTabs(RECT, { count: 2.5, lengthMm: 5, heightMm: 1 }), /whole number/);
  assert.throws(
    () => planTabs(RECT, { count: 4, lengthMm: 5, heightMm: 0 }),
    /height must be positive/,
  );
});
