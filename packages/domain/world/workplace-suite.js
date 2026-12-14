import { installExtensions } from './workplace-extensions.js';
import { CABINET_PULL_PROJECTION, installHardware } from './workplace-hardware.js';
import { tagBodyMaterial, tagContactExclusion } from './physical-integrity-audit.js';
/**
 * Comprehensive Suite of 13 Genuinely Distinct, 100% Grounded Parametric B-Rep CAD Environments
 * for CommandAGI SimEngine:
 *
 *   Computer Workplaces (`hasComputer: true`, 9 distinct layouts & computer form factors):
 *     1. `modern_office`       — Asymmetric L-shaped oak & black-steel sit-stand desk + Studio Display
 *     2. `office_1970s`        — Retro olive-steel double-pedestal tanker desk + chunky beige CRT terminal
 *     3. `warehouse_dispatch`  — Rolling tubular-steel logistics dispatch cart + mast-mounted rugged WMS terminal
 *     4. `datacenter_noc`      — Narrow rolling aluminum ESD KVM crash-cart inside 6-rack contained cold aisle
 *     5. `trading_desk`        — Wide 1.92 m dark walnut quant turret + wraparound triple-monitor cockpit
 *     6. `wet_lab_clinic`      — 1.88 m black phenolic/stainless island bench + Balance, Microscope & right-wing LIMS
 *     7. `factory_cnc_cell`    — Floor-bolted steel angled CNC HMI pedestal + red mushroom E-stop + 5-axis CNC cell
 *     8. `creative_studio`     — Two-tier walnut/charcoal studio console + meter bridge, spun-copper monitors & MIDI
 *     9. `social_coworking`    — Wide 2.10 m communal light-oak café table + sleek hinged aluminum laptop
 *
 *   Non-Computer Embodied Manipulation Worlds (`hasComputer: false`, ZERO computer desk!):
 *    10. `piano_conservatory`    — Full B-rep Acoustic Studio Piano + 22 articulated playable keys (MIDI 53..74)
 *    11. `written_exam_hall`     — Solid maple exam table + spiral notebook + dynamic #2 hex pencil & rubber eraser
 *    12. `electronics_workbench` — Butcher-block ESD repair workbench + breadboard, switch, LEDs & Phillips screwdriver
 *    13. `everyday_manipulation` — Articulated B-rep cabinet w/ revolute door, prismatic drawer & wall toggle switch
 *
 * Every environment passes `auditWorkstationGrounding(ws.bodies)` with 0 floating violations and uses
 * watertight B-rep CAD meshes from `parametric-cad.js` & `parametric-assets.js`.
 */

import {
    OFFICE_DESK,
    OFFICE_KEYBOARD,
    OFFICE_MOUSEPAD,
    OFFICE_MOUSE,
    OFFICE_MONITOR,
    mulberry32,
    taperedKeycapHull,
    sculptedMouseHull,
    slopedKeyboardCaseHull,
    buildOfficeAnsi61Keys,
    auditWorkstationGrounding,
} from './office-workstation.js';
import {
    FRAME_XY,
    FRAME_YZ,
    sketchRect,
    sketchPolygon,
    sketchCircle,
    extrudeSketch,
    revolveProfile,
    sweepTube,
    mergeMeshes,
    transformMesh,
} from './parametric-cad.js';
import {
    buildKeyboardChassisCad,
    buildCherryKeycapCad,
    buildErgonomicMouseCad,
    buildStudioMonitorCad,
    buildMonitorStandCad,
    buildCeramicEspressoMugCad,
    buildArticulatedDeskLampCad,
    buildErgonomicChairCad,
    buildPottedTreeCad,
    buildServerCabinet42UCad,
    buildWarehouseRackBayCad,
    buildRibbedDrum208LCad,
    buildSafetyBollardCad,
    buildBiosafetyCabinetCad,
    buildCncMachiningCenterCad,
    buildStudioSpeakerCad,
    buildArchitecturalRoomCad,
    buildDeskTopCad,
    buildAcousticPianoCad,
    buildHexPencilCad,
    buildRubberEraserCad,
    buildExamNotebookCad,
    buildPhillipsScrewdriverCad,
    buildBreadboardAndCircuitCad,
    buildAnalyticalBalanceCad,
    buildOpticalMicroscopeCad,
    buildCabinetBodyCad,
    buildCabinetDoorCad,
    buildSlidingDrawerCad,
} from './parametric-assets.js';

export const WORKPLACE_PRESETS = Object.freeze([
    'modern_office',
    'office_1970s',
    'warehouse_dispatch',
    'datacenter_noc',
    'trading_desk',
    'wet_lab_clinic',
    'factory_cnc_cell',
    'creative_studio',
    'social_coworking',
    'piano_conservatory',
    'written_exam_hall',
    'electronics_workbench',
    'everyday_manipulation',
]);

export const WORKPLACE_METADATA = Object.freeze({
    modern_office: {
        title: 'AI-Native Engineering Office (2026)',
        domain: 'Software Engineering & Operations',
        theme: 'modern_office',
        acousticProfile: 'office',
        hasComputer: true,
        taskHint: 'echo "deploy_ok" && ls ~/workspace',
    },
    office_1970s: {
        title: '1970s Steel Tanker Desk & CRT Terminal Office',
        domain: 'Retro Mainframe Operations & Clerical Work',
        theme: 'office_1970s',
        acousticProfile: 'office',
        hasComputer: true,
        taskHint: 'echo "TTY01 BATCH JOB 042 COMPLETE"',
    },
    warehouse_dispatch: {
        title: 'Industrial Logistics & Mobile Dispatch Cart Bay',
        domain: 'Supply Chain & WMS Dispatch',
        theme: 'warehouse',
        acousticProfile: 'warehouse',
        hasComputer: true,
        taskHint: 'echo "DISPATCH BAY-4 PALLET-108 OK"',
    },
    datacenter_noc: {
        title: 'Hyperscale Data Center Cold Aisle & KVM Crash-Cart',
        domain: 'Infrastructure & Site Reliability',
        theme: 'datacenter',
        acousticProfile: 'datacenter',
        hasComputer: true,
        taskHint: 'echo "RACK-A05 NVME-SWAP HEALTHY"',
    },
    trading_desk: {
        title: 'Quantitative Finance Triple-Monitor Trading Turret',
        domain: 'Financial Markets & Risk Ops',
        theme: 'trading',
        acousticProfile: 'office',
        hasComputer: true,
        taskHint: 'echo "ORDER FILL SPY 100 @ 598.40"',
    },
    wet_lab_clinic: {
        title: 'Biotech Wet-Lab Island Bench & Clinical LIMS',
        domain: 'Life Sciences, Microbalance & Microscopy',
        theme: 'wet_lab',
        acousticProfile: 'cleanroom',
        hasComputer: true,
        taskHint: 'echo "PLATE-96 ASSAY PASS 99.4%"',
    },
    factory_cnc_cell: {
        title: 'Autonomous Factory 5-Axis CNC Cell & HMI Pedestal',
        domain: 'Precision Manufacturing & CAM',
        theme: 'factory',
        acousticProfile: 'factory',
        hasComputer: true,
        taskHint: 'echo "CNC-01 SPINDLE READY 12000RPM"',
    },
    creative_studio: {
        title: 'Two-Tier Audio Mastering & Creative Production Studio',
        domain: 'Media Production & Sound Engineering',
        theme: 'creative_studio',
        acousticProfile: 'studio',
        hasComputer: true,
        taskHint: 'echo "RENDER SCENE_04 COMPLETE"',
    },
    social_coworking: {
        title: 'Collaborative Communal Café & Coworking Lounge',
        domain: 'Multi-Agent Human-Robot Social Co-Work',
        theme: 'social_coworking',
        acousticProfile: 'office',
        hasComputer: true,
        taskHint: 'echo "SYNC STANDUP NOTES SAVED"',
    },
    piano_conservatory: {
        title: 'Acoustic Piano Conservatory Recital Room',
        domain: 'Dexterous Musical Performance & Acoustics',
        theme: 'piano_conservatory',
        acousticProfile: 'studio',
        hasComputer: false,
        taskHint: 'Play C-major arpeggio across keys pkey-60..pkey-72',
    },
    written_exam_hall: {
        title: 'Maple Examination & Drafting Hall',
        domain: 'Fine Motor Handwriting & Drafting Manipulation',
        theme: 'written_exam_hall',
        acousticProfile: 'office',
        hasComputer: false,
        taskHint: 'Grasp hex-pencil and write solution on exam-notebook',
    },
    electronics_workbench: {
        title: 'Butcher-Block ESD Electronics Repair Workbench',
        domain: 'Circuit Prototyping & Precision Tool Manipulation',
        theme: 'electronics_workbench',
        acousticProfile: 'office',
        hasComputer: false,
        taskHint: 'Actuate bb-tact-switch and drive M3 fastener with phillips-screwdriver',
    },
    everyday_manipulation: {
        title: 'Residential Articulated Cabinet & Home Nook',
        domain: 'Household Articulated Object Manipulation',
        theme: 'everyday_manipulation',
        acousticProfile: 'office',
        hasComputer: false,
        taskHint: 'Open cabinet-door, pull cabinet-drawer, and flip light-switch-toggle',
    },
});

export const HUMAN_LOOKS = Object.freeze({
    maya: {
        body: 'feminine', age_years: 29, ethnicity: { asian: 0.5, caucasian: 0.5 }, height_m: 1.67, weight: 0.45,
        hair_style: 'ponytail', outfit: 'blouse_skirt', footwear: 'black_shoes',
        skin: [0.88, 0.70, 0.58], hair: [0.12, 0.09, 0.07], top: [0.92, 0.94, 0.97], bottom: [0.20, 0.24, 0.32], shoes: [0.14, 0.14, 0.16],
    },
    marcus: {
        body: 'masculine', age_years: 36, ethnicity: { african: 0.8, caucasian: 0.2 }, height_m: 1.79, weight: 0.52, muscle: 0.58,
        hair_style: 'short_fade', outfit: 'suit_tie', footwear: 'leather_shoes',
        skin: [0.44, 0.29, 0.20], hair: [0.07, 0.06, 0.06], top: [0.16, 0.19, 0.26], bottom: [0.14, 0.16, 0.22], shoes: [0.22, 0.14, 0.10],
    },
    priya: {
        body: 'feminine', age_years: 32, ethnicity: { asian: 0.7, caucasian: 0.3 }, height_m: 1.64, weight: 0.48,
        hair_style: 'layered_bob', outfit: 'blouse_skirt', footwear: 'black_shoes',
        skin: [0.68, 0.48, 0.36], hair: [0.08, 0.07, 0.06], top: [0.22, 0.36, 0.52], bottom: [0.15, 0.17, 0.22], shoes: [0.14, 0.14, 0.16],
    },
    devon_hivis: {
        body: 'masculine', age_years: 34, ethnicity: { african: 0.6, caucasian: 0.4 }, height_m: 1.77, weight: 0.56, muscle: 0.62,
        hair_style: 'crop', outfit: 'jacket_jeans', footwear: 'boots',
        skin: [0.56, 0.38, 0.27], hair: [0.09, 0.08, 0.07], top: [0.92, 0.86, 0.12], bottom: [0.22, 0.28, 0.38], shoes: [0.24, 0.18, 0.12],
    },
    elena_ops: {
        body: 'feminine', age_years: 31, ethnicity: { caucasian: 0.8, asian: 0.2 }, height_m: 1.69, weight: 0.48,
        hair_style: 'high_bun', outfit: 'jacket_jeans', footwear: 'boots',
        skin: [0.90, 0.73, 0.61], hair: [0.42, 0.26, 0.14], top: [0.94, 0.52, 0.10], bottom: [0.20, 0.24, 0.32], shoes: [0.18, 0.16, 0.15],
    },
    dr_lin: {
        body: 'feminine', age_years: 35, ethnicity: { asian: 1.0 }, height_m: 1.65, weight: 0.45,
        hair_style: 'bob_sleek', outfit: 'jacket_jeans', footwear: 'white_trainers',
        skin: [0.91, 0.76, 0.64], hair: [0.07, 0.06, 0.06], top: [0.95, 0.97, 0.99], bottom: [0.24, 0.38, 0.52], shoes: [0.92, 0.93, 0.95],
    },
    dr_patel: {
        body: 'masculine', age_years: 41, ethnicity: { asian: 0.6, african: 0.2, caucasian: 0.2 }, height_m: 1.75, weight: 0.54,
        hair_style: 'short_swept', outfit: 'jacket_jeans', footwear: 'black_shoes',
        skin: [0.64, 0.44, 0.32], hair: [0.10, 0.09, 0.08], top: [0.94, 0.96, 0.98], bottom: [0.20, 0.24, 0.30], shoes: [0.14, 0.14, 0.16],
    },
    sam_sre: {
        body: 'masculine', age_years: 28, ethnicity: { caucasian: 1.0 }, height_m: 1.76, weight: 0.48,
        hair_style: 'short_swept', outfit: 'crew_tee_jeans', footwear: 'blue_trainers',
        skin: [0.92, 0.74, 0.62], hair: [0.36, 0.24, 0.14], top: [0.22, 0.34, 0.50], bottom: [0.20, 0.24, 0.32], shoes: [0.22, 0.42, 0.68],
    },
    aisha_sre: {
        body: 'feminine', age_years: 27, ethnicity: { african: 0.9, caucasian: 0.1 }, height_m: 1.68, weight: 0.50,
        hair_style: 'braid', outfit: 'fitted_tee_jeans', footwear: 'white_trainers',
        skin: [0.34, 0.22, 0.16], hair: [0.07, 0.06, 0.06], top: [0.20, 0.54, 0.64], bottom: [0.22, 0.25, 0.32], shoes: [0.92, 0.93, 0.95],
    },
    sora_creative: {
        body: 'feminine', age_years: 26, ethnicity: { asian: 0.8, caucasian: 0.2 }, height_m: 1.66, weight: 0.44,
        hair_style: 'bob', outfit: 'shirt_jeans', footwear: 'white_trainers',
        skin: [0.90, 0.75, 0.63], hair: [0.15, 0.11, 0.09], top: [0.76, 0.42, 0.34], bottom: [0.24, 0.28, 0.36], shoes: [0.92, 0.92, 0.94],
    },
    leo_creative: {
        body: 'masculine', age_years: 30, ethnicity: { caucasian: 0.7, african: 0.3 }, height_m: 1.78, weight: 0.50,
        hair_style: 'curly_coiled', outfit: 'crew_tee_jeans', footwear: 'hiking_shoes',
        skin: [0.76, 0.56, 0.43], hair: [0.14, 0.10, 0.08], top: [0.26, 0.48, 0.66], bottom: [0.28, 0.24, 0.20], shoes: [0.38, 0.30, 0.22],
    },
    arthur_70s: {
        body: 'masculine', age_years: 44, ethnicity: { caucasian: 0.9, african: 0.1 }, height_m: 1.78, weight: 0.55,
        hair_style: 'short_swept', outfit: 'suit_tie', footwear: 'leather_shoes',
        skin: [0.90, 0.73, 0.61], hair: [0.32, 0.22, 0.14], top: [0.54, 0.42, 0.24], bottom: [0.34, 0.27, 0.18], shoes: [0.24, 0.15, 0.10],
    },
    diane_70s: {
        body: 'feminine', age_years: 33, ethnicity: { caucasian: 0.7, asian: 0.3 }, height_m: 1.66, weight: 0.47,
        hair_style: 'layered_bob', outfit: 'blouse_skirt', footwear: 'black_shoes',
        skin: [0.89, 0.72, 0.60], hair: [0.46, 0.28, 0.14], top: [0.82, 0.58, 0.22], bottom: [0.28, 0.34, 0.26], shoes: [0.20, 0.14, 0.11],
    },
});

// ============================================================================
// Internal B-Rep CAD Geometry Helpers & Custom Furniture / Hardware Builders
// ============================================================================

const P = (mesh, color, material = {}) => ({
    local: mesh,
    color,
    material: { roughness: 0.45, metalness: 0.08, ...material },
});

const FRAME_XZ_BACK = (o = [0, 0, 0]) => ({ o, u: [1, 0, 0], v: [0, 0, 1], n: [0, 1, 0] });
const FRAME_XZ_FRONT = (o = [0, 0, 0]) => ({ o, u: [1, 0, 0], v: [0, 0, 1], n: [0, -1, 0] });

const rotZ = deg => {
    const a = (deg * Math.PI) / 360;
    return [0, 0, Math.sin(a), Math.cos(a)];
};

const rotX = deg => {
    const a = (deg * Math.PI) / 360;
    return [Math.sin(a), 0, 0, Math.cos(a)];
};

function shiftPartsZ(parts, dz) {
    if (!dz) return parts;
    return parts.map(p => ({ ...p, local: transformMesh(p.local, { at: [0, 0, dz] }) }));
}

function bodyHalfZ(byId, id, fallback = 0) {
    const b = byId.get(id);
    if (!b?.shape) return fallback;
    if (b.shape.type === 'box') return b.shape.hz ?? fallback;
    if (b.shape.type === 'cylinder') return b.shape.half ?? fallback;
    return fallback;
}

/** Retro 1970s chunky beige CRT terminal monitor (centered at origin, screen faces -Y). */
function buildRetroCrtTerminalCad({ width = 0.42, height = 0.32, depth = 0.28 } = {}) {
    const parts = [];
    const hd = depth * 0.5;
    // Chunky front CRT bezel housing with recessed cathode-tube aperture
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 0, width, height, 0.020, 5),
            holes: [sketchRect(0, 0.008, width - 0.072, height - 0.078, 0.018, 4)],
            depth: 0.055,
            z0: -hd,
            bevel: 0.005,
            frame: FRAME_XZ_BACK(),
        }),
        [0.82, 0.78, 0.67],
        { roughness: 0.48, metalness: 0.06 },
    ));
    // Deep tapered rear cathode tube cowling + vent louvers
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 0, width - 0.020, height - 0.020, 0.022, 4),
            depth: depth - 0.044,
            z0: -hd + 0.041,
            bevel: 0.008,
            draft: 0.036,
            frame: FRAME_XZ_BACK(),
        }),
        [0.78, 0.74, 0.63],
        { roughness: 0.54, metalness: 0.05 },
    ));
    // Dark inner phosphor glass frame backing
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 0.008, width - 0.068, height - 0.074, 0.016, 4),
            depth: 0.018,
            z0: -hd + 0.022,
            frame: FRAME_XZ_BACK(),
        }),
        [0.08, 0.11, 0.09],
        { roughness: 0.16, metalness: 0.12, clearcoat: 0.85 },
    ));
    // Lower chin control strip: rotary contrast/brightness knobs + green power indicator
    for (const kx of [width * 0.22, width * 0.32]) {
        parts.push(P(
            revolveProfile({
                profile: [[0, 0], [0.009, 0], [0.009, 0.011], [0.007, 0.013], [0, 0.013]],
                origin: [kx, -hd - 0.002, -height * 0.5 + 0.020],
                axis: [0, -1, 0],
                segments: 14,
            }),
            [0.24, 0.22, 0.19],
            { roughness: 0.42, metalness: 0.22 },
        ));
    }
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(-width * 0.34, -height * 0.5 + 0.020, 0.014, 0.008, 0.002, 2),
            depth: 0.006,
            z0: -hd - 0.004,
            frame: FRAME_XZ_BACK(),
        }),
        [0.12, 0.92, 0.34],
        { roughness: 0.18, emissive: [0.12, 0.92, 0.34], emissiveIntensity: 1.5 },
    ));
    return parts;
}

/** Heavy swivel pedestal base for 1970s CRT (bottom flush at z = -0.012). */
function buildRetroCrtPedestalCad() {
    return [
        P(
            revolveProfile({
                profile: [
                    [0, -0.012], [0.145, -0.012], [0.145, 0.004], [0.125, 0.018],
                    [0.088, 0.028], [0.088, 0.068], [0.122, 0.078], [0, 0.078],
                ],
                segments: 24,
            }),
            [0.74, 0.70, 0.60],
            { roughness: 0.50, metalness: 0.08 },
        ),
    ];
}

/** 1970s olive-steel tanker desk pedestal bank (3 drawers + chrome pulls, base flush at z = 0). */
function buildTankerDeskPedestalCad({ width = 0.40, depth = 0.70, height = 0.704 } = {}) {
    const parts = [];
    const hd = depth * 0.5;
    // Recessed tubular chrome leveling legs + main olive-steel carcass
    const chrome = [];
    for (const sx of [-width * 0.40, width * 0.40]) {
        for (const sy of [-hd + 0.06, hd - 0.06]) {
            chrome.push(revolveProfile({
                profile: [[0, 0], [0.016, 0], [0.016, 0.014], [0.012, 0.016], [0.012, 0.072], [0, 0.072]],
                origin: [sx, sy, 0],
                segments: 14,
            }));
        }
    }
    const body = extrudeSketch({
        outer: sketchRect(0, 0, width, depth, 0.010, 3),
        depth: height - 0.068,
        z0: 0.068,
        bevel: 0.004,
    });
    const drawerFaces = [];
    const zCenters = [0.20, 0.41, 0.59];
    const zHeights = [0.21, 0.17, 0.15];
    for (let i = 0; i < 3; i++) {
        drawerFaces.push(extrudeSketch({
            outer: sketchRect(0, zCenters[i], width - 0.036, zHeights[i], 0.004, 3),
            depth: 0.016,
            z0: 0,
            bevel: 0.003,
            frame: FRAME_XZ_FRONT([0, -hd, 0]),
        }));
        // Chrome pull handle on each drawer
        chrome.push(sweepTube({
            points: [
                [-0.055, -hd - 0.012, zCenters[i]],
                [-0.055, -hd - 0.032, zCenters[i]],
                [0.055, -hd - 0.032, zCenters[i]],
                [0.055, -hd - 0.012, zCenters[i]],
            ],
            radius: 0.005,
            bendRadius: 0.008,
            sides: 10,
        }));
    }
    parts.push(P(body, [0.32, 0.36, 0.28], { roughness: 0.46, metalness: 0.42 }));
    parts.push(P(mergeMeshes(drawerFaces), [0.35, 0.39, 0.31], { roughness: 0.42, metalness: 0.46 }));
    parts.push(P(mergeMeshes(chrome), [0.80, 0.83, 0.87], { roughness: 0.20, metalness: 0.92 }));
    return parts;
}

/** 1970s 4-drawer vertical steel filing cabinet (base flush at z = 0, front faces -Y). */
function buildSteelFilingCabinetCad({ width = 0.46, depth = 0.62, height = 1.32 } = {}) {
    const parts = [];
    const hd = depth * 0.5;
    parts.push(P(
        extrudeSketch({ outer: sketchRect(0, 0, width, depth, 0.008, 3), depth: height, z0: 0, bevel: 0.004 }),
        [0.33, 0.37, 0.29],
        { roughness: 0.44, metalness: 0.48 },
    ));
    const faces = [];
    const chrome = [];
    for (let i = 0; i < 4; i++) {
        const cz = 0.19 + i * 0.305;
        faces.push(extrudeSketch({
            outer: sketchRect(0, cz, width - 0.038, 0.275, 0.004, 3),
            depth: 0.014,
            z0: 0,
            bevel: 0.003,
            frame: FRAME_XZ_FRONT([0, -hd, 0]),
        }));
        chrome.push(sweepTube({
            points: [[-0.06, -hd - 0.012, cz + 0.04], [-0.06, -hd - 0.034, cz + 0.04], [0.06, -hd - 0.034, cz + 0.04], [0.06, -hd - 0.012, cz + 0.04]],
            radius: 0.005,
            bendRadius: 0.008,
            sides: 10,
        }));
        chrome.push(extrudeSketch({
            outer: sketchRect(0, cz - 0.045, 0.095, 0.045, 0.003, 2),
            holes: [sketchRect(0, cz - 0.045, 0.075, 0.028, 0.002, 2)],
            depth: 0.005,
            z0: 0,
            frame: FRAME_XZ_FRONT([0, -hd - 0.014, 0]),
        }));
    }
    parts.push(P(mergeMeshes(faces), [0.36, 0.40, 0.32], { roughness: 0.40, metalness: 0.50 }));
    parts.push(P(mergeMeshes(chrome), [0.80, 0.83, 0.88], { roughness: 0.20, metalness: 0.92 }));
    return parts;
}

/** Rolling tubular-steel industrial logistics dispatch cart (base flush at z = 0, top deck at z = 0.740). */
function buildIndustrialDispatchCartCad({ width = 0.72, depth = 0.54, topZ = 0.740 } = {}) {
    const parts = [];
    const hw = width * 0.5, hd = depth * 0.5;
    const steelFrame = [];
    const wheelMeshes = [];
    const chromeForks = [];
    const cartonMeshes = [];

    // 4 swivel rubber caster wheels flush at z = 0 + steel caster forks
    for (const sx of [-hw + 0.065, hw - 0.065]) {
        for (const sy of [-hd + 0.065, hd - 0.065]) {
            wheelMeshes.push(revolveProfile({
                profile: [[0, -0.018], [0.048, -0.018], [0.048, 0.018], [0, 0.018]],
                origin: [sx, sy, 0.048],
                axis: [1, 0, 0],
                segments: 18,
            }));
            chromeForks.push(extrudeSketch({
                outer: sketchRect(sx, sy, 0.056, 0.056, 0.006, 2),
                depth: 0.058,
                z0: 0.062,
            }));
            // Vertical tubular corner post rising to deck
            steelFrame.push(sweepTube({
                points: [[sx, sy, 0.115], [sx, sy, topZ - 0.018]],
                radius: 0.016,
                sides: 12,
            }));
        }
    }
    // Lower steel shelf tray (z = 0.19 m) + upper rimmed work deck (top at z = topZ)
    steelFrame.push(extrudeSketch({
        outer: sketchRect(0, 0, width - 0.02, depth - 0.02, 0.010, 3),
        depth: 0.024,
        z0: 0.19,
        bevel: 0.003,
    }));
    steelFrame.push(extrudeSketch({
        outer: sketchRect(0, 0, width, depth, 0.012, 4),
        depth: 0.032,
        z0: topZ - 0.032,
        bevel: 0.004,
    }));
    // Tubular ergonomic push handles on left & right ends rising above deck
    for (const side of [-1, 1]) {
        const px = side * (hw - 0.022);
        chromeForks.push(sweepTube({
            points: [
                [px, -hd + 0.065, topZ - 0.01],
                [px + side * 0.055, -hd + 0.065, topZ + 0.16],
                [px + side * 0.055, hd - 0.065, topZ + 0.16],
                [px, hd - 0.065, topZ - 0.01],
            ],
            radius: 0.013,
            bendRadius: 0.040,
            sides: 12,
        }));
    }
    // Corrugated shipping cartons resting cleanly on lower shelf (z = 0.214 .. 0.49)
    cartonMeshes.push(extrudeSketch({ outer: sketchRect(-0.14, 0.0, 0.28, 0.36, 0.005, 2), depth: 0.28, z0: 0.214, bevel: 0.003 }));
    cartonMeshes.push(extrudeSketch({ outer: sketchRect(0.16, 0.02, 0.24, 0.32, 0.005, 2), depth: 0.24, z0: 0.214, bevel: 0.003 }));

    parts.push(P(mergeMeshes(steelFrame), [0.22, 0.29, 0.38], { roughness: 0.42, metalness: 0.62 }));
    parts.push(P(mergeMeshes(chromeForks), [0.76, 0.79, 0.84], { roughness: 0.24, metalness: 0.88 }));
    parts.push(P(mergeMeshes(wheelMeshes), [0.10, 0.11, 0.13], { roughness: 0.84, metalness: 0.06 }));
    parts.push(P(mergeMeshes(cartonMeshes), [0.66, 0.51, 0.33], { roughness: 0.88, metalness: 0.0 }));
    return parts;
}

