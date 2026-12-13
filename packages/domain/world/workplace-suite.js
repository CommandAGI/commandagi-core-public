/**
 * Comprehensive Suite of 8 Realistic, 100% Grounded Professional & Social Environments
 * for CommandAGI SimEngine (`modern_office`, `warehouse_dispatch`, `trading_desk`, `wet_lab_clinic`,
 * `datacenter_noc`, `factory_cnc_cell`, `creative_studio`, `social_coworking`).
 *
 * Built on top of `buildGroundedOfficeWorkstation` (`office-workstation.js`) so EVERY environment:
 *   1. Shares the exact physical 61-key sloped mechanical keyboard, sculpted wired optical mouse,
 *      elastic wobbling Linux monitor, variable friction mousepad, and live granular dust physics.
 *   2. Enforces ZERO FLOATING OBJECTS (`auditWorkstationGrounding` + grounded support heights z = 0 / desk.topZ).
 *   3. Provides curated, diverse MakeHuman CC0 (`human-avatar`) casts with domain-authentic outfits &
 *      `sim-humanoid.js` social/work routines (`talk`, `type`, `look`, `sit`, `walk`).
 *
 * Pure: no DOM, no network, no files.
 */

import {
    OFFICE_DESK,
    OFFICE_MONITOR,
    buildGroundedOfficeWorkstation,
    auditWorkstationGrounding,
} from './office-workstation.js';

export const WORKPLACE_PRESETS = Object.freeze([
    'modern_office',
    'warehouse_dispatch',
    'trading_desk',
    'wet_lab_clinic',
    'datacenter_noc',
    'factory_cnc_cell',
    'creative_studio',
    'social_coworking',
]);

