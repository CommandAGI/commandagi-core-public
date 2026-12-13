/** The strategy-search study runner (docs/formats.md § a strategy-search study): types for strategy-search-run.js. */
import type { StudySink } from "./study-run.js";
import type { StrategyRanking, StrategySearchStudy } from "../../domain/world/strategy-search.js";
import type { CheckRecord } from "../../domain/world/studies.js";

export declare function runStrategySearch(
  sink: StudySink,
  options: {
    study: StrategySearchStudy;
    studyRef: string;
    name?: string;
    sweepText: string;
    principal: string;
    replica: string;
    now?: () => string;
    inputs?: Record<string, { ref: string; id: string }>;
  },
): Promise<{ sweep: string; verdict: { status: "pass" | "fail" | "unknown"; best: string | null; checks: CheckRecord[] }; ranking: StrategyRanking }>;