/** Ruggedized industrial warehouse WMS terminal display (centered at origin). */
function buildRuggedTerminalCad({ width = 0.40, height = 0.27, depth = 0.042 } = {}) {
    const parts = [];
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 0, width + 0.026, height + 0.026, 0.016, 4),
            holes: [sketchRect(0, 0, width - 0.026, height - 0.026, 0.004, 2)],
            depth,
            z0: -depth * 0.5,
            bevel: 0.005,
            frame: FRAME_XZ_BACK(),
        }),
        [0.92, 0.72, 0.08],
        { roughness: 0.52, metalness: 0.12 },
    ));
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 0, width - 0.014, height - 0.014, 0.008, 3),
            depth: depth - 0.008,
            z0: -depth * 0.5 + 0.008,
            frame: FRAME_XZ_BACK(),
        }),
        [0.14, 0.16, 0.19],
        { roughness: 0.36, metalness: 0.45 },
    ));
    return parts;
}

/** Heavy vertical tubular steel monitor mast (bottom flush at z = -0.006). */
function buildVerticalMastStandCad({ height = 0.36 } = {}) {
    return [
        P(
            extrudeSketch({ outer: sketchRect(0, 0, 0.16, 0.14, 0.010, 3), depth: 0.014, z0: -0.006, bevel: 0.002 }),
            [0.18, 0.20, 0.24],
            { roughness: 0.38, metalness: 0.78 },
        ),
        P(
            revolveProfile({
                profile: [[0, 0.006], [0.022, 0.006], [0.022, height], [0, height]],
                origin: [0, 0.025, 0],
                segments: 18,
            }),
            [0.68, 0.72, 0.78],
            { roughness: 0.24, metalness: 0.90 },
        ),
        P(
            extrudeSketch({ outer: sketchRect(0, height - 0.03, 0.10, 0.09, 0.008, 3), depth: 0.022, z0: 0.004, bevel: 0.003, frame: FRAME_XZ_BACK() }),
            [0.16, 0.18, 0.22],
            { roughness: 0.36, metalness: 0.76 },
        ),
    ];
}

/** Narrow rolling aluminum ESD KVM crash-cart for datacenter cold aisle (base flush at z = 0, top at z = 0.740). */
function buildKvmCrashCartCad({ width = 0.62, depth = 0.46, topZ = 0.740 } = {}) {
    const parts = [];
    const hw = width * 0.5, hd = depth * 0.5;
    const aluParts = [];
    const wheels = [];
    const trayParts = [];

    for (const sx of [-hw + 0.055, hw - 0.055]) {
        for (const sy of [-hd + 0.055, hd - 0.055]) {
            wheels.push(revolveProfile({
                profile: [[0, -0.014], [0.038, -0.014], [0.038, 0.014], [0, 0.014]],
                origin: [sx, sy, 0.038],
                axis: [1, 0, 0],
                segments: 16,
            }));
            aluParts.push(extrudeSketch({
                outer: sketchRect(sx, sy, 0.032, 0.032, 0.004, 2),
                depth: topZ - 0.088,
                z0: 0.068,
            }));
        }
    }
    // Lower equipment shelf + spare NVMe drive tray
    aluParts.push(extrudeSketch({ outer: sketchRect(0, 0, width - 0.03, depth - 0.03, 0.008, 3), depth: 0.018, z0: 0.24, bevel: 0.002 }));
    trayParts.push(extrudeSketch({ outer: sketchRect(0, 0, 0.34, 0.26, 0.006, 2), depth: 0.044, z0: 0.258, bevel: 0.003 }));
    // ESD aluminum top deck with recessed blue ESD mat trim
    aluParts.push(extrudeSketch({ outer: sketchRect(0, 0, width, depth, 0.010, 4), depth: 0.024, z0: topZ - 0.024, bevel: 0.003 }));
    // Front/side chrome crash-cart push bar
    aluParts.push(sweepTube({
        points: [
            [-hw + 0.04, hd - 0.04, topZ],
            [-hw + 0.04, hd + 0.05, topZ + 0.14],
            [hw - 0.04, hd + 0.05, topZ + 0.14],
            [hw - 0.04, hd - 0.04, topZ],
        ],
        radius: 0.011,
        bendRadius: 0.035,
        sides: 10,
    }));

    parts.push(P(mergeMeshes(aluParts), [0.70, 0.74, 0.80], { roughness: 0.28, metalness: 0.86 }));
    parts.push(P(mergeMeshes(trayParts), [0.16, 0.19, 0.24], { roughness: 0.38, metalness: 0.65 }));
    parts.push(P(mergeMeshes(wheels), [0.10, 0.11, 0.14], { roughness: 0.82, metalness: 0.08 }));
    return parts;
}

/** Compact 15" KVM flip-up monitor CAD (centered at origin). */
function buildKvmMonitorCad({ width = 0.36, height = 0.24, depth = 0.018 } = {}) {
    return buildStudioMonitorCad({ width, height, depth });
}

/** Wide 1.92 m dark walnut quant trading turret legs + privacy panel (base flush at z = 0). */
function buildTradingTurretFrameCad({ width = 1.92, depth = 0.80, topZ = 0.740 } = {}) {
    const parts = [];
    const steel = [];
    const h = topZ - 0.036;
    for (const sx of [-width * 0.44, width * 0.44]) {
        // Tapered steel truss A-legs flush at z = 0
        steel.push(extrudeSketch({ outer: sketchRect(sx, 0, 0.052, depth - 0.10, 0.008, 3), depth: 0.020, z0: 0, bevel: 0.002 }));
        steel.push(sweepTube({ points: [[sx, -depth * 0.36, 0.018], [sx, -depth * 0.20, h]], radius: 0.024, sides: 10 }));
        steel.push(sweepTube({ points: [[sx, depth * 0.36, 0.018], [sx, depth * 0.20, h]], radius: 0.024, sides: 10 }));
        steel.push(sweepTube({ points: [[sx, -depth * 0.28, h * 0.48], [sx, depth * 0.28, h * 0.48]], radius: 0.016, sides: 8 }));
    }
    // Under-desk structural longitudinal beam
    steel.push(extrudeSketch({ outer: sketchRect(0, 0.08, width * 0.88, 0.055, 0.004, 2), depth: 0.045, z0: h - 0.045 }));
    // Perforated acoustic rear modesty panel
    const modesty = extrudeSketch({
        outer: sketchRect(0, h - 0.22, width * 0.86, 0.36, 0.008, 3),
        depth: 0.018,
        z0: depth * 0.34,
        bevel: 0.003,
        frame: FRAME_XZ_BACK(),
    });
    parts.push(P(mergeMeshes(steel), [0.14, 0.16, 0.20], { roughness: 0.34, metalness: 0.76 }));
    parts.push(P(modesty, [0.20, 0.23, 0.28], { roughness: 0.78, metalness: 0.08 }));
    return parts;
}

/** Chemical-resistant black phenolic & brushed-stainless island wet-lab bench (base flush at z = 0). */
function buildLabIslandBenchCad({ width = 1.20, depth = 0.78, height = 0.800 } = {}) {
    const parts = [];
    const hw = width * 0.5, hd = depth * 0.5;
    const stainless = [];
    for (const sx of [-hw + 0.06, hw - 0.06]) {
        for (const sy of [-hd + 0.06, hd - 0.06]) {
            stainless.push(revolveProfile({
                profile: [[0, 0], [0.028, 0], [0.028, 0.012], [0.020, 0.016], [0.020, height - 0.036], [0, height - 0.036]],
                origin: [sx, sy, 0],
                segments: 16,
            }));
        }
    }
    // Perimeter stainless frame + lower reagent shelf at z = 0.22 m
    stainless.push(extrudeSketch({ outer: sketchRect(0, 0, width - 0.08, depth - 0.08, 0.008, 3), depth: 0.022, z0: 0.22, bevel: 0.002 }));
    stainless.push(extrudeSketch({ outer: sketchRect(0, 0, width - 0.04, depth - 0.04, 0.006, 3), depth: 0.038, z0: height - 0.074 }));
    // Thick black chemical-resistant phenolic resin slab with raised spill rim
    const phenolic = extrudeSketch({
        outer: sketchRect(0, 0, width, depth, 0.010, 4),
        depth: 0.036,
        z0: height - 0.036,
        bevel: 0.004,
    });
    parts.push(P(mergeMeshes(stainless), [0.76, 0.80, 0.85], { roughness: 0.24, metalness: 0.90 }));
    parts.push(P(phenolic, [0.13, 0.14, 0.16], { roughness: 0.26, metalness: 0.08, clearcoat: 0.35 }));
    return parts;
}

/** Borosilicate Schott GL45 glass reagent bottle with screw cap & colored liquid (base flush at z = 0). */
function buildReagentBottleCad({ liquidColor = [0.18, 0.62, 0.84], capColor = [0.12, 0.36, 0.78] } = {}) {
    const glass = revolveProfile({
        profile: [
            [0, 0], [0.034, 0], [0.036, 0.006], [0.036, 0.095],
            [0.028, 0.116], [0.018, 0.124], [0.018, 0.140], [0, 0.140],
        ],
        segments: 22,
    });
    const liquid = revolveProfile({
        profile: [[0, 0.005], [0.032, 0.005], [0.032, 0.072], [0, 0.072]],
        segments: 20,
    });
    const cap = revolveProfile({
        profile: [[0, 0.132], [0.021, 0.132], [0.021, 0.156], [0.019, 0.158], [0, 0.158]],
        segments: 20,
    });
    return [
        P(glass, [0.84, 0.92, 0.96], { roughness: 0.08, metalness: 0.04, clearcoat: 0.95, opacity: 0.36 }),
        P(liquid, liquidColor, { roughness: 0.14, metalness: 0.02, opacity: 0.78 }),
        P(cap, capColor, { roughness: 0.42, metalness: 0.04 }),
    ];
}

/** Cleanroom white/silver articulated LIMS post-arm stand (bottom flush at z = -0.006). */
function buildArticulatedPostArmCad({ height = 0.26 } = {}) {
    return [
        P(
            revolveProfile({
                profile: [[0, -0.006], [0.068, -0.006], [0.068, 0.010], [0.022, 0.016], [0.022, height], [0, height]],
                segments: 20,
            }),
            [0.80, 0.84, 0.88],
            { roughness: 0.22, metalness: 0.88 },
        ),
        P(
            sweepTube({
                points: [[0, 0, height - 0.02], [-0.07, -0.02, height], [-0.14, -0.04, height]],
                radius: 0.014,
                bendRadius: 0.025,
                sides: 12,
            }),
            [0.92, 0.95, 0.98],
            { roughness: 0.28, metalness: 0.25 },
        ),
    ];
}

/** Floor-bolted heavy steel industrial CNC HMI pedestal (base flush at z = 0, top shelf at z = 0.740). */
function buildCncPedestalCad({ width = 0.68, depth = 0.48, topZ = 0.740 } = {}) {
    const parts = [];
    // Bolted steel floor anchor plate + 4 corner hex anchor bolts
    const basePlate = extrudeSketch({ outer: sketchRect(0, 0, 0.52, 0.42, 0.012, 3), depth: 0.018, z0: 0, bevel: 0.003 });
    const bolts = [];
    for (const bx of [-0.21, 0.21]) for (const by of [-0.16, 0.16]) {
        bolts.push(revolveProfile({ profile: [[0, 0.018], [0.012, 0.018], [0.012, 0.032], [0, 0.032]], origin: [bx, by, 0], segments: 6 }));
    }
    // Welded structural steel pedestal column
    const col = extrudeSketch({ outer: sketchRect(0, 0.04, 0.20, 0.16, 0.012, 3), depth: topZ - 0.088, z0: 0.018, bevel: 0.004 });
    // Angled steel operator console enclosure (flat keyboard shelf at z = topZ, chamfered front lip)
    const consoleHead = extrudeSketch({ outer: sketchRect(0, 0, width, depth, 0.012, 4), depth: 0.072, z0: topZ - 0.072, bevel: 0.005 });
    // Yellow safety hazard trim strip along front lip of console
    const trim = extrudeSketch({
        outer: sketchRect(0, topZ - 0.036, width - 0.02, 0.024, 0.002, 2),
        depth: 0.006,
        z0: 0,
        frame: FRAME_XZ_FRONT([0, -depth * 0.5, 0]),
    });
    parts.push(P(mergeMeshes([basePlate, col, consoleHead]), [0.22, 0.25, 0.30], { roughness: 0.42, metalness: 0.64 }));
    parts.push(P(mergeMeshes(bolts), [0.76, 0.79, 0.84], { roughness: 0.24, metalness: 0.90 }));
    parts.push(P(trim, [0.94, 0.76, 0.08], { roughness: 0.36, metalness: 0.20 }));
    return parts;
}

/** Heavy steel industrial CNC HMI monitor with integrated bezel softkeys (centered at origin). */
function buildCncHmiScreenCad({ width = 0.40, height = 0.28, depth = 0.036 } = {}) {
    const parts = [];
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 0, width + 0.044, height + 0.032, 0.010, 3),
            holes: [sketchRect(0, 0, width - 0.016, height - 0.016, 0.003, 2)],
            depth,
            z0: -depth * 0.5,
            bevel: 0.004,
            frame: FRAME_XZ_BACK(),
        }),
        [0.18, 0.20, 0.25],
        { roughness: 0.38, metalness: 0.65 },
    ));
    const softkeys = [];
    for (let i = 0; i < 6; i++) {
        const kz = -0.095 + i * 0.038;
        softkeys.push(extrudeSketch({
            outer: sketchRect(width * 0.5 + 0.008, kz, 0.014, 0.020, 0.002, 2),
            depth: 0.008,
            z0: -depth * 0.5 - 0.004,
            frame: FRAME_XZ_BACK(),
        }));
    }
    parts.push(P(mergeMeshes(softkeys), [0.34, 0.54, 0.80], { roughness: 0.44, metalness: 0.15 }));
    return parts;
}

/** Lathe-revolved yellow-housing red mushroom Emergency Stop button (base flush at z = 0). */
function buildEstopCad() {
    const box = extrudeSketch({ outer: sketchRect(0, 0, 0.086, 0.086, 0.008, 3), depth: 0.046, z0: 0, bevel: 0.004 });
    const collar = revolveProfile({
        profile: [[0, 0.046], [0.024, 0.046], [0.024, 0.056], [0.012, 0.056], [0.012, 0.066], [0, 0.066]],
        segments: 20,
    });
    const mushroom = revolveProfile({
        profile: [[0, 0.062], [0.012, 0.062], [0.028, 0.068], [0.030, 0.078], [0.024, 0.085], [0.012, 0.088], [0, 0.089]],
        segments: 24,
    });
    return [
        P(box, [0.94, 0.76, 0.08], { roughness: 0.38, metalness: 0.15 }),
        P(collar, [0.12, 0.13, 0.15], { roughness: 0.50, metalness: 0.25 }),
        P(mushroom, [0.88, 0.10, 0.12], { roughness: 0.24, metalness: 0.06, clearcoat: 0.65 }),
    ];
}

/** Raised walnut audio studio outboard meter bridge with twin 19" rack bays & VU meters (base flush at z = 0). */
function buildStudioMeterBridgeCad({ width = 1.56, depth = 0.26, height = 0.150 } = {}) {
    const parts = [];
    const hw = width * 0.5, hd = depth * 0.5;
    // Walnut top deck & side cheeks
    const wood = [
        extrudeSketch({ outer: sketchRect(0, 0, width, depth, 0.008, 3), depth: 0.024, z0: height - 0.024, bevel: 0.003 }),
        extrudeSketch({ outer: sketchRect(0, height * 0.5, depth, height, 0.005, 2), depth: 0.028, z0: -hw, frame: FRAME_YZ() }),
        extrudeSketch({ outer: sketchRect(0, height * 0.5, depth, height, 0.005, 2), depth: 0.028, z0: hw - 0.028, frame: FRAME_YZ() }),
        extrudeSketch({ outer: sketchRect(0, height * 0.5, depth, height, 0.005, 2), depth: 0.024, z0: -0.012, frame: FRAME_YZ() }),
    ];
    // Twin dark-anodized 19" outboard faceplate panels + rotary preamp knobs + glowing amber VU windows!
    const faceplates = [];
    const knobs = [];
    const vuGlow = [];
    for (const rx of [-0.38, 0.38]) {
        faceplates.push(extrudeSketch({
            outer: sketchRect(rx, height * 0.44, 0.48, height - 0.032, 0.004, 2),
            depth: 0.016,
            z0: 0,
            frame: FRAME_XZ_FRONT([0, -hd + 0.020, 0]),
        }));
        vuGlow.push(extrudeSketch({
            outer: sketchRect(rx - 0.13, height * 0.46, 0.095, 0.052, 0.004, 2),
            depth: 0.008,
            z0: 0,
            frame: FRAME_XZ_FRONT([0, -hd + 0.005, 0]),
        }));
        for (let k = 0; k < 5; k++) {
            knobs.push(revolveProfile({
                profile: [[0, 0], [0.011, 0], [0.011, 0.016], [0.009, 0.018], [0, 0.018]],
                origin: [rx - 0.02 + k * 0.052, -hd + 0.004, height * 0.44],
                axis: [0, -1, 0],
                segments: 14,
            }));
        }
    }
    parts.push(P(mergeMeshes(wood), [0.36, 0.24, 0.16], { roughness: 0.42, metalness: 0.04, clearcoat: 0.22 }));
    parts.push(P(mergeMeshes(faceplates), [0.14, 0.15, 0.18], { roughness: 0.36, metalness: 0.68 }));
    parts.push(P(mergeMeshes(knobs), [0.78, 0.80, 0.85], { roughness: 0.24, metalness: 0.88 }));
    parts.push(P(mergeMeshes(vuGlow), [0.98, 0.72, 0.24], { roughness: 0.18, emissive: [0.98, 0.70, 0.22], emissiveIntensity: 1.5 }));
    return parts;
}

/** Tactile MIDI/DAW controller surface (8 velocity pads + 4 faders + 8 rotary encoders, base flush at z = 0). */
function buildMidiControllerCad() {
    const parts = [];
    parts.push(P(
        extrudeSketch({ outer: sketchRect(0, 0, 0.30, 0.19, 0.010, 4), depth: 0.022, z0: 0, bevel: 0.003 }),
        [0.14, 0.15, 0.18],
        { roughness: 0.38, metalness: 0.45 },
    ));
    const pads = [];
    for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++) {
        pads.push(extrudeSketch({
            outer: sketchRect(-0.10 + c * 0.042, -0.044 + r * 0.042, 0.032, 0.032, 0.004, 2),
            depth: 0.005,
            z0: 0.022,
        }));
    }
    const encoders = [];
    for (let i = 0; i < 4; i++) {
        encoders.push(revolveProfile({
            profile: [[0, 0.022], [0.009, 0.022], [0.009, 0.036], [0, 0.036]],
            origin: [-0.095 + i * 0.044, 0.056, 0],
            segments: 14,
        }));
    }
    const faders = [];
    for (let i = 0; i < 3; i++) {
        faders.push(extrudeSketch({
            outer: sketchRect(0.068 + i * 0.034, -0.01 + (i - 1) * 0.018, 0.014, 0.022, 0.002, 2),
            depth: 0.012,
            z0: 0.022,
        }));
    }
    parts.push(P(mergeMeshes(pads), [0.96, 0.48, 0.18], { roughness: 0.30, emissive: [0.96, 0.44, 0.14], emissiveIntensity: 0.9 }));
    parts.push(P(mergeMeshes(encoders), [0.76, 0.79, 0.84], { roughness: 0.24, metalness: 0.88 }));
    parts.push(P(mergeMeshes(faders), [0.88, 0.90, 0.93], { roughness: 0.28, metalness: 0.65 }));
    return parts;
}

/** Sleek CNC unibody silver aluminum laptop display lid (centered at origin). */
export function buildLaptopDisplayLidCad({ width = 0.34, height = 0.22, depth = 0.007 } = {}) {
    const parts = [];
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 0, width, height, 0.010, 4),
            depth: depth - 0.002,
            z0: -depth * 0.5 + 0.002,
            bevel: 0.0015,
            frame: FRAME_XZ_BACK(),
        }),
        [0.78, 0.80, 0.84],
        { roughness: 0.22, metalness: 0.88 },
    ));
    parts.push(P(
        extrudeSketch({
            outer: sketchRect(0, 0, width - 0.004, height - 0.004, 0.008, 4),
            holes: [sketchRect(0, 0.004, width - 0.018, height - 0.024, 0.002, 2)],
            depth: 0.0025,
            z0: -depth * 0.5,
            frame: FRAME_XZ_BACK(),
        }),
        [0.06, 0.07, 0.09],
        { roughness: 0.12, metalness: 0.15, clearcoat: 0.75 },
    ));
    return parts;
}

/** Sleek laptop aluminum base chassis + recessed glass trackpad + clutch hinge (centered at z = 0). */
export function buildLaptopBaseChassisCad({ width = 0.34, depth = 0.225, thickness = 0.012 } = {}) {
    const ht = thickness * 0.5;
    return [
        P(
            extrudeSketch({
                outer: sketchRect(0, -0.020, width, depth, 0.012, 4),
                depth: thickness,
                z0: -ht,
                bevel: 0.0022,
            }),
            [0.78, 0.80, 0.84],
            { roughness: 0.24, metalness: 0.88 },
        ),
        // Recessed haptic glass trackpad in front of keyboard
        P(
            extrudeSketch({
                outer: sketchRect(0, -0.088, 0.118, 0.068, 0.006, 3),
                depth: 0.0015,
                z0: ht - 0.0005,
            }),
            [0.64, 0.67, 0.72],
            { roughness: 0.18, metalness: 0.35 },
        ),
        // Anodized dark-grey clutch hinge barrel along rear edge
        P(
            revolveProfile({
                profile: [[0, -0.115], [0.0065, -0.115], [0.0065, 0.115], [0, 0.115]],
                origin: [0, 0.088, ht],
                axis: [1, 0, 0],
                segments: 16,
            }),
            [0.16, 0.17, 0.20],
            { roughness: 0.32, metalness: 0.65 },
        ),
    ];
}

/** Wide 2.10 m communal café trestle legs (base flush at z = 0). */
function buildCafeTrestleLegsCad({ width = 2.10, depth = 0.94, topZ = 0.740 } = {}) {
    const h = topZ - 0.036;
    const oakLegs = [];
    const steelBraces = [];
    for (const sx of [-width * 0.40, width * 0.40]) {
        for (const sy of [-1, 1]) {
            oakLegs.push(sweepTube({
                points: [[sx, sy * (depth * 0.38), 0], [sx * 0.94, sy * (depth * 0.24), h]],
                radius: 0.026,
                sides: 10,
            }));
        }
        steelBraces.push(sweepTube({ points: [[sx * 0.97, -depth * 0.32, 0.26], [sx * 0.97, depth * 0.32, 0.26]], radius: 0.014, sides: 8 }));
    }
    steelBraces.push(sweepTube({ points: [[-width * 0.38, 0, 0.26], [width * 0.38, 0, 0.26]], radius: 0.015, sides: 8 }));
    return [
        P(mergeMeshes(oakLegs), [0.74, 0.59, 0.42], { roughness: 0.48, metalness: 0.02 }),
        P(mergeMeshes(steelBraces), [0.90, 0.91, 0.92], { roughness: 0.34, metalness: 0.55 }),
    ];
}

/** Individual articulated piano key B-rep mesh (centered at origin). */
function buildPianoKeyCad({ hx, hy, hz, isSharp = false } = {}) {
    const mesh = extrudeSketch({
        outer: sketchRect(0, 0, hx * 2, hy * 2, isSharp ? 0.0012 : 0.0016, 2),
        depth: hz * 2,
        z0: -hz,
        bevel: isSharp ? 0.0014 : 0.0018,
        draft: isSharp ? 0.0012 : 0.0,
    });
    return [
        P(
            mesh,
            isSharp ? [0.06, 0.06, 0.08] : [0.96, 0.94, 0.88],
            isSharp
                ? { roughness: 0.24, metalness: 0.04, clearcoat: 0.42 }
                : { roughness: 0.20, metalness: 0.02, clearcoat: 0.52 },
        ),
    ];
}

/** Satin-ebony conservatory piano bench with tufted leather cushion (base flush at z = 0). */
function buildPianoBenchCad({ width = 0.68, depth = 0.34, height = 0.48 } = {}) {
    const hw = width * 0.5, hd = depth * 0.5;
    const ebony = [];
    for (const sx of [-hw + 0.045, hw - 0.045]) for (const sy of [-hd + 0.045, hd - 0.045]) {
        ebony.push(revolveProfile({
            profile: [[0, 0], [0.014, 0], [0.016, 0.08], [0.022, height - 0.08], [0.024, height - 0.04], [0, height - 0.04]],
            origin: [sx, sy, 0],
            segments: 16,
        }));
    }
    ebony.push(extrudeSketch({ outer: sketchRect(0, 0, width - 0.02, depth - 0.02, 0.008, 3), depth: 0.062, z0: height - 0.10, bevel: 0.003 }));
    const cushion = extrudeSketch({ outer: sketchRect(0, 0, width, depth, 0.018, 4), depth: 0.042, z0: height - 0.042, bevel: 0.012 });
    return [
        P(mergeMeshes(ebony), [0.07, 0.075, 0.09], { roughness: 0.16, metalness: 0.05, clearcoat: 0.85 }),
        P(cushion, [0.16, 0.13, 0.12], { roughness: 0.58, metalness: 0.04 }),
    ];
}

