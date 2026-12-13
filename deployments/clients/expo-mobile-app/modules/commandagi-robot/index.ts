/**
 * `commandagi-robot` — the local Expo native module that lets the phone hold a robot's servo bus over USB-OTG, so one
 * Android embodiment is camera + screen + actuator at once (the "no-ESP32" path).
 *
 * Native side: the phone's USB serial ports as bytes (Kotlin, usb-serial-for-android; iOS has none). It knows no servo
 * protocol. Every goal goes through the ONE servo-bus session (packages/runtime/adapters/drivers/servo-bus.js, through
 * host-core's {@link WebSerialArmDriver}) over that byte port ({@link nativePort}): positions read back, arming holds the
 * present pose, every goal clamped to its joint's travel, the channel's coupled limits and the unit's limits across its
 * buses checked (servo-bus.js, adapters/drivers/unit-buses.js), every goal recorded before its bytes are written, a
 * refusal recorded as a note with nothing sent, and stop (torque off) sent whatever the pose. So a rule has one
 * definition (packages/domain/world) and no copy in native code.
 *
 * Authority: the person plugged the board in, granted Android's USB permission, and turned the arm on in robot mode;
 * the platform's thread checks the principal's authority and records each action before it reaches the phone
 * (api-worker actuation-controller). The first motion arms the session for this robot, recorded like any command.
 */
import {
  ROBOT_DRIVER_PAYLOAD_SCHEMAS,
  type ControlAction,
  type RobotDriver,
  type RobotDriverDescription,
  type RobotFrameReference,
  type RobotJointObservation,
} from "@commandagi/host-core";
import { openWebSerialArm, type SerialPortLike, type WebSerialArmDriver } from "@commandagi/host-core/webserial";
import { COMMANDAGI_ARM, type RobotHardware } from "@commandagi/primitives";
import { servoChannelOf, type ServoChannel } from "../../../../../packages/domain/world/embodiments.js";
import type { ServoRecord } from "../../../../../packages/runtime/adapters/drivers/feetech-sts-serial.js";
import { getNativeModule, type CommandagiRobotNativeModule } from "./src/CommandagiRobotModule";
import { nativePort } from "./src/nativeSerial";

export {
  __setNativeModuleForTests,
  getNativeModule,
  type CommandagiRobotNativeModule,
  type NativeSerialPortInfo,
} from "./src/CommandagiRobotModule";
export { nativePort, toBase64, fromBase64 } from "./src/nativeSerial";

/** Optional hooks so the UI can reflect what the arm is doing / when something goes wrong. */
export interface UsbArmDriverHooks {
  /** Called with a short human label after each applied verb, e.g. "elbow_flex → 0.30". */
  onAction?: (label: string) => void;
  /** Called with a human-readable message when a verb fails or is refused (no robot, a limit, a bus error). */
  onError?: (message: string) => void;
  /** Every record the servo-bus session writes, in order: a goal as sent before its bytes, a refusal, a read-back state. */
  onRecord?: (record: ServoRecord) => void;
}

/** Which bus to hold, when it is not the robot row's own channel on the first port. */
export interface UsbArmOptions {
  /** A device definition's servo-bus channel (its joint map and coupled limits). Default: the robot row's. */
  channel?: ServoChannel;
  /** The unit: its key and its limits across buses (streams.js unitCoupledOf). */
  unit?: { uid: string; key?: string; coupled?: unknown[] };
  /** The phone's registry of the unit's buses (adapters/drivers/unit-buses.js unitBuses()), shared by its buses. */
  buses?: unknown;
  /** The native port id (listPorts); default: the first permitted port. */
  port?: string;
}

/** Raw measured units → the wire's normalized position (-1..1, a gripper 0..1), the inverse of servoUnits. */
export function servoToJoint(joint: { name: string; min: number; max: number; gripper?: boolean }, raw: number): number {
  const span = joint.max - joint.min;
  if (!Number.isFinite(raw) || span <= 0) {
    throw new Error(`invalid encoder/calibration for ${joint.name}`);
  }
  const t = Math.max(0, Math.min(1, (raw - joint.min) / span));
  return joint.gripper ? t : t * 2 - 1;
}

