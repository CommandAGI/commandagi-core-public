/** Types for places.js — label points of a world event's places. */
export const NATURAL_EARTH_SUBDIVISIONS: Readonly<Record<string, readonly [number, number, string]>>;
export const LEXSIMS_SUBDIVISIONS: Readonly<Record<string, readonly [number, number, string]>>;
export const SUBDIVISION_POINTS: Readonly<Record<string, readonly [number, number, string]>>;
export function placePoint(id: string, chokepoints?: Record<string, { at?: readonly [number, number] }>): readonly [number, number] | null;
export function isPoint(p: unknown): boolean;