/** Solid maple examination / drafting table with tapered legs & apron (base flush at z = 0, top at z = 0.740). */
function buildMapleExamTableCad({ width = 1.12, depth = 0.68, topZ = 0.740 } = {}) {
    const hw = width * 0.5, hd = depth * 0.5;
    const maple = [];
    const brass = [];
    for (const sx of [-hw + 0.065, hw - 0.065]) for (const sy of [-hd + 0.065, hd - 0.065]) {
        brass.push(revolveProfile({
            profile: [[0, 0], [0.017, 0], [0.017, 0.026], [0, 0.026]],
            origin: [sx, sy, 0],
            segments: 14,
        }));
        maple.push(revolveProfile({
            profile: [[0, 0.026], [0.017, 0.026], [0.026, topZ - 0.095], [0.026, topZ - 0.028], [0, topZ - 0.028]],
            origin: [sx, sy, 0],
            segments: 16,
        }));
    }
    // Mortised maple apron
    maple.push(extrudeSketch({
        outer: sketchRect(0, 0, width - 0.10, depth - 0.10, 0.006, 2),
        holes: [sketchRect(0, 0, width - 0.15, depth - 0.15, 0.004, 2)],
        depth: 0.068,
        z0: topZ - 0.096,
    }));
    // Chamfered solid maple desktop slab
    maple.push(extrudeSketch({
        outer: sketchRect(0, 0, width, depth, 0.014, 4),
        depth: 0.030,
        z0: topZ - 0.030,
        bevel: 0.004,
    }));
    return [
        P(mergeMeshes(maple), [0.78, 0.64, 0.44], { roughness: 0.42, metalness: 0.02, clearcoat: 0.18 }),
        P(mergeMeshes(brass), [0.84, 0.68, 0.28], { roughness: 0.22, metalness: 0.90 }),
    ];
}

/** Classic wooden bentwood examination chair (base flush at z = 0). */
function buildWoodenExamChairCad() {
    const wood = [];
    for (const sx of [-0.19, 0.19]) for (const sy of [-0.19, 0.19]) {
        wood.push(sweepTube({ points: [[sx, sy, 0], [sx * 0.92, sy * 0.92, 0.44]], radius: 0.016, sides: 10 }));
    }
    wood.push(extrudeSketch({ outer: sketchRect(0, 0, 0.42, 0.42, 0.04, 4), depth: 0.024, z0: 0.435, bevel: 0.006 }));
    for (const sx of [-0.17, 0.17]) {
        wood.push(sweepTube({ points: [[sx, -0.18, 0.44], [sx, -0.21, 0.84]], radius: 0.014, sides: 10 }));
    }
    wood.push(extrudeSketch({
        outer: sketchRect(0, 0.74, 0.39, 0.16, 0.024, 4),
        depth: 0.018,
        z0: -0.22,
        bevel: 0.004,
        frame: FRAME_XZ_BACK(),
    }));
    return [P(mergeMeshes(wood), [0.70, 0.54, 0.34], { roughness: 0.44, metalness: 0.02, clearcoat: 0.15 })];
}

/** Framed academic classroom whiteboard w/ aluminum marker tray & dry-erase markers (centered at origin). */
function buildClassroomWhiteboardCad({ width = 1.90, height = 0.96 } = {}) {
    const frame = extrudeSketch({
        outer: sketchRect(0, 0, width, height, 0.010, 3),
        holes: [sketchRect(0, 0, width - 0.056, height - 0.056, 0.004, 2)],
        depth: 0.026,
        z0: -0.013,
        bevel: 0.003,
        frame: FRAME_XZ_BACK(),
    });
    const surface = extrudeSketch({
        outer: sketchRect(0, 0, width - 0.052, height - 0.052, 0.003, 2),
        depth: 0.012,
        z0: -0.004,
        frame: FRAME_XZ_BACK(),
    });
    const tray = extrudeSketch({
        outer: sketchRect(0, -0.042, width * 0.56, 0.056, 0.004, 2),
        depth: 0.014,
        z0: -height * 0.5 - 0.010,
        bevel: 0.002,
    });
    return [
        P(mergeMeshes([frame, tray]), [0.76, 0.79, 0.84], { roughness: 0.28, metalness: 0.84 }),
        P(surface, [0.96, 0.97, 0.98], { roughness: 0.12, metalness: 0.02, clearcoat: 0.85 }),
    ];
}

/** Heavy butcher-block maple & welded-steel ESD workbench (base flush at z = 0, top at z = 0.740). */
function buildEsdWorkbenchCad({ width = 1.50, depth = 0.76, topZ = 0.740 } = {}) {
    const hw = width * 0.5, hd = depth * 0.5;
    const steel = [];
    for (const sx of [-hw + 0.06, hw - 0.06]) {
        for (const sy of [-hd + 0.06, hd - 0.06]) {
            steel.push(extrudeSketch({ outer: sketchRect(sx, sy, 0.052, 0.052, 0.004, 2), depth: topZ - 0.044, z0: 0 }));
        }
        steel.push(extrudeSketch({ outer: sketchRect(sx, 0, 0.044, depth - 0.12, 0.003, 2), depth: 0.040, z0: 0.20 }));
    }
    steel.push(extrudeSketch({ outer: sketchRect(0, hd - 0.10, width - 0.12, 0.044, 0.003, 2), depth: 0.040, z0: 0.20 }));
    const butcherBlock = extrudeSketch({
        outer: sketchRect(0, 0, width, depth, 0.008, 3),
        depth: 0.044,
        z0: topZ - 0.044,
        bevel: 0.004,
    });
    return [
        P(mergeMeshes(steel), [0.18, 0.21, 0.26], { roughness: 0.42, metalness: 0.68 }),
        P(butcherBlock, [0.74, 0.58, 0.37], { roughness: 0.44, metalness: 0.02, clearcoat: 0.22 }),
    ];
}

/** Rear steel riser shelf + perforated tool pegboard mounted on ESD workbench (base flush at z = 0). */
function buildWorkbenchRiserPegboardCad({ width = 1.46, shelfZ = 0.38, topZ = 0.76 } = {}) {
    const hw = width * 0.5;
    const steel = [];
    for (const sx of [-hw + 0.04, hw - 0.04]) {
        steel.push(extrudeSketch({ outer: sketchRect(sx, 0.08, 0.044, 0.044, 0.003, 2), depth: topZ, z0: 0 }));
    }
    // Upper equipment shelf
    steel.push(extrudeSketch({ outer: sketchRect(0, 0.0, width, 0.26, 0.006, 2), depth: 0.024, z0: shelfZ - 0.024, bevel: 0.003 }));
    // Perforated rear pegboard panel
    const pegboard = extrudeSketch({
        outer: sketchRect(0, (shelfZ + topZ) * 0.5, width - 0.06, topZ - shelfZ - 0.04, 0.005, 2),
        depth: 0.012,
        z0: 0.09,
        frame: FRAME_XZ_BACK(),
    });
    return [
        P(mergeMeshes(steel), [0.20, 0.23, 0.28], { roughness: 0.38, metalness: 0.72 }),
        P(pegboard, [0.28, 0.32, 0.38], { roughness: 0.48, metalness: 0.55 }),
    ];
}

/** Dual-channel digital storage oscilloscope (base flush at z = 0, front faces -Y). */
function buildOscilloscopeCad() {
    const W = 0.31, D = 0.14, H = 0.18;
    const hd = D * 0.5;
    const body = extrudeSketch({ outer: sketchRect(0, 0, W, D, 0.010, 3), depth: H, z0: 0, bevel: 0.004 });
    const screen = extrudeSketch({
        outer: sketchRect(-0.042, H * 0.54, 0.165, 0.115, 0.005, 3),
        depth: 0.008,
        z0: 0,
        frame: FRAME_XZ_FRONT([0, -hd, 0]),
    });
    const knobs = [];
    for (let i = 0; i < 4; i++) {
        knobs.push(revolveProfile({
            profile: [[0, 0], [0.009, 0], [0.009, 0.014], [0, 0.014]],
            origin: [0.085 + (i % 2) * 0.036, -hd - 0.002, 0.055 + Math.floor(i / 2) * 0.055],
            axis: [0, -1, 0],
            segments: 14,
        }));
    }
    return [
        P(body, [0.84, 0.86, 0.89], { roughness: 0.34, metalness: 0.22 }),
        P(screen, [0.08, 0.26, 0.22], { roughness: 0.14, emissive: [0.10, 0.86, 0.56], emissiveIntensity: 0.9 }),
        P(mergeMeshes(knobs), [0.18, 0.20, 0.24], { roughness: 0.40, metalness: 0.45 }),
    ];
}

/** Triple-output bench DC power supply (base flush at z = 0, front faces -Y). */
function buildBenchPsuCad() {
    const W = 0.24, D = 0.20, H = 0.16;
    const hd = D * 0.5;
    const body = extrudeSketch({ outer: sketchRect(0, 0, W, D, 0.008, 3), depth: H, z0: 0, bevel: 0.004 });
    const disp = extrudeSketch({
        outer: sketchRect(0, H * 0.68, 0.17, 0.044, 0.004, 2),
        depth: 0.006,
        z0: 0,
        frame: FRAME_XZ_FRONT([0, -hd, 0]),
    });
    const postsRed = revolveProfile({ profile: [[0, 0], [0.008, 0], [0.008, 0.018], [0, 0.018]], origin: [-0.055, -hd - 0.002, 0.036], axis: [0, -1, 0], segments: 12 });
    const postsBlk = revolveProfile({ profile: [[0, 0], [0.008, 0], [0.008, 0.018], [0, 0.018]], origin: [-0.015, -hd - 0.002, 0.036], axis: [0, -1, 0], segments: 12 });
    const postsGrn = revolveProfile({ profile: [[0, 0], [0.008, 0], [0.008, 0.018], [0, 0.018]], origin: [0.025, -hd - 0.002, 0.036], axis: [0, -1, 0], segments: 12 });
    return [
        P(body, [0.20, 0.23, 0.28], { roughness: 0.38, metalness: 0.52 }),
        P(disp, [0.96, 0.22, 0.16], { roughness: 0.18, emissive: [0.96, 0.22, 0.14], emissiveIntensity: 1.3 }),
        P(postsRed, [0.88, 0.14, 0.14], { roughness: 0.34, metalness: 0.22 }),
        P(postsBlk, [0.10, 0.11, 0.13], { roughness: 0.40, metalness: 0.22 }),
        P(postsGrn, [0.14, 0.72, 0.30], { roughness: 0.34, metalness: 0.22 }),
    ];
}

// Segmented joinery within the plinth and switch pier collision envelopes.
// Each rail has its own bevel so the reveals catch light at grazing angles.
function buildCabinetSupportsCad(width, depth, height, pier = false) {
    const layer = (z0, z1, inset, bevel) => extrudeSketch({
        outer: sketchRect(0, 0, width - 2 * inset, depth - 2 * inset, 0.004, 3),
        depth: z1 - z0, z0, bevel,
    });
    const base = pier ? 0.084 : 0.026;
    const crown = height - 0.016;
    const oak = [0.39, 0.26, 0.17];
    const parts = [
        P(layer(0, base, 0, 0.002), oak, { roughness: 0.46, clearcoat: 0.18 }),
        P(layer(base, crown, pier ? 0 : 0.006, 0.002), pier ? [0.84, 0.81, 0.74] : oak,
            { roughness: pier ? 0.74 : 0.49 }),
        P(layer(crown, height, 0, 0.002), oak, { roughness: 0.39, clearcoat: 0.23 }),
    ];
    if (!pier) {
        const ribs = [];
        for (let i = -16; i <= 16; i++) ribs.push(extrudeSketch({
            outer: sketchRect(i * 0.016, -depth / 2 + 0.003, 0.011, 0.006, 0.001, 2),
            depth: crown - base, z0: base, bevel: 0.0007,
        }));
        parts.push(P(mergeMeshes(ribs), [0.47, 0.33, 0.21], { roughness: 0.42 }));
    }
    return parts;
}

/** Residential beveled wall light switch plate + recessed toggle bezel (centered at origin). */
function buildLightSwitchPlateCad() {
    const plate = extrudeSketch({
        outer: sketchRect(0, 0, 0.076, 0.118, 0.005, 3),
        holes: [sketchRect(0, 0, 0.016, 0.030, 0.002, 2)],
        depth: 0.010,
        z0: -0.005,
        bevel: 0.002,
        frame: FRAME_XZ_BACK(),
    });
    const screws = [-0.041, 0.041].map(z => revolveProfile({
        profile: [[0, 0], [0.0035, 0], [0.003, 0.0008], [0, 0.0008]],
        origin: [0, -0.005, z], axis: [0, -1, 0], segments: 12,
    }));
    return [
        P(plate, [0.94, 0.93, 0.90], { roughness: 0.28, metalness: 0.02, clearcoat: 0.35 }),
        P(mergeMeshes(screws), [0.64, 0.62, 0.58], { roughness: 0.34, metalness: 0.83 }),
    ];
}

/** Bistable wall toggle switch lever (centered at origin, protruding toward -Y). */
function buildLightSwitchToggleCad() {
    const toggle = extrudeSketch({
        outer: sketchRect(0, 0, 0.011, 0.022, 0.0025, 2),
        depth: 0.040,
        z0: -0.020,
        bevel: 0.0018,
        draft: 0.0015,
        frame: FRAME_XZ_BACK(),
    });
    return [P(toggle, [0.95, 0.94, 0.91], { roughness: 0.24, metalness: 0.04, clearcoat: 0.45 })];
}

/** Low residential oak side table (base flush at z = 0, top at z = 0.56 m). */
function buildLowSideTableCad({ width = 0.50, depth = 0.46, height = 0.56 } = {}) {
    const hw = width * 0.5, hd = depth * 0.5;
    const oak = [];
    for (const sx of [-hw + 0.05, hw - 0.05]) for (const sy of [-hd + 0.05, hd - 0.05]) {
        oak.push(sweepTube({ points: [[sx, sy, 0], [sx * 0.88, sy * 0.88, height - 0.024]], radius: 0.018, sides: 10 }));
    }
    oak.push(extrudeSketch({ outer: sketchRect(0, 0, width, depth, 0.016, 4), depth: 0.026, z0: height - 0.026, bevel: 0.004 }));
    return [P(mergeMeshes(oak), [0.64, 0.48, 0.32], { roughness: 0.44, metalness: 0.02, clearcoat: 0.16 })];
}

// ============================================================================
// Reusable Computer Peripheral Cluster Builder (Tailored Per-Environment!)
// ============================================================================

function recolorKeyForTheme(key, theme) {
    if (theme === 'retro_beige') {
        if (key.name === 'esc') return [0.74, 0.28, 0.14];
        if (key.name === 'enter') return [0.36, 0.44, 0.32];
        if (key.soundClass === 'mod') return [0.66, 0.62, 0.52];
        return [0.84, 0.80, 0.69];
    }
    if (theme === 'industrial') {
        if (key.name === 'esc') return [0.88, 0.16, 0.12];
        if (key.name === 'enter') return [0.92, 0.66, 0.08];
        if (key.soundClass === 'mod') return [0.16, 0.18, 0.21];
        return [0.24, 0.27, 0.31];
    }
    if (theme === 'laptop_dark') {
        if (key.soundClass === 'mod') return [0.12, 0.13, 0.15];
        return [0.15, 0.16, 0.19];
    }
    return key.color;
}

/**
 * Build a complete, 100% grounded computer peripheral cluster (monitor + stand + wobbling revolute joint,
 * 61 ANSI sculpted physical keys + prismatic joints, sloped keyboard case, stitched mousepad, 6-DoF ergonomic
 * mouse + LMB/RMB/wheel, granular dust particles, and tailored B-rep CAD looks) at custom coordinates and
 * form factor for any computer-equipped workplace preset!
 */
function buildComputerPeripheralCluster({
    deskTopZ = OFFICE_DESK.topZ,
    kbCenterX = OFFICE_KEYBOARD.centerX,
    kbCenterY = OFFICE_KEYBOARD.centerY,
    kbCaseHalfX = OFFICE_KEYBOARD.caseHalfX,
    kbCaseHalfY = OFFICE_KEYBOARD.caseHalfY,
    kbCaseHeight = OFFICE_KEYBOARD.caseHeight,
    kbColor = [0.16, 0.17, 0.20],
    mouseCenterX = OFFICE_MOUSE.startX,
    mouseCenterY = OFFICE_MOUSE.startY,
    mousepadHalfX = OFFICE_MOUSEPAD.halfX,
    mousepadHalfY = OFFICE_MOUSEPAD.halfY,
    mousepadColor = [0.15, 0.17, 0.21],
    mouseColor = [0.22, 0.24, 0.28],
    monitorX = OFFICE_MONITOR.centerX,
    monitorY = OFFICE_MONITOR.centerY,
    monitorZ = OFFICE_MONITOR.centerZ,
    monitorWidth = OFFICE_MONITOR.screenWidth,
    monitorHeight = OFFICE_MONITOR.screenHeight,
    monitorDepth = OFFICE_MONITOR.depth,
    monitorBezel = OFFICE_MONITOR.bezel,
    monitorTiltRad = OFFICE_MONITOR.tiltRad,
    monitorStyle = 'studio',
    monBaseX = null,
    monBaseY = null,
    standColor = [0.74, 0.76, 0.79],
    monitorColor = [0.10, 0.11, 0.13],
    supportBodyId = 'desk',
    keyTheme = 'modern',
    seed = 42,
    dustIntensity = 0.65,
    frictionVariance = 1.0,
    dustParticleCount = 130,
} = {}) {
    const rawKeys = buildOfficeAnsi61Keys({ seed, dustIntensity, frictionVariance });
    const dx = kbCenterX - OFFICE_KEYBOARD.centerX;
    const dy = kbCenterY - OFFICE_KEYBOARD.centerY;
    const dz = (deskTopZ + kbCaseHeight) - (OFFICE_KEYBOARD.baseZ + OFFICE_KEYBOARD.caseHeight);

    const keys = rawKeys.map(k => ({
        ...k,
        center: [k.center[0] + dx, k.center[1] + dy, k.center[2] + dz],
        topCenter: [k.topCenter[0] + dx, k.topCenter[1] + dy, k.topCenter[2] + dz],
        color: recolorKeyForTheme(k, keyTheme),
    }));

    const isLaptop = monitorStyle === 'laptop';
    const isCrt = monitorStyle === 'crt_1970s';
    const baseHz = isCrt ? 0.012 : isLaptop ? 0.004 : 0.005;
    const bX = monBaseX ?? monitorX;
    const bY = monBaseY ?? (isLaptop ? kbCenterY + kbCaseHalfY + 0.024 : monitorY + (isCrt ? 0.0 : 0.045));
    const neckY = isLaptop ? bY : (isCrt ? bY : bY + 0.010);
    const neckBotZ = deskTopZ + baseHz * 2;
    const neckTopZ = isLaptop ? deskTopZ + 0.022 : Math.max(neckBotZ + 0.04, monitorZ - 0.01);
    const neckHz = Math.max(0.010, (neckTopZ - neckBotZ) * 0.5);
    const neckCenterZ = neckBotZ + neckHz;

    const padThickness = OFFICE_MOUSEPAD.thickness;
    const padTopZ = deskTopZ + padThickness;
    const bodies = [
        // Grounded monitor stand / laptop hinge base flush on deskTopZ!
        {
            id: 'mon-base',
            type: 'fixed',
            shape: { type: 'box', hx: isCrt ? 0.14 : isLaptop ? 0.14 : 0.105, hy: isCrt ? 0.13 : isLaptop ? 0.018 : 0.080, hz: baseHz },
            at: [bX, bY, deskTopZ + baseHz],
            color: standColor,
        },
        {
            id: 'mon-neck',
            type: 'fixed',
            shape: { type: 'box', hx: isCrt ? 0.065 : isLaptop ? 0.10 : 0.036, hy: isCrt ? 0.065 : 0.010, hz: neckHz },
            at: [bX, neckY, neckCenterZ],
            color: standColor,
        },
        {
            id: 'monitor',
            type: 'dynamic',
            shape: {
                type: 'box',
                hx: monitorWidth / 2 + monitorBezel,
                hy: monitorDepth / 2,
                hz: monitorHeight / 2 + monitorBezel,
            },
            at: [monitorX, monitorY, monitorZ],
            mass: isCrt ? 6.5 : isLaptop ? 0.65 : 2.8,
            linear_damping: 2.8,
            angular_damping: 3.8,
            color: monitorColor,
        },
        // Sloped keyboard chassis flush on deskTopZ!
        {
            id: 'kb-case',
            type: 'fixed',
            shape: slopedKeyboardCaseHull(kbCaseHalfX, kbCaseHalfY, kbCaseHeight),
            at: [kbCenterX, kbCenterY, deskTopZ + kbCaseHeight / 2],
            friction: 0.6,
            restitution: 0.12,
            color: kbColor,
        },
        // Stitched mousepad flush on deskTopZ!
        {
            id: 'mousepad',
            type: 'fixed',
            shape: { type: 'box', hx: mousepadHalfX, hy: mousepadHalfY, hz: padThickness / 2 },
            at: [mouseCenterX, mouseCenterY, deskTopZ + padThickness / 2],
            friction: 0.30,
            restitution: 0.04,
            color: mousepadColor,
        },
        // Sculpted 6-DoF optical mouse resting flush on mousepad!
        {
            id: 'mouse',
            type: 'dynamic',
            shape: sculptedMouseHull(),
            at: [mouseCenterX, mouseCenterY, padTopZ + OFFICE_MOUSE.halfZ + 0.0002],
            mass: 0.088,
            friction: 0.24,
            restitution: 0.06,
            linear_damping: 3.2,
            angular_damping: 4.5,
            color: mouseColor,
        },
        {
            id: 'mouse-wheel',
            type: 'dynamic',
            shape: { type: 'cylinder', r: 0.009, half: 0.004 },
            at: [mouseCenterX, mouseCenterY + 0.025, padTopZ + OFFICE_MOUSE.halfZ + 0.011],
            rot: [0, 0.7071, 0, 0.7071],
            mass: 0.003,
            color: [0.10, 0.11, 0.13],
        },
        {
            id: 'mouse-lmb',
            type: 'dynamic',
            shape: taperedKeycapHull(0.011, 0.020, 0.003),
            at: [mouseCenterX - 0.014, mouseCenterY + 0.024, padTopZ + OFFICE_MOUSE.halfZ + 0.015],
            mass: 0.004,
            friction: 0.72,
            color: [0.28, 0.30, 0.35],
        },
        {
            id: 'mouse-rmb',
            type: 'dynamic',
            shape: taperedKeycapHull(0.011, 0.020, 0.003),
            at: [mouseCenterX + 0.014, mouseCenterY + 0.024, padTopZ + OFFICE_MOUSE.halfZ + 0.015],
            mass: 0.004,
            friction: 0.72,
            color: [0.28, 0.30, 0.35],
        },
    ];

    for (const k of keys) {
        bodies.push({
            id: k.bodyId,
            type: 'dynamic',
            shape: taperedKeycapHull(k.hx, k.hy, k.hz),
            at: k.center,
            mass: 0.0045 * Math.sqrt(k.widthU),
            friction: k.friction,
            restitution: 0.08,
            linear_damping: 0.9 + k.dustLevel * 1.3,
            angular_damping: 4.0,
            color: k.color,
        });
    }

    const constraints = [
        {
            id: 'j-mon-wobble',
            type: 'revolute',
            a: 'mon-neck',
            b: 'monitor',
            anchor_a: [monitorX - bX, monitorY - neckY, monitorZ - neckCenterZ],
            anchor_b: [0, 0, 0],
            axis: [1, 0, 0],
            limits: [monitorTiltRad - 0.12, monitorTiltRad + 0.10],
            motor: { target: monitorTiltRad, stiffness: isCrt ? 220 : 85, damping: isCrt ? 12.0 : 4.2 },
        },
        {
            id: 'j-mouse-wheel',
            type: 'fixed',
            a: 'mouse',
            b: 'mouse-wheel',
            anchor_a: [0, 0.025, 0.011],
            anchor_b: [0, 0, 0],
        },
        {
            id: 'j-mouse-lmb',
            type: 'prismatic',
            a: 'mouse',
            b: 'mouse-lmb',
            anchor_a: [-0.014, 0.024, 0.015],
            anchor_b: [0, 0, 0],
            axis: [0, 0, 1],
            limits: [-0.0022, 0.0],
            motor: { target: 0.0, stiffness: 68, damping: 2.2 },
        },
        {
            id: 'j-mouse-rmb',
            type: 'prismatic',
            a: 'mouse',
            b: 'mouse-rmb',
            anchor_a: [0.014, 0.024, 0.015],
            anchor_b: [0, 0, 0],
            axis: [0, 0, 1],
            limits: [-0.0022, 0.0],
            motor: { target: 0.0, stiffness: 68, damping: 2.2 },
        },
    ];

    for (const k of keys) {
        constraints.push({
            id: k.jointId,
            type: 'prismatic',
            a: 'kb-case',
            b: k.bodyId,
            anchor_a: [
                k.center[0] - kbCenterX,
                k.center[1] - kbCenterY,
                k.center[2] - (deskTopZ + kbCaseHeight / 2),
            ],
            anchor_b: [0, 0, 0],
            axis: [0, 0, 1],
            limits: [-OFFICE_KEYBOARD.keyTravel, 0.0],
            motor: { target: (0.0045 * Math.sqrt(k.widthU) * 9.81 + 0.10) / k.stiffness, stiffness: k.stiffness, damping: k.damping },
        });
    }

    const keyBodyIds = keys.map(k => k.bodyId);
    const contacts = [
        tagContactExclusion({ id: 'keys-case', a: keyBodyIds, b: ['kb-case'], collide: false }, 'guide_bearing'),
        tagContactExclusion({ id: 'mouse-parts', a: ['mouse'], b: ['mouse-lmb', 'mouse-rmb', 'mouse-wheel'], collide: false }, 'internal_joint_pair'),
        tagContactExclusion({ id: 'mon-stand-nocollide', a: ['monitor'], b: ['mon-neck', 'mon-base'], collide: false }, 'adjacent_articulated_link'),
        { id: 'mouse-pad', a: 'mouse', b: ['mousepad', supportBodyId], friction: 0.24, restitution: 0.04, report: ['count', 'normal', 'slip', 'point'] },
    ];

    // Granular dust particles localized over this preset's actual keyboard & mousepad!
    const actualDust = Math.max(12, Math.round(dustParticleCount * Math.max(0.15, dustIntensity)));
    const dustRng = mulberry32(seed ^ 0x9e3779b9);
    const dustPoints = [];
    const keyTopRestZ = deskTopZ + kbCaseHeight + OFFICE_KEYBOARD.keyHeight;
    for (let i = 0; i < actualDust; i++) {
        const u = dustRng();
        let x, y, z;
        if (u < 0.60) {
            x = kbCenterX + (dustRng() - 0.5) * (kbCaseHalfX * 2.05);
            y = kbCenterY + (dustRng() - 0.5) * (kbCaseHalfY * 2.15);
            z = keyTopRestZ + 0.002 + dustRng() * 0.005;
        } else {
            const ang = dustRng() * Math.PI * 2;
            const rad = 0.40 + 0.55 * Math.sqrt(dustRng());
            x = mouseCenterX + Math.cos(ang) * mousepadHalfX * 0.90 * rad;
            y = mouseCenterY + Math.sin(ang) * mousepadHalfY * 0.90 * rad;
            z = padTopZ + 0.002 + dustRng() * 0.004;
        }
        dustPoints.push([x, y, z]);
    }
    const particles = [
        {
            id: 'dust',
            kind: 'granular',
            max: Math.max(actualDust + 20, 64),
            radius: 0.0015,
            mass: 0.000035,
            friction: 0.72,
            damping: 3.5,
            seed: seed + 101,
            collide: [supportBodyId, 'kb-case', 'mousepad', 'mouse', ...keyBodyIds.slice(0, 20)],
            init: { points: dustPoints },
            color: [0.76, 0.73, 0.66],
        },
    ];

    // Populate B-rep CAD looks for this specific computer form factor!
    const cadLooks = new Map();
    if (isLaptop) {
        cadLooks.set('kb-case', buildLaptopBaseChassisCad({ width: 0.34, depth: 0.225, thickness: kbCaseHeight }));
        cadLooks.set('monitor', buildLaptopDisplayLidCad({ width: monitorWidth + monitorBezel * 2, height: monitorHeight + monitorBezel * 2, depth: monitorDepth }));
        cadLooks.set('mon-base', []);
    } else if (isCrt) {
        cadLooks.set('kb-case', buildKeyboardChassisCad({ width: 0.312, depth: 0.118, backZ: 0.024, frontZ: 0.012 }).map((p, idx) => (idx <= 1 ? { ...p, color: [0.80, 0.76, 0.65], material: { roughness: 0.50, metalness: 0.06 } } : p)));
        cadLooks.set('monitor', buildRetroCrtTerminalCad({ width: monitorWidth + monitorBezel * 2, height: monitorHeight + monitorBezel * 2, depth: monitorDepth }));
        cadLooks.set('mon-base', buildRetroCrtPedestalCad());
    } else if (monitorStyle === 'rugged_mast') {
        cadLooks.set('kb-case', buildKeyboardChassisCad());
        cadLooks.set('monitor', buildRuggedTerminalCad({ width: monitorWidth + monitorBezel * 2, height: monitorHeight + monitorBezel * 2, depth: monitorDepth }));
        cadLooks.set('mon-base', buildVerticalMastStandCad({ height: monitorZ - deskTopZ }));
    } else if (monitorStyle === 'kvm_15') {
        cadLooks.set('kb-case', buildKeyboardChassisCad());
        cadLooks.set('monitor', buildKvmMonitorCad({ width: monitorWidth + monitorBezel * 2, height: monitorHeight + monitorBezel * 2, depth: monitorDepth }));
        cadLooks.set('mon-base', buildMonitorStandCad({ height: Math.max(0.16, monitorZ - deskTopZ - 0.02) }));
    } else if (monitorStyle === 'lims_arm') {
        cadLooks.set('kb-case', buildKeyboardChassisCad());
        cadLooks.set('monitor', buildStudioMonitorCad({ width: monitorWidth + monitorBezel * 2, height: monitorHeight + monitorBezel * 2, depth: monitorDepth }));
        cadLooks.set('mon-base', buildArticulatedPostArmCad({ height: Math.max(0.20, monitorZ - deskTopZ) }));
    } else if (monitorStyle === 'cnc_hmi') {
        cadLooks.set('kb-case', buildKeyboardChassisCad());
        cadLooks.set('monitor', buildCncHmiScreenCad({ width: monitorWidth + monitorBezel * 2, height: monitorHeight + monitorBezel * 2, depth: monitorDepth }));
        cadLooks.set('mon-base', buildVerticalMastStandCad({ height: Math.max(0.20, monitorZ - deskTopZ) }));
    } else {
        cadLooks.set('kb-case', buildKeyboardChassisCad());
        cadLooks.set('monitor', buildStudioMonitorCad({ width: monitorWidth + monitorBezel * 2, height: monitorHeight + monitorBezel * 2, depth: monitorDepth }));
        cadLooks.set('mon-base', buildMonitorStandCad({ height: Math.max(0.22, monitorZ - deskTopZ - 0.01) }));
    }
    cadLooks.set('mouse', buildErgonomicMouseCad());
    for (const k of keys) {
        cadLooks.set(k.bodyId, buildCherryKeycapCad({
            hx: k.hx,
            hy: k.hy,
            hz: k.hz,
            row: k.row ?? 2,
            color: k.color,
        }));
    }

    return {
        bodies,
        constraints,
        contacts,
        particles,
        keys,
        cadLooks,
        computerSpec: {
            monitorStyle,
            deskTopZ,
            kbCenter: [kbCenterX, kbCenterY, deskTopZ + kbCaseHeight],
            mouseCenter: [mouseCenterX, mouseCenterY, padTopZ],
            monitorCenter: [monitorX, monitorY, monitorZ],
            monitorSize: [monitorWidth, monitorHeight],
        },
    };
}

