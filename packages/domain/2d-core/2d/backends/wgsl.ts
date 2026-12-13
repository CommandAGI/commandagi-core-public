/**
 * THE WGSL KERNELS, and the CPU transcription that proves they are right.
 *
 * A GPU backend is a SECOND IMPLEMENTATION by necessity — a compute shader cannot call the CPU
 * module. What is not necessary is for the second implementation to be unchecked. This file holds
 * both halves side by side:
 *
 *   - the WGSL source the GPU actually runs;
 *   - a line-for-line CPU transcription of the same arithmetic.
 *
 * `wgsl.test.ts` runs the transcription against the canonical CPU implementation across a grid. That
 * is the same technique `app-video/src/blend-parity.test.ts` uses for its GLSL, and it is the only
 * honest way to make a parity claim on a machine with no GPU: the claim is about the ARITHMETIC, and
 * the arithmetic is checkable without silicon.
 *
 * What it does NOT prove is that this machine's driver executes that arithmetic identically. Nothing
 * run headlessly can prove that, which is why the WebGPU backend declares `deterministic: false` and
 * why a `determinism: "required"` policy resolves to the reference backend instead.
 */

/** Straight-alpha source-over with a separable blend, as a WGSL fragment. */
export const BLEND_WGSL = /* wgsl */ `
// One channel of a W3C separable blend. Mode indices match BLEND_MODE_INDEX below; a reindex there
// without a change here is caught by wgsl.test.ts, which reads this source and asserts the mapping.
fn blend_channel(mode: u32, cb: f32, cs: f32) -> f32 {
  switch mode {
    case 0u: { return cs; }                                          // normal
    case 1u: { return cb * cs; }                                     // multiply
    case 2u: { return cb + cs - cb * cs; }                           // screen
    // overlay(cb, cs) == hard-light(cs, cb) — the operands SWAP. Writing it identically to hard-light
    // is the classic error: it agrees everywhere cb == cs and diverges completely elsewhere.
    case 3u: { return select(cs + (2.0 * cb - 1.0) - cs * (2.0 * cb - 1.0),
                             cs * (2.0 * cb), cb <= 0.5); }          // overlay
    case 4u: { return min(cb, cs); }                                 // darken
    case 5u: { return max(cb, cs); }                                 // lighten
    case 6u: {                                                       // color-dodge
      if (cb <= 0.0) { return 0.0; }
      if (cs >= 1.0) { return 1.0; }
      return min(1.0, cb / (1.0 - cs));
    }
    case 7u: {                                                       // color-burn
      if (cb >= 1.0) { return 1.0; }
      if (cs <= 0.0) { return 0.0; }
      return 1.0 - min(1.0, (1.0 - cb) / cs);
    }
    case 8u: { return select(cb + (2.0 * cs - 1.0) - cb * (2.0 * cs - 1.0),
                             cb * (2.0 * cs), cs <= 0.5); }          // hard-light
    case 9u: {                                                       // soft-light
      var d: f32;
      if (cb <= 0.25) { d = ((16.0 * cb - 12.0) * cb + 4.0) * cb; } else { d = sqrt(cb); }
      return select(cb + (2.0 * cs - 1.0) * (d - cb),
                    cb - (1.0 - 2.0 * cs) * cb * (1.0 - cb), cs <= 0.5);
    }
    case 10u: { return abs(cb - cs); }                               // difference
    default: { return cb + cs - 2.0 * cb * cs; }                     // exclusion
  }
}

// The spec's source-over with a blend: mix the blended colour back toward the RAW source by the
// BACKDROP's alpha before compositing. Getting this wrong is why a multiply layer over transparency
// goes black instead of showing its own colour.
fn composite(mode: u32, cb: vec3<f32>, ab: f32, cs: vec3<f32>, as_: f32) -> vec4<f32> {
  var blended = cs;
  if (ab > 0.0 && mode != 0u) {
    blended = vec3<f32>(blend_channel(mode, cb.r, cs.r),
                        blend_channel(mode, cb.g, cs.g),
                        blend_channel(mode, cb.b, cs.b));
  }
  let mixed = (1.0 - ab) * cs + ab * blended;
  let ao = as_ + ab * (1.0 - as_);
  if (ao <= 0.0) { return vec4<f32>(0.0, 0.0, 0.0, 0.0); }
  let rgb = (as_ * mixed + ab * cb * (1.0 - as_)) / ao;
  return vec4<f32>(rgb, min(ao, 1.0));
}

@group(0) @binding(0) var<storage, read>       src : array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> dst : array<vec4<f32>>;
@group(0) @binding(2) var<uniform>             params : vec4<u32>;  // mode, width, height, _
@group(0) @binding(3) var<uniform>             opacity : vec4<f32>; // opacity, _, _, _

@compute @workgroup_size(8, 8)
fn composite_main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let w = params.y;
  let h = params.z;
  if (gid.x >= w || gid.y >= h) { return; }
  let i = gid.y * w + gid.x;
  let s = src[i];
  let b = dst[i];
  let a = s.a * opacity.x;
  if (a <= 0.0) { return; }
  dst[i] = composite(params.x, b.rgb, b.a, s.rgb, a);
}
`;

