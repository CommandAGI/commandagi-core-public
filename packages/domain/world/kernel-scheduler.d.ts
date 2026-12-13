/** The kernel scheduler (docs/local-platform.md § kernels, the scheduler): types for kernel-scheduler.js. */
import type { KernelPlace } from "./kernels.js";

export declare const EWMA_ALPHA: number;
export declare const HYSTERESIS: number;
export declare const PROBE_FAILURES: number;
export declare const CLOUD_MICROS_PER_SECOND: Readonly<Record<string, number>>;
export declare function cloudPrice(name: string): number | null;
export declare const REFUSED: Readonly<{ private: "private"; memory: "memory"; spend: "spend"; none: "none" }>;
export type Refusal = (typeof REFUSED)[keyof typeof REFUSED];

export interface ScheduledGroup {
  id: string;
  opClass: string;
  /** Units of work (features, or a measured cost). */
  work?: number;
  memoryBytes?: number;
  /** The groups whose bodies this one reads, and whether each such body rereads as itself as BRep text. */
  reads?: { group: string; settled: boolean }[];
  /** What hysteresis remembers this group by (default its id). */
  class?: string;
}

export interface Executor {
  id: string;
  place: KernelPlace;
  memoryBytes?: number;
  usedBytes?: number;
  busyMs?: number;
  /** What a second of its work costs (null: a price not stated, which takes nothing under a spend cap). */
  costPerSecond?: number | null;
  priorMsPerUnit?: number;
  latencyMs?: number;
}

export interface Placement {
  group: string;
  executor: string;
  startMs: number;
  finishMs: number;
  estimateMs: number;
  units: string[];
}

export interface KernelScheduler {
  record(executor: string, opClass: string, work: number, ms: number): void;
  estimate(executor: Executor, opClass: string, work: number, others?: Executor[]): number;
  place(groups: ScheduledGroup[], executors: Executor[], options?: { private?: boolean; spendCap?: number }): { placements: Placement[]; refused: { group: string; why: Refusal }[]; finishMs: number };
  explore(executors: Executor[], opClass: string, options?: { private?: boolean }): string | null;
  probed(executor: string, opClass: string, outcome: number | "failed" | "aborted"): void;
  last(cls: string): string | null;
  measured(executor: string, opClass: string): { msPerUnit: number; samples: number } | null;
}

export declare function createKernelScheduler(options?: { alpha?: number; hysteresis?: number }): KernelScheduler;