/** Shared helper for grounded room shell (floor at z = 0, back-wall, right side-wall, baseboard at z = 0, arch-room). */
function buildRoomShell({
    floorColor = [0.58, 0.45, 0.31],
    backWallColor = [0.89, 0.88, 0.85],
    sideWallColor = [0.85, 0.84, 0.81],
    baseboardColor = [0.46, 0.34, 0.22],
    backWallY = 1.67,
    sideWallX = 2.24,
    floorHalf = 4.2,
} = {}) {
    return [
        { id: 'floor', type: 'fixed', shape: { type: 'box', hx: floorHalf, hy: floorHalf, hz: 0.05 }, at: [0, 0.5, -0.05], friction: 0.95, color: floorColor },
        { id: 'back-wall', type: 'fixed', shape: { type: 'box', hx: floorHalf, hy: 0.05, hz: 1.7 }, at: [0, backWallY, 1.7], friction: 0.5, color: backWallColor },
        { id: 'side-wall-r', type: 'fixed', shape: { type: 'box', hx: 0.05, hy: floorHalf, hz: 1.7 }, at: [sideWallX, 0.5, 1.7], friction: 0.5, color: sideWallColor },
        { id: 'baseboard-b', type: 'fixed', shape: { type: 'box', hx: floorHalf, hy: 0.012, hz: 0.055 }, at: [0, backWallY - 0.06, 0.055], color: baseboardColor },
        { id: 'arch-room', type: 'fixed', shape: { type: 'box', hx: 0.02, hy: 0.02, hz: 0.005 }, at: [0, 0, 0.005], color: [0.2, 0.2, 0.2] },
    ];
}

const METAL_DESK_PRESETS = new Set([
    'office_1970s',
    'warehouse_dispatch',
    'datacenter_noc',
    'wet_lab_clinic',
    'factory_cnc_cell',
]);

function resolveWorkplaceBodyMaterial(id, preset) {
    // Musical acoustics & precision writing/erasing instruments
    if (id === 'piano-body') return 'sitka_spruce';
    if (id === 'hex-pencil' || id === 'retro-pencil') return 'graphite_hb';
    if (id === 'rubber-eraser' || id === 'mouse-wheel' || id === 'esd-mat') return 'rubber_eraser';
    if (id === 'exam-ruler') return 'brass_c360';
    if (id === 'lab-bench-main') return 'ptfe';
    if (id === 'mousepad') return 'wool_cloth';

    // Glass & ceramic vessels / borosilicate draft-shield balance
    if (
        id === 'lab-balance' ||
        id === 'lab-vial' ||
        id.startsWith('lab-bottle-') ||
        id === 'coffee-mug' ||
        id === 'cw-mug-2' ||
        id === 'side-table-mug' ||
        id.startsWith('plant-')
    ) return 'borosilicate_glass';

    // Paper notebooks & notepads
    if (
        id === 'exam-notebook' ||
        id === 'wing-notebook' ||
        id === 'retro-notepad' ||
        id === 'cw-notebook' ||
        id === 'side-table-notebook'
    ) return 'bond_paper';

    // PBT keycaps, piano keys, mouse buttons & tactile switches
    if (
        id.startsWith('key-') ||
        id.startsWith('pkey-') ||
        id === 'mouse-lmb' ||
        id === 'mouse-rmb' ||
        id === 'bb-tact-switch' ||
        id === 'pipette-plunger'
    ) return 'pbt_plastic';

    // Anodized / cast aluminum frames, stands, optical instruments & fixtures
    if (
        id === 'mon-base' ||
        id === 'mon-neck' ||
        id.startsWith('tr-base-') ||
        id.startsWith('tr-neck-') ||
        id === 'lamp-base' ||
        id === 'cart-kvm' ||
        id === 'lab-microscope' ||
        id === 'm3-fastener-block' ||
        id === 'cw-trestle' ||
        id === 'studio-bridge'
    ) return 'aluminum_6061';

    // Structural steel frames, legs, racks, CNC hardware & tools
    if (
        id === 'phillips-screwdriver' ||
        id.startsWith('leg-') ||
        id.startsWith('lims-leg-') ||
        id === 'desk-beam' ||
        id === 'desk-wing-beam' ||
        id.startsWith('tanker-') ||
        id === 'file-cab-1' ||
        id === 'cart-frame' ||
        id.startsWith('rack-') ||
        id === 'drum-blue' ||
        id === 'drum-red' ||
        id === 'bollard-l' ||
        id === 'fac-bollard' ||
        id === 'fac-drum' ||
        id === 'cnc-cell' ||
        id === 'cnc-pedestal' ||
        id === 'tr-frame' ||
        id === 'esd-riser' ||
        id.startsWith('dc-grate-') ||
        id.startsWith('wh-track-') ||
        id.startsWith('studio-leg-') ||
        id === 'cabinet-plinth'
    ) return 'steel_s235';

    // Desk tops (preset-aware steel vs. oak/walnut/maple)
    if (id === 'desk') return METAL_DESK_PRESETS.has(preset) ? 'steel_s235' : 'oak_wood';

    // Solid wood furniture, paneling, trim & wood flooring
    if (
        id === 'desk-wing-r' ||
        id.startsWith('wall-slat-') ||
        id.startsWith('panel-70s-') ||
        id.startsWith('cons-panel-') ||
        id.startsWith('studio-slat-') ||
        id === 'baseboard-b' ||
        id === 'piano-bench' ||
        id === 'exam-table' ||
        id === 'exam-chair' ||
        id === 'esd-bench' ||
        id === 'cabinet-body' ||
        id === 'cabinet-door' ||
        id === 'cabinet-drawer' ||
        id === 'side-table' ||
        id === 'floor'
    ) return 'oak_wood';

    // Polymer / composite housings, computer peripherals, architectural panels & assay trays
    return 'abs_plastic';
}

function assignWorkplaceMaterials(bodies, preset) {
    for (const b of bodies) {
        if (!b || b.material) continue;
        tagBodyMaterial(b, resolveWorkplaceBodyMaterial(b.id, preset));
    }
}

// ============================================================================
// Main Environment Builder (13 Distinct Architectural & Interactive Worlds!)
// ============================================================================

