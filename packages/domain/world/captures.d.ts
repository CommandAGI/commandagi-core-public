/** Types for captures.js — the Matrix's captured places as a graph source (`{ "from": "captures" }`, docs/formats.md § graphs). */

export interface CaptureSummary {
    id: string;
    name: string;
    place: { id: string; name: string };
    /** When its photos were taken: `provenance.shot.from`, else the day it names. */
    at: string | undefined;
    shot: { from: string; to: string } | null;
    origin: { latDeg?: number; lonDeg?: number; heightM?: number };
    splats: number;
    levels: number[];
    tiles: number;
    tileM?: number;
    provenance: Record<string, string | number>;
    georeferenceRmsM?: number;
    wallsRmsM?: number;
    run?: string;
}

export function captureSummary(capture: unknown): CaptureSummary | null;

export function capturesSource(
    spec: { path?: unknown },
    io: {
        graphPath?: string;
        read: (path: string) => Promise<string | null | undefined>;
        /** Every file under a folder, at any depth (drive paths). */
        list: (folder: string) => Promise<string[]>;
    },
): Promise<{
    nodes: Array<{ id: string; kind: string; label: string; path?: string; data?: Record<string, unknown>; history?: Array<Record<string, unknown>> }>;
    edges: Array<{ from: string; to: string; kind: string; label?: string; data?: Record<string, unknown> }>;
    problems: Array<{ path?: string; error: string }>;
}>;
