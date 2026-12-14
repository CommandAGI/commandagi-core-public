/**
 * Conserved Multi-Scale Material-Transfer Benchmark:
 * Everyday Graphite Pencil + Rubber Eraser on Fibrous Paper AND Industrial Abrasive Finishing
 * (`core/packages/domain/world/material-transfer.js`)
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies, deterministic,
 * strict SI units (m, mm, um, N, Pa, s, J, ug = 1e-9 kg).
 *
 * Unified Conservation Architecture:
 *   Both `mode: 'graphite_paper'` (additive graphite deposition + shear smearing + fiber
 *   compression + rubber erasure with valley ghosting) and `mode: 'abrasive_finishing'`
 *   (subtractive metal peak-truncation stock removal + Ra roughness reduction + abrasive grit
 *   wear) run on ONE shared spatial history, wear, and Float64 mass-conservation kernel:
 *     - Strict contact causality: clearance > 0.2 mm or normalForceN < minForceN transfers
 *       EXACTLY 0 ug and causes ZERO wear, indentation, or stock removal.
 *     - Exact mass accounting (< 1e-9 ug residual):
 *         graphiteRemovedFromTipUg === graphiteBoundOnPaperUg + graphiteSmearedOnPaperUg + graphiteInEraserDebrisUg
 *         eraserRubberRemovedUg    === eraserRubberDebrisUg
 *         metalRemovedFromWorkpieceUg === swarfMetalMassUg
 *         abrasiveGritRemovedUg    === abrasiveWearDebrisUg
 *     - Normalized partition-of-unity contact footprints guarantee smooth convergence under
 *       both spatial grid refinement and time-step/substep refinement.
 *     - Bit-exact `.save()` / `.load()` serialization.
 */

import { WRITING_MEDIA, PAPER_PROFILES } from './surface-writing.js';
import { MATERIALS } from './physical-mechanics.js';

const CLEARANCE_CONTACT_THRESHOLD_M = 0.0002; // 0.2 mm strict contact gate
const KG_TO_UG = 1e9; // 1 kg = 1e9 micrograms

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

/** Deterministic 2D hash in [0, 1] for reproducible micro-topography across grid resolutions. */
function hash2D(ix, iy, seed) {
    let h = (Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = h ^ (h >>> 16);
    return (h >>> 0) / 4294967295;
}

function smoothstep01(t) {
    return t * t * (3 - 2 * t);
}

function valueNoise2D(x, y, seed) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = smoothstep01(x - ix);
    const fy = smoothstep01(y - iy);
    const v00 = hash2D(ix, iy, seed);
    const v10 = hash2D(ix + 1, iy, seed);
    const v01 = hash2D(ix, iy + 1, seed);
    const v11 = hash2D(ix + 1, iy + 1, seed);
    const vx0 = v00 + (v10 - v00) * fx;
    const vx1 = v01 + (v11 - v01) * fx;
    return vx0 + (vx1 - vx0) * fy;
}

/** Resolution-independent multi-octave continuous surface heightfield in physical coordinates (m). */
function continuousMicroField(xM, yM, wavelengthM, seed, octaves = 3) {
    let sum = 0;
    let amp = 0.55;
    let freq = 1.0 / Math.max(1e-6, wavelengthM);
    let norm = 0;
    for (let o = 0; o < octaves; o++) {
        sum += amp * valueNoise2D(xM * freq, yM * freq, seed + o * 1013);
        norm += amp;
        amp *= 0.5;
        freq *= 2.03;
    }
    return sum / norm;
}

function deepClone(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(deepClone);
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = deepClone(v);
    return out;
}

// ============================================================================
// Capability Table & Presets
// ============================================================================

export const MATERIAL_TRANSFER_CAPABILITIES = Object.freeze({
    module: 'material-transfer.js',
    demonstratedBehavior: Object.freeze([
        'Single mass/volume-conserving material-transfer kernel unifying graphite/eraser paper transfer and industrial abrasive metal finishing',
        'Exact Float64 mass conservation (< 1e-9 ug residual) across pencil tip depletion, bound/smeared paper graphite, rubber crumbs, metal swarf, and abrasive grit wear',
        '2D micro-scale paper fiber mat with valley void filling (concave multi-pass saturation), permanent plastic fiber compression, and residual valley ghosting after partial erasure',
        'Industrial abrasive finishing with Abbott-Firestone peak truncation reducing ISO 4287 Ra from 3.2 um milled finish toward ~0.4 um lapped finish while conserving swarf mass',
        'Strict zero-force/hover contact causality, spatial/temporal refinement convergence, and bit-exact .save()/.load() replay',
    ]),
    calibratedApproximations: Object.freeze([
        'Archard/Preston phenomenological wear & removal laws parameterized from WRITING_MEDIA and MATERIALS tables',
        'Continuum 2D heightfield + valley-void fiber mat rather than discrete individual cellulose fiber mechanics',
        'Lumped grit sharpness decay rather than stochastic single-grit fracture/pull-out',
    ]),
    scriptedBehavior: Object.freeze([]),
    unfinishedWork: Object.freeze([
        'Thermal flash temperature coupling during dry high-speed grinding',
        'Fluid coolant slurry transport of loose abrasive swarf',
    ]),
});

export const SUBSTRATE_PRESETS = Object.freeze({
    bond_80gsm: Object.freeze({
        id: 'bond_80gsm',
        mode: 'graphite_paper',
        densityKgM3: MATERIALS.bond_paper.density,
        fiberWavelengthM: PAPER_PROFILES.bond_80gsm.grainFrequencyM,
        fiberRoughnessRaUm: 4.5, // typical uncoated 80 gsm bond paper Ra ~4.5 um
        valleyCapacityUgPerMm2: 1.45, // graphite saturation areal density (~1.45 ug/mm^2)
        fiberYieldStressPa: 0.22e6, // cellulose fiber micro-crushing threshold under stylus contact
        maxCompressionUm: 22.0,
        compressionComplianceUmPerMPa: 6.5,
        valleyGhostProtection: 0.14, // ~14% deep-valley protection factor amplified by groove depth
        initialThicknessUm: 105.0,
    }),
    cotton_160gsm: Object.freeze({
        id: 'cotton_160gsm',
        mode: 'graphite_paper',
        densityKgM3: 840,
        fiberWavelengthM: 0.0011,
        fiberRoughnessRaUm: 7.2,
        valleyCapacityUgPerMm2: 2.35,
        fiberYieldStressPa: 0.18e6,
        maxCompressionUm: 32.0,
        compressionComplianceUmPerMPa: 7.2,
        valleyGhostProtection: 0.18,
        initialThicknessUm: 210.0,
    }),
    aluminum_6061_milled: Object.freeze({
        id: 'aluminum_6061_milled',
        mode: 'abrasive_finishing',
        densityKgM3: MATERIALS.aluminum_6061.density, // 2700 kg/m^3
        fiberWavelengthM: 0.0014,
        initialRaUm: 3.2, // standard CNC end-milled Ra = 3.2 um
        floorRaUm: 0.25,  // finest achievable finish with current grit family
        prestonCoeffM2PerN: 9.5e-11, // effective P400 abrasive finishing removal rate on 6061-T6 (m^3/(N*m))
        hardnessPa: 9.5e8,
        initialThicknessUm: 2000.0, // 2.0 mm workpiece stock
    }),
    steel_s235_milled: Object.freeze({
        id: 'steel_s235_milled',
        mode: 'abrasive_finishing',
        densityKgM3: MATERIALS.steel_s235.density, // 7850 kg/m^3
        fiberWavelengthM: 0.0014,
        initialRaUm: 3.2,
        floorRaUm: 0.28,
        prestonCoeffM2PerN: 6.2e-12,
        hardnessPa: 1.8e9,
        initialThicknessUm: 2000.0,
    }),
});

