/**
 * Physical gateway for the common `commandagi/robot-action@1` policy contract.
 *
 * The simulator owns its kinematics and compiles the same token to its `pose` command. This module is
 * the physical counterpart: it describes a RobotHardware action space against an exact embodiment
 * pose/joints structured-stream frame, rejects mismatched/stale/replayed tokens, and translates accepted
 * joint targets to the existing host RobotDriver `{type:"pose", pose}` command.
 *
 * It deliberately does not claim physical IK, torque calibration, collision avoidance, rate limiting, or
 * an emergency stop. Those remain controller/driver responsibilities. The host (host-core `robot-control.ts`)
 * holds the gateway beside its driver session: it resolves the pose/joints unit, updates the gateway, then
 * dispatches to the driver.
 */

import type { RobotHardware } from "./robotHardware";

export const ROBOT_ACTION_SCHEMA = "commandagi/robot-action@1" as const;

export interface RobotControlFrameReference {
  sourceDomain: "embodiment";
  /** Structured INTEGRAL path, never the latest-unit `.latest.json` alias. */
  streamPath: string;
  /** Changes on reconnect/reset so frames from different control sessions cannot alias. */
  epoch: string;
  /** Embodiment monotonic clock in seconds. */
  monotonicTime: number;
  /** Monotonic sequence within the epoch. */
  frameSequence: number;
}

/** Metadata attached to one latest pose/joints structured-stream unit. */
export interface RobotStructuredObservation {
  channel: "pose" | "joints";
  epoch: string;
  monotonicTime: number;
  frameSequence: number;
}

export interface PhysicalRobotActionCapability {
  index: number;
  name: string;
  jointId: string;
  role: string;
  mode: "position";
  unit: "normalized";
  range: [number, number];
}

export interface PhysicalRobotControlDescriptor {
  schema: typeof ROBOT_ACTION_SCHEMA;
  robotId: string;
  reference: RobotControlFrameReference;
  maxObservationLagSec: number;
  maxObservationLagFrames: number;
  actuators: PhysicalRobotActionCapability[];
  ikPositionSites: [];
  tokenKinds: readonly ["joint_pose", "joint_vector"];
}

interface PhysicalTokenBase {
  schema?: typeof ROBOT_ACTION_SCHEMA;
  robotId?: string;
  actionSequence: number;
  basedOn: RobotControlFrameReference;
}

export interface PhysicalJointPoseActionToken extends PhysicalTokenBase {
  kind: "joint_pose";
  values: Record<string, number>;
  valueSpace?: "native" | "normalized";
}

export interface PhysicalJointVectorActionToken extends PhysicalTokenBase {
  kind: "joint_vector";
  values: number[];
  valueSpace?: "native" | "normalized";
}

export type PhysicalRobotActionToken =
  | PhysicalJointPoseActionToken
  | PhysicalJointVectorActionToken;

/** The existing host-core InputAdapter/RobotDriver command shape. */
export interface PhysicalRobotPoseCommand {
  type: "pose";
  pose: Record<string, number>;
}

export interface CompiledPhysicalRobotAction {
  action: "pose";
  payload: { robotId: string; pose: Record<string, number> };
  /** Direct input to the existing RobotDriver.execute seam. */
  controlAction: PhysicalRobotPoseCommand;
  actionSequence: number;
  basedOn: RobotControlFrameReference;
  clamped: string[];
}

export type CompilePhysicalRobotActionResult =
  | { ok: true; value: CompiledPhysicalRobotAction }
  | { ok: false; error: string };

