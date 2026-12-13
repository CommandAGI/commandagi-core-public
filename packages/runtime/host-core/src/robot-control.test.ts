import assert from "node:assert/strict";
import { test } from "node:test";
import type { RobotControlDescriptor, RobotJointObservation } from "./adapters.js";
import { RobotActionGate, compileRobotAction, robotFrameReference } from "./robot-control.js";

const observation: RobotJointObservation = {
  epoch: "usb-1",
  monotonicTime: 2,
  frameSequence: 20,
  joints: { shoulder: 0.1, gripper: 0.5 },
};
const reference = robotFrameReference("dev-1", observation);
const descriptor: RobotControlDescriptor = {
  schema: "commandagi/robot-action@1",
  robotId: "dev-1",
  reference,
  maxObservationLagSec: 0.5,
  maxObservationLagFrames: 5,
  actuators: [
    {
      index: 0,
      name: "shoulder",
      jointId: "shoulder",
      role: "joint",
      mode: "position",
      unit: "normalized",
      range: [-1, 1],
    },
    {
      index: 1,
      name: "gripper",
      jointId: "gripper",
      role: "gripper",
      mode: "position",
      unit: "normalized",
      range: [0, 1],
    },
  ],
  ikPositionSites: [],
  tokenKinds: ["joint_pose", "joint_vector"],
};

function token(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: "commandagi/robot-action@1",
    robotId: "dev-1",
    actionSequence: 1,
    basedOn: reference,
    kind: "joint_pose",
    valueSpace: "native",
    values: { shoulder: 0.4, gripper: 0.75 },
    ...overrides,
  };
}

test("physical robot frame references use the structured integral", () => {
  assert.deepEqual(reference, {
    sourceDomain: "embodiment",
    streamPath: ".commandagi/robots/dev-1/joints.jsonl",
    epoch: "usb-1",
    monotonicTime: 2,
    frameSequence: 20,
  });
  assert.throws(() => robotFrameReference("../bad", observation), /one non-empty path segment/);
});

test("common robot tokens compile to the existing normalized pose seam", () => {
  const compiled = compileRobotAction(
    token({
      kind: "joint_vector",
      valueSpace: "normalized",
      values: [0.5, 0],
    }),
    descriptor,
  );
  assert.equal(compiled.ok, true);
  if (!compiled.ok) return;
  assert.deepEqual(compiled.value.action, {
    type: "pose",
    pose: { shoulder: 0.5, gripper: 0.5 },
  });
});

test("wrong frame, stale frame, unknown joints, and non-finite values are rejected", () => {
  assert.match(
    compileRobotAction(token({ basedOn: { ...reference, epoch: "usb-old" } }), descriptor).ok
      ? ""
      : (
          compileRobotAction(
            token({ basedOn: { ...reference, epoch: "usb-old" } }),
            descriptor,
          ) as { ok: false; error: string }
        ).error,
    /different embodiment stream or epoch/,
  );
  const staleDescriptor = {
    ...descriptor,
    reference: { ...reference, monotonicTime: 3, frameSequence: 30 },
  };
  const stale = compileRobotAction(token(), staleDescriptor);
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.match(stale.error, /stale/);
  const unknown = compileRobotAction(token({ values: { finger2: 0.1 } }), descriptor);
  assert.equal(unknown.ok, false);
  const nonFinite = compileRobotAction(token({ values: { shoulder: Number.NaN } }), descriptor);
  assert.equal(nonFinite.ok, false);
});

test("replay advances only after the driver pose write succeeds", async () => {
  const gate = new RobotActionGate();
  const executed: unknown[] = [];
  let fail = true;
  await assert.rejects(
    gate.dispatch(token(), descriptor, async (action) => {
      if (fail) throw new Error("usb write failed");
      executed.push(action);
    }),
    /usb write failed/,
  );
  fail = false;
  const retry = await gate.dispatch(token(), descriptor, async (action) => {
    executed.push(action);
  });
  assert.equal(retry.ok, true);
  assert.equal(executed.length, 1);
  const replay = await gate.dispatch(token(), descriptor, async () => {
    throw new Error("must not execute replay");
  });
  assert.equal(replay.ok, false);
  if (!replay.ok) assert.match(replay.error, /not newer/);
});
