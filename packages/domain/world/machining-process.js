/**
 * Material-Processing Machine Tools, Adaptive Tri-Dexel Evolving Stock & Manufacturing Process Kernel
 * for CommandAGI (`core/packages/domain/world`).
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies, Node >=22 & browser
 * compatible, deterministic `.save()` / `.load()` persistence and replay.
 *
 * Unit Conventions (strictly explicit throughout):
 *   - Machine kinematics, dexel stock coordinates, tool geometry, clearances & tolerances: mm (Mm / Mm2 / Mm3)
 *   - Feed rates: mm/min (`feedMmMin`), spindle speed: rev/min (`rpm`)
 *   - Mesh outputs (`extractStockMesh`): meters (`'m'`, default, directly compatible with
 *     `parametric-cad.js` `computeMeshMassProperties` & `scene-render.js`) or millimeters (`'mm'`)
 *   - Physical mechanics & telemetry: strict SI units — force (N), torque (N·m), power (W),
 *     frequency (Hz), stress/pressure (Pa), temperature (K & °C), mass (kg), time (s).
 *
 * Exports:
 *   1. Materials & Tooling:
 *      - `MACHINING_MATERIALS`, `resolveMachiningMaterial`, `createCuttingToolSpec`
 *   2. Inspectable Machining Center & Kinematics:
 *      - `createMachiningCenterSpec`, `buildMachiningCenterKinematics`, `solveMachineKinematics`
 *   3. Adaptive Multi-Directional Tri-Dexel Evolving Stock & Physics:
 *      - `MachiningWorkpieceField`, `applyCuttingLoadToVibration`
 *   4. Metrology Inspection & Production Lot Scheduling:
 *      - `inspectMachinedPart`, `ProductionLotTracker`
 *   5. Representative Additional Manufacturing Process Families:
 *      - `LatheTurningWorkpiece`      (axisymmetric OD turning, facing, grooving, boring)
 *      - `SheetMetalBendingState`     (elastoplastic V-die bending with analytical springback)
 *      - `AdditiveDepositionField`    (3D voxel/layer bead deposition with overhang checks)
 *      - `PressFitAssemblyModel`      (Lamé thick-walled interference fit & retention outcomes)
 *   6. Capability Disclosure:
 *      - `MACHINING_CAPABILITY_TABLE`
 */

import { MATERIALS, ThermalNodeModel } from './physical-mechanics.js';
import { computeMeshMassProperties, extrudeSketch, sketchRect } from './parametric-cad.js';

const TAU = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const KELVIN_OFFSET = 273.15;
const EPS = 1e-9;

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function round6(v) {
    return Math.round(v * 1e6) / 1e6;
}

function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
}

function rotatePointEulerDeg(pt, rotDeg) {
    if (!rotDeg || (rotDeg[0] === 0 && rotDeg[1] === 0 && rotDeg[2] === 0)) {
        return [pt[0], pt[1], pt[2]];
    }
    let [x, y, z] = pt;
    const rx = (rotDeg[0] || 0) * DEG_TO_RAD;
    const ry = (rotDeg[1] || 0) * DEG_TO_RAD;
    const rz = (rotDeg[2] || 0) * DEG_TO_RAD;

    if (rx !== 0) {
        const c = Math.cos(rx), s = Math.sin(rx);
        const ny = c * y - s * z;
        const nz = s * y + c * z;
        y = ny; z = nz;
    }
    if (ry !== 0) {
        const c = Math.cos(ry), s = Math.sin(ry);
        const nx = c * x + s * z;
        const nz = -s * x + c * z;
        x = nx; z = nz;
    }
    if (rz !== 0) {
        const c = Math.cos(rz), s = Math.sin(rz);
        const nx = c * x - s * y;
        const ny = s * x + c * y;
        x = nx; y = ny;
    }
    return [x, y, z];
}

function applyDatumTransform(ptMm, datumOffsetMm = [0, 0, 0], datumRotDeg = [0, 0, 0]) {
    const r = rotatePointEulerDeg(ptMm, datumRotDeg);
    return [
        r[0] + (datumOffsetMm[0] || 0),
        r[1] + (datumOffsetMm[1] || 0),
        r[2] + (datumOffsetMm[2] || 0),
    ];
}

// ============================================================================
// 1. Machining Materials Table (Kienzle, Taylor, Thermal & Elastoplastic)
// ============================================================================

/**
 * Engineering machining material parameters.
 *  - kc11 (MPa = N/mm²): Kienzle specific cutting force at h = 1 mm, b = 1 mm
 *  - mc (-): Kienzle chip-thickness exponent
 *  - kRadialRatio, kAxialRatio: cutting force projection ratios relative to Ft
 *  - taylorC (m/min), taylorN (-): Taylor tool-life constants V * T^n = C (carbide tooling)
 *  - yieldStrengthPa, utsPa, youngsModulusPa, poissonRatio, densityKgPerM3, specificHeatJPerKgK
 */
export const MACHINING_MATERIALS = Object.freeze({
    aluminum_6061: Object.freeze({
        key: 'aluminum_6061',
        coreMaterialKey: 'aluminum_6061',
        name: 'Aluminum 6061-T6',
        kc11: 700,
        mc: 0.25,
        kRadialRatio: 0.36,
        kAxialRatio: 0.24,
        taylorC: 450,
        taylorN: 0.30,
        densityKgPerM3: MATERIALS.aluminum_6061.density,
        youngsModulusPa: MATERIALS.aluminum_6061.youngsModulus,
        poissonRatio: MATERIALS.aluminum_6061.poissonRatio,
        yieldStrengthPa: 276e6,
        utsPa: 310e6,
        specificHeatJPerKgK: 896,
        thermalCondWPerMK: MATERIALS.aluminum_6061.thermalCond,
        meltingPointK: 855,
        basis: 'reference',
    }),
    aluminum_annealed: Object.freeze({
        key: 'aluminum_annealed',
        coreMaterialKey: 'aluminum_6061',
        name: 'Aluminum 1100-O / Annealed Sheet',
        kc11: 480,
        mc: 0.24,
        kRadialRatio: 0.35,
        kAxialRatio: 0.22,
        taylorC: 520,
        taylorN: 0.32,
        densityKgPerM3: 2710,
        youngsModulusPa: 68.9e9,
        poissonRatio: 0.33,
        yieldStrengthPa: 55e6,
        utsPa: 110e6,
        specificHeatJPerKgK: 904,
        thermalCondWPerMK: 222,
        meltingPointK: 916,
        basis: 'reference',
    }),
    steel_s235: Object.freeze({
        key: 'steel_s235',
        coreMaterialKey: 'steel_s235',
        name: 'Structural Carbon Steel S235JR',
        kc11: 1800,
        mc: 0.26,
        kRadialRatio: 0.42,
        kAxialRatio: 0.28,
        taylorC: 180,
        taylorN: 0.22,
        densityKgPerM3: MATERIALS.steel_s235.density,
        youngsModulusPa: MATERIALS.steel_s235.youngsModulus,
        poissonRatio: MATERIALS.steel_s235.poissonRatio,
        yieldStrengthPa: 235e6,
        utsPa: 410e6,
        specificHeatJPerKgK: 490,
        thermalCondWPerMK: MATERIALS.steel_s235.thermalCond,
        meltingPointK: 1780,
        basis: 'reference',
    }),
    steel_4140: Object.freeze({
        key: 'steel_4140',
        coreMaterialKey: 'steel_s235',
        name: 'High-Strength Alloy Steel AISI 4140',
        kc11: 2200,
        mc: 0.25,
        kRadialRatio: 0.45,
        kAxialRatio: 0.30,
        taylorC: 135,
        taylorN: 0.20,
        densityKgPerM3: 7850,
        youngsModulusPa: 205e9,
        poissonRatio: 0.29,
        yieldStrengthPa: 655e6,
        utsPa: 850e6,
        specificHeatJPerKgK: 473,
        thermalCondWPerMK: 42.6,
        meltingPointK: 1690,
        basis: 'reference',
    }),
    brass: Object.freeze({
        key: 'brass',
        coreMaterialKey: 'brass_c360',
        name: 'Free-Machining Brass C36000',
        kc11: 850,
        mc: 0.22,
        kRadialRatio: 0.34,
        kAxialRatio: 0.20,
        taylorC: 360,
        taylorN: 0.28,
        densityKgPerM3: MATERIALS.brass_c360.density,
        youngsModulusPa: MATERIALS.brass_c360.youngsModulus,
        poissonRatio: MATERIALS.brass_c360.poissonRatio,
        yieldStrengthPa: 310e6,
        utsPa: 400e6,
        specificHeatJPerKgK: 380,
        thermalCondWPerMK: MATERIALS.brass_c360.thermalCond,
        meltingPointK: 1173,
        basis: 'reference',
    }),
    delrin: Object.freeze({
        key: 'delrin',
        coreMaterialKey: 'pbt_plastic',
        name: 'Acetal Homopolymer (Delrin / POM)',
        kc11: 190,
        mc: 0.18,
        kRadialRatio: 0.28,
        kAxialRatio: 0.18,
        taylorC: 900,
        taylorN: 0.35,
        densityKgPerM3: 1410,
        youngsModulusPa: 3.1e9,
        poissonRatio: 0.35,
        yieldStrengthPa: 69e6,
        utsPa: 70e6,
        specificHeatJPerKgK: 1460,
        thermalCondWPerMK: 0.31,
        meltingPointK: 448,
        basis: 'estimate',
    }),
    gray_cast_iron: Object.freeze({
        key: 'gray_cast_iron',
        coreMaterialKey: 'steel_s235',
        name: 'Gray Cast Iron EN-GJL-250 (Machine Castings)',
        kc11: 1250,
        mc: 0.24,
        kRadialRatio: 0.40,
        kAxialRatio: 0.25,
        taylorC: 210,
        taylorN: 0.24,
        densityKgPerM3: 7200,
        youngsModulusPa: 110e9,
        poissonRatio: 0.26,
        yieldStrengthPa: 210e6,
        utsPa: 250e6,
        specificHeatJPerKgK: 460,
        thermalCondWPerMK: 48,
        meltingPointK: 1473,
        basis: 'reference',
    }),
});

const MATERIAL_ALIAS_MAP = Object.freeze({
    brass_c360: 'brass',
    c360: 'brass',
    aluminum: 'aluminum_6061',
    al6061: 'aluminum_6061',
    '6061': 'aluminum_6061',
    al1100: 'aluminum_annealed',
    aluminum_1100: 'aluminum_annealed',
    annealed_aluminum: 'aluminum_annealed',
    steel: 'steel_s235',
    mild_steel: 'steel_s235',
    hsla_steel: 'steel_4140',
    high_strength_steel: 'steel_4140',
    '4140': 'steel_4140',
    pom: 'delrin',
    acetal: 'delrin',
    cast_iron: 'gray_cast_iron',
});

export function resolveMachiningMaterial(spec = 'aluminum_6061') {
    if (spec && typeof spec === 'object' && typeof spec.kc11 === 'number') {
        return { ...MACHINING_MATERIALS.aluminum_6061, ...spec };
    }
    const raw = String(spec || 'aluminum_6061').trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (MACHINING_MATERIALS[raw]) return MACHINING_MATERIALS[raw];
    if (MATERIAL_ALIAS_MAP[raw]) return MACHINING_MATERIALS[MATERIAL_ALIAS_MAP[raw]];
    throw new Error(`Unknown machining material "${spec}". Available: ${Object.keys(MACHINING_MATERIALS).join(', ')}`);
}

// ============================================================================
// 2. Cutting Tool & Inspectable Machining Center Model + Kinematics
// ============================================================================

export function createCuttingToolSpec(overrides = {}) {
    const type = overrides.type ?? 'endmill';
    const toolRadiusMm = Number(overrides.toolRadiusMm ?? (overrides.diameterMm ? overrides.diameterMm * 0.5 : 5.0));
    const fluteLengthMm = Number(overrides.fluteLengthMm ?? (type === 'chamfer' ? 8.0 : type === 't_slot' ? 4.0 : 22.0));
    const shankLengthMm = Number(overrides.shankLengthMm ?? 28.0);
    const shankRadiusMm = Number(overrides.shankRadiusMm ?? (type === 't_slot' ? toolRadiusMm * 0.48 : toolRadiusMm));
    const holderRadiusMm = Number(overrides.holderRadiusMm ?? 25.0);
    const holderLengthMm = Number(overrides.holderLengthMm ?? 65.0);
    const gaugeLengthMm = Number(overrides.gaugeLengthMm ?? (fluteLengthMm + shankLengthMm + holderLengthMm));

    return {
        id: overrides.id ?? `T_${type}_${Math.round(toolRadiusMm * 2)}mm`,
        name: overrides.name ?? `${Math.round(toolRadiusMm * 2)}mm ${type}`,
        type, // 'endmill' | 'ball_endmill' | 'drill' | 'chamfer' | 'boring_bar' | 'face_mill' | 't_slot'
        toolRadiusMm,
        diameterMm: toolRadiusMm * 2,
        fluteLengthMm,
        shankLengthMm,
        shankRadiusMm,
        neckRadiusMm: Number(overrides.neckRadiusMm ?? shankRadiusMm),
        holderRadiusMm,
        holderLengthMm,
        gaugeLengthMm,
        fluteCount: Math.max(1, Math.round(overrides.fluteCount ?? (type === 'drill' ? 2 : type === 'boring_bar' ? 1 : 4))),
        helixDeg: Number(overrides.helixDeg ?? (type === 'drill' ? 30 : type === 'chamfer' ? 0 : 35)),
        pointAngleDeg: Number(overrides.pointAngleDeg ?? 118),
        chamferAngleDeg: Number(overrides.chamferAngleDeg ?? 45),
        tipRadiusMm: Number(overrides.tipRadiusMm ?? (type === 'chamfer' ? 0.5 : 0)),
        flankWearMm: Math.max(0, Number(overrides.flankWearMm ?? 0)),
        maxFlankWearMm: Math.max(0.05, Number(overrides.maxFlankWearMm ?? 0.30)),
        material: overrides.material ?? 'solid_carbide',
        coating: overrides.coating ?? 'TiAlN',
        basis: overrides.basis ?? 'reference',
    };
}

/**
 * Create a complete, openable, sectionable 3-axis (extensible to 5-axis) vertical machining center
 * specification with documented reference geometry, tolerances, materials, and explicit `basis` tags.
 */
export function createMachiningCenterSpec(overrides = {}) {
    const axesCount = overrides.axesCount === 5 ? 5 : 3;
    const defaultTools = overrides.tools ?? [
        createCuttingToolSpec({ id: 'T1', name: '10mm 4F Carbide Endmill', type: 'endmill', toolRadiusMm: 5.0, fluteLengthMm: 22, shankLengthMm: 28, fluteCount: 4, helixDeg: 35 }),
        createCuttingToolSpec({ id: 'T2', name: '6mm 4F Finishing Endmill', type: 'endmill', toolRadiusMm: 3.0, fluteLengthMm: 18, shankLengthMm: 26, fluteCount: 4, helixDeg: 40 }),
        createCuttingToolSpec({ id: 'T3', name: '10mm 90deg Chamfer Mill', type: 'chamfer', toolRadiusMm: 5.0, fluteLengthMm: 6, shankLengthMm: 28, fluteCount: 4, chamferAngleDeg: 45, tipRadiusMm: 0.4 }),
        createCuttingToolSpec({ id: 'T4', name: '8mm Carbide Twist Drill', type: 'drill', toolRadiusMm: 4.0, fluteLengthMm: 35, shankLengthMm: 25, fluteCount: 2, pointAngleDeg: 118 }),
        createCuttingToolSpec({ id: 'T5', name: '12mm Precision Boring Bar', type: 'boring_bar', toolRadiusMm: 6.0, fluteLengthMm: 26, shankLengthMm: 32, shankRadiusMm: 5.0, fluteCount: 1 }),
        createCuttingToolSpec({ id: 'T6', name: '16mm T-Slot Undercut Cutter', type: 't_slot', toolRadiusMm: 8.0, fluteLengthMm: 4.0, shankLengthMm: 30, shankRadiusMm: 4.0, fluteCount: 6 }),
    ];

    const spec = {
        id: overrides.id ?? 'vmc_3axis_400',
        name: overrides.name ?? (axesCount === 5 ? 'CommandAGI VMC-400 5-Axis Trunnion Center' : 'CommandAGI VMC-400 3-Axis Machining Center'),
        axesCount,
        units: 'mm',
        coordinateFrame: 'machine_z_up_mm',

        // Structural castings
        baseCasting: {
            id: 'base_casting',
            material: 'gray_cast_iron',
            dimensionsMm: [1180, 1050, 420],
            massKg: 980,
            flatnessTolMm: 0.010,
            sectionable: true,
            basis: 'reference',
            ...(overrides.baseCasting ?? {}),
        },
        columnCasting: {
            id: 'column_casting',
            material: 'gray_cast_iron',
            dimensionsMm: [460, 420, 1280],
            mountOriginMm: [0, 315, 420],
            massKg: 620,
            squarenessTolMmPer300Mm: 0.008,
            sectionable: true,
            basis: 'reference',
            ...(overrides.columnCasting ?? {}),
        },

        // Linear profile guides + ballscrew drives
        linearGuides: {
            x: { profileSizeMm: 35, railLengthMm: 820, carriageCount: 4, preloadClass: 'Z2', straightnessTolMm: 0.005, material: 'steel_4140', basis: 'reference' },
            y: { profileSizeMm: 35, railLengthMm: 640, carriageCount: 4, preloadClass: 'Z2', straightnessTolMm: 0.005, material: 'steel_4140', basis: 'reference' },
            z: { profileSizeMm: 35, railLengthMm: 720, carriageCount: 4, preloadClass: 'Z2', straightnessTolMm: 0.005, material: 'steel_4140', basis: 'reference' },
            ...(overrides.linearGuides ?? {}),
        },
        ballscrews: {
            x: { diameterMm: 32, leadMm: 10, grade: 'C3', pitchErrorMmPer300Mm: 0.008, backlashMm: 0.003, maxRapidMmMin: 24000, maxFeedMmMin: 10000, basis: 'reference' },
            y: { diameterMm: 32, leadMm: 10, grade: 'C3', pitchErrorMmPer300Mm: 0.008, backlashMm: 0.003, maxRapidMmMin: 24000, maxFeedMmMin: 10000, basis: 'reference' },
            z: { diameterMm: 32, leadMm: 10, grade: 'C3', pitchErrorMmPer300Mm: 0.008, backlashMm: 0.003, maxRapidMmMin: 20000, maxFeedMmMin: 8000, basis: 'reference' },
            ...(overrides.ballscrews ?? {}),
        },
        travelLimitsMm: {
            x: [-250, 250],
            y: [-175, 175],
            z: [0, 380],
            ...(overrides.travelLimitsMm ?? {}),
        },
        rotaryAxes: axesCount === 5 ? {
            enabled: true,
            aDegLimits: [-110, 30],
            cDegLimits: [-360, 360],
            trunnionHeightMm: 120,
            basis: 'estimate',
            ...(overrides.rotaryAxes ?? {}),
        } : {
            enabled: false,
            aDegLimits: [0, 0],
            cDegLimits: [0, 0],
            trunnionHeightMm: 0,
            basis: 'reference',
        },

        // Table & Saddle
        saddle: {
            id: 'y_saddle',
            material: 'gray_cast_iron',
            dimensionsMm: [560, 440, 95],
            massKg: 145,
            basis: 'estimate',
        },
        table: {
            id: 'x_table',
            material: 'gray_cast_iron',
            dimensionsMm: [760, 320, 65],
            tSlotCount: 3,
            tSlotPitchMm: 80,
            topZMachineMm: 580,
            massKg: 120,
            flatnessTolMm: 0.010,
            basis: 'reference',
            ...(overrides.table ?? {}),
        },

        // Cartridge spindle & tool holder
        spindle: {
            id: 'cartridge_spindle',
            taper: 'BT40',
            minRpm: 60,
            maxRpm: 12000,
            ratedPowerW: 7500,
            peakPowerW: 11000,
            ratedTorqueNm: 38.0,
            runoutMm: 0.003,
            noseRadiusMm: 45.0,
            housingLengthMm: 260,
            spindleNoseZAtZ0Mm: 710, // Z=0 places spindle nose 130mm above table top
            material: 'steel_4140',
            basis: 'reference',
            ...(overrides.spindle ?? {}),
        },
        toolHolder: {
            id: 'bt40_er32_holder',
            taper: 'BT40',
            gaugeLengthMm: 115,
            holderRadiusMm: 25,
            holderLengthMm: 65,
            runoutMm: 0.005,
            material: 'steel_4140',
            basis: 'reference',
            ...(overrides.toolHolder ?? {}),
        },

        // Modular 6" VMC Vise / Fixture with explicit jaw keep-out bounds (in table-relative mm)
        fixture: {
            id: 'modular_vise_150',
            name: '150mm Precision CNC Vise',
            material: 'steel_4140',
            clampingForceN: 24000,
            jawWidthMm: 150,
            jawHeightMm: 44,
            baseHeightMm: 72,
            datumHeightAboveTableMm: 72, // workpiece rests on parallels at z_table + 72mm
            // Keep-out boxes in WORKPIECE-LOCAL coordinates (assuming stock sits in [0..100, 0..80, 0..25])
            // Fixed jaw behind y = 80 (y in [80, 106]), movable jaw in front of y = 0 (y in [-26, 0]), base under z = 0
            keepOutBoxesWorkMm: [
                { id: 'vise_fixed_jaw', minMm: [-25, 80.5, -10], maxMm: [125, 108, 22] },
                { id: 'vise_movable_jaw', minMm: [-25, -28, -10], maxMm: [125, -0.5, 22] },
                { id: 'vise_bed_parallels', minMm: [-35, -35, -72], maxMm: [135, 115, -0.5] },
            ],
            basis: 'reference',
            ...(overrides.fixture ?? {}),
        },

        // Workpiece stock & G54..G59 datum frames (machine-coords of workpiece origin [0,0,0])
        stockSpec: {
            material: 'aluminum_6061',
            sizeMm: [100, 80, 25],
            basis: 'reference',
            ...(overrides.stockSpec ?? {}),
        },
        workOffsets: {
            G54: { originMm: [-50, -40, 652], rotDeg: [0, 0, 0], description: 'Primary vise fixed-jaw corner datum' },
            G55: { originMm: [-50, -40, 652], rotDeg: [0, 0, 0], description: 'Secondary setup datum' },
            G56: { originMm: [80, -40, 652], rotDeg: [0, 0, 0], description: 'Auxiliary sub-plate datum' },
            G57: { originMm: [-180, -40, 652], rotDeg: [0, 0, 0], description: 'Left fixture station' },
            G58: { originMm: [0, 0, 652], rotDeg: [0, 0, 0], description: 'Table center datum' },
            G59: { originMm: [0, 0, 652], rotDeg: [0, 0, 0], description: 'Inspection reference datum' },
            ...(overrides.workOffsets ?? {}),
        },

        // ATC Tool Magazine
        toolMagazine: {
            id: 'atc_20_carousel',
            type: 'side_mount_arm',
            capacity: 20,
            toolChangeTimeS: 2.8,
            mountOriginMm: [-420, 120, 1020],
            carouselRadiusMm: 210,
            tools: defaultTools,
            basis: 'estimate',
            ...(overrides.toolMagazine ?? {}),
        },

        // Openable Enclosure & Safety Door
        enclosure: {
            id: 'splash_enclosure',
            material: 'steel_s235',
            innerBoundsMachineMm: { min: [-480, -340, 420], max: [480, 420, 1520] },
            doorOpeningWidthMm: 760,
            doorOpeningHeightMm: 860,
            safetyGlassThicknessMm: 12,
            openablePanels: ['front_sliding_door', 'left_service_window', 'right_atc_access', 'roof_crane_hatch'],
            interlockEnabled: true,
            basis: 'estimate',
            ...(overrides.enclosure ?? {}),
        },

        // Coolant Return & Chip Evacuation Auger
        coolantReturn: {
            id: 'flood_coolant_system',
            tankCapacityL: 160,
            pumpFlowLPerMin: 24,
            nozzleCount: 4,
            returnTraySlopeDeg: 6.0,
            strainerMeshMm: 0.8,
            basis: 'estimate',
            ...(overrides.coolantReturn ?? {}),
        },
        chipEvacuation: {
            id: 'chip_auger',
            type: 'helical_screw_auger',
            augerDiameterMm: 110,
            augerPitchMm: 95,
            augerRpm: 18,
            evacuationCapacityMm3PerMin: 4.5e6,
            chipBinVolumeL: 65,
            basis: 'estimate',
            ...(overrides.chipEvacuation ?? {}),
        },
    };

    return spec;
}