export const TOOL_PRESETS = Object.freeze({
    graphite_hb: Object.freeze({
        id: 'graphite_hb',
        kind: 'pencil',
        mode: 'graphite_paper',
        minForceN: WRITING_MEDIA.graphite_hb.minForceN,
        nominalForceN: WRITING_MEDIA.graphite_hb.nominalForceN,
        initialTipRadiusMm: 0.35,
        maxTipRadiusMm: 1.10,
        initialTipLengthMm: 12.0,
        initialMassUg: 42000.0, // 42 mg usable sharpened lead tip
        densityKgM3: WRITING_MEDIA.graphite_hb.densityKgM3,
        archardWearM3PerNm: WRITING_MEDIA.graphite_hb.wearRate, // 4.2e-11 m^3/(N*m)
        boundFraction: 0.78,
        smearTransportRate: 0.14,
        pressureBroadening: 0.38,
        tiltBroadening: 1.35,
    }),
    graphite_2b: Object.freeze({
        id: 'graphite_2b',
        kind: 'pencil',
        mode: 'graphite_paper',
        minForceN: WRITING_MEDIA.graphite_2b.minForceN,
        nominalForceN: WRITING_MEDIA.graphite_2b.nominalForceN,
        initialTipRadiusMm: 0.45,
        maxTipRadiusMm: 1.25,
        initialTipLengthMm: 12.0,
        initialMassUg: 46000.0,
        densityKgM3: WRITING_MEDIA.graphite_2b.densityKgM3,
        archardWearM3PerNm: WRITING_MEDIA.graphite_2b.wearRate, // 9.0e-11 m^3/(N*m)
        boundFraction: 0.70,
        smearTransportRate: 0.22,
        pressureBroadening: 0.45,
        tiltBroadening: 1.55,
    }),
    rubber_eraser: Object.freeze({
        id: 'rubber_eraser',
        kind: 'eraser',
        mode: 'graphite_paper',
        minForceN: WRITING_MEDIA.rubber_eraser.minForceN,
        nominalForceN: WRITING_MEDIA.rubber_eraser.nominalForceN,
        initialTipRadiusMm: 4.5,
        maxTipRadiusMm: 6.5,
        initialTipLengthMm: 28.0,
        initialMassUg: 18000000.0, // 18 g rubber eraser block
        densityKgM3: WRITING_MEDIA.rubber_eraser.densityKgM3,
        archardWearM3PerNm: WRITING_MEDIA.rubber_eraser.wearRate,
        eraseEfficiencyPerNm: 8.5, // lifting efficiency per (N*m) across contact patch
        pressureBroadening: 0.22,
        tiltBroadening: 0.40,
    }),
    abrasive_p400_alox: Object.freeze({
        id: 'abrasive_p400_alox',
        kind: 'abrasive',
        mode: 'abrasive_finishing',
        minForceN: 0.5,
        nominalForceN: 18.0,
        initialTipRadiusMm: 4.5,
        maxTipRadiusMm: 5.5,
        initialTipLengthMm: 10.0,
        initialMassUg: 5000000.0, // 5 g active abrasive pad coating
        densityKgM3: 3950, // aluminum oxide abrasive grain density
        gritSizeUm: 35.0,
        abrasiveWearRatio: 0.08, // grit mass worn per unit metal mass removed
        dullingRatePerJ: 4.5e-4,
        pressureBroadening: 0.12,
        tiltBroadening: 0.15,
    }),
});

// ============================================================================
// 1. TransferToolState
// ============================================================================

export class TransferToolState {
    /**
     * @param {string|object} [presetOrOptions='graphite_hb']
     * @param {object} [overrides]
     */
    constructor(presetOrOptions = 'graphite_hb', overrides = {}) {
        const opts = typeof presetOrOptions === 'string'
            ? { ...(TOOL_PRESETS[presetOrOptions] ?? TOOL_PRESETS.graphite_hb), ...overrides }
            : { ...(TOOL_PRESETS[presetOrOptions.preset] ?? TOOL_PRESETS.graphite_hb), ...presetOrOptions, ...overrides };

        this.id = opts.id ?? 'graphite_hb';
        this.kind = opts.kind ?? 'pencil'; // 'pencil' | 'eraser' | 'abrasive'
        this.mode = opts.mode ?? (this.kind === 'abrasive' ? 'abrasive_finishing' : 'graphite_paper');
        this.minForceN = opts.minForceN ?? 0.12;
        this.nominalForceN = opts.nominalForceN ?? 1.2;
        this.densityKgM3 = opts.densityKgM3 ?? 2200;
        this.archardWearM3PerNm = opts.archardWearM3PerNm ?? 4.2e-11;
        this.boundFraction = opts.boundFraction ?? 0.78;
        this.smearTransportRate = opts.smearTransportRate ?? 0.14;
        this.eraseEfficiencyPerNm = opts.eraseEfficiencyPerNm ?? 8.5;
        this.abrasiveWearRatio = opts.abrasiveWearRatio ?? 0.08;
        this.dullingRatePerJ = opts.dullingRatePerJ ?? 4.5e-4;
        this.pressureBroadening = opts.pressureBroadening ?? 0.35;
        this.tiltBroadening = opts.tiltBroadening ?? 1.0;

        this.initialTipRadiusMm = opts.initialTipRadiusMm ?? 0.35;
        this.tipRadiusMm = this.initialTipRadiusMm;
        this.maxTipRadiusMm = opts.maxTipRadiusMm ?? 1.10;
        this.initialTipLengthMm = opts.initialTipLengthMm ?? 12.0;
        this.tipLengthMm = this.initialTipLengthMm;

        this.initialMassUg = opts.initialMassUg ?? 42000.0;
        this.tipMassRemainingUg = this.initialMassUg;
        this.cumulativeRemovedFromTipUg = 0.0;
        this.gritSharpness01 = 1.0;
        this.cumulativeSlidingDistM = 0.0;
        this.cumulativeWorkJ = 0.0;
    }

