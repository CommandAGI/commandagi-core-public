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