/**
 * Build the explicit inspectable kinematic chain and optional sectionable geometry descriptors
 * from a machining center spec.
 */
export function buildMachiningCenterKinematics(spec = createMachiningCenterSpec()) {
    const toolsById = {};
    for (const t of spec.toolMagazine.tools) {
        toolsById[t.id] = { ...t };
    }

    const links = [
        { id: 'base_casting', parent: null, jointType: 'fixed', axis: null, offsetMm: [0, 0, 0], material: spec.baseCasting.material, dimensionsMm: spec.baseCasting.dimensionsMm, sectionable: true, basis: spec.baseCasting.basis },
        { id: 'column_casting', parent: 'base_casting', jointType: 'fixed', axis: null, offsetMm: spec.columnCasting.mountOriginMm, material: spec.columnCasting.material, dimensionsMm: spec.columnCasting.dimensionsMm, sectionable: true, basis: spec.columnCasting.basis },
        { id: 'y_saddle', parent: 'base_casting', jointType: 'prismatic', axis: [0, 1, 0], limitsMm: spec.travelLimitsMm.y, offsetMm: [0, 0, 420], material: spec.saddle.material, dimensionsMm: spec.saddle.dimensionsMm, sectionable: true, basis: spec.saddle.basis },
        { id: 'x_table', parent: 'y_saddle', jointType: 'prismatic', axis: [1, 0, 0], limitsMm: spec.travelLimitsMm.x, offsetMm: [0, 0, spec.saddle.dimensionsMm[2]], material: spec.table.material, dimensionsMm: spec.table.dimensionsMm, sectionable: true, basis: spec.table.basis },
        { id: 'fixture_vise', parent: 'x_table', jointType: 'fixed', axis: null, offsetMm: [0, 0, spec.table.dimensionsMm[2]], material: spec.fixture.material, dimensionsMm: [240, 180, spec.fixture.baseHeightMm + spec.fixture.jawHeightMm], sectionable: true, basis: spec.fixture.basis },
        { id: 'workpiece_datum', parent: 'fixture_vise', jointType: 'fixed', axis: null, offsetMm: [-spec.stockSpec.sizeMm[0] * 0.5, -spec.stockSpec.sizeMm[1] * 0.5, spec.fixture.datumHeightAboveTableMm], material: spec.stockSpec.material, dimensionsMm: spec.stockSpec.sizeMm, sectionable: true, basis: spec.stockSpec.basis },
        { id: 'z_headstock', parent: 'column_casting', jointType: 'prismatic', axis: [0, 0, 1], limitsMm: spec.travelLimitsMm.z, offsetMm: [0, -315, spec.spindle.spindleNoseZAtZ0Mm - spec.columnCasting.mountOriginMm[2]], material: 'gray_cast_iron', dimensionsMm: [340, 380, 320], sectionable: true, basis: 'estimate' },
        { id: 'spindle_rotor', parent: 'z_headstock', jointType: 'revolute', axis: [0, 0, 1], limitsRpm: [0, spec.spindle.maxRpm], offsetMm: [0, 0, 0], material: spec.spindle.material, dimensionsMm: [spec.spindle.noseRadiusMm * 2, spec.spindle.noseRadiusMm * 2, spec.spindle.housingLengthMm], sectionable: true, basis: spec.spindle.basis },
        { id: 'tool_holder', parent: 'spindle_rotor', jointType: 'fixed', axis: null, offsetMm: [0, 0, -spec.toolHolder.holderLengthMm], material: spec.toolHolder.material, dimensionsMm: [spec.toolHolder.holderRadiusMm * 2, spec.toolHolder.holderRadiusMm * 2, spec.toolHolder.holderLengthMm], sectionable: true, basis: spec.toolHolder.basis },
        { id: 'cutting_tool', parent: 'tool_holder', jointType: 'fixed', axis: null, offsetMm: [0, 0, -(spec.toolHolder.gaugeLengthMm - spec.toolHolder.holderLengthMm)], material: 'solid_carbide', sectionable: true, basis: 'reference' },
        { id: 'tool_magazine', parent: 'column_casting', jointType: 'revolute', axis: [0, 0, 1], offsetMm: [spec.toolMagazine.mountOriginMm[0], spec.toolMagazine.mountOriginMm[1] - spec.columnCasting.mountOriginMm[1], spec.toolMagazine.mountOriginMm[2] - spec.columnCasting.mountOriginMm[2]], material: 'steel_s235', sectionable: true, basis: spec.toolMagazine.basis },
        { id: 'enclosure_door', parent: 'base_casting', jointType: 'prismatic', axis: [1, 0, 0], limitsMm: [0, spec.enclosure.doorOpeningWidthMm], offsetMm: [0, -340, 420], material: spec.enclosure.material, openable: true, basis: spec.enclosure.basis },
        { id: 'chip_auger', parent: 'base_casting', jointType: 'revolute', axis: [1, 0, 0], offsetMm: [0, -240, 310], material: 'steel_s235', sectionable: true, basis: spec.chipEvacuation.basis },
    ];

    if (spec.rotaryAxes?.enabled) {
        links.push(
            { id: 'trunnion_a', parent: 'x_table', jointType: 'revolute', axis: [1, 0, 0], limitsDeg: spec.rotaryAxes.aDegLimits, offsetMm: [0, 0, spec.table.dimensionsMm[2] + spec.rotaryAxes.trunnionHeightMm], material: 'gray_cast_iron', sectionable: true, basis: spec.rotaryAxes.basis },
            { id: 'rotary_c', parent: 'trunnion_a', jointType: 'revolute', axis: [0, 0, 1], limitsDeg: spec.rotaryAxes.cDegLimits, offsetMm: [0, 0, 0], material: 'steel_4140', sectionable: true, basis: spec.rotaryAxes.basis },
        );
    }

    return {
        spec,
        links,
        toolsById,
        /** Build lightweight parametric B-rep sub-assembly meshes (meters) for visual inspection/sectioning. */
        buildInspectionMeshes({ sectionPlaneXMm = null } = {}) {
            const parts = {};
            const boxMesh = (dimsMm, originMm) => {
                let [sx, sy, sz] = dimsMm;
                let [ox, oy, oz] = originMm;
                if (sectionPlaneXMm !== null && ox + sx * 0.5 > sectionPlaneXMm) {
                    const newMaxX = Math.max(ox - sx * 0.5 + 1, sectionPlaneXMm);
                    const minX = ox - sx * 0.5;
                    sx = Math.max(1, newMaxX - minX);
                    ox = minX + sx * 0.5;
                }
                const outer = sketchRect(ox * 1e-3, oy * 1e-3, sx * 1e-3, sy * 1e-3, 0.003);
                return extrudeSketch({ outer, depth: sz * 1e-3, z0: oz * 1e-3 });
            };
            parts.baseCasting = boxMesh(spec.baseCasting.dimensionsMm, [0, 0, 0]);
            parts.columnCasting = boxMesh(spec.columnCasting.dimensionsMm, spec.columnCasting.mountOriginMm);
            parts.table = boxMesh(spec.table.dimensionsMm, [0, 0, spec.table.topZMachineMm - spec.table.dimensionsMm[2]]);
            return parts;
        },
    };
}

function cylinderAabbClearanceMm(cx, cy, zMin, zMax, radius, box) {
    const clampedX = clamp(cx, box.minMm[0], box.maxMm[0]);
    const clampedY = clamp(cy, box.minMm[1], box.maxMm[1]);
    const clampedZ = clamp(clamp(zMin, box.minMm[2], box.maxMm[2]), zMin, zMax);
    const dx = cx - clampedX;
    const dy = cy - clampedY;
    const radialDist = Math.hypot(dx, dy) - radius;
    let dz = 0;
    if (zMax < box.minMm[2]) dz = box.minMm[2] - zMax;
    else if (zMin > box.maxMm[2]) dz = zMin - box.maxMm[2];
    if (radialDist <= 0 && dz <= 0) {
        // Overlap: return negative penetration depth
        const zOverlap = Math.min(zMax, box.maxMm[2]) - Math.max(zMin, box.minMm[2]);
        return -Math.min(-radialDist, Math.max(0, zOverlap));
    }
    if (radialDist > 0 && dz > 0) return Math.hypot(radialDist, dz);
    return Math.max(radialDist, dz);
}

/**
 * Solve forward kinematics, travel limits, spindle interlocks, and fixture/enclosure clearances
 * for the machining center.
 *
 * Convention: `(xMm, yMm, zMm)` are commanded machine-axis positions (table moves `-xMm, -yMm`
 * so spindle relative to table is `+xMm, +yMm`; headstock moves `+zMm`).
 */
export function solveMachineKinematics(centerOrKinematics, state = {}) {
    const spec = centerOrKinematics?.spec ?? centerOrKinematics;
    const toolsById = centerOrKinematics?.toolsById ?? Object.fromEntries(
        (spec.toolMagazine?.tools ?? []).map(t => [t.id, t]),
    );

    const xMm = Number(state.xMm ?? 0);
    const yMm = Number(state.yMm ?? 0);
    const zMm = Number(state.zMm ?? 150);
    const aDeg = Number(state.aDeg ?? 0);
    const cDeg = Number(state.cDeg ?? 0);
    const spindleRpm = Number(state.spindleRpm ?? 0);
    const doorOpen = Boolean(state.doorOpen ?? false);
    const activeWorkOffset = state.activeWorkOffset ?? 'G54';
    const activeToolId = state.activeToolId ?? spec.toolMagazine?.tools?.[0]?.id ?? 'T1';
    const tool = state.tool ?? toolsById[activeToolId] ?? createCuttingToolSpec({ id: activeToolId });

    const lim = spec.travelLimitsMm;
    const violations = [];
    if (xMm < lim.x[0] - EPS || xMm > lim.x[1] + EPS) violations.push({ axis: 'X', valueMm: xMm, limitsMm: lim.x });
    if (yMm < lim.y[0] - EPS || yMm > lim.y[1] + EPS) violations.push({ axis: 'Y', valueMm: yMm, limitsMm: lim.y });
    if (zMm < lim.z[0] - EPS || zMm > lim.z[1] + EPS) violations.push({ axis: 'Z', valueMm: zMm, limitsMm: lim.z });
    if (spec.rotaryAxes?.enabled) {
        if (aDeg < spec.rotaryAxes.aDegLimits[0] - EPS || aDeg > spec.rotaryAxes.aDegLimits[1] + EPS) {
            violations.push({ axis: 'A', valueDeg: aDeg, limitsDeg: spec.rotaryAxes.aDegLimits });
        }
        if (cDeg < spec.rotaryAxes.cDegLimits[0] - EPS || cDeg > spec.rotaryAxes.cDegLimits[1] + EPS) {
            violations.push({ axis: 'C', valueDeg: cDeg, limitsDeg: spec.rotaryAxes.cDegLimits });
        }
    }

    const faults = [];
    if (violations.length > 0) {
        faults.push({ code: 'travel_limit_exceeded', fatal: true, violations });
    }
    if (Math.abs(spindleRpm) > spec.spindle.maxRpm + EPS) {
        faults.push({ code: 'spindle_overspeed', fatal: true, spindleRpm, maxRpm: spec.spindle.maxRpm });
    }
    const interlockFault = Boolean(spec.enclosure.interlockEnabled && doorOpen && Math.abs(spindleRpm) > 0);
    if (interlockFault) {
        faults.push({ code: 'door_interlock_fault', fatal: true, doorOpen, spindleRpm });
    }

    // Machine-coordinate transforms:
    // Moving commanded X+, Y+ shifts the saddle/table by (-xMm, -yMm) under a fixed-XY spindle column.
    const tablePosMm = [-xMm, -yMm, spec.table.topZMachineMm - spec.table.dimensionsMm[2]];
    const spindleNoseZMm = spec.spindle.spindleNoseZAtZ0Mm + zMm;
    const holderBottomZMm = spindleNoseZMm - tool.holderLengthMm;
    const shankBottomZMm = holderBottomZMm - tool.shankLengthMm;
    const toolTipZMm = shankBottomZMm - tool.fluteLengthMm;

    const toolTipMachineMm = [0, 0, toolTipZMm];

    // Workpiece origin in machine coordinates (moves with table)
    const offsetFrame = spec.workOffsets[activeWorkOffset] ?? spec.workOffsets.G54;
    const workOriginMachineMm = [
        offsetFrame.originMm[0] - xMm,
        offsetFrame.originMm[1] - yMm,
        offsetFrame.originMm[2],
    ];

    // Tool tip expressed in workpiece-local coordinates (G54..G59)
    const toolTipWorkMm = [
        toolTipMachineMm[0] - workOriginMachineMm[0],
        toolTipMachineMm[1] - workOriginMachineMm[1],
        toolTipMachineMm[2] - workOriginMachineMm[2],
    ];

    // Check fixture keep-out clearance in workpiece-local coordinates
    const keepOuts = spec.fixture.keepOutBoxesWorkMm ?? [];
    let minFixtureClearanceMm = Infinity;
    const fixtureCollisions = [];
    const zones = [
        { zone: 'flute', zMin: toolTipWorkMm[2], zMax: toolTipWorkMm[2] + tool.fluteLengthMm, radius: tool.toolRadiusMm },
        { zone: 'shank', zMin: toolTipWorkMm[2] + tool.fluteLengthMm, zMax: toolTipWorkMm[2] + tool.fluteLengthMm + tool.shankLengthMm, radius: tool.shankRadiusMm },
        { zone: 'holder', zMin: toolTipWorkMm[2] + tool.fluteLengthMm + tool.shankLengthMm, zMax: toolTipWorkMm[2] + tool.gaugeLengthMm, radius: tool.holderRadiusMm },
    ];
    for (const box of keepOuts) {
        for (const zc of zones) {
            const clr = cylinderAabbClearanceMm(toolTipWorkMm[0], toolTipWorkMm[1], zc.zMin, zc.zMax, zc.radius, box);
            if (clr < minFixtureClearanceMm) minFixtureClearanceMm = clr;
            if (clr < 0) {
                fixtureCollisions.push({ fixtureId: box.id, toolZone: zc.zone, penetrationMm: -clr });
            }
        }
    }
    if (fixtureCollisions.length > 0) {
        faults.push({ code: 'fixture_collision', fatal: true, collisions: fixtureCollisions });
    }

    // Table top clearance
    const tableClearanceMm = toolTipZMm - spec.table.topZMachineMm;
    const tableCollision = tableClearanceMm < 0;
    if (tableCollision) {
        faults.push({ code: 'table_collision', fatal: true, penetrationMm: -tableClearanceMm });
    }

    // Enclosure clearance for table corners & spindle head
    const enc = spec.enclosure.innerBoundsMachineMm;
    const halfTX = spec.table.dimensionsMm[0] * 0.5;
    const halfTY = spec.table.dimensionsMm[1] * 0.5;
    const enclosureClearanceMm = Math.min(
        (tablePosMm[0] - halfTX) - enc.min[0],
        enc.max[0] - (tablePosMm[0] + halfTX),
        (tablePosMm[1] - halfTY) - enc.min[1],
        enc.max[1] - (tablePosMm[1] + halfTY),
        enc.max[2] - (spindleNoseZMm + spec.spindle.housingLengthMm),
    );
    const enclosureCollision = enclosureClearanceMm < 0;
    if (enclosureCollision) {
        faults.push({ code: 'enclosure_collision', fatal: true, penetrationMm: -enclosureClearanceMm });
    }

    const linkTransforms = {
        base_casting: { originMm: [0, 0, 0], rotDeg: [0, 0, 0] },
        column_casting: { originMm: [...spec.columnCasting.mountOriginMm], rotDeg: [0, 0, 0] },
        y_saddle: { originMm: [0, -yMm, 420], rotDeg: [0, 0, 0] },
        x_table: { originMm: tablePosMm, rotDeg: [0, 0, 0] },
        fixture_vise: { originMm: [-xMm, -yMm, spec.table.topZMachineMm], rotDeg: [aDeg, 0, cDeg] },
        workpiece_datum: { originMm: workOriginMachineMm, rotDeg: [aDeg, 0, cDeg] },
        z_headstock: { originMm: [0, 0, spindleNoseZMm], rotDeg: [0, 0, 0] },
        spindle_rotor: { originMm: [0, 0, spindleNoseZMm], rotDeg: [0, 0, 0], rpm: spindleRpm },
        tool_holder: { originMm: [0, 0, holderBottomZMm], rotDeg: [0, 0, 0], radiusMm: tool.holderRadiusMm, lengthMm: tool.holderLengthMm },
        cutting_tool: { originMm: toolTipMachineMm, rotDeg: [0, 0, 0], toolId: tool.id, radiusMm: tool.toolRadiusMm, fluteLengthMm: tool.fluteLengthMm },
        enclosure_door: { originMm: [doorOpen ? spec.enclosure.doorOpeningWidthMm * 0.9 : 0, -340, 420], rotDeg: [0, 0, 0], open: doorOpen },
        chip_auger: { originMm: [0, -240, 310], rotDeg: [0, 0, 0], rpm: spec.chipEvacuation.augerRpm },
    };

    return {
        valid: faults.length === 0,
        commandMm: [xMm, yMm, zMm],
        rotaryDeg: [aDeg, cDeg],
        spindleRpm,
        activeToolId: tool.id,
        activeWorkOffset,
        doorOpen,
        linkTransforms,
        toolTipMachineMm,
        toolTipWorkMm,
        travelLimits: { inLimits: violations.length === 0, violations },
        clearances: {
            fixtureClearanceMm: Number.isFinite(minFixtureClearanceMm) ? minFixtureClearanceMm : Infinity,
            fixtureCollision: fixtureCollisions.length > 0,
            fixtureCollisions,
            tableClearanceMm,
            tableCollision,
            enclosureClearanceMm,
            enclosureCollision,
        },
        interlockFault,
        faults,
    };
}

