/** Embeddings of files on a sphere (docs/embeddings.md): types for embeddings.js. */
export type Vec = ArrayLike<number>;
export type Position = [number, number, number];

export declare const EMBEDDING_MODEL: string;
export declare const EMBEDDING_DIM: number;
export declare const CHUNK_CHARS: number;
export declare const MAX_CHUNKS: number;
export declare const MAX_LAYOUT_POINTS: number;
export declare const NEIGHBOURS: number;

export declare function embeddingText(file?: { name?: string; title?: string; fields?: readonly { field: string; value: string | number }[]; text?: string }): string;
export declare function chunksOf(text: string, opts?: { size?: number; max?: number }): string[];
export declare function textSum(text: string): string;
export declare function rng(seed?: number): () => number;
export declare function dot(a: Vec, b: Vec): number;
export declare function unit(v: Vec): Float32Array;
export declare function meanPool(vectors: readonly Vec[], weights?: readonly number[]): Float32Array | null;
export declare function vectorBytes(v: Vec): Uint8Array;
export declare function bytesVector(b: Uint8Array): Float32Array;
export declare function nearest(q: Vec, vectors: readonly Vec[], k?: number, skip?: number): { index: number; similarity: number }[];
export declare function neighbourLists(vectors: readonly Vec[], k?: number): { index: number; similarity: number }[][];
export declare function pcaSphere(vectors: readonly Vec[], opts?: { seed?: number }): Position[];
export declare function sphereLayout(
  vectors: readonly Vec[],
  opts?: { k?: number; epochs?: number; seed?: number; lists?: { index: number; similarity: number }[][]; spread?: number; negatives?: number },
): Position[];
export declare function placeByNeighbours(vector: Vec, laid: readonly { vector: Vec; position: readonly number[] }[], k?: number): { position: Position; neighbours: { index: number; similarity: number }[] };
export declare function clusterCount(n: number): number;
export declare function sphericalKmeans(points: readonly Position[], k?: number, opts?: { seed?: number; iterations?: number }): { labels: number[]; centroids: Position[] };
export declare function clusterOf(position: readonly number[], centroids: readonly (readonly number[])[]): number;
export declare function trustworthiness(vectors: readonly Vec[], positions: readonly (readonly number[])[], k?: number): number;
export declare function clusterLabelPrompt(members: readonly { title?: string; name?: string }[]): string;
export declare function membersSum(ids: readonly string[]): string;
export declare function labelOf(answer: unknown): string;
/** The prompt again with the names the map's other clusters wear: the model must give this one another. */
export declare function withTaken(prompt: string, taken: readonly string[]): string;
/** Two labels equal but for case and spacing name one cluster twice. */
export declare function sameLabel(a: unknown, b: unknown): boolean;
