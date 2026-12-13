import assert from "node:assert/strict";
import test from "node:test";

import { checkedPortKey, chosenPortKey, serialChoices } from "./serial-ports.js";

const ttyS = Array.from({ length: 32 }, (_, i) => ({ portId: `s${i}`, portName: `ttyS${i}`, displayName: `ttyS${i}` }));
const arm = { portId: "a", portName: "ttyACM0", displayName: "USB Single Serial", serialNumber: "5B41532837", vendorId: "6790" };

test("a USB adapter among Linux's empty ttyS ports is the one choice, named by device and path", () => {
  assert.deepEqual(
    serialChoices([...ttyS.slice(0, 3), arm, ...ttyS.slice(3)]).map((c) => c.label),
    ["USB Single Serial (ttyACM0) · 5B41532837"],
  );
});

test("with no USB port, every port is offered", () => {
  assert.equal(serialChoices(ttyS).length, 32);
  assert.equal(serialChoices(ttyS)[0]!.label, "ttyS0");
});

test("the port chosen in the chooser passes Electron's device-permission check, and no other does", () => {
  // Both shapes as Electron 33 gave them for the SO-101's adapter (logged 2026-10-31).
  const checked = { name: "USB Single Serial", product_id: 21971, serial_number: "5B41532837", vendor_id: 6790 };
  const approved = new Set([chosenPortKey({ ...arm, productId: "21971" })]);
  assert.ok(approved.has(checkedPortKey(checked)));
  assert.ok(!approved.has(checkedPortKey({ ...checked, serial_number: "OTHER" })));
});
