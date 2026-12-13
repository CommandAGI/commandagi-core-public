/**
 * Physically Coupled Interactive Mechanisms across Embodied Domains
 * for CommandAGI's shared open-source simulation kernel.
 *
 * Pure ES module — zero DOM dependencies, zero external npm dependencies,
 * deterministic, strict SI units (m, kg, s, N, Pa, J, W, K, Ohm, V, A, m^3, rad).
 *
 * Built cleanly on top of:
 *   - `./physical-mechanics.js` (MATERIALS, StribeckFrictionModel, ThinShellPaperSheet,
 *     solveDcCircuit, ThermalNodeModel, FluidTransferModel, CausalityAuditor)
 *   - `./modal-acoustics.js`    (CoupledPianoAcousticModel, ModalAcousticEngine,
 *     plateModes, beamModes, stringModes)
 *   - `./surface-writing.js`    (SurfaceWritingEngine, WRITING_MEDIA, PAPER_PROFILES,
 *     createToolState)
 *
 * Exports:
 *   - AcousticPianoMechanism
 *   - WrittenExamMechanism
 *   - ElectronicsWorkbenchMechanism
 *   - ScientificLabMechanism
 *   - EverydayArticulatedMechanism
 *   - DomainMechanismSuite
 *   - createDomainMechanisms
 */

import { DrumKit, NvmeBay, OilPainting } from './workplace-extensions.js';
import {
    MATERIALS,
    StribeckFrictionModel,
    ThinShellPaperSheet,
    solveDcCircuit,
    ThermalNodeModel,
    FluidTransferModel,
    CausalityAuditor,
} from './physical-mechanics.js';

import {
    CoupledPianoAcousticModel,
    ModalAcousticEngine,
    plateModes,
    beamModes,
    stringModes,
} from './modal-acoustics.js';

import {
    SurfaceWritingEngine,
    WRITING_MEDIA,
    PAPER_PROFILES,
    createToolState,
} from './surface-writing.js';

// ---------------------------------------------------------------------------
// Internal helpers (pure math, SI constants, body-map extraction)
// ---------------------------------------------------------------------------

const GRAVITY_STANDARD = 9.80665; // m/s^2
const TAU = Math.PI * 2;
const CLEARANCE_CONTACT_THRESHOLD_M = 0.0002;

function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
}

function finiteOr(v, fallback = 0) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
}

function getBodyEntry(bodyMap, candidates) {
    if (!bodyMap) return null;
    const isMap = typeof bodyMap.get === 'function';
    for (let i = 0; i < candidates.length; i++) {
        const key = candidates[i];
        const entry = isMap ? bodyMap.get(key) : bodyMap[key];
        if (entry) return { id: key, body: entry };
    }
    return null;
}

function extractVec3(body, keys) {
    if (!body || typeof body !== 'object') return null;
    for (let i = 0; i < keys.length; i++) {
        const v = body[keys[i]];
        if (Array.isArray(v) && v.length >= 3) {
            return [finiteOr(v[0]), finiteOr(v[1]), finiteOr(v[2])];
        }
        if (v && typeof v === 'object' && ('x' in v || 'y' in v || 'z' in v)) {
            return [finiteOr(v.x), finiteOr(v.y), finiteOr(v.z)];
        }
    }
    return null;
}

function extractQuat(body) {
    if (!body || typeof body !== 'object') return null;
    const q = body.quat ?? body.rot ?? body.rotation ?? body.orientation;
    if (Array.isArray(q) && q.length >= 4) {
        return [finiteOr(q[0]), finiteOr(q[1]), finiteOr(q[2]), finiteOr(q[3], 1)];
    }
    if (q && typeof q === 'object' && 'w' in q) {
        return [finiteOr(q.x), finiteOr(q.y), finiteOr(q.z), finiteOr(q.w, 1)];
    }
    return null;
}

function rotateVecByQuat(v, q) {
    const [vx, vy, vz] = v;
    const [qx, qy, qz, qw] = q;
    const tx = 2 * (qy * vz - qz * vy);
    const ty = 2 * (qz * vx - qx * vz);
    const tz = 2 * (qx * vy - qy * vx);
    return [
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    ];
}

function quatToYawZ(q) {
    if (!q) return 0;
    const [x, y, z, w] = q;
    const siny = 2 * (w * z + x * y);
    const cosy = 1 - 2 * (y * y + z * z);
    return Math.atan2(siny, cosy);
}

function quatToPitchX(q) {
    if (!q) return 0;
    const [x, y, z, w] = q;
    const sinp = 2 * (w * x + y * z);
    const cosp = 1 - 2 * (x * x + y * y);
    return Math.atan2(sinp, cosp);
}

function lookupContactForceN(contactForces, bodyId) {
    if (!contactForces) return 0;
    if (typeof contactForces.get === 'function') {
        const v = contactForces.get(bodyId);
        if (typeof v === 'number') return Math.max(0, v);
        if (v && typeof v === 'object') return Math.max(0, finiteOr(v.normalForceN ?? v.forceN ?? v.fn));
        return 0;
    }
    if (Array.isArray(contactForces)) {
        let sum = 0;
        for (let i = 0; i < contactForces.length; i++) {
            const c = contactForces[i];
            if (!c) continue;
            if (c.bodyId === bodyId || c.bodyA === bodyId || c.bodyB === bodyId) {
                sum += Math.max(0, finiteOr(c.normalForceN ?? c.forceN ?? c.fn));
            }
        }
        return sum;
    }
    if (typeof contactForces === 'object') {
        const v = contactForces[bodyId];
        if (typeof v === 'number') return Math.max(0, v);
        if (v && typeof v === 'object') return Math.max(0, finiteOr(v.normalForceN ?? v.forceN ?? v.fn));
    }
    return 0;
}

