/**
 * The job recorder, tested on the two things it must refuse to invent — a position nobody reported and a design
 * it was not made from — plus the round trip through its stored bytes.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { FabJobRecorder, fabProbeSeries, parseFabRun, serializeFabRun, type FabDesignRef, type FabMachineStatus } from "./job-run.js";

const DESIGN: FabDesignRef = { url: "drive:user-x/bracket.3d.tsx", digest: `sha256:${"a".repeat(64)}` };
const T0 = 1_754_000_000_000;
const recorder = (machineType = "grbl-laser-serial") => new FabJobRecorder({ design: DESIGN, startedAt: T0, machineType, capturedBy: "emb_1" });

test("a run is stamped OBSERVED and carries the design, the machine and who captured it", () => {
  const r = recorder();
  r.sample(T0, { phase: "printing", progressPct: 0 });
  const run = r.run();
  assert.equal(run.kind, "fabrication-run");
  assert.equal(run.frames, "observed");
  assert.deepEqual(run.design, DESIGN);
  assert.equal(run.machine, "grbl-laser-serial");
  assert.equal(run.capturedBy, "emb_1");
});

test("a machine that never says where it is records NO tool, rather than a tool parked at the origin", () => {
  const r = recorder("marlin");
  r.sample(T0, { phase: "printing", progressPct: 1, nozzleTempC: 210 });
  r.sample(T0 + 500, { phase: "printing", progressPct: 2, nozzleTempC: 211 });
  assert.ok(r.run().records.every((x) => x.tool === undefined));
  const g = recorder();
  g.sample(T0, { phase: "printing", progressPct: 1, position: { x: 1, y: 2, z: 3 } } as FabMachineStatus);
  assert.deepEqual(g.run().records[0]!.tool, [1, 2, 3]);
});

test("a probe appears only if the machine reported it", () => {
  const r = recorder("marlin");
  r.sample(T0, { phase: "printing", progressPct: 0, nozzleTempC: 200 });
  r.sample(T0 + 100, { phase: "printing", progressPct: 5 });
  const run = r.run();
  assert.equal(fabProbeSeries(run, "spindleRpm"), null, "a printer has no spindle");
  const nozzle = fabProbeSeries(run, "nozzleTempC")!;
  assert.equal(nozzle[0], 200);
  assert.ok(Number.isNaN(nozzle[1]!), "a probe not reported at an instant is NaN, not its last value");
});

test("a repeated poll at the same instant is DROPPED, and t counts milliseconds from the start", () => {
  const r = recorder();
  assert.equal(r.sample(T0 + 10, { phase: "printing", progressPct: 0 }), true);
  assert.equal(r.sample(T0 + 10, { phase: "printing", progressPct: 0 }), false);
  assert.equal(r.sample(T0 - 1, { phase: "printing", progressPct: 0 }), false);
  r.sample(T0 + 250, { phase: "printing", progressPct: 1 });
  assert.deepEqual(r.run().records.map((x) => x.t), [10, 250]);
});

test("an empty recording throws rather than producing a run of nothing", () => {
  assert.throws(() => recorder().run(), /no frames were recorded/);
});

test("a recorded job round-trips through its bytes and stays observed", () => {
  const r = recorder();
  r.sample(T0, { phase: "printing", progressPct: 0, laserPowerPct: 40 });
  r.sample(T0 + 20, { phase: "idle", progressPct: 100 });
  const back = parseFabRun(serializeFabRun(r.run()));
  assert.deepEqual(back, r.run());
  assert.throws(() => parseFabRun(new TextEncoder().encode('{"kind":"other"}')), /not an observed fabrication run/);
});
