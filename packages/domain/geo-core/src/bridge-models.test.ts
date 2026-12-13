// The bridges drawn from their dimensions (bridge-models.ts): the Bay Bridge's West Span as two suspension bridges on
// OSM's towers at the published span, its East Span as one tower and one looped cable, a cable-stayed bridge's stays as
// a fan and as a harp, and the arch over Fort Point between its pylons.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BAY_BRIDGE_SAS, BRIDGE_MODELS, FORT_POINT_ARCH, archMembers, cableStayedDeck, cableStayedMembers, ofCableStayed, selfAnchoredCable, selfAnchoredMembers, type CableStayedBridge } from "./bridge-models.js";
import { BAY_BRIDGE_WEST_A, BAY_BRIDGE_WEST_B, bridgeAxis, cableHeight, deckHeight, memberPrism, suspensionLamps, suspensionMembers } from "./suspension-bridge.js";

test("the West Span: two suspension bridges of 704 m on OpenStreetMap's towers, meeting at the centre anchorage, each with two roadways", () => {
  for (const b of [BAY_BRIDGE_WEST_A, BAY_BRIDGE_WEST_B]) {
    const L = bridgeAxis(b).spanM;
    assert.ok(Math.abs(L - 704) < 4, `${b.id}: main span ${L.toFixed(1)} m`);
    assert.equal(cableHeight(b, 0), 160);
    for (let s = -b.sideSpanM[0]; s <= L + b.sideSpanM[1]; s += 7) assert.ok(cableHeight(b, s) >= deckHeight(b, s) + 2, `${b.id}: the cable over the roadway at ${s}`);
    const m = suspensionMembers(b), decks = m.filter((x) => x.kind === "deck");
    // Two roadways, the second under the first by less than the truss's depth, both in the roadway's own colour.
    const upper = decks.filter((d) => Math.abs(d.a[2] - (deckHeight(b, d.a[0]) - 0.3)) < 1e-6), lower = decks.filter((d) => !upper.includes(d));
    assert.ok(upper.length > 100 && upper.length === lower.length);
    assert.ok(lower.every((d) => deckHeight(b, d.a[0]) - d.a[2] < b.trussDepthM && d.colour && d.depthM === 0.6 && d.widthM === 20));
    assert.ok(m.length < 4000, `${m.length} members`);
    // A lamp on each cable at every band, and the roadway's lamps: all over the roadway.
    const lamps = suspensionLamps(b);
    assert.ok(lamps.length > 300 && lamps.every((l) => l.at[2] > deckHeight(b, l.at[0]) && l.cd > 0));
  }
  // The two bridges' ends at the centre anchorage are the same place within OSM's metres, and at one height.
  const A = BAY_BRIDGE_WEST_A, B = BAY_BRIDGE_WEST_B;
  const endA = BRIDGE_MODELS.find((x) => x.id === A.id)!.point([bridgeAxis(A).spanM + A.sideSpanM[1], 0, 0]);
  const endB = BRIDGE_MODELS.find((x) => x.id === B.id)!.point([-B.sideSpanM[0], 0, 0]);
  assert.ok(Math.hypot((endA[0] - endB[0]) * 110_574, (endA[1] - endB[1]) * 87_970) < 12, "the two bridges meet at the anchorage");
  assert.equal(A.deckM[4], B.deckM[0]);
  // The model stands in for the one plane OSM's outline of the span gives.
  assert.deepEqual(BRIDGE_MODELS.find((x) => x.id === A.id)!.replaces, ["bridge/way/1011568818"]);
});