    /**
     * Deduct exact worn mass from tool tip and update physical tip geometry (radius & length).
     * Returns the exact deducted mass in micrograms.
     */
    consumeMassUg(requestedUg, workJ = 0, slidingDistM = 0) {
        const actual = clamp(requestedUg, 0, this.tipMassRemainingUg);
        this.tipMassRemainingUg -= actual;
        this.cumulativeRemovedFromTipUg += actual;
        this.cumulativeSlidingDistM += Math.max(0, slidingDistM);
        this.cumulativeWorkJ += Math.max(0, workJ);

        if (actual > 0) {
            // Conical tip depletion: volume removed shortens tip and widens contact flat
            const volMm3 = (actual / KG_TO_UG) / this.densityKgM3 * 1e9;
            const areaMm2 = Math.PI * this.tipRadiusMm * this.tipRadiusMm;
            const dLenMm = volMm3 / Math.max(1e-4, areaMm2);
            this.tipLengthMm = Math.max(0, this.tipLengthMm - dLenMm);
            if (this.kind === 'pencil') {
                // Conical lead broadening toward full core radius as tip wears down
                const wornFrac = clamp(this.cumulativeRemovedFromTipUg / Math.max(1, this.initialMassUg * 0.12), 0, 1);
                this.tipRadiusMm = this.initialTipRadiusMm + (this.maxTipRadiusMm - this.initialTipRadiusMm) * Math.sqrt(wornFrac);
            }
        }
        if (this.kind === 'abrasive' && workJ > 0) {
            this.gritSharpness01 = Math.max(0.25, this.gritSharpness01 * Math.exp(-this.dullingRatePerJ * workJ));
        }
        return actual;
    }

    save() {
        return {
            schema: 'worldsim.transfer_tool_state.v1',
            id: this.id,
            kind: this.kind,
            mode: this.mode,
            minForceN: this.minForceN,
            nominalForceN: this.nominalForceN,
            densityKgM3: this.densityKgM3,
            archardWearM3PerNm: this.archardWearM3PerNm,
            boundFraction: this.boundFraction,
            smearTransportRate: this.smearTransportRate,
            eraseEfficiencyPerNm: this.eraseEfficiencyPerNm,
            abrasiveWearRatio: this.abrasiveWearRatio,
            dullingRatePerJ: this.dullingRatePerJ,
            pressureBroadening: this.pressureBroadening,
            tiltBroadening: this.tiltBroadening,
            initialTipRadiusMm: this.initialTipRadiusMm,
            tipRadiusMm: this.tipRadiusMm,
            maxTipRadiusMm: this.maxTipRadiusMm,
            initialTipLengthMm: this.initialTipLengthMm,
            tipLengthMm: this.tipLengthMm,
            initialMassUg: this.initialMassUg,
            tipMassRemainingUg: this.tipMassRemainingUg,
            cumulativeRemovedFromTipUg: this.cumulativeRemovedFromTipUg,
            gritSharpness01: this.gritSharpness01,
            cumulativeSlidingDistM: this.cumulativeSlidingDistM,
            cumulativeWorkJ: this.cumulativeWorkJ,
        };
    }

    load(snapshot) {
        if (!snapshot || snapshot.schema !== 'worldsim.transfer_tool_state.v1') {
            throw new Error('Invalid TransferToolState snapshot');
        }
        Object.assign(this, deepClone(snapshot));
        delete this.schema;
        return this;
    }

    static load(snapshot) {
        const t = new TransferToolState(snapshot.id);
        return t.load(snapshot);
    }
}

// ============================================================================
// 2. MaterialTransferSurface
// ============================================================================

export class MaterialTransferSurface {
    /**
     * @param {object} [options]
     * @param {'graphite_paper'|'abrasive_finishing'} [options.mode='graphite_paper']
     * @param {string} [options.substrate]
     * @param {number} [options.widthM=0.06]
     * @param {number} [options.heightM=0.03]
     * @param {number} [options.cols=60]
     * @param {number} [options.rows=30]
     * @param {number} [options.seed=101]
     */
    constructor(options = {}) {
        const mode = options.mode ?? 'graphite_paper';
        const defaultSub = mode === 'abrasive_finishing' ? 'aluminum_6061_milled' : 'bond_80gsm';
        const subPreset = SUBSTRATE_PRESETS[options.substrate ?? defaultSub] ?? SUBSTRATE_PRESETS[defaultSub];

        this.mode = subPreset.mode;
        this.substrateId = subPreset.id;
        this.substrate = { ...subPreset };
        this.seed = (options.seed ?? 101) | 0;

        this.widthM = Math.max(0.005, options.widthM ?? 0.06);
        this.heightM = Math.max(0.005, options.heightM ?? 0.03);
        this.cols = Math.max(8, Math.round(options.cols ?? 60));
        this.rows = Math.max(8, Math.round(options.rows ?? 30));
        this.cellCount = this.cols * this.rows;
        this.dxM = this.widthM / this.cols;
        this.dyM = this.heightM / this.rows;
        this.cellAreaM2 = this.dxM * this.dyM;
        this.cellAreaMm2 = this.cellAreaM2 * 1e6;

        // Per-cell Float64 micro-scale state fields (exact machine-precision conservation!)
        this.fiberHeightUm = new Float64Array(this.cellCount);
        this.initialHeightUm = new Float64Array(this.cellCount);
        this.valleyVoidFraction = new Float64Array(this.cellCount);
        this.compressionDepthUm = new Float64Array(this.cellCount);
        this.boundGraphiteUg = new Float64Array(this.cellCount);
        this.smearedGraphiteUg = new Float64Array(this.cellCount);
        this.debrisMassUg = new Float64Array(this.cellCount);
        this.metalStockHeightUm = new Float64Array(this.cellCount);
        this.metalMassUg = new Float64Array(this.cellCount);
        this.removedMetalMassUg = new Float64Array(this.cellCount);
        this.passCount = new Float64Array(this.cellCount);

        // Exact global conservation ledgers (ug)
        this.totalGraphiteRemovedFromPencilsUg = 0.0;
        this.graphiteInEraserDebrisUg = 0.0;
        this.eraserRubberDebrisUg = 0.0;
        this.initialTotalMetalMassUg = 0.0;
        this.swarfMetalMassUg = 0.0;
        this.abrasiveWearDebrisUg = 0.0;
        this.initialRaUm = 0.0;
        this.strokeHistory = [];

        this._initMicroTopography();
    }

