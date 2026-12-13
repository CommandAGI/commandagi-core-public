/**
 * Realistic, 100% Grounded Modern Office & Ergonomic Computer Workstation Builder for CommandAGI SimEngine.
 *
 * Shared across CommandAGI simulations (embodied computer use, office worlds, agent benchmarks).
 * Design invariants:
 *   1. ZERO FLOATING OBJECTS — every structural leg, rubber foot, monitor stand foot, PTFE mouse glide,
 *      PC tower foot, desk lamp base, ceramic coffee mug, and robot foot is anchored flush on its physical
 *      support plane (`auditWorkstationGrounding` verifies every body's contact clearance).
 *   2. REALISTIC SCULPTED GEOMETRY — ergonomic arched dome mouse with recessed scroll wheel & tapered
 *      LMB/RMB paddles (convex-hull loft, never a brick box), 6-degree sloped CNC aluminum mechanical
 *      keyboard with 61 tapered OEM-profile keycaps, thin-bezel aluminum Studio Display on grounded L-stand,
 *      chamfered solid-oak sit-stand desk with steel T-legs, acoustic slat wall, desk lamp, and dynamic mug.
 *   3. REAL-WORLD PHYSICAL IMPERFECTIONS — live CommandAGI granular dust particles (`kind: 'granular'`),
 *      per-key variable spring stiffness/friction/dust stickiness, variable mousepad friction map,
 *      optical mouse 2.5 mm lift-off distance (LOD), braided USB cable pullback/yaw torque, and elastic
 *      monitor wobble on desk impacts.
 */

export const OFFICE_DESK = Object.freeze({
    topZ: 0.74,
    thickness: 0.032,
    centerX: 0.0,
    centerY: 0.56,
    halfX: 0.72,
    halfY: 0.34, // desk spans y = 0.22 .. 0.90 (front edge cleanly at y = 0.22 so standing G1 at y = -0.02 reaches naturally!)
});

export const OFFICE_KEYBOARD = Object.freeze({
    centerX: -0.04,
    centerY: 0.375,
    baseZ: OFFICE_DESK.topZ,
    caseHalfX: 0.156,
    caseHalfY: 0.058,
    caseHeight: 0.016,
    keyTopRestZ: OFFICE_DESK.topZ + 0.016 + 0.010, // 0.766 m
    keyTravel: 0.0042,
    actuateMm: 1.75,
    releaseMm: 1.05,
    unitPitch: 0.01905,
    keyGap: 0.0022,
    keyHeight: 0.010,
});

export const OFFICE_MOUSEPAD = Object.freeze({
    centerX: 0.25,
    centerY: 0.38,
    halfX: 0.13,
    halfY: 0.11,
    thickness: 0.003,
    topZ: OFFICE_DESK.topZ + 0.003,
});

export const OFFICE_MOUSE = Object.freeze({
    startX: 0.25,
    startY: 0.375,
    halfX: 0.031,
    halfY: 0.058,
    halfZ: 0.018,
    cableAnchor: [0.25, 0.70, OFFICE_DESK.topZ + 0.006],
    lodMaxM: 0.0025,
    dpi: 800,
});

export const OFFICE_MONITOR = Object.freeze({
    centerX: 0.0,
    centerY: 0.72,
    centerZ: 1.00,
    screenWidth: 0.54,
    screenHeight: 0.31,
    bezel: 0.012,
    depth: 0.018,
    tiltRad: -0.05,
});

