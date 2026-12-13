/** The humanoid harness (sim-humanoid.js). */
export const GOAL_KINDS: readonly string[];
export const HUMANOID_JOINTS: readonly string[];
/** A steer goal's ranges (docs/fpv-walker.md § the `steer` goal): speeds in m/s, `seconds` its most, `hold` its default. */
export const STEER: Readonly<{ forward: readonly [number, number]; side: readonly [number, number]; seconds: number; hold: number }>;
export const HUMANOID_GAIT: Readonly<Record<string, number>>;
export function goalProblem(goal: Record<string, unknown>): string | null;
/** Where a sitter stands before it sits: `stand` (its back to the seat) and `pre`, 30 cm further out. */
export function seatApproach(goal: { seat: number[]; facing: number }, thigh: number): { stand: [number, number]; pre: [number, number] };
export function thighOf(scene: unknown, unit: string): number | null;
/** The people of a placed scene sent where they cannot go. */
export function humanoidRouteProblems(scene: unknown): { person: string; policy: string; goal: number; do: string; at: [number, number]; why: "inside" | "no way" }[];
export function humanoidProblems(policy: Record<string, unknown>, scene: { constraints: Set<string>; units: Set<string> | Map<string, unknown> }): string[];
export function humanoid(spec: Record<string, unknown>, ctx: { layout: unknown; scene: unknown }): { state: Record<string, unknown>; act(input: { t: number; frame: Float64Array; sensors?: unknown[] }): { commands: Record<string, unknown>[]; predict: Record<string, unknown>; phase: string } };
