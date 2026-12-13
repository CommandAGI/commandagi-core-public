/**
 * Physically Grounded Writing, Drawing, Erasure & Document Evaluation Engine
 * for CommandAGI's shared open-source simulation kernel.
 *
 * Pure ES module: zero DOM dependencies, zero external npm dependencies,
 * deterministic PRNG & raster physics, strict SI units (meters, Newtons,
 * seconds, radians, micrograms).
 *
 * Core physical guarantees:
 *  - Strict contact causality: hovering tips (zClearanceM > 0.0002 m) or
 *    insufficient normal force (normalForceN < media.minForceN) deposit
 *    EXACTLY zero pigment, cause zero wear, and produce zero friction.
 *  - Pressure-modulated contact ellipse with tilt/azimuth broadening,
 *    paper micro-tooth valley filling, velocity starvation & capillary pooling.
 *  - Archard abrasive wear of graphite tips (tip radius widens, lead shortens).
 *  - Permanent plastic fiber indentation on compliant substrates.
 *  - Wetness decay over time (wet ink smears along palm/finger velocity;
 *    dry ink resists smearing; dry friable graphite/dry-erase smudges under shear).
 *  - Abrasive rubber erasure proportional to normalForceN * velMps * dt,
 *    preserving subtle ghosting in deeply indented grooves and shedding crumbs.
 *  - Pure image-space raster analysis (`inkCoverage`, `extractInkBoundingBoxes`)
 *    with zero privileged knowledge of agent intent.
 */

const CLEARANCE_CONTACT_THRESHOLD_M = 0.0002;
const FILM_THICKNESS_AT_FULL_OPACITY_M = 3.5e-7; // ~0.35 µm nominal pigment film thickness
const ERASER_CRUMB_VOLUME_M3 = 4.0e-12; // ~0.004 mm³ per fine rubber crumb

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Deterministic 32-bit hash & value-noise utilities (splitmix32 / Murmur-style).
 */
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

function fbm2D(x, y, seed, octaves = 3) {
    let sum = 0;
    let amp = 0.55;
    let freq = 1.0;
    let norm = 0;
    for (let o = 0; o < octaves; o++) {
        sum += amp * valueNoise2D(x * freq, y * freq, seed + o * 1013);
        norm += amp;
        amp *= 0.5;
        freq *= 2.03;
    }
    return sum / norm;
}

/**
 * Empirically grounded physical writing, painting, and erasure media profiles.
 * All units are SI (N, m, s, kg/m³, m³/(N·m)).
 */
export const WRITING_MEDIA = Object.freeze({
    graphite_hb: Object.freeze({
        id: 'graphite_hb',
        category: 'graphite',
        minForceN: 0.12,
        nominalForceN: 1.2,
        maxForceN: 5.0,
        baseRadiusM: 0.00035,
        maxTipRadiusM: 0.0011,
        tiltBroadening: 2.2,
        pressureBroadening: 0.48,
        wearRate: 4.2e-11, // m³/(N·m) Archard volumetric wear coefficient
        velocityStarvation: 0.08,
        poolingRate: 0.0,
        smearSusceptibility: 0.45,
        friability: 0.42, // dry surface graphite dust smears moderately under palm shear
        initialWetness: 0.0,
        dryTimeS: 0.0,
        eraseRate: 0.0,
        erasability: 0.96,
        depositRate: 0.78,
        toothSensitivity: 0.85,
        indentTransfer: 0.9,
        densityKgM3: 2200,
        rgb: Object.freeze([66, 68, 72]),
        frictionMu: 0.28,
        acousticRoughness: 0.95,
    }),
    graphite_2b: Object.freeze({
        id: 'graphite_2b',
        category: 'graphite',
        minForceN: 0.08,
        nominalForceN: 0.9,
        maxForceN: 4.0,
        baseRadiusM: 0.00045,
        maxTipRadiusM: 0.00125,
        tiltBroadening: 2.8,
        pressureBroadening: 0.58,
        wearRate: 9.0e-11, // softer clay/graphite binder wears ~2.1× faster than HB
        velocityStarvation: 0.06,
        poolingRate: 0.0,
        smearSusceptibility: 0.78,
        friability: 0.68,
        initialWetness: 0.0,
        dryTimeS: 0.0,
        eraseRate: 0.0,
        erasability: 0.98,
        depositRate: 0.9,
        toothSensitivity: 0.9,
        indentTransfer: 0.68,
        densityKgM3: 2150,
        rgb: Object.freeze([36, 38, 42]),
        frictionMu: 0.22,
        acousticRoughness: 0.72,
    }),
    ballpoint_ink: Object.freeze({
        id: 'ballpoint_ink',
        category: 'ink',
        minForceN: 0.25,
        nominalForceN: 1.6,
        maxForceN: 6.0,
        baseRadiusM: 0.00035,
        maxTipRadiusM: 0.0005,
        tiltBroadening: 0.15,
        pressureBroadening: 0.28,
        wearRate: 0.0,
        velocityStarvation: 1.8, // viscous oil-paste ink thins/skips on rapid swipes
        poolingRate: 0.05,
        smearSusceptibility: 0.28,
        friability: 0.0,
        initialWetness: 0.65,
        dryTimeS: 1.8,
        eraseRate: 0.0,
        erasability: 0.1,
        depositRate: 0.88,
        toothSensitivity: 0.18,
        indentTransfer: 1.0,
        densityKgM3: 1120,
        rgb: Object.freeze([24, 48, 128]),
        frictionMu: 0.18,
        acousticRoughness: 0.35,
    }),
    fountain_ink: Object.freeze({
        id: 'fountain_ink',
        category: 'ink',
        minForceN: 0.03,
        nominalForceN: 0.45,
        maxForceN: 2.5,
        baseRadiusM: 0.00028,
        maxTipRadiusM: 0.00075,
        tiltBroadening: 1.4,
        pressureBroadening: 0.65, // tine flex widens stroke under force
        wearRate: 0.0,
        velocityStarvation: 1.1,
        poolingRate: 0.85, // capillary feed pools generously at near-zero speed
        smearSusceptibility: 0.95,
        friability: 0.0,
        initialWetness: 1.0,
        dryTimeS: 6.0,
        eraseRate: 0.0,
        erasability: 0.05,
        depositRate: 0.92,
        toothSensitivity: 0.12,
        indentTransfer: 0.55,
        densityKgM3: 1050,
        rgb: Object.freeze([16, 28, 72]),
        frictionMu: 0.2,
        acousticRoughness: 0.62,
    }),
    whiteboard_marker: Object.freeze({
        id: 'whiteboard_marker',
        category: 'ink',
        minForceN: 0.05,
        nominalForceN: 0.7,
        maxForceN: 3.5,
        baseRadiusM: 0.0018,
        maxTipRadiusM: 0.0032,
        tiltBroadening: 2.6, // chisel felt tip widens strongly on tilt
        pressureBroadening: 0.42,
        wearRate: 0.0,
        velocityStarvation: 1.4, // felt tip starves at high swipe speeds
        poolingRate: 0.3,
        smearSusceptibility: 0.92,
        friability: 0.12, // on non-porous enamel, engine boosts friability to dry-erase level
        initialWetness: 0.85,
        dryTimeS: 2.5,
        eraseRate: 0.0,
        erasability: 0.97,
        depositRate: 0.94,
        toothSensitivity: 0.1,
        indentTransfer: 0.08,
        densityKgM3: 980,
        rgb: Object.freeze([20, 22, 26]),
        frictionMu: 0.24,
        acousticRoughness: 0.48,
    }),
    oil_brush: Object.freeze({
        id: 'oil_brush',
        category: 'paint',
        minForceN: 0.02,
        nominalForceN: 0.5,
        maxForceN: 3.0,
        baseRadiusM: 0.0032,
        maxTipRadiusM: 0.008,
        tiltBroadening: 2.4,
        pressureBroadening: 1.2, // compliant bristles splay markedly under load
        wearRate: 0.0,
        velocityStarvation: 0.55,
        poolingRate: 0.22,
        smearSusceptibility: 0.98,
        friability: 0.0,
        initialWetness: 1.0,
        dryTimeS: 3600.0, // linseed oil oxidizes slowly over hours
        eraseRate: 0.0,
        erasability: 0.16,
        depositRate: 0.95,
        toothSensitivity: 0.45,
        indentTransfer: 0.02,
        densityKgM3: 1450,
        rgb: Object.freeze([168, 42, 34]),
        frictionMu: 0.16,
        acousticRoughness: 0.2,
    }),
    rubber_eraser: Object.freeze({
        id: 'rubber_eraser',
        category: 'eraser',
        minForceN: 0.3,
        nominalForceN: 2.5,
        maxForceN: 10.0,
        baseRadiusM: 0.0065,
        maxTipRadiusM: 0.009,
        tiltBroadening: 1.1,
        pressureBroadening: 0.28,
        wearRate: 4.5e-10, // elastomer crumb generation proportional to F_N * slip
        velocityStarvation: 0.0,
        poolingRate: 0.0,
        smearSusceptibility: 0.0,
        friability: 0.0,
        initialWetness: 0.0,
        dryTimeS: 0.0,
        eraseRate: 46.0, // abrasive removal coefficient (1 / (N·m))
        erasability: 0.0,
        depositRate: 0.0,
        toothSensitivity: 0.2,
        indentTransfer: 0.04,
        densityKgM3: 1180,
        rgb: Object.freeze([235, 178, 172]),
        frictionMu: 0.85,
        acousticRoughness: 1.15,
    }),
});