    _initMicroTopography() {
        const wl = this.substrate.fiberWavelengthM;
        const raw = new Float64Array(this.cellCount);
        let meanRaw = 0;

        for (let r = 0; r < this.rows; r++) {
            const yM = (r + 0.5) * this.dyM;
            for (let c = 0; c < this.cols; c++) {
                const xM = (c + 0.5) * this.dxM;
                const idx = r * this.cols + c;
                // Resolution-independent continuous micro-roughness + directional lay/fiber grain
                const baseNoise = continuousMicroField(xM, yM, wl, this.seed, 3) - 0.5;
                const directional = this.mode === 'abrasive_finishing'
                    // Machined milling feed marks along X with periodic cusps along Y
                    ? 0.35 * Math.sin((yM / (wl * 0.65)) * Math.PI * 2) + 0.15 * Math.cos((xM / wl) * Math.PI * 2)
                    : 0.18 * (continuousMicroField(xM * 2.1, yM * 0.85, wl, this.seed + 77, 2) - 0.5);
                raw[idx] = baseNoise + directional;
                meanRaw += raw[idx];
            }
        }
        meanRaw /= this.cellCount;

        // Compute raw arithmetic average roughness Ra_raw and calibrate exactly to target Ra!
        let absDevSum = 0;
        for (let i = 0; i < this.cellCount; i++) {
            raw[i] -= meanRaw;
            absDevSum += Math.abs(raw[i]);
        }
        const raRaw = Math.max(1e-6, absDevSum / this.cellCount);
        const targetRaUm = this.mode === 'abrasive_finishing'
            ? (this.substrate.initialRaUm ?? 3.2)
            : (this.substrate.fiberRoughnessRaUm ?? 4.5);
        const scaleUm = targetRaUm / raRaw;

        const baseThickUm = this.substrate.initialThicknessUm ?? 100.0;
        const rho = this.substrate.densityKgM3;
        const umToUgPerCell = rho * this.cellAreaM2 * 1e-6 * KG_TO_UG; // ug per 1 um thickness in 1 cell

        let totalMetal = 0;
        for (let i = 0; i < this.cellCount; i++) {
            const zUm = raw[i] * scaleUm;
            this.fiberHeightUm[i] = zUm;
            this.initialHeightUm[i] = zUm;
            this.valleyVoidFraction[i] = 1.0;
            this.compressionDepthUm[i] = 0.0;
            if (this.mode === 'abrasive_finishing') {
                const hTotal = baseThickUm + zUm;
                this.metalStockHeightUm[i] = hTotal;
                const mCell = hTotal * umToUgPerCell;
                this.metalMassUg[i] = mCell;
                totalMetal += mCell;
            }
        }
        this.initialTotalMetalMassUg = totalMetal;
        this.initialRaUm = this.computeSurfaceRaUm();
    }

    /** Exact ISO 4287 arithmetic average surface roughness Ra (um) over active region or full grid. */
    computeSurfaceRaUm(region = null) {
        const arr = this.mode === 'abrasive_finishing' ? this.metalStockHeightUm : this.fiberHeightUm;
        const c0 = region ? clamp(Math.floor(region.xMinM / this.dxM), 0, this.cols - 1) : 0;
        const c1 = region ? clamp(Math.ceil(region.xMaxM / this.dxM), c0 + 1, this.cols) : this.cols;
        const r0 = region ? clamp(Math.floor(region.yMinM / this.dyM), 0, this.rows - 1) : 0;
        const r1 = region ? clamp(Math.ceil(region.yMaxM / this.dyM), r0 + 1, this.rows) : this.rows;

        let sum = 0;
        let count = 0;
        for (let r = r0; r < r1; r++) {
            for (let c = c0; c < c1; c++) {
                sum += arr[r * this.cols + c];
                count++;
            }
        }
        if (count === 0) return 0;
        const mean = sum / count;
        let absSum = 0;
        for (let r = r0; r < r1; r++) {
            for (let c = c0; c < c1; c++) {
                absSum += Math.abs(arr[r * this.cols + c] - mean);
            }
        }
        return absSum / count;
    }

    /**
     * Build normalized partition-of-unity contact footprint weights over grid cells around (xM, yM).
     * Guarantees sum(weights) === 1.0 so mass transfer is grid-resolution convergent!
     */
    _computeContactFootprint(xM, yM, radiusM) {
        const effR = Math.max(radiusM, Math.max(this.dxM, this.dyM) * 0.85);
        const cMin = clamp(Math.floor((xM - effR) / this.dxM), 0, this.cols - 1);
        const cMax = clamp(Math.ceil((xM + effR) / this.dxM), 0, this.cols - 1);
        const rMin = clamp(Math.floor((yM - effR) / this.dyM), 0, this.rows - 1);
        const rMax = clamp(Math.ceil((yM + effR) / this.dyM), 0, this.rows - 1);

        const cells = [];
        let wSum = 0;
        const invR2 = 1.0 / (effR * effR);

        for (let r = rMin; r <= rMax; r++) {
            const cy = (r + 0.5) * this.dyM;
            const dy = cy - yM;
            for (let c = cMin; c <= cMax; c++) {
                const cx = (c + 0.5) * this.dxM;
                const dx = cx - xM;
                const d2 = (dx * dx + dy * dy) * invR2;
                if (d2 >= 1.0) continue;
                // Smooth Hertzian pressure profile (1 - r^2)^1.5
                const w = Math.pow(1.0 - d2, 1.5);
                if (w > 1e-12) {
                    cells.push({ idx: r * this.cols + c, c, r, w });
                    wSum += w;
                }
            }
        }
        if (wSum <= 0) {
            const c = clamp(Math.floor(xM / this.dxM), 0, this.cols - 1);
            const r = clamp(Math.floor(yM / this.dyM), 0, this.rows - 1);
            return [{ idx: r * this.cols + c, c, r, w: 1.0 }];
        }
        const invSum = 1.0 / wSum;
        for (let i = 0; i < cells.length; i++) cells[i].w *= invSum;
        return cells;
    }

