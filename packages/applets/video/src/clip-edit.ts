/**
 * The two edits of one clip that the `updateClip` and `removeClip` operations declare (operations.ts), as pure
 * functions of a video's graph. The editor's store (the inspectors, Delete) and the Worker's agent tools
 * (`video_update_clip`, `video_remove_clip`) both run these, so a clip changes the same way from either place.
 */
import type { OpGraph } from "@commandagi/document/graph/types";
import { editClipNode, removeClipNode, VIDEO_OP } from "./graph";
import { findClip } from "./project";
import type { Clip, Project } from "./types";
import { retimedDuration } from "./ui/state/editing";
import type { ClipPatch, RemoveClipOptions, UpdateClipOptions } from "./operation-options";

const MERGED = ["transform", "color", "crop"] as const;

/**
 * Set a patch's fields on a clip, in place. `room`: the seconds from this clip's start to the next clip on its track.
 * A speed change of a video or audio clip keeps the stretch of media it plays, so its length follows (within `room`);
 * a patch that also sets `duration` says the length itself. `text` is a title's: a clip without text keeps none.
 */
export function applyClipPatch(clip: Clip, patch: ClipPatch, room = Infinity): void {
  const { transform, color, crop, text, ...plain } = patch;
  const retime =
    plain.speed !== undefined && plain.speed > 0 && plain.speed !== clip.speed && plain.duration === undefined && (clip.kind === "video" || clip.kind === "audio");
  if (retime) clip.duration = retimedDuration(clip, plain.speed!, room);
  for (const [k, v] of Object.entries(plain)) if (v !== undefined) (clip as unknown as Record<string, unknown>)[k] = v;
  const parts = { transform, color, crop };
  for (const k of MERGED) if (parts[k]) (clip as unknown as Record<string, unknown>)[k] = { ...(clip[k] ?? {}), ...parts[k] };
  if (text && clip.text) clip.text = { ...clip.text, ...text };
}

/** The seconds from a clip's start to the next clip on its track (Infinity: none follows). */
function roomAfter(project: Project, clipId: string): number {
  const found = findClip(project, clipId);
  if (!found) return Infinity;
  const next = found.track.clips.filter((c) => c.id !== clipId && c.start >= found.clip.start + 1e-6).reduce((m, c) => Math.min(m, c.start), Infinity);
  return next - found.clip.start;
}

const isClip = (graph: OpGraph, clipId: string) => graph.nodes[clipId]?.type === VIDEO_OP.clip;

/** The graph with the patch set on the clip. `project` is the graph's projection (it says what follows the clip). */
export function updateClip(graph: OpGraph, project: Project, { clipId, patch }: UpdateClipOptions): OpGraph {
  if (!isClip(graph, clipId)) throw new Error(`no clip with id ${clipId}`);
  if (!Object.values(patch).some((v) => v !== undefined)) throw new Error("the patch sets no field");
  if (patch.text && !findClip(project, clipId)?.clip.text) throw new Error(`clip ${clipId} is not a title: it has no text to set`);
  const room = patch.speed !== undefined ? roomAfter(project, clipId) : Infinity;
  return editClipNode(graph, clipId, (c) => applyClipPatch(c, patch, room));
}

/** The graph without the clip. */
export function removeClip(graph: OpGraph, { clipId }: RemoveClipOptions): OpGraph {
  if (!isClip(graph, clipId)) throw new Error(`no clip with id ${clipId}`);
  return removeClipNode(graph, clipId);
}
