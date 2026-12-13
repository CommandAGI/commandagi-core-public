// The placer's EMI term: a part with a sensitive pin is pulled toward its neighbour by its net, and kept away from a
// noisy part's field by the board's net classes; with the term's weight at 0 only the pull is left.
import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_RULE, DEFAULT_WEIGHTS, type ConstraintModel, type NetKind, type NetRule } from "./constraints";
import { sidesOf, type LayoutPart } from "./geometry";
import { placeParts } from "./place";

const part = (ref: string, x: number, y: number, nets: [string, string]): LayoutPart => ({
  ref,
  id: ref,
  pads: nets.map((net, i) => ({ number: String(i + 1), local: { x: i - 0.5, y: 0 }, localRot: 0, w: 0.6, h: 0.6, shape: "rect", roundrectRatio: 0, layers: ["F.Cu"], net })),
  courtyard: { minX: -1, minY: -0.6, maxX: 1, maxY: 0.6 },
  placed: true,
  x,
  y,
  rot: 0,
  side: "top",
});

const model = (emi: number): ConstraintModel => {
  const kinds: Record<string, NetKind> = { SW: "noisy", SENSE: "sensitive", X: "signal", GND: "signal" };
  const rules = new Map<string, NetRule>(Object.entries(kinds).map(([net, kind]) => [net, { net, classes: [], kind, ...DEFAULT_RULE, ...(kind === "noisy" ? { current: 10 } : {}) }]));
  return { constraints: [], netClasses: [], diffPairs: [], groups: [], keepouts: [], thermals: [], buses: [], weights: { ...DEFAULT_WEIGHTS, emi }, rules, conviction: new Map(), problems: [], minima: {}, viaInPad: false };
};

test("a board too small for its parts: the placer names the parts that do not fit, in one sweep of the board", () => {
  // 30 parts of 4 × 4 mm on a 20 × 20 mm board: at most 16 fit. The legalizer once tried 400 rings of places for
  // each part that fit nowhere, most of them off the board, and moved its pads at each: about a minute per board of
  // 80 parts. It tries the courtyard only, and its spiral ends at the board.
  const big = (i: number): LayoutPart => ({
    ...part(`U${i}`, 0, 0, [`N${i}`, `N${i + 1}`]),
    courtyard: { minX: -2, minY: -2, maxX: 2, maxY: 2 },
    placed: false,
  });
  const parts = Array.from({ length: 30 }, (_, i) => big(i));
  const t0 = Date.now();
  const r = placeParts(parts, { minX: 0, minY: 0, maxX: 20, maxY: 20 }, model(0), { seed: 1, channel: 0.2, movesPerPart: 50 });
  const ms = Date.now() - t0;
  assert.ok(r.illegal.length >= 30 - 16, `${r.illegal.length} parts named as not fitting`);
  // About 1.3 s alone; 7 s when other suites run beside it on a loaded machine. The bound catches a sweep per ring.
  assert.ok(ms < 15000, `${ms} ms`);
});

