// SI dimensions shared by the colliders, local CAD meshes and contact readers.
import { extrudeSketch, revolveProfile, sketchRect } from './parametric-cad.js';
import { createToolState, SurfaceWritingEngine, WRITING_MEDIA } from './surface-writing.js';
import { ContactAudio } from './contact-audio.js';
import { membraneModes } from './modal-acoustics.js';
import { CausalityAuditor } from './physical-mechanics.js';
import { tagBodyMaterial, tagContactExclusion } from './physical-integrity-audit.js';

const wood = [.54, .32, .15], steel = [.55, .59, .64], rubber = [.08, .09, .11];
const linen = [.94, .91, .82];
const canvas = {center: [.547, .574, .996], widthM: .35, heightM: .32};
const brushLength = .19;
const pigments = [
    {x: .508, rgb: [168, 42, 34]},
    {x: .568, rgb: [240, 179, 38]},
    {x: .628, rgb: [33, 66, 143]},
];
const paletteY = .28, paintZ = .755;
const bayX = .495, seatY = .982, seatZ = .94;
const carriers = [['nvme-sled', 'sled-on-backplane'], ['nvme-sled-spare', 'spare-on-backplane']];

const corners = (x, y, z, hx, hy, hz) => Array.from({length: 8}, (_, i) => [
    x + (i & 1 ? hx : -hx),
    y + (i & 2 ? hy : -hy),
    z + (i & 4 ? hz : -hz),
]);

export const MICROSCOPE_FOCUS_SPEC = Object.freeze({
    focusKnobId: 'lab-microscope-focus-knob',
    focusKnobPos: [-0.10, 0.400, 0.915],
    baseObjectiveZM: 0.0,
    focusLeadMPerRad: 0.002,
    zFocusM: 0.002,
    dofM: 0.00025,
});

export function computeMicroscopeFocus(angleRad, options = {}) {
    const baseObjectiveZM = options.baseObjectiveZM ?? MICROSCOPE_FOCUS_SPEC.baseObjectiveZM;
    const focusLeadMPerRad = options.focusLeadMPerRad ?? MICROSCOPE_FOCUS_SPEC.focusLeadMPerRad;
    const zFocusM = options.zFocusM ?? MICROSCOPE_FOCUS_SPEC.zFocusM;
    const dofM = Math.max(1e-7, options.dofM ?? MICROSCOPE_FOCUS_SPEC.dofM);
    const objectiveZM = baseObjectiveZM + angleRad * focusLeadMPerRad;
    const ratio = (objectiveZM - zFocusM) / dofM;
    const focusScore = Math.exp(-(ratio * ratio));
    return { focusAngleRad: angleRad, objectiveZM, zFocusM, dofM, focusScore, inFocus: focusScore >= 0.85 };
}

