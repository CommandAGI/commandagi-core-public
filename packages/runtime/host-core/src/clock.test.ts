/**
 * The host clock's ONE contract: an epoch names the clock's origin, so it survives a reconnect and
 * dies with the process.
 *
 * Two of these tests pin BEHAVIOUR that was already correct; the third pins the DOC, and it is the
 * one that was red before 2026-09-11. `protocol.ts` told every producer "`epoch` changes on every
 * reset/reconnect" while `clock.ts` — the only implementation — kept the epoch across a reconnect
 * and across `rekeyStampSource`. A protocol doc that contradicts its producer is not a typo: a
 * reader building on the doc concludes that a dropped socket destroys the timeline, which is the
 * exact inference that stopped a ComputerSession lifecycle from being built on the signal that was
 * already on every frame.
 */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createHostStampSource, newClockEpoch, rekeyStampSource } from "./clock.js";

test("re-keying a stamp source onto a registered embodiment keeps the epoch", () => {
  const before = createHostStampSource("");
  const after = rekeyStampSource(before, "emb-1");
  assert.equal(after.clock.epoch, before.clock.epoch);
  assert.equal(after.clock.id, "embodiment:emb-1");
  assert.equal(before.clock.id, "embodiment:unregistered");
});

test("an explicitly supplied epoch is adopted, so a host that outlives its HostClient can carry one", () => {
  // `createHostStampSource`'s second parameter is what lets a daemon or an MV3 service worker mint the
  // epoch once per MACHINE STATE and hand it to every HostClient it builds. A fresh token per call is
  // the default, not the only option.
  const kept = createHostStampSource("emb-2", "boot-token");
  assert.equal(kept.clock.epoch, "boot-token");
  assert.notEqual(newClockEpoch(), newClockEpoch());
});

test("the protocol doc does not claim a reconnect changes the epoch", () => {
  const src = readFileSync(new URL("./protocol.ts", import.meta.url), "utf8");
  // The exact claim that was there, and any restatement of it. `reset/reconnect` as a pair is the
  // tell: a RESET does change the epoch, a RECONNECT does not, and joining them with a slash is what
  // made the false half invisible.
  assert.ok(
    !/CHANGES on reset\/reconnect|changes on every reset\/reconnect/.test(src),
    "protocol.ts still says the epoch changes on reconnect; clock.ts keeps it, and clock.ts is the implementation",
  );
  // And it must still say the true half, or the fix degraded into silence.
  assert.ok(
    /reconnect that\s+\*\s+resumes the same process KEEPS it/.test(src),
    "protocol.ts no longer states that a reconnect keeps the epoch",
  );
});