/**
 * A host-core {@link RobotDriver} for a servo-bus robot (the SO-101 / `commandagi-arm`, or a definition's channel) on
 * the phone's USB serial port. It is an `InputAdapter`, so the phone passes it as its `input`, and every `control`
 * action the platform sends becomes a servo-bus command of the shared session.
 */
export class UsbArmDriver implements RobotDriver {
  readonly robotType: string;
  readonly controls = [
    {
      channelId: "ctrl",
      kind: "ctrl",
      label: "Robot actuators",
      actions: ["joint", "pose", "gripper", "home", "reset", "stop", "move", "back", "turn"],
      payloadSchema: ROBOT_DRIVER_PAYLOAD_SCHEMAS,
    },
  ];
  readonly channel: ServoChannel;
  private readonly spec: RobotHardware;
  private readonly hooks: UsbArmDriverHooks;
  private readonly opts: UsbArmOptions;
  private arm: WebSerialArmDriver | null = null;
  private opening: Promise<WebSerialArmDriver> | null = null;
  private epoch = "";
  private connectedAtMs = 0;
  private frameSequence = 0;

  constructor(spec: RobotHardware = COMMANDAGI_ARM, hooks: UsbArmDriverHooks = {}, opts: UsbArmOptions = {}) {
    const channel = opts.channel ?? servoChannelOf(spec);
    if (!channel) throw new Error(`${spec.label}: no servo-bus channel (${spec.protocol} over ${spec.transport})`);
    this.spec = spec;
    this.robotType = spec.id;
    this.hooks = hooks;
    this.opts = opts;
    this.channel = channel;
  }

  /** True only when a compatible USB serial board is attached AND USB permission is granted. */
  async available(): Promise<boolean> {
    const mod = getNativeModule();
    if (!mod) return false;
    try {
      return await mod.isSerialAttached();
    } catch {
      return false;
    }
  }

  /** Claim the USB port and open the servo-bus session (it reads every joint; motion waits for arming). Idempotent. */
  async connect(): Promise<void> {
    await this.session();
  }

