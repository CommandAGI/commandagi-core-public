/** Types for integrity.mjs: the host's time feed and its seal hand-ins (docs/integrity.md). */
type Fetch = (url: string, init?: RequestInit) => Promise<Response> | Response;
export declare function createBlockFeed(o: {
  settings: () => Promise<Record<string, string | undefined>>;
  platform: () => Promise<{ api?: string | null; apiKey?: string | null }>;
  fetchImpl?: Fetch;
  ttlMs?: number;
}): {
  head(o?: { wait?: boolean }): Promise<ContractHead | null>;
  why(): string | null;
  block(o?: { wait?: boolean }): Promise<{ chain: string; slot: number; hash: string } | null>;
  log(o?: { wait?: boolean }): Promise<{ seq: number; head: string } | null>;
};
export interface ContractHead { seq: number; hash: string; at: number; beacon: { seq: number; chain: string; slot: number; hash: string } | null }
export declare function publicChain(feed: { head(o?: { wait?: boolean }): Promise<ContractHead | null>; why(): string | null }): (pathname: string) => Promise<[number, unknown] | null>;
export declare function createSealRecovery(o: {
  anchors: ReturnType<typeof createAnchors>;
  roots: () => string[];
  skip?: (dir: string) => boolean;
  stateFile: string;
  everyMs?: number;
  log?: (line: string) => void;
  now?: () => number;
}): { start(): Promise<void>; stop(): Promise<void> };
export declare function createAnchors(o: {
  platform: () => Promise<{ api?: string | null; apiKey?: string | null }>;
  fetchImpl?: Fetch;
  everyMs?: number;
  log?: (line: string) => void;
}): {
  add(line: string): Promise<void>;
  flush(): Promise<unknown>;
  hasKey(): Promise<boolean>;
  requeue(hashes: string[]): void;
  waiting(hashes: string[]): boolean;
  held(hashes: string[]): Promise<Set<string>>;
  expedite(hashes: string[]): Promise<{ checkpoint: Record<string, unknown> | null; proofs: Record<string, unknown> } | { refused: string }>;
  stop(): void;
  beacons(logs: Array<{ seq: number; head: string }>): Promise<Record<string, import('../../domain/world/anchors.js').BeaconProof>>;
  proofs(hashes: string[]): Promise<Record<string, unknown>>;
};
