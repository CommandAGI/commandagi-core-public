/**
 * THE WEBGPU BACKEND — the same scene, composited on the GPU.
 *
 * ## What it is for, and what it is not
 *
 * It is for the case a CPU compositor is bad at: a large stack, at interaction rate, where every layer
 * is already a surface. Compositing is embarrassingly parallel and the reference backend does it one
 * pixel at a time in JavaScript.
 *
 * It is NOT a general replacement, and the capability table says so rather than a comment hoping
 * someone reads it:
 *
 *   - `deterministic: false`. Two drivers do not have to produce identical bytes, so a
 *     `determinism: "required"` policy resolves to the reference backend. That is not a hedge — it is
 *     the reason the reference backend exists.
 *   - the four NON-SEPARABLE blend modes (hue, saturation, color, luminosity) are absent from
 *     `blendModes`. They need all three channels at once, `blend_channel` is per-channel, and a GPU
 *     backend that quietly did the wrong thing for a "color" layer would be exactly the silent
 *     substitution this whole substrate exists to prevent. A scene using one is REPORTED and that
 *     layer falls back to the CPU.
 *   - it composites SURFACES. It does not rasterize vector geometry: a `path` or `text` node is
 *     rasterized by whichever backend the caller pairs this with, and that pairing is explicit.
 *
 * ## Why this file is testable on a machine with no GPU
 *
 * The arithmetic lives in `wgsl.ts` — the WGSL source AND a line-for-line CPU transcription of it —
 * and `wgsl.test.ts` checks the transcription against `@commandagi/2d-core/color` across a grid. So
 * the parity claim is about the ARITHMETIC and is provable without silicon. What no headless test can
 * prove is that a particular driver executes it identically; that is what `deterministic: false`
 * concedes.
 */

import { BLEND_MODES, type BlendMode } from "../../color/blend.js";
import { COLOR_SPACES } from "../../color/space.js";
import { scaleRect } from "../../image/region.js";
import {
  createSurface,
  toFloatSamples,
  fromFloatSamples,
  withExtent,
  type Surface2D,
} from "../../image/surface.js";
import { compositeSurface } from "../../image/ops.js";
import {
  emptyReport,
  type BackendCapabilities,
  type Degradation,
  type RenderReport,
  type RenderRequest,
} from "../runtime.js";
import { BLEND_MODE_INDEX, BLEND_WGSL, BOX_BLUR_WGSL, type GpuBlendMode } from "./wgsl.js";

/** The `blendModes` a GPU pass can express. The four non-separable ones are deliberately absent. */
export const GPU_BLEND_MODES: readonly GpuBlendMode[] = BLEND_MODE_INDEX;

export const WEBGPU_CAPABILITIES: BackendCapabilities = {
  id: "commandagi/webgpu",
  version: "1",
  // Surfaces only. Vector rasterization is a different problem and pretending otherwise would make
  // `primitives` a wish rather than a declaration.
  primitives: ["image", "group"],
  blendModes: [...GPU_BLEND_MODES],
  colorSpaces: [...COLOR_SPACES],
  sampleFormats: ["rgba32f", "rgba16f"],
  text: "layout-plan",
  glyphOutlines: false,
  effects: ["blur"],
  maxDimension: 8192,
  tiling: true,
  deterministic: false,
  preservesVector: false,
  preservesEditability: false,
  requires: ["webgpu"],
};

/** The slice of the WebGPU API this backend uses. Typed here so the package needs no DOM lib types. */
export interface GpuLike {
  createShaderModule(descriptor: { code: string }): unknown;
  createBuffer(descriptor: { size: number; usage: number; mappedAtCreation?: boolean }): GpuBufferLike;
  createComputePipeline(descriptor: unknown): unknown;
  createBindGroup(descriptor: unknown): unknown;
  createCommandEncoder(): GpuEncoderLike;
  queue: {
    writeBuffer(buffer: GpuBufferLike, offset: number, data: ArrayBufferView): void;
    submit(buffers: unknown[]): void;
    onSubmittedWorkDone(): Promise<void>;
  };
}
export interface GpuBufferLike {
  mapAsync(mode: number): Promise<void>;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}
export interface GpuEncoderLike {
  beginComputePass(): {
    setPipeline(p: unknown): void;
    setBindGroup(i: number, g: unknown): void;
    dispatchWorkgroups(x: number, y: number, z?: number): void;
    end(): void;
  };
  copyBufferToBuffer(
    src: GpuBufferLike,
    srcOffset: number,
    dst: GpuBufferLike,
    dstOffset: number,
    size: number,
  ): void;
  finish(): unknown;
}

/** One layer of a GPU composite: already-resolved pixels, plus how they land. */
export interface GpuLayer {
  surface: Surface2D;
  mode: BlendMode;
  opacity: number;
  id?: string;
}

export interface GpuCompositeResult {
  surface: Surface2D;
  report: RenderReport;
}

/**
 * Composite a stack of surfaces.
 *
 * `device` absent means no GPU is available, which is the ordinary case in a Worker, a Lambda and this
 * repo's test runner — so the whole stack runs on the CPU and the report says `gpu-unavailable`. That
 * is a fallback in the sense the house rules allow: the SAME semantic operation with a different
 * implementation, reported by name, not a silently different answer.
 */
