/**
 * TASKS + PROJECTS — the domain model for the two user-facing organizer documents.
 *
 * A **task** is a `.task.tsx` file — code (`commandagi/design` `<task>`, docs/formats.md § tasks and projects in
 * code) that declares the value defined here. A **project** is a folder: its `.project.tsx` file (`<project>`) is the
 * board of the folder beside it named after it, whose tasks are the project's, and a task elsewhere joins it by
 * naming it (docs/formats.md § a project is a folder). Both are ordinary Drive documents in the owner's visible
 * tree, shared through normal Drive file/folder ACLs; they invent no tenancy, membership, or permission
 * mechanism of their own. A project owns nothing and grants nothing.
 *
 * ## Composition
 *
 * A subtask is its own `.task.tsx` file, in a folder named after its parent's stem (`Ship it.task.tsx` keeps its
 * subtasks in `Ship it/`), named by relative path in the parent's {@link TaskDoc.subtasks}. It is the same
 * format as a top-level task, so there is no "subtask" abstraction to keep in sync: promoting a subtask is
 * a move plus dropping it from the list, and nesting is uniform to any depth. A task's or a project's
 * prose is a `.md` file beside it (`Ship it.md`), named by {@link TaskDoc.readme} — one thing per file.
 *
 * ## Links are stored in exactly ONE direction
 *
 * `blockedBy` and `projects` are written on the task. Their inverses — "what does this block?", "what
 * tasks are in this project?" — are DERIVED by the index (`task-index.ts` consumers), never stored. Two
 * stored directions is two things that can disagree, and a link whose two halves disagree has no
 * correct reading. The routes answer both directions (`…/blocks`, `GET /me/projects/:id/tasks`); only the storage is
 * one-way.
 *
 * See `docs/product/TASKS.md`.
 */
import { z } from "zod";
import { lazySchema } from "./lazy-schema.js";
import { Id, Timestamp } from "./scalars.js";

// ─── Principals: who a task is assigned to ────────────────────────────────────

/**
 * An assignee, in the platform's ONE principal vocabulary: `user:<id>` or `agent:<id>` — the same
 * self-describing typed-ref scheme container scopes already use (`user:<userId>`, `org:<uuid>`) and the
 * same subject set `MemberExec.principal` speaks.
 *
 * Deliberately NOT an email address. An address identifies a mailbox, not a person: it changes, it is
 * shared, and `docs/product/CONTACTS.md` is explicit that an address never *owns* an identity. And
 * deliberately not a bare handle — a handle is a display name the user can change out from under a
 * stored reference. The id is stable; the handle is how we RENDER it.
 *
 * That an assignee can be an `agent:` is the whole point on this platform: a task assigned to an agent
 * is work that can actually run. An agent's id is a grant's principal's (`agent:claude-code@bench-pc`: the agent CLIs
 * of a host, docs/devices.md § standing grants), so a proposal's agent is its assignee as it proves itself.
 */
export const TaskAssignee = lazySchema(() => z
  .string()
  .regex(/^(user|agent):[A-Za-z0-9._@-]+$/, "assignee must be `user:<id>` or `agent:<id>`"));
export type TaskAssignee = z.infer<typeof TaskAssignee>;

export type TaskAssigneeKind = "user" | "agent";

/** Build an assignee ref. */
export function taskAssignee(kind: TaskAssigneeKind, id: string): TaskAssignee {
  return `${kind}:${id}`;
}

/** Split an assignee ref into its kind + id, or null when it isn't one. */
export function parseTaskAssignee(ref: string): { kind: TaskAssigneeKind; id: string } | null {
  const m = /^(user|agent):(.+)$/.exec(ref ?? "");
  if (!m) return null;
  return { kind: m[1] as TaskAssigneeKind, id: m[2]! };
}

// ─── Status + priority ────────────────────────────────────────────────────────

