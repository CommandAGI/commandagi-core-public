import type { NedoWeights } from '../../domain/world/nedo-weights.js';
import type { NedoGraph, NedoHistory } from '../../domain/world/sim-nedo.js';

export const NEDO_GPU_OFFSETS: Readonly<Record<string, number>>;
export const NEDO_WGSL: string;

export interface NedoBackend {
    readonly backend: 'webgpu' | 'cpu';
    readonly n: number;
    step(gradient: Float32Array | Float64Array, history: NedoHistory): Promise<{
        update: Float32Array;
        rawGrad: Float32Array;
        nextLogScale: Float32Array;
    }>;
    destroy(): void;
}

export function packWeightsForGpu(weights: NedoWeights): Float32Array;
export function isWebGpuAvailable(): boolean;
export function createWebGpuNedo(device: any, weights: NedoWeights, graph: NedoGraph, pinned: Uint8Array): NedoBackend;
export function createNedoBackend(opts: {
    weights: NedoWeights;
    graph: NedoGraph;
    pinned: Uint8Array;
    preferGpu?: boolean;
    device?: any;
}): Promise<NedoBackend>;
