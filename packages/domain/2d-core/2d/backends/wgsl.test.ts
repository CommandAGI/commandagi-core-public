// CPU / GPU PARITY, on the only thing a machine without a GPU can honestly prove: the ARITHMETIC.
//
// The WGSL in `wgsl.ts` is a second implementation of the W3C compositing formulas — a compute shader
// cannot call the CPU module. So the shader source and a line-for-line CPU transcription of it live
// side by side, and this checks the transcription against `@commandagi/2d-core/color` across a grid.
// A divergence here is a divergence in the shader, which is the only thing this can catch and the only
// thing worth catching.
//
// What it does NOT prove is that a particular driver executes that arithmetic identically. Nothing run
// headlessly can. That is exactly what `deterministic: false` on the WebGPU backend concedes, and why
// a `determinism: "required"` policy resolves to the reference backend instead.

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { BLEND_MODES, blendChannel, type BlendMode } from "../../color/blend.js";
import { compositeSample } from "../../image/ops.js";
import { createSurface, defaultDescriptor, getSample, setSample, type Sample } from "../../image/surface.js";
import { fillSurface } from "../../image/ops.js";
import { rectOfSize } from "../../image/region.js";
import { DRAFT_POLICY, type RenderRequest } from "../runtime.js";
import {
  BLEND_MODE_INDEX,
  BLEND_WGSL,
  wgslBlendChannel,
  wgslComposite,
} from "./wgsl.js";
import {
  GPU_BLEND_MODES,
  NON_SEPARABLE_MODES,
  WEBGPU_CAPABILITIES,
  compositeOnGpu,
} from "./webgpu.js";

test("every blend mode the shader claims matches the canonical formula, everywhere", () => {
  for (let mode = 0; mode < BLEND_MODE_INDEX.length; mode++) {
    const name = BLEND_MODE_INDEX[mode]! as BlendMode;
    let worst = 0;
    let worstAt = "";
    for (let bi = 0; bi <= 40; bi++) {
      for (let si = 0; si <= 40; si++) {
        const b = bi / 40;
        const s = si / 40;
        const shader = wgslBlendChannel(mode, b, s);
        const canonical = blendChannel(name, b, s);
        const error = Math.abs(shader - canonical);
        if (error > worst) {
          worst = error;
          worstAt = `b=${b.toFixed(3)} s=${s.toFixed(3)} shader=${shader} canonical=${canonical}`;
        }
      }
    }
    assert.ok(worst < 1e-12, `${name}: shader and canonical disagree by ${worst.toExponential(2)} at ${worstAt}`);
  }
});

test("the full source-over composite matches, including the case that catches a wrong one", () => {
  // A multiply layer over TRANSPARENCY must show its own colour, not black. Every compositor that gets
  // the spec's mix-by-backdrop-alpha step wrong fails exactly here and looks fine everywhere else.
  const overTransparent = wgslComposite(1, [0, 0, 0], 0, [0.8, 0.2, 0.4], 1);
  assert.ok(Math.abs(overTransparent.rgb[0] - 0.8) < 1e-12, "multiply over transparency shows the source");

  for (let mode = 0; mode < BLEND_MODE_INDEX.length; mode++) {
    const name = BLEND_MODE_INDEX[mode]! as BlendMode;
    for (const [cb, ab, cs, as] of [
      [[0.2, 0.5, 0.9], 1, [0.7, 0.3, 0.1], 1],
      [[0.2, 0.5, 0.9], 0.4, [0.7, 0.3, 0.1], 0.6],
      [[0, 0, 0], 0, [0.7, 0.3, 0.1], 1],
      [[1, 1, 1], 1, [0, 0, 0], 0.25],
    ] as const) {
      const shader = wgslComposite(mode, cb, ab, cs, as);
      const canonical = compositeSample(name, [...cb] as [number, number, number], ab, [...cs] as [number, number, number], as);
      for (let c = 0; c < 3; c++) {
        assert.ok(
          Math.abs(shader.rgb[c]! - canonical.rgb[c]!) < 1e-12,
          `${name}: channel ${c} shader=${shader.rgb[c]} canonical=${canonical.rgb[c]}`,
        );
      }
      assert.ok(Math.abs(shader.a - canonical.a) < 1e-12, `${name}: alpha`);
    }
  }
});

test("the shader's switch arms still match the index table this test assumes", () => {
  // A reindex in wgsl.ts with no change here would make the tests above compare the wrong pairs and
  // still pass, so the mapping is read out of the source rather than trusted.
  const src = readFileSync(fileURLToPath(new URL("./wgsl.ts", import.meta.url)), "utf8");
  const body = src.slice(src.indexOf("fn blend_channel"), src.indexOf("fn composite"));
  const arms = [...body.matchAll(/case (\d+)u:[\s\S]*?\/\/ ([a-z-]+)/g)].map((m) => [Number(m[1]), m[2]!] as const);
  for (const [index, comment] of arms) {
    const expected = BLEND_MODE_INDEX[index];
    assert.equal(comment, expected, `shader arm ${index} is commented "${comment}" but the table says "${expected}"`);
  }
  assert.ok(arms.length >= 10, `only found ${arms.length} commented arms in the shader`);
});