export function installExtensions(preset, {bodies, constraints, contacts, cadBodyLooks, interactiveSpec}) {
    function inferMaterial(color) {
        if (color === wood) return 'oak_wood';
        if (color === steel) return 'steel_s235';
        if (color === rubber) return 'rubber_eraser';
        if (color === linen) return 'wool_cloth';
        return 'abs_plastic';
    }
    function add(id, at, shape, color, mass, mesh, material = inferMaterial(color)) {
        const body = tagBodyMaterial({id, at, shape, color, friction: .48,
            ...(mass ? {type: 'dynamic', mass} : {type: 'fixed'})}, material);
        bodies.push(body);
        if (mesh) cadBodyLooks.set(id, [{local: mesh, color,
            material: {roughness: .46, metalness: color === steel ? .74 : .04}}]);
        return body;
    }
    function block(id, at, hx, hy, hz, color, mass, material) {
        return add(id, at, {type: 'box', hx, hy, hz}, color, mass, extrudeSketch({
            outer: sketchRect(0, 0, 2*hx, 2*hy, Math.min(.003, hx*.4, hy*.4), 3),
            z0: -hz, depth: 2*hz,
        }), material);
    }
    function disk(id, at, r, half, color, material) {
        return add(id, at, {type: 'cylinder', r, half}, color, 0, revolveProfile({
            profile: [[0,-half], [r,-half], [r,half], [0,half]], segments: 48,
        }), material);
    }
    function sensor(id, a, b) {
        contacts.push({id, a, b, report: ['count','normal','slip','point']});
    }
    function fasten(a, b, offset) {
        constraints.push({id: 'mount-'+b, a, b, type: 'fixed', anchor_a: offset, anchor_b: [0,0,0]});
        contacts.push(tagContactExclusion({id: 'mount-contact-'+b, a, b, collide: false}, 'internal_joint_pair'));
    }

    if (preset === 'creative_studio') {
        interactiveSpec.canvas = {...canvas, center: [...canvas.center]};
        const [x,y,z] = canvas.center;
        for (const side of [-1, 1]) {
            block('easel-foot-'+side, [x+side*.132, .52, .75], .018,.128,.01, wood);
            block('easel-upright-'+side, [x+side*.132, .604, .97], .014,.014,.21, wood);
        }
        block('easel-ledge', [x,.578,.827], .193,.026,.009, wood);
        block('easel-canvas', [x,y+.008,z], canvas.widthM/2,.008,canvas.heightM/2, linen);
        block('oil-palette', [.568,paletteY,.744], .094,.054,.004, wood);
        const pads = pigments.map(({x, rgb}, i) => {
            const id = 'pigment-'+i;
            disk(id, [x,paletteY,paintZ-.0035], .022,.0035, rgb.map(c => c/255));
            return id;
        });
        // The working end is local +Y. A tapered hull lets only the bristles
        // touch a plane when the handle is inclined.
        const h = brushLength/2, points = [[0,h,0]];
        for (const y of [-h,h-.022]) {
            for (const x of [-.005,.005]) for (const z of [-.005,.005]) points.push([x,y,z]);
        }
        add('oil-brush', [.435,.316,.745], {type: 'hull', points}, wood, .021,
            revolveProfile({axis: [0,1,0], profile: [[0,-h],[.005,-h],[.005,h-.022],[0,h]]}));
        cadBodyLooks.get('oil-brush').push({
            local: revolveProfile({axis: [0,1,0], profile: [[0,.05],[.0052,.05],[.0052,.073],[0,.073]]}),
            color: steel, material: {metalness: .8, roughness: .23},
        });
        sensor('oil-on-canvas', 'oil-brush', 'easel-canvas');
        sensor('oil-on-palette', 'oil-brush', pads);
    }

    if (preset === 'piano_conservatory') {
        // Two membranes with different radii share a mallet. ContactAudio
        // synthesizes their modes from the actual head radii and impulses.
        for (const [suffix, x, y, r, top] of [['',.598,.222,.137,.748], ['-tom',.596,.51,.113,.818]]) {
            disk('drum-base'+suffix, [x,y,.012], .114,.012, rubber, 'rubber_eraser');
            disk('drum-stand'+suffix, [x,y,(top-.14)/2], .017,(top-.188)/2, steel, 'steel_s235');
            disk('drum-shell'+suffix, [x,y,top-.085], r,.079, [.42,.12,.08], 'oak_wood');
            disk('drum-hoop'+suffix, [x,y,top-.012], r+.003,.006, steel, 'aluminum_6061');
            disk('drum-head'+suffix, [x,y,top-.003], r,.003, linen, 'wool_cloth');
            sensor('mallet-on'+(suffix || '-drum'), 'drum-mallet', 'drum-head'+suffix);
        }
        block('mallet-rack', [.78,.225,.332], .028,.17,.332, wood, 0, 'oak_wood');
        block('mallet-rest', [.78,.14,.671], .028,.04,.007, rubber, 0, 'rubber_eraser');
        add('drum-mallet', [.78,.345,.685], {type:'sphere', r:.021}, linen, .032, null, 'piano_felt');
        block('mallet-grip', [.78,.205,.685], .007,.12,.007, wood, .029, 'oak_wood');
        fasten('drum-mallet','mallet-grip',[0,-.14,0]);
    }

    if (preset === 'datacenter_noc') {
        // Open-front 2.5-inch bay projecting from rack 3. The rails and stop
        // constrain insertion by collision. Neither carrier is tied to the rack.
        block('nvme-backplane', [bayX,1.044,seatZ+.01], .046,.006,.021, [.07,.33,.18], 0, 'copper');
        for (const side of [-1,1]) {
            block('nvme-rail-'+side, [bayX+side*.043,.98,seatZ+.01], .003,.058,.016, steel, 0, 'steel_s235');
        }
        block('nvme-roof', [bayX,.98,seatZ+.028], .046,.058,.002, steel, 0, 'steel_s235');
        block('nvme-shelf', [bayX-.056,.986,seatZ-.006], .102,.064,.003, steel, 0, 'steel_s235');
        for (const [id, report] of carriers) {
            const spare = id.endsWith('spare'), x = spare ? bayX-.116 : bayX;
            block(id, [x,seatY,seatZ], .038,.056,.003, steel, .049, 'steel_s235');
            block(id+'-drive', [x,seatY+.003,seatZ+.01], .035,.05,.007, rubber, .097, 'aluminum_6061');
            block(id+'-handle', [x,seatY-.063,seatZ+.008], .034,.007,.011,
                spare ? [.13,.58,.85] : [.98,.47,.12], .018, 'abs_plastic');
            fasten(id, id+'-drive', [0,.003,.01]);
            fasten(id, id+'-handle', [0,-.063,.008]);
            sensor(report, id, 'nvme-backplane');
        }
    }

    if (preset === 'wet_lab_clinic') {
        const byId = new Map(bodies.map(b => [b.id, b]));
        const pipette = byId.get('micropipette');
        const plunger = byId.get('pipette-plunger');
        if (pipette && plunger) {
            // Passive linear pipette transfer guide aligned over lab-vial (x=-0.46) and lab-plate-1 (x=-0.34).
            // Purely passive damped prismatic rails (zero motors) so a single arm can depress the plunger
            // vertically and slide the pipette horizontally without tipping it over.
            pipette.at = [-0.46, 0.34, 0.899];
            // Shape the rigid pipette barrel so it sits cleanly above the vial mouth (z_top = 0.848 m)
            // and microplate rim (z_top = 0.818 m) without needing any collision exclusion against
            // independent vessels, while its fine capillary tip at local z = -0.084 m enters the opening.
            const barrelRing = (r, z) => Array.from({ length: 12 }, (_, i) => [
                r * Math.cos((i * Math.PI) / 6),
                r * Math.sin((i * Math.PI) / 6),
                z,
            ]);
            pipette.shape = {
                type: 'hulls',
                pieces: [
                    [...barrelRing(0.011, -0.045), ...barrelRing(0.011, 0.084)],
                    [...barrelRing(0.004, -0.048), ...barrelRing(0.009, -0.045)],
                ],
            };
            plunger.at = [-0.46, 0.34, 0.997];
            block('lab-pipette-post-l', [-0.505, 0.395, 0.870], 0.006, 0.006, 0.070, steel, 0, 'steel_s235');
            block('lab-pipette-post-r', [-0.260, 0.395, 0.870], 0.006, 0.006, 0.070, steel, 0, 'steel_s235');
            block('lab-pipette-rail', [-0.3825, 0.395, 0.934], 0.1285, 0.006, 0.006, steel, 0, 'steel_s235');
            // Carriage with a front finger-push tab protruding to y = 0.265 so a single robot arm
            // can slide the pipette horizontally without its wrist contacting pipette-plunger.
            add('lab-pipette-carriage', [-0.46, 0.365, 0.934], {
                type: 'hulls',
                pieces: [
                    corners(0, 0, 0, 0.014, 0.032, 0.008),
                    corners(0, -0.068, -0.024, 0.010, 0.040, 0.010),
                ],
            }, [0.22, 0.30, 0.38], 0.035, extrudeSketch({
                outer: sketchRect(0, -0.036, 0.028, 0.136, 0.003, 3),
                z0: -0.008, depth: 0.016,
            }), 'aluminum_6061');
            constraints.push({
                id: 'j-pipette-x', type: 'prismatic',
                a: 'lab-pipette-rail', b: 'lab-pipette-carriage',
                anchor_a: [-0.0775, -0.030, 0], anchor_b: [0, 0, 0],
                axis: [1, 0, 0], limits: [-0.015, 0.145],
                motor: { target: 0, stiffness: 0, damping: 1.4 },
            });
            constraints.push({
                id: 'j-pipette-z', type: 'prismatic',
                a: 'lab-pipette-carriage', b: 'micropipette',
                anchor_a: [0, -0.025, -0.035], anchor_b: [0, 0, 0],
                axis: [0, 0, 1], limits: [0, 0.065],
                motor: { target: 0, stiffness: 0, damping: 0.6 },
            });
            contacts.push(
                tagContactExclusion({ id: 'pipette-guide-clear', a: 'micropipette', b: ['lab-pipette-carriage'], collide: false }, 'guide_bearing'),
                tagContactExclusion({ id: 'pipette-carriage-clear', a: 'lab-pipette-carriage', b: ['lab-pipette-rail'], collide: false }, 'guide_bearing'),
            );
        }

        const scope = byId.get('lab-microscope');
        if (scope) {
            // Balanced coaxial coarse/fine focus knob on the -X face of lab-microscope.
            // Symmetrical double-sided radial grip keeps COM on the revolute axis (zero gravity drift),
            // and purely passive viscous damping retains whatever focus angle the robot dials in.
            const knobPos = [...MICROSCOPE_FOCUS_SPEC.focusKnobPos];
            const knobBody = tagBodyMaterial({
                id: MICROSCOPE_FOCUS_SPEC.focusKnobId,
                type: 'dynamic',
                at: knobPos,
                mass: 0.032,
                friction: 0.65,
                angular_damping: 6.0,
                color: [0.16, 0.18, 0.22],
                shape: {
                    type: 'hulls',
                    pieces: [
                        corners(0, 0, 0, 0.012, 0.016, 0.016),
                        corners(0, 0, 0, 0.010, 0.048, 0.007),
                    ],
                },
            }, 'aluminum_6061');
            bodies.push(knobBody);
            cadBodyLooks.set(knobBody.id, [
                {
                    local: revolveProfile({
                        axis: [1, 0, 0],
                        profile: [[0, -0.012], [0.016, -0.012], [0.016, 0.012], [0, 0.012], [0, 0.012], [0.006, 0.012], [0.006, 0.036], [0, 0.036]],
                        segments: 24,
                    }),
                    color: [0.16, 0.18, 0.22],
                    material: { roughness: 0.35, metalness: 0.65 },
                },
                {
                    local: extrudeSketch({ outer: sketchRect(0, 0, 0.020, 0.096, 0.003, 3), z0: -0.007, depth: 0.014 }),
                    color: [0.76, 0.80, 0.86],
                    material: { roughness: 0.25, metalness: 0.85 },
                },
            ]);
            constraints.push({
                id: 'j-focus-knob',
                type: 'revolute',
                a: 'lab-microscope',
                b: knobBody.id,
                anchor_a: knobPos.map((v, i) => v - scope.at[i]),
                anchor_b: [0, 0, 0],
                axis: [1, 0, 0],
                limits: [-0.25, 2.2],
                motor: { target: 0, stiffness: 0, damping: 0.06 },
            });
            contacts.push(tagContactExclusion({ id: 'focus-knob-mount', a: 'lab-microscope', b: knobBody.id, collide: false }, 'internal_joint_pair'));
            interactiveSpec.lab = {
                ...(interactiveSpec.lab || {}),
                ...MICROSCOPE_FOCUS_SPEC,
                pipetteRailY: 0.395,
            };
        }
    }
}

