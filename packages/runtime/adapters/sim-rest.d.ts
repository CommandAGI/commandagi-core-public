/** A simulation's rest state (sim-rest.js). */
export interface RestState { sets: Record<string, Record<string, Float64Array>>; bodies: Record<string, number[]> }
export function restGaps(engine: unknown): string[];
export function motion(engine: unknown): number;
export function clothSpeed(engine: unknown): number;
export function restState(engine: unknown): RestState;
export function startAtRest(engine: unknown, state: RestState): boolean;
