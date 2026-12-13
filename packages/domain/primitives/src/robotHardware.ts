/**
 * Physical-robot hardware registry — the single source of truth for the real robots a CommandAGI host
 * can be plugged into and drive. Distinct from `robots.ts` (which catalogs *simulation* morphologies):
 * this describes *hardware* — the bus protocol, transport, and per-joint calibration of an actual arm.
 *
 * A *host* (today: the Android app; tomorrow a laptop, a Pi, …) connects to a robot over some
 * transport, learns which {@link RobotHardware} it is, and drives it through the generic control verbs
 * every robot understands (`joint` / `pose` / `gripper` / `home` / `stop` / `move` / `turn`). This
 * registry is what makes "many different robot types" a data change, not a code change: to support a
 * new robot, add ONE {@link RobotHardware} entry here.
 *
 * Crucially the per-joint spec below is the SAME calibration the ESP32 arm firmware ships
 * (`deployments/clients/firmware/ESP32-SPI-SO101-arm/firmware/src/main.cpp` — servo ids, [min,max] limits, home pose, move speed),
 * so a phone driving the SO-101 directly over USB produces byte-identical motion to the ESP32 board.
 * The phone path simply removes the ESP32: the host speaks the servo-bus protocol itself.
 *
 * In the one ontology (docs/devices.md § from old commandagi) each robot here is a device definition in
 * `global/devices/<id>/definition.tsx` whose `servos` channel carries this joint map (`servoChannelOf` in
 * packages/domain/world/embodiments.js), and the packet grammar is packages/domain/world/protocols/{feetech,dynamixel}.js.
 * `tests/workbench/embodiments.test.mjs` fails when a joint map here and its definition disagree.
 */
import type { ControlPlaneDecl } from "./command-stream";

/** How a host physically reaches a robot. `usb-serial` = USB-OTG to a serial bus board (Android). */
export type RobotTransport = "usb-serial" | "ble" | "network";

/** The low-level bus protocol the actuators speak. `feetech-sts` = Feetech STS/SCS serial servo bus. */
export type RobotProtocol = "feetech-sts" | "dynamixel" | "custom";

/** One actuated joint: its servo-bus id and safe travel, all in raw servo units (0..4095 for STS). */
export interface RobotJoint {
  /** Stable joint name used in `joint`/`pose` control verbs, e.g. "shoulder_pan", "gripper". */
  name: string;
  /** Servo-bus id (1-based on the SO-101). */
  servoId: number;
  /** Inclusive safe travel in servo units. Goals are ALWAYS clamped into [min,max] before writing. */
  min: number;
  max: number;
  /** Rest/home position in servo units (a safe, low-torque posture). */
  home: number;
  /** Gripper joints take a 0..1 normalized input (0=closed, 1=open); regular joints take -1..1. */
  gripper?: boolean;
}

/**
 * How far a robot has been validated ON REAL HARDWARE — distinct from {@link RobotDriverStatus} (which
 * says whether our *code* can drive it). A robot can be `driver: "supported"` yet `verified: "untested"`:
 * the executor exists and the protocol bytes are correct, but we haven't put motion on a physical arm.
 *   - `untested` — never run on hardware (protocol may be unit-verified, but not end-to-end).
 *   - `bench`    — moved a real arm on the bench; calibration may still be rough / unverified per-build.
 *   - `verified` — exercised end-to-end (connect → teleop → all verbs) with calibrated limits we trust.
 *
 * Keep this honest: it drives the "we haven't tested this yet" smallprint in the connect modal and the
 * docs/architecture/platform/ROBOT_TEST_MATRIX.md ledger. This is a multi-phase effort — update `lastTested` + `note` as
 * hardware passes happen.
 */
export type RobotVerificationStatus = "untested" | "bench" | "verified";

export interface RobotVerification {
  status: RobotVerificationStatus;
  /** Short smallprint shown under the connect modal's final step (consumer-readable). */
  note?: string;
  /** ISO date (YYYY-MM-DD) of the last hardware test, if any. */
  lastTested?: string;
}

