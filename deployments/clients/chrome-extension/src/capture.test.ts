import assert from "node:assert/strict";
import { test } from "node:test";

import { captureTabFrame, TabCaptureAdapter } from "./capture.js";
import { fakeDebugger } from "./fakes.js";
import { DebuggerTabSurface } from "./tabs.js";

function surfaceWithViewport(w: number, h: number) {
  const dbg = fakeDebugger();
  dbg.answers.set("Page.getLayoutMetrics", { cssLayoutViewport: { clientWidth: w, clientHeight: h } });
  dbg.answers.set("Page.captureScreenshot", { data: "SkZJRg==" });
  return { dbg, surface: new DebuggerTabSurface(dbg, 1) };
}

test("the frame is captured AT scale, not captured full and thrown away", async () => {
  const { dbg, surface } = surfaceWithViewport(1600, 900);
  const frame = await captureTabFrame(surface, 0.5);
  const shot = dbg.calls.find((c) => c.method === "Page.captureScreenshot");
  assert.equal(shot?.params.format, "jpeg");
  assert.deepEqual(shot?.params.clip, { x: 0, y: 0, width: 1600, height: 900, scale: 0.5 });
  assert.equal(frame.width, 800);
  assert.equal(frame.height, 450);
  assert.equal(frame.base64, "SkZJRg==");
});

test("an out-of-range scale becomes 1 rather than a zero-pixel or an upscaled frame", async () => {
  for (const bad of [0, -1, 2, Number.NaN]) {
    const { dbg, surface } = surfaceWithViewport(800, 600);
    const frame = await captureTabFrame(surface, bad);
    const clip = dbg.calls.find((c) => c.method === "Page.captureScreenshot")?.params.clip as {
      scale: number;
    };
    assert.equal(clip.scale, 1, `scale ${bad}`);
    assert.equal(frame.width, 800);
  }
});

test("a viewport smaller than one scaled pixel still reports at least 1×1", async () => {
  const { surface } = surfaceWithViewport(2, 2);
  const frame = await captureTabFrame(surface, 0.1);
  assert.equal(frame.width, 1);
  assert.equal(frame.height, 1);
});

test("an empty screenshot throws — a blank frame published as the screen is a lie", async () => {
  const dbg = fakeDebugger();
  dbg.answers.set("Page.getLayoutMetrics", { cssLayoutViewport: { clientWidth: 100, clientHeight: 100 } });
  dbg.answers.set("Page.captureScreenshot", {});
  await assert.rejects(
    () => captureTabFrame(new DebuggerTabSurface(dbg, 1), 1),
    /returned no data/,
  );
});

test("the adapter reports image/jpeg and fails loudly with no tab", async () => {
  const { surface } = surfaceWithViewport(1280, 800);
  const frame = await new TabCaptureAdapter(async () => surface).screenshot(0.75);
  assert.equal(frame.mime, "image/jpeg");
  assert.equal(frame.width, 960);
  assert.equal(frame.height, 600);

  await assert.rejects(
    () => new TabCaptureAdapter(async () => null).screenshot(),
    /no attachable tab/,
  );
});