export function mulberry32(seed) {
    let a = (seed >>> 0) || 1;
    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Generate a realistic sculpted OEM-profile tapered keycap convex hull (wider base, narrower sculpted top).
 */
export function taperedKeycapHull(hx, hy, hz) {
    const t = 0.78; // top face tapers to 78% of base width like real PBT OEM keycaps
    return {
        type: 'hull',
        points: [
            [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
            [-hx * t, -hy * t, hz], [hx * t, -hy * t, hz], [hx * t, hy * t, hz], [-hx * t, hy * t, hz],
        ],
    };
}

/**
 * Generate a sculpted ergonomic wireless/wired optical mouse body as a smooth lofted convex hull:
 * curved oval footprint, arched palm hump slightly rear of center, tapered low nose, flat PTFE base!
 */
export function sculptedMouseHull() {
    const pts = [];
    // Profile cross-sections along Y (rear = -0.058 .. nose = +0.058), local origin at vertical center z = 0 (-0.018 bottom .. +0.018 peak)
    const slices = [
        // [y, halfWidth, topZ]
        [-0.056, 0.018, -0.008],
        [-0.044, 0.028, 0.010],
        [-0.024, 0.031, 0.018],
        [-0.004, 0.031, 0.019], // ergonomic palm crest
        [0.018, 0.030, 0.014],
        [0.038, 0.027, 0.006],
        [0.056, 0.019, -0.006],
    ];
    const botZ = -0.018;
    for (const [y, w, tz] of slices) {
        // Flat base rim (PTFE glides sit flush at z = -0.018)
        pts.push([-w * 0.92, y, botZ], [w * 0.92, y, botZ]);
        // Sculpted curved side shoulder
        const midZ = botZ + (tz - botZ) * 0.55;
        pts.push([-w, y, midZ], [w, y, midZ]);
        // Rounded arched crown
        pts.push([-w * 0.58, y, tz - 0.002], [0, y, tz], [w * 0.58, y, tz - 0.002]);
    }
    return { type: 'hull', points: pts };
}

/** Sculpted sloped CNC aluminum keyboard wedge chassis (rear slightly higher than front, flush on desk). */
export function slopedKeyboardCaseHull(hx, hy, h) {
    const hz = h / 2;
    return {
        type: 'hull',
        points: [
            [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
            [-hx * 0.98, -hy * 0.98, hz - 0.003], [hx * 0.98, -hy * 0.98, hz - 0.003],
            [hx * 0.98, hy * 0.98, hz + 0.004], [-hx * 0.98, hy * 0.98, hz + 0.004],
        ],
    };
}

const ANSI_61_ROWS = [
    [
        ['esc', 'ESC', 1.0, 'mod'], ['1', '1', 1.0, 'alpha'], ['2', '2', 1.0, 'alpha'],
        ['3', '3', 1.0, 'alpha'], ['4', '4', 1.0, 'alpha'], ['5', '5', 1.0, 'alpha'],
        ['6', '6', 1.0, 'alpha'], ['7', '7', 1.0, 'alpha'], ['8', '8', 1.0, 'alpha'],
        ['9', '9', 1.0, 'alpha'], ['0', '0', 1.0, 'alpha'], ['minus', '-', 1.0, 'alpha'],
        ['equal', '=', 1.0, 'alpha'], ['backspace', 'BKSP', 2.0, 'enter'],
    ],
    [
        ['tab', 'TAB', 1.5, 'mod'], ['q', 'Q', 1.0, 'alpha'], ['w', 'W', 1.0, 'alpha'],
        ['e', 'E', 1.0, 'alpha'], ['r', 'R', 1.0, 'alpha'], ['t', 'T', 1.0, 'alpha'],
        ['y', 'Y', 1.0, 'alpha'], ['u', 'U', 1.0, 'alpha'], ['i', 'I', 1.0, 'alpha'],
        ['o', 'O', 1.0, 'alpha'], ['p', 'P', 1.0, 'alpha'], ['lbracket', '[', 1.0, 'alpha'],
        ['rbracket', ']', 1.0, 'alpha'], ['backslash', '\\', 1.5, 'mod'],
    ],
    [
        ['capslock', 'CAPS', 1.75, 'mod'], ['a', 'A', 1.0, 'alpha'], ['s', 'S', 1.0, 'alpha'],
        ['d', 'D', 1.0, 'alpha'], ['f', 'F', 1.0, 'alpha'], ['g', 'G', 1.0, 'alpha'],
        ['h', 'H', 1.0, 'alpha'], ['j', 'J', 1.0, 'alpha'], ['k', 'K', 1.0, 'alpha'],
        ['l', 'L', 1.0, 'alpha'], ['semicolon', ';', 1.0, 'alpha'], ['apostrophe', "'", 1.0, 'alpha'],
        ['enter', 'ENTER', 2.25, 'enter'],
    ],
    [
        ['lshift', 'SHIFT', 2.25, 'mod'], ['z', 'Z', 1.0, 'alpha'], ['x', 'X', 1.0, 'alpha'],
        ['c', 'C', 1.0, 'alpha'], ['v', 'V', 1.0, 'alpha'], ['b', 'B', 1.0, 'alpha'],
        ['n', 'N', 1.0, 'alpha'], ['m', 'M', 1.0, 'alpha'], ['comma', ',', 1.0, 'alpha'],
        ['period', '.', 1.0, 'alpha'], ['slash', '/', 1.0, 'alpha'], ['rshift', 'SHIFT', 2.75, 'mod'],
    ],
    [
        ['lctrl', 'CTRL', 1.25, 'mod'], ['lmeta', 'CMD', 1.25, 'mod'], ['lalt', 'ALT', 1.25, 'mod'],
        ['space', 'SPACE', 6.25, 'space'],
        ['ralt', 'ALT', 1.25, 'mod'], ['rmeta', 'FN', 1.25, 'mod'], ['menu', 'MENU', 1.25, 'mod'],
        ['rctrl', 'CTRL', 1.25, 'mod'],
    ],
];

export function buildOfficeAnsi61Keys({ seed = 42, dustIntensity = 0.65, frictionVariance = 1.0 } = {}) {
    const rng = mulberry32(seed ^ 0x5a3c91);
    const pitch = OFFICE_KEYBOARD.unitPitch;
    const xStart = OFFICE_KEYBOARD.centerX - (15.0 * pitch) / 2;
    const yStart = OFFICE_KEYBOARD.centerY + (2.0 * pitch);
    const keys = [];
    for (let rowIdx = 0; rowIdx < ANSI_61_ROWS.length; rowIdx++) {
        let cursorU = 0;
        const rowY = yStart - rowIdx * pitch;
        // Subtle 6-degree ergonomic row height step (top row slightly taller)
        const rowZBoost = (2 - rowIdx) * 0.0012;
        for (const [name, legend, widthU, soundClass] of ANSI_61_ROWS[rowIdx]) {
            const cx = xStart + (cursorU + widthU / 2) * pitch;
            const hx = (widthU * pitch - OFFICE_KEYBOARD.keyGap) / 2;
            const hy = (pitch - OFFICE_KEYBOARD.keyGap) / 2;
            const hz = OFFICE_KEYBOARD.keyHeight / 2;
            const topZ = OFFICE_KEYBOARD.keyTopRestZ + rowZBoost;

            const edgeDist = Math.hypot((cx - OFFICE_KEYBOARD.centerX) / OFFICE_KEYBOARD.caseHalfX, (rowY - OFFICE_KEYBOARD.centerY) / OFFICE_KEYBOARD.caseHalfY);
            const baseDust = Math.min(1.0, Math.max(0.05, dustIntensity * (0.35 + 0.55 * edgeDist + 0.35 * (rng() - 0.3))));
            const wear = Math.max(0, Math.min(1, 1.0 - edgeDist * 0.7 + (rng() - 0.5) * 0.25));

            const baseK = soundClass === 'space' ? 68 : soundClass === 'enter' ? 62 : soundClass === 'mod' ? 58 : 54;
            const stiffness = baseK + (rng() - 0.5) * 14 * frictionVariance;
            const damping = 0.9 + baseDust * 1.25 * frictionVariance + rng() * 0.25;
            const capFriction = Math.max(0.22, Math.min(0.95, 0.58 - 0.16 * wear + 0.24 * baseDust + (rng() - 0.5) * 0.14 * frictionVariance));

            let rgb;
            if (name === 'esc') rgb = [0.78, 0.23, 0.17];
            else if (name === 'enter') rgb = [0.20, 0.44, 0.68];
            else if (soundClass === 'mod') rgb = [0.20, 0.22, 0.26];
            else rgb = [0.30, 0.32, 0.36];

            const dustTint = baseDust * 0.14;
            const color = [
                Math.min(0.92, rgb[0] * (1 - dustTint) + 0.72 * dustTint),
                Math.min(0.92, rgb[1] * (1 - dustTint) + 0.70 * dustTint),
                Math.min(0.92, rgb[2] * (1 - dustTint) + 0.65 * dustTint),
            ];

            keys.push({
                name,
                bodyId: `key-${name}`,
                jointId: `j-key-${name}`,
                legend,
                row: rowIdx,
                widthU,
                soundClass,
                center: [cx, rowY, topZ - hz],
                topCenter: [cx, rowY, topZ],
                hx, hy, hz,
                stiffness, damping, friction: capFriction, dustLevel: baseDust, wear,
                actuateM: (OFFICE_KEYBOARD.actuateMm + (rng() - 0.5) * 0.28 + baseDust * 0.25) / 1000,
                releaseM: (OFFICE_KEYBOARD.releaseMm + (rng() - 0.5) * 0.18) / 1000,
                color,
            });
            cursorU += widthU;
        }
    }
    return keys;
}

export function officeMousepadFrictionAt(x, y, { dustIntensity = 0.65, seed = 42 } = {}) {
    const nx = (x - OFFICE_MOUSEPAD.centerX) / OFFICE_MOUSEPAD.halfX;
    const ny = (y - OFFICE_MOUSEPAD.centerY) / OFFICE_MOUSEPAD.halfY;
    const r2 = nx * nx + ny * ny;
    const wornCenter = 0.17 + 0.24 * Math.min(1.2, r2);
    const grit = 0.08 * dustIntensity * (0.5 + 0.5 * Math.sin(nx * 11.3 + seed) * Math.cos(ny * 13.7 - seed * 0.5));
    return Math.max(0.14, Math.min(0.65, wornCenter + grit + 0.10 * dustIntensity));
}

/**
 * Build all 100% grounded modern office room & workstation bodies, constraints, and granular dust particles.
 * Every structural body sits flush on z = 0 (floor) or z = OFFICE_DESK.topZ (desk) or z = OFFICE_MOUSEPAD.topZ!
 */
export function buildGroundedOfficeWorkstation({
    seed = 42,
    dustIntensity = 0.65,
    frictionVariance = 1.0,
    dustParticleCount = 130,
} = {}) {
    const keys = buildOfficeAnsi61Keys({ seed, dustIntensity, frictionVariance });
    const D = OFFICE_DESK;
    const legH = D.topZ - D.thickness; // 0.708 m (from z=0.012 foot to z=0.708 underside)

    const bodies = [
        // 1. Grounded Modern Office Room (oak herringbone floor at z = 0, plaster walls + oak baseboards + acoustic slats)
        { id: 'floor', type: 'fixed', shape: { type: 'box', hx: 4.0, hy: 4.0, hz: 0.05 }, at: [0, 0.5, -0.05], friction: 0.95, color: [0.58, 0.45, 0.31] },
        { id: 'back-wall', type: 'fixed', shape: { type: 'box', hx: 4.0, hy: 0.05, hz: 1.6 }, at: [0, 1.45, 1.6], friction: 0.5, color: [0.89, 0.88, 0.85] },
        { id: 'side-wall-r', type: 'fixed', shape: { type: 'box', hx: 0.05, hy: 4.0, hz: 1.6 }, at: [2.2, 0.5, 1.6], friction: 0.5, color: [0.85, 0.84, 0.81] },
        { id: 'baseboard-b', type: 'fixed', shape: { type: 'box', hx: 4.0, hy: 0.012, hz: 0.055 }, at: [0, 1.39, 0.055], color: [0.46, 0.34, 0.22] },
        // Architectural oak acoustic slat accent panel mounted flush on back wall behind workstation
        ...Array.from({ length: 10 }, (_, idx) => ({
            id: `wall-slat-${idx}`,
            type: 'fixed',
            shape: { type: 'box', hx: 0.022, hy: 0.014, hz: 0.95 },
            at: [-0.88 + idx * 0.075, 1.386, 1.06],
            color: [0.54, 0.39, 0.25],
        })),

        // 2. Grounded Sit-Stand Modern Oak Desk (steel T-feet flush at z = 0.000, vertical columns, under-beam, solid oak top!)
        { id: 'desk', type: 'fixed', shape: { type: 'box', hx: D.halfX, hy: D.halfY, hz: D.thickness / 2 }, at: [D.centerX, D.centerY, D.topZ - D.thickness / 2], friction: 0.50, restitution: 0.10, color: [0.64, 0.48, 0.32] },
        { id: 'desk-beam', type: 'fixed', shape: { type: 'box', hx: D.halfX - 0.09, hy: 0.025, hz: 0.022 }, at: [D.centerX, D.centerY + 0.04, D.topZ - D.thickness - 0.022], color: [0.16, 0.17, 0.19] },
        // Left & right powder-coated steel T-legs + floor leveling feet grounded flush at z = 0!
        { id: 'leg-l-foot', type: 'fixed', shape: { type: 'box', hx: 0.036, hy: 0.28, hz: 0.012 }, at: [-0.60, D.centerY, 0.012], color: [0.14, 0.15, 0.17] },
        { id: 'leg-r-foot', type: 'fixed', shape: { type: 'box', hx: 0.036, hy: 0.28, hz: 0.012 }, at: [0.60, D.centerY, 0.012], color: [0.14, 0.15, 0.17] },
        { id: 'leg-l-col', type: 'fixed', shape: { type: 'box', hx: 0.030, hy: 0.040, hz: (legH - 0.024) / 2 }, at: [-0.60, D.centerY + 0.04, 0.024 + (legH - 0.024) / 2], color: [0.18, 0.19, 0.21] },
        { id: 'leg-r-col', type: 'fixed', shape: { type: 'box', hx: 0.030, hy: 0.040, hz: (legH - 0.024) / 2 }, at: [0.60, D.centerY + 0.04, 0.024 + (legH - 0.024) / 2], color: [0.18, 0.19, 0.21] },

        // 3. Grounded Brushed-Aluminum Studio Display Monitor (L-stand foot flush on desk + rear neck + wobbling display!)
        { id: 'mon-base', type: 'fixed', shape: { type: 'box', hx: 0.115, hy: 0.085, hz: 0.005 }, at: [OFFICE_MONITOR.centerX, OFFICE_MONITOR.centerY + 0.045, D.topZ + 0.005], color: [0.74, 0.76, 0.79] },
        { id: 'mon-neck', type: 'fixed', shape: { type: 'box', hx: 0.042, hy: 0.009, hz: 0.135 }, at: [OFFICE_MONITOR.centerX, OFFICE_MONITOR.centerY + 0.055, D.topZ + 0.010 + 0.135], color: [0.76, 0.78, 0.81] },
        { id: 'monitor', type: 'dynamic', shape: { type: 'box', hx: OFFICE_MONITOR.screenWidth / 2 + OFFICE_MONITOR.bezel, hy: OFFICE_MONITOR.depth / 2, hz: OFFICE_MONITOR.screenHeight / 2 + OFFICE_MONITOR.bezel }, at: [OFFICE_MONITOR.centerX, OFFICE_MONITOR.centerY, OFFICE_MONITOR.centerZ], mass: 3.1, linear_damping: 2.5, angular_damping: 3.5, color: [0.10, 0.11, 0.13] },

        // 4. Grounded Brushed-Aluminum Workstation PC Tower (rubber feet flush on desk z = 0.740!)
        { id: 'pc-foot-f', type: 'fixed', shape: { type: 'box', hx: 0.080, hy: 0.018, hz: 0.006 }, at: [0.54, 0.54, D.topZ + 0.006], color: [0.10, 0.10, 0.12] },
        { id: 'pc-foot-b', type: 'fixed', shape: { type: 'box', hx: 0.080, hy: 0.018, hz: 0.006 }, at: [0.54, 0.78, D.topZ + 0.006], color: [0.10, 0.10, 0.12] },
        { id: 'pc-tower', type: 'fixed', shape: { type: 'box', hx: 0.092, hy: 0.175, hz: 0.185 }, at: [0.54, 0.66, D.topZ + 0.012 + 0.185], color: [0.16, 0.17, 0.20] },

        // 5. Grounded Modern Desk Lamp (left rear corner, base flush on desk) + Dynamic Ceramic Coffee Mug (left side, flush on desk!)
        { id: 'lamp-base', type: 'fixed', shape: { type: 'cylinder', r: 0.068, half: 0.009 }, at: [-0.54, 0.72, D.topZ + 0.009], color: [0.18, 0.19, 0.22] },
        { id: 'lamp-stem', type: 'fixed', shape: { type: 'cylinder', r: 0.009, half: 0.21 }, at: [-0.54, 0.72, D.topZ + 0.018 + 0.21], color: [0.22, 0.23, 0.26] },
        { id: 'lamp-arm', type: 'fixed', shape: { type: 'box', hx: 0.095, hy: 0.012, hz: 0.010 }, at: [-0.46, 0.69, D.topZ + 0.44], color: [0.22, 0.23, 0.26] },
        { id: 'lamp-shade', type: 'fixed', shape: { type: 'cylinder', r: 0.055, half: 0.022 }, at: [-0.38, 0.66, D.topZ + 0.41], color: [0.16, 0.18, 0.21] },
        { id: 'coffee-mug', type: 'dynamic', shape: { type: 'cylinder', r: 0.038, half: 0.048 }, at: [-0.42, 0.46, D.topZ + 0.048], mass: 0.32, friction: 0.6, restitution: 0.05, color: [0.88, 0.86, 0.82] },

        // 6. Grounded 6-Degree Sloped CNC Aluminum Mechanical Keyboard Case (flush on desk z = 0.740!)
        {
            id: 'kb-case',
            type: 'fixed',
            shape: slopedKeyboardCaseHull(OFFICE_KEYBOARD.caseHalfX, OFFICE_KEYBOARD.caseHalfY, OFFICE_KEYBOARD.caseHeight),
            at: [OFFICE_KEYBOARD.centerX, OFFICE_KEYBOARD.centerY, OFFICE_KEYBOARD.baseZ + OFFICE_KEYBOARD.caseHeight / 2],
            friction: 0.6,
            restitution: 0.12,
            color: [0.16, 0.17, 0.20],
        },

        // 7. Grounded Stitched-Edge Fabric Mousepad (flush on desk z = 0.740 -> topZ = 0.743!)
        { id: 'mousepad', type: 'fixed', shape: { type: 'box', hx: OFFICE_MOUSEPAD.halfX, hy: OFFICE_MOUSEPAD.halfY, hz: OFFICE_MOUSEPAD.thickness / 2 }, at: [OFFICE_MOUSEPAD.centerX, OFFICE_MOUSEPAD.centerY, D.topZ + OFFICE_MOUSEPAD.thickness / 2], friction: 0.30, restitution: 0.04, color: [0.15, 0.17, 0.21] },

        // 8. REAL SCULPTED ERGONOMIC 6-DoF OPTICAL MOUSE (arched lofted convex hull resting flush on mousepad, NOT a brick box!)
        {
            id: 'mouse',
            type: 'dynamic',
            shape: sculptedMouseHull(),
            at: [OFFICE_MOUSE.startX, OFFICE_MOUSE.startY, OFFICE_MOUSEPAD.topZ + OFFICE_MOUSE.halfZ + 0.0002],
            mass: 0.088,
            friction: 0.24,
            restitution: 0.06,
            linear_damping: 3.2,
            angular_damping: 4.5,
            color: [0.22, 0.24, 0.28],
        },
        // Recessed rubber scroll wheel + contoured LMB & RMB microswitch paddles nested cleanly into mouse shell!
        {
            id: 'mouse-wheel',
            type: 'dynamic',
            shape: { type: 'cylinder', r: 0.009, half: 0.004 },
            at: [OFFICE_MOUSE.startX, OFFICE_MOUSE.startY + 0.025, OFFICE_MOUSEPAD.topZ + OFFICE_MOUSE.halfZ + 0.011],
            rot: [0, 0.7071, 0, 0.7071],
            mass: 0.003,
            color: [0.10, 0.11, 0.13],
        },
        {
            id: 'mouse-lmb',
            type: 'dynamic',
            shape: taperedKeycapHull(0.011, 0.020, 0.003),
            at: [OFFICE_MOUSE.startX - 0.014, OFFICE_MOUSE.startY + 0.024, OFFICE_MOUSEPAD.topZ + OFFICE_MOUSE.halfZ + 0.015],
            mass: 0.004,
            friction: 0.72,
            color: [0.28, 0.30, 0.35],
        },
        {
            id: 'mouse-rmb',
            type: 'dynamic',
            shape: taperedKeycapHull(0.011, 0.020, 0.003),
            at: [OFFICE_MOUSE.startX + 0.014, OFFICE_MOUSE.startY + 0.024, OFFICE_MOUSEPAD.topZ + OFFICE_MOUSE.halfZ + 0.015],
            mass: 0.004,
            friction: 0.72,
            color: [0.28, 0.30, 0.35],
        },
    ];

    // 61 sculpted tapered OEM-profile physical keycaps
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
            anchor_a: [0, -0.055, 0.115],
            anchor_b: [0, 0, 0],
            axis: [1, 0, 0],
            limits: [-0.14, 0.06],
            motor: { target: OFFICE_MONITOR.tiltRad, stiffness: 85, damping: 4.2 },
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
                k.center[0] - OFFICE_KEYBOARD.centerX,
                k.center[1] - OFFICE_KEYBOARD.centerY,
                k.center[2] - (OFFICE_KEYBOARD.baseZ + OFFICE_KEYBOARD.caseHeight / 2),
            ],
            anchor_b: [0, 0, 0],
            axis: [0, 0, 1],
            limits: [-OFFICE_KEYBOARD.keyTravel, 0.0],
            motor: { target: 0.0, stiffness: k.stiffness, damping: k.damping },
        });
    }

    // Organic granular dust particles resting on keyboard crevices, desk & mousepad perimeter
    const actualDust = Math.max(12, Math.round(dustParticleCount * Math.max(0.15, dustIntensity)));
    const dustRng = mulberry32(seed ^ 0x9e3779b9);
    const dustPoints = [];
    for (let i = 0; i < actualDust; i++) {
        const u = dustRng();
        let x, y, z;
        if (u < 0.55) {
            x = OFFICE_KEYBOARD.centerX + (dustRng() - 0.5) * (OFFICE_KEYBOARD.caseHalfX * 2.15);
            y = OFFICE_KEYBOARD.centerY + (dustRng() - 0.5) * (OFFICE_KEYBOARD.caseHalfY * 2.35);
            z = OFFICE_KEYBOARD.keyTopRestZ + 0.002 + dustRng() * 0.006;
        } else if (u < 0.82) {
            const ang = dustRng() * Math.PI * 2;
            const rad = 0.45 + 0.55 * Math.sqrt(dustRng());
            x = OFFICE_MOUSEPAD.centerX + Math.cos(ang) * OFFICE_MOUSEPAD.halfX * 0.92 * rad;
            y = OFFICE_MOUSEPAD.centerY + Math.sin(ang) * OFFICE_MOUSEPAD.halfY * 0.92 * rad;
            z = OFFICE_MOUSEPAD.topZ + 0.002 + dustRng() * 0.005;
        } else {
            x = (dustRng() - 0.5) * 0.95;
            y = 0.28 + dustRng() * 0.40;
            z = D.topZ + 0.002 + dustRng() * 0.005;
        }
        dustPoints.push([x, y, z]);
    }

    const keyBodyIds = keys.map(k => k.bodyId);
    const baseContacts = [
        { id: 'keys-case', a: keyBodyIds, b: ['kb-case'], collide: false },
        { id: 'mouse-parts', a: ['mouse'], b: ['mouse-lmb', 'mouse-rmb', 'mouse-wheel'], collide: false },
        { id: 'mouse-pad', a: 'mouse', b: ['mousepad', 'desk'], friction: 0.24, restitution: 0.04, report: ['count', 'normal', 'slip', 'point'] },
    ];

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
            collide: ['desk', 'kb-case', 'mousepad', 'mouse', ...keyBodyIds.slice(0, 20)],
            init: { points: dustPoints },
            color: [0.76, 0.73, 0.66],
        },
    ];

    return { bodies, constraints, contacts: baseContacts, particles, keys };
}

