// Brushed strokes against the real polygon kernel: the sizes a person can check by eye.
import { test } from "node:test";
import assert from "node:assert/strict";
import { builtinGeometryOperators } from "@commandagi/2d-core/geometry/builtin";
import { registerClipperKernel } from "@commandagi/polygon-core";
import type { SubPath, Vec2 } from "../types.js";
import { brushOutline } from "./brush.js";
import { flatten } from "./pathops.js";

const kernel = registerClipperKernel(builtinGeometryOperators());
const line = (a: Vec2, b: Vec2, n = 40): Vec2[] => Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }));
const box = (subs: SubPath[]) => {
  const pts = subs.flatMap((s) => flatten(s, 0.01));
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), pts };
};
const signedArea = (sp: SubPath) => {
  const p = flatten(sp, 0.01);
  let a = 0;
  for (let i = 0; i < p.length; i++) a += p[i]!.x * p[(i + 1) % p.length]!.y - p[(i + 1) % p.length]!.x * p[i]!.y;
  return a / 2;
};

test("a calligraphic nib at 45° along a horizontal line is size·sin45 tall; a flat 0° nib drawn down is thin", () => {
  const nib = { kind: "calligraphic" as const, angle: 45, roundness: 0.05, size: 20 };
  const flat = brushOutline(kernel, line({ x: 0, y: 0 }, { x: 200, y: 0 }), nib);
  assert.equal(flat.length, 1, "one ring for a simple stroke");
  assert.ok(Math.abs(signedArea(flat[0]!)) > 100);
  const b = box(flat);
  assert.ok(Math.abs(b.h - 20 * Math.SQRT1_2) < 1.5, `height ${b.h}`);
  // A nib lying along the page's x axis, drawn straight down: only its minor diameter shows across the stroke.
  const down = box(brushOutline(kernel, line({ x: 0, y: 0 }, { x: 0, y: 200 }), { kind: "calligraphic", angle: 90, roundness: 0.1, size: 20 }));
  assert.ok(down.w < 3, `width ${down.w}`);
  const across = box(brushOutline(kernel, line({ x: 0, y: 0 }, { x: 0, y: 200 }), { kind: "calligraphic", angle: 0, roundness: 0.1, size: 20 }));
  assert.ok(Math.abs(across.w - 20) < 1, `width ${across.w}`);
});

test("a calligraphic loop that crosses itself is one outline, unioned", () => {
  const loop: Vec2[] = Array.from({ length: 80 }, (_, i) => ({ x: 100 * Math.cos((i / 60) * 2 * Math.PI), y: 100 * Math.sin((i / 60) * 2 * Math.PI) }));
  const out = brushOutline(kernel, loop, { kind: "calligraphic", angle: 30, roundness: 0.5, size: 12 });
  // The ring of ink and the hole inside it.
  assert.equal(out.length, 2);
});

test("the taper is widest in the middle and pointed at both ends; the taper end is round at its start", () => {
  const out = brushOutline(kernel, line({ x: 0, y: 0 }, { x: 300, y: 0 }), { kind: "art", art: "taper", size: 10 });
  assert.equal(out.length, 1);
  const { pts, h } = box(out);
  assert.ok(Math.abs(h - 10) < 0.5, `height ${h}`);
  const halfAt = (x: number) => Math.max(...pts.filter((p) => Math.abs(p.x - x) < 2).map((p) => Math.abs(p.y)));
  assert.ok(halfAt(3) < 0.6 && halfAt(297) < 0.6, "pointed ends");
  const end = box(brushOutline(kernel, line({ x: 0, y: 0 }, { x: 300, y: 0 }), { kind: "art", art: "taper-end", size: 10 })).pts;
  const at = (x: number) => Math.max(...end.filter((p) => Math.abs(p.x - x) < 2).map((p) => Math.abs(p.y)));
  assert.ok(at(30) > 4.5 && at(297) < 0.5, "round start, pointed end");
});
