/** The task loop of a thread that mounts tasks (docs/agents.md § the task loop): types for task-loop.js. */
export declare const CLOSED_STATUSES: readonly string[];
export declare const NO_PROGRESS_STOP: number;
export declare const MAX_TURNS: number;
export declare const PER_MOUNT: number;
/** Of several files of one task id in one drive (passes), the one a call by id names: an open one, else the one written last. */
export declare function namedPass<T extends { status: string; updatedAt?: number | string | null }>(passes: readonly T[]): T | null;

/** A mounted task as the loop and the thread's Tasks section see it. */
export interface MountedTask {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueAt: number | null;
  updatedAt: number;
  /** Ids of tasks in the same drive this one waits on. */
  blockedBy: string[];
  assignees: string[];
  labels: string[];
  /** The task file's address: the task's key (two drives may each hold a task of one id). */
  address: string;
  /** The label of the first mount it is in. */
  mount: string;
  /** The start of its `.md` text (open tasks only). */
  excerpt?: string;
  /** Open tasks it waits on (`blockedBy` that are not closed), by title. */
  waitsOn?: string[];
  /** The run id of the thread whose member holds it (`status: doing`), as its file says. */
  threadId?: string | null;
  /** Another thread's hold that stands now (`withHolds`): not workable for this thread. */
  heldElsewhere?: { thread: string; until: number };
}

export interface MountedView {
  tasks: MountedTask[];
  /** Mounts the thread's owner cannot read now, with why: their tasks are left out. */
  unreadable: string[];
  /** Tasks left out of a mount past its first PER_MOUNT (newest kept). */
  truncated: number;
}

export type TaskLoopState = "idle" | "working" | "paused" | "stopped" | "done";

/** What the loop keeps between turns. */
export interface TaskLoopMemory {
  state: TaskLoopState;
  reason?: string;
  /** Each mounted task's version (`status|updatedAt`) at the end of the agent's last turn, by its address. */
  seen: Record<string, string>;
  /** The versions when the current turn began (null: no turn began with a view). */
  atTurnStart: Record<string, string> | null;
  noProgress: number;
  turns: number;
  creditsAtStart: number;
  /** Held from done because a mount did not read or a task was left out: a wake looks again with no task changed. */
  unread?: boolean;
  /** The last line the loop said in the thread, so a repeated pause is not said again. */
  said?: string;
}

export interface TaskLoopPorts {
  /** The mounted work now, as the thread's owner may read it; null when the thread mounts nothing. */
  view(): Promise<MountedView | null>;
  load(): Promise<TaskLoopMemory | undefined>;
  save(memory: TaskLoopMemory): Promise<void>;
  appendSystem(text: string): void;
  /** Wake the thread's agents with a goal (an outside change: the same wake as a trigger's). */
  dispatch(goal: string): void;
  record(data: Record<string, unknown>): void;
  creditsAccrued(): number;
  /** The thread's budget in credits for the loop. */
  budget(): Promise<number>;
  /** Whether an agent turn is running in the thread now. */
  turnInFlight(): boolean;
  paused(): boolean;
}

export declare const isOpen: (t: Pick<MountedTask, "status">) => boolean;
export declare const HOLD_LEASE_MS: number;
/** Another thread's hold on `t` that stands at `now` (the file's `threadId`, its lease from `updatedAt`), or null. */
export declare function holdElsewhere(t: Pick<MountedTask, "status" | "updatedAt" | "threadId">, thread: string | null | undefined, now: number, leaseMs?: number): { thread: string; until: number } | null;
/** Mark each task another thread holds now (`heldElsewhere`); → the view. */
export declare function withHolds<V extends MountedView>(view: V, thread: string | null | undefined, now?: number, leaseMs?: number): V;
export declare const isWorkable: (t: MountedTask) => boolean;
/** Why an open task is not workable, in a few words. */
export declare function holdOf(t: MountedTask): string;
export declare function workOrder(a: MountedTask, b: MountedTask): number;
export declare function taskName(t: MountedTask, view: MountedView): string;
export declare function nextTask(view: MountedView): MountedTask | null;
export declare function continuationGoal(next: MountedTask, view: MountedView): string;
export declare function contextSection(view: MountedView, seen: Record<string, string>): string;

export declare class ThreadTaskLoop {
  constructor(ports: TaskLoopPorts);
  status(): Promise<{ state: TaskLoopState; reason?: string }>;
  contextForTurn(): Promise<string>;
  afterTurn(input: { waitingForHuman: boolean; origin?: string }): Promise<string | null>;
  /** `person`: a person made the change, which alone starts the credit count again while work goes on. */
  onChanged(reason: { mounts?: boolean; person?: boolean }): Promise<void>;
}
