import assert from "node:assert/strict";
import { test } from "node:test";

import { validateBrowserControl } from "./control-contract.mjs";
import { MAX_RUNTIME_SOURCE_TRIGGERS, SourceTriggerGate } from "./source-trigger-gate.mjs";

const dataUrl = (value) =>
  `data:application/json;base64,${Buffer.from(JSON.stringify(value)).toString("base64")}`;

const matchTrigger = (id = "ready", embodimentId = "browser-1") => ({
  id,
  enabled: true,
  plane: "control",
  condition: {
    kind: "on_match",
    source: { embodimentId, channelId: "tab" },
    where: { op: "eq", path: "/state", value: "ready" },
  },
  effect: { kind: "wake_agent" },
});

test("standalone browser applies exact source config and clears malformed or oversized replacements", () => {
  const gate = new SourceTriggerGate();
  gate.setTriggers([matchTrigger("foreign", "other")], "browser-1");
  assert.equal(gate.hasGate("tab"), false);
  gate.setTriggers([matchTrigger()], "browser-1");
  assert.equal(gate.hasGate("tab"), true);
  gate.setTriggers(
    Array.from({ length: MAX_RUNTIME_SOURCE_TRIGGERS + 1 }, (_, index) =>
      matchTrigger(`t-${index}`),
    ),
    "browser-1",
  );
  assert.equal(gate.hasGate("tab"), false);
  gate.setTriggers(null, "browser-1");
  assert.equal(gate.hasGate("tab"), false);

  gate.setTriggers([matchTrigger()], "browser-1");
  gate.setTriggers([matchTrigger("prefix"), { ...matchTrigger("bad"), plane: "typo" }], "browser-1");
  assert.equal(gate.hasGate("tab"), false, "one malformed member rejects the whole replacement");

  gate.setTriggers([matchTrigger()], "browser-1");
  const unnamed = matchTrigger();
  delete unnamed.id;
  gate.setTriggers([unnamed], "browser-1");
  assert.equal(gate.hasGate("tab"), false, "a rule without its durable id rejects the replacement");
});

test("generic browser DOM observations produce only locally evaluated trigger receipts", () => {
  const gate = new SourceTriggerGate();
  gate.setTriggers([matchTrigger()], "browser-1");
  const routed = gate.gateMessage(
    {
      type: "data",
      channelId: "tab",
      url: dataUrl({ state: "ready", modalitySpecificAuthority: false }),
      firedTriggerIds: Array.from({ length: 20_000 }, () => "spoofed"),
    },
    1,
  );
  assert.deepEqual(routed.firedTriggerIds, ["ready"]);
  assert.deepEqual(routed.evaluatedTriggerIds, ["ready"]);
});

test("reserved observation markers are strict and predicates see the wrapped value", () => {
  const gate = new SourceTriggerGate();
  gate.setTriggers([matchTrigger()], "browser-1");
  const wrapped = gate.gateMessage(
    {
      type: "data",
      channelId: "tab",
      url: dataUrl({ $observation: { summary: "ready" }, value: { state: "ready" } }),
    },
    1,
  );
  assert.deepEqual(wrapped.firedTriggerIds, ["ready"]);
  const malformed = gate.gateMessage(
    {
      type: "data",
      channelId: "tab",
      url: dataUrl({ $observation: { summary: "missing value" } }),
    },
    2,
  );
  assert.equal(malformed.evaluatedTriggerIds, undefined);
});

test("periodic and on-change declarations share the same visual gate", () => {
  const gate = new SourceTriggerGate();
  gate.setTriggers(
    [
      {
        id: "clock",
        enabled: true,
        plane: "control",
        condition: { kind: "periodic", everyMs: 100 },
        effect: { kind: "sample", source: { embodimentId: "browser-1", channelId: "tab" } },
      },
      {
        id: "change",
        enabled: true,
        plane: "control",
        condition: {
          kind: "on_change",
          source: { embodimentId: "browser-1", channelId: "tab" },
          sensitivity: 0.5,
        },
      },
    ],
    "browser-1",
  );
  const first = gate.gateMessage(
    { type: "frame", channelId: "tab", url: "data:image/jpeg;base64,AAAA" },
    100,
  );
  assert.deepEqual(first.firedTriggerIds, ["clock"]);
  assert.equal(
    gate.gateMessage({ type: "frame", channelId: "tab", url: "data:image/jpeg;base64,AAAA" }, 101),
    null,
  );
  assert.notEqual(
    gate.gateMessage({ type: "frame", channelId: "tab", url: "data:image/jpeg;base64,BBBB" }, 200),
    null,
  );
});

test("browser controls fail closed on unknown, non-finite, extra, and oversized fields", () => {
  assert.equal(validateBrowserControl("click", { x: 1, y: 2 }).ok, true);
  assert.equal(validateBrowserControl("click", { x: Infinity, y: 2 }).ok, false);
  assert.equal(validateBrowserControl("click", { x: 1, y: 2, typo: true }).ok, false);
  assert.equal(validateBrowserControl("type", { text: "x".repeat(16_001) }).ok, false);
  assert.equal(validateBrowserControl("exec", { command: "rm -rf /" }).ok, false);
  assert.equal(validateBrowserControl("exec", { command: "https://example.com" }).ok, true);
  assert.equal(validateBrowserControl("shell", {}).ok, false);
});