test("parts on opposite sides may share a place; a through-hole part takes both sides", () => {
  const top = part("T", 10, 10, ["X", "GND"]);
  const bottom: LayoutPart = { ...part("B", 10, 10, ["X", "GND"]), side: "bottom", pads: part("B", 0, 0, ["X", "GND"]).pads.map((p) => ({ ...p, layers: ["B.Cu"] })) };
  const hole: LayoutPart = { ...part("H", 10, 10, ["SENSE", "GND"]), pads: part("H", 0, 0, ["SENSE", "GND"]).pads.map((p) => ({ ...p, layers: "all" as const, drill: 0.4 })) };
  const outline = { minX: 0, minY: 0, maxX: 20, maxY: 20 };
  const held = (refs: string[], free: string) => {
    const m = model(0);
    const grouped = { ...m, conviction: new Map(refs.filter((r) => r !== free).map((r) => [r, 1])) };
    return placeParts([top, bottom, hole].filter((p) => refs.includes(p.ref)), outline, grouped, { parts: [free], seed: 1, channel: 0.2, movesPerPart: 200 });
  };
  // B under T: no overlap, so the placer has no reason to leave; the overlap the cost sees is 0 from the start.
  assert.equal(held(["T", "B"], "B").before.overlap, 0);
  // H through T: they collide, and the placer moves H off T.
  const r = held(["T", "H"], "H");
  assert.ok(r.before.overlap > 0);
  assert.equal(r.after.overlap, 0);
  assert.deepEqual(r.illegal, []);
  // A bottom part held by unplated locating holes (Cam-001's SIM holder) stays on its side: the holes carry no copper
  // and no body to the top, so T over it is no overlap.
  const pegged: LayoutPart = { ...bottom, ref: "P", id: "P", pads: [...bottom.pads, { ...bottom.pads[0]!, number: "", layers: "all" as const, drill: 0.75, npth: true, net: null }] };
  assert.equal(sidesOf(pegged), 2);
  // A part that is only an unplated hole (a mounting hole) still takes both: its screw is on both sides.
  assert.equal(sidesOf({ ...pegged, pads: pegged.pads.filter((p) => p.npth) }), 3);
  assert.equal(placeParts([top, pegged], outline, { ...model(0), conviction: new Map([["T", 1]]) }, { parts: ["P"], seed: 1, channel: 0.2, movesPerPart: 50 }).before.overlap, 0);
});

test("a sensitive part keeps away from a noisy one when the board says which is which", () => {
  // N switches next to A, and both of S's pins go to A: the nets pull S to A, the field pushes it to A's far side.
  const parts = [part("N", 10, 10, ["SW", "GND"]), part("A", 14, 10, ["X", "SENSE"]), part("S", 25, 15, ["SENSE", "X"])];
  const outline = { minX: 0, minY: 0, maxX: 50, maxY: 20 };
  const where = (emi: number) => {
    const r = placeParts(parts, outline, model(emi), { parts: ["S"], seed: 3, channel: 0.2 });
    const s = r.placements.find((p) => p.ref === "S")!;
    return { distance: Math.hypot(s.x - 10, s.y - 10), r };
  };
  const pulled = where(0);
  const kept = where(DEFAULT_WEIGHTS.emi);
  assert.ok(kept.distance > pulled.distance + 1, `S from N: ${pulled.distance.toFixed(2)} mm with no EMI term, ${kept.distance.toFixed(2)} mm with it`);
  assert.ok(kept.r.after.emi < pulled.r.after.emi, `field at S: ${pulled.r.after.emi} → ${kept.r.after.emi}`);
  assert.ok(kept.r.after.total <= kept.r.before.total, "the placer never ends above where it started");
});

