/** Types for thread-log.js: a thread's timeline as streams of its run (docs/worlds-and-runs.md § a thread's timeline). */
export type LogPart = "lifecycle" | "actuator" | "sensor" | "log" | "billing" | "snapshot" | "trigger" | "record";
export declare const LOG_PARTS: readonly LogPart[];
export declare const LOG_FORMAT: string;
export declare function logStreamId(part: LogPart): string;
export declare function partOfStream(id: string): LogPart | null;
export declare function logChannel(part: LogPart): { id: string; dir: "in" | "out"; medium: "records"; format: string };
export declare function logStrandOf(path: string): { run: string; folder: string; stream: string; replica: string; part: LogPart } | null;
export interface LoggedEvent {
  part: LogPart;
  logSeq: number;
  at: number;
  data: Record<string, unknown>;
}
export declare function logRecord(event: LoggedEvent): {
  t: string;
  src: "operator";
  kind: "event";
  event: LogPart;
  logSeq: number;
  data: Record<string, unknown>;
};
export declare function eventOfRecord(record: unknown): ({ seq: number; at: number; kind: LogPart } & Record<string, unknown>) | null;
