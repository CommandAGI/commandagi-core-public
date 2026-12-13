/**
 * The phone's arm path end to end at the byte edge: UsbArmDriver → host-core's servo-bus arm → the shared servo-bus
 * session (packages/runtime/adapters/drivers/servo-bus.js) → nativePort → a fake native module that only moves bytes,
 * with Feetech servos behind it (the workbench's fake bus). The native side decides nothing, so every rule the host
 * holds holds here: goals recorded before their bytes, the coupled limits and the unit's limits across buses refused
 * with nothing written, and stop (torque off) whatever the pose.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { COMMANDAGI_ARM, type RobotHardware } from "@commandagi/primitives";
import * as sts from "../../../../packages/domain/world/protocols/feetech.js";
import type { ServoChannel } from "../../../../packages/domain/world/embodiments.js";
import { channelsOf, unitCoupledOf } from "../../../../packages/domain/world/streams.js";
import { ruleChannels, ruleJoints } from "../../../../packages/domain/world/protocols/servo.js";
import { unitBuses } from "../../../../packages/runtime/adapters/drivers/unit-buses.js";
import { feetechBus } from "../../../../tests/workbench/commissioning-fakes.mjs";

jest.mock("expo", () => ({
  requireOptionalNativeModule: () => null,
}));

import {
  UsbArmDriver,
  __setNativeModuleForTests,
  servoToJoint,
  toBase64,
  fromBase64,
  type CommandagiRobotNativeModule,
  type NativeSerialPortInfo,
} from "../modules/commandagi-robot";

type Bus = ReturnType<typeof feetechBus> & { handler(bytes: Uint8Array, reply: (r: Uint8Array | number[]) => void): void };
type Listener = (e: { port: string; data?: string; reason?: string }) => void;

/** The native module as Kotlin is: ports that move bytes, nothing more. Each port has a Feetech bus behind it. */
class BytePorts implements CommandagiRobotNativeModule {
  readonly buses: Record<string, Bus>;
  readonly log: { port: string; bytes: number[] }[] = [];
  readonly listeners: Record<string, Set<Listener>> = { onSerialData: new Set(), onSerialClose: new Set() };
  readonly open = new Set<string>();
  failWrites = false;
  constructor(buses: Record<string, Bus>) {
    this.buses = buses;
  }
  async isSerialPresent() { return true; }
  async isSerialAttached() { return true; }
  async listPorts(): Promise<NativeSerialPortInfo[]> {
    return Object.keys(this.buses).map((port, index) => ({ port, vendorId: 0x303a, productId: 0x4002, index, permitted: true }));
  }
  async requestSerialPermission() { return true; }
  async openPort(port: string) {
    if (!this.buses[port] || this.open.has(port)) return false;
    this.open.add(port);
    return true;
  }
  async writePort(port: string, data: string) {
    if (!this.open.has(port)) throw new Error(`port ${port} is not open`);
    if (this.failWrites) throw new Error("usb write failed");
    const bytes = fromBase64(data);
    this.log.push({ port, bytes: [...bytes] });
    this.buses[port]!.handler(bytes, (reply: Uint8Array | number[]) =>
      queueMicrotask(() => this.emit("onSerialData", { port, data: toBase64(Uint8Array.from(reply)) })),
    );
  }
  async closePort(port: string) {
    this.open.delete(port);
    this.emit("onSerialClose", { port, reason: "closed" });
  }
  addListener(event: "onSerialData" | "onSerialClose", fn: Listener) {
    this.listeners[event]!.add(fn);
    return { remove: () => this.listeners[event]!.delete(fn) };
  }
  emit(event: string, e: { port: string; data?: string; reason?: string }) {
    for (const fn of [...this.listeners[event]!]) fn(e);
  }
  /** The goal packets (SYNC_WRITE to GOAL_POSITION) written to a port. */
  goalWrites(port: string) {
    return this.log.filter((w) => w.port === port && w.bytes[4] === sts.INST.SYNC_WRITE && w.bytes[5] === sts.REG.GOAL_POSITION);
  }
}

const root = join(__dirname, "../../../..");
/**
 * The shipped definition, as the local host reads it: its code run in the headless sandbox (a definition is code,
 * docs/formats.md § the ontology's files). Jest's module system does not load the host's ES modules, so a child
 * process reads it.
 */
