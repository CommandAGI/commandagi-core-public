export interface ConstraintRule { action: string; equals?: Record<string, unknown>; next?: string }
export interface ConstraintMachine { name: string; initial: string; states: Record<string, ConstraintRule[]> }
export interface ConstraintState {
    machines: { machine: ConstraintMachine; state: string }[];
    pending: { token: string; next: string[]; /** The verb whose outcome is unknown, never its payload. */ action?: string } | null;
    /** The person's decisions about dispatches whose outcome was unknown, oldest first (`reconcileConstraint`). */
    reconciled?: { token: string; outcome: "success" | "failure"; by: string; evidence: string; at: number | null }[];
}
export function validateConstraint(machine: unknown): ConstraintMachine;
export function imposeConstraint(current: unknown, machine: unknown): ConstraintState;
export function reserveConstraint(current: unknown, action: string, payload: Record<string, unknown>, token: string): { state: ConstraintState; constrained: boolean };
export function settleConstraint(current: unknown, token: string, outcome: string): ConstraintState;
export function reconcileConstraint(current: unknown, token: string, outcome: "success" | "failure", decision: { by: string; evidence: string; at?: number | null }): ConstraintState;
