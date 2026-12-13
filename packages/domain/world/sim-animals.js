/**
 * ARTICULATED SIMULATED ANIMALS (asset library + biomechanics + device-brought behavior):
 * pure, portable definitions and torque/Hill-muscle locomotion & expressive controllers for non-human
 * animals in CommandAGI scenes.
 *
 * Every animal shares the exact same ontology as `human-avatar`:
 *   - Floating articulated rigid-body skeleton (`links` + `dynamics.bodies` + `dynamics.joints` + `dynamics.assist`)
 *   - Device-brought `behavior` (`kind: 'animal'`), `physiology` ODE (`<unit>-phys`: breath, HR, digestion, fatigue),
 *     `mind` (`personality`, `emotions`, `beliefs`, `thoughts`, `gaze`), and Hill-type `muscles`
 *   - Channels: `joints` (duplex motor targets), `goal` (in), `camera` (eyes out)
 *   - Procedural `.3d.tsx` model (`animalModelSource`) so it works on any machine with zero third-party CAD licenses.
 *
 * Pure: no DOM, no network, no engine.
 */
import { bodyId } from './sim-bodies.js';

const finite = x => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const round = (x, k = 1e4) => Math.round(x * k) / k;

/** Build an 8-corner axis-aligned box convex hull in mm centered at `c` with full dimensions `[lx, ly, lz]`. */
function boxHullMm(c, [lx, ly, lz]) {
    const hx = lx / 2, hy = ly / 2, hz = lz / 2;
    const pts = [];
    for (const sx of [-1, 1])
        for (const sy of [-1, 1])
            for (const sz of [-1, 1])
                pts.push([round(c[0] + sx * hx, 10), round(c[1] + sy * hy, 10), round(c[2] + sz * hz, 10)]);
    return [pts];
}

/**
 * Quadruped skeleton builder (Z up, +X forward, +Y left, feet resting cleanly at z = 0).
 * Produces 12 bodies (torso, neck, head, tail, 4 thighs, 4 shins) and 11 motorized revolute joints.
 */
function buildQuadruped(cfg) {
    const {
        mass_kg, torsoL, torsoW, torsoH, legUpper, legLower, legR,
        neckL, neckH, headL, headW, headH, tailL, tailR,
        hipXFrac = 0.36, shoulderXFrac = 0.36, stanceYFrac = 0.42,
        kpScale = 1, maxTorqueScale = 1,
    } = cfg;
    const legH = legUpper + legLower;
    const torsoZ = legH + torsoH * 0.42;
    const fx = torsoL * shoulderXFrac, rx = -torsoL * hipXFrac, ly = torsoW * stanceYFrac;

    const segs = [
        { node: 'torso', parent: null, mass: mass_kg * 0.50, com: [0, 0, torsoZ], size: [torsoL, torsoW, torsoH], friction: 0.7 },
        {
            node: 'neck', parent: 'torso', mass: mass_kg * 0.08,
            com: [torsoL * 0.48 + neckL * 0.45, 0, torsoZ + torsoH * 0.25 + neckH * 0.45],
            size: [neckL, torsoW * 0.42, Math.max(neckH, torsoH * 0.45)],
            joint: { name: 'neck_pitch', axis: [0, 1, 0], origin: [torsoL * 0.46, 0, torsoZ + torsoH * 0.22], range: [-0.7, 0.9], kp: 90 * kpScale, kv: 8 * kpScale, max: 45 * maxTorqueScale },
        },
        {
            node: 'head', parent: 'neck', mass: mass_kg * 0.07,
            com: [torsoL * 0.48 + neckL * 0.85 + headL * 0.45, 0, torsoZ + torsoH * 0.25 + neckH * 0.88],
            size: [headL, headW, headH],
            joint: { name: 'head_yaw', axis: [0, 0, 1], origin: [torsoL * 0.48 + neckL * 0.85, 0, torsoZ + torsoH * 0.25 + neckH * 0.85], range: [-1.1, 1.1], kp: 60 * kpScale, kv: 5 * kpScale, max: 30 * maxTorqueScale },
        },
        {
            node: 'tail', parent: 'torso', mass: mass_kg * 0.03,
            com: [-torsoL * 0.5 - tailL * 0.48, 0, torsoZ + torsoH * 0.18],
            size: [tailL, tailR * 2, tailR * 2],
            joint: { name: 'tail_yaw', axis: [0, 0, 1], origin: [-torsoL * 0.5, 0, torsoZ + torsoH * 0.18], range: [-1.2, 1.2], kp: 18 * kpScale, kv: 2 * kpScale, max: 12 * maxTorqueScale },
        },
    ];

    const legs = [
        ['fl', fx, ly], ['fr', fx, -ly], ['rl', rx, ly], ['rr', rx, -ly],
    ];
    for (const [tag, x, y] of legs) {
        const hipZ = legH;
        const kneeZ = legLower;
        segs.push({
            node: `thigh_${tag}`, parent: 'torso', mass: mass_kg * 0.05,
            com: [x, y, kneeZ + legUpper * 0.5],
            size: [legR * 2.2, legR * 2.2, legUpper],
            joint: { name: `hip_${tag}`, axis: [0, 1, 0], origin: [x, y, hipZ], range: [-1.1, 1.2], kp: 260 * kpScale, kv: 18 * kpScale, max: 110 * maxTorqueScale },
        });
        segs.push({
            node: `shin_${tag}`, parent: `thigh_${tag}`, mass: mass_kg * 0.03,
            com: [x, y, legLower * 0.5],
            size: [legR * 1.9, legR * 1.9, legLower],
            friction: 1.0,
            joint: { name: `knee_${tag}`, axis: [0, 1, 0], origin: [x, y, kneeZ], range: [-1.5, 1.5], kp: 220 * kpScale, kv: 15 * kpScale, max: 90 * maxTorqueScale },
        });
    }

    const eyePos = [round(torsoL * 0.48 + neckL * 0.85 + headL * 0.78, 10), 0, round(torsoZ + torsoH * 0.25 + neckH * 0.88 + headH * 0.15, 10)];
    const dims = [Math.round(torsoL + neckL + headL + tailL), Math.round(torsoW * 1.2), Math.round(torsoZ + torsoH * 0.25 + neckH + headH * 0.6)];
    return { segs, floating: 'torso', eyePos, dims, assistScale: mass_kg / 25 };
}

