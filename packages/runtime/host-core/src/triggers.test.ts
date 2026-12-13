import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FrameGate,
  decodeStructuredValue,
  frameChangeScore,
  type SourceGateTrigger,
} from "./triggers.js";

test("frameChangeScore is 0 for identical, ~1 for wholly different", () => {
  assert.equal(frameChangeScore("abcdef", "abcdef"), 0);
  assert.ok(frameChangeScore("aaaaaa", "bbbbbb") > 0.9);
  // a small change in a long string is a small score
  const a = "x".repeat(1000);
  const b = "x".repeat(999) + "y";
  assert.ok(frameChangeScore(a, b) < 0.1);
});

const onChange = (
  channelId: string,
  sensitivity: number,
  minIntervalMs?: number,
): SourceGateTrigger => ({
  // One rule per threshold: a shared id would seed both subscriptions from one clock.
  id: `change-${channelId}-${sensitivity}`,
  enabled: true,
  plane: "data",
  condition: {
    kind: "on_change",
    source: { embodimentId: "vm-1", channelId },
    sensitivity,
    minIntervalMs,
  },
});

const periodic = (
  channelId: string,
  everyMs: number,
  id = `periodic-${channelId}`,
): SourceGateTrigger => ({
  id,
  enabled: true,
  plane: "control",
  condition: { kind: "periodic", everyMs },
  effect: {
    kind: "sample",
    source: { embodimentId: "vm-1", channelId },
    into: { kind: "agent" },
  },
});

test("an ungated channel always forwards", () => {
  const g = new FrameGate();
  assert.equal(g.hasGate("screen"), false);
  assert.equal(g.gate("screen", "aaaa", 0).emit, true);
  assert.equal(g.gate("screen", "aaaa", 1).emit, true); // identical, but no gate → still forward
});

test("a gated channel suppresses unchanged frames and emits when it moves", () => {
  const g = new FrameGate();
  g.setTriggers([onChange("screen", 0.2)]);
  assert.equal(g.hasGate("screen"), true);
  assert.equal(g.gate("screen", "aaaaaaaa", 0).emit, true); // first frame always emits
  assert.equal(g.gate("screen", "aaaaaaaa", 1).emit, false); // identical → suppressed
  assert.equal(g.gate("screen", "bbbbbbbb", 2).emit, true); // fully changed → emit
});

test("slow drift accumulates against the last EMITTED frame, not the last captured", () => {
  const g = new FrameGate();
  g.setTriggers([onChange("c", 0.6)]);
  g.gate("c", "00000000", 1000); // emit (first)
  // each step is compared vs the last EMITTED "00000000", and stays below 0.6 until it really moves
  assert.equal(g.gate("c", "10000000", 1001).emit, false); // 1/8
  assert.equal(g.gate("c", "11110000", 1002).emit, false); // 4/8 = 0.5 < 0.6
  assert.equal(g.gate("c", "11111111", 1003).emit, true); // 8/8 = 1.0 ≥ 0.6 → emit
});

test("minIntervalMs debounces even when the frame changed enough", () => {
  const g = new FrameGate();
  g.setTriggers([onChange("c", 0.1, 1000)]);
  assert.equal(g.gate("c", "aaaa", 100_000).emit, true); // first emit
  assert.equal(g.gate("c", "zzzz", 100_500).emit, false); // changed but within 1000ms debounce
  assert.equal(g.gate("c", "zzzz", 101_200).emit, true); // debounce elapsed
});

test("effect placement does not change source gating; disabled triggers are ignored", () => {
  const g = new FrameGate();
  g.setTriggers([
    {
      id: "screen-control",
      enabled: true,
      plane: "control",
      condition: {
        kind: "on_change",
        source: { embodimentId: "vm-1", channelId: "screen" },
        sensitivity: 0.2,
      },
    },
    {
      id: "screen-disabled",
      enabled: false,
      plane: "data",
      condition: {
        kind: "on_change",
        source: { embodimentId: "vm-1", channelId: "screen" },
        sensitivity: 0.2,
      },
    },
  ]);
  assert.equal(g.hasGate("screen"), true); // the control-plane effect still needs source-side gating
});

test("a source-less entry rejects the whole replacement instead of authorizing its valid prefix", () => {
  const g = new FrameGate();
  g.setTriggers([onChange("screen", 0.2)]);
  assert.equal(g.hasGate("screen"), true);
  g.setTriggers([
    onChange("screen", 0.2),
    {
      id: "source-less",
      enabled: true,
      plane: "data",
      condition: { kind: "periodic", everyMs: 100 },
    },
  ]);
  assert.equal(g.hasGate("screen"), false);
});

test("periodic sampling marks due data without suppressing the shared stream", () => {
  const g = new FrameGate();
  g.setTriggers([periodic("pose", 100, "sample-pose")]);
  assert.deepEqual(g.gateData("pose", 1_000), {
    emit: true,
    firedTriggerIds: ["sample-pose"],
    evaluatedTriggerIds: [],
  });
  assert.deepEqual(g.gateData("pose", 1_099), {
    emit: true,
    firedTriggerIds: [],
    evaluatedTriggerIds: [],
  });
  assert.deepEqual(g.gateData("pose", 1_100), {
    emit: true,
    firedTriggerIds: ["sample-pose"],
    evaluatedTriggerIds: [],
  });
});

