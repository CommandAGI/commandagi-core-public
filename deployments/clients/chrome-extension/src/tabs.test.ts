/**
 * These assert the DevTools protocol commands by NAME and SHAPE — `Input.dispatchMouseEvent` with
 * `mousePressed`/`mouseReleased`, `Input.insertText`, `Page.captureScreenshot`, `Accessibility.getFullAXTree` —
 * because those names come from the CDP specification and not from this code. That is the point of
 * the exercise: a test that only checked "the surface called something" would pass just as happily
 * against a surface that dispatched nothing a browser understands.
 *
 * The other thing being tested here is the INHERITANCE. Every behaviour below is implemented in
 * `packages/runtime/host-core/src/cdp.ts`; `DebuggerTabSurface` overrides only the transport. So a failure
 * here means the subclass broke the shared CDP client, which is the whole reason to subclass it.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { fakeChrome, fakeDebugger } from "./fakes.js";
import { attachTab, isDebuggableTab, listBrowserTabs, DebuggerTabSurface } from "./tabs.js";

test("attaching uses CDP 1.3 and every command is routed to that tab id", async () => {
  const dbg = fakeDebugger();
  const surface = await attachTab(dbg, 7, { title: "T", url: "https://example.com" });
  assert.deepEqual(dbg.attached, [7]);
  await surface.click(10, 20);
  // The routing claim is `every`, which an EMPTY call list satisfies — so a surface that dispatched
  // NOTHING would have passed a test named "every command is routed to that tab id". The two CDP
  // methods a click is, are fixed by the protocol (and asserted against it in the next test), so
  // pinning them here is what makes the routing assertion below carry a claim.
  assert.deepEqual(
    dbg.calls.map((c) => c.method),
    ["Input.dispatchMouseEvent", "Input.dispatchMouseEvent"],
  );
  assert.ok(dbg.calls.every((c) => c.tabId === 7));
});

test("a click is a trusted press+release pair, not a synthesised DOM event", async () => {
  const dbg = fakeDebugger();
  const surface = new DebuggerTabSurface(dbg, 1);
  await surface.click(120, 340);

  assert.deepEqual(
    dbg.calls.map((c) => c.method),
    ["Input.dispatchMouseEvent", "Input.dispatchMouseEvent"],
  );
  assert.deepEqual(dbg.calls[0]?.params, {
    type: "mousePressed",
    x: 120,
    y: 340,
    button: "left",
    clickCount: 1,
  });
  assert.equal(dbg.calls[1]?.params.type, "mouseReleased");
});

test("typing goes through Input.insertText", async () => {
  const dbg = fakeDebugger();
  await new DebuggerTabSurface(dbg, 1).type("hello");
  assert.deepEqual(dbg.calls, [
    { tabId: 1, method: "Input.insertText", params: { text: "hello" } },
  ]);
});

test("key combos carry CDP modifier bits, and a bare printable char inserts text", async () => {
  const dbg = fakeDebugger();
  const surface = new DebuggerTabSurface(dbg, 1);

  // The CDP modifier bitfield: Alt=1, Ctrl=2, Meta=4, Shift=8.
  await surface.key("ctrl+l");
  assert.equal(dbg.calls[0]?.method, "Input.dispatchKeyEvent");
  assert.equal(dbg.calls[0]?.params.modifiers, 2);
  assert.equal(dbg.calls[0]?.params.key, "l");
  assert.equal(dbg.calls[1]?.params.type, "keyUp");

  dbg.calls.length = 0;
  await surface.key("ctrl+shift+t");
  assert.equal(dbg.calls[0]?.params.modifiers, 2 | 8);

  // xdotool key names map to their CDP equivalents.
  dbg.calls.length = 0;
  await surface.key("Return");
  assert.equal(dbg.calls[0]?.params.key, "Enter");

  // A single printable character with no modifier has no usable keycode, so it inserts text.
  dbg.calls.length = 0;
  await surface.key("a");
  assert.deepEqual(dbg.calls, [{ tabId: 1, method: "Input.insertText", params: { text: "a" } }]);
});

test("scrolling is a mouseWheel with the platform's 60px-per-notch scaling", async () => {
  const dbg = fakeDebugger();
  await new DebuggerTabSurface(dbg, 1).scroll(5, 6, -3);
  assert.deepEqual(dbg.calls[0], {
    tabId: 1,
    method: "Input.dispatchMouseEvent",
    params: { type: "mouseWheel", x: 5, y: 6, deltaX: 0, deltaY: -180 },
  });
});

test("a screenshot asks for JPEG and returns the base64 payload, null when absent", async () => {
  const dbg = fakeDebugger();
  dbg.answers.set("Page.captureScreenshot", { data: "QUJD" });
  const surface = new DebuggerTabSurface(dbg, 1);
  assert.equal(await surface.screenshot(), "QUJD");
  assert.equal(dbg.calls[0]?.method, "Page.captureScreenshot");
  assert.equal(dbg.calls[0]?.params.format, "jpeg");

  dbg.answers.set("Page.captureScreenshot", {});
  assert.equal(await surface.screenshot(), null);
});

/** A small page as the accessibility tree reports it: a heading, a paragraph, a link and a button. */
const AX = [
  { nodeId: "1", role: { value: "RootWebArea" }, name: { value: "Shop" }, childIds: ["2", "4", "7", "9"] },
  { nodeId: "2", role: { value: "heading" }, name: { value: "Orders" }, childIds: ["3"], backendDOMNodeId: 12 },
  { nodeId: "3", role: { value: "StaticText" }, name: { value: "Orders" }, childIds: ["3a"] },
  { nodeId: "3a", role: { value: "InlineTextBox" }, name: { value: "Orders" } },
  { nodeId: "4", role: { value: "paragraph" }, childIds: ["5", "6"] },
  { nodeId: "5", role: { value: "StaticText" }, name: { value: "Two orders" } },
  { nodeId: "6", role: { value: "StaticText" }, name: { value: "are open." } },
  { nodeId: "7", role: { value: "link" }, name: { value: "Details" }, properties: [{ name: "url", value: { value: "https://shop.test/o/1" } }], childIds: ["8"], backendDOMNodeId: 20 },
  { nodeId: "8", role: { value: "StaticText" }, name: { value: "Details" } },
  { nodeId: "9", role: { value: "button" }, name: { value: "Ship" }, backendDOMNodeId: 30 },
  { nodeId: "10", ignored: true, role: { value: "StaticText" }, name: { value: "hidden" } },
];

