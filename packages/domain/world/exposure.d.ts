import type { ResolvedGraph } from './graphs.js';

export const EXPOSURE_CLASSES: readonly string[];
export const EXPOSURE_DEPTH: number;
export const EXPOSURE_MAX_DEPTH: number;
export const EXPOSURE_MAX_NODES: number;

export interface SanctionList { list: string; issuer: string; entries: number | null; joined: number | null; unjoined: number | null; noIds: number | null }
export interface Sanctions { bySubject: Map<string, Record<string, string>[]>; lists: SanctionList[]; problems: { source: string; error: string }[] }
export function sanctionsOf(read: (path: string) => Promise<string | null | undefined> | string | null | undefined, lists?: string[]): Promise<Sanctions>;

export interface ExposureStep {
  from: string; to: string; walk: 'up' | 'down';
  edge: { from: string; to: string; kind: string; class: string | null };
  valid_from: string; valid_to: string; observed_through?: string; evidence: string; source: string;
}
export interface ExposureEntry {
  entity: string; kind: 'sanctioned-by'; class: string; list: string; issuer: string; entry: string; name: string;
  programmes: string; listed: string; delisted: string; via: string; evidence: string; source: string; file: string;
}
export interface Exposure {
  entity: string; label?: string; depth: number; walk: 'up' | 'down' | null; path: ExposureStep[]; entry: ExposureEntry;
  window: { from: string; until: string; endedBy?: string; never?: string }; holds?: boolean;
  flows: { from: string; to: string; kind: string; quantity: number; unit?: string; at?: string; until?: string; evidence: string; source: string }[];
}
export interface ExposureAnswer {
  node: string; label?: string; exposed: boolean; exposures: Exposure[];
  unknown: { node: string | null; reason: string }[]; cut: { node: string; reason: string }[];
  walked: { nodes: number; reads: number; depth: number; walks: string[] }; notWalked: Record<string, number>;
  lists: (SanctionList & { note: string })[];
}
export function exposure(node: string, opts: {
  around: (id: string) => Promise<Pick<ResolvedGraph, 'nodes' | 'edges' | 'problems'> | null> | Pick<ResolvedGraph, 'nodes' | 'edges' | 'problems'>;
  sanctions: Sanctions; depth?: number; direction?: 'up' | 'down' | 'both'; at?: string; maxNodes?: number;
}): Promise<ExposureAnswer>;
