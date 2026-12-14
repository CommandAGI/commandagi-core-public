/** Types for CommandAGI's spatially distributed stateful contact patch & WSP policy runtime. */

export declare const CELL_OPEN: number;
export declare const CELL_STICK: number;
export declare const CELL_PARTIAL_SLIP: number;
export declare const CELL_GROSS_SLIP: number;
export declare const TACTILE_OBS_NAMES: readonly string[];

export interface ContactPatchOptions {
    res?: number;
    padWidth?: number;
    padHeight?: number;
    k_t?: number;
    c_t?: number;
    muClean?: number;
    muRoll?: number;
    muJam?: number;
    pJam?: number;
    jamSharpness?: number;
    tauJam?: number;
    tauUnjam?: number;
    surfaceCurvature?: number;
}

export declare class ContactPatch2D {
    constructor(opts?: ContactPatchOptions);
    readonly res: number;
    readonly dA: number;
    p_n: Float64Array;
    state: Uint8Array;
    mu_eff: Float64Array;
    c_p: Float64Array;
    j_p: Float64Array;
    tractionRatio: Float64Array;
    lastForce: [number, number];
    lastTorqueSpin: number;
    lastPartialSlipFrac: number;
    lastMeanMuEff: number;
    lastMeanJamming: number;
    reset(opts?: { pattern?: string; concentration?: number }): void;
    step(normalForce: number, vRelX: number, vRelZ: number, omegaSpin: number, dt: number): { fx: number; fz: number; torqueSpin: number };
}

export interface WspPolicyRuntime {
    config: Record<string, unknown>;
    sha256: string;
    parameterCount: number;
    weights: Record<string, unknown>;
    act(obs: ArrayLike<number>): number[];
}

export declare function loadWspCheckpoint(payload: Record<string, unknown>): WspPolicyRuntime;
export declare function diffWspCheckpoints(origPayload: Record<string, unknown>, editPayload: Record<string, unknown>, tol?: number): {
    totalParams: number;
    numChanged: number;
    fractionChanged: number;
    l1Norm: number;
    l2Norm: number;
    entries: Array<{ tensor: string; index: number[]; old: number; new: number; delta: number }>;
};
