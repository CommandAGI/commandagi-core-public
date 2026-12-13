/** GPU jobs (gpu-jobs.js; docs/compute.md § GPU jobs). */
export interface GpuJobEntry { id: string; kind: string; fields: Record<string, string>; regions?: string[] }
export interface GpuJobHandle { id: string; place: string; offer: string; execution: string; usdPerHour: number; maxUsd: number; taskSeconds: number; launchedAt: number; [k: string]: unknown }
export interface GpuJobStatus { state: "queued" | "running" | "succeeded" | "failed" | "cancelled"; createdAt: number | null; startedAt: number | null; endedAt: number | null; seconds: number; usd: number; logUri: string | null; message: string | null }
export interface GpuJobSpec { id?: string; offer?: string; maxUsd: number; usdPerHour: number; inputs?: { path: string; bytes?: Uint8Array; key?: string; url?: string }[]; program?: string; outputs?: string[] }
export interface GpuJobPlace {
  start(spec: GpuJobSpec): Promise<GpuJobHandle>;
  status(handle: GpuJobHandle): Promise<GpuJobStatus>;
  wait(handle: GpuJobHandle, options?: { signal?: AbortSignal; pollMs?: number; startWithinSeconds?: number; onState?(state: string, s: GpuJobStatus): void }): Promise<GpuJobStatus>;
  cancel(handle: GpuJobHandle): Promise<GpuJobStatus>;
  finish(handle: GpuJobHandle, options?: { signal?: AbortSignal }): Promise<GpuJobStatus & { result: unknown; coldStartSeconds: number | null }>;
  outputs(handle: GpuJobHandle): Promise<Map<string, Uint8Array>>;
}
export const GPU_SHAPES: Readonly<Record<string, { accelerator: string; cpu: number; memoryGiB: number; gpuMemoryGB: number; regions: string[] }>>;
export const STARTUP_ALLOWANCE_SECONDS: number;
export const MAX_TASK_SECONDS: number;
export function regionFor(entry: GpuJobEntry, offer: string): string | null;
export function gpuForMemory(gb: number): string | null;
export function taskSeconds(o: { usdPerHour: number; maxUsd: number }): number;
export function runsGpuJobs(entry: GpuJobEntry | null | undefined): boolean;
export function gpuJobPlace(entry: GpuJobEntry, options?: { fetchImpl?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void> }): GpuJobPlace | null;
