/** Types for engineering-agents.mjs: the subagents the engineering worker's child Workflow runs by name. */
export declare const AGENTS: Record<string, (edge: unknown, args: Record<string, unknown>) => Promise<unknown>>;