test("the East Span: one cable over one tower, level at the main span's end, each pass in a plane that leans in to the saddle", () => {
  const b = BAY_BRIDGE_SAS;
  assert.deepEqual(selfAnchoredCable(b, 0), { z: 160, left: b.cableAtTowerM });
  const end = selfAnchoredCable(b, b.mainSpanM), back = selfAnchoredCable(b, -b.backSpanM);
  assert.ok(Math.abs(end.z - (b.deckM + b.cableDiameterM)) < 1e-9 && Math.abs(back.z - end.z) < 1e-9);
  // Level at the east end (the lowest point of a span twice as long): the last metres fall almost nothing.
  assert.ok(selfAnchoredCable(b, b.mainSpanM - 10).z - end.z < 0.1);
  // One plane a pass: the distance from the axis is in step with the fall, on both spans.
  for (const s of [-150, -60, 80, 200, 330]) {
    const c = selfAnchoredCable(b, s);
    assert.ok(Math.abs((c.left - b.cableAtTowerM) / (end.left - b.cableAtTowerM) - (160 - c.z) / (160 - end.z)) < 1e-9);
  }
  const m = selfAnchoredMembers(b), ropes = m.filter((x) => x.kind === "suspender");
  // Caltrans counts 200 ropes on 100 bands; a band at the tower and the bands where the cable is at the roadway carry none here.
  assert.ok(ropes.length >= 90 && ropes.length <= 112, `${ropes.length} suspenders`);
  assert.ok(ropes.every((r) => Math.abs(r.b[1]) < Math.abs(r.a[1]) && r.b[2] > r.a[2]), "each rope leans in from the roadway's edge up to the cable");
  // The cable is one: both passes and the turn round the west end.
  assert.equal(m.filter((x) => x.kind === "cable" && x.a[0] === x.b[0]).length, 1);
  // Two roadways with a gap, 78.7 m in all as published.
  const decks = m.filter((x) => x.kind === "deck");
  assert.equal(decks.length, 4);
  assert.ok(Math.abs(2 * b.deckWidthM + b.deckGapM - 78.74) < 0.1);
  // The axis: 385 m from the tower, 35.7° north of east.
  const f = bridgeAxis({ towers: [b.tower, b.axisTo] });
  assert.ok(Math.abs(f.spanM - 385) < 3 && Math.abs((Math.atan2(f.north, f.east) * 180) / Math.PI - 35.7) < 1);
});

test("a cable-stayed bridge: a fan's stays meet at the top, a harp's are parallel, and the roadway hangs between the side spans' ends", () => {
  const row = (spread: number, planes: 1 | 2): CableStayedBridge => ({
    id: "t", name: "a test's bridge", towers: [[22.0, 114.0], [22.0, 114.008]], towerTopM: 200, deckM: [70, 76], sideSpanM: 250, deckWidthM: 30, deckDepthM: 3,
    staysPerSide: 12, stayEveryM: 18, firstStayM: 30, spread, planes, stayDiameterM: 0.25, tower: { acrossM: 40, legM: 6, colour: [0.5, 0.5, 0.5] }, colour: [0.9, 0.9, 0.9], deckColour: [0.3, 0.3, 0.3], sources: ["a test"],
  });
  const fan = cableStayedMembers(row(0, 2)).filter((m) => m.kind === "stay"), harp = cableStayedMembers(row(1, 2)).filter((m) => m.kind === "stay");
  // Two towers, two sides, two planes, twelve stays.
  assert.equal(fan.length, 2 * 2 * 2 * 12);
  assert.ok(fan.every((s) => s.b[2] === 198), "a fan: every stay at the top");
  const slope = (s: { a: number[]; b: number[] }) => (s.b[2]! - s.a[2]!) / Math.abs(s.b[0]! - s.a[0]!);
  const firstSide = harp.filter((s) => s.b[0] === 0 && s.a[0] < 0 && s.a[1] > 0);
  assert.equal(firstSide.length, 12);
  // A harp: the anchors come down the tower in even steps, so the stays are near parallel (on a level side span).
  const slopes = firstSide.map(slope);
  assert.ok(Math.max(...slopes) / Math.min(...slopes) < 2.2 && new Set(firstSide.map((s) => Math.round(s.b[2]))).size === 12);
  // Every stay holds the roadway where the roadway is, and rises to its tower.
  for (const s of [...fan, ...harp]) assert.ok(Math.abs(s.a[2] - cableStayedDeck(row(0, 2), s.a[0])) < 1e-9 && s.b[2] > s.a[2] + 5);
  // The roadway runs unbroken from one side span's end to the other's, crowned at midspan.
  const b = row(0.5, 1), L = bridgeAxis({ towers: [b.towers[0]!, b.towers[1]!] }).spanM;
  const decks = cableStayedMembers(b).filter((m) => m.kind === "deck").sort((p, q) => p.a[0] - q.a[0]);
  assert.ok(Math.abs(decks[0]!.a[0] + 250) < 1e-9 && Math.abs(decks.at(-1)!.b[0] - (L + 250)) < 1e-9);
  decks.forEach((d, i) => i && assert.ok(Math.abs(d.a[0] - decks[i - 1]!.b[0]) < 1e-9));
  assert.ok(Math.abs(cableStayedDeck(b, L / 2) - 76) < 1e-9 && cableStayedDeck(b, -100) === 70);
  // One plane: the stays on the axis; and one mast where the row says no legs.
  assert.ok(cableStayedMembers(b).filter((m) => m.kind === "stay").every((s) => s.a[1] === 0));
  const model = ofCableStayed(b);
  assert.ok(model.reachM > L && model.members().length > 100 && Math.abs(model.point([L, 0, 0])[1] - 114.008) < 1e-6);
});

