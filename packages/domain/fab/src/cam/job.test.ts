/**
 * The job composer, checked against things that are not this code: G-code semantics, the tab geometry
 * an operator would measure, and the feeds engine's own answer for the same cut.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { planJob, type PocketJob, type ProfileJob } from "./job";
import { evaluateCut } from "./feeds";

const SQUARE: readonly (readonly [number, number])[] = [
  [0, 0],
  [60, 0],
  [60, 40],
  [0, 40],
];

/** Every `G1`/`G0` word in the program, as numbers — so an assertion can be about the MACHINE's Z. */
function moves(gcode: string): { code: string; x?: number; y?: number; z?: number; f?: number }[] {
  return gcode
    .split("\n")
    .filter((l) => /^G[01]\b/.test(l))
    .map((l) => {
      const word = (k: string) => {
        const m = l.match(new RegExp(`${k}(-?[\\d.]+)`));
        return m ? Number(m[1]) : undefined;
      };
      return { code: l.slice(0, 2), x: word("X"), y: word("Y"), z: word("Z"), f: word("F") };
    });
}

test("a pocket program carries the engagement the adaptive engine achieved", () => {
  const r = planJob({
    op: "pocket",
    region: { boundary: SQUARE },
    tool: { diameterMm: 6, flutes: 3 },
    stock: { materialId: "aluminium", thicknessMm: 6 },
    depthMm: 3,
    engagementFrac: 0.1,
  });
  assert.equal(r.engine, "local");
  assert.ok(r.engagement, "a pocket reports its engagement — that is the point of the engine");
  // The promise the strategy makes: the achieved p95 stays near the target it was solved for. A
  // conventional pocket at a corner reaches many times this, which is what adaptive clearing buys.
  assert.ok(Math.abs(r.engagement!.targetMm - 0.6) < 1e-9, `target ${r.engagement!.targetMm}`);
  assert.ok(
    r.engagement!.p95Mm <= r.engagement!.targetMm * 1.5,
    `p95 ${r.engagement!.p95Mm} should stay near the ${r.engagement!.targetMm} mm target`,
  );
  assert.ok(r.gcode.includes("G21"), "millimetres");
  assert.ok(r.gcode.includes("M5"), "spindle stops");
});

test("the feeds are the feeds engine's, for the width the path actually cuts", () => {
  const tool = { diameterMm: 6, flutes: 3 } as const;
  const r = planJob({
    op: "pocket",
    region: { boundary: SQUARE },
    tool,
    stock: { materialId: "aluminium", thicknessMm: 6 },
    depthMm: 3,
    engagementFrac: 0.1,
  });
  // Radial width = the ENGAGEMENT (0.6 mm), not the diameter. Quoting a slot's feed for a 10%
  // engagement path leaves most of the machine unused; quoting it the other way round breaks cutters.
  const direct = evaluateCut({
    tool: { ...tool, material: "carbide" },
    materialId: "aluminium",
    depthOfCutMm: 6,
    widthOfCutMm: 0.6,
  });
  assert.equal(r.machining.feedMmPerMin, direct.feedMmPerMin);
  assert.equal(r.machining.spindleRpm, direct.spindleRpm);
});

test("a stated feed is used as stated — a shop overrides a table for good reasons", () => {
  const r = planJob({
    op: "pocket",
    region: { boundary: SQUARE },
    tool: { diameterMm: 6, flutes: 3 },
    stock: { materialId: "aluminium", thicknessMm: 6 },
    depthMm: 2,
    overrides: { feedMmPerMin: 900, spindleRpm: 12000 },
  });
  assert.ok(r.gcode.includes("M3 S12000"));
  assert.ok(moves(r.gcode).some((m) => m.f === 900));
});

test("a plunge feed above the cutting feed is clamped, not passed on to be refused", () => {
  // The refusal exists in `adaptiveGcode` (an endmill's centre has no cutting edge). Reaching it from
  // a number the caller never set would be a confusing way to learn about a default.
  const r = planJob({
    op: "pocket",
    region: { boundary: SQUARE },
    tool: { diameterMm: 6, flutes: 3 },
    stock: { materialId: "aluminium", thicknessMm: 6 },
    depthMm: 2,
    overrides: { feedMmPerMin: 600, plungeFeedMmPerMin: 5000 },
  });
  const feeds = moves(r.gcode)
    .map((m) => m.f)
    .filter((f): f is number => f !== undefined);
  assert.ok(Math.max(...feeds) <= 600, `no move may feed faster than the cutting feed: ${feeds}`);
});

const pocketWith = (limits: PocketJob["limits"], overrides: PocketJob["overrides"]): PocketJob => ({
  op: "pocket",
  region: { boundary: SQUARE },
  tool: { diameterMm: 6, flutes: 3 },
  stock: { materialId: "aluminium", thicknessMm: 6 },
  depthMm: 2,
  limits,
  overrides,
});

test("a spindle override over the machine's ceiling is refused, and no program comes back", () => {
  assert.throws(
    () => planJob(pocketWith({ maxSpindleRpm: 10000 }, { spindleRpm: 30000 })),
    /overrides\.spindleRpm 30000.*maxSpindleRpm 10000/,
  );
});

test("a feed override over the machine's ceiling is refused, on a profile as on a pocket", () => {
  const refused = /overrides\.feedMmPerMin 2500.*maxFeedMmPerMin 1000/;
  assert.throws(() => planJob(pocketWith({ maxFeedMmPerMin: 1000 }, { feedMmPerMin: 2500 })), refused);
  assert.throws(
    () => planJob({ ...profile(), limits: { maxFeedMmPerMin: 1000 }, overrides: { feedMmPerMin: 2500 } }),
    refused,
  );
});

