// THE VIDEO COMPOSITOR'S SHADER AGAINST THE CANONICAL BLEND FORMULAS.
//
// The compositor blends on the GPU, so it cannot call `blendChannel` from @commandagi/2d-core/color —
// a fragment shader is a second implementation by necessity. What is NOT necessary is for the second
// implementation to be unchecked: a video clip set to "soft light" and a draw layer set to "soft light"
// are the same operation, and until this test existed nothing compared them.
//
// The GLSL is transcribed here line for line and evaluated on the CPU, then compared against the
// canonical module across a grid. The reference is the W3C compositing spec via that module — not the
// shader's own output, which would only assert that the shader does what the shader does.

import assert from "node:assert/strict";
import { test } from "node:test";
import { blendChannel, type BlendMode } from "@commandagi/2d-core/color";

/** `softDodge` from BLEND_FS, transcribed. */
const softDodge = (b: number): number =>
  b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const step = (edge: number, x: number): number => (x < edge ? 0 : 1);

/**
 * `blendCh` from BLEND_FS, transcribed per channel. The mode indices are `BLEND_INDEX` in
 * `ui/engine/compositor.ts`; keeping the numbers here is deliberate, so a reindex there fails here.
 */
function shaderBlend(mode: number, b: number, s: number): number {
  if (mode === 0) return mix(2 * b * s, 1 - 2 * (1 - b) * (1 - s), step(0.5, b)); // overlay
  if (mode === 1) {
    const lo = b - (1 - 2 * s) * b * (1 - b);
    const hi = b + (2 * s - 1) * (softDodge(b) - b);
    return mix(lo, hi, step(0.5, s)); // soft light
  }
  if (mode === 2) return mix(2 * s * b, 1 - 2 * (1 - s) * (1 - b), step(0.5, s)); // hard light
  if (mode === 3) return Math.abs(b - s); // difference
  return b + s - 2 * b * s; // exclusion
}

const MODES: Array<{ index: number; mode: BlendMode }> = [
  { index: 0, mode: "overlay" },
  { index: 1, mode: "soft-light" },
  { index: 2, mode: "hard-light" },
  { index: 3, mode: "difference" },
  { index: 4, mode: "exclusion" },
];

test("every advanced blend the shader implements matches the W3C formula", () => {
  for (const { index, mode } of MODES) {
    let worst = 0;
    let worstAt = "";
    for (let bi = 0; bi <= 32; bi++) {
      for (let si = 0; si <= 32; si++) {
        const b = bi / 32;
        const s = si / 32;
        const shader = shaderBlend(index, b, s);
        const canonical = blendChannel(mode, b, s);
        const error = Math.abs(shader - canonical);
        if (error > worst) {
          worst = error;
          worstAt = `b=${b.toFixed(3)} s=${s.toFixed(3)} shader=${shader.toFixed(6)} canonical=${canonical.toFixed(6)}`;
        }
      }
    }
    // Both sides are float64 here (the GPU runs float32, which is a separate and much smaller error),
    // so an agreement to 1e-9 is the right bar: anything larger is a different formula, not rounding.
    assert.ok(worst < 1e-9, `${mode}: shader and canonical disagree by ${worst.toExponential(2)} at ${worstAt}`);
  }
});

test("the shader's mode indices still match the compositor's ORDER", async () => {
  // A reorder in the compositor with no matching change here would make the test above compare the
  // wrong pairs and still pass, so the mapping itself is asserted rather than assumed. The compositor
  // derives its index from the ORDER of `BACKDROP_BLENDS`, so that order is what this reads.
  const src = await import("node:fs").then((fs) =>
    fs.readFileSync(new URL("./ui/engine/compositor.ts", import.meta.url), "utf8"),
  );
  const block = src.slice(src.indexOf("const BACKDROP_BLENDS"), src.indexOf("] as const satisfies"));
  const order = [...block.matchAll(/"([a-z-]+)"/g)].map((m) => m[1]!);
  assert.deepEqual(
    order,
    MODES.map((m) => m.mode),
    "the compositor's BACKDROP_BLENDS order no longer matches the shader indices this test assumes",
  );
});

test("the blend vocabulary is the W3C one plus exactly one documented extra", async () => {
  const { BLEND_MODES } = await import("./types");
  const { BLEND_MODES: W3C } = await import("@commandagi/2d-core/color");
  const ids = BLEND_MODES.map((b) => b.id);
  for (const m of W3C) assert.ok(ids.includes(m), `${m} is missing from the video blend list`);
  const extras = ids.filter((id) => !(W3C as readonly string[]).includes(id));
  // `add` (linear dodge) is not a W3C blend mode and video genuinely wants it. Anything ELSE appearing
  // here is a private spelling of something that already has a name.
  assert.deepEqual(extras, ["add"]);
});