test("the four NON-SEPARABLE modes are absent from the GPU's declared set, not faked", () => {
  // hue / saturation / color / luminosity need all three channels at once; `blend_channel` is
  // per-channel. A GPU backend that quietly did something plausible for a "color" layer would be the
  // silent substitution this whole substrate exists to prevent.
  assert.deepEqual([...NON_SEPARABLE_MODES], ["hue", "saturation", "color", "luminosity"]);
  for (const m of NON_SEPARABLE_MODES) {
    assert.ok(!WEBGPU_CAPABILITIES.blendModes.includes(m), `${m} must not be declared`);
  }
  assert.equal(GPU_BLEND_MODES.length + NON_SEPARABLE_MODES.length, BLEND_MODES.length);
});

test("WITHOUT a device the whole stack composites on the CPU, identically, and says so", async () => {
  const d = defaultDescriptor(8, 8);
  const red = createSurface(d);
  fillSurface(red, [1, 0, 0, 1]);
  const blue = createSurface(d);
  fillSurface(blue, [0, 0, 1, 1]);

  const request: RenderRequest = {
    region: rectOfSize(8, 8),
    scale: 1,
    target: defaultDescriptor(0, 0),
    policy: DRAFT_POLICY,
  };
  const { surface, report } = await compositeOnGpu(
    [
      { surface: red, mode: "normal", opacity: 1 },
      { surface: blue, mode: "multiply", opacity: 0.5 },
    ],
    request,
    null,
  );

  // The same stack through the canonical CPU path, for comparison.
  const expected = createSurface(d);
  compositeRef(expected, red, "normal", 1);
  compositeRef(expected, blue, "multiply", 0.5);

  const a: Sample = [0, 0, 0, 0];
  const b: Sample = [0, 0, 0, 0];
  getSample(surface, 4, 4, a);
  getSample(expected, 4, 4, b);
  for (let c = 0; c < 4; c++) assert.ok(Math.abs(a[c]! - b[c]!) < 1e-9, `channel ${c}: ${a[c]} vs ${b[c]}`);

  assert.ok(report.degradations.some((x) => x.code === "gpu-unavailable"));
  assert.equal(report.deterministic, false, "a GPU backend never claims determinism");
});

test("a non-separable layer is reported as CPU-bound rather than silently dropped or faked", async () => {
  const d = defaultDescriptor(4, 4);
  const base = createSurface(d);
  fillSurface(base, [0.5, 0.5, 0.5, 1]);
  const tint = createSurface(d);
  fillSurface(tint, [0.9, 0.1, 0.1, 1]);

  const { report } = await compositeOnGpu(
    [
      { surface: base, mode: "normal", opacity: 1 },
      { surface: tint, mode: "color", opacity: 1, id: "tint" },
    ],
    { region: rectOfSize(4, 4), scale: 1, target: defaultDescriptor(0, 0), policy: DRAFT_POLICY },
    null,
  );
  const d0 = report.degradations.find((x) => x.code === "blend-mode-not-gpu");
  assert.ok(d0, JSON.stringify(report.degradations));
  assert.equal(d0!.nodeId, "tint");
});

test("the WGSL is real source, not a placeholder", () => {
  // A shader that never compiled is indistinguishable from one that does, in a repo with no GPU. The
  // least this can assert is that the entry points and bindings the backend dispatches actually exist.
  assert.ok(BLEND_WGSL.includes("@compute @workgroup_size(8, 8)"));
  assert.ok(BLEND_WGSL.includes("fn composite_main"));
  for (let binding = 0; binding <= 3; binding++) {
    assert.ok(BLEND_WGSL.includes(`@binding(${binding})`), `binding ${binding} is declared`);
  }
});

function compositeRef(dst: ReturnType<typeof createSurface>, src: ReturnType<typeof createSurface>, mode: BlendMode, opacity: number): void {
  const s: Sample = [0, 0, 0, 0];
  const b: Sample = [0, 0, 0, 0];
  const { width, height } = dst.descriptor.extent;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      getSample(src, x, y, s);
      getSample(dst, x, y, b);
      const as = s[3] * opacity;
      if (as <= 0) continue;
      const r = compositeSample(mode, [b[0], b[1], b[2]], b[3], [s[0], s[1], s[2]], as);
      setSample(dst, x, y, [r.rgb[0], r.rgb[1], r.rgb[2], r.a]);
    }
}
