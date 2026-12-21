/** The pool of experience and the router (docs/agent-routing.md): types for the exports of agent-routing.js that TypeScript reads. */
export type RoutingPool = { dim: number; cells: unknown[] };
export declare function createPool(knowledge?: unknown, opts?: { embed?: unknown }): RoutingPool;
export declare const configKey: (m: { cli: string; model?: string | null; effort?: string | null }) => string;
export declare const IMPORTANCE: Record<string, number>;
export declare function route(
  pool: RoutingPool,
  task: { title?: string; text?: string; labels?: string[]; importance?: number },
  members: Array<{ id: string; config: string; model?: string | null; channel?: string }>,
  opts?: Record<string, unknown>,
): { member: string | null; refused?: boolean; refusedBy?: Array<{ member: string; rules: string[] }>; ranked: Array<{ member: string; score: number }> };

export type CapacityClass = 'perishable' | 'marginal';
export declare const CAPACITY_CLASSES: Readonly<{ PERISHABLE: 'perishable'; MARGINAL: 'marginal' }>;

export interface CapacityPoolInput {
  id?: string;
  name?: string;
  config?: string;
  capacityClass?: CapacityClass | string;
  billing?: string;
  kind?: string;
  type?: string;
  channel?: string;
  subscription?: boolean;
  owned?: boolean;
  reserved?: boolean;
  remainingRatio?: number;
  utilizationRatio?: number;
  resetsAtMs?: number | null;
  marginalUsdPerUnit?: number;
  costPerUnit?: number;
  usdPerUnit?: number;
  capabilityScore?: number;
  quality?: number;
  healthy?: boolean;
  tags?: string[];
}

export interface NormalizedCapacityPool {
  id: string;
  capacityClass: CapacityClass;
  remainingRatio: number;
  resetsAtMs: number | null;
  utilizationRatio: number;
  marginalUsdPerUnit: number;
  capabilityScore: number;
  healthy: boolean;
  tags: string[];
}

export type CapacityWorkloadKind = 'interactive' | 'eval' | 'audit' | 'fanout' | 'indexing' | 'general';

export interface CapacityTask {
  kind?: CapacityWorkloadKind | string;
  requiredTags?: string[];
  minCapability?: number;
  estimatedUnits?: number;
  verifiedOutcomes?: number;
}

export interface CapacitySelectionOptions {
  nowMs?: number;
  remainingGrantUsd?: number;
}

export interface CapacityCandidate {
  id: string;
  capacityClass: CapacityClass;
  eligible: boolean;
  ineligibleReason: string | null;
  urgency: number;
  capabilityScore: number;
  capabilityPerDollar: number;
  remainingRatio: number;
  marginalUsdPerUnit: number;
  estimatedCostUsd: number;
  meetsMinCapability: boolean;
  score: number;
}

export interface CapacitySelectionResult {
  selected: NormalizedCapacityPool | null;
  reason: string;
  capacityClass: CapacityClass | null;
  candidates: CapacityCandidate[];
}

export declare function classifyCapacityPool(pool?: CapacityPoolInput | null): NormalizedCapacityPool;
export declare function scorePerishableUrgency(pool?: CapacityPoolInput | null, nowMs?: number): number;
export declare function selectCapacityPool(
  pools: CapacityPoolInput[],
  task?: CapacityTask,
  opts?: CapacitySelectionOptions,
): CapacitySelectionResult;