// ============================================================================
// 3. Adaptive Multi-Directional Tri-Dexel Evolving Stock & Cutting Physics
// ============================================================================

/**
 * Subtract [c0, c1] from a sorted list of disjoint dexel intervals.
 * Preserves exact provenance (`opId`, `setupId`) on every newly exposed cut face and splits
 * intervals cleanly to represent internal voids / undercuts.
 */
function subtractDexelInterval(intervals, c0, c1, opId, setupId) {
    if (!(c1 > c0 + EPS) || intervals.length === 0) {
        return { intervals, removedLen: 0, minCut: Infinity, maxCut: -Infinity };
    }
    let removedLen = 0;
    let minCut = Infinity;
    let maxCut = -Infinity;
    let modified = false;
    const next = [];

    for (let i = 0; i < intervals.length; i++) {
        const seg = intervals[i];
        if (c1 <= seg.lo + EPS || c0 >= seg.hi - EPS) {
            next.push(seg);
            continue;
        }
        modified = true;
        const cutLo = Math.max(seg.lo, c0);
        const cutHi = Math.min(seg.hi, c1);
        const len = cutHi - cutLo;
        if (len > EPS) {
            removedLen += len;
            if (cutLo < minCut) minCut = cutLo;
            if (cutHi > maxCut) maxCut = cutHi;
        }

        const keepLower = cutLo > seg.lo + EPS;
        const keepUpper = cutHi < seg.hi - EPS;

        if (keepLower && keepUpper) {
            // Undercut / interior cavity: splits solid segment into lower + overhanging upper
            next.push({
                lo: seg.lo,
                hi: cutLo,
                loOpId: seg.loOpId,
                hiOpId: opId,
                loSetupId: seg.loSetupId,
                hiSetupId: setupId,
            });
            next.push({
                lo: cutHi,
                hi: seg.hi,
                loOpId: opId,
                hiOpId: seg.hiOpId,
                loSetupId: setupId,
                hiSetupId: seg.hiSetupId,
            });
        } else if (keepLower) {
            next.push({
                lo: seg.lo,
                hi: cutLo,
                loOpId: seg.loOpId,
                hiOpId: opId,
                loSetupId: seg.loSetupId,
                hiSetupId: setupId,
            });
        } else if (keepUpper) {
            next.push({
                lo: cutHi,
                hi: seg.hi,
                loOpId: opId,
                hiOpId: seg.hiOpId,
                loSetupId: setupId,
                hiSetupId: seg.hiSetupId,
            });
        }
    }

    return {
        intervals: modified ? next : intervals,
        removedLen,
        minCut,
        maxCut,
    };
}

/** Compute exposed sub-intervals of [lo, hi] not covered by sorted `neighborIntervals`. */
function intervalDifference(lo, hi, neighborIntervals) {
    if (!neighborIntervals || neighborIntervals.length === 0) return [[lo, hi]];
    const out = [];
    let cur = lo;
    for (let i = 0; i < neighborIntervals.length; i++) {
        const nb = neighborIntervals[i];
        if (nb.hi <= cur + EPS) continue;
        if (nb.lo >= hi - EPS) break;
        if (nb.lo > cur + EPS) out.push([cur, Math.min(hi, nb.lo)]);
        cur = Math.max(cur, nb.hi);
        if (cur >= hi - EPS) break;
    }
    if (cur < hi - EPS) out.push([cur, hi]);
    return out;
}

function toolFluteZRange(tool, distR, zTip) {
    const R = tool.toolRadiusMm;
    if (distR > R + EPS) return null;
    const zTop = zTip + tool.fluteLengthMm;
    let zBot = zTip;
    if (tool.type === 'ball_endmill') {
        zBot = zTip + R - Math.sqrt(Math.max(0, R * R - distR * distR));
    } else if (tool.type === 'drill') {
        const halfRad = clamp((tool.pointAngleDeg ?? 118) * 0.5, 10, 89) * DEG_TO_RAD;
        zBot = zTip + distR / Math.tan(halfRad);
    } else if (tool.type === 'chamfer') {
        const angRad = clamp(tool.chamferAngleDeg ?? 45, 5, 85) * DEG_TO_RAD;
        const flatR = Math.max(0, tool.tipRadiusMm ?? 0);
        zBot = zTip + Math.max(0, distR - flatR) / Math.tan(angRad);
    }
    if (zBot >= zTop - EPS) return null;
    return [zBot, zTop];
}

function toolEffectiveRadiusAtZ(tool, z, zTip) {
    const dz = z - zTip;
    if (dz < -EPS || dz > tool.fluteLengthMm + EPS) return 0;
    const R = tool.toolRadiusMm;
    if (tool.type === 'ball_endmill') {
        if (dz < R) {
            const d = R - dz;
            return Math.sqrt(Math.max(0, R * R - d * d));
        }
        return R;
    }
    if (tool.type === 'drill') {
        const halfRad = clamp((tool.pointAngleDeg ?? 118) * 0.5, 10, 89) * DEG_TO_RAD;
        return Math.min(R, Math.max(0, dz) * Math.tan(halfRad));
    }
    if (tool.type === 'chamfer') {
        const angRad = clamp(tool.chamferAngleDeg ?? 45, 5, 85) * DEG_TO_RAD;
        const flatR = Math.max(0, tool.tipRadiusMm ?? 0);
        return Math.min(R, flatR + Math.max(0, dz) * Math.tan(angRad));
    }
    return R;
}

function pushQuad(pos, nrm, p0, p1, p2, p3, n) {
    pos.push(
        p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2],
        p0[0], p0[1], p0[2], p2[0], p2[1], p2[2], p3[0], p3[1], p3[2],
    );
    for (let k = 0; k < 6; k++) nrm.push(n[0], n[1], n[2]);
}

/**
 * Adaptive 3-axis multi-directional dexel workpiece stock with:
 *   - Z-dexels (`nx * ny`), X-dexels (`ny * nz`), and Y-dexels (`nx * nz`) storing sorted disjoint
 *     solid intervals with per-face `opId` and `setupId` provenance
 *   - Continuous time-integrated swept tool removal (`stepToolMove`)
 *   - Strict discrimination of cutting flutes, non-cutting shank, tool holder, fixture jaws, and air
 *   - Exact physics-derived Kienzle cutting load, spindle power/overload, tooth-passing excitation,
 *     chip accounting, Taylor flank wear feedback, and `ThermalNodeModel` thermal evolution
 *   - Multi-setup datum history (`reclamp`), connected-component detached fragment detection,
 *     cross-section slices, LOD-preserving watertight mesh extraction, and bit-exact `.save()`/`.load()`.
 */
export class MachiningWorkpieceField {
    constructor(config = {}) {
        const sizeMm = config.sizeMm ?? [
            Number(config.sizeXMm ?? 100),
            Number(config.sizeYMm ?? 80),
            Number(config.sizeZMm ?? 25),
        ];
        this.sizeXMm = Number(sizeMm[0]);
        this.sizeYMm = Number(sizeMm[1]);
        this.sizeZMm = Number(sizeMm[2]);
        if (!(this.sizeXMm > 0 && this.sizeYMm > 0 && this.sizeZMm > 0)) {
            throw new Error('MachiningWorkpieceField requires positive stock dimensions [sizeXMm, sizeYMm, sizeZMm]');
        }

        this.dexelPitchMm = Number(config.dexelPitchMm ?? 1.0);
        if (!(this.dexelPitchMm > 0)) {
            throw new Error('dexelPitchMm must be positive');
        }

        this.nx = Math.max(1, Math.round(this.sizeXMm / this.dexelPitchMm));
        this.ny = Math.max(1, Math.round(this.sizeYMm / this.dexelPitchMm));
        this.nz = Math.max(1, Math.round(this.sizeZMm / this.dexelPitchMm));
        this.dxMm = this.sizeXMm / this.nx;
        this.dyMm = this.sizeYMm / this.ny;
        this.dzMm = this.sizeZMm / this.nz;
        this.cellAreaXYMm2 = this.dxMm * this.dyMm;
        this.cellAreaYZMm2 = this.dyMm * this.dzMm;
        this.cellAreaXZMm2 = this.dxMm * this.dzMm;

        this.materialSpec = resolveMachiningMaterial(config.material ?? 'aluminum_6061');
        this.materialKey = this.materialSpec.key;
        this.ambientTempC = Number(config.ambientTempC ?? 22.0);
        this.coolantOn = Boolean(config.coolantOn ?? true);

        // Spindle rating limits (for overload / stall detection)
        this.spindleRatedPowerW = Number(config.spindleRatedPowerW ?? 7500);
        this.spindlePeakPowerW = Number(config.spindlePeakPowerW ?? 11000);
        this.spindleRatedTorqueNm = Number(config.spindleRatedTorqueNm ?? 38.0);

        // Fixture keep-out boxes in workpiece-local coordinates
        this.fixtureKeepOutBoxesMm = deepClone(config.fixtureKeepOutBoxesMm ?? []);

        // Datum / Setup state
        this.activeSetup = {
            setupId: config.setupId ?? 'OP10',
            datumOffsetMm: [
                Number(config.datumOffsetMm?.[0] ?? 0),
                Number(config.datumOffsetMm?.[1] ?? 0),
                Number(config.datumOffsetMm?.[2] ?? 0),
            ],
            datumRotDeg: [
                Number(config.datumRotDeg?.[0] ?? 0),
                Number(config.datumRotDeg?.[1] ?? 0),
                Number(config.datumRotDeg?.[2] ?? 0),
            ],
            note: config.setupNote ?? 'Initial billet clamp',
            startTimeS: 0,
        };
        this.setupHistory = [deepClone(this.activeSetup)];

        // Initialize 3-axis dexel arrays (solid rectangular billet)
        this.zDexels = new Array(this.nx * this.ny);
        for (let i = 0; i < this.zDexels.length; i++) {
            this.zDexels[i] = [{
                lo: 0,
                hi: this.sizeZMm,
                loOpId: 'stock_raw',
                hiOpId: 'stock_raw',
                loSetupId: 'raw',
                hiSetupId: 'raw',
            }];
        }

        this.xDexels = new Array(this.ny * this.nz);
        for (let i = 0; i < this.xDexels.length; i++) {
            this.xDexels[i] = [{
                lo: 0,
                hi: this.sizeXMm,
                loOpId: 'stock_raw',
                hiOpId: 'stock_raw',
                loSetupId: 'raw',
                hiSetupId: 'raw',
            }];
        }

        this.yDexels = new Array(this.nx * this.nz);
        for (let i = 0; i < this.yDexels.length; i++) {
            this.yDexels[i] = [{
                lo: 0,
                hi: this.sizeYMm,
                loOpId: 'stock_raw',
                hiOpId: 'stock_raw',
                loSetupId: 'raw',
                hiSetupId: 'raw',
            }];
        }

        // Cumulative material accounting & process history
        this.initialVolumeMm3 = this.sizeXMm * this.sizeYMm * this.sizeZMm;
        this.remainingVolumeMm3 = this.initialVolumeMm3;
        this.cumulativeRemovedVolumeMm3 = 0;
        this.totalChipsGenerated = 0;
        this.simTimeS = 0;
        this.wasEngaged = false;
        this.toolWearById = {};
        this.operationLog = [];
        this.faults = [];

        // Initialize lumped-element ThermalNodeModel (workpiece + tool_tip + spindle)
        this._initThermalModel();
    }

    _initThermalModel(tempsC = null) {
        const ambK = this.ambientTempC + KELVIN_OFFSET;
        const massKg = Math.max(1e-4, this.remainingVolumeMm3 * 1e-9 * this.materialSpec.densityKgPerM3);
        const wpCap = Math.max(5.0, massKg * this.materialSpec.specificHeatJPerKgK);
        const coolantFactor = this.coolantOn ? 5.5 : 1.0;

        this.thermalModel = new ThermalNodeModel({ ambientK: ambK });
        this.thermalModel.addNode('workpiece', {
            capacitanceJPerK: wpCap,
            temperatureC: tempsC?.workpiece ?? this.ambientTempC,
            ambientK: ambK,
            ambientConductanceWPerK: 2.2 * coolantFactor,
            emissivity: 0.25,
            radiativeAreaM2: 2 * (this.sizeXMm * this.sizeYMm + this.sizeXMm * this.sizeZMm + this.sizeYMm * this.sizeZMm) * 1e-6,
        });
        this.thermalModel.addNode('tool_tip', {
            capacitanceJPerK: 12.0, // Carbide cutting tip thermal mass (~0.05 kg * 240 J/kgK)
            temperatureC: tempsC?.tool_tip ?? this.ambientTempC,
            ambientK: ambK,
            ambientConductanceWPerK: 0.85 * coolantFactor,
        });
        this.thermalModel.addNode('spindle', {
            capacitanceJPerK: 1400.0,
            temperatureC: tempsC?.spindle ?? this.ambientTempC,
            ambientK: ambK,
            ambientConductanceWPerK: 12.0,
        });
        this.thermalModel.addConductance('tool_tip', 'spindle', 1.6);
        this.thermalModel.addConductance('tool_tip', 'workpiece', 0.45);
    }

    _zIdx(ix, iy) { return iy * this.nx + ix; }
    _xIdx(iy, iz) { return iz * this.ny + iy; }
    _yIdx(ix, iz) { return iz * this.nx + ix; }

    /** Exact remaining solid volume (mm³) integrated from Z-dexels. */
    queryRemainingVolumeMm3() {
        let sumLen = 0;
        for (let i = 0; i < this.zDexels.length; i++) {
            const segs = this.zDexels[i];
            for (let s = 0; s < segs.length; s++) {
                sumLen += segs[s].hi - segs[s].lo;
            }
        }
        return sumLen * this.cellAreaXYMm2;
    }

    /** Multi-directional tri-dexel volume cross-check across Z, X, and Y dexel fields. */
    queryTriDexelVolumesMm3() {
        const zMm3 = this.queryRemainingVolumeMm3();
        let sumX = 0;
        for (let i = 0; i < this.xDexels.length; i++) {
            const segs = this.xDexels[i];
            for (let s = 0; s < segs.length; s++) sumX += segs[s].hi - segs[s].lo;
        }
        let sumY = 0;
        for (let i = 0; i < this.yDexels.length; i++) {
            const segs = this.yDexels[i];
            for (let s = 0; s < segs.length; s++) sumY += segs[s].hi - segs[s].lo;
        }
        const xMm3 = sumX * this.cellAreaYZMm2;
        const yMm3 = sumY * this.cellAreaXZMm2;
        const meanMm3 = (zMm3 + xMm3 + yMm3) / 3;
        const maxDiff = Math.max(Math.abs(zMm3 - xMm3), Math.abs(zMm3 - yMm3), Math.abs(xMm3 - yMm3));
        return {
            zMm3,
            xMm3,
            yMm3,
            meanMm3,
            discrepancyPct: meanMm3 > 1e-6 ? (maxDiff / meanMm3) * 100 : 0,
        };
    }

    /** Query remaining mass in kg from remaining stock volume and material density. */
    queryRemainingMassKg() {
        return this.queryRemainingVolumeMm3() * 1e-9 * this.materialSpec.densityKgPerM3;
    }

    /** Query solid Z intervals at workpiece-local (xMm, yMm). */
    queryZIntervalsAt(xMm, yMm) {
        const ix = Math.floor(xMm / this.dxMm);
        const iy = Math.floor(yMm / this.dyMm);
        if (ix < 0 || ix >= this.nx || iy < 0 || iy >= this.ny) return [];
        return this.zDexels[this._zIdx(ix, iy)].map(s => ({ ...s }));
    }

    /** Query highest solid Z coordinate at (xMm, yMm), or null if through-hole/empty. */
    queryTopZAt(xMm, yMm) {
        const segs = this.queryZIntervalsAt(xMm, yMm);
        if (segs.length === 0) return null;
        return segs[segs.length - 1].hi;
    }

    /**
     * Reclamp workpiece into a new setup datum frame, preserving complete setup & operation history.
     * Programmed toolpath coordinates are transformed by `(datumOffsetMm, datumRotDeg)` into
     * workpiece-local coordinates.
     */
    reclamp({
        setupId,
        datumOffsetMm = [0, 0, 0],
        datumRotDeg = [0, 0, 0],
        fixtureKeepOutBoxesMm = null,
        note = '',
    } = {}) {
        if (!setupId || typeof setupId !== 'string') {
            throw new Error('reclamp requires a non-empty string setupId');
        }
        this.activeSetup = {
            setupId,
            datumOffsetMm: [
                Number(datumOffsetMm[0] ?? 0),
                Number(datumOffsetMm[1] ?? 0),
                Number(datumOffsetMm[2] ?? 0),
            ],
            datumRotDeg: [
                Number(datumRotDeg[0] ?? 0),
                Number(datumRotDeg[1] ?? 0),
                Number(datumRotDeg[2] ?? 0),
            ],
            note,
            startTimeS: this.simTimeS,
        };
        if (Array.isArray(fixtureKeepOutBoxesMm)) {
            this.fixtureKeepOutBoxesMm = deepClone(fixtureKeepOutBoxesMm);
        }
        this.setupHistory.push(deepClone(this.activeSetup));
        return deepClone(this.activeSetup);
    }

