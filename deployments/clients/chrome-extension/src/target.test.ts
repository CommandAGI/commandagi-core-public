import assert from "node:assert/strict";
import { test } from "node:test";

import { fakeChrome } from "./fakes.js";
import { pickTargetTab, resolveTarget } from "./target.js";

const A = { id: 1, url: "https://a.example", title: "A" };
const B = { id: 2, url: "https://b.example", title: "B", active: true };
const SETTINGS = { id: 3, url: "chrome://settings", title: "Settings", active: true };

test("with nothing pinned, the machine's screen is the active tab", () => {
  assert.deepEqual(pickTargetTab([A, B], [B], null), {
    tabId: 2,
    title: "B",
    url: "https://b.example",
    reason: "active",
  });
});

test("a pin wins over the active tab — that is what makes this a machine and not a remote", () => {
  const choice = pickTargetTab([A, B], [B], 1);
  assert.equal(choice?.tabId, 1);
  assert.equal(choice?.reason, "pinned");
});

test("a pin to a tab that has since closed falls back to the active tab, not to blindness", () => {
  const choice = pickTargetTab([B], [B], 1);
  assert.equal(choice?.tabId, 2);
  assert.equal(choice?.reason, "active");
});

test("a pin to a tab Chrome will not let us debug is not honoured", () => {
  const choice = pickTargetTab([SETTINGS, B], [B], 3);
  assert.equal(choice?.tabId, 2, "a chrome:// pin must not become the machine's screen");
});

test("a browser with only undebuggable pages has no screen, and says so", () => {
  assert.equal(pickTargetTab([SETTINGS], [SETTINGS], null), null);
  assert.equal(pickTargetTab([], [], null), null);
});

test("resolveTarget asks Chrome for the last-focused window's active tab", async () => {
  const chrome = fakeChrome([A, B]);
  assert.equal((await resolveTarget(chrome, null))?.tabId, 2);
  assert.equal((await resolveTarget(chrome, 1))?.tabId, 1);
});
