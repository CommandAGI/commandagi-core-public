/**
 * What the studio view may spend of a device's GPU: the key light's shadow map, and whether the ambient occlusion
 * runs with its multisampled half-float target. A laptop's integrated GPU shares the computer's memory, and a
 * software renderer (SwiftShader, llvmpipe) draws on the processor: there the view is drawn with a smaller shadow and
 * no occlusion, which is what costs memory and time, and the same parts, lights and tone mapping otherwise.
 *
 * Its one input is what the page can read of the device: the GL renderer's name, the largest texture, the samples a
 * target may have, and `navigator.deviceMemory` (Chrome reports at most 8, in GB). A context that was lost once is
 * held to the small budget from then on: a GPU that dropped the view's context under the full one would drop it again.
 */
export interface GpuDevice {
  /** The unmasked GL renderer (WEBGL_debug_renderer_info), when the browser gives it. */
  renderer?: string | null;
  maxTextureSize: number;
  maxSamples: number;
  /** navigator.deviceMemory (GB), when the browser gives it. */
  deviceMemory?: number;
  /** How many times the view's context was lost on this page. */
  losses?: number;
}

export interface GpuBudget {
  tier: "full" | "small";
  /** Why this tier: what the device said. */
  why: string;
  shadowMapSize: number;
  /**
   * The Matrix's sun shadow (./photorealGround, ./cityLight `cascadeSplits`): its cascades and each one's map side. The
   * full tier's four maps of 2,048 px are the texels (and the memory) of the one 4,096 px map it had; the small tier
   * keeps one map over the whole reach.
   */
  sunCascades: number;
  sunShadowMapSize: number;
  /** The side (px) of the ground's field of the walls' terms at their feet (./cityLight `footTerm`), 2 m a texel. */
  footMapSize: number;
  /**
   * The share of each side of the Matrix's tree pictures the page holds (./treeImpostors): the full tier holds them as
   * baked (about 30 MB of texels a model with its mipmaps), the small tier at half a side, a quarter of the memory.
   */
  treePictureScale: number;
  /** The steps of a ray through a cloud layer (./cloudPass): each samples the cloud and its light. */
  cloudSteps: number;
  occlusion: boolean;
  /** The samples of the occlusion's scene target (0: none). */
  occlusionSamples: number;
}

const SOFTWARE = ["swiftshader", "llvmpipe", "softpipe", "software", "basic render", "microsoft basic"];

export function gpuBudget(d: GpuDevice): GpuBudget {
  const name = (d.renderer ?? "").toLowerCase();
  const small = (why: string): GpuBudget => ({ tier: "small", why, shadowMapSize: 1024, sunCascades: 1, sunShadowMapSize: 2048, footMapSize: 1024, treePictureScale: 0.5, cloudSteps: 16, occlusion: false, occlusionSamples: 0 });
  if ((d.losses ?? 0) > 0) return small(`the view's context was lost ${d.losses} time(s) on this page`);
  if (SOFTWARE.some((s) => name.includes(s))) return small(`a software renderer (${d.renderer})`);
  if (d.deviceMemory !== undefined && d.deviceMemory <= 4) return small(`${d.deviceMemory} GB of device memory`);
  if (d.maxTextureSize < 8192) return small(`textures of at most ${d.maxTextureSize} px`);
  return { tier: "full", why: d.renderer ? `a GPU (${d.renderer})` : "a GPU", shadowMapSize: 2048, sunCascades: 4, sunShadowMapSize: 2048, footMapSize: 2048, treePictureScale: 1, cloudSteps: 72, occlusion: true, occlusionSamples: Math.min(4, d.maxSamples) };
}

/** What the page can read of the device a renderer draws on. */
export function deviceOf(gl: WebGLRenderingContext | WebGL2RenderingContext, losses = 0): GpuDevice {
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  const nav = (globalThis as { navigator?: { deviceMemory?: number } }).navigator;
  return {
    renderer: ext ? (gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) as string) : null,
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
    maxSamples: "MAX_SAMPLES" in gl ? ((gl.getParameter((gl as WebGL2RenderingContext).MAX_SAMPLES) as number) ?? 0) : 0,
    ...(typeof nav?.deviceMemory === "number" ? { deviceMemory: nav.deviceMemory } : {}),
    losses,
  };
}
