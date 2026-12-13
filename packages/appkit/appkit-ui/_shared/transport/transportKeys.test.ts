import assert from "node:assert/strict";
import { test } from "node:test";

import { isSeekCommand, isTransportBlockingTarget, transportCommand } from "./transportKeys";

const el = (tagName: string, extra: Record<string, unknown> = {}) =>
  ({ tagName, ...extra }) as unknown as EventTarget;

test("space plays, arrows step, home/end jump — the same in every editor", () => {
  assert.equal(transportCommand({ key: " " }), "toggle-play");
  assert.equal(transportCommand({ key: "Space" }), "toggle-play", "some browsers report the code");
  assert.equal(transportCommand({ key: "ArrowLeft" }), "step-back");
  assert.equal(transportCommand({ key: "ArrowRight" }), "step-forward");
  assert.equal(transportCommand({ key: "ArrowLeft", shiftKey: true }), "coarse-back");
  assert.equal(transportCommand({ key: "ArrowRight", shiftKey: true }), "coarse-forward");
  assert.equal(transportCommand({ key: "Home" }), "jump-start");
  assert.equal(transportCommand({ key: "End" }), "jump-end");
  assert.equal(transportCommand({ key: "l" }), "toggle-loop");
  assert.equal(transportCommand({ key: "L" }), "toggle-loop");
  assert.equal(transportCommand({ key: "=" }), "zoom-in");
  assert.equal(transportCommand({ key: "-" }), "zoom-out");
  assert.equal(
    transportCommand({ key: "q" }),
    null,
    "an unmapped key is not the transport's business",
  );
});

test("modifier chords belong to the host, never to the transport", () => {
  for (const mod of ["metaKey", "ctrlKey", "altKey"] as const) {
    for (const key of [" ", "ArrowLeft", "ArrowRight", "Home", "End", "l", "-", "="]) {
      assert.equal(transportCommand({ key, [mod]: true }), null, `${mod}+${key} must pass through`);
    }
  }
});

test("a focused control keeps its own keys — the transport yields", () => {
  for (const tag of ["INPUT", "TEXTAREA", "SELECT", "BUTTON", "A", "SUMMARY"]) {
    assert.equal(isTransportBlockingTarget(el(tag)), true, tag);
    assert.equal(
      transportCommand({ key: " ", target: el(tag) }),
      null,
      `space must not fire inside ${tag}`,
    );
  }
  // BUTTON matters most: space is the platform's own activation key, so a transport that also claimed
  // it would play AND click. This is why the shared rule is wider than "is it a text field".
  assert.equal(transportCommand({ key: " ", target: el("BUTTON") }), null);
  assert.equal(isTransportBlockingTarget(el("DIV", { isContentEditable: true })), true);
  assert.equal(
    isTransportBlockingTarget(
      el("DIV", { getAttribute: (n: string) => (n === "role" ? "textbox" : null) }),
    ),
    true,
    "the agent composer is a role=textbox, not an <input>",
  );
  assert.equal(isTransportBlockingTarget(el("CANVAS")), false);
  assert.equal(isTransportBlockingTarget(null), false);
  assert.equal(isTransportBlockingTarget(undefined), false);
  assert.equal(transportCommand({ key: " ", target: el("CANVAS") }), "toggle-play");
});

test("seek commands are the ones a host pauses for", () => {
  for (const cmd of [
    "step-back",
    "step-forward",
    "coarse-back",
    "coarse-forward",
    "jump-start",
    "jump-end",
  ] as const) {
    assert.equal(isSeekCommand(cmd), true, cmd);
  }
  for (const cmd of ["toggle-play", "stop", "toggle-loop", "zoom-in", "zoom-out"] as const) {
    assert.equal(isSeekCommand(cmd), false, cmd);
  }
});
