/**
 * The panel registry's loop breaker.
 *
 * A guard nobody has watched fail is a green tick that means "not examined", so this asserts BOTH
 * directions: an ordinary burst of registrations passes untouched, and a storm from ONE owner throws an
 * error that names that owner — which is the entire point of it. The failure it replaces was React's
 * "Maximum update depth exceeded" raised from inside `PanelRegistryProvider.flush`, which names the
 * registry and never the contributor whose `usePanels` deps are rebuilt on every render.
 *
 * The third direction is the one that shipped broken: a contributor registering SLOWLY, over minutes,
 * must never trip it. The window was `requestAnimationFrame`, which a hidden tab is never given, so the
 * counter silently became per-lifetime and `/app/email` threw a few minutes after the user switched
 * tabs. The clock is injected here for exactly that case — real elapsed time is the thing under test.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { newRegisterStorm } from "./panels";

const panels = (id: string) => [
  { region: "left" as const, id, label: id, content: null, scope: { kind: "global" as const } },
];

/** A hand-cranked clock, so "spread over minutes" is a fact of the test and not a sleep. */
function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

describe("panel register storm guard", () => {
  it("lets an ordinary burst through", () => {
    const storm = newRegisterStorm();
    // Several owners registering a few times in one frame is what mounting a workspace looks like.
    for (let i = 0; i < 8; i++) {
      for (const owner of ["nav", "editor", "inspector"]) {
        storm.count(owner, panels(`${owner}:${i}`));
      }
    }
  });

  // The threshold has to beat REACT's, not merely be a big number: React aborts at 50 nested updates,
  // and the loop this exists for had two writers alternating, so this registry only reached ~25 before
  // React threw first. A guard above that ceiling never fires. 25 is the number to stay under.
  it("fires before React's own 50-nested-update abort, even with a second writer taking half the updates", () => {
    const storm = newRegisterStorm();
    assert.throws(() => {
      for (let i = 0; i < 25; i++) storm.count("ff:file-42", panels("ff:file-42:inspector"));
    });
  });

  // THE REGRESSION. `/app/email` re-registers its folder rail on every live refresh (a socket nudge or
  // the 15s poll), which is legitimate — the thread counts really did change. Under the old
  // rAF-scheduled reset that counter never cleared in a background tab, so the thirteenth refresh threw
  // and the user came back to the error card. Fifty refreshes, fifteen seconds apart, must be silent.
  it("never fires on a slow trickle — the background tab that has not been painted in twelve minutes", () => {
    const c = clock();
    const storm = newRegisterStorm(c.now);
    for (let i = 0; i < 50; i++) {
      storm.count("email:folder-rail", panels("inbox"));
      c.advance(15_000);
    }
  });

  // ...and the burst it DOES catch is measured on the same clock, so a real loop still throws with no
  // frame ever being painted.
  it("still fires on a synchronous loop in a tab that is never painted", () => {
    const c = clock();
    const storm = newRegisterStorm(c.now);
    assert.throws(() => {
      for (let i = 0; i < 25; i++) {
        storm.count("ff:file-42", panels("ff:file-42:inspector"));
        c.advance(1); // a nested-update loop, not a frame boundary
      }
    }, /re-registered 13 times in 100ms/);
  });

  // A burst that expires resets rather than accumulating, so an owner that is merely busy across
  // several frames is not slowly walked up to the threshold.
  it("starts a new burst once the window has passed", () => {
    const c = clock();
    const storm = newRegisterStorm(c.now);
    for (let round = 0; round < 10; round++) {
      for (let i = 0; i < 12; i++) storm.count("busy", panels("busy"));
      c.advance(101);
    }
  });

  it("forgets an owner that unmounted mid-burst", () => {
    const c = clock();
    const storm = newRegisterStorm(c.now);
    for (let i = 0; i < 12; i++) storm.count("gone", panels("gone"));
    storm.forget("gone");
    // A fresh contributor reusing the id must start from zero, not inherit twelve.
    for (let i = 0; i < 12; i++) storm.count("gone", panels("gone"));
  });

  it("throws, naming the owner, when ONE owner will not stop", () => {
    const storm = newRegisterStorm();
    assert.throws(
      () => {
        for (let i = 0; i < 500; i++) storm.count("ff:file-42", panels("ff:file-42:inspector"));
      },
      (e: unknown) => {
        const message = (e as Error).message;
        assert.match(message, /ff:file-42/);
        assert.match(message, /deps change on every render/);
        return true;
      },
    );
  });

  it("counts each owner separately, so a busy neighbour cannot trip a quiet one", () => {
    const storm = newRegisterStorm();
    for (let i = 0; i < 11; i++) storm.count("loud", panels("loud"));
    // "quiet" is nowhere near the threshold and must survive its neighbour's noise.
    storm.count("quiet", panels("quiet"));
  });
});
