/**
 * THE TASKS APP'S OPERATIONS, declared once (docs/operations-and-tools.md § tasks).
 *
 * What each takes is an options type of `task-operations.ts`, the module that performs it (`createTask`,
 * `updateTask`); its JSON Schema is generated from that type (`task-operations.schemas.json`,
 * scripts/workbench/schemas.mjs). The op panel's form, the palette entry, the agent tool (`task_create`,
 * `task_update`: tools.ts) and the Worker's handler all read these declarations.
 *
 *   create        New task, and Add subtask (the same panel, opened with its parent set)       task_create
 *   update        no panel: the task page's fields are a live inspector of the open task        task_update
 *   assign, setProjects, setBlockedBy
 *                 the task page's three link lists, each applied as one write. An agent sets
 *                 them with task_update, which runs the same `updateTask`.
 *
 * Pure: no React.
 */
import { defineOperation, rootSchema, type AgentSurface, type MessageTreeLike, type Operation, type SchemaDocument } from "@commandagi/appkit-ui/operations/define";
import schemas from "./task-operations.schemas.json";
import {
  createTask,
  openTask,
  updateTask,
  type AssignOptions,
  type CreateTaskOptions,
  type SetBlockedByOptions,
  type SetProjectsOptions,
  type TaskOperationContext,
  type UpdateTaskOptions,
} from "./task-operations";
import en from "../messages/en/editors.tasks.json";

export type { TaskOperationContext } from "./task-operations";
export { taskRoutes } from "./task-operations";

const ROOT = "editors.tasks";
const OPTIONS = schemas as unknown as SchemaDocument;
const label = (id: string) => `${ROOT}.operations.${id}.label`;

/** `R`: what a write answers where the operation runs (TaskOperationContext). */
export type TaskOperation<P extends object = any> = Operation<P, TaskOperationContext<any>, any>;

export const createTaskOperation: TaskOperation<CreateTaskOptions> = defineOperation<CreateTaskOptions, TaskOperationContext<any>, any>({
  id: "create",
  label: label("create"),
  icon: "Plus",
  params: rootSchema(OPTIONS, "CreateTaskOptions"),
  run: (p, ctx) => createTask(p, ctx),
});

export const updateTaskOperation: TaskOperation<UpdateTaskOptions> = defineOperation<UpdateTaskOptions, TaskOperationContext<any>, any>({
  id: "update",
  label: label("update"),
  params: rootSchema(OPTIONS, "UpdateTaskOptions"),
  // The task page's fields author it: each is a live inspector of the open task.
  form: false,
  run: (p, ctx) => updateTask(p, ctx),
});

/** One link list of the open task, applied as one write: the panel opens with the list the task has. */
function listOperation<K extends "assignees" | "projects" | "blockedBy", P extends Record<K, string[]>>(id: string, field: K, root: string): TaskOperation<P> {
  return defineOperation<P, TaskOperationContext<any>, any>({
    id,
    label: label(id),
    params: rootSchema(OPTIONS, root),
    when: (ctx) => !!ctx.task,
    defaults: (ctx) => (ctx.task ? ({ [field]: [...ctx.task[field]] } as unknown as Partial<P>) : {}),
    run: (p, ctx) => updateTask({ id: openTask(ctx).id, [field]: p[field] }, ctx),
  });
}

export const assignOperation = listOperation<"assignees", AssignOptions>("assign", "assignees", "AssignOptions");
export const setProjectsOperation = listOperation<"projects", SetProjectsOptions>("setProjects", "projects", "SetProjectsOptions");
export const setBlockedByOperation = listOperation<"blockedBy", SetBlockedByOptions>("setBlockedBy", "blockedBy", "SetBlockedByOptions");

/**
 * What `task_list` filters by: every status (a proposal's too, which no operation sets) and the priorities as the
 * generated schema has them from `TaskDoc`'s enum.
 */
export const TASK_STATUSES = (rootSchema(OPTIONS, "TaskListFilter").properties!.status!.items as { enum: readonly string[] }).enum;
export const TASK_PRIORITIES = createTaskOperation.params.properties!.priority!.enum as readonly string[];

/** The operations an agent's tool is made from. */
export const TASKS_OPERATIONS: readonly TaskOperation[] = [createTaskOperation, updateTaskOperation];
/** The open task's link lists: panels and palette entries only (an agent's `task_update` sets the same fields). */
export const TASK_LIST_OPERATIONS: readonly TaskOperation[] = [assignOperation, setProjectsOperation, setBlockedByOperation];

/**
 * Whose tasks a task tool reaches: the caller's own Drive, or an org's they are a member of (`account`). On the
 * platform it is the task routes' owner query (`?owner=org&ownerScope=`, which `Drive.canAccess` decides: a viewer of
 * the org reads its tasks and writes none); a local host sends a call that names it to the platform.
 */
export const TASK_ACCOUNT_ARG = {
  type: "string",
  description: "An org's tasks instead of yours: its account (acct:org:<id>) or its org id. You must be a member of the org; a viewer only reads.",
} as const;

/** How an agent runs a task operation: `task_<id> { …its params }`. The task is a param (`id`); the target is whose tasks (`account`). */
export const TASKS_AGENT: AgentSurface = {
  prefix: "task",
  root: ROOT,
  messages: en as unknown as MessageTreeLike,
  target: { properties: { account: TASK_ACCOUNT_ARG } },
};

/**
 * What this app declares, for what reads every app's declarations (the bundle's tool settings, check-operations).
 * `task_create` and `task_update` are tools of the platform (over its task routes) and of the local host (the same
 * routes answered from the call's folder: api-worker/src/host/operation-tools.ts). `where: "panel"`: the three link
 * lists are panels over `updateTask`; an agent's tool for them is `task_update`.
 */
export const DECLARED = [
  { operations: TASKS_OPERATIONS, tools: [], agent: TASKS_AGENT },
  { operations: TASK_LIST_OPERATIONS, tools: [], agent: TASKS_AGENT, where: "panel" as const },
];
