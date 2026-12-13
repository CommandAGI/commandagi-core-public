/** The ways a person walks (sim-paths.js). */
export const WALK: Readonly<{ cell: number; band: [number, number]; body: number; clear: number; margin: number; maxCells: number }>;
export interface WalkMap { x0: number; y0: number; cell: number; nx: number; ny: number; dist: Float32Array; key?: string }
type Pose = (id: string) => { p: number[]; q: number[] } | null;
export function walkMap(scene: unknown, options?: { pose?: Pose | null; skip?: Set<string> | null; ground?: unknown[]; around?: number[][] }): WalkMap;
export function mapFor(scene: unknown, pose: Pose, t?: number, options?: { held?: Set<string> | null; ground?: { key: string; bodies: unknown[] } | null; ends?: number[][] | null }): WalkMap;
export function groundAt(bodies: unknown[] | null | undefined): (x: number, y: number) => number | null;
export function clearance(map: WalkMap, at: [number, number] | number[]): number;
export function planWalk(map: WalkMap, from: number[], to: number[]): { points: [number, number][]; error?: undefined } | { error: "inside" | "no way"; clearance?: number; points?: undefined };
export function routineProblems(scene: unknown, how: { seatApproach(goal: Record<string, unknown>, unit: string): { stand: number[]; pre: number[] }; startOf(unit: string): number[] | null }): { person: string; policy: string; goal: number; do: string; at: [number, number]; why: "inside" | "no way" }[];