/**
 * Physical writing/drawing substrate profiles.
 */
export const PAPER_PROFILES = Object.freeze({
    bond_80gsm: Object.freeze({
        id: 'bond_80gsm',
        grammageGsm: 80,
        grainAmplitude: 0.22,
        grainFrequencyM: 0.0008,
        absorption: 0.65,
        indentCompliance: 0.55,
        frictionScale: 1.0,
        baseRgb: Object.freeze([248, 247, 244]),
        weavePattern: false,
        gridSpacingM: 0,
        gridRgb: null,
    }),
    exam_grid: Object.freeze({
        id: 'exam_grid',
        grammageGsm: 80,
        grainAmplitude: 0.2,
        grainFrequencyM: 0.00075,
        absorption: 0.6,
        indentCompliance: 0.52,
        frictionScale: 0.98,
        baseRgb: Object.freeze([246, 248, 250]),
        weavePattern: false,
        gridSpacingM: 0.005, // 5 mm engineering / exam grid
        gridRgb: Object.freeze([216, 226, 236]),
    }),
    sketch_tooth_160gsm: Object.freeze({
        id: 'sketch_tooth_160gsm',
        grammageGsm: 160,
        grainAmplitude: 0.62,
        grainFrequencyM: 0.0013,
        absorption: 0.8,
        indentCompliance: 0.78,
        frictionScale: 1.28,
        baseRgb: Object.freeze([244, 239, 228]),
        weavePattern: false,
        gridSpacingM: 0,
        gridRgb: null,
    }),
    whiteboard_enamel: Object.freeze({
        id: 'whiteboard_enamel',
        grammageGsm: 0,
        grainAmplitude: 0.02,
        grainFrequencyM: 0.0005,
        absorption: 0.0,
        indentCompliance: 0.0,
        frictionScale: 0.55,
        baseRgb: Object.freeze([242, 245, 248]),
        weavePattern: false,
        gridSpacingM: 0,
        gridRgb: null,
    }),
    canvas_linen: Object.freeze({
        id: 'canvas_linen',
        grammageGsm: 380,
        grainAmplitude: 0.78,
        grainFrequencyM: 0.0016,
        absorption: 0.35,
        indentCompliance: 0.4,
        frictionScale: 1.38,
        baseRgb: Object.freeze([236, 228, 212]),
        weavePattern: true,
        gridSpacingM: 0,
        gridRgb: null,
    }),
});

function resolveMedium(medium) {
    if (typeof medium === 'string') {
        const profile = WRITING_MEDIA[medium];
        if (!profile) {
            throw new Error(`Unknown writing medium: "${medium}"`);
        }
        return profile;
    }
    if (medium && typeof medium === 'object') {
        return medium;
    }
    throw new Error('Writing medium must be a known key in WRITING_MEDIA or a profile object');
}

function resolvePaperProfile(profile) {
    if (typeof profile === 'string') {
        const resolved = PAPER_PROFILES[profile];
        if (!resolved) {
            throw new Error(`Unknown paper profile: "${profile}"`);
        }
        return resolved;
    }
    if (profile && typeof profile === 'object') {
        return profile;
    }
    return PAPER_PROFILES.bond_80gsm;
}

function parseVelXY(velXY) {
    if (!velXY) return null;
    if (Array.isArray(velXY)) {
        const vx = Number(velXY[0]);
        const vy = Number(velXY[1]);
        if (Number.isFinite(vx) && Number.isFinite(vy)) {
            return [vx, vy];
        }
        return null;
    }
    if (typeof velXY === 'object') {
        const vx = Number(velXY.x ?? velXY.vx ?? 0);
        const vy = Number(velXY.y ?? velXY.vy ?? 0);
        if (Number.isFinite(vx) && Number.isFinite(vy)) {
            return [vx, vy];
        }
    }
    return null;
}

/**
 * Helper to create a mutable physical tool state object compatible with
 * `SurfaceWritingEngine.applyTipContact` and `applyEraserContact`.
 */
export function createToolState(medium = 'graphite_hb', overrides = {}) {
    const media = resolveMedium(medium);
    return {
        medium: media.id ?? 'custom',
        tipRadiusM: media.baseRadiusM,
        maxTipRadiusM: media.maxTipRadiusM ?? media.baseRadiusM * 3.2,
        leadLengthM: media.category === 'graphite' ? 0.015 : media.category === 'eraser' ? 0.045 : Infinity,
        coneHalfAngleRad: 0.3, // ~17.2 deg sharpened pencil taper
        inkRemainingMl: media.category === 'ink' || media.category === 'paint' ? 1.5 : Infinity,
        totalDistanceM: 0,
        totalWornVolumeM3: 0,
        ...overrides,
    };
}

function generatePaperTooth(resX, resY, widthM, heightM, paper, seed) {
    const n = resX * resY;
    const tooth = new Float32Array(n);
    const freqM = Math.max(1e-4, paper.grainFrequencyM || 0.0008);
    const pxW = widthM / resX;
    const pxH = heightM / resY;
    const isWeave = Boolean(paper.weavePattern);
    const twoPi = Math.PI * 2;

    for (let iy = 0; iy < resY; iy++) {
        const yM = (iy + 0.5) * pxH;
        const ny = yM / freqM;
        const rowOffset = iy * resX;
        for (let ix = 0; ix < resX; ix++) {
            const xM = (ix + 0.5) * pxW;
            const nx = xM / freqM;
            let val = fbm2D(nx, ny, seed, 3);
            if (isWeave) {
                // Woven warp/weft linen relief superposed on organic fiber grain
                const warp = 0.5 + 0.5 * Math.cos(twoPi * nx);
                const weft = 0.5 + 0.5 * Math.cos(twoPi * ny);
                const weave = 0.5 * (warp + weft);
                val = 0.45 * val + 0.55 * weave;
            }
            tooth[rowOffset + ix] = clamp(val, 0, 1);
        }
    }
    return tooth;
}

function createPage(pageIndex, resX, resY, widthM, heightM, paperProfile, seed) {
    const n = resX * resY;
    const pageSeed = (seed + Math.imul(pageIndex + 1, 7919)) | 0;
    return {
        pageIndex,
        paperProfile,
        pigmentR: new Float32Array(n),
        pigmentG: new Float32Array(n),
        pigmentB: new Float32Array(n),
        opacity: new Float32Array(n),
        wetness: new Float32Array(n),
        indentation: new Float32Array(n),
        paperTooth: generatePaperTooth(resX, resY, widthM, heightM, paperProfile, pageSeed),
        smearability: new Float32Array(n),
        friability: new Float32Array(n),
        erasability: new Float32Array(n),
        dryRate: new Float32Array(n),
        hasWetPixels: false,
        depositedMassUg: 0,
        eraserCrumbCount: 0,
        strokeSteps: 0,
    };
}

/**
 * Physical 2D sheet & multi-page notebook simulation engine.
 */
export class SurfaceWritingEngine {
    constructor(options = {}) {
        const widthM = Number(options.widthM ?? 0.21); // A4 width (210 mm)
        const heightM = Number(options.heightM ?? 0.297); // A4 height (297 mm)
        const resX = Math.max(8, Math.round(Number(options.resX ?? 420)));
        const defaultResY = options.resX != null && options.resY == null
            ? Math.max(8, Math.round(resX * (heightM / widthM)))
            : 594;
        const resY = Math.max(8, Math.round(Number(options.resY ?? defaultResY)));
        const pageCount = Math.max(1, Math.round(Number(options.pageCount ?? 1)));
        const seed = Math.trunc(Number(options.seed ?? 1337));

        if (!Number.isFinite(widthM) || widthM <= 0 || !Number.isFinite(heightM) || heightM <= 0) {
            throw new Error('SurfaceWritingEngine requires positive finite widthM and heightM');
        }

        this.widthM = widthM;
        this.heightM = heightM;
        this.resX = resX;
        this.resY = resY;
        this.pxWidthM = widthM / resX;
        this.pxHeightM = heightM / resY;
        this.pixelAreaM2 = this.pxWidthM * this.pxHeightM;
        this.seed = seed;
        this.paperProfile = resolvePaperProfile(options.paperProfile ?? 'bond_80gsm');

        this.pages = [];
        for (let i = 0; i < pageCount; i++) {
            this.pages.push(
                createPage(i, this.resX, this.resY, this.widthM, this.heightM, this.paperProfile, this.seed),
            );
        }

        this.activePage = clamp(Math.trunc(Number(options.activePage ?? 0)), 0, this.pages.length - 1);
        this.pageTurnAngleRad = clamp(Number(options.pageTurnAngleRad ?? 0), 0, Math.PI);
        this.timeS = 0;
    }

