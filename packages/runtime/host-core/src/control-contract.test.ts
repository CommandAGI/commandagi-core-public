import assert from "node:assert/strict";
import test from "node:test";
import { mergeControlSpecs, validateControlPayload } from "./control-contract.js";

const empty = { type: "object", additionalProperties: false } as const;

test("duplicate control addresses preserve labels and action-keyed schemas", () => {
  const merged = mergeControlSpecs([
    {
      channelId: "ctrl",
      kind: "ctrl",
      label: "Overlay",
      actions: ["overlay"],
      payloadSchema: { overlay: empty },
    },
    {
      channelId: "ctrl",
      kind: "ctrl",
      label: "Presence",
      actions: ["say"],
      payloadSchema: {
        say: {
          type: "object",
          properties: { text: { type: "string", maxLength: 100 } },
          required: ["text"],
          additionalProperties: false,
        },
      },
    },
  ]);
  assert.deepEqual(merged.conflicts, []);
  assert.equal(merged.controls[0]?.label, "Overlay · Presence");
  assert.equal(merged.controls[0]?.kind, "ctrl");
  assert.deepEqual(merged.controls[0]?.actions, ["overlay", "say"]);
  assert.deepEqual(Object.keys(merged.controls[0]?.payloadSchema as object), ["overlay", "say"]);
});

test("a conflicting duplicate action schema poisons the whole wire address", () => {
  const merged = mergeControlSpecs([
    { channelId: "ctrl", actions: ["say"], payloadSchema: { say: empty } },
    {
      channelId: "ctrl",
      actions: ["say"],
      payloadSchema: { say: { type: "object", required: ["text"], additionalProperties: true } },
    },
  ]);
  assert.deepEqual(merged.controls, []);
  assert.deepEqual(merged.conflicts, ["ctrl:say"]);
});

test("conflicting duplicate channel kinds poison the address", () => {
  const merged = mergeControlSpecs([
    { channelId: "ctrl", kind: "pointer", actions: ["move"] },
    { channelId: "ctrl", kind: "robot", actions: ["stop"] },
  ]);
  assert.deepEqual(merged.controls, []);
  assert.deepEqual(merged.conflicts, ["ctrl:kind"]);
});

test("payload validation excludes the exact channel address and enforces bounds", () => {
  const [spec] = mergeControlSpecs([
    {
      channelId: "keyboard",
      actions: ["type"],
      payloadSchema: {
        type: {
          type: "object",
          properties: { text: { type: "string", minLength: 1, maxLength: 4 } },
          required: ["text"],
          additionalProperties: false,
        },
      },
    },
  ]).controls;
  assert.ok(spec);
  assert.equal(validateControlPayload(spec, "type", { channelId: "keyboard", text: "ok" }), true);
  assert.equal(
    validateControlPayload(spec, "type", { channelId: "keyboard", text: "too long" }),
    false,
  );
  assert.equal(validateControlPayload(spec, "type", { channelId: "keyboard" }), false);
});
