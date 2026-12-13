/**
 * HostClient adapter for the canonical physical `commandagi/robot-action@1` gateway.
 *
 * Validation and compilation live in @commandagi/core. This file only adapts an encoder observation
 * and the HostClient InputAdapter callback to that shared implementation, then adds per-host replay
 * state whose sequence advances after a successful hardware write.
 */

import {
  compilePhysicalRobotActionToken,
  physicalRobotFrameReference,
  type PhysicalRobotControlDescriptor,
} from "@commandagi/primitives";
import type {
  RobotControlDescriptor,
  RobotFrameReference,
  RobotJointObservation,
} from "./adapters.js";
import type { ControlAction } from "./protocol.js";

export const ROBOT_ACTION_SCHEMA = "commandagi/robot-action@1" as const;
export const ROBOT_STATE_SCHEMA = "commandagi/robot-state@1" as const;

export interface CompiledRobotAction {
  action: ControlAction & { type: "pose"; pose: Record<string, number> };
  actionSequence: number;
  basedOn: RobotFrameReference;
  clamped: string[];
}

export type CompileRobotActionResult =
  | { ok: true; value: CompiledRobotAction }
  | { ok: false; error: string };

/** Convert a driver's encoder sample to the canonical physical structured-integral reference. */
export function robotFrameReference(
  robotId: string,
  observation: RobotJointObservation,
): RobotFrameReference {
  return physicalRobotFrameReference(robotId, {
    channel: "joints",
    epoch: observation.epoch,
    monotonicTime: observation.monotonicTime,
    frameSequence: observation.frameSequence,
  });
}

/** Compile through the canonical core validator to the existing `{type:"pose", pose}` driver seam. */
export function compileRobotAction(
  input: unknown,
  descriptor: RobotControlDescriptor,
): CompileRobotActionResult {
  const result = compilePhysicalRobotActionToken(
    input,
    descriptor as PhysicalRobotControlDescriptor,
  );
  if (!result.ok) return result;
  return {
    ok: true,
    value: {
      action: {
        type: "pose",
        pose: { ...result.value.controlAction.pose },
      },
      actionSequence: result.value.actionSequence,
      basedOn: result.value.basedOn,
      clamped: result.value.clamped,
    },
  };
}

/**
 * Stateful replay boundary. A sequence advances only after the servo pose write succeeds, so a
 * transport failure can be retried while an already-applied action cannot be replayed.
 */
export class RobotActionGate {
  private lastActionSequence: number | null = null;

  async dispatch(
    input: unknown,
    descriptor: RobotControlDescriptor,
    execute: (action: ControlAction) => Promise<void> | void,
  ): Promise<CompileRobotActionResult> {
    const compiled = compileRobotAction(input, descriptor);
    if (!compiled.ok) return compiled;
    if (
      this.lastActionSequence != null &&
      compiled.value.actionSequence <= this.lastActionSequence
    ) {
      return {
        ok: false,
        error: `action sequence ${compiled.value.actionSequence} is not newer than ${this.lastActionSequence}`,
      };
    }
    await execute(compiled.value.action);
    this.lastActionSequence = compiled.value.actionSequence;
    return compiled;
  }
}
