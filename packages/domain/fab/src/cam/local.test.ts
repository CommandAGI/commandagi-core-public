/**
 * THE ENGINE CHOICE — a stated region or footprint goes to the local engine, everything else to the CAM
 * service, and the local job that comes back cuts where the document says.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { addOperation, camMachineOf, emptyCamDoc, machineFor, parseCamDoc, updateOperation, type CamDoc } from "./doc.js";
import { planJob } from "./job.js";
import { engineFor } from "./local.js";

function setup(): CamDoc {
  let doc = emptyCamDoc();
  doc = { ...doc, stock: { materialId: "aluminium", thicknessMm: 6, xMm: 80, yMm: 60 }, part: { footprintXMm: 60, footprintYMm: 40, atXMm: 10, atYMm: 10 } };
  doc = addOperation(doc, "mill_adaptive");
  doc = addOperation(doc, "mill_contour");
  doc = addOperation(doc, "drill");
  return doc;
}

test("a pocket with no stated region, and every operation that needs the solid, go to the CAM service", () => {
  const doc = setup();
  assert.deepEqual(engineFor(doc, doc.operations[0]!), { engine: "service", reason: "no-region" });
  assert.deepEqual(engineFor(doc, doc.operations[2]!), { engine: "service", reason: "not-a-2d-operation" });
  // the contour has its footprint, but no cutter was stated
  assert.deepEqual(engineFor(doc, doc.operations[1]!), { engine: "service", reason: "no-tool-diameter" });
  const noPart = { ...doc, part: null };
  assert.deepEqual(engineFor(noPart, doc.operations[1]!), { engine: "service", reason: "no-footprint" });
});

test("a contour is cut one radius outside the footprint, through the stock, with its tabs", () => {
  let doc = setup();
  doc = updateOperation(doc, "op-2", { params: { toolDiameterMm: 4, flutes: 2, stepdownMm: 2 }, tabs: { count: 4, lengthMm: 5, heightMm: 1 } });
  const choice = engineFor(doc, doc.operations[1]!);
  assert.equal(choice.engine, "local");
  if (choice.engine !== "local" || choice.job.op !== "profile") throw new Error("expected a local profile");
  assert.deepEqual(choice.job.loop, [[8, 8], [8, 52], [72, 52], [72, 8]]);
  const out = planJob(choice.job);
  assert.equal(out.passes, 3);
  assert.match(out.gcode, /G1 Z-2\.000/);
  assert.ok(out.tabs && out.tabs.plan.tabs.length === 4);
});

test("a pocket with a stated region is cleared by the local engine to its stated depth", () => {
  let doc = setup();
  doc = updateOperation(doc, "op-1", {
    params: { toolDiameterMm: 6, flutes: 3 },
    region: { boundary: [[20, 20], [60, 20], [60, 40], [20, 40]], depthMm: 3 },
  });
  const choice = engineFor(doc, doc.operations[0]!);
  if (choice.engine !== "local" || choice.job.op !== "pocket") throw new Error("expected a local pocket");
  assert.equal(choice.job.depthMm, 3);
  const out = planJob(choice.job);
  assert.equal(out.engine, "local");
  assert.ok(out.engagement && out.engagement.maxMm > 0);
  // nothing below the stated depth
  const zs = [...out.gcode.matchAll(/Z(-?\d+\.\d+)/g)].map((m) => Number(m[1]));
  assert.ok(Math.min(...zs) >= -3 - 1e-9);
});

/** A 400 × 24 mm pocket: the cutter's centre spans about 394 mm of X and 18 mm of Y. */
function widePocket(machine: Partial<CamDoc["machine"]>): CamDoc {
  let doc = emptyCamDoc();
  doc = { ...doc, stock: { materialId: "aluminium", thicknessMm: 3, xMm: 500, yMm: 120 }, machine: { ...doc.machine, ...machine } };
  doc = addOperation(doc, "mill_adaptive");
  return updateOperation(doc, "op-1", {
    params: { toolDiameterMm: 6, flutes: 2, stepdownMm: 3, stepoverFrac: 0.3 },
    region: { boundary: [[0, 0], [400, 0], [400, 24], [0, 24]] },
  });
}