/** Articulated bird skeleton (8 bodies, 7 motorized joints: neck, head, tail, 2 flapping wings, 2 legs). */
function buildBird(cfg) {
    const { mass_kg, bodyL, bodyW, bodyH, legH, wingSpan, wingChord, headR } = cfg;
    const bodyZ = legH + bodyH * 0.5;
    const halfWing = wingSpan * 0.45;
    const segs = [
        { node: 'torso', parent: null, mass: mass_kg * 0.50, com: [0, 0, bodyZ], size: [bodyL, bodyW, bodyH], friction: 0.7 },
        {
            node: 'neck', parent: 'torso', mass: mass_kg * 0.06,
            com: [bodyL * 0.48, 0, bodyZ + bodyH * 0.45],
            size: [bodyL * 0.24, bodyW * 0.45, bodyH * 0.55],
            joint: { name: 'neck_pitch', axis: [0, 1, 0], origin: [bodyL * 0.42, 0, bodyZ + bodyH * 0.2], range: [-0.8, 0.9], kp: 4, kv: 0.35, max: 3 },
        },
        {
            node: 'head', parent: 'neck', mass: mass_kg * 0.08,
            com: [bodyL * 0.62 + headR * 0.4, 0, bodyZ + bodyH * 0.72],
            size: [headR * 2.4, headR * 1.6, headR * 1.6],
            joint: { name: 'head_yaw', axis: [0, 0, 1], origin: [bodyL * 0.52, 0, bodyZ + bodyH * 0.68], range: [-1.4, 1.4], kp: 3, kv: 0.25, max: 2 },
        },
        {
            node: 'tail', parent: 'torso', mass: mass_kg * 0.04,
            com: [-bodyL * 0.75, 0, bodyZ + bodyH * 0.05],
            size: [bodyL * 0.65, bodyW * 0.75, 12],
            joint: { name: 'tail_pitch', axis: [0, 1, 0], origin: [-bodyL * 0.45, 0, bodyZ + bodyH * 0.05], range: [-0.7, 0.7], kp: 3, kv: 0.3, max: 2 },
        },
        {
            node: 'wing_l', parent: 'torso', mass: mass_kg * 0.11,
            com: [0, bodyW * 0.5 + halfWing * 0.5, bodyZ + bodyH * 0.18],
            size: [wingChord, halfWing, 14],
            joint: { name: 'wing_l', axis: [1, 0, 0], origin: [0, bodyW * 0.48, bodyZ + bodyH * 0.18], range: [-1.1, 1.3], kp: 12, kv: 0.9, max: 8 },
        },
        {
            node: 'wing_r', parent: 'torso', mass: mass_kg * 0.11,
            com: [0, -(bodyW * 0.5 + halfWing * 0.5), bodyZ + bodyH * 0.18],
            size: [wingChord, halfWing, 14],
            joint: { name: 'wing_r', axis: [-1, 0, 0], origin: [0, -bodyW * 0.48, bodyZ + bodyH * 0.18], range: [-1.1, 1.3], kp: 12, kv: 0.9, max: 8 },
        },
        {
            node: 'leg_l', parent: 'torso', mass: mass_kg * 0.05,
            com: [0, bodyW * 0.28, legH * 0.5],
            size: [28, 22, legH], friction: 1.0,
            joint: { name: 'hip_l', axis: [0, 1, 0], origin: [0, bodyW * 0.28, legH], range: [-0.9, 0.9], kp: 10, kv: 0.9, max: 6 },
        },
        {
            node: 'leg_r', parent: 'torso', mass: mass_kg * 0.05,
            com: [0, -bodyW * 0.28, legH * 0.5],
            size: [28, 22, legH], friction: 1.0,
            joint: { name: 'hip_r', axis: [0, 1, 0], origin: [0, -bodyW * 0.28, legH], range: [-0.9, 0.9], kp: 10, kv: 0.9, max: 6 },
        },
    ];
    const eyePos = [round(bodyL * 0.62 + headR * 1.1, 10), 0, round(bodyZ + bodyH * 0.76, 10)];
    const dims = [Math.round(bodyL * 1.8), Math.round(bodyW + wingSpan), Math.round(bodyZ + bodyH + headR)];
    return { segs, floating: 'torso', eyePos, dims, assistScale: 0.08 };
}

