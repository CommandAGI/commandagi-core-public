import type { NedoWeights } from './nedo-weights.js';

export const NEDO_DEFAULTS: Readonly<{
    iterations: number;
    dat: boolean;
    query_radius: number;
    dat_gamma: number;
    contact_radius: number;
    contact_stiffness: number;
    body_contact_radius: number;
    body_contact_stiffness: number;
    friction_eps: number;
    damping_rate: number;
    filter_rings: number;
    edge_eps: number;
    stitch_stiffness: number;
    young_modulus: number;
    poisson_ratio: number;
    density: number;
}>;

export interface NedoGraph {
    rowPtr: Int32Array;
    neighbors: Int32Array;
}

export interface NedoHistory {
    lastGrad: Float32Array;
    lastUpdate: Float32Array;
    logScale: Float32Array;
}

export interface NedoContactPairs {
    vtVerts: Int32Array;
    vtFaces: Int32Array;
    eeA: Int32Array;
    eeB: Int32Array;
}

export function erf(x: number): number;
export function buildNedoGraph(numVerts: number, edges: Int32Array, activeEdges?: Uint8Array | null, extraEdges?: number[] | null): NedoGraph;
export function forwardNedoOptimizer(
    weights: NedoWeights,
    gradient: Float32Array | Float64Array,
    pinned: Uint8Array,
    graph: NedoGraph,
    history: NedoHistory,
    scratch?: object | null,
): { update: Float32Array; rawGrad: Float32Array; nextLogScale: Float32Array };

export function triangleClosestPoint(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    px: number, py: number, pz: number,
    out: Float64Array,
): Float64Array;

export function closestPointEdgeEdge(
    a0x: number, a0y: number, a0z: number,
    a1x: number, a1y: number, a1z: number,
    b0x: number, b0y: number, b0z: number,
    b1x: number, b1y: number, b1z: number,
    eps: number,
    out: Float64Array,
): Float64Array;

export function vtSeparator(
    vx: number, vy: number, vz: number,
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    eps: number,
    out: Float64Array,
): number;

export function eeSeparator(
    a0x: number, a0y: number, a0z: number,
    a1x: number, a1y: number, a1z: number,
    b0x: number, b0y: number, b0z: number,
    b1x: number, b1y: number, b1z: number,
    eps: number,
    out: Float64Array,
): number;

export function planeTruncationT(
    vx: number, vy: number, vz: number,
    dvx: number, dvy: number, dvz: number,
    nx: number, ny: number, nz: number,
    dx: number, dy: number, dz: number,
    gamma: number,
    minDist?: number,
): number;

export function detectSelfContactPairs(
    x: Float64Array,
    nVerts: number,
    faces: Int32Array,
    activeFaces: Uint8Array | null,
    edges: Int32Array,
    activeEdges: Uint8Array | null,
    exclRowPtr: Int32Array | null,
    exclVerts: Int32Array | null,
    queryRadius: number,
): NedoContactPairs;

export function projectDAT(
    snapshot: { reference: Float64Array; contacts: NedoContactPairs },
    proposed: Float64Array,
    current: Float64Array,
    faces: Int32Array,
    edges: Int32Array,
    queryRadius: number,
    gamma: number,
    outPositions: Float64Array,
    scratch?: object | null,
): boolean;

export function evaluateNedoObjective(
    nedo: any,
    x: Float64Array,
    inertial: Float64Array,
    prevX: Float64Array,
    dt: number,
    env: any,
    pushOutOfBody: any,
    gradOut: Float64Array | null,
    recordContacts?: any,
): { total: number; terms: Record<string, number> };

export function tetrahedralizeLattice(nx: number, ny: number, nz: number): Int32Array;
export function extractTetBoundaryFaces(tets: Int32Array): Int32Array;
export function buildNedoCloth(set: any, spec: any, add: (x: number, y: number, z: number) => number): void;
export function buildNedoSoft(set: any, spec: any, add: (x: number, y: number, z: number) => number): void;
export function stepNedo(set: any, total: number, env: any, pushOutOfBody: any, shapeBox?: any): number;