    get pageCount() {
        return this.pages.length;
    }

    getPage(pageIndex = this.activePage) {
        const idx = Math.trunc(Number(pageIndex));
        if (!Number.isInteger(idx) || idx < 0 || idx >= this.pages.length) {
            throw new RangeError(`Invalid pageIndex ${pageIndex} (valid range: 0..${this.pages.length - 1})`);
        }
        return this.pages[idx];
    }

    setActivePage(pageIndex) {
        const idx = Math.trunc(Number(pageIndex));
        if (!Number.isInteger(idx) || idx < 0 || idx >= this.pages.length) {
            throw new RangeError(`Invalid pageIndex ${pageIndex} (valid range: 0..${this.pages.length - 1})`);
        }
        this.activePage = idx;
        return this.pages[idx];
    }

    setPageTurnAngle(angleRad) {
        this.pageTurnAngleRad = clamp(Number(angleRad) || 0, 0, Math.PI);
        return this.pageTurnAngleRad;
    }

    /**
     * Advance physical page-turn hinge angle by angularVelRadPerS * dt.
     * Flips `activePage` forward when passing Math.PI or backward below 0.
     */
    advancePageTurn(angularVelRadPerS, dt) {
        if (!Number.isFinite(angularVelRadPerS) || !Number.isFinite(dt) || dt <= 0) {
            return { activePage: this.activePage, pageTurnAngleRad: this.pageTurnAngleRad, turned: false };
        }
        let angle = this.pageTurnAngleRad + angularVelRadPerS * dt;
        let turned = false;
        if (angle >= Math.PI) {
            if (this.activePage < this.pages.length - 1) {
                this.activePage += 1;
                angle = clamp(angle - Math.PI, 0, Math.PI);
                turned = true;
            } else {
                angle = Math.PI;
            }
        } else if (angle < 0) {
            if (this.activePage > 0) {
                this.activePage -= 1;
                angle = clamp(angle + Math.PI, 0, Math.PI);
                turned = true;
            } else {
                angle = 0;
            }
        }
        this.pageTurnAngleRad = angle;
        return { activePage: this.activePage, pageTurnAngleRad: this.pageTurnAngleRad, turned };
    }

    addPage(paperProfile = this.paperProfile) {
        const resolved = resolvePaperProfile(paperProfile);
        const page = createPage(
            this.pages.length,
            this.resX,
            this.resY,
            this.widthM,
            this.heightM,
            resolved,
            this.seed,
        );
        this.pages.push(page);
        return page;
    }

    clearPage(pageIndex = this.activePage) {
        const page = this.getPage(pageIndex);
        page.pigmentR.fill(0);
        page.pigmentG.fill(0);
        page.pigmentB.fill(0);
        page.opacity.fill(0);
        page.wetness.fill(0);
        page.indentation.fill(0);
        page.smearability.fill(0);
        page.friability.fill(0);
        page.erasability.fill(0);
        page.dryRate.fill(0);
        page.hasWetPixels = false;
        page.depositedMassUg = 0;
        page.eraserCrumbCount = 0;
        page.strokeSteps = 0;
    }

    meterToPixel(xM, yM) {
        return {
            pxX: xM / this.pxWidthM,
            pxY: yM / this.pxHeightM,
        };
    }

    pixelToMeter(pxX, pxY) {
        return {
            xM: pxX * this.pxWidthM,
            yM: pxY * this.pxHeightM,
        };
    }

    /**
     * Advance time-dependent physics (evaporative & absorptive ink drying) across all pages.
     */
    step(dt) {
        if (!Number.isFinite(dt) || dt <= 0) return;
        this.timeS += dt;
        for (let p = 0; p < this.pages.length; p++) {
            this.dryPage(dt, p);
        }
    }

    /**
     * Decay liquid wetness on a specific page over elapsed time `dt` (seconds).
     */
    dryPage(dt, pageIndex = this.activePage) {
        if (!Number.isFinite(dt) || dt <= 0) return;
        const page = this.getPage(pageIndex);
        if (!page.hasWetPixels) return;

        const wetness = page.wetness;
        const dryRate = page.dryRate;
        const n = wetness.length;
        let stillWet = false;

        for (let i = 0; i < n; i++) {
            const w = wetness[i];
            if (w <= 0) continue;
            const rate = dryRate[i];
            if (rate > 0) {
                const nextW = w * Math.exp(-dt * rate);
                if (nextW < 1e-4) {
                    wetness[i] = 0;
                } else {
                    wetness[i] = nextW;
                    stillWet = true;
                }
            } else {
                stillWet = true;
            }
        }
        page.hasWetPixels = stillWet;
    }

    /**
     * Sample physical surface state at sheet coordinates (xM, yM).
     */
    sampleSurface(xM, yM, pageIndex = this.activePage) {
        const page = this.getPage(pageIndex);
        const ix = clamp(Math.floor(xM / this.pxWidthM), 0, this.resX - 1);
        const iy = clamp(Math.floor(yM / this.pxHeightM), 0, this.resY - 1);
        const idx = iy * this.resX + ix;
        return {
            pxX: ix,
            pxY: iy,
            opacity: page.opacity[idx],
            wetness: page.wetness[idx],
            indentation: page.indentation[idx],
            paperTooth: page.paperTooth[idx],
            smearability: page.smearability[idx],
            erasability: page.erasability[idx],
            pigmentRgb: [page.pigmentR[idx], page.pigmentG[idx], page.pigmentB[idx]],
        };
    }