    /**
     * Check non-cutting shank interference, tool holder crash, and fixture keep-out collisions
     * at workpiece-local tool tip position `posMm = [tx, ty, zTip]`.
     */
    _checkToolCollisionsAt(posMm, tool, opId) {
        const [tx, ty, zTip] = posMm;
        const fluteTopZ = zTip + tool.fluteLengthMm;
        const shankTopZ = fluteTopZ + tool.shankLengthMm;
        const holderTopZ = Math.max(shankTopZ + 1, zTip + tool.gaugeLengthMm);
        const stepFaults = [];

        // 1. Check stock interference against non-cutting shank & tool holder
        const maxCheckR = Math.max(tool.shankRadiusMm, tool.holderRadiusMm);
        const ix0 = Math.max(0, Math.floor((tx - maxCheckR) / this.dxMm));
        const ix1 = Math.min(this.nx - 1, Math.floor((tx + maxCheckR) / this.dxMm));
        const iy0 = Math.max(0, Math.floor((ty - maxCheckR) / this.dyMm));
        const iy1 = Math.min(this.ny - 1, Math.floor((ty + maxCheckR) / this.dyMm));

        let shankOverlapVol = 0;
        let holderOverlapVol = 0;
        const shankR2 = tool.shankRadiusMm * tool.shankRadiusMm;
        const holderR2 = tool.holderRadiusMm * tool.holderRadiusMm;

        for (let iy = iy0; iy <= iy1; iy++) {
            const cy = (iy + 0.5) * this.dyMm;
            const dy = cy - ty;
            const dy2 = dy * dy;
            for (let ix = ix0; ix <= ix1; ix++) {
                const cx = (ix + 0.5) * this.dxMm;
                const dx = cx - tx;
                const r2 = dx * dx + dy2;
                if (r2 > holderR2 && r2 > shankR2) continue;

                const segs = this.zDexels[this._zIdx(ix, iy)];
                for (let s = 0; s < segs.length; s++) {
                    const seg = segs[s];
                    if (r2 <= shankR2) {
                        const ov = Math.min(seg.hi, shankTopZ) - Math.max(seg.lo, fluteTopZ + 1e-4);
                        if (ov > 1e-3) shankOverlapVol += ov * this.cellAreaXYMm2;
                    }
                    if (r2 <= holderR2) {
                        const ov = Math.min(seg.hi, holderTopZ) - Math.max(seg.lo, shankTopZ + 1e-4);
                        if (ov > 1e-3) holderOverlapVol += ov * this.cellAreaXYMm2;
                    }
                }
            }
        }

        if (shankOverlapVol > 1e-3) {
            stepFaults.push({
                code: 'shank_interference',
                severity: 'error',
                fatal: false,
                toolZone: 'shank',
                penetrationVolumeMm3: shankOverlapVol,
                positionMm: [...posMm],
                opId,
                setupId: this.activeSetup.setupId,
            });
        }
        if (holderOverlapVol > 1e-3) {
            stepFaults.push({
                code: 'holder_crash',
                severity: 'fatal',
                fatal: true,
                toolZone: 'holder',
                penetrationVolumeMm3: holderOverlapVol,
                positionMm: [...posMm],
                opId,
                setupId: this.activeSetup.setupId,
            });
        }

        // 2. Check all tool zones against fixture / vise keep-out boxes
        const zones = [
            { zone: 'flute', zMin: zTip, zMax: fluteTopZ, radius: tool.toolRadiusMm },
            { zone: 'shank', zMin: fluteTopZ, zMax: shankTopZ, radius: tool.shankRadiusMm },
            { zone: 'holder', zMin: shankTopZ, zMax: holderTopZ, radius: tool.holderRadiusMm },
        ];
        for (let b = 0; b < this.fixtureKeepOutBoxesMm.length; b++) {
            const box = this.fixtureKeepOutBoxesMm[b];
            for (let zi = 0; zi < zones.length; zi++) {
                const zc = zones[zi];
                const clr = cylinderAabbClearanceMm(tx, ty, zc.zMin, zc.zMax, zc.radius, box);
                if (clr < -1e-4) {
                    stepFaults.push({
                        code: 'fixture_collision',
                        severity: 'fatal',
                        fatal: true,
                        fixtureId: box.id ?? `fixture_${b}`,
                        toolZone: zc.zone,
                        penetrationMm: -clr,
                        positionMm: [...posMm],
                        opId,
                        setupId: this.activeSetup.setupId,
                    });
                }
            }
        }

        return stepFaults;
    }

    /**
     * Stamp cutting flute envelope at workpiece-local position `posMm = [tx, ty, zTip]`
     * into Z, X, and Y dexels simultaneously.
     */
    _stampToolFlutesAt(posMm, tool, opId) {
        const [tx, ty, zTip] = posMm;
        const R = tool.toolRadiusMm;
        const setupId = this.activeSetup.setupId;

        // 1. Z-dexel subtraction (exact continuous Z, authoritative volume accounting)
        const ix0 = Math.max(0, Math.floor((tx - R) / this.dxMm));
        const ix1 = Math.min(this.nx - 1, Math.floor((tx + R) / this.dxMm));
        const iy0 = Math.max(0, Math.floor((ty - R) / this.dyMm));
        const iy1 = Math.min(this.ny - 1, Math.floor((ty + R) / this.dyMm));

        let removedLenZ = 0;
        let minCutZ = Infinity;
        let maxCutZ = -Infinity;
        let cutColumns = 0;

        for (let iy = iy0; iy <= iy1; iy++) {
            const cy = (iy + 0.5) * this.dyMm;
            const dy = cy - ty;
            for (let ix = ix0; ix <= ix1; ix++) {
                const cx = (ix + 0.5) * this.dxMm;
                const dx = cx - tx;
                const distR = Math.hypot(dx, dy);
                const zRange = toolFluteZRange(tool, distR, zTip);
                if (!zRange) continue;

                const idx = this._zIdx(ix, iy);
                const res = subtractDexelInterval(this.zDexels[idx], zRange[0], zRange[1], opId, setupId);
                if (res.removedLen > 0) {
                    this.zDexels[idx] = res.intervals;
                    removedLenZ += res.removedLen;
                    cutColumns++;
                    if (res.minCut < minCutZ) minCutZ = res.minCut;
                    if (res.maxCut > maxCutZ) maxCutZ = res.maxCut;
                }
            }
        }

        // 2. X-dexel & Y-dexel subtraction (multi-directional side-wall & undercut fidelity)
        const iz0 = Math.max(0, Math.floor(zTip / this.dzMm));
        const iz1 = Math.min(this.nz - 1, Math.floor((zTip + tool.fluteLengthMm) / this.dzMm));

        for (let iz = iz0; iz <= iz1; iz++) {
            const cz = (iz + 0.5) * this.dzMm;
            const rEff = toolEffectiveRadiusAtZ(tool, cz, zTip);
            if (rEff <= EPS) continue;
            const rEff2 = rEff * rEff;

            // X-dexels along (iy, iz)
            const yLo = Math.max(0, Math.floor((ty - rEff) / this.dyMm));
            const yHi = Math.min(this.ny - 1, Math.floor((ty + rEff) / this.dyMm));
            for (let iy = yLo; iy <= yHi; iy++) {
                const cy = (iy + 0.5) * this.dyMm;
                const dy = cy - ty;
                const rem = rEff2 - dy * dy;
                if (rem <= EPS) continue;
                const spanX = Math.sqrt(rem);
                const idx = this._xIdx(iy, iz);
                const res = subtractDexelInterval(this.xDexels[idx], tx - spanX, tx + spanX, opId, setupId);
                if (res.removedLen > 0) this.xDexels[idx] = res.intervals;
            }

            // Y-dexels along (ix, iz)
            const xLo = Math.max(0, Math.floor((tx - rEff) / this.dxMm));
            const xHi = Math.min(this.nx - 1, Math.floor((tx + rEff) / this.dxMm));
            for (let ix = xLo; ix <= xHi; ix++) {
                const cx = (ix + 0.5) * this.dxMm;
                const dx = cx - tx;
                const rem = rEff2 - dx * dx;
                if (rem <= EPS) continue;
                const spanY = Math.sqrt(rem);
                const idx = this._yIdx(ix, iz);
                const res = subtractDexelInterval(this.yDexels[idx], ty - spanY, ty + spanY, opId, setupId);
                if (res.removedLen > 0) this.yDexels[idx] = res.intervals;
            }
        }

        const removedVolumeMm3 = removedLenZ * this.cellAreaXYMm2;
        if (removedVolumeMm3 > 0) {
            this.remainingVolumeMm3 = Math.max(0, this.remainingVolumeMm3 - removedVolumeMm3);
            this.cumulativeRemovedVolumeMm3 += removedVolumeMm3;
        }

        return { removedVolumeMm3, minCutZ, maxCutZ, cutColumns };
    }

    /**
     * Execute a continuous time-integrated tool move from `fromMm` to `toMm` (programmed in active
     * setup coordinates) with live dexel subtraction, collision detection, Kienzle cutting mechanics,
     * wear progression, chip accounting, and thermal evolution.
     *
     * Supported operations: `'face' | 'profile' | 'slot' | 'pocket' | 'drill' | 'bore' | 'chamfer' | 'finish' | 't_slot'`.
     */
    stepToolMove({
        fromMm,
        toMm,
        feedMmMin = 600,
        rpm = 6000,
        tool: rawTool,
        opId = 'OP_CUT',
        operation = 'pocket',
        dtS = null,
        coolantOn = this.coolantOn,
        stopOnFatalCrash = false,
    } = {}) {
        if (!Array.isArray(fromMm) || !Array.isArray(toMm)) {
            throw new Error('stepToolMove requires fromMm and toMm [x, y, z] coordinates');
        }
        const tool = rawTool?.toolRadiusMm ? { ...rawTool } : createCuttingToolSpec(rawTool ?? {});
        // Sync persistent tool wear state on workpiece
        const priorWear = this.toolWearById[tool.id] ?? tool.flankWearMm ?? 0;
        tool.flankWearMm = Math.max(priorWear, tool.flankWearMm ?? 0);

        this.coolantOn = Boolean(coolantOn);

        // Apply active setup datum transform (enables real offset-defect testing!)
        const pStart = applyDatumTransform(fromMm, this.activeSetup.datumOffsetMm, this.activeSetup.datumRotDeg);
        const pEnd = applyDatumTransform(toMm, this.activeSetup.datumOffsetMm, this.activeSetup.datumRotDeg);

        const dx = pEnd[0] - pStart[0];
        const dy = pEnd[1] - pStart[1];
        const dz = pEnd[2] - pStart[2];
        const distMm = Math.hypot(dx, dy, dz);
        const distXYMm = Math.hypot(dx, dy);

        const feedMmS = Math.max(1e-6, Number(feedMmMin) / 60);
        const totalDurationS = distMm > EPS ? distMm / feedMmS : Math.max(1e-3, Number(dtS ?? 0.05));

        // Time-integration substepping: if caller omits dtS, pick a fine pitch-matched step
        const stepPitchMm = Math.min(this.dexelPitchMm * 0.35, tool.toolRadiusMm * 0.15, 0.35);
        const effDtS = (dtS !== null && dtS !== undefined && Number(dtS) > 0)
            ? Number(dtS)
            : Math.max(1e-4, stepPitchMm / feedMmS);

        const nSteps = distMm > EPS ? Math.max(1, Math.ceil(totalDurationS / effDtS)) : 1;
        const subDtS = totalDurationS / nSteps;
        const subDistMm = distMm / nSteps;
        const subDistXYMm = distXYMm / nSteps;
        const subDzMm = Math.abs(dz) / nSteps;

        const mat = this.materialSpec;
        const R = tool.toolRadiusMm;
        const D = 2 * R;
        const omegaRadS = (TAU * Math.abs(rpm)) / 60;
        const cuttingSpeedMS = omegaRadS * (R * 1e-3); // m/s
        const cuttingSpeedMMin = cuttingSpeedMS * 60; // m/min

        let totalRemovedMm3 = 0;
        let totalChips = 0;
        let totalWearDeltaMm = 0;
        let maxCuttingForceN = 0;
        let maxTangentialForceN = 0;
        let maxRadialForceN = 0;
        let maxAxialForceN = 0;
        let maxSpindleTorqueNm = 0;
        let maxSpindlePowerW = 0;
        let sumCuttingForceN = 0;
        let sumSpindlePowerW = 0;
        let engagedSteps = 0;
        let reEntryCount = 0;
        let maxAeMm = 0;
        let maxApMm = 0;
        let peakToothFreqHz = 0;
        const moveFaults = [];
        const faultKeys = new Set();

        const recordFaults = (list) => {
            for (const f of list) {
                const key = `${f.code}|${f.toolZone ?? ''}|${f.fixtureId ?? ''}`;
                if (!faultKeys.has(key)) {
                    faultKeys.add(key);
                    moveFaults.push(f);
                    this.faults.push(f);
                }
            }
        };

        // Stamp start point k=0 (captures initial plunge/entry contact if moving from inside stock)
        const startFaults = this._checkToolCollisionsAt(pStart, tool, opId);
        recordFaults(startFaults);
        let pendingStartCut = this._stampToolFlutesAt(pStart, tool, opId);

        let abortedByCrash = stopOnFatalCrash && startFaults.some(f => f.fatal);

        for (let k = 1; k <= nSteps && !abortedByCrash; k++) {
            const u = k / nSteps;
            const pos = [pStart[0] + dx * u, pStart[1] + dy * u, pStart[2] + dz * u];

            const colFaults = this._checkToolCollisionsAt(pos, tool, opId);
            recordFaults(colFaults);
            if (stopOnFatalCrash && colFaults.some(f => f.fatal)) {
                abortedByCrash = true;
                break;
            }

            const cut = this._stampToolFlutesAt(pos, tool, opId);
            let stepVolMm3 = cut.removedVolumeMm3;
            let stepMinZ = cut.minCutZ;
            let stepMaxZ = cut.maxCutZ;
            if (k === 1 && pendingStartCut.removedVolumeMm3 > 0) {
                stepVolMm3 += pendingStartCut.removedVolumeMm3;
                stepMinZ = Math.min(stepMinZ, pendingStartCut.minCutZ);
                stepMaxZ = Math.max(stepMaxZ, pendingStartCut.maxCutZ);
                pendingStartCut = { removedVolumeMm3: 0, minCutZ: Infinity, maxCutZ: -Infinity };
            }

            let stepForceN = 0;
            let stepFt = 0;
            let stepFr = 0;
            let stepFa = 0;
            let stepTorqueNm = 0;
            let stepPowerW = 0;
            let stepToothFreqHz = 0;
            let stepChips = 0;
            let stepHeatWorkW = 0;
            let stepHeatToolW = 0;

            if (stepVolMm3 > 1e-12 && Math.abs(rpm) > EPS) {
                engagedSteps++;
                const isReEntry = !this.wasEngaged;
                if (isReEntry) reEntryCount++;
                this.wasEngaged = true;

                const apMm = clamp(stepMaxZ - stepMinZ, 1e-3, tool.fluteLengthMm);
                let aeMm;
                if (subDistXYMm > 1e-5) {
                    aeMm = clamp(stepVolMm3 / Math.max(1e-6, apMm * subDistXYMm), 1e-3, D);
                } else {
                    const crossArea = stepVolMm3 / Math.max(1e-6, subDzMm > 1e-5 ? subDzMm : apMm);
                    aeMm = clamp(2 * Math.sqrt(crossArea / Math.PI), 1e-3, D);
                }
                if (apMm > maxApMm) maxApMm = apMm;
                if (aeMm > maxAeMm) maxAeMm = aeMm;

                const mrrMm3PerS = stepVolMm3 / subDtS;
                const fzMm = feedMmMin / Math.max(1, tool.fluteCount * Math.abs(rpm));
                const phiE = Math.acos(clamp(1 - (2 * aeMm) / D, -1, 1));
                const isAxialPlunge = subDistXYMm < 1e-5 || tool.type === 'drill' || operation === 'drill';

                const hmMm = isAxialPlunge
                    ? Math.max(0.005, fzMm * Math.sin(clamp((tool.pointAngleDeg ?? 118) * 0.5, 15, 85) * DEG_TO_RAD))
                    : Math.max(0.005, (fzMm * aeMm) / Math.max(0.05 * R, R * phiE));

                const wearGain = 1.0 + 2.5 * tool.flankWearMm;
                const reEntryGain = isReEntry ? 1.25 : 1.0;

                // Kienzle specific cutting pressure kc (MPa = N/mm²)
                const kcMPa = mat.kc11 * Math.pow(hmMm, -mat.mc) * wearGain * reEntryGain;

                // Energy-consistent cutting power & tangential cutting force:
                // P_c [W] = kc [N/mm²] * MRR [mm³/s] * 1e-3 [m/mm]
                stepPowerW = kcMPa * mrrMm3PerS * 1e-3;
                stepFt = cuttingSpeedMS > 1e-6 ? stepPowerW / cuttingSpeedMS : 0;
                stepFr = mat.kRadialRatio * stepFt;
                const helixFactor = Math.tan(clamp(tool.helixDeg ?? 35, 0, 60) * DEG_TO_RAD);
                stepFa = (isAxialPlunge ? 0.65 : mat.kAxialRatio * (0.5 + 0.7 * helixFactor)) * stepFt;
                stepForceN = Math.hypot(stepFt, stepFr, stepFa);
                stepTorqueNm = stepFt * (R * 1e-3);
                stepToothFreqHz = (tool.fluteCount * Math.abs(rpm)) / 60;

                // Spindle overload / stall check
                if (stepPowerW > this.spindlePeakPowerW || stepTorqueNm > this.spindleRatedTorqueNm * 1.4) {
                    recordFaults([{
                        code: 'spindle_overload',
                        severity: 'fatal',
                        fatal: true,
                        spindlePowerW: stepPowerW,
                        spindlePeakPowerW: this.spindlePeakPowerW,
                        spindleTorqueNm: stepTorqueNm,
                        positionMm: pos,
                        opId,
                        setupId: this.activeSetup.setupId,
                    }]);
                }

                // Chip count: one discrete chip per active flute engagement cycle
                stepChips = Math.max(1, Math.round(stepToothFreqHz * subDtS));

                // Taylor flank wear progression (mm/s during active cutting)
                const coolantLifeFactor = this.coolantOn ? 1.45 : 1.0;
                const tLifeMin = Math.max(
                    0.5,
                    Math.pow(mat.taylorC / Math.max(5.0, cuttingSpeedMMin), 1 / mat.taylorN) * coolantLifeFactor,
                );
                const engDuty = clamp(phiE / Math.PI, 0.1, 1.0);
                const wearInc = (tool.maxFlankWearMm / (tLifeMin * 60)) * subDtS * engDuty;
                tool.flankWearMm += wearInc;
                totalWearDeltaMm += wearInc;

                // Thermal heat partition (higher wear shifts more frictional heat into tool & workpiece)
                const wearHeatShift = Math.min(0.20, 0.4 * tool.flankWearMm);
                stepHeatWorkW = stepPowerW * (0.15 + 0.5 * wearHeatShift);
                stepHeatToolW = stepPowerW * (0.10 + 0.5 * wearHeatShift);

                if (stepForceN > maxCuttingForceN) maxCuttingForceN = stepForceN;
                if (stepFt > maxTangentialForceN) maxTangentialForceN = stepFt;
                if (stepFr > maxRadialForceN) maxRadialForceN = stepFr;
                if (stepFa > maxAxialForceN) maxAxialForceN = stepFa;
                if (stepTorqueNm > maxSpindleTorqueNm) maxSpindleTorqueNm = stepTorqueNm;
                if (stepPowerW > maxSpindlePowerW) maxSpindlePowerW = stepPowerW;
                if (stepToothFreqHz > peakToothFreqHz) peakToothFreqHz = stepToothFreqHz;
                sumCuttingForceN += stepForceN;
                sumSpindlePowerW += stepPowerW;
            } else {
                // Strictly in air: zero cutting load, zero fresh chips, reset engagement for re-entry detection
                this.wasEngaged = false;
            }

            totalRemovedMm3 += stepVolMm3;
            totalChips += stepChips;

            // Update thermal model (even in air so cooling progresses physically)
            const wpNode = this.thermalModel.nodes.get('workpiece');
            if (wpNode) {
                const curMassKg = Math.max(1e-4, this.remainingVolumeMm3 * 1e-9 * mat.densityKgPerM3);
                wpNode.capacitanceJPerK = Math.max(5.0, curMassKg * mat.specificHeatJPerKgK);
            }
            this.thermalModel.setPower('workpiece', stepHeatWorkW);
            this.thermalModel.setPower('tool_tip', stepHeatToolW);
            this.thermalModel.setPower('spindle', stepPowerW * 0.06);
            this.thermalModel.step(subDtS);
            this.simTimeS += subDtS;
        }

        // Persist updated wear back on both tool object and workpiece tool tracker
        this.toolWearById[tool.id] = tool.flankWearMm;
        if (rawTool && typeof rawTool === 'object') {
            rawTool.flankWearMm = tool.flankWearMm;
        }
        this.totalChipsGenerated += totalChips;

        const isAirCut = totalRemovedMm3 <= 1e-12;
        const meanCuttingForceN = engagedSteps > 0 ? sumCuttingForceN / engagedSteps : 0;
        const meanSpindlePowerW = engagedSteps > 0 ? sumSpindlePowerW / engagedSteps : 0;
        const mrrMm3PerS = isAirCut ? 0 : totalRemovedMm3 / totalDurationS;

        // Direction unit vector for 3D vibration excitation vector
        const invD = distMm > EPS ? 1 / distMm : 0;
        const dir = distMm > EPS ? [dx * invD, dy * invD, dz * invD] : [0, 0, -1];
        const forceVectorN = isAirCut
            ? [0, 0, 0]
            : [-dir[0] * maxTangentialForceN, -dir[1] * maxRadialForceN, maxAxialForceN];

        const result = {
            opId,
            operation,
            setupId: this.activeSetup.setupId,
            toolId: tool.id,
            inAir: isAirCut,
            durationS: totalDurationS,
            nSteps,
            dtS: subDtS,
            distanceMm: distMm,
            fromWorkMm: pStart,
            toWorkMm: pEnd,
            removedVolumeMm3: isAirCut ? 0 : totalRemovedMm3,
            removedMassKg: isAirCut ? 0 : totalRemovedMm3 * 1e-9 * mat.densityKgPerM3,
            remainingVolumeMm3: this.queryRemainingVolumeMm3(),
            mrrMm3PerS,
            aeMm: isAirCut ? 0 : maxAeMm,
            apMm: isAirCut ? 0 : maxApMm,
            cuttingForceN: isAirCut ? 0 : maxCuttingForceN,
            meanCuttingForceN: isAirCut ? 0 : meanCuttingForceN,
            tangentialForceN: isAirCut ? 0 : maxTangentialForceN,
            radialForceN: isAirCut ? 0 : maxRadialForceN,
            axialForceN: isAirCut ? 0 : maxAxialForceN,
            spindleTorqueNm: isAirCut ? 0 : maxSpindleTorqueNm,
            spindleLoadPowerW: isAirCut ? 0 : maxSpindlePowerW,
            meanSpindleLoadPowerW: isAirCut ? 0 : meanSpindlePowerW,
            spindleFreqHz: Math.abs(rpm) / 60,
            toothPassingFreqHz: isAirCut ? 0 : peakToothFreqHz,
            harmonicsHz: isAirCut ? [] : [peakToothFreqHz, peakToothFreqHz * 2, peakToothFreqHz * 3],
            chipsGenerated: isAirCut ? 0 : totalChips,
            chipVolumeMm3: isAirCut ? 0 : totalRemovedMm3,
            wearIncrementMm: isAirCut ? 0 : totalWearDeltaMm,
            flankWearMm: tool.flankWearMm,
            reEntryEvents: reEntryCount,
            temperaturesC: {
                workpiece: this.thermalModel.temperatureC('workpiece'),
                toolTip: this.thermalModel.temperatureC('tool_tip'),
                spindle: this.thermalModel.temperatureC('spindle'),
            },
            vibrationExcitation: {
                active: !isAirCut,
                forceVectorN,
                forceMagnitudeN: isAirCut ? 0 : maxCuttingForceN,
                dynamicAmplitudeN: isAirCut ? 0 : 0.35 * maxTangentialForceN,
                toothPassingFreqHz: isAirCut ? 0 : peakToothFreqHz,
                impulseNs: isAirCut ? 0 : (0.35 * maxTangentialForceN) / Math.max(20, peakToothFreqHz),
                durationS: isAirCut ? 0 : 0.25 / Math.max(20, peakToothFreqHz),
            },
            faults: moveFaults,
            abortedByCrash,
        };

        this.operationLog.push({
            opId,
            operation,
            setupId: this.activeSetup.setupId,
            toolId: tool.id,
            fromMm: [...fromMm],
            toMm: [...toMm],
            removedVolumeMm3: result.removedVolumeMm3,
            cuttingForceN: result.cuttingForceN,
            spindleLoadPowerW: result.spindleLoadPowerW,
            chipsGenerated: result.chipsGenerated,
            faultCount: moveFaults.length,
            timeS: this.simTimeS,
        });

        return result;
    }