/** A connectable physical robot. */
export interface RobotHardware {
  /** Stable id used by host drivers + the `RobotDriver.robotType` seam, e.g. "commandagi-arm". */
  id: string;
  /** Consumer-facing label. */
  label: string;
  /** The BYO embodiment/resource class this robot registers as (mirrors CAGI_EMBODIMENT_KIND_META). */
  embodimentClass: string;
  transport: RobotTransport;
  protocol: RobotProtocol;
  /** Serial baud rate for `usb-serial` transports (Feetech STS default is 1,000,000). */
  baud?: number;
  /** Per-servo move speed in servo units (0 = max). Modest = smooth + safe. */
  moveSpeed?: number;
  /** The actuated joints, in bus order. */
  joints: RobotJoint[];
  /** USB vendor:product ids of serial bridge chips this robot is commonly seen behind (CH340, CP210x,
   *  FTDI, PL2303). Used only as a discovery hint; any CDC-ACM/known-bridge embodiment is accepted. */
  usbHints?: { vendorId: number; productId: number }[];
  /** How far this robot has been validated on real hardware (drives the connect-modal smallprint).
   *  Absent ⇒ treat as untested. */
  verified?: RobotVerification;
}

/**
 * The SO-101 / SO-ARM100 follower arm (6× Feetech STS3215 over a single-wire 1 Mbps bus). Driven
 * either by the on-board ESP32 (`deployments/clients/firmware/ESP32-SPI-SO101-arm`) OR — the phone path — straight from an Android
 * embodiment over USB-OTG to the Waveshare/Feetech bus servo driver board (no ESP32).
 */
export const COMMANDAGI_ARM: RobotHardware = {
  id: "commandagi-arm",
  label: "CommandAGI arm",
  embodimentClass: "byo.robot",
  transport: "usb-serial",
  protocol: "feetech-sts",
  baud: 1_000_000,
  moveSpeed: 800,
  joints: [
    { name: "shoulder_pan", servoId: 1, min: 700, max: 3400, home: 2048 },
    { name: "shoulder_lift", servoId: 2, min: 700, max: 3400, home: 2400 },
    { name: "elbow_flex", servoId: 3, min: 700, max: 3400, home: 2048 },
    { name: "wrist_flex", servoId: 4, min: 700, max: 3400, home: 2048 },
    { name: "wrist_roll", servoId: 5, min: 100, max: 3995, home: 2048 },
    { name: "gripper", servoId: 6, min: 1700, max: 2700, home: 2400, gripper: true },
  ],
  usbHints: [
    { vendorId: 0x1a86, productId: 0x7523 }, // CH340
    { vendorId: 0x1a86, productId: 0x5523 }, // CH341
    { vendorId: 0x10c4, productId: 0xea60 }, // CP2102 / CP210x
    { vendorId: 0x0403, productId: 0x6001 }, // FTDI FT232
    { vendorId: 0x067b, productId: 0x2303 }, // Prolific PL2303
  ],
  verified: {
    status: "untested",
    note: "The Feetech framing matches our bench-tested ESP32 firmware, but the browser/desktop USB path hasn't been verified on a physical arm yet.",
  },
};

/**
 * The SO-100 — the SO-101's predecessor, same 6× Feetech STS3215 bus, so we drive it identically.
 * Calibration starts from the SO-101's conservative defaults; run the LeRobot calibration per build.
 */
export const SO100_ARM: RobotHardware = {
  ...COMMANDAGI_ARM,
  id: "so-100",
  label: "SO-100 arm",
  verified: {
    status: "untested",
    note: "Same Feetech bus as the SO-101; the browser/desktop USB path isn't hardware-verified yet, and calibration may differ per build.",
  },
};