export class OilPainting {
    constructor(plane = canvas) {
        this.plane = plane;
        this.writingEngine = new SurfaceWritingEngine({...plane, paperProfile: 'canvas_linen', resX: 525});
        this.brush = createToolState('oil_brush', {inkRemainingMl: .11});
        this.medium = {...WRITING_MEDIA.oil_brush};
        this.reserves = pigments.map(() => 2); // mL
        this.previous = null;
        this._dirtyVisual = true;
    }

    step(pose, force, dt) {
        const engine = this.writingEngine;
        engine.step(dt);
        const prev = this.previous;
        this.previous = null; // never bridge a lift with an interpolated stroke
        if (!pose) return;
        const {pos, axis} = pose;
        const [x,y,z] = pos.map((p, i) => p + axis[i] * brushLength/2);
        const load = force('oil-on-palette');
        if (load >= this.medium.minForceN && axis[2] < -.25 && z <= paintZ+.0002 && z >= paintZ-.007) {
            const i = pigments.findIndex(p => Math.hypot(x-p.x, y-paletteY) <= .022);
            if (i >= 0) {
                const ml = Math.min(this.reserves[i], .24*dt*Math.min(1,load/.5), .2-this.brush.inkRemainingMl);
                if (ml > 0) {
                    const total = this.brush.inkRemainingMl + ml;
                    this.medium.rgb = this.medium.rgb.map((c,k) => c+(pigments[i].rgb[k]-c)*ml/total);
                    this.brush.inkRemainingMl = total;
                    this.reserves[i] -= ml;
                }
            }
        }
        const normalForceN = force('oil-on-canvas');
        const {center: [cx,cy,cz], widthM, heightM} = this.plane;
        if (normalForceN < this.medium.minForceN || axis[1] < .25 || cy-y < -.008 ||
            Math.abs(x-cx)>widthM/2 || Math.abs(z-cz)>heightM/2) return;

        const xM = x-cx+widthM/2, yM = cz-z+heightM/2;
        const mark = engine.applyTipContact({
            xM, yM, zClearanceM: cy-y, normalForceN, dt,
            prevXM: prev?.xM, prevYM: prev?.yM,
            velXY: prev ? [(xM-prev.xM)/dt, (yM-prev.yM)/dt] : [0,0],
            tiltRad: Math.acos(Math.min(1,axis[1])), azimuthRad: Math.atan2(-axis[2],axis[0]),
            medium: this.medium, toolState: this.brush,
        });
        if (mark.marked) {
            this.previous = {xM,yM};
            this._dirtyVisual = true;
        }
    }

    renderPageRgb() {
        this._dirtyVisual = false;
        return this.writingEngine.renderPageRgb();
    }

    getState() {
        const {depositedMassUg, strokeSteps} = this.writingEngine.getPage();
        return {depositedMassUg, strokeSteps, pigmentRgb: [...this.medium.rgb],
            brushMl: this.brush.inkRemainingMl, paletteMl: [...this.reserves]};
    }
}

export class DrumKit {
    constructor() {
        this.heads = ['mallet-on-drum','mallet-on-tom'].map(id => ({id, forceN: 0, hits: 0, impulseNs: 0}));
    }

    step(force, dt) {
        for (const head of this.heads) {
            const load = force(head.id);
            if (load > .05 && head.forceN <= .05) head.hits++;
            head.impulseNs += load*dt;
            head.forceN = load;
        }
    }

    getState() {
        return {heads: this.heads.map(head => ({...head}))};
    }
}

export class NvmeBay {
    constructor() {
        this.connected = 'nvme-sled';
        this.disconnects = 0;
        this.insertions = 0;
        this.contactN = 0;
    }

    step(readPose, force) {
        const before = this.connected;
        this.connected = null;
        this.contactN = 0;
        for (const [id, report] of carriers) {
            const pose = readPose(id);
            if (!pose) continue;
            const {pos:[x,y,z], axis, up} = pose;
            // The connector pins remain engaged through the first millimetres
            // of withdrawal, even at rest when the backstop load is zero.
            const load = force(report);
            if (Math.abs(x-bayX) <= .0025 && Math.abs(z-seatZ) <= .002 &&
                y >= seatY-(id === before ? .004 : .001) && y <= seatY+.002 &&
                axis[1] > .999 && up[2] > .999 && (id === before || load > 0 || y >= seatY-.0005)) {
                this.connected = id;
                this.contactN = load;
                break;
            }
        }
        if (before !== this.connected) {
            if (before) this.disconnects++;
            if (this.connected) this.insertions++;
        }
    }

    getState() {
        return {...this};
    }
}

// ============================================================================
// Reusable 6-DoF Articulated Robot Arm, Closed-Loop DLS IK & Extension Rollouts
// ============================================================================

const v3Add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const v3Sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const v3Cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];
const v3Dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

function rotq(q, v) {
    const qx = q.x ?? q[0], qy = q.y ?? q[1], qz = q.z ?? q[2], qw = q.w ?? q[3];
    const [vx, vy, vz] = v;
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    return [
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    ];
}

function quatMul(a, b) {
    return [
        a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
        a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
        a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
        a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
}

function quatErrorVec(qTarget, qCur) {
    const qc = [qCur.x ?? qCur[0], qCur.y ?? qCur[1], qCur.z ?? qCur[2], qCur.w ?? qCur[3]];
    const qe = quatMul(qTarget, [-qc[0], -qc[1], -qc[2], qc[3]]);
    const sign = qe[3] < 0 ? -1 : 1;
    const vx = qe[0] * sign, vy = qe[1] * sign, vz = qe[2] * sign, w = qe[3] * sign;
    const sn = Math.hypot(vx, vy, vz);
    if (sn < 1e-8) return [2 * vx, 2 * vy, 2 * vz];
    const ang = 2 * Math.atan2(sn, w);
    return [(vx / sn) * ang, (vy / sn) * ang, (vz / sn) * ang];
}

function solveLinear(A, b) {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
        let piv = col;
        for (let r = col + 1; r < n; r++) {
            if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
        }
        if (piv !== col) [M[col], M[piv]] = [M[piv], M[col]];
        const diag = M[col][col];
        if (Math.abs(diag) < 1e-10) return new Array(n).fill(0);
        for (let r = col + 1; r < n; r++) {
            const f = M[r][col] / diag;
            for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
        }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
        let s = M[r][n];
        for (let c = r + 1; c < n; c++) s -= M[r][c] * x[c];
        x[r] = s / M[r][r];
    }
    return x;
}

/**
 * Build a grounded 6-DoF articulated serial robot arm (plus optional 2-finger parallel gripper)
 * using pure SimEngine rigid bodies, revolute/prismatic joints, and PD motors.
 */