export async function compositeOnGpu(
  layers: readonly GpuLayer[],
  request: RenderRequest,
  device: GpuLike | null,
): Promise<GpuCompositeResult> {
  const outRect = scaleRect(request.region, request.scale);
  const descriptor = withExtent(
    request.target,
    Math.max(0, outRect.x1 - outRect.x0),
    Math.max(0, outRect.y1 - outRect.y0),
  );
  const report = emptyReport(
    WEBGPU_CAPABILITIES.id,
    WEBGPU_CAPABILITIES.version,
    request,
    `gpu:${layers.length}`,
  );
  report.descriptor = descriptor;
  report.deterministic = false;

  const out = createSurface(descriptor);

  // Which layers this backend can actually take, and which have to go back to the CPU. Decided ONCE,
  // up front, so the report is complete whether or not a GPU turns up.
  const cpuLayers: number[] = [];
  layers.forEach((l, i) => {
    if (!(GPU_BLEND_MODES as readonly string[]).includes(l.mode)) {
      cpuLayers.push(i);
      report.degradations.push({
        code: "blend-mode-not-gpu",
        detail: `"${l.mode}" is non-separable — it needs all three channels at once, which a per-channel GPU pass cannot express. This layer composites on the CPU.`,
        severity: "info",
        nodeId: l.id,
      });
    }
  });

  if (!device) {
    report.degradations.push({
      code: "gpu-unavailable",
      detail: "no WebGPU device; the whole stack composited on the CPU with identical semantics",
      severity: "info",
    });
    for (const l of layers) compositeSurface(out, l.surface, { mode: l.mode, opacity: l.opacity });
    report.timings.totalMs = 0;
    return { surface: out, report };
  }

  const { width, height } = descriptor.extent;
  const count = width * height;
  if (count === 0) return { surface: out, report };

  const module = device.createShaderModule({ code: BLEND_WGSL });
  const pipeline = device.createComputePipeline({
    layout: "auto",
    compute: { module, entryPoint: "composite_main" },
  });

  const STORAGE = 0x80 | 0x8 | 0x4; // STORAGE | COPY_DST | COPY_SRC
  const UNIFORM = 0x40 | 0x8; // UNIFORM | COPY_DST
  const bytes = count * 16;
  const srcBuf = device.createBuffer({ size: bytes, usage: STORAGE });
  const dstBuf = device.createBuffer({ size: bytes, usage: STORAGE });
  const modeBuf = device.createBuffer({ size: 16, usage: UNIFORM });
  const opacityBuf = device.createBuffer({ size: 16, usage: UNIFORM });

  device.queue.writeBuffer(dstBuf, 0, toFloatSamples(out));

  const started = typeof performance !== "undefined" ? performance.now() : Date.now();
  for (let i = 0; i < layers.length; i++) {
    if (cpuLayers.includes(i)) continue;
    const l = layers[i]!;
    device.queue.writeBuffer(srcBuf, 0, toFloatSamples(l.surface));
    device.queue.writeBuffer(
      modeBuf,
      0,
      new Uint32Array([GPU_BLEND_MODES.indexOf(l.mode as GpuBlendMode), width, height, 0]),
    );
    device.queue.writeBuffer(opacityBuf, 0, new Float32Array([l.opacity, 0, 0, 0]));

    const bindGroup = device.createBindGroup({
      layout: (pipeline as { getBindGroupLayout(i: number): unknown }).getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: srcBuf } },
        { binding: 1, resource: { buffer: dstBuf } },
        { binding: 2, resource: { buffer: modeBuf } },
        { binding: 3, resource: { buffer: opacityBuf } },
      ],
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8));
    pass.end();
    device.queue.submit([encoder.finish()]);
  }
  await device.queue.onSubmittedWorkDone();

  // Read back. A caller that composites the GPU surface further should keep it on the device instead;
  // this entry point returns a Surface2D because that is what the rest of the substrate speaks.
  const readback = device.createBuffer({ size: bytes, usage: 0x1 | 0x8 }); // MAP_READ | COPY_DST
  const copy = device.createCommandEncoder();
  copy.copyBufferToBuffer(dstBuf, 0, readback, 0, bytes);
  device.queue.submit([copy.finish()]);
  await readback.mapAsync(0x1);
  fromFloatSamples(out, new Float32Array(readback.getMappedRange().slice(0)));
  readback.unmap();
  for (const b of [srcBuf, dstBuf, modeBuf, opacityBuf, readback]) b.destroy();

  // The layers the GPU could not take, in their original ORDER relative to the rest. Compositing them
  // after the fact changes the result when they are not on top — so this is reported as an
  // approximation rather than presented as equivalent.
  if (cpuLayers.length) {
    const misordered = cpuLayers.some((i) => i !== layers.length - 1 - cpuLayers.indexOf(i));
    for (const i of cpuLayers) {
      const l = layers[i]!;
      compositeSurface(out, l.surface, { mode: l.mode, opacity: l.opacity });
    }
    if (misordered) {
      report.degradations.push({
        code: "layer-order-approximated",
        detail: `${cpuLayers.length} CPU-only layer(s) were composited after the GPU pass rather than in place; with a non-separable blend below other layers this differs from the reference`,
        severity: "approximation",
      });
    }
  }

  report.timings.totalMs = (typeof performance !== "undefined" ? performance.now() : Date.now()) - started;
  report.timings.compositeMs = report.timings.totalMs;
  return { surface: out, report };
}

/** The WGSL a caller can hand to its own pipeline — exported so the shader is inspectable, and tested. */
export const WEBGPU_SHADERS = { composite: BLEND_WGSL, boxBlur: BOX_BLUR_WGSL };

/** Every blend mode the substrate has, minus the ones this backend refuses to fake. */
export const NON_SEPARABLE_MODES: readonly BlendMode[] = BLEND_MODES.filter(
  (m) => !(GPU_BLEND_MODES as readonly string[]).includes(m),
);

export type { Degradation };