function jobOf(doc: CamDoc) {
  const choice = engineFor(doc, doc.operations[0]!);
  if (choice.engine !== "local") throw new Error("expected the local engine");
  return choice.job;
}

const router = { process: { mill: { travel_mm: [300, 180, 45], spindle_power_w: 180 } } };

test("the definition's travel reaches the job: a pocket wider than the machine is refused, naming the axis and both numbers", () => {
  const doc = widePocket({});
  const machine = machineFor(doc.machine, camMachineOf(router, "the 3018"));
  assert.deepEqual(machine.travelMm, [300, 180, 45]);
  assert.throws(() => planJob(jobOf({ ...doc, machine })), /spans 39\d\.\d+ mm along X.*travels 300 mm/);
});

test("a contour over the travel is refused on its own axis", () => {
  let doc = emptyCamDoc();
  doc = { ...doc, stock: { materialId: "aluminium", thicknessMm: 3, xMm: 120, yMm: 500 }, part: { footprintXMm: 100, footprintYMm: 400, atXMm: 5, atYMm: 5 } };
  doc = { ...doc, machine: { ...doc.machine, travelMm: [300, 300, 45] } };
  doc = addOperation(doc, "mill_contour");
  doc = updateOperation(doc, "op-1", { params: { toolDiameterMm: 4, flutes: 2, stepdownMm: 2 } });
  assert.throws(() => planJob(jobOf(doc)), /spans 404\.000 mm along Y.*travels 300 mm/);
});

test("a contour deeper than the Z travel is refused: the span runs from the clearance height to the bottom of the cut", () => {
  let doc = emptyCamDoc();
  doc = { ...doc, stock: { materialId: "aluminium", thicknessMm: 42, xMm: 80, yMm: 60 }, part: { footprintXMm: 60, footprintYMm: 40, atXMm: 10, atYMm: 10 } };
  doc = { ...doc, machine: { ...doc.machine, travelMm: [300, 180, 45] } };
  doc = addOperation(doc, "mill_contour");
  doc = updateOperation(doc, "op-1", { params: { toolDiameterMm: 4, flutes: 2, stepdownMm: 2 } });
  assert.throws(() => planJob(jobOf(doc)), /spans 47\.000 mm along Z.*travels 45 mm/);
});

test("a stated document travel is held the same way, and the definition does not replace it", () => {
  const doc = widePocket({ travelMm: [300, 180, 45] });
  assert.throws(() => planJob(jobOf(doc)), /along X.*travels 300 mm/);
  const measured = machineFor(doc.machine, camMachineOf({ process: { mill: { travel_mm: [1000, 1000, 100] } } }));
  assert.deepEqual(measured.travelMm, [300, 180, 45]);
  assert.throws(() => planJob(jobOf({ ...doc, machine: measured })), /along X.*travels 300 mm/);
});

test("a machine whose travel fits, and one that states none, plan the same job", () => {
  const stated = widePocket({ travelMm: [410, 180, 45] });
  assert.equal(planJob(jobOf(stated)).engine, "local");
  assert.equal(camMachineOf({ process: { mill: { spindle_power_w: 180 } } }).travelMm, null);
  assert.equal(camMachineOf({ process: { mill: { travel_mm: [300, 180] } } }).travelMm, null);
  const none = widePocket({});
  assert.equal(none.machine.travelMm, null);
  assert.equal("travelMm" in jobOf(none).limits!, false);
  assert.equal(planJob(jobOf(none)).engine, "local");
});

test("a document's travel is three positive numbers or it does not open", () => {
  const read = (travelMm: unknown) => parseCamDoc(JSON.stringify({ operations: [], machine: { travelMm } })).machine.travelMm;
  assert.deepEqual(read([300, 180, 45]), [300, 180, 45]);
  assert.equal(read(undefined), null);
  assert.throws(() => read([300, 180]), /machine\.travelMm/);
  assert.throws(() => read([300, 0, 45]), /machine\.travelMm/);
});
