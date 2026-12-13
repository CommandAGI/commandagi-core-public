/**
 * The **creative generative-model registry** — the sibling of the Model Fabric (`models.ts` /
 * `plumbing.ts`) for *media generators*: image / video / 3D / audio / perception models exposed as
 * **nodes in the creative op-graph** and as **"Generate" entry points in every editor**.
 *
 * A `GenModel` is pure DATA: a modality signature, a declarative input schema, a provider + endpoint,
 * and a static param/field mapping. Running one is one generic dispatch (`deployments/platform/cloudflare/api-worker/src/genmodels.ts`
 * → the shared serverless runners `runFal`/…): resolve the spec, build the provider request from the
 * declared inputs, extract the output asset, store it, drop the result in as the right node kind.
 *
 * Adding a model = adding a row here — never new plumbing. This is the same move the Fabric makes for
 * minds/transducers (properties + a planner, not a role table). See docs/architecture/agents/GENERATIVE_MODELS.md
 * for the full catalog and rationale.
 */
import type { ModelModality } from "./scalars.js";

/** Coarse grouping used to organize the editor "Generate" menu and the node palette. */
export type GenCategory = "3d" | "image" | "video" | "audio" | "perception";

/** Canonical task keys — one per "kind of generation". A task can be served by several `GenModel`s. */
export type GenTask =
  // 3D
  | "image_to_splat"
  | "mesh_to_splat"
  | "image_to_3d"
  | "text_to_3d"
  | "texture_mesh"
  | "remesh"
  | "pbr_material"
  | "nerf_reconstruct"
  | "scene_generate"
  | "auto_rig"
  | "motion_generate"
  // Image
  | "text_to_image"
  | "image_edit"
  | "upscale"
  | "bg_remove"
  | "relight"
  | "sketch_to_image"
  | "restore"
  // Video
  | "text_to_video"
  | "image_to_video"
  | "keyframe_video"
  | "video_edit"
  | "video_upscale"
  | "lipsync"
  | "talking_head"
  // Perception / maps
  | "depth"
  | "normal_map"
  | "segment"
  | "caption"
  | "pose"
  | "matte"
  | "ocr"
  // Audio
  | "text_to_music"
  | "text_to_sfx"
  | "video_to_audio"
  | "text_to_speech"
  | "speech_to_text";

/** Where a model runs. `fal`/`replicate`/`dashscope`/`openai` = serverless providers; `app` = the
 *  heavy self-host vm `app_run` path; `pipeline` = a composition of other registered models run in
 *  order (each stage's output feeds the next stage's primary input) — this is how a multi-stage task
 *  like text→3D (text→image → image→3D) is expressed uniformly, with no per-task special case. */
export type GenProvider = "fal" | "replicate" | "dashscope" | "openai" | "app" | "pipeline";

/** The op-graph node kind a model's output becomes when dropped into an editor. */
export type GenOutputKind =
  | "gaussianSplat"
  | "meshBody"
  | "pointCloud"
  | "image"
  | "video"
  | "audio"
  | "map" // an image tagged with a perception map type (depth/normal/segment)
  | "text";

/** Kind of a declared input control. `image`/`mesh`/`video`/`audio` carry a URL or base64 data URI.
 *  `meshRender` is filled by the editor capturing the current 3D view / selected body to an image —
 *  the mechanism behind "model → X" tasks that ride an image-input model. */
export type GenInputType =
  | "prompt"
  | "image"
  | "meshRender"
  | "mesh"
  | "video"
  | "audio"
  | "enum"
  | "number"
  | "toggle"
  | "seed";

/** One declarative input. The worker maps `{ [providerField ?? key]: value }` into the request body. */
export interface GenInput {
  key: string;
  label: string;
  type: GenInputType;
  required?: boolean;
  /** The provider request-body key this input fills (defaults to `key`). */
  providerField?: string;
  /** enum options. */
  options?: { value: string; label: string }[];
  default?: string | number | boolean;
  /** number control bounds. */
  min?: number;
  max?: number;
  step?: number;
  help?: string;
}