/** Articulated swimming fish skeleton (6 bodies, 5 motorized joints: midbody, tail_base, tail_fin, pectoral fins). */
function buildFish(cfg) {
    const { mass_kg, len, width, height } = cfg;
    const z0 = height * 0.55;
    const segs = [
        { node: 'torso', parent: null, mass: mass_kg * 0.45, com: [len * 0.18, 0, z0], size: [len * 0.42, width, height], friction: 0.4 },
        {
            node: 'midbody', parent: 'torso', mass: mass_kg * 0.25,
            com: [-len * 0.14, 0, z0],
            size: [len * 0.24, width * 0.78, height * 0.82],
            joint: { name: 'spine_mid', axis: [0, 0, 1], origin: [-len * 0.02, 0, z0], range: [-0.75, 0.75], kp: 16, kv: 1.4, max: 10 },
        },
        {
            node: 'tail_base', parent: 'midbody', mass: mass_kg * 0.12,
            com: [-len * 0.34, 0, z0],
            size: [len * 0.18, width * 0.45, height * 0.5],
            joint: { name: 'spine_tail', axis: [0, 0, 1], origin: [-len * 0.25, 0, z0], range: [-0.9, 0.9], kp: 12, kv: 1.0, max: 8 },
        },
        {
            node: 'tail_fin', parent: 'tail_base', mass: mass_kg * 0.06,
            com: [-len * 0.50, 0, z0],
            size: [len * 0.16, Math.max(10, width * 0.15), height * 1.15],
            joint: { name: 'caudal_fin', axis: [0, 0, 1], origin: [-len * 0.42, 0, z0], range: [-1.1, 1.1], kp: 8, kv: 0.7, max: 5 },
        },
        {
            node: 'fin_l', parent: 'torso', mass: mass_kg * 0.06,
            com: [len * 0.16, width * 0.65, z0 - height * 0.15],
            size: [len * 0.14, width * 0.55, 10],
            joint: { name: 'fin_l', axis: [0, 0, 1], origin: [len * 0.2, width * 0.48, z0 - height * 0.15], range: [-0.8, 0.8], kp: 6, kv: 0.5, max: 4 },
        },
        {
            node: 'fin_r', parent: 'torso', mass: mass_kg * 0.06,
            com: [len * 0.16, -width * 0.65, z0 - height * 0.15],
            size: [len * 0.14, width * 0.55, 10],
            joint: { name: 'fin_r', axis: [0, 0, 1], origin: [len * 0.2, -width * 0.48, z0 - height * 0.15], range: [-0.8, 0.8], kp: 6, kv: 0.5, max: 4 },
        },
    ];
    const eyePos = [round(len * 0.38, 10), 0, round(z0 + height * 0.12, 10)];
    const dims = [Math.round(len), Math.round(width * 2.1), Math.round(height * 1.2)];
    return { segs, floating: 'torso', eyePos, dims, assistScale: 0.15 };
}

