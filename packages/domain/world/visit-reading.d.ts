/** Types for visit-reading.js, a model agent's reading of a recorded visit (docs/site-analytics.md § reading a session). */
export interface SessionLine { t: string; ts: number; [field: string]: unknown }
export interface SessionDetail {
  session: { sid: string; started: number; ms: number; pages: number; entry: string; exit: string; device?: string | null; country?: string | null; replay: boolean };
  lines: SessionLine[];
}
export interface RecordedEvent { type: number; timestamp: number; data?: any }
export type FindingKind = 'hesitated' | 'rage' | 'left' | 'confused' | 'error' | 'pleased' | 'other';
export interface Finding { sid: string; ts: number; kind: FindingKind; text: string; visits?: number }
export interface Reading { summary: string; findings: Finding[]; change: string }

export declare const clock: (ms: number) => string;
export declare const EVIDENCE_LAYERS: ReadonlyArray<{ id: string; tool: string; what: string }>;
export declare const FINDING_KINDS: readonly FindingKind[];
export declare const FINDINGS_MAX: number;
export declare const SUMMARY_VISITS_MAX: number;
export declare function lineText(line: SessionLine, started: number): string | null;
export declare function sessionText(detail: SessionDetail): string;
export declare function rests(events: RecordedEvent[]): Array<{ label: string; start: number; end: number }>;
export declare function scrolls(events: RecordedEvent[]): Array<{ at: number; end: number; y: number }>;
export declare function recordingMoments(events: RecordedEvent[]): Array<{ at: number; what: string }>;
export declare function recordingText(events: RecordedEvent[], started?: number, options?: { textMax?: number; lines?: SessionLine[] }): string;
export declare const READING_INSTRUCTIONS: string;
export declare const SUMMARY_INSTRUCTIONS: string;
export declare function writeReadingTool(many?: boolean): { name: string; description: string; parameters: Record<string, unknown> };
export declare function readingOf(
  args: unknown,
  sessions: Map<string, { started: number; ms: number }>,
  options?: { many?: boolean; only?: string | null },
): Reading | null;