/**
 * Koch v1.1 (LeRobot) — 6× Dynamixel X-series (XL330/XL430) over a U2D2 / OpenRB-150 USB-serial
 * adapter, Protocol 2.0. Drivable today via the Dynamixel executor (WebSerial in the browser/desktop).
 * Positions are 0..4095 (center 2048) like the Feetech arms, so the verb→servo mapping is identical;
 * limits here are CONSERVATIVE (center ± a safe band) — run the LeRobot calibration before trusting
 * them under torque. `moveSpeed` is a Dynamixel Profile Velocity (0 = max; modest = smooth).
 */
export const KOCH_V11: RobotHardware = {
  id: "koch-v1.1",
  label: "Koch v1.1",
  embodimentClass: "byo.robot",
  transport: "usb-serial",
  protocol: "dynamixel",
  baud: 1_000_000,
  moveSpeed: 80,
  joints: [
    { name: "shoulder_pan", servoId: 1, min: 1024, max: 3072, home: 2048 },
    { name: "shoulder_lift", servoId: 2, min: 1024, max: 3072, home: 2048 },
    { name: "elbow_flex", servoId: 3, min: 1024, max: 3072, home: 2048 },
    { name: "wrist_flex", servoId: 4, min: 1024, max: 3072, home: 2048 },
    { name: "wrist_roll", servoId: 5, min: 1024, max: 3072, home: 2048 },
    { name: "gripper", servoId: 6, min: 1900, max: 2400, home: 2300, gripper: true },
  ],
  // Dynamixel arms connect through a U2D2 (FTDI) or OpenRB-150 (also serial). FTDI hint covers U2D2.
  usbHints: [
    { vendorId: 0x0403, productId: 0x6014 },
    { vendorId: 0x0403, productId: 0x6001 },
  ],
  verified: {
    status: "untested",
    note: "Dynamixel Protocol 2.0 framing is unit-verified against the spec, but never run on a physical arm. Calibration is conservative — run the LeRobot calibration before trusting it under torque.",
  },
};

/** All directly-drivable physical robots (full servo calibration), keyed by id. These are the ones a
 *  host can drive TODAY — the Feetech bus (SO-arm family) and the Dynamixel bus (Koch/Trossen family),
 *  both over WebSerial in the browser/desktop (native Feetech also on Android). */
export const ROBOT_HARDWARE: Record<string, RobotHardware> = {
  [COMMANDAGI_ARM.id]: COMMANDAGI_ARM,
  [SO100_ARM.id]: SO100_ARM,
  [KOCH_V11.id]: KOCH_V11,
};

/** Whether the host can drive a robot today. `supported` = full Feetech driver; `experimental` = same
 *  bus, calibration unverified; `planned` = fits the model but needs a protocol executor we don't ship yet. */
export type RobotDriverStatus = "supported" | "experimental" | "planned";

/**
 * The broader CATALOG of robots that fit the {transport × protocol} model — what a host *could* drive
 * as the executors land, beyond the fully-calibrated {@link ROBOT_HARDWARE} above. This is the honest
 * map of "common robots people control" and where each sits:
 *
 *  - **Feetech STS bus** (`feetech-sts`, usb-serial): we drive it today. SO-101/SO-100 (full specs
 *    above), plus Moss v1 and the LeKiwi mobile manipulator (arm drivable; its wheeled base needs
 *    base-drive support).
 *  - **Dynamixel** (`dynamixel`, usb-serial via U2D2 / OpenRB-150 — Protocol 2.0): the same "open the
 *    serial bus, write goal positions" shape, so it slots into the model the moment we add a Dynamixel
 *    packet executor. Koch v1.1 (LeRobot), Trossen WidowX-250 / ViperX-300, and bimanual ALOHA.
 *  - **Network** (`network`): arms that speak Ethernet/TCP, not a servo bus — uFactory xArm. Fits the
 *    host model (it's just a different transport), driven over the LAN rather than USB.
 *  - **BLE** (`ble`): the CommandAGI arm (ESP32, BLE-provisioned) — paired, then Wi-Fi self-registers.
 *
 * The "Connect a robot" UI stays curated to `supported` transports; this catalog is the roadmap + the
 * single place to record how each robot maps onto the host abstraction.
 */
