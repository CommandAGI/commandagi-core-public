/**
 * BIDIRECTIONAL SPATIAL SPEECH & PERSISTENT EPISTEMICALLY ISOLATED SOCIAL COGNITION
 * (`core/packages/domain/world/social-speech.js`)
 *
 * Pure ES module — zero DOM, zero external dependencies, deterministic, SI units.
 * Built directly on CommandAGI's `sim-human-state.js` (`resolveMind`, `stepMind`,
 * `resolvePhysiology`, `applyMindCommand`, `emotionFaceWeights`) and `modal-acoustics.js`
 * (`makeRng`).
 *
 * Exports:
 *   1. Acoustic Speech Synthesis & Lip-Sync:
 *      - `DEFAULT_VOCAL_PROFILE`, `PHONEME_TABLE`
 *      - `synthesizeUtterance(text, options)` -> formant-synthesized vocal tract PCM (`Float32Array`)
 *        + synchronized 60 Hz viseme/blendshape timeline (`jawOpen`, `mouthFunnel`, `mouthPucker`,
 *        `mouthSmile`, `mouthStretch`) compatible with `emotionFaceWeights`
 *      - `sampleVisemeAt(synthesis, tSec)`
 *      - `mergeLipSyncFaceWeights(faceWeights, viseme)`
 *   2. Spatial Acoustic Speech Bus (`SpatialSpeechBus`):
 *      - Physical 3D acoustic propagation: inverse-distance attenuation, speaker mouth directivity,
 *        occlusion/wall attenuation + diffraction LPF, Woodworth spherical-head ITD, contralateral
 *        head-shadowing ILD, early room reflections, machinery/servo noise sources, competing
 *        simultaneous speakers, and microphone soft-clipping
 *      - `renderListenerAudio(listenerId, headEars, nSamples, noiseFloorRms)` -> stereo PCM
 *      - `transcribeForListener(listenerId, headEars, options)` -> SNR-grounded speech recognition
 *        with ZERO telepathic text passing (clean at high SNR > 12 dB, honest word dropouts in
 *        degraded SNR, unintelligible failure when buried < -3 dB or heavily occluded)
 *      - Conversational turn-taking & repair: floor state (`idle`, `speaking`, `overlap/barge_in`,
 *        `clarification_requested`), multi-party addressing (`to`), utterance history, `.save()`/`.load()`
 *   3. Persistent Epistemically Isolated Social Cognition (`SocialCognitionEngine`):
 *      - Wraps `resolveMind` / `stepMind` / `resolvePhysiology` for human and robotic colleagues
 *      - Persistent `role`, `expertise`, `goals`, `commitments`, `beliefs` (`confidence`, `source`,
 *        `timestamp`), `workingMemory`, `attentionTarget`, `relationships`, `conversationHistory`
 *      - Pluggable sync/async cognitive backend (`deterministic` built-in or custom function)
 *      - STRICT EPISTEMIC ISOLATION in `observeFor(agentId, worldSnapshot)` — never leaks another
 *        agent's private beliefs, hidden goals, unshared secrets, or internal thoughts
 *      - Deterministic plain-data `.save()` / `.load(state)`
 */

import {
    resolveMind,
    stepMind,
    applyMindCommand,
    resolvePhysiology,
    emotionFaceWeights,
} from './sim-human-state.js';
import { makeRng } from './modal-acoustics.js';

const TAU = Math.PI * 2;
const SPEED_OF_SOUND = 343.0; // m/s at 20 °C

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const round3 = x => Math.round(x * 1000) / 1000;
const round4 = x => Math.round(x * 10000) / 10000;
const finite = x => typeof x === 'number' && Number.isFinite(x);

function deepClone(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(deepClone);
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = deepClone(val);
    return out;
}

function hashString32(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
}

function nextGaussian(rng) {
    let u = 0;
    while (u <= 1e-12) u = rng();
    const v = rng();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(TAU * v);
}

function sub3(a, b) {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function dot3(a, b) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a, b) {
    return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ];
}

function norm3(a, fallback = [0, 1, 0]) {
    const len = Math.hypot(a[0], a[1], a[2]);
    if (len < 1e-12) return [...fallback];
    return [a[0] / len, a[1] / len, a[2] / len];
}

// ============================================================================
// 1. Formant Speech Synthesis & Synchronized 60 Hz Lip-Sync Visemes
// ============================================================================

export const DEFAULT_VOCAL_PROFILE = Object.freeze({
    pitchHz: 175,          // fundamental F0 (Hz): ~120 masculine, ~205 feminine, ~155 neutral/robot
    formantScale: 1.0,     // vocal tract length multiplier (>1 shorter tract / brighter)
    speakingRateWps: 2.6,  // baseline words per second
    valence: 0.1,          // -1..1 emotional valence
    arousal: 0.25,         // 0..1 sympathetic/vocal arousal
    fatigue: 0.1,          // 0..1 vocal/physical fatigue
    level: 0.22,           // nominal source RMS scale at 1 m reference distance
});

/**
 * Physically grounded English phoneme acoustic & articulatory viseme table:
 *   f: [F1, F2, F3] formant frequencies (Hz, adult neutral reference)
 *   b: [B1, B2, B3] formant bandwidths (Hz)
 *   voice: glottal voicing gain (0..1)
 *   noise: frication/aspiration turbulence gain (0..1)
 *   noiseHz: center frequency of fricative constriction resonance (Hz)
 *   dur: relative duration weight
 *   amp: relative acoustic amplitude weight
 *   v: ARKit-compatible viseme targets { jawOpen, mouthFunnel, mouthPucker, mouthSmile, mouthStretch }
 */
export const PHONEME_TABLE = Object.freeze({
    SIL: { f: [500, 1500, 2500], b: [100, 140, 200], voice: 0.0, noise: 0.0, noiseHz: 2500, dur: 1.0, amp: 0.0, v: { jawOpen: 0.02, mouthFunnel: 0.0, mouthPucker: 0.0, mouthSmile: 0.0, mouthStretch: 0.0 } },
    AA:  { f: [730, 1090, 2440], b: [75, 110, 170],  voice: 1.0, noise: 0.02, noiseHz: 2000, dur: 1.35, amp: 1.0,  v: { jawOpen: 0.72, mouthFunnel: 0.12, mouthPucker: 0.04, mouthSmile: 0.05, mouthStretch: 0.08 } },
    AE:  { f: [660, 1720, 2410], b: [75, 115, 170],  voice: 1.0, noise: 0.02, noiseHz: 2200, dur: 1.25, amp: 0.96, v: { jawOpen: 0.56, mouthFunnel: 0.06, mouthPucker: 0.0,  mouthSmile: 0.28, mouthStretch: 0.36 } },
    AH:  { f: [580, 1250, 2480], b: [70, 105, 165],  voice: 1.0, noise: 0.02, noiseHz: 2100, dur: 0.95, amp: 0.88, v: { jawOpen: 0.44, mouthFunnel: 0.10, mouthPucker: 0.05, mouthSmile: 0.05, mouthStretch: 0.10 } },
    AO:  { f: [570, 840, 2410],  b: [70, 95, 160],   voice: 1.0, noise: 0.02, noiseHz: 1800, dur: 1.30, amp: 0.95, v: { jawOpen: 0.52, mouthFunnel: 0.58, mouthPucker: 0.34, mouthSmile: 0.0,  mouthStretch: 0.0 } },
    EH:  { f: [530, 1840, 2480], b: [65, 110, 170],  voice: 1.0, noise: 0.02, noiseHz: 2400, dur: 1.10, amp: 0.92, v: { jawOpen: 0.40, mouthFunnel: 0.04, mouthPucker: 0.0,  mouthSmile: 0.34, mouthStretch: 0.38 } },
    ER:  { f: [490, 1350, 1690], b: [70, 105, 145],  voice: 1.0, noise: 0.03, noiseHz: 1900, dur: 1.15, amp: 0.86, v: { jawOpen: 0.30, mouthFunnel: 0.36, mouthPucker: 0.26, mouthSmile: 0.04, mouthStretch: 0.08 } },
    IH:  { f: [390, 1990, 2550], b: [60, 105, 165],  voice: 1.0, noise: 0.02, noiseHz: 2600, dur: 0.95, amp: 0.86, v: { jawOpen: 0.26, mouthFunnel: 0.04, mouthPucker: 0.0,  mouthSmile: 0.42, mouthStretch: 0.40 } },
    IY:  { f: [270, 2290, 3010], b: [55, 110, 175],  voice: 1.0, noise: 0.02, noiseHz: 2900, dur: 1.25, amp: 0.90, v: { jawOpen: 0.18, mouthFunnel: 0.02, mouthPucker: 0.0,  mouthSmile: 0.62, mouthStretch: 0.54 } },
    OW:  { f: [450, 880, 2350],  b: [65, 95, 160],   voice: 1.0, noise: 0.02, noiseHz: 1800, dur: 1.30, amp: 0.94, v: { jawOpen: 0.38, mouthFunnel: 0.64, mouthPucker: 0.54, mouthSmile: 0.0,  mouthStretch: 0.0 } },
    UH:  { f: [440, 1020, 2240], b: [65, 100, 160],  voice: 1.0, noise: 0.02, noiseHz: 1900, dur: 1.00, amp: 0.85, v: { jawOpen: 0.28, mouthFunnel: 0.48, mouthPucker: 0.46, mouthSmile: 0.0,  mouthStretch: 0.02 } },
    UW:  { f: [300, 870, 2240],  b: [60, 95, 160],   voice: 1.0, noise: 0.02, noiseHz: 1700, dur: 1.20, amp: 0.88, v: { jawOpen: 0.16, mouthFunnel: 0.52, mouthPucker: 0.78, mouthSmile: 0.0,  mouthStretch: 0.0 } },
    // Nasals, liquids, glides
    M:   { f: [280, 1150, 2200], b: [90, 160, 220],  voice: 0.72, noise: 0.01, noiseHz: 1500, dur: 0.75, amp: 0.56, v: { jawOpen: 0.03, mouthFunnel: 0.02, mouthPucker: 0.14, mouthSmile: 0.04, mouthStretch: 0.08 } },
    N:   { f: [300, 1480, 2400], b: [90, 160, 220],  voice: 0.74, noise: 0.02, noiseHz: 1800, dur: 0.70, amp: 0.58, v: { jawOpen: 0.16, mouthFunnel: 0.05, mouthPucker: 0.02, mouthSmile: 0.14, mouthStretch: 0.16 } },
    L:   { f: [360, 1280, 2550], b: [75, 120, 180],  voice: 0.86, noise: 0.02, noiseHz: 2000, dur: 0.75, amp: 0.70, v: { jawOpen: 0.28, mouthFunnel: 0.08, mouthPucker: 0.04, mouthSmile: 0.16, mouthStretch: 0.18 } },
    R:   { f: [420, 1220, 1680], b: [75, 115, 155],  voice: 0.86, noise: 0.03, noiseHz: 1800, dur: 0.75, amp: 0.72, v: { jawOpen: 0.22, mouthFunnel: 0.32, mouthPucker: 0.28, mouthSmile: 0.04, mouthStretch: 0.08 } },
    W:   { f: [310, 760, 2250],  b: [65, 100, 170],  voice: 0.88, noise: 0.02, noiseHz: 1600, dur: 0.75, amp: 0.72, v: { jawOpen: 0.14, mouthFunnel: 0.45, mouthPucker: 0.72, mouthSmile: 0.0,  mouthStretch: 0.0 } },
    Y:   { f: [290, 2180, 2950], b: [60, 110, 175],  voice: 0.88, noise: 0.02, noiseHz: 2800, dur: 0.70, amp: 0.72, v: { jawOpen: 0.16, mouthFunnel: 0.02, mouthPucker: 0.0,  mouthSmile: 0.50, mouthStretch: 0.42 } },
    // Fricatives
    S:   { f: [450, 1800, 3200], b: [140, 220, 300], voice: 0.0,  noise: 0.85, noiseHz: 5200, dur: 0.85, amp: 0.48, v: { jawOpen: 0.12, mouthFunnel: 0.06, mouthPucker: 0.02, mouthSmile: 0.30, mouthStretch: 0.34 } },
    SH:  { f: [420, 1950, 2700], b: [140, 210, 280], voice: 0.0,  noise: 0.88, noiseHz: 3000, dur: 0.90, amp: 0.54, v: { jawOpen: 0.16, mouthFunnel: 0.56, mouthPucker: 0.40, mouthSmile: 0.02, mouthStretch: 0.04 } },
    F:   { f: [460, 1350, 2500], b: [150, 220, 280], voice: 0.0,  noise: 0.65, noiseHz: 4200, dur: 0.80, amp: 0.38, v: { jawOpen: 0.10, mouthFunnel: 0.08, mouthPucker: 0.08, mouthSmile: 0.12, mouthStretch: 0.22 } },
    TH:  { f: [460, 1550, 2600], b: [150, 220, 280], voice: 0.22, noise: 0.55, noiseHz: 4000, dur: 0.75, amp: 0.38, v: { jawOpen: 0.18, mouthFunnel: 0.06, mouthPucker: 0.02, mouthSmile: 0.18, mouthStretch: 0.24 } },
    Z:   { f: [420, 1780, 3100], b: [120, 200, 280], voice: 0.55, noise: 0.62, noiseHz: 4800, dur: 0.80, amp: 0.58, v: { jawOpen: 0.12, mouthFunnel: 0.06, mouthPucker: 0.02, mouthSmile: 0.28, mouthStretch: 0.32 } },
    V:   { f: [400, 1300, 2450], b: [120, 190, 260], voice: 0.60, noise: 0.42, noiseHz: 3600, dur: 0.75, amp: 0.54, v: { jawOpen: 0.10, mouthFunnel: 0.08, mouthPucker: 0.08, mouthSmile: 0.12, mouthStretch: 0.20 } },
    HH:  { f: [520, 1500, 2500], b: [140, 200, 260], voice: 0.15, noise: 0.55, noiseHz: 2200, dur: 0.65, amp: 0.36, v: { jawOpen: 0.32, mouthFunnel: 0.10, mouthPucker: 0.04, mouthSmile: 0.08, mouthStretch: 0.10 } },
    // Plosives
    P:   { f: [350, 1100, 2200], b: [120, 180, 240], voice: 0.0,  noise: 0.62, noiseHz: 1800, dur: 0.60, amp: 0.42, v: { jawOpen: 0.02, mouthFunnel: 0.0,  mouthPucker: 0.16, mouthSmile: 0.02, mouthStretch: 0.06 } },
    B:   { f: [320, 1100, 2200], b: [110, 170, 230], voice: 0.58, noise: 0.32, noiseHz: 1500, dur: 0.60, amp: 0.56, v: { jawOpen: 0.04, mouthFunnel: 0.0,  mouthPucker: 0.14, mouthSmile: 0.02, mouthStretch: 0.06 } },
    T:   { f: [400, 1700, 2700], b: [130, 190, 260], voice: 0.0,  noise: 0.72, noiseHz: 3800, dur: 0.58, amp: 0.44, v: { jawOpen: 0.16, mouthFunnel: 0.05, mouthPucker: 0.02, mouthSmile: 0.20, mouthStretch: 0.22 } },
    D:   { f: [380, 1680, 2650], b: [120, 180, 250], voice: 0.60, noise: 0.38, noiseHz: 3200, dur: 0.58, amp: 0.58, v: { jawOpen: 0.18, mouthFunnel: 0.05, mouthPucker: 0.02, mouthSmile: 0.18, mouthStretch: 0.20 } },
    K:   { f: [420, 1550, 2350], b: [130, 190, 250], voice: 0.0,  noise: 0.70, noiseHz: 2500, dur: 0.62, amp: 0.45, v: { jawOpen: 0.24, mouthFunnel: 0.08, mouthPucker: 0.04, mouthSmile: 0.12, mouthStretch: 0.14 } },
    G:   { f: [390, 1520, 2300], b: [120, 180, 240], voice: 0.60, noise: 0.36, noiseHz: 2200, dur: 0.62, amp: 0.58, v: { jawOpen: 0.24, mouthFunnel: 0.08, mouthPucker: 0.04, mouthSmile: 0.12, mouthStretch: 0.14 } },
});

