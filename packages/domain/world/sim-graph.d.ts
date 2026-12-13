/** Types for sim-graph.js — a simulation as a graph source (`{ "from": "sim" }`, docs/formats.md § graphs). */
import type { SimGraph } from './sim-entities.js';

export interface SimSourceSpec {
    /** The design's code file (`<name>.3d.tsx`), relative to the graph's folder. */
    path?: unknown;
    /** A run folder of that design; without it the graph is the scene with no recorded values. */
    run?: unknown;
    /** The moment to read: `end` (the last frame) or a time in seconds (the last frame at or before it). */
    at?: unknown;
    /** A `society` system's id: the graph is its actors and their relations at `at` (society-run.js). */
    system?: unknown;
}

/** One forecast's error over the whole run: steps scored, mean (bias), mean absolute error and RMS. */
export interface ForecastError { n: number; bias: number | null; mae: number | null; rmse: number | null }

export interface SimSourceResult extends SimGraph {
    /** Every `err.<entity>.<target>` field's summary over the run, keyed by that field name. */
    summary?: Record<string, ForecastError>;
    /** With `system` and a run: the moment the actors were read at (its time, engine step and frame). */
    moment?: { t: number; step: number; frame: number; frames: number };
    problems: Array<{ path?: string; error: string }>;
}

export function simSource(
    spec: SimSourceSpec,
    io: {
        graphPath?: string;
        read: (path: string) => Promise<string | null | undefined>;
        readBytes?: (path: string) => Promise<Uint8Array | null | undefined>;
        /** Every file under a folder (project paths), so the run's `streams/sim@<replica>` is found. */
        list?: (folder: string) => Promise<string[]>;
        /** The document a world's code declares. */
        declare: (path: string, text: string) => Promise<unknown>;
    },
): Promise<SimSourceResult>;