export interface RobotCatalogEntry {
  id: string;
  label: string;
  vendor?: string;
  transport: RobotTransport;
  protocol: RobotProtocol;
  /** Degrees of freedom (joint count, incl. gripper). */
  dof: number;
  driver: RobotDriverStatus;
  notes?: string;
}

export const ROBOT_CATALOG: RobotCatalogEntry[] = [
  {
    id: "commandagi-arm",
    label: "CommandAGI arm",
    vendor: "CommandAGI",
    transport: "ble",
    protocol: "feetech-sts",
    dof: 6,
    driver: "supported",
    notes: "ESP32, BLE-provisioned → Wi-Fi self-register; same Feetech bus over the air.",
  },
  {
    id: "so-101",
    label: "SO-101 / SO-ARM100",
    vendor: "TheRobotStudio / LeRobot",
    transport: "usb-serial",
    protocol: "feetech-sts",
    dof: 6,
    driver: "supported",
  },
  {
    id: "so-100",
    label: "SO-100",
    vendor: "TheRobotStudio / LeRobot",
    transport: "usb-serial",
    protocol: "feetech-sts",
    dof: 6,
    driver: "supported",
  },
  {
    id: "moss-v1",
    label: "Moss v1",
    vendor: "LeRobot",
    transport: "usb-serial",
    protocol: "feetech-sts",
    dof: 6,
    driver: "experimental",
    notes: "Feetech bus; verify joint calibration before trusting under torque.",
  },
  {
    id: "lekiwi",
    label: "LeKiwi (mobile manipulator)",
    vendor: "LeRobot",
    transport: "usb-serial",
    protocol: "feetech-sts",
    dof: 6,
    driver: "experimental",
    notes:
      "SO-arm on a 3-wheel omni base; arm drivable today, base-drive (move/turn → wheels) pending.",
  },
  {
    id: "koch-v1.1",
    label: "Koch v1.1",
    vendor: "LeRobot",
    transport: "usb-serial",
    protocol: "dynamixel",
    dof: 6,
    driver: "experimental",
    notes:
      "Dynamixel Protocol 2.0 executor SHIPPED; full spec in ROBOT_HARDWARE. Calibration conservative — run LeRobot calibration.",
  },
  {
    id: "widowx-250",
    label: "WidowX-250",
    vendor: "Trossen / Interbotix",
    transport: "usb-serial",
    protocol: "dynamixel",
    dof: 6,
    driver: "planned",
    notes:
      "Dynamixel executor now exists (see Koch); just needs a calibrated joint spec added to ROBOT_HARDWARE.",
  },
  {
    id: "viperx-300",
    label: "ViperX-300",
    vendor: "Trossen / Interbotix",
    transport: "usb-serial",
    protocol: "dynamixel",
    dof: 6,
    driver: "planned",
    notes: "Dynamixel executor now exists; needs a calibrated joint spec.",
  },
  {
    id: "aloha",
    label: "ALOHA (bimanual)",
    vendor: "Trossen / LeRobot",
    transport: "usb-serial",
    protocol: "dynamixel",
    dof: 14,
    driver: "planned",
    notes: "Two ViperX/WidowX arms; Dynamixel executor exists, needs dual-bus + per-arm specs.",
  },
  {
    id: "xarm6",
    label: "uFactory xArm 6",
    vendor: "uFactory",
    transport: "network",
    protocol: "custom",
    dof: 6,
    driver: "planned",
    notes: "Ethernet/TCP control, not a servo bus; fits the host model as a network transport.",
  },
];

/** A catalog entry by id, or undefined. */
export function robotCatalogEntry(id: string): RobotCatalogEntry | undefined {
  return ROBOT_CATALOG.find((r) => r.id === id);
}

/** Look up a physical robot by id, or undefined. */
export function robotHardware(id: string): RobotHardware | undefined {
  return ROBOT_HARDWARE[id];
}

