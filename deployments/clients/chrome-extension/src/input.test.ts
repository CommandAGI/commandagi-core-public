/**
 * The coordinate assertions here are computed from the WEB VIEWER's constants, not from this
 * module's: `toEmbodimentCoords` in `deployments/platform/cloudflare/web-app-worker/src/components/viewers/input.ts` divides by
 * `EMBODIMENT_W = 1280` / `EMBODIMENT_H = 800`, and `HostClient.controlTab` multiplies back by the
 * tab's own width and height. So the expected value below is derived the way the platform derives
 * it, and a change to `WIRE_W`/`WIRE_H` that broke the round trip would fail here rather than
 * quietly agreeing with itself.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ControlAction } from "@commandagi/host-core";

import { fakeDebugger } from "./fakes.js";
import { BrowserInputAdapter, dispatchToTab, toTabCoords, WIRE_H, WIRE_W } from "./input.js";
import { DebuggerTabSurface } from "./tabs.js";

/** The canonical space is the viewer's, and it is 1280×800. Stated as a literal on purpose. */
test("the wire space is the viewer's canonical embodiment space", () => {
  assert.equal(WIRE_W, 1280);
  assert.equal(WIRE_H, 800);
});

test("a click at the centre of the wire lands at the centre of any viewport", () => {
  for (const vp of [
    { w: 1280, h: 800 },
    { w: 640, h: 400 },
    { w: 1920, h: 1080 },
    { w: 375, h: 812 },
  ]) {
    const p = toTabCoords({ type: "click", x: WIRE_W / 2, y: WIRE_H / 2 }, vp);
    assert.deepEqual(p, { x: vp.w / 2, y: vp.h / 2 });
  }
});

test("the far corner of the wire is the far corner of the viewport", () => {
  const vp = { w: 1000, h: 500 };
  assert.deepEqual(toTabCoords({ type: "click", x: WIRE_W, y: WIRE_H }, vp), { x: 1000, y: 500 });
  // A missing coordinate is the origin, never NaN — a NaN reaches CDP and silently does nothing.
  assert.deepEqual(toTabCoords({ type: "click" }, vp), { x: 0, y: 0 });
});

/** A surface wired to a fake debugger, with a known viewport. */
function surfaceWithViewport(w: number, h: number) {
  const dbg = fakeDebugger();
  dbg.answers.set("Page.getLayoutMetrics", { cssLayoutViewport: { clientWidth: w, clientHeight: h } });
  const surface = new DebuggerTabSurface(dbg, 1);
  return { dbg, surface };
}

/** CDP calls, minus the `Page.getLayoutMetrics` the viewport lookup makes. */
function inputCalls(dbg: ReturnType<typeof fakeDebugger>) {
  return dbg.calls.filter((c) => c.method !== "Page.getLayoutMetrics");
}

test("pointer verbs rescale and carry the right CDP button and click count", async () => {
  const cases: Array<[string, string, number]> = [
    ["click", "left", 1],
    ["left_click", "left", 1],
    ["double_click", "left", 2],
    ["doubleclick", "left", 2],
    ["right_click", "right", 1],
    ["rightclick", "right", 1],
    ["middle_click", "middle", 1],
  ];
  for (const [verb, button, clickCount] of cases) {
    const { dbg, surface } = surfaceWithViewport(640, 400);
    // Half-way across the wire ⇒ half-way across a 640×400 viewport.
    assert.equal(await dispatchToTab(surface, { type: verb, x: 640, y: 400 }), true, verb);
    const calls = inputCalls(dbg);
    assert.equal(calls.length, 2, `${verb} must be one press and one release`);
    assert.equal(calls[0]?.method, "Input.dispatchMouseEvent");
    assert.equal(calls[0]?.params.x, 320, verb);
    assert.equal(calls[0]?.params.y, 200, verb);
    assert.equal(calls[0]?.params.button, button, verb);
    assert.equal(calls[0]?.params.clickCount, clickCount, verb);
  }
});

test("move dispatches mouseMoved and nothing else", async () => {
  const { dbg, surface } = surfaceWithViewport(1280, 800);
  assert.equal(await dispatchToTab(surface, { type: "mousemove", x: 128, y: 80 }), true);
  const calls = inputCalls(dbg);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.params, { type: "mouseMoved", x: 128, y: 80, buttons: 0 });
});

test("scroll accepts both `dy` and the runtime's older `amount`", async () => {
  for (const action of [
    { type: "scroll", x: 0, y: 0, dy: 3 },
    { type: "scroll", x: 0, y: 0, amount: 3 },
  ] satisfies ControlAction[]) {
    const { dbg, surface } = surfaceWithViewport(800, 600);
    await dispatchToTab(surface, action);
    assert.equal(inputCalls(dbg)[0]?.params.deltaY, 180);
  }
});

