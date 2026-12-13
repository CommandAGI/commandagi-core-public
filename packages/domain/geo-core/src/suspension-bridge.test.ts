// The Golden Gate Bridge from its published dimensions: the towers OSM maps stand the published span apart, the cables
// pass over the towers' tops and come down to the roadway, and the members are the ones the District counts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { GOLDEN_GATE, SUSPENSION_BRIDGES, bridgeAxis, bridgePoint, cableHeight, cableSag, deckHeight, memberPrism, suspensionMembers } from "./suspension-bridge.js";

test("the towers OpenStreetMap maps stand the District's 1,280 m apart, and the cables hang as published", () => {
  const b = GOLDEN_GATE, L = bridgeAxis(b).spanM;
  assert.ok(Math.abs(L - 1280) < 6, `main span ${L.toFixed(1)} m`);
  // Over the towers at their top, 152 m over the roadway (the District: 500 ft), within OSM's whole metres.
  assert.equal(cableHeight(b, 0), 225);
  assert.equal(cableHeight(b, L), 225);
  assert.ok(Math.abs(cableHeight(b, 0) - deckHeight(b, 0) - 152) < 2);
  // At midspan just over the roadway, and at each anchorage; nowhere under the roadway.
  assert.ok(Math.abs(cableHeight(b, L / 2) - deckHeight(b, L / 2) - b.cableOverDeckM) < 1e-9);
  assert.ok(Math.abs(cableHeight(b, -343) - (b.deckM[0] + b.cableOverDeckM)) < 1e-9);
  // (The roadway's crown is a little north of midspan, the north tower's roadway being higher: 1 m, not 1.2, there.)
  for (let s = -343; s <= L + 343; s += 5) assert.ok(cableHeight(b, s) >= deckHeight(b, s) + 1, `the cable at the roadway at ${s}`);
  // The sag is about a ninth of the span (470 ft in the engineering literature: 143 m).
  assert.ok(Math.abs(cableSag(b) - 143) < 2, `sag ${cableSag(b)}`);
  // The roadway is the LiDAR's at the towers and midspan, and falls to each end.
  assert.deepEqual([deckHeight(b, 0), deckHeight(b, L / 2), deckHeight(b, L)].map((v) => Math.round(v * 10) / 10), [72.7, 81.6, 75.5]);
  assert.equal(deckHeight(b, -343), 66.3);
});

test("its members: two cables, about 250 pairs of suspenders, two trusses 7.62 m deep under the whole suspended length", () => {
  const b = GOLDEN_GATE, L = bridgeAxis(b).spanM, m = suspensionMembers(b);
  const of = (k: string) => m.filter((x) => x.kind === k);
  // The District counts 250 pairs of ropes; the bands at the towers, at midspan and at the anchorages carry none here.
  assert.ok(Math.abs(of("suspender").length - 250) <= 12, `${of("suspender").length} suspenders`);
  assert.ok(of("suspender").every((x) => x.a[0] === x.b[0] && x.b[2] - x.a[2] >= 2 && Math.abs(Math.abs(x.a[1]) - 13.7) < 1e-9));
  // Each cable runs unbroken from one anchorage to the other.
  for (const left of [13.7, -13.7]) {
    const c = of("cable").filter((x) => x.a[1] === left).sort((p, q) => p.a[0] - q.a[0]);
    assert.ok(Math.abs(c[0]!.a[0] + 343) < 1e-9 && Math.abs(c.at(-1)!.b[0] - (L + 343)) < 1e-9);
    c.forEach((x, i) => i && assert.deepEqual(x.a, c[i - 1]!.b));
    // A band every 50 ft, fitted to a whole number in each span.
    assert.ok(c.every((x) => Math.abs(x.b[0] - x.a[0] - 15.24) < 0.4));
  }
  // The trusses: chords top and bottom on both sides for every panel, the bottom 7.62 m under the roadway.
  const panels = Math.round((L + 686) / 7.62);
  assert.equal(of("chord").length, panels * 4);
  assert.equal(of("strut").length, panels + 1);
  assert.ok(of("strut").every((x) => Math.abs(deckHeight(b, x.a[0]) - x.a[2] - 7.62) < 1e-9));
  assert.ok(m.length < 5000, `${m.length} members`);
});

test("a member's place on the ground and its prism", () => {
  const b = GOLDEN_GATE, L = bridgeAxis(b).spanM;
  // The second tower is the axis's end; a point to the left of the axis (looking north) is to the west.
  const [la, lo] = bridgePoint(b, [L, 0, 0]);
  assert.ok(Math.abs(la - b.towers[1][0]) < 1e-6 && Math.abs(lo - b.towers[1][1]) < 1e-6);
  assert.ok(bridgePoint(b, [0, 13.7, 0])[1] < b.towers[0][1]);
  const p = memberPrism([0, 0, 0], [0, 0, 10], 2);
  assert.equal(p.length, 72);
  const xs = p.filter((_, i) => i % 3 === 0), zs = p.filter((_, i) => i % 3 === 2);
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)], [-1, 1, 0, 10]);
  assert.deepEqual(memberPrism([1, 1, 1], [1, 1, 1], 1), []);
  assert.ok(SUSPENSION_BRIDGES.every((x) => x.sources.length >= 2));
});