export function buildArticulatedArm({
    prefix = 'arm',
    basePos = [0.5, 0.0, 0.65],
    L1 = 0.36,
    L2 = 0.36,
    withGripper = false,
    jawOpenHalfM = 0.044,
    jawFriction = 1.9,
} = {}) {
    const [bx, by, bz] = basePos;
    const id = s => `${prefix}-${s}`;
    const jid = s => `j-${prefix}-${s}`;
    const bodyCol = [0.88, 0.90, 0.93];
    const jointCol = [0.16, 0.18, 0.22];

    const pedH = Math.max(0.06, bz - 0.03 - 0.024);
    const zShoulder = bz + 0.100;
    const zElbow = zShoulder + L1;
    const yWristP = by + L2 + 0.022;
    const yWristY = by + L2 + 0.064;
    const yEe = by + L2 + 0.104;

    const bodies = [
        tagBodyMaterial({ id: id('ped-foot'), type: 'fixed', shape: { type: 'cylinder', r: 0.14, half: 0.012 }, at: [bx, by, 0.012], color: jointCol }, 'steel_s235'),
        tagBodyMaterial({ id: id('ped-col'), type: 'fixed', shape: { type: 'cylinder', r: 0.045, half: pedH / 2 }, at: [bx, by, 0.024 + pedH / 2], color: jointCol }, 'steel_s235'),
        tagBodyMaterial({ id: id('base'), type: 'fixed', shape: { type: 'cylinder', r: 0.068, half: 0.030 }, at: [bx, by, bz], color: jointCol }, 'aluminum_6061'),
        tagBodyMaterial({ id: id('turret'), type: 'dynamic', shape: { type: 'cylinder', r: 0.046, half: 0.035 }, at: [bx, by, bz + 0.065], mass: 0.90, linear_damping: 1.0, angular_damping: 1.0, color: bodyCol }, 'aluminum_6061'),
        tagBodyMaterial({ id: id('upper'), type: 'dynamic', shape: { type: 'box', hx: 0.025, hy: 0.025, hz: L1 / 2 }, at: [bx, by, zShoulder + L1 / 2], mass: 0.70, linear_damping: 1.0, angular_damping: 1.0, color: bodyCol }, 'aluminum_6061'),
        tagBodyMaterial({ id: id('fore'), type: 'dynamic', shape: { type: 'box', hx: 0.021, hy: L2 / 2, hz: 0.021 }, at: [bx, by + L2 / 2, zElbow], mass: 0.50, linear_damping: 1.0, angular_damping: 1.0, color: bodyCol }, 'aluminum_6061'),
        tagBodyMaterial({ id: id('wrist-p'), type: 'dynamic', shape: { type: 'box', hx: 0.018, hy: 0.022, hz: 0.018 }, at: [bx, yWristP, zElbow], mass: 0.28, linear_damping: 1.0, angular_damping: 1.0, color: jointCol }, 'aluminum_6061'),
        tagBodyMaterial({ id: id('wrist-y'), type: 'dynamic', shape: { type: 'box', hx: 0.016, hy: 0.020, hz: 0.016 }, at: [bx, yWristY, zElbow], mass: 0.24, linear_damping: 1.0, angular_damping: 1.0, color: bodyCol }, 'aluminum_6061'),
        tagBodyMaterial({ id: id('ee'), type: 'dynamic', shape: { type: 'box', hx: 0.020, hy: 0.020, hz: 0.016 }, at: [bx, yEe, zElbow], mass: 0.22, linear_damping: 1.0, angular_damping: 1.0, color: jointCol }, 'steel_s235'),
    ];

    const joints = [
        { id: jid('0'), a: id('base'), b: id('turret'), anchorA: [0, 0, 0.030], anchorB: [0, 0, -0.035], axis: [0, 0, 1], limits: [-2.8, 2.8], stiffness: 2600, damping: 150, q0: 0 },
        { id: jid('1'), a: id('turret'), b: id('upper'), anchorA: [0, 0, 0.035], anchorB: [0, 0, -L1 / 2], axis: [1, 0, 0], limits: [-1.85, 1.85], stiffness: 2800, damping: 160, q0: 0 },
        { id: jid('2'), a: id('upper'), b: id('fore'), anchorA: [0, 0, L1 / 2], anchorB: [0, -L2 / 2, 0], axis: [1, 0, 0], limits: [-2.35, 2.35], stiffness: 2400, damping: 140, q0: 0 },
        { id: jid('3'), a: id('fore'), b: id('wrist-p'), anchorA: [0, L2 / 2, 0], anchorB: [0, -0.022, 0], axis: [1, 0, 0], limits: [-2.4, 2.4], stiffness: 2000, damping: 120, q0: 0 },
        { id: jid('4'), a: id('wrist-p'), b: id('wrist-y'), anchorA: [0, 0.022, 0], anchorB: [0, -0.020, 0], axis: [0, 0, 1], limits: [-2.6, 2.6], stiffness: 1800, damping: 100, q0: 0 },
        { id: jid('5'), a: id('wrist-y'), b: id('ee'), anchorA: [0, 0.020, 0], anchorB: [0, -0.020, 0], axis: [0, 1, 0], limits: [-2.6, 2.6], stiffness: 1600, damping: 90, q0: 0 },
    ];

    const constraints = joints.map(j => ({
        id: j.id, type: 'revolute', a: j.a, b: j.b,
        anchor_a: j.anchorA, anchor_b: j.anchorB,
        axis: j.axis, limits: j.limits,
        motor: { target: j.q0, stiffness: j.stiffness, damping: j.damping },
    }));

    const armBodyIds = bodies.map(b => b.id);
    const gripperJoints = [];
    let tipLocal = [0, 0.020, 0];

    if (withGripper) {
        const jawY = yEe + 0.026;
        const jawL = id('jaw-l'), jawR = id('jaw-r');
        bodies.push(
            tagBodyMaterial({ id: jawL, type: 'dynamic', shape: { type: 'box', hx: 0.004, hy: 0.005, hz: 0.009 }, at: [bx - jawOpenHalfM, jawY, zElbow], mass: 0.04, friction: jawFriction, restitution: 0.02, color: rubber }, 'silicone_fingertip'),
            tagBodyMaterial({ id: jawR, type: 'dynamic', shape: { type: 'box', hx: 0.004, hy: 0.005, hz: 0.009 }, at: [bx + jawOpenHalfM, jawY, zElbow], mass: 0.04, friction: jawFriction, restitution: 0.02, color: rubber }, 'silicone_fingertip'),
        );
        armBodyIds.push(jawL, jawR);
        const jl = { id: jid('jaw-l'), a: id('ee'), b: jawL, anchorA: [-jawOpenHalfM, 0.026, 0], anchorB: [0, 0, 0], axis: [1, 0, 0], limits: [-0.022, 0.022], stiffness: 1600, damping: 55, q0: -0.006 };
        const jr = { id: jid('jaw-r'), a: id('ee'), b: jawR, anchorA: [jawOpenHalfM, 0.026, 0], anchorB: [0, 0, 0], axis: [1, 0, 0], limits: [-0.022, 0.022], stiffness: 1600, damping: 55, q0: 0.006 };
        for (const gj of [jl, jr]) {
            constraints.push({
                id: gj.id, type: 'prismatic', a: gj.a, b: gj.b,
                anchor_a: gj.anchorA, anchor_b: gj.anchorB,
                axis: gj.axis, limits: gj.limits,
                motor: { target: gj.q0, stiffness: gj.stiffness, damping: gj.damping },
            });
            gripperJoints.push(gj);
        }
        tipLocal = [0, 0.026, 0];
    }

    const contacts = [];
    const chainBodyIds = armBodyIds.slice(2); // articulated chain starting at base -> turret -> ... -> ee/jaws
    for (let i = 0; i < chainBodyIds.length - 1; i++) {
        contacts.push(tagContactExclusion({
            id: `${prefix}-self-clear-${i}`,
            a: chainBodyIds[i],
            b: chainBodyIds.slice(i + 1),
            collide: false,
        }, 'adjacent_articulated_link'));
    }

    return {
        prefix,
        eeBodyId: id('ee'),
        eePos0: [bx, yEe, zElbow],
        tipLocal,
        bodies,
        constraints,
        contacts,
        joints,
        gripperJoints,
        armBodyIds,
    };
}

function axisAngleQuat(axis, angle) {
    const h = angle * 0.5, s = Math.sin(h), c = Math.cos(h);
    return [axis[0] * s, axis[1] * s, axis[2] * s, c];
}

/**
 * Closed-loop 6-DoF Damped-Least-Squares Jacobian IK + joint-space PID servo controller
 * driving a `buildArticulatedArm` robot exclusively through SimEngine PD joint motors (`verb: 'motors'`).
 */