const desk = JSON.parse(
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const { ensureCodeSandbox } = await import(${JSON.stringify(join(root, "scripts/workbench/code-sandbox.mjs"))});
       await ensureCodeSandbox();
       const { readOntology } = await import(${JSON.stringify(join(root, "packages/runtime/local-host/ontology.mjs"))});
       const { readFileSync } = await import("node:fs");
       const file = ${JSON.stringify(join(root, "working/home+user-commandagi+global/devices/commandagi-deskassistant-002/definition.tsx"))};
       process.stdout.write(JSON.stringify(await readOntology(file, readFileSync(file, "utf8"))));`,
    ],
    { encoding: "utf8", timeout: 120_000 },
  ),
);
const busAt = (joints: { id: number; name: string; home: number }[], pose: Record<string, number> = {}): Bus =>
  feetechBus(Object.fromEntries(joints.map((j) => [j.id, pose[j.name] ?? j.home]))) as Bus;
/** A definition's channel as a phone unit holds it (no poll: the test reads when it needs to). */
const deskUnit = { uid: "desk-1", key: "local://phone/worlds/desk/world.tsx#desk-1" };
const deskChannel = (id: string) => ({ ...(channelsOf(desk, deskUnit).find((c) => c.id === id) as ServoChannel), poll: 0, timeoutMs: 20 });
const DESK: RobotHardware = { ...COMMANDAGI_ARM, id: "commandagi-deskassistant-002", label: "DeskAssistant-002" };

afterEach(() => {
  __setNativeModuleForTests(null);
});

test("servoToJoint exactly inverse-maps calibrated regular and gripper positions", () => {
  const shoulder = COMMANDAGI_ARM.joints[0]!;
  const gripper = COMMANDAGI_ARM.joints.find((joint) => joint.gripper)!;
  expect(servoToJoint(shoulder, shoulder.min)).toBe(-1);
  expect(servoToJoint(shoulder, shoulder.max)).toBe(1);
  expect(servoToJoint(gripper, gripper.min)).toBe(0);
  expect(servoToJoint(gripper, gripper.max)).toBe(1);
});

test("the phone drives the arm through the shared session: read back, armed in place, recorded before written, stop is torque off", async () => {
  const joints = COMMANDAGI_ARM.joints.map((j) => ({ id: j.servoId, name: j.name, home: j.home }));
  const native = new BytePorts({ "usb#0": busAt(joints, { gripper: 1950 }) });
  __setNativeModuleForTests(native);
  const order: string[] = [];
  const wrote = native.writePort.bind(native);
  native.writePort = async (port, data) => {
    const b = fromBase64(data);
    if (b[4] === sts.INST.SYNC_WRITE && b[5] === sts.REG.GOAL_POSITION) order.push("goal bytes");
    return wrote(port, data);
  };
  const driver = new UsbArmDriver(undefined, { onRecord: (r) => r.kind === "command" && r.verb === "goal" && order.push("goal record") });
  try {
    const first = await driver.readJointState();
    expect(first!.epoch).toMatch(/^usb-/);
    // Measured, not assumed: the gripper reports where the servo is, not its home.
    expect(first!.joints.gripper).toBeCloseTo(servoToJoint(COMMANDAGI_ARM.joints[5]!, 1950));
    await driver.execute({ type: "joint", name: "shoulder_pan", value: 1 });
    const bus = native.buses["usb#0"]!;
    expect(bus.servos[1]!.pos).toBe(3400);
    expect(bus.servos[2]!.pos).toBe(2400);
    // Arming wrote the present pose once; the goal's record came before its bytes.
    expect(order).toEqual(["goal bytes", "goal record", "goal bytes"]);
    const description = driver.describeRobot({ robotId: "dev-1", reference: { sourceDomain: "embodiment", streamPath: "j.jsonl", epoch: first!.epoch, monotonicTime: 0, frameSequence: 1 } });
    expect(description.actionSpace.actuators.at(-1)?.range).toEqual([0, 1]);
    await driver.execute({ type: "stop" });
    expect(Object.values(bus.servos).every((s) => s.torque === 0)).toBe(true);
  } finally {
    await driver.dispose();
  }
  expect(native.open.size).toBe(0);
});

test("a failed write is reported and thrown, and stop still goes out", async () => {
  const joints = COMMANDAGI_ARM.joints.map((j) => ({ id: j.servoId, name: j.name, home: j.home }));
  const native = new BytePorts({ "usb#0": busAt(joints) });
  __setNativeModuleForTests(native);
  const errors: string[] = [];
  const driver = new UsbArmDriver(undefined, { onError: (e) => errors.push(e) });
  try {
    await driver.connect();
    native.failWrites = true;
    await expect(driver.execute({ type: "pose", pose: { shoulder_pan: 0.5 } })).rejects.toThrow(/write failed|usb write failed/);
    expect(errors.length).toBe(1);
    native.failWrites = false;
    await driver.execute({ type: "stop" });
    expect(native.log.at(-1)!.bytes).toEqual([...sts.torque(sts.BROADCAST, false)]);
  } finally {
    await driver.dispose();
  }
});

test("the DeskAssistant arm on the phone: a goal that breaks a coupled limit is refused, recorded and not written; stop still goes out", async () => {
  const channel = deskChannel("left-arm");
  const native = new BytePorts({ "usb#0": busAt(channel.joints) });
  __setNativeModuleForTests(native);
  const records: { kind: string; refused?: string }[] = [];
  const errors: string[] = [];
  const driver = new UsbArmDriver(DESK, { onRecord: (r) => records.push(r as never), onError: (e) => errors.push(e) }, { channel, unit: deskUnit });
  try {
    // Armed at home (the first motion arms, holding the present pose), then the goal that folds the hand.
    await driver.execute({ type: "home" });
    // Normalized 1 is wrist_pitch's top (90°); with the elbow at home (90°), elbow + wrist past 165° folds the hand back.
    const writes = native.goalWrites("usb#0").length;
    await expect(driver.execute({ type: "pose", pose: { wrist_pitch: 1 } })).rejects.toThrow(/^the target breaks elbow-wrist-fold/);
    expect(native.goalWrites("usb#0").length).toBe(writes);
    expect(records.at(-1)).toMatchObject({ kind: "note", refused: errors.at(-1) });
    await driver.execute({ type: "stop" });
    expect(Object.values(native.buses["usb#0"]!.servos).every((s) => s.torque === 0)).toBe(true);
  } finally {
    await driver.dispose();
  }
});

test("the phone holds the unit's limits across its buses: both buses open share one registry; one bus alone is state unknown", async () => {
  const rules = unitCoupledOf(desk, deskUnit);
  expect(rules.length).toBeGreaterThan(0);
  // The left arm raised above the head (120°) with the head turned away to the right (neck_yaw −90°): turning the head
  // back under the arm puts the arm into the head.
  const rule = rules.find((r: { name: string }) => r.name === "left-arm-clear-of-head")!;
  const at = (deg: number) => Math.round(2048 + (deg * 4096) / 360);
  const arm = deskChannel("left-arm"), neck = deskChannel("neck"), right = deskChannel("right-arm");
  const unit = { ...deskUnit, coupled: rules };
  const native = new BytePorts({ "usb#0": busAt(arm.joints, { shoulder_pitch: at(120) }), "usb#1": busAt(neck.joints, { neck_yaw: at(-90) }), "usb#2": busAt(right.joints) });
  __setNativeModuleForTests(native);
  const buses = unitBuses();
  const left = new UsbArmDriver(DESK, {}, { channel: arm, unit, buses, port: "usb#0" });
  const head = new UsbArmDriver({ ...DESK, id: "neck" }, {}, { channel: neck, unit, buses, port: "usb#1" });
  const other = new UsbArmDriver(DESK, {}, { channel: right, unit, buses, port: "usb#2" });
  const yaw = neck.joints.find((x: { name: string }) => x.name === "neck_yaw")!;
  const asNormalized = (raw: number) => ((raw - yaw.min) / (yaw.max - yaw.min)) * 2 - 1;
  try {
    // Only the head is open: a goal that the rule depends on is refused (where the arm is is unknown).
    await head.connect();
    await expect(head.execute({ type: "joint", name: "neck_yaw", value: asNormalized(at(-80)) })).rejects.toThrow(/^state unknown: left-arm is not open here, and left-arm-clear-of-head depends on it/);
    // A neck goal depends on both arms: every bus of the unit is open, on one registry.
    await left.connect();
    await other.connect();
    await left.readJointState();
    await head.readJointState();
    const before = native.goalWrites("usb#1").length;
    // The head turned back to the front, under the raised arm.
    await expect(head.execute({ type: "joint", name: "neck_yaw", value: asNormalized(2048) })).rejects.toThrow(/left-arm-clear-of-head/);
    expect(native.goalWrites("usb#1").length).toBe(before);
    // Safing on either bus never asks the other.
    await head.execute({ type: "stop" });
    await left.execute({ type: "stop" });
  } finally {
    await head.dispose();
    await left.dispose();
    await other.dispose();
  }
  expect(ruleChannels(rule).sort()).toEqual(["left-arm", "neck"]);
  expect(ruleJoints(rule).length).toBeGreaterThan(1);
});
