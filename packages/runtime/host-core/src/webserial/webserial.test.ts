/**
 * The browser arm host drives the ONE servo-bus session (packages/runtime/adapters/drivers/servo-bus.js) over a
 * WebSerial port. A fake Feetech bus answers position reads; nothing here opens a real port.
 *
 * Regression: host-core's own Feetech framing allocated one byte too few, so the checksum overwrote the last
 * parameter (torque-on went out as FF FF 06 04 03 28 C9, missing its 01). Every packet written here must be whole.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { COMMANDAGI_ARM } from "@commandagi/primitives";
import * as sts from "../../../../domain/world/protocols/feetech.js";
import { openWebSerialArm } from "./webSerialArm.js";
import type { SerialPortLike } from "./servoBus.js";

/** Six STS servos at the given positions: they answer READ PRESENT_POSITION; goals move them when torque is on. */
function fakeArm(positions: Record<number, number>) {
  const torque: Record<number, boolean> = {};
  const written: number[][] = [];
  let reply: (bytes: Uint8Array) => void = () => {};
  const port: SerialPortLike = {
    async open() {},
    async close() {},
    readable: new ReadableStream<Uint8Array>({
      start(c) {
        reply = (b) => c.enqueue(b);
      },
    }),
    writable: new WritableStream<Uint8Array>({
      write(chunk) {
        const b = [...chunk];
        written.push(b);
        const [, , id, len, inst, ...rest] = b;
        const params = rest.slice(0, len! - 2);
        if (inst === sts.INST.READ && params[0] === sts.REG.PRESENT_POSITION && positions[id!] !== undefined)
          queueMicrotask(() => reply(sts.packet(id!, 0, sts.word(positions[id!]!))));
        if (inst === sts.INST.WRITE && params[0] === sts.REG.TORQUE_ENABLE) {
          for (const k of id === sts.BROADCAST ? Object.keys(positions).map(Number) : [id!]) torque[k] = params[1] === 1;
        }
        if (inst === sts.INST.SYNC_WRITE)
          for (let i = 2; i < params.length; i += 3)
            if (torque[params[i]!]) positions[params[i]!] = sts.position(params[i + 1]!, params[i + 2]!);
      },
    }),
  };
  return { port, written, torque, positions };
}

const whole = (b: number[]) => b.length === 4 + b[3]! && b[b.length - 1] === sts.checksum(b.slice(2, -1));

test("browser arm: opens torque-off, arms holding the measured pose, moves only the commanded joint, stop is torque off", async () => {
  const arm = fakeArm({ 1: 2000, 2: 2400, 3: 2048, 4: 2048, 5: 2048, 6: 2400 });
  const records: { kind: string; verb?: string; status?: string }[] = [];
  const driver = await openWebSerialArm({ spec: COMMANDAGI_ARM, port: arm.port, onRecord: (r) => records.push(r) });
  try {
    assert.equal(driver.measured.shoulder_pan, 2000, "positions are read back, not assumed");
    assert.ok(!Object.values(arm.torque).some(Boolean), "the session opens with torque off");

    await driver.execute({ type: "joint", name: "shoulder_pan", value: 1 });
    assert.equal(arm.positions[1], 3400, "normalized 1 is the joint's max travel");
    assert.equal(arm.positions[2], 2400, "arming held the present pose; no other joint moved");
    assert.ok(records.some((r) => r.kind === "command" && r.verb === "goal"), "the goal is recorded");

    await driver.execute({ type: "gripper", value: 9 });
    assert.equal(arm.positions[6], 2700, "clamped into the gripper's travel");

    await driver.execute({ type: "stop" });
    assert.ok(!Object.values(arm.torque).some(Boolean), "stop is torque off");
    await assert.rejects(driver.execute({ type: "joint", name: "elbow_roll", value: 0 }), /no joint/);
    assert.ok(arm.written.every(whole), "every packet is a whole STS packet");
    assert.ok(arm.written.some((b) => b.join() === [...sts.torque(1, true)].join()), "torque-on carries its parameter");
  } finally {
    await driver.dispose();
  }
});
