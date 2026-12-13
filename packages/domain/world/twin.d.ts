/** Types for twin.js (the machine's digital twin during a job; pure). */
export type Vec3 = [number, number, number];
export interface TimelineMove {
    from: Vec3; to: Vec3; type: 'rapid' | 'travel' | 'feed' | 'cut' | 'extrude' | 'retract' | 'laser';
    feed: number | null; line: number; s?: number; power?: number; level: number; t0: number; dt: number;
}
export interface Timeline {
    moves: TimelineMove[]; seconds: number; lines: number; flavor: 'fdm' | 'cnc' | 'laser' | 'unknown';
    bounds: { min: Vec3; max: Vec3 } | null; levels: number[]; untimed: number; rapidMmPerMin: number; warnings: string[];
}
export interface SimState {
    source: 'simulation'; at: Vec3; index: number; fraction: number; line: number; type: TimelineMove['type'];
    feed: number | null; s: number | null; progress: number; seconds: number; total: number; done: boolean;
}
export interface TwinRecord { t: string; kind: string; src?: string; status?: string; values?: Record<string, number>; offset?: { x?: number; y?: number; z?: number }; line?: string; text?: string; verb?: string; program?: string; progress?: number; frame?: string; error?: string; event?: string; level?: string; seq?: number; by?: string }
export interface LiveState {
    source: 'live'; status: string; at: Vec3 | null; frame: 'machine' | 'work' | null;
    /** The work offset that puts a machine position in the program's frame, or null when none was read. */
    offset: Vec3 | null;
    /** Where `offset` was read: the controller's reported WCO (kept until an offset changes), or its `$#` answer for `wcs`. */
    offsetFrom: 'report' | 'parameters' | null;
    /** The work coordinate system the commands sent selected (G54 … G59.3), or null when none was. */
    wcs: string | null;
    /** The reported position in the program's work frame (`at` for WPos, `at − offset` for MPos with WCO), or null. */
    workAt: Vec3 | null;
    since: string | null;
    sent: number; sentSinceInput: number; program: string | null; lastCommand: string | null;
    values: Partial<Record<'spindle' | 'spindleTarget' | 'laser' | 'nozzle' | 'nozzleTarget' | 'bed' | 'bedTarget' | 'feedOverride', number>>;
    progress: number | null; alarms: { t: string; text: string }[]; unknown: boolean;
    line?: number | null; of?: number; text?: string;
}
export interface Deviation { mm: number; line: number; over: boolean }
export type Annotation =
    | { kind: 'simulated'; level: 'info' }
    | { kind: 'line'; level: 'info'; line: number; of: number | null; text: string | null }
    | { kind: 'feed'; level: 'info'; mmPerMin: number; commanded?: boolean }
    | { kind: 'spindle'; level: 'info'; rpm: number | null; target: number | null }
    | { kind: 'laser'; level: 'info'; power: number }
    | { kind: 'extruder'; level: 'info'; nozzle: number | null; target: number | null; bed: number | null; bedTarget: number | null }
    | { kind: 'progress'; level: 'info'; fraction: number }
    | { kind: 'alarm'; level: 'error'; text: string; t: string }
    | { kind: 'deviation'; level: 'warn'; mm: number; line: number }
    | { kind: 'unknown'; level: 'warn'; since: string | null }
    | { kind: 'sent'; level: 'info'; text: string };
export const ASSUMED_RAPID_MM_PER_MIN: number;
export function assumedRapidNote(stream: string): { src: "sim"; kind: "note"; text: string; values: { assumedRapidMmPerMin: number } };
export function assumedRapids(streams: { stream: string; records?: { kind?: string; values?: Record<string, unknown> }[] }[] | null | undefined): { stream: string; rate: number }[];
export const DEVIATION_TOLERANCE_MM: number;
export function programTimeline(text: string, opts?: { rapidMmPerMin?: number; laserMax?: number }): Timeline;
export function simulateAt(timeline: Timeline, seconds: number): SimState | null;
export function pointSegment(p: Vec3, a: Vec3, b: Vec3): number;
export function twinFromRecords(records: readonly TwinRecord[] | null | undefined, t?: number): LiveState;
export function commandLines(text: string): { line: number; text: string }[];
export function deviation(timeline: Timeline, twin: { at: Vec3 | null; frame: string | null; workAt?: Vec3 | null } | null, line: number | null | undefined, opts?: { tolerance?: number }): Deviation | null;
export function liveLine(program: string, twin: LiveState | null): { line: number | null; text?: string; index: number; of: number; progress: number };
export function annotate(state: SimState | LiveState | null, opts?: { program?: { text: string; lines: number } | null; dev?: Deviation | null; feed?: number | null; laserMax?: number }): Annotation[];
