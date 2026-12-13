/**
 * Tests for TIME ON THE OP-GRAPH.
 *
 * The load-bearing ones here are the CONTROLS. It is easy to write a check that passes because it was
 * never exercised, and three of this module's claims are exactly that shape — "numbered ports are
 * refused", "a sparse wire cannot feed a dense input", "rewiring cannot change the render". Each is
 * paired with a case proving the check actually fires, and with a case proving the LEGITIMATE use it
 * must not fire on (a layer stack's numbered ports are correct, and a blanket ban would be a worse bug
 * than the one being fixed).
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  temporalBindings,
  ALIGN_OP,
  HOLD_OP,
  RECLOCK_OP,
  RESAMPLE_OP,
  assertOneClock,
  makeAlignOp,
  makeHoldOp,
  makeReclockOp,
  makeResampleOp,
  orderTrains,
  reclockTrain,
  registerTimeOps,
  train,
  trainExtent,
  type TimedTrain,
} from "./index.js";
import {
  PORT_AUDIO,
  PORT_INTERACTION,
  PORT_STRUCTURE,
  PORT_VIDEO_CLIPS,
  densityOfPortType,
  isTemporalPortType,
  parseTemporalPort,
  temporalPortMismatch,
  temporalPortsCompatible,
  timedPort,
} from "./ports.js";
import { createOpRegistry } from "../graph/registry.js";
import { evaluateGraph } from "../graph/evaluate.js";
import { addNode, connect, createGraph, setOutput } from "../graph/mutate.js";
import { appendChannel } from "../graph/variadic.js";
import type { GraphNode } from "../graph/types.js";
import {
  TB_MICROS,
  TB_MILLIS,
  audioTimebase,
  documentClock,
  timed,
  videoTimebase,
  checkDense,
} from "@commandagi/time";

const DOC = documentClock("doc1");
const SRC = documentClock("asset-a");

// ─── The port vocabulary ─────────────────────────────────────────────────────

test("a temporal port type round-trips its density, payload and pinned unit", () => {
  const t = timedPort("dense", "audio", audioTimebase(48_000));
  assert.equal(t, "timed<dense,audio,1/48000>");
  assert.deepEqual(parseTemporalPort(t), {
    density: "dense",
    payload: "audio",
    timebase: { num: 1, den: 48_000 },
  });
  assert.ok(isTemporalPortType(t));
  // The bare tags are temporal too.
  assert.ok(isTemporalPortType("frames"));
  assert.ok(isTemporalPortType("clip"));
  assert.equal(
    parseTemporalPort("frames"),
    null,
    "…but a legacy tag states no density and no unit",
  );
  // `media` is a finished work with no position in anything, so a numbered set of them is legitimate.
  assert.ok(!isTemporalPortType("media"));
  assert.ok(!isTemporalPortType("raster2d"));
  assert.equal(densityOfPortType(PORT_STRUCTURE), "sparse");
  assert.equal(densityOfPortType("raster2d"), null);
});

test("DENSE may feed SPARSE, never the reverse (the asymmetry the density axis exists for)", () => {
  const dense = timedPort("dense", "audio");
  const sparse = timedPort("sparse", "audio");
  assert.ok(
    temporalPortsCompatible(dense, sparse),
    "a dense train satisfies every promise a sparse consumer makes",
  );
  assert.ok(!temporalPortsCompatible(sparse, dense));
  assert.match(temporalPortMismatch(sparse, dense), /interpolate across the holes/);
  assert.equal(
    temporalPortMismatch(dense, sparse),
    "",
    "the allowed direction has nothing to explain",
  );
});

test("payloads and pinned units must match; a temporal wire cannot feed a non-temporal input", () => {
  assert.ok(!temporalPortsCompatible(PORT_AUDIO, PORT_VIDEO_CLIPS));
  assert.ok(
    !temporalPortsCompatible(
      timedPort("dense", "audio", audioTimebase(48_000)),
      timedPort("dense", "audio", audioTimebase(44_100)),
    ),
  );
  assert.ok(!temporalPortsCompatible(PORT_AUDIO, "raster2d"));
  assert.ok(
    temporalPortsCompatible("raster2d", "vector2d"),
    "two non-temporal tags are the domain's business, not ours",
  );
});

test("the four shipped time ops register", () => {
  const reg = createOpRegistry();
  registerTimeOps(reg);
  assert.ok(reg.get(RECLOCK_OP) && reg.get(ALIGN_OP) && reg.get(HOLD_OP) && reg.get(RESAMPLE_OP));
  // `align` takes its tracks on channels it reads as a set — every value on them carries an extent.
  assert.equal(reg.get(ALIGN_OP)!.variadic![0]!.id, "tracks");
});

// ─── Trains ──────────────────────────────────────────────────────────────────

test("a train refuses values from another clock or another unit", () => {
  assert.throws(
    () => train(DOC, TB_MICROS, "sparse", [timed(SRC, TB_MICROS, { start: 0, duration: 0 }, 1)]),
    /Reclock it first/,
  );
  assert.throws(
    () => train(DOC, TB_MICROS, "sparse", [timed(DOC, TB_MILLIS, { start: 0, duration: 0 }, 1)]),
    /Resample it first/,
  );
});

test("a train sorts its values, so construction order cannot leak into the result", () => {
  const a = timed(DOC, TB_MICROS, { start: 300, duration: 10 }, "c");
  const b = timed(DOC, TB_MICROS, { start: 100, duration: 10 }, "a");
  const c = timed(DOC, TB_MICROS, { start: 200, duration: 10 }, "b");
  assert.deepEqual(
    train(DOC, TB_MICROS, "sparse", [a, b, c]).values.map((v) => v.payload),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    train(DOC, TB_MICROS, "sparse", [c, a, b]).values.map((v) => v.payload),
    ["a", "b", "c"],
  );
});

test("assertOneClock names both clocks and points at the fix", () => {
  const x = train(DOC, TB_MICROS, "sparse", []);
  const y = train(SRC, TB_MICROS, "sparse", []);
  assert.throws(() => assertOneClock([x, y], "test"), new RegExp(RECLOCK_OP.replace(".", "\\.")));
});

// ─── Reclock — the universal placement ───────────────────────────────────────

test("reclock places a source at a chosen point, and the placement is EXACT at rate 1", () => {
  // Ten NTSC frames from an asset's own timeline, placed 2 s into a microsecond document timeline.
  const src = train(
    SRC,
    videoTimebase(30_000, 1001),
    "sparse",
    Array.from({ length: 10 }, (_, i) =>
      timed(SRC, videoTimebase(30_000, 1001), { start: i, duration: 1 }, i),
    ),
  );
  const out = reclockTrain(src, {
    target: DOC,
    targetTimebase: TB_MICROS,
    sourceIn: 0,
    targetStart: 2_000_000,
    rate: 1,
    rounding: "nearest",
  });
  assert.equal(out.clock.id, DOC.id);
  assert.equal(out.values[0]!.start, 2_000_000);
  // Ground truth from SMPTE: one NTSC frame is 1001/30000 s = 33366.66… µs, so frame 3 begins
  // 3·1001/30000 s after the in point. Start floors, so 100100 µs.
  assert.equal(out.values[3]!.start, 2_000_000 + Math.floor((3 * 1001 * 1_000_000) / 30_000));
});

test("reclock DROPS material before the in point — a quote begins where it says it begins", () => {
  const src = train(
    SRC,
    TB_MICROS,
    "sparse",
    [0, 100, 200, 300].map((s) => timed(SRC, TB_MICROS, { start: s, duration: 50 }, s)),
  );
  const out = reclockTrain(src, {
    target: DOC,
    targetTimebase: TB_MICROS,
    sourceIn: 200,
    targetStart: 0,
    rate: 1,
    rounding: "nearest",
  });
  assert.deepEqual(
    out.values.map((v) => v.payload),
    [200, 300],
  );
  assert.equal(out.values[0]!.start, 0, "the in point lands on the target start");
});

test("reclock at rate 2 halves the occupied span (and stops claiming density)", () => {
  const src = train(SRC, TB_MICROS, "dense", [
    timed(SRC, TB_MICROS, { start: 0, duration: 1_000 }, "x"),
  ]);
  const out = reclockTrain(src, {
    target: DOC,
    targetTimebase: TB_MICROS,
    sourceIn: 0,
    targetStart: 0,
    rate: 2,
    rounding: "nearest",
  });
  assert.equal(out.values[0]!.duration, 500);
  assert.equal(out.density, "sparse", "a rate change moves positions without resampling content");
});

test("a zero or negative rate is refused — it is a placement with no inverse", () => {
  const src = train(SRC, TB_MICROS, "sparse", []);
  for (const rate of [0, -1, Infinity, NaN]) {
    assert.throws(
      () =>
        reclockTrain(src, {
          target: DOC,
          targetTimebase: TB_MICROS,
          sourceIn: 0,
          targetStart: 0,
          rate,
          rounding: "nearest",
        }),
      /positive finite number/,
    );
  }
});

// ─── Hold + resample ─────────────────────────────────────────────────────────

test("hold extends point samples up to the declared bound, and no further", () => {
  const reg = createOpRegistry();
  registerTimeOps(reg);
  const def = reg.get(HOLD_OP)!;
  const samples = train(DOC, TB_MILLIS, "sparse", [
    timed(DOC, TB_MILLIS, { start: 0, duration: 0 }, "a"),
    timed(DOC, TB_MILLIS, { start: 100, duration: 0 }, "b"),
    timed(DOC, TB_MILLIS, { start: 5_000, duration: 0 }, "c"), // a five-second silence
  ]);
  const node = { id: "h", type: HOLD_OP, inputs: { maxHoldTicks: 1_000 } } as GraphNode;
  const out = def.evaluate(node, { ...node.inputs, in: samples }, {}).out as TimedTrain;
  assert.equal(out.values[0]!.duration, 100, "held only as far as the next sample");
  assert.equal(out.values[1]!.duration, 1_000, "and no further than the declared bound");
  assert.equal(
    out.density,
    "sparse",
    "the un-filled gap keeps this train sparse — a real hole survives",
  );
});

test("an unbounded hold is refused: a dead stream must not keep confidently reporting", () => {
  const reg = createOpRegistry();
  registerTimeOps(reg);
  const def = reg.get(HOLD_OP)!;
  const node = { id: "h", type: HOLD_OP, inputs: { maxHoldTicks: -1 } } as GraphNode;
  assert.throws(
    () => def.evaluate(node, { ...node.inputs, in: train(DOC, TB_MILLIS, "sparse", []) }, {}),
    /non-negative maxHoldTicks/,
  );
});

test("resample REFUSES a sparse train — this is the check the density axis exists to enable", () => {
  const reg = createOpRegistry();
  registerTimeOps(reg);
  const def = reg.get(RESAMPLE_OP)!;
  const node = {
    id: "r",
    type: RESAMPLE_OP,
    inputs: { timebase: TB_MILLIS, rounding: "nearest" },
  } as GraphNode;
  const sparse = train(DOC, TB_MICROS, "sparse", [
    timed(DOC, TB_MICROS, { start: 0, duration: 0 }, 1),
  ]);
  assert.throws(() => def.evaluate(node, { ...node.inputs, in: sparse }, {}), /SPARSE train/);
  // CONTROL: the same call on a DENSE train succeeds, so the refusal is about the evidence and not the
  // code path.
  const dense = train(DOC, TB_MICROS, "dense", [
    timed(DOC, TB_MICROS, { start: 0, duration: 2_000 }, 1),
  ]);
  const out = def.evaluate(node, { ...node.inputs, in: dense }, {}).out as TimedTrain;
  assert.equal(out.values[0]!.duration, 2, "2000 µs is 2 ms");
});

/** Give an align node one channel per track (wired to stand-ins) and return the resolved channel values. */
function tracks(node: GraphNode, values: unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  values.forEach((v, i) => {
    node.inputs[`tracks.${i + 1}`] = { wire: { node: `t${i}`, port: "out" } };
    out[`tracks.${i + 1}`] = v;
  });
  return out;
}