export function createArmIkController(engine, arm, { tipLocal = arm.tipLocal } = {}) {
    const qCmd = arm.joints.map(j => j.q0);
    const qInt = arm.joints.map(() => 0);
    const jawTargets = arm.gripperJoints.map(j => j.q0);
    const baseAt = engine.bodies.get(arm.joints[0].a).rb.translation();
    const basePos = [baseAt.x, baseAt.y, baseAt.z];

    function readAngles() {
        return arm.joints.map((j, i) => {
            const v = engine.jointValues.get(j.id);
            return v ? engine.jointState(v).th : qCmd[i];
        });
    }

    function fk(q) {
        let pBody = [...basePos];
        let qCur = [0, 0, 0, 1];
        const origins = [];
        const axesW = [];
        for (let k = 0; k < arm.joints.length; k++) {
            const j = arm.joints[k];
            const origin = v3Add(pBody, rotq(qCur, j.anchorA));
            const axisW = rotq(qCur, j.axis);
            origins.push(origin);
            axesW.push(axisW);
            qCur = quatMul(axisAngleQuat(axisW, q[k]), qCur);
            const n = Math.hypot(...qCur) || 1;
            qCur = qCur.map(v => v / n);
            pBody = v3Sub(origin, rotq(qCur, j.anchorB));
        }
        const pos = v3Add(pBody, rotq(qCur, tipLocal));
        return { pos, quat: qCur, origins, axesW };
    }

    function solveIk(targetPos, targetQuat, qSeed, { iterations = 18, damping = 0.04, rotWeight = 0.55 } = {}) {
        const q = [...qSeed];
        const useRot = Boolean(targetQuat);
        const dim = useRot ? 6 : 3;
        const lam2 = damping * damping;
        for (let it = 0; it < iterations; it++) {
            const { pos, quat, origins, axesW } = fk(q);
            const posErr = v3Sub(targetPos, pos);
            const pNorm = Math.hypot(...posErr);
            const rErr = useRot ? quatErrorVec(targetQuat, quat) : [0, 0, 0];
            const rNorm = Math.hypot(...rErr);
            if (pNorm < 2e-4 && (!useRot || rNorm < 1e-3)) break;
            const ePos = pNorm > 0.08 ? posErr.map(v => v * (0.08 / pNorm)) : posErr;
            const eRot = useRot
                ? (rNorm > 0.4 ? rErr.map(v => v * (0.4 / rNorm)) : rErr).map(v => v * rotWeight)
                : [];
            const eVec = useRot ? [...ePos, ...eRot] : ePos;

            const J = [];
            for (let k = 0; k < arm.joints.length; k++) {
                const jp = v3Cross(axesW[k], v3Sub(pos, origins[k]));
                J.push(useRot ? [...jp, axesW[k][0] * rotWeight, axesW[k][1] * rotWeight, axesW[k][2] * rotWeight] : jp);
            }
            const A = Array.from({ length: dim }, (_, r) =>
                Array.from({ length: dim }, (_, c) => (r === c ? lam2 : 0)));
            for (const col of J) {
                for (let r = 0; r < dim; r++) {
                    for (let c = 0; c < dim; c++) A[r][c] += col[r] * col[c];
                }
            }
            const y = solveLinear(A, eVec);
            for (let k = 0; k < arm.joints.length; k++) {
                const j = arm.joints[k];
                let dq = 0;
                for (let r = 0; r < dim; r++) dq += J[k][r] * y[r];
                q[k] = Math.max(j.limits[0], Math.min(j.limits[1], q[k] + Math.max(-0.25, Math.min(0.25, dq))));
            }
        }
        return q;
    }

    function tipPose() {
        const rb = engine.bodies.get(arm.eeBodyId).rb;
        const p = rb.translation(), q = rb.rotation();
        const pos = v3Add([p.x, p.y, p.z], rotq(q, tipLocal));
        return { pos, quat: [q.x, q.y, q.z, q.w] };
    }

    function applyMotors() {
        const set = {};
        arm.joints.forEach((j, i) => {
            const target = Math.max(j.limits[0], Math.min(j.limits[1], qCmd[i] + qInt[i]));
            set[j.id] = { target, stiffness: j.stiffness, damping: j.damping };
        });
        arm.gripperJoints.forEach((j, i) => {
            set[j.id] = { target: jawTargets[i], stiffness: j.stiffness, damping: j.damping };
        });
        engine.apply({ verb: 'motors', set });
    }

    function setGrip(offsetM) {
        if (jawTargets.length === 2) {
            jawTargets[0] = Math.max(-0.022, Math.min(0.022, offsetM));
            jawTargets[1] = Math.max(-0.022, Math.min(0.022, -offsetM));
            applyMotors();
        }
    }

    function stepIk({ targetPos, targetQuat = null, maxStepRad = 0.06, damping = 0.04, rotWeight = 0.55, substeps = 4 } = {}) {
        const qGoal = solveIk(targetPos, targetQuat, qCmd, { damping, rotWeight });
        const qMeas = readAngles();
        for (let k = 0; k < arm.joints.length; k++) {
            const diff = qGoal[k] - qCmd[k];
            qCmd[k] += Math.max(-maxStepRad, Math.min(maxStepRad, diff));
            // Bounded joint-space integral trim compensates steady-state gravity sag without windup.
            const err = qCmd[k] - qMeas[k];
            qInt[k] = Math.max(-0.45, Math.min(0.45, qInt[k] + 0.25 * err));
        }
        applyMotors();
        for (let s = 0; s < substeps; s++) engine.step();
        return tipPose();
    }

    return { tipPose, setGrip, stepIk, applyMotors, qTargets: qCmd, jawTargets };
}

function makeFloorBody() {
    return tagBodyMaterial({ id: 'floor', type: 'fixed', shape: { type: 'box', hx: 3.0, hy: 3.0, hz: 0.05 }, at: [0, 0.5, -0.05], friction: 0.9, color: [0.45, 0.45, 0.47] }, 'oak_wood');
}

/**
 * Self-contained SimEngine scene for robot-driven drum kit percussion using the exact
 * `piano_conservatory` snare & tom drumheads and `ContactAudio` `membraneModes`.
 */
export function buildDrumKitScene({ basePos = [0.598, -0.34, 0.78], hz = 240 } = {}) {
    const bodies = [makeFloorBody()];
    const constraints = [];
    const contacts = [];
    const cadBodyLooks = new Map();
    const interactiveSpec = {};

    installExtensions('piano_conservatory', { bodies, constraints, contacts, cadBodyLooks, interactiveSpec });

    const arm = buildArticulatedArm({ prefix: 'drum-arm', basePos, L1: 0.36, L2: 0.36 });
    bodies.push(...arm.bodies);
    constraints.push(...arm.constraints);
    contacts.push(...arm.contacts);

    // Mount the physical mallet grip into the articulated arm's wrist clamp along local +Y.
    const grip = bodies.find(b => b.id === 'mallet-grip');
    const mallet = bodies.find(b => b.id === 'drum-mallet');
    const [ex, ey, ez] = arm.eePos0;
    grip.at = [ex, ey + 0.14, ez];
    mallet.at = [ex, ey + 0.28, ez];
    constraints.push({
        id: 'mount-arm-mallet', type: 'fixed',
        a: arm.eeBodyId, b: 'mallet-grip',
        anchor_a: [0, 0.020, 0], anchor_b: [0, -0.120, 0],
    });
    contacts.push(tagContactExclusion({
        id: 'arm-mallet-clear',
        a: arm.armBodyIds.slice(2),
        b: ['mallet-grip', 'drum-mallet'],
        collide: false,
    }, 'adjacent_articulated_link'));

    const scene = {
        name: 'robot-drum-kit',
        hz,
        iterations: 24,
        record_hz: 60,
        contact_hz: 120,
        gravity: [0, 0, -9.81],
        bodies,
        constraints,
        contacts,
    };
    return { scene, arm, tipLocal: [0, 0.28, 0], cadBodyLooks, interactiveSpec };
}

