export type FlagState = 'on' | 'cohort' | 'off';
export interface Flag {
    readonly name: string;
    readonly state: FlagState;
    readonly description: string;
    readonly owner: string;
    readonly apps: readonly string[];
    readonly routes: readonly RegExp[];
    readonly tools: readonly RegExp[];
}
export interface FlagRow { flag: string; scope: 'global' | 'cohort' | 'account'; subject: string; state: 'on' | 'off' }
export type FlagMap = Record<string, boolean>;
export declare const BETA_COHORT: 'beta';
export declare const STAFF_COHORT: 'staff';
export declare const FLAG_STATES: readonly FlagState[];
export declare const FLAGS: readonly Flag[];
export declare function flagNamed(name: string): Flag | null;
export declare function appFlag(id: string): string | null;
export declare function routeFlag(path: string): string | null;
export declare function toolFlag(name: string): string | null;
export declare function isFlagName(name: unknown): name is string;
export declare function isCohortName(name: unknown): name is string;
export declare function parseFlagBase(value: string | null | undefined): FlagMap;
export declare function evaluateFlags(input?: { base?: FlagMap; rows?: readonly FlagRow[]; cohorts?: readonly string[]; account?: string | null }): FlagMap;
export declare function flagOn(flags: FlagMap | null | undefined, name: string | null | undefined): boolean;
