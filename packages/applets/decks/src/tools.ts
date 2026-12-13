/**
 * THE APP'S OWN AGENT INTERFACE — the tools this app offers an agent, owned by the app.
 *
 * Same shape as `AppToolDef` in @commandagi/core (what a third-party `app.json` declares), so a first-party applet and
 * a published app register their agent surface identically. The declaration is the app's; each verb's handler runs in
 * the api Worker (`deployments/platform/cloudflare/api-worker/src/routes/mcp/documents.ts`), which needs the Worker's
 * env, its Drive bytes and its per-request auth.
 *
 * Every deck tool is an operation the editor also offers (`./operations.ts`, docs/operations-and-tools.md):
 * `deck_export` (PowerPoint, PDF, HTML or an SVG for each slide, from the one compiled scene) and `deck_insert_image`. Each is made by
 * `operationAppTool` from its declaration, so the agent sees the fields, defaults and bounds the op panel shows.
 *
 * These are surfaced to the model only when a file of the matching kind is in the agent's context (gated in the
 * worker via `editorKindsForContext`).
 */
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { DECKS_AGENT, DECK_OPERATIONS } from "./operations";

export const TOOLS = DECK_OPERATIONS.map((op) => operationAppTool(op, DECKS_AGENT));
