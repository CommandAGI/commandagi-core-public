/**
 * Drive a servo-bus arm (SO-100/101 on Feetech STS, Koch / Trossen on Dynamixel 2.0) straight from the browser over
 * WebSerial — the desktop/Chrome twin of the mobile app's native USB path. The tab becomes the robot's host: a
 * {@link HostClient} opens the world's runtime WebSocket and routes every control action to a
 * {@link WebSerialArmDriver}.
 *
 * The arm is driven by the ONE servo-bus implementation (packages/runtime/adapters/drivers/servo-bus.js, the grammar in
 * packages/domain/world/protocols/{feetech,dynamixel}.js; docs/devices.md § from old commandagi): positions are read
 * back from the servos, arming holds the present pose (so arming never moves the arm), every goal is clamped to the
 * joint's declared travel and recorded, a failed write disarms and leaves the state unknown, and stop is torque off.
 * The joint map is the robot's device definition channel (`servoChannelOf` of its RobotHardware row).
 *
 * The old host-core copy of the Feetech framing (a port of the firmware's `sts_bus.h`) allocated one byte too few and
 * sent every packet without its last parameter; it is gone, not fixed twice.
 *
 * Authority: the person picked this port in the browser's chooser (or the extension holds its persisted grant) to
 * make this tab the arm's host — the standing grant for this unit. The first motion arms the session for it, recorded
 * like any other command; stop disarms.
 *
 * Needs on-embodiment verification — WebSerial can't run headless.
 *
 * It lives in host-core rather than in the web app because it has TWO unrelated consumers: the web app's
 * `UsbRobotConnectSheet` (a tab is the host, and the host dies with the tab) and the Chrome extension's robot page
 * (`deployments/clients/chrome-extension`), where the port GRANT persists across sessions so
 * `navigator.serial.getPorts()` re-acquires the arm with no chooser.
 */
import { ROBOT_DRIVER_PAYLOAD_SCHEMAS, type ControlAction } from "../protocol.js";
import type { RobotDriver } from "../adapters.js";
import { HostClient } from "../client.js";
import { processClockEpoch } from "../clock.js";
import { COMMANDAGI_ARM, type RobotHardware } from "@commandagi/primitives";
import { serial, type SerialPortLike } from "./servoBus.js";
import {
  servoChannelOf,
  servoCommandOf,
  type ServoChannel,
} from "../../../../domain/world/embodiments.js";
import {
  open as openFeetech,
  type ServoRecord,
  type ServoSession,
} from "../../../adapters/drivers/feetech-sts-serial.js";
import { open as openDynamixel } from "../../../adapters/drivers/dynamixel2-serial.js";

/**
 * A host-core {@link RobotDriver} over a servo-bus session. The host wire's verbs (`joint`/`pose`/`gripper`/`home`/
 * `reset`/`stop`/`move`/`back`/`turn`, normalized -1..1, a gripper 0..1) become servo-bus command records
 * (`servoCommandOf`); `move`/`back`/`turn` nudge the first two joints from their MEASURED positions.
 */
export class WebSerialArmDriver implements RobotDriver {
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
  /** The last positions the servos reported (raw units), from the session's state records. */
  readonly measured: Record<string, number> = {};

  constructor(
    private readonly session: ServoSession,
    readonly channel: ServoChannel,
    spec: Pick<RobotHardware, "id">,
    private readonly onAction?: (label: string) => void,
    private readonly stopActionLabel?: string,
  ) {
    this.robotType = spec.id;
  }

  /** Read every joint now (recorded as a state); the positions the servos report, never the goals. */
  async read(): Promise<{ values: Record<string, number>; missing: string[] }> {
    const r = await this.session.read();
    Object.assign(this.measured, r.values);
    return r;
  }

  /** Feed the session's records here (openWebSerialArm does): state records carry the measured positions. */
  observe(record: ServoRecord): void {
    if (record.kind === "state" && record.values) Object.assign(this.measured, record.values);
  }

  available(): boolean {
    return true; // constructed only with an already-open session
  }

  private async motion(record: { verb: string; [key: string]: unknown }): Promise<void> {
    if (!this.session.armed)
      await this.session.arm({ confirmed: true, unitKey: this.robotType, confirmedUnitKey: this.robotType });
    await this.session.send(record);
  }

  async execute(action: ControlAction): Promise<void> {
    const { type, ...payload } = action;
    if (type === "stop") {
      await this.session.stop();
      if (this.stopActionLabel) this.onAction?.(this.stopActionLabel);
      return;
    }
    if (type === "home" || type === "reset") {
      await this.motion({ verb: "home" });
      this.onAction?.("home");
      return;
    }
    if (type === "joint" || type === "gripper") {
      await this.motion(servoCommandOf(this.channel, type, payload));
      const value = typeof payload.value === "number" ? payload.value.toFixed(2) : "?";
      this.onAction?.(`${type === "joint" ? String(payload.name) : "gripper"} → ${value}`);
      return;
    }
    if (type === "pose") {
      // A pose names the joints it moves; names this arm does not have are ignored, as they always were.
      const names = new Set(this.channel.joints.map((j) => j.name));
      const pose = Object.fromEntries(
        Object.entries((payload.pose ?? {}) as Record<string, unknown>).filter(([n]) => names.has(n)),
      );
      if (!Object.keys(pose).length) return;
      await this.motion(servoCommandOf(this.channel, "pose", { pose }));
      this.onAction?.("pose");
      return;
    }
    if (type === "move" || type === "back" || type === "turn") {
      const joint = this.channel.joints[type === "turn" ? 0 : 1];
      if (!joint) return;
      const at = this.measured[joint.name];
      if (at === undefined) throw new Error(`${joint.name}: no measured position yet; not moving`);
      const v = typeof payload.value === "number" ? payload.value : type === "back" ? -0.3 : 0.3;
      const goal = Math.round(at + v * 0.25 * (joint.max - joint.min));
      await this.motion({ verb: "goal", joints: { [joint.name]: goal } });
      this.onAction?.(type);
    }
  }

