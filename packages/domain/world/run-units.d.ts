/** Types for run-units.js (a unit's motion in one run; docs/worlds-and-runs.md § the design's units). */
import type { NodeMotion } from './pose.js';

export interface UnitRecord {
    t: string;
    src?: string;
    kind?: string;
    status?: string;
    values?: Record<string, number>;
    [k: string]: unknown;
}
/** A unit's records in one run, by channel id. */
export type UnitTrack = Record<string, readonly UnitRecord[]>;
export interface UnitDefinition {
    name?: string;
    links?: ReadonlyArray<Record<string, unknown>>;
    channels?: ReadonlyArray<unknown>;
    dynamics?: unknown;
}

export function unitTracks(
    run: { reality?: string } | null | undefined,
    streams: ReadonlyArray<{ id: string; unit?: string | null; channel?: string | null; records?: readonly UnitRecord[] }>,
): { units: Record<string, UnitTrack>; refused: string[] };
export function stateTimes(units: Record<string, UnitTrack> | null | undefined): number[];
export function simulatedValues(definition: UnitDefinition, uid: string, fields: readonly string[], row: readonly number[]): Record<string, Record<string, number>>;
export function unitPoseInRun(args: {
    unit: { uid: string; position?: number[]; rotation?: number };
    definition: UnitDefinition;
    channels?: ReadonlyArray<unknown>;
    run: { reality?: string } | null | undefined;
    tracks?: UnitTrack | null;
    sim?: { fields: readonly string[]; row: readonly number[] } | null;
    t: number;
}): { nodes: { nodes: Map<string, NodeMotion> } | null; unknown: string[]; [k: string]: unknown };