test("text and key verbs reach the page, and an empty one is not dispatched", async () => {
  const { dbg, surface } = surfaceWithViewport(800, 600);
  await dispatchToTab(surface, { type: "type", text: "hi" });
  await dispatchToTab(surface, { type: "keypress", keys: "ctrl+a" });
  await dispatchToTab(surface, { type: "type", text: "" });
  await dispatchToTab(surface, { type: "key", key: "" });
  const methods = inputCalls(dbg).map((c) => c.method);
  assert.deepEqual(methods, [
    "Input.insertText",
    "Input.dispatchKeyEvent",
    "Input.dispatchKeyEvent",
  ]);
});

test("navigation is Page.navigate — the omnibox is outside any page and outside CDP's reach", async () => {
  for (const verb of ["navigate", "goto", "open_url"]) {
    const { dbg, surface } = surfaceWithViewport(800, 600);
    assert.equal(await dispatchToTab(surface, { type: verb, url: "https://example.com" }), true);
    assert.deepEqual(inputCalls(dbg)[0], {
      tabId: 1,
      method: "Page.navigate",
      params: { url: "https://example.com" },
    });
  }
  const { surface } = surfaceWithViewport(800, 600);
  assert.equal(await dispatchToTab(surface, { type: "navigate" }), false, "no url ⇒ not handled");
});

test("a verb a tab has no analogue for is reported unhandled, never approximated", async () => {
  const { dbg, surface } = surfaceWithViewport(800, 600);
  for (const verb of ["drag", "joint", "pose", "gripper", "screenshot_desktop"]) {
    assert.equal(await dispatchToTab(surface, { type: verb, x: 1, y: 1 }), false, verb);
  }
  assert.deepEqual(inputCalls(dbg), [], "an unhandled verb must dispatch nothing at all");
});

test("the adapter fails loudly when this browser has no drivable tab", async () => {
  const adapter = new BrowserInputAdapter(async () => null);
  await assert.rejects(() => adapter.execute({ type: "click", x: 0, y: 0 }), /no attachable tab/);
});

test("the adapter reports the unhandled verb rather than swallowing it", async () => {
  const { surface } = surfaceWithViewport(800, 600);
  const seen: string[] = [];
  const adapter = new BrowserInputAdapter(
    async () => surface,
    (a) => seen.push(a.type),
  );
  await adapter.execute({ type: "drag", x: 0, y: 0 });
  await adapter.execute({ type: "click", x: 0, y: 0 });
  assert.deepEqual(seen, ["drag"]);
});

test("the target is resolved per action, so switching tabs moves the machine's reach", async () => {
  const a = surfaceWithViewport(100, 100);
  const b = surfaceWithViewport(100, 100);
  let current = a.surface;
  const adapter = new BrowserInputAdapter(async () => current);
  await adapter.execute({ type: "type", text: "one" });
  current = b.surface;
  await adapter.execute({ type: "type", text: "two" });
  assert.equal(inputCalls(a.dbg).length, 1);
  assert.equal(inputCalls(b.dbg).length, 1);
});

test("back and forward are the tab's own history (what cdp-tab sends), never Runtime.evaluate", async () => {
  const { dbg, surface } = surfaceWithViewport(800, 600);
  dbg.answers.set("Page.getNavigationHistory", {
    currentIndex: 1,
    entries: [
      { id: 7, url: "https://example.com/a" },
      { id: 8, url: "https://example.com/b" },
      { id: 9, url: "https://example.com/c" },
    ],
  });
  assert.equal(await dispatchToTab(surface, { type: "back" }), true);
  assert.equal(await dispatchToTab(surface, { type: "forward" }), true);
  assert.deepEqual(
    dbg.calls.map((c) => [c.method, c.params]),
    [
      ["Page.getNavigationHistory", {}],
      ["Page.navigateToHistoryEntry", { entryId: 7 }],
      ["Page.getNavigationHistory", {}],
      ["Page.navigateToHistoryEntry", { entryId: 9 }],
    ],
  );
  dbg.answers.set("Page.getNavigationHistory", { currentIndex: 0, entries: [{ id: 7, url: "https://example.com/a" }] });
  await assert.rejects(() => dispatchToTab(surface, { type: "back" }), /no earlier page/);
  await assert.rejects(() => dispatchToTab(surface, { type: "forward" }), /no later page/);
  assert.ok(!dbg.calls.some((c) => c.method === "Runtime.evaluate"), "history is never scripted");
  assert.equal(dbg.calls.filter((c) => c.method === "Page.navigateToHistoryEntry").length, 2, "no entry ⇒ nothing navigated");
});