/** A single generative model — pure, serializable data. */
export interface GenModel {
  id: string;
  label: string;
  /** Compact label for dense menus. */
  short?: string;
  task: GenTask;
  category: GenCategory;
  desc: string;
  /** Fabric modality signature — lets a gen model resolve as (or compose with) a transducer. */
  inModalities: ModelModality[];
  outModalities: ModelModality[];
  provider: GenProvider;
  /** fal slug / replicate `owner/slug` / dashscope model / vm app id / "" for `pipeline`. */
  endpoint: string;
  /** Env var that overrides `endpoint` (so a churned slug is bumped without a deploy). */
  endpointEnv?: string;
  /** `provider:"pipeline"` only — the ordered stage model ids. Stage 0 receives this model's inputs;
   *  each later stage receives the previous stage's output asset as its primary image/mesh input. */
  pipeline?: string[];
  /** Constant provider params merged into every request (e.g. `{ num_images: 1 }`). */
  params?: Record<string, unknown>;
  inputs: GenInput[];
  output: GenOutputKind;
  /** For a perception `map` output, which map kind it is. */
  mapKind?: "depth" | "normal" | "segment";
  /** fal asset-extraction preference (which asset wins when a result carries several). */
  prefer?: "mesh" | "image" | "splat" | "any";
  openWeights: boolean;
  /** License permits commercial use. Gate a `false` behind a warning / self-host. */
  commercialOk: boolean;
  defaultForTask?: boolean;
  /** `vm` = the heavy self-host `app_run` tier; default `serverless`. */
  minTier?: "serverless" | "vm";
  /** lucide-react icon key for the menu (falls back to a per-category default). */
  icon?: string;
}

/** Task metadata — drives menu grouping, labels, and which editors surface a task. */
export interface GenTaskMeta {
  task: GenTask;
  label: string;
  category: GenCategory;
  output: GenOutputKind;
  icon: string;
  /** One line for tooltips / the palette. */
  blurb: string;
}

