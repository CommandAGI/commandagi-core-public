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
 * A project is a folder, and its `.project.tsx` is the folder's board (docs/formats.md § a project is a folder); it owns nothing and grants
 * nothing. Same shape as the task verbs beside it, and for the same reason. These manage that
 * DOCUMENT and are not `list_orgs`/`create_org`, which manage the group/tenancy primitive — each
 * description says so out loud, because a model picks a tool by its description.
 *
 * No imports on purpose — `as const` gives the literal types, and `@commandagi/apps-registry` types
 * the array at the composition site. That is what keeps this a zero-dependency module, exactly like
 * the app declaration beside it. `action` travels with each tool for the same reason its schema
 * does: a verb's permission is part of what the verb IS, and a parallel map keyed by name is a
 * thing that drifts.
 */
export const TOOLS = [
  {
    name: "project_create",
    action: "configure",
    description:
      "Create a project. A project is a folder: this writes `<dir>/<name>.project.tsx`, the board (code) of the folder `<dir>/<name>/` beside it. The project's tasks are the tasks in that folder (create them there with task_create { dir }) and any task elsewhere that names the project in `projects`. It OWNS NOTHING and GRANTS NOTHING: no members, no roles, no billing, no tenancy; it is shared exactly like a folder. This is NOT a team — for a group/tenancy use create_org.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        body: { type: "string", description: "Long-form markdown detail" },
        glyph: { type: "string", description: "One emoji the user picked (optional)" },
        dir: { type: "string", description: "Drive folder to write the project in: its folder is `<dir>/<name>/`; default `Tasks/`" },
      },
      required: ["name"],
      additionalProperties: false,
    },
  },
  {
    name: "project_update",
    action: "configure",
    description:
      "Update a project DOCUMENT by id (name, glyph, body, archived). Does not change any access — a project grants none. Concurrent edits are refused rather than clobbered; re-read and retry.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        body: { type: "string" },
        glyph: { type: "string" },
        archived: { type: "boolean" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "project_list",
    action: "view",
    description:
      "List the caller's projects: each is a folder and its `.project.tsx` board (they own and grant nothing). For teams/tenancy, use list_orgs instead. Pass `tasksOf` to list one project's tasks instead: the tasks in its folder and the tasks that name it.",
    inputSchema: {
      type: "object",
      properties: {
        includeArchived: { type: "boolean" },
        tasksOf: {
          type: "string",
          description: "A project id — return the tasks in it instead of the project list",
        },
      },
      additionalProperties: false,
    },
  },
] as const;
