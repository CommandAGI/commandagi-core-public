/** Types for sim-entities.js (entities, relations and the economic systems of the simulation format, docs/formats.md § simulations). */
import type { SimScene } from './sim.js';
export type PredictorSpec = string | number | { model: 'persistence' | 'trend' | 'ewma'; alpha?: number };
export interface SimEntity {
    id: string;
    type: string;
    label?: string;
    at?: [number, number];
    boundary?: boolean;
    path?: string;
    state?: Record<string, number | string>;
    update?: Record<string, number | string>;
    sees?: string[];
    predicts?: Record<string, PredictorSpec>;
}
export interface SimRelation { kind: string; from: string; to: string; rate?: number | string; label?: string }
export interface EconomicSystem {
    id: string;
    kind: 'ledger' | 'leontief' | 'game';
    relations: string;
    entities?: string[];
    unit?: string;
    record?: boolean;
    period?: number | string;
    complementarity?: number | string;
    tolerance?: number | string;
    max_rounds?: number;
}
export declare const ENTITY_ID: RegExp;
export declare const ENTITY_TYPES: Readonly<Record<string, string | null>>;
export declare function isA(type: string, parent: string): boolean;
export declare const ECONOMIC_SYSTEMS: readonly ['ledger', 'leontief', 'game'];
export declare const PREDICTORS: readonly string[];
export declare const ECONOMIC_QUANTITIES: Readonly<{ ledger: string[]; leontief: string[]; game: string[] }>;
export declare const HEADLINE: Readonly<{ ledger: string; leontief: string; game: string }>;
export declare const SEMANTICS: Readonly<{ ledger: string; leontief: string; game: string }>;
export declare const DEFAULT_SOLVE: Readonly<{ tolerance: number; max_rounds: number }>;
export declare function economyMembers(system: EconomicSystem, scene: SimScene): { members: string[]; boundary: string[]; relations: SimRelation[] };
export declare function economyState(system: EconomicSystem, scene: SimScene): string[];
export declare function frameAt(fields: string[], bytes: Uint8Array | ArrayBuffer, at?: 'end' | number): { t: number; frame: number; frames: number; values: Record<string, number> } | null;
export interface ForecastScore { entity: string; target: string; n: number; mae: number; rmse: number; bias: number }
export declare function forecastScores(fields: string[], frames: Array<ArrayLike<number>>): ForecastScore[];
export interface SimGraph {
    nodes: Array<{ id: string; label: string; kind: string; path?: string; data: Record<string, unknown> }>;
    edges: Array<{ from: string; to: string; kind: string; label?: string; data: Record<string, unknown> }>;
}
export declare function simGraph(scene: SimScene, values?: Record<string, number> | null): SimGraph;
/** The industry-by-industry requirements of one year's make and use flow rows (BEA's method). */
export interface InputOutputModel { level: string; period: string; domestic: boolean; industries: string[]; output: number[]; finalDemand: number[]; a: number[][] }
export declare function inputOutputModel(tables: { use: Record<string, unknown>[]; make: Record<string, unknown>[] }, options?: { domestic?: boolean }): InputOutputModel;
export declare function leontiefSums(a: number[][], options?: { tolerance?: number; maxRounds?: number }): { rowSums: number[]; columnSums: number[]; rounds: number };
export declare function inputOutputScene(model: InputOutputModel, options?: { name?: string; labels?: Record<string, string>; shock?: { codes: string[]; parameter: string; at?: number } | null; hz?: number }): SimScene;