  private session(): Promise<WebSerialArmDriver> {
    if (this.arm) return Promise.resolve(this.arm);
    this.opening ??= (async () => {
      const mod = getNativeModule();
      if (!mod) throw new Error("robot module not linked");
      const port = this.opts.port ?? (await firstPermittedPort(mod));
      const arm = await openWebSerialArm({
        spec: this.spec,
        channel: this.channel,
        unit: this.opts.unit,
        buses: this.opts.buses,
        port: nativePort(mod, port) as unknown as SerialPortLike,
        onRecord: (r) => this.hooks.onRecord?.(r),
        onAction: (label) => this.hooks.onAction?.(label),
        stopActionLabel: "stop · torque off",
      });
      this.arm = arm;
      this.epoch = makeEpoch();
      this.connectedAtMs = monotonicMs();
      this.frameSequence = 0;
      return arm;
    })().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  /**
   * Read an authoritative encoder frame. A servo that does not answer rejects the whole frame: substituting last goals
   * would make exact-frame policy validation look safe while describing imagined motion.
   */
  async readJointState(): Promise<RobotJointObservation | null> {
    const arm = await this.session();
    const { values, missing } = await arm.read();
    if (missing.length) {
      this.hooks.onError?.(`encoder read failed for ${missing.join(", ")}`);
      return null;
    }
    const joints: Record<string, number> = {};
    for (const joint of this.channel.joints) joints[joint.name] = servoToJoint(joint, values[joint.name]!);
    return {
      epoch: this.epoch,
      monotonicTime: Math.max(0, (monotonicMs() - this.connectedAtMs) / 1000),
      frameSequence: ++this.frameSequence,
      joints,
    };
  }

  /** Describe the normalized action space against the exact encoder frame HostClient supplied. */
  describeRobot(input: { robotId: string; reference: RobotFrameReference }): RobotDriverDescription {
    const actuators = this.channel.joints.map((joint, index) => {
      const range: [number, number] = joint.gripper ? [0, 1] : [-1, 1];
      return {
        index,
        name: joint.name,
        jointId: joint.name,
        role: joint.gripper ? "gripper" : "joint",
        mode: "position" as const,
        unit: "normalized" as const,
        range,
      };
    });
    return {
      id: input.robotId,
      morphology: this.spec.id,
      actuators: actuators.map((actuator) => ({ name: actuator.name, ctrlrange: [...actuator.range] as [number, number] })),
      actionSpace: {
        schema: "commandagi/robot-action@1",
        robotId: input.robotId,
        reference: { ...input.reference },
        maxObservationLagSec: 0.5,
        maxObservationLagFrames: 60,
        actuators,
        ikPositionSites: [],
        tokenKinds: ["joint_pose", "joint_vector"],
      },
    };
  }

  /**
   * Execute one control verb through the session. `stop` opens the session when it is not open (a torque-off channel
   * switches torque off as it opens) and then sends torque off; it never depends on a pose. A refusal or a bus error is
   * reported and thrown, so HostClient rejects the command and the thread records the outcome.
   */
  async execute(action: ControlAction): Promise<void> {
    try {
      if (!getNativeModule()) throw new Error("No robot attached");
      const arm = await this.session();
      await arm.execute(action);
    } catch (err) {
      this.hooks.onError?.(err instanceof Error ? err.message : "arm error");
      throw err;
    }
  }

  /** Close the session (torque off unless the channel holds) and release the USB port. */
  async dispose(): Promise<void> {
    const arm = this.arm ?? (await this.opening?.catch(() => null)) ?? null;
    this.arm = null;
    if (!arm) return;
    try {
      await arm.dispose();
    } finally {
      this.epoch = "";
      this.connectedAtMs = 0;
      this.frameSequence = 0;
    }
  }
}

/** The first port whose board the person has allowed, asking once for the first board when none is. */
async function firstPermittedPort(mod: CommandagiRobotNativeModule): Promise<string> {
  let ports = await mod.listPorts();
  if (!ports.some((p) => p.permitted)) {
    if (!(await mod.requestSerialPermission(null))) throw new Error("USB permission denied");
    ports = await mod.listPorts();
  }
  const port = ports.find((p) => p.permitted);
  if (!port) throw new Error("no USB serial port is attached and allowed");
  return port.port;
}

function monotonicMs(): number {
  return typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now();
}

function makeEpoch(): string {
  const random = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  return `usb-${Date.now().toString(36)}-${random}`;
}

/** A driver for the given robot type if the native module is linked, else null (no robot path). */
export function makeUsbArmDriver(
  spec: RobotHardware = COMMANDAGI_ARM,
  hooks: UsbArmDriverHooks = {},
  opts: UsbArmOptions = {},
): UsbArmDriver | null {
  return getNativeModule() ? new UsbArmDriver(spec, hooks, opts) : null;
}

let permissionAttemptedForPresentEmbodiment = false;

/** Is a compatible robot (USB serial bus board) attached + permitted right now? A cheap UI probe —
 *  on first detection it requests Android USB permission once. A denial is not re-prompted until the
 *  embodiment is unplugged/reinserted. False on iOS / Expo Go / when nothing is plugged in. Never throws. */
export async function isArmAttached(): Promise<boolean> {
  const mod = getNativeModule();
  if (!mod) return false;
  try {
    if (await mod.isSerialAttached()) return true;
    const present = await mod.isSerialPresent();
    if (!present) {
      permissionAttemptedForPresentEmbodiment = false;
      return false;
    }
    if (permissionAttemptedForPresentEmbodiment) return false;
    permissionAttemptedForPresentEmbodiment = true;
    return await mod.requestSerialPermission(null);
  } catch {
    return false;
  }
}