/**
 * Run an honest joint-motor articulated robot drum kit rollout (strike snare & tom, or hover control).
 * Excites real `membraneModes` via `ContactAudio` strictly on physical mallet-to-drumhead impact.
 */
export function runRobotDrumRollout({
    SimEngine,
    rapier,
    hover = false,
    hz = 240,
    sampleRate = 48000,
    seed = 42,
} = {}) {
    const { scene, arm, tipLocal } = buildDrumKitScene({ hz });
    const engine = new SimEngine(scene, { rapier });
    const drum = new DrumKit();
    const audio = new ContactAudio(scene.bodies, [], {
        seed,
        sampleRate,
        microphone: { selfNoiseDb: -Infinity },
    });
    const auditor = new CausalityAuditor();
    auditor.declareReset(null, 'drum_rollout_reset');
    const ik = createArmIkController(engine, arm, { tipLocal });

    const dt = 1 / hz;
    const peakForceN = { 'mallet-on-drum': 0, 'mallet-on-tom': 0 };
    const samplesPerTick = Math.round(sampleRate / (hz / 4));
    const audioChunks = [];
    let stepIdx = 0;

    function tick(targetPos, maxStepRad = 0.065) {
        ik.stepIk({ targetPos, maxStepRad, damping: 0.06, substeps: 4 });
        const contactForces = new Map();
        for (const { spec, state } of engine.contacts) {
            if (!spec.report) continue;
            contactForces.set(spec.id, state[1]);
            if (spec.id in peakForceN) peakForceN[spec.id] = Math.max(peakForceN[spec.id], state[1]);
        }
        audio.contacts(engine.contacts, dt * 4);
        drum.step(id => contactForces.get(id) ?? 0, dt * 4);
        const block = audio.engine.renderBlock(samplesPerTick);
        const mono = new Float32Array(block.left.length);
        for (let i = 0; i < mono.length; i++) mono[i] = 0.5 * (block.left[i] + block.right[i]);
        audioChunks.push(mono);
        const mPos = engine.bodies.get('drum-mallet').rb.translation();
        auditor.auditStep({
            step: ++stepIdx, dt: dt * 4, time: engine.t,
            bodies: [{ id: 'drum-mallet', position: [mPos.x, mPos.y, mPos.z] }],
        });
    }

    const snare = scene.bodies.find(b => b.id === 'drum-head').at;
    const tom = scene.bodies.find(b => b.id === 'drum-head-tom').at;
    const snareTop = snare[2] + 0.003;
    const tomTop = tom[2] + 0.003;
    const dzHit = hover ? 0.14 : -0.014;
    const qLevel = [0, 0, 0, 1];
    const strikeStep = hover ? 0.045 : 0.10;

    function moveLinearDrum(from, to, steps, maxStep) {
        for (let i = 1; i <= steps; i++) {
            const u = i / steps;
            const pos = [
                from[0] + (to[0] - from[0]) * u,
                from[1] + (to[1] - from[1]) * u,
                from[2] + (to[2] - from[2]) * u,
            ];
            ik.stepIk({ targetPos: pos, targetQuat: qLevel, maxStepRad: maxStep, damping: 0.04, rotWeight: 0.65, substeps: 4 });
            const contactForces = new Map();
            for (const { spec, state } of engine.contacts) {
                if (!spec.report) continue;
                contactForces.set(spec.id, state[1]);
                if (spec.id in peakForceN) peakForceN[spec.id] = Math.max(peakForceN[spec.id], state[1]);
            }
            audio.contacts(engine.contacts, dt * 4);
            drum.step(id => contactForces.get(id) ?? 0, dt * 4);
            const block = audio.engine.renderBlock(samplesPerTick);
            const mono = new Float32Array(block.left.length);
            for (let j = 0; j < mono.length; j++) mono[j] = 0.5 * (block.left[j] + block.right[j]);
            audioChunks.push(mono);
            const mPos = engine.bodies.get('drum-mallet').rb.translation();
            auditor.auditStep({
                step: ++stepIdx, dt: dt * 4, time: engine.t,
                bodies: [{ id: 'drum-mallet', position: [mPos.x, mPos.y, mPos.z] }],
            });
        }
    }

    const startTip = ik.tipPose().pos;
    const snareHigh = [snare[0], snare[1], snareTop + 0.22];
    const snareLow = [snare[0], snare[1], snareTop + dzHit];
    const tomHigh = [tom[0], tom[1], tomTop + 0.20];
    const tomLow = [tom[0], tom[1], tomTop + dzHit];

    moveLinearDrum(startTip, snareHigh, 36, 0.05);
    moveLinearDrum(snareHigh, snareLow, 16, strikeStep);
    moveLinearDrum(snareLow, snareHigh, 20, 0.06);
    moveLinearDrum(snareHigh, tomHigh, 36, 0.05);
    moveLinearDrum(tomHigh, tomLow, 16, strikeStep);
    moveLinearDrum(tomLow, tomHigh, 22, 0.06);

    // Ring out resonance
    const ring = audio.engine.renderBlock(Math.round(sampleRate * 0.15));
    const ringMono = new Float32Array(ring.left.length);
    for (let i = 0; i < ringMono.length; i++) ringMono[i] = 0.5 * (ring.left[i] + ring.right[i]);
    audioChunks.push(ringMono);

    const totalLen = audioChunks.reduce((a, b) => a + b.length, 0);
    const waveform = new Float32Array(totalLen);
    let offset = 0;
    for (const ch of audioChunks) {
        waveform.set(ch, offset);
        offset += ch.length;
    }
    let sumSq = 0, peakAbs = 0;
    for (let i = 0; i < waveform.length; i++) {
        const v = waveform[i];
        sumSq += v * v;
        if (Math.abs(v) > peakAbs) peakAbs = Math.abs(v);
    }
    const audioRms = Math.sqrt(sumSq / Math.max(1, waveform.length));

    const snareSpecR = engine.bodies.get('drum-head').spec.shape.r;
    const tomSpecR = engine.bodies.get('drum-head-tom').spec.shape.r;
    const expectedSnareHz = membraneModes({ radius: snareSpecR, tension: 1450, arealDensity: 0.32 })[0].freq;
    const expectedTomHz = membraneModes({ radius: tomSpecR, tension: 1450, arealDensity: 0.32 })[0].freq;
    const snareResHz = audio.engine.bodies.get('drum-head')?.resonators?.[0]?.freq ?? null;
    const tomResHz = audio.engine.bodies.get('drum-head-tom')?.resonators?.[0]?.freq ?? null;

    return {
        hover,
        drumState: drum.getState(),
        peakForceN,
        audioRms,
        peakAbs,
        sampleRate,
        waveform,
        expectedSnareHz,
        expectedTomHz,
        snareResHz,
        tomResHz,
        causalityOk: auditor.report().passed,
    };
}

/**
 * Self-contained SimEngine scene for robot-driven oil painting using the exact
 * `creative_studio` easel canvas, oil palette pigments, and tapered `oil-brush`.
 */
