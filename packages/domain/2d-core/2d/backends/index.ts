/**
 * @commandagi/2d-core/2d/backends — the implementations, and their declared capabilities.
 *
 * A backend is an IMPLEMENTATION of "turn this scene into that output", never a semantic authority.
 * Every one declares what it can do and returns a report naming what it could not. Selection is
 * policy over those declarations (`BackendRegistry.select`), which is what makes "why did this render
 * on the slow path" a question with an answer.
 */
export {
  referenceBackend,
  renderSceneToSurface,
  renderSceneOnto,
  REFERENCE_CAPABILITIES,
} from "./reference.js";
export {
  canvas2dBackend,
  renderSceneToCanvas,
  canvasCompositeOperation,
  CANVAS2D_CAPABILITIES,
  type Canvas2DContext,
  type Canvas2DBackendOptions,
  type CanvasImageSource,
} from "./canvas2d.js";
export { svgBackend, renderSceneToSvg, pathData, outlineStroke, SVG_CAPABILITIES, type SvgBackendOptions } from "./svg.js";
export { renderScenesToPdf, type PdfResolver, type PdfOptions } from "./pdf.js";
// WEBGPU — surfaces only, deterministic: false, and the four non-separable blend modes deliberately
// absent from its declared set rather than faked per-channel. The WGSL and a line-for-line CPU
// transcription of it live in `./wgsl.ts`, which is how a parity claim is made on a machine with no GPU.
export {
  compositeOnGpu,
  WEBGPU_CAPABILITIES,
  WEBGPU_SHADERS,
  GPU_BLEND_MODES,
  NON_SEPARABLE_MODES,
  type GpuLayer,
  type GpuLike,
} from "./webgpu.js";
export { BLEND_WGSL, BOX_BLUR_WGSL, BLEND_MODE_INDEX, wgslBlendChannel, wgslComposite } from "./wgsl.js";