/**
 * The task lifecycle. `blocked` is a real state rather than a derived one: a task can be blocked by
 * something the system cannot see (a person, a vendor, a decision), so it must be assertable directly
 * and not only inferred from `blockedBy`.
 *
 * `cancelled` is distinct from `done` because closing a board lane on "everything finished" when half
 * of it was abandoned is exactly the kind of failure-that-looks-like-success `docs/product/VOW.md` forbids.
 *
 * A proposal (docs/suggestions.md § proposals) is a task an agent wrote to ask for authority: `proposed` until a person
 * approves it (it becomes `todo`, with the grants the approval made) or declines it (`declined`, closed).
 */
export const TaskStatus = lazySchema(() => z.enum(["proposed", "todo", "doing", "blocked", "done", "cancelled", "declined"]));
export type TaskStatus = z.infer<typeof TaskStatus>;

/** Statuses that close a task (it leaves the active board). */
export const CLOSED_TASK_STATUSES: readonly TaskStatus[] = ["done", "cancelled", "declined"];

export function isClosedStatus(s: TaskStatus): boolean {
  return CLOSED_TASK_STATUSES.includes(s);
}

/**
 * The statuses only a proposal's review writes: approval (which makes the grants, at the page) moves `proposed` on,
 * a decline writes `declined`. A board drag or a status menu never moves a task into or out of them, so a status
 * change can never stand for an approval that made no grant.
 */
export const PROPOSAL_STATUSES: readonly TaskStatus[] = ["proposed", "declined"];

export function isProposalStatus(s: TaskStatus): boolean {
  return PROPOSAL_STATUSES.includes(s);
}

export const TaskPriority = lazySchema(() => z.enum(["none", "low", "medium", "high", "urgent"]));
export type TaskPriority = z.infer<typeof TaskPriority>;

/** Sort weight for priority, descending (urgent first). Pure — drives board/list ordering. */
export function priorityRank(p: TaskPriority): number {
  switch (p) {
    case "urgent":
      return 4;
    case "high":
      return 3;
    case "medium":
      return 2;
    case "low":
      return 1;
    case "none":
      return 0;
  }
}

// ─── The task document (what a `.task.tsx` declares) ───────────────────────────────

/**
 * What a `.task.tsx` file declares. The long-form text lives in a `.md` file named by {@link TaskDoc.readme},
 * because a task detail is a real document and stuffing it into a JSON string field is how it stops
 * being one.
 */