// microfab EDA-20: `<group near maxDistance>` was a cost the nets outweighed and the legalizer ignored (F1 23.6 mm from
// .J1 > .pin2 where the group allows 9). It holds as the check measures it: the nearest pad of each part to the point.
test("a group near a pin stays within its distance, measured from each part's nearest pad, as the check measures it", () => {
  const conn: LayoutPart = { ...part("J1", 5, 10, ["IN", "GND"]), courtyard: { minX: -1, minY: -1, maxX: 1, maxY: 1 } };
  const u1 = part("U1", 45, 10, ["A0", "A1"]);
  const far: LayoutPart = { ...u1, courtyard: { minX: -3, minY: -3, maxX: 3, maxY: 3 }, pads: Array.from({ length: 8 }, (_, k) => ({ ...u1.pads[0]!, number: String(k + 1), local: { x: -2 + (k % 4), y: k < 4 ? -2 : 2 }, net: `A${k}` })) };
  // Each passive has one pin on the connector's net and one on a net of U1, 40 mm away: the nets pull it to U1.
  const passives = Array.from({ length: 8 }, (_, k) => ({ ...part(`C${k + 1}`, 0, 0, ["IN", `A${k}`]), placed: false }));
  const m = model(0);
  const nets = ["IN", ...Array.from({ length: 8 }, (_, k) => `A${k}`)];
  const grouped: ConstraintModel = {
    ...m,
    rules: new Map([...m.rules, ...nets.map((net): [string, NetRule] => [net, { net, classes: [], kind: "signal", ...DEFAULT_RULE, criticality: 1 }])]),
    groups: [{ constraint: "group", name: "input", parts: passives.map((p) => p.ref), near: ".J1 > .pin1", maxDistance: 5 }],
    conviction: new Map([["J1", 1], ["U1", 1]]),
  };
  const r = placeParts([conn, far, ...passives], { minX: 0, minY: 0, maxX: 50, maxY: 20 }, grouped, { seed: 2, channel: 0.2 });
  const pin = { x: 4.5, y: 10 };
  const misses = r.placements.filter((p) => p.ref.startsWith("C")).map((p) => {
    const a = (p.rot * Math.PI) / 180;
    const pads = passives.find((q) => q.ref === p.ref)!.pads.map((q) => ({ x: p.x + q.local.x * Math.cos(a) - q.local.y * Math.sin(a), y: p.y + q.local.x * Math.sin(a) + q.local.y * Math.cos(a) }));
    return { ref: p.ref, d: Math.min(...pads.map((q) => Math.hypot(q.x - pin.x, q.y - pin.y))) };
  }).filter((x) => x.d > 5 + 1e-6);
  assert.deepEqual(misses, [], JSON.stringify(r.placements));
  assert.deepEqual(r.illegal, []);
});

// microfab EDA-20: `near` is hard. With a wide routing channel only some of a group fit within its distance; without
// the channel all of them do. The channel is room for copper, the distance the designer's rule: every part keeps it.
test("a group keeps its `near` distance when only a narrower routing channel leaves room for all of it", () => {
  const conn: LayoutPart = { ...part("J1", 10, 10, ["IN", "GND"]), courtyard: { minX: -1, minY: -1, maxX: 1, maxY: 1 } };
  const passives = Array.from({ length: 6 }, (_, k) => ({ ...part(`C${k + 1}`, 0, 0, ["IN", `A${k}`]), placed: false }));
  const m = model(0);
  const grouped: ConstraintModel = { ...m, groups: [{ constraint: "group", name: "input", parts: passives.map((p) => p.ref), near: ".J1 > .pin1", maxDistance: 3 }], conviction: new Map([["J1", 1]]) };
  for (const seed of [1, 2, 3]) {
    const r = placeParts([conn, ...passives], { minX: 0, minY: 0, maxX: 40, maxY: 20 }, grouped, { seed, channel: 2 });
    const pin = { x: 9.5, y: 10 };
    const misses = r.placements.map((p) => {
      const a = (p.rot * Math.PI) / 180;
      const pads = passives.find((q) => q.ref === p.ref)!.pads.map((q) => ({ x: p.x + q.local.x * Math.cos(a) - q.local.y * Math.sin(a), y: p.y + q.local.x * Math.sin(a) + q.local.y * Math.cos(a) }));
      return { ref: p.ref, d: Math.min(...pads.map((q) => Math.hypot(q.x - pin.x, q.y - pin.y))) };
    }).filter((x) => x.d > 3 + 1e-6);
    assert.deepEqual(misses, [], `seed ${seed}: ${JSON.stringify(r.placements)}`);
    assert.deepEqual(r.illegal, []);
  }
});

