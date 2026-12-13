/**
 * WHAT THE TASKS APP'S OPERATIONS TAKE, AND THE FUNCTIONS THAT PERFORM THEM (docs/operations-and-tools.md § tasks).
 *
 * A task is a `.task.tsx` document whose value is `TaskDoc` (`@commandagi/core`, zod). The option types below name
 * the fields a person or an agent sets, by `TaskDoc`'s own names and types: `status` and `priority` are the zod
 * enums' inferred types, and `agrees` fails the build when a field's type leaves `TaskDoc`'s. The JSON Schema of each
 * options type is generated from it (`task-operations.schemas.json`, scripts/workbench/schemas.mjs).
 *
 * A task is written by the task routes (`/me/tasks…`): the api Worker's own, or the workbench's answer to them from a
 * folder's files (react/apps/task-server.js). `taskRoutes` says which route each verb is, once; the Worker's MCP
 * handler and the page give it their transport.
 *
 * Pure: types only from `@commandagi/core`, no React, no DOM.
 */
import type { TaskDoc, TaskPriority, TaskStatus } from "@commandagi/primitives";

/** The fields of a task that a create or an update may set. */
export interface TaskFields {
  /** One emoji shown on the task's card and row. */
  glyph?: string;
  /**
   * Where the task is in its life. Done and Cancelled close it. A proposal's statuses are not set here: its review
   * writes them (docs/suggestions.md § proposals). Done needs the task's evidence: every `accept: <what it must show>`
   * line of its text needs an `accepted: …` line with the same words, and a text that says "[Not measured]", or has a
   * line that begins "not run", is refused. Use blocked for work that was not measured (docs/formats.md § the file: tasks).
   */
  status?: Exclude<TaskStatus, "proposed" | "declined">;
  /** How urgent the task is. */
  priority?: TaskPriority;
  /**
   * Who is responsible: `user:<id>` or `agent:<id>` references. A task assigned to an agent is work that can run.
   * @pick person
   * @minItems 0
   */
  assignees?: string[];
  /**
   * Ids of the project documents the task is in. A task may be in many.
   * @pick project
   * @minItems 0
   */
  projects?: string[];
  /**
   * Ids of the tasks that must finish first.
   * @pick task
   * @minItems 0
   */
  blockedBy?: string[];
  /** Free labels. */
  labels?: string[];
  /**
   * When the work starts, in epoch milliseconds.
   * @widget datetime
   * @integer
   */
  startAt?: number;
  /**
   * When the task is due, in epoch milliseconds.
   * @widget datetime
   * @integer
   */
  dueAt?: number;
  /**
   * The long-form detail, in Markdown. It is the task's `.md` file.
   * @widget multiline
   */
  body?: string;
  /** Id of the thread that does the work. */
  threadId?: string;
}

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
// `status` is `TaskDoc`'s own type without a proposal's statuses (an `Exclude` of it, so it cannot leave it).
type DocFields = Exclude<keyof TaskFields, "body" | "status">;
/** Each field above has `TaskDoc`'s type for the field of the same name (the build fails when one does not). */
const agrees: Same<Required<Pick<TaskFields, DocFields>>, Required<Pick<TaskDoc, DocFields>>> = true;
void agrees;

/** What a list of tasks filters by: any status (a proposal's too) and any priority. */
export type TaskListFilter = {
  status?: TaskStatus[];
  priority?: TaskPriority[];
};

/** What New task takes. */
export type CreateTaskOptions = {
  /**
   * The task's name. Its file is named after it.
   * @pattern \S
   */
  title: string;
} & TaskFields & {
    /**
     * Id of the task this one is a subtask of. A subtask is a task: its own `.task.tsx`, listed by its parent.
     * @pick task
     */
    parentId?: string;
    /** The folder the file goes in. Absent: `Tasks/`. A subtask goes in its parent's folder. */
    dir?: string;
    /**
     * A stable key for this task, such as `day1.storefront`. A repeat call with the same key returns the existing task
     * (`existing: true`) and creates nothing. Give one whenever the same create may run again. At most 120 characters.
     * @pattern \S
     */
    taskKey?: string;
  };

/** What an update takes: the task, and only the fields to change. */
export type UpdateTaskOptions = {
  /** Id of the task to change, or its file's address (`cloud://home/<uuid>/<path>`): an id is unique in its drive only. */
  id: string;
  /**
   * The task's name.
   * @pattern \S
   */
  title?: string;
} & TaskFields;

/** What Assignees takes: the whole list, as it is after the change. */
export type AssignOptions = Required<Pick<TaskFields, "assignees">>;
/** What Projects takes: the whole list. */
export type SetProjectsOptions = Required<Pick<TaskFields, "projects">>;
/** What Blocked by takes: the whole list. */
export type SetBlockedByOptions = Required<Pick<TaskFields, "blockedBy">>;

/** A task's fields as the routes take them (`TaskDoc.partial()`), without the text. */
export type TaskDocPatch = { title?: string } & Omit<TaskFields, "body">;

export interface TaskCreateInput {
  doc: TaskDocPatch & { title: string };
  body: string;
  dir?: string;
  parentId?: string;
}

export interface TaskUpdateInput {
  doc: TaskDocPatch;
  body?: string;
}

/**
 * What a task operation needs from where it runs: something that writes a task. `R` is what a write answers there (the
 * Worker's route result; in the page a promise that rejects with the reason, so the panel says it and stays open).
 */
export interface TaskOperationContext<R = unknown> {
  create(input: TaskCreateInput): R;
  update(id: string, input: TaskUpdateInput): R;
  /** The task that is open: what Assignees, Projects and Blocked by change, and the lists they open with. */
  task?: Readonly<{ id: string; assignees: readonly string[]; projects: readonly string[]; blockedBy: readonly string[] }>;
}

/** New task: the options as the document's fields, its text, and where the file goes. */
export function createTask<R>(p: CreateTaskOptions, ctx: Pick<TaskOperationContext<R>, "create">): R {
  const { dir, parentId, body, ...doc } = p;
  return ctx.create({ doc, body: body ?? "", ...(dir !== undefined ? { dir } : {}), ...(parentId !== undefined ? { parentId } : {}) });
}

/** Update: only the given fields change. The text is replaced only when `body` is given. */
export function updateTask<R>(p: UpdateTaskOptions, ctx: Pick<TaskOperationContext<R>, "update">): R {
  const { id, body, ...doc } = p;
  return ctx.update(id, { doc, ...(body !== undefined ? { body } : {}) });
}

/** The open task of a context, for an operation that changes it. */
export function openTask<R>(ctx: TaskOperationContext<R>): NonNullable<TaskOperationContext<R>["task"]> {
  if (!ctx.task) throw new Error("no task is open");
  return ctx.task;
}

/**
 * The task routes each verb is: a create is `POST /me/tasks` (a subtask: `POST /me/tasks/<parent>/subtasks`), an update
 * is `PATCH /me/tasks/<id>`. `request` sends it where the caller is; `parentId` is given for a subtask, whose write
 * also changes its parent's file.
 */
export function taskRoutes<R>(request: (method: "POST" | "PATCH", path: string, body: unknown, about: { parentId?: string; id?: string }) => R): Pick<TaskOperationContext<R>, "create" | "update"> {
  return {
    create: ({ parentId, ...payload }) =>
      parentId !== undefined ? request("POST", `/me/tasks/${encodeURIComponent(parentId)}/subtasks`, payload, { parentId }) : request("POST", "/me/tasks", payload, {}),
    update: (id, input) => request("PATCH", `/me/tasks/${encodeURIComponent(id)}`, input, { id }),
  };
}
