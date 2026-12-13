/** Types for engineering.mjs: what the engineering worker's Workflow (deployments/platform/cloudflare/engineering-worker) calls. */
export declare function runJob(o: { door: string; token: string; root: string; edge?: unknown; log?: (line: string) => void; place?: string | null; fetchImpl?: typeof fetch; [option: string]: unknown }): Promise<{ id: string; state: string; verdict: string | null; steps: unknown[]; progress: unknown[] }>;
export declare function typeOfFile(name: string): string;
export declare function planOf(plan: unknown): string[];
export declare function jobVerdict(steps: { name: string; state?: string; verdict?: string | null }[]): string;
export declare const STEP_LIMITS: Record<string, { usd: number; minutes?: number; turns?: number }>;
