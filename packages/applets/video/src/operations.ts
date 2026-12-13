/**
 * THE VIDEO EDITOR'S OPERATIONS AND TOOLS, declared once (docs/operations-and-tools.md).
 *
 * What each operation takes is a TypeScript type in `operation-options.ts`; its JSON Schema is generated from it
 * (`operation-options.schemas.json`, scripts/workbench/schemas.mjs). The op panel's form, the agent tool
 * (`video_<id>`, tools.ts) and the Worker's handler all read it.
 *
 * - `render` (Export) has a form: the editor renders in the browser (WebCodecs, gifenc) and writes the file beside
 *   the video; the Worker renders headless (video-eval, ffmpeg). Both write MP4, WebM and GIF, at the bitrate the
 *   quality names (`renderBitrate`), of the part between `start` and `end` (`renderSpan`).
 * - `addTrack`, `addTextClip`, `addClipFromAsset` and `addEffect` have no form (`form: false`): the timeline authors
 *   them (the Add track commands, the Type tool, a drop from the Project panel, a click in the Effects browser). Their
 *   agent tools and handlers come from these declarations.
 * - `updateClip` and `removeClip` have no form either: the clip inspectors (Effect controls, Color, a title's style)
 *   and Delete author them. The editor's store and the Worker run the same code (`clip-edit.ts`).
 *
 * The tools are the timeline's pointer modes (Premiere's tool column). None has options of its own: snapping is the
 * timeline's, for every tool. So no tool has an options strip.
 *
 * Pure: no React.
 */
import { defineOperation, defineTool, resolve, rootSchema, type AgentSurface, type MessageTreeLike, type Operation, type SchemaDocument } from "@commandagi/appkit-ui/operations/define";
import schemas from "./operation-options.schemas.json";
import type { AddClipFromAssetOptions, AddEffectOptions, AddTextClipOptions, AddTrackOptions, RemoveClipOptions, RenderOptions, UpdateClipOptions } from "./operation-options";
import type { VideoArtboard } from "./types";
import en from "../messages/en/editors.video.json";

const OPTIONS = schemas as unknown as SchemaDocument;
const ROOT = "editors.video";

/**
 * What a video operation needs from where it runs. The editor gives `render` (and what its defaults read); the Worker
 * gives every verb over the video's code it loaded. A verb a place does not offer is absent, and running it there says
 * so.
 */
export interface VideoOperationContext<R = unknown> {
  render?(p: RenderOptions): R;
  addTrack?(p: AddTrackOptions): R;
  addTextClip?(p: AddTextClipOptions): R;
  addClipFromAsset?(p: AddClipFromAssetOptions): R;
  addEffect?(p: AddEffectOptions): R;
  updateClip?(p: UpdateClipOptions): R;
  removeClip?(p: RemoveClipOptions): R;
  /** The In and Out marks, in seconds (the editor's; a file has none): what Export's start and end open with. */
  marks?(): { start: number; end: number } | null;
}

export type VideoOperation = Operation<any, VideoOperationContext, unknown>;

/** What Export's artboard field offers: a menu of the video's artboards; left out, `none`. */
export const renderPick = (artboards: () => readonly VideoArtboard[] | undefined, label: (a: VideoArtboard) => string, none: string) => ({
  artboard: { options: () => (artboards() ?? []).map((a) => ({ value: a.name, label: label(a) })), none },
});
type Verb = "render" | "addTrack" | "addTextClip" | "addClipFromAsset" | "addEffect" | "updateClip" | "removeClip";

function op<P extends object>(o: Omit<Operation<P, VideoOperationContext, unknown>, "label" | "run" | "params"> & { id: Verb; params: string }): VideoOperation {
  const id = o.id;
  return defineOperation<P, VideoOperationContext, unknown>({
    ...o,
    label: `${ROOT}.operations.${id}.label`,
    params: rootSchema(OPTIONS, o.params),
    run: (p, ctx) => {
      const verb = ctx[id] as ((p: P) => unknown) | undefined;
      if (!verb) throw new Error(`${id} is authored in the timeline here`);
      return verb.call(ctx, p);
    },
  }) as VideoOperation;
}

const group = `${ROOT}.videoEditor.groups.sequence`;

export const VIDEO_OPERATIONS: readonly VideoOperation[] = [
  op<RenderOptions>({
    id: "render",
    icon: "download",
    group,
    readOnly: true,
    params: "RenderOptions",
    defaults: (ctx) => ctx.marks?.() ?? {},
  }),
  op<UpdateClipOptions>({ id: "updateClip", form: false, params: "UpdateClipOptions" }),
  op<RemoveClipOptions>({ id: "removeClip", form: false, params: "RemoveClipOptions" }),
  op<AddTrackOptions>({ id: "addTrack", form: false, params: "AddTrackOptions" }),
  op<AddTextClipOptions>({ id: "addTextClip", form: false, params: "AddTextClipOptions" }),
  op<AddClipFromAssetOptions>({ id: "addClipFromAsset", form: false, params: "AddClipFromAssetOptions" }),
  op<AddEffectOptions>({ id: "addEffect", form: false, params: "AddEffectOptions" }),
];

export const videoOperation = (id: string): VideoOperation | undefined => VIDEO_OPERATIONS.find((o) => o.id === id);

/** How an agent runs a video operation: `video_<id> { fileId, …its params }`. */
export const VIDEO_AGENT: AgentSurface = {
  prefix: "video",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  target: {
    properties: { fileId: { type: "string", description: "Drive id of the .vid.tsx file" } },
    required: ["fileId"],
  },
};

const tool = (id: string, shortcut: string) =>
  defineTool({ app: "video-editor", id, label: `${ROOT}.tools.${id}.label`, shortcut, options: { type: "object", properties: {} } });

/** The timeline's pointer modes, in the tool column's order: V select, B ripple, N roll, C razor, Y slip, H hand, T type. */
export const VIDEO_TOOLS = [tool("select", "V"), tool("ripple", "B"), tool("roll", "N"), tool("razor", "C"), tool("slip", "Y"), tool("hand", "H"), tool("type", "T")];

/** What this app declares, for what reads every app's declarations (the bundle's tool settings, check-operations). */
export const DECLARED = { operations: VIDEO_OPERATIONS, tools: VIDEO_TOOLS, agent: VIDEO_AGENT };

/**
 * The bounds of a field of a clip patch (`speed`, `color.hue`, `crop.left`): what the clip inspectors' sliders and
 * numbers allow, read from `updateClip`'s declaration so the inspector and the agent's `video_update_clip` take the
 * same values.
 */
export function clipBounds(path: string): { min?: number; max?: number } {
  const params = videoOperation("updateClip")!.params;
  let s = resolve(params.properties!.patch!, params.$defs);
  for (const key of path.split(".")) s = resolve(s.properties?.[key] ?? {}, params.$defs);
  return { min: s.minimum ?? s.exclusiveMinimum, max: s.maximum ?? s.exclusiveMaximum };
}
