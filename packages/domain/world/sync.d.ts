/** Types for sync.js (docs/sync.md): the clock, strands, the thread's order, erasures, versions and the plan. */
import type { Stream, StreamRecord } from './streams.js';
export declare const ANCESTORS: number;
export declare const REPLICA: RegExp;
export declare function hlc(ms: number, n?: number): string;
export declare function hlcParts(value: string): [number, number];
export declare function tick(last: string | null | undefined, wallMs: number): string;
export declare function later(a: string | null | undefined, b: string | null | undefined): string | null;
export declare function clockOf(record: { hlc?: unknown; t?: unknown }): string;
export declare function clockSuspect(value: string, wallMs: number, boundMs?: number): boolean;
export declare function recordSalt(): string;
export declare function strandFolder(stream: string, replica: string): string;
export declare function strandOf(name: string | null | undefined): { stream: string; replica: string } | null;
export declare function strandFile(path: string): { run: string; folder: string; stream: string; replica: string } | null;
export declare function strandCopyFile(path: string): { run: string; folder: string; stream: string; replica: string } | null;
export declare function writerOf(path: string): string | null;
export declare function isGrowing(path: string): boolean;
export declare function isConflictCopy(path: string): boolean;
export declare function conflictPath(path: string, id: string): string;
export declare const TRASH_DIR: string;
/** Where a version a settled file replaced is kept in a drive's Trash: `Trash/<when> <8 hex of its id>/<path>`. */
export declare function keptPath(path: string, id: string, now: number): string;
export declare function neverSynced(path: string): boolean;
export declare function replicaHolds(path: string): boolean;
export declare function isEnvFile(path: string): boolean;
export declare const SECRET_FILES: readonly string[];
export declare function isSecretFile(path: string, extra?: readonly string[]): boolean;
export declare const IGNORE_FILE: string;
export declare const IGNORE_DEFAULTS: readonly string[];
export interface IgnoreRule { negate: boolean; test(path: string, isDir?: boolean, names?: readonly string[]): boolean }
export declare function ignoreRules(text: string, folder?: string): IgnoreRule[];
export declare function patternTest(pattern: string): (path: string) => boolean;
export interface TreeHolds { (path: string, isDir?: boolean): boolean; file: string; loaded(path: string): boolean; add(folder: string, text: string): boolean }
export declare function treeHolds(opts?: { rules?: readonly IgnoreRule[] }): TreeHolds;
export declare function eventRef(replica: string, seq: number): string;
export interface Ordered<R = StreamRecord> { ref: string; replica: string; seq: number; hlc: string; record: R }
export declare function strandProblems(replica: string, records: unknown[]): Array<{ ref: string; message: string }>;
export declare function extendsStrand(shorter: string, longer: string): boolean;
export declare function extendsErased(shorter: string, longer: string): Promise<boolean>;
export declare function threadOrder<R extends { seq: number }>(strands: Record<string, R[]>): Array<Ordered<R>>;
export declare function latestClock(strands: Record<string, Array<{ hlc?: string }>>): string | null;
export interface StrandRead<R = StreamRecord> { dir: string; meta: Stream | null; records: R[]; erased?: Array<{ seq: number; hlc?: string }>; [key: string]: unknown }
export interface MergedStream<R = StreamRecord> {
  stream: string;
  meta: Stream | null;
  records: R[];
  order: Array<Ordered<R>>;
  erased: Array<{ ref: string; replica: string; seq: number; hlc?: string }>;
  strands: Array<StrandRead<R> & { replica: string }>;
}
export declare function mergeStrands<R extends { seq: number } = StreamRecord>(strands: Array<StrandRead<R>>): Array<MergedStream<R>>;
export declare const ERASURES: Readonly<{ id: 'erasures'; dir: 'in'; medium: 'records'; format: 'erasures' }>;
export declare function eraseCommand(o: { stream: string; seq: number; by: string; why: string; t?: string }): Record<string, unknown>;
export declare function erasuresOf(records: unknown[]): { allowed: Record<string, Set<number>>; problems: Array<{ seq?: number; message: string }> };
export declare const MARKS_MAX: number;
export declare function markSteps(held: string, next: string): { steps: Array<{ lines: Array<{ at: number; size: number }>; text: string }>; growth: string };
export declare function eraseIn(text: string, seqs: Set<number>): Promise<{ text: string; erased: number[]; refused: number[] }>;
export declare function erasable(record: unknown): boolean;
export declare function eraseRefusalStatus(message: string): 400 | 403 | 409;
export declare function recordContent(record: Record<string, unknown>): string;
export declare function sameStrand(a: string, b: string): Promise<boolean>;
export declare function reconcileStrand(a: string, b: string, allowed?: { a: Set<number>; b: Set<number> }): Promise<{ fork: true } | { fork?: undefined; a: string | null; b: string | null; erased: { a: number[]; b: number[] }; unrecorded: number[]; lines: { a: number; b: number } }>;
/** A version before this one: `[ver, id]`; `id` is null for a removal. */
export type SyncAncestor = readonly [ver: string, id: string | null];
/**
 * What a replica's journal holds for one path. `id` is the SHA-256 of the bytes, hex, or null for a removal that the
 * replica remembers. `open`: no listing showed this version yet, so the next edit replaces it in place.
 */
