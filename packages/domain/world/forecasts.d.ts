/** Types for forecasts.js (Augury's forecast stream, docs/forecasts.md). */
import type { AnchorFacts, AnchorProof, Transaction } from './anchors.js';
export declare const P_MIN: number;
export declare const P_MAX: number;
export declare const OUTCOMES: readonly ['yes', 'no', 'void'];
/** The stream a run carries a forecast track record on (`streams/forecasts@<replica>/records.jsonl`). */
export declare const FORECASTS: { readonly id: 'forecasts'; readonly dir: 'out'; readonly medium: 'records'; readonly format: 'forecast' };
export declare const CHECK_OPS: readonly ['<', '<=', '>', '>=', '==', '!='];
/** The rule as a program runs it: at `closes`, the value at `read` (a JSON pointer) of `source`'s JSON, compared with `value`. */
export interface Check { source: string; read: string; op: (typeof CHECK_OPS)[number]; value: number | string | boolean }
export declare function validateCheck(c: unknown): Check;
export declare function jsonPointer(doc: unknown, pointer: string): { found: boolean; value?: unknown };
export declare function checkResult(check: Check, doc: unknown): { result: 'yes' | 'no'; value: unknown } | { result: 'void'; why: string };
export interface Forecast { id: string; question: string; rule: string; p: number; closes: string; basis?: string[]; by?: string; check?: Check }
export interface Outcome { forecast: string; result: 'yes' | 'no' | 'void'; at: string; basis?: string[] }
export declare function validateForecast(f: unknown): Forecast;
export declare function validateOutcome(o: unknown): Outcome;
export declare const forecastRecord: (r: { t: string; seq: number; src?: string } & Forecast) => { t: string; seq: number; src: string; kind: 'note'; forecast: Forecast };
export declare const outcomeRecord: (r: { t: string; seq: number; src?: string } & Outcome) => { t: string; seq: number; src: string; kind: 'note'; outcome: Outcome };
export declare const logLoss: (p: number, yes: boolean) => number;
export declare const brier: (p: number, yes: boolean) => number;
export interface TrackedForecast { id: string; seq: number; t: string; p: number; question: string; rule: string; closes: string; check?: Check; basis?: string[]; by?: string; standing: 'open' | 'void' | 'scored' | 'unproven'; why?: string; result?: 'yes' | 'no' | 'void'; sealSeq?: number; anchoredAt?: string }
export declare function readTrack(streamText: string, o: { seals: { covered: Map<number, number>; seals: Array<{ seq: number; hash: string; valid: boolean }> }; anchored?: Map<string, string> }): { forecasts: TrackedForecast[]; problems: string[] };
export interface Calibration { from: number; to: number; n: number; meanP: number | null; hitRate: number | null }
export declare function scoreTrack(forecasts: TrackedForecast[], o?: { bins?: number }): { n: number; brier: number | null; logLoss: number | null; baseline: number; calibration: Calibration[] };
export interface SealAnchor { seq: number; hash: string; valid: boolean; anchor: AnchorFacts | null }
export declare function anchoredTrack(streamText: string, o: { proof: (hash: string) => Promise<AnchorProof | null>; transaction?: ((cluster: string | null, signature: string) => Promise<Transaction | null>) | null; registry?: string | null; submitters?: string[] }): Promise<{ forecasts: TrackedForecast[]; problems: string[]; seals: SealAnchor[]; score: ReturnType<typeof scoreTrack> }>;