    /**
     * Physically grounded tip-to-paper contact update.
     *
     * STRICT PHYSICAL CAUSALITY:
     * If `zClearanceM > 0.0002` OR `normalForceN < media.minForceN`, ZERO marks
     * are deposited and `{ marked: false, depositedMassUg: 0, strokeWidthMm: 0,
     * frictionForceN: 0, acousticExcitation: 0 }` is returned.
     */
    applyTipContact({
        xM,
        yM,
        zClearanceM = 0,
        normalForceN = 0,
        velMps = 0,
        velXY = null,
        tiltRad = 0,
        azimuthRad = 0,
        medium = 'graphite_hb',
        dt = 1 / 120,
        toolState = null,
        pageIndex = this.activePage,
        prevXM = null,
        prevYM = null,
    } = {}) {
        const media = resolveMedium(medium);

        // STRICT PHYSICAL CAUSALITY: no hover writing, no zero-force marking
        if (
            !Number.isFinite(xM) ||
            !Number.isFinite(yM) ||
            !Number.isFinite(zClearanceM) ||
            !Number.isFinite(normalForceN) ||
            !Number.isFinite(dt) ||
            dt <= 0 ||
            zClearanceM > CLEARANCE_CONTACT_THRESHOLD_M ||
            normalForceN < media.minForceN
        ) {
            return {
                marked: false,
                depositedMassUg: 0,
                strokeWidthMm: 0,
                frictionForceN: 0,
                acousticExcitation: 0,
            };
        }

        // Delegate eraser medium cleanly to abrasive erasure physics
        if (media.category === 'eraser' || media.eraseRate > 0) {
            const baseR =
                toolState && Number.isFinite(toolState.tipRadiusM) && toolState.tipRadiusM > 0
                    ? toolState.tipRadiusM
                    : media.baseRadiusM;
            const eraseRes = this.applyEraserContact({
                xM,
                yM,
                radiusM: baseR,
                normalForceN,
                velMps,
                velXY,
                dt,
                pageIndex,
                zClearanceM,
                toolState,
            });
            return {
                marked: false,
                erased: eraseRes.erased,
                removedOpacity: eraseRes.removedOpacity,
                crumbCount: eraseRes.crumbCount,
                depositedMassUg: 0,
                strokeWidthMm: 0,
                frictionForceN: eraseRes.frictionForceN,
                acousticExcitation: eraseRes.acousticExcitation,
            };
        }

        const page = this.getPage(pageIndex);
        const paper = page.paperProfile;

        const parsedVel = parseVelXY(velXY);
        const speed = parsedVel ? Math.hypot(parsedVel[0], parsedVel[1]) : Math.max(0, Math.abs(Number(velMps) || 0));
        const slideDistM = speed * dt;

        // Coulomb friction & acoustic scratch excitation occur whenever physically touching
        const effectiveMu = media.frictionMu * (paper.frictionScale ?? 1.0) * (1.0 - 0.15 * media.initialWetness);
        const frictionForceN = effectiveMu * normalForceN;
        const acousticExcitation =
            frictionForceN * speed * (media.acousticRoughness ?? 0.5) * (0.35 + 1.4 * paper.grainAmplitude);

        // Check physical depletion of lead or ink reservoir if tracked in toolState
        if (toolState) {
            if (media.category === 'graphite' && Number.isFinite(toolState.leadLengthM) && toolState.leadLengthM <= 0) {
                return {
                    marked: false,
                    depositedMassUg: 0,
                    strokeWidthMm: 0,
                    frictionForceN,
                    acousticExcitation,
                };
            }
            if (
                (media.category === 'ink' || media.category === 'paint') &&
                Number.isFinite(toolState.inkRemainingMl) &&
                toolState.inkRemainingMl <= 0
            ) {
                return {
                    marked: false,
                    depositedMassUg: 0,
                    strokeWidthMm: 0,
                    frictionForceN,
                    acousticExcitation,
                };
            }
        }

        const baseTipR =
            toolState && Number.isFinite(toolState.tipRadiusM) && toolState.tipRadiusM > 0
                ? toolState.tipRadiusM
                : media.baseRadiusM;

        // Normalized pressure curve — strictly monotonic for all normalForceN >= minForceN
        const fEff = Math.max(0, normalForceN - media.minForceN);
        const fNom = Math.max(1e-6, media.nominalForceN - media.minForceN);
        const pressureRatio = fEff / fNom;

        // Hertzian / bristle-splay contact radius expansion with pressure
        const pBroaden = media.pressureBroadening ?? 0.4;
        const rPressure =
            baseTipR *
            (0.65 + 0.35 * Math.pow(pressureRatio, 0.42) + pBroaden * 0.45 * Math.log1p(pressureRatio));

        // Tilt broadening into an oriented contact ellipse
        const absTilt = clamp(Math.abs(Number(tiltRad) || 0), 0, Math.PI * 0.48);
        const sinTilt = Math.sin(absTilt);
        const semiMinorM = rPressure * (1.0 + 0.12 * media.tiltBroadening * sinTilt);
        const semiMajorM = rPressure * (1.0 + media.tiltBroadening * sinTilt);

        // Velocity starvation (high-speed thinning) vs capillary pooling (low-speed bleed)
        const starvationFactor =
            1.0 / (1.0 + media.velocityStarvation * speed * speed * 4.0 + 0.35 * media.velocityStarvation * speed);
        const poolingRate = media.poolingRate ?? 0;
        const lowSpeedKernel = Math.exp(-speed / 0.025);
        const poolFactor = 1.0 + poolingRate * lowSpeedKernel * Math.min(1.6, dt * 18.0 + 0.35);

        // Capillary bleed slightly expands wet halo when dwelling with fountain ink
        const poolSpread = 1.0 + poolingRate * lowSpeedKernel * Math.min(0.45, dt * 6.0);
        const effMajorM = semiMajorM * poolSpread;
        const effMinorM = semiMinorM * poolSpread;

        // Compute stroke width in mm (perpendicular to motion if velXY provided, else geometric diameter)
        const az = Number.isFinite(azimuthRad) ? azimuthRad : 0;
        let strokeWidthMm;
        if (parsedVel && speed > 1e-6) {
            const motionAngle = Math.atan2(parsedVel[1], parsedVel[0]);
            const alpha = az - motionAngle;
            const sinA = Math.sin(alpha);
            const cosA = Math.cos(alpha);
            const projHalfWidth = Math.hypot(effMajorM * sinA, effMinorM * cosA);
            strokeWidthMm = 2.0 * projHalfWidth * 1000.0;
        } else {
            strokeWidthMm = 2.0 * Math.sqrt(effMajorM * effMinorM) * 1000.0;
        }

        // Monotonic pressure darkness transfer curve
        const pressureDarkness = 0.14 + 0.86 * (1.0 - Math.exp(-1.4 * pressureRatio));

        // Sliding + capillary dwell transfer exposure (independent of pressure radius so darkness stays monotonic!)
        const slideExposure = Math.min(1.0, 0.28 + (slideDistM / Math.max(1e-5, 2.0 * media.baseRadiusM)) * 0.72);
        const dwellExposure = poolingRate > 0 ? Math.min(0.95, poolingRate * dt * 8.5 * lowSpeedKernel) : 0;
        const exposure = Math.min(1.15, Math.max(slideExposure, dwellExposure));

        const baseDeposit = clamp(
            media.depositRate * pressureDarkness * exposure * starvationFactor * poolFactor,
            0,
            0.995,
        );

        // Optional segment interpolation if caller explicitly supplied prevXM, prevYM
        const stamps = [];
        if (Number.isFinite(prevXM) && Number.isFinite(prevYM)) {
            const segDist = Math.hypot(xM - prevXM, yM - prevYM);
            const stepLen = Math.max(0.25 * Math.min(effMinorM, this.pxWidthM), 1e-4);
            const count = clamp(Math.ceil(segDist / stepLen), 1, 64);
            for (let s = 1; s <= count; s++) {
                const t = s / count;
                stamps.push([prevXM + (xM - prevXM) * t, prevYM + (yM - prevYM) * t]);
            }
        } else {
            stamps.push([xM, yM]);
        }

        const perStampDeposit = stamps.length > 1 ? 1.0 - Math.pow(1.0 - baseDeposit, 1.0 / Math.max(1, stamps.length * 0.45)) : baseDeposit;

        const cosAz = Math.cos(az);
        const sinAz = Math.sin(az);
        const pixelDiag = 0.5 * Math.hypot(this.pxWidthM, this.pxHeightM);
        const aaWidthM = 0.35 * Math.hypot(this.pxWidthM, this.pxHeightM);
        const edgeSoft = clamp(aaWidthM / Math.max(1e-6, Math.min(effMajorM, effMinorM)), 0.18, 0.72);
        const innerR = Math.max(0.28, 1.0 - edgeSoft);
        const outerR = 1.0 + edgeSoft;
        const invBand = 1.0 / Math.max(1e-6, outerR - innerR);
        const maxExtent = effMajorM * outerR + pixelDiag;

        const [mr, mg, mb] = media.rgb;
        const valleyFill = clamp(pressureRatio * 0.65, 0, 1);
        const effectiveGrain = paper.grainAmplitude * (media.toothSensitivity ?? 0.5);
        const indentStrength =
            paper.indentCompliance *
            (media.indentTransfer ?? 0.5) *
            Math.pow(normalForceN / Math.max(1e-6, media.nominalForceN), 1.15) *
            0.35;

        const isDryEraseOnEnamel = media.id === 'whiteboard_marker' && paper.absorption < 0.08;
        const pixelFriability = isDryEraseOnEnamel ? 0.85 : (media.friability ?? 0);
        const effectiveDryRate =
            media.initialWetness > 0 && media.dryTimeS > 0
                ? (1.0 + paper.absorption * 1.8) / Math.max(0.15, media.dryTimeS)
                : 0;

        // Sub-pixel attenuation (bounded floor so sharp nibs remain crisp while widening monotonically)
        const ellipseArea = Math.PI * effMajorM * effMinorM;
        const subPixelScale = clamp(ellipseArea / (0.2 * this.pixelAreaM2), 0.55, 1.0);

        let totalDeltaOpacityAreaM2 = 0;
        let touchedPixels = 0;

        for (let s = 0; s < stamps.length; s++) {
            const sx = stamps[s][0];
            const sy = stamps[s][1];

            const minIx = Math.max(0, Math.floor((sx - maxExtent) / this.pxWidthM));
            const maxIx = Math.min(this.resX - 1, Math.ceil((sx + maxExtent) / this.pxWidthM));
            const minIy = Math.max(0, Math.floor((sy - maxExtent) / this.pxHeightM));
            const maxIy = Math.min(this.resY - 1, Math.ceil((sy + maxExtent) / this.pxHeightM));

            if (minIx > maxIx || minIy > maxIy) continue;

            for (let iy = minIy; iy <= maxIy; iy++) {
                const cy = (iy + 0.5) * this.pxHeightM;
                const dy = cy - sy;
                const rowOffset = iy * this.resX;
                for (let ix = minIx; ix <= maxIx; ix++) {
                    const cx = (ix + 0.5) * this.pxWidthM;
                    const dx = cx - sx;

                    const localU = dx * cosAz + dy * sinAz;
                    const localV = -dx * sinAz + dy * cosAz;
                    const normDist = Math.hypot(localU / effMajorM, localV / effMinorM);
                    if (normDist >= outerR) continue;

                    let weight;
                    if (normDist <= innerR) {
                        weight = 1.0;
                    } else {
                        const t = (outerR - normDist) * invBand;
                        weight = t * t * (3.0 - 2.0 * t);
                    }
                    if (weight <= 1e-5) continue;

                    const idx = rowOffset + ix;
                    const tooth = page.paperTooth[idx];
                    // Micro-asperity peaks catch pigment first; valleys fill in under higher pressure
                    const toothFactor = clamp(
                        1.0 - effectiveGrain * (1.0 - tooth) * (1.0 - 0.75 * valleyFill),
                        0.08,
                        1.0,
                    );

                    const deltaAlpha = clamp(perStampDeposit * weight * toothFactor * subPixelScale, 0, 0.995);
                    if (deltaAlpha <= 1e-6) continue;

                    touchedPixels++;
                    const oldOp = page.opacity[idx];
                    const newOp = oldOp + deltaAlpha * (1.0 - oldOp);
                    const addedOp = newOp - oldOp;

                    if (newOp > 1e-6) {
                        const mixW = clamp((addedOp + deltaAlpha * oldOp * 0.35) / newOp, 0, 1);
                        page.pigmentR[idx] = page.pigmentR[idx] * (1.0 - mixW) + mr * mixW;
                        page.pigmentG[idx] = page.pigmentG[idx] * (1.0 - mixW) + mg * mixW;
                        page.pigmentB[idx] = page.pigmentB[idx] * (1.0 - mixW) + mb * mixW;

                        page.smearability[idx] =
                            page.smearability[idx] * (1.0 - mixW) + media.smearSusceptibility * mixW;
                        page.friability[idx] =
                            page.friability[idx] * (1.0 - mixW) + pixelFriability * mixW;
                        page.erasability[idx] =
                            page.erasability[idx] * (1.0 - mixW) + (media.erasability ?? 0.5) * mixW;
                    }
                    page.opacity[idx] = newOp;

                    if (media.initialWetness > 0) {
                        const wetAdd = media.initialWetness * Math.min(1.0, deltaAlpha * 2.4 + 0.25 * weight);
                        const nextWet = Math.min(1.0, page.wetness[idx] + wetAdd * (1.0 - page.wetness[idx]));
                        page.wetness[idx] = nextWet;
                        page.dryRate[idx] = effectiveDryRate;
                        if (nextWet > 1e-4) page.hasWetPixels = true;
                    }

                    // Permanent plastic fiber groove indentation
                    if (indentStrength > 0) {
                        const targetIndent = clamp(indentStrength * weight, 0, 1);
                        if (targetIndent > page.indentation[idx]) {
                            page.indentation[idx] = targetIndent;
                        }
                    }

                    totalDeltaOpacityAreaM2 += deltaAlpha * this.pixelAreaM2;
                }
            }
        }

        if (touchedPixels === 0) {
            return {
                marked: false,
                depositedMassUg: 0,
                strokeWidthMm: 0,
                frictionForceN: 0,
                acousticExcitation: 0,
            };
        }

        // Physical deposited pigment mass in micrograms (µg)
        const depositedVolumeM3 = totalDeltaOpacityAreaM2 * FILM_THICKNESS_AT_FULL_OPACITY_M;
        const depositedMassUg = depositedVolumeM3 * (media.densityKgM3 ?? 1500) * 1e9;
        page.depositedMassUg += depositedMassUg;
        page.strokeSteps += 1;

        // Archard abrasive wear of solid tip (e.g. graphite pencil flattening & shortening)
        if (toolState) {
            const effectiveWearDist = slideDistM > 0 ? slideDistM : 0.00005 * (normalForceN / media.nominalForceN);
            if (media.wearRate > 0 && effectiveWearDist > 0) {
                const grainWearMult = 0.6 + 0.9 * paper.grainAmplitude;
                const wornVolumeM3 = media.wearRate * normalForceN * effectiveWearDist * grainWearMult;
                const tipAreaM2 = Math.PI * baseTipR * baseTipR;
                const deltaLengthM = wornVolumeM3 / Math.max(1e-12, tipAreaM2);
                const coneTan = Math.tan(Number.isFinite(toolState.coneHalfAngleRad) ? toolState.coneHalfAngleRad : 0.3);
                const deltaRadiusM = deltaLengthM * coneTan;
                const maxR = Number.isFinite(toolState.maxTipRadiusM)
                    ? toolState.maxTipRadiusM
                    : (media.maxTipRadiusM ?? media.baseRadiusM * 3.2);

                toolState.tipRadiusM = Math.min(maxR, baseTipR + deltaRadiusM);
                if (Number.isFinite(toolState.leadLengthM)) {
                    toolState.leadLengthM = Math.max(0, toolState.leadLengthM - deltaLengthM);
                }
                toolState.totalWornVolumeM3 = (toolState.totalWornVolumeM3 || 0) + wornVolumeM3;
            }
            if ((media.category === 'ink' || media.category === 'paint') && Number.isFinite(toolState.inkRemainingMl)) {
                // 1 m³ = 1e6 ml
                toolState.inkRemainingMl = Math.max(0, toolState.inkRemainingMl - depositedVolumeM3 * 1e6);
            }
            toolState.totalDistanceM = (toolState.totalDistanceM || 0) + slideDistM;
        }

        return {
            marked: true,
            depositedMassUg,
            strokeWidthMm,
            frictionForceN,
            acousticExcitation,
        };
    }

