/** The scene's policies beside its engine (sim-policy-step.js). */
export interface PolicyDecision { policy: string; by: string; step: number; t: number; commands: { cmd: Record<string, unknown>; error?: string }[] }
export interface PolicyView { phases: Record<string, string>; predict: { robots: Record<string, unknown>; bodies: Record<string, unknown> }; stopped: Record<string, string>; on: boolean }
export interface PolicySteps {
  readonly size: number;
  on: boolean;
  /** Before each engine step: the decisions made now, their commands applied at this step. */
  tick(): PolicyDecision[];
  view(): PolicyView;
  /** What each policy said of itself last (its decision's `state`). */
  states(): Record<string, unknown>;
  /** The policies themselves. */
  readonly policies: { id: string; by: string; hz: number }[];
  save(): unknown;
  load(state: unknown): void;
}
export function policySteps(engine: unknown, options?: { context?: Record<string, unknown>; admit?: (scene: unknown, by: string, cmd: Record<string, unknown>) => string | null; onAct?: (policy: { id: string; by: string; hz: number }, out: { commands: unknown[]; phase: string; predict: unknown }, t: number) => void; sensors?: (t: number) => unknown[]; privilegedOracle?: boolean }): PolicySteps;