test("the arch over Fort Point: two ribs between the pylons, under the roadway's truss all the way", () => {
  const a = FORT_POINT_ARCH, L = bridgeAxis({ towers: a.ends }).spanM, m = archMembers(a);
  assert.ok(L > 90 && L < 125, `between the pylons: ${L.toFixed(1)} m`);
  const ribs = m.filter((x) => x.kind === "arch");
  assert.ok(ribs.length >= 16 && ribs.every((r) => Math.max(r.a[2], r.b[2]) <= a.crownM + 1e-9 && Math.min(r.a[2], r.b[2]) >= a.springM - 1e-9));
  assert.ok(Math.max(...ribs.map((r) => r.b[2])) > a.crownM - 1, "the ribs reach the crown");
  // The crown is under the truss: a post stands on the rib wherever there is room.
  assert.ok(a.crownM < Math.min(...a.deckM) - a.trussDepthM);
  assert.ok(m.filter((x) => x.kind === "web" && x.a[0] === x.b[0]).every((p) => p.b[2] > p.a[2]));
});

test("every model has its sources, members a prism can be made of, and lamps over its roadway", () => {
  assert.deepEqual(BRIDGE_MODELS.map((b) => b.id), ["golden-gate", "golden-gate-fort-point-arch", "bay-bridge-west-a", "bay-bridge-west-b", "bay-bridge-sas"]);
  for (const b of BRIDGE_MODELS) {
    assert.ok(b.sources.length >= 2, b.id);
    const members = b.members();
    assert.ok(members.length > 50 && members.every((m) => memberPrism(m.a, m.b, m.widthM, m.depthM).length === 72), `${b.id}: ${members.length} members`);
    // Every point is within the model's reach of its place.
    for (const m of members.filter((_, i) => i % 97 === 0)) {
      const [la, lo] = b.point(m.a);
      assert.ok(Math.hypot((la - b.near[0]) * 110_574, (lo - b.near[1]) * 87_900) < b.reachM, `${b.id}: a member within reach`);
    }
  }
  // A plate's prism is as wide and as deep as its section.
  const plate = memberPrism([0, 0, 0], [10, 0, 0], 20, 0.6);
  const ys = plate.filter((_, i) => i % 3 === 1), zs = plate.filter((_, i) => i % 3 === 2);
  assert.deepEqual([Math.min(...ys), Math.max(...ys), Math.min(...zs), Math.max(...zs)].map((v) => Math.round(v * 10) / 10), [-10, 10, -0.3, 0.3]);
});
