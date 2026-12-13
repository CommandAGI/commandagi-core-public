/** Types for sim-ops-bridge.js: an operations system joined to the scene's physics (docs/factories.md § the bridge). */
export declare const OPS_POOL_MAX: number;
export declare function poolBodyId(system: string, item: string, k: number): string;
export declare function createParking(engine: unknown): { park(id: string, at: number[]): void; settle(): void; has(id: string): boolean; forget(id: string): boolean };
export declare function depthOf(shape: Record<string, unknown> | null | undefined): number | null;
export declare function opsPhysical(y: Record<string, unknown>): boolean;
export declare function opsScene<T extends Record<string, unknown>>(scene: T): T;
export interface OpsBridge { unplaced: number; read(): void; write(): void; bodyOf(entity: string): string | null; entityOf(body: string): string | null }
export declare function createOpsBridge(engine: unknown, sys: unknown): OpsBridge;