export const GEN_TASKS: readonly GenTaskMeta[] = [
  // 3D
  {
    task: "image_to_splat",
    label: "Image → Gaussian Splat",
    category: "3d",
    output: "gaussianSplat",
    icon: "Sparkles",
    blurb: "Turn a photo into a 3D Gaussian splat.",
  },
  {
    task: "mesh_to_splat",
    label: "Model → Gaussian Splat",
    category: "3d",
    output: "gaussianSplat",
    icon: "Boxes",
    blurb: "Convert the current model into a Gaussian splat.",
  },
  {
    task: "image_to_3d",
    label: "Image → 3D Model",
    category: "3d",
    output: "meshBody",
    icon: "Box",
    blurb: "Reconstruct a textured mesh from a photo.",
  },
  {
    task: "text_to_3d",
    label: "Text → 3D Model",
    category: "3d",
    output: "meshBody",
    icon: "Wand2",
    blurb: "Generate a mesh from a text prompt.",
  },
  {
    task: "texture_mesh",
    label: "Texture Model",
    category: "3d",
    output: "meshBody",
    icon: "Paintbrush",
    blurb: "Paint a textured/PBR surface onto a mesh from a prompt.",
  },
  {
    task: "remesh",
    label: "Retopologize",
    category: "3d",
    output: "meshBody",
    icon: "Grid3x3",
    blurb: "Clean, quad-remesh a model.",
  },
  {
    task: "pbr_material",
    label: "Generate Material",
    category: "3d",
    output: "map",
    icon: "Layers",
    blurb: "Text/image → tileable PBR material maps.",
  },
  {
    task: "nerf_reconstruct",
    label: "Capture → Splat/NeRF",
    category: "3d",
    output: "gaussianSplat",
    icon: "ScanLine",
    blurb: "Multi-image / video capture → radiance field.",
  },
  {
    task: "scene_generate",
    label: "Generate 3D Scene",
    category: "3d",
    output: "meshBody",
    icon: "Mountain",
    blurb: "Text/image → a 3D world/scene.",
  },
  {
    task: "auto_rig",
    label: "Auto-Rig",
    category: "3d",
    output: "meshBody",
    icon: "Bone",
    blurb: "Add a skeleton + skinning to a mesh.",
  },
  {
    task: "motion_generate",
    label: "Generate Motion",
    category: "3d",
    output: "meshBody",
    icon: "PersonStanding",
    blurb: "Text/video → skeletal animation.",
  },
  // Image
  {
    task: "text_to_image",
    label: "Text → Image",
    category: "image",
    output: "image",
    icon: "Image",
    blurb: "Generate an image from a prompt.",
  },
  {
    task: "image_edit",
    label: "Edit Image",
    category: "image",
    output: "image",
    icon: "Pencil",
    blurb: "Instruction-edit / inpaint / outpaint an image.",
  },
  {
    task: "upscale",
    label: "Upscale Image",
    category: "image",
    output: "image",
    icon: "Maximize2",
    blurb: "Super-resolution / detail enhance.",
  },
  {
    task: "bg_remove",
    label: "Remove Background",
    category: "image",
    output: "image",
    icon: "Scissors",
    blurb: "Cut out the subject.",
  },
  {
    task: "relight",
    label: "Relight Image",
    category: "image",
    output: "image",
    icon: "Sun",
    blurb: "Change the lighting of an image.",
  },
  {
    task: "sketch_to_image",
    label: "Sketch → Image",
    category: "image",
    output: "image",
    icon: "PenTool",
    blurb: "ControlNet: turn a sketch/edge/depth map into an image.",
  },
  {
    task: "restore",
    label: "Restore Image",
    category: "image",
    output: "image",
    icon: "Wrench",
    blurb: "Face restore / colorize / de-noise.",
  },
  // Video
  {
    task: "text_to_video",
    label: "Text → Video",
    category: "video",
    output: "video",
    icon: "Clapperboard",
    blurb: "Generate a video clip from a prompt.",
  },
  {
    task: "image_to_video",
    label: "Image → Video",
    category: "video",
    output: "video",
    icon: "Film",
    blurb: "Animate a still image into a clip.",
  },
  {
    task: "keyframe_video",
    label: "Keyframe → Video",
    category: "video",
    output: "video",
    icon: "Frame",
    blurb: "Interpolate a video between start & end frames.",
  },
  {
    task: "video_edit",
    label: "Edit Video",
    category: "video",
    output: "video",
    icon: "Scissors",
    blurb: "Restyle / motion-transfer a video.",
  },
  {
    task: "video_upscale",
    label: "Upscale Video",
    category: "video",
    output: "video",
    icon: "Maximize2",
    blurb: "Super-resolution / interpolation for video.",
  },
  {
    task: "lipsync",
    label: "Lip-Sync",
    category: "video",
    output: "video",
    icon: "Mic",
    blurb: "Sync a face's lips to an audio track.",
  },
  {
    task: "talking_head",
    label: "Talking Avatar",
    category: "video",
    output: "video",
    icon: "UserRound",
    blurb: "Image + audio → a talking-head video.",
  },
  // Perception
  {
    task: "depth",
    label: "Depth Map",
    category: "perception",
    output: "map",
    icon: "Layers",
    blurb: "Estimate a depth map from an image.",
  },
  {
    task: "normal_map",
    label: "Normal Map",
    category: "perception",
    output: "map",
    icon: "Compass",
    blurb: "Estimate a surface-normal map.",
  },
  {
    task: "segment",
    label: "Segment",
    category: "perception",
    output: "map",
    icon: "SquareDashed",
    blurb: "Segment objects (SAM / text-referred).",
  },
  {
    task: "caption",
    label: "Caption / Describe",
    category: "perception",
    output: "text",
    icon: "MessageSquare",
    blurb: "Describe or answer questions about an image.",
  },
  {
    task: "pose",
    label: "Pose",
    category: "perception",
    output: "map",
    icon: "PersonStanding",
    blurb: "Estimate body/hand keypoints.",
  },
  {
    task: "matte",
    label: "Matte",
    category: "perception",
    output: "map",
    icon: "Scissors",
    blurb: "Alpha matte a subject.",
  },
  {
    task: "ocr",
    label: "OCR",
    category: "perception",
    output: "text",
    icon: "Type",
    blurb: "Read text from an image.",
  },
  // Audio
  {
    task: "text_to_music",
    label: "Text → Music",
    category: "audio",
    output: "audio",
    icon: "Music",
    blurb: "Generate music from a prompt.",
  },
  {
    task: "text_to_sfx",
    label: "Text → Sound FX",
    category: "audio",
    output: "audio",
    icon: "Volume2",
    blurb: "Generate a sound effect from a prompt.",
  },
  {
    task: "video_to_audio",
    label: "Video → Foley",
    category: "audio",
    output: "audio",
    icon: "AudioLines",
    blurb: "Generate synced audio/foley for a video.",
  },
  {
    task: "text_to_speech",
    label: "Text → Speech",
    category: "audio",
    output: "audio",
    icon: "Mic",
    blurb: "Synthesize speech from text.",
  },
  {
    task: "speech_to_text",
    label: "Speech → Text",
    category: "audio",
    output: "text",
    icon: "Captions",
    blurb: "Transcribe audio to text.",
  },
] as const;