export interface PhysicalRobotActionSink {
  execute(action: PhysicalRobotPoseCommand): Promise<void> | void;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function safeEmbodimentId(embodimentId: string): string {
  const id = embodimentId.trim();
  if (!id || id.includes("/") || id.includes("\\") || id === "." || id === "..") {
    throw new Error("robot embodiment id must be one non-empty path segment");
  }
  return id;
}

/** Convert latest structured-stream metadata to the common exact-frame reference. */
export function physicalRobotFrameReference(
  embodimentId: string,
  observation: RobotStructuredObservation,
): RobotControlFrameReference {
  const id = safeEmbodimentId(embodimentId);
  if (
    !observation.epoch.trim() ||
    !finite(observation.monotonicTime) ||
    observation.monotonicTime < 0 ||
    !Number.isSafeInteger(observation.frameSequence) ||
    observation.frameSequence < 0
  ) {
    throw new Error("robot observation requires a valid epoch, monotonic time, and frame sequence");
  }
  return {
    sourceDomain: "embodiment",
    streamPath: `.commandagi/robots/${id}/${observation.channel}.jsonl`,
    epoch: observation.epoch,
    monotonicTime: observation.monotonicTime,
    frameSequence: observation.frameSequence,
  };
}

/**
 * Select the joint-state frame as the control reference when available (it is the closest observation to
 * an actuator vector), otherwise use pose. Callers should pass their latest unit metadata.
 */
export function describePhysicalRobotControl(input: {
  embodimentId: string;
  hardware: RobotHardware;
  joints?: RobotStructuredObservation;
  pose?: RobotStructuredObservation;
  maxObservationLagSec?: number;
  maxObservationLagFrames?: number;
}): PhysicalRobotControlDescriptor {
  const observation = input.joints ?? input.pose;
  if (!observation) throw new Error("physical robot control requires a pose or joints observation");
  if (observation.channel !== "joints" && observation.channel !== "pose") {
    throw new Error("physical robot observation channel must be pose or joints");
  }
  return {
    schema: ROBOT_ACTION_SCHEMA,
    robotId: input.embodimentId,
    reference: physicalRobotFrameReference(input.embodimentId, observation),
    maxObservationLagSec: input.maxObservationLagSec ?? 0.5,
    maxObservationLagFrames: input.maxObservationLagFrames ?? 60,
    actuators: input.hardware.joints.map((joint, index) => ({
      index,
      name: joint.name,
      jointId: joint.name,
      role: joint.gripper ? "gripper" : "joint",
      mode: "position",
      unit: "normalized",
      // Existing physical drivers consume normalized values and map through jointToServo. A gripper's
      // honest input is 0..1; every other servo is -1..1.
      range: joint.gripper ? [0, 1] : [-1, 1],
    })),
    ikPositionSites: [],
    tokenKinds: ["joint_pose", "joint_vector"],
  };
}

function referenceError(value: unknown, descriptor: PhysicalRobotControlDescriptor): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "action basedOn requires an exact embodiment structured-stream frame";
  }
  const reference = value as Partial<RobotControlFrameReference>;
  if (
    reference.sourceDomain !== "embodiment" ||
    typeof reference.streamPath !== "string" ||
    !reference.streamPath.endsWith(".jsonl") ||
    reference.streamPath.endsWith(".latest.json") ||
    typeof reference.epoch !== "string" ||
    !reference.epoch ||
    !finite(reference.monotonicTime) ||
    reference.monotonicTime < 0 ||
    !Number.isSafeInteger(reference.frameSequence) ||
    Number(reference.frameSequence) < 0
  ) {
    return "action basedOn requires a embodiment structured integral, epoch, monotonic time, and frame sequence";
  }
  if (
    reference.streamPath !== descriptor.reference.streamPath ||
    reference.epoch !== descriptor.reference.epoch
  ) {
    return "action observation belongs to a different embodiment stream or epoch";
  }
  const timeLag = descriptor.reference.monotonicTime - reference.monotonicTime;
  const frameLag = descriptor.reference.frameSequence - Number(reference.frameSequence);
  if (timeLag < -1e-9 || frameLag < 0) {
    return "action basedOn frame is ahead of the authoritative embodiment frame";
  }
  if (timeLag > descriptor.maxObservationLagSec || frameLag > descriptor.maxObservationLagFrames) {
    return `action observation is stale (${timeLag.toFixed(3)}s, ${frameLag} frames behind)`;
  }
  return null;
}

function bounded(
  value: number,
  capability: PhysicalRobotActionCapability,
  valueSpace: "native" | "normalized",
): { value: number; clamped: boolean } {
  if (valueSpace === "normalized") {
    const normalized = Math.min(1, Math.max(-1, value));
    const [lo, hi] = capability.range;
    return {
      value: lo + ((normalized + 1) / 2) * (hi - lo),
      clamped: normalized !== value,
    };
  }
  const native = Math.min(capability.range[1], Math.max(capability.range[0], value));
  return { value: native, clamped: native !== value };
}