/** Shipped articulated animal species library. */
export const ANIMAL_SPECIES = Object.freeze({
    'animal-dog': {
        id: 'animal-dog',
        species: 'dog',
        kind: 'quadruped',
        name: 'Domestic dog (articulated quadruped)',
        description: 'Medium 24 kg domestic dog (Canis lupus familiaris) with 12-segment torque/Hill-muscle skeleton, wagging tail, respiratory/cardiovascular/digestive physiology, and expressive social mind.',
        color: [0.68, 0.49, 0.29],
        accent: [0.22, 0.16, 0.12],
        rig: buildQuadruped({ mass_kg: 24, torsoL: 580, torsoW: 220, torsoH: 220, legUpper: 210, legLower: 210, legR: 34, neckL: 130, neckH: 130, headL: 200, headW: 120, headH: 115, tailL: 260, tailR: 22, kpScale: 1.0, maxTorqueScale: 1.0 }),
        physiology: { base_breath_rate: 22, breath_rate: 22, base_heart_rate: 85, heart_rate: 85, stomach: 0.45, hunger: 0.3 },
        mind: {
            personality: { openness: 0.75, conscientiousness: 0.55, extraversion: 0.85, agreeableness: 0.9, neuroticism: 0.25, expressiveness: 0.9, tempo: 0.65 },
            emotions: { joy: 0.5, warmth: 0.7, curiosity: 0.65, calm: 0.6, stress: 0.08 },
            beliefs: [{ id: 'pack', statement: 'Nearby humans are friendly companions', confidence: 0.85, valence: 0.8 }],
            thoughts: [{ text: 'Sniffing the room and watching for movement', kind: 'observation' }],
        },
    },
    'animal-cat': {
        id: 'animal-cat',
        species: 'cat',
        kind: 'quadruped',
        name: 'Domestic cat (articulated quadruped)',
        description: 'Agile 4.5 kg domestic cat (Felis catus) with 12-segment torque/Hill-muscle skeleton, expressive tail, feline physiology, and curious independent mind.',
        color: [0.32, 0.31, 0.34],
        accent: [0.85, 0.83, 0.80],
        rig: buildQuadruped({ mass_kg: 4.5, torsoL: 380, torsoW: 130, torsoH: 125, legUpper: 125, legLower: 125, legR: 20, neckL: 70, neckH: 70, headL: 105, headW: 85, headH: 80, tailL: 250, tailR: 15, kpScale: 0.28, maxTorqueScale: 0.25 }),
        physiology: { base_breath_rate: 26, breath_rate: 26, base_heart_rate: 140, heart_rate: 140, stomach: 0.5, hunger: 0.25 },
        mind: {
            personality: { openness: 0.8, conscientiousness: 0.4, extraversion: 0.35, agreeableness: 0.45, neuroticism: 0.4, expressiveness: 0.65, tempo: 0.6 },
            emotions: { curiosity: 0.75, calm: 0.7, warmth: 0.3, joy: 0.25, stress: 0.1 },
            beliefs: [{ id: 'territory', statement: 'High warm spots are the safest vantage points', confidence: 0.9, valence: 0.6 }],
            thoughts: [{ text: 'Surveying the territory quietly', kind: 'observation' }],
        },
    },
    'animal-horse': {
        id: 'animal-horse',
        species: 'horse',
        kind: 'quadruped',
        name: 'Horse (articulated quadruped)',
        description: '480 kg horse (Equus caballus) with 12-segment torque/Hill-muscle skeleton, grazing neck, equine respiratory/metabolic physiology, and calm herd mind.',
        color: [0.42, 0.24, 0.14],
        accent: [0.12, 0.08, 0.06],
        rig: buildQuadruped({ mass_kg: 480, torsoL: 1450, torsoW: 540, torsoH: 560, legUpper: 520, legLower: 520, legR: 62, neckL: 580, neckH: 480, headL: 540, headW: 220, headH: 240, tailL: 680, tailR: 45, kpScale: 14.0, maxTorqueScale: 12.0 }),
        physiology: { base_breath_rate: 12, breath_rate: 12, base_heart_rate: 36, heart_rate: 36, stomach: 0.55, hunger: 0.3 },
        mind: {
            personality: { openness: 0.45, conscientiousness: 0.6, extraversion: 0.5, agreeableness: 0.65, neuroticism: 0.45, expressiveness: 0.55, tempo: 0.45 },
            emotions: { calm: 0.75, curiosity: 0.35, warmth: 0.4, stress: 0.12 },
            beliefs: [{ id: 'open-ground', statement: 'Open ground with clear sightlines is safe', confidence: 0.88, valence: 0.5 }],
            thoughts: [{ text: 'Listening to the surroundings while resting', kind: 'observation' }],
        },
    },
    'animal-deer': {
        id: 'animal-deer',
        species: 'deer',
        kind: 'quadruped',
        name: 'Deer (articulated quadruped)',
        description: '65 kg white-tailed deer (Odocoileus) with 12-segment slender torque/Hill-muscle skeleton, alert neck, ruminant physiology, and vigilant mind.',
        color: [0.58, 0.43, 0.28],
        accent: [0.92, 0.90, 0.86],
        rig: buildQuadruped({ mass_kg: 65, torsoL: 920, torsoW: 300, torsoH: 320, legUpper: 390, legLower: 390, legR: 34, neckL: 340, neckH: 320, headL: 280, headW: 135, headH: 145, tailL: 220, tailR: 28, kpScale: 2.6, maxTorqueScale: 2.5 }),
        physiology: { base_breath_rate: 16, breath_rate: 16, base_heart_rate: 55, heart_rate: 55, stomach: 0.45, hunger: 0.35 },
        mind: {
            personality: { openness: 0.5, conscientiousness: 0.5, extraversion: 0.3, agreeableness: 0.55, neuroticism: 0.72, expressiveness: 0.7, tempo: 0.7 },
            emotions: { calm: 0.5, curiosity: 0.55, fear: 0.2, stress: 0.25 },
            beliefs: [{ id: 'vigilance', statement: 'Sudden loud motion means flee immediately', confidence: 0.92, valence: -0.5 }],
            thoughts: [{ text: 'Scanning the treeline with ears forward', kind: 'observation' }],
        },
    },
    'animal-bird': {
        id: 'animal-bird',
        species: 'bird',
        kind: 'bird',
        name: 'Songbird / Crow (articulated avian)',
        description: '0.45 kg articulated bird (Corvus) with 8-segment wing/leg/neck skeleton, high-rate avian physiology, and alert inquisitive mind.',
        color: [0.16, 0.18, 0.22],
        accent: [0.28, 0.25, 0.20],
        rig: buildBird({ mass_kg: 0.45, bodyL: 190, bodyW: 95, bodyH: 95, legH: 110, wingSpan: 520, wingChord: 130, headR: 34 }),
        physiology: { base_breath_rate: 40, breath_rate: 40, base_heart_rate: 280, heart_rate: 280, stomach: 0.5, hunger: 0.35 },
        mind: {
            personality: { openness: 0.9, conscientiousness: 0.5, extraversion: 0.65, agreeableness: 0.45, neuroticism: 0.55, expressiveness: 0.85, tempo: 0.9 },
            emotions: { curiosity: 0.85, arousal: 0.45, calm: 0.45, stress: 0.18 },
            beliefs: [{ id: 'shiny', statement: 'Novel objects are worth inspecting from a safe perch', confidence: 0.82, valence: 0.6 }],
            thoughts: [{ text: 'Tilting head to inspect nearby objects', kind: 'observation' }],
        },
    },
    'animal-fish': {
        id: 'animal-fish',
        species: 'fish',
        kind: 'fish',
        name: 'Fish (articulated aquatic swimmer)',
        description: '1.2 kg articulated fish (Salmo) with 6-segment undulatory body and pectoral fins, gill respiration physiology, and schooling mind.',
        color: [0.36, 0.58, 0.72],
        accent: [0.82, 0.86, 0.88],
        rig: buildFish({ mass_kg: 1.2, len: 460, width: 85, height: 120 }),
        physiology: { base_breath_rate: 45, breath_rate: 45, base_heart_rate: 60, heart_rate: 60, stomach: 0.5, hunger: 0.3 },
        mind: {
            personality: { openness: 0.4, conscientiousness: 0.5, extraversion: 0.6, agreeableness: 0.7, neuroticism: 0.5, expressiveness: 0.5, tempo: 0.65 },
            emotions: { calm: 0.65, curiosity: 0.4, arousal: 0.3, stress: 0.1 },
            beliefs: [{ id: 'school', statement: 'Stay aligned with the current and the school', confidence: 0.85, valence: 0.4 }],
            thoughts: [{ text: 'Gliding smoothly with steady caudal strokes', kind: 'observation' }],
        },
    },
});