    /**
     * Unified conserved contact stroke across `fromM -> toM`.
     * Handles:
     *   - Graphite pencil deposition + fiber compression + loose smear advection
     *   - Rubber eraser lifting into debris + rubber crumb wear (leaving fiber indentation & valley ghost!)
     *   - Industrial abrasive peak-truncation metal stock removal + Ra reduction + swarf & grit wear
     */
    applyToolStroke({
        tool,
        fromM,
        toM,
        normalForceN = 1.2,
        speedMps = 0.05,
        clearanceM = 0.0,
        tiltRad = 0.35,
        dtS = null,
        substeps = null,
    }) {
        if (!tool) throw new Error('applyToolStroke requires a TransferToolState `tool`');
        if (tool.mode !== this.mode) {
            throw new Error(`Tool mode '${tool.mode}' does not match surface mode '${this.mode}'`);
        }

        const dx = toM[0] - fromM[0];
        const dy = toM[1] - fromM[1];
        const strokeLenM = Math.hypot(dx, dy);

        // STRICT CONTACT CAUSALITY GATE: hover or insufficient force transfers EXACTLY ZERO material!
        if (clearanceM > CLEARANCE_CONTACT_THRESHOLD_M || normalForceN < tool.minForceN || strokeLenM < 1e-12) {
            return {
                contactActive: false,
                strokeLengthM: strokeLenM,
                graphiteTransferredUg: 0,
                graphiteErasedUg: 0,
                rubberWearUg: 0,
                metalRemovedUg: 0,
                abrasiveWearUg: 0,
                meanCompressionDeltaUm: 0,
            };
        }

        const effSpeed = Math.max(1e-4, speedMps);
        const totalTimeS = strokeLenM / effSpeed;
        const nSteps = substeps !== null
            ? Math.max(1, Math.round(substeps))
            : (dtS !== null
                ? Math.max(1, Math.ceil(totalTimeS / Math.max(1e-5, dtS)))
                : Math.max(8, Math.ceil(strokeLenM / (Math.min(this.dxM, this.dyM) * 0.5))));
        const ds = strokeLenM / nSteps;
        const dirX = dx / strokeLenM;
        const dirY = dy / strokeLenM;

        let strokeGraphiteDepositedUg = 0;
        let strokeGraphiteErasedUg = 0;
        let strokeRubberWearUg = 0;
        let strokeMetalRemovedUg = 0;
        let strokeAbrasiveWearUg = 0;
        let totalCompDelta = 0;
        let compTouchCount = 0;

        for (let s = 0; s < nSteps; s++) {
            const frac = (s + 0.5) / nSteps;
            const xM = fromM[0] + dx * frac;
            const yM = fromM[1] + dy * frac;

            const forceRatio = clamp(normalForceN / Math.max(1e-4, tool.nominalForceN), 0.1, 4.0);
            const contactRadiusM = (tool.tipRadiusMm * 1e-3)
                * (1.0 + tool.pressureBroadening * (Math.sqrt(forceRatio) - 1.0) * 0.55)
                * (1.0 + tool.tiltBroadening * Math.sin(clamp(tiltRad, 0, 1.3)) * 0.35);

            const footprint = this._computeContactFootprint(xM, yM, contactRadiusM);
            const effContactAreaM2 = Math.PI * contactRadiusM * contactRadiusM;
            const workJ = normalForceN * ds * 0.35;

            if (tool.kind === 'pencil') {
                if (tool.tipMassRemainingUg <= 0) break;

                // Base Archard mass transfer potential for this substep (ug)
                const baseVolM3 = tool.archardWearM3PerNm * normalForceN * ds;
                const baseMassUg = baseVolM3 * tool.densityKgM3 * KG_TO_UG;
                const satPerCellUg = this.substrate.valleyCapacityUgPerMm2 * this.cellAreaMm2;

                const cellBound = new Float64Array(footprint.length);
                const cellSmear = new Float64Array(footprint.length);
                let candTotalUg = 0;

                for (let i = 0; i < footprint.length; i++) {
                    const { idx, w } = footprint[i];
                    // Local contact pressure (Pa) and permanent fiber compression
                    const localPressurePa = (normalForceN * w) / this.cellAreaM2;
                    const excessMPa = Math.max(0, (localPressurePa - this.substrate.fiberYieldStressPa) * 1e-6);
                    if (excessMPa > 0) {
                        const remainComp = Math.max(0, this.substrate.maxCompressionUm - this.compressionDepthUm[idx]);
                        const dComp = remainComp * (1.0 - Math.exp(-this.substrate.compressionComplianceUmPerMPa * excessMPa * (ds / Math.max(1e-4, contactRadiusM)) * 0.18));
                        this.compressionDepthUm[idx] += dComp;
                        totalCompDelta += dComp;
                        compTouchCount++;
                    }

                    // Local paper tooth & fiber-valley saturation factor
                    const toothNorm = clamp(0.5 + this.initialHeightUm[idx] / Math.max(1.0, this.substrate.fiberRoughnessRaUm * 3.0), 0.15, 1.0);
                    const cellCap = satPerCellUg * (0.65 + 0.70 * toothNorm);
                    const currentFill = clamp((this.boundGraphiteUg[idx] + 0.55 * this.smearedGraphiteUg[idx]) / Math.max(1e-9, cellCap), 0, 1);
                    // Nonlinear valley saturation: empty valleys capture graphite readily, filled valleys resist further buildup
                    const valleyAffinity = (1.0 - 0.86 * currentFill) * (0.72 + 0.56 * toothNorm);

                    const dm = baseMassUg * w * valleyAffinity;
                    const bFrac = clamp(tool.boundFraction * (1.0 - 0.35 * currentFill), 0.35, 0.90);
                    cellBound[i] = dm * bFrac;
                    cellSmear[i] = dm * (1.0 - bFrac);
                    candTotalUg += dm;
                }

                // Deduct exact mass from pencil tip (clamp if near depletion) & deposit identically onto paper
                const actualDeductedUg = tool.consumeMassUg(candTotalUg, workJ, ds);
                const scale = candTotalUg > 1e-18 ? actualDeductedUg / candTotalUg : 0;

                for (let i = 0; i < footprint.length; i++) {
                    const { idx } = footprint[i];
                    const db = cellBound[i] * scale;
                    const dsM = cellSmear[i] * scale;
                    this.boundGraphiteUg[idx] += db;
                    this.smearedGraphiteUg[idx] += dsM;
                    this.passCount[idx] += footprint[i].w;

                    const toothNorm = clamp(0.5 + this.initialHeightUm[idx] / Math.max(1.0, this.substrate.fiberRoughnessRaUm * 3.0), 0.15, 1.0);
                    const cellCap = satPerCellUg * (0.65 + 0.70 * toothNorm);
                    this.valleyVoidFraction[idx] = clamp(1.0 - this.boundGraphiteUg[idx] / Math.max(1e-9, cellCap), 0, 1);
                }

                // Exact mass-conserving shear advection of loose surface graphite along stroke direction
                const stepCol = Math.round(dirX);
                const stepRow = Math.round(dirY);
                if (stepCol !== 0 || stepRow !== 0) {
                    const advRate = clamp(tool.smearTransportRate * (ds / Math.max(this.dxM, this.dyM)) * 0.25, 0, 0.25);
                    for (let i = 0; i < footprint.length; i++) {
                        const { idx, c, r } = footprint[i];
                        const nc = c + stepCol;
                        const nr = r + stepRow;
                        if (nc < 0 || nc >= this.cols || nr < 0 || nr >= this.rows) continue;
                        const nIdx = nr * this.cols + nc;
                        const moveUg = this.smearedGraphiteUg[idx] * advRate;
                        this.smearedGraphiteUg[idx] -= moveUg;
                        this.smearedGraphiteUg[nIdx] += moveUg;
                    }
                }

                this.totalGraphiteRemovedFromPencilsUg += actualDeductedUg;
                strokeGraphiteDepositedUg += actualDeductedUg;

            } else if (tool.kind === 'eraser') {
                // Rubber eraser lifts smeared + bound graphite into debris while preserving fiber compression & deep-valley ghosting!
                const rubberVolM3 = tool.archardWearM3PerNm * normalForceN * ds;
                const rubberMassReqUg = rubberVolM3 * tool.densityKgM3 * KG_TO_UG;
                const actualRubberUg = tool.consumeMassUg(rubberMassReqUg, workJ, ds);
                this.eraserRubberDebrisUg += actualRubberUg;
                strokeRubberWearUg += actualRubberUg;

                const eraseIntensity = tool.eraseEfficiencyPerNm * normalForceN * ds / Math.max(1e-6, effContactAreaM2 * 1e4);

                for (let i = 0; i < footprint.length; i++) {
                    const { idx, w } = footprint[i];
                    // Add shed rubber crumb locally
                    this.debrisMassUg[idx] += actualRubberUg * w;

                    // Lift loose smeared graphite readily
                    const liftSmearFrac = 1.0 - Math.exp(-eraseIntensity * w * footprint.length * 1.45);
                    const liftedSmear = this.smearedGraphiteUg[idx] * liftSmearFrac;
                    this.smearedGraphiteUg[idx] -= liftedSmear;

                    // Bound graphite in compressed fiber valleys retains realistic subtle ghost fraction!
                    const compBoost = clamp(this.compressionDepthUm[idx] / Math.max(1.0, this.substrate.maxCompressionUm), 0, 1);
                    const valleyDeepness = clamp(0.5 - this.initialHeightUm[idx] / Math.max(1.0, this.substrate.fiberRoughnessRaUm * 3.0), 0, 1);
                    const protectedFloorFrac = clamp(
                        this.substrate.valleyGhostProtection * (0.45 + 0.65 * valleyDeepness + 0.85 * compBoost),
                        0.04,
                        0.42,
                    );
                    const removableBound = Math.max(0, this.boundGraphiteUg[idx] * (1.0 - protectedFloorFrac));
                    const liftBoundFrac = 1.0 - Math.exp(-eraseIntensity * w * footprint.length * 0.72);
                    const liftedBound = removableBound * liftBoundFrac;
                    this.boundGraphiteUg[idx] -= liftedBound;

                    const totalLifted = liftedSmear + liftedBound;
                    this.debrisMassUg[idx] += totalLifted;
                    this.graphiteInEraserDebrisUg += totalLifted;
                    strokeGraphiteErasedUg += totalLifted;
                    this.passCount[idx] += w;
                    // NOTE: compressionDepthUm[idx] is intentionally NOT restored — fiber groove persists!
                }

            } else if (tool.kind === 'abrasive') {
                // Industrial abrasive finishing: Abbott-Firestone peak-truncation stock removal + Ra reduction + exact swarf conservation!
                const rho = this.substrate.densityKgM3;
                const umToUgPerCell = rho * this.cellAreaM2 * 1e-6 * KG_TO_UG;

                // Compute local patch mean & minimum height for peak-truncation weighting
                let meanH = 0;
                let minH = Infinity;
                for (let i = 0; i < footprint.length; i++) {
                    const h = this.metalStockHeightUm[footprint[i].idx];
                    meanH += h * footprint[i].w;
                    if (h < minH) minH = h;
                }
                const localSpreadUm = Math.max(0.15, this.computeSurfaceRaUm());

                let stepMetalRemovedUg = 0;
                for (let i = 0; i < footprint.length; i++) {
                    const { idx, w } = footprint[i];
                    const hCur = this.metalStockHeightUm[idx];
                    if (hCur <= 1.0) continue;

                    // Local contact pressure (Pa) and Preston abrasive removal depth (um)
                    const localPressurePa = (normalForceN * w) / this.cellAreaM2;
                    // Abbott-Firestone peak truncation: protruding asperity peaks carry concentrated
                    // contact pressure while recessed valleys remain untouched until peaks are lapped down!
                    const aboveMin = Math.max(0, hCur - minH);
                    const aboveMean = Math.max(0, hCur - meanH);
                    const peakFactor = 0.04 + 4.8 * (aboveMean / localSpreadUm) + 0.18 * (aboveMin / localSpreadUm);

                    // Preston law: dh = K_p * P * ds * sharpness * peakFactor (m -> um)
                    const dhUm = clamp(
                        this.substrate.prestonCoeffM2PerN * localPressurePa * ds * tool.gritSharpness01 * peakFactor * 1e6,
                        0,
                        Math.max(0, hCur - 1.0),
                    );
                    const dmMetalUg = dhUm * umToUgPerCell;
                    this.metalStockHeightUm[idx] -= dhUm;
                    this.metalMassUg[idx] -= dmMetalUg;
                    this.removedMetalMassUg[idx] += dmMetalUg;
                    this.debrisMassUg[idx] += dmMetalUg;
                    this.passCount[idx] += w;
                    stepMetalRemovedUg += dmMetalUg;
                }

                this.swarfMetalMassUg += stepMetalRemovedUg;
                strokeMetalRemovedUg += stepMetalRemovedUg;

                // Exact conserved abrasive grit wear proportional to metal removed
                const gritReqUg = stepMetalRemovedUg * tool.abrasiveWearRatio;
                const actualGritUg = tool.consumeMassUg(gritReqUg, workJ, ds);
                this.abrasiveWearDebrisUg += actualGritUg;
                strokeAbrasiveWearUg += actualGritUg;
                for (let i = 0; i < footprint.length; i++) {
                    this.debrisMassUg[footprint[i].idx] += actualGritUg * footprint[i].w;
                }
            }
        }

        const record = {
            toolId: tool.id,
            toolKind: tool.kind,
            fromM: [...fromM],
            toM: [...toM],
            normalForceN,
            strokeLengthM: strokeLenM,
            substeps: nSteps,
            graphiteTransferredUg: strokeGraphiteDepositedUg,
            graphiteErasedUg: strokeGraphiteErasedUg,
            rubberWearUg: strokeRubberWearUg,
            metalRemovedUg: strokeMetalRemovedUg,
            abrasiveWearUg: strokeAbrasiveWearUg,
            meanCompressionDeltaUm: compTouchCount > 0 ? totalCompDelta / compTouchCount : 0,
        };
        this.strokeHistory.push(record);

        return {
            contactActive: true,
            ...record,
        };
    }

