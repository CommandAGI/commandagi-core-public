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
 * A task is a `.task.tsx` DOCUMENT in the owner's Drive (docs/product/TASKS.md) and the D1 index is
 * derived from it, so the agent surface is CRUD over that document — the app that defines the
 * document defines the verbs.
 *
 * `task_create` and `task_update` are the app's operations (`./operations.ts`, docs/operations-and-tools.md § tasks):
 * their tools are made from those declarations here, never written out, so the op panel a person fills and the tool an
 * agent calls take the same params. `@commandagi/apps-registry` types the array at the composition site. `action`
 * travels with each tool for the same reason its schema does: a verb's permission is part of what the verb IS, and a
 * parallel map keyed by name is a thing that drifts.
 */
import { operationAppTool } from "@commandagi/appkit-ui/operations/define";
import { TASKS_AGENT, TASKS_OPERATIONS, TASK_ACCOUNT_ARG, TASK_PRIORITIES, TASK_STATUSES } from "./operations";

const READS = [
  {
    name: "task_list",
    action: "view",
    description:
      "Query the caller's tasks, or an org's they are a member of (`account`). Filters are AND across fields and OR within one (`status:[todo,doing]` = either). Closed tasks (done/cancelled) are hidden unless you name `status` explicitly or set includeClosed. `q` matches title + filename only, NOT body text. `assignee` (`me`, `user:<id>`/`agent:<id>`) lists that assignee's tasks in EVERY drive you can read (your organisations' inboxes, accounts you manage, shared folders), each with its `address`; `dueFrom`/`dueTo` is the other shaped lookup. Mount a list to a thread with mount_tasks.",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "array",
          items: { type: "string", enum: TASK_STATUSES },
        },
        priority: {
          type: "array",
          items: { type: "string", enum: TASK_PRIORITIES },
        },
        assignees: { type: "array", items: { type: "string" } },
        labels: { type: "array", items: { type: "string" } },
        projects: { type: "array", items: { type: "string" }, description: "Project DOCUMENT ids" },
        q: { type: "string" },
        includeClosed: { type: "boolean" },
        assignee: {
          type: "string",
          description: "Shortcut: everything assigned to this ref (`me`, `user:<id>`, `agent:<id>`) in every drive you can read",
        },
        dueFrom: {
          type: "number",
          description: "Epoch ms — with dueTo, everything due in the window",
        },
        dueTo: { type: "number" },
        threadId: { type: "string", description: "Shortcut: the tasks this thread is doing" },
        account: TASK_ACCOUNT_ARG,
      },
      additionalProperties: false,
    },
  },
  {
    name: "task_get",
    action: "view",
    description:
      "Fetch one task by id: its full document, its long-form body, and its direct subtasks. An id is unique in its drive only: one in more than one drive you can read is named by its file's address.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "The task's id, or its file's address (cloud://home/<uuid>/<path>)." }, account: TASK_ACCOUNT_ARG },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "task_delete",
    action: "configure",
    description:
      "Move a task to the Trash by id, with its text and its subtasks (any depth), together; a subtask is first dropped from its parent's list. Restoring the task's file from the Trash brings them back.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "The task's id, or its file's address (cloud://home/<uuid>/<path>)." }, account: TASK_ACCOUNT_ARG },
      required: ["id"],
      additionalProperties: false,
    },
  },
] as const;

export const TOOLS = [...TASKS_OPERATIONS.map((op) => operationAppTool(op, TASKS_AGENT)), ...READS];