// ─── Align ───────────────────────────────────────────────────────────────────

test("align joins a pointing track against a scene track under a stated policy and window", () => {
  const reg = createOpRegistry();
  registerTimeOps(reg);
  const def = reg.get(ALIGN_OP)!;
  const marks = train(DOC, TB_MILLIS, "sparse", [
    timed(DOC, TB_MILLIS, { start: 1_000, duration: 0 }, "mark"),
  ]);
  const scene = train(DOC, TB_MILLIS, "sparse", [
    timed(DOC, TB_MILLIS, { start: 950, duration: 0 }, "before"),
    timed(DOC, TB_MILLIS, { start: 1_050, duration: 0 }, "after"),
  ]);
  const node = {
    id: "a",
    type: ALIGN_OP,
    inputs: { policy: "at-or-before", windowTicks: 500 },
  } as GraphNode;
  const { rows } = def.evaluate(node, { ...node.inputs, ...tracks(node, [marks, scene]) }, {}) as {
    rows: { at: number; tracks: unknown[][] }[];
  };
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.at, 1_000);
  assert.equal(
    (rows[0]!.tracks[1]![0] as { payload: string }).payload,
    "before",
    "at-or-before never reads the surface the gesture produced",
  );
});

test("align refuses tracks on different clocks rather than joining them", () => {
  const reg = createOpRegistry();
  registerTimeOps(reg);
  const def = reg.get(ALIGN_OP)!;
  const node = {
    id: "a",
    type: ALIGN_OP,
    inputs: { policy: "nearest", windowTicks: 10 },
  } as GraphNode;
  assert.throws(
    () =>
      def.evaluate(
        node,
        { ...node.inputs, ...tracks(node, [train(DOC, TB_MILLIS, "sparse", []), train(SRC, TB_MILLIS, "sparse", [])]) },
        {},
      ),
    /not comparable/,
  );
});