  async dispose(): Promise<void> {
    await this.session.close(); // torque off, then the port
  }
}

/** The port chooser, filtered to the arm's known USB ids. Must be called from a user gesture. */
async function requestArmPort(spec: RobotHardware): Promise<SerialPortLike> {
  const s = serial();
  if (!s) throw new Error("WebSerial is not available on this embodiment");
  return s.requestPort({
    filters: (spec.usbHints ?? []).map((h) => ({
      usbVendorId: h.vendorId,
      usbProductId: h.productId,
    })),
  });
}

/**
 * Prompt the user to pick the SO-101's USB serial port and open the Feetech bus, returning a ready
 * {@link WebSerialArmDriver}. The chooser must be triggered by a user gesture. Throws if the user
 * cancels or the port can't open. Use this to attach an arm to ANY host (the dedicated USB-robot
 * thread below, or Worker mode) — the driver is just an InputAdapter.
 *
 * `port` skips the chooser for a port the caller ALREADY holds a grant to
 * (`navigator.serial.getPorts()`). That is not an optimisation and not a fallback — it is a
 * different consent state. In a web page the grant is per-session, so the chooser is the only way
 * in and this parameter is never used. In a Chrome EXTENSION the grant persists across restarts, so
 * on the second run there is no consent left to ask for, and showing a chooser anyway would train
 * the operator to click through a dialogue that is deciding nothing. Callers that pass it must
 * already know the port is granted; passing an ungranted port throws on open, loudly.
 */
export async function openWebSerialArm(
  opts: {
    spec?: RobotHardware;
    onAction?: (label: string) => void;
    port?: SerialPortLike;
    /** Every record the servo-bus session writes: the arm's stream for the run that holds it. */
    onRecord?: (record: ServoRecord) => void;
    onLog?: (line: string) => void;
    /**
     * A device definition's servo-bus channel (its joint map and coupled limits) in place of the robot row's; the
     * phone opens a unit's channel this way (expo-mobile-app's commandagi-robot).
     */
    channel?: ServoChannel;
    /** The unit: its key and its coupled limits across buses (streams.js unitCoupledOf). */
    unit?: { uid: string; key?: string; coupled?: unknown[] };
    /** The holder's registry of the unit's buses (adapters/drivers/unit-buses.js), shared by every bus it opens. */
    buses?: unknown;
    /** What onAction says after a stop. */
    stopActionLabel?: string;
  } = {},
): Promise<WebSerialArmDriver> {
  const spec = opts.spec ?? COMMANDAGI_ARM;
  const channel = opts.channel ?? servoChannelOf(spec);
  if (!channel) throw new Error(`${spec.label}: no servo-bus channel (${spec.protocol} over ${spec.transport})`);
  const port = opts.port ?? (await requestArmPort(spec));
  // The bus by the robot's wire protocol — Dynamixel (Koch/Trossen) vs Feetech (SO-arm) — over the same port.
  const open = (opts.channel ? opts.channel.dialect === "dynamixel-2" : spec.protocol === "dynamixel") ? openDynamixel : openFeetech;
  let driver: WebSerialArmDriver | null = null;
  const early: ServoRecord[] = [];
  const session = await open({
    channel,
    unit: opts.unit ?? { uid: spec.id },
    onRecord: (r) => {
      opts.onRecord?.(r);
      if (driver) driver.observe(r);
      else early.push(r);
    },
    onLog: opts.onLog,
    services: { serial: { requestPort: async () => port }, ...(opts.buses ? { buses: opts.buses } : {}) },
  });
  driver = new WebSerialArmDriver(session, channel, spec, opts.onAction, opts.stopActionLabel);
  for (const r of early) driver.observe(r);
  return driver;
}

export interface UsbArmThread {
  client: HostClient;
  stop: () => void;
}

/**
 * Prompt the user to pick the SO-101's USB serial port, open the bus, and start an in-browser host
 * bound to an already-registered world (`connect` target from `connectLocalRobot`). Returns the live
 * HostClient + a stop(). Throws if the user cancels the port chooser or the port can't open.
 */
export async function startUsbArm(opts: {
  connect: { controlUrl: string; token: string; embodimentId: string };
  /** What to call the joint-control channel in the embodiment UI — supplied already translated. */
  channelLabel: string;
  spec?: RobotHardware;
  onAction?: (label: string) => void;
  onStatus?: (status: string) => void;
  /** An already-granted port — see {@link openWebSerialArm}. */
  port?: SerialPortLike;
}): Promise<UsbArmThread> {
  const driver = await openWebSerialArm({
    spec: opts.spec,
    onAction: opts.onAction,
    port: opts.port,
  });

  const client = new HostClient({
    connect: opts.connect,
    // One epoch per page load. The arm is driven from this document; re-opening the port or
    // restarting the host inside the same page is not the robot power-cycling.
    clockEpoch: processClockEpoch(),
    embodimentKind: "robot",
    // No camera from the browser host — control-only. (A webcam channel could be added later.)
    channel: { channelId: "arm", label: opts.channelLabel, kind: "joints" },
    input: driver,
    reconnect: true,
    onStatus: (st) => opts.onStatus?.(st),
  });
  await client.start();
  return {
    client,
    stop: () => client.stop(),
  };
}
