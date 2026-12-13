/** Types for sim-ops.js, the plant level of the simulation format (docs/factories.md § 2, docs/formats.md § factories). */
export type OpsSpec = Record<string, unknown> & {
    id: string; kind: 'operations'; seed?: number; time_scale?: number;
    items: Array<Record<string, unknown> & { id: string; bom?: Array<{ item: string; qty: number }>; body?: Record<string, unknown> }>;
    locations: Array<Record<string, unknown> & { id: string; label?: string; kind: 'store' | 'buffer' | 'conveyor' | 'dock'; capacity: number }>;
    resources?: Array<Record<string, unknown> & { id: string; kind: 'person' | 'robot' | 'vehicle'; skills: string[] }>;
    stations: Array<Record<string, unknown> & { id: string; label?: string; in: string; out: string; units?: string[]; machines?: number }>;
    routings: Array<{ item: string; to: string; ops: Array<Record<string, unknown> & { id: string; station: string; cycle_s: number }> }>;
    orders?: Array<Record<string, unknown> & { id: string; item: string; qty: number }>;
};
export type OpsState = 'idle' | 'starved' | 'ready' | 'active' | 'blocked' | 'faulted' | 'maintenance' | 'e-stopped';
export interface OpsEvent { t: number; ev: string; seq: number; [k: string]: unknown }
export interface OpsView {
    t: number;
    entities: Array<{ id: string; item: string; loc: string; order: string | null; op: number }>;
    locations: Record<string, string[]>;
    machines: Array<{ id: string; station: string; state: OpsState; reason: string | null; done: number; entity: string | null; signals: Record<string, number> }>;
    belts: Record<string, boolean>;
    tasks: Array<{ id: string; move: string; member: string; from: string; to: string; entities: string[]; physical: boolean }>;
}
export interface OpsKernel {
    spec: OpsSpec; names: string[];
    step(vars: Float64Array, dt: number): void; until(t: number): void; write(vars: Float64Array, slots: number[]): void;
    events(): OpsEvent[]; view(): OpsView; command(cmd: Record<string, unknown>): unknown;
    reset(): void; save(): unknown; load(state: unknown): void;
}
export declare const OPS_STATES: readonly OpsState[];
export declare const OPS_EVENTS: readonly string[];
export declare const OPS_VERBS: readonly string[];
export declare const LOCATION_KINDS: readonly string[];
export declare const RESOURCE_KINDS: readonly string[];
export declare function validateOps<T>(y: T, opts?: { resolved?: boolean }): T;
export declare function resolvedOps(y: Record<string, unknown>, parameters?: Record<string, { value: number }>, overrides?: Record<string, number>): OpsSpec;
export declare function machinesOf(station: Record<string, unknown>): string[];
export declare function opsState(y: OpsSpec): string[];
export declare function createOps(spec: OpsSpec, sceneSeed?: number): OpsKernel;
export declare function itemOfEntity(id: string): string;
export declare function opsReplay(events: OpsEvent[], t?: number): { t: number; entities: Record<string, string>; machines: Record<string, { state: OpsState; reason: string | null; since: number }>; counts: Record<string, number> };
export declare function opsMetrics(events: OpsEvent[], spec: OpsSpec, window?: { from?: number; to?: number }): Record<string, unknown>;
export declare const PLC_INPUTS: readonly string[];
export declare const PLC_RUN: string;
export declare function stationPlc(text: string): unknown;
export declare function opsSignals(view: OpsView, machine: string): Record<string, number>;
export declare function opsChannel(system: string): { id: string; dir: 'out'; medium: 'records'; format: 'operations-events' };
export declare function opsRecord(event: OpsEvent): Record<string, unknown>;
export declare function opsEventsOf(records: Record<string, unknown>[]): OpsEvent[];
export declare function routingFromFlow(flow: Record<string, unknown>, opts: { item: string; to: string; stations: Record<string, string>; consumes?: Record<string, Array<{ item: string; qty: number }>>; inspect?: Record<string, Record<string, unknown>> }): { item: string; to: string; ops: Array<Record<string, unknown>> };
export declare function isPlcRef(v: unknown): boolean;
export declare function readPlcPrograms<T>(scene: T, read: (ref: string) => Promise<string | Uint8Array | null>): Promise<T>;
export declare function opsFromBom(o: { product: string; lines: Array<Record<string, unknown>>; steps?: Array<Record<string, unknown>>; stations?: Record<string, string>; to: string }): { items: Array<Record<string, unknown>>; routings: Array<Record<string, unknown>> };
export declare const OPS_RULES: readonly string[];
export declare const OPS_TOTALS: readonly string[];
export declare const OPS_STATION: readonly string[];
export declare const CELL_OWNS: readonly string[];
export declare const CELL_STATION_OWNS: readonly string[];
export declare const CELL_TOTALS: readonly string[];
export declare const PLANNED_LOAD: number;
export declare const OPS_EDITS: Readonly<Record<'station' | 'op' | 'location' | 'order', readonly string[]>>;
export declare function machinesFor(o: { rate: number; cycle_s: number; batch?: number; availability?: number; load?: number }): number;
export declare function availabilityOf(station: Record<string, unknown>): number;
export declare function opsSizing(spec: OpsSpec): Array<{ id: string; machines: number; rate_per_h: number; load: number; finished_per_h: number; machines_needed: number }>;
export declare function opsLimit(spec: OpsSpec): { id: string; finished_per_h: number };
export declare function opsTakt(spec: OpsSpec): number;
export declare function editOpsSpec(spec: OpsSpec, edit: Record<string, unknown>, opts?: { resolved?: boolean }): OpsSpec;
export declare function cellEdits(spec: OpsSpec, item: string, op: string, measured: Record<string, unknown>): Array<Record<string, unknown>>;