export const TaskDoc = lazySchema(() => z.object({
  /** Stable identity, independent of the filename — renaming the file must never break a link. */
  id: Id,
  title: z.string().default("Untitled task"),
  status: TaskStatus.default("todo"),
  priority: TaskPriority.default("none"),
  /**
   * A single user-chosen emoji shown on the task's tile/row. This is DATA the user picked, not product
   * copy — the design language's "no emojis" rule governs our prose and chrome (`docs/product/DESIGN.md`),
   * not a glyph someone deliberately set on their own task. Unset falls back to a house icon.
   */
  glyph: z.string().max(8).optional(),
  /** Principals responsible for the task (`user:<id>` / `agent:<id>`). Empty = unassigned. */
  assignees: z.array(TaskAssignee).default([]),
  /** Ids of the projects this task belongs to. A task may belong to many; a project holds none. */
  projects: z.array(Id).default([]),
  /**
   * Ids of tasks that must finish before this one can proceed. The INVERSE (`blocks`) is derived by the
   * index — see the module header on one-way storage.
   */
  blockedBy: z.array(Id).default([]),
  /** Free-form labels. Open vocabulary; the index makes them filterable. */
  labels: z.array(z.string()).default([]),
  startAt: Timestamp.optional(),
  dueAt: Timestamp.optional(),
  /** Set when the task reaches a closed status; cleared if it reopens. */
  closedAt: Timestamp.optional(),
  /**
   * The thread doing the work, when one exists: a task's work log is that thread's run, which is why this is a
   * first-class field and not a label.
   */
  threadId: Id.optional(),
  /**
   * The caller's key for the task, a short stable string (`day1.storefront`). A create that gives a key a task of its
   * drive (the platform) or its folder (a host) already has answers that task with `existing: true` and writes nothing,
   * so an agent that repeats a create makes one task. Not `key`: the JSX runtime takes `key` and the code would lose it.
   */
  taskKey: z.string().min(1).max(120).optional(),
  /** Whether a person, an agent or a program (a service token) authored the task (drives subtle affordances only, never authority). */
  createdBy: z.enum(["user", "agent", "program"]).default("user"),
  /** The task's markdown text: a `.md` file, by path relative to the task file's folder. */
  readme: z.string().optional(),
  /** The task's subtasks: `.task.tsx` files, by path relative to the task file's folder, in order. */
  subtasks: z.array(z.string()).optional(),
  /**
   * A proposal's sketch: the file that shows what it will do (a simulated run's run.json, a draft), by path relative
   * to the task file's folder. A simulated sketch is a prediction, never physical evidence.
   */
  sketch: z.string().optional(),
  /**
   * What a proposal asks for: each the shape of one standing grant. Their meaning is checked by the one grant
   * validator (packages/domain/world/proposals.js, grants.js), not here.
   */
  asks: z.array(z.record(z.string(), z.unknown())).optional(),
  /**
   * What a change proposal changes: each design file (`file`, by path relative to the task file's folder), the content
   * id of the version the edit was made from (`base`, SHA-256 hex) and the edited copy (`proposed`). An approval
   * writes each copy over its file while the file is still `base` (packages/domain/world/proposals.js).
   */
  changes: z.array(z.object({ file: z.string().min(1), base: z.string().regex(/^[0-9a-f]{64}$/), proposed: z.string().min(1) })).optional(),
  /** Until when a proposal is offered: past it, it is not offered (it stays a file). */
  expires: Timestamp.optional(),
  /** The person whose approval made the grants (`person:<id>`), when, and the grants' ids. */
  approvedBy: z.string().optional(),
  approvedAt: Timestamp.optional(),
  grants: z.array(z.string()).optional(),
  createdAt: Timestamp.optional(),
  updatedAt: Timestamp.optional(),
}));
export type TaskDoc = z.infer<typeof TaskDoc>;

// ─── The project document (what a `.project.tsx` declares) ─────────────────────────

/**
 * How a directory of tasks renders. These extend the Drive's per-directory view config
 * (`ViewConfig.view` in `home-layout.ts`) rather than forming a task-app-local view switcher, so ANY
 * folder of tasks — including one assembled by hand — can be a board.
 *
 * `board`/`timeline`/`table`/`calendar` are the task-shaped additions; `grid`/`list` are the Drive's
 * existing modes and stay valid here.
 */
export const TaskViewMode = lazySchema(() => z.enum(["board", "timeline", "table", "calendar", "list", "grid"]));
export type TaskViewMode = z.infer<typeof TaskViewMode>;

/** The field a board/table groups its lanes by. */
export const TaskGroupBy = lazySchema(() => z.enum(["status", "priority", "assignee", "project", "label", "due"]));
export type TaskGroupBy = z.infer<typeof TaskGroupBy>;

/**
 * A saved query over the index. Every field is a conjunctive filter; empty/absent = unconstrained.
 * Pure data — the index layer compiles it, so the same saved view works in the web UI and an agent tool.
 */
