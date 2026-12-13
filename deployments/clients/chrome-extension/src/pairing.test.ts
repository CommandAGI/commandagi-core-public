/**
 * The pairing tests assert against the OTHER SIDE of the contract: `workbenchLink` is
 * `pairingLink` of `packages/domain/world/network.js` (the workbench's own maker), imported, so a
 * change to what the workbench makes fails here. The parser is also held to the workbench's own
 * `parsePairingLink` on the same inputs.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

// @ts-expect-error plain JS module of the ontology
import { pairingLink, parsePairingLink } from "../../../../packages/domain/world/network.js";
import { fakeStorage } from "./fakes.js";
import {
  CLOCK_EPOCH_KEY,
  DEFAULT_DOOR,
  PairingError,
  machineEpoch,
  parseHandoff,
  readStoredPairing,
} from "./pairing.js";

const CODE = "k".repeat(43);
const workbenchLink = (name = "Jacob's shop"): string =>
  pairingLink({ base: "https://commandagi.com", host: "shop-pi-1a2b3c4d", name, code: CODE });

test("parses the link the workbench makes today, /#h=&n=&k=", () => {
  const link = workbenchLink();
  assert.match(link, /^https:\/\/commandagi\.com\/#h=shop-pi-1a2b3c4d&n=Jacob's%20shop&k=/);
  const { door, ...h } = parseHandoff(link);
  assert.deepEqual(h, { host: "shop-pi-1a2b3c4d", name: "Jacob's shop", code: CODE });
  assert.deepEqual(h, parsePairingLink(link));
  assert.equal(door, DEFAULT_DOOR, "the hosted shell's link leaves the door at this computer's host");
});

test("a link a host made with its own loopback origin is presented to that host", () => {
  const link = pairingLink({ base: "http://127.0.0.1:5199", host: "shop-pi-1a2b3c4d", name: "shop", code: CODE });
  assert.equal(parseHandoff(link).door, "http://127.0.0.1:5199");
  assert.equal(parseHandoff(link.slice(link.indexOf("#"))).door, DEFAULT_DOOR, "a bare fragment names no origin");
});

test("every host id the workbench makes parses, the short ones too", () => {
  const link = `#h=a1&k=${CODE}`;
  const { door: _door, ...h } = parseHandoff(link);
  assert.deepEqual(h, parsePairingLink(link));
});

test("a bare fragment, and a fragment with its '#', parse like the whole link", () => {
  const link = workbenchLink();
  const frag = link.slice(link.indexOf("#") + 1);
  assert.deepEqual(parseHandoff(frag), parseHandoff(link));
  assert.deepEqual(parseHandoff(`#${frag}`), parseHandoff(link));
});

test("a link with no name takes the host id as its name", () => {
  assert.equal(parseHandoff(`https://commandagi.com/app#h=abc-123&k=${CODE}`).name, "abc-123");
});

test("the removed /connect#k=&i=&r=&u=&t= shape is refused", () => {
  const removed = new URLSearchParams({ k: "desktop", i: "e", r: "r", u: "wss://x/rt", t: "tok" });
  assert.throws(() => parseHandoff(`https://commandagi.com/connect#${removed}`), PairingError);
});

test("a malformed link is refused with what is wrong, and never prints the code", () => {
  const cases: Array<[string, RegExp]> = [
    [`#n=x&k=${CODE}`, /names no host/],
    [`#h=Bad_Host&k=${CODE}`, /names no host/],
    ["#h=abc-123&n=x", /code is missing/],
    ["#h=abc-123&k=short", /code is missing/],
    ["https://commandagi.com/app#", /no credentials/],
    ["   ", /nothing pasted/],
  ];
  for (const [input, message] of cases) {
    assert.throws(
      () => parseHandoff(input),
      (err: unknown) => err instanceof PairingError && message.test(err.message) && !err.message.includes(CODE),
      input,
    );
  }
});

test("stored pairings are narrowed, not trusted, and never hold a code", () => {
  const good = {
    host: "abc-123",
    hostName: "shop",
    device: { id: "emb_1", name: "Chrome on Linux", kind: "desktop" },
    connect: { controlUrl: "https://api.x/v1/rt/run/thr_1", token: "t".repeat(32), embodimentId: "emb_1" },
    pairedAt: 5,
  };
  assert.equal(readStoredPairing(null), null);
  assert.equal(readStoredPairing("a string"), null);
  assert.equal(readStoredPairing({ host: "abc-123" }), null, "a partial row must not resurrect");
  assert.equal(readStoredPairing({ host: "abc-123", name: "x", code: CODE }), null, "a code alone is no credential");
  assert.equal(readStoredPairing({ ...good, device: { ...good.device, kind: "browser" } }), null, "only the kinds it pairs as");
  assert.equal(readStoredPairing({ ...good, connect: { ...good.connect, embodimentId: "emb_2" } }), null, "a binding for another machine");
  assert.deepEqual(readStoredPairing(good), good);
  assert.equal(readStoredPairing({ ...good, pairedAt: undefined })?.pairedAt, 0);
});

// ─────────────────────────────────────────────────────────────────────────────
// The clock epoch, which is a fact about the TAB and not about the service worker
// ─────────────────────────────────────────────────────────────────────────────

test("the machine's epoch survives a service-worker eviction", async () => {
  // THE DEFECT THIS EXISTS FOR. `HostClient` mints an epoch per instance and `ensureHost()` builds
  // one on every wake — which MV3 makes the normal path, not an exception. A new epoch is read
  // downstream as "this machine restarted": the hub discards the clock correspondence it measured,
  // and the machine's ComputerSession ends and another begins. The tab does not care that the worker
  // was evicted, so the epoch must not either.
  const storage = fakeStorage();
  const first = await machineEpoch(storage);
  assert.match(first, /^[a-z0-9]+-[a-z0-9]+$/);

  // Three more wakes. Module state is gone each time; storage is not.
  for (let i = 0; i < 3; i++) assert.equal(await machineEpoch(storage), first);
  assert.equal(storage.bag[CLOCK_EPOCH_KEY], first);
});

test("a browser with no stored epoch gets one, and two browsers do not share it", async () => {
  const a = await machineEpoch(fakeStorage());
  const b = await machineEpoch(fakeStorage());
  assert.notEqual(a, b);
});

test("a cleared epoch is a NEW machine — which is what unpair and re-pair mean", async () => {
  // `background.ts` removes the key on unpair and before storing a new pairing. Those are the two
  // gestures that genuinely end this machine: the next pairing is a different embodiment row, and
  // carrying the old token into it would tell the hub that a machine it has never seen has been
  // running all along.
  const storage = fakeStorage();
  const before = await machineEpoch(storage);
  await storage.remove([CLOCK_EPOCH_KEY]);
  assert.notEqual(await machineEpoch(storage), before);
});

test("a junk stored value is replaced rather than trusted", async () => {
  // Storage survives extension updates and holds whatever an older version wrote.
  const storage = fakeStorage({ [CLOCK_EPOCH_KEY]: 42 });
  const epoch = await machineEpoch(storage);
  assert.equal(typeof epoch, "string");
  assert.equal(storage.bag[CLOCK_EPOCH_KEY], epoch);
});