export interface SyncEntry {
  id: string | null;
  size: number;
  ver: string;
  anc: SyncAncestor[];
  mtime?: number;
  open?: boolean;
}
export type SyncChange = "same" | "made" | "edited" | "removed" | "restored";
export declare function versionId(parents: readonly string[], id: string | null): Promise<string>;
export declare function observe(entry: SyncEntry | undefined, seen: { id: string; size: number; mtime?: number; t?: number } | null, o?: { growing?: boolean }): Promise<{ entry: SyncEntry | undefined; change: SyncChange }>;
export declare function shown<T extends SyncEntry | undefined>(entry: T): T;
export declare function relate(x: SyncEntry | undefined, y: SyncEntry | undefined): 'same' | 'behind' | 'ahead' | 'join' | 'concurrent';
export declare function joined(x: SyncEntry, y: SyncEntry): SyncEntry;
export declare function mergedEntry(x: SyncEntry, y: SyncEntry, id: string, size: number): Promise<SyncEntry>;
export declare function planSync(a: Record<string, SyncEntry>, b: Record<string, SyncEntry>, o?: { ids?: { a?: string; b?: string }; scope?: (path: string) => boolean; holds?: (path: string) => boolean }): { actions: Array<Record<string, unknown>>; problems: Array<{ path: string; replica?: string; message: string }> };
export declare function conflictOf(path: string, x: SyncEntry, y: SyncEntry): Record<string, unknown>;
export declare function mergeKeys(a: unknown, b: unknown): Record<string, unknown> | null;
export declare const EFFECT_PLACE: Record<string, 'home' | 'link' | 'cloud'>;
export declare function homeOf(order: Array<Ordered<Record<string, unknown> & { seq: number }>>): { home: string | null; pending: unknown; seized: unknown; problems: Array<{ ref: string; message: string }> };
export declare function effectDecision(order: Array<Ordered<Record<string, unknown> & { seq: number }>>, ctx: { self: string; cloud?: string; links?: Record<string, string> }, ref: string): { decision: 'run' | 'done' | 'unknown' | 'elsewhere'; by?: string | null; at?: string | null; why?: string };
export declare function firingName(label: string, dueIso: string): string;
export declare function firingDue(everyMs: number, atMs: number): string;
export declare const EFFECTS: Readonly<{ id: 'effects'; dir: 'duplex'; medium: 'records'; format: 'effects' }>;
export declare const HOME_EVENTS: readonly ['open', 'handoff', 'accept', 'seize'];
export declare function homeEvent(event: 'open' | 'handoff' | 'accept' | 'seize', opts?: { to?: string; by?: string; why?: string }): Record<string, unknown> & { src: 'operator'; kind: 'event'; event: string };
export declare function intentRecord(effect: string, what?: Record<string, unknown> & { unit?: string }): Record<string, unknown> & { src: 'operator'; kind: 'event'; event: 'intent'; effect: string };
export declare function commandRecord(forRef: string, fields?: Record<string, unknown> & { by?: string }): Record<string, unknown> & { src: 'operator'; kind: 'command'; for: string };
export declare function outcomeRecord(ofRef: string, result?: { ok?: boolean; detail?: string }): Record<string, unknown> & { src: 'operator'; kind: 'event'; event: 'outcome'; of: string; ok: boolean };
export declare function intentFor<R extends Record<string, unknown> & { seq: number }>(order: Array<Ordered<R>>, effect: string, what: Record<string, unknown>): Ordered<R> | null;
export declare function openIntents<R extends Record<string, unknown> & { seq: number }>(order: Array<Ordered<R>>): Array<Ordered<R>>;
