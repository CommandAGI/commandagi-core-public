/** A connected account's model floor (docs/services.md § an account's model floor): types for model-floor.js. */
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra';
export interface Floor { model: string; effort?: Effort }
/** What an agent runs, from its record or its harness; `why` when it has no verifiable model. */
export interface Ran { model: string | null; effort: string | null; why?: string }
export interface ParsedModel { provider: string; family: string; tier: string | null; version: number[]; variant: string; id: string }
export declare const MODEL_FLOOR_KEY: 'connections.modelFloor';
export declare const EFFORTS: readonly Effort[];
export declare const MODEL_TIERS: Readonly<Record<string, readonly string[]>>;
export declare function parseModel(id: unknown): ParsedModel | null;
export declare function modelMeets(floorModel: string, ranModel: string | null | undefined): { ok: boolean; why?: string };
export declare function floorMeets(floor: Floor, ran: Ran | null | undefined): { ok: boolean; why?: string };
export declare function floorFor(entries: unknown, ids?: { connection?: string | null; integration?: string | null }): { key: string | null; floors: Floor[] | null };
export declare function describeFloor(floors: readonly Floor[] | null | undefined): string;
export declare function describeRan(ran: Ran | null | undefined): string;
export declare function floorVerdict(
  entries: unknown,
  ids: { connection?: string | null; integration?: string | null },
  ran: Ran | null | undefined,
): { key: string | null; floors: Floor[] | null; ok: boolean; why?: string; met?: Floor };
export declare function floorOk(f: unknown): boolean;
export declare function modelFloorOk(v: unknown): boolean;
export declare const MODEL_FLOOR_DESCRIBE: string;
