import assert from "node:assert/strict";
import { test } from "node:test";

import { fakeChrome } from "./fakes.js";
import { AttachmentSet } from "./session.js";

test("a second request reuses the first attach — Chrome allows one debugger per tab", async () => {
  const chrome = fakeChrome();
  const set = new AttachmentSet(chrome);
  const a = await set.get(5);
  const b = await set.get(5);
  assert.equal(a, b);
  assert.deepEqual(chrome.debugger.attached, [5]);
});

test("two concurrent requests for one tab do not race into a double attach", async () => {
  const chrome = fakeChrome();
  const set = new AttachmentSet(chrome);
  const [a, b] = await Promise.all([set.get(5), set.get(5)]);
  assert.equal(a, b);
  assert.deepEqual(chrome.debugger.attached, [5]);
});

test("a failed attach is not remembered as live, and the reason reaches the caller", async () => {
  const chrome = fakeChrome();
  chrome.debugger.attachFailures.set(9, "Cannot access a chrome:// URL");
  const set = new AttachmentSet(chrome);
  await assert.rejects(() => set.get(9), /chrome:\/\/ URL/);
  assert.deepEqual(set.attached(), []);
  // And a later attempt genuinely retries rather than replaying the rejection.
  chrome.debugger.attachFailures.delete(9);
  await set.get(9);
  assert.deepEqual(set.attached(), [9]);
});

test("the user dismissing the debugging banner evicts the session without a detach call", async () => {
  const chrome = fakeChrome();
  const set = new AttachmentSet(chrome);
  const surface = await set.get(3);
  chrome.debugger.onDetach.fire({ tabId: 3 }, "canceled_by_user");
  assert.deepEqual(set.attached(), []);
  assert.equal(surface.closed, true);
  assert.deepEqual(chrome.debugger.detached, [], "Chrome already tore it down; detach would throw");
  // The next request re-attaches rather than handing back the dead surface.
  const fresh = await set.get(3);
  assert.notEqual(fresh, surface);
});

test("closing a tab evicts it", async () => {
  const chrome = fakeChrome();
  const set = new AttachmentSet(chrome);
  await set.get(4);
  chrome.tabs.onRemoved.fire(4);
  assert.deepEqual(set.attached(), []);
});

test("stopping the host detaches everything, so no banner outlives the machine", async () => {
  const chrome = fakeChrome();
  const set = new AttachmentSet(chrome);
  await set.get(1);
  await set.get(2);
  set.releaseAll();
  assert.deepEqual(set.attached(), []);
  assert.deepEqual(chrome.debugger.detached.sort(), [1, 2]);
});