const DIGIT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];

/** Convert a single English-ish word token into a sequence of phoneme symbols. */
function wordToPhonemes(rawWord) {
    // Expand dots/underscores and digits naturally (e.g. "parser.py" -> "parser dot pie", "42" -> "four two")
    const expanded = rawWord
        .toLowerCase()
        .replace(/\.py\b/g, ' dot pie')
        .replace(/\.js\b/g, ' dot jay ess')
        .replace(/[_./-]+/g, ' ')
        .replace(/[0-9]/g, d => ` ${DIGIT_WORDS[Number(d)]} `)
        .replace(/[^a-z\s]/g, '')
        .trim();

    if (!expanded) return ['AH'];
    const parts = expanded.split(/\s+/);
    const out = [];

    for (let pi = 0; pi < parts.length; pi++) {
        const w = parts[pi];
        let i = 0;
        while (i < w.length) {
            const c = w[i];
            const pair = w.slice(i, i + 2);
            const tri = w.slice(i, i + 3);

            // Common trigraphs
            if (tri === 'ing' && i + 3 === w.length) { out.push('IH', 'N'); i += 3; continue; }
            if (tri === 'ion') { out.push('Y', 'AH', 'N'); i += 3; continue; }
            if (tri === 'igh') { out.push('AA', 'IY'); i += 3; continue; }
            if (tri === 'ure') { out.push('Y', 'UH', 'R'); i += 3; continue; }

            // Digraphs
            if (pair === 'sh' || pair === 'ch') { out.push('SH'); i += 2; continue; }
            if (pair === 'th') { out.push('TH'); i += 2; continue; }
            if (pair === 'ph') { out.push('F'); i += 2; continue; }
            if (pair === 'wh') { out.push('W'); i += 2; continue; }
            if (pair === 'ng') { out.push('N'); i += 2; continue; }
            if (pair === 'ck') { out.push('K'); i += 2; continue; }
            if (pair === 'qu') { out.push('K', 'W'); i += 2; continue; }
            if (pair === 'ee' || pair === 'ea') { out.push('IY'); i += 2; continue; }
            if (pair === 'oo') { out.push('UW'); i += 2; continue; }
            if (pair === 'ou' || pair === 'ow') { out.push('AA', 'UW'); i += 2; continue; }
            if (pair === 'ai' || pair === 'ay' || pair === 'ei') { out.push('EH', 'IY'); i += 2; continue; }
            if (pair === 'oi' || pair === 'oy') { out.push('AO', 'IY'); i += 2; continue; }
            if (pair === 'au' || pair === 'aw') { out.push('AO'); i += 2; continue; }
            if (pair === 'oa') { out.push('OW'); i += 2; continue; }
            if (pair === 'ie') { out.push('AA', 'IY'); i += 2; continue; }
            if (pair === 'er' || pair === 'ir' || pair === 'ur') { out.push('ER'); i += 2; continue; }
            if (pair === 'ar') { out.push('AA', 'R'); i += 2; continue; }
            if (pair === 'or') { out.push('AO', 'R'); i += 2; continue; }

            // Silent trailing 'e' on multi-letter words
            if (c === 'e' && i === w.length - 1 && w.length > 2) {
                i += 1;
                continue;
            }
            // Collapse doubled consonants
            if (i + 1 < w.length && w[i + 1] === c && !'aeiou'.includes(c)) {
                i += 1;
            }

            switch (c) {
                case 'a': out.push(i + 2 < w.length && w[i + 2] === 'e' ? 'EH' : 'AE'); break;
                case 'e': out.push('EH'); break;
                case 'i': out.push(i + 2 < w.length && w[i + 2] === 'e' ? 'AA' : 'IH'); break;
                case 'o': out.push(i === w.length - 1 ? 'OW' : 'AA'); break;
                case 'u': out.push('AH'); break;
                case 'y': out.push(i === 0 ? 'Y' : 'IY'); break;
                case 'b': out.push('B'); break;
                case 'c': out.push(i + 1 < w.length && 'eiy'.includes(w[i + 1]) ? 'S' : 'K'); break;
                case 'd': out.push('D'); break;
                case 'f': out.push('F'); break;
                case 'g': out.push('G'); break;
                case 'h': out.push('HH'); break;
                case 'j': out.push('D', 'SH'); break;
                case 'k': out.push('K'); break;
                case 'l': out.push('L'); break;
                case 'm': out.push('M'); break;
                case 'n': out.push('N'); break;
                case 'p': out.push('P'); break;
                case 'q': out.push('K'); break;
                case 'r': out.push('R'); break;
                case 's': out.push(i > 0 && 'aeiou'.includes(w[i - 1]) && i === w.length - 1 ? 'Z' : 'S'); break;
                case 't': out.push('T'); break;
                case 'v': out.push('V'); break;
                case 'w': out.push('W'); break;
                case 'x': out.push('K', 'S'); break;
                case 'z': out.push('Z'); break;
                default: break;
            }
            i += 1;
        }
        if (pi + 1 < parts.length) out.push('SIL');
    }
    return out.length ? out : ['AH'];
}

/** 2-pole damped resonant formant filter (exact Klatt resonator). */
class FormantResonator {
    constructor(sampleRate) {
        this.sampleRate = sampleRate;
        this.a = 1;
        this.b = 0;
        this.c = 0;
        this.y1 = 0;
        this.y2 = 0;
    }

    set(freqHz, bwHz) {
        const sr = this.sampleRate;
        const f = clamp(freqHz, 60, 0.45 * sr);
        const bw = clamp(bwHz, 25, 0.25 * sr);
        const r = Math.exp(-Math.PI * bw / sr);
        this.c = -(r * r);
        this.b = 2.0 * r * Math.cos(TAU * f / sr);
        this.a = 1.0 - this.b - this.c;
    }

    process(x) {
        const y = this.a * x + this.b * this.y1 + this.c * this.y2;
        this.y2 = this.y1;
        this.y1 = y;
        return y;
    }
}

/**
 * Synthesize real formant-filtered vocal tract PCM audio + synchronized 60 Hz ARKit-compatible
 * lip-sync viseme/blendshape timeline from text + speaker vocal profile.
 *
 * @param {string} text
 * @param {object} [options]
 * @returns {{
 *   text: string,
 *   sampleRate: number,
 *   frameRateHz: number,
 *   durationSec: number,
 *   pcm: Float32Array,
 *   rms: number,
 *   peak: number,
 *   words: Array<{ word: string, cleanWord: string, startSec: number, endSec: number, rms: number }>,
 *   phonemes: Array<{ phone: string, startSec: number, endSec: number, viseme: object }>,
 *   visemes: Array<{ t: number, jawOpen: number, mouthFunnel: number, mouthPucker: number, mouthSmile: number, mouthStretch: number }>,
 *   profile: object
 * }}
 */