test("dom text, viewport and structure come from the browser's own domains, never script in the page", async () => {
  const dbg = fakeDebugger();
  const surface = new DebuggerTabSurface(dbg, 1);

  dbg.answers.set("Page.getLayoutMetrics", { cssLayoutViewport: { clientWidth: 1000, clientHeight: 600 } });
  assert.deepEqual(await surface.viewport(), { w: 1000, h: 600 });
  assert.equal(dbg.calls[0]?.method, "Page.getLayoutMetrics");

  dbg.answers.set("Accessibility.getFullAXTree", { nodes: AX });
  dbg.answers.set("Page.getNavigationHistory", { currentIndex: 0, entries: [{ id: 1, url: "https://shop.test/", title: "Shop" }] });
  const page = JSON.parse((await surface.domText())!);
  assert.equal(page.title, "Shop");
  assert.equal(page.url, "https://shop.test/");
  assert.equal(page.text, "Orders\nTwo orders are open.\nDetails");
  assert.deepEqual(page.interactables, [
    { t: "link", text: "Details", href: "https://shop.test/o/1" },
    { t: "button", text: "Ship" },
  ]);
  const capped = await surface.domText(10);
  assert.ok(capped?.endsWith("…(truncated)"));

  const strings = ["H1", "A", "BUTTON", "class", "primary"];
  dbg.answers.set("DOMSnapshot.captureSnapshot", {
    strings,
    documents: [{
      nodes: { backendNodeId: [12, 20, 30], nodeName: [0, 1, 2], attributes: [[], [], [3, 4]] },
      layout: { nodeIndex: [0, 1, 2], bounds: [[10, 110, 200, 30], [10, 150, 60, 20], [10, 2000, 80, 30]] },
      scrollOffsetX: 0,
      scrollOffsetY: 100,
    }],
  });
  const cap = await surface.captureStructure();
  assert.equal(cap.source, "cdp");
  assert.deepEqual(cap.viewport, { width: 1000, height: 600 });
  assert.deepEqual(cap.elements, [
    { bbox: { x: 10, y: 10, width: 200, height: 30 }, tag: "h1", aria_role: "heading", text: "Orders" },
    { bbox: { x: 10, y: 50, width: 60, height: 20 }, tag: "a", aria_role: "link", text: "Details" },
  ], "boxes are in viewport coordinates; the off-screen button is left out");

  assert.ok(!dbg.calls.some((c) => c.method.startsWith("Runtime.")), "nothing is evaluated in the page");
  dbg.answers.set("Accessibility.getFullAXTree", {});
  assert.equal(await surface.domText(), null);
  assert.deepEqual((await surface.captureStructure()).elements, []);
});

test("closing detaches the debugger; a Chrome-initiated detach does not call detach again", async () => {
  const dbg = fakeDebugger();
  const surface = new DebuggerTabSurface(dbg, 42);
  surface.close();
  assert.deepEqual(dbg.detached, [42]);
  assert.equal(surface.closed, true);
  await assert.rejects(() => surface.send("Input.insertText"), /tab detached/);

  const other = new DebuggerTabSurface(dbg, 43);
  other.markDetached();
  assert.equal(other.closed, true);
  assert.deepEqual(dbg.detached, [42], "markDetached must not issue a detach Chrome would reject");
});

test("tabs Chrome refuses to debug never reach the listing", async () => {
  const chrome = fakeChrome([
    { id: 1, url: "https://example.com", title: "Example" },
    { id: 2, url: "chrome://settings", title: "Settings" },
    { id: 3, url: "chrome-extension://abc/popup.html", title: "Some extension" },
    { id: 4, url: "https://chromewebstore.google.com/detail/x", title: "Web Store" },
    { id: 5, url: "https://example.org", title: "Discarded", discarded: true },
    { id: 6, url: "", title: "No url yet" },
    { url: "https://example.net", title: "No id" },
  ]);
  assert.deepEqual(await listBrowserTabs(chrome), [
    { id: "1", title: "Example", url: "https://example.com", active: false },
  ]);
  assert.equal(isDebuggableTab({ id: 9, url: "https://ok.example" }), true);
  assert.equal(isDebuggableTab({ id: 9, url: "about:blank" }), false);
  assert.equal(isDebuggableTab({ id: 9, url: "devtools://devtools/x" }), false);
});
