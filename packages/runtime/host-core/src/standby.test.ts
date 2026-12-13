import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { StandbyLoop } from "./standby.js";
import {
  FakeComputer,
  FakeWebSocket,
  delay,
  installFakeWebSocket,
  routedFetch,
} from "./testkit.js";

let restoreWs: (() => void) | null = null;
afterEach(() => {
  restoreWs?.();
  restoreWs = null;
});

test("claims a connect command and serves one rental thread", async () => {
  restoreWs = installFakeWebSocket();
  let polls = 0;
  const fetchImpl = routedFetch({
    "/poll": () => {
      polls += 1;
      // First poll returns one connect command; later polls return nothing.
      return {
        commands:
          polls === 1
            ? [
                {
                  controlUrl: "https://api.x/rt/run/buyer",
                  token: "rtok",
                  embodimentId: "bd1",
                  containerId: "bw1",
                },
              ]
            : [],
      };
    },
  });
  const states: string[] = [];
  const loop = new StandbyLoop({
    pollUrl: "https://api.x/rental-embodiments/r1/poll",
    token: "selltoken",
    clockEpoch: "machine-epoch",
    pollIntervalMs: 5,
    fetchImpl,
    makeAdapters: () => ({ capture: new FakeComputer(), input: new FakeComputer() }),
    onState: (s) => states.push(s),
  });
  loop.start();
  await delay(30);
  assert.equal(loop.activeCount, 1, "one rental should be active");
  const ws = FakeWebSocket.last();
  assert.match(ws.url, /rt\/run\/buyer.*runtime=1&role=agent&token=rtok/);
  assert.ok(states.includes("online"));
  assert.ok(states.includes("renting"));

  // Ending the buyer thread (socket close) returns the embodiment to standby.
  ws.close();
  await delay(10);
  assert.equal(loop.activeCount, 0, "rental should clear on thread end");
  loop.stop();
});

test("does not double-serve the same session on repeated polls", async () => {
  restoreWs = installFakeWebSocket();
  const fetchImpl = routedFetch({
    "/poll": () => ({
      commands: [{ controlUrl: "https://api.x/rt/run/buyer", token: "rtok", embodimentId: "bd1" }],
    }),
  });
  const loop = new StandbyLoop({
    pollUrl: "https://api.x/rental-embodiments/r1/poll",
    token: "selltoken",
    clockEpoch: "machine-epoch",
    pollIntervalMs: 5,
    fetchImpl,
    makeAdapters: () => ({ capture: new FakeComputer() }),
  });
  loop.start();
  await delay(30);
  assert.equal(loop.activeCount, 1, "same embodimentId must not spawn duplicate threads");
  loop.stop();
});

/**
 * THE THIRD PLACE THE EPOCH LIED, and the one `scripts/checks/check-clock-epoch.mjs` found rather than a
 * person. This loop builds one {@link HostClient} per rented thread on a machine that is emphatically
 * still running — the seller listed it, it polled, a buyer arrived — and `HostClient` mints an epoch
 * per instance. So every rental used to announce a fresh epoch, which reads downstream as "this
 * machine restarted": the hub discards the clock correspondence it measured for the seller's machine,
 * and (since 2026-09-11) the machine's ComputerSession is declared over and another one opened. Two
 * rentals in an afternoon were two reboots that never happened.
 *
 * Asserted on the WIRE rather than on a field, because the wire is what any consumer sees.
 */
test("every rental stamps the MACHINE's epoch — a renter arriving is not a reboot", async () => {
  restoreWs = installFakeWebSocket();
  let polls = 0;
  const fetchImpl = routedFetch({
    "/poll": () => {
      polls += 1;
      return {
        commands:
          polls === 1
            ? [
                { controlUrl: "https://api.x/rt/run/buyer-a", token: "rtok", embodimentId: "bd-a" },
                { controlUrl: "https://api.x/rt/run/buyer-b", token: "rtok", embodimentId: "bd-b" },
              ]
            : [],
      };
    },
  });
  const loop = new StandbyLoop({
    pollUrl: "https://api.x/rental-embodiments/r1/poll",
    token: "selltoken",
    clockEpoch: "one-machine-one-epoch",
    pollIntervalMs: 5,
    frameIntervalMs: 5,
    fetchImpl,
    makeAdapters: () => ({ capture: new FakeComputer(), input: new FakeComputer() }),
  });
  try {
    loop.start();
    await delay(60);
    const sockets = FakeWebSocket.instances.filter((ws) => /buyer-[ab]/.test(ws.url));
    assert.equal(sockets.length, 2, "two renters should be two clients");
    const epochs = sockets.flatMap((ws) =>
      ws.sent
        .map((raw) => JSON.parse(raw) as { stamp?: { clock?: { epoch?: string } } })
        .flatMap((msg) => (msg.stamp?.clock?.epoch ? [msg.stamp.clock.epoch] : [])),
    );
    assert.ok(epochs.length >= 2, `both rentals must have stamped something (got ${epochs.length})`);
    for (const e of epochs)
      assert.equal(
        e,
        "one-machine-one-epoch",
        "a rental client must carry the machine's epoch, not one minted for the client",
      );
  } finally {
    loop.stop();
  }
});