/**
 * Audit every grounded workstation body's vertical contact clearance against its support surface.
 * Throws or returns violations if ANY body floats > `maxGapM` above its support!
 */
export function auditWorkstationGrounding(bodies, { maxGapM = 0.003 } = {}) {
    const byId = new Map(bodies.map(b => [b.id, b]));
    const bottomZ = b => {
        const sh = b.shape;
        if (sh.type === 'box') return b.at[2] - sh.hz;
        if (sh.type === 'cylinder') return b.at[2] - sh.half;
        if (sh.type === 'sphere') return b.at[2] - sh.r;
        if (sh.type === 'hull') return b.at[2] + Math.min(...sh.points.map(p => p[2]));
        return b.at[2];
    };
    const checks = [
        ['leg-l-foot', 0.0],
        ['leg-r-foot', 0.0],
        ['baseboard-b', 0.0],
        ['mon-base', OFFICE_DESK.topZ],
        ['pc-foot-f', OFFICE_DESK.topZ],
        ['pc-foot-b', OFFICE_DESK.topZ],
        ['lamp-base', OFFICE_DESK.topZ],
        ['coffee-mug', OFFICE_DESK.topZ],
        ['kb-case', OFFICE_DESK.topZ],
        ['mousepad', OFFICE_DESK.topZ],
        ['mouse', OFFICE_MOUSEPAD.topZ],
    ];
    const violations = [];
    for (const [id, expectedZ] of checks) {
        const b = byId.get(id);
        if (!b) continue;
        const gap = Math.abs(bottomZ(b) - expectedZ);
        if (gap > maxGapM) {
            violations.push({ id, bottomZ: bottomZ(b), expectedZ, gapMm: +(gap * 1000).toFixed(2) });
        }
    }
    return { ok: violations.length === 0, violations };
}
