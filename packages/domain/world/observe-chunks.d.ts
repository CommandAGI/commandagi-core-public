/** Types for observe-chunks.js. */
/** One chunk of an observe sent body by body (eval/src/observe-core.ts `ObserveChunk` holds its fields). */
export type ObserveStreamChunk = { kind: "body" | "end" } & Record<string, any>;
export declare function assembleObserveChunks(chunks: Iterable<ObserveStreamChunk>): { observation: any; meshes: any[]; meshTris: number };
