/** Articulated simulated animals: species definitions, procedural .3d.tsx models, and animal control policy. */

export const ANIMAL_SPECIES: Readonly<Record<string, Record<string, unknown>>>;
export const ANIMAL_IDS: readonly string[];

export function animalDefinition(speciesId: string, overrides?: Record<string, unknown>): Record<string, unknown>;
export function animalModelSource(speciesId: string): string;
export function animalProblems(p: Record<string, unknown>, ctx: { units: Set<string> | Map<string, unknown> }): string[];
export function animalPolicy(spec: Record<string, unknown>, ctx: { scene: Record<string, unknown>; layout: unknown }): {
    state: Record<string, unknown>;
    act(input: { t: number; frame?: Float64Array; sensors?: unknown[] }): { commands: Record<string, unknown>[]; predict: Record<string, unknown>; phase: string };
    save(): Record<string, unknown>;
    load(saved: Record<string, unknown>): void;
};