    /**
     * Advects and blurs fresh graphite or wet ink along a dragging finger/palm
     * velocity vector `velXY` proportional to `smearSusceptibility * wetness`
     * (and dry surface friability for fresh graphite / dry-erase marker).
     */
    applySmearContact({
        xM,
        yM,
        radiusM = 0.012,
        velXY = [0, 0],
        normalForceN = 1.0,
        dt = 1 / 60,
        pageIndex = this.activePage,
        zClearanceM = 0,
    } = {}) {
        const parsedVel = parseVelXY(velXY);
        if (
            !parsedVel ||
            !Number.isFinite(xM) ||
            !Number.isFinite(yM) ||
            !Number.isFinite(radiusM) ||
            radiusM <= 0 ||
            !Number.isFinite(normalForceN) ||
            normalForceN <= 0 ||
            !Number.isFinite(dt) ||
            dt <= 0 ||
            !Number.isFinite(zClearanceM) ||
            zClearanceM > CLEARANCE_CONTACT_THRESHOLD_M
        ) {
            return {
                smeared: false,
                displacedOpacity: 0,
                frictionForceN: 0,
            };
        }

        const [vx, vy] = parsedVel;
        const speed = Math.hypot(vx, vy);
        const page = this.getPage(pageIndex);
        const paper = page.paperProfile;
        const skinMu = 0.45 * (paper.frictionScale ?? 1.0);
        const frictionForceN = skinMu * normalForceN;

        if (speed < 1e-6) {
            return {
                smeared: false,
                displacedOpacity: 0,
                frictionForceN,
            };
        }

        const totalShiftPxX = (vx * dt) / this.pxWidthM;
        const totalShiftPxY = (vy * dt) / this.pxHeightM;
        const totalShiftPx = Math.hypot(totalShiftPxX, totalShiftPxY);
        const subSteps = clamp(Math.ceil(totalShiftPx / 0.8), 1, 32);
        const stepPxX = totalShiftPxX / subSteps;
        const stepPxY = totalShiftPxY / subSteps;

        // Unit direction perpendicular to motion for gentle lateral blur
        const perpX = -vy / speed;
        const perpY = vx / speed;

        const pressureFactor = 1.0 - Math.exp(-normalForceN / 1.1);
        const radiusSqM = radiusM * radiusM;
        let displacedOpacitySum = 0;

        for (let step = 0; step < subSteps; step++) {
            const frac = step / subSteps;
            const curXM = xM + vx * dt * frac;
            const curYM = yM + vy * dt * frac;

            const minIx = Math.max(0, Math.floor((curXM - radiusM) / this.pxWidthM) - 1);
            const maxIx = Math.min(this.resX - 1, Math.ceil((curXM + radiusM) / this.pxWidthM) + 1);
            const minIy = Math.max(0, Math.floor((curYM - radiusM) / this.pxHeightM) - 1);
            const maxIy = Math.min(this.resY - 1, Math.ceil((curYM + radiusM) / this.pxHeightM) + 1);

            if (minIx > maxIx || minIy > maxIy) continue;

            // Expand snapshot box to include downstream destination neighbors
            const dstMinIx = Math.max(0, minIx + Math.floor(Math.min(0, stepPxX)) - 2);
            const dstMaxIx = Math.min(this.resX - 1, maxIx + Math.ceil(Math.max(0, stepPxX)) + 2);
            const dstMinIy = Math.max(0, minIy + Math.floor(Math.min(0, stepPxY)) - 2);
            const dstMaxIy = Math.min(this.resY - 1, maxIy + Math.ceil(Math.max(0, stepPxY)) + 2);

            const bw = dstMaxIx - dstMinIx + 1;
            const bh = dstMaxIy - dstMinIy + 1;
            const bSize = bw * bh;

            // Local accumulators for conservative semi-Lagrangian forward advection
            const accOp = new Float32Array(bSize);
            const accR = new Float32Array(bSize);
            const accG = new Float32Array(bSize);
            const accB = new Float32Array(bSize);
            const accWet = new Float32Array(bSize);
            const accSmear = new Float32Array(bSize);
            const accFriab = new Float32Array(bSize);
            const accErase = new Float32Array(bSize);
            const accDry = new Float32Array(bSize);

            // Seed local accumulators with current page state
            for (let ly = 0; ly < bh; ly++) {
                const gy = dstMinIy + ly;
                const gRow = gy * this.resX;
                const lRow = ly * bw;
                for (let lx = 0; lx < bw; lx++) {
                    const gIdx = gRow + dstMinIx + lx;
                    const lIdx = lRow + lx;
                    const op = page.opacity[gIdx];
                    accOp[lIdx] = op;
                    accR[lIdx] = page.pigmentR[gIdx] * op;
                    accG[lIdx] = page.pigmentG[gIdx] * op;
                    accB[lIdx] = page.pigmentB[gIdx] * op;
                    accWet[lIdx] = page.wetness[gIdx] * op;
                    accSmear[lIdx] = page.smearability[gIdx] * op;
                    accFriab[lIdx] = page.friability[gIdx] * op;
                    accErase[lIdx] = page.erasability[gIdx] * op;
                    accDry[lIdx] = page.dryRate[gIdx] * op;
                }
            }

            const splat = (tx, ty, massOp, r, g, b, wet, smear, friab, erase, dry) => {
                const x0 = Math.floor(tx);
                const y0 = Math.floor(ty);
                const fx = tx - x0;
                const fy = ty - y0;
                const weights = [
                    [x0, y0, (1 - fx) * (1 - fy)],
                    [x0 + 1, y0, fx * (1 - fy)],
                    [x0, y0 + 1, (1 - fx) * fy],
                    [x0 + 1, y0 + 1, fx * fy],
                ];
                for (let k = 0; k < 4; k++) {
                    const gx = weights[k][0];
                    const gy = weights[k][1];
                    const w = weights[k][2];
                    if (w <= 1e-6 || gx < dstMinIx || gx > dstMaxIx || gy < dstMinIy || gy > dstMaxIy) continue;
                    const lIdx = (gy - dstMinIy) * bw + (gx - dstMinIx);
                    const dm = massOp * w;
                    accOp[lIdx] += dm;
                    accR[lIdx] += r * dm;
                    accG[lIdx] += g * dm;
                    accB[lIdx] += b * dm;
                    accWet[lIdx] += wet * dm;
                    accSmear[lIdx] += smear * dm;
                    accFriab[lIdx] += friab * dm;
                    accErase[lIdx] += erase * dm;
                    accDry[lIdx] += dry * dm;
                }
            };

            // Advect pigment from contact footprint along velocity vector
            for (let iy = minIy; iy <= maxIy; iy++) {
                const dy = (iy + 0.5) * this.pxHeightM - curYM;
                const dySq = dy * dy;
                if (dySq >= radiusSqM) continue;
                const gRow = iy * this.resX;
                const lRow = (iy - dstMinIy) * bw;

                for (let ix = minIx; ix <= maxIx; ix++) {
                    const dx = (ix + 0.5) * this.pxWidthM - curXM;
                    const rSq = dx * dx + dySq;
                    if (rSq >= radiusSqM) continue;

                    const gIdx = gRow + ix;
                    const srcOp = page.opacity[gIdx];
                    if (srcOp <= 1e-4) continue;

                    const srcSmear = page.smearability[gIdx];
                    const srcWet = page.wetness[gIdx];
                    const srcFriab = page.friability[gIdx];
                    // Wet ink smears proportional to smearSusceptibility * wetness;
                    // dry friable media (fresh graphite / dry-erase on enamel) smudges via friability
                    const effectiveMobility = srcSmear * (srcWet + srcFriab * (1.0 - srcWet));
                    if (effectiveMobility <= 1e-4) continue;

                    const radialW = 1.0 - rSq / radiusSqM;
                    const transferFrac = clamp(radialW * effectiveMobility * pressureFactor * 0.68, 0, 0.78);
                    if (transferFrac <= 1e-5) continue;

                    const movedOp = srcOp * transferFrac;
                    const lIdx = lRow + (ix - dstMinIx);

                    // Remove picked-up pigment from source cell
                    accOp[lIdx] -= movedOp;
                    accR[lIdx] -= page.pigmentR[gIdx] * movedOp;
                    accG[lIdx] -= page.pigmentG[gIdx] * movedOp;
                    accB[lIdx] -= page.pigmentB[gIdx] * movedOp;
                    accWet[lIdx] -= srcWet * movedOp;
                    accSmear[lIdx] -= srcSmear * movedOp;
                    accFriab[lIdx] -= srcFriab * movedOp;
                    accErase[lIdx] -= page.erasability[gIdx] * movedOp;
                    accDry[lIdx] -= page.dryRate[gIdx] * movedOp;

                    // Small absorption onto skin (2.5%) + forward transport with slight lateral blur
                    const depositedOp = movedOp * 0.975;
                    const carriedWet = srcWet * 0.95;
                    const carriedFriab = srcFriab * 0.94;
                    const dstX = ix + stepPxX;
                    const dstY = iy + stepPxY;

                    splat(
                        dstX,
                        dstY,
                        depositedOp * 0.82,
                        page.pigmentR[gIdx],
                        page.pigmentG[gIdx],
                        page.pigmentB[gIdx],
                        carriedWet,
                        srcSmear,
                        carriedFriab,
                        page.erasability[gIdx],
                        page.dryRate[gIdx],
                    );
                    splat(
                        dstX + perpX * 0.55,
                        dstY + perpY * 0.55,
                        depositedOp * 0.09,
                        page.pigmentR[gIdx],
                        page.pigmentG[gIdx],
                        page.pigmentB[gIdx],
                        carriedWet,
                        srcSmear,
                        carriedFriab,
                        page.erasability[gIdx],
                        page.dryRate[gIdx],
                    );
                    splat(
                        dstX - perpX * 0.55,
                        dstY - perpY * 0.55,
                        depositedOp * 0.09,
                        page.pigmentR[gIdx],
                        page.pigmentG[gIdx],
                        page.pigmentB[gIdx],
                        carriedWet,
                        srcSmear,
                        carriedFriab,
                        page.erasability[gIdx],
                        page.dryRate[gIdx],
                    );

                    displacedOpacitySum += movedOp;
                }
            }

            // Write back normalized local box to page arrays
            for (let ly = 0; ly < bh; ly++) {
                const gy = dstMinIy + ly;
                const gRow = gy * this.resX;
                const lRow = ly * bw;
                for (let lx = 0; lx < bw; lx++) {
                    const gIdx = gRow + dstMinIx + lx;
                    const lIdx = lRow + lx;
                    const rawOp = accOp[lIdx];
                    if (rawOp <= 1e-5) {
                        page.opacity[gIdx] = 0;
                        page.wetness[gIdx] = 0;
                        continue;
                    }
                    const invOp = 1.0 / rawOp;
                    page.opacity[gIdx] = clamp(rawOp, 0, 1);
                    page.pigmentR[gIdx] = clamp(accR[lIdx] * invOp, 0, 255);
                    page.pigmentG[gIdx] = clamp(accG[lIdx] * invOp, 0, 255);
                    page.pigmentB[gIdx] = clamp(accB[lIdx] * invOp, 0, 255);
                    const nextWet = clamp(accWet[lIdx] * invOp, 0, 1);
                    page.wetness[gIdx] = nextWet;
                    if (nextWet > 1e-4) page.hasWetPixels = true;
                    page.smearability[gIdx] = clamp(accSmear[lIdx] * invOp, 0, 1);
                    page.friability[gIdx] = clamp(accFriab[lIdx] * invOp, 0, 1);
                    page.erasability[gIdx] = clamp(accErase[lIdx] * invOp, 0, 1);
                    page.dryRate[gIdx] = Math.max(0, accDry[lIdx] * invOp);
                }
            }
        }

        return {
            smeared: displacedOpacitySum > 1e-6,
            displacedOpacity: displacedOpacitySum,
            frictionForceN,
        };
    }

