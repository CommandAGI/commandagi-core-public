/** A thread's agent members work its mounted tasks (docs/agent-clis.md § a thread's agent members): types for the exports of thread-tasks.js that TypeScript reads. */
import type { MountedTask, MountedView } from "./task-loop.js";

export interface PlannedMember {
  id: string;
  principal: string;
  cli: string;
  signIn?: string | null;
  kind?: string | null;
  installed: boolean;
  signedIn: boolean;
  missing?: boolean;
  via?: string;
  model?: string | null;
}
export interface PlannedStart {
  agent: string;
  task: string;
  how: "claim" | "continue" | "move" | "take";
  from?: string;
}
export interface MemberPlan {
  starts: PlannedStart[];
  releases: Array<{ task: string; agent: string; reason: string }>;
  forget: Array<{ task: string; agent: string; why: string }>;
  states: Record<string, string>;
  withheld: Array<{ task: string; why: string; agents: string[] }>;
}
export declare const NO_PROGRESS_TURNS: number;
export declare const retryWait: (failures: number, opts?: { first?: number; max?: number }) => number;
export declare const signInSlot: (m: { via?: string; id: string; signIn?: string | null; cli: string }) => string;
export declare const pausedState: (state: string) => boolean;
export declare const pausedUntil: (state: string, limit: unknown, now: number) => number | null;
export declare function planMemberTurns(input: {
  members: PlannedMember[];
  tasks: MountedTask[];
  /** The planning thread's run id: a task whose file names another thread as its holder is that thread's. */
  thread?: string | null;
  /** How long another thread's hold stands after its `updatedAt` (task-loop.js HOLD_LEASE_MS). */
  leaseMs?: number;
  claims?: Map<string, { agent: string }>;
  busy?: Set<string>;
  stalled?: Set<string>;
  limits?: Record<string, unknown>;
  policy?: unknown;
  concurrency?: Record<string, number>;
  hostCap?: number;
  running?: number;
  perSignIn?: Record<string, number>;
  now?: number;
  waiting?: Map<string, number>;
  choose?: ((task: MountedTask, members: PlannedMember[]) => string | null | { refused: string }) | null;
}): MemberPlan;
type Doc = { status?: string; assignees?: string[]; updatedAt?: number; threadId?: string };
export declare const claimDoc: <D extends Doc>(doc: D, principal: string, opts: { at: number; thread: string }) => D;
export declare const releaseDoc: <D extends Doc>(doc: D, principal: string, opts: { at: number }) => D;
export declare const moveDoc: <D extends Doc>(doc: D, from: string, to: string, opts: { at: number; thread?: string }) => D;
export declare const heldBy: (doc: Doc | null | undefined, principal: string, thread?: string | null) => boolean;
export declare const taskBranch: (runId: string, taskId: string) => string;
export declare function taskGoal(task: MountedTask, view: MountedView, text?: string): string;
export declare function memberContext(input: { member: { principal: string }; task: MountedTask; view: MountedView; members: number; branch?: string; worktree?: boolean; ready?: string | null }): string;
/** The thread's `tasks` stream: a channel for a run's recorder (`streams/tasks@<replica>/`). */
export declare const tasksStream: Readonly<{ id: string; dir: string; medium: string; format: string }>;
export declare function tasksCommand(verb: "start" | "claim" | "move" | "release" | "stop" | "review", fields: Record<string, unknown>): Record<string, unknown>;
export declare function tasksEvent(event: string, fields?: Record<string, unknown>): Record<string, unknown>;