/** A separable box pass — one leg of the three-pass Gaussian, matching `image/ops.ts`'s decomposition. */
export const BOX_BLUR_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read>       src : array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> dst : array<vec4<f32>>;
@group(0) @binding(2) var<uniform>             params : vec4<u32>;  // width, height, radius, horizontal

@compute @workgroup_size(8, 8)
fn box_main(@builtin(global_invocation_id) gid : vec3<u32>) {
  let w = i32(params.x);
  let h = i32(params.y);
  let r = i32(params.z);
  let horizontal = params.w == 1u;
  let x = i32(gid.x);
  let y = i32(gid.y);
  if (x >= w || y >= h) { return; }

  var sum = vec4<f32>(0.0);
  let window = f32(2 * r + 1);
  for (var k = -r; k <= r; k = k + 1) {
    var sx = x;
    var sy = y;
    if (horizontal) { sx = clamp(x + k, 0, w - 1); } else { sy = clamp(y + k, 0, h - 1); }
    sum = sum + src[sy * w + sx];
  }
  dst[y * w + x] = sum / window;
}
`;

/**
 * Mode indices, shared by the WGSL switch above and the CPU transcription.
 *
 * The order is the W3C list minus the four NON-SEPARABLE modes (hue, saturation, color, luminosity),
 * which need all three channels at once and are therefore not expressible in `blend_channel`. The GPU
 * backend REPORTS them as unsupported rather than approximating — see `webgpu.ts`.
 */
export const BLEND_MODE_INDEX = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
] as const;

export type GpuBlendMode = (typeof BLEND_MODE_INDEX)[number];

const select = (a: number, b: number, cond: boolean): number => (cond ? b : a);

/**
 * The CPU transcription of `blend_channel`, line for line.
 *
 * It exists to be TESTED against `@commandagi/2d-core/color`'s `blendChannel`, not to be used in a
 * render — the canonical one is right there. A divergence here is a divergence in the shader, which
 * is the only thing this can catch and the only thing worth catching.
 */
export function wgslBlendChannel(mode: number, cb: number, cs: number): number {
  switch (mode) {
    case 0:
      return cs;
    case 1:
      return cb * cs;
    case 2:
      return cb + cs - cb * cs;
    case 3:
      // overlay == hard-light with the operands swapped. See the WGSL comment above.
      return select(cs + (2 * cb - 1) - cs * (2 * cb - 1), cs * (2 * cb), cb <= 0.5);
    case 8:
      return select(cb + (2 * cs - 1) - cb * (2 * cs - 1), cb * (2 * cs), cs <= 0.5);
    case 4:
      return Math.min(cb, cs);
    case 5:
      return Math.max(cb, cs);
    case 6:
      if (cb <= 0) return 0;
      if (cs >= 1) return 1;
      return Math.min(1, cb / (1 - cs));
    case 7:
      if (cb >= 1) return 1;
      if (cs <= 0) return 0;
      return 1 - Math.min(1, (1 - cb) / cs);
    case 9: {
      const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
      return select(cb + (2 * cs - 1) * (d - cb), cb - (1 - 2 * cs) * cb * (1 - cb), cs <= 0.5);
    }
    case 10:
      return Math.abs(cb - cs);
    default:
      return cb + cs - 2 * cb * cs;
  }
}

/** The CPU transcription of `composite`. Same purpose as {@link wgslBlendChannel}. */
export function wgslComposite(
  mode: number,
  cb: readonly [number, number, number],
  ab: number,
  cs: readonly [number, number, number],
  as: number,
): { rgb: [number, number, number]; a: number } {
  let blended: [number, number, number] = [cs[0], cs[1], cs[2]];
  if (ab > 0 && mode !== 0) {
    blended = [
      wgslBlendChannel(mode, cb[0], cs[0]),
      wgslBlendChannel(mode, cb[1], cs[1]),
      wgslBlendChannel(mode, cb[2], cs[2]),
    ];
  }
  const mixed: [number, number, number] = [
    (1 - ab) * cs[0] + ab * blended[0],
    (1 - ab) * cs[1] + ab * blended[1],
    (1 - ab) * cs[2] + ab * blended[2],
  ];
  const ao = as + ab * (1 - as);
  if (ao <= 0) return { rgb: [0, 0, 0], a: 0 };
  return {
    rgb: [
      (as * mixed[0] + ab * cb[0] * (1 - as)) / ao,
      (as * mixed[1] + ab * cb[1] * (1 - as)) / ao,
      (as * mixed[2] + ab * cb[2] * (1 - as)) / ao,
    ],
    a: Math.min(ao, 1),
  };
}
