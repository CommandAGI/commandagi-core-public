/** A simulation's save (sim-save.js; docs/formats.md § the simulation session). */
import type { SimEngine } from "./sim-engine.js";
export interface SavedSim { scene: string; step: number; history: Array<Record<string, unknown> & { step: number }>; joints: Record<string, [number, number]>; snapshot?: unknown; replays?: string[]; frame: string }
export function sceneDigest(engine: SimEngine): string;
export function saveSim(engine: SimEngine): SavedSim;
export function restoreSim(engine: SimEngine, saved: SavedSim, options?: { devices?: Record<string, unknown>; replay?: boolean }): { ok: true; by: 'snapshot' | 'replay' } | { ok: false; reason: string };
export function savedFrame(saved: SavedSim): Float64Array;
export function plain(v: unknown): unknown;
export function typed(v: unknown): unknown;
