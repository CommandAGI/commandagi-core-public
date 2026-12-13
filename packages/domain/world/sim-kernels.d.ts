/** Types for sim-kernels.js (the grid and ODE kernels of the simulation format, docs/formats.md § simulations). */
export type GridKind = 'diffusion' | 'reaction-diffusion' | 'wave' | 'fluid' | 'em' | 'potential';
export interface GridRegion { at?: [number, number]; r?: number; rect?: [number, number, number, number] }
export interface GridMaterial extends GridRegion { solid?: boolean; permittivity?: number; conductivity?: number; diffusivity?: number; loss?: number }
export interface GridSource { at: [number, number]; rate?: number | string; r?: number; velocity?: [number, number]; waveform?: 'sine' | 'gaussian' | 'ricker' | 'step'; frequency?: number; amplitude?: number }
/** A grid spec with its numbers resolved (no "$name" left). */
export interface GridSpec {
    id: string; kind: GridKind; size: [number, number]; cell: number; time_scale?: number;
    diffusivity?: number; decay?: number; du?: number; dv?: number; feed?: number; kill?: number; speed?: number; damping?: number;
    boundary?: 'fixed' | 'insulated' | 'periodic' | 'open'; boundary_value?: number; init?: { value?: number; blobs?: Array<{ at: [number, number]; r: number; value?: number }> };
    sources?: GridSource[]; record?: boolean; velocity?: [number, number]; viscosity?: number; buoyancy?: number; vorticity?: number; iterations?: number;
    materials?: GridMaterial[]; electrodes?: Array<GridRegion & { potential: number | string }>; permittivity?: number; conductivity?: number; tolerance?: number; loss?: number; ambient?: number;
    cell_conductivity?: ArrayLike<number>; cell_loss?: ArrayLike<number>; cell_source?: ArrayLike<number>;
}
export interface Grid { spec: GridSpec; nx: number; ny: number; n: number; kind: GridKind; t: number; u: Float64Array; v: Float64Array | null; residual?: number; sweeps?: number; [more: string]: unknown }
export declare const EPS0: number;
export declare const MU0: number;
export declare const C0: number;
export declare const MAX_SUBSTEPS: number;
export declare function regionCells(region: GridRegion, nx: number, ny: number): number[];
export declare function createGrid(spec: GridSpec): Grid;
export declare function reset(g: Grid): Grid;
export declare function stableDt(spec: GridSpec, g?: Grid): number;
export declare function stepsFor(spec: GridSpec, dt: number, g?: Grid): number;
/** Advance by dt seconds; `rates` per source, `potentials` per electrode. Returns the sub-steps taken. */
export declare function stepGrid(g: Grid, dt: number, rates?: number[], potentials?: number[]): number;
export declare function gridStats(g: Grid, out: Float64Array): Float64Array;
export declare function gridRecorded(g: Grid): Float64Array[];
export declare function fluidDivergence(g: Grid): number;
export declare function fluidVelocity(g: Grid, i: number, j: number): [number, number];
export declare function emEnergy(g: Grid): number;
export declare function potentialGradient(g: Grid, i: number, j: number): [number, number];
export declare function waveform(src: GridSource, t: number): number;
export declare function laplacian(u: Float64Array, out: Float64Array, nx: number, ny: number, bc: string, bv: number): void;
export declare function stepOde(slots: number[], derivs: Array<(v: Float64Array) => number>, vars: Float64Array, dt: number, method: 'rk4' | 'euler', scratch: Float64Array[]): void;
