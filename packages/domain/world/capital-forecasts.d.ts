/** Types for the part of capital-forecasts.js the api worker runs: the scorer's pass over a Drive (docs/capital.md § the forecaster and its scorer). */
export interface ScorerPort {
  list(prefix: string): Promise<string[]>;
  text(path: string): Promise<string | null>;
}
export declare function scoreForecasts(
  port: ScorerPort,
  options: { today: string; scoredAt: string; drive?: string; reader?: string },
): Promise<{
  counts: Record<string, number>;
  log: string[];
  writes: { path: string; body: string }[];
  appends: { file: string; append: string; expectSize: number; visibility: "public" | "private" }[];
}>;