export const TaskFilter = lazySchema(() => z.object({
  status: z.array(TaskStatus).default([]),
  priority: z.array(TaskPriority).default([]),
  assignees: z.array(TaskAssignee).default([]),
  labels: z.array(z.string()).default([]),
  projects: z.array(Id).default([]),
  /**
   * Free text, matched as a UNION of two mechanisms — stated precisely so a caller is neither promised
   * more than ships nor given less than does:
   *
   *  - a SUBSTRING of the title or the filename (so a prefix like `refac` still finds `Refactor…`), and
   *  - every WORD of the query present in the content index (migration 0344), which covers the task's
   *    BODY and its labels, plus the bodies of any subtasks nested in the same file.
   *
   * What it is not: fuzzy, stemmed, or ranked, and not a substring of the body (`act` does not find
   * `contract`). A document too large to index contributes nothing to the second half —
   * `file_index.state` records that rather than hiding it. See `docs/product/TASKS.md` "Search".
   */
  q: z.string().default(""),
  /**
   * Include tasks in a closed status. Boards hide them by default; a report wants them.
   *
   * **An explicit `status` list overrides this gate.** Asking for `status:["done"]` and getting nothing
   * back because a separate flag defaulted to false is a filter that lies about its own result — the
   * caller named exactly what they wanted. The gate exists to keep finished work off a default board,
   * not to veto an explicit request. Implementations MUST apply that precedence
   * (`deployments/platform/cloudflare/api-worker/src/data/tasks.ts` `listTasks`).
   */
  includeClosed: z.boolean().default(false),
}));
export type TaskFilter = z.infer<typeof TaskFilter>;

/** A named view a project offers (the tabs across the top of a project). */
export const TaskView = lazySchema(() => z.object({
  id: Id,
  name: z.string().default("Board"),
  mode: TaskViewMode.default("board"),
  groupBy: TaskGroupBy.default("status"),
  filter: TaskFilter.default({}),
  /** Explicit lane order (status/priority values, assignee refs…). Empty = the natural order. */
  laneOrder: z.array(z.string()).default([]),
}));
export type TaskView = z.infer<typeof TaskView>;

/**
 * What a `.project.tsx` file declares: the board of its folder (`Launch.project.tsx` is the board of `Launch/`
 * beside it, {@link projectFolderOf}). Its tasks are the tasks in that folder and any task elsewhere that names it
 * ({@link inProject}). Its views are the board's state, in the project's own code.
 */
export const ProjectDoc = lazySchema(() => z.object({
  id: Id,
  name: z.string().default("Untitled project"),
  /** A single user-chosen emoji for the project (see {@link TaskDoc.glyph}). */
  glyph: z.string().max(8).optional(),
  /** The view opened by default — the first entry of `views` when unset. */
  defaultViewId: Id.optional(),
  views: z.array(TaskView).default([]),
  /** Ids of projects nested under this one. Composition, exactly like subtasks. */
  subprojects: z.array(Id).default([]),
  /** The files the project links (a design, a schematic, notes): each a ref, by path from the project file's folder. */
  files: z.array(z.string().min(1)).default([]),
  archived: z.boolean().default(false),
  /** The project's markdown text: a `.md` file, by path relative to the project file's folder. */
  readme: z.string().optional(),
  createdAt: Timestamp.optional(),
  updatedAt: Timestamp.optional(),
}));
export type ProjectDoc = z.infer<typeof ProjectDoc>;

/** The view a project opens with (its `defaultViewId`, else the first, else a plain status board). */
export function defaultViewOf(p: ProjectDoc): TaskView {
  const byId = p.defaultViewId ? p.views.find((v) => v.id === p.defaultViewId) : undefined;
  return byId ?? p.views[0] ?? TaskView.parse({ id: "board", name: "Board" });
}

// ─── On-disk layout ───────────────────────────────────────────────────────────

/**
 * The default home for task + project documents: a VISIBLE folder at the owner's drive root.
 *
 * Not `.commandagi/` — that tree is the synthetic PROJECTION layer (threads, embodiments, `proc`), whose
 * entries are derived from D1/live state and are structurally immutable through the VFS kernel. Tasks
 * are authored bytes that ARE the source of truth. The codebase has already moved authored documents
 * out of `.commandagi` twice for exactly this reason: skills became real files in the owner's own space
 * (migration 0337 — "so they list where every other document of theirs lists"), and integrations moved
 * to a root-level `integrations/` folder. Dotfiles are also hidden by default in the Drive UI, which is
 * the wrong default for the primary documents of an organizer product.
 *
 * Like `integrations/`, this folder is only materialized once the owner actually has something in it —
 * a user who never makes a task never sees it.
 */