/** Hardware-verification status for a robot id — defaults to untested when absent/unknown. The connect
 *  modal reads this to show the "not yet tested" smallprint; keep it honest as hardware passes land. */
export function robotVerification(id: string): RobotVerification {
  return ROBOT_HARDWARE[id]?.verified ?? { status: "untested" };
}

/** Clamp a raw servo-unit goal into a joint's safe [min,max]. */
export function clampJoint(joint: RobotJoint, value: number): number {
  return Math.max(joint.min, Math.min(joint.max, Math.round(value)));
}

/**
 * Map a normalized control value onto a joint's servo-unit travel. Regular joints take -1..1 (-1=min,
 * 0=center, +1=max); gripper joints take 0..1 (0=closed/min, 1=open/max). Mirrors `normToServo()` in
 * the ESP32 firmware exactly, so phone-driven and ESP-driven motion match.
 */
export function jointToServo(joint: RobotJoint, n: number): number {
  const lo = joint.gripper ? 0 : -1;
  const hi = 1;
  const c = Math.max(lo, Math.min(hi, n));
  const t = (c - lo) / (hi - lo); // 0..1 across the input range
  return clampJoint(joint, joint.min + t * (joint.max - joint.min));
}

/**
 * THE CONTROL PLANE AN ARM ALREADY DECLARES, spelled as one.
 *
 * `RobotJoint.min`/`max` have been the per-joint safe travel since this registry existed, and
 * `clampJoint` has been enforcing them host-side. What was missing is that the SERVER had no way to
 * read them: `admitCommand` judges a {@link ControlPlaneDecl} and nothing produced one, so a machine
 * whose limits were written down in this file was, at the gate, a machine with no limits.
 *
 * This is a TRANSLATION, not an invention. Every number here comes from the joint spec above, and a
 * robot that is not in this registry gets NO plane from this function — it gets `null`, and
 * `admitWireCommand` refuses it. That direction is the whole point: a limit nobody wrote is not a
 * limit, and manufacturing a permissive default for an unknown arm would delete the mechanism while
 * keeping its name.
 *
 * ## Why the bounds are in `normalized` and not servo units
 *
 * The WIRE is normalized: `RobotActionCapability.unit` is the hard-coded literal `"normalized"`, and
 * a declared `ctrl` action's payload is `{robotId, targets:{<joint>: number}}` with no unit on it.
 * A bound must be expressed in the unit the command arrives in or `admitCommand` refuses everything
 * on `unit_mismatch` — units are an identity here, never a scale. So the envelope this states is the
 * one the wire can express: a joint this arm HAS, driven within its normalized range (a gripper's
 * `0..1`, everything else `-1..1`). The servo-unit travel above is still what clamps host-side; this
 * is the half a server can check before the bytes leave.
 *
 * ## What it deliberately does not declare
 *
 * `ik` and `trajectory` are absent. Neither carries a scalar an envelope could bound — an IK target
 * is a world point and a trajectory is a list of poses — so declaring them would mean admitting them
 * unchecked, and an undeclared verb refusing is the honest answer until somebody bounds a workspace.
 */
export function controlPlaneForRobotHardware(hw: RobotHardware): ControlPlaneDecl {
  return {
    surfaces: [
      {
        name: "arm",
        label: `${hw.label} actuator bus`,
        operational: true,
        bounds: hw.joints.map((j) => ({
          quantity: `joint.${j.name}`,
          unit: "normalized",
          min: j.gripper ? 0 : -1,
          max: 1,
        })),
        interlocks: [],
        minIntervalMs: 0,
        admits: [
          {
            action: "ctrl",
            channel: "ctrl",
            quantities: [{ path: "targets.*", quantity: "joint.*", unit: "normalized" }],
          },
          {
            action: "pose",
            channel: "ctrl",
            quantities: [{ path: "pose.*", quantity: "joint.*", unit: "normalized" }],
          },
        ],
      },
    ],
  };
}