test("inline JSON and text observations drive generic source predicates", () => {
  const g = new FrameGate();
  g.setTriggers([
    {
      id: "keyword",
      enabled: true,
      plane: "control",
      condition: {
        kind: "on_match",
        source: { embodimentId: "vm-1", channelId: "transcript" },
        where: { op: "text_contains", path: "", value: "help" },
      },
      effect: { kind: "wake_agent" },
    },
  ]);
  const miss = g.gateData("transcript", 1, "data:text/plain,ordinary%20conversation");
  assert.deepEqual(miss, { emit: true, firedTriggerIds: [], evaluatedTriggerIds: ["keyword"] });
  const hit = g.gateData("transcript", 2, "data:text/plain,please%20HELP%20me");
  assert.deepEqual(hit, {
    emit: true,
    firedTriggerIds: ["keyword"],
    evaluatedTriggerIds: ["keyword"],
  });
});

test("producer-adapter keyword arrays preserve enter semantics when that adapter materializes them", () => {
  const g = new FrameGate();
  g.setTriggers([
    {
      id: "keyword-enter",
      enabled: true,
      plane: "control",
      condition: {
        kind: "on_match",
        source: { embodimentId: "vm-1", channelId: "transcript" },
        select: "/keywords/*",
        where: { op: "in", path: "", values: ["help", "emergency stop"] },
        transition: "enter",
      },
    },
  ]);
  assert.deepEqual(
    g.gateData("transcript", 1, "data:application/json,%7B%22keywords%22%3A%5B%5D%7D"),
    { emit: true, firedTriggerIds: [], evaluatedTriggerIds: ["keyword-enter"] },
  );
  assert.deepEqual(
    g.gateData(
      "transcript",
      2,
      "data:application/json,%7B%22keywords%22%3A%5B%22emergency%20stop%22%5D%7D",
    ),
    {
      emit: true,
      firedTriggerIds: ["keyword-enter"],
      evaluatedTriggerIds: ["keyword-enter"],
    },
  );
  assert.deepEqual(
    g.gateData("transcript", 3, "data:application/json,%7B%22keywords%22%3A%5B%22help%22%5D%7D")
      .firedTriggerIds,
    [],
  );
});

test("root scalar and vendor event JSON are modality-neutral host observations", () => {
  const g = new FrameGate();
  g.setTriggers([
    {
      id: "scalar",
      enabled: true,
      plane: "control",
      condition: {
        kind: "on_match",
        source: { embodimentId: "vm-1", channelId: "force" },
        where: { op: "gt", path: "", value: 80 },
      },
    },
    {
      id: "vendor-event",
      enabled: true,
      plane: "control",
      condition: {
        kind: "on_match",
        source: { embodimentId: "vm-1", channelId: "events" },
        where: { op: "eq", path: "/payload/state", value: "ready" },
      },
    },
  ]);
  assert.deepEqual(g.gateData("force", 1, "data:application/json,81.25").firedTriggerIds, [
    "scalar",
  ]);
  assert.deepEqual(
    g.gateData(
      "events",
      2,
      "data:application/vnd.vendor+event+json,%7B%22payload%22%3A%7B%22state%22%3A%22ready%22%7D%7D",
    ).firedTriggerIds,
    ["vendor-event"],
  );
});

test("structured decoding rejects oversized inline artifacts before hot-path allocation", () => {
  assert.equal(decodeStructuredValue(`data:text/plain,${"x".repeat(6_000_513)}`), undefined);
});

test("a periodic-only visual clock annotates due frames without reducing viewer cadence", () => {
  const g = new FrameGate();
  g.setTriggers([periodic("camera", 50, "camera-clock")]);
  assert.equal(g.gate("camera", "same", 10_000).emit, true);
  const betweenTicks = g.gate("camera", "same", 10_049);
  assert.equal(betweenTicks.emit, true);
  assert.deepEqual(betweenTicks.firedTriggerIds, []);
  const due = g.gate("camera", "same", 10_050);
  assert.equal(due.emit, true);
  assert.equal(due.score, 0);
  assert.deepEqual(due.firedTriggerIds, ["camera-clock"]);
});

test("independent on-change rules do not invent a permissive sensitivity/debounce pair", () => {
  const g = new FrameGate();
  g.setTriggers([onChange("screen", 0.1, 1_000), onChange("screen", 0.9)]);
  g.gate("screen", "aaaaaaaaaa", 10_000);
  // 20% change clears the low threshold, but that subscription is still debounced. It does not clear
  // the other subscription's 90% threshold, even though that one has no debounce.
  assert.equal(g.gate("screen", "bbaaaaaaaa", 10_100).emit, false);
  assert.equal(g.gate("screen", "bbbbbbbbbb", 10_101).emit, true);
});

test("runtime identity prevents same-named channels on other embodiments from being gated", () => {
  const g = new FrameGate();
  g.setTriggers([periodic("camera", 1_000)], "phone-2");
  assert.equal(g.hasGate("camera"), false);
  assert.equal(g.gate("camera", "unchanged", 1).emit, true);
});