// A board one 4 × 4 mm part wide holds two only on two sides. `<group side="any">` lets the placer turn one over (its
// pads on B.Cu, mirrored); with no side stated both stay on the top and one does not fit.
test("a group free to sit on either side turns a part over when one side has no room for it", () => {
  const big = (ref: string): LayoutPart => ({ ...part(ref, 0, 0, ["X", "GND"]), courtyard: { minX: -2, minY: -2, maxX: 2, maxY: 2 }, placed: false });
  const outline = { minX: 0, minY: 0, maxX: 6, maxY: 6 };
  const run = (side?: "any") => placeParts([big("A"), big("B")], outline, { ...model(0), groups: [{ constraint: "group", name: "pair", parts: ["A", "B"], ...(side ? { side } : {}) }] }, { seed: 1, channel: 0.2, movesPerPart: 300 });
  const free = run("any");
  assert.deepEqual(free.placements.map((p) => p.side).sort(), ["bottom", "top"], JSON.stringify(free.placements));
  assert.deepEqual([free.illegal, free.after.overlap], [[], 0]);
  const held = run();
  assert.deepEqual(held.placements.map((p) => p.side), ["top", "top"]);
  assert.ok(held.after.overlap > 0 || held.illegal.length > 0, "two on one side do not fit");
  // A part that gains nothing on the bottom stays on the top: the bottom costs a little (a second side to assemble).
  const alone = placeParts([big("A")], outline, { ...model(0), groups: [{ constraint: "group", name: "one", parts: ["A"], side: "any" }] }, { seed: 1, channel: 0.2, movesPerPart: 300 });
  assert.deepEqual(alone.placements.map((p) => p.side), ["top"]);
});

// A receptacle: its pins at the back (+Y), its shell 3 mm past them (−Y). Its net pulls it to a part at the board's
// left; `<group edge="right">` holds it on the right edge, its shell out of the board.
test("an edge connector stays against its edge with its mating side out, whatever its nets pull", () => {
  const plug: LayoutPart = { ...part("J1", 0, 0, ["A", "B"]), courtyard: { minX: -2, minY: -3.5, maxX: 2, maxY: 1 }, placed: false, pads: part("J1", 0, 0, ["A", "B"]).pads.map((p) => ({ ...p, local: { x: p.local.x * 2, y: 0.5 } })) };
  const anchor = { ...part("U1", 3, 10, ["A", "B"]) };
  const outline = { minX: 0, minY: 0, maxX: 40, maxY: 20 };
  const m = (edge?: "right") => ({ ...model(0), groups: [{ constraint: "group" as const, name: "io", parts: ["J1"], ...(edge ? { edge } : {}) }], conviction: new Map([["U1", 1]]) });
  const pulled = placeParts([anchor, plug], outline, m(), { seed: 1, channel: 0.2 }).placements[0]!;
  assert.ok(pulled.x < 15, `with no edge its net pulls it left: x ${pulled.x}`);
  for (const seed of [1, 2, 3]) {
    const p = placeParts([anchor, plug], outline, m("right"), { seed, channel: 0.2 }).placements[0]!;
    // Turned so its −Y side faces +X: the courtyard's far side is its shell, on the edge gap (0.5 mm).
    assert.equal(p.rot, 270, `seed ${seed}: ${JSON.stringify(p)}`);
    assert.ok(Math.abs(p.x + 3.5 - (outline.maxX - 0.5)) < 1e-6, `seed ${seed}: the shell's side at x ${p.x + 3.5}`);
  }
});

// A chain of four parts tied to each other, two of them to a fixed part 35 mm away: moving one part at a time pulls
// the chain apart before it can follow its nets; moving the group at once does not.
test("moves of a whole group reach a lower cost than moves of single parts in the same number of moves", () => {
  const nets = ["E1", "E2", "N1", "N2", "N3"];
  const parts = [part("K", 45, 5, ["E1", "E2"]), part("A", 5, 5, ["E1", "N1"]), part("B", 7.5, 5, ["N1", "N2"]), part("C", 10, 5, ["N2", "N3"]), part("D", 12.5, 5, ["N3", "E2"])];
  const m: ConstraintModel = {
    ...model(0),
    rules: new Map(nets.map((net): [string, NetRule] => [net, { net, classes: [], kind: "signal", ...DEFAULT_RULE }])),
    groups: [{ constraint: "group", name: "chain", parts: ["A", "B", "C", "D"] }],
  };
  const total = (groupMoves: boolean) => [1, 2, 3, 4, 5, 6, 7, 8].reduce((s, seed) => s + placeParts(parts, { minX: 0, minY: 0, maxX: 50, maxY: 10 }, m, { seed, channel: 0.2, movesPerPart: 100, groupMoves, parts: ["A", "B", "C", "D"] }).after.total, 0);
  const single = total(false), grouped = total(true);
  assert.ok(grouped < single * 0.95, `eight seeds' cost: ${single.toFixed(1)} by single moves, ${grouped.toFixed(1)} with group moves`);
});