export const ANIMAL_IDS = Object.freeze(Object.keys(ANIMAL_SPECIES));

/**
 * Build a complete, validated `<device>` definition object for any species in `ANIMAL_SPECIES`.
 * Ready to be written as `definition.tsx` or passed directly in `devices` to `SimEngine`.
 */
export function animalDefinition(speciesId, overrides = {}) {
    const sp = ANIMAL_SPECIES[speciesId];
    if (!sp)
        throw Error(`unknown animal species ${speciesId} (available: ${ANIMAL_IDS.join(', ')})`);
    const { segs, floating, eyePos, dims, assistScale } = sp.rig;
    const links = segs.map(s => ({
        node: s.node,
        ...(s.parent ? { parent: s.parent } : {}),
        ...(s.joint ? {
            joint: {
                channel: 'joints',
                name: s.joint.name,
                type: 'revolute',
                axis: s.joint.axis,
                origin_mm: s.joint.origin.map(v => round(v, 10)),
                home: 0,
                units: 'rad',
            },
        } : {}),
    }));

    const jointMeta = segs.filter(s => s.joint).map(s => ({
        name: s.joint.name,
        min: s.joint.range[0],
        max: s.joint.range[1],
        home: 0,
    }));

    const dynJoints = Object.fromEntries(segs.filter(s => s.joint).map(s => [s.joint.name, {
        range_rad: s.joint.range,
        kp: round(s.joint.kp, 100),
        kv: round(s.joint.kv, 100),
        max_torque_nm: round(s.joint.max, 100),
        max_velocity_rad_s: 10,
        armature: 0.005,
        damping: 0,
        friction: 0,
    }]));

    const dynBodies = segs.map(s => ({
        node: s.node,
        mass_kg: round(s.mass, 1000),
        com_mm: s.com.map(v => round(v, 10)),
        hulls_mm: boxHullMm(s.com, s.size),
        friction: s.friction ?? 0.7,
    }));

    return {
        name: sp.name,
        fidelity: 'concept',
        status: 'concept',
        verified: 'none',
        interface: `a simulated ${sp.species}: torque/Hill-muscle articulated skeleton with device-brought animal behavior, respiratory/metabolic/digestive physiology, and emotional mind; never real hardware`,
        notes: sp.description,
        model: { file: 'model.3d.tsx' },
        dimensions_mm: dims,
        links,
        behavior: { kind: 'animal', species: sp.species, mode: sp.kind === 'fish' ? 'swim' : 'idle', hz: 10 },
        physiology: { ...sp.physiology },
        mind: structuredClone(sp.mind),
        muscles: true,
        channels: [
            {
                id: 'joints',
                dir: 'duplex',
                medium: 'records',
                format: 'sim-command',
                units: 'rad',
                joints: jointMeta,
                dynamics: {
                    floating,
                    angular_damping: 0.8,
                    joints: dynJoints,
                    bodies: dynBodies,
                    assist: {
                        node: floating,
                        upright: { stiffness: round(1400 * assistScale, 10), damping: round(140 * assistScale, 10), max_nm: round(320 * assistScale, 10) },
                        heading: { stiffness: round(280 * assistScale, 10), damping: round(45 * assistScale, 10), max_nm: round(110 * assistScale, 10) },
                    },
                },
            },
            {
                id: 'goal',
                dir: 'in',
                medium: 'records',
                format: 'sim-command',
                notes: `what the ${sp.species} does next: { mode: idle | trot | graze | flap | swim | rest, target? }`,
            },
            {
                id: 'camera',
                dir: 'out',
                medium: 'video',
                format: 'rgb8',
                sensor: `the ${sp.species}'s eyes`,
                mount: { node: sp.rig.segs.some(s => s.node === 'head') ? 'head' : floating, position_mm: eyePos, pitch_rad: 0 },
                view: { width: 1280, height: 720, hz: 30, fov_deg: 75 },
            },
        ],
        ...overrides,
    };
}

