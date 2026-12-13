export const NEDO_WEIGHT_FILE: string;
export const NEDO_TENSOR_NAMES: readonly string[];

export interface NedoBlockWeights {
    readonly norm1W: Float32Array;
    readonly norm1B: Float32Array;
    readonly projW: Float32Array;
    readonly projB: Float32Array;
    readonly norm2W: Float32Array;
    readonly norm2B: Float32Array;
    readonly mlp1W: Float32Array;
    readonly mlp1B: Float32Array;
    readonly mlp2W: Float32Array;
    readonly mlp2B: Float32Array;
}

export interface NedoWeights {
    readonly version: number;
    readonly width: number;
    readonly depth: number;
    readonly initialScale: number;
    readonly params: number;
    readonly license: string;
    readonly source: string;
    readonly sourceSha256: string | null;
    readonly tensors: Readonly<Record<string, Float32Array>>;
    readonly shapes: Readonly<Record<string, readonly number[]>>;
    readonly enc0W: Float32Array;
    readonly enc0B: Float32Array;
    readonly enc2W: Float32Array;
    readonly enc2B: Float32Array;
    readonly blocks: readonly NedoBlockWeights[];
    readonly outNormW: Float32Array;
    readonly outNormB: Float32Array;
    readonly dir0W: Float32Array;
    readonly dir0B: Float32Array;
    readonly dir2W: Float32Array;
    readonly dir2B: Float32Array;
    readonly scale0W: Float32Array;
    readonly scale0B: Float32Array;
    readonly scale2W: Float32Array;
    readonly scale2B: Float32Array;
}

export function decodeFloat16(h: number): number;
export function parseNedoWeights(input: ArrayBuffer | ArrayBufferView): NedoWeights;
export function registerNedoWeights(weightsOrBuffer: NedoWeights | ArrayBuffer | ArrayBufferView | null): NedoWeights | null;
export function getNedoWeights(): NedoWeights | null;
export function loadNedoWeights(url?: string | URL): Promise<NedoWeights>;