// ── Reusable input fragments ───────────────────────────────────────────────────────────────────
const PROMPT: GenInput = {
  key: "prompt",
  label: "Prompt",
  type: "prompt",
  required: true,
  help: "Describe what to generate.",
};
const PROMPT_OPT: GenInput = {
  key: "prompt",
  label: "Prompt",
  type: "prompt",
  providerField: "prompt",
  help: "Describe the edit / result.",
};
const IMAGE_URL: GenInput = {
  key: "image_url",
  label: "Image",
  type: "image",
  required: true,
  providerField: "image_url",
};
const SEED: GenInput = {
  key: "seed",
  label: "Seed",
  type: "seed",
  providerField: "seed",
  help: "Fix for reproducibility (blank = random).",
};
const IMG_SQUARE: GenInput = {
  key: "image_size",
  label: "Size",
  type: "enum",
  providerField: "image_size",
  default: "square_hd",
  options: [
    { value: "square_hd", label: "Square HD" },
    { value: "portrait_16_9", label: "Portrait" },
    { value: "landscape_16_9", label: "Landscape" },
  ],
};

/**
 * The registry. FIRST CUT = the 3D tranche (image→splat, model→splat, image→3D, text→3D) plus the
 * text→image seed rows; the rest of the catalog (docs/architecture/agents/GENERATIVE_MODELS.md) lands as more rows.
 * fal slugs are env-overridable via `endpointEnv`.
 */