    /**
     * Exact mass-conservation & surface-state accounting ledger.
     * Verifies machine-precision mass balance (< 1e-9 ug) across every species!
     */
    getConservationLedger(tools = []) {
        let boundGraphiteUg = 0;
        let smearedGraphiteUg = 0;
        let cellDebrisUg = 0;
        let remainingMetalUg = 0;
        let removedMetalFromCellsUg = 0;
        let compSumUm = 0;
        let maxCompUm = 0;
        let compressedCells = 0;
        let voidSum = 0;

        for (let i = 0; i < this.cellCount; i++) {
            boundGraphiteUg += this.boundGraphiteUg[i];
            smearedGraphiteUg += this.smearedGraphiteUg[i];
            cellDebrisUg += this.debrisMassUg[i];
            remainingMetalUg += this.metalMassUg[i];
            removedMetalFromCellsUg += this.removedMetalMassUg[i];
            voidSum += this.valleyVoidFraction[i];
            const comp = this.compressionDepthUm[i];
            compSumUm += comp;
            if (comp > maxCompUm) maxCompUm = comp;
            if (comp > 1e-6) compressedCells++;
        }

        const graphiteOnPaperUg = boundGraphiteUg + smearedGraphiteUg;
        const graphiteAccountedUg = graphiteOnPaperUg + this.graphiteInEraserDebrisUg;
        const graphiteErrorUg = Math.abs(this.totalGraphiteRemovedFromPencilsUg - graphiteAccountedUg);

        // Optional cross-check directly against supplied TransferToolState instances
        let toolPencilRemovedUg = null;
        let toolEraserRemovedUg = null;
        let toolAbrasiveRemovedUg = null;
        if (Array.isArray(tools) && tools.length > 0) {
            toolPencilRemovedUg = 0;
            toolEraserRemovedUg = 0;
            toolAbrasiveRemovedUg = 0;
            for (const t of tools) {
                if (t.kind === 'pencil') toolPencilRemovedUg += t.cumulativeRemovedFromTipUg;
                if (t.kind === 'eraser') toolEraserRemovedUg += t.cumulativeRemovedFromTipUg;
                if (t.kind === 'abrasive') toolAbrasiveRemovedUg += t.cumulativeRemovedFromTipUg;
            }
        }

        const pencilToolErrorUg = toolPencilRemovedUg !== null
            ? Math.abs(toolPencilRemovedUg - graphiteAccountedUg)
            : graphiteErrorUg;
        const eraserRubberErrorUg = toolEraserRemovedUg !== null
            ? Math.abs(toolEraserRemovedUg - this.eraserRubberDebrisUg)
            : 0;
        const metalSwarfErrorUg = Math.abs(removedMetalFromCellsUg - this.swarfMetalMassUg);
        const metalTotalBalanceErrorUg = this.mode === 'abrasive_finishing'
            ? Math.abs(this.initialTotalMetalMassUg - (remainingMetalUg + this.swarfMetalMassUg))
            : 0;
        const abrasiveToolErrorUg = toolAbrasiveRemovedUg !== null
            ? Math.abs(toolAbrasiveRemovedUg - this.abrasiveWearDebrisUg)
            : 0;

        const maxErrorUg = Math.max(
            graphiteErrorUg,
            pencilToolErrorUg,
            eraserRubberErrorUg,
            metalSwarfErrorUg,
            abrasiveToolErrorUg,
        );

        return {
            mode: this.mode,
            substrateId: this.substrateId,
            grid: { cols: this.cols, rows: this.rows, widthM: this.widthM, heightM: this.heightM },
            graphiteRemovedFromTipUg: this.totalGraphiteRemovedFromPencilsUg,
            graphiteBoundOnPaperUg: boundGraphiteUg,
            graphiteSmearedOnPaperUg: smearedGraphiteUg,
            graphiteDepositedOnPaperUg: graphiteOnPaperUg,
            graphiteInEraserDebrisUg: this.graphiteInEraserDebrisUg,
            eraserRubberDebrisUg: this.eraserRubberDebrisUg,
            totalDebrisOnSurfaceUg: cellDebrisUg,
            initialTotalMetalMassUg: this.initialTotalMetalMassUg,
            remainingMetalMassUg: remainingMetalUg,
            removedMetalFromCellsUg,
            swarfMetalMassUg: this.swarfMetalMassUg,
            abrasiveWearDebrisUg: this.abrasiveWearDebrisUg,
            initialRaUm: this.initialRaUm,
            surfaceRaUm: this.computeSurfaceRaUm(),
            meanCompressionUm: compSumUm / this.cellCount,
            maxCompressionUm: maxCompUm,
            compressedCells,
            meanValleyVoidFraction: voidSum / this.cellCount,
            graphiteErrorUg,
            pencilToolErrorUg,
            eraserRubberErrorUg,
            metalSwarfErrorUg,
            metalTotalBalanceErrorUg,
            abrasiveToolErrorUg,
            maxConservationErrorUg: maxErrorUg,
            isConserved: maxErrorUg < 1e-9 && (this.mode !== 'abrasive_finishing' || metalTotalBalanceErrorUg < 1e-6),
        };
    }