export const TASKS_ROOT = "Tasks";

/**
 * The file extensions of a new record. The suffix lets a listing classify a record without running it; a record may
 * also be written in JSX, Python or Rust (`.task.py`, `.project.rs`).
 */
export const TASK_EXT = "task.tsx";
export const PROJECT_EXT = "project.tsx";

/** The `kind` of each document. */
export const TASK_PACKAGE_KIND = "task";
export const PROJECT_PACKAGE_KIND = "project";

/** `Ship it.task.tsx`, `Ship it.task.py` → `Ship it` (the stem its `.md` and its subtask folder are named after). */
export function recordStem(fileName: string): string {
  const base = fileName.split("/").pop() ?? fileName;
  const code = /\.(task|project)\.(tsx|jsx|py|rs)$/i.exec(base);
  return code ? base.slice(0, code.index) : base;
}

/** Where a new task's or project's text goes, relative to its folder: `Ship it.task.tsx` → `Ship it.md`. */
export function readmeNameFor(fileName: string): string {
  return `${recordStem(fileName)}.md`;
}

/** The folder a task keeps its subtasks in, relative to its folder: `Ship it.task.tsx` → `Ship it`. */
export function subtaskDirFor(fileName: string): string {
  return recordStem(fileName);
}

/** Resolve a path relative to a document's folder (`dir`) to a folder-rooted path; refuses to leave the root. */
export function resolveRelative(dir: string, rel: string): string {
  const out = dir ? dir.split("/").filter(Boolean) : [];
  for (const seg of rel.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (!out.length) throw new Error(`${rel} leaves the folder it is relative to`);
      out.pop();
    } else out.push(seg);
  }
  return out.join("/");
}

/**
 * Make a title safe as a single Drive path segment, then suffix it. Drive paths are slash-separated, so
 * a slash in a title would silently fabricate a directory level; a leading dot would hide the document.
 *
 * This returns a CANDIDATE, not a guaranteed-free name: two tasks called "Fix the bug" produce the same
 * string, and the caller must dedupe against the target directory the way `Drive.copyFile` already does
 * (probe `fileNameTaken`, suffix, retry). That is safe to do precisely because a task's identity is
 * {@link TaskDoc.id} and never its filename — renaming or suffixing a file breaks no link.
 */
export function taskFileName(title: string, ext: string = TASK_EXT): string {
  const base = (title || "")
    .replace(/[/\\]/g, "-")
    // Control characters, including NUL: a raw NUL makes grep/`git diff` skip a file SILENTLY
    // (docs/operations/ENGINEERING_LESSONS.md), so it must never reach a filename. Written with \u escapes
    // so this source file cannot itself contain one.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 120)
    .trim();
  return `${base || "Untitled"}.${ext}`;
}

/** The `.project.tsx` filename for a project name. */
export function projectFileName(name: string): string {
  return taskFileName(name, PROJECT_EXT);
}

// ─── A project is a folder ────────────────────────────────────────────────────

/**
 * The folder a project is (docs/formats.md § a project is a folder): `Ops/Launch.project.tsx` → `Ops/Launch`, the
 * folder beside its file named after it, as a task keeps its subtasks in the folder named after it.
 */
export function projectFolderOf(projectPath: string): string {
  const i = projectPath.lastIndexOf("/");
  const stem = recordStem(projectPath);
  return i < 0 ? stem : `${projectPath.slice(0, i)}/${stem}`;
}

/** Whether a task is in a project: its file is at or under the project's folder, or it names the project. */
export function inProject(
  task: { path: string; projects?: readonly string[] },
  project: { path: string; id: string },
): boolean {
  return !!task.projects?.includes(project.id) || task.path.startsWith(`${projectFolderOf(project.path)}/`);
}
