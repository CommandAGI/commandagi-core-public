/**
 * THE APP'S OWN AGENT INTERFACE — the tools this app offers an agent, owned by the app.
 *
 * Same shape as `AppToolDef` in @commandagi/core (what a third-party `app.json` declares), so a
 * first-party applet and a published app register their agent surface identically. Before this file
 * the platform had two mechanisms for the same sentence: a declarative one for strangers, and a
 * 12.5k-line catalog inside the api Worker for our own applets. There is one now.
 *
 * The DECLARATION moved; the I/O did not. Each verb's handler still runs in the api Worker, because
 * it needs the Worker's env, its Drive bytes and its per-request auth — none of which is portable.
 * So the split is deliberate: the app says what it offers, the Worker performs it. See the splice
 * site in `deployments/platform/cloudflare/api-worker/src/routes/mcp.ts`.
 *
 * The timeline verbs (tracks, clips, effects, transitions, keyframes, text) plus the headless
 * render — every one of them a read or a mutation of the op-graph a video's code (`.vid.tsx`) declares; an edit is
 * written back into the code as its smallest text edit, or refused by name. Importing NEW media stays
 * browser/service-only and is deliberately not offered here.
 *
 * These are surfaced to the model only when a file of the matching kind is in the agent's context
 * (gated in the worker via `editorKindsForContext`, exactly as robot tools appear only when a robot
 * is connected). Declaring a tool is not the same as offering it on every turn.
 *
 * The parameterized verbs (render, add track, add title, place media, add effect, update clip, remove clip) are one tool each, `video_<id>`,
 * made from the operations that declare them (`./operations.ts`, docs/operations-and-tools.md). The tools below are
 * the video's other verbs; `as const` gives their literal types, and `@commandagi/apps-registry` types the array at
 * the composition site. `action` travels with each tool for the same reason its schema does: a verb's permission is
 * part of what the verb IS, and a parallel map keyed by name is a thing that drifts.
 */
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { VIDEO_AGENT, VIDEO_OPERATIONS } from "./operations";

const VIDEO_TOOLS = [
  {
    name: "video_summary",
    action: "view",
    description:
      "Summarize a .vid.tsx video project: settings (resolution/fps), total duration, every track with its clip count, and the list of imported assets. Read-only.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the .vid.tsx file" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "video_list_clips",
    action: "view",
    description:
      "List every clip across all tracks of a .vid.tsx project (id, trackId, kind, name, start, duration, assetId, effects), sorted by start time. Read-only.",
    inputSchema: {
      type: "object",
      properties: { fileId: { type: "string", description: "Drive id of the .vid.tsx file" } },
      required: ["fileId"],
      additionalProperties: false,
    },
  },
  {
    name: "video_clips_at",
    action: "view",
    description:
      "List the clips on screen at one time of a .vid.tsx project, topmost track first (id, trackId, kind, name, start, duration, text, transform, opacity). Use it to find which clip a comment pinned to a frame is about; the ids are what video_update_clip and video_remove_clip take. Read-only.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Drive id of the .vid.tsx file" },
        time: { type: "number", minimum: 0, description: "Seconds on the timeline (a frame request's frame.time)" },
      },
      required: ["fileId", "time"],
      additionalProperties: false,
    },
  },
] as const;

/** The video's reads, then one `video_<id>` per operation. */
export const TOOLS = [...VIDEO_TOOLS, ...VIDEO_OPERATIONS.map((op) => operationAppTool(op, VIDEO_AGENT))];
