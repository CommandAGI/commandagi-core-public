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
 * The song's operations, one tool each (`music_<id>`), made from the operations that declare them (`./operations.ts`,
 * docs/operations-and-tools.md): note edits (quantize, transpose) written back into the song's code, the files a song
 * makes (a PNG of the arrangement, a MIDI file, the sound as a WAV), and what an agent reads of a song and of a sound
 * (describe, perform, analyze, compare; docs/music.md § the commands).
 *
 * These are surfaced to the model only when a file of the matching kind is in the agent's context
 * (gated in the worker via `editorKindsForContext`, exactly as robot tools appear only when a robot
 * is connected). Declaring a tool is not the same as offering it on every turn.
 *
 * `action` travels with each tool for the same reason its schema does: a verb's permission is part of
 * what the verb IS, and a parallel map keyed by name is a thing that drifts.
 */
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { MUSIC_AGENT, MUSIC_OPERATIONS } from "./operations";

export const TOOLS = MUSIC_OPERATIONS.map((op) => operationAppTool(op, MUSIC_AGENT));
