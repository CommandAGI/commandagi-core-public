/** Types for streams.js (devices, channels, runs and their streams; docs/devices.md, docs/worlds-and-runs.md). */
import type { Channel } from './embodiments.js';
export type RunKind = 'session' | 'recipe' | 'thread';
export type RecordKind = 'command' | 'event' | 'ack' | 'reply' | 'state' | 'evidence' | 'note' | 'seal';
export type RecordSource = 'device' | 'sim' | 'operator';
export type Reality = 'physical' | 'simulation';
export declare const REALITIES: readonly ['physical', 'simulation'];
export interface Run {
  id: string;
  /** A ref to the file the run is of (a world, a 3D document, a study …); absent for a conversation about nothing. */
  of?: string;
  /** Written once by the run's home, before its first device or simulator record. */
  reality?: Reality;
  kind: RunKind;
  started: string;
  ended?: string;
  title?: string;
  from?: { run: string; t: string };
  simulator?: { driver: string; settings?: Record<string, number | string | boolean> };
  /** A physical run's approved proposal: a ref to its task file (docs/suggestions.md § proposals). */
  proposal?: string;
  /** A thread's own fields (docs/sync.md § S4). */
  thread?: string;
  visibility?: 'private' | 'unlisted' | 'public';
  description?: string;
  result?: { summary: string; status?: 'ok' | 'error' | 'cancelled'; ref?: string; t: string };
  /** A thread's settings (docs/worlds-and-runs.md § a thread's configuration). Absent `recordStreams`: on. */
  recordStreams?: boolean;
  /** The credits the thread's perception may spend; absent: the platform's default. */
  perceptionBudget?: number;
  geo?: { lat: number; lng: number; label?: string };
  /** The thread this one hangs under (its Drive place, who pays), by the id the platform knows it by. */
  parentThread?: string;
  [key: string]: unknown;
}
export declare const VISIBILITIES: readonly ['private', 'unlisted', 'public'];
export interface Stream {
  run: string;
  unit?: string;
  device?: string;
  channel: string;
  dir: Channel['dir'];
  medium: Channel['medium'];
  format: string;
  /** 'device': the unit seals this stream itself (docs/integrity.md § one key, one chain). */
  seals?: 'device';
  file?: string;
  encoding?: unknown;
  started: string;
  ended?: string;
  spans?: Array<{ started: string; ended?: string; interrupted?: boolean }>;
  [key: string]: unknown;
}
export interface StreamRecord {
  t: string;
  seq: number;
  /** The writer's clock (sync.js tick): every record a replica writes has one; a device's own line may not. */
  hlc?: string;
  src: RecordSource;
  kind: RecordKind;
  [key: string]: unknown;
}
export declare const DIRS: readonly string[];
export declare const MEDIA: readonly string[];
export declare const RUN_KINDS: readonly RunKind[];
export declare const KINDS: readonly RecordKind[];
export declare const MEDIA_FORMATS: readonly string[];
export declare function validateChannels<T extends Channel>(channels: T[], options?: { recorded?: boolean }): T[];
/** A unit's channels: its definition's, tuned by the unit's own; refuses a definition whose limits across buses are wrong. */
export declare function channelsOf<T extends Channel = Channel>(def: { channels?: T[]; coupled?: unknown[] } | null | undefined, unit?: { uid?: string; channels?: Partial<T>[] }): T[];
/** A unit's coupled limits across its servo buses, each joint named `<channel>.<joint>` (protocols/servo.js unitRules). */
export declare function unitCoupledOf(def: { channels?: Channel[]; coupled?: unknown[] } | null | undefined, unit?: { uid?: string; channels?: Partial<Channel>[] }): UnitRule[];
export interface UnitRule { name: string; why: string; forbid: Array<{ joints: Record<string, number>; below?: number; above?: number }> }
export declare function streamId(uid: string | null | undefined, channel: string): string;
export declare function parseStreamDir(name: string): { unit: string | null; channel: string; stream: string; replica: string };
export declare function parseStreamId(id: string): { unit: string; channel: string };
export declare function stamp(t: string | number | Date): string;
export declare function streamPaths(run: string, uid: string | null, channel: string, replica: string, medium?: Channel['medium'], format?: string | null, runDir?: string): { dir: string; meta: string; records: string; media: string | null; data?: string; input: string };
export declare function membersPath(run: string, runDir?: string): string;
export declare function framesChannelOf(channel: { id: string }): Channel;
/** Whether `ref` names a world file (`world.tsx`): a relative path or an address. */
export declare function worldFileRef(ref: unknown): boolean;
export declare function validateRun<T extends Run>(run: T): T;
/** A run of `file` (null: of nothing): its `of` read at `at` names it; a physical run is of a physical world. */
export declare function validateRunOf<T extends Run>(run: T, file: { address?: string; kind?: string } | null, opts?: { at?: string }): T;
/** Why a unit may not join this run of `file` (no reality yet; a physical run not of a physical world), or null. */
export declare function unitMayJoin(run: Run, file: { address?: string; kind?: string } | null): string | null;
export declare function openStream(run: Run, unit: { uid: string; device: string } | null, channel: Channel, t: string, opts?: { format?: string; encoding?: unknown }): Stream;
export declare function validateStream<T extends Stream>(s: T, run: Run): T;
export declare function closeStream<T extends Stream>(s: T, t: string): T;
export declare function rejoinStream<T extends Stream>(s: T, t: string, opts?: { knownUntil?: string }): T;
export declare function interruptStream<T extends Stream>(s: T, knownUntil?: string | null): T;
export declare function streamStatus(s: Stream, opts?: { live?: boolean }): 'open' | 'closed' | 'interrupted';
export declare function isConversation(s: Partial<Stream> | null | undefined): boolean;
export declare function validateRecord<T extends StreamRecord>(r: T): T;
export declare function parseRecords(text: string): { records: StreamRecord[]; problems: Array<{ line: number; message: string }>; erased: Array<{ seq: number; hlc?: string }> };
export declare function serializeRecords(records: StreamRecord[]): string;
export declare function stateAt(records: StreamRecord[], t: number): Record<string, unknown> | null;
export declare const unitKey: (world: string, uid: string) => string;
export declare function parseUnitKey(key: string): { world: string; uid: string };
/** The title a thread its person did not name takes from their first words: the first line, cut at 80 characters. */
export declare function titleFromWords(text: string | null | undefined): string;