/** Validate and compile one untrusted common-contract token into the existing physical actuator command. */
export function compilePhysicalRobotActionToken(
  input: unknown,
  descriptor: PhysicalRobotControlDescriptor,
): CompilePhysicalRobotActionResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "action token must be an object" };
  }
  const token = input as Partial<PhysicalRobotActionToken> & Record<string, unknown>;
  if (token.schema != null && token.schema !== ROBOT_ACTION_SCHEMA) {
    return { ok: false, error: `unsupported action schema "${String(token.schema)}"` };
  }
  if (token.robotId != null && token.robotId !== descriptor.robotId) {
    return {
      ok: false,
      error: `action targets robot "${String(token.robotId)}", expected "${descriptor.robotId}"`,
    };
  }
  if (!Number.isSafeInteger(token.actionSequence) || Number(token.actionSequence) < 0) {
    return { ok: false, error: "action sequence must be a non-negative safe integer" };
  }
  const frameError = referenceError(token.basedOn, descriptor);
  if (frameError) return { ok: false, error: frameError };
  if (token.kind !== "joint_pose" && token.kind !== "joint_vector") {
    return { ok: false, error: `unsupported physical action kind "${String(token.kind)}"` };
  }
  if (
    token.valueSpace != null &&
    token.valueSpace !== "native" &&
    token.valueSpace !== "normalized"
  ) {
    return { ok: false, error: `unsupported value space "${String(token.valueSpace)}"` };
  }
  const valueSpace = token.valueSpace === "normalized" ? "normalized" : "native";

  const pose: Record<string, number> = {};
  const clamped: string[] = [];
  if (token.kind === "joint_vector") {
    if (!Array.isArray(token.values)) {
      return { ok: false, error: "joint_vector.values must be an array" };
    }
    if (token.values.length !== descriptor.actuators.length) {
      return {
        ok: false,
        error: `joint_vector requires ${descriptor.actuators.length} values in descriptor order`,
      };
    }
    for (let index = 0; index < descriptor.actuators.length; index++) {
      const capability = descriptor.actuators[index]!;
      const value = token.values[index];
      if (!finite(value)) {
        return { ok: false, error: `joint_vector value ${index} must be finite` };
      }
      const target = bounded(value, capability, valueSpace);
      pose[capability.name] = target.value;
      if (target.clamped) clamped.push(capability.name);
    }
  } else {
    if (!token.values || typeof token.values !== "object" || Array.isArray(token.values)) {
      return { ok: false, error: "joint_pose.values must be an object" };
    }
    const capabilities = new Map(
      descriptor.actuators.map((capability) => [capability.name, capability]),
    );
    for (const [name, value] of Object.entries(token.values)) {
      const capability = capabilities.get(name);
      if (!capability) return { ok: false, error: `unknown actuator "${name}"` };
      if (!finite(value)) {
        return { ok: false, error: `actuator "${name}" target must be finite` };
      }
      const target = bounded(value, capability, valueSpace);
      pose[name] = target.value;
      if (target.clamped) clamped.push(name);
    }
    if (!Object.keys(pose).length) {
      return { ok: false, error: "joint_pose requires at least one actuator target" };
    }
  }

  const basedOn = { ...(token.basedOn as RobotControlFrameReference) };
  const actionSequence = Number(token.actionSequence);
  const payload = { robotId: descriptor.robotId, pose };
  return {
    ok: true,
    value: {
      action: "pose",
      payload,
      controlAction: { type: "pose", pose },
      actionSequence,
      basedOn,
      clamped,
    },
  };
}

/**
 * Stateful trust boundary. Sequence advances only after the existing driver successfully executes, so a
 * transport failure remains retryable while replayed/out-of-order accepted commands are rejected.
 */
export class PhysicalRobotActionGateway {
  private descriptorValue: PhysicalRobotControlDescriptor;
  private lastActionSequence: number | null = null;

  constructor(input: Parameters<typeof describePhysicalRobotControl>[0]) {
    this.descriptorValue = describePhysicalRobotControl(input);
  }

  descriptor(): PhysicalRobotControlDescriptor {
    return structuredClone(this.descriptorValue);
  }

  updateObservation(observation: RobotStructuredObservation): PhysicalRobotControlDescriptor {
    this.descriptorValue = {
      ...this.descriptorValue,
      reference: physicalRobotFrameReference(this.descriptorValue.robotId, observation),
    };
    return this.descriptor();
  }

  async dispatch(
    token: unknown,
    sink: PhysicalRobotActionSink,
  ): Promise<CompilePhysicalRobotActionResult> {
    const compiled = compilePhysicalRobotActionToken(token, this.descriptorValue);
    if (!compiled.ok) return compiled;
    const sequence = compiled.value.actionSequence;
    if (this.lastActionSequence != null && sequence <= this.lastActionSequence) {
      return {
        ok: false,
        error: `action sequence ${sequence} is not newer than ${this.lastActionSequence}`,
      };
    }
    await sink.execute(compiled.value.controlAction);
    this.lastActionSequence = sequence;
    return compiled;
  }
}