function rmsOfBuffer(buf) {
    if (!buf || buf.length === 0) return 0;
    let sumSq = 0;
    for (let i = 0; i < buf.length; i++) {
        sumSq += buf[i] * buf[i];
    }
    return Math.sqrt(sumSq / buf.length);
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const BLACK_PITCH_CLASSES = new Set([1, 3, 6, 8, 10]);

function midiToName(midi) {
    const pc = ((midi % 12) + 12) % 12;
    const oct = Math.floor(midi / 12) - 1;
    return `${NOTE_NAMES[pc]}${oct}`;
}

// ---------------------------------------------------------------------------
// 1. AcousticPianoMechanism
// ---------------------------------------------------------------------------

/**
 * Physically coupled acoustic studio piano mechanism.
 *
 * Couples physical key depression displacement (m) and downward strike velocity (m/s)
 * to `CoupledPianoAcousticModel`:
 *  - Hammer escapement trips ONLY when downward travel crosses `escapementThresholdM` (>= 0.005 m)
 *    with downward velocity `>= minStrikeVelocityMps` (>= 0.02 m/s).
 *  - Slow silent depression lifts the key's damper without firing the hammer (allowing true
 *    silent sympathetic resonance).
 *  - Double-escapement hysteresis requires key release below `resetThresholdM` before re-striking.
 *  - Tracks `pressedNotes`, `noteEvents`, `sustainPedal`, `sympatheticEnergy`, and renders
 *    live audio blocks via `renderAudio(nSamples)`.
 */
export class AcousticPianoMechanism {
    constructor(options = {}) {
        this.minMidi = Math.trunc(options.minMidi ?? 53); // F3
        this.maxMidi = Math.trunc(options.maxMidi ?? 74); // D5 (22 keys inclusive)
        if (this.maxMidi < this.minMidi) {
            throw new Error(`AcousticPianoMechanism requires maxMidi >= minMidi (${this.minMidi}..${this.maxMidi})`);
        }

        this.sampleRate = options.sampleRate ?? 48000;
        this.escapementThresholdM = finiteOr(options.escapementThresholdM, 0.005); // 5 mm escapement let-off
        this.resetThresholdM = finiteOr(options.resetThresholdM, 0.0022); // double-escapement re-arm
        this.damperLiftThresholdM = finiteOr(options.damperLiftThresholdM, 0.002); // 2 mm damper lift
        this.keyTravelM = finiteOr(options.keyTravelM, 0.010); // 10 mm full key dip
        this.minStrikeVelocityMps = finiteOr(options.minStrikeVelocityMps, 0.02); // 20 mm/s minimum hammer strike
        this.maxStrikeVelocityMps = finiteOr(options.maxStrikeVelocityMps, 0.90); // 0.9 m/s fortissimo dip
        this.pedalMaxTravelM = finiteOr(options.pedalMaxTravelM, 0.028); // 28 mm sustain pedal throw
        this.position = Array.isArray(options.position) ? [...options.position] : [0, 0.45, 0.74];

        this.acousticModel = new CoupledPianoAcousticModel({
            sampleRate: this.sampleRate,
            minMidi: this.minMidi,
            maxMidi: this.maxMidi,
            nPartials: options.nPartials ?? 12,
            sympatheticCouplingGain: options.sympatheticCouplingGain ?? 4.5,
            sympatheticTolerance: options.sympatheticTolerance ?? 0.015,
            soundboard: options.soundboard,
        });

        // Precompute physical keybed / case structural modes for optional ModalAcousticEngine thump coupling
        this.keybedModes = plateModes({
            length: 1.38,
            width: 0.36,
            thickness: 0.024,
            density: MATERIALS.oak_wood.density,
            youngsModulus: MATERIALS.oak_wood.youngsModulus,
            poissonRatio: MATERIALS.oak_wood.poissonRatio,
            lossFactor: MATERIALS.oak_wood.lossFactor,
            maxM: 3,
            maxN: 3,
        });
        this.keyLeverModes = beamModes({
            length: 0.38,
            area: 0.022 * 0.014,
            inertia: (0.022 * Math.pow(0.014, 3)) / 12,
            density: MATERIALS.sitka_spruce.density,
            youngsModulus: MATERIALS.sitka_spruce.youngsModulus,
            lossFactor: MATERIALS.sitka_spruce.lossFactor,
            nModes: 3,
            boundary: 'simply_supported',
        });

        // Per-key physical state map
        this.keys = new Map();
        for (let midi = this.minMidi; midi <= this.maxMidi; midi++) {
            const pc = ((midi % 12) + 12) % 12;
            const str = this.acousticModel.strings.get(midi);
            this.keys.set(midi, {
                midi,
                name: midiToName(midi),
                isBlack: BLACK_PITCH_CLASSES.has(pc),
                fundamentalFreq: str ? str.spec.fundamentalFreq : 440 * Math.pow(2, (midi - 69) / 12),
                displacementM: 0,
                prevDisplacementM: 0,
                velocityMps: 0,
                restZ: null,
                escapementTripped: false,
                damperRaised: false,
                bottomedOut: false,
                strikeCount: 0,
                lastStrikeTime: -Infinity,
            });
        }

        this.timeS = 0;
        this.sustainPedal = 0;
        this._pedalRestZ = null;
        this.pressedNotes = [];
        this.noteEvents = [];
        this.sympatheticEnergy = 0;
        this.lastAudioRms = 0;
        this._directlyStruck = new Set();
        this._pendingCausalRecords = [];
        this._audioRegistered = new WeakSet();
    }

    get keyCount() {
        return this.keys.size;
    }

    /**
     * Step physical key action & sustain pedal directly from displacements/velocities.
     *
     * @param {object} params
     * @param {Map<number,number>|Record<string|number,number>} [params.keyDisplacements] - Downward dip in meters
     * @param {Map<number,number>|Record<string|number,number>} [params.keyVelocities]    - Downward velocity in m/s
     * @param {number|boolean} [params.sustainPedalPos] - Sustain pedal position in [0, 1] (or boolean)
     * @param {number} [params.dt=1/120] - Timestep in seconds
     * @param {ModalAcousticEngine|null} [params.audioEngine] - Optional acoustic engine for keybed thump
     */
    stepPhysics({
        keyDisplacements = null,
        keyVelocities = null,
        sustainPedalPos = undefined,
        dt = 1 / 120,
        audioEngine = null,
    } = {}) {
        const safeDt = Math.max(1e-6, finiteOr(dt, 1 / 120));
        this.timeS += safeDt;

        if (sustainPedalPos !== undefined && sustainPedalPos !== null) {
            const p = typeof sustainPedalPos === 'boolean'
                ? (sustainPedalPos ? 1.0 : 0.0)
                : clamp(finiteOr(sustainPedalPos, 0), 0, 1);
            this.sustainPedal = p;
            this.acousticModel.setSustainPedal(p);
        }

        const getVal = (src, midi) => {
            if (!src) return undefined;
            if (typeof src.get === 'function') {
                return src.get(midi) ?? src.get(String(midi));
            }
            if (midi in src) return src[midi];
            const k = String(midi);
            if (k in src) return src[k];
            return undefined;
        };

        const newEvents = [];
        const pressed = [];

        for (const [midi, key] of this.keys) {
            key.prevDisplacementM = key.displacementM;
            const rawDisp = getVal(keyDisplacements, midi);
            const disp = rawDisp !== undefined ? clamp(finiteOr(rawDisp, 0), -0.005, this.keyTravelM * 1.25) : key.displacementM;
            const rawVel = getVal(keyVelocities, midi);
            const vel = rawVel !== undefined
                ? finiteOr(rawVel, 0)
                : (disp - key.prevDisplacementM) / safeDt;

            key.displacementM = disp;
            key.velocityMps = vel;

            // 1. Individual felt damper tracks physical key travel
            const shouldRaiseDamper = disp >= this.damperLiftThresholdM;
            if (shouldRaiseDamper !== key.damperRaised) {
                key.damperRaised = shouldRaiseDamper;
                if (shouldRaiseDamper) {
                    this.acousticModel.setDamper(midi, true);
                } else {
                    this.acousticModel.releaseKey(midi);
                }
            }

            // 2. Escapement re-arming (double-escapement repetition level)
            if (key.escapementTripped && disp <= this.resetThresholdM) {
                key.escapementTripped = false;
            }

            // 3. Strict physical hammer actuation:
            //    ONLY fires when physical downward travel crosses escapementThresholdM (>= 0.005 m)
            //    with positive downward strike velocity >= minStrikeVelocityMps (>= 0.02 m/s).
            if (
                !key.escapementTripped &&
                disp >= this.escapementThresholdM &&
                vel >= this.minStrikeVelocityMps
            ) {
                key.escapementTripped = true;
                key.strikeCount += 1;
                key.lastStrikeTime = this.timeS;

                const normVel = clamp(
                    (vel - this.minStrikeVelocityMps * 0.5) /
                    Math.max(0.05, this.maxStrikeVelocityMps - this.minStrikeVelocityMps * 0.5),
                    0.04,
                    1.0,
                );

                const strikeRes = this.acousticModel.strikeKey(midi, normVel, { raiseDamper: true });
                this._directlyStruck.add(midi);

                const ev = {
                    midi,
                    name: key.name,
                    velocity: normVel,
                    velocityMps: vel,
                    displacementM: disp,
                    hammerHardness: strikeRes ? strikeRes.hammerHardness : 1.0,
                    t: this.timeS,
                };
                this.noteEvents.push(ev);
                newEvents.push(ev);

                this._pendingCausalRecords.push({
                    channel: 'piano_note',
                    sourceId: `piano-key-${midi}`,
                    targetId: `piano-string-${midi}`,
                    magnitude: vel,
                    detail: { midi, displacementM: disp, velocityMps: vel, normVel },
                    time: this.timeS,
                });
            }

            // 4. Optional physical keybed bottom-out impact excitation on attached ModalAcousticEngine
            const isBottomed = disp >= this.keyTravelM * 0.96;
            if (isBottomed && !key.bottomedOut && vel > 0.04 && audioEngine) {
                this._ensureAudioRegistered(audioEngine);
                const keyFrac = (midi - this.minMidi) / Math.max(1, this.maxMidi - this.minMidi);
                audioEngine.exciteImpulse('piano-keybed', Math.min(18, vel * 22), [keyFrac, 0.5], 0.0025);
            }
            key.bottomedOut = isBottomed;

            if (disp >= this.escapementThresholdM) {
                pressed.push(midi);
            }
        }

        this.pressedNotes = pressed;
        this._refreshSympatheticEnergy();

        return {
            timeS: this.timeS,
            pressedNotes: this.pressedNotes,
            newEvents,
            sustainPedal: this.sustainPedal,
            sympatheticEnergy: this.sympatheticEnergy,
        };
    }

    _ensureAudioRegistered(audioEngine) {
        if (!audioEngine || this._audioRegistered.has(audioEngine)) return;
        if (typeof audioEngine.registerBody === 'function') {
            if (!audioEngine.bodies || !audioEngine.bodies.has('piano-soundboard')) {
                audioEngine.registerBody('piano-soundboard', {
                    position: this.position,
                    source: { renderBlock: n => this.renderAudio(n) },
                    radiationGain: 1.0,
                });
            }
            if (!audioEngine.bodies || !audioEngine.bodies.has('piano-keybed')) {
                audioEngine.registerBody('piano-keybed', {
                    modes: this.keybedModes,
                    position: this.position,
                    radiationGain: 0.35,
                });
            }
        }
        this._audioRegistered.add(audioEngine);
    }

    /**
     * Bind directly to SimEngine rigid-body states (`bodyMap`), deriving physical key
     * depressions & velocities from real body Z positions / vertical velocities.
     */
    updateFromBodies(bodyMap, dt = 1 / 120, audioEngine = null) {
        if (audioEngine) this._ensureAudioRegistered(audioEngine);
        const keyDisplacements = new Map();
        const keyVelocities = new Map();

        for (const [midi, key] of this.keys) {
            const found = getBodyEntry(bodyMap, [
                `piano-key-${midi}`,
                `piano_key_${midi}`,
                `key-${midi}`,
                `key_${midi}`,
                `piano-key-${key.name}`,
                `key-${key.name}`,
            ]);
            if (!found) continue;
            const b = found.body;
            const pos = extractVec3(b, ['pos', 'position', 'at']);
            const vel = extractVec3(b, ['vel', 'velocity', 'linvel']);

            if (typeof b.displacementM === 'number') {
                keyDisplacements.set(midi, b.displacementM);
            } else if (pos) {
                if (key.restZ === null) {
                    key.restZ = finiteOr(b.restZ, pos[2]);
                }
                keyDisplacements.set(midi, key.restZ - pos[2]);
            }

            if (typeof b.velocityMps === 'number') {
                keyVelocities.set(midi, b.velocityMps);
            } else if (vel) {
                keyVelocities.set(midi, -vel[2]);
            }
        }

        let sustainPedalPos;
        const pedalFound = getBodyEntry(bodyMap, [
            'piano-pedal-sustain',
            'piano_pedal_sustain',
            'sustain-pedal',
            'sustain_pedal',
            'pedal-sustain',
        ]);
        if (pedalFound) {
            const pb = pedalFound.body;
            if (typeof pb.sustainPedal === 'number') {
                sustainPedalPos = pb.sustainPedal;
            } else if (typeof pb.depressionM === 'number') {
                sustainPedalPos = clamp(pb.depressionM / this.pedalMaxTravelM, 0, 1);
            } else {
                const pos = extractVec3(pb, ['pos', 'position', 'at']);
                if (pos) {
                    if (this._pedalRestZ === null) {
                        this._pedalRestZ = finiteOr(pb.restZ, pos[2]);
                    }
                    sustainPedalPos = clamp((this._pedalRestZ - pos[2]) / this.pedalMaxTravelM, 0, 1);
                }
            }
        }

        return this.stepPhysics({
            keyDisplacements,
            keyVelocities,
            sustainPedalPos,
            dt,
            audioEngine,
        });
    }

    _refreshSympatheticEnergy() {
        let symp = 0;
        const pressedSet = new Set(this.pressedNotes);
        for (const [midi] of this.keys) {
            const e = this.acousticModel.getStringEnergy(midi);
            if (this._directlyStruck.has(midi)) {
                if (e < 1e-18 && !pressedSet.has(midi)) {
                    this._directlyStruck.delete(midi);
                }
            } else {
                symp += e;
            }
        }
        this.sympatheticEnergy = symp;
        return symp;
    }

    /**
     * Render `nSamples` of physically coupled piano audio via `CoupledPianoAcousticModel`.
     * Updates `sympatheticEnergy` and `lastAudioRms`.
     *
     * @param {number} nSamples
     * @returns {Float32Array}
     */
    renderAudio(nSamples = 1024) {
        const count = Math.max(1, Math.trunc(nSamples));
        const block = this.acousticModel.renderBlock(count);
        this.lastAudioRms = rmsOfBuffer(block);
        this._refreshSympatheticEnergy();
        return block;
    }

    /**
     * Inspect string physical modal parameters derived from `stringModes` for any MIDI note.
     */
    getStringModes(midi, hammerHardness = 1.0) {
        const str = this.acousticModel.strings.get(midi);
        if (!str) return [];
        return stringModes({
            length: str.spec.length,
            tension: str.spec.tension,
            linearDensity: str.spec.linearDensity,
            stiffnessB: str.spec.stiffnessB,
            strikePosRatio: str.spec.strikePosRatio,
            hammerHardness,
            lossFactor: str.spec.lossFactor,
            nModes: this.acousticModel.nPartials,
        });
    }

    reset() {
        this.acousticModel.reset();
        this.timeS = 0;
        this.sustainPedal = 0;
        this.pressedNotes = [];
        this.noteEvents = [];
        this.sympatheticEnergy = 0;
        this.lastAudioRms = 0;
        this._directlyStruck.clear();
        this._pendingCausalRecords = [];
        for (const key of this.keys.values()) {
            key.displacementM = 0;
            key.prevDisplacementM = 0;
            key.velocityMps = 0;
            key.escapementTripped = false;
            key.damperRaised = false;
            key.bottomedOut = false;
            key.strikeCount = 0;
            key.lastStrikeTime = -Infinity;
        }
    }

    getState() {
        return {
            minMidi: this.minMidi,
            maxMidi: this.maxMidi,
            keyCount: this.keys.size,
            timeS: this.timeS,
            pressedNotes: [...this.pressedNotes],
            noteEventCount: this.noteEvents.length,
            lastNoteEvent: this.noteEvents.length > 0 ? this.noteEvents[this.noteEvents.length - 1] : null,
            sustainPedal: this.sustainPedal,
            sympatheticEnergy: this.sympatheticEnergy,
            lastAudioRms: this.lastAudioRms,
        };
    }

    consumeCausalRecords() {
        const out = this._pendingCausalRecords;
        this._pendingCausalRecords = [];
        return out;
    }
}

// ---------------------------------------------------------------------------
// 2. WrittenExamMechanism
// ---------------------------------------------------------------------------

const TOOL_KIND_TO_MEDIUM = Object.freeze({
    'hex-pencil': 'graphite_hb',
    hex_pencil: 'graphite_hb',
    pencil: 'graphite_hb',
    graphite_hb: 'graphite_hb',
    'pencil-2b': 'graphite_2b',
    graphite_2b: 'graphite_2b',
    ballpoint: 'ballpoint_ink',
    'ballpoint-pen': 'ballpoint_ink',
    ballpoint_ink: 'ballpoint_ink',
    pen: 'ballpoint_ink',
    fountain_ink: 'fountain_ink',
    'fountain-pen': 'fountain_ink',
    marker: 'whiteboard_marker',
    whiteboard_marker: 'whiteboard_marker',
    oil_brush: 'oil_brush',
    'rubber-eraser': 'rubber_eraser',
    rubber_eraser: 'rubber_eraser',
    eraser: 'rubber_eraser',
});

/**
 * Physically coupled written examination booklet mechanism.
 *
 * Couples a multi-page `ThinShellPaperSheet` + `SurfaceWritingEngine` (`exam_grid` paper)
 * anchored to a world-space desk rectangle `{ centerX, centerY, surfaceZ, widthM, heightM }`
 * to dynamic physical writing implements (`hex-pencil`, `rubber-eraser`, etc.).
 *
 * Strict Physical Causality:
 *   - Hovering tips (`zClearanceM > 0.0002 m`) or insufficient downward force
 *     (`normalForceN < media.minForceN`) deposit ZERO pigment and cause ZERO wear.
 */
export class WrittenExamMechanism {
    constructor(options = {}) {
        const rect = options.rect ?? {};
        const widthM = finiteOr(options.widthM ?? rect.widthM, 0.210); // A4 width
        const heightM = finiteOr(options.heightM ?? rect.heightM, 0.297); // A4 height
        this.rect = {
            centerX: finiteOr(options.centerX ?? rect.centerX, 0.0),
            centerY: finiteOr(options.centerY ?? rect.centerY, 0.0),
            surfaceZ: finiteOr(options.surfaceZ ?? rect.surfaceZ, 0.75),
            widthM,
            heightM,
        };

        this.paperProfile = options.paperProfile ?? PAPER_PROFILES.exam_grid;
        this.pageCount = Math.max(1, Math.trunc(options.pageCount ?? 4));
        const resX = Math.max(32, Math.trunc(options.resX ?? 280));
        const resY = Math.max(32, Math.trunc(options.resY ?? Math.round(resX * (heightM / widthM))));

        this.writingEngine = new SurfaceWritingEngine({
            widthM,
            heightM,
            resX,
            resY,
            pageCount: this.pageCount,
            paperProfile: this.paperProfile,
            seed: options.seed ?? 2026,
        });

        this.paperSheets = [];
        for (let i = 0; i < this.pageCount; i++) {
            this.paperSheets.push(new ThinShellPaperSheet({
                width: widthM,
                height: heightM,
                material: 'bond_paper',
            }));
        }

        // Default physical tool states
        this.toolStates = new Map([
            ['hex-pencil', createToolState('graphite_hb')],
            ['rubber-eraser', createToolState('rubber_eraser')],
        ]);

        this._prevContactPos = new Map();
        this.timeS = 0;
        this.totalMarks = 0;
        this.totalErasures = 0;
        this.rejectedHoverSteps = 0;
        this.lastContactResult = null;
        this._dirtyVisual = true;
        this._pendingCausalRecords = [];
    }

    get paperSheet() {
        return this.paperSheets[this.writingEngine.activePage];
    }

    get activePage() {
        return this.writingEngine.activePage;
    }

    _resolveTool(toolKind = 'hex-pencil') {
        const key = String(toolKind || 'hex-pencil');
        const mediumId = TOOL_KIND_TO_MEDIUM[key] ?? (WRITING_MEDIA[key] ? key : 'graphite_hb');
        const media = WRITING_MEDIA[mediumId];
        if (!this.toolStates.has(key)) {
            this.toolStates.set(key, createToolState(mediumId));
        }
        return { key, mediumId, media, toolState: this.toolStates.get(key) };
    }

    /**
     * Transform world 3D tip position into sheet coordinates (xM, yM) and vertical clearance.
     */
    worldToSheet(tipWorldPos) {
        const wx = Array.isArray(tipWorldPos) ? finiteOr(tipWorldPos[0]) : finiteOr(tipWorldPos?.x);
        const wy = Array.isArray(tipWorldPos) ? finiteOr(tipWorldPos[1]) : finiteOr(tipWorldPos?.y);
        const wz = Array.isArray(tipWorldPos) ? finiteOr(tipWorldPos[2]) : finiteOr(tipWorldPos?.z);
        const xM = wx - (this.rect.centerX - this.rect.widthM * 0.5);
        const yM = wy - (this.rect.centerY - this.rect.heightM * 0.5);
        const zClearanceM = wz - this.rect.surfaceZ;
        const margin = 0.012;
        const onSheet = xM >= -margin && xM <= this.rect.widthM + margin &&
            yM >= -margin && yM <= this.rect.heightM + margin;
        return { xM, yM, zClearanceM, onSheet };
    }

    /**
     * Apply physical tip contact from a writing implement or eraser.
     * Enforces strict physical causality: hovering or insufficient normal force deposits ZERO pigment.
     */
    updateFromContact({
        toolKind = 'hex-pencil',
        tipWorldPos,
        tipVelWorld = null,
        normalForceN = 0,
        tiltRad = 0,
        azimuthRad = 0,
        dt = 1 / 120,
        advanceClock = true,
        zClearanceM = undefined,
    } = {}) {
        const safeDt = Math.max(1e-6, finiteOr(dt, 1 / 120));
        if (advanceClock) {
            this.timeS += safeDt;
            this.writingEngine.step(safeDt);
        }

        const { key, mediumId, media, toolState } = this._resolveTool(toolKind);
        if (!tipWorldPos) {
            this._prevContactPos.delete(key);
            return { contacted: false, marked: false, erased: false, depositedMassUg: 0, reason: 'missing_position' };
        }

        const mapped = this.worldToSheet(tipWorldPos);
        const effClearance = zClearanceM !== undefined && zClearanceM !== null
            ? finiteOr(zClearanceM, Infinity)
            : mapped.zClearanceM;
        const effForceN = Math.max(0, finiteOr(normalForceN, 0));

        // STRICT PHYSICAL CAUSALITY GUARD
        if (!mapped.onSheet || effClearance > CLEARANCE_CONTACT_THRESHOLD_M || effForceN < media.minForceN) {
            this._prevContactPos.delete(key);
            this.rejectedHoverSteps += 1;
            const res = {
                contacted: false,
                marked: false,
                erased: false,
                depositedMassUg: 0,
                removedOpacity: 0,
                frictionForceN: 0,
                acousticExcitation: 0,
                zClearanceM: effClearance,
                normalForceN: effForceN,
                onSheet: mapped.onSheet,
                indentationM: 0,
            };
            this.lastContactResult = res;
            return res;
        }

        const prev = this._prevContactPos.get(key) ?? null;
        let velXY = null;
        if (Array.isArray(tipVelWorld) && tipVelWorld.length >= 2) {
            velXY = [finiteOr(tipVelWorld[0]), finiteOr(tipVelWorld[1])];
        } else if (tipVelWorld && typeof tipVelWorld === 'object') {
            velXY = [finiteOr(tipVelWorld.x ?? tipVelWorld.vx), finiteOr(tipVelWorld.y ?? tipVelWorld.vy)];
        } else if (prev) {
            velXY = [(mapped.xM - prev.xM) / safeDt, (mapped.yM - prev.yM) / safeDt];
        } else {
            velXY = [0, 0];
        }
        const speed = Math.hypot(velXY[0], velXY[1]);

        // Couple downward stylus force to Kirchhoff-Love thin-shell paper sheet indentation
        const indentInfo = this.paperSheet.indentAt(mapped.xM, mapped.yM, effForceN, {
            tipRadius: toolState.tipRadiusM,
            persistEmboss: media.category !== 'eraser',
        });

        let result;
        if (media.category === 'eraser' || media.eraseRate > 0) {
            // Interpolate continuous eraser sweep along segment so wide motion steps leave no gaps
            const baseR = toolState.tipRadiusM || media.baseRadiusM;
            let totalRemoved = 0;
            let totalCrumbs = 0;
            let lastFriction = 0;
            let lastAcoustic = 0;

            if (prev) {
                const segDist = Math.hypot(mapped.xM - prev.xM, mapped.yM - prev.yM);
                const subSteps = clamp(Math.ceil(segDist / Math.max(0.001, baseR * 0.35)), 1, 24);
                const subDt = safeDt / subSteps;
                const segSpeed = Math.max(speed, segDist / safeDt);
                for (let s = 1; s <= subSteps; s++) {
                    const t = s / subSteps;
                    const sx = prev.xM + (mapped.xM - prev.xM) * t;
                    const sy = prev.yM + (mapped.yM - prev.yM) * t;
                    const er = this.writingEngine.applyEraserContact({
                        xM: sx,
                        yM: sy,
                        radiusM: baseR,
                        normalForceN: effForceN,
                        velMps: segSpeed,
                        dt: subDt,
                        zClearanceM: effClearance,
                        toolState,
                    });
                    totalRemoved += er.removedOpacity;
                    totalCrumbs += er.crumbCount;
                    lastFriction = er.frictionForceN;
                    lastAcoustic = er.acousticExcitation;
                }
            } else {
                const er = this.writingEngine.applyEraserContact({
                    xM: mapped.xM,
                    yM: mapped.yM,
                    radiusM: baseR,
                    normalForceN: effForceN,
                    velXY,
                    dt: safeDt,
                    zClearanceM: effClearance,
                    toolState,
                });
                totalRemoved = er.removedOpacity;
                totalCrumbs = er.crumbCount;
                lastFriction = er.frictionForceN;
                lastAcoustic = er.acousticExcitation;
            }

            const erased = totalRemoved > 1e-6;
            if (erased) {
                this.totalErasures += 1;
                this._dirtyVisual = true;
                this._pendingCausalRecords.push({
                    channel: 'exam_erasure',
                    sourceId: key,
                    targetId: `exam-page-${this.activePage}`,
                    magnitude: effForceN,
                    detail: { removedOpacity: totalRemoved, crumbCount: totalCrumbs },
                    time: this.timeS,
                });
            }
            result = {
                contacted: true,
                marked: false,
                erased,
                depositedMassUg: 0,
                removedOpacity: totalRemoved,
                crumbCount: totalCrumbs,
                frictionForceN: lastFriction,
                acousticExcitation: lastAcoustic,
                zClearanceM: effClearance,
                normalForceN: effForceN,
                onSheet: true,
                indentationM: indentInfo.deflectionM,
            };
        } else {
            const tipRes = this.writingEngine.applyTipContact({
                xM: mapped.xM,
                yM: mapped.yM,
                zClearanceM: effClearance,
                normalForceN: effForceN,
                velXY,
                tiltRad: finiteOr(tiltRad, 0),
                azimuthRad: finiteOr(azimuthRad, 0),
                medium: mediumId,
                dt: safeDt,
                toolState,
                prevXM: prev ? prev.xM : null,
                prevYM: prev ? prev.yM : null,
            });

            if (tipRes.marked) {
                this.totalMarks += 1;
                this._dirtyVisual = true;
                this._pendingCausalRecords.push({
                    channel: 'exam_writing',
                    sourceId: key,
                    targetId: `exam-page-${this.activePage}`,
                    magnitude: effForceN,
                    detail: { depositedMassUg: tipRes.depositedMassUg, strokeWidthMm: tipRes.strokeWidthMm },
                    time: this.timeS,
                });
            }
            result = {
                contacted: true,
                marked: tipRes.marked,
                erased: false,
                depositedMassUg: tipRes.depositedMassUg,
                strokeWidthMm: tipRes.strokeWidthMm,
                frictionForceN: tipRes.frictionForceN,
                acousticExcitation: tipRes.acousticExcitation,
                zClearanceM: effClearance,
                normalForceN: effForceN,
                onSheet: true,
                indentationM: indentInfo.deflectionM,
            };
        }

        this._prevContactPos.set(key, { xM: mapped.xM, yM: mapped.yM });
        this.lastContactResult = result;
        return result;
    }

    /**
     * Bind directly to SimEngine rigid-body map & contact normal forces.
     */
    updateFromBodies(bodyMap, contactForces = null, dt = 1 / 120) {
        const tools = [
            { toolKind: 'hex-pencil', ids: ['hex-pencil', 'hex_pencil', 'pencil', 'pencil-hb'], defaultTipOffset: [.088,0,0] },
            { toolKind: 'rubber-eraser', ids: ['rubber-eraser', 'rubber_eraser', 'eraser'], defaultTipOffset: [0,0,-.0055] },
            { toolKind: 'ballpoint-pen', ids: ['ballpoint-pen', 'ballpoint_pen', 'pen'], defaultTipOffset: [0, 0, -0.072] },
        ];

        const results = {};
        let anyFound = false;

        for (let i = 0; i < tools.length; i++) {
            const spec = tools[i];
            const found = getBodyEntry(bodyMap, spec.ids);
            if (!found) continue;
            const advanceClock = !anyFound;
            anyFound = true;
            const b = found.body;
            const tipExplicit = extractVec3(b, ['tipWorldPos', 'tipPos']);
            let tipWorldPos = tipExplicit;
            let tiltRad = finiteOr(b.tiltRad, 0);
            let azimuthRad = finiteOr(b.azimuthRad, 0);

            if (!tipWorldPos) {
                const pos = extractVec3(b, ['pos', 'position', 'at']);
                if (pos) {
                    const q = extractQuat(b);
                    const offset = Array.isArray(b.tipLocalOffset) ? b.tipLocalOffset : spec.defaultTipOffset;
                    const worldOffset = q ? rotateVecByQuat(offset, q) : offset;
                    tipWorldPos = [pos[0] + worldOffset[0], pos[1] + worldOffset[1], pos[2] + worldOffset[2]];
                    if (q) {
                        // Body local +Z axis in world frame -> tilt away from vertical
                        const axis = rotateVecByQuat(offset.map(x=>x/Math.max(1e-9,Math.hypot(...offset))), q);
                        tiltRad = Math.acos(clamp(Math.abs(axis[2]), 0, 1));
                        azimuthRad = Math.atan2(axis[1], axis[0]);
                    }
                }
            }

            const vel = extractVec3(b, ['tipVelWorld', 'vel', 'velocity', 'linvel']);
            const forceFromMap = lookupContactForceN(contactForces, found.id);
            const normalForceN = forceFromMap > 0 ? forceFromMap : Math.max(0, finiteOr(b.normalForceN, 0));

            results[spec.toolKind] = this.updateFromContact({
                advanceClock, toolKind: spec.toolKind,
                tipWorldPos,
                tipVelWorld: vel,
                normalForceN,
                tiltRad,
                azimuthRad,
                dt,
            });
        }

        if (!anyFound) {
            const safeDt = Math.max(1e-6, finiteOr(dt, 1 / 120));
            this.timeS += safeDt;
            this.writingEngine.step(safeDt);
        }

        // The guide can keep the pencil resting on the sheet while the
        // gripped rubber is moving. Play the tool doing the most work.
        const contacts = Object.values(results).filter(r => r.contacted);
        if (contacts.length) this.lastContactResult = contacts.reduce((a, b) =>
            b.acousticExcitation > a.acousticExcitation ? b : a);
        return results;
    }

    /**
     * Advance physical page-curl / page-turn dynamics via `ThinShellPaperSheet.stepCurl`.
     *
     * @param {number} dt - Timestep in seconds
     * @param {number} [fingerPushTorque=0] - Applied turning torque about the book spine (N*m)
     */
    turnPage(dt = 1 / 60, fingerPushTorque = 0) {
        const sheet = this.paperSheet;
        const leverX = sheet.width * 0.85;
        const theta = sheet.hingeAngle;
        const torque = finiteOr(fingerPushTorque, 0);
        // Convert scalar spine torque into equivalent tangential finger contact force at outer edge
        const fTangential = leverX > 1e-6 ? torque / leverX : 0;
        const contact = Math.abs(fTangential) > 1e-9
            ? {
                position: [leverX, sheet.height * 0.5],
                force: [-fTangential * Math.sin(theta), 0, fTangential * Math.cos(theta)],
            }
            : null;

        const wasTurned = sheet.turned;
        const curl = sheet.stepCurl(dt, contact);
        this.writingEngine.setPageTurnAngle(curl.hingeAngleRad);

        let pageAdvanced = false;
        if (!wasTurned && curl.turned && this.writingEngine.activePage < this.pageCount - 1) {
            this.writingEngine.setActivePage(this.writingEngine.activePage + 1);
            this.writingEngine.setPageTurnAngle(0);
            this._prevContactPos.clear();
            this._dirtyVisual = true;
            pageAdvanced = true;
        }

        return {
            ...curl,
            activePage: this.writingEngine.activePage,
            pageCount: this.pageCount,
            pageAdvanced,
        };
    }

    renderPageRgb(pageIndex = this.writingEngine.activePage) {
        this._dirtyVisual = false;
        return this.writingEngine.renderPageRgb(pageIndex);
    }

    extractInkBoundingBoxes(pageIndex = this.writingEngine.activePage, options = {}) {
        return this.writingEngine.extractInkBoundingBoxes(pageIndex, options);
    }

    getStats(pageIndex = this.writingEngine.activePage) {
        const pageStats = this.writingEngine.getPageStats(pageIndex);
        const boxes = this.writingEngine.extractInkBoundingBoxes(pageIndex);
        const toolSnapshot = {};
        for (const [k, ts] of this.toolStates) {
            toolSnapshot[k] = {
                medium: ts.medium,
                tipRadiusM: ts.tipRadiusM,
                leadLengthM: ts.leadLengthM,
                totalDistanceM: ts.totalDistanceM,
                totalWornVolumeM3: ts.totalWornVolumeM3,
            };
        }
        return {
            ...pageStats,
            activePage: this.writingEngine.activePage,
            pageCount: this.pageCount,
            boundingBoxCount: boxes.length,
            totalMarks: this.totalMarks,
            totalErasures: this.totalErasures,
            rejectedHoverSteps: this.rejectedHoverSteps,
            curlState: this.paperSheet.curlState(),
            tools: toolSnapshot,
        };
    }

    getState() {
        return this.getStats();
    }

    consumeCausalRecords() {
        const out = this._pendingCausalRecords;
        this._pendingCausalRecords = [];
        return out;
    }
}

// ---------------------------------------------------------------------------
// 3. ElectronicsWorkbenchMechanism
// ---------------------------------------------------------------------------

/**
 * Physically coupled electronics workbench mechanism:
 *  - 830-tie-point solderless breadboard with 5 V DC rail, 220 Ohm current-limiting resistor,
 *    tactile push-button switch (physical plunger depression >= 1.5 mm closes switch),
 *    removable jumper wire (physical pin insertion), and forward/reverse-biased LED solved
 *    every step via exact MNA `solveDcCircuit(...)`.
 *  - Physical M3 fastener (`screwDepthM`, `rotations`, `fastenerSeated` at >= 4 turns with
 *    Phillips screwdriver engaged and Stribeck thread friction).
 *  - Lumped-element `ThermalNodeModel` soldering iron (`heaterPowerW`, `ironTempC`).
 */
export class ElectronicsWorkbenchMechanism {
    constructor(options = {}) {
        this.supplyVoltageV = finiteOr(options.supplyVoltageV, 5.0);
        this.seriesResistanceOhm = finiteOr(options.seriesResistanceOhm, 220.0);
        this.switchActuationM = finiteOr(options.switchActuationM, 0.0015); // 1.5 mm
        this.switchMaxTravelM = finiteOr(options.switchMaxTravelM, 0.0025);
        this.ledVf = finiteOr(options.ledVf, 2.0);
        this.ledOnResistance = finiteOr(options.ledOnResistance, 0.5);
        this.breadboardTiePoints = Math.trunc(options.breadboardTiePoints ?? 830);

        // Circuit physical input states
        this.switchDepressedM = 0;
        this.switchClosed = false;
        this.jumperInserted = options.jumperInserted !== undefined ? Boolean(options.jumperInserted) : true;
        this.ledReversed = Boolean(options.ledReversed ?? false);

        // M3 fastener physical state (0.5 mm ISO metric coarse pitch)
        this.threadPitchM = finiteOr(options.threadPitchM, 0.0005);
        this.seatedRotations = finiteOr(options.seatedRotations, 4.0);
        this.maxRotations = finiteOr(options.maxRotations, 8.0);
        this.screwRadiusM = 0.0015; // M3 nominal radius
        this.threadPreloadN = finiteOr(options.threadPreloadN, 12.0);
        this.threadViscousDamping = finiteOr(options.threadViscousDamping, 0.012); // N*m*s/rad
        this.rotations = 0;
        this.screwDepthM = 0;
        this.screwAngularVel = 0;
        this.screwEngaged = false;
        this.fastenerSeated = false;
        this._prevScrewYaw = null;
        this._frictionModel = new StribeckFrictionModel();

        // Soldering iron 2-node implicit ThermalNodeModel
        this.ambientC = finiteOr(options.ambientC, 22.0);
        const ambientK = this.ambientC + 273.15;
        this.heaterPowerW = Math.max(0, finiteOr(options.heaterPowerW, 0));
        this.thermalModel = new ThermalNodeModel({ ambientK });
        this.thermalModel.addNode('heater_core', {
            capacitanceJPerK: 1.6,
            temperatureC: this.ambientC,
            ambientK,
            ambientResistanceKPerW: 24.0,
            powerW: this.heaterPowerW,
        });
        this.thermalModel.addNode('iron_tip', {
            capacitanceJPerK: 1.15,
            temperatureC: this.ambientC,
            ambientK,
            ambientResistanceKPerW: 11.5,
            emissivity: 0.25,
            radiativeAreaM2: 1.5e-4,
            powerW: 0,
        });
        this.thermalModel.addResistance('heater_core', 'iron_tip', 0.5);

        this.timeS = 0;
        this._switchRestZ = null;
        this._pendingCausalRecords = [];
        this.circuitSolution = this._solveCircuit();
    }

    get seated() {
        return this.fastenerSeated;
    }

    get ironTempC() {
        return this.thermalModel.temperatureC('iron_tip');
    }

    _solveCircuit() {
        const ledAnode = this.ledReversed ? 'gnd' : 'r_out';
        const ledCathode = this.ledReversed ? 'r_out' : 'gnd';

        return solveDcCircuit({
            nodes: ['vcc', 'sw_out', 'jmp_out', 'r_out', 'gnd'],
            ground: 'gnd',
            voltageSources: [
                { id: 'V_5V', pos: 'vcc', neg: 'gnd', voltage: this.supplyVoltageV },
            ],
            switches: [
                {
                    id: 'SW_TACT',
                    a: 'vcc',
                    b: 'sw_out',
                    closed: this.switchClosed,
                    closedResistance: 0.05,
                    openResistance: 1e9,
                },
                {
                    id: 'JMP_WIRE',
                    a: 'sw_out',
                    b: 'jmp_out',
                    closed: this.jumperInserted,
                    closedResistance: 0.02,
                    openResistance: 1e9,
                },
            ],
            resistors: [
                {
                    id: 'R_220',
                    a: 'jmp_out',
                    b: 'r_out',
                    resistance: this.seriesResistanceOhm,
                },
            ],
            leds: [
                {
                    id: 'LED_1',
                    anode: ledAnode,
                    cathode: ledCathode,
                    vf: this.ledVf,
                    onResistance: this.ledOnResistance,
                    reverseResistance: 1e9,
                    minLitCurrentMa: 0.5,
                },
            ],
        });
    }

    /**
     * Advance breadboard circuit (exact MNA), M3 fastener thread dynamics, and soldering iron thermal RC model.
     */
    step({
        switchDepressedM = undefined,
        jumperInserted = undefined,
        ledReversed = undefined,
        screwTorqueNm = 0,
        screwEngaged = undefined,
        screwAngleDeltaRad = undefined,
        ironPowerW = undefined,
        dt = 1 / 60,
    } = {}) {
        const safeDt = Math.max(1e-6, finiteOr(dt, 1 / 60));
        this.timeS += safeDt;

        // 1. Tactile switch, jumper wire, LED polarity -> exact MNA DC solve
        const prevSwitchClosed = this.switchClosed;
        if (switchDepressedM !== undefined && switchDepressedM !== null) {
            this.switchDepressedM = clamp(finiteOr(switchDepressedM, 0), 0, this.switchMaxTravelM * 1.5);
        }
        this.switchClosed = this.switchDepressedM >= this.switchActuationM;

        if (jumperInserted !== undefined && jumperInserted !== null) {
            this.jumperInserted = Boolean(jumperInserted);
        }
        if (ledReversed !== undefined && ledReversed !== null) {
            this.ledReversed = Boolean(ledReversed);
        }

        const prevLit = this.circuitSolution?.ledStates?.[0]?.lit ?? false;
        this.circuitSolution = this._solveCircuit();
        const currLit = this.circuitSolution.ledStates[0]?.lit ?? false;

        if (currLit !== prevLit || this.switchClosed !== prevSwitchClosed) {
            this._pendingCausalRecords.push({
                channel: 'electronics_circuit',
                sourceId: 'SW_TACT',
                targetId: 'LED_1',
                magnitude: this.circuitSolution.ledStates[0]?.currentMa ?? 0,
                detail: {
                    switchDepressedM: this.switchDepressedM,
                    switchClosed: this.switchClosed,
                    jumperInserted: this.jumperInserted,
                    ledReversed: this.ledReversed,
                    lit: currLit,
                },
                time: this.timeS,
            });
        }

        // 2. Physical M3 fastener driven only when Phillips screwdriver tip is engaged in slot
        if (screwEngaged !== undefined && screwEngaged !== null) {
            this.screwEngaged = Boolean(screwEngaged);
        }
        const prevSeated = this.fastenerSeated;

        if (this.screwEngaged) {
            if (screwAngleDeltaRad !== undefined && screwAngleDeltaRad !== null) {
                const dTheta = finiteOr(screwAngleDeltaRad, 0);
                this.screwAngularVel = dTheta / safeDt;
                this.rotations = clamp(this.rotations + dTheta / TAU, 0, this.maxRotations);
            } else {
                const appliedTorque = finiteOr(screwTorqueNm, 0);
                const clampLoadN = this.threadPreloadN + Math.max(0, this.rotations - this.seatedRotations) * 80.0;
                const slideVel = Math.abs(this.screwAngularVel) * this.screwRadiusM;
                const fr = this._frictionModel.compute(
                    clampLoadN,
                    [slideVel, 0],
                    'steel_s235',
                    'aluminum_6061',
                );
                // Effective static/kinetic thread resistance torque (M3 pitch + flank friction)
                const breakawayTorqueNm = Math.max(0.015, fr.muStatic * clampLoadN * this.screwRadiusM * 2.2);
                const kineticTorqueNm = Math.max(0.010, fr.mu * clampLoadN * this.screwRadiusM * 2.0);

                if (Math.abs(appliedTorque) > breakawayTorqueNm || Math.abs(this.screwAngularVel) > 1e-3) {
                    const sign = Math.abs(appliedTorque) > 1e-6
                        ? Math.sign(appliedTorque)
                        : Math.sign(this.screwAngularVel);
                    const netTorque = appliedTorque - sign * kineticTorqueNm;
                    if (Math.sign(netTorque) === Math.sign(appliedTorque) || Math.abs(appliedTorque) === 0) {
                        this.screwAngularVel = Math.abs(appliedTorque) > breakawayTorqueNm
                            ? netTorque / this.threadViscousDamping
                            : this.screwAngularVel * Math.exp(-safeDt * 18.0);
                    } else {
                        this.screwAngularVel = 0;
                    }
                    this.rotations = clamp(this.rotations + (this.screwAngularVel * safeDt) / TAU, 0, this.maxRotations);
                } else {
                    this.screwAngularVel = 0;
                }
            }
        } else {
            this.screwAngularVel = 0;
        }

        this.screwDepthM = this.rotations * this.threadPitchM;
        this.fastenerSeated = this.rotations >= this.seatedRotations;

        if (this.fastenerSeated && !prevSeated) {
            this._pendingCausalRecords.push({
                channel: 'fastener_seated',
                sourceId: 'phillips-screwdriver',
                targetId: 'm3-fastener',
                magnitude: this.rotations,
                detail: { rotations: this.rotations, screwDepthM: this.screwDepthM },
                time: this.timeS,
            });
        }

        // 3. Soldering iron lumped-element thermal RC step
        if (ironPowerW !== undefined && ironPowerW !== null) {
            this.heaterPowerW = Math.max(0, finiteOr(ironPowerW, 0));
        }
        this.thermalModel.setPower('heater_core', this.heaterPowerW);
        this.thermalModel.step(safeDt);

        return this.getState();
    }

    /**
     * Bind directly to SimEngine rigid bodies (tactile button, jumper wire, screwdriver + screw, soldering iron).
     */
    updateFromBodies(bodyMap, dt = 1 / 60) {
        let switchDepressedM;
        let jumperInserted;
        let ledReversed;
        let screwEngaged = false;
        let screwTorqueNm = 0;
        let screwAngleDeltaRad;
        let ironPowerW;

        const sw = getBodyEntry(bodyMap, ['tactile-switch', 'tactile_switch', 'breadboard-switch', 'push-button']);
        if (sw) {
            const b = sw.body;
            if (typeof b.depressedM === 'number') {
                switchDepressedM = b.depressedM;
            } else {
                const pos = extractVec3(b, ['pos', 'position', 'at']);
                if (pos) {
                    if (this._switchRestZ === null) this._switchRestZ = finiteOr(b.restZ, pos[2]);
                    switchDepressedM = Math.max(0, this._switchRestZ - pos[2]);
                }
            }
        }

        const jmp = getBodyEntry(bodyMap, ['jumper-wire', 'jumper_wire', 'breadboard-jumper']);
        if (jmp) {
            if (typeof jmp.body.inserted === 'boolean') {
                jumperInserted = jmp.body.inserted;
            } else {
                const pos = extractVec3(jmp.body, ['pos', 'position', 'at']);
                const board = getBodyEntry(bodyMap, ['breadboard', 'breadboard-830']);
                const bPos = board ? extractVec3(board.body, ['pos', 'position', 'at']) : null;
                if (pos && bPos) {
                    const dist = Math.hypot(pos[0] - bPos[0], pos[1] - bPos[1], pos[2] - bPos[2]);
                    jumperInserted = dist < 0.08;
                }
            }
        }

        const led = getBodyEntry(bodyMap, ['breadboard-led', 'led-1', 'led_1']);
        if (led && typeof led.body.reversed === 'boolean') {
            ledReversed = led.body.reversed;
        }

        const driver = getBodyEntry(bodyMap, ['phillips-screwdriver', 'screwdriver', 'driver']);
        const screw = getBodyEntry(bodyMap, ['m3-fastener', 'm3-screw', 'screw-m3']);
        if (driver && screw) {
            const dPos = extractVec3(driver.body, ['tipPos', 'pos', 'position', 'at']);
            const sPos = extractVec3(screw.body, ['pos', 'position', 'at']);
            if (dPos && sPos) {
                const xyDist = Math.hypot(dPos[0] - sPos[0], dPos[1] - sPos[1]);
                const zDist = Math.abs(dPos[2] - sPos[2]);
                screwEngaged = driver.body.slotContact === true && xyDist < .003 && zDist <= .004;
                if (!screwEngaged) this._prevScrewYaw = null;
            }
            // A vertical tool's yaw is singular. Measure the threaded body's
            // actual axial displacement, including backlash and bit slippage.
            if (screwEngaged && Number.isFinite(screw.body.restZ)) {
                const turns = (screw.body.restZ - sPos[2]) / this.threadPitchM;
                screwAngleDeltaRad = (turns - this.rotations) * TAU;
            } else if (typeof driver.body.torqueNm === 'number') {
                screwTorqueNm = driver.body.torqueNm;
            } else if (screwEngaged) {
                const q = extractQuat(screw.body);
                if (q) {
                    const yaw = quatToYawZ(q);
                    if (this._prevScrewYaw !== null) {
                        let dYaw = yaw - this._prevScrewYaw;
                        while (dYaw > Math.PI) dYaw -= TAU;
                        while (dYaw < -Math.PI) dYaw += TAU;
                        // Clockwise rotation (-yaw around +Z) drives right-hand M3 screw inward
                        screwAngleDeltaRad = -dYaw;
                    }
                    this._prevScrewYaw = yaw;
                }
            }
        }

        const iron = getBodyEntry(bodyMap, ['soldering-iron', 'soldering_iron']);
        if (iron && typeof iron.body.heaterPowerW === 'number') {
            ironPowerW = iron.body.heaterPowerW;
        }

        return this.step({
            switchDepressedM,
            jumperInserted,
            ledReversed,
            screwTorqueNm,
            screwEngaged,
            screwAngleDeltaRad,
            ironPowerW,
            dt,
        });
    }

    getState() {
        return {
            timeS: this.timeS,
            breadboardTiePoints: this.breadboardTiePoints,
            supplyVoltageV: this.supplyVoltageV,
            seriesResistanceOhm: this.seriesResistanceOhm,
            switchDepressedM: this.switchDepressedM,
            switchClosed: this.switchClosed,
            jumperInserted: this.jumperInserted,
            ledReversed: this.ledReversed,
            nodeVoltages: { ...this.circuitSolution.nodeVoltages },
            branchCurrents: { ...this.circuitSolution.branchCurrents },
            ledStates: this.circuitSolution.ledStates.map((s) => ({ ...s })),
            circuitConverged: this.circuitSolution.converged,
            screwDepthM: this.screwDepthM,
            rotations: this.rotations,
            screwTurns: this.rotations,
            screwEngaged: this.screwEngaged,
            fastenerSeated: this.fastenerSeated,
            seated: this.fastenerSeated,
            heaterPowerW: this.heaterPowerW,
            ironTempC: this.thermalModel.temperatureC('iron_tip'),
            heaterCoreTempC: this.thermalModel.temperatureC('heater_core'),
        };
    }

    consumeCausalRecords() {
        const out = this._pendingCausalRecords;
        this._pendingCausalRecords = [];
        return out;
    }
}

// ---------------------------------------------------------------------------
// 4. ScientificLabMechanism
// ---------------------------------------------------------------------------

/**
 * Physically coupled scientific wet-lab & analytical bench mechanism:
 *  - Analytical microbalance: spring-damped weighing pan (`panMassKg`, `stiffness`, `damping`)
 *    transducing real physical normal force on pan into digital mass reading (`readingMg`, `settled`).
 *  - Volumetric micropipette: wraps `FluidTransferModel` tracking liquid transfer from
 *    `source_vial` to `dest_well` with exact volume conservation (`aspirate`, `dispense`,
 *    `blowout`, `getFluidState()`).
 *  - Compound optical microscope: coaxial focus knob angle `focusAngleRad` -> objective height ->
 *    Gaussian optical sharpness `focusScore = exp(-((z - zFocus) / dof)^2)` in `[0, 1]`.
 */
export class ScientificLabMechanism {
    constructor(options = {}) {
        // 1. Analytical microbalance spring-damped weighing pan
        this.panMassKg = Math.max(1e-4, finiteOr(options.panMassKg, 0.08)); // 80 g pan + flexure
        this.stiffness = Math.max(1.0, finiteOr(options.stiffness, 4000.0)); // 4000 N/m load cell
        const cCrit = 2.0 * Math.sqrt(this.stiffness * this.panMassKg);
        this.damping = Math.max(0.01, finiteOr(options.damping, 0.85 * cCrit));
        this.gravity = finiteOr(options.gravity, GRAVITY_STANDARD);

        this.panDispM = 0;
        this.panVelMps = 0;
        this.panNormalForceN = 0;
        this.tareMg = 0;
        this.readingMg = 0;
        this.readingG = 0;
        this.settled = true;
        this._settleTimerS = 0.2;
        this._settleHoldS = finiteOr(options.settleHoldS, 0.04);

        // 2. Volumetric micropipette wrapping FluidTransferModel (200 uL default capacity)
        this.fluidModel = new FluidTransferModel({
            plungerAreaM2: finiteOr(options.plungerAreaM2, 1.0e-5), // 10 mm^2
            maxStrokeM: finiteOr(options.maxStrokeM, 0.020), // 20 mm -> 200 uL
            blowoutStrokeM: finiteOr(options.blowoutStrokeM, 0.004), // 4 mm blowout
            tipOrificeRadiusM: finiteOr(options.tipOrificeRadiusM, 3.5e-4),
        });
        this.fluidModel.addVessel('source_vial', {
            volumeM3: finiteOr(options.sourceVialVolumeM3, 1.5e-6), // 1500 uL
            maxVolumeM3: finiteOr(options.sourceVialMaxM3, 2.0e-6),
        });
        this.fluidModel.addVessel('dest_well', {
            volumeM3: finiteOr(options.destWellVolumeM3, 0.0),
            maxVolumeM3: finiteOr(options.destWellMaxM3, 5.0e-7), // 500 uL
        });

        // 3. Compound optical microscope coaxial focus stage
        this.baseObjectiveZM = finiteOr(options.baseObjectiveZM, 0.0);
        this.focusLeadMPerRad = finiteOr(options.focusLeadMPerRad, 0.0005); // 0.5 mm/rad
        this.zFocusM = finiteOr(options.zFocusM, 0.002); // optimal focus at focusAngleRad = 4.0 rad
        this.dofM = Math.max(1e-7, finiteOr(options.dofM, 0.00025)); // 250 um depth of field
        this.focusAngleRad = finiteOr(options.focusAngleRad, 0.0);
        this.objectiveZM = this.baseObjectiveZM + this.focusAngleRad * this.focusLeadMPerRad;
        this.focusScore = this._computeFocusScore(this.objectiveZM);

        this.timeS = 0;
        this._pendingCausalRecords = [];
    }

    _computeFocusScore(zM) {
        const ratio = (zM - this.zFocusM) / this.dofM;
        return Math.exp(-(ratio * ratio));
    }

    tare() {
        const rawMg = ((this.stiffness * this.panDispM) / this.gravity) * 1e6;
        this.tareMg = rawMg;
        this.readingMg = 0;
        this.readingG = 0;
        return this.tareMg;
    }

    /**
     * Step analytical microbalance spring-damper and compound microscope focus mechanics.
     */
    step({
        panNormalForceN = undefined,
        sampleMassKg = undefined,
        focusAngleRad = undefined,
        focusDeltaRad = undefined,
        dt = 1 / 120,
    } = {}) {
        const safeDt = Math.max(1e-6, finiteOr(dt, 1 / 120));
        this.timeS += safeDt;

        // 1. Microbalance spring-damped pan integration (symplectic sub-stepping)
        if (panNormalForceN !== undefined && panNormalForceN !== null) {
            this.panNormalForceN = Math.max(0, finiteOr(panNormalForceN, 0));
        } else if (sampleMassKg !== undefined && sampleMassKg !== null) {
            this.panNormalForceN = Math.max(0, finiteOr(sampleMassKg, 0)) * this.gravity;
        }

        const substeps = clamp(Math.ceil(safeDt / 0.0005), 4, 2000);
        const h = safeDt / substeps;
        let lastAccel = 0;

        for (let s = 0; s < substeps; s++) {
            const netF = this.panNormalForceN - this.stiffness * this.panDispM - this.damping * this.panVelMps;
            lastAccel = netF / this.panMassKg;
            this.panVelMps += lastAccel * h;
            this.panDispM += this.panVelMps * h;
            // Physical pan upward stop
            if (this.panDispM < 0) {
                this.panDispM = 0;
                if (this.panVelMps < 0) this.panVelMps = 0;
            }
        }

        const transducerForceN = this.stiffness * this.panDispM;
        const rawMg = (transducerForceN / this.gravity) * 1e6;
        this.readingMg = rawMg - this.tareMg;
        this.readingG = this.readingMg * 1e-3;

        const isQuiet = Math.abs(this.panVelMps) < 2e-6 && Math.abs(lastAccel) < 5e-3;
        if (isQuiet) {
            this._settleTimerS += safeDt;
        } else {
            this._settleTimerS = 0;
        }
        this.settled = this._settleTimerS >= this._settleHoldS;

        // 2. Microscope coaxial focus knob -> objective height -> optical sharpness
        if (focusAngleRad !== undefined && focusAngleRad !== null) {
            this.focusAngleRad = finiteOr(focusAngleRad, this.focusAngleRad);
        } else if (focusDeltaRad !== undefined && focusDeltaRad !== null) {
            this.focusAngleRad += finiteOr(focusDeltaRad, 0);
        }
        this.objectiveZM = this.baseObjectiveZM + this.focusAngleRad * this.focusLeadMPerRad;
        this.focusScore = this._computeFocusScore(this.objectiveZM);

        return this.getState();
    }

    /**
     * Aspirate fluid into the micropipette tip via `FluidTransferModel`.
     * Accepts either:
     *   - `aspirate(volumeUl)` (from `'source_vial'`)
     *   - `aspirate(vesselId, volumeUl)`
     *   - `aspirate({ vesselId, volumeUl, volumeM3, strokeDeltaM, autoPrime })`
     */
    aspirate(arg1 = 100, arg2 = undefined) {
        let vesselId = 'source_vial';
        let strokeDeltaM = null;
        let autoPrime = true;

        if (typeof arg1 === 'object' && arg1 !== null) {
            vesselId = arg1.vesselId ?? 'source_vial';
            autoPrime = arg1.autoPrime !== undefined ? Boolean(arg1.autoPrime) : true;
            if (arg1.strokeDeltaM !== undefined) {
                strokeDeltaM = finiteOr(arg1.strokeDeltaM, 0);
            } else if (arg1.volumeM3 !== undefined) {
                strokeDeltaM = finiteOr(arg1.volumeM3, 0) / this.fluidModel.plungerAreaM2;
            } else {
                const ul = finiteOr(arg1.volumeUl, 100);
                strokeDeltaM = (ul * 1e-9) / this.fluidModel.plungerAreaM2;
            }
        } else if (typeof arg1 === 'string') {
            vesselId = arg1;
            const ul = finiteOr(arg2, 100);
            strokeDeltaM = (ul * 1e-9) / this.fluidModel.plungerAreaM2;
        } else {
            const ul = finiteOr(arg1, 100);
            strokeDeltaM = (ul * 1e-9) / this.fluidModel.plungerAreaM2;
        }

        strokeDeltaM = clamp(Math.max(0, strokeDeltaM), 0, this.fluidModel.maxStrokeM);
        if (autoPrime && this.fluidModel.plungerPosM < strokeDeltaM) {
            this.fluidModel.primePlunger(strokeDeltaM);
        }

        const rec = this.fluidModel.aspirate(vesselId, strokeDeltaM);
        this._pendingCausalRecords.push({
            channel: 'pipette_aspirate',
            sourceId: vesselId,
            targetId: 'micropipette-tip',
            magnitude: rec.transferredM3 * 1e9,
            detail: rec,
            time: this.timeS,
        });
        return {
            ...rec,
            transferredUl: rec.transferredM3 * 1e9,
            tipVolumeUl: rec.tipVolumeM3 * 1e9,
            conservationErrorM3: this.fluidModel.conservationErrorM3(),
        };
    }

    /**
     * Dispense fluid from the micropipette tip into a destination vessel via `FluidTransferModel`.
     * Accepts either:
     *   - `dispense(volumeUl, opts)` (into `'dest_well'`)
     *   - `dispense(vesselId, volumeUl, opts)`
     *   - `dispense({ vesselId, volumeUl, volumeM3, strokeDeltaM, blowout })`
     */
    dispense(arg1 = 100, arg2 = undefined, arg3 = undefined) {
        let vesselId = 'dest_well';
        let strokeDeltaM = null;
        let blowout = false;

        if (typeof arg1 === 'object' && arg1 !== null) {
            vesselId = arg1.vesselId !== undefined ? arg1.vesselId : 'dest_well';
            blowout = Boolean(arg1.blowout ?? false);
            if (arg1.strokeDeltaM !== undefined) {
                strokeDeltaM = finiteOr(arg1.strokeDeltaM, 0);
            } else if (arg1.volumeM3 !== undefined) {
                strokeDeltaM = finiteOr(arg1.volumeM3, 0) / this.fluidModel.plungerAreaM2;
            } else {
                const ul = finiteOr(arg1.volumeUl, 100);
                strokeDeltaM = (ul * 1e-9) / this.fluidModel.plungerAreaM2;
            }
        } else if (typeof arg1 === 'string' || arg1 === null) {
            vesselId = arg1;
            const ul = finiteOr(arg2, 100);
            strokeDeltaM = (ul * 1e-9) / this.fluidModel.plungerAreaM2;
            blowout = Boolean(arg3?.blowout ?? false);
        } else {
            const ul = finiteOr(arg1, 100);
            strokeDeltaM = (ul * 1e-9) / this.fluidModel.plungerAreaM2;
            blowout = Boolean(arg2?.blowout ?? false);
        }

        strokeDeltaM = Math.max(0, strokeDeltaM);
        const rec = this.fluidModel.dispense(vesselId, strokeDeltaM, { blowout });
        this._pendingCausalRecords.push({
            channel: 'pipette_dispense',
            sourceId: 'micropipette-tip',
            targetId: vesselId ?? 'bench_spill',
            magnitude: rec.deliveredM3 * 1e9,
            detail: rec,
            time: this.timeS,
        });
        return {
            ...rec,
            deliveredUl: rec.deliveredM3 * 1e9,
            dispensedUl: rec.dispensedM3 * 1e9,
            retainedMeniscusUl: rec.retainedMeniscusM3 * 1e9,
            conservationErrorM3: this.fluidModel.conservationErrorM3(),
        };
    }

    /**
     * Depress pipette plunger through the second-stop blowout travel to expel retained capillary meniscus.
     */
    blowout(vesselId = 'dest_well') {
        const stroke = Math.max(
            this.fluidModel.blowoutStrokeM,
            this.fluidModel.maxStrokeM + this.fluidModel.blowoutStrokeM - this.fluidModel.plungerPosM,
        );
        const rec = this.fluidModel.dispense(vesselId, stroke, { blowout: true });
        this._pendingCausalRecords.push({
            channel: 'pipette_blowout',
            sourceId: 'micropipette-tip',
            targetId: vesselId ?? 'bench_spill',
            magnitude: rec.deliveredM3 * 1e9,
            detail: rec,
            time: this.timeS,
        });
        return {
            ...rec,
            deliveredUl: rec.deliveredM3 * 1e9,
            retainedMeniscusUl: rec.retainedMeniscusM3 * 1e9,
            conservationErrorM3: this.fluidModel.conservationErrorM3(),
        };
    }

    getFluidState() {
        const srcM3 = this.fluidModel.vesselVolumeM3('source_vial');
        const dstM3 = this.fluidModel.vesselVolumeM3('dest_well');
        const tipM3 = this.fluidModel.tipVolumeM3;
        const spilledM3 = this.fluidModel.spilledVolumeM3;
        return {
            sourceVialM3: srcM3,
            destWellM3: dstM3,
            tipVolumeM3: tipM3,
            spilledVolumeM3: spilledM3,
            sourceVialUl: srcM3 * 1e9,
            destWellUl: dstM3 * 1e9,
            tipVolumeUl: tipM3 * 1e9,
            spilledVolumeUl: spilledM3 * 1e9,
            plungerPosM: this.fluidModel.plungerPosM,
            totalVolumeM3: this.fluidModel.totalVolumeM3(),
            initialTotalVolumeM3: this.fluidModel.initialTotalVolumeM3,
            conservationErrorM3: this.fluidModel.conservationErrorM3(),
            transferCount: this.fluidModel.transferLog.length,
        };
    }

    updateFromBodies(bodyMap, contactForces = null, dt = 1 / 120) {
        let panNormalForceN;
        let focusAngleRad;

        const pan = getBodyEntry(bodyMap, ['lab-balance-pan', 'balance-pan', 'balance_pan', 'microbalance-pan', 'weighing-pan']);
        if (pan) {
            const fContact = lookupContactForceN(contactForces, pan.id);
            panNormalForceN = fContact > 0 ? fContact : Math.max(0, finiteOr(pan.body.normalForceN, 0));
        }

        const knob = getBodyEntry(bodyMap, ['microscope-focus-knob', 'focus-knob', 'microscope_focus_knob']);
        if (knob) {
            if (typeof knob.body.angleRad === 'number') {
                focusAngleRad = knob.body.angleRad;
            } else {
                const q = extractQuat(knob.body);
                if (q) focusAngleRad = quatToPitchX(q);
            }
        }

        const pipette = getBodyEntry(bodyMap, ['micropipette'])?.body;
        if (pipette?.tipPos && Number.isFinite(pipette.stroke)) {
            const [x,y,z] = pipette.tipPos;
            const inside = (id,r,h) => {
                const p = getBodyEntry(bodyMap,[id])?.body.pos;
                return p && Math.hypot(x-p[0],y-p[1]) < r && Math.abs(z-p[2]) <= h;
            };
            const submerged = inside('lab-vial',.010,.024);
            const vesselId = submerged ? 'source_vial' : inside('lab-plate-1',.04,.009) ? 'dest_well' : null;
            this.fluidModel.movePlunger(pipette.stroke-this.fluidModel.plungerPosM,{vesselId,submerged});
        }
        return this.step({ panNormalForceN, focusAngleRad, dt });
    }

    getState() {
        return {
            timeS: this.timeS,
            balance: {
                panDispM: this.panDispM,
                panVelMps: this.panVelMps,
                panNormalForceN: this.panNormalForceN,
                readingMg: this.readingMg,
                readingG: this.readingG,
                tareMg: this.tareMg,
                settled: this.settled,
            },
            readingMg: this.readingMg,
            settled: this.settled,
            fluid: this.getFluidState(),
            microscope: {
                focusAngleRad: this.focusAngleRad,
                objectiveZM: this.objectiveZM,
                zFocusM: this.zFocusM,
                dofM: this.dofM,
                focusScore: this.focusScore,
                inFocus: this.focusScore >= 0.95,
            },
            focusAngleRad: this.focusAngleRad,
            focusScore: this.focusScore,
        };
    }

    consumeCausalRecords() {
        const out = this._pendingCausalRecords;
        this._pendingCausalRecords = [];
        return out;
    }
}

// ---------------------------------------------------------------------------
// 5. EverydayArticulatedMechanism
// ---------------------------------------------------------------------------

/**
 * Physically coupled everyday room articulated mechanisms:
 *  - Hinged cabinet door (`doorAngleRad`, magnetic latch detent torque near 0 rad, `doorIsOpen`).
 *  - Prismatic sliding drawer (`drawerExtensionM`, Stribeck rail friction + hard end stops `[0, 0.34] m`,
 *    `drawerIsOpen`).
 *  - Bistable wall toggle light switch (`toggleAngleRad` snapping between `-0.35` and `+0.35 rad`,
 *    electrically wired through exact MNA `solveDcCircuit` to actual room luminaire power
 *    `roomLightIntensity` in `0.0` or `1.0`).
 */
export class EverydayArticulatedMechanism {
    constructor(options = {}) {
        // 1. Hinged cabinet door with magnetic catch detent near 0 rad
        this.doorAngleRad = clamp(finiteOr(options.doorAngleRad, 0), 0, 1.85);
        this.doorAngularVel = 0;
        this.doorMaxAngleRad = finiteOr(options.doorMaxAngleRad, 1.85); // ~106 deg
        this.doorOpenThresholdRad = finiteOr(options.doorOpenThresholdRad, 0.15);
        this.doorInertiaKgM2 = Math.max(1e-3, finiteOr(options.doorInertiaKgM2, 0.18));
        this.doorLatchAngleRad = finiteOr(options.doorLatchAngleRad, 0.055);
        this.doorLatchPeakTorqueNm = finiteOr(options.doorLatchPeakTorqueNm, 0.45);
        this.doorHingeNormalN = finiteOr(options.doorHingeNormalN, 35.0);
        this.doorHingeRadiusM = 0.006;

        // 2. Prismatic sliding drawer on Stribeck rails with hard end stops [0, 0.34] m
        this.drawerMaxExtensionM = finiteOr(options.drawerMaxExtensionM, 0.34);
        this.drawerExtensionM = clamp(finiteOr(options.drawerExtensionM, 0), 0, this.drawerMaxExtensionM);
        this.drawerVelMps = 0;
        this.drawerMassKg = Math.max(0.1, finiteOr(options.drawerMassKg, 3.2));
        this.drawerOpenThresholdM = finiteOr(options.drawerOpenThresholdM, 0.04);

        // 3. Bistable wall toggle light switch wired through solveDcCircuit to luminaire
        this.toggleStopRad = finiteOr(options.toggleStopRad, 0.35); // +/- 0.35 rad
        this.toggleAngleRad = clamp(
            finiteOr(options.toggleAngleRad, -this.toggleStopRad),
            -this.toggleStopRad,
            this.toggleStopRad,
        );
        this.toggleAngularVel = 0;
        this.toggleInertiaKgM2 = 1.8e-5;
        this.toggleSnapStiffness = 0.045; // N*m bistable over-center spring scale
        this.toggleDamping = 0.0018;
        this.luminaireSupplyV = finiteOr(options.luminaireSupplyV, 24.0);
        this.luminaireResistanceOhm = finiteOr(options.luminaireResistanceOhm, 24.0); // 24 W LED ceiling luminaire

        this._frictionModel = new StribeckFrictionModel();
        this.timeS = 0;
        this._pendingCausalRecords = [];

        this.circuitSolution = this._solveLuminaireCircuit();
        this.roomLightIntensity = this._evalRoomLightIntensity(this.circuitSolution);
    }

    get doorIsOpen() {
        return this.doorAngleRad >= this.doorOpenThresholdRad;
    }

    get drawerIsOpen() {
        return this.drawerExtensionM >= this.drawerOpenThresholdM;
    }

    get isOpen() {
        return this.doorIsOpen || this.drawerIsOpen;
    }

    get switchOn() {
        return this.toggleAngleRad > 0.12;
    }

    _solveLuminaireCircuit() {
        const closed = this.toggleAngleRad > 0.12;
        return solveDcCircuit({
            nodes: ['v_bus', 'sw_load', 'gnd'],
            ground: 'gnd',
            voltageSources: [
                { id: 'V_LUMINAIRE', pos: 'v_bus', neg: 'gnd', voltage: this.luminaireSupplyV },
            ],
            switches: [
                {
                    id: 'SW_WALL_TOGGLE',
                    a: 'v_bus',
                    b: 'sw_load',
                    closed,
                    closedResistance: 0.05,
                    openResistance: 1e9,
                },
            ],
            resistors: [
                {
                    id: 'R_LUMINAIRE',
                    a: 'sw_load',
                    b: 'gnd',
                    resistance: this.luminaireResistanceOhm,
                },
            ],
        });
    }

    _evalRoomLightIntensity(sol) {
        const iLum = sol.branchCurrents.R_LUMINAIRE ?? 0;
        const powerW = iLum * iLum * this.luminaireResistanceOhm;
        const ratedW = (this.luminaireSupplyV * this.luminaireSupplyV) / this.luminaireResistanceOhm;
        return powerW >= 0.5 * ratedW ? 1.0 : 0.0;
    }

    /**
     * Compute magnetic latch detent torque on the cabinet door near 0 rad.
     */
    magneticLatchTorqueNm(angleRad = this.doorAngleRad) {
        const u = Math.max(0, angleRad) / Math.max(1e-4, this.doorLatchAngleRad);
        // Smooth magnetic pull toward closed stop (peaks at u = 1 with -doorLatchPeakTorqueNm)
        return -this.doorLatchPeakTorqueNm * u * Math.exp(0.5 * (1.0 - u * u));
    }

    /**
     * Advance cabinet door, sliding drawer, and bistable wall light switch physics.
     */
    step({
        doorTorqueNm = 0,
        drawerForceN = 0,
        switchTorqueNm = 0,
        doorAngleRad = undefined,
        drawerExtensionM = undefined,
        toggleAngleRad = undefined,
        dt = 1 / 120,
    } = {}) {
        const safeDt = Math.max(1e-6, finiteOr(dt, 1 / 120));
        this.timeS += safeDt;

        // 1. Hinged cabinet door (magnetic latch detent + Stribeck brass-steel hinge friction + stops)
        if (doorAngleRad !== undefined && doorAngleRad !== null) {
            const next = clamp(finiteOr(doorAngleRad, 0), 0, this.doorMaxAngleRad);
            this.doorAngularVel = (next - this.doorAngleRad) / safeDt;
            this.doorAngleRad = next;
        } else {
            const substeps = clamp(Math.ceil(safeDt / 0.002), 2, 200);
            const h = safeDt / substeps;
            const extTorque = finiteOr(doorTorqueNm, 0);
            for (let s = 0; s < substeps; s++) {
                const tauMag = this.magneticLatchTorqueNm(this.doorAngleRad);
                const slipV = this.doorAngularVel * this.doorHingeRadiusM;
                const hingeF = this._frictionModel.compute(
                    this.doorHingeNormalN,
                    [slipV, 0],
                    'brass_c360',
                    'steel_s235',
                    { appliedTangentialForce: [(extTorque + tauMag) / this.doorHingeRadiusM, 0] },
                );
                const tauFriction = hingeF.fx * this.doorHingeRadiusM;
                const tauDamp = -0.14 * this.doorAngularVel;
                const alpha = (extTorque + tauMag + tauFriction + tauDamp) / this.doorInertiaKgM2;
                this.doorAngularVel += alpha * h;
                this.doorAngleRad += this.doorAngularVel * h;

                if (this.doorAngleRad < 0) {
                    this.doorAngleRad = 0;
                    if (this.doorAngularVel < 0) this.doorAngularVel = 0;
                } else if (this.doorAngleRad > this.doorMaxAngleRad) {
                    this.doorAngleRad = this.doorMaxAngleRad;
                    if (this.doorAngularVel > 0) this.doorAngularVel = 0;
                }
            }
        }

        // 2. Prismatic sliding drawer (Stribeck rail friction + hard end stops [0, 0.34] m)
        if (drawerExtensionM !== undefined && drawerExtensionM !== null) {
            const next = clamp(finiteOr(drawerExtensionM, 0), 0, this.drawerMaxExtensionM);
            this.drawerVelMps = (next - this.drawerExtensionM) / safeDt;
            this.drawerExtensionM = next;
        } else {
            const substeps = clamp(Math.ceil(safeDt / 0.002), 2, 200);
            const h = safeDt / substeps;
            const extForce = finiteOr(drawerForceN, 0);
            const railNormalN = this.drawerMassKg * GRAVITY_STANDARD;
            for (let s = 0; s < substeps; s++) {
                const fr = this._frictionModel.compute(
                    railNormalN,
                    [this.drawerVelMps, 0],
                    'steel_s235',
                    'pbt_plastic',
                    { appliedTangentialForce: [extForce, 0] },
                );
                const viscous = -1.8 * this.drawerVelMps;
                const acc = (extForce + fr.fx + viscous) / this.drawerMassKg;
                this.drawerVelMps += acc * h;
                if (Math.abs(this.drawerVelMps) < 1e-5 && Math.abs(extForce) < fr.muStatic * railNormalN) {
                    this.drawerVelMps = 0;
                }
                this.drawerExtensionM += this.drawerVelMps * h;

                if (this.drawerExtensionM < 0) {
                    this.drawerExtensionM = 0;
                    if (this.drawerVelMps < 0) this.drawerVelMps = 0;
                } else if (this.drawerExtensionM > this.drawerMaxExtensionM) {
                    this.drawerExtensionM = this.drawerMaxExtensionM;
                    if (this.drawerVelMps > 0) this.drawerVelMps = 0;
                }
            }
        }

        // 3. Bistable wall toggle light switch (-0.35 rad OFF <-> +0.35 rad ON)
        const prevLight = this.roomLightIntensity;
        if (toggleAngleRad !== undefined && toggleAngleRad !== null) {
            const next = clamp(finiteOr(toggleAngleRad, -this.toggleStopRad), -this.toggleStopRad, this.toggleStopRad);
            this.toggleAngularVel = (next - this.toggleAngleRad) / safeDt;
            this.toggleAngleRad = next;
        } else {
            const substeps = clamp(Math.ceil(safeDt / 0.0005), 4, 400);
            const h = safeDt / substeps;
            const extTau = finiteOr(switchTorqueNm, 0);
            const stopSq = this.toggleStopRad * this.toggleStopRad;
            for (let s = 0; s < substeps; s++) {
                // Double-well bistable snap torque: attracts toward -toggleStopRad when < 0, +toggleStopRad when > 0
                const theta = this.toggleAngleRad;
                const tauSnap = -this.toggleSnapStiffness * theta * (theta * theta - stopSq) / stopSq;
                const tauDamp = -this.toggleDamping * this.toggleAngularVel;
                const alpha = (extTau + tauSnap + tauDamp) / this.toggleInertiaKgM2;
                this.toggleAngularVel += alpha * h;
                this.toggleAngleRad += this.toggleAngularVel * h;

                if (this.toggleAngleRad < -this.toggleStopRad) {
                    this.toggleAngleRad = -this.toggleStopRad;
                    if (this.toggleAngularVel < 0) this.toggleAngularVel = 0;
                } else if (this.toggleAngleRad > this.toggleStopRad) {
                    this.toggleAngleRad = this.toggleStopRad;
                    if (this.toggleAngularVel > 0) this.toggleAngularVel = 0;
                }
            }
        }

        // Evaluate actual electrical luminaire circuit via exact MNA solveDcCircuit
        this.circuitSolution = this._solveLuminaireCircuit();
        this.roomLightIntensity = this._evalRoomLightIntensity(this.circuitSolution);

        if (this.roomLightIntensity !== prevLight) {
            this._pendingCausalRecords.push({
                channel: 'wall_light_switch',
                sourceId: 'SW_WALL_TOGGLE',
                targetId: 'R_LUMINAIRE',
                magnitude: this.roomLightIntensity,
                detail: {
                    toggleAngleRad: this.toggleAngleRad,
                    luminaireCurrentA: this.circuitSolution.branchCurrents.R_LUMINAIRE,
                    roomLightIntensity: this.roomLightIntensity,
                },
                time: this.timeS,
            });
        }

        return this.getState();
    }

    updateFromBodies(bodyMap, dt = 1 / 120) {
        let doorAngleRad;
        let drawerExtensionM;
        let toggleAngleRad;

        const door = getBodyEntry(bodyMap, ['cabinet-door', 'cabinet_door', 'door']);
        if (door) {
            if (typeof door.body.angleRad === 'number') {
                doorAngleRad = door.body.angleRad;
            } else {
                const q = extractQuat(door.body);
                if (q) doorAngleRad = Math.abs(quatToYawZ(q));
            }
        }

        const drawer = getBodyEntry(bodyMap, ['sliding-drawer', 'sliding_drawer', 'cabinet-drawer', 'drawer']);
        if (drawer) {
            if (typeof drawer.body.extensionM === 'number') {
                drawerExtensionM = drawer.body.extensionM;
            } else {
                const pos = extractVec3(drawer.body, ['pos', 'position', 'at']);
                if (pos) {
                    if (this._drawerRestY === undefined) this._drawerRestY = finiteOr(drawer.body.restY, pos[1]);
                    drawerExtensionM = Math.max(0, this._drawerRestY - pos[1]);
                }
            }
        }

        const sw = getBodyEntry(bodyMap, ['light-switch-toggle', 'wall-light-switch', 'wall_light_switch', 'light-switch', 'toggle-switch']);
        if (sw) {
            if (typeof sw.body.toggleAngleRad === 'number') {
                toggleAngleRad = sw.body.toggleAngleRad;
            } else if (typeof sw.body.angleRad === 'number') {
                toggleAngleRad = sw.body.angleRad;
            } else {
                const q = extractQuat(sw.body);
                if (q) toggleAngleRad = quatToPitchX(q);
            }
        }

        return this.step({ doorAngleRad, drawerExtensionM, toggleAngleRad, dt });
    }

    getState() {
        const iLum = this.circuitSolution.branchCurrents.R_LUMINAIRE ?? 0;
        const luminairePowerW = iLum * iLum * this.luminaireResistanceOhm;
        return {
            timeS: this.timeS,
            cabinetDoor: {
                doorAngleRad: this.doorAngleRad,
                doorAngularVel: this.doorAngularVel,
                magneticLatchTorqueNm: this.magneticLatchTorqueNm(this.doorAngleRad),
                isOpen: this.doorIsOpen,
            },
            drawer: {
                drawerExtensionM: this.drawerExtensionM,
                drawerVelMps: this.drawerVelMps,
                maxExtensionM: this.drawerMaxExtensionM,
                isOpen: this.drawerIsOpen,
            },
            lightSwitch: {
                toggleAngleRad: this.toggleAngleRad,
                toggleAngularVel: this.toggleAngularVel,
                switchOn: this.switchOn,
                luminaireCurrentA: iLum,
                luminairePowerW,
                roomLightIntensity: this.roomLightIntensity,
                nodeVoltages: { ...this.circuitSolution.nodeVoltages },
            },
            doorAngleRad: this.doorAngleRad,
            drawerExtensionM: this.drawerExtensionM,
            toggleAngleRad: this.toggleAngleRad,
            roomLightIntensity: this.roomLightIntensity,
            doorIsOpen: this.doorIsOpen,
            drawerIsOpen: this.drawerIsOpen,
            isOpen: this.isOpen,
        };
    }

    consumeCausalRecords() {
        const out = this._pendingCausalRecords;
        this._pendingCausalRecords = [];
        return out;
    }
}

// ---------------------------------------------------------------------------
// 6. DomainMechanismSuite & createDomainMechanisms
// ---------------------------------------------------------------------------

const PRESET_MECHANISM_MAP = Object.freeze({
    piano_conservatory: ['piano', 'drum'],
    piano: ['piano'],
    creative_studio: ['piano', 'painting'],
    datacenter_noc: ['nvme'],
    written_exam_hall: ['exam'],
    written_exam: ['exam'],
    exam_hall: ['exam'],
    electronics_workbench: ['electronics'],
    electronics: ['electronics'],
    hardware_bench: ['electronics'],
    wet_lab_clinic: ['lab'],
    scientific_lab: ['lab'],
    wet_lab: ['lab'],
    everyday_manipulation: ['everyday'],
    everyday_room: ['everyday'],
    modern_office: ['everyday'],
    all: ['piano', 'exam', 'electronics', 'lab', 'everyday', 'drum', 'painting', 'nvme'],
    full_suite: ['piano', 'exam', 'electronics', 'lab', 'everyday', 'drum', 'painting', 'nvme'],
});

/**
 * Unified domain mechanism controller instantiated by `commandagi_sim_host.mjs`
 * for any embodied domain preset.
 */
export class DomainMechanismSuite {
    constructor(preset = 'everyday_manipulation', spec = {}) {
        this.preset = String(preset || 'everyday_manipulation');
        this.spec = spec && typeof spec === 'object' ? spec : {};
        this.timeS = 0;
        this.stepCount = 0;
        this.mechanisms = {};

        const requested = Array.isArray(this.spec.mechanisms)
            ? this.spec.mechanisms
            : (PRESET_MECHANISM_MAP[this.preset] ?? []);

        const include = new Set(requested);

        if (include.has('piano')) {
            this.piano = new AcousticPianoMechanism(this.spec.piano ?? {});
            this.mechanisms.piano = this.piano;
        }
        if (include.has('exam')) {
            this.exam = new WrittenExamMechanism(this.spec.exam ?? {});
            this.mechanisms.exam = this.exam;
        }
        if (include.has('electronics')) {
            this.electronics = new ElectronicsWorkbenchMechanism(this.spec.electronics ?? {});
            this.mechanisms.electronics = this.electronics;
        }
        if (include.has('lab')) {
            this.lab = new ScientificLabMechanism(this.spec.lab ?? {});
            this.mechanisms.lab = this.lab;
        }
        if (include.has('everyday')) {
            this.everyday = new EverydayArticulatedMechanism(this.spec.everyday ?? {});
            this.mechanisms.everyday = this.everyday;
        }

        if (include.has('painting')) this.mechanisms.painting = this.painting = new OilPainting(this.spec.canvas);
        if (include.has('drum')) this.mechanisms.drum = this.drum = new DrumKit();
        if (include.has('nvme')) this.mechanisms.nvme = this.nvme = new NvmeBay();

        // Optional shared ModalAcousticEngine if requested in spec
        this.audioEngine = this.spec.audioEngine
            ?? (this.spec.enableAudioEngine ? new ModalAcousticEngine(this.spec.audio ?? {}) : null);

        this._defaultAuditor = new CausalityAuditor();
    }

    getMechanism(name) {
        return this.mechanisms[name] ?? null;
    }

    /**
     * Step all active domain mechanisms from unified SimEngine state or explicit per-mechanism inputs.
     *
     * @param {object} [engineState={}] - `{ bodies, bodyMap, contactForces, audioEngine, piano, exam, electronics, lab, everyday }`
     * @param {number} [dt=1/120]       - Timestep in seconds
     */
    step(engineState = {}, dt = 1 / 120, telemetry = true) {
        const safeDt = Math.max(1e-6, finiteOr(dt, 1 / 120));
        this.timeS += safeDt;
        this.stepCount += 1;

        const state = engineState && typeof engineState === 'object' ? engineState : {};
        const bodyMap = state.bodyMap ?? state.bodies ?? null;
        const contactForces = state.contactForces ?? null;
        const audio = state.audioEngine ?? this.audioEngine;

        if (this.piano) {
            if (state.piano) {
                this.piano.stepPhysics({ ...state.piano, dt: safeDt, audioEngine: audio });
            } else if (bodyMap) {
                this.piano.updateFromBodies(bodyMap, safeDt, audio);
            } else {
                this.piano.stepPhysics({ dt: safeDt, audioEngine: audio });
            }
        }

        if (this.exam) {
            if (state.exam) {
                if (state.exam.tipWorldPos) {
                    this.exam.updateFromContact({ ...state.exam, dt: safeDt });
                } else if (typeof state.exam.fingerPushTorque === 'number') {
                    this.exam.turnPage(safeDt, state.exam.fingerPushTorque);
                } else {
                    this.exam.writingEngine.step(safeDt);
                }
            } else if (bodyMap) {
                this.exam.updateFromBodies(bodyMap, contactForces, safeDt);
            } else {
                this.exam.writingEngine.step(safeDt);
            }
        }

        if (this.electronics) {
            if (state.electronics) {
                this.electronics.step({ ...state.electronics, dt: safeDt });
            } else if (bodyMap) {
                this.electronics.updateFromBodies(bodyMap, safeDt);
            } else {
                this.electronics.step({ dt: safeDt });
            }
        }

        if (this.lab) {
            if (state.lab) {
                this.lab.step({ ...state.lab, dt: safeDt });
            } else if (bodyMap) {
                this.lab.updateFromBodies(bodyMap, contactForces, safeDt);
            } else {
                this.lab.step({ dt: safeDt });
            }
        }

        if (this.everyday) {
            if (state.everyday) {
                this.everyday.step({ ...state.everyday, dt: safeDt });
            } else if (bodyMap) {
                this.everyday.updateFromBodies(bodyMap, safeDt);
            } else {
                this.everyday.step({ dt: safeDt });
            }
        }

        if (bodyMap && (this.painting || this.drum || this.nvme)) {
            const pose = id => {
                const body = getBodyEntry(bodyMap, [id])?.body;
                const pos = extractVec3(body, ['pos', 'at', 'position']);
                const q = extractQuat(body) ?? [0,0,0,1];
                return pos && {pos, axis: rotateVecByQuat([0,1,0], q), up: rotateVecByQuat([0,0,1], q)};
            };
            const force = id => lookupContactForceN(contactForces, id);
            this.painting?.step(pose('oil-brush'), force, safeDt);
            this.drum?.step(force, safeDt);
            this.nvme?.step(pose, force);
        }

        return telemetry ? this.getTelemetry() : undefined;
    }

    renderAudio(nSamples = 1024, headEars = null) {
        if (this.audioEngine) {
            if (this.piano) this.piano._ensureAudioRegistered(this.audioEngine);
            return this.audioEngine.renderBlock(nSamples, headEars);
        }
        if (this.piano) {
            return this.piano.renderAudio(nSamples);
        }
        return new Float32Array(Math.max(1, Math.trunc(nSamples)));
    }

    getTelemetry() {
        const mechanisms = {};
        for (const [name, mech] of Object.entries(this.mechanisms)) {
            mechanisms[name] = mech.getState();
        }
        return {
            preset: this.preset,
            timeS: this.timeS,
            stepCount: this.stepCount,
            activeMechanisms: Object.keys(this.mechanisms),
            mechanisms,
        };
    }

    /**
     * Collect live visual rendering state for UI / offscreen renderer bindings
     * (live exam paper RGB buffer, LED glow states, room light intensity, balance LCD reading, etc.).
     */
    getDynamicVisualState() {
        const visual = {
            preset: this.preset,
            timeS: this.timeS,
        };

        if (this.piano) {
            visual.piano = {
                pressedNotes: [...this.piano.pressedNotes],
                sustainPedal: this.piano.sustainPedal,
                sympatheticEnergy: this.piano.sympatheticEnergy,
                lastAudioRms: this.piano.lastAudioRms,
            };
        }

        if (this.painting) {
            const {resX, resY} = this.painting.writingEngine;
            visual.painting = {widthPx: resX, heightPx: resY, canvasRgb: this.painting.renderPageRgb()};
        }

        if (this.exam) {
            const rgb = this.exam.renderPageRgb();
            visual.exam = {
                activePage: this.exam.activePage,
                pageCount: this.exam.pageCount,
                widthPx: this.exam.writingEngine.resX,
                heightPx: this.exam.writingEngine.resY,
                pageTurnAngleRad: this.exam.writingEngine.pageTurnAngleRad,
                paperRgb: rgb,
                inkCoverage: this.exam.writingEngine.inkCoverage(),
            };
        }

        if (this.electronics) {
            const st = this.electronics.getState();
            visual.electronics = {
                ledStates: st.ledStates,
                switchClosed: st.switchClosed,
                jumperInserted: st.jumperInserted,
                fastenerSeated: st.fastenerSeated,
                screwDepthM: st.screwDepthM,
                ironTempC: st.ironTempC,
            };
        }

        if (this.lab) {
            const st = this.lab.getState();
            visual.lab = {
                balanceReadingMg: st.readingMg,
                balanceDisplayText: `${st.readingMg.toFixed(1)} mg${st.settled ? '' : ' ~'}`,
                balanceSettled: st.settled,
                microscopeFocusScore: st.focusScore,
                fluidState: st.fluid,
            };
        }

        if (this.everyday) {
            const st = this.everyday.getState();
            visual.everyday = {
                doorAngleRad: st.doorAngleRad,
                doorIsOpen: st.doorIsOpen,
                drawerExtensionM: st.drawerExtensionM,
                drawerIsOpen: st.drawerIsOpen,
                toggleAngleRad: st.toggleAngleRad,
                roomLightIntensity: st.roomLightIntensity,
            };
            visual.roomLightIntensity = st.roomLightIntensity;
        }

        return visual;
    }

    /**
     * Audit physical causality invariants across all active mechanisms and verify
     * provenance against a `CausalityAuditor`.
     */
    auditCausality(auditor = null) {
        const aud = auditor ?? this._defaultAuditor;
        const violations = [];
        const checks = {};

        // 1. Piano escapement & strike-velocity physical causality
        if (this.piano) {
            let pianoOk = true;
            for (const ev of this.piano.noteEvents) {
                if (ev.displacementM < this.piano.escapementThresholdM - 1e-9 ||
                    ev.velocityMps < this.piano.minStrikeVelocityMps - 1e-9) {
                    pianoOk = false;
                    violations.push({
                        mechanism: 'piano',
                        type: 'ungrounded_note_event',
                        message: `MIDI ${ev.midi} fired below physical escapement/velocity threshold`,
                        event: ev,
                    });
                }
            }
            checks.piano = { ok: pianoOk, noteEvents: this.piano.noteEvents.length };
        }

        // 2. Written exam contact causality (no marks when last contact was hovering)
        if (this.exam) {
            const last = this.exam.lastContactResult;
            let examOk = true;
            if (last && !last.contacted && (last.marked || last.depositedMassUg > 0)) {
                examOk = false;
                violations.push({
                    mechanism: 'exam',
                    type: 'hover_writing_violation',
                    message: 'Pigment deposited while tip was not in physical contact with paper',
                });
            }
            checks.exam = {
                ok: examOk,
                totalMarks: this.exam.totalMarks,
                rejectedHoverSteps: this.exam.rejectedHoverSteps,
            };
        }

        // 3. Electronics circuit causality (LED cannot light if switch open, jumper missing, or reverse-biased)
        if (this.electronics) {
            const st = this.electronics.getState();
            const led = st.ledStates[0];
            let elecOk = true;
            if (led && led.lit && (!st.switchClosed || !st.jumperInserted || st.ledReversed)) {
                elecOk = false;
                violations.push({
                    mechanism: 'electronics',
                    type: 'circuit_causality_violation',
                    message: 'LED lit despite open switch, removed jumper, or reverse polarity',
                });
            }
            checks.electronics = { ok: elecOk, converged: st.circuitConverged };
        }

        // 4. Scientific lab fluid conservation & balance consistency
        if (this.lab) {
            const fl = this.lab.getFluidState();
            const conserved = fl.conservationErrorM3 < 1e-12;
            if (!conserved) {
                violations.push({
                    mechanism: 'lab',
                    type: 'fluid_conservation_violation',
                    message: `Fluid conservation error ${fl.conservationErrorM3} m^3 exceeds 1e-12 m^3`,
                });
            }
            checks.lab = { ok: conserved, conservationErrorM3: fl.conservationErrorM3 };
        }

        // 5. Everyday wall switch -> MNA luminaire power causality
        if (this.everyday) {
            const st = this.everyday.getState();
            const lightConsistent = (st.lightSwitch.switchOn && st.roomLightIntensity === 1) ||
                (!st.lightSwitch.switchOn && st.roomLightIntensity === 0);
            if (!lightConsistent) {
                violations.push({
                    mechanism: 'everyday',
                    type: 'luminaire_causality_violation',
                    message: 'Room light intensity inconsistent with physical wall switch MNA circuit state',
                });
            }
            checks.everyday = { ok: lightConsistent, roomLightIntensity: st.roomLightIntensity };
        }

        const causalChain = aud && typeof aud.verifyCausalChain === 'function'
            ? aud.verifyCausalChain()
            : null;
        if (causalChain && causalChain.valid === false) {
            violations.push({
                mechanism: 'auditor',
                type: 'ungrounded_causal_chain',
                message: `CausalityAuditor reported ${causalChain.ungroundedOutputs.length} ungrounded output(s)`,
            });
        }

        return {
            ok: violations.length === 0,
            preset: this.preset,
            violations,
            checks,
            causalChain,
        };
    }
}

/**
 * Factory helper to instantiate a `DomainMechanismSuite` for any embodied preset.
 *
 * @param {string} [preset='everyday_manipulation']
 * @param {object} [spec={}]
 * @returns {DomainMechanismSuite}
 */
export function createDomainMechanisms(preset = 'everyday_manipulation', spec = {}) {
    return new DomainMechanismSuite(preset, spec);
}
