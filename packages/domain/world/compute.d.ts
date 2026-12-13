/** Types for compute.js: the compute pool and placement (docs/compute.md). */
export type Capability = "vm" | "gpu" | "container" | "serverless" | "model" | "device";
export interface Offer { kind: Capability; name: string | null; count: number; price: number | null; unit: "h" | "req" | "Mtok" }
export interface ComputeRow { id: string; service: string; account: string; regions: string[]; capacity: number | null; offers: Offer[]; note: string | null }
export interface PoolEntry { id: string; kind: string; class: string; regions: string[]; capacity: number | null; offers: Offer[]; priority: number; enabled: boolean; entity: string | null; limits: unknown[]; fields: Record<string, string> }
export interface Want { kind: Capability; name?: string; count?: number; region?: string; maxPrice?: number }
export interface Candidate { id: string; kind: string; fields: Record<string, string>; offer: Offer; price: number | null; unit: string; priority: number; health: string }
export const CAPABILITIES: readonly Capability[];
export const PRICE_UNITS: Readonly<Record<string, string>>;
export const KINDS: Readonly<Record<string, { class: "cloud" | "gpu-cloud" | "model" | "owned-host" | "device-cloud"; can: Capability[]; needs: string[]; offers?: readonly Offer[] }>>;
export function parseOffer(text: string): Offer | { problem: string };
export function declaredCompute(rows: string[][]): { declared: ComputeRow[]; problems: string[] };
export function computePool(args: { services: Record<string, unknown[]>; declared: ComputeRow[]; purpose?: string }): { pool: PoolEntry[]; missing: { id: string; why: string }[] };
export function place(args: { pool: PoolEntry[]; want: Want; marks?: Record<string, { state: string; until: number }>; health?: Record<string, "ok" | "degraded" | "down">; inUse?: Record<string, number>; exclude?: string[]; now: number; by?: "price" | "priority" }): { candidates: Candidate[]; why: { id: string; reason: string }[] };
export function placeAndLaunch(args: { pool: PoolEntry[]; want: Want; marks: { get(ids: string[]): Promise<Record<string, unknown>>; put(id: string, mark: unknown): Promise<void> }; health?: Record<string, string>; inUse?: Record<string, number>; now: () => number; by?: "price" | "priority"; launch: (c: Candidate) => Promise<unknown>; repeatable?: boolean; onMove?: (m: unknown) => void }): Promise<{ value: unknown; id: string; offer: Offer; moves: unknown[] } | { unavailable: { id: string; reason: string }[]; moves: unknown[] }>;