    /** Inspect local region stats (e.g. compare erased half of a stroke vs untouched half). */
    inspectRegion({ xMinM, xMaxM, yMinM, yMaxM }) {
        const c0 = clamp(Math.floor(xMinM / this.dxM), 0, this.cols - 1);
        const c1 = clamp(Math.ceil(xMaxM / this.dxM), c0 + 1, this.cols);
        const r0 = clamp(Math.floor(yMinM / this.dyM), 0, this.rows - 1);
        const r1 = clamp(Math.ceil(yMaxM / this.dyM), r0 + 1, this.rows);

        let boundUg = 0, smearedUg = 0, debrisUg = 0, removedMetalUg = 0;
        let compSum = 0, maxComp = 0, count = 0;
        for (let r = r0; r < r1; r++) {
            for (let c = c0; c < c1; c++) {
                const idx = r * this.cols + c;
                boundUg += this.boundGraphiteUg[idx];
                smearedUg += this.smearedGraphiteUg[idx];
                debrisUg += this.debrisMassUg[idx];
                removedMetalUg += this.removedMetalMassUg[idx];
                compSum += this.compressionDepthUm[idx];
                if (this.compressionDepthUm[idx] > maxComp) maxComp = this.compressionDepthUm[idx];
                count++;
            }
        }
        return {
            cellCount: count,
            boundGraphiteUg: boundUg,
            smearedGraphiteUg: smearedUg,
            totalGraphiteUg: boundUg + smearedUg,
            debrisMassUg: debrisUg,
            removedMetalUg,
            meanCompressionUm: count > 0 ? compSum / count : 0,
            maxCompressionUm: maxComp,
            regionRaUm: this.computeSurfaceRaUm({ xMinM, xMaxM, yMinM, yMaxM }),
        };
    }

    save() {
        return {
            schema: 'worldsim.material_transfer_surface.v1',
            mode: this.mode,
            substrateId: this.substrateId,
            substrate: deepClone(this.substrate),
            seed: this.seed,
            widthM: this.widthM,
            heightM: this.heightM,
            cols: this.cols,
            rows: this.rows,
            fiberHeightUm: Array.from(this.fiberHeightUm),
            initialHeightUm: Array.from(this.initialHeightUm),
            valleyVoidFraction: Array.from(this.valleyVoidFraction),
            compressionDepthUm: Array.from(this.compressionDepthUm),
            boundGraphiteUg: Array.from(this.boundGraphiteUg),
            smearedGraphiteUg: Array.from(this.smearedGraphiteUg),
            debrisMassUg: Array.from(this.debrisMassUg),
            metalStockHeightUm: Array.from(this.metalStockHeightUm),
            metalMassUg: Array.from(this.metalMassUg),
            removedMetalMassUg: Array.from(this.removedMetalMassUg),
            passCount: Array.from(this.passCount),
            totalGraphiteRemovedFromPencilsUg: this.totalGraphiteRemovedFromPencilsUg,
            graphiteInEraserDebrisUg: this.graphiteInEraserDebrisUg,
            eraserRubberDebrisUg: this.eraserRubberDebrisUg,
            initialTotalMetalMassUg: this.initialTotalMetalMassUg,
            swarfMetalMassUg: this.swarfMetalMassUg,
            abrasiveWearDebrisUg: this.abrasiveWearDebrisUg,
            initialRaUm: this.initialRaUm,
            strokeHistory: deepClone(this.strokeHistory),
        };
    }

