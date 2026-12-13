import { test } from "node:test";
import assert from "node:assert/strict";
import RAPIER from "@dimforge/rapier3d-compat";
import { SimEngine } from "../../../../../runtime/adapters/sim-engine.js";
// @ts-expect-error plain JS
import { RunWriter } from "../../../../../runtime/adapters/streams.js";
// @ts-expect-error plain JS
import { designSimulationRecorder } from "../../../../../appkit/workbench/design-sim-recorder.js";
import { parseRecords } from "../../../../../domain/world/streams.js";
import { decodeFrames } from "../../../../../domain/world/bytes.js";
import { parseSimCommands } from "./simCommands";
import { stepSimulation, type SteppedEngine } from "./simStepper";

await RAPIER.init();

const scene = {
  name: "hinge",
  hz: 240,
  record_hz: 24,
  gravity: [0, 0, 0],
  bodies: [
    { id: "post", shape: { type: "box", hx: 0.1, hy: 0.1, hz: 0.1 }, type: "fixed", at: [0, 0, 0] },
    { id: "jaw", shape: { type: "box", hx: 0.3, hy: 0.05, hz: 0.05 }, at: [0.3, 0, 0], mass: 1 },
  ],
  constraints: [
    { id: "hinge", type: "revolute", a: "post", b: "jaw", anchor_a: [0, 0, 0], anchor_b: [-0.3, 0, 0], axis: [0, 1, 0], motor: { target: 0, stiffness: 400, damping: 40 } },
  ],
};

type Sink = { files: Map<string, Uint8Array>; write: (p: string, b: Uint8Array) => Promise<{ version: string }>; append: (p: string, b: Uint8Array) => Promise<{ size: number }>; text: (p: string) => string };
const memory = (): Sink => {
  const files = new Map<string, Uint8Array>();
  const join = (p: string, b: Uint8Array) => {
    const old = files.get(p) ?? new Uint8Array(0);
    const all = new Uint8Array(old.length + b.length);
    all.set(old);
    all.set(b, old.length);
    files.set(p, all);
    return all.length;
  };
  return {
    files,
    write: async (p, b) => (files.set(p, new Uint8Array(b)), { version: String(b.length) }),
    append: async (p, b) => ({ size: join(p, b) }),
    text: (p) => new TextDecoder().decode(files.get(p) ?? new Uint8Array(0)),
  };
};

test("a launch records each command before the engine gets it and before any frame after its step; a refused command is recorded as refused", async () => {
  const sink = memory();
  const run = await RunWriter.start(sink, { ofRef: "../../Hinge.3d.tsx", reality: "simulation", kind: "thread", replica: "page-a" });
  const recorder = designSimulationRecorder(run, "person:local");
  const engine = new SimEngine(scene, { rapier: RAPIER });
  const inputPath = () => [...sink.files.keys()].find((p) => p.includes("sim-input@") && p.endsWith("records.jsonl")) ?? "";
  const log: { what: string; t?: number; recordedBefore?: boolean }[] = [];
  const traced: SteppedEngine = {
    frame: () => engine.frame(),
    run: (n, o) => engine.run(n, o),
    apply: (cmd: Record<string, unknown>) => {
      const mine = (parseRecords(sink.text(inputPath())).records as Record<string, unknown>[]).filter((r: Record<string, unknown>) => r.kind === "command" && r.verb === cmd.verb && r.constraint === cmd.constraint);
      log.push({ what: `apply ${String(cmd.verb)}:${String(cmd.constraint)}`, recordedBefore: mine.length > 0 });
      return engine.apply(cmd as never);
    },
  };
  const wrapped = {
    ...recorder,
    frames: async (rows: number[][]) => {
      log.push({ what: "frames", t: rows.at(-1)![0] });
      await recorder.frames(rows);
    },
  };
  const { commands } = parseSimCommands([
    '{"at": 0.5, "verb": "motor", "constraint": "hinge", "target": 0.4}',
    '{"at": 0.25, "verb": "motor", "constraint": "nope", "target": 1}',
    '{"at": 9, "verb": "motor", "constraint": "hinge", "target": 0}',
  ]);
  await recorder.begin(scene);
  const result = await stepSimulation(traced, { hz: 240, seconds: 1, commands, recorder: wrapped });

  await recorder.finish();
  engine.dispose();

  // The record of each command that reached the engine was already in the stream when the engine got it.
  const applies = log.filter((l) => l.what.startsWith("apply"));
  assert.deepEqual(applies.map((l) => [l.what, l.recordedBefore]), [["apply motor:nope", true], ["apply motor:hinge", true]]);
  // Frames up to a command's step come before it; frames after come later: the strands tell the order the engine lived.
  const at = (what: string) => log.findIndex((l) => l.what === what);
  const before = log.slice(0, at("apply motor:hinge")).filter((l) => l.what === "frames");
  const after = log.slice(at("apply motor:hinge") + 1).filter((l) => l.what === "frames");
  assert.ok(before.every((l) => l.t! <= 0.5 + 1e-9) && after.every((l) => l.t! > 0.5), "no frame past the command's step is written before its command");

  // The stream: command, then its outcome, per command, with the principal and the scene second.
  const parsed = parseRecords(sink.text(inputPath()));
  const problems: unknown[] = parsed.problems;
  const records = parsed.records as Record<string, unknown>[] & { [i: number]: Record<string, unknown> };
  assert.deepEqual(problems, []);
  assert.deepEqual(
    records.map((r: Record<string, unknown>) => [r.kind, r.event ?? r.verb, r.by ?? r.command]),
    [["command", "motor", "person:local"], ["event", "rejected", 1], ["command", "motor", "person:local"], ["event", "applied", 2], ["command", "motor", "person:local"], ["event", "rejected", 3]],
  );
  assert.deepEqual(records.filter((r: Record<string, unknown>) => r.kind === "command").map((r: Record<string, unknown>) => r.at), [0.25, 0.5, 9]);
  assert.match(String(records[1]!.reason), /nope/);
  assert.equal(records[1]!.src, "sim");
  assert.equal(records[3]!.step, 120);
  assert.equal(records[5]!.reason, "after the end of the simulation");
  assert.equal(applies.length, 2, "a command past the end never reaches the engine");
  assert.deepEqual(result.commands.map((c) => "rejected" in c), [true, false, true]);

  // The run stays a simulation, names the simulator the scene made, and its frames are whole and in order.
  const runJson = JSON.parse(sink.text(`runs/${run.id}/run.json`));
  assert.equal(runJson.reality, "simulation");
  assert.equal(runJson.simulator.driver, "sim");
  const dir = [...sink.files.keys()].find((p) => p.includes("/sim@") && p.endsWith("data.bin"))!;
  const meta = JSON.parse(sink.text(dir.replace("data.bin", "stream.json")));
  const decoded = decodeFrames(meta.encoding, sink.files.get(dir)!);
  assert.deepEqual(decoded.problems, []);
  assert.equal(decoded.frames.length, result.frames.length);
  assert.ok(decoded.frames.every((f: number[], i: number) => i === 0 || f[0]! > decoded.frames[i - 1]![0]!), "time only goes forward");
});