export function buildWorkplaceEnvironment({
    preset = 'modern_office',
    seed = 42,
    dustIntensity = 0.65,
    frictionVariance = 1.0,
    dustParticleCount = 130,
    includeHumans = true,
    draftingGuide = false,
} = {}) {
    const key = WORKPLACE_PRESETS.includes(preset) ? preset : 'modern_office';
    const meta = WORKPLACE_METADATA[key];
    const hasComputer = meta.hasComputer !== false;

    const bodies = [];
    const constraints = [];
    const contacts = [];
    let particles = [];
    let keys = [];
    const cadBodyLooks = new Map();
    let humans = [];
    let humanPolicies = [];
    let humanAgents = [];
    let interactiveSpec = {};
    let furnitureSpec = {};
    let cameraPresets = {
        hero_cam: { eye: [-0.95, -0.82, 1.42], target: [0.0, 0.50, 0.86] },
        overview_cam: { eye: [-1.85, -1.55, 2.05], target: [0.0, 0.65, 0.78] },
        detail_cam: { eye: [0.36, -0.22, 1.08], target: [0.0, 0.42, 0.78] },
    };

    const mergeLooks = map => {
        for (const [id, parts] of map.entries()) cadBodyLooks.set(id, parts);
    };

    const topZ = OFFICE_DESK.topZ; // 0.740 m

    if (key === 'modern_office') {
        // 1. MODERN OFFICE — Asymmetric L-shaped oak & black-steel sit-stand corner desk!
        bodies.push(...buildRoomShell({
            floorColor: [0.58, 0.45, 0.31],
            backWallColor: [0.89, 0.88, 0.85],
            sideWallColor: [0.85, 0.84, 0.81],
            baseboardColor: [0.46, 0.34, 0.22],
        }));
        // Vertical oak acoustic wall slats behind workstation
        for (let idx = 0; idx < 10; idx++) {
            bodies.push({
                id: `wall-slat-${idx}`,
                type: 'fixed',
                shape: { type: 'box', hx: 0.022, hy: 0.014, hz: 0.95 },
                at: [-0.92 + idx * 0.075, 1.606, 1.06],
                color: [0.54, 0.39, 0.25],
            });
        }

        const legH = topZ - 0.032;
        furnitureSpec = { kind: 'l_shaped_sit_stand_desk', widthM: 1.44, depthM: 0.68, returnWidthM: 0.64, returnDepthM: 1.15, topZ };
        bodies.push(
            // Main oak wing (1.44 x 0.68 m) + right perpendicular oak return wing (0.64 x 1.15 m)
            { id: 'desk', type: 'fixed', shape: { type: 'box', hx: 0.72, hy: 0.34, hz: 0.016 }, at: [0.0, 0.56, topZ - 0.016], friction: 0.50, restitution: 0.10, color: [0.64, 0.48, 0.32] },
            { id: 'desk-wing-r', type: 'fixed', shape: { type: 'box', hx: 0.32, hy: 0.575, hz: 0.016 }, at: [1.04, 0.325, topZ - 0.016], friction: 0.50, restitution: 0.10, color: [0.64, 0.48, 0.32] },
            { id: 'desk-beam', type: 'fixed', shape: { type: 'box', hx: 0.64, hy: 0.025, hz: 0.022 }, at: [0.0, 0.60, topZ - 0.054], color: [0.16, 0.17, 0.19] },
            { id: 'desk-wing-beam', type: 'fixed', shape: { type: 'box', hx: 0.025, hy: 0.48, hz: 0.022 }, at: [1.04, 0.325, topZ - 0.054], color: [0.16, 0.17, 0.19] },
            // 3 grounded steel T-legs + leveling feet at z = 0
            { id: 'leg-l-foot', type: 'fixed', shape: { type: 'box', hx: 0.036, hy: 0.28, hz: 0.012 }, at: [-0.60, 0.56, 0.012], color: [0.14, 0.15, 0.17] },
            { id: 'leg-r-foot', type: 'fixed', shape: { type: 'box', hx: 0.036, hy: 0.28, hz: 0.012 }, at: [0.66, 0.56, 0.012], color: [0.14, 0.15, 0.17] },
            { id: 'leg-wing-foot', type: 'fixed', shape: { type: 'box', hx: 0.24, hy: 0.036, hz: 0.012 }, at: [1.04, -0.14, 0.012], color: [0.14, 0.15, 0.17] },
            { id: 'leg-l-col', type: 'fixed', shape: { type: 'box', hx: 0.030, hy: 0.040, hz: (legH - 0.024) / 2 }, at: [-0.60, 0.60, 0.024 + (legH - 0.024) / 2], color: [0.18, 0.19, 0.21] },
            { id: 'leg-r-col', type: 'fixed', shape: { type: 'box', hx: 0.030, hy: 0.040, hz: (legH - 0.024) / 2 }, at: [0.66, 0.60, 0.024 + (legH - 0.024) / 2], color: [0.18, 0.19, 0.21] },
            { id: 'leg-wing-col', type: 'fixed', shape: { type: 'box', hx: 0.040, hy: 0.030, hz: (legH - 0.024) / 2 }, at: [1.04, -0.14, 0.024 + (legH - 0.024) / 2], color: [0.18, 0.19, 0.21] },
            // Minimalist desk props: espresso mug, articulated lamp, compact studio compute puck on right wing, tree, chair
            { id: 'lamp-base', type: 'fixed', shape: { type: 'cylinder', r: 0.068, half: 0.009 }, at: [-0.54, 0.74, topZ + 0.009], color: [0.18, 0.19, 0.22] },
            { id: 'coffee-mug', type: 'dynamic', shape: { type: 'cylinder', r: 0.038, half: 0.048 }, at: [-0.42, 0.44, topZ + 0.048], mass: 0.32, friction: 0.6, restitution: 0.05, color: [0.88, 0.86, 0.82] },
            { id: 'studio-puck', type: 'fixed', shape: { type: 'box', hx: 0.098, hy: 0.098, hz: 0.048 }, at: [0.96, 0.68, topZ + 0.048], color: [0.76, 0.78, 0.82] },
            { id: 'wing-notebook', type: 'fixed', shape: { type: 'box', hx: 0.092, hy: 0.122, hz: 0.008 }, at: [1.02, 0.18, topZ + 0.008], rot: rotZ(-12), color: [0.18, 0.26, 0.38] },
            { id: 'plant-l', type: 'fixed', shape: { type: 'cylinder', r: 0.19, half: 0.18 }, at: [-1.28, 1.25, 0.18], color: [0.84, 0.80, 0.74] },
            { id: 'chair-1', type: 'fixed', shape: { type: 'cylinder', r: 0.26, half: 0.23 }, at: [1.92, .58, .23], rot: rotZ(90), color: [0.18, 0.20, 0.25] },
        );

        const pc = buildComputerPeripheralCluster({
            deskTopZ: topZ,
            kbCenterX: -0.04, kbCenterY: 0.375,
            mouseCenterX: 0.25, mouseCenterY: 0.375,
            monitorX: 0.0, monitorY: 0.72, monitorZ: 1.00,
            monitorWidth: 0.54, monitorHeight: 0.31,
            monitorStyle: 'studio',
            seed, dustIntensity, frictionVariance, dustParticleCount,
        });
        bodies.push(...pc.bodies);
        constraints.push(...pc.constraints);
        contacts.push(...pc.contacts);
        particles = pc.particles;
        keys = pc.keys;
        mergeLooks(pc.cadLooks);
        interactiveSpec = { computer: pc.computerSpec };

        cadBodyLooks.set('desk', buildDeskTopCad({ width: 1.44, depth: 0.68, thickness: 0.032, color: [0.64, 0.48, 0.32] }));
        cadBodyLooks.set('desk-wing-r', buildDeskTopCad({ width: 0.64, depth: 1.15, thickness: 0.032, color: [0.64, 0.48, 0.32] }));
        cadBodyLooks.set('coffee-mug', buildCeramicEspressoMugCad());

        if (includeHumans) {
            humans = [
                { id: 'maya', at: [-0.95, 1.05, 0.0], yaw: -0.45, look: HUMAN_LOOKS.maya },
                { id: 'marcus', at: [1.58, 0.58, 0.0], yaw: Math.PI, look: HUMAN_LOOKS.marcus },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'maya',
                    name: 'Maya',
                    role: 'software_lead',
                    at: [-0.95, 1.05, 0.0],
                    yaw: -0.45,
                    look: HUMAN_LOOKS.maya,
                    garmentType: 'shirt',
                    traits: { openness: 0.78, conscientiousness: 0.85, extraversion: 0.68, agreeableness: 0.72, neuroticism: 0.25, expressiveness: 0.66, tempo: 0.58 },
                    vocalProfile: { pitchHz: 212, formantScale: 1.08, speakingRateWps: 2.75, level: 0.22 },
                    goals: [
                        { id: 'maya-review-deploy', kind: 'review_display', description: 'Verify deployment output on main studio monitor', targetId: 'monitor', priority: 0.78, recurring: true },
                        { id: 'maya-sync-marcus', kind: 'coordinate_with', description: 'Coordinate release checklist with Marcus', peerId: 'marcus', topic: 'deployment', priority: 0.72 },
                    ],
                    beliefs: [
                        { id: 'maya-b1', topic: 'deployment', statement: 'Staging CI checks passed and the production rollout is ready to verify on the monitor.' },
                    ],
                },
                {
                    id: 'marcus',
                    name: 'Marcus',
                    role: 'systems_engineer',
                    at: [1.58, 0.58, 0.0],
                    yaw: Math.PI,
                    look: HUMAN_LOOKS.marcus,
                    garmentType: 'shirt',
                    traits: { openness: 0.62, conscientiousness: 0.88, extraversion: 0.52, agreeableness: 0.68, neuroticism: 0.22, expressiveness: 0.54, tempo: 0.48 },
                    vocalProfile: { pitchHz: 118, formantScale: 0.92, speakingRateWps: 2.45, level: 0.23 },
                    goals: [
                        { id: 'marcus-monitor-hw', kind: 'monitor_equipment', description: 'Monitor studio compute puck and safe robot workspace clearance', targetId: 'studio-puck', priority: 0.75, recurring: true },
                        { id: 'marcus-sync-maya', kind: 'coordinate_with', description: 'Coordinate infrastructure telemetry with Maya', peerId: 'maya', topic: 'telemetry', priority: 0.64 },
                    ],
                    beliefs: [
                        { id: 'marcus-b1', topic: 'telemetry', statement: 'Cluster thermals and power telemetry are nominal across all worker nodes.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-1.05, -0.82, 1.42], target: [0.16, 0.48, 0.85] },
            overview_cam: { eye: [-1.85, -1.55, 2.08], target: [0.22, 0.55, 0.78] },
            detail_cam: { eye: [0.34, -0.20, 1.08], target: [0.0, 0.44, 0.78] },
        };
    } else if (key === 'office_1970s') {
        // 2. 1970s OFFICE — Retro olive-steel tanker desk w/ double pedestals + chunky beige CRT terminal!
        bodies.push(...buildRoomShell({
            floorColor: [0.48, 0.45, 0.35],
            backWallColor: [0.46, 0.31, 0.19],
            sideWallColor: [0.43, 0.29, 0.18],
            baseboardColor: [0.28, 0.19, 0.12],
        }));
        // Vertical 1970s wood paneling battens on back wall
        for (let idx = 0; idx < 12; idx++) {
            bodies.push({
                id: `panel-70s-${idx}`,
                type: 'fixed',
                shape: { type: 'box', hx: 0.012, hy: 0.010, hz: 1.25 },
                at: [-1.65 + idx * 0.30, 1.610, 1.25],
                color: [0.36, 0.23, 0.14],
            });
        }

        furnitureSpec = { kind: 'retro_steel_tanker_desk', widthM: 1.52, depthM: 0.78, topZ };
        bodies.push(
            { id: 'desk', type: 'fixed', shape: { type: 'box', hx: 0.76, hy: 0.39, hz: 0.018 }, at: [0.0, 0.58, topZ - 0.018], friction: 0.48, color: [0.76, 0.70, 0.58] },
            { id: 'tanker-ped-l', type: 'fixed', shape: { type: 'box', hx: 0.20, hy: 0.35, hz: 0.352 }, at: [-0.53, 0.58, 0.352], color: [0.32, 0.36, 0.28] },
            { id: 'tanker-ped-r', type: 'fixed', shape: { type: 'box', hx: 0.20, hy: 0.35, hz: 0.352 }, at: [0.53, 0.58, 0.352], color: [0.32, 0.36, 0.28] },
            { id: 'tanker-modesty', type: 'fixed', shape: { type: 'box', hx: 0.33, hy: 0.014, hz: 0.26 }, at: [0.0, 0.88, 0.44], color: [0.30, 0.34, 0.26] },
            // Grounded chrome leveling feet for grounding audit
            { id: 'leg-l-foot', type: 'fixed', shape: { type: 'box', hx: 0.18, hy: 0.32, hz: 0.008 }, at: [-0.53, 0.58, 0.008], color: [0.76, 0.79, 0.83] },
            { id: 'leg-r-foot', type: 'fixed', shape: { type: 'box', hx: 0.18, hy: 0.32, hz: 0.008 }, at: [0.53, 0.58, 0.008], color: [0.76, 0.79, 0.83] },
            // Tall 4-drawer olive-steel filing cabinet flush on z = 0
            { id: 'file-cab-1', type: 'fixed', shape: { type: 'box', hx: 0.23, hy: 0.31, hz: 0.66 }, at: [-1.26, 1.24, 0.66], color: [0.33, 0.37, 0.29] },
            // Desk blotter, spiral notepad + hex pencil on left side, retro lamp, ceramic coffee mug
            { id: 'retro-notepad', type: 'fixed', shape: { type: 'box', hx: 0.092, hy: 0.122, hz: 0.008 }, at: [-0.46, 0.42, topZ + 0.008], rot: rotZ(6), color: [0.92, 0.88, 0.76] },
            { id: 'retro-pencil', type: 'dynamic', shape: { type: 'box', hx: 0.088, hy: 0.004, hz: 0.0038 }, at: [-0.32, 0.42, topZ + 0.0038], rot: rotZ(80), mass: 0.008, friction: 0.65, color: [0.96, 0.74, 0.10] },
            { id: 'lamp-base', type: 'fixed', shape: { type: 'cylinder', r: 0.068, half: 0.009 }, at: [-0.60, 0.78, topZ + 0.009], color: [0.34, 0.38, 0.28] },
            { id: 'coffee-mug', type: 'dynamic', shape: { type: 'cylinder', r: 0.038, half: 0.048 }, at: [0.52, 0.44, topZ + 0.048], mass: 0.34, friction: 0.6, color: [0.86, 0.66, 0.24] },
            { id: 'chair-70s', type: 'fixed', shape: { type: 'cylinder', r: 0.26, half: 0.23 }, at: [1.18, 0.96, 0.23], rot: rotZ(-38), color: [0.46, 0.28, 0.16] },
        );

        const pc = buildComputerPeripheralCluster({
            deskTopZ: topZ,
            kbCenterX: -0.02, kbCenterY: 0.37,
            kbCaseHeight: 0.022, kbColor: [0.78, 0.74, 0.63],
            mouseCenterX: 0.28, mouseCenterY: 0.37,
            mousepadColor: [0.16, 0.30, 0.20],
            mouseColor: [0.78, 0.74, 0.63],
            monitorX: 0.0, monitorY: 0.76, monitorZ: 0.99,
            monitorWidth: 0.40, monitorHeight: 0.30, monitorDepth: 0.28, monitorBezel: 0.020,
            monitorStyle: 'crt_1970s',
            standColor: [0.72, 0.68, 0.58],
            monitorColor: [0.78, 0.74, 0.63],
            keyTheme: 'retro_beige',
            seed, dustIntensity, frictionVariance, dustParticleCount,
        });
        bodies.push(...pc.bodies);
        constraints.push(...pc.constraints);
        contacts.push(...pc.contacts);
        particles = pc.particles;
        keys = pc.keys;
        mergeLooks(pc.cadLooks);
        interactiveSpec = { computer: pc.computerSpec };

        cadBodyLooks.set('desk', buildDeskTopCad({ width: 1.52, depth: 0.78, thickness: 0.036, color: [0.76, 0.70, 0.58] }));
        cadBodyLooks.set('coffee-mug', buildCeramicEspressoMugCad());
        cadBodyLooks.set('retro-pencil', buildHexPencilCad());

        if (includeHumans) {
            humans = [
                { id: 'arthur', at: [-0.88, 1.08, 0.0], yaw: -0.40, look: HUMAN_LOOKS.arthur_70s },
                { id: 'diane', at: [1.12, 0.40, 0.0], yaw: 2.75, look: HUMAN_LOOKS.diane_70s },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'arthur',
                    name: 'Arthur',
                    role: 'mainframe_supervisor',
                    at: [-0.88, 1.08, 0.0],
                    yaw: -0.40,
                    look: HUMAN_LOOKS.arthur_70s,
                    garmentType: 'shirt',
                    traits: { openness: 0.48, conscientiousness: 0.86, extraversion: 0.54, agreeableness: 0.62, neuroticism: 0.30, expressiveness: 0.50, tempo: 0.45 },
                    vocalProfile: { pitchHz: 114, formantScale: 0.90, speakingRateWps: 2.35, level: 0.23 },
                    goals: [
                        { id: 'arthur-check-crt', kind: 'review_display', description: 'Inspect batch job output on the CRT terminal', targetId: 'monitor', priority: 0.76, recurring: true },
                        { id: 'arthur-sync-diane', kind: 'coordinate_with', description: 'Verify ledger filing with Diane', peerId: 'diane', topic: 'batch', priority: 0.66 },
                    ],
                    beliefs: [
                        { id: 'arthur-b1', topic: 'batch', statement: 'Batch job 042 on TTY01 is queued for ledger reconciliation.' },
                    ],
                },
                {
                    id: 'diane',
                    name: 'Diane',
                    role: 'operations_clerk',
                    at: [1.12, 0.40, 0.0],
                    yaw: 2.75,
                    look: HUMAN_LOOKS.diane_70s,
                    garmentType: 'shirt',
                    traits: { openness: 0.66, conscientiousness: 0.82, extraversion: 0.64, agreeableness: 0.78, neuroticism: 0.24, expressiveness: 0.62, tempo: 0.56 },
                    vocalProfile: { pitchHz: 204, formantScale: 1.07, speakingRateWps: 2.65, level: 0.22 },
                    goals: [
                        { id: 'diane-check-files', kind: 'inspect_target', description: 'Check filing cabinet archives and ledger notes', targetId: 'file-cab-1', priority: 0.70, recurring: true },
                        { id: 'diane-sync-arthur', kind: 'coordinate_with', description: 'Coordinate terminal printout review with Arthur', peerId: 'arthur', topic: 'ledger', priority: 0.62 },
                    ],
                    beliefs: [
                        { id: 'diane-b1', topic: 'ledger', statement: 'The quarterly batch punch cards are archived in drawer two.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-1.02, -0.84, 1.40], target: [-0.04, 0.56, 0.88] },
            overview_cam: { eye: [-1.92, -1.52, 2.04], target: [-0.10, 0.68, 0.82] },
            detail_cam: { eye: [0.36, -0.22, 1.06], target: [-0.02, 0.48, 0.82] },
        };
    } else if (key === 'warehouse_dispatch') {
        // 3. WAREHOUSE DISPATCH — NO office desk! Rolling steel logistics dispatch cart in high-bay aisle!
        bodies.push(...buildRoomShell({
            floorColor: [0.46, 0.47, 0.48],
            backWallColor: [0.64, 0.65, 0.66],
            sideWallColor: [0.60, 0.61, 0.62],
            baseboardColor: [0.34, 0.35, 0.37],
            backWallY: 2.08,
            sideWallX: 2.55,
            floorHalf: 5.0,
        }));

        furnitureSpec = { kind: 'rolling_steel_dispatch_cart', widthM: 0.72, depthM: 0.54, topZ };
        bodies.push(
            // Compact rolling steel industrial dispatch cart (0.72 x 0.54 m deck on 4 grounded casters!)
            { id: 'desk', type: 'fixed', shape: { type: 'box', hx: 0.36, hy: 0.27, hz: 0.016 }, at: [0.0, 0.48, topZ - 0.016], friction: 0.58, color: [0.22, 0.29, 0.38] },
            { id: 'cart-frame', type: 'fixed', shape: { type: 'box', hx: 0.34, hy: 0.25, hz: 0.354 }, at: [0.0, 0.48, 0.354], color: [0.22, 0.29, 0.38] },
            { id: 'leg-l-foot', type: 'fixed', shape: { type: 'cylinder', r: 0.048, half: 0.048 }, at: [-0.295, 0.275, 0.048], color: [0.10, 0.11, 0.13] },
            { id: 'leg-r-foot', type: 'fixed', shape: { type: 'cylinder', r: 0.048, half: 0.048 }, at: [0.295, 0.275, 0.048], color: [0.10, 0.11, 0.13] },
            // Amber strobe beacon on rear-left corner of cart
            { id: 'beacon-wh', type: 'fixed', shape: { type: 'cylinder', r: 0.032, half: 0.042 }, at: [-0.28, 0.67, topZ + 0.042], color: [0.98, 0.62, 0.08] },
            // Yellow floor safety aisle stripes + forklift rubber tyre wear tracks!
            { id: 'wh-stripe-f', type: 'fixed', shape: { type: 'box', hx: 3.2, hy: 0.045, hz: 0.002 }, at: [0, -0.68, 0.002], color: [0.92, 0.74, 0.08] },
            { id: 'wh-stripe-b', type: 'fixed', shape: { type: 'box', hx: 3.2, hy: 0.045, hz: 0.002 }, at: [0, 1.12, 0.002], color: [0.92, 0.74, 0.08] },
            { id: 'wh-track-1', type: 'fixed', shape: { type: 'box', hx: 3.2, hy: 0.12, hz: 0.001 }, at: [0, -0.28, 0.001], color: [0.36, 0.37, 0.38] },
            { id: 'wh-track-2', type: 'fixed', shape: { type: 'box', hx: 3.2, hy: 0.12, hz: 0.001 }, at: [0, 0.88, 0.001], color: [0.36, 0.37, 0.38] },
            // Two full selective pallet rack bays w/ slatted Euro-pallets & taped cartons
            { id: 'rack-l', type: 'fixed', shape: { type: 'box', hx: 0.96, hy: 0.42, hz: 1.225 }, at: [-1.20, 1.60, 1.225], color: [0.14, 0.32, 0.58] },
            { id: 'rack-r', type: 'fixed', shape: { type: 'box', hx: 0.96, hy: 0.42, hz: 1.225 }, at: [1.16, 1.60, 1.225], color: [0.14, 0.32, 0.58] },
            // Domed safety bollard & 208L hydraulic/solvent ribbed drums on yellow spill bund
            { id: 'bollard-l', type: 'fixed', shape: { type: 'cylinder', r: 0.09, half: 0.485 }, at: [-1.52, 0.22, 0.485], color: [0.95, 0.74, 0.08] },
            { id: 'bund-l', type: 'fixed', shape: { type: 'box', hx: 0.36, hy: 0.56, hz: 0.05 }, at: [-1.58, 0.85, 0.05], color: [0.92, 0.74, 0.08] },
            { id: 'drum-blue', type: 'fixed', shape: { type: 'cylinder', r: 0.275, half: 0.43 }, at: [-1.58, 0.62, 0.53], color: [0.12, 0.36, 0.68] },
            { id: 'drum-red', type: 'fixed', shape: { type: 'cylinder', r: 0.275, half: 0.43 }, at: [-1.58, 1.15, 0.53], color: [0.76, 0.16, 0.14] },
        );

        const pc = buildComputerPeripheralCluster({
            deskTopZ: topZ,
            kbCenterX: -0.075, kbCenterY: 0.37,
            mouseCenterX: 0.20, mouseCenterY: 0.37,
            mousepadHalfX: 0.105, mousepadHalfY: 0.095,
            monitorX: 0.0, monitorY: 0.64, monitorZ: 1.07,
            monitorWidth: 0.38, monitorHeight: 0.25, monitorDepth: 0.042, monitorBezel: 0.016,
            monitorStyle: 'rugged_mast',
            standColor: [0.18, 0.20, 0.24],
            keyTheme: 'industrial',
            seed, dustIntensity, frictionVariance, dustParticleCount,
        });
        bodies.push(...pc.bodies);
        constraints.push(...pc.constraints);
        contacts.push(...pc.contacts);
        particles = pc.particles;
        keys = pc.keys;
        mergeLooks(pc.cadLooks);
        interactiveSpec = { computer: pc.computerSpec };

        // Cart frame carries the complete unified rolling cart B-rep CAD; hide primitive desk top mesh
        cadBodyLooks.set('desk', []);

        if (includeHumans) {
            humans = [
                { id: 'devon', at: [-0.88, 0.92, 0.0], yaw: -0.40, look: HUMAN_LOOKS.devon_hivis },
                { id: 'elena', at: [1.08, 0.42, 0.0], yaw: 2.75, look: HUMAN_LOOKS.elena_ops },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'devon',
                    name: 'Devon',
                    role: 'logistics_lead',
                    at: [-0.88, 0.92, 0.0],
                    yaw: -0.40,
                    look: HUMAN_LOOKS.devon_hivis,
                    garmentType: 'apron',
                    traits: { openness: 0.58, conscientiousness: 0.84, extraversion: 0.66, agreeableness: 0.70, neuroticism: 0.20, expressiveness: 0.62, tempo: 0.58 },
                    vocalProfile: { pitchHz: 120, formantScale: 0.93, speakingRateWps: 2.65, level: 0.25 },
                    goals: [
                        { id: 'devon-check-wms', kind: 'review_display', description: 'Confirm pallet manifest on rugged WMS terminal', targetId: 'monitor', priority: 0.78, recurring: true },
                        { id: 'devon-sync-elena', kind: 'coordinate_with', description: 'Coordinate bay 4 dispatch clearance with Elena', peerId: 'elena', topic: 'dispatch', priority: 0.72 },
                    ],
                    beliefs: [
                        { id: 'devon-b1', topic: 'dispatch', statement: 'Pallet 108 in bay four is staged and cleared for outbound WMS dispatch.' },
                    ],
                },
                {
                    id: 'elena',
                    name: 'Elena',
                    role: 'warehouse_safety_ops',
                    at: [1.08, 0.42, 0.0],
                    yaw: 2.75,
                    look: HUMAN_LOOKS.elena_ops,
                    garmentType: 'apron',
                    traits: { openness: 0.64, conscientiousness: 0.90, extraversion: 0.60, agreeableness: 0.74, neuroticism: 0.22, expressiveness: 0.58, tempo: 0.54 },
                    vocalProfile: { pitchHz: 198, formantScale: 1.06, speakingRateWps: 2.70, level: 0.24 },
                    goals: [
                        { id: 'elena-inspect-racks', kind: 'monitor_equipment', description: 'Inspect pallet rack aisle clearance and hazmat drums', targetId: 'rack-l', priority: 0.74, recurring: true },
                        { id: 'elena-sync-devon', kind: 'coordinate_with', description: 'Confirm aisle safety with Devon', peerId: 'devon', topic: 'safety', priority: 0.68 },
                    ],
                    beliefs: [
                        { id: 'elena-b1', topic: 'safety', statement: 'The high-bay aisle is clear and spill bund containment checks out.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-1.18, -0.96, 1.48], target: [0.0, 0.62, 0.92] },
            overview_cam: { eye: [-2.15, -1.65, 2.35], target: [0.0, 0.85, 0.95] },
            detail_cam: { eye: [0.42, -0.18, 1.12], target: [0.0, 0.48, 0.86] },
        };
    } else if (key === 'datacenter_noc') {
        // 4. DATACENTER NOC — Narrow rolling aluminum ESD KVM crash-cart inside a 6-rack contained cold aisle!
        bodies.push(...buildRoomShell({
            floorColor: [0.26, 0.29, 0.34],
            backWallColor: [0.16, 0.19, 0.25],
            sideWallColor: [0.18, 0.21, 0.27],
            baseboardColor: [0.12, 0.14, 0.18],
            backWallY: 2.02,
            sideWallX: 2.25,
        }));

        furnitureSpec = { kind: 'aluminum_esd_kvm_crash_cart', widthM: 0.62, depthM: 0.46, topZ };
        bodies.push(
            // Compact ESD aluminum crash-cart (0.62 x 0.46 m deck on 4 grounded casters!)
            { id: 'desk', type: 'fixed', shape: { type: 'box', hx: 0.31, hy: 0.23, hz: 0.012 }, at: [0.0, 0.45, topZ - 0.012], friction: 0.52, color: [0.64, 0.68, 0.74] },
            { id: 'cart-kvm', type: 'fixed', shape: { type: 'box', hx: 0.30, hy: 0.22, hz: 0.364 }, at: [0.0, 0.45, 0.364], color: [0.64, 0.68, 0.74] },
            { id: 'leg-l-foot', type: 'fixed', shape: { type: 'cylinder', r: 0.038, half: 0.038 }, at: [-0.255, 0.275, 0.038], color: [0.10, 0.11, 0.14] },
            { id: 'leg-r-foot', type: 'fixed', shape: { type: 'cylinder', r: 0.038, half: 0.038 }, at: [0.255, 0.275, 0.038], color: [0.10, 0.11, 0.14] },
            // Cold-aisle raised perforated floor airflow tiles
            { id: 'dc-grate-1', type: 'fixed', shape: { type: 'box', hx: 0.90, hy: 0.28, hz: 0.002 }, at: [0.0, 0.20, 0.002], color: [0.18, 0.22, 0.28] },
            { id: 'dc-grate-2', type: 'fixed', shape: { type: 'box', hx: 0.90, hy: 0.28, hz: 0.002 }, at: [0.0, 0.82, 0.002], color: [0.18, 0.22, 0.28] },
            // 6 FULL 42U DATACENTER SERVER CABINETS forming a true contained cold aisle (Back + Left + Right!)
            { id: 'rack-1', type: 'fixed', shape: { type: 'box', hx: 0.30, hy: 0.45, hz: 1.01 }, at: [-1.05, 1.50, 1.01], color: [0.13, 0.15, 0.18] },
            { id: 'rack-2', type: 'fixed', shape: { type: 'box', hx: 0.30, hy: 0.45, hz: 1.01 }, at: [-0.35, 1.50, 1.01], color: [0.13, 0.15, 0.18] },
            { id: 'rack-3', type: 'fixed', shape: { type: 'box', hx: 0.30, hy: 0.45, hz: 1.01 }, at: [0.35, 1.50, 1.01], color: [0.13, 0.15, 0.18] },
            { id: 'rack-4', type: 'fixed', shape: { type: 'box', hx: 0.30, hy: 0.45, hz: 1.01 }, at: [1.05, 1.50, 1.01], color: [0.13, 0.15, 0.18] },
            { id: 'rack-5', type: 'fixed', shape: { type: 'box', hx: 0.30, hy: 0.45, hz: 1.01 }, at: [-1.52, 0.48, 1.01], rot: rotZ(90), color: [0.13, 0.15, 0.18] },
            { id: 'rack-6', type: 'fixed', shape: { type: 'box', hx: 0.30, hy: 0.45, hz: 1.01 }, at: [1.52, 0.48, 1.01], rot: rotZ(-90), color: [0.13, 0.15, 0.18] },
        );

        const pc = buildComputerPeripheralCluster({
            deskTopZ: topZ,
            kbCenterX: -0.075, kbCenterY: 0.365,
            mouseCenterX: 0.195, mouseCenterY: 0.365,
            mousepadHalfX: 0.092, mousepadHalfY: 0.088,
            monitorX: 0.0, monitorY: 0.59, monitorZ: 0.94,
            monitorWidth: 0.34, monitorHeight: 0.22,
            monitorStyle: 'kvm_15',
            standColor: [0.70, 0.74, 0.80],
            keyTheme: 'industrial',
            seed, dustIntensity, frictionVariance, dustParticleCount,
        });
        bodies.push(...pc.bodies);
        constraints.push(...pc.constraints);
        contacts.push(...pc.contacts);
        particles = pc.particles;
        keys = pc.keys;
        mergeLooks(pc.cadLooks);
        interactiveSpec = { computer: pc.computerSpec };
        cadBodyLooks.set('desk', []);

        if (includeHumans) {
            humans = [
                { id: 'sam', at: [-0.82, 0.78, 0.0], yaw: -0.25, look: HUMAN_LOOKS.sam_sre },
                { id: 'aisha', at: [0.84, 0.62, 0.0], yaw: 2.75, look: HUMAN_LOOKS.aisha_sre },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'sam',
                    name: 'Sam',
                    role: 'site_reliability_engineer',
                    at: [-0.82, 0.78, 0.0],
                    yaw: -0.25,
                    look: HUMAN_LOOKS.sam_sre,
                    garmentType: 'shirt',
                    traits: { openness: 0.72, conscientiousness: 0.86, extraversion: 0.54, agreeableness: 0.68, neuroticism: 0.28, expressiveness: 0.56, tempo: 0.55 },
                    vocalProfile: { pitchHz: 132, formantScale: 0.95, speakingRateWps: 2.70, level: 0.25 },
                    goals: [
                        { id: 'sam-check-kvm', kind: 'review_display', description: 'Check NVMe swap diagnostics on KVM crash-cart monitor', targetId: 'monitor', priority: 0.80, recurring: true },
                        { id: 'sam-sync-aisha', kind: 'coordinate_with', description: 'Report rack health to Aisha over cold-aisle noise', peerId: 'aisha', topic: 'rack', priority: 0.70 },
                    ],
                    beliefs: [
                        { id: 'sam-b1', topic: 'rack', statement: 'Rack A05 NVMe array rebuilt cleanly with zero ECC errors.' },
                    ],
                },
                {
                    id: 'aisha',
                    name: 'Aisha',
                    role: 'datacenter_infra_engineer',
                    at: [0.84, 0.62, 0.0],
                    yaw: 2.75,
                    look: HUMAN_LOOKS.aisha_sre,
                    garmentType: 'shirt',
                    traits: { openness: 0.76, conscientiousness: 0.88, extraversion: 0.62, agreeableness: 0.76, neuroticism: 0.20, expressiveness: 0.64, tempo: 0.58 },
                    vocalProfile: { pitchHz: 208, formantScale: 1.07, speakingRateWps: 2.75, level: 0.25 },
                    goals: [
                        { id: 'aisha-inspect-rack', kind: 'monitor_equipment', description: 'Inspect 42U cold-aisle server cabinets for thermal alerts', targetId: 'rack-3', priority: 0.76, recurring: true },
                        { id: 'aisha-sync-sam', kind: 'coordinate_with', description: 'Confirm cold-aisle airflow balance with Sam', peerId: 'sam', topic: 'cooling', priority: 0.66 },
                    ],
                    beliefs: [
                        { id: 'aisha-b1', topic: 'cooling', statement: 'Cold-aisle intake temperature is steady at nineteen degrees Celsius.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-0.86, -0.92, 1.44], target: [0.0, 0.62, 0.90] },
            overview_cam: { eye: [-1.15, -1.65, 2.02], target: [0.0, 0.78, 0.92] },
            detail_cam: { eye: [0.36, -0.14, 1.06], target: [0.0, 0.45, 0.82] },
        };
    } else if (key === 'trading_desk') {
        // 5. TRADING DESK — Wide 1.92 m dark walnut quant turret + wraparound triple-monitor cockpit!
        bodies.push(...buildRoomShell({
            floorColor: [0.22, 0.25, 0.30],
            backWallColor: [0.18, 0.22, 0.29],
            sideWallColor: [0.20, 0.24, 0.31],
            baseboardColor: [0.12, 0.14, 0.18],
        }));

        furnitureSpec = { kind: 'wide_walnut_trading_turret', widthM: 1.92, depthM: 0.80, topZ };
        const monY = 0.76, monZ = 1.01;
        bodies.push(
            { id: 'desk', type: 'fixed', shape: { type: 'box', hx: 0.96, hy: 0.40, hz: 0.018 }, at: [0.0, 0.58, topZ - 0.018], friction: 0.48, color: [0.26, 0.18, 0.13] },
            { id: 'tr-frame', type: 'fixed', shape: { type: 'box', hx: 0.88, hy: 0.34, hz: 0.352 }, at: [0.0, 0.58, 0.352], color: [0.14, 0.16, 0.20] },
            { id: 'leg-l-foot', type: 'fixed', shape: { type: 'box', hx: 0.04, hy: 0.34, hz: 0.010 }, at: [-0.84, 0.58, 0.010], color: [0.14, 0.16, 0.20] },
            { id: 'leg-r-foot', type: 'fixed', shape: { type: 'box', hx: 0.04, hy: 0.34, hz: 0.010 }, at: [0.84, 0.58, 0.010], color: [0.14, 0.16, 0.20] },
            // Wraparound left & right angled telemetry displays
            { id: 'tr-base-l', type: 'fixed', shape: { type: 'box', hx: 0.08, hy: 0.06, hz: 0.008 }, at: [-0.54, monY - 0.07, topZ + 0.008], color: [0.74, 0.77, 0.81] },
            { id: 'tr-neck-l', type: 'fixed', shape: { type: 'box', hx: 0.022, hy: 0.016, hz: 0.125 }, at: [-0.54, monY - 0.07, topZ + 0.133], color: [0.74, 0.77, 0.81] },
            { id: 'tr-mon-l', type: 'fixed', shape: { type: 'box', hx: 0.23, hy: 0.012, hz: 0.145 }, at: [-0.55, monY - 0.09, monZ], rot: rotZ(-24), color: [0.10, 0.12, 0.16] },
            { id: 'tr-base-r', type: 'fixed', shape: { type: 'box', hx: 0.08, hy: 0.06, hz: 0.008 }, at: [0.54, monY - 0.07, topZ + 0.008], color: [0.74, 0.77, 0.81] },
            { id: 'tr-neck-r', type: 'fixed', shape: { type: 'box', hx: 0.022, hy: 0.016, hz: 0.125 }, at: [0.54, monY - 0.07, topZ + 0.133], color: [0.74, 0.77, 0.81] },
            { id: 'tr-mon-r', type: 'fixed', shape: { type: 'box', hx: 0.23, hy: 0.012, hz: 0.145 }, at: [0.55, monY - 0.09, monZ], rot: rotZ(24), color: [0.10, 0.12, 0.16] },
            // LED market ticker wall
            { id: 'led-ticker-1', type: 'fixed', shape: { type: 'box', hx: 1.65, hy: 0.015, hz: 0.036 }, at: [0, 1.61, 1.60], color: [0.10, 0.90, 0.56] },
            { id: 'led-ticker-2', type: 'fixed', shape: { type: 'box', hx: 1.65, hy: 0.015, hz: 0.024 }, at: [0, 1.61, 1.49], color: [0.20, 0.68, 0.98] },
            { id: 'chair-tr', type: 'fixed', shape: { type: 'cylinder', r: 0.26, half: 0.23 }, at: [1.34, 1.02, 0.23], rot: rotZ(-36), color: [0.15, 0.16, 0.20] },
        );

        const pc = buildComputerPeripheralCluster({
            deskTopZ: topZ,
            kbCenterX: -0.04, kbCenterY: 0.38,
            mouseCenterX: 0.26, mouseCenterY: 0.38,
            monitorX: 0.0, monitorY: monY, monitorZ: monZ,
            monitorWidth: 0.56, monitorHeight: 0.32,
            monitorStyle: 'studio',
            seed, dustIntensity, frictionVariance, dustParticleCount,
        });
        bodies.push(...pc.bodies);
        constraints.push(...pc.constraints);
        contacts.push(...pc.contacts);
        particles = pc.particles;
        keys = pc.keys;
        mergeLooks(pc.cadLooks);
        interactiveSpec = { computer: pc.computerSpec };

        cadBodyLooks.set('desk', buildDeskTopCad({ width: 1.92, depth: 0.80, thickness: 0.036, color: [0.26, 0.18, 0.13] }));
        cadBodyLooks.set('tr-mon-l', buildStudioMonitorCad({ width: 0.46, height: 0.29, depth: 0.020 }));
        cadBodyLooks.set('tr-mon-r', buildStudioMonitorCad({ width: 0.46, height: 0.29, depth: 0.020 }));

        if (includeHumans) {
            humans = [
                { id: 'marcus', at: [-1.18, 1.08, 0.0], yaw: -0.45, look: HUMAN_LOOKS.marcus },
                { id: 'priya', at: [1.32, 0.44, 0.0], yaw: 2.75, look: HUMAN_LOOKS.priya },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'marcus',
                    name: 'Marcus',
                    role: 'quantitative_trader',
                    at: [-1.18, 1.08, 0.0],
                    yaw: -0.45,
                    look: HUMAN_LOOKS.marcus,
                    garmentType: 'shirt',
                    traits: { openness: 0.65, conscientiousness: 0.86, extraversion: 0.62, agreeableness: 0.60, neuroticism: 0.30, expressiveness: 0.60, tempo: 0.64 },
                    vocalProfile: { pitchHz: 118, formantScale: 0.92, speakingRateWps: 2.85, level: 0.23 },
                    goals: [
                        { id: 'marcus-watch-turret', kind: 'review_display', description: 'Monitor order fills across triple-monitor trading turret', targetId: 'monitor', priority: 0.82, recurring: true },
                        { id: 'marcus-sync-priya', kind: 'coordinate_with', description: 'Coordinate risk exposure limits with Priya', peerId: 'priya', topic: 'risk', priority: 0.72 },
                    ],
                    beliefs: [
                        { id: 'marcus-b1', topic: 'risk', statement: 'Delta exposure is hedged within intraday desk risk thresholds.' },
                    ],
                },
                {
                    id: 'priya',
                    name: 'Priya',
                    role: 'risk_analyst',
                    at: [1.32, 0.44, 0.0],
                    yaw: 2.75,
                    look: HUMAN_LOOKS.priya,
                    garmentType: 'shirt',
                    traits: { openness: 0.74, conscientiousness: 0.92, extraversion: 0.56, agreeableness: 0.72, neuroticism: 0.24, expressiveness: 0.56, tempo: 0.58 },
                    vocalProfile: { pitchHz: 215, formantScale: 1.09, speakingRateWps: 2.75, level: 0.22 },
                    goals: [
                        { id: 'priya-watch-ticker', kind: 'review_display', description: 'Verify live market ticker wall and execution fills', targetId: 'tr-mon-r', priority: 0.78, recurring: true },
                        { id: 'priya-sync-marcus', kind: 'coordinate_with', description: 'Confirm liquidity status with Marcus', peerId: 'marcus', topic: 'liquidity', priority: 0.68 },
                    ],
                    beliefs: [
                        { id: 'priya-b1', topic: 'liquidity', statement: 'Order book liquidity is stable and variance limits remain green.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-1.12, -0.88, 1.44], target: [0.0, 0.56, 0.90] },
            overview_cam: { eye: [-2.05, -1.62, 2.10], target: [0.0, 0.65, 0.85] },
            detail_cam: { eye: [0.42, -0.22, 1.08], target: [0.0, 0.48, 0.82] },
        };
    } else if (key === 'wet_lab_clinic') {
        // 6. WET-LAB CLINIC — 1.88 m black phenolic & brushed-stainless island bench + Balance, Microscope & right LIMS!
        bodies.push(...buildRoomShell({
            floorColor: [0.80, 0.84, 0.88],
            backWallColor: [0.93, 0.96, 0.98],
            sideWallColor: [0.90, 0.94, 0.97],
            baseboardColor: [0.68, 0.74, 0.80],
        }));

        const labBenchTopZ = 0.800; // Tall chemical-resistant island lab bench!
        furnitureSpec = { kind: 'phenolic_stainless_island_lab_bench', widthM: 1.88, depthM: 0.78, labBenchTopZ, limsTopZ: topZ };
        bodies.push(
            // Main 1.20 m black phenolic island bench (height = 0.80 m) + stepped right-hand LIMS informatics wing (0.68 m, z = 0.740 m)
            { id: 'lab-bench-main', type: 'fixed', shape: { type: 'box', hx: 0.60, hy: 0.39, hz: labBenchTopZ / 2 }, at: [-0.34, 0.58, labBenchTopZ / 2], friction: 0.55, color: [0.13, 0.14, 0.16] },
            { id: 'desk', type: 'fixed', shape: { type: 'box', hx: 0.34, hy: 0.36, hz: 0.018 }, at: [0.60, 0.56, topZ - 0.018], friction: 0.52, color: [0.16, 0.17, 0.20] },
            { id: 'leg-l-foot', type: 'fixed', shape: { type: 'cylinder', r: 0.028, half: 0.010 }, at: [-0.88, 0.25, 0.010], color: [0.76, 0.80, 0.85] },
            { id: 'leg-r-foot', type: 'fixed', shape: { type: 'cylinder', r: 0.028, half: 0.010 }, at: [0.88, 0.26, 0.010], color: [0.76, 0.80, 0.85] },
            { id: 'lims-leg-f', type: 'fixed', shape: { type: 'cylinder', r: 0.020, half: (topZ - 0.036) / 2 }, at: [0.88, 0.26, (topZ - 0.036) / 2], color: [0.76, 0.80, 0.85] },
            { id: 'lims-leg-b', type: 'fixed', shape: { type: 'cylinder', r: 0.020, half: (topZ - 0.036) / 2 }, at: [0.88, 0.86, (topZ - 0.036) / 2], color: [0.76, 0.80, 0.85] },
            // B-rep Analytical Microbalance + B-rep Compound Optical Microscope flush at z = 0.800 m!
            { id: 'lab-balance', type: 'fixed', shape: { type: 'box', hx: 0.11, hy: 0.17, hz: 0.156 }, at: [-0.56, 0.58, labBenchTopZ + 0.156], color: [0.91, 0.93, 0.95] },
            { id: 'lab-microscope', type: 'fixed', shape: { type: 'box', hx: 0.095, hy: 0.13, hz: 0.195 }, at: [-0.10, 0.56, labBenchTopZ + 0.195], color: [0.90, 0.91, 0.93] },
            // 96-well assay microplates + Schott glass reagent bottles + dynamic sample vial!
            { id: 'lab-plate-1', type: 'fixed', shape: { type: 'box', hx: 0.064, hy: 0.043, hz: 0.009 }, at: [-0.34, 0.34, labBenchTopZ + 0.009], color: [0.16, 0.58, 0.82] },
            { id: 'lab-plate-2', type: 'fixed', shape: { type: 'box', hx: 0.064, hy: 0.043, hz: 0.009 }, at: [-0.16, 0.34, labBenchTopZ + 0.009], color: [0.20, 0.74, 0.62] },
            { id: 'lab-bottle-1', type: 'fixed', shape: { type: 'cylinder', r: 0.036, half: 0.079 }, at: [-0.78, 0.78, labBenchTopZ + 0.079], color: [0.18, 0.62, 0.84] },
            { id: 'lab-bottle-2', type: 'fixed', shape: { type: 'cylinder', r: 0.036, half: 0.079 }, at: [-0.78, 0.64, labBenchTopZ + 0.079], color: [0.84, 0.54, 0.16] },
            { id: 'lab-vial', type: 'dynamic', shape: { type: 'cylinder', r: 0.012, half: 0.024 }, at: [-0.46, 0.34, labBenchTopZ + 0.024], mass: 0.018, friction: 0.65, color: [0.22, 0.76, 0.92] },
            // Cleanroom biosafety fume hood grounded flush at z = 0 behind bench
            { id: 'lab-hood', type: 'fixed', shape: { type: 'box', hx: 0.48, hy: 0.34, hz: 0.98 }, at: [-1.18, 1.32, 0.98], color: [0.90, 0.93, 0.96] },
        );

        // Compact articulated post-arm LIMS display + compact keyboard/mouse on right zone (ZERO PC tower!)
        const pc = buildComputerPeripheralCluster({
            deskTopZ: topZ,
            kbCenterX: 0.46, kbCenterY: 0.37,
            mouseCenterX: 0.74, mouseCenterY: 0.37,
            mousepadHalfX: 0.095, mousepadHalfY: 0.095,
            mousepadColor: [0.84, 0.88, 0.92],
            monitorX: 0.58, monitorY: 0.74, monitorZ: 1.00,
            monBaseX: 0.72, monBaseY: 0.78,
            monitorWidth: 0.40, monitorHeight: 0.25,
            monitorStyle: 'lims_arm',
            standColor: [0.82, 0.86, 0.90],
            seed, dustIntensity: dustIntensity * 0.35, frictionVariance, dustParticleCount: Math.round(dustParticleCount * 0.5),
        });
        bodies.push(...pc.bodies);
        constraints.push(...pc.constraints);
        contacts.push(...pc.contacts);
        particles = pc.particles;
        keys = pc.keys;
        mergeLooks(pc.cadLooks);

        cadBodyLooks.set('desk', buildDeskTopCad({ width: 0.68, depth: 0.72, thickness: 0.036, color: [0.15, 0.16, 0.19], isMetal: true }));
        interactiveSpec = {
            computer: pc.computerSpec,
            lab: {
                benchTopZ: labBenchTopZ,
                balancePanPos: [-0.56, 0.592, labBenchTopZ + 0.111],
                microscopePos: [-0.10, 0.56, labBenchTopZ],
                vialPos: [-0.46, 0.34, labBenchTopZ + 0.024],
                platePos: [-0.34, 0.34, labBenchTopZ + 0.009],
            },
        };

        if (includeHumans) {
            humans = [
                { id: 'drlin', at: [-0.36, 1.24, 0.0], yaw: -0.78, look: HUMAN_LOOKS.dr_lin },
                { id: 'drpatel', at: [1.34, 0.52, 0.0], yaw: 2.65, look: HUMAN_LOOKS.dr_patel },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'drlin',
                    name: 'Dr. Lin',
                    role: 'principal_biochemist',
                    at: [-0.36, 1.24, 0.0],
                    yaw: -0.78,
                    look: HUMAN_LOOKS.dr_lin,
                    garmentType: 'lab_coat',
                    traits: { openness: 0.84, conscientiousness: 0.94, extraversion: 0.52, agreeableness: 0.76, neuroticism: 0.20, expressiveness: 0.54, tempo: 0.48 },
                    vocalProfile: { pitchHz: 218, formantScale: 1.10, speakingRateWps: 2.55, level: 0.21 },
                    goals: [
                        { id: 'drlin-inspect-balance', kind: 'monitor_equipment', description: 'Verify analytical microbalance draft shield and sample vial', targetId: 'lab-balance', priority: 0.82, recurring: true },
                        { id: 'drlin-sync-drpatel', kind: 'coordinate_with', description: 'Share 96-well assay QC result with Dr. Patel', peerId: 'drpatel', topic: 'assay', priority: 0.72 },
                    ],
                    beliefs: [
                        { id: 'drlin-b1', topic: 'assay', statement: 'Plate 96 calibration curve achieved ninety nine point four percent linearity.' },
                    ],
                },
                {
                    id: 'drpatel',
                    name: 'Dr. Patel',
                    role: 'clinical_lab_director',
                    at: [1.34, 0.52, 0.0],
                    yaw: 2.65,
                    look: HUMAN_LOOKS.dr_patel,
                    garmentType: 'lab_coat',
                    traits: { openness: 0.76, conscientiousness: 0.90, extraversion: 0.58, agreeableness: 0.78, neuroticism: 0.18, expressiveness: 0.56, tempo: 0.46 },
                    vocalProfile: { pitchHz: 124, formantScale: 0.94, speakingRateWps: 2.45, level: 0.22 },
                    goals: [
                        { id: 'drpatel-check-lims', kind: 'review_display', description: 'Review LIMS informatics record on articulated display', targetId: 'monitor', priority: 0.78, recurring: true },
                        { id: 'drpatel-sync-drlin', kind: 'coordinate_with', description: 'Confirm reagent provenance with Dr. Lin', peerId: 'drlin', topic: 'reagent', priority: 0.66 },
                    ],
                    beliefs: [
                        { id: 'drpatel-b1', topic: 'reagent', statement: 'Buffer lot 14B is logged in LIMS and cleared for clinical microscopy.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-1.08, -0.86, 1.44], target: [-0.08, 0.56, 0.90] },
            overview_cam: { eye: [-1.96, -1.52, 2.08], target: [-0.06, 0.68, 0.86] },
            detail_cam: { eye: [-0.34, -0.18, 1.18], target: [-0.34, 0.54, 0.92] },
        };
    } else if (key === 'factory_cnc_cell') {
        // 7. FACTORY CNC CELL — Floor-bolted steel angled CNC HMI pedestal + E-stop next to 5-axis CNC center!
        bodies.push(...buildRoomShell({
            floorColor: [0.42, 0.44, 0.46],
            backWallColor: [0.56, 0.58, 0.60],
            sideWallColor: [0.52, 0.54, 0.57],
            baseboardColor: [0.28, 0.30, 0.34],
            backWallY: 2.00,
            sideWallX: 2.40,
        }));

        furnitureSpec = { kind: 'bolted_steel_cnc_hmi_pedestal', widthM: 0.68, depthM: 0.48, topZ };
        bodies.push(
            // Floor-bolted heavy steel CNC HMI pedestal (0.68 x 0.48 m console at x = 0.16)
            { id: 'desk', type: 'fixed', shape: { type: 'box', hx: 0.34, hy: 0.24, hz: 0.016 }, at: [0.16, 0.46, topZ - 0.016], friction: 0.60, color: [0.22, 0.25, 0.30] },
            { id: 'cnc-pedestal', type: 'fixed', shape: { type: 'box', hx: 0.26, hy: 0.21, hz: 0.354 }, at: [0.16, 0.46, 0.354], color: [0.22, 0.25, 0.30] },
            { id: 'leg-l-foot', type: 'fixed', shape: { type: 'box', hx: 0.05, hy: 0.20, hz: 0.009 }, at: [-0.05, 0.46, 0.009], color: [0.22, 0.25, 0.30] },
            { id: 'leg-r-foot', type: 'fixed', shape: { type: 'box', hx: 0.05, hy: 0.20, hz: 0.009 }, at: [0.37, 0.46, 0.009], color: [0.22, 0.25, 0.30] },
            // Yellow-housing red mushroom E-stop button on left shoulder of CNC HMI console
            { id: 'estop-box', type: 'fixed', shape: { type: 'box', hx: 0.043, hy: 0.043, hz: 0.023 }, at: [-0.11, 0.58, topZ + 0.023], color: [0.94, 0.76, 0.08] },
            // Yellow factory safety striping on concrete floor
            { id: 'fac-line-1', type: 'fixed', shape: { type: 'box', hx: 2.8, hy: 0.04, hz: 0.002 }, at: [0, -0.62, 0.002], color: [0.94, 0.76, 0.08] },
            { id: 'fac-line-2', type: 'fixed', shape: { type: 'box', hx: 0.04, hy: 1.5, hz: 0.002 }, at: [-1.52, 0.85, 0.002], color: [0.94, 0.76, 0.08] },
            // Full holed 5-axis CNC machining center revealing interior spindle, T-slot table & 3-tier stack light!
            { id: 'cnc-cell', type: 'fixed', shape: { type: 'box', hx: 0.70, hy: 0.46, hz: 1.03 }, at: [-0.82, 1.32, 1.03], color: [0.80, 0.83, 0.87] },
            // Industrial coolant drum & safety bollard
            { id: 'fac-drum', type: 'fixed', shape: { type: 'cylinder', r: 0.275, half: 0.43 }, at: [1.34, 1.32, 0.43], color: [0.16, 0.44, 0.64] },
            { id: 'fac-bollard', type: 'fixed', shape: { type: 'cylinder', r: 0.09, half: 0.485 }, at: [1.18, 0.26, 0.485], color: [0.95, 0.74, 0.08] },
        );

        const pc = buildComputerPeripheralCluster({
            deskTopZ: topZ,
            kbCenterX: 0.08, kbCenterY: 0.36,
            mouseCenterX: 0.34, mouseCenterY: 0.36,
            mousepadHalfX: 0.095, mousepadHalfY: 0.092,
            monitorX: 0.16, monitorY: 0.63, monitorZ: 0.99,
            monitorWidth: 0.38, monitorHeight: 0.26, monitorDepth: 0.036, monitorBezel: 0.018,
            monitorTiltRad: -0.16,
            monitorStyle: 'cnc_hmi',
            standColor: [0.22, 0.25, 0.30],
            keyTheme: 'industrial',
            seed, dustIntensity, frictionVariance, dustParticleCount,
        });
        bodies.push(...pc.bodies);
        constraints.push(...pc.constraints);
        contacts.push(...pc.contacts);
        particles = pc.particles;
        keys = pc.keys;
        mergeLooks(pc.cadLooks);
        cadBodyLooks.set('desk', []);
        interactiveSpec = {
            computer: pc.computerSpec,
            cnc: { estopPos: [-0.11, 0.58, topZ + 0.088], cncCenter: [-0.82, 1.32, 1.03] },
        };

        if (includeHumans) {
            humans = [
                { id: 'carlos', at: [-1.52, 0.58, 0.0], yaw: -0.25, look: HUMAN_LOOKS.devon_hivis },
                { id: 'hannah', at: [1.18, 0.68, 0.0], yaw: 2.75, look: HUMAN_LOOKS.elena_ops },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'carlos',
                    name: 'Carlos',
                    role: 'cnc_machinist',
                    at: [-1.52, 0.58, 0.0],
                    yaw: -0.25,
                    look: HUMAN_LOOKS.devon_hivis,
                    garmentType: 'apron',
                    traits: { openness: 0.60, conscientiousness: 0.90, extraversion: 0.58, agreeableness: 0.72, neuroticism: 0.22, expressiveness: 0.58, tempo: 0.52 },
                    vocalProfile: { pitchHz: 116, formantScale: 0.92, speakingRateWps: 2.55, level: 0.26 },
                    goals: [
                        { id: 'carlos-watch-cnc', kind: 'monitor_equipment', description: 'Monitor 5-axis CNC spindle enclosure and fixture', targetId: 'cnc-cell', priority: 0.84, recurring: true },
                        { id: 'carlos-sync-hannah', kind: 'coordinate_with', description: 'Coordinate CNC spindle interlock check with Hannah', peerId: 'hannah', topic: 'spindle', priority: 0.70 },
                    ],
                    beliefs: [
                        { id: 'carlos-b1', topic: 'spindle', statement: 'Five axis spindle warm up is complete and coolant pressure is nominal.' },
                    ],
                },
                {
                    id: 'hannah',
                    name: 'Hannah',
                    role: 'manufacturing_safety_engineer',
                    at: [1.18, 0.68, 0.0],
                    yaw: 2.75,
                    look: HUMAN_LOOKS.elena_ops,
                    garmentType: 'apron',
                    traits: { openness: 0.68, conscientiousness: 0.92, extraversion: 0.62, agreeableness: 0.74, neuroticism: 0.20, expressiveness: 0.60, tempo: 0.56 },
                    vocalProfile: { pitchHz: 202, formantScale: 1.07, speakingRateWps: 2.65, level: 0.25 },
                    goals: [
                        { id: 'hannah-check-hmi', kind: 'review_display', description: 'Verify CNC HMI pedestal alarms and E-stop clearance', targetId: 'monitor', priority: 0.80, recurring: true },
                        { id: 'hannah-sync-carlos', kind: 'coordinate_with', description: 'Confirm cell perimeter safety with Carlos', peerId: 'carlos', topic: 'interlock', priority: 0.68 },
                    ],
                    beliefs: [
                        { id: 'hannah-b1', topic: 'interlock', statement: 'HMI pedestal emergency stop loop tested green before cycle start.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-0.95, -0.92, 1.48], target: [-0.22, 0.72, 0.96] },
            overview_cam: { eye: [-2.02, -1.58, 2.20], target: [-0.20, 0.85, 0.95] },
            detail_cam: { eye: [0.58, -0.16, 1.10], target: [0.14, 0.48, 0.86] },
        };
    } else if (key === 'creative_studio') {
        // 8. CREATIVE STUDIO — Two-tier walnut & matte-charcoal audio production console + meter bridge & spun-copper monitors!
        bodies.push(...buildRoomShell({
            floorColor: [0.42, 0.33, 0.24],
            backWallColor: [0.24, 0.25, 0.29],
            sideWallColor: [0.26, 0.27, 0.31],
            baseboardColor: [0.16, 0.17, 0.20],
        }));
        // Ribbed acoustic wood slat diffuser wall across back wall
        for (let idx = 0; idx < 14; idx++) {
            bodies.push({
                id: `studio-slat-${idx}`,
                type: 'fixed',
                shape: { type: 'box', hx: 0.024, hy: 0.018, hz: 1.05 },
                at: [-1.17 + idx * 0.18, 1.602, 1.12],
                color: [0.48, 0.34, 0.22],
            });
        }

        const bridgeTopZ = topZ + 0.150; // 0.890 m raised outboard meter bridge!
        furnitureSpec = { kind: 'two_tier_audio_production_console', widthM: 1.60, depthM: 0.76, topZ, bridgeTopZ };
        bodies.push(
            { id: 'desk', type: 'fixed', shape: { type: 'box', hx: 0.80, hy: 0.38, hz: 0.018 }, at: [0.0, 0.58, topZ - 0.018], friction: 0.50, color: [0.18, 0.19, 0.22] },
            // Raised outboard meter bridge resting flush on desk at z = 0.740 -> top at 0.890 m!
            { id: 'studio-bridge', type: 'fixed', shape: { type: 'box', hx: 0.78, hy: 0.13, hz: 0.075 }, at: [0.0, 0.82, topZ + 0.075], color: [0.36, 0.24, 0.16] },
            // Solid walnut A-frame studio legs flush at z = 0
            { id: 'leg-l-foot', type: 'fixed', shape: { type: 'box', hx: 0.04, hy: 0.34, hz: 0.014 }, at: [-0.72, 0.58, 0.014], color: [0.34, 0.23, 0.15] },
            { id: 'leg-r-foot', type: 'fixed', shape: { type: 'box', hx: 0.04, hy: 0.34, hz: 0.014 }, at: [0.72, 0.58, 0.014], color: [0.34, 0.23, 0.15] },
            { id: 'studio-leg-l', type: 'fixed', shape: { type: 'box', hx: 0.035, hy: 0.30, hz: 0.338 }, at: [-0.72, 0.58, 0.366], color: [0.36, 0.24, 0.16] },
            { id: 'studio-leg-r', type: 'fixed', shape: { type: 'box', hx: 0.035, hy: 0.30, hz: 0.338 }, at: [0.72, 0.58, 0.366], color: [0.36, 0.24, 0.16] },
            // Dual spun-copper studio reference monitors perched on raised meter bridge (z = 0.890 m)!
            { id: 'spk-l', type: 'fixed', shape: { type: 'box', hx: 0.095, hy: 0.11, hz: 0.155 }, at: [-0.58, 0.82, bridgeTopZ + 0.155], rot: rotZ(-16), color: [0.14, 0.15, 0.18] },
            { id: 'spk-r', type: 'fixed', shape: { type: 'box', hx: 0.095, hy: 0.11, hz: 0.155 }, at: [0.58, 0.82, bridgeTopZ + 0.155], rot: rotZ(16), color: [0.14, 0.15, 0.18] },
            // MIDI / DAW audio control pad deck on left lower console deck
            { id: 'studio-midi', type: 'fixed', shape: { type: 'box', hx: 0.15, hy: 0.095, hz: 0.014 }, at: [-0.48, 0.44, topZ + 0.014], color: [0.14, 0.15, 0.18] },
            // Warm amber LED bias strip + potted ficus tree
            { id: 'led-studio-bias', type: 'fixed', shape: { type: 'box', hx: 1.15, hy: 0.015, hz: 0.025 }, at: [0, 1.59, 1.42], color: [0.98, 0.62, 0.28] },
            { id: 'plant-st', type: 'fixed', shape: { type: 'cylinder', r: 0.19, half: 0.18 }, at: [-1.34, 1.24, 0.18], color: [0.22, 0.24, 0.27] },
            { id: 'coffee-mug', type: 'dynamic', shape: { type: 'cylinder', r: 0.038, half: 0.048 }, at: [0.56, 0.42, topZ + 0.048], mass: 0.32, friction: 0.6, color: [0.16, 0.17, 0.20] },
        );

        const pc = buildComputerPeripheralCluster({
            deskTopZ: topZ,
            kbCenterX: -0.04, kbCenterY: 0.36,
            mouseCenterX: 0.26, mouseCenterY: 0.36,
            monitorX: 0.0, monitorY: 0.65, monitorZ: 1.07,
            monitorWidth: 0.56, monitorHeight: 0.31,
            monitorStyle: 'studio',
            seed, dustIntensity, frictionVariance, dustParticleCount,
        });
        bodies.push(...pc.bodies);
        constraints.push(...pc.constraints);
        contacts.push(...pc.contacts);
        particles = pc.particles;
        keys = pc.keys;
        mergeLooks(pc.cadLooks);
        cadBodyLooks.set('desk', buildDeskTopCad({ width: 1.60, depth: 0.76, thickness: 0.036, color: [0.18, 0.19, 0.22] }));
        cadBodyLooks.set('coffee-mug', buildCeramicEspressoMugCad());
        interactiveSpec = { computer: pc.computerSpec };

        if (includeHumans) {
            humans = [
                { id: 'sora', at: [-1.05, 1.02, 0.0], yaw: -0.45, look: HUMAN_LOOKS.sora_creative },
                { id: 'leo', at: [1.14, 0.48, 0.0], yaw: 2.75, look: HUMAN_LOOKS.leo_creative },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'sora',
                    name: 'Sora',
                    role: 'mastering_engineer',
                    at: [-1.05, 1.02, 0.0],
                    yaw: -0.45,
                    look: HUMAN_LOOKS.sora_creative,
                    garmentType: 'shirt',
                    traits: { openness: 0.90, conscientiousness: 0.78, extraversion: 0.64, agreeableness: 0.76, neuroticism: 0.24, expressiveness: 0.72, tempo: 0.54 },
                    vocalProfile: { pitchHz: 214, formantScale: 1.09, speakingRateWps: 2.60, level: 0.21 },
                    goals: [
                        { id: 'sora-check-meters', kind: 'monitor_equipment', description: 'Monitor outboard VU meter bridge and DAW display', targetId: 'studio-bridge', priority: 0.78, recurring: true },
                        { id: 'sora-sync-leo', kind: 'coordinate_with', description: 'Discuss stereo mix balance with Leo', peerId: 'leo', topic: 'mix', priority: 0.70 },
                    ],
                    beliefs: [
                        { id: 'sora-b1', topic: 'mix', statement: 'Scene four master bus peaks at minus one decibel true peak with clean low end.' },
                    ],
                },
                {
                    id: 'leo',
                    name: 'Leo',
                    role: 'sound_designer',
                    at: [1.14, 0.48, 0.0],
                    yaw: 2.75,
                    look: HUMAN_LOOKS.leo_creative,
                    garmentType: 'shirt',
                    traits: { openness: 0.88, conscientiousness: 0.72, extraversion: 0.72, agreeableness: 0.80, neuroticism: 0.22, expressiveness: 0.74, tempo: 0.60 },
                    vocalProfile: { pitchHz: 128, formantScale: 0.95, speakingRateWps: 2.70, level: 0.22 },
                    goals: [
                        { id: 'leo-check-midi', kind: 'monitor_equipment', description: 'Check tactile MIDI controller pad levels and monitors', targetId: 'studio-midi', priority: 0.72, recurring: true },
                        { id: 'leo-sync-sora', kind: 'coordinate_with', description: 'Coordinate foley stem timing with Sora', peerId: 'sora', topic: 'stems', priority: 0.66 },
                    ],
                    beliefs: [
                        { id: 'leo-b1', topic: 'stems', statement: 'All spatial foley stems are aligned and ready for final bounce.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-1.04, -0.84, 1.44], target: [0.0, 0.60, 0.94] },
            overview_cam: { eye: [-1.92, -1.55, 2.08], target: [0.0, 0.68, 0.88] },
            detail_cam: { eye: [-0.36, -0.18, 1.14], target: [-0.08, 0.52, 0.86] },
        };
    } else if (key === 'social_coworking') {
        // 9. SOCIAL COWORKING — Wide 2.10 m communal light-oak café table + sleek hinged aluminum laptop (ZERO tower!)
        bodies.push(...buildRoomShell({
            floorColor: [0.68, 0.56, 0.42],
            backWallColor: [0.89, 0.84, 0.77],
            sideWallColor: [0.84, 0.78, 0.70],
            baseboardColor: [0.58, 0.46, 0.34],
            backWallY: 1.92,
            sideWallX: 2.38,
        }));

        furnitureSpec = { kind: 'communal_oak_cafe_table', widthM: 2.10, depthM: 0.94, topZ };
        bodies.push(
            { id: 'desk', type: 'fixed', shape: { type: 'box', hx: 1.05, hy: 0.47, hz: 0.018 }, at: [0.0, 0.64, topZ - 0.018], friction: 0.48, color: [0.76, 0.62, 0.44] },
            { id: 'cw-trestle', type: 'fixed', shape: { type: 'box', hx: 0.92, hy: 0.38, hz: 0.352 }, at: [0.0, 0.64, 0.352], color: [0.74, 0.59, 0.42] },
            { id: 'leg-l-foot', type: 'fixed', shape: { type: 'box', hx: 0.05, hy: 0.36, hz: 0.010 }, at: [-0.84, 0.64, 0.010], color: [0.74, 0.59, 0.42] },
            { id: 'leg-r-foot', type: 'fixed', shape: { type: 'box', hx: 0.05, hy: 0.36, hz: 0.010 }, at: [0.84, 0.64, 0.010], color: [0.74, 0.59, 0.42] },
            // Café mugs, notebooks, coworker's laptop on far right, two organic potted trees, bistro chairs
            { id: 'coffee-mug', type: 'dynamic', shape: { type: 'cylinder', r: 0.038, half: 0.048 }, at: [-0.36, 0.42, topZ + 0.048], mass: 0.32, friction: 0.6, color: [0.92, 0.90, 0.86] },
            { id: 'cw-mug-2', type: 'dynamic', shape: { type: 'cylinder', r: 0.038, half: 0.048 }, at: [0.88, 0.80, topZ + 0.048], mass: 0.32, friction: 0.6, color: [0.76, 0.44, 0.34] },
            { id: 'cw-notebook', type: 'fixed', shape: { type: 'box', hx: 0.092, hy: 0.122, hz: 0.008 }, at: [-0.66, 0.54, topZ + 0.008], rot: rotZ(14), color: [0.22, 0.36, 0.46] },
            { id: 'cw-laptop-2b', type: 'fixed', shape: { type: 'box', hx: 0.16, hy: 0.11, hz: 0.006 }, at: [0.64, 0.68, topZ + 0.006], rot: rotZ(180), color: [0.78, 0.80, 0.84] },
            { id: 'cw-laptop-2s', type: 'fixed', shape: { type: 'box', hx: 0.16, hy: 0.005, hz: 0.105 }, at: [0.64, 0.57, topZ + 0.106], rot: rotX(-14), color: [0.14, 0.16, 0.20] },
            { id: 'plant-cw-l', type: 'fixed', shape: { type: 'cylinder', r: 0.19, half: 0.18 }, at: [-1.52, 1.38, 0.18], color: [0.86, 0.83, 0.78] },
            { id: 'plant-cw-r', type: 'fixed', shape: { type: 'cylinder', r: 0.19, half: 0.18 }, at: [1.58, 1.34, 0.18], color: [0.76, 0.56, 0.44] },
            { id: 'chair-cw-1', type: 'fixed', shape: { type: 'cylinder', r: 0.26, half: 0.23 }, at: [1.38, -0.05, 0.23], rot: rotZ(-50), color: [0.26, 0.34, 0.38] },
            { id: 'chair-cw-2', type: 'fixed', shape: { type: 'cylinder', r: 0.26, half: 0.23 }, at: [-1.34, 0.05, 0.23], rot: rotZ(45), color: [0.34, 0.40, 0.36] },
        );

        // Sleek hinged aluminum clamshell laptop + wireless mouse (ZERO desktop tower!)
        const pc = buildComputerPeripheralCluster({
            deskTopZ: topZ,
            kbCenterX: -0.04, kbCenterY: 0.365,
            kbCaseHeight: 0.012, kbColor: [0.78, 0.80, 0.84],
            mouseCenterX: 0.25, mouseCenterY: 0.375,
            mousepadHalfX: 0.105, mousepadHalfY: 0.095,
            mousepadColor: [0.74, 0.68, 0.60],
            monitorX: -0.04, monitorY: 0.50, monitorZ: 0.855,
            monitorWidth: 0.32, monitorHeight: 0.20, monitorDepth: 0.007, monitorBezel: 0.009,
            monitorTiltRad: -0.18,
            monitorStyle: 'laptop',
            standColor: [0.78, 0.80, 0.84],
            keyTheme: 'laptop_dark',
            seed, dustIntensity: dustIntensity * 0.5, frictionVariance, dustParticleCount,
        });
        bodies.push(...pc.bodies);
        constraints.push(...pc.constraints);
        contacts.push(...pc.contacts);
        particles = pc.particles;
        keys = pc.keys;
        mergeLooks(pc.cadLooks);
        cadBodyLooks.set('desk', buildDeskTopCad({ width: 2.10, depth: 0.94, thickness: 0.036, color: [0.76, 0.62, 0.44] }));
        cadBodyLooks.set('coffee-mug', buildCeramicEspressoMugCad());
        cadBodyLooks.set('cw-mug-2', buildCeramicEspressoMugCad());
        interactiveSpec = { computer: pc.computerSpec };

        if (includeHumans) {
            humans = [
                { id: 'maya', at: [0.64, 1.38, 0.0], yaw: -Math.PI / 2, look: HUMAN_LOOKS.maya },
                { id: 'leo', at: [-1.19, 1.12, 0.0], yaw: -0.25, look: HUMAN_LOOKS.leo_creative },
                { id: 'aisha', at: [-0.31, 1.49, 0.0], yaw: -2.40, look: HUMAN_LOOKS.aisha_sre },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'maya',
                    name: 'Maya',
                    role: 'product_lead',
                    at: [0.64, 1.38, 0.0],
                    yaw: -Math.PI / 2,
                    look: HUMAN_LOOKS.maya,
                    garmentType: 'shirt',
                    traits: { openness: 0.80, conscientiousness: 0.86, extraversion: 0.70, agreeableness: 0.76, neuroticism: 0.22, expressiveness: 0.66, tempo: 0.58 },
                    vocalProfile: { pitchHz: 212, formantScale: 1.08, speakingRateWps: 2.70, level: 0.21 },
                    goals: [
                        { id: 'maya-review-laptop', kind: 'review_display', description: 'Review standup action items on communal table laptop', targetId: 'cw-laptop-2s', priority: 0.78, recurring: true },
                        { id: 'maya-sync-team', kind: 'coordinate_with', description: 'Sync sprint milestones with Aisha', peerId: 'aisha', topic: 'standup', priority: 0.66 },
                    ],
                    beliefs: [
                        { id: 'maya-b1', topic: 'standup', statement: 'Standup notes are captured and design handoff starts this afternoon.' },
                    ],
                },
                {
                    id: 'leo',
                    name: 'Leo',
                    role: 'interaction_designer',
                    at: [-1.19, 1.12, 0.0],
                    yaw: -0.25,
                    look: HUMAN_LOOKS.leo_creative,
                    garmentType: 'shirt',
                    traits: { openness: 0.88, conscientiousness: 0.72, extraversion: 0.76, agreeableness: 0.82, neuroticism: 0.20, expressiveness: 0.74, tempo: 0.60 },
                    vocalProfile: { pitchHz: 128, formantScale: 0.95, speakingRateWps: 2.68, level: 0.22 },
                    goals: [
                        { id: 'leo-sync-aisha', kind: 'coordinate_with', description: 'Review prototype feedback with Aisha', peerId: 'aisha', topic: 'prototype', priority: 0.72 },
                        { id: 'leo-check-laptop', kind: 'review_display', description: 'Check live demo on main laptop display', targetId: 'monitor', priority: 0.64, recurring: true },
                    ],
                    beliefs: [
                        { id: 'leo-b1', topic: 'prototype', statement: 'The new onboarding prototype tested smoothly with two user cohorts.' },
                    ],
                },
                {
                    id: 'aisha',
                    name: 'Aisha',
                    role: 'platform_engineer',
                    at: [-0.31, 1.49, 0.0],
                    yaw: -2.40,
                    look: HUMAN_LOOKS.aisha_sre,
                    garmentType: 'shirt',
                    traits: { openness: 0.76, conscientiousness: 0.88, extraversion: 0.64, agreeableness: 0.78, neuroticism: 0.20, expressiveness: 0.64, tempo: 0.56 },
                    vocalProfile: { pitchHz: 208, formantScale: 1.07, speakingRateWps: 2.72, level: 0.22 },
                    goals: [
                        { id: 'aisha-sync-leo', kind: 'coordinate_with', description: 'Coordinate API integration with Leo', peerId: 'leo', topic: 'api', priority: 0.70 },
                        { id: 'aisha-check-laptop', kind: 'review_display', description: 'Inspect live terminal logs on shared laptop', targetId: 'monitor', priority: 0.62, recurring: true },
                    ],
                    beliefs: [
                        { id: 'aisha-b1', topic: 'api', statement: 'The websocket telemetry endpoint is live in staging for prototype testing.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-1.18, -0.86, 1.42], target: [0.06, 0.62, 0.84] },
            overview_cam: { eye: [-2.12, -1.58, 2.08], target: [0.06, 0.72, 0.80] },
            detail_cam: { eye: [0.34, -0.14, 1.04], target: [-0.02, 0.42, 0.80] },
        };
    } else if (key === 'piano_conservatory') {
        // 10. PIANO CONSERVATORY (`hasComputer: false`) — Full B-rep Acoustic Studio Piano + 22 articulated playable keys!
        bodies.push(...buildRoomShell({
            floorColor: [0.56, 0.41, 0.26],
            backWallColor: [0.92, 0.89, 0.83],
            sideWallColor: [0.89, 0.86, 0.80],
            baseboardColor: [0.36, 0.24, 0.15],
        }));
        // Vertical cedar acoustic diffuser panels across conservatory back wall
        for (let idx = 0; idx < 8; idx++) {
            bodies.push({
                id: `cons-panel-${idx}`,
                type: 'fixed',
                shape: { type: 'box', hx: 0.085, hy: 0.022, hz: 1.10 },
                at: [-1.26 + idx * 0.36, 1.598, 1.18],
                color: [0.58, 0.41, 0.24],
            });
        }

        const pianoX = 0.0, pianoY = 0.46;
        furnitureSpec = { kind: 'acoustic_studio_piano', widthM: 0.84, depthM: 0.56, heightM: 1.16, keybedTopZ: 0.735 };
        bodies.push(
            // Full B-rep Acoustic Studio Piano grounded flush at z = 0 (`at: [0, 0.46, 0.58]`, `hz: 0.58` -> bottom at 0.0!)
            { id: 'piano-body', type: 'fixed', shape: { type: 'box', hx: 0.42, hy: 0.20, hz: 0.58 }, at: [pianoX, pianoY, 0.58], color: [0.07, 0.075, 0.09] },
            // Wooden piano bench tucked behind standing robot space, flush on z = 0
            { id: 'piano-bench', type: 'fixed', shape: { type: 'box', hx: 0.34, hy: 0.17, hz: 0.24 }, at: [0.0, -0.85, 0.24], color: [0.07, 0.075, 0.09] },
            // Potted conservatory olive tree in corner
            { id: 'plant-cons', type: 'fixed', shape: { type: 'cylinder', r: 0.19, half: 0.18 }, at: [-1.32, 1.24, 0.18], color: [0.82, 0.76, 0.68] },
        );

        // Build 22 articulated playable chromatic piano keys: MIDI 53 (F3) .. MIDI 74 (D5) (13 white + 9 black!)
        const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
        const IS_SHARP = [false, true, false, true, false, false, true, false, true, false, true, false];
        const keyPitch = 0.0235;
        const nWhite = 13;
        const xWhiteStart = pianoX - ((nWhite - 1) * keyPitch) * 0.5;
        const pianoKeys = [];
        const pianoKeyBodyIds = [];
        let whiteIdx = 0;

        for (let midi = 53; midi <= 74; midi++) {
            const pc = midi % 12;
            const octave = Math.floor(midi / 12) - 1;
            const isSharp = IS_SHARP[pc];
            const note = `${NOTE_NAMES[pc]}${octave}`;
            const bodyId = `pkey-${midi}`;
            const jointId = `j-pkey-${midi}`;

            let kx, ky, kz, hx, hy, hz;
            if (!isSharp) {
                kx = xWhiteStart + whiteIdx * keyPitch;
                ky = pianoY - 0.231; // ≈ 0.229 m, right in front of standing robot!
                hx = (keyPitch - 0.0020) * 0.5;
                hy = 0.074;
                hz = 0.010;
                kz = 0.715 + hz; // top at 0.735 m
                whiteIdx++;
            } else {
                kx = xWhiteStart + (whiteIdx - 0.5) * keyPitch;
                ky = pianoY - 0.203;
                hx = 0.0064;
                hy = 0.046;
                hz = 0.0075;
                kz = 0.734 + hz; // top at 0.749 m
            }

            bodies.push({
                id: bodyId,
                type: 'dynamic',
                shape: { type: 'box', hx, hy, hz },
                at: [kx, ky, kz],
                mass: isSharp ? 0.022 : 0.036,
                friction: 0.45,
                restitution: 0.06,
                linear_damping: 2.2,
                angular_damping: 5.0,
                color: isSharp ? [0.06, 0.06, 0.08] : [0.96, 0.94, 0.88],
            });
            constraints.push({
                id: jointId,
                type: 'prismatic',
                a: 'piano-body',
                b: bodyId,
                anchor_a: [kx - pianoX, ky - pianoY, kz - 0.58],
                anchor_b: [0, 0, 0],
                axis: [0, 0, 1],
                limits: [-0.010, 0.0],
                motor: { target: .006, stiffness: isSharp ? 60 : 80, damping: 2.2 },
            });
            cadBodyLooks.set(bodyId, buildPianoKeyCad({ hx, hy, hz, isSharp }));
            pianoKeyBodyIds.push(bodyId);
            pianoKeys.push({
                midi,
                note,
                bodyId,
                jointId,
                center: [kx, ky, kz],
                topCenter: [kx, ky, kz + hz],
                restZ: kz + hz,
                isSharp,
            });
        }
        const whiteKeyBodyIds = pianoKeys.filter(k => !k.isSharp).map(k => k.bodyId);
        const blackKeyBodyIds = pianoKeys.filter(k => k.isSharp).map(k => k.bodyId);
        contacts.push(
            tagContactExclusion({ id: 'piano-keys-body', a: pianoKeyBodyIds, b: ['piano-body'], collide: false }, 'guide_bearing'),
            tagContactExclusion({ id: 'piano-keys-wb', a: whiteKeyBodyIds, b: blackKeyBodyIds, collide: false }, 'adjacent_articulated_link'),
        );

        interactiveSpec = {
            pianoKeys,
            sustainPedalPos: [0.078, pianoY - 0.195, 0.044],
        };

        if (includeHumans) {
            humans = [
                { id: 'sora', at: [-1.05, 0.92, 0.0], yaw: -0.45, look: HUMAN_LOOKS.sora_creative },
                { id: 'leo', at: [1.14, 0.62, 0.0], yaw: 2.70, look: HUMAN_LOOKS.leo_creative },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'sora',
                    name: 'Sora',
                    role: 'piano_instructor',
                    at: [-1.05, 0.92, 0.0],
                    yaw: -0.45,
                    look: HUMAN_LOOKS.sora_creative,
                    garmentType: 'shirt',
                    traits: { openness: 0.92, conscientiousness: 0.84, extraversion: 0.60, agreeableness: 0.82, neuroticism: 0.18, expressiveness: 0.74, tempo: 0.50 },
                    vocalProfile: { pitchHz: 214, formantScale: 1.09, speakingRateWps: 2.50, level: 0.21 },
                    goals: [
                        { id: 'sora-observe-piano', kind: 'inspect_target', description: 'Listen to acoustic phrasing and watch keyboard articulation', targetId: 'piano-body', priority: 0.82, recurring: true },
                        { id: 'sora-sync-leo', kind: 'coordinate_with', description: 'Share acoustic tuning feedback with Leo', peerId: 'leo', topic: 'tuning', priority: 0.68 },
                    ],
                    beliefs: [
                        { id: 'sora-b1', topic: 'tuning', statement: 'Middle C through D5 dampers are voiced evenly for the recital arpeggio.' },
                    ],
                },
                {
                    id: 'leo',
                    name: 'Leo',
                    role: 'acoustics_technician',
                    at: [1.14, 0.62, 0.0],
                    yaw: 2.70,
                    look: HUMAN_LOOKS.leo_creative,
                    garmentType: 'shirt',
                    traits: { openness: 0.84, conscientiousness: 0.80, extraversion: 0.66, agreeableness: 0.78, neuroticism: 0.20, expressiveness: 0.66, tempo: 0.54 },
                    vocalProfile: { pitchHz: 128, formantScale: 0.95, speakingRateWps: 2.58, level: 0.22 },
                    goals: [
                        { id: 'leo-observe-piano', kind: 'monitor_equipment', description: 'Monitor conservatory piano action and room resonance', targetId: 'piano-body', priority: 0.76, recurring: true },
                        { id: 'leo-sync-sora', kind: 'coordinate_with', description: 'Coordinate recital room acoustics with Sora', peerId: 'sora', topic: 'acoustics', priority: 0.64 },
                    ],
                    beliefs: [
                        { id: 'leo-b1', topic: 'acoustics', statement: 'Cedar diffuser panels keep the recital room decay balanced around four hundred milliseconds.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-1.02, -0.78, 1.38], target: [0.0, 0.34, 0.78] },
            overview_cam: { eye: [-1.85, -1.45, 1.98], target: [0.0, 0.44, 0.72] },
            detail_cam: { eye: [0.32, -0.14, 0.98], target: [0.0, 0.23, 0.74] },
        };
    } else if (key === 'written_exam_hall') {
        // 11. WRITTEN EXAM HALL (`hasComputer: false`) — Solid maple exam table + spiral notebook + #2 pencil & eraser!
        bodies.push(...buildRoomShell({
            floorColor: [0.66, 0.56, 0.43],
            backWallColor: [0.92, 0.91, 0.88],
            sideWallColor: [0.89, 0.88, 0.85],
            baseboardColor: [0.52, 0.42, 0.30],
        }));

        furnitureSpec = { kind: 'solid_maple_exam_table', widthM: 1.12, depthM: 0.68, topZ };
        bodies.push(
            // Solid maple examination / drafting table (1.12 x 0.68 m, grounded flush at z = 0)
            { id: 'exam-table', type: 'fixed', shape: { type: 'box', hx: 0.56, hy: 0.34, hz: topZ / 2 }, at: [0.0, 0.52, topZ / 2], friction: 0.52, color: [0.78, 0.64, 0.44] },
            // B-rep Spiral Exam Notebook (open top paper page centered at [0.0, 0.38, 0.752]!)
            { id: 'exam-notebook', type: 'fixed', shape: { type: 'box', hx: 0.0925, hy: 0.1225, hz: 0.006 }, at: [0.0, 0.38, topZ + 0.006], friction: 0.62, color: [0.95, 0.93, 0.88] },
            // Dynamic hexagonal #2 graphite pencil resting flush on maple table right beside notebook!
            { id: 'hex-pencil', type: 'dynamic', shape: { type: 'box', hx: 0.088, hy: 0.0038, hz: 0.0038 }, at: [0.155, 0.38, topZ + 0.0038], rot: rotZ(84), mass: 0.008, friction: 0.65, linear_damping: 2.5, angular_damping: 3.5, color: [0.96, 0.74, 0.10] },
            // Dynamic bevel dual-tone rubber eraser resting flush on maple table!
            { id: 'rubber-eraser', type: 'dynamic', shape: { type: 'box', hx: 0.027, hy: 0.011, hz: 0.0055 }, at: [0.225, 0.31, topZ + 0.0055], rot: rotZ(-16), mass: 0.022, friction: 0.78, linear_damping: 2.8, angular_damping: 3.5, color: [0.91, 0.54, 0.58] },
            // Brushed brass straightedge ruler on left side
            { id: 'exam-ruler', type: 'fixed', shape: { type: 'box', hx: 0.016, hy: 0.155, hz: 0.002 }, at: [-0.185, 0.40, topZ + 0.002], rot: rotZ(4), color: [0.84, 0.68, 0.28] },
            // Wooden exam chair & classroom whiteboard on back wall!
            { id: 'exam-chair', type: 'fixed', shape: { type: 'box', hx: 0.21, hy: 0.21, hz: 0.225 }, at: [0.92, 0.96, 0.225], rot: rotZ(-34), color: [0.70, 0.54, 0.34] },
            { id: 'exam-whiteboard', type: 'fixed', shape: { type: 'box', hx: 0.95, hy: 0.014, hz: 0.48 }, at: [0.0, 1.606, 1.38], color: [0.96, 0.97, 0.98] },
        );

        cadBodyLooks.set('hex-pencil', buildHexPencilCad({ length: 0.176, radius: 0.0038 }));
        cadBodyLooks.set('rubber-eraser', buildRubberEraserCad({ length: 0.054, width: 0.022, height: 0.011 }));
        cadBodyLooks.set('exam-whiteboard', buildClassroomWhiteboardCad({ width: 1.90, height: 0.96 }));

        interactiveSpec = {
            paperSheet: {
                centerX: 0.0,
                centerY: 0.38,
                surfaceZ: topZ + 0.012, // 0.752 m exact!
                widthM: 0.185,
                heightM: 0.245,
            },
            pencilBodyId: 'hex-pencil',
            eraserBodyId: 'rubber-eraser',
        };

        if (includeHumans) {
            humans = [
                { id: 'priya', at: [-0.95, 1.08, 0.0], yaw: -0.45, look: HUMAN_LOOKS.priya },
                { id: 'sam', at: [1.08, 0.50, 0.0], yaw: 2.75, look: HUMAN_LOOKS.sam_sre },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'priya',
                    name: 'Priya',
                    role: 'exam_proctor',
                    at: [-0.95, 1.08, 0.0],
                    yaw: -0.45,
                    look: HUMAN_LOOKS.priya,
                    garmentType: 'shirt',
                    traits: { openness: 0.70, conscientiousness: 0.92, extraversion: 0.46, agreeableness: 0.74, neuroticism: 0.22, expressiveness: 0.48, tempo: 0.46 },
                    vocalProfile: { pitchHz: 215, formantScale: 1.09, speakingRateWps: 2.45, level: 0.19 },
                    goals: [
                        { id: 'priya-observe-exam', kind: 'inspect_target', description: 'Observe drafting notebook and pencil work quietly', targetId: 'exam-notebook', priority: 0.80, recurring: true },
                        { id: 'priya-sync-sam', kind: 'coordinate_with', description: 'Confirm exam timing sheet with Sam', peerId: 'sam', topic: 'exam', priority: 0.62 },
                    ],
                    beliefs: [
                        { id: 'priya-b1', topic: 'exam', statement: 'Examination notebook and graphite drafting tools are ready at the maple table.' },
                    ],
                },
                {
                    id: 'sam',
                    name: 'Sam',
                    role: 'teaching_assistant',
                    at: [1.08, 0.50, 0.0],
                    yaw: 2.75,
                    look: HUMAN_LOOKS.sam_sre,
                    garmentType: 'shirt',
                    traits: { openness: 0.72, conscientiousness: 0.84, extraversion: 0.52, agreeableness: 0.76, neuroticism: 0.24, expressiveness: 0.52, tempo: 0.50 },
                    vocalProfile: { pitchHz: 132, formantScale: 0.95, speakingRateWps: 2.50, level: 0.20 },
                    goals: [
                        { id: 'sam-check-board', kind: 'inspect_target', description: 'Verify rubric instructions on classroom whiteboard', targetId: 'exam-whiteboard', priority: 0.72, recurring: true },
                        { id: 'sam-sync-priya', kind: 'coordinate_with', description: 'Confirm grading rubric alignment with Priya', peerId: 'priya', topic: 'rubric', priority: 0.60 },
                    ],
                    beliefs: [
                        { id: 'sam-b1', topic: 'rubric', statement: 'Drafting rubric tolerances are posted on the front whiteboard.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-0.88, -0.74, 1.36], target: [0.02, 0.44, 0.76] },
            overview_cam: { eye: [-1.72, -1.38, 1.96], target: [0.0, 0.62, 0.78] },
            detail_cam: { eye: [0.22, -0.02, 1.06], target: [0.04, 0.38, 0.75] },
        };
    } else if (key === 'electronics_workbench') {
        // 12. ELECTRONICS WORKBENCH (`hasComputer: false`) — Butcher-block ESD workbench + breadboard, switch, LEDs & Phillips screwdriver!
        bodies.push(...buildRoomShell({
            floorColor: [0.52, 0.54, 0.57],
            backWallColor: [0.78, 0.80, 0.82],
            sideWallColor: [0.74, 0.76, 0.79],
            baseboardColor: [0.24, 0.27, 0.31],
        }));

        const matTopZ = topZ + 0.004; // 0.744 m ESD mat surface
        const bbTopZ = matTopZ + 0.0095; // 0.7535 ≈ 0.754 m breadboard deck!
        const riserTopZ = topZ + 0.38; // 1.12 m upper bench instrument shelf!
        furnitureSpec = { kind: 'butcher_block_esd_workbench', widthM: 1.50, depthM: 0.76, topZ, riserTopZ };
        bodies.push(
            // Heavy butcher-block maple & welded-steel ESD repair workbench (1.50 x 0.76 m)
            { id: 'esd-bench', type: 'fixed', shape: { type: 'box', hx: 0.75, hy: 0.38, hz: topZ / 2 }, at: [0.0, 0.56, topZ / 2], friction: 0.56, color: [0.74, 0.58, 0.37] },
            // Steel rear riser shelf + perforated overhead tool pegboard resting flush on workbench top!
            { id: 'esd-riser', type: 'fixed', shape: { type: 'box', hx: 0.73, hy: 0.13, hz: 0.19 }, at: [0.0, 0.81, topZ + 0.19], color: [0.20, 0.23, 0.28] },
            // Anti-static sky-blue ESD mat flush on workbench front zone
            { id: 'esd-mat', type: 'fixed', shape: { type: 'box', hx: 0.34, hy: 0.21, hz: 0.002 }, at: [0.0, 0.40, topZ + 0.002], friction: 0.72, color: [0.18, 0.46, 0.72] },
            // B-rep 830-tie-point Breadboard & Circuit flush on ESD mat (top at [0.0, 0.38, 0.7535])!
            { id: 'breadboard-circuit', type: 'fixed', shape: { type: 'box', hx: 0.0825, hy: 0.0275, hz: 0.00475 }, at: [0.0, 0.38, matTopZ + 0.00475], color: [0.93, 0.92, 0.88] },
            // Physical tactile push-switch button mounted on breadboard via prismatic spring joint!
            { id: 'bb-tact-switch', type: 'dynamic', shape: { type: 'cylinder', r: 0.0045, half: 0.0035 }, at: [-0.048, 0.38, bbTopZ + 0.0035], mass: 0.005, friction: 0.65, linear_damping: 2.0, angular_damping: 4.0, color: [0.92, 0.18, 0.16] },
            // Dynamic Phillips #2 screwdriver resting flush on ESD mat beside breadboard!
            { id: 'phillips-screwdriver', type: 'dynamic', shape: { type: 'box', hx: 0.108, hy: 0.0148, hz: 0.0148 }, at: [0.195, 0.38, matTopZ + 0.0148], rot: rotZ(84), mass: 0.085, friction: 0.62, linear_damping: 2.5, angular_damping: 3.5, color: [0.82, 0.16, 0.12] },
            // M3 fastener fixture block on left of ESD mat
            { id: 'm3-fastener-block', type: 'fixed', shape: { type: 'box', hx: 0.036, hy: 0.036, hz: 0.016 }, at: [-0.20, 0.38, matTopZ + 0.016], color: [0.68, 0.72, 0.78] },
            // Benchtop Digital Storage Oscilloscope & Triple-Output DC Power Supply on upper riser shelf (z = 1.12 m)!
            { id: 'bench-scope', type: 'fixed', shape: { type: 'box', hx: 0.155, hy: 0.070, hz: 0.090 }, at: [-0.30, 0.80, riserTopZ + 0.090], color: [0.84, 0.86, 0.89] },
            { id: 'bench-psu', type: 'fixed', shape: { type: 'box', hx: 0.120, hy: 0.100, hz: 0.080 }, at: [0.28, 0.80, riserTopZ + 0.080], color: [0.20, 0.23, 0.28] },
        );

        constraints.push({
            id: 'j-bb-switch',
            type: 'prismatic',
            a: 'breadboard-circuit',
            b: 'bb-tact-switch',
            anchor_a: [-0.048, 0.0, 0.00475 + 0.0035],
            anchor_b: [0, 0, 0],
            axis: [0, 0, 1],
            limits: [-0.0022, 0.0],
            motor: { target: .0005, stiffness: 120, damping: 1.4 },
        });
        contacts.push(
            tagContactExclusion({ id: 'bb-switch-board', a: ['bb-tact-switch'], b: ['breadboard-circuit'], collide: false }, 'guide_bearing'),
        );

        cadBodyLooks.set('phillips-screwdriver', buildPhillipsScrewdriverCad({ totalLength: 0.216 }));

        interactiveSpec = {
            breadboardCenter: [0.0, 0.38, 0.754],
            switchBodyId: 'bb-tact-switch',
            switchJointId: 'j-bb-switch',
            ledPositions: [
                [0.012, 0.391, bbTopZ + .007],
                [0.036, 0.391, bbTopZ + .007],
                [0.060, 0.391, bbTopZ + .007],
            ],
            screwdriverBodyId: 'phillips-screwdriver',
            fastenerPos: [-0.20, 0.38, matTopZ + 0.038],
        };

        if (includeHumans) {
            humans = [
                { id: 'sam', at: [-1.05, 1.02, 0.0], yaw: -0.45, look: HUMAN_LOOKS.sam_sre },
                { id: 'elena', at: [1.14, 0.52, 0.0], yaw: 2.75, look: HUMAN_LOOKS.elena_ops },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'sam',
                    name: 'Sam',
                    role: 'hardware_test_engineer',
                    at: [-1.05, 1.02, 0.0],
                    yaw: -0.45,
                    look: HUMAN_LOOKS.sam_sre,
                    garmentType: 'apron',
                    traits: { openness: 0.78, conscientiousness: 0.88, extraversion: 0.56, agreeableness: 0.70, neuroticism: 0.22, expressiveness: 0.56, tempo: 0.54 },
                    vocalProfile: { pitchHz: 132, formantScale: 0.95, speakingRateWps: 2.62, level: 0.22 },
                    goals: [
                        { id: 'sam-check-scope', kind: 'monitor_equipment', description: 'Monitor oscilloscope waveform and breadboard tactile switch test', targetId: 'bench-scope', priority: 0.82, recurring: true },
                        { id: 'sam-sync-elena', kind: 'coordinate_with', description: 'Coordinate bench power supply voltage limits with Elena', peerId: 'elena', topic: 'circuit', priority: 0.70 },
                    ],
                    beliefs: [
                        { id: 'sam-b1', topic: 'circuit', statement: 'The bench supply is current limited to five hundred milliamps for breadboard switch verification.' },
                    ],
                },
                {
                    id: 'elena',
                    name: 'Elena',
                    role: 'electronics_technician',
                    at: [1.14, 0.52, 0.0],
                    yaw: 2.75,
                    look: HUMAN_LOOKS.elena_ops,
                    garmentType: 'apron',
                    traits: { openness: 0.70, conscientiousness: 0.90, extraversion: 0.60, agreeableness: 0.76, neuroticism: 0.20, expressiveness: 0.60, tempo: 0.55 },
                    vocalProfile: { pitchHz: 198, formantScale: 1.06, speakingRateWps: 2.65, level: 0.22 },
                    goals: [
                        { id: 'elena-check-breadboard', kind: 'inspect_target', description: 'Inspect breadboard LED indicators and M3 fastener block', targetId: 'breadboard-circuit', priority: 0.78, recurring: true },
                        { id: 'elena-sync-sam', kind: 'coordinate_with', description: 'Confirm ESD mat grounding with Sam', peerId: 'sam', topic: 'esd', priority: 0.66 },
                    ],
                    beliefs: [
                        { id: 'elena-b1', topic: 'esd', statement: 'ESD workbench mat grounding strap verified within one megohm.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [-0.92, -0.78, 1.40], target: [0.0, 0.50, 0.88] },
            overview_cam: { eye: [-1.85, -1.48, 2.04], target: [0.0, 0.62, 0.86] },
            detail_cam: { eye: [0.22, -0.02, 1.04], target: [0.02, 0.38, 0.76] },
        };
    } else if (key === 'everyday_manipulation') {
        // 13. EVERYDAY MANIPULATION (`hasComputer: false`) — Articulated B-rep Cabinet w/ real revolute door, prismatic drawer & wall toggle switch!
        bodies.push(...buildRoomShell({
            floorColor: [0.62, 0.48, 0.32],
            backWallColor: [0.93, 0.91, 0.87],
            sideWallColor: [0.90, 0.88, 0.84],
            baseboardColor: [0.84, 0.82, 0.78],
        }));

        const cabX = 0.0, cabY = 0.59, cabW = 0.60, cabD = 0.48, cabH = 0.76;
        const standH = 0.30;
        const doorW = 0.552, doorH = 0.454, doorT = 0.020;
        const doorZ = standH + 0.082 + doorH * 0.5 + 0.002;
        const doorY = cabY - cabD * 0.5 - doorT * 0.5;
        const drawerD = 0.415, drawerH = 0.136;
        const drawerZ = standH + 0.576 + drawerH * 0.5;
        const drawerY = cabY - cabD * 0.5 + drawerD * 0.5;
        const sideTableH = 0.56;

        furnitureSpec = { kind: 'articulated_wood_steel_cabinet', widthM: cabW, depthM: cabD, heightM: cabH + standH };
        bodies.push(
            // Raised storage unit with recessed plinth.
            { id: 'cabinet-plinth', type: 'fixed', shape: { type: 'box', hx: 0.278, hy: 0.21, hz: standH / 2 }, at: [cabX, cabY, standH / 2], color: [0.26, 0.19, 0.16] },
            { id: 'cabinet-body', type: 'fixed', shape: { type: 'box', hx: cabW / 2, hy: cabD / 2, hz: cabH / 2 }, at: [cabX, cabY, standH + cabH / 2], color: [0.58, 0.42, 0.27] },
            // Separate physics-articulated Hinged Shaker Door (real revolute Z hinge!)
            { id: 'cabinet-door', type: 'dynamic', shape: { type: 'box', hx: doorW / 2, hy: doorT / 2, hz: doorH / 2 }, at: [cabX, doorY, doorZ], mass: 2.2, friction: 0.5, linear_damping: 1.5, angular_damping: 2.5, color: [0.58, 0.42, 0.27] },
            // Separate physics-articulated Sliding Drawer (real prismatic Y rail!)
            { id: 'cabinet-drawer', type: 'dynamic', shape: { type: 'box', hx: 0.26, hy: drawerD / 2, hz: drawerH / 2 }, at: [cabX, drawerY, drawerZ], mass: 1.8, friction: 0.45, linear_damping: 2.5, angular_damping: 4.0, color: [0.80, 0.68, 0.48] },
            // Architectural right-side switch pier/panel grounded flush at z = 0 + wall plate + bistable toggle lever!
            { id: 'switch-panel', type: 'fixed', shape: { type: 'box', hx: 0.075, hy: 0.08, hz: 0.72 }, at: [0.38, 0.40, 0.72], color: [0.89, 0.87, 0.82] },
            { id: 'light-switch-plate', type: 'fixed', shape: { type: 'box', hx: 0.038, hy: 0.005, hz: 0.059 }, at: [0.38, 0.315, 0.94], color: [0.94, 0.93, 0.90] },
            { id: 'light-switch-toggle', type: 'dynamic', shape: { type: 'box', hx: 0.006, hy: 0.020, hz: 0.011 }, at: [0.38, 0.294, 0.94], mass: 0.015, friction: 0.55, linear_damping: 2.0, angular_damping: 1.2, color: [0.95, 0.94, 0.91] },
            // Low residential oak side table (z = 0.56 m) with ceramic mug & notebook + potted olive tree!
            { id: 'side-table', type: 'fixed', shape: { type: 'box', hx: 0.25, hy: 0.23, hz: sideTableH / 2 }, at: [-0.68, 0.54, sideTableH / 2], color: [0.64, 0.48, 0.32] },
            { id: 'side-table-mug', type: 'dynamic', shape: { type: 'cylinder', r: 0.038, half: 0.048 }, at: [-0.58, 0.46, sideTableH + 0.048], mass: 0.32, friction: 0.6, color: [0.92, 0.90, 0.86] },
            { id: 'side-table-notebook', type: 'fixed', shape: { type: 'box', hx: 0.0925, hy: 0.1225, hz: 0.008 }, at: [-0.76, 0.56, sideTableH + 0.008], rot: rotZ(10), color: [0.18, 0.28, 0.40] },
            { id: 'plant-home', type: 'fixed', shape: { type: 'cylinder', r: 0.19, half: 0.18 }, at: [-1.32, 1.25, 0.18], color: [0.84, 0.80, 0.74] },
        );

        constraints.push(
            // Real revolute Z hinge at left jamb of Shaker door (swings outward-left into -Y aisle!)
            {
                id: 'j-cabinet-door',
                type: 'revolute',
                a: 'cabinet-body',
                b: 'cabinet-door',
                anchor_a: [-doorW * 0.5, (cabY - cabD * 0.5 - 0.004) - cabY, doorZ - standH - cabH * 0.5],
                anchor_b: [-doorW * 0.5, 0.006, 0.0],
                axis: [0, 0, 1],
                limits: [-1.85, 0.0],
                motor: { target: 0.0, stiffness: 0.6, damping: 0.35 },
            },
            // Real prismatic Y rail for sliding drawer (pulls forward toward -Y up to 0.30 m!)
            {
                id: 'j-cabinet-drawer',
                type: 'prismatic',
                a: 'cabinet-body',
                b: 'cabinet-drawer',
                anchor_a: [0.0, drawerY - cabY, drawerZ - standH - cabH * 0.5],
                anchor_b: [0, 0, 0],
                axis: [0, -1, 0],
                limits: [0.0, 0.30],
                motor: { target: 0.0, stiffness: 0.5, damping: 1.8 },
            },
            // Real revolute X hinge for bistable wall toggle light switch!
            {
                id: 'j-light-switch',
                type: 'revolute',
                a: 'light-switch-plate',
                b: 'light-switch-toggle',
                anchor_a: [0, -0.004, 0],
                anchor_b: [0, 0.017, 0],
                axis: [1, 0, 0],
                limits: [-0.35, 0.35],
                motor: { target: 0, stiffness: 0, damping: 0.0004 },
            },
            // Compressed spring between a fixed seat and the lever. The
            // line of force crosses the pivot when the lever is horizontal.
            {
                id: 'j-switch-detent', type: 'spring',
                a: 'light-switch-plate', b: 'light-switch-toggle',
                anchor_a: [0, -0.012, 0], anchor_b: [0, -0.001, 0],
                spring: { rest: 0.016, stiffness: 1200, damping: 0.8 },
            },
        );

        contacts.push(
            tagContactExclusion({ id: 'cabinet-door-body', a: ['cabinet-body'], b: ['cabinet-door', 'cabinet-drawer'], collide: false }, 'internal_joint_pair'),
            tagContactExclusion({ id: 'cabinet-door-drawer', a: ['cabinet-door'], b: ['cabinet-drawer'], collide: false }, 'adjacent_articulated_link'),
            tagContactExclusion({ id: 'switch-toggle-plate', a: ['light-switch-toggle'], b: ['light-switch-plate', 'switch-panel'], collide: false }, 'adjacent_articulated_link'),
        );

        cadBodyLooks.set('cabinet-door', buildCabinetDoorCad({ width: doorW, height: doorH, thickness: doorT, hingeSide: 'left', pullProjection: CABINET_PULL_PROJECTION }));
        cadBodyLooks.set('light-switch-plate', buildLightSwitchPlateCad());
        cadBodyLooks.set('light-switch-toggle', buildLightSwitchToggleCad());
        cadBodyLooks.set('side-table-mug', buildCeramicEspressoMugCad());

        interactiveSpec = {
            // The dynamic bodies supply the hinge and rail dynamics.
            // There is no magnetic catch in this cabinet.
            everyday: { drawerMaxExtensionM: 0.30, drawerMassKg: 1.8, doorLatchPeakTorqueNm: 0 },
            cabinetDoorBodyId: 'cabinet-door',
            cabinetDoorJointId: 'j-cabinet-door',
            cabinetDoorHandlePos: [doorW * 0.5 - 0.036, doorY - doorT * 0.5 - CABINET_PULL_PROJECTION, doorZ],
            drawerBodyId: 'cabinet-drawer',
            drawerJointId: 'j-cabinet-drawer',
            drawerHandlePos: [0.0, drawerY - drawerD * 0.5 - 0.020 - CABINET_PULL_PROJECTION, drawerZ + 0.004],
            lightSwitchBodyId: 'light-switch-toggle',
            lightSwitchJointId: 'j-light-switch',
            lightSwitchPos: [0.38, 0.294, 0.94],
        };

        if (includeHumans) {
            humans = [
                { id: 'maya', at: [-0.95, 1.15, 0.0], yaw: -0.45, look: HUMAN_LOOKS.maya },
                { id: 'leo', at: [1.14, 0.62, 0.0], yaw: 2.75, look: HUMAN_LOOKS.leo_creative },
            ];
            humanPolicies = [];
            humanAgents = [
                {
                    id: 'maya',
                    name: 'Maya',
                    role: 'household_resident',
                    at: [-0.95, 1.15, 0.0],
                    yaw: -0.45,
                    look: HUMAN_LOOKS.maya,
                    garmentType: 'shirt',
                    traits: { openness: 0.76, conscientiousness: 0.80, extraversion: 0.68, agreeableness: 0.80, neuroticism: 0.22, expressiveness: 0.68, tempo: 0.54 },
                    vocalProfile: { pitchHz: 212, formantScale: 1.08, speakingRateWps: 2.60, level: 0.21 },
                    goals: [
                        { id: 'maya-check-cabinet', kind: 'inspect_target', description: 'Check oak cabinet door and drawer organization', targetId: 'cabinet-body', priority: 0.74, recurring: true },
                        { id: 'maya-sync-leo', kind: 'coordinate_with', description: 'Coordinate household tidying checklist with Leo', peerId: 'leo', topic: 'cabinet', priority: 0.66 },
                    ],
                    beliefs: [
                        { id: 'maya-b1', topic: 'cabinet', statement: 'The top cabinet drawer holds spare chargers and the wall toggle controls the nook lamp.' },
                    ],
                },
                {
                    id: 'leo',
                    name: 'Leo',
                    role: 'household_partner',
                    at: [1.14, 0.62, 0.0],
                    yaw: 2.75,
                    look: HUMAN_LOOKS.leo_creative,
                    garmentType: 'shirt',
                    traits: { openness: 0.82, conscientiousness: 0.72, extraversion: 0.74, agreeableness: 0.82, neuroticism: 0.20, expressiveness: 0.70, tempo: 0.56 },
                    vocalProfile: { pitchHz: 128, formantScale: 0.95, speakingRateWps: 2.62, level: 0.22 },
                    goals: [
                        { id: 'leo-check-switch', kind: 'inspect_target', description: 'Check hallway light switch pier and side table', targetId: 'light-switch-plate', priority: 0.70, recurring: true },
                        { id: 'leo-sync-maya', kind: 'coordinate_with', description: 'Coordinate safe robot assistance space with Maya', peerId: 'maya', topic: 'nook', priority: 0.64 },
                    ],
                    beliefs: [
                        { id: 'leo-b1', topic: 'nook', statement: 'The nook floor is clear so the assistant can open the cabinet door freely.' },
                    ],
                },
            ];
        }
        cameraPresets = {
            hero_cam: { eye: [0.86, -0.65, 1.60], target: [0.08, 0.25, 0.83] },
            overview_cam: { eye: [-1.78, -1.42, 1.88], target: [0.0, 0.58, 0.66] },
            detail_cam: { eye: [0.61, -0.28, 1.05], target: [0.23, 0.33, 0.80] },
        };
    }

    // ========================================================================
    // Ground-aligned (`placeBase`) B-Rep CAD Mesh Assignment for All Presets!
    // ========================================================================
    const byId = new Map(bodies.map(b => [b.id, b]));
    const placeBase = (id, parts) => {
        if (byId.has(id)) cadBodyLooks.set(id, shiftPartsZ(parts, -bodyHalfZ(byId, id, 0)));
    };

    // Room architectural shell (windows, baseboards, luminaires, datacenter fiber runner)
    // Close the visual cutaway at the floor perimeter. Keep the two distant
    // panels on the architecture mesh, outside the interactive work envelope.
    // Adding rigid bodies here changes solver ordering for every robot contact.
    const half=byId.get('floor').shape.hx;
    const perimeter=(x,y,w,d,wall)=>P(extrudeSketch({
        outer:sketchRect(x,y,w,d,0,1),depth:3.40,z0:0,
    }),byId.get(wall).color,{roughness:.90,perimeter:true});
    placeBase('arch-room', [...buildArchitecturalRoomCad({
        preset: key,
        backY: byId.get('back-wall').at[1] - 0.05,
        rightX: byId.get('side-wall-r').at[0] - 0.05,
    }),perimeter(-half,.5,.10,2*half,'side-wall-r'),
       perimeter(0,.5-half,2*half,.10,'back-wall')]);

    // Common grounded props across presets
    if (byId.has('lamp-base')) placeBase('lamp-base', buildArticulatedDeskLampCad());
    if (byId.has('plant-l')) placeBase('plant-l', buildPottedTreeCad({ species: 'fiddle_leaf', height: 1.18, seed: seed + 11 }));
    if (byId.has('plant-st')) placeBase('plant-st', buildPottedTreeCad({ species: 'ficus', height: 1.08, seed: seed + 55, potColor: [0.22, 0.24, 0.27] }));
    if (byId.has('plant-cw-l')) placeBase('plant-cw-l', buildPottedTreeCad({ species: 'ficus', height: 1.24, seed: seed + 21 }));
    if (byId.has('plant-cw-r')) placeBase('plant-cw-r', buildPottedTreeCad({ species: 'olive', height: 1.12, seed: seed + 37, potColor: [0.76, 0.56, 0.44] }));
    if (byId.has('plant-cons')) placeBase('plant-cons', buildPottedTreeCad({ species: 'olive', height: 1.22, seed: seed + 71, potColor: [0.82, 0.76, 0.68] }));
    if (byId.has('plant-home')) placeBase('plant-home', buildPottedTreeCad({ species: 'olive', height: 1.16, seed: seed + 83 }));

    if (byId.has('chair-1')) placeBase('chair-1', buildErgonomicChairCad({ seatColor: [0.18, 0.20, 0.25] }));
    if (byId.has('chair-70s')) placeBase('chair-70s', buildErgonomicChairCad({ seatColor: [0.46, 0.28, 0.16] }));
    if (byId.has('chair-tr')) placeBase('chair-tr', buildErgonomicChairCad({ seatColor: [0.15, 0.16, 0.20] }));
    if (byId.has('chair-cw-1')) placeBase('chair-cw-1', buildErgonomicChairCad({ seatColor: [0.26, 0.34, 0.38] }));
    if (byId.has('chair-cw-2')) placeBase('chair-cw-2', buildErgonomicChairCad({ seatColor: [0.34, 0.40, 0.36] }));

    // Preset-specific B-rep CAD assemblies
    if (key === 'modern_office') {
        placeBase('wing-notebook', buildExamNotebookCad());
    } else if (key === 'office_1970s') {
        placeBase('tanker-ped-l', buildTankerDeskPedestalCad());
        placeBase('tanker-ped-r', buildTankerDeskPedestalCad());
        placeBase('file-cab-1', buildSteelFilingCabinetCad());
        placeBase('retro-notepad', buildExamNotebookCad());
    } else if (key === 'warehouse_dispatch') {
        placeBase('cart-frame', buildIndustrialDispatchCartCad({ width: 0.72, depth: 0.54, topZ }));
        placeBase('rack-l', buildWarehouseRackBayCad());
        placeBase('rack-r', buildWarehouseRackBayCad());
        placeBase('drum-blue', buildRibbedDrum208LCad({ color: [0.12, 0.36, 0.68] }));
        placeBase('drum-red', buildRibbedDrum208LCad({ color: [0.76, 0.16, 0.14] }));
        placeBase('bollard-l', buildSafetyBollardCad());
    } else if (key === 'datacenter_noc') {
        placeBase('cart-kvm', buildKvmCrashCartCad({ width: 0.62, depth: 0.46, topZ }));
        placeBase('rack-1', buildServerCabinet42UCad({ seed: seed + 1, kind: 'compute' }));
        placeBase('rack-2', buildServerCabinet42UCad({ seed: seed + 2, kind: 'storage' }));
        placeBase('rack-3', buildServerCabinet42UCad({ seed: seed + 3, kind: 'compute' }));
        placeBase('rack-4', buildServerCabinet42UCad({ seed: seed + 4, kind: 'network' }));
        placeBase('rack-5', buildServerCabinet42UCad({ seed: seed + 5, kind: 'compute' }));
        placeBase('rack-6', buildServerCabinet42UCad({ seed: seed + 6, kind: 'storage' }));
    } else if (key === 'trading_desk') {
        placeBase('tr-frame', buildTradingTurretFrameCad({ width: 1.92, depth: 0.80, topZ }));
    } else if (key === 'wet_lab_clinic') {
        placeBase('lab-bench-main', buildLabIslandBenchCad({ width: 1.20, depth: 0.78, height: 0.800 }));
        const balance = buildAnalyticalBalanceCad({ openTop: true });
        const pan = balance.pop();
        cadBodyLooks.set('lab-balance-pan', [{ ...pan, local: transformMesh(pan.local, { at: [0,-.012,-.108] }) }]);
        cadBodyLooks.set('lab-balance', shiftPartsZ(balance, -.044));
        placeBase('lab-microscope', buildOpticalMicroscopeCad());
        placeBase('lab-bottle-1', buildReagentBottleCad({ liquidColor: [0.18, 0.62, 0.84], capColor: [0.12, 0.36, 0.78] }));
        placeBase('lab-bottle-2', buildReagentBottleCad({ liquidColor: [0.84, 0.54, 0.16], capColor: [0.76, 0.22, 0.16] }));
        placeBase('lab-hood', buildBiosafetyCabinetCad());
    } else if (key === 'factory_cnc_cell') {
        placeBase('cnc-pedestal', buildCncPedestalCad({ width: 0.68, depth: 0.48, topZ }));
        placeBase('estop-box', buildEstopCad());
        placeBase('cnc-cell', buildCncMachiningCenterCad());
        placeBase('fac-drum', buildRibbedDrum208LCad({ color: [0.16, 0.44, 0.64] }));
        placeBase('fac-bollard', buildSafetyBollardCad());
    } else if (key === 'creative_studio') {
        placeBase('studio-bridge', buildStudioMeterBridgeCad({ width: 1.56, depth: 0.26, height: 0.150 }));
        placeBase('studio-midi', buildMidiControllerCad());
        placeBase('spk-l', buildStudioSpeakerCad());
        placeBase('spk-r', buildStudioSpeakerCad());
    } else if (key === 'social_coworking') {
        placeBase('cw-trestle', buildCafeTrestleLegsCad({ width: 2.10, depth: 0.94, topZ }));
        placeBase('cw-notebook', buildExamNotebookCad());
        // The second laptop faces the opposite side of the table.
        cadBodyLooks.set('cw-laptop-2b', buildNotebookKeyboard());
        cadBodyLooks.set('cw-laptop-2s', buildLaptopDisplayLidCad({width:0.32, height:0.21, depth:0.010})
            .map(p=>({...p, local:transformMesh(p.local,{rot:rotZ(180)})})));
    } else if (key === 'piano_conservatory') {
        // Strip baked static white/black key meshes (indices 1 & 2) so our 22 live articulated keys move cleanly!
        const fullPianoParts = buildAcousticPianoCad({ nWhiteKeys: 13, liveSustain: true });
        const livePianoCabinetParts = fullPianoParts.filter((_, idx) => idx !== 1 && idx !== 2);
        placeBase('piano-body', livePianoCabinetParts);
        placeBase('piano-bench', buildPianoBenchCad());
    } else if (key === 'written_exam_hall') {
        placeBase('exam-table', buildMapleExamTableCad({ width: 1.12, depth: 0.68, topZ }));
        placeBase('exam-notebook', buildExamNotebookCad({ width: 0.185, height: 0.245, thickness: 0.012, open: true }));
        placeBase('exam-chair', buildWoodenExamChairCad());
    } else if (key === 'electronics_workbench') {
        placeBase('esd-bench', buildEsdWorkbenchCad({ width: 1.50, depth: 0.76, topZ }));
        placeBase('esd-riser', buildWorkbenchRiserPegboardCad({ width: 1.46, shelfZ: 0.38, topZ: 0.76 }));
        placeBase('breadboard-circuit', buildBreadboardAndCircuitCad());
        placeBase('bench-scope', buildOscilloscopeCad());
        placeBase('bench-psu', buildBenchPsuCad());
    } else if (key === 'everyday_manipulation') {
        for (const id of ['cabinet-plinth', 'switch-panel']) {
            const { hx, hy, hz } = byId.get(id).shape;
            placeBase(id, buildCabinetSupportsCad(2 * hx, 2 * hy, 2 * hz, id === 'switch-panel'));
        }
        placeBase('cabinet-body', buildCabinetBodyCad({ width: 0.60, depth: 0.48, height: 0.76 }));
        placeBase('cabinet-drawer', buildSlidingDrawerCad({ width: 0.520, depth: 0.415, height: 0.136, fasciaWidth: 0.552, fasciaHeight: 0.168, pullProjection: CABINET_PULL_PROJECTION }));
        placeBase('side-table', buildLowSideTableCad({ width: 0.50, depth: 0.46, height: 0.56 }));
        placeBase('side-table-notebook', buildExamNotebookCad());
    }

    installHardware(bodies, constraints, contacts, draftingGuide);
    installExtensions(key, {bodies, constraints, contacts, cadBodyLooks, interactiveSpec});
    assignWorkplaceMaterials(bodies, key);
    if (draftingGuide && key==='written_exam_hall') {
        interactiveSpec.draftingGuide = true;
        const rot = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
        cadBodyLooks.set('hex-pencil',cadBodyLooks.get('hex-pencil').map(p=>({
            ...p,local:transformMesh(p.local,{rot})
        })));
    }
    const grounding = auditWorkstationGrounding(bodies);

    return {
        bodies,
        constraints,
        contacts,
        particles,
        keys,
        cadBodyLooks,
        humans,
        humanPolicies,
        humanAgents,
        preset: key,
        meta,
        hasComputer,
        interactiveSpec,
        furnitureSpec,
        cameraPresets,
        grounding,
    };
}

export function buildNotebookKeyboard(){
        const base = buildLaptopBaseChassisCad({ width: 0.32, depth: 0.22, thickness: 0.012 });
        const caps=[];
        for(let row=0;row<5;row++) for(let col=0;col<14;col++) {
            if(row===0 && col>3 && col<10) continue;
            const space=row===0 && col===3;
            caps.push(extrudeSketch({
                outer:sketchRect(((space?6:col)-6.5)*.020,.014+(row-2)*.020,space ? .136 : .018,.017,.002,3),
                depth:.0025,z0:.0058,bevel:.00045}));
        }
        base.push(P(mergeMeshes(caps),[.13,.14,.15],{metalness:.03,roughness:.52}));
        // The hinge is recessed into the rear edge. Center the chassis on
        // the existing collider and keep the key travel above the deck.
        return base.map((part,i)=>({...part,
            local:transformMesh(part.local,{at:[0,.020,i===2?-.004:0]})}));
}