export function synthesizeUtterance(text, options = {}) {
    const cleanText = String(text ?? '').trim();
    const sampleRate = Math.max(8000, Math.round(options.sampleRate ?? 16000));
    const frameRateHz = Math.max(15, Math.round(options.frameRateHz ?? 60));

    const basePitch = clamp(options.pitchHz ?? DEFAULT_VOCAL_PROFILE.pitchHz, 65, 420);
    const formantScale = clamp(options.formantScale ?? DEFAULT_VOCAL_PROFILE.formantScale, 0.72, 1.38);
    const baseRateWps = clamp(options.speakingRateWps ?? DEFAULT_VOCAL_PROFILE.speakingRateWps, 1.0, 5.5);
    const valence = clamp(options.valence ?? DEFAULT_VOCAL_PROFILE.valence, -1, 1);
    const arousal = clamp(options.arousal ?? DEFAULT_VOCAL_PROFILE.arousal, 0, 1);
    const fatigue = clamp(options.fatigue ?? DEFAULT_VOCAL_PROFILE.fatigue, 0, 1);
    const targetLevel = clamp(options.level ?? DEFAULT_VOCAL_PROFILE.level, 0.02, 0.85);
    const seed = options.seed ?? (hashString32(cleanText || 'silence') ^ Math.round(basePitch * 17));
    const rng = makeRng(seed);

    // Prosody & speaking rate modulated by arousal, fatigue, valence
    const effectiveWps = clamp(baseRateWps * (1.0 + 0.18 * (arousal - 0.25) - 0.24 * fatigue), 1.1, 5.2);
    const pitchMean = clamp(basePitch * (1.0 + 0.14 * arousal + 0.05 * valence - 0.08 * fatigue), 65, 440);
    const isQuestion = cleanText.endsWith('?');
    const isExclamation = cleanText.endsWith('!');

    const rawTokens = cleanText ? cleanText.split(/\s+/) : [];
    const phoneSeq = [];
    const wordRanges = [];

    // Brief leading & trailing silence buffers (35 ms)
    const leadSilenceSec = 0.035;
    const basePhoneSec = clamp(0.42 / effectiveWps / 2.2, 0.042, 0.13);

    let cursorSec = 0;
    phoneSeq.push({ phone: 'SIL', startSec: 0, endSec: leadSilenceSec, wordIdx: -1 });
    cursorSec = leadSilenceSec;

    for (let wi = 0; wi < rawTokens.length; wi++) {
        const tok = rawTokens[wi];
        const phones = wordToPhonemes(tok);
        const wStart = cursorSec;
        for (let pi = 0; pi < phones.length; pi++) {
            const p = phones[pi];
            const entry = PHONEME_TABLE[p] ?? PHONEME_TABLE.AH;
            const dur = basePhoneSec * entry.dur * (p === 'SIL' ? 0.55 : 1.0);
            phoneSeq.push({ phone: p, startSec: cursorSec, endSec: cursorSec + dur, wordIdx: wi });
            cursorSec += dur;
        }
        const wEnd = cursorSec;
        const cleanWord = tok.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9._-]+$/g, '');
        wordRanges.push({ word: tok, cleanWord: cleanWord || tok, startSec: wStart, endSec: wEnd, rms: 0 });

        // Inter-word / punctuation pause
        let gapSec = 0.032 / (0.6 + 0.4 * (effectiveWps / 2.6));
        if (/[,;:]$/.test(tok)) gapSec += 0.12;
        else if (/[.!?]$/.test(tok)) gapSec += 0.19;
        if (wi + 1 < rawTokens.length) {
            phoneSeq.push({ phone: 'SIL', startSec: cursorSec, endSec: cursorSec + gapSec, wordIdx: -1 });
            cursorSec += gapSec;
        }
    }

    const tailSilenceSec = 0.05;
    phoneSeq.push({ phone: 'SIL', startSec: cursorSec, endSec: cursorSec + tailSilenceSec, wordIdx: -1 });
    cursorSec += tailSilenceSec;

    const durationSec = Math.max(0.08, cursorSec);
    const nSamples = Math.max(1, Math.round(durationSec * sampleRate));
    const pcm = new Float32Array(nSamples);

    // Vocal tract cascade formant filters (F1 -> F2 -> F3) + fricative bandpass resonator
    const f1 = new FormantResonator(sampleRate);
    const f2 = new FormantResonator(sampleRate);
    const f3 = new FormantResonator(sampleRate);
    const fricRes = new FormantResonator(sampleRate);

    let segIdx = 0;
    let glottalPhase = 0.0;
    let prevSample = 0.0;
    let curF1 = 500 * formantScale, curF2 = 1500 * formantScale, curF3 = 2500 * formantScale;
    let curB1 = 80, curB2 = 120, curB3 = 180;
    let curVoice = 0, curNoise = 0, curNoiseHz = 2800, curAmp = 0;

    // Coarticulation smoothing time constant (~14 ms)
    const smoothAlpha = 1.0 - Math.exp(-1.0 / (0.014 * sampleRate));
    const breathiness = 0.025 + 0.09 * fatigue + 0.02 * (1 - arousal);
    const pitchRange = 0.12 + 0.16 * arousal + 0.06 * Math.max(0, valence) - 0.07 * fatigue;

    // Update resonator coefficients every control block (16 samples ≈ 1 ms at 16 kHz)
    const ctrlBlock = Math.max(8, Math.round(sampleRate / 1000));
    let sumSq = 0;
    let peak = 0;

    for (let n = 0; n < nSamples; n++) {
        const t = n / sampleRate;
        while (segIdx + 1 < phoneSeq.length && t >= phoneSeq[segIdx].endSec) {
            segIdx++;
        }
        const seg = phoneSeq[segIdx];
        const target = PHONEME_TABLE[seg.phone] ?? PHONEME_TABLE.SIL;
        const segLen = Math.max(1e-4, seg.endSec - seg.startSec);
        const segU = clamp((t - seg.startSec) / segLen, 0, 1);

        // Smooth coarticulation toward target formant frequencies & gains
        const smileFormantBoost = 1.0 + 0.04 * valence;
        const tgtF1 = target.f[0] * formantScale * smileFormantBoost;
        const tgtF2 = target.f[1] * formantScale * smileFormantBoost;
        const tgtF3 = target.f[2] * formantScale;
        curF1 += (tgtF1 - curF1) * smoothAlpha;
        curF2 += (tgtF2 - curF2) * smoothAlpha;
        curF3 += (tgtF3 - curF3) * smoothAlpha;
        curB1 += (target.b[0] - curB1) * smoothAlpha;
        curB2 += (target.b[1] - curB2) * smoothAlpha;
        curB3 += (target.b[2] - curB3) * smoothAlpha;
        curVoice += (target.voice - curVoice) * smoothAlpha;
        curNoise += (target.noise - curNoise) * smoothAlpha;
        curNoiseHz += (target.noiseHz * formantScale - curNoiseHz) * smoothAlpha;

        // Raised-cosine phoneme envelope (soft onset/offset, no clicks)
        const env = seg.phone === 'SIL' ? 0.0 : Math.sin(Math.PI * clamp(segU, 0.03, 0.97));
        const tgtAmp = target.amp * (0.45 + 0.55 * Math.pow(env, 0.45));
        curAmp += (tgtAmp - curAmp) * smoothAlpha;

        if ((n % ctrlBlock) === 0) {
            f1.set(curF1, curB1);
            f2.set(curF2, curB2);
            f3.set(curF3, curB3);
            fricRes.set(curNoiseHz, Math.max(220, curNoiseHz * 0.28));
        }

        // Intonation contour F0(t): declination + syllabic accent + question/exclamation terminal
        const uPhrase = t / durationSec;
        const declin = 1.0 - 0.14 * uPhrase;
        const terminal = isQuestion
            ? 0.24 * Math.pow(clamp((uPhrase - 0.65) / 0.35, 0, 1), 1.6)
            : isExclamation
                ? 0.12 * Math.sin(Math.PI * uPhrase)
                : -0.06 * Math.pow(clamp((uPhrase - 0.78) / 0.22, 0, 1), 1.4);
        const accent = pitchRange * 0.45 * Math.sin(TAU * (effectiveWps * 0.85) * t + 0.4);
        const vibrato = 0.008 * Math.sin(TAU * 5.4 * t);
        const f0 = clamp(pitchMean * (declin + terminal + accent + vibrato), 60, 480);

        // Rosenberg-C glottal derivative pulse (physically grounded rich harmonic spectrum)
        glottalPhase += f0 / sampleRate;
        if (glottalPhase >= 1.0) glottalPhase -= Math.floor(glottalPhase);
        let glottal = 0.0;
        const openPhase = 0.42 + 0.12 * fatigue; // fatigued voice has softer/wider glottal pulse
        const closePhase = 0.16;
        if (glottalPhase < openPhase) {
            const x = glottalPhase / openPhase;
            glottal = Math.sin(Math.PI * x);
        } else if (glottalPhase < openPhase + closePhase) {
            const x = (glottalPhase - openPhase) / closePhase;
            glottal = -0.85 * Math.cos(Math.PI * 0.5 * x);
        }
        // Subtle glottal aspiration turbulence
        const turb = nextGaussian(rng);
        const voicedExc = curVoice * (glottal + breathiness * turb);
        const tractOut = f3.process(f2.process(f1.process(voicedExc)));

        // Fricative / burst noise branch
        const fricOut = curNoise * fricRes.process(turb * 0.55);

        // Lip radiation first-difference (+6 dB/oct high-frequency radiation characteristic)
        const raw = (tractOut * 1.65 + fricOut * 0.55) * curAmp;
        const radiated = raw - 0.86 * prevSample;
        prevSample = raw;

        const outSample = radiated;
        pcm[n] = outSample;
        sumSq += outSample * outSample;
        const a = Math.abs(outSample);
        if (a > peak) peak = a;
    }

    // Normalize vocal tract output to physically calibrated conversational speech level at 1 m
    // modulated by arousal (+3 dB excited) and fatigue (-3 dB tired).
    const levelMod = targetLevel * (1.0 + 0.35 * arousal - 0.25 * fatigue);
    const rawRms = Math.sqrt(sumSq / nSamples);
    if (rawRms > 1e-8 && rawTokens.length > 0) {
        const scale = levelMod / rawRms;
        sumSq = 0;
        peak = 0;
        for (let n = 0; n < nSamples; n++) {
            const s = Math.tanh(pcm[n] * scale * 1.1) / 1.1;
            pcm[n] = s;
            sumSq += s * s;
            const a = Math.abs(s);
            if (a > peak) peak = a;
        }
    }
    const finalRms = Math.sqrt(sumSq / nSamples);

    // Compute per-word acoustic RMS from actual synthesized PCM!
    for (let wi = 0; wi < wordRanges.length; wi++) {
        const wr = wordRanges[wi];
        const i0 = clamp(Math.floor(wr.startSec * sampleRate), 0, nSamples - 1);
        const i1 = clamp(Math.ceil(wr.endSec * sampleRate), i0 + 1, nSamples);
        let wSq = 0;
        for (let i = i0; i < i1; i++) wSq += pcm[i] * pcm[i];
        wr.rms = round4(Math.sqrt(wSq / Math.max(1, i1 - i0)));
    }

    // Generate synchronized 60 Hz lip-sync viseme/blendshape timeline
    const nFrames = Math.max(1, Math.ceil(durationSec * frameRateHz) + 1);
    const visemes = new Array(nFrames);
    const articulatoryScale = clamp(1.0 + 0.18 * arousal - 0.28 * fatigue, 0.55, 1.25);
    const smileBias = clamp(Math.max(0, valence) * 0.22, 0, 0.28);

    let vJaw = 0, vFunnel = 0, vPucker = 0, vSmile = smileBias, vStretch = 0;
    const vSmooth = clamp(1.0 - Math.exp(-1.0 / (0.045 * frameRateHz)), 0.15, 0.75);
    let pIdx = 0;

    for (let fi = 0; fi < nFrames; fi++) {
        const t = fi / frameRateHz;
        while (pIdx + 1 < phoneSeq.length && t >= phoneSeq[pIdx].endSec) pIdx++;
        const seg = phoneSeq[pIdx];
        const entry = PHONEME_TABLE[seg.phone] ?? PHONEME_TABLE.SIL;
        const tgt = entry.v;

        // Also tie jaw micro-envelope slightly to real local PCM energy so audio & lips stay locked
        const s0 = clamp(Math.floor(t * sampleRate), 0, nSamples - 1);
        const s1 = clamp(s0 + Math.round(sampleRate / frameRateHz), s0 + 1, nSamples);
        let frameSq = 0;
        for (let s = s0; s < s1; s++) frameSq += pcm[s] * pcm[s];
        const frameEnv = clamp(Math.sqrt(frameSq / Math.max(1, s1 - s0)) / Math.max(0.05, levelMod * 1.4), 0, 1.2);

        const tJaw = clamp(tgt.jawOpen * articulatoryScale * (0.65 + 0.35 * frameEnv), 0, 1);
        const tFunnel = clamp(tgt.mouthFunnel * articulatoryScale, 0, 1);
        const tPucker = clamp(tgt.mouthPucker * articulatoryScale, 0, 1);
        const tSmile = clamp(tgt.mouthSmile * articulatoryScale + smileBias, 0, 1);
        const tStretch = clamp(tgt.mouthStretch * articulatoryScale, 0, 1);

        vJaw += (tJaw - vJaw) * vSmooth;
        vFunnel += (tFunnel - vFunnel) * vSmooth;
        vPucker += (tPucker - vPucker) * vSmooth;
        vSmile += (tSmile - vSmile) * vSmooth;
        vStretch += (tStretch - vStretch) * vSmooth;

        visemes[fi] = {
            t: round4(t),
            jawOpen: round3(clamp(vJaw, 0, 1)),
            mouthFunnel: round3(clamp(vFunnel, 0, 1)),
            mouthPucker: round3(clamp(vPucker, 0, 1)),
            mouthSmile: round3(clamp(vSmile, 0, 1)),
            mouthStretch: round3(clamp(vStretch, 0, 1)),
        };
    }

    const phonemes = phoneSeq.map(s => ({
        phone: s.phone,
        startSec: round4(s.startSec),
        endSec: round4(s.endSec),
        viseme: { ...(PHONEME_TABLE[s.phone] ?? PHONEME_TABLE.SIL).v },
    }));

    return {
        text: cleanText,
        sampleRate,
        frameRateHz,
        durationSec: round4(durationSec),
        pcm,
        rms: round4(finalRms),
        peak: round4(peak),
        words: wordRanges,
        phonemes,
        visemes,
        profile: {
            pitchHz: round3(pitchMean),
            formantScale: round3(formantScale),
            speakingRateWps: round3(effectiveWps),
            valence: round3(valence),
            arousal: round3(arousal),
            fatigue: round3(fatigue),
            level: round4(levelMod),
        },
    };
}

