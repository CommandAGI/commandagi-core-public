/** The simulation session (sim-session.js; docs/formats.md § the simulation session). */
import type { SavedSim } from "./sim-save.js";
export interface SimCapabilities { verbs: string[]; rest: boolean; save: boolean; compile: boolean; record: boolean }
export interface SimCommandResult { step?: number; t?: number; effective?: Record<string, unknown>; state?: unknown; read?: any; error?: string }
/** What the scene's policies show at a frame (they run in the host, sim-policy-step.js): each one's phase, its ghost, why one stopped, and whether they run. */
export interface SimPolicies { phases: Record<string, string>; predict: { robots: Record<string, unknown>; bodies: Record<string, unknown> }; stopped: Record<string, string>; on: boolean }
export interface SimFrame { epoch: number; t: number; step: number; taken: number; asleep: boolean; sps: number; view?: any; frame?: Float64Array; policies?: SimPolicies; /** In a scene with people: the units hidden now (docs/fpv-walker.md § decisions 5). */ ghosts?: string[]; [k: string]: unknown }
export interface SimStatus { type: "settling" | "kept"; epoch: number; taken?: number; t?: number; kept?: boolean }
export interface SimLoaded { epoch: number; settling: boolean; info: any; hz: number }
export interface SimPort { postMessage(m: unknown, transfer?: Transferable[]): void; onmessage: ((e: { data: any }) => void) | null; onerror?: ((e: { message?: string }) => void) | null; terminate(): void }
export interface SimRunTarget { sink(): unknown; of(): unknown; ofRef?(): string | undefined; title?: string; description?: string; replica?: string; thread?: string; from?(): { run: string; t: number | string }; settings?: Record<string, unknown>; seal?(): Promise<unknown> | unknown }
export interface SimSessionOptions {
  scene?: unknown; values?: Record<string, unknown>; devices?: () => Promise<Record<string, unknown>>; principal?: () => string; run?: SimRunTarget | null;
  /** Null, or why `by` may not give `cmd` (default: the scene's grants, world/sim-agents.js admitCommand). */
  admit?: ((scene: any, by: string, cmd: Record<string, unknown>) => string | null) | null;
  workerUrl?: string; rapierUrl?: string; moduleUrl?: string | null; rest?: boolean; layout?: boolean; WorkerClass?: unknown; port?: (() => SimPort) | null;
  away?: { kind: string; port(): Promise<SimPort> } | null; behindMs?: number; backEveryMs?: number; openMs?: number; moveMs?: number; onPlace?(m: { place: string; moving?: string; why?: string; refused?: string }): void;
  onFrame?(m: SimFrame): void; onCommand?(c: Record<string, unknown>): void; onRun?(run: unknown): void; onStatus?(m: SimStatus): void; onSay?(line: SimLine): void; onError?(e: Error): void; onFail?(e: Error): void;
}
/** A line of a session's conversation (the run's `streams/chat@<replica>/`). */
export interface SimLine { t?: string; from: string; text: string; to?: string[] }
export interface SimLoad<C = unknown> { compiled?: C; source?: unknown; settle?: boolean; values?: Record<string, unknown>; devices?: Record<string, unknown>; files?: Record<string, Uint8Array>; onCompiled?(compiled: C): void; onLoaded?(m: SimLoaded): void }
export interface SimSession {
  readonly layout: any; readonly hz: number; readonly sps: number; readonly tactile: any[]; readonly values: Record<string, unknown>;
  readonly run: any; readonly latest: SimFrame | null; readonly running: boolean; grabbed: string | null; readonly place: string;
  move(to: "away" | "here", why?: string): Promise<boolean>; readonly scene: any;
  command(verb: string, body?: Record<string, unknown>, options?: { by?: string; read?: unknown; opens?: boolean; said?: Record<string, unknown>; act?: (() => Promise<{ step: number; t: number }>) | null }): Promise<SimCommandResult>;
  /** One principal's commands (one decision), recorded together, sent as one message and applied at one step. */
  commands(cmds: Record<string, unknown>[], options?: { by?: string; opens?: boolean }): Promise<SimCommandResult[]>;
  provide(devices: Record<string, unknown>): void;
  inspect(verb: string, body?: Record<string, unknown>): Promise<{ step: number; t: number; state?: unknown }>;
  load<C>(load: SimLoad<C>): Promise<SimSession | null>;
  subscribe(fn: (m: SimFrame) => void): () => void;
  /** A line of the run's conversation; the first opens the run. */
  say(line: { from?: string; text: string; to?: string[] }): Promise<SimLine>;
  conversation(): SimLine[];
  subscribeSay(fn: (line: SimLine) => void): () => void;
  capabilities(): SimCapabilities | null;
  start(options?: { run?: boolean; reason?: string }): Promise<SimSession | null>;
  unload(options?: { forget?: boolean }): void;
  play(): void; pause(): void; step(n?: number): void; speed(x: number): void; reset(): void;
  /** End the run so far and open the next where the world is now (where `run.sink()` says). */
  renew(reason?: string): void;
  bench(steps: number): Promise<{ steps: number; ms: number }>;
  save(): Promise<SavedSim>; restore(state: SavedSim): Promise<boolean>;
  commandLog(): Record<string, unknown>[];
  closeNow(reason?: string): void; close(reason?: string): Promise<unknown>;
}
export function openSimSession(options: SimSessionOptions): SimSession;
export function forecastSim(options: { workerUrl: string; ask: unknown; signal?: AbortSignal; WorkerClass?: unknown }): Promise<any>;
export function measureCellSim(options: { workerUrl: string; ask: unknown; signal?: AbortSignal; WorkerClass?: unknown }): Promise<any>;
