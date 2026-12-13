/** The gripper benchmark's brief and scorer: types for gripper-benchmark.js. */
export interface GripperBrief {
  text: string;
  clampForceN: number;
  envelopeMm: readonly [number, number, number];
  material: string;
}
export declare const GRIPPER_BRIEF: Readonly<GripperBrief>;
export declare const GRIPPER_WEIGHTS: Readonly<Record<"identification" | "setup" | "numerics" | "revision" | "manufacturing", number>>;
export interface GripperScore {
  score: number;
  parts: Record<string, { score: number; weight: number; why: string }>;
}
export declare function scoreGripper(design: unknown, brief?: GripperBrief): GripperScore;
export interface GripperSummary {
  n: number;
  done: number;
  scores: number[];
  mean: number;
  sd: number;
  min: number;
  max: number;
  parts: Record<string, number>;
}
export declare function summarizeGripper(results: Array<{ agent: string; score: number; parts?: GripperScore["parts"]; thread?: { state?: string } }>): Record<string, GripperSummary>;
