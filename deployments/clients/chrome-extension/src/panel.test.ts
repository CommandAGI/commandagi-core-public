import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionState } from "./messages.js";
import { parseRequest } from "./messages.js";
import { statusLines } from "./panel.js";

const BASE: ExtensionState = {
  paired: false,
  hostName: null,
  signedIn: false,
  status: "off",
  role: "register",
  roleReason: "No CommandAGI desktop app on this computer — this browser is its own machine.",
  targetTabId: null,
  targetTitle: null,
  targetReason: null,
  error: null,
};

function labels(state: ExtensionState): string[] {
  return statusLines(state).map((l) => l.label);
}

test("deferring hides everything about the machine this extension is NOT running", () => {
  const lines = statusLines({ ...BASE, role: "defer", roleReason: "because reasons" });
  assert.deepEqual(
    lines.map((l) => l.label),
    ["Role", "Why"],
  );
  assert.equal(lines[1]?.value, "because reasons", "the reason is shown verbatim, not summarised");
});

test("an unpaired browser is warned about pairing, not shown as broken", () => {
  const lines = statusLines(BASE);
  const paired = lines.find((l) => l.label === "Paired");
  assert.equal(paired?.tone, "warn");
  assert.match(paired?.value ?? "", /connect link/);
});

test("live is good, off is neutral, anything in between is a warning", () => {
  const tone = (status: string) =>
    statusLines({ ...BASE, status }).find((l) => l.label === "Status")?.tone;
  assert.equal(tone("live"), "good");
  assert.equal(tone("off"), "neutral");
  assert.equal(tone("reconnecting"), "warn");
  assert.equal(tone("connecting"), "warn");
});

test("a browser with no drivable tab says WHY, rather than showing an empty screen row", () => {
  const screen = statusLines(BASE).find((l) => l.label === "Screen");
  assert.equal(screen?.tone, "warn");
  assert.match(screen?.value ?? "", /chrome:\/\//);
});

test("a pinned tab is marked as pinned; an untitled one still renders", () => {
  const pinned = statusLines({
    ...BASE,
    targetTabId: 2,
    targetTitle: "Example",
    targetReason: "pinned",
  }).find((l) => l.label === "Screen");
  assert.equal(pinned?.value, "Example · pinned");

  const untitled = statusLines({
    ...BASE,
    targetTabId: 2,
    targetTitle: "",
    targetReason: "active",
  }).find((l) => l.label === "Screen");
  assert.equal(untitled?.value, "(untitled)");
});

test("an error is its own line and never replaces the rest of the state", () => {
  const lines = statusLines({ ...BASE, error: "socket closed" });
  assert.ok(labels({ ...BASE, error: "socket closed" }).includes("Status"));
  assert.equal(lines.at(-1)?.tone, "bad");
  assert.equal(lines.at(-1)?.value, "socket closed");
});

test("the probe window before a decision renders as 'Checking…', not as an empty popup", () => {
  const lines = statusLines({ ...BASE, role: "unknown" });
  assert.equal(lines[0]?.value, "Checking…");
});

test("only our own messages are acted on, and a malformed one is rejected outright", () => {
  assert.deepEqual(parseRequest({ type: "state" }), { type: "state" });
  assert.deepEqual(parseRequest({ type: "pair", link: "x" }), { type: "pair", link: "x" });
  assert.deepEqual(parseRequest({ type: "pin", tabId: null }), { type: "pin", tabId: null });
  assert.deepEqual(parseRequest({ type: "pin", tabId: 3 }), { type: "pin", tabId: 3 });

  assert.equal(parseRequest({ type: "pair" }), null, "pair without a link is not a pair request");
  assert.equal(parseRequest({ type: "pin", tabId: "3" }), null);
  assert.equal(parseRequest({ type: "pin", tabId: Number.NaN }), null);
  assert.equal(parseRequest({ type: "eval", code: "1" }), null);
  assert.equal(parseRequest("state"), null);
  assert.equal(parseRequest(null), null);
});

test("a browser that signed in itself says where, and asks for nothing more", () => {
  const lines = statusLines({ ...BASE, paired: true, signedIn: true, hostName: "commandagi.com", status: "live" });
  assert.deepEqual(lines.find((l) => l.label === "Paired"), { label: "Paired", value: "signed in to commandagi.com", tone: "good" });
  assert.deepEqual(parseRequest({ type: "sign-in" }), { type: "sign-in" });
});