// A footprint's drawings may reach past its courtyard (a connector's latch, a switch's lever): two courtyards 2 mm
// apart can still put one part's silkscreen over another's, which KiCad's `silk_overlap` refuses. The courtyard gap
// cannot see it, so the placer weighs the silk boxes too, and a board with room moves the parts apart.
test("a part whose silkscreen reaches past its courtyard keeps its drawings off another part's", () => {
  // Courtyards 1.2 × 2 mm, drawings 6 × 4 mm: the courtyards may sit 0.2 mm apart with the drawings over each other.
  const wide = (ref: string, x: number, placed: boolean): LayoutPart => ({
    ...part(ref, x, 10, ["X", "GND"]),
    courtyard: { minX: -0.6, minY: -1, maxX: 0.6, maxY: 1 },
    silk: { minX: -3, minY: -2, maxX: 3, maxY: 2 },
    placed,
  });
  const m: ConstraintModel = { ...model(0), conviction: new Map([["A", 1]]) };
  const outline = { minX: 0, minY: 0, maxX: 40, maxY: 20 };
  // A stands where it is; B's nets pull it as close as it may come.
  const run = (silk: boolean) => {
    const b = wide("B", 30, false);
    const r = placeParts([wide("A", 10, true), silk ? b : { ...b, silk: undefined }], outline, m, { seed: 1, channel: 0.2, movesPerPart: 400, parts: ["B"] });
    const at = r.placements.find((p) => p.ref === "B")!;
    return { gap: Math.hypot(at.x - 10, at.y - 10), silk: r.after.silk, overlap: r.after.overlap };
  };
  const seen = run(false), kept = run(true);
  // With no silk term B sits on the courtyard gap, its drawings over A's; with it, one drawing length farther.
  assert.ok(seen.gap < 2.5, `courtyard to courtyard: B ${seen.gap.toFixed(2)} mm from A`);
  assert.ok(kept.gap > seen.gap + 1.5, `with the silk term B is ${kept.gap.toFixed(2)} mm from A, ${seen.gap.toFixed(2)} without it`);
  assert.equal(kept.silk, 0, "the drawings are apart");
  assert.equal(kept.overlap, 0, "and the courtyards still are");
});

test("a part that fits only without its routing channel takes a place there and is named cramped, not left over another", () => {
  // The Waterer board (docs/eda-engineer.md): every layout attempt left a courtyard over another (C12 over Q1 by
  // 0.014 mm²), because the legalizer looked only for places with the full channel round each courtyard. Two 4 x 4 mm
  // parts on a 9 x 5 mm board fit side by side, not with a 1 mm channel between them.
  const big = (i: number): LayoutPart => ({ ...part(`U${i}`, 4.5, 2.5, [`N${i}`, `N${i + 1}`]), courtyard: { minX: -2, minY: -2, maxX: 2, maxY: 2 }, placed: false });
  const parts = [big(0), big(1)];
  const r = placeParts(parts, { minX: 0, minY: 0, maxX: 9, maxY: 5 }, model(0), { seed: 1, channel: 1, movesPerPart: 50, edgeGap: 0.2 });
  assert.deepEqual(r.illegal, []);
  assert.ok(r.cramped.length >= 1, "a part placed without its channel says so");
  const [p, q] = r.placements;
  assert.ok(Math.abs(p!.x - q!.x) >= 4 - 1e-6 || Math.abs(p!.y - q!.y) >= 4 - 1e-6, `${JSON.stringify(r.placements)}`);
});
