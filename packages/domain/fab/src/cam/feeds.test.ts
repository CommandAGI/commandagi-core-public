/**
 * Feeds and speeds, tested against the handbook relations rather than against this code.
 *
 * Every expected number below is written as the formula that produces it, with the inputs visible, so a
 * reader can check it against any machinist's reference without running anything. That is the point: a
 * test that pasted in whatever `evaluateCut` returned first would lock in a wrong constant and call it
 * correct, and feeds-and-speeds is a domain where "looks plausible" and "breaks the tool" are the same
 * order of magnitude apart.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { evaluateCut, stockMaterial, STOCK_MATERIALS } from "./feeds.js";

test("spindle speed is 1000*Vc/(pi*D)", () => {
  // Aluminium, carbide, 6mm cutter. The table's Vc is 300 m/min, so
  //   n = 1000 * 300 / (pi * 6) = 15915.49… rpm
  const r = evaluateCut({
    tool: { diameterMm: 6, flutes: 3 },
    materialId: "aluminium",
    depthOfCutMm: 1,
  });
  assert.equal(r.spindleRpm, Math.round((1000 * 300) / (Math.PI * 6)));
  assert.equal(r.spindleRpm, 15915);
});

test("feed is chipLoad * flutes * rpm", () => {
  // At 6mm the table's chip load applies unscaled: 0.05 mm/tooth, 3 flutes, 15915 rpm
  //   vf = 0.05 * 3 * 15915.49… = 2387.3 mm/min
  const r = evaluateCut({
    tool: { diameterMm: 6, flutes: 3 },
    materialId: "aluminium",
    depthOfCutMm: 1,
  });
  assert.equal(r.chipLoadMm, 0.05);
  assert.equal(r.feedMmPerMin, Math.round(0.05 * 3 * ((1000 * 300) / (Math.PI * 6))));
  assert.equal(r.feedMmPerMin, 2387);
});

test("HSS runs slower than carbide in the same material", () => {
  const carbide = evaluateCut({
    tool: { diameterMm: 6, flutes: 3, material: "carbide" },
    materialId: "mild-steel",
    depthOfCutMm: 1,
  });
  const hss = evaluateCut({
    tool: { diameterMm: 6, flutes: 3, material: "hss" },
    materialId: "mild-steel",
    depthOfCutMm: 1,
  });
  // The ratio is a property of the tool, not the stock, so it must hold whatever the material is.
  assert.ok(hss.spindleRpm < carbide.spindleRpm);
  assert.equal(hss.spindleRpm, Math.round(carbide.spindleRpm * 0.4));
});

test("removal rate is ap * ae * vf, and power is Q * kc", () => {
  // 3mm depth, 2mm width, at whatever feed comes out:
  //   Q  = 3 * 2 * vf / 1000  cm³/min
  //   Pc = Q * 800 / 60000    kW   (aluminium kc = 800 N/mm²)
  const r = evaluateCut({
    tool: { diameterMm: 6, flutes: 3 },
    materialId: "aluminium",
    depthOfCutMm: 3,
    widthOfCutMm: 2,
  });
  const expectedQ = (3 * 2 * r.feedMmPerMin) / 1000;
  assert.ok(Math.abs(r.removalRateCm3PerMin - expectedQ) < 0.05);
  assert.ok(Math.abs(r.cuttingPowerKw - (expectedQ * 800) / 60000) < 0.01);
});

test("A CLAMPED RPM RECOMPUTES THE FEED — this is the one that breaks tools", () => {
  // A 3mm carbide endmill in aluminium wants 1000*300/(pi*3) = 31831 rpm. A hobby router tops out at
  // 24000. Clamping the spindle and LEAVING the feed at the number computed for 31831 rpm is exactly
  // how an endmill snaps: each tooth would be asked to take 31831/24000 = 1.33x its intended bite.
  const tool = { diameterMm: 3, flutes: 2 } as const;
  const free = evaluateCut({ tool, materialId: "aluminium", depthOfCutMm: 0.5 });
  const clamped = evaluateCut({
    tool,
    materialId: "aluminium",
    depthOfCutMm: 0.5,
    limits: { maxSpindleRpm: 24000 },
  });

  assert.equal(free.spindleRpm, Math.round((1000 * 300) / (Math.PI * 3)));
  assert.equal(clamped.spindleRpm, 24000);
  assert.deepEqual(clamped.limits, ["clamped_rpm_max"]);

  // Chip load — the physical quantity — is PRESERVED, and the feed is the consequence.
  assert.equal(clamped.chipLoadMm, free.chipLoadMm);
  assert.equal(clamped.feedMmPerMin, Math.round(free.chipLoadMm * 2 * 24000));
  assert.ok(clamped.feedMmPerMin < free.feedMmPerMin, "a slower spindle means a slower feed");
});

test("a clamped FEED makes chip load the consequence, and says when that means rubbing", () => {
  // The other direction: the machine cannot move fast enough, so each tooth takes less than intended.
  // 6mm 3-flute in aluminium at 15915 rpm wants 2387 mm/min; a machine capped at 500 mm/min gives
  //   fz = 500 / (3 * 15915.49…) = 0.0105 mm/tooth — half the rubbing threshold.
  const r = evaluateCut({
    tool: { diameterMm: 6, flutes: 3 },
    materialId: "aluminium",
    depthOfCutMm: 1,
    limits: { maxFeedMmPerMin: 500 },
  });
  assert.deepEqual(r.limits, ["clamped_feed_max"]);
  assert.ok(Math.abs(r.chipLoadMm - 500 / (3 * ((1000 * 300) / (Math.PI * 6)))) < 1e-6);
  assert.ok(r.chipLoadMm < 0.02);
  assert.ok(
    r.warnings.some((w) => /rub/i.test(w)),
    "a thin chip must be said out loud — the instinct is to slow down further, which makes it worse",
  );

  // THE CONTROL: the unclamped cut carries no such warning.
  const fine = evaluateCut({
    tool: { diameterMm: 6, flutes: 3 },
    materialId: "aluminium",
    depthOfCutMm: 1,
  });
  assert.deepEqual(fine.limits, []);
  assert.ok(!fine.warnings.some((w) => /rub/i.test(w)));
});

test("a cut beyond the spindle's power is called out", () => {
  // A heavy cut in stainless: 6mm cutter, 6mm deep, full width, kc = 2600 N/mm². Worked through:
  //   n  = 1000 * 80 / (pi * 6)      = 4244 rpm
  //   vf = 0.03 * 3 * 4244           = 382 mm/min
  //   Q  = 6 * 6 * 382 / 1000        = 13.8 cm³/min
  //   Pc = 13.8 * 2600 / 60000       = 0.60 kW at the tool
  // So a 0.4 kW trim router cannot do it — and note 0.8 kW CAN, which is why the number below is 0.4
  // and not the round figure I first assumed. Writing the chain out is what caught that.
  const heavy = {
    tool: { diameterMm: 6, flutes: 3 },
    materialId: "stainless",
    depthOfCutMm: 6,
  } as const;
  const power = evaluateCut(heavy).cuttingPowerKw;
  assert.ok(Math.abs(power - 0.6) < 0.02, `expected ~0.60 kW, got ${power.toFixed(3)}`);

  const r = evaluateCut({ ...heavy, limits: { spindlePowerKw: 0.4 } });
  assert.ok(r.cuttingPowerKw > 0.4);
  assert.ok(r.warnings.some((w) => /stall|bog/i.test(w)));
  // …and it names the right remedy. Reducing feed lowers power AND chip load, which is the trap.
  assert.ok(r.warnings.some((w) => /depth or width/i.test(w)));

  // THE CONTROL: the same cut on a spindle that can drive it carries no power warning.
  const ample = evaluateCut({ ...heavy, limits: { spindlePowerKw: 2.2 } });
  assert.ok(!ample.warnings.some((w) => /stall|bog/i.test(w)));
});

test("chip load scales with cutter diameter, within bounds", () => {
  const at = (d: number) =>
    evaluateCut({ tool: { diameterMm: d, flutes: 2 }, materialId: "aluminium", depthOfCutMm: 0.5 })
      .chipLoadMm;
  // A 1mm cutter cannot take a 6mm cutter's bite; a 12mm one can take more.
  assert.ok(at(1) < at(6));
  assert.ok(at(12) > at(6));
  // But extrapolation is clamped, so a 0.1mm engraver does not get an absurdly small number and a
  // 50mm face mill does not get an absurdly large one.
  assert.ok(at(0.1) >= 0.05 * 0.25);
  assert.ok(at(50) <= 0.05 * 2.5);
});

test("slotting and deep cuts are flagged", () => {
  const slot = evaluateCut({
    tool: { diameterMm: 6, flutes: 3 },
    materialId: "aluminium",
    depthOfCutMm: 1,
  });
  // widthOfCut defaults to the full diameter, which IS a slot — the hardest case, so it is the default.
  assert.ok(slot.warnings.some((w) => /slot/i.test(w)));

  const deep = evaluateCut({
    tool: { diameterMm: 6, flutes: 3 },
    materialId: "aluminium",
    depthOfCutMm: 9,
    widthOfCutMm: 1,
  });
  assert.ok(deep.warnings.some((w) => /deflection|1xD/i.test(w)));

  // THE CONTROL: a light profiling pass warns about neither.
  const light = evaluateCut({
    tool: { diameterMm: 6, flutes: 3 },
    materialId: "aluminium",
    depthOfCutMm: 2,
    widthOfCutMm: 1,
  });
  assert.deepEqual(light.warnings, []);
});

test("manufacturer data overrides the table, which is what tables are for", () => {
  const r = evaluateCut({
    tool: { diameterMm: 6, flutes: 3 },
    materialId: "aluminium",
    depthOfCutMm: 1,
    surfaceSpeedMPerMin: 150,
    chipLoadMm: 0.08,
  });
  assert.equal(r.spindleRpm, Math.round((1000 * 150) / (Math.PI * 6)));
  assert.equal(r.chipLoadMm, 0.08);
});

test("inputs that describe no cut throw, rather than returning a feed of zero", () => {
  // A feed of 0 mm/min reads as "very conservative" and actually means the program sits still while the
  // spindle runs, which is a fire rather than a cut.
  const base = { materialId: "aluminium", depthOfCutMm: 1 };
  assert.throws(() => evaluateCut({ ...base, tool: { diameterMm: 0, flutes: 3 } }), /diameter/);
  assert.throws(() => evaluateCut({ ...base, tool: { diameterMm: 6, flutes: 0 } }), /flute/);
  assert.throws(
    () => evaluateCut({ ...base, tool: { diameterMm: 6, flutes: 3 }, depthOfCutMm: 0 }),
    /depth/,
  );
  assert.throws(
    () =>
      evaluateCut({
        tool: { diameterMm: 6, flutes: 3 },
        materialId: "unobtanium",
        depthOfCutMm: 1,
      }),
    /unknown material/,
  );
});

test("every material in the table is usable and ordered sensibly", () => {
  for (const m of STOCK_MATERIALS) {
    assert.equal(stockMaterial(m.id)?.id, m.id);
    const r = evaluateCut({
      tool: { diameterMm: 6, flutes: 2 },
      materialId: m.id,
      depthOfCutMm: 1,
      widthOfCutMm: 1,
    });
    assert.ok(r.spindleRpm > 0 && r.feedMmPerMin > 0, `${m.id} produced no cut`);
  }
  // Physical ordering that is not this code's output: stainless is harder to cut than aluminium, which
  // is harder than wood. Both the speed and the cutting force must reflect that.
  const vc = (id: string) => stockMaterial(id)!.carbideVcMPerMin;
  const kc = (id: string) => stockMaterial(id)!.kcNPerMm2;
  assert.ok(vc("stainless") < vc("mild-steel"));
  assert.ok(vc("mild-steel") < vc("aluminium"));
  assert.ok(vc("aluminium") < vc("hardwood"));
  assert.ok(kc("stainless") > kc("mild-steel"));
  assert.ok(kc("mild-steel") > kc("aluminium"));
  assert.ok(kc("aluminium") > kc("hardwood"));
});