/** Sample interpolated viseme blendshapes from a synthesized utterance at local time `tSec`. */
export function sampleVisemeAt(synthesis, tSec) {
    if (!synthesis?.visemes?.length || tSec < 0 || tSec > synthesis.durationSec) {
        return { t: round4(Math.max(0, tSec ?? 0)), jawOpen: 0, mouthFunnel: 0, mouthPucker: 0, mouthSmile: 0, mouthStretch: 0 };
    }
    const fps = synthesis.frameRateHz ?? 60;
    const f = clamp(tSec * fps, 0, synthesis.visemes.length - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(synthesis.visemes.length - 1, i0 + 1);
    const a = f - i0;
    const v0 = synthesis.visemes[i0];
    const v1 = synthesis.visemes[i1];
    return {
        t: round4(tSec),
        jawOpen: round3(v0.jawOpen + (v1.jawOpen - v0.jawOpen) * a),
        mouthFunnel: round3(v0.mouthFunnel + (v1.mouthFunnel - v0.mouthFunnel) * a),
        mouthPucker: round3(v0.mouthPucker + (v1.mouthPucker - v0.mouthPucker) * a),
        mouthSmile: round3(v0.mouthSmile + (v1.mouthSmile - v0.mouthSmile) * a),
        mouthStretch: round3(v0.mouthStretch + (v1.mouthStretch - v0.mouthStretch) * a),
    };
}

/**
 * Merge a synchronized lip-sync viseme frame into an `emotionFaceWeights` ARKit 52-blendshape map.
 * Preserves emotional eye/brow weights while driving exact lip-sync channels cleanly.
 */
export function mergeLipSyncFaceWeights(faceWeights, viseme) {
    const out = { ...(faceWeights ?? {}) };
    if (!viseme) return out;
    const blend = (k, v) => {
        const merged = clamp(Math.max(out[k] ?? 0, v), 0, 1);
        if (merged > 0.001) out[k] = round3(merged);
    };
    blend('jawOpen', viseme.jawOpen ?? 0);
    blend('mouthFunnel', viseme.mouthFunnel ?? 0);
    blend('mouthPucker', viseme.mouthPucker ?? 0);
    if ((viseme.mouthSmile ?? 0) > 0.001) {
        blend('mouthSmileLeft', viseme.mouthSmile);
        blend('mouthSmileRight', viseme.mouthSmile);
    }
    if ((viseme.mouthStretch ?? 0) > 0.001) {
        blend('mouthStretchLeft', viseme.mouthStretch);
        blend('mouthStretchRight', viseme.mouthStretch);
    }
    return out;
}

// ============================================================================
// 2. Spatial Acoustic Speech Bus (3D Propagation + SNR-Gated Transcription)
// ============================================================================

/** Check if 3D segment p0->p1 intersects an axis-aligned acoustic barrier box `[min, max]`. */
function segmentIntersectsAabb(p0, p1, min, max) {
    let tMin = 0.0;
    let tMax = 1.0;
    for (let d = 0; d < 3; d++) {
        const dir = p1[d] - p0[d];
        if (Math.abs(dir) < 1e-12) {
            if (p0[d] < min[d] || p0[d] > max[d]) return false;
        } else {
            let t1 = (min[d] - p0[d]) / dir;
            let t2 = (max[d] - p0[d]) / dir;
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
            tMin = Math.max(tMin, t1);
            tMax = Math.min(tMax, t2);
            if (tMin > tMax) return false;
        }
    }
    return true;
}

/** Resolve head/ear listener geometry identically to `ModalAcousticEngine`. */
function resolveHeadEars(headEars) {
    const defaultPos = [0, 0, 1.6];
    const defaultFwd = [0, 1, 0];
    const defaultUp = [0, 0, 1];
    const earSpacing = headEars?.earSpacing ?? 0.17;

    let position = defaultPos;
    let forward = defaultFwd;
    let up = defaultUp;
    let right;

    if (headEars) {
        if (Array.isArray(headEars.leftEar) && Array.isArray(headEars.rightEar)) {
            const l = headEars.leftEar;
            const r = headEars.rightEar;
            position = [0.5 * (l[0] + r[0]), 0.5 * (l[1] + r[1]), 0.5 * (l[2] + r[2])];
            right = norm3(sub3(r, l), [1, 0, 0]);
            up = headEars.up ? norm3(headEars.up, defaultUp) : defaultUp;
            forward = headEars.forward ? norm3(headEars.forward, defaultFwd) : norm3(cross3(up, right), defaultFwd);
        } else {
            position = Array.isArray(headEars.position) ? headEars.position : defaultPos;
            forward = norm3(headEars.forward ?? defaultFwd, defaultFwd);
            up = norm3(headEars.up ?? defaultUp, defaultUp);
            right = norm3(cross3(forward, up), [1, 0, 0]);
        }
    } else {
        right = norm3(cross3(forward, up), [1, 0, 0]);
    }

    return { position, forward, up, right, headRadius: earSpacing * 0.5 };
}

/** Simple 1-pole low-pass filter for real-time occlusion muffling. */
class OnePoleLPF {
    constructor(sampleRate, cutoffHz = 12000) {
        this.sampleRate = sampleRate;
        this.y = 0;
        this.alpha = 1;
        this.setCutoff(cutoffHz);
    }

    setCutoff(cutoffHz) {
        const fc = clamp(cutoffHz, 120, 0.45 * this.sampleRate);
        const rc = 1.0 / (TAU * fc);
        const dt = 1.0 / this.sampleRate;
        this.alpha = dt / (rc + dt);
    }

    process(x) {
        this.y += this.alpha * (x - this.y);
        return this.y;
    }
}

export const FLOOR_STATES = Object.freeze({
    IDLE: 'idle',
    SPEAKING: 'speaking',
    OVERLAP: 'overlap/barge_in',
    CLARIFICATION: 'clarification_requested',
});

/**
 * Spatial Acoustic Speech Bus:
 *   - Routes every spoken utterance through 3D physical propagation (inverse-distance, speaker
 *     directivity, occlusion barriers/damping, competing simultaneous speakers, ambient + machinery
 *     noise floor).
 *   - Renders mixed binaural stereo microphone audio for any listener pose.
 *   - Performs honest SNR-grounded transcription (`transcribeForListener`) — zero telepathy!
 *   - Tracks conversational turn-taking floor state & clarification repair.
 */
export class SpatialSpeechBus {
    constructor(options = {}) {
        this.sampleRate = Math.max(8000, Math.round(options.sampleRate ?? 16000));
        this.roomDimensions = options.roomDimensions ? [...options.roomDimensions] : [8.0, 6.0, 3.0];
        this.roomAbsorption = clamp(options.roomAbsorption ?? 0.32, 0.05, 0.95);
        this.ambientNoiseRms = Math.max(0, options.ambientNoiseRms ?? 0.0018); // quiet office ~38 dB SPL eq.
        this.micSelfNoiseRms = Math.max(0, options.micSelfNoiseRms ?? 0.00025);
        this.maxHistory = Math.max(16, options.maxHistory ?? 256);
        this.seed = options.seed ?? 2026;
        this.rng = makeRng(this.seed);
        this.occlusionResolver = typeof options.occlusionResolver === 'function' ? options.occlusionResolver : null;

        this.time = options.startTime ?? 0.0;
        this.nextUtteranceSeq = 1;
        this.utterances = [];       // chronological utterance records (live + history)
        this.noiseSources = new Map(); // id -> { id, position, rms, spectrum, occlusion }
        this.walls = [];            // [{ id, min: [x,y,z], max: [x,y,z], attenuation: 0..1 }]
        this.pairOcclusions = new Map(); // `${a}|${b}` -> 0..1

        // Conversational turn-taking & repair state
        this.floor = {
            state: FLOOR_STATES.IDLE,
            activeSpeakers: [],
            lastSpeakerId: null,
            lastUtteranceId: null,
            pendingClarifications: [],
            bargeInCount: 0,
            turnCount: 0,
        };

        // Per-listener render state (tracks listener stream cursor & LPF state)
        this._listenerState = new Map();
    }

    /** Register a static or movable acoustic barrier box (e.g., drywall/concrete partition). */
    addWall(wall) {
        const entry = {
            id: wall.id ?? `wall-${this.walls.length + 1}`,
            min: [...wall.min],
            max: [...wall.max],
            attenuation: clamp(wall.attenuation ?? 0.85, 0, 1),
        };
        const idx = this.walls.findIndex(w => w.id === entry.id);
        if (idx >= 0) this.walls[idx] = entry;
        else this.walls.push(entry);
        return entry;
    }

    /** Set an explicit symmetric acoustic occlusion factor (0 = open air, 1 = thick wall) between two IDs. */
    setPairOcclusion(idA, idB, occlusion) {
        const occ = clamp(occlusion, 0, 1);
        this.pairOcclusions.set(`${idA}|${idB}`, occ);
        this.pairOcclusions.set(`${idB}|${idA}`, occ);
    }

    /** Register or update a 3D ambient/machinery/servo noise source. */
    setNoiseSource(id, config) {
        this.noiseSources.set(id, {
            id,
            position: [...(config.position ?? [0, 0, 1.0])],
            rms: Math.max(0, config.rms ?? 0.02),
            spectrum: config.spectrum ?? 'machinery',
            occlusion: clamp(config.occlusion ?? 0, 0, 1),
        });
    }

    removeNoiseSource(id) {
        this.noiseSources.delete(id);
    }

    /** Advance bus simulation clock and refresh conversational floor state. */
    advance(dt) {
        if (finite(dt) && dt > 0) this.time += dt;
        this._updateFloorState(this.time);
        return this.time;
    }

    /** Compute physical occlusion (0..1) along the acoustic path from `srcPos` to `dstPos`. */
    computeOcclusion(srcId, srcPos, dstId, dstPos, explicitOcclusion = null) {
        let occ = 0;
        if (finite(explicitOcclusion)) {
            occ = Math.max(occ, clamp(explicitOcclusion, 0, 1));
        }
        if (srcId && dstId) {
            const pairOcc = this.pairOcclusions.get(`${srcId}|${dstId}`);
            if (finite(pairOcc)) occ = Math.max(occ, pairOcc);
        }
        if (this.occlusionResolver) {
            const resolved = this.occlusionResolver(srcPos, dstPos, srcId, dstId);
            if (finite(resolved)) occ = Math.max(occ, clamp(resolved, 0, 1));
        }
        // Combine acoustic walls intersected along line of sight (transmissions multiply)
        let wallTransmission = 1.0;
        for (let i = 0; i < this.walls.length; i++) {
            const w = this.walls[i];
            if (segmentIntersectsAabb(srcPos, dstPos, w.min, w.max)) {
                wallTransmission *= (1.0 - w.attenuation);
            }
        }
        const wallOcc = 1.0 - wallTransmission;
        return clamp(Math.max(occ, wallOcc), 0, 1);
    }

    /** Compute physical path gain, LPF cutoff, ITD, and ILD from speaker pose to listener headEars. */
    computePropagation(sourcePos, sourceForward, listener, occlusion = 0) {
        const delta = sub3(sourcePos, listener.position);
        const dist = Math.hypot(delta[0], delta[1], delta[2]);
        const dirToSource = dist > 1e-6 ? [delta[0] / dist, delta[1] / dist, delta[2] / dist] : listener.forward;
        const dirFromSource = [-dirToSource[0], -dirToSource[1], -dirToSource[2]];

        // Inverse-distance pressure attenuation (regularized at 0.25 m, unity at 1.0 m)
        const distGain = 1.0 / Math.max(0.25, dist);

        // Speaker mouth radiation directivity (cardioid-like human vocal pattern: ~-6 dB behind head)
        let mouthGain = 1.0;
        if (Array.isArray(sourceForward) && sourceForward.length === 3) {
            const sFwd = norm3(sourceForward, [1, 0, 0]);
            const cosMouth = clamp(dot3(sFwd, dirFromSource), -1, 1);
            mouthGain = 0.60 + 0.40 * cosMouth;
        }

        // Physical broadband + speech-band occlusion attenuation (up to -28 dB at occ=1.0)
        const occ = clamp(occlusion, 0, 1);
        const occGain = Math.pow(10, -(28.0 * occ) / 20.0);
        // High-frequency diffraction muffling cutoff (Hz)
        const lpfCutoffHz = clamp(12000.0 * Math.pow(0.025, occ) * Math.exp(-0.03 * dist), 260.0, 12000.0);
        // Speech intelligibility band (300..3400 Hz) loss when muffled below 2200 Hz
        const intelligibilityLpfFactor = clamp(Math.min(1.0, lpfCutoffHz / 2200.0), 0.22, 1.0);

        // Woodworth spherical-head ITD + broadband ILD
        const sinAz = clamp(dot3(dirToSource, listener.right), -1, 1);
        const az = Math.asin(sinAz);
        const itdSec = (listener.headRadius / SPEED_OF_SOUND) * (az + sinAz);
        const earDistL = Math.max(0.15, dist + listener.headRadius * sinAz);
        const earDistR = Math.max(0.15, dist - listener.headRadius * sinAz);
        const ildL = dist > 1e-6 ? clamp(dist / earDistL, 0.55, 1.5) : 1.0;
        const ildR = dist > 1e-6 ? clamp(dist / earDistR, 0.55, 1.5) : 1.0;
        // Contralateral head shadow
        const shadowL = 0.72 + 0.28 * (-sinAz);
        const shadowR = 0.72 + 0.28 * sinAz;

        return {
            distanceM: round4(dist),
            distGain,
            mouthGain,
            occlusion: occ,
            occGain,
            lpfCutoffHz,
            intelligibilityLpfFactor,
            broadbandGain: distGain * mouthGain * occGain,
            speechBandGain: distGain * mouthGain * occGain * intelligibilityLpfFactor,
            itdSec,
            gainL: distGain * mouthGain * occGain * ildL * shadowL,
            gainR: distGain * mouthGain * occGain * ildR * shadowR,
        };
    }

    /**
     * Emit a spoken utterance from a speaker's 3D head pose onto the spatial acoustic bus.
     */
    speak({
        speakerId,
        text,
        position,
        forward = null,
        to = 'all',
        profile = {},
        t = null,
        clarificationOf = null,
    }) {
        const startSec = finite(t) ? t : this.time;
        if (startSec > this.time) this.time = startSec;

        const inputProfile = { ...profile };
        const synth = synthesizeUtterance(text, {
            sampleRate: this.sampleRate,
            ...inputProfile,
        });

        // Detect simultaneous speech / barge-in against active speakers
        const activeNow = this.getActiveUtterances(startSec).filter(u => u.speakerId !== speakerId);
        const bargeIn = activeNow.length > 0;

        const id = `utt-${this.nextUtteranceSeq++}`;
        const record = {
            id,
            speakerId,
            to,
            text: synth.text,
            position: [...(position ?? [0, 0, 1.6])],
            forward: forward ? [...forward] : null,
            startSec: round4(startSec),
            endSec: round4(startSec + synth.durationSec),
            durationSec: synth.durationSec,
            bargeIn,
            clarificationOf,
            inputProfile,
            profile: { ...synth.profile },
            synthesis: synth,
        };

        this.utterances.push(record);
        if (this.utterances.length > this.maxHistory) {
            this.utterances.shift();
        }

        this.floor.turnCount++;
        this.floor.lastSpeakerId = speakerId;
        this.floor.lastUtteranceId = id;
        if (bargeIn) this.floor.bargeInCount++;

        // Clear matching pending clarification if the original speaker repeated/clarified
        if (clarificationOf) {
            this.floor.pendingClarifications = this.floor.pendingClarifications.filter(
                c => c.aboutUtteranceId !== clarificationOf
            );
        }
        this._updateFloorState(startSec);

        return record;
    }

    /** Request conversational repair / clarification (sets floor state to `clarification_requested`). */
    requestClarification(listenerId, { to = 'all', aboutUtteranceId = null, position = null, forward = null, speakText = null, profile = {}, t = null } = {}) {
        const now = finite(t) ? t : this.time;
        this.floor.pendingClarifications.push({
            by: listenerId,
            to,
            aboutUtteranceId,
            t: round4(now),
        });
        this.floor.state = FLOOR_STATES.CLARIFICATION;
        if (speakText && position) {
            const utt = this.speak({
                speakerId: listenerId,
                text: speakText,
                position,
                forward,
                to,
                profile,
                t: now,
            });
            this.floor.state = FLOOR_STATES.CLARIFICATION;
            return utt;
        }
        return null;
    }

    /** Return all utterances physically active (in the air) at simulation time `t`. */
    getActiveUtterances(t = this.time) {
        return this.utterances.filter(u => t >= u.startSec && t < u.endSec);
    }

    /** Return the current conversational turn-taking floor snapshot. */
    getFloorState(t = this.time) {
        this._updateFloorState(t);
        return {
            state: this.floor.state,
            activeSpeakers: [...this.floor.activeSpeakers],
            lastSpeakerId: this.floor.lastSpeakerId,
            lastUtteranceId: this.floor.lastUtteranceId,
            pendingClarifications: this.floor.pendingClarifications.map(c => ({ ...c })),
            bargeInCount: this.floor.bargeInCount,
            turnCount: this.floor.turnCount,
        };
    }

    _updateFloorState(t = this.time) {
        const active = this.getActiveUtterances(t);
        const speakers = [...new Set(active.map(u => u.speakerId))];
        this.floor.activeSpeakers = speakers;
        if (speakers.length >= 2) {
            this.floor.state = FLOOR_STATES.OVERLAP;
        } else if (this.floor.pendingClarifications.length > 0 && speakers.length === 0) {
            this.floor.state = FLOOR_STATES.CLARIFICATION;
        } else if (speakers.length === 1) {
            this.floor.state = FLOOR_STATES.SPEAKING;
        } else {
            this.floor.state = FLOOR_STATES.IDLE;
        }
    }

    /** Compute total spatialized noise RMS (ambient + machinery/servo sources) at listener pose. */
    computeNoiseFloorRms(listenerId, headEars, noiseFloorRms = null) {
        const listener = resolveHeadEars(headEars);
        const amb = finite(noiseFloorRms) ? Math.max(0, noiseFloorRms) : this.ambientNoiseRms;
        let powerSum = amb * amb + this.micSelfNoiseRms * this.micSelfNoiseRms;
        for (const src of this.noiseSources.values()) {
            const occ = this.computeOcclusion(src.id, src.position, listenerId, listener.position, src.occlusion);
            const prop = this.computePropagation(src.position, null, listener, occ);
            const contrib = src.rms * prop.broadbandGain;
            powerSum += contrib * contrib;
        }
        return Math.sqrt(powerSum);
    }

    /**
     * Render `nSamples` of mixed stereo microphone audio for `listenerId` at `headEars`.
     * Includes all overlapping spoken utterances (distance attenuation, occlusion LPF, binaural
     * Woodworth ITD, head-shadowing ILD, early room reflection), spatialized machinery/servo noise,
     * and ambient noise floor.
     */
    renderListenerAudio(listenerId, headEars, nSamples, noiseFloorRms = null, options = {}) {
        const count = Math.max(1, Math.round(nSamples));
        const listener = resolveHeadEars(headEars);
        const left = new Float32Array(count);
        const right = new Float32Array(count);

        let ls = this._listenerState.get(listenerId);
        if (!ls) {
            ls = {
                cursorSec: finite(options.startSec) ? options.startSec : this.time,
                lpfByUtt: new Map(),
                rng: makeRng(this.seed ^ hashString32(`mic:${listenerId}`)),
            };
            this._listenerState.set(listenerId, ls);
        }

        const timeStart = finite(options.startSec) ? options.startSec : ls.cursorSec;
        const durationSec = count / this.sampleRate;
        const timeEnd = timeStart + durationSec;
        const activeUtteranceIds = [];

        // 1. Mix all utterances overlapping [timeStart, timeEnd]
        for (let ui = 0; ui < this.utterances.length; ui++) {
            const u = this.utterances[ui];
            if (u.endSec <= timeStart || u.startSec >= timeEnd) continue;
            if (!options.includeSelf && u.speakerId === listenerId) continue;

            const occ = this.computeOcclusion(u.speakerId, u.position, listenerId, listener.position, options.occlusion);
            const prop = this.computePropagation(u.position, u.forward, listener, occ);
            const pcm = u.synthesis.pcm;

            let lpf = ls.lpfByUtt.get(u.id);
            if (!lpf) {
                lpf = new OnePoleLPF(this.sampleRate, prop.lpfCutoffHz);
                ls.lpfByUtt.set(u.id, lpf);
            } else {
                lpf.setCutoff(prop.lpfCutoffHz);
            }

            // Propagation flight time + Woodworth ITD per ear
            const flightSec = prop.distanceM / SPEED_OF_SOUND;
            const delayLSamp = Math.max(0, (flightSec + Math.max(0, prop.itdSec)) * this.sampleRate);
            const delayRSamp = Math.max(0, (flightSec + Math.max(0, -prop.itdSec)) * this.sampleRate);
            // Simple first-order room early reflection tap (~14 ms)
            const erDelaySamp = Math.round(0.014 * this.sampleRate);
            const erGain = (1.0 - this.roomAbsorption) * 0.16 * prop.broadbandGain;

            let contributed = false;
            for (let i = 0; i < count; i++) {
                const tWorld = timeStart + i / this.sampleRate;
                const localSamp = (tWorld - u.startSec) * this.sampleRate;
                const idxL = Math.floor(localSamp - delayLSamp);
                const idxR = Math.floor(localSamp - delayRSamp);
                const idxER = Math.floor(localSamp - delayLSamp - erDelaySamp);

                let sL = 0;
                let sR = 0;
                if (idxL >= 0 && idxL < pcm.length) {
                    sL = lpf.process(pcm[idxL]);
                    contributed = true;
                }
                if (idxR >= 0 && idxR < pcm.length) {
                    sR = idxR === idxL ? sL : lpf.process(pcm[idxR]);
                    contributed = true;
                }
                const sER = (idxER >= 0 && idxER < pcm.length) ? pcm[idxER] * erGain : 0;

                left[i] += sL * prop.gainL + sER * 0.65;
                right[i] += sR * prop.gainR + sER * 0.55;
            }
            if (contributed) activeUtteranceIds.push(u.id);
        }

        // 2. Mix spatialized machinery/servo noise sources + ambient floor
        const ambRms = finite(noiseFloorRms) ? Math.max(0, noiseFloorRms) : this.ambientNoiseRms;
        const noiseSourcesPrepared = [];
        for (const src of this.noiseSources.values()) {
            const occ = this.computeOcclusion(src.id, src.position, listenerId, listener.position, src.occlusion);
            const prop = this.computePropagation(src.position, null, listener, occ);
            noiseSourcesPrepared.push({
                spectrum: src.spectrum,
                ampL: src.rms * prop.gainL,
                ampR: src.rms * prop.gainR,
                freqHz: src.spectrum === 'servo' ? 420 : src.spectrum === 'hvac' ? 115 : 180,
            });
        }

        let sqL = 0;
        let sqR = 0;
        for (let i = 0; i < count; i++) {
            const tWorld = timeStart + i / this.sampleRate;
            let nL = nextGaussian(ls.rng) * ambRms + nextGaussian(ls.rng) * this.micSelfNoiseRms;
            let nR = nextGaussian(ls.rng) * ambRms + nextGaussian(ls.rng) * this.micSelfNoiseRms;

            for (let s = 0; s < noiseSourcesPrepared.length; s++) {
                const ns = noiseSourcesPrepared[s];
                const tonal = 0.55 * Math.sin(TAU * ns.freqHz * tWorld) + 0.25 * Math.sin(TAU * ns.freqHz * 2.02 * tWorld);
                const broad = 0.65 * nextGaussian(ls.rng);
                const sig = tonal + broad;
                nL += sig * ns.ampL;
                nR += sig * ns.ampR;
            }

            // Smooth analog preamp tanh soft clipping
            const outL = 0.98 * Math.tanh((left[i] + nL) / 0.98);
            const outR = 0.98 * Math.tanh((right[i] + nR) / 0.98);
            left[i] = outL;
            right[i] = outR;
            sqL += outL * outL;
            sqR += outR * outR;
        }

        if (!finite(options.startSec)) {
            ls.cursorSec = timeEnd;
        }

        return {
            listenerId,
            sampleRate: this.sampleRate,
            timeStart: round4(timeStart),
            timeEnd: round4(timeEnd),
            left,
            right,
            rmsLeft: round5(Math.sqrt(sqL / count)),
            rmsRight: round5(Math.sqrt(sqR / count)),
            activeUtteranceIds,
        };
    }

    /**
     * SNR-grounded physical speech recognition at `listenerId`'s microphone.
     *
     * Computes true physical signal-to-noise ratio (`snrDb`) including:
     *   - inverse-distance attenuation
     *   - speaker mouth directivity
     *   - wall/obstacle occlusion + speech-band diffraction loss
     *   - ambient noise floor + spatialized machinery/servo noise sources
     *   - competing simultaneous speakers (cocktail-party interference!)
     *
     * Decoding policy (ZERO telepathic text passing):
     *   - `snrDb >= 12 dB`: clean accurate transcription (`status: 'clear'`)
     *   - `-3 dB <= snrDb < 12 dB`: honest word-level dropouts/uncertainty (`status: 'degraded'`)
     *   - `snrDb < -3 dB`: buried signal, fails to transcribe (`status: 'unintelligible'`, `text: ''`)
     *
     * If `options.utteranceId` is provided, returns a single transcript object.
     * Otherwise returns an array of transcript objects for matching utterances.
     */
    transcribeForListener(listenerId, headEars, options = {}) {
        const listener = resolveHeadEars(headEars);
        const includeSelf = Boolean(options.includeSelf);
        const singleId = options.utteranceId ?? null;
        const sinceSec = finite(options.sinceSec) ? options.sinceSec : -Infinity;
        const untilSec = finite(options.untilSec) ? options.untilSec : Infinity;
        const atTime = finite(options.t) ? options.t : null;

        let targets;
        if (singleId) {
            const found = this.utterances.find(u => u.id === singleId);
            targets = found ? [found] : [];
        } else {
            targets = this.utterances.filter(u => {
                if (!includeSelf && u.speakerId === listenerId) return false;
                if (u.endSec <= sinceSec) return false;
                if (u.startSec > untilSec) return false;
                if (atTime !== null && (atTime < u.startSec || atTime > u.endSec)) return false;
                return true;
            });
        }

        const baseNoiseRms = this.computeNoiseFloorRms(listenerId, listener, options.noiseFloorRms);
        const results = targets.map(utt => this._transcribeOne(utt, listenerId, listener, baseNoiseRms, options));

        return singleId ? (results[0] ?? null) : results;
    }

    _transcribeOne(utt, listenerId, listener, baseNoiseRms, options) {
        const occ = this.computeOcclusion(utt.speakerId, utt.position, listenerId, listener.position, options.occlusion);
        const prop = this.computePropagation(utt.position, utt.forward, listener, occ);

        // Received speech-band RMS of target utterance
        const signalRms = utt.synthesis.rms * prop.speechBandGain;

        // Competing simultaneous speakers overlapping this utterance's time interval
        let interferencePow = 0;
        const competingSpeakerIds = [];
        for (let i = 0; i < this.utterances.length; i++) {
            const other = this.utterances[i];
            if (other.id === utt.id) continue;
            const overlapStart = Math.max(utt.startSec, other.startSec);
            const overlapEnd = Math.min(utt.endSec, other.endSec);
            const overlapDur = overlapEnd - overlapStart;
            if (overlapDur <= 0.02) continue;
            const overlapFrac = clamp(overlapDur / Math.max(0.05, utt.durationSec), 0, 1);
            const otherOcc = this.computeOcclusion(other.speakerId, other.position, listenerId, listener.position, null);
            const otherProp = this.computePropagation(other.position, other.forward, listener, otherOcc);
            const otherRms = other.synthesis.rms * otherProp.speechBandGain * Math.sqrt(overlapFrac);
            interferencePow += otherRms * otherRms;
            competingSpeakerIds.push(other.speakerId);
        }

        const totalNoiseRms = Math.sqrt(baseNoiseRms * baseNoiseRms + interferencePow + 1e-16);
        const snrDb = 20.0 * Math.log10((signalRms + 1e-12) / totalNoiseRms);

        // Logistic intelligibility curve calibrated to human/ASR speech-in-noise (SRT_50 ≈ +3.5 dB)
        const intelligibility = snrDb < -3.0
            ? 0.0
            : clamp(1.0 / (1.0 + Math.exp(-(snrDb - 3.5) * 0.42)), 0, 1);

        // Buried signal: ZERO text leaked!
        if (snrDb < -3.0) {
            return {
                utteranceId: utt.id,
                listenerId,
                speakerId: utt.speakerId,
                to: utt.to,
                startSec: utt.startSec,
                endSec: utt.endSec,
                distanceM: prop.distanceM,
                occlusion: round3(prop.occlusion),
                signalRms: round5(signalRms),
                noiseRms: round5(totalNoiseRms),
                snrDb: round3(snrDb),
                status: 'unintelligible',
                transcribed: false,
                text: '',
                words: [],
                confidence: 0,
                intelligibility: 0,
                wordRecall: 0,
                needsClarification: true,
                competingSpeakerIds,
            };
        }

        // High SNR: clean transcription
        if (snrDb >= 12.0) {
            const conf = round3(clamp(0.90 + 0.005 * (snrDb - 12.0), 0.90, 0.99));
            const words = utt.synthesis.words.map(w => ({
                word: w.word,
                heard: true,
                confidence: conf,
                startSec: round4(utt.startSec + w.startSec),
                endSec: round4(utt.startSec + w.endSec),
            }));
            return {
                utteranceId: utt.id,
                listenerId,
                speakerId: utt.speakerId,
                to: utt.to,
                startSec: utt.startSec,
                endSec: utt.endSec,
                distanceM: prop.distanceM,
                occlusion: round3(prop.occlusion),
                signalRms: round5(signalRms),
                noiseRms: round5(totalNoiseRms),
                snrDb: round3(snrDb),
                status: 'clear',
                transcribed: true,
                text: utt.text,
                words,
                confidence: conf,
                intelligibility: round3(clamp(0.92 + 0.004 * (snrDb - 12.0), 0.92, 1.0)),
                wordRecall: 1.0,
                needsClarification: false,
                competingSpeakerIds,
            };
        }

        // Degraded SNR (-3..12 dB): honest per-word acoustic dropout / uncertainty
        const decodedWords = [];
        const outTokens = [];
        let heardCount = 0;
        let confSum = 0;

        for (let wi = 0; wi < utt.synthesis.words.length; wi++) {
            const w = utt.synthesis.words[wi];
            const wordSignalRms = Math.max(1e-8, w.rms) * prop.speechBandGain;
            const wordSnrDb = 20.0 * Math.log10((wordSignalRms + 1e-12) / totalNoiseRms);
            const pHear = clamp(1.0 / (1.0 + Math.exp(-(wordSnrDb - 3.0) * 0.45)), 0.04, 0.96);

            // Deterministic draw keyed by (utteranceId, listenerId, wordIndex)
            const draw = (hashString32(`${utt.id}|${listenerId}|${wi}`) % 10000) / 10000;
            const heard = draw < pHear;
            if (heard) {
                const wConf = round3(clamp(pHear * 0.92, 0.25, 0.89));
                decodedWords.push({
                    word: w.word,
                    heard: true,
                    confidence: wConf,
                    startSec: round4(utt.startSec + w.startSec),
                    endSec: round4(utt.startSec + w.endSec),
                });
                outTokens.push(w.word);
                heardCount++;
                confSum += wConf;
            } else {
                decodedWords.push({
                    word: '[inaudible]',
                    heard: false,
                    confidence: 0,
                    startSec: round4(utt.startSec + w.startSec),
                    endSec: round4(utt.startSec + w.endSec),
                });
                outTokens.push('[inaudible]');
            }
        }

        const totalWords = Math.max(1, utt.synthesis.words.length);
        const wordRecall = round3(heardCount / totalWords);
        const avgConf = heardCount > 0 ? round3(confSum / totalWords) : 0;

        return {
            utteranceId: utt.id,
            listenerId,
            speakerId: utt.speakerId,
            to: utt.to,
            startSec: utt.startSec,
            endSec: utt.endSec,
            distanceM: prop.distanceM,
            occlusion: round3(prop.occlusion),
            signalRms: round5(signalRms),
            noiseRms: round5(totalNoiseRms),
            snrDb: round3(snrDb),
            status: heardCount > 0 ? 'degraded' : 'unintelligible',
            transcribed: heardCount > 0,
            text: heardCount > 0 ? outTokens.join(' ') : '',
            words: heardCount > 0 ? decodedWords : [],
            confidence: avgConf,
            intelligibility: round3(intelligibility),
            wordRecall,
            needsClarification: wordRecall < 0.85 || snrDb < 7.0,
            competingSpeakerIds,
        };
    }

    /** Plain-data deterministic snapshot of the speech bus. */
    save() {
        return {
            sampleRate: this.sampleRate,
            roomDimensions: [...this.roomDimensions],
            roomAbsorption: this.roomAbsorption,
            ambientNoiseRms: this.ambientNoiseRms,
            micSelfNoiseRms: this.micSelfNoiseRms,
            maxHistory: this.maxHistory,
            seed: this.seed,
            time: this.time,
            nextUtteranceSeq: this.nextUtteranceSeq,
            walls: this.walls.map(w => ({ id: w.id, min: [...w.min], max: [...w.max], attenuation: w.attenuation })),
            pairOcclusions: [...this.pairOcclusions.entries()],
            noiseSources: [...this.noiseSources.values()].map(s => ({ ...s, position: [...s.position] })),
            floor: deepClone(this.floor),
            utterances: this.utterances.map(u => ({
                id: u.id,
                speakerId: u.speakerId,
                to: u.to,
                text: u.text,
                position: [...u.position],
                forward: u.forward ? [...u.forward] : null,
                startSec: u.startSec,
                endSec: u.endSec,
                durationSec: u.durationSec,
                bargeIn: u.bargeIn,
                clarificationOf: u.clarificationOf,
                inputProfile: { ...(u.inputProfile ?? u.profile) },
                profile: { ...u.profile },
            })),
        };
    }

    /** Restore speech bus state deterministically from a `.save()` snapshot. */
    load(state) {
        if (!state || typeof state !== 'object') throw new Error('SpatialSpeechBus.load requires a saved state object');
        this.sampleRate = state.sampleRate ?? this.sampleRate;
        this.roomDimensions = [...(state.roomDimensions ?? this.roomDimensions)];
        this.roomAbsorption = state.roomAbsorption ?? this.roomAbsorption;
        this.ambientNoiseRms = state.ambientNoiseRms ?? this.ambientNoiseRms;
        this.micSelfNoiseRms = state.micSelfNoiseRms ?? this.micSelfNoiseRms;
        this.maxHistory = state.maxHistory ?? this.maxHistory;
        this.seed = state.seed ?? this.seed;
        this.rng = makeRng(this.seed);
        this.time = state.time ?? 0;
        this.nextUtteranceSeq = state.nextUtteranceSeq ?? 1;
        this.walls = (state.walls ?? []).map(w => ({ id: w.id, min: [...w.min], max: [...w.max], attenuation: w.attenuation }));
        this.pairOcclusions = new Map(state.pairOcclusions ?? []);
        this.noiseSources = new Map((state.noiseSources ?? []).map(s => [s.id, { ...s, position: [...s.position] }]));
        this.floor = deepClone(state.floor ?? {
            state: FLOOR_STATES.IDLE,
            activeSpeakers: [],
            lastSpeakerId: null,
            lastUtteranceId: null,
            pendingClarifications: [],
            bargeInCount: 0,
            turnCount: 0,
        });
        this._listenerState.clear();
        // Deterministically reconstruct synthesis PCM & visemes from saved text + original input profile
        this.utterances = (state.utterances ?? []).map(u => {
            const inputProfile = { ...(u.inputProfile ?? u.profile) };
            const synth = synthesizeUtterance(u.text, { sampleRate: this.sampleRate, ...inputProfile });
            return {
                ...u,
                position: [...u.position],
                forward: u.forward ? [...u.forward] : null,
                inputProfile,
                profile: { ...synth.profile },
                synthesis: synth,
            };
        });
        return this;
    }
}

function round5(x) {
    return Math.round(x * 100000) / 100000;
}

// ============================================================================
// 3. Persistent Epistemically Isolated Social Cognition (`SocialCognitionEngine`)
// ============================================================================

const MAX_WORKING_MEMORY = 48;
const MAX_CONVERSATION_HISTORY = 64;
const MAX_AGENT_BELIEFS = 64;

function normalizeSocialBelief(b, idx, defaultTime = 0) {
    if (typeof b === 'string') {
        return {
            id: `bel-${idx + 1}`,
            statement: b.trim(),
            confidence: 0.9,
            source: 'prior',
            timestamp: round3(defaultTime),
            private: true,
        };
    }
    return {
        id: b.id ?? `bel-${idx + 1}`,
        statement: String(b.statement ?? '').trim(),
        confidence: clamp(b.confidence ?? 0.85, 0, 1),
        source: b.source ?? 'prior',
        timestamp: round3(b.timestamp ?? defaultTime),
        private: b.private !== undefined ? Boolean(b.private) : true,
        ...(b.about ? { about: b.about } : {}),
        ...(finite(b.valence) ? { valence: clamp(b.valence, -1, 1) } : {}),
    };
}

function normalizeGoal(g, idx) {
    if (typeof g === 'string') {
        return { id: `goal-${idx + 1}`, description: g.trim(), priority: 0.7, status: 'active', private: true };
    }
    return {
        id: g.id ?? `goal-${idx + 1}`,
        description: String(g.description ?? g.statement ?? '').trim(),
        priority: clamp(g.priority ?? 0.7, 0, 1),
        status: g.status ?? 'active',
        private: g.private !== undefined ? Boolean(g.private) : true,
    };
}

function normalizeCommitment(c, idx, t = 0) {
    if (typeof c === 'string') {
        return { id: `comm-${idx + 1}`, to: 'all', description: c.trim(), status: 'open', createdSec: round3(t) };
    }
    return {
        id: c.id ?? `comm-${idx + 1}`,
        to: c.to ?? 'all',
        description: String(c.description ?? '').trim(),
        status: c.status ?? 'open',
        createdSec: round3(c.createdSec ?? t),
        ...(finite(c.deadlineSec) ? { deadlineSec: round3(c.deadlineSec) } : {}),
    };
}

/**
 * Built-in deterministic cognitive policy backend:
 * operates strictly on `observation` (which is epistemically isolated to `agentId`).
 */
export function deterministicSocialBackend(observation) {
    const { self, heardUtterances, perceivedAgents, t } = observation;

    // 1. Check newly heard utterances addressed to me or to everyone
    const relevant = (heardUtterances ?? []).filter(u =>
        u.speakerId !== self.id && (u.to === self.id || u.to === 'all' || !u.to)
    );
    const latest = relevant.length ? relevant[relevant.length - 1] : null;

    if (latest) {
        if (latest.needsClarification || latest.status === 'degraded') {
            return {
                kind: 'request_clarification',
                to: latest.speakerId,
                aboutUtteranceId: latest.utteranceId,
                text: `Sorry ${latest.speakerId}, I could not hear you clearly — could you repeat that?`,
                attentionTarget: { targetId: latest.speakerId, reason: 'clarification', sinceSec: round3(t) },
            };
        }
        if (latest.transcribed && latest.text) {
            const lower = latest.text.toLowerCase();
            const isRequest = /\b(please|can you|could you|inspect|check|fix|help|hand|bring|run|review)\b/.test(lower);
            const isQuestion = latest.text.trim().endsWith('?') || /^(what|where|when|who|why|how|did|is|are)\b/.test(lower);
            if (isRequest) {
                return {
                    kind: 'commit_and_reply',
                    to: latest.speakerId,
                    commitment: {
                        to: latest.speakerId,
                        description: latest.text,
                        status: 'accepted',
                    },
                    text: `Understood, I will handle that now.`,
                    attentionTarget: { targetId: latest.speakerId, reason: 'task_request', sinceSec: round3(t) },
                };
            }
            if (isQuestion) {
                // Only answer from OWN beliefs in `observation.self.beliefs`!
                const matching = (self.beliefs ?? []).find(b =>
                    b.statement && lower.split(/\W+/).some(w => w.length > 3 && b.statement.toLowerCase().includes(w))
                );
                return {
                    kind: 'speak',
                    to: latest.speakerId,
                    text: matching
                        ? `From what I know, ${matching.statement}.`
                        : `I do not have that information yet.`,
                    attentionTarget: { targetId: latest.speakerId, reason: 'answering_question', sinceSec: round3(t) },
                };
            }
            return {
                kind: 'acknowledge',
                to: latest.speakerId,
                attentionTarget: { targetId: latest.speakerId, reason: 'listening', sinceSec: round3(t) },
            };
        }
    }

    // 2. Otherwise attend to nearest speaking colleague if visible
    const speakingPeer = (perceivedAgents ?? []).find(a => a.speakingNow);
    if (speakingPeer) {
        return {
            kind: 'attend',
            attentionTarget: {
                targetId: speakingPeer.id,
                position: speakingPeer.position ? [...speakingPeer.position] : null,
                reason: 'speaker_gaze',
                sinceSec: round3(t),
            },
        };
    }

    return { kind: 'idle' };
}

/**
 * Persistent Epistemically Isolated Social Cognition Engine.
 *
 * Maintains private internal state for each human or robotic colleague and enforces strict
 * epistemic isolation: `observeFor(agentId, worldSnapshot)` exposes ONLY:
 *   1. `agentId`'s own private mind, physiology, goals, commitments, beliefs, working memory,
 *      relationships, and conversation history;
 *   2. externally visible physical cues of other agents/objects within line of sight;
 *   3. physically decoded speech via `SpatialSpeechBus.transcribeForListener` (SNR-gated!).
 */
export class SocialCognitionEngine {
    constructor(options = {}) {
        this.time = options.startTime ?? 0.0;
        this.speechBus = options.speechBus ?? new SpatialSpeechBus({ sampleRate: options.sampleRate ?? 16000 });
        this.defaultVisionRangeM = options.defaultVisionRangeM ?? 14.0;
        this.defaultVisionCosHalfFov = Math.cos(((options.defaultVisionFovDeg ?? 130) * 0.5) * Math.PI / 180);
        this.agents = new Map();
        this._backends = new Map(); // agentId -> function (non-serialized hook)
        this._heardUtteranceIds = new Map(); // agentId -> Set<utteranceId>
        this._lastObserveTime = new Map(); // agentId -> number (causal acoustic horizon)
    }

    /** Register a human or robotic colleague with persistent internal social cognition state. */
    registerAgent(agentId, config = {}) {
        const kind = config.kind === 'robot' ? 'robot' : 'human';
        const mind = resolveMind(config.mind ?? {}, {});
        const physResolved = resolvePhysiology(config.physiology ?? {}, {});
        const physiology = physResolved ? { ...physResolved.state } : null;

        const beliefs = (config.beliefs ?? []).map((b, i) => normalizeSocialBelief(b, i, this.time));
        // Mirror beliefs into `mind.beliefs` as well so `sim-human-state.js` consumers stay synced
        for (const b of beliefs) {
            applyMindCommand(mind, {
                believe: { id: b.id, statement: b.statement, confidence: b.confidence, ...(b.about ? { about: b.about } : {}) },
            }, this.time);
        }

        const agent = {
            id: agentId,
            kind,
            role: config.role ?? (kind === 'robot' ? 'robot_colleague' : 'colleague'),
            expertise: Array.isArray(config.expertise) ? [...config.expertise] : [],
            goals: (config.goals ?? []).map(normalizeGoal),
            commitments: (config.commitments ?? []).map((c, i) => normalizeCommitment(c, i, this.time)),
            beliefs,
            workingMemory: (config.workingMemory ?? []).map(m => ({
                t: round3(m.t ?? this.time),
                kind: m.kind ?? 'note',
                content: String(m.content ?? ''),
                source: m.source ?? 'self',
                salience: clamp(m.salience ?? 0.5, 0, 1),
            })),
            attentionTarget: config.attentionTarget ? deepClone(config.attentionTarget) : null,
            relationships: deepClone(config.relationships ?? {}),
            conversationHistory: deepClone(config.conversationHistory ?? []),
            vocalProfile: { ...DEFAULT_VOCAL_PROFILE, ...(config.vocalProfile ?? {}) },
            mind,
            physiology,
            backendName: typeof config.backend === 'function' ? 'custom' : (config.backend ?? 'deterministic'),
        };

        this.agents.set(agentId, agent);
        this._heardUtteranceIds.set(agentId, new Set(
            agent.conversationHistory.map(h => h.utteranceId).filter(Boolean)
        ));
        if (typeof config.backend === 'function') {
            this._backends.set(agentId, config.backend);
        } else {
            this._backends.delete(agentId);
        }
        return agent;
    }

    /** Attach or replace a pluggable sync/async cognitive backend `(observation, meta) => intent` for an agent. */
    setBackend(agentId, backendFn) {
        const agent = this.agents.get(agentId);
        if (!agent) throw new Error(`SocialCognitionEngine: unknown agent "${agentId}"`);
        if (typeof backendFn === 'function') {
            this._backends.set(agentId, backendFn);
            agent.backendName = 'custom';
        } else {
            this._backends.delete(agentId);
            agent.backendName = 'deterministic';
        }
    }

    /** Add or update a private belief on `agentId` (isolated — never visible to other agents!). */
    addBelief(agentId, belief) {
        const agent = this.agents.get(agentId);
        if (!agent) throw new Error(`SocialCognitionEngine: unknown agent "${agentId}"`);
        const norm = normalizeSocialBelief(belief, agent.beliefs.length, this.time);
        const idx = agent.beliefs.findIndex(b => b.id === norm.id || b.statement === norm.statement);
        if (idx >= 0) agent.beliefs[idx] = { ...agent.beliefs[idx], ...norm };
        else {
            agent.beliefs.push(norm);
            if (agent.beliefs.length > MAX_AGENT_BELIEFS) agent.beliefs.shift();
        }
        applyMindCommand(agent.mind, {
            believe: { id: norm.id, statement: norm.statement, confidence: norm.confidence, ...(norm.about ? { about: norm.about } : {}) },
        }, this.time);
        return norm;
    }

    /** Add or update a private goal on `agentId`. */
    addGoal(agentId, goal) {
        const agent = this.agents.get(agentId);
        if (!agent) throw new Error(`SocialCognitionEngine: unknown agent "${agentId}"`);
        const norm = normalizeGoal(goal, agent.goals.length);
        const idx = agent.goals.findIndex(g => g.id === norm.id || g.description === norm.description);
        if (idx >= 0) agent.goals[idx] = { ...agent.goals[idx], ...norm };
        else agent.goals.push(norm);
        return norm;
    }

    /** Record an utterance spoken by `agentId` through the physical `SpatialSpeechBus`. */
    speak(agentId, { text, position, forward = null, to = 'all', t = null } = {}) {
        const agent = this.agents.get(agentId);
        if (!agent) throw new Error(`SocialCognitionEngine: unknown agent "${agentId}"`);
        const now = finite(t) ? t : this.time;
        const profile = {
            ...agent.vocalProfile,
            valence: agent.mind?.emotions?.valence ?? agent.vocalProfile.valence,
            arousal: agent.mind?.emotions?.arousal ?? agent.vocalProfile.arousal,
            fatigue: agent.physiology?.fatigue ?? agent.vocalProfile.fatigue,
        };
        const utt = this.speechBus.speak({
            speakerId: agentId,
            text,
            position,
            forward,
            to,
            profile,
            t: now,
        });
        // Record in speaker's OWN conversation history & working memory
        agent.conversationHistory.push({
            utteranceId: utt.id,
            direction: 'spoke',
            speakerId: agentId,
            to,
            text: utt.text,
            t: utt.startSec,
        });
        if (agent.conversationHistory.length > MAX_CONVERSATION_HISTORY) agent.conversationHistory.shift();
        this._pushWorkingMemory(agent, {
            t: utt.startSec,
            kind: 'speech_out',
            content: `Said to ${to}: "${utt.text}"`,
            source: 'self',
            salience: 0.75,
        });
        return utt;
    }

    _pushWorkingMemory(agent, entry) {
        agent.workingMemory.push({
            t: round3(entry.t ?? this.time),
            kind: entry.kind ?? 'observation',
            content: String(entry.content ?? ''),
            source: entry.source ?? 'perception',
            salience: clamp(entry.salience ?? 0.6, 0, 1),
        });
        if (agent.workingMemory.length > MAX_WORKING_MEMORY) {
            agent.workingMemory.shift();
        }
    }

    _updateRelationship(agent, otherId, { familiarityDelta = 0.02, rapportDelta = 0.0, trustDelta = 0.0, t = this.time } = {}) {
        if (!otherId || otherId === agent.id) return;
        const rel = agent.relationships[otherId] ?? {
            trust: 0.55,
            familiarity: 0.25,
            rapport: 0.50,
            lastInteractionSec: round3(t),
        };
        rel.familiarity = round3(clamp(rel.familiarity + familiarityDelta, 0, 1));
        rel.rapport = round3(clamp(rel.rapport + rapportDelta, -1, 1));
        rel.trust = round3(clamp(rel.trust + trustDelta, 0, 1));
        rel.lastInteractionSec = round3(t);
        agent.relationships[otherId] = rel;
    }

    /**
     * STRICT EPISTEMIC ISOLATION OBSERVATION BUILDER.
     *
     * Returns ONLY what `agentId` physically perceives (visual line-of-sight + SNR-gated acoustic
     * transcription from `SpatialSpeechBus`) plus `agentId`'s OWN private internal state.
     *
     * NEVER exposes any other agent's private `beliefs`, `goals`, `commitments`, `workingMemory`,
     * `thoughts`, `mind`, or `secrets`!
     */
    observeFor(agentId, worldSnapshot = {}) {
        const agent = this.agents.get(agentId);
        if (!agent) throw new Error(`SocialCognitionEngine: unknown agent "${agentId}"`);

        const now = finite(worldSnapshot.t) ? worldSnapshot.t : this.time;
        const bus = worldSnapshot.speechBus ?? this.speechBus;
        const agentsMap = worldSnapshot.agents ?? {};
        const myPhysical = agentsMap[agentId] ?? {};
        const myHeadEars = myPhysical.headEars ?? {
            position: myPhysical.position ?? [0, 0, 1.6],
            forward: myPhysical.forward ?? [0, 1, 0],
            up: myPhysical.up ?? [0, 0, 1],
        };
        const myHead = resolveHeadEars(myHeadEars);
        const maxVisionRange = finite(worldSnapshot.maxVisionRangeM) ? worldSnapshot.maxVisionRangeM : this.defaultVisionRangeM;
        const losResolver = typeof worldSnapshot.lineOfSightResolver === 'function' ? worldSnapshot.lineOfSightResolver : null;

        // 1. Physically decode speech via SpatialSpeechBus (SNR-gated & causally bounded; ZERO telepathy!)
        const lastObsTime = this._lastObserveTime.get(agentId);
        const sinceSec = finite(worldSnapshot.sinceSec)
            ? worldSnapshot.sinceSec
            : (finite(lastObsTime) ? lastObsTime : -Infinity);
        const allTranscripts = bus
            ? bus.transcribeForListener(agentId, myHeadEars, {
                sinceSec,
                untilSec: now,
                noiseFloorRms: worldSnapshot.noiseFloorRms,
                occlusion: worldSnapshot.occlusion,
            })
            : [];

        // Strip any non-audible content; if unintelligible, text is guaranteed ''
        const heardUtterances = allTranscripts.map(tr => ({
            utteranceId: tr.utteranceId,
            speakerId: tr.transcribed ? tr.speakerId : null,
            to: tr.transcribed ? tr.to : null,
            startSec: tr.startSec,
            endSec: tr.endSec,
            distanceM: tr.distanceM,
            snrDb: tr.snrDb,
            status: tr.status,
            transcribed: tr.transcribed,
            text: tr.transcribed ? tr.text : '',
            words: tr.transcribed ? tr.words.map(w => ({ ...w })) : [],
            confidence: tr.confidence,
            intelligibility: tr.intelligibility,
            needsClarification: tr.needsClarification,
        }));

        // Ingest newly heard intelligible utterances into `agentId`'s OWN memory & beliefs
        if (worldSnapshot.ingest !== false) {
            const seenSet = this._heardUtteranceIds.get(agentId) ?? new Set();
            this._heardUtteranceIds.set(agentId, seenSet);
            for (const tr of heardUtterances) {
                if (!tr.transcribed || !tr.text || seenSet.has(tr.utteranceId)) continue;
                seenSet.add(tr.utteranceId);
                agent.conversationHistory.push({
                    utteranceId: tr.utteranceId,
                    direction: 'heard',
                    speakerId: tr.speakerId,
                    to: tr.to,
                    text: tr.text,
                    snrDb: tr.snrDb,
                    confidence: tr.confidence,
                    t: tr.endSec,
                });
                if (agent.conversationHistory.length > MAX_CONVERSATION_HISTORY) agent.conversationHistory.shift();
                this._pushWorkingMemory(agent, {
                    t: tr.endSec,
                    kind: 'speech_in',
                    content: `Heard ${tr.speakerId}: "${tr.text}"`,
                    source: `heard:${tr.speakerId}`,
                    salience: tr.to === agentId ? 0.9 : 0.65,
                });
                // Epistemic belief update grounded strictly in physically heard speech!
                this.addBelief(agentId, {
                    id: `heard-${tr.utteranceId}`,
                    statement: `${tr.speakerId} said: ${tr.text}`,
                    confidence: round3(clamp(tr.confidence * 0.95, 0.1, 0.99)),
                    source: `heard:${tr.speakerId}`,
                    timestamp: tr.endSec,
                    private: false,
                    about: tr.speakerId,
                });
                this._updateRelationship(agent, tr.speakerId, {
                    familiarityDelta: 0.03,
                    rapportDelta: 0.02,
                    t: tr.endSec,
                });
            }
            if (!finite(lastObsTime) || now > lastObsTime) {
                this._lastObserveTime.set(agentId, now);
            }
        }

        // 2. Visually perceived agents — STRICTLY external physical observables ONLY!
        const activeSpeakerSet = new Set(bus ? bus.getActiveUtterances(now).map(u => u.speakerId) : []);
        const perceivedAgents = [];
        for (const [otherId, otherPhys] of Object.entries(agentsMap)) {
            if (otherId === agentId) continue;
            const otherPos = otherPhys?.position ?? otherPhys?.headEars?.position;
            if (!Array.isArray(otherPos) || otherPos.length !== 3) continue;

            const delta = sub3(otherPos, myHead.position);
            const dist = Math.hypot(delta[0], delta[1], delta[2]);
            if (dist > maxVisionRange) continue;

            const dir = dist > 1e-6 ? [delta[0] / dist, delta[1] / dist, delta[2] / dist] : myHead.forward;
            const cosAngle = dot3(myHead.forward, dir);
            const inFov = dist < 0.75 || cosAngle >= this.defaultVisionCosHalfFov;
            if (!inFov) continue;

            let occluded = false;
            if (losResolver) {
                occluded = !losResolver(myHead.position, otherPos, agentId, otherId);
            } else if (bus && bus.walls.length > 0) {
                for (let wi = 0; wi < bus.walls.length; wi++) {
                    if (segmentIntersectsAabb(myHead.position, otherPos, bus.walls[wi].min, bus.walls[wi].max)) {
                        occluded = true;
                        break;
                    }
                }
            }
            if (occluded) continue;

            const otherAgent = this.agents.get(otherId);
            const visibleFace = otherAgent && otherAgent.kind === 'human' && dist < 5.0
                ? emotionFaceWeights(otherAgent.mind, otherAgent.physiology, now, otherPhys.activity ?? '')
                : null;

            // ONLY external physical observables: NEVER mind, beliefs, goals, commitments, thoughts!
            perceivedAgents.push({
                id: otherId,
                kind: otherAgent?.kind ?? otherPhys.kind ?? 'human',
                position: [...otherPos],
                distanceM: round3(dist),
                facingDot: round3(cosAngle),
                activity: otherPhys.activity ?? 'idle',
                speakingNow: activeSpeakerSet.has(otherId),
                ...(visibleFace ? { visibleFaceWeights: visibleFace } : {}),
            });
        }

        // 3. Visually perceived objects — external physical attributes only
        const perceivedObjects = [];
        for (const obj of (worldSnapshot.objects ?? [])) {
            if (!Array.isArray(obj?.position) || obj.position.length !== 3) continue;
            const delta = sub3(obj.position, myHead.position);
            const dist = Math.hypot(delta[0], delta[1], delta[2]);
            if (dist > maxVisionRange) continue;
            const dir = dist > 1e-6 ? [delta[0] / dist, delta[1] / dist, delta[2] / dist] : myHead.forward;
            if (dist >= 0.75 && dot3(myHead.forward, dir) < this.defaultVisionCosHalfFov) continue;
            if (losResolver && !losResolver(myHead.position, obj.position, agentId, obj.id)) continue;
            perceivedObjects.push({
                id: obj.id,
                kind: obj.kind ?? 'object',
                position: [...obj.position],
                distanceM: round3(dist),
                ...(obj.label ? { label: obj.label } : {}),
                ...(obj.state ? { state: deepClone(obj.state) } : {}),
            });
        }

        // 4. Construct strictly isolated observation (deep-cloned own state + external cues only)
        return {
            t: round4(now),
            agentId,
            self: {
                id: agent.id,
                kind: agent.kind,
                role: agent.role,
                expertise: [...agent.expertise],
                pose: {
                    position: [...myHead.position],
                    forward: [...myHead.forward],
                },
                mind: deepClone(agent.mind),
                physiology: deepClone(agent.physiology),
                goals: deepClone(agent.goals),
                commitments: deepClone(agent.commitments),
                beliefs: deepClone(agent.beliefs),
                workingMemory: deepClone(agent.workingMemory),
                attentionTarget: deepClone(agent.attentionTarget),
                relationships: deepClone(agent.relationships),
                conversationHistory: deepClone(agent.conversationHistory),
            },
            perceivedAgents,
            perceivedObjects,
            heardUtterances,
            turnFloor: bus ? bus.getFloorState(now) : { state: FLOOR_STATES.IDLE, activeSpeakers: [] },
        };
    }

    /** Apply a cognitive intent returned by a backend to the agent's internal state & speech bus. */
    applyIntent(agentId, intent, worldSnapshot = {}) {
        const agent = this.agents.get(agentId);
        if (!agent || !intent || typeof intent !== 'object') return null;
        const now = finite(worldSnapshot.t) ? worldSnapshot.t : this.time;
        const myPos = worldSnapshot.agents?.[agentId]?.position
            ?? worldSnapshot.agents?.[agentId]?.headEars?.position
            ?? [0, 0, 1.6];
        const myFwd = worldSnapshot.agents?.[agentId]?.forward ?? null;

        if (intent.attentionTarget !== undefined) {
            agent.attentionTarget = intent.attentionTarget ? deepClone(intent.attentionTarget) : null;
        }
        if (intent.commitment) {
            agent.commitments.push(normalizeCommitment(intent.commitment, agent.commitments.length, now));
        }
        if (intent.belief) {
            this.addBelief(agentId, intent.belief);
        }
        if (intent.goal) {
            this.addGoal(agentId, intent.goal);
        }

        let utterance = null;
        if (intent.kind === 'request_clarification') {
            utterance = this.speechBus.requestClarification(agentId, {
                to: intent.to ?? 'all',
                aboutUtteranceId: intent.aboutUtteranceId ?? null,
                position: myPos,
                forward: myFwd,
                speakText: intent.text ?? null,
                profile: agent.vocalProfile,
                t: now,
            });
        } else if ((intent.kind === 'speak' || intent.kind === 'commit_and_reply') && intent.text) {
            utterance = this.speak(agentId, {
                text: intent.text,
                position: myPos,
                forward: myFwd,
                to: intent.to ?? 'all',
                t: now,
            });
        }
        return { intent, utterance };
    }

    /** Run one synchronous decision cycle for `agentId` using its configured backend. */
    decideFor(agentId, worldSnapshot = {}) {
        const obs = this.observeFor(agentId, worldSnapshot);
        const backend = this._backends.get(agentId) ?? deterministicSocialBackend;
        const intent = backend(obs, { agentId, time: obs.t });
        if (intent && typeof intent.then === 'function') {
            throw new Error(`SocialCognitionEngine.decideFor("${agentId}"): backend returned a Promise; use decideForAsync()`);
        }
        return { observation: obs, ...this.applyIntent(agentId, intent, worldSnapshot) };
    }

    /** Run one asynchronous decision cycle for `agentId` (supports learned models, DICK, local/remote LLMs). */
    async decideForAsync(agentId, worldSnapshot = {}) {
        const obs = this.observeFor(agentId, worldSnapshot);
        const backend = this._backends.get(agentId) ?? deterministicSocialBackend;
        const intent = await backend(obs, { agentId, time: obs.t });
        return { observation: obs, ...this.applyIntent(agentId, intent, worldSnapshot) };
    }

    /**
     * Advance all registered agents' minds & physiology couplings by `dt` seconds.
     * Optionally steps the attached `SpatialSpeechBus` clock as well.
     */
    step(dt, worldSnapshot = {}) {
        const h = Math.max(0, dt ?? 0);
        this.time += h;
        if (this.speechBus && worldSnapshot.advanceSpeechBus !== false) {
            this.speechBus.advance(h);
        }

        const emotionalArousalByAgent = {};
        for (const [id, agent] of this.agents.entries()) {
            const extPhys = worldSnapshot.agents?.[id]?.physiology;
            if (extPhys && agent.physiology) {
                Object.assign(agent.physiology, extPhys);
            }
            const emoArousal = stepMind(agent.mind, agent.physiology, h);
            if (agent.physiology) {
                agent.physiology.emotional_arousal = emoArousal;
            }
            emotionalArousalByAgent[id] = emoArousal;
        }
        return { t: round4(this.time), emotionalArousalByAgent };
    }

    /** Plain-data deterministic snapshot (save/load safe). */
    save() {
        const agents = [];
        for (const [id, a] of this.agents.entries()) {
            agents.push({
                id,
                kind: a.kind,
                role: a.role,
                expertise: [...a.expertise],
                goals: deepClone(a.goals),
                commitments: deepClone(a.commitments),
                beliefs: deepClone(a.beliefs),
                workingMemory: deepClone(a.workingMemory),
                attentionTarget: deepClone(a.attentionTarget),
                relationships: deepClone(a.relationships),
                conversationHistory: deepClone(a.conversationHistory),
                vocalProfile: { ...a.vocalProfile },
                mind: deepClone(a.mind),
                physiology: deepClone(a.physiology),
                backendName: a.backendName,
                heardUtteranceIds: [...(this._heardUtteranceIds.get(id) ?? [])],
                lastObserveTime: this._lastObserveTime.has(id) ? this._lastObserveTime.get(id) : null,
            });
        }
        return {
            time: this.time,
            defaultVisionRangeM: this.defaultVisionRangeM,
            defaultVisionCosHalfFov: this.defaultVisionCosHalfFov,
            agents,
            speechBus: this.speechBus ? this.speechBus.save() : null,
        };
    }

    /** Restore deterministic engine state from a `.save()` snapshot (preserving registered custom backend functions if IDs match). */
    load(state) {
        if (!state || typeof state !== 'object') throw new Error('SocialCognitionEngine.load requires a saved state object');
        this.time = state.time ?? 0;
        this.defaultVisionRangeM = state.defaultVisionRangeM ?? this.defaultVisionRangeM;
        this.defaultVisionCosHalfFov = state.defaultVisionCosHalfFov ?? this.defaultVisionCosHalfFov;
        if (state.speechBus && this.speechBus) {
            this.speechBus.load(state.speechBus);
        }
        const savedBackends = new Map(this._backends);
        this.agents.clear();
        this._heardUtteranceIds.clear();
        this._lastObserveTime.clear();
        for (const a of (state.agents ?? [])) {
            this.agents.set(a.id, {
                id: a.id,
                kind: a.kind,
                role: a.role,
                expertise: [...(a.expertise ?? [])],
                goals: deepClone(a.goals ?? []),
                commitments: deepClone(a.commitments ?? []),
                beliefs: deepClone(a.beliefs ?? []),
                workingMemory: deepClone(a.workingMemory ?? []),
                attentionTarget: deepClone(a.attentionTarget ?? null),
                relationships: deepClone(a.relationships ?? {}),
                conversationHistory: deepClone(a.conversationHistory ?? []),
                vocalProfile: { ...DEFAULT_VOCAL_PROFILE, ...(a.vocalProfile ?? {}) },
                mind: deepClone(a.mind),
                physiology: deepClone(a.physiology),
                backendName: a.backendName ?? 'deterministic',
            });
            this._heardUtteranceIds.set(a.id, new Set(a.heardUtteranceIds ?? []));
            if (finite(a.lastObserveTime)) this._lastObserveTime.set(a.id, a.lastObserveTime);
            if (savedBackends.has(a.id)) {
                this._backends.set(a.id, savedBackends.get(a.id));
            }
        }
        return this;
    }
}
