/** Types for quality.js, the arithmetic of a record's quality (docs/records.md § 3). */
export type Uncertainty =
  | "exact"
  | "unknown"
  | number
  | { sd: number; lo?: number; hi?: number }
  | { half: number }
  | { lo: number; hi: number }
  | { rel: number };
export interface Coverage { share: number; of: string }
export declare function toSd(u: unknown, value?: number): number | null;
export declare function fromSd(sd: number | null | undefined): Uncertainty;
export declare function halfLastDigit(value: number): number | null;
export declare function defaultU(kind: string | undefined, value: unknown, opts?: { tick?: number }): Uncertainty;
export declare function combine(partials: number[], sds: (number | null)[], opts?: { correlated?: boolean }): number | null;
export declare function seedOf(keys: readonly string[]): number;
export declare function prng(seed: number): () => number;
export declare const MIN_SAMPLES: number;
export declare function sample(
  f: (values: any[]) => number | number[],
  inputs: { value: number | number[]; u: unknown }[],
  opts?: { n?: number; keys?: readonly string[] },
): { mean: number | number[]; sd: number | number[] } | null;
export declare function toBounds(u: unknown, value: number): [number, number] | null;
export declare const ival: Readonly<Record<"add" | "sub" | "mul" | "div" | "mid", (a: [number, number], b: [number, number]) => [number, number]> & { scale(a: [number, number], k: number): [number, number] }>;
export declare function recordId(thread: string | undefined, key: string): string;
export declare function ancestorsOf(input: { thread?: string; record: unknown }): Set<string>;
export declare function sharesAncestor(inputs: { thread?: string; record: unknown }[]): boolean;
export declare function drift(sd: number | null, opts: { dtSeconds: number; d?: number; v?: number }): number | null;
export declare function coverageOf(coverages: (Coverage | null | undefined)[], opts?: { how?: "min" | "product" }): Coverage | null;
export declare function statusOf(statuses: (string | null | undefined)[]): string | null;
export declare function assertionOf(sources: { holder?: string | null; assertion?: string | null }[], opts?: { agree?: boolean }): string | null;
export declare function clockOf(clocks: ({ sd: number } | null | undefined)[]): { sd: number } | null;
export declare function latencyOf(at: string, computedAt: string): number | null;
export declare function normalCdf(z: number): number;