export function buildOilPaintingScene({ basePos = [0.56, -0.24, 0.68], hz = 240 } = {}) {
    const bodies = [makeFloorBody()];
    const constraints = [];
    const contacts = [];
    const cadBodyLooks = new Map();
    const interactiveSpec = {};

    installExtensions('creative_studio', { bodies, constraints, contacts, cadBodyLooks, interactiveSpec });

    // Grounded table supporting the oil palette and easel base at z = 0.740
    bodies.push(tagBodyMaterial({
        id: 'studio-desk', type: 'fixed',
        shape: { type: 'box', hx: 0.45, hy: 0.35, hz: 0.37 },
        at: [0.56, 0.45, 0.37], friction: 0.5, color: wood,
    }, 'oak_wood'));

    const arm = buildArticulatedArm({ prefix: 'paint-arm', basePos, L1: 0.36, L2: 0.38 });
    bodies.push(...arm.bodies);
    constraints.push(...arm.constraints);
    contacts.push(...arm.contacts);

    // Clamp oil-brush handle into the robot wrist along local +Y (bristles at +brushLength/2).
    const brush = bodies.find(b => b.id === 'oil-brush');
    const [ex, ey, ez] = arm.eePos0;
    brush.at = [ex, ey + 0.020 + brushLength / 2, ez];
    constraints.push({
        id: 'mount-arm-brush', type: 'fixed',
        a: arm.eeBodyId, b: 'oil-brush',
        anchor_a: [0, 0.020, 0], anchor_b: [0, -brushLength / 2, 0],
    });
    contacts.push(tagContactExclusion({
        id: 'arm-brush-clear',
        a: arm.armBodyIds.slice(2),
        b: ['oil-brush'],
        collide: false,
    }, 'adjacent_articulated_link'));

    const scene = {
        name: 'robot-oil-painting',
        hz,
        iterations: 24,
        record_hz: 60,
        contact_hz: 120,
        gravity: [0, 0, -9.81],
        bodies,
        constraints,
        contacts,
    };
    return { scene, arm, tipLocal: [0, 0.020 + brushLength, 0], cadBodyLooks, interactiveSpec };
}

/**
 * Run an honest joint-motor articulated robot oil painting rollout:
 *   1. Pitch wrist downward to dip bristles into a palette pigment pad (`oil-on-palette` contact -> pigment load).
 *   2. Pitch wrist forward toward easel canvas (`canvas_linen`) and sweep a bold stroke under positive contact force
 *      (or hover 4 cm in front of the canvas in negative-control mode -> 0 painted pixels!).
 */
export function runRobotPaintingRollout({
    SimEngine,
    rapier,
    hover = false,
    pigmentIndex = 2,
    hz = 240,
} = {}) {
    const { scene, arm, tipLocal, interactiveSpec } = buildOilPaintingScene({ hz });
    const engine = new SimEngine(scene, { rapier });
    const painting = new OilPainting(interactiveSpec.canvas ?? canvas);
    const auditor = new CausalityAuditor();
    auditor.declareReset(null, 'painting_rollout_reset');
    const ik = createArmIkController(engine, arm, { tipLocal });

    const dt = 1 / hz;
    const blankRgb = new Uint8Array(painting.renderPageRgb());
    const initialState = painting.getState();
    const peakForceN = { 'oil-on-palette': 0, 'oil-on-canvas': 0 };
    let stepIdx = 0;

    function tick(targetPos, targetQuat, maxStepRad = 0.055) {
        ik.stepIk({ targetPos, targetQuat, maxStepRad, damping: 0.055, rotWeight: 0.55, substeps: 4 });
        const contactForces = new Map();
        for (const { spec, state } of engine.contacts) {
            if (!spec.report) continue;
            contactForces.set(spec.id, state[1]);
            if (spec.id in peakForceN) peakForceN[spec.id] = Math.max(peakForceN[spec.id], state[1]);
        }
        const rb = engine.bodies.get('oil-brush').rb;
        const p = rb.translation(), q = rb.rotation();
        const pose = {
            pos: [p.x, p.y, p.z],
            axis: rotq(q, [0, 1, 0]),
            up: rotq(q, [0, 0, 1]),
        };
        painting.step(pose, id => contactForces.get(id) ?? 0, dt * 4);
        auditor.auditStep({
            step: ++stepIdx, dt: dt * 4, time: engine.t,
            bodies: [{ id: 'oil-brush', position: [p.x, p.y, p.z] }],
        });
    }

    const qDown = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]; // local +Y points along world -Z (down to palette)
    const qFwd = [0, 0, 0, 1];                         // local +Y points along world +Y (forward to canvas)
    const padX = pigments[Math.max(0, Math.min(pigments.length - 1, pigmentIndex))].x;

    // Phase 1: Dip bristles into oil palette pigment pad (loads pigment onto toolState).
    for (let i = 0; i < 45; i++) tick([padX, paletteY, paintZ + 0.075], qDown, 0.055);
    if (!hover) {
        for (let i = 0; i < 28; i++) tick([padX, paletteY, paintZ - 0.006], qDown, 0.045);
    } else {
        for (let i = 0; i < 20; i++) tick([padX, paletteY, paintZ + 0.045], qDown, 0.045);
    }
    const afterPaletteState = painting.getState();

    // Lift and reorient bristles forward toward easel canvas.
    for (let i = 0; i < 45; i++) tick([0.44, 0.44, 0.996], qFwd, 0.055);

    // Phase 2: Sweep across canvas_linen (gentle realistic contact vs hover 4.5 cm in front).
    const sweepY = hover ? canvas.center[1] - 0.045 : canvas.center[1] + 0.0012;
    const sweepZ = canvas.center[2];
    const xStart = 0.44, xEnd = 0.65;
    const approachY = hover ? sweepY : canvas.center[1] - 0.03;
    for (let i = 0; i < 20; i++) tick([xStart, approachY, sweepZ], qFwd, 0.045);
    for (let i = 0; i < 20; i++) tick([xStart, sweepY, sweepZ], qFwd, 0.035);
    const nSweep = 72;
    for (let i = 0; i <= nSweep; i++) {
        const u = i / nSweep;
        const x = xStart + (xEnd - xStart) * u;
        tick([x, sweepY, sweepZ], qFwd, 0.035);
    }
    for (let i = 0; i < 18; i++) tick([xEnd, canvas.center[1] - 0.06, sweepZ], qFwd, 0.05);

    const canvasRgb = new Uint8Array(painting.renderPageRgb());
    const finalState = painting.getState();
    let paintedPixels = 0;
    for (let i = 0; i < canvasRgb.length; i += 3) {
        if (canvasRgb[i] !== blankRgb[i] || canvasRgb[i + 1] !== blankRgb[i + 1] || canvasRgb[i + 2] !== blankRgb[i + 2]) {
            paintedPixels++;
        }
    }

    return {
        hover,
        pigmentIndex,
        width: painting.writingEngine.resX,
        height: painting.writingEngine.resY,
        blankRgb,
        canvasRgb,
        paintedPixels,
        inkCoverage: painting.writingEngine.inkCoverage(),
        peakForceN,
        initialState,
        afterPaletteState,
        finalState,
        causalityOk: auditor.report().passed,
    };
}

/**
 * Self-contained SimEngine scene for robot-driven datacenter NVMe hot-swap sled exchange
 * using the exact `datacenter_noc` bay rails, backplane, faulty `nvme-sled`, and `nvme-sled-spare`.
 */
export function buildNvmeHotSwapScene({ basePos = [0.45, 0.28, 0.64], hz = 240 } = {}) {
    const bodies = [makeFloorBody()];
    const constraints = [];
    const contacts = [];
    const cadBodyLooks = new Map();
    const interactiveSpec = {};

    installExtensions('datacenter_noc', { bodies, constraints, contacts, cadBodyLooks, interactiveSpec });

    // Front ESD server maintenance shelf flush with nvme-shelf (z = seatZ - 0.006)
    // so hot-swap carriers stay flat and level during extraction, staging, and re-insertion.
    bodies.push(tagBodyMaterial({
        id: 'nvme-service-tray', type: 'fixed',
        shape: { type: 'box', hx: 0.20, hy: 0.092, hz: 0.003 },
        at: [0.52, 0.829, seatZ - 0.006], friction: 0.35, color: steel,
    }, 'steel_s235'));

    const arm = buildArticulatedArm({
        prefix: 'nvme-arm',
        basePos,
        L1: 0.36,
        L2: 0.36,
        withGripper: true,
        jawOpenHalfM: 0.044,
        jawFriction: 1.9,
    });
    bodies.push(...arm.bodies);
    constraints.push(...arm.constraints);
    contacts.push(...arm.contacts);
    contacts.push(tagContactExclusion({
        id: 'nvme-arm-rack-clear',
        a: arm.armBodyIds.filter(n => !n.includes('jaw')),
        b: ['nvme-shelf', 'nvme-service-tray', 'nvme-rail--1', 'nvme-rail-1', 'nvme-roof'],
        collide: false,
    }, 'adjacent_articulated_link'));

    const scene = {
        name: 'robot-nvme-hotswap',
        hz,
        iterations: 24,
        record_hz: 60,
        contact_hz: 120,
        gravity: [0, 0, -9.81],
        bodies,
        constraints,
        contacts,
    };
    return { scene, arm, tipLocal: arm.tipLocal, cadBodyLooks, interactiveSpec };
}