    /**
     * Abrasive rubber erasure proportional to `normalForceN * velMps * dt`.
     * Removes erasable pigment (graphite, dry-erase marker) while preserving
     * subtle ghosting trapped inside heavily indented paper grooves and
     * generating physical rubber crumb count.
     */
    applyEraserContact({
        xM,
        yM,
        radiusM = WRITING_MEDIA.rubber_eraser.baseRadiusM,
        normalForceN = 0,
        velMps = 0,
        velXY = null,
        dt = 1 / 60,
        pageIndex = this.activePage,
        zClearanceM = 0,
        toolState = null,
    } = {}) {
        const eraser = WRITING_MEDIA.rubber_eraser;
        if (
            !Number.isFinite(xM) ||
            !Number.isFinite(yM) ||
            !Number.isFinite(radiusM) ||
            radiusM <= 0 ||
            !Number.isFinite(normalForceN) ||
            !Number.isFinite(dt) ||
            dt <= 0 ||
            !Number.isFinite(zClearanceM) ||
            zClearanceM > CLEARANCE_CONTACT_THRESHOLD_M ||
            normalForceN < eraser.minForceN
        ) {
            return {
                erased: false,
                removedOpacity: 0,
                crumbCount: 0,
                frictionForceN: 0,
                acousticExcitation: 0,
            };
        }

        const page = this.getPage(pageIndex);
        const paper = page.paperProfile;
        const parsedVel = parseVelXY(velXY);
        const speed = parsedVel ? Math.hypot(parsedVel[0], parsedVel[1]) : Math.max(0, Math.abs(Number(velMps) || 0));
        const slipDistM = speed * dt;

        const frictionForceN = eraser.frictionMu * (paper.frictionScale ?? 1.0) * normalForceN;
        const acousticExcitation =
            frictionForceN * speed * eraser.acousticRoughness * (0.4 + 1.2 * paper.grainAmplitude);

        if (slipDistM <= 1e-9) {
            return {
                erased: false,
                removedOpacity: 0,
                crumbCount: 0,
                frictionForceN,
                acousticExcitation: 0,
            };
        }

        const minIx = Math.max(0, Math.floor((xM - radiusM) / this.pxWidthM));
        const maxIx = Math.min(this.resX - 1, Math.ceil((xM + radiusM) / this.pxWidthM));
        const minIy = Math.max(0, Math.floor((yM - radiusM) / this.pxHeightM));
        const maxIy = Math.min(this.resY - 1, Math.ceil((yM + radiusM) / this.pxHeightM));

        const radiusSqM = radiusM * radiusM;
        const eraseWork = eraser.eraseRate * normalForceN * slipDistM;
        let removedOpacity = 0;
        let touchedSheet = false;

        if (minIx <= maxIx && minIy <= maxIy) {
            for (let iy = minIy; iy <= maxIy; iy++) {
                const dy = (iy + 0.5) * this.pxHeightM - yM;
                const dySq = dy * dy;
                if (dySq >= radiusSqM) continue;
                const rowOffset = iy * this.resX;

                for (let ix = minIx; ix <= maxIx; ix++) {
                    const dx = (ix + 0.5) * this.pxWidthM - xM;
                    const rSq = dx * dx + dySq;
                    if (rSq >= radiusSqM) continue;

                    touchedSheet = true;
                    const idx = rowOffset + ix;
                    const oldOp = page.opacity[idx];
                    if (oldOp <= 1e-5) continue;

                    const erasability = page.erasability[idx];
                    if (erasability <= 1e-5) continue;

                    // Hertzian dome contact profile across circular eraser face
                    const w = Math.sqrt(Math.max(0, 1.0 - rSq / radiusSqM));

                    // Heavily indented grooves trap trace pigment -> subtle realistic ghosting
                    const ghostFloor = Math.min(0.18, page.indentation[idx] * 0.12) * erasability;
                    if (oldOp <= ghostFloor) continue;

                    const removalFrac = 1.0 - Math.exp(-eraseWork * w * erasability);
                    const delta = (oldOp - ghostFloor) * removalFrac;
                    page.opacity[idx] = Math.max(0, oldOp - delta);
                    page.wetness[idx] *= 1.0 - removalFrac * 0.85;
                    // Permanent paper groove indentation is physically preserved (tiny fiber relaxation < 1%)
                    page.indentation[idx] *= 1.0 - 0.005 * removalFrac;
                    removedOpacity += delta;
                }
            }
        }

        if (!touchedSheet) {
            return {
                erased: false,
                removedOpacity: 0,
                crumbCount: 0,
                frictionForceN: 0,
                acousticExcitation: 0,
            };
        }

        // Physical rubber wear -> eraser crumb shedding proportional to normalForceN * slipDistM
        const wornVolumeM3 = eraser.wearRate * normalForceN * slipDistM * (0.55 + paper.grainAmplitude);
        const crumbCount = wornVolumeM3 / ERASER_CRUMB_VOLUME_M3;
        page.eraserCrumbCount += crumbCount;

        if (toolState) {
            const areaM2 = Math.PI * radiusM * radiusM;
            const deltaLen = wornVolumeM3 / Math.max(1e-10, areaM2);
            if (Number.isFinite(toolState.leadLengthM)) {
                toolState.leadLengthM = Math.max(0, toolState.leadLengthM - deltaLen);
            }
            toolState.totalWornVolumeM3 = (toolState.totalWornVolumeM3 || 0) + wornVolumeM3;
            toolState.totalDistanceM = (toolState.totalDistanceM || 0) + slipDistM;
        }

        return {
            erased: removedOpacity > 1e-6,
            removedOpacity,
            crumbCount,
            frictionForceN,
            acousticExcitation,
        };
    }