export const GEN_MODELS: readonly GenModel[] = [
  // ── 3D · image → Gaussian splat ────────────────────────────────────────────────
  {
    id: "image-to-splat.trellis",
    label: "Image → Gaussian Splat (TRELLIS)",
    short: "TRELLIS",
    task: "image_to_splat",
    category: "3d",
    desc: "Microsoft TRELLIS: one image → a 3D Gaussian splat (.ply). MIT, commercial-OK.",
    inModalities: ["image"],
    outModalities: ["gsplat"],
    provider: "fal",
    endpoint: "fal-ai/trellis",
    endpointEnv: "GEN3D_TRELLIS_MODEL",
    inputs: [
      {
        key: "image_url",
        label: "Image",
        type: "image",
        required: true,
        providerField: "image_url",
      },
      SEED,
    ],
    output: "gaussianSplat",
    prefer: "splat",
    openWeights: true,
    commercialOk: true,
    defaultForTask: true,
    icon: "Sparkles",
  },
  {
    id: "image-to-splat.triposplat",
    label: "Image → Gaussian Splat (TripoSplat)",
    short: "TripoSplat",
    task: "image_to_splat",
    category: "3d",
    desc: "Tripo TripoSplat: single image → Gaussian splats directly. Closed / API.",
    inModalities: ["image"],
    outModalities: ["gsplat"],
    provider: "fal",
    endpoint: "tripo3d/triposplat",
    inputs: [
      {
        key: "image_url",
        label: "Image",
        type: "image",
        required: true,
        providerField: "image_url",
      },
    ],
    output: "gaussianSplat",
    prefer: "splat",
    openWeights: false,
    commercialOk: true,
    icon: "Sparkles",
  },

  // ── 3D · model → Gaussian splat (v1: capture the current view, then image→splat) ───────────────
  {
    id: "mesh-to-splat.trellis",
    label: "Model → Gaussian Splat (TRELLIS)",
    short: "Model → Splat",
    task: "mesh_to_splat",
    category: "3d",
    desc: "Render the current model to a view, then TRELLIS reconstructs a Gaussian splat from it. (A true mesh-preserving mesh→splat, e.g. Mesh2Splat, is the self-host follow-up.)",
    inModalities: ["mesh"],
    outModalities: ["gsplat"],
    provider: "fal",
    endpoint: "fal-ai/trellis",
    endpointEnv: "GEN3D_TRELLIS_MODEL",
    inputs: [
      {
        key: "image_url",
        label: "Model view",
        type: "meshRender",
        required: true,
        providerField: "image_url",
        help: "Captured from the current 3D viewport.",
      },
      SEED,
    ],
    output: "gaussianSplat",
    prefer: "splat",
    openWeights: true,
    commercialOk: true,
    defaultForTask: true,
    icon: "Boxes",
  },

  // ── 3D · image → mesh ──────────────────────────────────────────────────────────
  {
    id: "image-to-3d.trellis",
    label: "Image → 3D Model (TRELLIS)",
    short: "TRELLIS",
    task: "image_to_3d",
    category: "3d",
    desc: "TRELLIS mesh decoder: one image → a textured GLB. MIT.",
    inModalities: ["image"],
    outModalities: ["mesh"],
    provider: "fal",
    endpoint: "fal-ai/trellis",
    endpointEnv: "GEN3D_TRELLIS_MODEL",
    inputs: [
      {
        key: "image_url",
        label: "Image",
        type: "image",
        required: true,
        providerField: "image_url",
      },
      SEED,
    ],
    output: "meshBody",
    prefer: "mesh",
    openWeights: true,
    commercialOk: true,
    defaultForTask: true,
    icon: "Box",
  },
  {
    id: "image-to-3d.hunyuan",
    label: "Image → 3D Model (Hunyuan3D 2)",
    short: "Hunyuan3D",
    task: "image_to_3d",
    category: "3d",
    desc: "Tencent Hunyuan3D 2 — higher-fidelity image→mesh. Open weights.",
    inModalities: ["image"],
    outModalities: ["mesh"],
    provider: "fal",
    endpoint: "fal-ai/hunyuan3d/v2",
    endpointEnv: "GEN3D_HUNYUAN_MODEL",
    inputs: [
      {
        key: "input_image_url",
        label: "Image",
        type: "image",
        required: true,
        providerField: "input_image_url",
      },
      SEED,
    ],
    output: "meshBody",
    prefer: "mesh",
    openWeights: true,
    commercialOk: true,
    icon: "Box",
  },
  {
    id: "image-to-3d.triposr",
    label: "Image → 3D Model (TripoSR)",
    short: "TripoSR",
    task: "image_to_3d",
    category: "3d",
    desc: "TripoSR — fast single-image → mesh. Open weights.",
    inModalities: ["image"],
    outModalities: ["mesh"],
    provider: "fal",
    endpoint: "fal-ai/triposr",
    endpointEnv: "GEN3D_TRIPOSR_MODEL",
    inputs: [IMAGE_URL, SEED],
    output: "meshBody",
    prefer: "mesh",
    openWeights: true,
    commercialOk: true,
    icon: "Box",
  },

  // ── 3D · text → mesh (uniform `pipeline`: text→image → image→3D; NO 3D-special provider). Quality =
  //    which reconstructor stage, i.e. plain model selection, exactly like every other task. ──────────
  {
    id: "text-to-3d.balanced",
    label: "Text → 3D Model (Balanced)",
    short: "Text → 3D",
    task: "text_to_3d",
    category: "3d",
    desc: "Render the prompt to an image (FLUX), then reconstruct a mesh with TRELLIS. Balanced quality.",
    inModalities: ["english"],
    outModalities: ["mesh"],
    provider: "pipeline",
    endpoint: "",
    pipeline: ["text-to-image.flux-schnell", "image-to-3d.trellis"],
    inputs: [PROMPT, SEED],
    output: "meshBody",
    prefer: "mesh",
    openWeights: true,
    commercialOk: true,
    defaultForTask: true,
    icon: "Wand2",
  },
  {
    id: "text-to-3d.fast",
    label: "Text → 3D Model (Fast)",
    short: "Fast",
    task: "text_to_3d",
    category: "3d",
    desc: "FLUX → TripoSR. Fastest, lower fidelity.",
    inModalities: ["english"],
    outModalities: ["mesh"],
    provider: "pipeline",
    endpoint: "",
    pipeline: ["text-to-image.flux-schnell", "image-to-3d.triposr"],
    inputs: [PROMPT, SEED],
    output: "meshBody",
    prefer: "mesh",
    openWeights: true,
    commercialOk: true,
    icon: "Wand2",
  },
  {
    id: "text-to-3d.high",
    label: "Text → 3D Model (High)",
    short: "High",
    task: "text_to_3d",
    category: "3d",
    desc: "FLUX → Hunyuan3D 2. Highest fidelity, slowest.",
    inModalities: ["english"],
    outModalities: ["mesh"],
    provider: "pipeline",
    endpoint: "",
    pipeline: ["text-to-image.flux-schnell", "image-to-3d.hunyuan"],
    inputs: [PROMPT, SEED],
    output: "meshBody",
    prefer: "mesh",
    openWeights: true,
    commercialOk: true,
    icon: "Wand2",
  },

  // ── 3D · mesh → mesh (texture / retopo — a mesh input, wireable from a 3D mesh feature) ─────────
  {
    id: "texture-mesh.meshy",
    label: "Texture Model (Meshy)",
    short: "Texture",
    task: "texture_mesh",
    category: "3d",
    desc: "Meshy — paint a textured / PBR surface onto a mesh from a text prompt. Closed / API.",
    inModalities: ["mesh", "english"],
    outModalities: ["mesh"],
    provider: "fal",
    endpoint: "fal-ai/meshy/v5/texture",
    inputs: [
      {
        key: "model_url",
        label: "Model",
        type: "mesh",
        required: true,
        providerField: "model_url",
      },
      { ...PROMPT, required: true },
      SEED,
    ],
    output: "meshBody",
    prefer: "mesh",
    openWeights: false,
    commercialOk: true,
    defaultForTask: true,
    icon: "Paintbrush",
  },
  {
    id: "remesh.meshy",
    label: "Retopologize (Meshy)",
    short: "Remesh",
    task: "remesh",
    category: "3d",
    desc: "Meshy — clean, quad-remesh a model. Closed / API.",
    inModalities: ["mesh"],
    outModalities: ["mesh"],
    provider: "fal",
    endpoint: "fal-ai/meshy/v5/remesh",
    inputs: [
      {
        key: "model_url",
        label: "Model",
        type: "mesh",
        required: true,
        providerField: "model_url",
      },
    ],
    output: "meshBody",
    prefer: "mesh",
    openWeights: false,
    commercialOk: true,
    defaultForTask: true,
    icon: "Grid3x3",
  },

  // ── Image · text → image (seed rows — reachable from graph nodes / image editors) ───────────────
  {
    id: "text-to-image.flux-schnell",
    label: "Text → Image (FLUX schnell)",
    short: "FLUX schnell",
    task: "text_to_image",
    category: "image",
    desc: "Black Forest Labs FLUX.1 [schnell] — fast text→image. Apache.",
    inModalities: ["english"],
    outModalities: ["image"],
    provider: "fal",
    endpoint: "fal-ai/flux/schnell",
    endpointEnv: "GEN3D_TEXT2IMG_MODEL",
    params: { num_images: 1 },
    inputs: [PROMPT, IMG_SQUARE, SEED],
    output: "image",
    prefer: "image",
    openWeights: true,
    commercialOk: true,
    defaultForTask: true,
    icon: "Image",
  },
  {
    id: "text-to-image.flux-dev",
    label: "Text → Image (FLUX dev)",
    short: "FLUX dev",
    task: "text_to_image",
    category: "image",
    desc: "FLUX.1 [dev] — higher-quality text→image. Non-commercial license.",
    inModalities: ["english"],
    outModalities: ["image"],
    provider: "fal",
    endpoint: "fal-ai/flux/dev",
    params: { num_images: 1 },
    inputs: [PROMPT, IMG_SQUARE, SEED],
    output: "image",
    prefer: "image",
    openWeights: true,
    commercialOk: false,
    icon: "Image",
  },
  {
    id: "text-to-image.qwen",
    label: "Text → Image (Qwen-Image)",
    short: "Qwen-Image",
    task: "text_to_image",
    category: "image",
    desc: "Alibaba Qwen-Image — strong text rendering. Open weights.",
    inModalities: ["english"],
    outModalities: ["image"],
    provider: "fal",
    endpoint: "fal-ai/qwen-image",
    params: { num_images: 1 },
    inputs: [PROMPT, SEED],
    output: "image",
    prefer: "image",
    openWeights: true,
    commercialOk: true,
    icon: "Image",
  },
  {
    id: "text-to-image.gpt-image",
    label: "Text → Image (GPT Image)",
    short: "GPT Image",
    task: "text_to_image",
    category: "image",
    desc: "OpenAI gpt-image-1 — strong instruction-following + text. Closed / API.",
    inModalities: ["english"],
    outModalities: ["image"],
    provider: "openai",
    endpoint: "gpt-image-1",
    params: { size: "1024x1024" },
    inputs: [PROMPT],
    output: "image",
    prefer: "image",
    openWeights: false,
    commercialOk: true,
    icon: "Image",
  },
  {
    id: "text-to-image.ideogram",
    label: "Text → Image (Ideogram v3)",
    short: "Ideogram v3",
    task: "text_to_image",
    category: "image",
    desc: "Ideogram v3 — best-in-class typography/text in images. Closed / API.",
    inModalities: ["english"],
    outModalities: ["image"],
    provider: "fal",
    endpoint: "fal-ai/ideogram/v3",
    inputs: [PROMPT, SEED],
    output: "image",
    prefer: "image",
    openWeights: false,
    commercialOk: true,
    icon: "Image",
  },
  {
    id: "text-to-image.recraft",
    label: "Text → Image (Recraft V3)",
    short: "Recraft V3",
    task: "text_to_image",
    category: "image",
    desc: "Recraft V3 — brand/vector/SVG-capable design generation. Closed / API.",
    inModalities: ["english"],
    outModalities: ["image"],
    provider: "fal",
    endpoint: "fal-ai/recraft/v3/text-to-image",
    inputs: [PROMPT],
    output: "image",
    prefer: "image",
    openWeights: false,
    commercialOk: true,
    icon: "Image",
  },

  // ── Image · instruction edit (prompt + image → image) ──────────────────────────
  {
    id: "image-edit.flux-kontext",
    label: "Edit Image (FLUX Kontext)",
    short: "FLUX Kontext",
    task: "image_edit",
    category: "image",
    desc: "FLUX.1 Kontext [dev] — instruction edit / inpaint / restyle by prompt. Non-commercial license.",
    inModalities: ["image", "english"],
    outModalities: ["image"],
    provider: "fal",
    endpoint: "fal-ai/flux-kontext/dev",
    inputs: [IMAGE_URL, { ...PROMPT, required: true }, SEED],
    output: "image",
    prefer: "image",
    openWeights: true,
    commercialOk: false,
    defaultForTask: true,
    icon: "Pencil",
  },
  {
    id: "image-edit.qwen",
    label: "Edit Image (Qwen-Image-Edit)",
    short: "Qwen-Edit",
    task: "image_edit",
    category: "image",
    desc: "Qwen-Image-Edit — instruction edit by prompt. Open weights.",
    inModalities: ["image", "english"],
    outModalities: ["image"],
    provider: "fal",
    endpoint: "fal-ai/qwen-image-edit",
    inputs: [IMAGE_URL, { ...PROMPT, required: true }, SEED],
    output: "image",
    prefer: "image",
    openWeights: true,
    commercialOk: true,
    icon: "Pencil",
  },

  // ── Image · upscale / clean-up ─────────────────────────────────────────────────
  {
    id: "upscale.clarity",
    label: "Upscale Image (Clarity)",
    short: "Clarity",
    task: "upscale",
    category: "image",
    desc: "Clarity Upscaler — Magnific-style creative super-resolution. Open weights.",
    inModalities: ["image"],
    outModalities: ["image"],
    provider: "fal",
    endpoint: "fal-ai/clarity-upscaler",
    inputs: [IMAGE_URL, PROMPT_OPT],
    output: "image",
    prefer: "image",
    openWeights: true,
    commercialOk: true,
    defaultForTask: true,
    icon: "Maximize2",
  },
  {
    id: "upscale.aura-sr",
    label: "Upscale Image (Aura-SR)",
    short: "Aura-SR",
    task: "upscale",
    category: "image",
    desc: "Aura-SR — fast GAN 4× super-resolution. Open weights.",
    inModalities: ["image"],
    outModalities: ["image"],
    provider: "fal",
    endpoint: "fal-ai/aura-sr",
    inputs: [IMAGE_URL],
    output: "image",
    prefer: "image",
    openWeights: true,
    commercialOk: true,
    icon: "Maximize2",
  },
  {
    id: "bg-remove.birefnet",
    label: "Remove Background (BiRefNet)",
    short: "BiRefNet",
    task: "bg_remove",
    category: "image",
    desc: "BiRefNet — high-accuracy subject cutout. MIT, commercial-OK.",
    inModalities: ["image"],
    outModalities: ["image"],
    provider: "fal",
    endpoint: "fal-ai/birefnet",
    inputs: [IMAGE_URL],
    output: "image",
    prefer: "image",
    openWeights: true,
    commercialOk: true,
    defaultForTask: true,
    icon: "Scissors",
  },

  // ── Perception · maps ──────────────────────────────────────────────────────────
  {
    id: "depth.depth-anything-v2",
    label: "Depth Map (Depth Anything V2)",
    short: "Depth Anything",
    task: "depth",
    category: "perception",
    desc: "Depth Anything V2 — monocular depth estimation. (Large weights CC-BY-NC.)",
    inModalities: ["image"],
    outModalities: ["depth"],
    provider: "fal",
    endpoint: "fal-ai/image-preprocessors/depth-anything/v2",
    inputs: [IMAGE_URL],
    output: "map",
    mapKind: "depth",
    prefer: "image",
    openWeights: true,
    commercialOk: false,
    defaultForTask: true,
    icon: "Layers",
  },

  // ── Video · image → video ──────────────────────────────────────────────────────
  {
    id: "image-to-video.kling",
    label: "Image → Video (Kling v2)",
    short: "Kling v2",
    task: "image_to_video",
    category: "video",
    desc: "Kling 2 master — animate a still image into a clip. Closed / API.",
    inModalities: ["image", "english"],
    outModalities: ["video"],
    provider: "fal",
    endpoint: "fal-ai/kling-video/v2/master/image-to-video",
    inputs: [IMAGE_URL, PROMPT_OPT],
    output: "video",
    prefer: "any",
    openWeights: false,
    commercialOk: true,
    defaultForTask: true,
    icon: "Film",
  },

  // ── Audio · text → music ───────────────────────────────────────────────────────
  {
    id: "text-to-music.ace-step",
    label: "Text → Music (ACE-Step)",
    short: "ACE-Step",
    task: "text_to_music",
    category: "audio",
    desc: "ACE-Step — fast open full-song generation from a prompt. Open weights.",
    inModalities: ["english"],
    outModalities: ["audio"],
    provider: "fal",
    endpoint: "fal-ai/ace-step",
    inputs: [PROMPT],
    output: "audio",
    prefer: "any",
    openWeights: true,
    commercialOk: true,
    defaultForTask: true,
    icon: "Music",
  },
  {
    id: "text-to-music.stable-audio",
    label: "Text → Music (Stable Audio)",
    short: "Stable Audio",
    task: "text_to_music",
    category: "audio",
    desc: "Stable Audio Open — text → music/loops. Open weights.",
    inModalities: ["english"],
    outModalities: ["audio"],
    provider: "fal",
    endpoint: "fal-ai/stable-audio",
    inputs: [PROMPT],
    output: "audio",
    prefer: "any",
    openWeights: true,
    commercialOk: true,
    icon: "Music",
  },
  {
    id: "video-to-audio.mmaudio",
    label: "Video → Foley (MMAudio v2)",
    short: "MMAudio",
    task: "video_to_audio",
    category: "audio",
    desc: "MMAudio v2 — generate frame-synced audio/foley for a video. Open weights.",
    inModalities: ["video"],
    outModalities: ["audio"],
    provider: "fal",
    endpoint: "fal-ai/mmaudio-v2",
    inputs: [
      {
        key: "video_url",
        label: "Video",
        type: "video",
        required: true,
        providerField: "video_url",
      },
      PROMPT_OPT,
    ],
    output: "audio",
    prefer: "any",
    openWeights: true,
    commercialOk: true,
    defaultForTask: true,
    icon: "AudioLines",
  },

  // ── Image · upscale via Replicate (open research; needs an account of `replicate`) ────
  {
    id: "upscale.real-esrgan",
    label: "Upscale Image (Real-ESRGAN)",
    short: "Real-ESRGAN",
    task: "upscale",
    category: "image",
    desc: "Real-ESRGAN — classic 4× super-resolution (Replicate). Open weights. Needs a Replicate account.",
    inModalities: ["image"],
    outModalities: ["image"],
    provider: "replicate",
    endpoint: "nightmareai/real-esrgan",
    params: { scale: 4 },
    inputs: [
      { key: "image", label: "Image", type: "image", required: true, providerField: "image" },
    ],
    output: "image",
    prefer: "image",
    openWeights: true,
    commercialOk: true,
    icon: "Maximize2",
  },
];

