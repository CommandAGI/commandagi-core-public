/** Types for proposals.js (a suggestion that asks to act is a task with status `proposed`; docs/suggestions.md § proposals). */
import type { GrantScope } from './grants.js';
/** One ask: the shape of one standing grant, its refs relative to the proposal's file. */
export interface Ask {
    world?: string; units?: string[]; channels?: string[]; verbs?: string[];
    folder?: string; files?: string[];
    venues?: string[]; symbols?: string[]; maxQty?: number; maxNotional?: number; perDay?: number;
    hours?: number; note?: string;
}
/** The fields of a proposal on its task (epoch ms for times). */
export interface ProposalDoc {
    id: string; title?: string; status?: string; assignees?: string[]; readme?: string;
    sketch?: string; asks?: Ask[]; expires?: number; approvedBy?: string; approvedAt?: number; grants?: string[];
    changes?: { file: string; base: string; proposed: string }[];
    [field: string]: unknown;
}
/** One change of a change proposal, its refs read from the task's address. */
export interface ProposedChange { n: number; file: string; proposed: string; base: string }
export function changesOf(doc: ProposalDoc | null | undefined, address: string): ProposedChange[];
export function changePlan(doc: ProposalDoc, address: string, now: Record<string, string | null>): { writes: { file: string; proposed: string; expect: string }[]; stale: { n: number; file: string; now: string | null }[] };
export function changeTotals(changes: { diff?: any }[]): { massG: number; cost: Record<string, number> };
export const ASK_FIELDS: readonly string[];
export const PROPOSED: 'proposed';
export const DECLINED: 'declined';
export function isProposal(doc: unknown): boolean;
export function isExpired(doc: ProposalDoc | null | undefined, now?: number): boolean;
export function isOffered(doc: ProposalDoc | null | undefined, now?: number): boolean;
export function approvalWriteRefusal(path: string, before: { approvedBy?: unknown; approvedAt?: unknown } | null, after: { approvedBy?: unknown; approvedAt?: unknown } | null): string | null;
export function isApproved(doc: ProposalDoc | null | undefined): boolean;
export function granteeOf(doc: ProposalDoc | null | undefined): string | null;
export function askScope(ask: Ask, task: string): GrantScope;
export function validateAsk(ask: Ask, opts: { task: string; n?: number }): GrantScope;
export function validateProposal<T extends ProposalDoc>(doc: T, opts: { address: string }): T;
/** POST /devices/grants `body`, and the folder a files or market grant covers (its x-commandagi-folder). */
export function askGrantRequest(ask: Ask, opts: { task: string; principal: string; n?: number }): { body: Record<string, unknown>; folder: string | null };
export function grantMatchesAsk(grant: Record<string, unknown> | null | undefined, ask: Ask, opts: { task: string; principal: string }): boolean;
/** A run as compareRuns reads it: its run.json and its streams (stream.json and the parsed records). */
export interface RunData { run: { started: string; [k: string]: unknown }; streams: { meta: Record<string, any>; records: Record<string, any>[] }[] }
export interface ValueDeviation { max: number | null; rms: number | null; at: number | null; samples: number }
export interface StreamComparison {
    unit: string; channel: string;
    values: Record<string, ValueDeviation>;
    unknown: { from: number; to: number }[];
    unknownMs: number;
    missing?: 'actual' | 'sketch';
}
export function compareRuns(sketch: RunData, actual: RunData | null | undefined): { pairs: StreamComparison[]; worst: { unit: string; channel: string; value: string; max: number; at: number } | null };
export interface Sample { t: number; values: Record<string, number> }
export function alignedPaths(sketch: RunData, actual: RunData | null | undefined): { unit: string; channel: string; sketch: Sample[]; actual: Sample[]; stretches: { from: number; to: number }[]; actualStart: number | null }[];
/** Where a picture may draw unit `uid`'s path of the run that acted, between two moments (epoch ms): [[from, to], …]. */
export function knownBetween(pairs: ReturnType<typeof alignedPaths>, uid: string, from: number, to: number): [number, number][];
/** Where a page makes an ask's grant: its own host, another host on the platform link, or the account; else why not. */
export function grantPlace(scope: GrantScope, where?: { hostId?: string | null; token?: boolean; account?: boolean; linked?: string[] }): { via: 'host' | 'link' | 'account'; host?: string } | { why: 'files-in-cloud' | 'host-unreachable' | 'no-account' | 'nowhere'; host?: string };
/** An account standing grant's body for a host-shaped grant body (and its folder). */
export function accountGrantBody(body: Record<string, any>, now?: number): Record<string, unknown>;