export const WORKPLACE_METADATA = Object.freeze({
    modern_office: {
        title: 'AI-Native Engineering Office (2026)',
        domain: 'Software Engineering & Operations',
        theme: 'modern_office',
        taskHint: 'echo "deploy_ok" && ls ~/workspace',
    },
    warehouse_dispatch: {
        title: 'Industrial Logistics & Warehouse Dispatch Bay',
        domain: 'Supply Chain & WMS Dispatch',
        theme: 'warehouse',
        taskHint: 'echo "DISPATCH BAY-4 PALLET-108 OK"',
    },
    trading_desk: {
        title: 'Quantitative Finance Multi-Monitor Trading Desk',
        domain: 'Financial Markets & Risk Ops',
        theme: 'trading',
        taskHint: 'echo "ORDER FILL SPY 100 @ 598.40"',
    },
    wet_lab_clinic: {
        title: 'Biotech Wet-Lab & Clinical Pharmacy Bench',
        domain: 'Life Sciences & LIMS Automation',
        theme: 'wet_lab',
        taskHint: 'echo "PLATE-96 ASSAY PASS 99.4%"',
    },
    datacenter_noc: {
        title: 'Hyperscale Data Center & Crash-Cart NOC',
        domain: 'Cloud Infrastructure & SRE Diagnostics',
        theme: 'datacenter',
        taskHint: 'echo "RACK-B12 NODE-04 HEALTHY"',
    },
    factory_cnc_cell: {
        title: 'Automated CNC Machining & Robotics Floor',
        domain: 'Manufacturing & CAM Toolpath Ops',
        theme: 'factory',
        taskHint: 'echo "CNC-CELL-02 CYCLE COMPLETE"',
    },
    creative_studio: {
        title: 'Audio, Video & Design Production Suite',
        domain: 'Creative Media & Post-Production',
        theme: 'modern_office',
        taskHint: 'echo "RENDER MASTER 4K PRO-RES OK"',
    },
    social_coworking: {
        title: 'Social Coworking Lounge & Multi-Agent Café',
        domain: 'Collaborative Human–Robot Co-Work',
        theme: 'modern_office',
        taskHint: 'echo "TEAM STANDUP NOTES SYNCED"',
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
});

/** Helper: grounded potted plant in a ceramic pot sitting flush at z = 0. */
function makeGroundedPlanter(prefix, x, y) {
    return [
        { id: `${prefix}-pot`, type: 'fixed', shape: { type: 'cylinder', r: 0.17, half: 0.19 }, at: [x, y, 0.19], color: [0.84, 0.80, 0.74] },
        { id: `${prefix}-soil`, type: 'fixed', shape: { type: 'cylinder', r: 0.155, half: 0.012 }, at: [x, y, 0.37], color: [0.24, 0.18, 0.13] },
        { id: `${prefix}-stem`, type: 'fixed', shape: { type: 'cylinder', r: 0.022, half: 0.24 }, at: [x, y, 0.60], color: [0.34, 0.25, 0.17] },
        { id: `${prefix}-fol1`, type: 'fixed', shape: { type: 'sphere', r: 0.22 }, at: [x, y, 0.92], color: [0.22, 0.46, 0.24] },
        { id: `${prefix}-fol2`, type: 'fixed', shape: { type: 'sphere', r: 0.16 }, at: [x + 0.11, y - 0.08, 0.82], color: [0.26, 0.52, 0.28] },
        { id: `${prefix}-fol3`, type: 'fixed', shape: { type: 'sphere', r: 0.15 }, at: [x - 0.10, y + 0.09, 0.86], color: [0.19, 0.41, 0.21] },
    ];
}

/** Helper: grounded selective warehouse pallet rack (2 levels, stocked with pallets & kraft cartons). */
function makeWarehousePalletRack(prefix, cx, cy) {
    const out = [];
    const BLUE = [0.14, 0.32, 0.56];
    const ORANGE = [0.88, 0.38, 0.08];
    const WOOD = [0.68, 0.54, 0.34];
    const CARTON = [0.66, 0.50, 0.32];
    // 4 upright steel posts grounded flush at z = 0
    for (const [k, dx, dy] of [['fl', -0.92, -0.34], ['fr', 0.92, -0.34], ['bl', -0.92, 0.34], ['br', 0.92, 0.34]]) {
        out.push({ id: `${prefix}-post-${k}`, type: 'fixed', shape: { type: 'box', hx: 0.035, hy: 0.035, hz: 1.28 }, at: [cx + dx, cy + dy, 1.28], color: BLUE });
    }
    // 2 levels of bright orange steel horizontal beams + wooden Euro-pallets + kraft cartons
    for (const [lvl, bz] of [[1, 0.92], [2, 1.88]]) {
        out.push(
            { id: `${prefix}-bm-f-${lvl}`, type: 'fixed', shape: { type: 'box', hx: 0.94, hy: 0.028, hz: 0.045 }, at: [cx, cy - 0.34, bz], color: ORANGE },
            { id: `${prefix}-bm-b-${lvl}`, type: 'fixed', shape: { type: 'box', hx: 0.94, hy: 0.028, hz: 0.045 }, at: [cx, cy + 0.34, bz], color: ORANGE },
            { id: `${prefix}-pal-l-${lvl}`, type: 'fixed', shape: { type: 'box', hx: 0.38, hy: 0.34, hz: 0.045 }, at: [cx - 0.44, cy, bz + 0.09], color: WOOD },
            { id: `${prefix}-pal-r-${lvl}`, type: 'fixed', shape: { type: 'box', hx: 0.38, hy: 0.34, hz: 0.045 }, at: [cx + 0.44, cy, bz + 0.09], color: WOOD },
            { id: `${prefix}-box-l-${lvl}`, type: 'fixed', shape: { type: 'box', hx: 0.32, hy: 0.28, hz: 0.24 }, at: [cx - 0.44, cy, bz + 0.375], color: CARTON },
            { id: `${prefix}-box-r-${lvl}`, type: 'fixed', shape: { type: 'box', hx: 0.30, hy: 0.26, hz: 0.28 }, at: [cx + 0.44, cy, bz + 0.415], color: [0.60, 0.45, 0.29] },
        );
    }
    // Ground-level pallet + cartons flush on z = 0
    out.push(
        { id: `${prefix}-pal-g`, type: 'fixed', shape: { type: 'box', hx: 0.40, hy: 0.34, hz: 0.05 }, at: [cx - 0.44, cy, 0.05], color: WOOD },
        { id: `${prefix}-box-g`, type: 'fixed', shape: { type: 'box', hx: 0.34, hy: 0.28, hz: 0.26 }, at: [cx - 0.44, cy, 0.36], color: CARTON },
        { id: `${prefix}-crate-g`, type: 'fixed', shape: { type: 'box', hx: 0.28, hy: 0.22, hz: 0.16 }, at: [cx + 0.42, cy, 0.16], color: [0.16, 0.38, 0.64] },
    );
    return out;
}

/** Helper: 42U black hyperscale server rack grounded flush at z = 0 with glowing status LED strips. */
function makeServerRack(prefix, cx, cy) {
    return [
        { id: `${prefix}-cab`, type: 'fixed', shape: { type: 'box', hx: 0.32, hy: 0.48, hz: 1.05 }, at: [cx, cy, 1.05], color: [0.09, 0.10, 0.12] },
        { id: `${prefix}-bezel`, type: 'fixed', shape: { type: 'box', hx: 0.29, hy: 0.012, hz: 0.98 }, at: [cx, cy - 0.485, 1.05], color: [0.13, 0.15, 0.18] },
        { id: `led-${prefix}-1`, type: 'fixed', shape: { type: 'box', hx: 0.22, hy: 0.008, hz: 0.012 }, at: [cx, cy - 0.495, 1.78], color: [0.10, 0.92, 0.56] },
        { id: `led-${prefix}-2`, type: 'fixed', shape: { type: 'box', hx: 0.22, hy: 0.008, hz: 0.012 }, at: [cx, cy - 0.495, 1.46], color: [0.18, 0.82, 0.98] },
        { id: `led-${prefix}-3`, type: 'fixed', shape: { type: 'box', hx: 0.14, hy: 0.008, hz: 0.012 }, at: [cx - 0.05, cy - 0.495, 1.12], color: [0.10, 0.92, 0.56] },
        { id: `led-${prefix}-4`, type: 'fixed', shape: { type: 'box', hx: 0.08, hy: 0.008, hz: 0.012 }, at: [cx + 0.12, cy - 0.495, 0.82], color: [0.98, 0.68, 0.12] },
    ];
}

/**
 * Build any of the 8 grounded professional & social workplace environments on top of `buildGroundedOfficeWorkstation`.
 * Returns `{ bodies, constraints, contacts, particles, keys, humans, humanPolicies, preset, meta, grounding }`.
 */
export function buildWorkplaceEnvironment({
    preset = 'modern_office',
    seed = 42,
    dustIntensity = 0.65,
    frictionVariance = 1.0,
    dustParticleCount = 120,
    includeHumans = true,
} = {}) {
    const key = WORKPLACE_METADATA[preset] ? preset : 'modern_office';
    const meta = WORKPLACE_METADATA[key];
    const base = buildGroundedOfficeWorkstation({ seed, dustIntensity, frictionVariance, dustParticleCount });
    const grounding = auditWorkstationGrounding(base.bodies);
    if (!grounding.ok) {
        throw Error(`Workstation grounding violation in ${key}: ${JSON.stringify(grounding.violations)}`);
    }

    // Clone base bodies so we can re-theme floor/walls/desk per environment without mutating shared objects
    let bodies = base.bodies.map(b => ({ ...b, color: b.color ? [...b.color] : undefined }));
    const byId = new Map(bodies.map(b => [b.id, b]));
    const removePrefix = pfx => { bodies = bodies.filter(b => !b.id.startsWith(pfx)); };
    const extraBodies = [];
    let humans = [];
    let humanPolicies = [];

    if (key === 'modern_office') {
        extraBodies.push(...makeGroundedPlanter('plant-l', -1.28, 1.25));
        if (includeHumans) {
            humans = [
                { id: 'maya', at: [-0.95, 1.05, 0.0], yaw: -0.52, look: HUMAN_LOOKS.maya },
                { id: 'marcus', at: [1.05, 0.48, 0.0], yaw: 2.75, look: HUMAN_LOOKS.marcus },
            ];
            humanPolicies = [
                { id: 'maya-act', kind: 'humanoid', unit: 'maya', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'marcus', seconds: 10 }] },
                { id: 'marcus-act', kind: 'humanoid', unit: 'marcus', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'maya', seconds: 10 }] },
            ];
        }
    } else if (key === 'warehouse_dispatch') {
        removePrefix('slat-');
        removePrefix('lamp-');
        if (byId.has('floor')) byId.get('floor').color = [0.46, 0.47, 0.48];
        if (byId.has('back-wall')) byId.get('back-wall').color = [0.64, 0.65, 0.66];
        if (byId.has('side-wall-r')) byId.get('side-wall-r').color = [0.60, 0.61, 0.62];
        if (byId.has('desk')) byId.get('desk').color = [0.32, 0.35, 0.39]; // heavy steel warehouse dispatch cart top
        extraBodies.push(
            // Safety-yellow painted concrete aisle stripes (flush on z = 0)
            { id: 'wh-stripe-f', type: 'fixed', shape: { type: 'box', hx: 2.8, hy: 0.045, hz: 0.002 }, at: [0, -0.68, 0.002], color: [0.92, 0.74, 0.08] },
            { id: 'wh-stripe-b', type: 'fixed', shape: { type: 'box', hx: 2.8, hy: 0.045, hz: 0.002 }, at: [0, 1.15, 0.002], color: [0.92, 0.74, 0.08] },
            // Two selective pallet racks behind the dispatch station (flush at z = 0)
            ...makeWarehousePalletRack('rack-l', -1.25, 1.58),
            ...makeWarehousePalletRack('rack-r', 1.15, 1.58),
            // Steel safety bollards & 208L hydraulic drum on spill bund behind-left (flush at z = 0)
            { id: 'bollard-l', type: 'fixed', shape: { type: 'cylinder', r: 0.06, half: 0.48 }, at: [-1.52, 0.35, 0.48], color: [0.92, 0.72, 0.08] },
            { id: 'bund-l', type: 'fixed', shape: { type: 'box', hx: 0.32, hy: 0.32, hz: 0.05 }, at: [-1.55, 0.95, 0.05], color: [0.90, 0.72, 0.08] },
            { id: 'drum-blue', type: 'fixed', shape: { type: 'cylinder', r: 0.22, half: 0.40 }, at: [-1.55, 0.95, 0.50], color: [0.14, 0.38, 0.70] },
            // Amber warehouse beacon on desk corner (flush on desk.topZ)
            { id: 'beacon-wh', type: 'fixed', shape: { type: 'cylinder', r: 0.032, half: 0.042 }, at: [-0.58, 0.72, OFFICE_DESK.topZ + 0.042], color: [0.98, 0.62, 0.08] },
        );
        if (includeHumans) {
            humans = [
                { id: 'devon', at: [-0.88, 1.02, 0.0], yaw: -0.45, look: HUMAN_LOOKS.devon_hivis },
                { id: 'elena', at: [1.08, 0.45, 0.0], yaw: 2.75, look: HUMAN_LOOKS.elena_ops },
            ];
            humanPolicies = [
                { id: 'devon-act', kind: 'humanoid', unit: 'devon', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'elena', seconds: 10 }] },
                { id: 'elena-act', kind: 'humanoid', unit: 'elena', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'devon', seconds: 10 }] },
            ];
        }
    } else if (key === 'trading_desk') {
        removePrefix('slat-');
        if (byId.has('floor')) byId.get('floor').color = [0.24, 0.27, 0.32];
        if (byId.has('back-wall')) byId.get('back-wall').color = [0.20, 0.24, 0.31];
        if (byId.has('side-wall-r')) byId.get('side-wall-r').color = [0.22, 0.26, 0.33];
        if (byId.has('desk')) byId.get('desk').color = [0.26, 0.19, 0.15]; // executive dark walnut
        const monY = OFFICE_MONITOR.centerY;
        const monZ = OFFICE_MONITOR.centerZ;
        extraBodies.push(
            // Left & right angled wing monitors (triple-monitor quant desk, grounded on bases flush on desk.topZ!)
            { id: 'tr-base-l', type: 'fixed', shape: { type: 'box', hx: 0.08, hy: 0.06, hz: 0.008 }, at: [-0.48, monY - 0.06, OFFICE_DESK.topZ + 0.008], color: [0.18, 0.20, 0.24] },
            { id: 'tr-neck-l', type: 'fixed', shape: { type: 'box', hx: 0.022, hy: 0.018, hz: 0.12 }, at: [-0.48, monY - 0.06, OFFICE_DESK.topZ + 0.13], color: [0.20, 0.22, 0.26] },
            { id: 'tr-mon-l', type: 'fixed', shape: { type: 'box', hx: 0.21, hy: 0.014, hz: 0.145 }, at: [-0.49, monY - 0.08, monZ], rot: [0, 0, -0.22, 0.975], color: [0.10, 0.12, 0.16] },
            { id: 'led-tr-l1', type: 'fixed', shape: { type: 'box', hx: 0.16, hy: 0.005, hz: 0.020 }, at: [-0.48, monY - 0.098, monZ + 0.055], rot: [0, 0, -0.22, 0.975], color: [0.10, 0.92, 0.50] },
            { id: 'led-tr-l2', type: 'fixed', shape: { type: 'box', hx: 0.14, hy: 0.005, hz: 0.018 }, at: [-0.48, monY - 0.098, monZ - 0.025], rot: [0, 0, -0.22, 0.975], color: [0.96, 0.32, 0.32] },
            { id: 'tr-base-r', type: 'fixed', shape: { type: 'box', hx: 0.08, hy: 0.06, hz: 0.008 }, at: [0.48, monY - 0.06, OFFICE_DESK.topZ + 0.008], color: [0.18, 0.20, 0.24] },
            { id: 'tr-neck-r', type: 'fixed', shape: { type: 'box', hx: 0.022, hy: 0.018, hz: 0.12 }, at: [0.48, monY - 0.06, OFFICE_DESK.topZ + 0.13], color: [0.20, 0.22, 0.26] },
            { id: 'tr-mon-r', type: 'fixed', shape: { type: 'box', hx: 0.21, hy: 0.014, hz: 0.145 }, at: [0.49, monY - 0.08, monZ], rot: [0, 0, 0.22, 0.975], color: [0.10, 0.12, 0.16] },
            { id: 'led-tr-r1', type: 'fixed', shape: { type: 'box', hx: 0.16, hy: 0.005, hz: 0.020 }, at: [0.48, monY - 0.098, monZ + 0.050], rot: [0, 0, 0.22, 0.975], color: [0.20, 0.76, 0.98] },
            { id: 'led-tr-r2', type: 'fixed', shape: { type: 'box', hx: 0.13, hy: 0.005, hz: 0.018 }, at: [0.48, monY - 0.098, monZ - 0.030], rot: [0, 0, 0.22, 0.975], color: [0.98, 0.78, 0.18] },
            // Glowing live market ticker light bars on rear wall (clearly framed!)
            { id: 'led-ticker-1', type: 'fixed', shape: { type: 'box', hx: 1.5, hy: 0.015, hz: 0.042 }, at: [0, 1.56, 1.58], color: [0.10, 0.90, 0.56] },
            { id: 'led-ticker-2', type: 'fixed', shape: { type: 'box', hx: 1.5, hy: 0.015, hz: 0.028 }, at: [0, 1.56, 1.46], color: [0.20, 0.68, 0.98] },
        );
        if (includeHumans) {
            humans = [
                { id: 'marcus', at: [-0.95, 1.05, 0.0], yaw: -0.45, look: HUMAN_LOOKS.marcus },
                { id: 'priya', at: [1.08, 0.45, 0.0], yaw: 2.75, look: HUMAN_LOOKS.priya },
            ];
            humanPolicies = [
                { id: 'marcus-act', kind: 'humanoid', unit: 'marcus', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'priya', seconds: 10 }] },
                { id: 'priya-act', kind: 'humanoid', unit: 'priya', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'marcus', seconds: 10 }] },
            ];
        }
    } else if (key === 'wet_lab_clinic') {
        removePrefix('slat-');
        removePrefix('coffee-');
        if (byId.has('floor')) byId.get('floor').color = [0.76, 0.80, 0.84];
        if (byId.has('back-wall')) byId.get('back-wall').color = [0.92, 0.95, 0.97];
        if (byId.has('side-wall-r')) byId.get('side-wall-r').color = [0.89, 0.93, 0.96];
        if (byId.has('desk')) byId.get('desk').color = [0.22, 0.24, 0.27]; // black chemical-resistant phenolic lab bench
        extraBodies.push(
            // 96-well microplate racks flush on lab bench top
            { id: 'lab-plate-1', type: 'fixed', shape: { type: 'box', hx: 0.064, hy: 0.043, hz: 0.009 }, at: [-0.42, 0.42, OFFICE_DESK.topZ + 0.009], color: [0.16, 0.58, 0.82] },
            { id: 'lab-plate-2', type: 'fixed', shape: { type: 'box', hx: 0.064, hy: 0.043, hz: 0.009 }, at: [-0.42, 0.54, OFFICE_DESK.topZ + 0.009], color: [0.20, 0.74, 0.62] },
            // Benchtop microcentrifuge & incubator grounded flush on lab bench
            { id: 'lab-centrifuge', type: 'fixed', shape: { type: 'box', hx: 0.12, hy: 0.13, hz: 0.095 }, at: [-0.56, 0.66, OFFICE_DESK.topZ + 0.095], color: [0.90, 0.93, 0.96] },
            { id: 'led-lab-ok', type: 'fixed', shape: { type: 'box', hx: 0.04, hy: 0.008, hz: 0.012 }, at: [-0.56, 0.528, OFFICE_DESK.topZ + 0.14], color: [0.12, 0.88, 0.62] },
            // Cleanroom biosafety fume hood behind-left (grounded flush at z = 0, clearly visible!)
            { id: 'lab-hood-base', type: 'fixed', shape: { type: 'box', hx: 0.46, hy: 0.34, hz: 0.38 }, at: [-1.05, 1.24, 0.38], color: [0.78, 0.84, 0.89] },
            { id: 'lab-hood-top', type: 'fixed', shape: { type: 'box', hx: 0.46, hy: 0.34, hz: 0.54 }, at: [-1.05, 1.24, 1.30], color: [0.88, 0.92, 0.96] },
            { id: 'led-hood-bar', type: 'fixed', shape: { type: 'box', hx: 0.38, hy: 0.012, hz: 0.022 }, at: [-1.05, 0.895, 1.66], color: [0.14, 0.82, 0.96] },
            { id: 'glass-sash', type: 'fixed', shape: { type: 'box', hx: 0.40, hy: 0.010, hz: 0.34 }, at: [-1.05, 0.895, 1.18], color: [0.72, 0.90, 0.98] },
        );
        if (includeHumans) {
            humans = [
                { id: 'drlin', at: [-0.42, 1.15, 0.0], yaw: -0.78, look: HUMAN_LOOKS.dr_lin },
                { id: 'drpatel', at: [1.05, 0.48, 0.0], yaw: 2.65, look: HUMAN_LOOKS.dr_patel },
            ];
            humanPolicies = [
                { id: 'drlin-act', kind: 'humanoid', unit: 'drlin', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'drpatel', seconds: 10 }] },
                { id: 'drpatel-act', kind: 'humanoid', unit: 'drpatel', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'drlin', seconds: 10 }] },
            ];
        }
    } else if (key === 'datacenter_noc') {
        removePrefix('slat-');
        removePrefix('lamp-');
        removePrefix('coffee-');
        if (byId.has('floor')) byId.get('floor').color = [0.22, 0.25, 0.31];
        if (byId.has('back-wall')) byId.get('back-wall').color = [0.15, 0.18, 0.24];
        if (byId.has('side-wall-r')) byId.get('side-wall-r').color = [0.16, 0.19, 0.25];
        if (byId.has('desk')) byId.get('desk').color = [0.26, 0.30, 0.36]; // steel ESD crash-cart deck
        extraBodies.push(
            ...makeServerRack('rack-1', -1.15, 1.48),
            ...makeServerRack('rack-2', -0.42, 1.48),
            ...makeServerRack('rack-3', 0.32, 1.48),
            ...makeServerRack('rack-4', 1.06, 1.48),
        );
        if (includeHumans) {
            humans = [
                { id: 'sam', at: [-0.95, 0.82, 0.0], yaw: -0.35, look: HUMAN_LOOKS.sam_sre },
                { id: 'aisha', at: [1.06, 0.48, 0.0], yaw: 2.75, look: HUMAN_LOOKS.aisha_sre },
            ];
            humanPolicies = [
                { id: 'sam-act', kind: 'humanoid', unit: 'sam', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'aisha', seconds: 10 }] },
                { id: 'aisha-act', kind: 'humanoid', unit: 'aisha', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'sam', seconds: 10 }] },
            ];
        }
    } else if (key === 'factory_cnc_cell') {
        removePrefix('slat-');
        removePrefix('lamp-');
        if (byId.has('floor')) byId.get('floor').color = [0.42, 0.44, 0.46];
        if (byId.has('back-wall')) byId.get('back-wall').color = [0.56, 0.58, 0.60];
        if (byId.has('desk')) byId.get('desk').color = [0.28, 0.31, 0.36]; // steel CNC HMI console
        extraBodies.push(
            // Floor safety perimeter around CNC cell (flush at z = 0)
            { id: 'fac-line-1', type: 'fixed', shape: { type: 'box', hx: 2.6, hy: 0.04, hz: 0.002 }, at: [0, -0.62, 0.002], color: [0.94, 0.76, 0.08] },
            // Enclosed CNC machining center behind HMI console (grounded flush at z = 0, visible in center-left!)
            { id: 'cnc-base', type: 'fixed', shape: { type: 'box', hx: 0.68, hy: 0.44, hz: 0.45 }, at: [-0.72, 1.38, 0.45], color: [0.26, 0.29, 0.34] },
            { id: 'cnc-body', type: 'fixed', shape: { type: 'box', hx: 0.68, hy: 0.44, hz: 0.52 }, at: [-0.72, 1.38, 1.42], color: [0.78, 0.81, 0.85] },
            { id: 'glass-cnc', type: 'fixed', shape: { type: 'box', hx: 0.46, hy: 0.012, hz: 0.36 }, at: [-0.72, 0.935, 1.36], color: [0.70, 0.86, 0.95] },
            // Glowing 3-tier industrial stack light tower on CNC roof
            { id: 'cnc-pole', type: 'fixed', shape: { type: 'cylinder', r: 0.016, half: 0.16 }, at: [-0.12, 1.12, 2.08], color: [0.22, 0.24, 0.28] },
            { id: 'led-stack-g', type: 'fixed', shape: { type: 'cylinder', r: 0.036, half: 0.032 }, at: [-0.12, 1.12, 2.26], color: [0.12, 0.94, 0.42] },
            { id: 'led-stack-a', type: 'fixed', shape: { type: 'cylinder', r: 0.036, half: 0.032 }, at: [-0.12, 1.12, 2.33], color: [0.98, 0.68, 0.10] },
            // Red E-stop button box flush on HMI desk left corner
            { id: 'estop-box', type: 'fixed', shape: { type: 'box', hx: 0.045, hy: 0.045, hz: 0.025 }, at: [-0.54, 0.38, OFFICE_DESK.topZ + 0.025], color: [0.92, 0.76, 0.10] },
            { id: 'estop-btn', type: 'fixed', shape: { type: 'cylinder', r: 0.022, half: 0.014 }, at: [-0.54, 0.38, OFFICE_DESK.topZ + 0.062], color: [0.88, 0.12, 0.14] },
        );
        if (includeHumans) {
            humans = [
                { id: 'carlos', at: [-1.42, 0.68, 0.0], yaw: -0.25, look: HUMAN_LOOKS.devon_hivis },
                { id: 'hannah', at: [1.08, 0.45, 0.0], yaw: 2.75, look: HUMAN_LOOKS.elena_ops },
            ];
            humanPolicies = [
                { id: 'carlos-act', kind: 'humanoid', unit: 'carlos', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'hannah', seconds: 10 }] },
                { id: 'hannah-act', kind: 'humanoid', unit: 'hannah', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'carlos', seconds: 10 }] },
            ];
        }
    } else if (key === 'creative_studio') {
        if (byId.has('back-wall')) byId.get('back-wall').color = [0.27, 0.28, 0.32];
        if (byId.has('side-wall-r')) byId.get('side-wall-r').color = [0.29, 0.30, 0.34];
        extraBodies.push(
            // Dual studio reference monitors (speakers on grounded isolation pads flush on desk.topZ!)
            { id: 'spk-l-pad', type: 'fixed', shape: { type: 'box', hx: 0.095, hy: 0.11, hz: 0.014 }, at: [-0.46, 0.62, OFFICE_DESK.topZ + 0.014], color: [0.12, 0.13, 0.15] },
            { id: 'spk-l-cab', type: 'fixed', shape: { type: 'box', hx: 0.092, hy: 0.105, hz: 0.145 }, at: [-0.46, 0.62, OFFICE_DESK.topZ + 0.173], color: [0.14, 0.15, 0.18] },
            { id: 'spk-l-cone', type: 'fixed', shape: { type: 'cylinder', r: 0.056, half: 0.008 }, at: [-0.46, 0.512, OFFICE_DESK.topZ + 0.13], rot: [0.7071, 0, 0, 0.7071], color: [0.90, 0.64, 0.18] },
            { id: 'spk-r-pad', type: 'fixed', shape: { type: 'box', hx: 0.095, hy: 0.11, hz: 0.014 }, at: [0.46, 0.62, OFFICE_DESK.topZ + 0.014], color: [0.12, 0.13, 0.15] },
            { id: 'spk-r-cab', type: 'fixed', shape: { type: 'box', hx: 0.092, hy: 0.105, hz: 0.145 }, at: [0.46, 0.62, OFFICE_DESK.topZ + 0.173], color: [0.14, 0.15, 0.18] },
            { id: 'spk-r-cone', type: 'fixed', shape: { type: 'cylinder', r: 0.056, half: 0.008 }, at: [0.46, 0.512, OFFICE_DESK.topZ + 0.13], rot: [0.7071, 0, 0, 0.7071], color: [0.90, 0.64, 0.18] },
            // Warm studio bias LED bar behind desk
            { id: 'led-studio-bias', type: 'fixed', shape: { type: 'box', hx: 1.05, hy: 0.015, hz: 0.025 }, at: [0, 1.56, 1.38], color: [0.98, 0.62, 0.28] },
        );
        if (includeHumans) {
            humans = [
                { id: 'sora', at: [-0.95, 1.02, 0.0], yaw: -0.48, look: HUMAN_LOOKS.sora_creative },
                { id: 'leo', at: [1.05, 0.48, 0.0], yaw: 2.75, look: HUMAN_LOOKS.leo_creative },
            ];
            humanPolicies = [
                { id: 'sora-act', kind: 'humanoid', unit: 'sora', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'leo', seconds: 10 }] },
                { id: 'leo-act', kind: 'humanoid', unit: 'leo', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'sora', seconds: 10 }] },
            ];
        }
    } else if (key === 'social_coworking') {
        if (byId.has('back-wall')) byId.get('back-wall').color = [0.88, 0.83, 0.76]; // warm coworking café plaster
        if (byId.has('side-wall-r')) byId.get('side-wall-r').color = [0.82, 0.75, 0.67];
        extraBodies.push(
            ...makeGroundedPlanter('plant-cw-l', -1.48, 1.28),
            ...makeGroundedPlanter('plant-cw-r', 1.48, 1.22),
            // Second grounded café side table + laptop in rear-right coworking nook (ZERO camera blocking!)
            { id: 'cw-tab-leg', type: 'fixed', shape: { type: 'cylinder', r: 0.035, half: 0.36 }, at: [1.18, 0.72, 0.36], color: [0.18, 0.19, 0.21] },
            { id: 'cw-tab-foot', type: 'fixed', shape: { type: 'cylinder', r: 0.20, half: 0.012 }, at: [1.18, 0.72, 0.012], color: [0.16, 0.17, 0.19] },
            { id: 'cw-tab-top', type: 'fixed', shape: { type: 'cylinder', r: 0.34, half: 0.016 }, at: [1.18, 0.72, 0.724], color: [0.64, 0.48, 0.32] },
            { id: 'cw-laptop-b', type: 'fixed', shape: { type: 'box', hx: 0.15, hy: 0.105, hz: 0.006 }, at: [1.16, 0.70, 0.746], color: [0.58, 0.61, 0.66] },
            { id: 'cw-laptop-s', type: 'fixed', shape: { type: 'box', hx: 0.15, hy: 0.005, hz: 0.10 }, at: [1.16, 0.59, 0.84], rot: [0.14, 0, 0, 0.99], color: [0.14, 0.16, 0.20] },
        );
        if (includeHumans) {
            humans = [
                { id: 'maya', at: [1.18, 1.18, 0.0], yaw: -Math.PI / 2, look: HUMAN_LOOKS.maya },
                { id: 'leo', at: [-1.02, 0.98, 0.0], yaw: -0.22, look: HUMAN_LOOKS.leo_creative },
                { id: 'aisha', at: [-0.36, 1.25, 0.0], yaw: -2.40, look: HUMAN_LOOKS.aisha_sre },
            ];
            humanPolicies = [
                { id: 'maya-act', kind: 'humanoid', unit: 'maya', repeat: true, routine: [{ do: 'idle', activity: 'type', at: [1.16, 0.72, 0.76], seconds: 10 }] },
                { id: 'leo-act', kind: 'humanoid', unit: 'leo', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'aisha', seconds: 10 }] },
                { id: 'aisha-act', kind: 'humanoid', unit: 'aisha', repeat: true, routine: [{ do: 'idle', activity: 'talk', with: 'leo', seconds: 10 }] },
            ];
        }
    }

    return {
        bodies: [...bodies, ...extraBodies],
        constraints: base.constraints,
        contacts: base.contacts,
        particles: base.particles,
        keys: base.keys,
        humans,
        humanPolicies,
        preset: key,
        meta,
        grounding,
    };
}