    load(snapshot) {
        if (!snapshot || snapshot.schema !== 'worldsim.material_transfer_surface.v1') {
            throw new Error('Invalid MaterialTransferSurface snapshot');
        }
        this.mode = snapshot.mode;
        this.substrateId = snapshot.substrateId;
        this.substrate = deepClone(snapshot.substrate);
        this.seed = snapshot.seed;
        this.widthM = snapshot.widthM;
        this.heightM = snapshot.heightM;
        this.cols = snapshot.cols;
        this.rows = snapshot.rows;
        this.cellCount = this.cols * this.rows;
        this.dxM = this.widthM / this.cols;
        this.dyM = this.heightM / this.rows;
        this.cellAreaM2 = this.dxM * this.dyM;
        this.cellAreaMm2 = this.cellAreaM2 * 1e6;

        this.fiberHeightUm = Float64Array.from(snapshot.fiberHeightUm);
        this.initialHeightUm = Float64Array.from(snapshot.initialHeightUm);
        this.valleyVoidFraction = Float64Array.from(snapshot.valleyVoidFraction);
        this.compressionDepthUm = Float64Array.from(snapshot.compressionDepthUm);
        this.boundGraphiteUg = Float64Array.from(snapshot.boundGraphiteUg);
        this.smearedGraphiteUg = Float64Array.from(snapshot.smearedGraphiteUg);
        this.debrisMassUg = Float64Array.from(snapshot.debrisMassUg);
        this.metalStockHeightUm = Float64Array.from(snapshot.metalStockHeightUm);
        this.metalMassUg = Float64Array.from(snapshot.metalMassUg);
        this.removedMetalMassUg = Float64Array.from(snapshot.removedMetalMassUg);
        this.passCount = Float64Array.from(snapshot.passCount);

        this.totalGraphiteRemovedFromPencilsUg = snapshot.totalGraphiteRemovedFromPencilsUg;
        this.graphiteInEraserDebrisUg = snapshot.graphiteInEraserDebrisUg;
        this.eraserRubberDebrisUg = snapshot.eraserRubberDebrisUg;
        this.initialTotalMetalMassUg = snapshot.initialTotalMetalMassUg;
        this.swarfMetalMassUg = snapshot.swarfMetalMassUg;
        this.abrasiveWearDebrisUg = snapshot.abrasiveWearDebrisUg;
        this.initialRaUm = snapshot.initialRaUm;
        this.strokeHistory = deepClone(snapshot.strokeHistory);
        return this;
    }

    static load(snapshot) {
        const s = new MaterialTransferSurface({
            mode: snapshot.mode,
            substrate: snapshot.substrateId,
            widthM: snapshot.widthM,
            heightM: snapshot.heightM,
            cols: snapshot.cols,
            rows: snapshot.rows,
            seed: snapshot.seed,
        });
        return s.load(snapshot);
    }
}

// ============================================================================
// 3. Structured Mechanism Diff (Film 3: "One Mark, Three Scales")
// ============================================================================

/**
 * Contrast additive graphite deposition/erasure on fibrous paper against subtractive
 * industrial abrasive finishing on metal under the shared conservation kernel.
 */
export function compareMaterialMechanisms(graphiteSurface, abrasiveSurface) {
    const gLedger = graphiteSurface.getConservationLedger();
    const aLedger = abrasiveSurface.getConservationLedger();

    return {
        sharedConservationKernel: {
            spatialFootprintModel: 'normalized_hertzian_partition_of_unity',
            contactCausalityGateM: CLEARANCE_CONTACT_THRESHOLD_M,
            wearScalingLaw: 'archard_preston_normal_force_times_slip',
            massAccountingToleranceUg: 1e-9,
            bothConserved: gLedger.isConserved && aLedger.isConserved,
        },
        mechanismDifferences: {
            massFlowDirection: {
                graphite_paper: 'additive_tool_to_substrate (pencil lead -> paper fiber valleys + loose smear)',
                abrasive_finishing: 'subtractive_substrate_to_swarf (metal asperity peaks -> loose swarf)',
            },
            dominantWearBody: {
                graphite_paper: 'sacrificial_tool_core (soft graphite/clay wears onto rougher cellulose fibers)',
                abrasive_finishing: 'workpiece_surface_asperities (hard Al2O3/SiC grit cuts metal peaks while dulling gradually)',
            },
            topographyEvolution: {
                graphite_paper: 'valley_void_filling_and_plastic_fiber_indentation (permanent groove persists after erasure)',
                abrasive_finishing: 'abbott_firestone_peak_truncation (surface Ra drops from milled toward lapped finish)',
            },
            reversibilityAndResidualHistory: {
                graphite_paper: 'partial_erasure_transfers_graphite_to_rubber_debris_leaving_fiber_groove_and_valley_ghost',
                abrasive_finishing: 'irreversible_metal_stock_removal_requiring_rework_or_scrap_if_undersize',
            },
        },
        quantitativeComparison: {
            graphite_paper: {
                substrateId: gLedger.substrateId,
                graphiteRemovedFromTipUg: gLedger.graphiteRemovedFromTipUg,
                graphiteRemainingOnPaperUg: gLedger.graphiteDepositedOnPaperUg,
                graphiteInEraserDebrisUg: gLedger.graphiteInEraserDebrisUg,
                eraserRubberDebrisUg: gLedger.eraserRubberDebrisUg,
                maxFiberCompressionUm: gLedger.maxCompressionUm,
                conservationErrorUg: gLedger.graphiteErrorUg,
            },
            abrasive_finishing: {
                substrateId: aLedger.substrateId,
                initialRaUm: aLedger.initialRaUm,
                finalRaUm: aLedger.surfaceRaUm,
                raReductionFraction: aLedger.initialRaUm > 0
                    ? (aLedger.initialRaUm - aLedger.surfaceRaUm) / aLedger.initialRaUm
                    : 0,
                swarfMetalMassUg: aLedger.swarfMetalMassUg,
                abrasiveWearDebrisUg: aLedger.abrasiveWearDebrisUg,
                conservationErrorUg: aLedger.metalSwarfErrorUg,
            },
        },
    };
}