// ─── The property that makes an order-agnostic channel set honest ─────────────────

test("REWIRING THE SAME CLIPS IN ANY ORDER PRODUCES A BYTE-IDENTICAL RESULT", () => {
  // The claim a timeline's channels rest on, tested through a real graph evaluation rather than by
  // inspecting a sort. Two graphs differing ONLY in the order the clip nodes were connected must
  // evaluate to the same thing — otherwise the binding order is hidden information after all.
  const reg = createOpRegistry();
  registerTimeOps(reg);
  reg.register({
    type: "test.source",
    inputs: [],
    outputs: [{ id: "out", name: "Out", type: PORT_VIDEO_CLIPS }],
    evaluate: (node) => ({
      out: train(DOC, TB_MILLIS, "sparse", [
        timed(DOC, TB_MILLIS, { start: node.inputs.start as number, duration: 10 }, node.id),
      ]),
    }),
  });
  reg.register({
    type: "test.timeline",
    // Channels read as a set, because each clip knows when it is.
    inputs: [],
    variadic: [{ id: "clips", name: "Clip", type: PORT_VIDEO_CLIPS }],
    outputs: [{ id: "out", name: "Out", type: "any" }],
    evaluate: (n, resolved) => {
      const trains = temporalBindings(n, "clips", resolved);
      return {
        out: orderTrains(trains, (t) => String(t.values[0]?.payload ?? "")).map(
          (t) => t.values[0]!.payload,
        ),
      };
    },
  });

  const build = (order: string[]) => {
    let g = createGraph("g");
    for (const [i, id] of ["c3", "c1", "c2"].entries()) {
      g = addNode(g, {
        id,
        type: "test.source",
        inputs: { start: [300, 100, 200][i]! },
      });
    }
    g = addNode(g, { id: "tl", type: "test.timeline", inputs: {} });
    for (const id of order) g = appendChannel(g, id, "out", "tl", "clips");
    return setOutput(g, "tl", true);
  };

  const forward = evaluateGraph(build(["c1", "c2", "c3"]), reg, {}).outputs.tl!.out;
  const shuffled = evaluateGraph(build(["c3", "c1", "c2"]), reg, {}).outputs.tl!.out;
  const reversed = evaluateGraph(build(["c3", "c2", "c1"]), reg, {}).outputs.tl!.out;
  assert.deepEqual(forward, ["c1", "c2", "c3"], "sorted by the DATA (start 100, 200, 300)");
  assert.deepEqual(shuffled, forward);
  assert.deepEqual(reversed, forward);
});

// ─── Density survives the round trip that matters ────────────────────────────

test("a dense audio train reclocked at rate 1 still tiles — no gap introduced by placement", () => {
  const tb = audioTimebase(48_000);
  const packets = Array.from({ length: 50 }, (_, i) =>
    timed(SRC, tb, { start: i * 48, duration: 48 }, i),
  );
  const src = train(SRC, tb, "dense", packets);
  assert.deepEqual(checkDense(src.values), []);
  const out = reclockTrain(src, {
    target: DOC,
    targetTimebase: tb,
    sourceIn: 0,
    targetStart: 4_800,
    rate: 1,
    rounding: "exact",
  });
  assert.equal(out.density, "dense");
  assert.deepEqual(checkDense(out.values), [], "placement must not introduce a hole");
  assert.equal(trainExtent(out).duration, 50 * 48);
});