/** Generate a clean, valid CommandAGI `.3d.tsx` procedural geometry file for any animal in `ANIMAL_SPECIES`. */
export function animalModelSource(speciesId) {
    const sp = ANIMAL_SPECIES[speciesId];
    if (!sp)
        throw Error(`unknown animal species ${speciesId}`);
    const [r, g, b] = sp.color.map(x => Math.round(x * 255));
    const [ar, ag, ab] = sp.accent.map(x => Math.round(x * 255));
    const hex = (x, y, z) => `#${[x, y, z].map(v => v.toString(16).padStart(2, '0')).join('')}`;
    const mainHex = hex(r, g, b), accentHex = hex(ar, ag, ab);

    const bodies = sp.rig.segs.map(s => {
        const [cx, cy, cz] = s.com.map(v => round(v, 10));
        const [lx, ly, lz] = s.size.map(v => round(v, 10));
        const col = (s.node === 'tail' || s.node === 'head' || s.node.startsWith('shin') || s.node.startsWith('fin')) ? accentHex : mainHex;
        return `    <body id="${s.node}" name="${s.node}" color="${col}">
      <box size={[${lx}, ${ly}, ${lz}]} center={[${cx}, ${cy}, ${cz}]} />
    </body>`;
    }).join('\n');

    return `// ${sp.id}: procedural articulated 3D geometry for ${sp.name} (millimetres, Z up, +X forward).
export default () => (
  <document name="${sp.name}" units="mm">
${bodies}
  </document>
);
`;
}

