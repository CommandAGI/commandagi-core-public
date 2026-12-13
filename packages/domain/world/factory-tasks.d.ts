/** Types for factory-tasks.js: what the api worker's factory evals call (data/factory-evals.ts). */
export type Task = Record<string, any> & { id: string; success: any[]; constraints: { time_limit_s: number }; machines?: any[] };
export type Scene = Record<string, any> & { bodies: any[] };
export interface Trial { scene: Scene; task: Task; draws: { what: string; value: unknown }[] }
export interface Evaluation { success: boolean; checks: unknown[]; failures: unknown[]; why: string[] }
export interface Measures {
  success: boolean; seconds: number; collisions: number; peak_collision_n: number; violations: number; energy_j: number;
  root_path_m: number; hand_path_m: number; trajectory_efficiency: number | null; handling_failures: number; throughput_per_h: number;
}
export declare function taskProblems(task: unknown, scene: unknown): string[];
export declare function instantiate(task: Task, scene: Scene, seed: number): Trial;
export declare function evaluateRun(task: Task, result: Record<string, unknown>): Evaluation;
export declare function runMeasures(task: Task, result: Record<string, unknown>, evaluation: Evaluation): Measures;
export declare function benchSummary(runs: { task: string; measures: Measures }[]): Record<string, unknown>;