    /**
     * Extract a 2D cross-section profile of the current evolving stock perpendicular to `axis`
     * (`'x'`, `'y'`, or `'z'`) at coordinate `coordMm`.
     */
    sectionSlice(axis = 'y', coordMm = null) {
        const ax = String(axis).toLowerCase();
        if (ax === 'y') {
            const y = coordMm ?? this.sizeYMm * 0.5;
            const iy = clamp(Math.floor(y / this.dyMm), 0, this.ny - 1);
            const samples = [];
            for (let ix = 0; ix < this.nx; ix++) {
                const segs = this.zDexels[this._zIdx(ix, iy)];
                samples.push({
                    coordMm: (ix + 0.5) * this.dxMm,
                    intervals: segs.map(s => ({ ...s })),
                    topZMm: segs.length > 0 ? segs[segs.length - 1].hi : null,
                    bottomZMm: segs.length > 0 ? segs[0].lo : null,
                    hasUndercut: segs.length > 1,
                });
            }
            return { axis: 'y', planeCoordMm: (iy + 0.5) * this.dyMm, profileAxis: 'x', depthAxis: 'z', samples };
        }
        if (ax === 'x') {
            const x = coordMm ?? this.sizeXMm * 0.5;
            const ix = clamp(Math.floor(x / this.dxMm), 0, this.nx - 1);
            const samples = [];
            for (let iy = 0; iy < this.ny; iy++) {
                const segs = this.zDexels[this._zIdx(ix, iy)];
                samples.push({
                    coordMm: (iy + 0.5) * this.dyMm,
                    intervals: segs.map(s => ({ ...s })),
                    topZMm: segs.length > 0 ? segs[segs.length - 1].hi : null,
                    bottomZMm: segs.length > 0 ? segs[0].lo : null,
                    hasUndercut: segs.length > 1,
                });
            }
            return { axis: 'x', planeCoordMm: (ix + 0.5) * this.dxMm, profileAxis: 'y', depthAxis: 'z', samples };
        }
        if (ax === 'z') {
            const z = coordMm ?? this.sizeZMm * 0.5;
            const iz = clamp(Math.floor(z / this.dzMm), 0, this.nz - 1);
            const rows = [];
            for (let iy = 0; iy < this.ny; iy++) {
                const segs = this.xDexels[this._xIdx(iy, iz)];
                rows.push({
                    yMm: (iy + 0.5) * this.dyMm,
                    xIntervals: segs.map(s => ({ ...s })),
                });
            }
            return { axis: 'z', planeCoordMm: (iz + 0.5) * this.dzMm, rows };
        }
        throw new Error(`Unsupported sectionSlice axis "${axis}". Use 'x', 'y', or 'z'.`);
    }