// ── Animal Control Policy (`kind: 'animal'` in sim-policies.js) ───────────────────────────────────────────────────────

const ANIMAL_MODES = Object.freeze(['idle', 'trot', 'graze', 'flap', 'swim', 'rest']);
const SPECIES_NAMES = Object.freeze(['dog', 'cat', 'horse', 'deer', 'bird', 'fish']);

export function animalProblems(p, { units }) {
    const out = [];
    for (const k of Object.keys(p))
        if (!['id', 'kind', 'hz', 'lookahead', 'unit', 'species', 'mode', 'speed', 'follow'].includes(k))
            out.push(`policy ${p.id}: unknown field ${k}`);
    if (!units.has(p.unit))
        out.push(`policy ${p.id}: unit ${p.unit} is no robot of bodies of this scene`);
    if (p.species !== undefined && !SPECIES_NAMES.includes(p.species))
        out.push(`policy ${p.id}: species must be one of ${SPECIES_NAMES.join(', ')}`);
    if (p.mode !== undefined && !ANIMAL_MODES.includes(p.mode))
        out.push(`policy ${p.id}: mode must be one of ${ANIMAL_MODES.join(', ')}`);
    if (p.speed !== undefined && !(finite(p.speed) && p.speed >= 0 && p.speed <= 10))
        out.push(`policy ${p.id}: speed must be 0 to 10`);
    return out;
}

/**
 * Pure deterministic animal controller (`kind: 'animal'`):
 * reads live `physiology` & `mind` sensors and emits torque/Hill-muscle `motors` targets for
 * breathing, emotional tail wagging, head curiosity/grazing, quadruped trotting, bird wing flapping,
 * and fish undulatory swimming.
 */