test("a spindle override under the machine's floor is refused: the spindle cannot turn that slowly", () => {
  assert.throws(
    () => planJob(pocketWith({ minSpindleRpm: 8000 }, { spindleRpm: 3000 })),
    /overrides\.spindleRpm 3000.*minSpindleRpm 8000/,
  );
});

test("an override that names no speed is refused: a profile would otherwise emit it", () => {
  for (const spindleRpm of [0, -5000, Number.NaN]) {
    assert.throws(
      () => planJob({ ...profile(), overrides: { spindleRpm } }),
      /overrides\.spindleRpm .* must be positive/,
    );
  }
});

test("an override at or under the ceiling is used as stated, and the result's numbers are that cut's", () => {
  const r = planJob(
    pocketWith({ maxSpindleRpm: 10000, maxFeedMmPerMin: 1000 }, { spindleRpm: 10000, feedMmPerMin: 600.5 }),
  );
  assert.ok(r.gcode.includes("M3 S10000"));
  assert.ok(moves(r.gcode).some((m) => m.f === 600.5));
  assert.equal(r.machining.spindleRpm, 10000);
  assert.equal(r.machining.feedMmPerMin, 600.5);
  // The figures follow from the two stated numbers, not from the table's.
  assert.ok(Math.abs(r.machining.chipLoadMm - 600.5 / (3 * 10000)) < 1e-9);
  assert.ok(Math.abs(r.machining.surfaceSpeedMPerMin - (Math.PI * 6 * 10000) / 1000) < 1e-9);
  assert.deepEqual(r.machining.limits, [], "a stated number was not clamped");
});

test("a chip load a stated number makes too thin is warned about", () => {
  const r = planJob(pocketWith({}, { spindleRpm: 12000, feedMmPerMin: 100 }));
  assert.ok(r.warnings.some((w) => w.includes("rub")), r.warnings.join(" | "));
});

test("a stated feed keeps the clamp on the rpm it did not state", () => {
  const r = planJob(pocketWith({ maxSpindleRpm: 10000 }, { feedMmPerMin: 600 }));
  assert.equal(r.machining.spindleRpm, 10000);
  assert.deepEqual(r.machining.limits, ["clamped_rpm_max"]);
});

test("a plunge override stays under the cutting feed, which stays under the ceiling", () => {
  const r = planJob(pocketWith({ maxFeedMmPerMin: 1000 }, { feedMmPerMin: 1000, plungeFeedMmPerMin: 5000 }));
  const feeds = moves(r.gcode).map((m) => m.f).filter((f): f is number => f !== undefined);
  assert.ok(Math.max(...feeds) <= 1000, `no move may pass the ceiling: ${feeds}`);
});

const profile = (tabs?: ProfileJob["tabs"]): ProfileJob => ({
  op: "profile",
  loop: SQUARE,
  tool: { diameterMm: 3, flutes: 2 },
  stock: { materialId: "plywood", thicknessMm: 12 },
  tabs,
  overrides: { stepdownMm: 4 },
});

test("a profile makes enough passes to cut through, and no more", () => {
  const r = planJob(profile());
  assert.equal(r.passes, 3); // 12 mm at 4 mm
  const zs = moves(r.gcode)
    .map((m) => m.z)
    .filter((z): z is number => z !== undefined);
  // It must reach the bottom of the stock exactly, and never go below it.
  assert.equal(Math.min(...zs), -12);
});

test("tabs lift the tool on the pass that would break through, and only there", () => {
  const r = planJob(profile({ count: 4, lengthMm: 6, heightMm: 2 }));
  assert.ok(r.tabs, "a tabbed profile reports where the part is held");
  assert.equal(r.tabs!.plan.tabs.length, 4);
  // Held length is what decides whether the part survives being cut free — 4 tabs x 6 mm.
  assert.equal(r.tabs!.heldMm, 24);

  // The tab top is 2 mm up from the BOTTOM of the cut: -12 + 2 = -10. It must appear on the final pass
  // (which would otherwise sever the part) and never on the -4 or -8 pass, where there is nothing to
  // lift over and a lift would leave a bump on the wall.
  const zs = moves(r.gcode)
    .map((m) => m.z)
    .filter((z): z is number => z !== undefined);
  assert.ok(zs.includes(-10), "the final pass rides over the tabs at -10");
  assert.deepEqual(
    [...new Set(zs.filter((z) => z < 0))].sort((a, b) => b - a),
    [-4, -8, -10, -12],
  );
});

test("no tabs is allowed and SAID — the part comes free into the cutter", () => {
  const r = planJob(profile());
  assert.equal(r.tabs, undefined);
  assert.ok(
    r.warnings.some((w) => /clamped|taped/i.test(w)),
    `an untabbed profile must say so: ${JSON.stringify(r.warnings)}`,
  );
  assert.ok(r.gcode.includes("NO TABS"));
});

test("a tab too short to hold is refused by the engine, not rounded up here", () => {
  assert.throws(
    () => planJob(profile({ count: 4, lengthMm: 0.5, heightMm: 2 })),
    /break while the cutter is still in the slot/,
  );
});

test("every operation says which engine produced it", () => {
  // The obligation the two-engine boundary creates: the guarantees differ, so a workspace must be able
  // to say which one answered. FreeCAD's path reports `unvalidated: true`; ours reports engagement.
  assert.equal(planJob(profile()).engine, "local");
  assert.equal(
    planJob({
      op: "pocket",
      region: { boundary: SQUARE },
      tool: { diameterMm: 6, flutes: 3 },
      stock: { materialId: "aluminium", thicknessMm: 4 },
    }).engine,
    "local",
  );
});
