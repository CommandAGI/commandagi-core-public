/** Device-brought behavior and internal systems validation and lowering. */

export function behaviorProblems(behavior: unknown, where?: string): string[];
export function deviceSystemsProblems(systems: unknown, where?: string): string[];
export function deviceBehaviorProblems(def: Record<string, unknown>, where?: string): string[];
export function lowerDeviceSystems(definition: Record<string, unknown>, entry: Record<string, unknown>, existingIds?: Set<string>): Record<string, unknown>[];
export function lowerDeviceBehavior(definition: Record<string, unknown>, entry: Record<string, unknown>, existingPolicies?: Record<string, unknown>[]): Record<string, unknown> | null;