const MODEL_BY_ID: Record<string, GenModel> = Object.fromEntries(GEN_MODELS.map((m) => [m.id, m]));

/** Look up a model by id. */
export function genModelById(id: string): GenModel | undefined {
  return MODEL_BY_ID[id];
}

/** All models serving a task, default(s) first. */
export function genModelsByTask(task: GenTask): GenModel[] {
  return GEN_MODELS.filter((m) => m.task === task).sort(
    (a, b) => Number(!!b.defaultForTask) - Number(!!a.defaultForTask),
  );
}

/** The default model for a task (or the first registered). */
export function defaultGenModel(task: GenTask): GenModel | undefined {
  return genModelsByTask(task)[0];
}

/** All models in a category. */
export function genModelsByCategory(cat: GenCategory): GenModel[] {
  return GEN_MODELS.filter((m) => m.category === cat);
}

/** All models whose output is one of `kinds` — used to filter an editor's menu to what it can place. */
export function genModelsByOutput(kinds: GenOutputKind[]): GenModel[] {
  const set = new Set(kinds);
  return GEN_MODELS.filter((m) => set.has(m.output));
}

/** The distinct tasks that produce one of `kinds`, in `GEN_TASKS` order — the editor's menu spine. */
export function genTasksByOutput(kinds: GenOutputKind[]): GenTaskMeta[] {
  const set = new Set(kinds);
  const have = new Set(GEN_MODELS.filter((m) => set.has(m.output)).map((m) => m.task));
  return GEN_TASKS.filter((t) => have.has(t.task));
}

/** Resolve a model's live endpoint slug, honoring its `endpointEnv` override. */
export function genModelEndpoint(m: GenModel, env: Record<string, string | undefined>): string {
  return (m.endpointEnv ? env[m.endpointEnv] : undefined) || m.endpoint;
}
