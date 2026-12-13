/** Types for spans.js (the edit path's span recorder). */
export type Executor = "page" | "host" | "service";
export interface SpanTags {
  rev?: string;
  feature?: string;
  action?: string;
  executor?: Executor | string;
  cache?: { hit: number; miss: number };
  rssBytes?: number;
  wasmBytes?: number;
  [tag: string]: unknown;
}
export interface SpanRecord extends SpanTags {
  span: string;
  at: number;
  ms: number;
}
export interface OpenSpan {
  end(more?: SpanTags): SpanRecord | null;
}
export interface SpanRecorder {
  on: boolean;
  now: () => number;
  probe: (() => SpanTags) | null;
  enable(size?: number): SpanRecorder;
  disable(): SpanRecorder;
  span(name: string, start: number, tags?: SpanTags, end?: number): SpanRecord | null;
  begin(name: string, tags?: SpanTags): OpenSpan;
  memory(name: string, sample: { rssBytes?: number; wasmBytes?: number; [k: string]: unknown }, tags?: SpanTags): SpanRecord | null;
  records(): SpanRecord[];
  take(): SpanRecord[];
  clear(): void;
  readonly dropped: number;
  readonly capacity: number;
  jsonl(): string;
}
export function createSpans(options?: { capacity?: number; on?: boolean; now?: () => number }): SpanRecorder;
export const spans: SpanRecorder;
export function percentiles(values: Iterable<number>): { n: number; p50: number | null; p95: number | null; max: number | null };
export interface SpanDrain {
  source: string;
  origin: number;
  on: boolean;
  dropped: number;
  records: SpanRecord[];
}
export interface TimedSpan extends SpanRecord {
  source: string;
  t: number;
  from?: number;
}
export interface SpanTimeline {
  edits: { rev: string; start: number; end: number; ms: number; records: TimedSpan[] }[];
  unplaced: TimedSpan[];
  dropped: Record<string, number>;
}
export function drain(source: string, recorder?: SpanRecorder, on?: boolean): SpanDrain;
export function revisionOf(request: unknown): string | undefined;
export function timeline(drains: readonly (SpanDrain | null | undefined)[]): SpanTimeline;
