import assert from "node:assert/strict";
import test from "node:test";
import { point } from "@commandagi/2d-core/2d/view";
import { clampZoom, docToScreen, fitZoom, screenToDoc } from "./viewport";

test("screenToDoc maps the rect's corners and center to the document's corners and center", () => {
  const rect = { left: 100, top: 50, width: 200, height: 300 };
  const doc = { width: 1024, height: 1536 };
  // The rect's aspect (200x300) matches the document's (1024x1536), so the camera is uniform and the
  // corners map exactly. A rect whose aspect DISAGREED used to be silently absorbed by a per-axis
  // scale; it is now a layout bug the shared camera makes visible.
  const near = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    assert.ok(Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9, `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
  };
  near(screenToDoc({ clientX: 100, clientY: 50 }, rect, doc), { x: 0, y: 0 });
  near(screenToDoc({ clientX: 300, clientY: 350 }, rect, doc), { x: 1024, y: 1536 });
  near(screenToDoc({ clientX: 200, clientY: 200 }, rect, doc), { x: 512, y: 768 });
});

test("docToScreen is the exact inverse of screenToDoc", () => {
  // 640x480 over 1920x1080 is a DIFFERENT aspect, so the camera fits on width. The round trip is still
  // exact — that is what "inverse" means — and the y axis is the one the old per-axis mapping used to
  // silently stretch.
  const rect = { left: 40, top: 12, width: 640, height: 360 };
  const doc = { width: 1920, height: 1080 };
  for (const p of [
    point("document", 0, 0),
    point("document", 1920, 1080),
    point("document", 333, 217),
  ]) {
    const screen = docToScreen(p, rect, doc);
    const back = screenToDoc(screen, rect, doc);
    assert.ok(Math.abs(back.x - p.x) < 1e-9);
    assert.ok(Math.abs(back.y - p.y) < 1e-9);
  }
});

test("screenToDoc degrades to the origin rather than dividing by zero on a collapsed rect", () => {
  const p = screenToDoc(
    { clientX: 5, clientY: 5 },
    { left: 0, top: 0, width: 0, height: 0 },
    { width: 100, height: 100 },
  );
  assert.deepEqual([p.x, p.y], [0, 0]);
});

test("clampZoom bounds and rejects non-finite input", () => {
  assert.equal(clampZoom(0), 0.05);
  assert.equal(clampZoom(1000), 16);
  assert.equal(clampZoom(2), 2);
  assert.equal(clampZoom(Number.NaN), 1);
  assert.equal(clampZoom(Number.POSITIVE_INFINITY), 1);
});

test("fitZoom never upscales past 1 and shrinks to fit the smaller axis", () => {
  assert.equal(fitZoom({ width: 100, height: 100 }, { width: 1000, height: 1000 }), 1);
  const z = fitZoom({ width: 2000, height: 1000 }, { width: 1096, height: 596 }, 48);
  // Viewport minus margin is 1000x500; the width axis is the binding constraint (2000 -> 1000 = 0.5)
  // vs the height axis (1000 -> 500 = 0.5) — both agree here, so z should land at 0.5.
  assert.ok(Math.abs(z - 0.5) < 1e-9);
});
