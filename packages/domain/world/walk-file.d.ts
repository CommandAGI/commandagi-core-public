export declare const WALKER_DEVICE: string;
export declare const WALKER: string, WALKER_HARNESS: string, WALKED: string;
export declare const WALKS: string;
export declare function walkFileAt(opts: { walked: string; writable: boolean; home?: string }): { address: string; walked: string; name: string };
export declare function walkDocument(opts: { walked: string; name?: string; at: number[]; yaw: number; ghost?: boolean }): { name: string; features: Record<string, unknown>; scene: Record<string, unknown> };
export declare function walkMoved<D extends { scene?: Record<string, unknown> }>(doc: D, place: { at: number[]; yaw: number; ghost?: boolean }): D;
export declare function walkedPerson(scene: { policies?: unknown[]; bodies?: unknown[]; people?: unknown[] } | null | undefined): string | null;