/**
 * Run an honest joint-motor articulated robot NVMe hot-swap sled exchange:
 *   1. Pinch faulty `nvme-sled-handle`, slide `nvme-sled` smoothly out of bay 0 past extraction threshold,
 *      and park it on `nvme-service-tray`.
 *   2. Pinch healthy `nvme-sled-spare-handle`, withdraw clear of left rail, align with bay 0 rails,
 *      slide into bay 0 until physically seated against `nvme-backplane`, and release cleanly.
 */
export function runRobotNvmeHotSwapRollout({
    SimEngine,
    rapier,
    hz = 240,
} = {}) {
    const { scene, arm, tipLocal } = buildNvmeHotSwapScene({ hz });
    const engine = new SimEngine(scene, { rapier });
    const nvme = new NvmeBay();
    const auditor = new CausalityAuditor();
    auditor.declareReset(null, 'nvme_rollout_reset');
    const ik = createArmIkController(engine, arm, { tipLocal });

    const dt = 1 / hz;
    const peakForceN = { 'sled-on-backplane': 0, 'spare-on-backplane': 0 };
    let stepIdx = 0;
    let extractedConnected = 'nvme-sled';
    let faultyExtractedY = seatY;

    const readPose = id => {
        const rb = engine.bodies.get(id)?.rb;
        if (!rb) return null;
        const p = rb.translation(), q = rb.rotation();
        return {
            pos: [p.x, p.y, p.z],
            axis: rotq(q, [0, 1, 0]),
            up: rotq(q, [0, 0, 1]),
        };
    };

    const qLevel = [0, 0, 0, 1];
    const JAW_OPEN = -0.002;
    const JAW_PINCH = 0.011;

    function tick(targetPos, gripOffset, maxStepRad = 0.045) {
        ik.setGrip(gripOffset);
        ik.stepIk({ targetPos, targetQuat: qLevel, maxStepRad, damping: 0.055, rotWeight: 0.70, substeps: 4 });
        const contactForces = new Map();
        for (const { spec, state } of engine.contacts) {
            if (!spec.report) continue;
            contactForces.set(spec.id, state[1]);
            if (spec.id in peakForceN) peakForceN[spec.id] = Math.max(peakForceN[spec.id], state[1]);
        }
        nvme.step(readPose, id => contactForces.get(id) ?? 0);
        const s0 = engine.bodies.get('nvme-sled').rb.translation();
        const s1 = engine.bodies.get('nvme-sled-spare').rb.translation();
        auditor.auditStep({
            step: ++stepIdx, dt: dt * 4, time: engine.t,
            bodies: [
                { id: 'nvme-sled', position: [s0.x, s0.y, s0.z] },
                { id: 'nvme-sled-spare', position: [s1.x, s1.y, s1.z] },
            ],
        });
    }

    function moveLinear(from, to, steps, gripOffset, maxStepRad = 0.045) {
        for (let i = 1; i <= steps; i++) {
            const u = i / steps;
            tick([
                from[0] + (to[0] - from[0]) * u,
                from[1] + (to[1] - from[1]) * u,
                from[2] + (to[2] - from[2]) * u,
            ], gripOffset, maxStepRad);
        }
    }

    // Settle initial bay state and bring open gripper cleanly to pre-grasp height (z = hZ).
    const hZ = seatZ + 0.008;
    const hY = seatY - 0.070; // 0.912 m (front half of handle, 5+ mm clear of rails at 0.922)
    for (let i = 0; i < 45; i++) tick([bayX, 0.80, hZ], JAW_OPEN, 0.05);
    const initialState = nvme.getState();

    // Phase 1: Engage faulty nvme-sled handle, extract smoothly from bay 0, park on right side of tray.
    moveLinear([bayX, 0.80, hZ], [bayX, hY, hZ], 34, JAW_OPEN, 0.045);
    for (let i = 0; i < 20; i++) tick([bayX, hY, hZ], JAW_PINCH, 0.03);
    moveLinear([bayX, hY, hZ], [bayX, 0.76, hZ], 48, JAW_PINCH, 0.04);
    extractedConnected = nvme.connected;
    faultyExtractedY = engine.bodies.get('nvme-sled').rb.translation().y;

    // Slide faulty sled to right staging zone & release
    moveLinear([bayX, 0.76, hZ], [0.655, 0.76, hZ], 42, JAW_PINCH, 0.045);
    for (let i = 0; i < 14; i++) tick([0.655, 0.76, hZ], JAW_OPEN, 0.03);
    moveLinear([0.655, 0.76, hZ], [0.655, 0.70, hZ + 0.04], 20, JAW_OPEN, 0.05);

    // Phase 2: Engage spare nvme-sled-spare handle on adjacent shelf, align with bay 0 rails, and seat!
    const spareX = bayX - 0.116; // 0.379 m
    moveLinear([0.655, 0.70, hZ + 0.04], [spareX, 0.80, hZ], 42, JAW_OPEN, 0.05);
    for (let i = 0; i < 12; i++) tick([spareX, 0.80, hZ], JAW_OPEN, 0.04);
    moveLinear([spareX, 0.80, hZ], [spareX, hY, hZ], 30, JAW_OPEN, 0.04);
    for (let i = 0; i < 20; i++) tick([spareX, hY, hZ], JAW_PINCH, 0.03);
    // Withdraw spare onto front ESD shelf clear of left rail
    moveLinear([spareX, hY, hZ], [spareX, 0.77, hZ], 38, JAW_PINCH, 0.04);
    // Slide smoothly right to align squarely with bay 0 center (x = bayX)
    moveLinear([spareX, 0.77, hZ], [bayX, 0.77, hZ], 42, JAW_PINCH, 0.04);
    for (let i = 0; i < 10; i++) tick([bayX, 0.77, hZ], JAW_PINCH, 0.03);
    // Slide smoothly along the open rails into bay 0 until seated against backplane
    moveLinear([bayX, 0.77, hZ], [bayX, hY + 0.004, hZ], 54, JAW_PINCH, 0.035);
    for (let i = 0; i < 20; i++) tick([bayX, hY + 0.005, hZ], JAW_PINCH, 0.025);
    // Open jaws and retract cleanly to prove the sled stays physically latched without robot holding it
    for (let i = 0; i < 16; i++) tick([bayX, hY + 0.002, hZ], JAW_OPEN, 0.03);
    moveLinear([bayX, hY + 0.002, hZ], [bayX, 0.80, hZ + 0.03], 24, JAW_OPEN, 0.045);

    const finalState = nvme.getState();
    const faultyPos = engine.bodies.get('nvme-sled').rb.translation();
    const sparePos = engine.bodies.get('nvme-sled-spare').rb.translation();

    return {
        initialState,
        extractedConnected,
        faultyExtractedY,
        finalState,
        peakForceN,
        faultyFinalPos: [faultyPos.x, faultyPos.y, faultyPos.z],
        spareFinalPos: [sparePos.x, sparePos.y, sparePos.z],
        seatErrorM: Math.hypot(sparePos.x - bayX, sparePos.y - seatY, sparePos.z - seatZ),
        causalityOk: auditor.report().passed,
    };
}