    /**
     * Composites paper color, micro-tooth, subtle pre-printed grid (exam_grid),
     * raking-light indentation embossing, and deposited pigment into an RGB raster.
     * Returns `Uint8Array(resX * resY * 3)`.
     */
    renderPageRgb(pageIndex = this.activePage) {
        const page = this.getPage(pageIndex);
        const paper = page.paperProfile;
        const [baseR, baseG, baseB] = paper.baseRgb;
        const grainAmp = paper.grainAmplitude;
        const hasGrid = paper.gridSpacingM > 0 && Array.isArray(paper.gridRgb);
        const gridSpacingM = paper.gridSpacingM || 0;
        const gridR = hasGrid ? paper.gridRgb[0] : baseR;
        const gridG = hasGrid ? paper.gridRgb[1] : baseG;
        const gridB = hasGrid ? paper.gridRgb[2] : baseB;
        const gridLineHalfM = 0.55 * Math.max(this.pxWidthM, this.pxHeightM);

        const resX = this.resX;
        const resY = this.resY;
        const out = new Uint8Array(resX * resY * 3);
        const opacity = page.opacity;
        const pigmentR = page.pigmentR;
        const pigmentG = page.pigmentG;
        const pigmentB = page.pigmentB;
        const wetness = page.wetness;
        const indent = page.indentation;
        const tooth = page.paperTooth;

        for (let iy = 0; iy < resY; iy++) {
            const yM = (iy + 0.5) * this.pxHeightM;
            const rowOffset = iy * resX;
            const yUp = Math.max(0, iy - 1) * resX;
            const yDn = Math.min(resY - 1, iy + 1) * resX;
            const onGridY = hasGrid && Math.abs(((yM + gridLineHalfM) % gridSpacingM) - gridLineHalfM) <= gridLineHalfM;

            for (let ix = 0; ix < resX; ix++) {
                const idx = rowOffset + ix;
                const toothShade = 1.0 + (tooth[idx] - 0.5) * grainAmp * 0.08;

                let pr = baseR * toothShade;
                let pg = baseG * toothShade;
                let pb = baseB * toothShade;

                if (hasGrid) {
                    const xM = (ix + 0.5) * this.pxWidthM;
                    const onGridX =
                        onGridY || Math.abs(((xM + gridLineHalfM) % gridSpacingM) - gridLineHalfM) <= gridLineHalfM;
                    if (onGridX) {
                        pr = pr * 0.72 + gridR * 0.28;
                        pg = pg * 0.72 + gridG * 0.28;
                        pb = pb * 0.72 + gridB * 0.28;
                    }
                }

                // Raking top-left directional embossing shade from physical paper indentation
                const indC = indent[idx];
                const indL = indent[rowOffset + Math.max(0, ix - 1)];
                const indR = indent[rowOffset + Math.min(resX - 1, ix + 1)];
                const indU = indent[yUp + ix];
                const indD = indent[yDn + ix];
                if (indC > 0 || indL > 0 || indR > 0 || indU > 0 || indD > 0) {
                    const dIndX = (indR - indL) * 0.5;
                    const dIndY = (indD - indU) * 0.5;
                    const emboss = (-dIndX - dIndY) * 28.0 - indC * 8.0;
                    pr += emboss;
                    pg += emboss;
                    pb += emboss;
                }

                const op = clamp(opacity[idx], 0, 1);
                if (op > 0) {
                    // Wet ink appears slightly richer/darker before drying
                    const wetDarken = 1.0 - wetness[idx] * 0.08;
                    const ir = pigmentR[idx] * wetDarken;
                    const ig = pigmentG[idx] * wetDarken;
                    const ib = pigmentB[idx] * wetDarken;
                    pr = pr * (1.0 - op) + ir * op;
                    pg = pg * (1.0 - op) + ig * op;
                    pb = pb * (1.0 - op) + ib * op;
                }

                const o3 = idx * 3;
                out[o3] = clamp(Math.round(pr), 0, 255);
                out[o3 + 1] = clamp(Math.round(pg), 0, 255);
                out[o3 + 2] = clamp(Math.round(pb), 0, 255);
            }
        }

        return out;
    }

