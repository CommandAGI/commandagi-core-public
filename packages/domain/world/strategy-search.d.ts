/** Types for strategy-search.js (docs/formats.md § a strategy-search study). */
import type { CheckRecord } from './studies.js';

export declare const STRATEGY_SEARCH: 'strategy-search';
export declare const STRATEGY_RULES: readonly ['expected-value', 'minimax-regret'];
export declare const STRATEGY_GOALS: readonly ['max', 'min'];
export declare const STRATEGY_TIES: readonly ['declared-order', 'lowest-id', 'best-worst-case'];
export declare const TIE_TOLERANCE: number;
export declare const TRIAL_EVENT: 'trial';
export interface StrategyRule { kind: string; goal: string; tie: string }
export interface StrategySearchStudy {
  kind: 'strategy-search';
  part: string;
  interventions?: { id: string; title?: string }[];
  contingencies?: { id: string; weight?: number; title?: string }[];
  rule?: StrategyRule;
  sweep?: { ref: string; quantity: string };
}
export interface TrialRow { intervention: string; contingency: string; value: number }
export interface RankedIntervention { id: string; rank: number; score: number; values: Record<string, number>; regret: Record<string, number>; worst: number }
export interface StrategyRanking {
  ranked: RankedIntervention[];
  best: string | null;
  tie: { tied: string[]; rule: string; broke: boolean };
  missing: { intervention: string; contingency: string }[];
  duplicate: { intervention: string; contingency: string }[];
  unknown: { intervention: string; contingency: string }[];
}
export declare function strategySearchProblems(study: StrategySearchStudy): CheckRecord[];
export declare function sweepRows(records: string | unknown[], quantity: string): TrialRow[];
export declare function rankInterventions(study: StrategySearchStudy, rows: TrialRow[]): StrategyRanking;
export declare function strategySearchVerdict(study: StrategySearchStudy, ranking: StrategyRanking): { status: 'pass' | 'fail' | 'unknown'; best: string | null; ranked: RankedIntervention[]; checks: CheckRecord[] };
