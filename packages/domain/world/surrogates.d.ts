/** Types for surrogates.js — neural surrogates of a graph's nodes over time (docs/formats.md § graphs, "predictions"). */

/** A reader of a graph's folder: paths relative to it; a missing file reads null, a missing folder lists nothing. */
export interface FolderReader {
    dirs: (path: string) => Promise<string[]>;
    text: (path: string) => Promise<string | null>;
    bytes: (path: string) => Promise<Uint8Array | null>;
}
/** An episode's rows: numbers over the problem's columns, or (a set problem) each frame's splats, count × 32 bytes. */
export interface Episode { key: string; rows: number[][] | Uint8Array[] }
export interface ProblemData {
    problem: { id: string; context: number; horizon: number; reality: string; drift: number; [k: string]: unknown };
    inputs: string[];
    targets: string[];
    columns: string[];
    episodes: Episode[];
    fingerprint: string;
    /** A set problem: the layout and count of every set it reads. */
    set?: { layout: 'splat32'; count: number };
}
export interface Card { kind: string; problem: string; model: string; error: { test_nrmse?: number; persistence_test_nrmse?: number | null; metric?: 'chamfer_m'; test_chamfer_m?: number; persistence_test_chamfer_m?: number; test_ssim?: number; persistence_test_ssim?: number }; data: { fingerprint: string; episodes: Array<{ stream: string; length: number }>; held_out: string[]; windows: number }; [k: string]: unknown }
export interface Cached { id: string; card: Card; run: Record<string, unknown> }
export interface Surrogate { model: Record<string, unknown>; card: Card; run: string; trained: boolean; check?: string }
export interface DriftCheck { kind: 'drift-check'; nrmse: number; trained_nrmse: number; drift: number; retrain: boolean; reason: string; [k: string]: unknown }
export type Serving =
    | { serve: Surrogate }
    | { check: DriftCheck; model: Record<string, unknown>; latest: Cached; retrain: boolean }
    | { train: true; reason: string };

export const SURROGATE_DRIVER: 'surrogate';
export const MODEL_KINDS: readonly string[];
export const SURROGATE_EVIDENCE: string;
export function predictionsProblem(graph: unknown): string | null;
export function problemOf(graph: unknown, id: string): ProblemData['problem'];
/** An item of a problem's inputs or targets: a node's values, or the values of each edge of a kind (or of the node at one end). */
export type Item = { node: string; values?: string[]; prefix?: string; until?: number } | { edges: string; end?: 'from' | 'to'; values?: string[]; prefix?: string };
export function itemOf(x: unknown): Item | { error: string };
export function itemName(item: Item): string;
export const UNTIL: 'until';
export interface Comparison { target: string; from: string; windows: number; steps: string[]; horizons: Array<{ ahead: number; n: number; rmse: Record<string, number | null>; step: { n: number; rmse: Record<string, number | null> } }> }
export function compareOnHeldOut(entries: Array<{ name: string; s: Surrogate; data: ProblemData }>, opts?: { step?: number }): Comparison;
export function mlpPredict(model: unknown, x: number[]): number[];
export function scores(pred: number[][], truth: number[][], targets: string[]): { n: number; nrmse: number; per: Record<string, { rmse: number; nrmse: number }> };
export function driftDecision(a: { trainedNrmse: number; newNrmse: number; drift: number }): { retrain: boolean; reason: string };
export function fingerprintText(episodes: Episode[]): string;
export function fingerprintOf(episodes: Episode[]): Promise<string>;
export function runsHistory(spec: unknown, io: FolderReader): Promise<{ nodes: Array<{ id: string; history: unknown[] }>; problems: Array<{ path: string; error: string }> }>;
export function problemDataOf(def: unknown, id: string, graph: { nodes: Array<{ id: string }>; edges?: Array<{ from: string; to: string; kind: string; history?: unknown[] }>; problems?: Array<{ source?: string; error: string }> }): Promise<ProblemData>;
export function windows(data: ProblemData): { x: number[][]; y: number[][]; last: number[][]; held: boolean[]; residual: number[] | null; heldEpisodes: string[] };
export function scoreOn(model: unknown, data: ProblemData, opts?: { all?: boolean; limit?: number }): { nrmse: number; error?: number; persistence: number; n: number };
/** Splats as columns (splats.js). */
export interface SplatColumns { count: number; positions: Float32Array; scales: Float32Array; rotations: Float32Array; colors: Float32Array }
export interface SplatCamera { eye: number[]; right: number[]; up: number[]; fwd: number[]; f: number; width: number; height: number }
export function setWindows(data: ProblemData): { at: Array<{ e: number; t: number }>; held: boolean[]; x: Array<{ e: number; t: number }>; residual: null; heldEpisodes: string[] };
export function setPredict(model: unknown, frames: SplatColumns[]): Float64Array;
export function movedSplats(now: SplatColumns, positions: ArrayLike<number>): SplatColumns;
export function setWindowFrames(model: { context: number; horizon: number }, episode: Episode, t: number): { frames: SplatColumns[]; truth: SplatColumns | null };
export function setMetrics(predicted: SplatColumns, now: SplatColumns, truth: SplatColumns, camera: SplatCamera): { chamfer_m: number; persistence_chamfer_m: number; ssim: number; persistence_ssim: number };
export function cardError(card: Card): { error: number; persistence: number | null; metric: 'nrmse' | 'chamfer_m' };
export function cachedSurrogates(io: FolderReader, problemId: string): Promise<Cached[]>;
export function surrogateModel(io: FolderReader, c: Cached): Promise<Record<string, unknown>>;
export function servingSurrogate(data: ProblemData, cached: Cached[], load: (c: Cached) => Promise<Record<string, unknown>>): Promise<Serving>;
export function predict(s: Surrogate, rows: Array<Record<string, number>>): { values: Record<string, number>; horizon: number; from: { surrogate: string; problem: string; run: string } };
export function rolloutFrom(s: Surrogate, data: ProblemData, episode: Episode, index: number, jumps: number): Array<{ ahead: number; index: number; values: Record<string, number>; recorded?: Record<string, number> }>;
export function surrogateOf(s: Surrogate): Record<string, unknown> & { reality: 'surrogate'; model: string; held_out_error: number };
export function predictionAnswer(s: Surrogate, data: ProblemData, opts?: { at?: { episode?: string; index?: number }; horizon?: number }): Record<string, unknown> & { reality: 'surrogate' };