export function animalPolicy(spec, ctx) {
    const U = spec.unit;
    const species = spec.species ?? 'dog';
    const baseMode = spec.mode ?? (species === 'fish' ? 'swim' : 'idle');
    const cMap = new Map();
    for (const c of ctx.scene.constraints ?? [])
        cMap.set(c.id, c);
    const J = name => bodyId(U, name);
    const has = name => cMap.has(J(name));
    const clampJ = (name, v) => {
        const lim = cMap.get(J(name))?.limits;
        return round(lim ? clamp(v, lim[0], lim[1]) : v, 1e4);
    };

    const S = { t: 0, mode: baseMode };

    return {
        state: S,
        act({ t, sensors = [] }) {
            S.t = t;
            const phys = sensors.find(r => r.robot === U && r.channel === 'physiology')?.values ?? null;
            const mind = sensors.find(r => r.robot === U && r.channel === 'mind')?.values ?? null;
            const e = mind?.emotions ?? {};
            const p = mind?.personality ?? {};
            const breathPhase = phys?.breath_phase ?? (t * 2 * Math.PI * 20 / 60);
            const breathDepth = phys?.breath_depth ?? 0.4;
            const energy = phys?.energy ?? 0.8;
            const hunger = phys?.hunger ?? 0.25;
            const arousal = phys?.arousal ?? 0.25;
            const joy = e.joy ?? 0.25;
            const warmth = e.warmth ?? 0.3;
            const fear = e.fear ?? 0;
            const curiosity = e.curiosity ?? 0.4;
            const tempo = 0.75 + 0.5 * (p.tempo ?? 0.5);

            const mode = baseMode;
            const set = {};
            const put = (name, v) => { if (has(name)) set[J(name)] = { target: clampJ(name, v) }; };
            const inhale = 0.5 - 0.5 * Math.cos(breathPhase);

            if (species === 'fish') {
                const freq = (1.6 + 2.2 * arousal + 0.8 * (spec.speed ?? 0.5)) * tempo;
                const amp = (0.22 + 0.25 * arousal) * (0.5 + 0.5 * energy);
                const w = 2 * Math.PI * freq * t;
                put('spine_mid', amp * 0.65 * Math.sin(w));
                put('spine_tail', amp * 1.0 * Math.sin(w - 0.9));
                put('caudal_fin', amp * 1.3 * Math.sin(w - 1.7));
                put('fin_l', 0.25 * Math.sin(w * 0.5) + 0.08 * inhale);
                put('fin_r', -0.25 * Math.sin(w * 0.5) - 0.08 * inhale);
            }
            else if (species === 'bird') {
                const headScan = (0.35 + 0.45 * curiosity) * Math.sin(t * 1.7 * tempo) * Math.cos(t * 0.63);
                const bob = 0.08 * breathDepth * inhale + 0.12 * Math.sin(t * 2.8);
                put('neck_pitch', bob);
                put('head_yaw', headScan);
                put('tail_pitch', -0.1 * bob);
                const flapAmp = mode === 'flap' ? 0.95 : (0.06 + 0.22 * arousal + 0.15 * fear);
                const flapFreq = mode === 'flap' ? 4.5 : 1.4;
                const flap = mode === 'flap' ? flapAmp * Math.sin(2 * Math.PI * flapFreq * t) : -0.35 + flapAmp * (0.5 + 0.5 * Math.sin(2 * Math.PI * flapFreq * t));
                put('wing_l', flap);
                put('wing_r', flap);
                put('hip_l', 0.05 * inhale);
                put('hip_r', 0.05 * inhale);
            }
            else {
                // Quadruped (dog, cat, horse, deer)
                const graze = mode === 'graze' || (hunger > 0.68 && mode === 'idle');
                const neckBase = graze ? 0.58 : (fear > 0.4 ? -0.28 : -0.05);
                put('neck_pitch', neckBase + 0.06 * breathDepth * inhale);
                put('head_yaw', (0.25 + 0.45 * curiosity) * Math.sin(t * 0.95 * tempo));

                // Tail wag scaled by joy + warmth; frozen/still on fear
                const wagAmp = clamp((0.25 + 0.75 * joy + 0.45 * warmth) * (1 - 0.8 * fear), 0.05, 1.0);
                const wagFreq = (species === 'dog' ? 2.8 : 1.1) * (0.8 + 0.6 * joy + 0.4 * arousal);
                put('tail_yaw', wagAmp * Math.sin(2 * Math.PI * wagFreq * t));

                if (mode === 'trot') {
                    // Diagonal trot: FL + RR in phase, FR + RL half-cycle shifted
                    const freq = (1.5 + 0.8 * (spec.speed ?? 0.6)) * tempo * (0.65 + 0.35 * energy);
                    const stride = 0.35 * (0.6 + 0.4 * energy);
                    for (const [tag, ph] of [['fl', 0], ['fr', Math.PI], ['rl', Math.PI], ['rr', 0]]) {
                        const a = 2 * Math.PI * freq * t + ph;
                        put(`hip_${tag}`, stride * Math.sin(a));
                        put(`knee_${tag}`, Math.max(0, 0.45 * Math.cos(a)));
                    }
                }
                else {
                    // Living standing micro-sway & weight shift
                    const sway = 0.025 * Math.sin(t * 0.9);
                    for (const tag of ['fl', 'fr', 'rl', 'rr']) {
                        put(`hip_${tag}`, sway + 0.015 * breathDepth * inhale);
                        put(`knee_${tag}`, -0.03 * sway);
                    }
                }
            }

            const commands = Object.keys(set).length ? [{ verb: 'motors', set }] : [];
            return { commands, predict: {}, phase: `${species}: ${mode}` };
        },
        save: () => ({ ...S }),
        load(saved) { Object.assign(S, saved); },
    };
}