    /**
     * Pure image-space ink coverage metric in [0, 1].
     * Zero privileged knowledge of agent intent — inspects only the physical raster.
     *
     * Default mode (`'optical'`) returns mean optical ink density `sum(opacity) / N`,
     * which is strictly 0.0 on unmarked sheets and scales linearly with pigment removal.
     * Optional `mode: 'binary'` returns fraction of pixels with `opacity >= threshold`.
     */
    inkCoverage(pageIndex = this.activePage, options = {}) {
        const page = this.getPage(pageIndex);
        const opacity = page.opacity;
        const n = opacity.length;
        if (n === 0) return 0;

        const mode = options.mode ?? 'optical';
        const threshold = Number(options.threshold ?? (mode === 'binary' ? 0.05 : 0));

        if (mode === 'binary') {
            let count = 0;
            for (let i = 0; i < n; i++) {
                if (opacity[i] >= threshold) count++;
            }
            return count / n;
        }

        let sum = 0;
        for (let i = 0; i < n; i++) {
            const op = opacity[i];
            if (op > threshold) sum += op;
        }
        return sum / n;
    }

    /**
     * Pure image-space 8-connected component bounding box extractor on the physical raster.
     * Zero privileged knowledge of what the agent intended to write or draw.
     */
    extractInkBoundingBoxes(pageIndex = this.activePage, options = {}) {
        const page = this.getPage(pageIndex);
        const opacity = page.opacity;
        const resX = this.resX;
        const resY = this.resY;
        const n = resX * resY;

        const threshold = Number(options.threshold ?? 0.05);
        const minPixels = Math.max(1, Math.trunc(Number(options.minPixels ?? 2)));
        const mergeGapPx = Math.max(0, Math.trunc(Number(options.mergeGapPx ?? 0)));

        // Build binary foreground mask (optionally dilated by mergeGapPx for grouping nearby strokes)
        const mask = new Uint8Array(n);
        let anyForeground = false;
        for (let i = 0; i < n; i++) {
            if (opacity[i] >= threshold) {
                mask[i] = 1;
                anyForeground = true;
            }
        }
        if (!anyForeground) return [];

        let searchMask = mask;
        if (mergeGapPx > 0) {
            const dilated = new Uint8Array(n);
            for (let iy = 0; iy < resY; iy++) {
                const row = iy * resX;
                for (let ix = 0; ix < resX; ix++) {
                    if (!mask[row + ix]) continue;
                    const y0 = Math.max(0, iy - mergeGapPx);
                    const y1 = Math.min(resY - 1, iy + mergeGapPx);
                    const x0 = Math.max(0, ix - mergeGapPx);
                    const x1 = Math.min(resX - 1, ix + mergeGapPx);
                    for (let ny = y0; ny <= y1; ny++) {
                        const nRow = ny * resX;
                        for (let nx = x0; nx <= x1; nx++) {
                            dilated[nRow + nx] = 1;
                        }
                    }
                }
            }
            searchMask = dilated;
        }

        const visited = new Uint8Array(n);
        const queue = new Int32Array(n);
        const boxes = [];

        for (let startIdx = 0; startIdx < n; startIdx++) {
            if (!searchMask[startIdx] || visited[startIdx]) continue;

            let qHead = 0;
            let qTail = 0;
            queue[qTail++] = startIdx;
            visited[startIdx] = 1;

            let minPxX = resX;
            let minPxY = resY;
            let maxPxX = -1;
            let maxPxY = -1;
            let pixelCount = 0;
            let integratedOpacity = 0;
            let sumX = 0;
            let sumY = 0;

            while (qHead < qTail) {
                const curr = queue[qHead++];
                const cx = curr % resX;
                const cy = (curr - cx) / resX;

                if (mask[curr]) {
                    const op = opacity[curr];
                    if (cx < minPxX) minPxX = cx;
                    if (cx > maxPxX) maxPxX = cx;
                    if (cy < minPxY) minPxY = cy;
                    if (cy > maxPxY) maxPxY = cy;
                    pixelCount++;
                    integratedOpacity += op;
                    sumX += (cx + 0.5) * op;
                    sumY += (cy + 0.5) * op;
                }

                // 8-connected neighbors
                const y0 = cy > 0 ? cy - 1 : 0;
                const y1 = cy < resY - 1 ? cy + 1 : resY - 1;
                const x0 = cx > 0 ? cx - 1 : 0;
                const x1 = cx < resX - 1 ? cx + 1 : resX - 1;
                for (let ny = y0; ny <= y1; ny++) {
                    const nRow = ny * resX;
                    for (let nx = x0; nx <= x1; nx++) {
                        const nIdx = nRow + nx;
                        if (searchMask[nIdx] && !visited[nIdx]) {
                            visited[nIdx] = 1;
                            queue[qTail++] = nIdx;
                        }
                    }
                }
            }

            if (pixelCount >= minPixels && maxPxX >= minPxX && maxPxY >= minPxY) {
                const widthPx = maxPxX - minPxX + 1;
                const heightPx = maxPxY - minPxY + 1;
                const minXM = minPxX * this.pxWidthM;
                const minYM = minPxY * this.pxHeightM;
                const maxXM = (maxPxX + 1) * this.pxWidthM;
                const maxYM = (maxPxY + 1) * this.pxHeightM;
                const centroidXM = (sumX / Math.max(1e-9, integratedOpacity)) * this.pxWidthM;
                const centroidYM = (sumY / Math.max(1e-9, integratedOpacity)) * this.pxHeightM;

                boxes.push({
                    minPxX,
                    minPxY,
                    maxPxX,
                    maxPxY,
                    widthPx,
                    heightPx,
                    minXM,
                    minYM,
                    maxXM,
                    maxYM,
                    widthM: maxXM - minXM,
                    heightM: maxYM - minYM,
                    centroidXM,
                    centroidYM,
                    pixelCount,
                    meanOpacity: integratedOpacity / pixelCount,
                    integratedOpacity,
                });
            }
        }

        // Deterministic reading-order sort (top-to-bottom, left-to-right)
        boxes.sort((a, b) => (a.minPxY !== b.minPxY ? a.minPxY - b.minPxY : a.minPxX - b.minPxX));
        return boxes;
    }

    /**
     * Convenience inspection summary for a page (pure physical raster stats).
     */
    getPageStats(pageIndex = this.activePage) {
        const page = this.getPage(pageIndex);
        const n = page.opacity.length;
        let maxOpacity = 0;
        let sumWetness = 0;
        let maxIndentation = 0;
        let inkPixels = 0;

        for (let i = 0; i < n; i++) {
            const op = page.opacity[i];
            if (op > maxOpacity) maxOpacity = op;
            if (op >= 0.05) inkPixels++;
            sumWetness += page.wetness[i];
            if (page.indentation[i] > maxIndentation) maxIndentation = page.indentation[i];
        }

        return {
            pageIndex: page.pageIndex,
            paperProfile: page.paperProfile.id,
            inkCoverage: this.inkCoverage(pageIndex),
            inkPixelCount: inkPixels,
            maxOpacity,
            meanWetness: n > 0 ? sumWetness / n : 0,
            maxIndentation,
            depositedMassUg: page.depositedMassUg,
            eraserCrumbCount: page.eraserCrumbCount,
        };
    }
}