    /**
     * 3D 6-connected component analysis over all Z-dexel solid intervals to detect severed offcuts
     * / detached material fragments.
     */
    detectDetachedFragments({ clampBaseZMm = 0.5 } = {}) {
        // Assign node IDs to every interval in zDexels
        const nodes = [];
        const cellNodes = new Array(this.nx * this.ny);
        for (let iy = 0; iy < this.ny; iy++) {
            for (let ix = 0; ix < this.nx; ix++) {
                const cIdx = this._zIdx(ix, iy);
                const segs = this.zDexels[cIdx];
                const ids = [];
                for (let s = 0; s < segs.length; s++) {
                    const seg = segs[s];
                    if (seg.hi - seg.lo <= EPS) continue;
                    const id = nodes.length;
                    nodes.push({ ix, iy, lo: seg.lo, hi: seg.hi, vol: (seg.hi - seg.lo) * this.cellAreaXYMm2 });
                    ids.push(id);
                }
                cellNodes[cIdx] = ids;
            }
        }

        const n = nodes.length;
        if (n === 0) {
            return { componentCount: 0, mainBodyVolumeMm3: 0, detachedFragments: [] };
        }

        const visited = new Uint8Array(n);
        const components = [];
        const queue = new Int32Array(n);

        for (let start = 0; start < n; start++) {
            if (visited[start]) continue;
            visited[start] = 1;
            let qHead = 0, qTail = 0;
            queue[qTail++] = start;

            let vol = 0, wx = 0, wy = 0, wz = 0, cellCount = 0;
            let minX = Infinity, minY = Infinity, minZ = Infinity;
            let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
            let touchesBase = false;

            while (qHead < qTail) {
                const u = queue[qHead++];
                const nd = nodes[u];
                const cx = (nd.ix + 0.5) * this.dxMm;
                const cy = (nd.iy + 0.5) * this.dyMm;
                const cz = 0.5 * (nd.lo + nd.hi);

                vol += nd.vol;
                wx += cx * nd.vol;
                wy += cy * nd.vol;
                wz += cz * nd.vol;
                cellCount++;
                if (nd.ix * this.dxMm < minX) minX = nd.ix * this.dxMm;
                if ((nd.ix + 1) * this.dxMm > maxX) maxX = (nd.ix + 1) * this.dxMm;
                if (nd.iy * this.dyMm < minY) minY = nd.iy * this.dyMm;
                if ((nd.iy + 1) * this.dyMm > maxY) maxY = (nd.iy + 1) * this.dyMm;
                if (nd.lo < minZ) minZ = nd.lo;
                if (nd.hi > maxZ) maxZ = nd.hi;
                if (nd.lo <= clampBaseZMm + EPS) touchesBase = true;

                // Check 4-neighbors in XY with overlapping Z intervals
                const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
                for (let d = 0; d < 4; d++) {
                    const nx2 = nd.ix + dirs[d][0];
                    const ny2 = nd.iy + dirs[d][1];
                    if (nx2 < 0 || nx2 >= this.nx || ny2 < 0 || ny2 >= this.ny) continue;
                    const nbIds = cellNodes[this._zIdx(nx2, ny2)];
                    for (let k = 0; k < nbIds.length; k++) {
                        const v = nbIds[k];
                        if (visited[v]) continue;
                        const nb = nodes[v];
                        if (Math.max(nd.lo, nb.lo) < Math.min(nd.hi, nb.hi) - EPS) {
                            visited[v] = 1;
                            queue[qTail++] = v;
                        }
                    }
                }
            }

            components.push({
                volumeMm3: vol,
                centroidMm: [wx / vol, wy / vol, wz / vol],
                bboxMm: { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
                cellCount,
                touchesBase,
            });
        }

        // Largest component is primary anchored stock; any additional disconnected body is a detached offcut
        components.sort((a, b) => b.volumeMm3 - a.volumeMm3);
        const mainBody = components[0];
        const detachedFragments = components.slice(1).map((c, idx) => ({
            id: `offcut_${idx + 1}`,
            ...c,
        }));

        return {
            componentCount: components.length,
            mainBodyVolumeMm3: mainBody.volumeMm3,
            detachedFragments,
        };
    }

    /**
     * Extract a watertight triangulated surface mesh directly from the LIVE evolving dexel state.
     * NEVER swaps in a nominal/final CAD model!
     *
     * Supports `lod: 'fine' | 'medium' | 'coarse'` where coarser LODs preserve machined pockets,
     * through-holes, slots, and gouges (never healing over cut depressions!).
     *
     * Output `{ positions: Float32Array, normals: Float32Array, ... }` plugs directly into
     * `computeMeshMassProperties(mesh, density)` and CommandAGI renderers.
     */
    extractStockMesh({ lod = 'fine', units = 'm' } = {}) {
        const stride = lod === 'coarse' ? 2 : (lod === 'medium' ? 2 : 1);
        const scale = units === 'mm' ? 1.0 : 1e-3;

        const gNx = Math.ceil(this.nx / stride);
        const gNy = Math.ceil(this.ny / stride);
        const grid = new Array(gNx * gNy);

        if (stride === 1) {
            for (let i = 0; i < this.zDexels.length; i++) grid[i] = this.zDexels[i];
        } else {
            // Cut-preserving downsampling: machined depressions, gouges, and through-holes are NEVER healed!
            for (let gy = 0; gy < gNy; gy++) {
                const yStart = gy * stride;
                const yEnd = Math.min(this.ny, yStart + stride);
                for (let gx = 0; gx < gNx; gx++) {
                    const xStart = gx * stride;
                    const xEnd = Math.min(this.nx, xStart + stride);

                    let emptyCount = 0;
                    let totalCount = 0;
                    let minHi = Infinity;
                    let maxLo = -Infinity;
                    let bestHiOp = 'stock_raw';
                    let bestHiSetup = 'raw';
                    let bestLoOp = 'stock_raw';
                    let bestLoSetup = 'raw';
                    let multiIntervalSegs = null;

                    for (let iy = yStart; iy < yEnd; iy++) {
                        for (let ix = xStart; ix < xEnd; ix++) {
                            totalCount++;
                            const segs = this.zDexels[this._zIdx(ix, iy)];
                            if (segs.length === 0) {
                                emptyCount++;
                                continue;
                            }
                            if (segs.length > 1 && !multiIntervalSegs) {
                                multiIntervalSegs = segs;
                            }
                            const top = segs[segs.length - 1];
                            const bot = segs[0];
                            if (top.hi < minHi) {
                                minHi = top.hi;
                                bestHiOp = top.hiOpId;
                                bestHiSetup = top.hiSetupId;
                            }
                            if (bot.lo > maxLo) {
                                maxLo = bot.lo;
                                bestLoOp = bot.loOpId;
                                bestLoSetup = bot.loSetupId;
                            }
                        }
                    }

                    // If at least half the sub-cells are through-cut empty, keep hole open
                    if (emptyCount * 2 >= totalCount || !Number.isFinite(minHi)) {
                        grid[gy * gNx + gx] = [];
                    } else if (multiIntervalSegs) {
                        grid[gy * gNx + gx] = multiIntervalSegs;
                    } else if (minHi > maxLo + EPS) {
                        grid[gy * gNx + gx] = [{
                            lo: maxLo,
                            hi: minHi,
                            loOpId: bestLoOp,
                            hiOpId: bestHiOp,
                            loSetupId: bestLoSetup,
                            hiSetupId: bestHiSetup,
                        }];
                    } else {
                        grid[gy * gNx + gx] = [];
                    }
                }
            }
        }

        const pos = [];
        const nrm = [];
        const faceOpIds = [];
        const faceSetupIds = [];

        const tagQuad = (opId, setupId) => {
            faceOpIds.push(opId, opId);
            faceSetupIds.push(setupId, setupId);
        };

        const getCell = (gx, gy) => {
            if (gx < 0 || gx >= gNx || gy < 0 || gy >= gNy) return null;
            return grid[gy * gNx + gx];
        };

        for (let gy = 0; gy < gNy; gy++) {
            const y0 = (gy * stride * this.dyMm) * scale;
            const y1 = (Math.min(this.ny, (gy + 1) * stride) * this.dyMm) * scale;
            for (let gx = 0; gx < gNx; gx++) {
                const segs = grid[gy * gNx + gx];
                if (!segs || segs.length === 0) continue;
                const x0 = (gx * stride * this.dxMm) * scale;
                const x1 = (Math.min(this.nx, (gx + 1) * stride) * this.dxMm) * scale;

                const nbXm = getCell(gx - 1, gy);
                const nbXp = getCell(gx + 1, gy);
                const nbYm = getCell(gx, gy - 1);
                const nbYp = getCell(gx, gy + 1);

                for (let s = 0; s < segs.length; s++) {
                    const seg = segs[s];
                    if (seg.hi - seg.lo <= EPS) continue;
                    const z0 = seg.lo * scale;
                    const z1 = seg.hi * scale;

                    // Top (+Z)
                    pushQuad(pos, nrm, [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1]);
                    tagQuad(seg.hiOpId, seg.hiSetupId);

                    // Bottom (-Z)
                    pushQuad(pos, nrm, [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [0, 0, -1]);
                    tagQuad(seg.loOpId, seg.loSetupId);

                    // -X wall
                    for (const [a, b] of intervalDifference(seg.lo, seg.hi, nbXm)) {
                        const za = a * scale, zb = b * scale;
                        pushQuad(pos, nrm, [x0, y1, za], [x0, y0, za], [x0, y0, zb], [x0, y1, zb], [-1, 0, 0]);
                        tagQuad(seg.hiOpId, seg.hiSetupId);
                    }
                    // +X wall
                    for (const [a, b] of intervalDifference(seg.lo, seg.hi, nbXp)) {
                        const za = a * scale, zb = b * scale;
                        pushQuad(pos, nrm, [x1, y0, za], [x1, y1, za], [x1, y1, zb], [x1, y0, zb], [1, 0, 0]);
                        tagQuad(seg.hiOpId, seg.hiSetupId);
                    }
                    // -Y wall
                    for (const [a, b] of intervalDifference(seg.lo, seg.hi, nbYm)) {
                        const za = a * scale, zb = b * scale;
                        pushQuad(pos, nrm, [x0, y0, za], [x1, y0, za], [x1, y0, zb], [x0, y0, zb], [0, -1, 0]);
                        tagQuad(seg.hiOpId, seg.hiSetupId);
                    }
                    // +Y wall
                    for (const [a, b] of intervalDifference(seg.lo, seg.hi, nbYp)) {
                        const za = a * scale, zb = b * scale;
                        pushQuad(pos, nrm, [x1, y1, za], [x0, y1, za], [x0, y1, zb], [x1, y1, zb], [0, 1, 0]);
                        tagQuad(seg.hiOpId, seg.hiSetupId);
                    }
                }
            }
        }

        const positions = new Float32Array(pos);
        const normals = new Float32Array(nrm);
        const massProps = units === 'm'
            ? computeMeshMassProperties({ positions, normals }, this.materialSpec.densityKgPerM3)
            : null;

        return {
            positions,
            normals,
            faceOpIds,
            faceSetupIds,
            triangleCount: positions.length / 9,
            units,
            lod,
            stride,
            massProperties: massProps,
        };
    }

    /** Deterministic JSON-safe snapshot of the entire evolving stock, provenance, thermal & wear state. */
    save() {
        const packDexels = (arr) => arr.map(segs =>
            segs.map(s => [s.lo, s.hi, s.loOpId, s.hiOpId, s.loSetupId, s.hiSetupId]),
        );
        return {
            version: 1,
            type: 'MachiningWorkpieceField',
            sizeMm: [this.sizeXMm, this.sizeYMm, this.sizeZMm],
            dexelPitchMm: this.dexelPitchMm,
            nx: this.nx,
            ny: this.ny,
            nz: this.nz,
            materialKey: this.materialKey,
            ambientTempC: this.ambientTempC,
            coolantOn: this.coolantOn,
            spindleRatedPowerW: this.spindleRatedPowerW,
            spindlePeakPowerW: this.spindlePeakPowerW,
            spindleRatedTorqueNm: this.spindleRatedTorqueNm,
            fixtureKeepOutBoxesMm: deepClone(this.fixtureKeepOutBoxesMm),
            activeSetup: deepClone(this.activeSetup),
            setupHistory: deepClone(this.setupHistory),
            initialVolumeMm3: this.initialVolumeMm3,
            remainingVolumeMm3: this.remainingVolumeMm3,
            cumulativeRemovedVolumeMm3: this.cumulativeRemovedVolumeMm3,
            totalChipsGenerated: this.totalChipsGenerated,
            simTimeS: this.simTimeS,
            wasEngaged: this.wasEngaged,
            toolWearById: { ...this.toolWearById },
            operationLog: deepClone(this.operationLog),
            faults: deepClone(this.faults),
            temperaturesC: {
                workpiece: this.thermalModel.temperatureC('workpiece'),
                tool_tip: this.thermalModel.temperatureC('tool_tip'),
                spindle: this.thermalModel.temperatureC('spindle'),
            },
            zDexels: packDexels(this.zDexels),
            xDexels: packDexels(this.xDexels),
            yDexels: packDexels(this.yDexels),
        };
    }

    /** Restore exact state in-place from a `.save()` snapshot. */
    load(snapshot) {
        if (!snapshot || snapshot.type !== 'MachiningWorkpieceField') {
            throw new Error('Invalid MachiningWorkpieceField snapshot');
        }
        const unpackDexels = (arr) => arr.map(segs =>
            segs.map(s => ({
                lo: s[0], hi: s[1], loOpId: s[2], hiOpId: s[3], loSetupId: s[4], hiSetupId: s[5],
            })),
        );
        this.sizeXMm = snapshot.sizeMm[0];
        this.sizeYMm = snapshot.sizeMm[1];
        this.sizeZMm = snapshot.sizeMm[2];
        this.dexelPitchMm = snapshot.dexelPitchMm;
        this.nx = snapshot.nx;
        this.ny = snapshot.ny;
        this.nz = snapshot.nz;
        this.dxMm = this.sizeXMm / this.nx;
        this.dyMm = this.sizeYMm / this.ny;
        this.dzMm = this.sizeZMm / this.nz;
        this.cellAreaXYMm2 = this.dxMm * this.dyMm;
        this.cellAreaYZMm2 = this.dyMm * this.dzMm;
        this.cellAreaXZMm2 = this.dxMm * this.dzMm;
        this.materialSpec = resolveMachiningMaterial(snapshot.materialKey);
        this.materialKey = this.materialSpec.key;
        this.ambientTempC = snapshot.ambientTempC;
        this.coolantOn = snapshot.coolantOn;
        this.spindleRatedPowerW = snapshot.spindleRatedPowerW;
        this.spindlePeakPowerW = snapshot.spindlePeakPowerW;
        this.spindleRatedTorqueNm = snapshot.spindleRatedTorqueNm;
        this.fixtureKeepOutBoxesMm = deepClone(snapshot.fixtureKeepOutBoxesMm ?? []);
        this.activeSetup = deepClone(snapshot.activeSetup);
        this.setupHistory = deepClone(snapshot.setupHistory ?? []);
        this.initialVolumeMm3 = snapshot.initialVolumeMm3;
        this.remainingVolumeMm3 = snapshot.remainingVolumeMm3;
        this.cumulativeRemovedVolumeMm3 = snapshot.cumulativeRemovedVolumeMm3;
        this.totalChipsGenerated = snapshot.totalChipsGenerated;
        this.simTimeS = snapshot.simTimeS;
        this.wasEngaged = Boolean(snapshot.wasEngaged);
        this.toolWearById = { ...(snapshot.toolWearById ?? {}) };
        this.operationLog = deepClone(snapshot.operationLog ?? []);
        this.faults = deepClone(snapshot.faults ?? []);
        this.zDexels = unpackDexels(snapshot.zDexels);
        this.xDexels = unpackDexels(snapshot.xDexels);
        this.yDexels = unpackDexels(snapshot.yDexels);
        this._initThermalModel(snapshot.temperaturesC);
        this.thermalModel.timeS = this.simTimeS;
        return this;
    }

    static load(snapshot) {
        const inst = new MachiningWorkpieceField({
            sizeMm: snapshot.sizeMm,
            dexelPitchMm: snapshot.dexelPitchMm,
            material: snapshot.materialKey,
        });
        return inst.load(snapshot);
    }
}

/**
 * Plug machining cutting load & tooth-passing excitation directly into CommandAGI's
 * `StructuralVibrationEngine` (`exciteStructure` + `stepStructures`).
 */
export function applyCuttingLoadToVibration(vibrationEngine, structureId, stepResult, dtS = null) {
    if (!vibrationEngine || !stepResult) return { excited: false, impulseNs: 0 };
    const dt = dtS ?? stepResult.durationS ?? 0.01;
    const exc = stepResult.vibrationExcitation;
    if (!exc || !exc.active || exc.impulseNs <= 0) {
        if (typeof vibrationEngine.stepStructures === 'function' && dt > 0) {
            vibrationEngine.stepStructures(dt);
        }
        return { excited: false, impulseNs: 0, toothPassingFreqHz: 0 };
    }
    if (typeof vibrationEngine.exciteStructure === 'function') {
        vibrationEngine.exciteStructure(structureId, exc.impulseNs, {
            direction: exc.forceVectorN,
            durationS: exc.durationS,
        });
    }
    if (typeof vibrationEngine.stepStructures === 'function' && dt > 0) {
        vibrationEngine.stepStructures(dt);
    }
    return {
        excited: true,
        impulseNs: exc.impulseNs,
        toothPassingFreqHz: exc.toothPassingFreqHz,
        forceMagnitudeN: exc.forceMagnitudeN,
    };
}

// ============================================================================
// 4. Metrology Inspection & Production Lot Accounting
// ============================================================================

/**
 * Inspect a machined workpiece directly against nominal feature intent.
 * Evaluates dimensional checks (pocket/slot bounds & depth, bore diameter & position, flatness),
 * residual uncut stock, gouges (overcut beyond tolerance), 2D/3D deviation map, section profiles,
 * and attributes every defect to the exact `opId` and `setupId` that created it.
 */
export function inspectMachinedPart(workpiece, nominalFeatures = [], options = {}) {
    const defaultTolMm = Number(options.tolerancesMm?.default ?? options.toleranceMm ?? 0.5);
    const defaultPosTolMm = Number(options.tolerancesMm?.position ?? defaultTolMm);
    const defaultDepthTolMm = Number(options.tolerancesMm?.depth ?? defaultTolMm);
    const defaultDiaTolMm = Number(options.tolerancesMm?.diameter ?? defaultTolMm);

    const nx = workpiece.nx;
    const ny = workpiece.ny;
    const dx = workpiece.dxMm;
    const dy = workpiece.dyMm;
    const stockTopZ = workpiece.sizeZMm;

    // 1. Build nominal reference top-Z surface across the workpiece grid
    const nominalZ = new Float64Array(nx * ny);
    const featureOwnerAtCell = new Array(nx * ny).fill(null);

    // Default top Z is stockTopZ unless a 'face' feature lowers it
    let baseTopZ = stockTopZ;
    for (const f of nominalFeatures) {
        if (f.type === 'face' && typeof f.targetZMm === 'number') {
            baseTopZ = Math.min(baseTopZ, f.targetZMm);
        }
    }
    nominalZ.fill(baseTopZ);

    const pointInRoundedRect = (x, y, f) => {
        if (x < f.minXMm - EPS || x > f.maxXMm + EPS || y < f.minYMm - EPS || y > f.maxYMm + EPS) return false;
        const r = Math.max(0, Number(f.cornerRadiusMm ?? 0));
        if (r <= EPS) return true;
        const ix0 = f.minXMm + r, ix1 = f.maxXMm - r;
        const iy0 = f.minYMm + r, iy1 = f.maxYMm - r;
        const cx = clamp(x, ix0, ix1);
        const cy = clamp(y, iy0, iy1);
        return Math.hypot(x - cx, y - cy) <= r + EPS;
    };

    for (let iy = 0; iy < ny; iy++) {
        const y = (iy + 0.5) * dy;
        for (let ix = 0; ix < nx; ix++) {
            const x = (ix + 0.5) * dx;
            const idx = iy * nx + ix;
            let zNom = baseTopZ;
            let owner = null;

            for (const f of nominalFeatures) {
                if (f.type === 'face') {
                    const inFace = (f.minXMm === undefined || x >= f.minXMm) &&
                        (f.maxXMm === undefined || x <= f.maxXMm) &&
                        (f.minYMm === undefined || y >= f.minYMm) &&
                        (f.maxYMm === undefined || y <= f.maxYMm);
                    if (inFace && f.targetZMm < zNom) {
                        zNom = f.targetZMm;
                        owner = f.id;
                    }
                } else if (f.type === 'pocket' || f.type === 'slot') {
                    if (pointInRoundedRect(x, y, f)) {
                        const floorZ = Number(f.floorZMm ?? (stockTopZ - Number(f.depthMm ?? 5)));
                        if (floorZ < zNom) {
                            zNom = floorZ;
                            owner = f.id;
                        }
                    }
                } else if (f.type === 'bore' || f.type === 'hole') {
                    const r = Number(f.diameterMm ?? 10) * 0.5;
                    const dist = Math.hypot(x - f.centerMm[0], y - f.centerMm[1]);
                    if (dist <= r + EPS) {
                        const botZ = f.throughHole ? 0 : Number(f.bottomZMm ?? 0);
                        if (botZ < zNom) {
                            zNom = botZ;
                            owner = f.id;
                        }
                    }
                } else if (f.type === 'chamfer') {
                    const cSize = Number(f.chamferSizeMm ?? 1.0);
                    const topZ = Number(f.topZMm ?? baseTopZ);
                    // Chamfer bevel along interior rim of a rectangle [minX..maxX, minY..maxY]
                    const dWall = Math.min(x - f.minXMm, f.maxXMm - x, y - f.minYMm, f.maxYMm - y);
                    if (dWall >= -cSize && dWall <= 0) {
                        const zChamfer = topZ - (cSize + dWall);
                        if (zChamfer < zNom) {
                            zNom = zChamfer;
                            owner = f.id;
                        }
                    }
                }
            }

            nominalZ[idx] = zNom;
            featureOwnerAtCell[idx] = owner;
        }
    }

    // 2. Compute full 2D/3D deviation map (ignoring 1-cell boundary transition zone for grid discretization)
    const boundaryMarginMm = Math.max(dx, dy) * 1.05;
    const deviationMapMm = new Float64Array(nx * ny);
    let maxGougeMm = 0;
    let maxResidualMm = 0;
    let gougeCells = 0;
    let residualCells = 0;
    let gougeBlame = null;
    let residualBlame = null;

    const isNearNominalStep = (ix, iy) => {
        const z0 = nominalZ[iy * nx + ix];
        for (let oy = -1; oy <= 1; oy++) {
            const ny2 = iy + oy;
            if (ny2 < 0 || ny2 >= ny) continue;
            for (let ox = -1; ox <= 1; ox++) {
                const nx2 = ix + ox;
                if (nx2 < 0 || nx2 >= nx) continue;
                if (Math.abs(nominalZ[ny2 * nx + nx2] - z0) > 0.25) return true;
            }
        }
        return false;
    };

    for (let iy = 0; iy < ny; iy++) {
        const y = (iy + 0.5) * dy;
        for (let ix = 0; ix < nx; ix++) {
            const x = (ix + 0.5) * dx;
            const idx = iy * nx + ix;
            const segs = workpiece.zDexels[idx];
            const zAct = segs.length > 0 ? segs[segs.length - 1].hi : 0;
            const zNom = nominalZ[idx];
            const dev = zAct - zNom;
            deviationMapMm[idx] = dev;

            if (isNearNominalStep(ix, iy)) continue;

            const topSeg = segs.length > 0 ? segs[segs.length - 1] : null;
            const opId = topSeg ? topSeg.hiOpId : (workpiece.operationLog[workpiece.operationLog.length - 1]?.opId ?? 'unknown');
            const setupId = topSeg ? topSeg.hiSetupId : workpiece.activeSetup.setupId;

            if (dev < -defaultTolMm) {
                gougeCells++;
                const mag = -dev;
                if (mag > maxGougeMm) {
                    maxGougeMm = mag;
                    gougeBlame = {
                        featureId: featureOwnerAtCell[idx] ?? 'exterior_stock',
                        opId,
                        setupId,
                        locationMm: [x, y, zAct],
                        deviationMm: dev,
                    };
                }
            } else if (dev > defaultTolMm) {
                residualCells++;
                if (dev > maxResidualMm) {
                    maxResidualMm = dev;
                    residualBlame = {
                        featureId: featureOwnerAtCell[idx] ?? 'nominal_surface',
                        opId,
                        setupId,
                        locationMm: [x, y, zAct],
                        deviationMm: dev,
                    };
                }
            }
        }
    }

    // 3. Feature-by-feature dimensional evaluation & defect attribution
    const featureReports = [];
    const defects = [];
    const sections = [];

    for (const f of nominalFeatures) {
        const tol = Number(f.toleranceMm ?? defaultTolMm);
        const posTol = Number(f.positionToleranceMm ?? defaultPosTolMm);
        const depthTol = Number(f.depthToleranceMm ?? defaultDepthTolMm);

        if (f.type === 'pocket' || f.type === 'slot') {
            const nomFloorZ = Number(f.floorZMm ?? (stockTopZ - Number(f.depthMm ?? 5)));
            const nomTopZ = Number(f.topZMm ?? baseTopZ);
            const nomCenterX = 0.5 * (f.minXMm + f.maxXMm);
            const nomCenterY = 0.5 * (f.minYMm + f.maxYMm);
            const nomLenX = f.maxXMm - f.minXMm;
            const nomLenY = f.maxYMm - f.minYMm;

            // Search expanded window around nominal feature to find where the pocket was ACTUALLY cut
            const searchPad = Math.max(8.0, tol * 4);
            const depthThreshZ = nomTopZ - 0.5 * (nomTopZ - nomFloorZ);
            let minCutX = Infinity, maxCutX = -Infinity;
            let minCutY = Infinity, maxCutY = -Infinity;
            let sumX = 0, sumY = 0, cutCnt = 0;
            let floorMinZ = Infinity, floorMaxZ = -Infinity, floorSumZ = 0;
            const opCounts = new Map();

            for (let iy = 0; iy < ny; iy++) {
                const y = (iy + 0.5) * dy;
                if (y < f.minYMm - searchPad || y > f.maxYMm + searchPad) continue;
                for (let ix = 0; ix < nx; ix++) {
                    const x = (ix + 0.5) * dx;
                    if (x < f.minXMm - searchPad || x > f.maxXMm + searchPad) continue;
                    const segs = workpiece.zDexels[iy * nx + ix];
                    const zAct = segs.length > 0 ? segs[segs.length - 1].hi : 0;
                    if (zAct <= depthThreshZ) {
                        cutCnt++;
                        sumX += x;
                        sumY += y;
                        if (x - dx * 0.5 < minCutX) minCutX = x - dx * 0.5;
                        if (x + dx * 0.5 > maxCutX) maxCutX = x + dx * 0.5;
                        if (y - dy * 0.5 < minCutY) minCutY = y - dy * 0.5;
                        if (y + dy * 0.5 > maxCutY) maxCutY = y + dy * 0.5;
                        if (zAct < floorMinZ) floorMinZ = zAct;
                        if (zAct > floorMaxZ) floorMaxZ = zAct;
                        floorSumZ += zAct;
                        const seg = segs[segs.length - 1];
                        if (seg) {
                            const key = `${seg.hiOpId}::${seg.hiSetupId}`;
                            opCounts.set(key, (opCounts.get(key) ?? 0) + 1);
                        }
                    }
                }
            }

            // Dominant opId/setupId that machined this pocket
            let domOpId = 'stock_raw';
            let domSetupId = 'raw';
            let bestCount = -1;
            for (const [k, cnt] of opCounts.entries()) {
                if (cnt > bestCount) {
                    bestCount = cnt;
                    [domOpId, domSetupId] = k.split('::');
                }
            }

            const measLenX = cutCnt > 0 ? maxCutX - minCutX : 0;
            const measLenY = cutCnt > 0 ? maxCutY - minCutY : 0;
            const measCenterX = cutCnt > 0 ? sumX / cutCnt : nomCenterX;
            const measCenterY = cutCnt > 0 ? sumY / cutCnt : nomCenterY;
            const measFloorZ = cutCnt > 0 ? floorSumZ / cutCnt : nomTopZ;
            const posErrX = measCenterX - nomCenterX;
            const posErrY = measCenterY - nomCenterY;
            const posErrMm = Math.hypot(posErrX, posErrY);
            const depthErrMm = measFloorZ - nomFloorZ;
            const lenXErrMm = measLenX - nomLenX;
            const lenYErrMm = measLenY - nomLenY;
            const flatnessMm = cutCnt > 0 ? floorMaxZ - floorMinZ : 0;

            const fDefects = [];
            if (cutCnt === 0) {
                fDefects.push({
                    featureId: f.id,
                    kind: 'missing_feature',
                    maxDeviationMm: nomTopZ - nomFloorZ,
                    toleranceMm: depthTol,
                    opId: 'unmachined',
                    setupId: workpiece.activeSetup.setupId,
                    locationMm: [nomCenterX, nomCenterY, nomTopZ],
                });
            } else {
                if (posErrMm > posTol + dx * 0.5) {
                    fDefects.push({
                        featureId: f.id,
                        kind: 'position_out_of_tolerance',
                        maxDeviationMm: posErrMm,
                        offsetMm: [posErrX, posErrY],
                        toleranceMm: posTol,
                        opId: domOpId,
                        setupId: domSetupId,
                        locationMm: [measCenterX, measCenterY, measFloorZ],
                    });
                }
                if (Math.abs(depthErrMm) > depthTol) {
                    fDefects.push({
                        featureId: f.id,
                        kind: depthErrMm < 0 ? 'gouge' : 'residual_stock',
                        maxDeviationMm: Math.abs(depthErrMm),
                        signedErrorMm: depthErrMm,
                        toleranceMm: depthTol,
                        opId: domOpId,
                        setupId: domSetupId,
                        locationMm: [measCenterX, measCenterY, measFloorZ],
                    });
                }
                if (Math.abs(lenXErrMm) > tol + dx || Math.abs(lenYErrMm) > tol + dy) {
                    fDefects.push({
                        featureId: f.id,
                        kind: (lenXErrMm > tol + dx || lenYErrMm > tol + dy) ? 'gouge' : 'residual_stock',
                        maxDeviationMm: Math.max(Math.abs(lenXErrMm), Math.abs(lenYErrMm)),
                        toleranceMm: tol,
                        opId: domOpId,
                        setupId: domSetupId,
                        locationMm: [measCenterX, measCenterY, measFloorZ],
                    });
                }
            }

            defects.push(...fDefects);
            sections.push({
                featureId: f.id,
                sliceXZ: workpiece.sectionSlice('y', nomCenterY),
                sliceYZ: workpiece.sectionSlice('x', nomCenterX),
            });

            featureReports.push({
                id: f.id,
                type: f.type,
                passed: fDefects.length === 0,
                nominal: { lengthXMm: nomLenX, lengthYMm: nomLenY, centerMm: [nomCenterX, nomCenterY], floorZMm: nomFloorZ },
                measured: { lengthXMm: measLenX, lengthYMm: measLenY, centerMm: [measCenterX, measCenterY], floorZMm: measFloorZ, flatnessMm },
                errorsMm: { positionMm: posErrMm, positionXYMm: [posErrX, posErrY], depthMm: depthErrMm, lengthXMm: lenXErrMm, lengthYMm: lenYErrMm },
                primaryOpId: domOpId,
                primarySetupId: domSetupId,
                defects: fDefects,
            });
        } else if (f.type === 'bore' || f.type === 'hole') {
            const nomDia = Number(f.diameterMm ?? 10);
            const nomR = nomDia * 0.5;
            const nomCx = Number(f.centerMm[0]);
            const nomCy = Number(f.centerMm[1]);
            const nomBotZ = f.throughHole ? 0 : Number(f.bottomZMm ?? 0);
            const nomTopZ = Number(f.topZMm ?? baseTopZ);
            const diaTol = Number(f.diameterToleranceMm ?? defaultDiaTolMm);
            const searchR = nomR + Math.max(6.0, posTol * 3);
            const depthThreshZ = nomTopZ - 0.5 * (nomTopZ - nomBotZ);

            let openCells = 0;
            let sumX = 0, sumY = 0;
            let minZ = Infinity;
            const opCounts = new Map();

            for (let iy = 0; iy < ny; iy++) {
                const y = (iy + 0.5) * dy;
                if (Math.abs(y - nomCy) > searchR) continue;
                for (let ix = 0; ix < nx; ix++) {
                    const x = (ix + 0.5) * dx;
                    if (Math.hypot(x - nomCx, y - nomCy) > searchR) continue;
                    const segs = workpiece.zDexels[iy * nx + ix];
                    const zAct = segs.length > 0 ? segs[segs.length - 1].hi : 0;
                    if (zAct <= depthThreshZ) {
                        openCells++;
                        sumX += x;
                        sumY += y;
                        if (zAct < minZ) minZ = zAct;
                        const seg = segs[segs.length - 1];
                        const key = seg ? `${seg.hiOpId}::${seg.hiSetupId}` : `${workpiece.operationLog[workpiece.operationLog.length - 1]?.opId ?? 'drill'}::${workpiece.activeSetup.setupId}`;
                        opCounts.set(key, (opCounts.get(key) ?? 0) + 1);
                    }
                }
            }

            let domOpId = 'stock_raw';
            let domSetupId = 'raw';
            let bestCount = -1;
            for (const [k, cnt] of opCounts.entries()) {
                if (cnt > bestCount) { bestCount = cnt; [domOpId, domSetupId] = k.split('::'); }
            }

            const openAreaMm2 = openCells * dx * dy;
            const measDia = openAreaMm2 > 0 ? 2 * Math.sqrt(openAreaMm2 / Math.PI) : 0;
            const measCx = openCells > 0 ? sumX / openCells : nomCx;
            const measCy = openCells > 0 ? sumY / openCells : nomCy;
            const posErrMm = Math.hypot(measCx - nomCx, measCy - nomCy);
            const diaErrMm = measDia - nomDia;

            const fDefects = [];
            if (openCells === 0) {
                fDefects.push({
                    featureId: f.id,
                    kind: 'missing_feature',
                    maxDeviationMm: nomDia,
                    toleranceMm: diaTol,
                    opId: 'unmachined',
                    setupId: workpiece.activeSetup.setupId,
                    locationMm: [nomCx, nomCy, nomTopZ],
                });
            } else {
                if (Math.abs(diaErrMm) > diaTol + dx * 0.5) {
                    fDefects.push({
                        featureId: f.id,
                        kind: diaErrMm > 0 ? 'gouge' : 'diameter_out_of_tolerance',
                        maxDeviationMm: Math.abs(diaErrMm),
                        signedErrorMm: diaErrMm,
                        toleranceMm: diaTol,
                        opId: domOpId,
                        setupId: domSetupId,
                        locationMm: [measCx, measCy, minZ],
                    });
                }
                if (posErrMm > posTol + dx * 0.5) {
                    fDefects.push({
                        featureId: f.id,
                        kind: 'position_out_of_tolerance',
                        maxDeviationMm: posErrMm,
                        toleranceMm: posTol,
                        opId: domOpId,
                        setupId: domSetupId,
                        locationMm: [measCx, measCy, minZ],
                    });
                }
            }

            defects.push(...fDefects);
            featureReports.push({
                id: f.id,
                type: f.type,
                passed: fDefects.length === 0,
                nominal: { diameterMm: nomDia, centerMm: [nomCx, nomCy], bottomZMm: nomBotZ },
                measured: { diameterMm: measDia, centerMm: [measCx, measCy], bottomZMm: Number.isFinite(minZ) ? minZ : nomTopZ },
                errorsMm: { diameterMm: diaErrMm, positionMm: posErrMm },
                primaryOpId: domOpId,
                primarySetupId: domSetupId,
                defects: fDefects,
            });
        } else if (f.type === 'face') {
            const targetZ = Number(f.targetZMm);
            const flatTol = Number(f.flatnessToleranceMm ?? tol);
            let minZ = Infinity, maxZ = -Infinity, sumZ = 0, cnt = 0;
            const opCounts = new Map();
            for (let iy = 0; iy < ny; iy++) {
                const y = (iy + 0.5) * dy;
                if ((f.minYMm !== undefined && y < f.minYMm) || (f.maxYMm !== undefined && y > f.maxYMm)) continue;
                for (let ix = 0; ix < nx; ix++) {
                    const x = (ix + 0.5) * dx;
                    if ((f.minXMm !== undefined && x < f.minXMm) || (f.maxXMm !== undefined && x > f.maxXMm)) continue;
                    if (featureOwnerAtCell[iy * nx + ix] !== f.id && featureOwnerAtCell[iy * nx + ix] !== null) continue;
                    const segs = workpiece.zDexels[iy * nx + ix];
                    if (segs.length === 0) continue;
                    const top = segs[segs.length - 1];
                    cnt++;
                    sumZ += top.hi;
                    if (top.hi < minZ) minZ = top.hi;
                    if (top.hi > maxZ) maxZ = top.hi;
                    const key = `${top.hiOpId}::${top.hiSetupId}`;
                    opCounts.set(key, (opCounts.get(key) ?? 0) + 1);
                }
            }
            let domOpId = 'stock_raw', domSetupId = 'raw', bestCount = -1;
            for (const [k, c] of opCounts.entries()) {
                if (c > bestCount) { bestCount = c; [domOpId, domSetupId] = k.split('::'); }
            }
            const meanZ = cnt > 0 ? sumZ / cnt : stockTopZ;
            const flatnessMm = cnt > 0 ? maxZ - minZ : 0;
            const zErr = meanZ - targetZ;
            const fDefects = [];
            if (Math.abs(zErr) > depthTol) {
                fDefects.push({
                    featureId: f.id,
                    kind: zErr < 0 ? 'gouge' : 'residual_stock',
                    maxDeviationMm: Math.abs(zErr),
                    toleranceMm: depthTol,
                    opId: domOpId,
                    setupId: domSetupId,
                    locationMm: [workpiece.sizeXMm * 0.5, workpiece.sizeYMm * 0.5, meanZ],
                });
            }
            if (flatnessMm > flatTol) {
                fDefects.push({
                    featureId: f.id,
                    kind: 'flatness_out_of_tolerance',
                    maxDeviationMm: flatnessMm,
                    toleranceMm: flatTol,
                    opId: domOpId,
                    setupId: domSetupId,
                    locationMm: [workpiece.sizeXMm * 0.5, workpiece.sizeYMm * 0.5, meanZ],
                });
            }
            defects.push(...fDefects);
            featureReports.push({
                id: f.id,
                type: 'face',
                passed: fDefects.length === 0,
                nominal: { targetZMm: targetZ },
                measured: { meanZMm: meanZ, flatnessMm },
                errorsMm: { zMm: zErr, flatnessMm },
                primaryOpId: domOpId,
                primarySetupId: domSetupId,
                defects: fDefects,
            });
        }
    }

    // 4. Add global gouge / residual stock defects from deviation map if not already captured
    if (gougeBlame && maxGougeMm > defaultTolMm) {
        defects.push({
            featureId: gougeBlame.featureId,
            kind: 'gouge',
            maxDeviationMm: maxGougeMm,
            toleranceMm: defaultTolMm,
            opId: gougeBlame.opId,
            setupId: gougeBlame.setupId,
            locationMm: gougeBlame.locationMm,
            affectedAreaMm2: gougeCells * dx * dy,
        });
    }
    if (residualBlame && maxResidualMm > defaultTolMm) {
        defects.push({
            featureId: residualBlame.featureId,
            kind: 'residual_stock',
            maxDeviationMm: maxResidualMm,
            toleranceMm: defaultTolMm,
            opId: residualBlame.opId,
            setupId: residualBlame.setupId,
            locationMm: residualBlame.locationMm,
            affectedAreaMm2: residualCells * dx * dy,
        });
    }

    const fatalFaults = workpiece.faults.filter(f => f.fatal);
    const hasGouge = defects.some(d => d.kind === 'gouge' || d.kind === 'position_out_of_tolerance');
    const accepted = defects.length === 0 && fatalFaults.length === 0;
    const disposition = accepted ? 'accepted' : (hasGouge || fatalFaults.length > 0 ? 'scrap' : 'rework');

    return {
        accepted,
        disposition,
        featureReports,
        defects,
        fatalMachineFaults: fatalFaults,
        deviationSummary: {
            maxGougeMm,
            maxResidualStockMm: maxResidualMm,
            gougeAreaMm2: gougeCells * dx * dy,
            residualStockAreaMm2: residualCells * dx * dy,
            boundaryMarginMm,
            gridShape: [nx, ny],
        },
        deviationMapMm,
        sections,
        setupHistory: deepClone(workpiece.setupHistory),
        remainingVolumeMm3: workpiece.queryRemainingVolumeMm3(),
    };
}

/**
 * Operations production-line lot tracker that converts metrology inspection outcomes
 * (`accepted: true | false`, `disposition`) into live schedule progress, yield, and replacement runs.
 */
export class ProductionLotTracker {
    constructor({ lotId = 'LOT-001', targetAcceptedQty = 10, cycleTimeS = 180 } = {}) {
        this.lotId = lotId;
        this.targetAcceptedQty = Math.max(1, Math.round(targetAcceptedQty));
        this.cycleTimeS = Math.max(1, Number(cycleTimeS));
        this.partsInspected = 0;
        this.acceptedQty = 0;
        this.rejectedQty = 0;
        this.scrapQty = 0;
        this.reworkQty = 0;
        this.records = [];
    }

    recordInspection(partId, inspectionResult) {
        this.partsInspected++;
        if (inspectionResult.accepted) {
            this.acceptedQty++;
        } else {
            this.rejectedQty++;
            if (inspectionResult.disposition === 'rework') this.reworkQty++;
            else this.scrapQty++;
        }
        const entry = {
            partId,
            accepted: Boolean(inspectionResult.accepted),
            disposition: inspectionResult.disposition,
            defectCount: inspectionResult.defects?.length ?? 0,
            primaryBlameOpId: inspectionResult.defects?.[0]?.opId ?? null,
            primaryBlameSetupId: inspectionResult.defects?.[0]?.setupId ?? null,
        };
        this.records.push(entry);
        return this.getScheduleStatus();
    }

    getScheduleStatus() {
        const remainingAcceptedNeeded = Math.max(0, this.targetAcceptedQty - this.acceptedQty);
        const yieldRate = this.partsInspected > 0 ? this.acceptedQty / this.partsInspected : 1.0;
        const estimatedRemainingCycles = remainingAcceptedNeeded === 0
            ? 0
            : Math.ceil(remainingAcceptedNeeded / Math.max(0.1, yieldRate));
        return {
            lotId: this.lotId,
            targetAcceptedQty: this.targetAcceptedQty,
            partsInspected: this.partsInspected,
            acceptedQty: this.acceptedQty,
            rejectedQty: this.rejectedQty,
            scrapQty: this.scrapQty,
            reworkQty: this.reworkQty,
            yieldRate,
            remainingAcceptedNeeded,
            estimatedRemainingCycles,
            estimatedRemainingTimeS: estimatedRemainingCycles * this.cycleTimeS,
            lotComplete: remainingAcceptedNeeded === 0,
        };
    }

    save() {
        return {
            type: 'ProductionLotTracker',
            lotId: this.lotId,
            targetAcceptedQty: this.targetAcceptedQty,
            cycleTimeS: this.cycleTimeS,
            partsInspected: this.partsInspected,
            acceptedQty: this.acceptedQty,
            rejectedQty: this.rejectedQty,
            scrapQty: this.scrapQty,
            reworkQty: this.reworkQty,
            records: deepClone(this.records),
        };
    }

    load(snap) {
        Object.assign(this, deepClone(snap));
        return this;
    }
}

// ============================================================================
// 5. Representative Additional Manufacturing Process State Transitions
// ============================================================================

/**
 * 5A. Axisymmetric Lathe Turning Workpiece (`r_outer(z)` and `r_inner(z)` profile).
 * Supports OD turning, facing, grooving, and boring with exact volume conservation,
 * Kienzle cutting force, spindle torque/power, chip volume, air-cut counterfactual, and save/load.
 */
export class LatheTurningWorkpiece {
    constructor({
        lengthMm = 120,
        outerRadiusMm = 25,
        innerRadiusMm = 0,
        dzMm = 0.5,
        material = 'steel_s235',
    } = {}) {
        this.initialLengthMm = Number(lengthMm);
        this.dzMm = Number(dzMm);
        this.nz = Math.max(2, Math.round(this.initialLengthMm / this.dzMm));
        this.dzMm = this.initialLengthMm / this.nz;
        this.materialSpec = resolveMachiningMaterial(material);
        this.materialKey = this.materialSpec.key;

        this.rOuterMm = new Float64Array(this.nz).fill(Number(outerRadiusMm));
        this.rInnerMm = new Float64Array(this.nz).fill(Math.max(0, Number(innerRadiusMm)));
        this.activeStations = new Uint8Array(this.nz).fill(1);
        this.stationOpId = new Array(this.nz).fill('bar_stock_raw');

        this.initialVolumeMm3 = this.queryRemainingVolumeMm3();
        this.cumulativeRemovedVolumeMm3 = 0;
        this.totalChipsGenerated = 0;
        this.history = [];
    }

    queryRemainingVolumeMm3() {
        let vol = 0;
        for (let i = 0; i < this.nz; i++) {
            if (!this.activeStations[i]) continue;
            const ro = this.rOuterMm[i];
            const ri = this.rInnerMm[i];
            if (ro > ri) vol += Math.PI * (ro * ro - ri * ri) * this.dzMm;
        }
        return vol;
    }

    queryProfile() {
        const stations = [];
        for (let i = 0; i < this.nz; i++) {
            if (!this.activeStations[i]) continue;
            stations.push({
                zMm: (i + 0.5) * this.dzMm,
                rOuterMm: this.rOuterMm[i],
                rInnerMm: this.rInnerMm[i],
                opId: this.stationOpId[i],
            });
        }
        return stations;
    }

    /**
     * Execute a turning pass (`'od_turn' | 'face' | 'groove' | 'bore'`).
     * `fromZMm` and `toZMm` define axial extent along the bar (`0` = chuck face, `initialLengthMm` = free end).
     */
    stepTurningPass({
        operation = 'od_turn',
        fromZMm = 0,
        toZMm = this.initialLengthMm,
        targetRadiusMm = 20,
        feedMmRev = 0.20,
        rpm = 1200,
        opId = 'TURN_OP',
    } = {}) {
        const zLo = Math.min(fromZMm, toZMm);
        const zHi = Math.max(fromZMm, toZMm);
        const targetR = Math.max(0, Number(targetRadiusMm));
        const mat = this.materialSpec;

        let removedVolMm3 = 0;
        let maxApMm = 0;
        let cutRadiusSum = 0;
        let cutStations = 0;

        for (let i = 0; i < this.nz; i++) {
            if (!this.activeStations[i]) continue;
            const zc = (i + 0.5) * this.dzMm;
            if (zc < zLo - EPS || zc > zHi + EPS) continue;

            const ro = this.rOuterMm[i];
            const ri = this.rInnerMm[i];

            if (operation === 'face') {
                // Facing removes all stations beyond targetZ (use targetRadiusMm as optional inner stop, or remove full station)
                const newRo = Math.min(ro, targetR);
                if (newRo <= ri + EPS) {
                    removedVolMm3 += Math.PI * (ro * ro - ri * ri) * this.dzMm;
                    maxApMm = Math.max(maxApMm, ro - ri);
                    cutRadiusSum += 0.5 * (ro + ri);
                    cutStations++;
                    this.rOuterMm[i] = ri;
                    this.activeStations[i] = 0;
                    this.stationOpId[i] = opId;
                } else if (newRo < ro - EPS) {
                    removedVolMm3 += Math.PI * (ro * ro - newRo * newRo) * this.dzMm;
                    maxApMm = Math.max(maxApMm, ro - newRo);
                    cutRadiusSum += 0.5 * (ro + newRo);
                    cutStations++;
                    this.rOuterMm[i] = newRo;
                    this.stationOpId[i] = opId;
                }
            } else if (operation === 'bore') {
                const clampedR = Math.min(ro, targetR);
                if (clampedR > ri + EPS) {
                    removedVolMm3 += Math.PI * (clampedR * clampedR - ri * ri) * this.dzMm;
                    maxApMm = Math.max(maxApMm, clampedR - ri);
                    cutRadiusSum += 0.5 * (clampedR + ri);
                    cutStations++;
                    this.rInnerMm[i] = clampedR;
                    if (this.rInnerMm[i] >= ro - EPS) this.activeStations[i] = 0;
                    this.stationOpId[i] = opId;
                }
            } else {
                // 'od_turn' or 'groove'
                const newRo = Math.max(ri, targetR);
                if (newRo < ro - EPS) {
                    removedVolMm3 += Math.PI * (ro * ro - newRo * newRo) * this.dzMm;
                    maxApMm = Math.max(maxApMm, ro - newRo);
                    cutRadiusSum += 0.5 * (ro + newRo);
                    cutStations++;
                    this.rOuterMm[i] = newRo;
                    if (newRo <= ri + EPS) this.activeStations[i] = 0;
                    this.stationOpId[i] = opId;
                }
            }
        }

        const isAirCut = removedVolMm3 <= 1e-12;
        const passLengthMm = Math.max(this.dzMm, zHi - zLo);
        const feedRateMmS = Math.max(1e-6, (feedMmRev * Math.abs(rpm)) / 60);
        const durationS = passLengthMm / feedRateMmS;

        let cuttingForceN = 0;
        let spindleTorqueNm = 0;
        let spindlePowerW = 0;
        let chipsGenerated = 0;

        if (!isAirCut && Math.abs(rpm) > EPS) {
            const meanRMm = cutRadiusSum / Math.max(1, cutStations);
            const hMm = Math.max(0.01, feedMmRev);
            const kcMPa = mat.kc11 * Math.pow(hMm, -mat.mc);
            const mrrMm3PerS = removedVolMm3 / durationS;
            const vcMS = (TAU * (meanRMm * 1e-3) * Math.abs(rpm)) / 60;
            spindlePowerW = kcMPa * mrrMm3PerS * 1e-3;
            cuttingForceN = vcMS > 1e-6 ? spindlePowerW / vcMS : kcMPa * maxApMm * hMm;
            spindleTorqueNm = cuttingForceN * (meanRMm * 1e-3);
            chipsGenerated = Math.max(1, Math.round((Math.abs(rpm) / 60) * durationS));
            this.cumulativeRemovedVolumeMm3 += removedVolMm3;
            this.totalChipsGenerated += chipsGenerated;
        }

        const rec = {
            opId,
            operation,
            inAir: isAirCut,
            durationS,
            removedVolumeMm3: isAirCut ? 0 : removedVolMm3,
            remainingVolumeMm3: this.queryRemainingVolumeMm3(),
            apMm: isAirCut ? 0 : maxApMm,
            cuttingForceN,
            spindleTorqueNm,
            spindlePowerW,
            chipsGenerated,
        };
        this.history.push(rec);
        return rec;
    }

    save() {
        return {
            type: 'LatheTurningWorkpiece',
            initialLengthMm: this.initialLengthMm,
            dzMm: this.dzMm,
            nz: this.nz,
            materialKey: this.materialKey,
            rOuterMm: Array.from(this.rOuterMm),
            rInnerMm: Array.from(this.rInnerMm),
            activeStations: Array.from(this.activeStations),
            stationOpId: [...this.stationOpId],
            initialVolumeMm3: this.initialVolumeMm3,
            cumulativeRemovedVolumeMm3: this.cumulativeRemovedVolumeMm3,
            totalChipsGenerated: this.totalChipsGenerated,
            history: deepClone(this.history),
        };
    }

    load(snap) {
        this.initialLengthMm = snap.initialLengthMm;
        this.dzMm = snap.dzMm;
        this.nz = snap.nz;
        this.materialSpec = resolveMachiningMaterial(snap.materialKey);
        this.materialKey = this.materialSpec.key;
        this.rOuterMm = Float64Array.from(snap.rOuterMm);
        this.rInnerMm = Float64Array.from(snap.rInnerMm);
        this.activeStations = Uint8Array.from(snap.activeStations);
        this.stationOpId = [...snap.stationOpId];
        this.initialVolumeMm3 = snap.initialVolumeMm3;
        this.cumulativeRemovedVolumeMm3 = snap.cumulativeRemovedVolumeMm3;
        this.totalChipsGenerated = snap.totalChipsGenerated;
        this.history = deepClone(snap.history);
        return this;
    }

    static load(snap) {
        return new LatheTurningWorkpiece({
            lengthMm: snap.initialLengthMm,
            dzMm: snap.dzMm,
            material: snap.materialKey,
        }).load(snap);
    }
}

/**
 * 5B. Sheet Metal Elastoplastic Bending State with Analytical Gardiner Elastic Springback.
 * Releasing the punch relaxes the bend from `punchAngleDeg` to `finalAngleDeg = punchAngleDeg - springbackDeg`.
 * High-strength steel (high sigma_y / E') springs back substantially more than annealed aluminum.
 */
export class SheetMetalBendingState {
    constructor({
        lengthMm = 200,
        widthMm = 100,
        thicknessMm = 2.0,
        material = 'steel_4140',
    } = {}) {
        this.lengthMm = Number(lengthMm);
        this.widthMm = Number(widthMm);
        this.thicknessMm = Number(thicknessMm);
        this.materialSpec = resolveMachiningMaterial(material);
        this.materialKey = this.materialSpec.key;
        this.bends = [];
    }

    /**
     * Apply a V-die bend along `bendLineMm` to `punchAngleDeg` (angle under full punch load)
     * and compute elastic springback upon punch release.
     */
    applyBend({
        bendLineMm = this.lengthMm * 0.5,
        punchAngleDeg = 90,
        punchRadiusMm = this.thicknessMm * 1.5,
        dieOpeningMm = this.thicknessMm * 8,
        opId = 'BEND_OP',
    } = {}) {
        const t = this.thicknessMm;
        const ri = Math.max(0.25 * t, Number(punchRadiusMm));
        const mat = this.materialSpec;
        const ePrimePa = mat.youngsModulusPa / (1 - mat.poissonRatio * mat.poissonRatio);
        const yieldStrain = mat.yieldStrengthPa / ePrimePa;

        // Gardiner's exact analytical springback factor K_s = R_i / R_f = theta_final / theta_punch
        // Dimensionless elastic-recovery parameter: X = (R_i * sigma_y) / (E' * t)
        const X = (ri * mat.yieldStrengthPa) / (ePrimePa * t);
        const maxOuterFiberStrain = t / (2 * (ri + 0.5 * t));

        let springbackRatio;
        let elasticOnly = false;
        if (maxOuterFiberStrain <= yieldStrain || X >= 0.5) {
            // Purely elastic bending: springs all the way back upon release!
            springbackRatio = 0;
            elasticOnly = true;
        } else {
            springbackRatio = clamp(4 * X * X * X - 3 * X + 1, 0, 1);
        }

        const punchDeg = clamp(Number(punchAngleDeg), 0, 175);
        const finalAngleDeg = punchDeg * springbackRatio;
        const springbackDeg = punchDeg - finalAngleDeg;
        const finalRadiusMm = springbackRatio > 1e-6 ? ri / springbackRatio : Infinity;

        // Neutral axis K-factor & bend allowance
        const kFactor = ri < 2 * t ? 0.33 : 0.44;
        const bendAllowanceMm = (finalAngleDeg * DEG_TO_RAD) * (ri + kFactor * t);

        // Air-bending press force (N): F = 1.33 * UTS * W * t^2 / V_die
        const vDie = Math.max(4 * t, Number(dieOpeningMm));
        const bendForceN = (1.33 * mat.utsPa * (this.widthMm * 1e-3) * (t * 1e-3) * (t * 1e-3)) / (vDie * 1e-3);

        const rec = {
            opId,
            bendLineMm: Number(bendLineMm),
            materialKey: this.materialKey,
            thicknessMm: t,
            punchRadiusMm: ri,
            punchAngleDeg: punchDeg,
            springbackRatio,
            springbackDeg,
            finalAngleDeg,
            finalRadiusMm,
            bendAllowanceMm,
            bendForceN,
            elasticOnly,
        };
        this.bends.push(rec);
        return rec;
    }

    save() {
        return {
            type: 'SheetMetalBendingState',
            lengthMm: this.lengthMm,
            widthMm: this.widthMm,
            thicknessMm: this.thicknessMm,
            materialKey: this.materialKey,
            bends: deepClone(this.bends),
        };
    }

    load(snap) {
        this.lengthMm = snap.lengthMm;
        this.widthMm = snap.widthMm;
        this.thicknessMm = snap.thicknessMm;
        this.materialSpec = resolveMachiningMaterial(snap.materialKey);
        this.materialKey = this.materialSpec.key;
        this.bends = deepClone(snap.bends);
        return this;
    }

    static load(snap) {
        return new SheetMetalBendingState({
            lengthMm: snap.lengthMm,
            widthMm: snap.widthMm,
            thicknessMm: snap.thicknessMm,
            material: snap.materialKey,
        }).load(snap);
    }
}

/**
 * 5C. Additive Deposition Voxel Field (FFF / DED Bead Deposition).
 * Adds persistent material along nozzle trajectories, checks layer-to-layer overhang support,
 * and strictly adds ZERO material when extrusion rate === 0 (counterfactual!).
 */
export class AdditiveDepositionField {
    constructor({
        sizeMm = [60, 60, 20],
        voxelSizeMm = 1.0,
        material = 'delrin',
    } = {}) {
        this.sizeXMm = Number(sizeMm[0]);
        this.sizeYMm = Number(sizeMm[1]);
        this.sizeZMm = Number(sizeMm[2]);
        this.voxelSizeMm = Number(voxelSizeMm);
        this.nx = Math.max(1, Math.round(this.sizeXMm / this.voxelSizeMm));
        this.ny = Math.max(1, Math.round(this.sizeYMm / this.voxelSizeMm));
        this.nz = Math.max(1, Math.round(this.sizeZMm / this.voxelSizeMm));
        this.dxMm = this.sizeXMm / this.nx;
        this.dyMm = this.sizeYMm / this.ny;
        this.dzMm = this.sizeZMm / this.nz;
        this.voxelVolMm3 = this.dxMm * this.dyMm * this.dzMm;

        this.materialSpec = resolveMachiningMaterial(material);
        this.materialKey = this.materialSpec.key;

        // 0 = empty, >0 = op index in opTable
        this.voxels = new Uint16Array(this.nx * this.ny * this.nz);
        this.opTable = ['empty'];
        this.filledCount = 0;
        this.totalExtrudedNominalMm3 = 0;
        this.history = [];
    }

    _idx(ix, iy, iz) { return (iz * this.ny + iy) * this.nx + ix; }

    queryDepositedVolumeMm3() {
        return this.filledCount * this.voxelVolMm3;
    }

    queryHeightAtMm(xMm, yMm) {
        const ix = Math.floor(xMm / this.dxMm);
        const iy = Math.floor(yMm / this.dyMm);
        if (ix < 0 || ix >= this.nx || iy < 0 || iy >= this.ny) return 0;
        for (let iz = this.nz - 1; iz >= 0; iz--) {
            if (this.voxels[this._idx(ix, iy, iz)] > 0) return (iz + 1) * this.dzMm;
        }
        return 0;
    }

    depositBead({
        fromMm,
        toMm,
        extrusionRateMm3PerS = 12.0,
        feedMmMin = 1200,
        beadWidthMm = 2.0,
        layerHeightMm = 1.0,
        opId = 'ADD_BEAD',
    } = {}) {
        const distMm = Math.hypot(toMm[0] - fromMm[0], toMm[1] - fromMm[1], toMm[2] - fromMm[2]);
        const feedMmS = Math.max(1e-6, Number(feedMmMin) / 60);
        const durationS = distMm > EPS ? distMm / feedMmS : 0.1;

        // Counterfactual: zero extrusion rate adds STRICTLY zero material
        if (!(extrusionRateMm3PerS > 0)) {
            const rec = {
                opId,
                durationS,
                volumeAddedMm3: 0,
                voxelsAdded: 0,
                unsupportedVoxels: 0,
                overhangRatio: 0,
                overhangWarning: false,
                totalDepositedVolumeMm3: this.queryDepositedVolumeMm3(),
            };
            this.history.push(rec);
            return rec;
        }

        let opCode = this.opTable.indexOf(opId);
        if (opCode < 0) {
            opCode = this.opTable.length;
            this.opTable.push(opId);
        }

        const halfW = Math.max(this.dxMm * 0.5, Number(beadWidthMm) * 0.5);
        const halfH = Math.max(this.dzMm * 0.5, Number(layerHeightMm) * 0.5);
        const nSteps = Math.max(1, Math.ceil(distMm / (Math.min(this.dxMm, this.dyMm) * 0.4)));

        let voxelsAdded = 0;
        let unsupportedVoxels = 0;

        for (let k = 0; k <= nSteps; k++) {
            const u = nSteps > 0 ? k / nSteps : 0;
            const px = fromMm[0] + (toMm[0] - fromMm[0]) * u;
            const py = fromMm[1] + (toMm[1] - fromMm[1]) * u;
            const pz = fromMm[2] + (toMm[2] - fromMm[2]) * u;

            const ix0 = Math.max(0, Math.floor((px - halfW) / this.dxMm));
            const ix1 = Math.min(this.nx - 1, Math.floor((px + halfW) / this.dxMm));
            const iy0 = Math.max(0, Math.floor((py - halfW) / this.dyMm));
            const iy1 = Math.min(this.ny - 1, Math.floor((py + halfW) / this.dyMm));
            const iz0 = Math.max(0, Math.floor((pz - halfH) / this.dzMm));
            const iz1 = Math.min(this.nz - 1, Math.floor((pz + halfH) / this.dzMm));

            for (let iz = iz0; iz <= iz1; iz++) {
                const cz = (iz + 0.5) * this.dzMm;
                if (Math.abs(cz - pz) > halfH + EPS) continue;
                for (let iy = iy0; iy <= iy1; iy++) {
                    const cy = (iy + 0.5) * this.dyMm;
                    for (let ix = ix0; ix <= ix1; ix++) {
                        const cx = (ix + 0.5) * this.dxMm;
                        if (Math.hypot(cx - px, cy - py) > halfW + EPS) continue;
                        const idx = this._idx(ix, iy, iz);
                        if (this.voxels[idx] === 0) {
                            this.voxels[idx] = opCode;
                            this.filledCount++;
                            voxelsAdded++;
                            // Overhang support check: z > 0 layer must rest on solid voxel below
                            if (iz > 0 && this.voxels[this._idx(ix, iy, iz - 1)] === 0) {
                                unsupportedVoxels++;
                            }
                        }
                    }
                }
            }
        }

        const volumeAddedMm3 = voxelsAdded * this.voxelVolMm3;
        this.totalExtrudedNominalMm3 += extrusionRateMm3PerS * durationS;
        const overhangRatio = voxelsAdded > 0 ? unsupportedVoxels / voxelsAdded : 0;

        const rec = {
            opId,
            durationS,
            volumeAddedMm3,
            voxelsAdded,
            unsupportedVoxels,
            overhangRatio,
            overhangWarning: overhangRatio > 0.35,
            totalDepositedVolumeMm3: this.queryDepositedVolumeMm3(),
        };
        this.history.push(rec);
        return rec;
    }

    save() {
        // Run-length encode sparse voxel array for compact deterministic serialization
        const rle = [];
        let i = 0;
        while (i < this.voxels.length) {
            const val = this.voxels[i];
            let run = 1;
            while (i + run < this.voxels.length && this.voxels[i + run] === val) run++;
            rle.push([val, run]);
            i += run;
        }
        return {
            type: 'AdditiveDepositionField',
            sizeMm: [this.sizeXMm, this.sizeYMm, this.sizeZMm],
            voxelSizeMm: this.voxelSizeMm,
            nx: this.nx,
            ny: this.ny,
            nz: this.nz,
            materialKey: this.materialKey,
            opTable: [...this.opTable],
            filledCount: this.filledCount,
            totalExtrudedNominalMm3: this.totalExtrudedNominalMm3,
            history: deepClone(this.history),
            voxelsRle: rle,
        };
    }

    load(snap) {
        this.sizeXMm = snap.sizeMm[0];
        this.sizeYMm = snap.sizeMm[1];
        this.sizeZMm = snap.sizeMm[2];
        this.voxelSizeMm = snap.voxelSizeMm;
        this.nx = snap.nx;
        this.ny = snap.ny;
        this.nz = snap.nz;
        this.dxMm = this.sizeXMm / this.nx;
        this.dyMm = this.sizeYMm / this.ny;
        this.dzMm = this.sizeZMm / this.nz;
        this.voxelVolMm3 = this.dxMm * this.dyMm * this.dzMm;
        this.materialSpec = resolveMachiningMaterial(snap.materialKey);
        this.materialKey = this.materialSpec.key;
        this.opTable = [...snap.opTable];
        this.filledCount = snap.filledCount;
        this.totalExtrudedNominalMm3 = snap.totalExtrudedNominalMm3;
        this.history = deepClone(snap.history);
        this.voxels = new Uint16Array(this.nx * this.ny * this.nz);
        let idx = 0;
        for (const [val, run] of snap.voxelsRle) {
            for (let k = 0; k < run; k++) this.voxels[idx++] = val;
        }
        return this;
    }

    static load(snap) {
        return new AdditiveDepositionField({
            sizeMm: snap.sizeMm,
            voxelSizeMm: snap.voxelSizeMm,
            material: snap.materialKey,
        }).load(snap);
    }
}

/**
 * 5D. Thick-Walled Cylinder Lamé Interference Press-Fit Assembly Model.
 * Computes radial interference, contact pressure `p`, hub hoop & von Mises stress,
 * required assembly press force `F_press`, retention pull-out force, and deterministic assembly
 * outcome (`'seated_retained' | 'loose_slip' | 'press_overload_reject' | 'hub_yield_reject'`).
 */
export class PressFitAssemblyModel {
    constructor({
        shaftMaterial = 'steel_4140',
        hubMaterial = 'aluminum_6061',
        frictionCoeff = 0.15,
        pressMaxForceN = 25000,
        minRetentionForceN = 800,
    } = {}) {
        this.shaftMat = resolveMachiningMaterial(shaftMaterial);
        this.hubMat = resolveMachiningMaterial(hubMaterial);
        this.frictionCoeff = Number(frictionCoeff);
        this.pressMaxForceN = Number(pressMaxForceN);
        this.minRetentionForceN = Number(minRetentionForceN);
        this.assemblies = [];
    }

    evaluatePressFit({
        assemblyId = `FIT_${this.assemblies.length + 1}`,
        shaftDiameterMm = 12.025,
        boreDiameterMm = 12.000,
        hubOuterDiameterMm = 28.0,
        engagementLengthMm = 18.0,
    } = {}) {
        const dShaft = Number(shaftDiameterMm);
        const dBore = Number(boreDiameterMm);
        const dHub = Math.max(dBore + 1.0, Number(hubOuterDiameterMm));
        const lenM = Number(engagementLengthMm) * 1e-3;

        const diametralInterferenceMm = dShaft - dBore;
        const radialInterferenceM = (diametralInterferenceMm * 0.5) * 1e-3;
        const rM = (dBore * 0.5) * 1e-3;
        const roM = (dHub * 0.5) * 1e-3;

        let contactPressurePa = 0;
        let hubHoopStressPa = 0;
        let hubVonMisesPa = 0;
        let assemblyPressForceN = 0;
        let pullOutRetentionForceN = 0;
        let outcome = 'loose_slip';
        let accepted = false;

        if (radialInterferenceM > 0) {
            const geomHub = (roM * roM + rM * rM) / (roM * roM - rM * rM);
            const complianceHub = (geomHub + this.hubMat.poissonRatio) / this.hubMat.youngsModulusPa;
            const complianceShaft = (1 - this.shaftMat.poissonRatio) / this.shaftMat.youngsModulusPa;

            contactPressurePa = radialInterferenceM / (rM * (complianceHub + complianceShaft));
            hubHoopStressPa = contactPressurePa * geomHub;
            hubVonMisesPa = Math.sqrt(
                hubHoopStressPa * hubHoopStressPa +
                contactPressurePa * contactPressurePa +
                hubHoopStressPa * contactPressurePa,
            );

            const contactAreaM2 = TAU * rM * lenM;
            assemblyPressForceN = this.frictionCoeff * contactPressurePa * contactAreaM2;
            pullOutRetentionForceN = assemblyPressForceN * 1.15; // static breakaway slightly above sliding press

            if (assemblyPressForceN > this.pressMaxForceN || hubVonMisesPa > this.hubMat.yieldStrengthPa) {
                outcome = 'press_overload_reject';
                accepted = false;
            } else if (pullOutRetentionForceN < this.minRetentionForceN) {
                outcome = 'loose_slip';
                accepted = false;
            } else {
                outcome = 'seated_retained';
                accepted = true;
            }
        }

        const record = {
            assemblyId,
            shaftDiameterMm: dShaft,
            boreDiameterMm: dBore,
            hubOuterDiameterMm: dHub,
            engagementLengthMm,
            diametralInterferenceMm,
            contactPressurePa,
            hubHoopStressPa,
            hubVonMisesPa,
            hubYieldStrengthPa: this.hubMat.yieldStrengthPa,
            assemblyPressForceN,
            pullOutRetentionForceN,
            pressMaxForceN: this.pressMaxForceN,
            outcome,
            accepted,
        };
        this.assemblies.push(record);
        return record;
    }

    /**
     * Measure an actual machined bore from a `MachiningWorkpieceField` via `inspectMachinedPart`
     * and evaluate the press-fit assembly outcome directly from the measured bore diameter.
     */
    assembleFromMachinedBore(workpiece, boreFeatureSpec, {
        assemblyId = `FIT_${boreFeatureSpec.id ?? 'BORE'}`,
        shaftDiameterMm = boreFeatureSpec.diameterMm + 0.025,
        hubOuterDiameterMm = boreFeatureSpec.diameterMm * 2.4,
        engagementLengthMm = workpiece.sizeZMm,
    } = {}) {
        const insp = inspectMachinedPart(workpiece, [boreFeatureSpec]);
        const boreReport = insp.featureReports.find(r => r.id === boreFeatureSpec.id);
        const measuredBoreMm = boreReport?.measured?.diameterMm ?? 0;
        const result = this.evaluatePressFit({
            assemblyId,
            shaftDiameterMm,
            boreDiameterMm: measuredBoreMm,
            hubOuterDiameterMm,
            engagementLengthMm,
        });
        return { ...result, measuredBoreMm, boreInspection: boreReport };
    }

    save() {
        return {
            type: 'PressFitAssemblyModel',
            shaftMaterial: this.shaftMat.key,
            hubMaterial: this.hubMat.key,
            frictionCoeff: this.frictionCoeff,
            pressMaxForceN: this.pressMaxForceN,
            minRetentionForceN: this.minRetentionForceN,
            assemblies: deepClone(this.assemblies),
        };
    }

    load(snap) {
        this.shaftMat = resolveMachiningMaterial(snap.shaftMaterial);
        this.hubMat = resolveMachiningMaterial(snap.hubMaterial);
        this.frictionCoeff = snap.frictionCoeff;
        this.pressMaxForceN = snap.pressMaxForceN;
        this.minRetentionForceN = snap.minRetentionForceN;
        this.assemblies = deepClone(snap.assemblies);
        return this;
    }

    static load(snap) {
        return new PressFitAssemblyModel({
            shaftMaterial: snap.shaftMaterial,
            hubMaterial: snap.hubMaterial,
            frictionCoeff: snap.frictionCoeff,
            pressMaxForceN: snap.pressMaxForceN,
            minRetentionForceN: snap.minRetentionForceN,
        }).load(snap);
    }
}

// ============================================================================
// 6. Local Capability Table (Demonstrated vs Calibrated Approximations)
// ============================================================================

export const MACHINING_CAPABILITY_TABLE = Object.freeze([
    { subsystem: '3-axis VMC kinematics, travel limits, interlocks & fixture clearance', status: 'demonstrated', basis: 'reference' },
    { subsystem: 'Multi-directional tri-dexel evolving stock with per-face opId/setupId provenance', status: 'demonstrated', basis: 'reference' },
    { subsystem: 'Mid-cut pause, inspection, serialization & multi-tool resume (never swaps final CAD)', status: 'demonstrated', basis: 'reference' },
    { subsystem: 'Tool-zone discrimination (flutes vs shank vs holder vs fixture jaws vs air)', status: 'demonstrated', basis: 'reference' },
    { subsystem: 'Undercuts (T-slot interval splitting), re-entry spikes & 3D detached offcut detection', status: 'demonstrated', basis: 'reference' },
    { subsystem: 'Kienzle specific cutting force, spindle torque/power/overload & strict air-cut zeroing', status: 'demonstrated', basis: 'reference' },
    { subsystem: 'Taylor flank wear progression feeding back into cutting force & heat partition', status: 'calibrated_approximation', basis: 'estimate' },
    { subsystem: 'Lumped ThermalNodeModel coupling (workpiece, tool tip, spindle, coolant)', status: 'calibrated_approximation', basis: 'estimate' },
    { subsystem: 'Tooth-passing vibration excitation bridge to StructuralVibrationEngine', status: 'calibrated_approximation', basis: 'estimate' },
    { subsystem: 'Metrology inspection (dimensions, gouges, residual stock, deviation map, opId/setupId blame)', status: 'demonstrated', basis: 'reference' },
    { subsystem: 'Lathe turning axisymmetric profile evolution & exact volume accounting', status: 'demonstrated', basis: 'reference' },
    { subsystem: 'Sheet metal elastoplastic V-die bending & Gardiner analytical springback', status: 'demonstrated', basis: 'reference' },
    { subsystem: 'Additive 3D voxel bead deposition, overhang check & zero-extrusion counterfactual', status: 'demonstrated', basis: 'estimate' },
    { subsystem: 'Lamé thick-walled press-fit interference pressure, press force & retention outcomes', status: 'demonstrated', basis: 'reference' },
    { subsystem: '5-axis simultaneous tool-axis tilting inside dexel subtraction', status: 'unfinished_kinematics_only', basis: 'estimate' },
]);
