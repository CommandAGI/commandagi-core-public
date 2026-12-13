/**
 * HUMAN INTERNAL STATE, PHYSIOLOGY, MIND & HILL-TYPE MUSCLE ACTUATORS (docs/formats.md § a person in the scene):
 * pure, deterministic models that travel with a human device definition or placement.
 *
 * Three tightly coupled layers, all deterministic and save/snapshot safe:
 *
 *   1. Physiology (`buildPhysiologySystem`): a fixed-step ODE system lowered into `scene.systems` as `<unit>-phys`.
 *      Tracks respiration (`breath_phase`, `breath_rate`, `breath_depth`, `co2`), cardiovascular (`heart_rate`),
 *      digestion & metabolism (`stomach`, `gut`, `glucose`, `hydration`, `hunger`), neuromuscular fatigue & autonomic
 *      stress (`fatigue`, `arousal`, `cortisol`, `energy`), plus live coupled inputs (`exertion`, `emotional_arousal`).
 *      Every variable is recorded in the run's frames (`<unit>-phys.<name>`) and exposed on the `physiology` sensor channel.
 *
 *   2. Mind (`resolveMind`, `stepMind`, `applyMindCommand`): structured `personality` (Big Five + expressiveness/tempo),
 *      continuous `emotions` (valence/arousal/dominance + discrete affect), `beliefs` (statements with confidence &
 *      valence), rolling `thoughts` (working memory), and `gaze`. Evolves deterministically each step, coupled
 *      bidirectionally with physiology, exposed on the `mind` sensor channel, and mutable via recorded `mind` commands.
 *
 *   3. Hill-Type Joint Muscle Actuators (`resolveMuscles`, `stepHillMuscle`): physiological muscle activation dynamics
 *      (`tau_act` rise / `tau_deact` fall), Hill force-velocity & force-length envelopes, arousal-driven antagonist
 *      co-contraction stiffness, fatigue torque attenuation, and physiological torque caps (`max_torque_nm`), feeding
 *      mechanical + metabolic effort straight back into `<unit>-phys.exertion`.
 *
 * Also provides pure reflex mappers for `sim-humanoid.js`:
 *   - `emotionFaceWeights(mind, phys, t, activity)` → 52-channel ARKit blendshapes (blinks, gaze saccades, emotion, speech)
 *   - `breathPostureDelta(phys, mind, t, activity)` → chest/spine breathing, postural micro-sway, fatigue/affect slump, gesture scale
 *
 * Pure: no DOM, no network, no engine.
 */

const finite = x => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const round3 = x => Math.round(x * 1000) / 1000;
const round4 = x => Math.round(x * 10000) / 10000;

// ── 1. Physiology ───────────────────────────────────────────────────────────────────────────────────────────────────

export const PHYSIOLOGY_DEFAULTS = Object.freeze({
    breath_phase: 0,
    breath_rate: 14,         // breaths / min
    breath_depth: 0.4,       // 0..1 tidal excursion
    co2: 0.35,               // 0..1 normalized arterial CO2 drive
    heart_rate: 68,          // beats / min
    stomach: 0.45,           // 0..1 gastric fullness
    gut: 0.35,               // 0..1 intestinal nutrient pool
    glucose: 0.72,           // 0..1 available metabolic fuel
    hydration: 0.85,         // 0..1 hydration level
    hunger: 0.25,            // 0..1 perceived hunger
    fatigue: 0.1,            // 0..1 neuromuscular & systemic fatigue
    arousal: 0.2,            // 0..1 autonomic sympathetic tone
    cortisol: 0.15,          // 0..1 slower stress hormone level
    energy: 0.8,             // 0..1 composite vitality
    exertion: 0,             // 0..1 live mechanical effort input
    emotional_arousal: 0.15, // 0..1 live mind arousal input
});

export const PHYSIOLOGY_PARAMS_DEFAULTS = Object.freeze({
    base_breath_rate: 14,
    base_heart_rate: 68,
    k_empty: 0.00028,        // gastric emptying rate (s^-1; ~40 min tau at time_scale=1)
    k_absorb: 0.00045,       // intestinal absorption rate (s^-1)
    time_scale: 1,           // 1 = real time; >1 accelerates digestion/fatigue for shorter demos
});

export const PHYSIOLOGY_BOUNDS = Object.freeze({
    breath_phase: [-1e9, 1e9],
    breath_rate: [4, 120],
    breath_depth: [0.05, 1],
    co2: [0.05, 1.5],
    heart_rate: [15, 600],
    stomach: [0, 1],
    gut: [0, 1],
    glucose: [0.05, 1],
    hydration: [0, 1],
    hunger: [0, 1],
    fatigue: [0, 1],
    arousal: [0, 1],
    cortisol: [0, 1],
    energy: [0, 1],
    exertion: [0, 1],
    emotional_arousal: [0, 1],
});

const PHYS_STATE_KEYS = Object.keys(PHYSIOLOGY_DEFAULTS);
const PHYS_PARAM_KEYS = Object.keys(PHYSIOLOGY_PARAMS_DEFAULTS);

/** Validate a physiology configuration (`true`, or `{ ...state, ...params }`). Returns list of problems ([] when clean). */
export function physiologyProblems(spec, where = 'physiology') {
    if (spec === undefined || spec === null || typeof spec === 'boolean')
        return [];
    if (typeof spec !== 'object' || Array.isArray(spec))
        return [`${where}: physiology is true, false, or an object of body-state values (${PHYS_STATE_KEYS.join(', ')})`];
    const out = [];
    for (const [k, v] of Object.entries(spec)) {
        if (k === 'record') {
            if (typeof v !== 'boolean')
                out.push(`${where}.record: must be true or false`);
            continue;
        }
        if (PHYS_STATE_KEYS.includes(k)) {
            const [lo, hi] = PHYSIOLOGY_BOUNDS[k];
            if (!(finite(v) && v >= lo && v <= hi))
                out.push(`${where}.${k}: must be a number from ${lo} to ${hi}`);
        }
        else if (PHYS_PARAM_KEYS.includes(k)) {
            if (!(finite(v) && v > 0))
                out.push(`${where}.${k}: must be a positive number`);
        }
        else {
            out.push(`${where}: unknown physiology field ${k} (allowed: ${[...PHYS_STATE_KEYS, ...PHYS_PARAM_KEYS, 'record'].join(', ')})`);
        }
    }
    return out;
}

/** Merge device defaults + placement overrides into initial `{ state, params, record }` for a unit's physiology ODE. */
export function resolvePhysiology(defPhys, entryPhys) {
    if (entryPhys === false)
        return null;
    const base = defPhys && typeof defPhys === 'object' ? defPhys : {};
    const over = entryPhys && typeof entryPhys === 'object' ? entryPhys : {};
    const merged = { ...base, ...over };
    const state = { ...PHYSIOLOGY_DEFAULTS };
    const params = { ...PHYSIOLOGY_PARAMS_DEFAULTS };
    for (const k of PHYS_STATE_KEYS)
        if (merged[k] !== undefined)
            state[k] = merged[k];
    for (const k of PHYS_PARAM_KEYS)
        if (merged[k] !== undefined)
            params[k] = merged[k];
    // Consistent initial hunger & energy when the caller set stomach/glucose/fatigue without setting derived fields.
    if (merged.hunger === undefined && (merged.stomach !== undefined || merged.glucose !== undefined))
        state.hunger = round4(clamp(1 - 0.55 * state.stomach - 0.55 * state.glucose, 0, 1));
    if (merged.energy === undefined && (merged.glucose !== undefined || merged.fatigue !== undefined || merged.hydration !== undefined))
        state.energy = round4(clamp(0.55 * state.glucose + 0.45 * (1 - state.fatigue) - 0.15 * Math.max(0, 0.5 - state.hydration), 0, 1));
    return { state, params, record: merged.record !== false };
}

/** Deterministic ODE system id for a unit's physiology (`<unit>-phys`, valid for sim.js ID). */
export const physiologySystemId = unit => `${unit}-phys`;

/**
 * Build a validated `sim.js` ODE system spec for one person's continuous physiology.
 * Coupled directly into SimEngine's fixed-step RK4 integrator and recorded in frames.
 */
export function buildPhysiologySystem(unit, resolved) {
    const { state, params, record } = resolved;
    return {
        id: physiologySystemId(unit),
        kind: 'ode',
        method: 'rk4',
        record,
        state: { ...state },
        params: { ...params },
        equations: {
            breath_phase: '2 * pi * (breath_rate / 60)',
            breath_rate: '(clamp(base_breath_rate + 18 * exertion + 8 * arousal + 6 * max(0, co2 - 0.45), 4, 120) - breath_rate) / 4',
            breath_depth: '(clamp(0.35 + 0.45 * exertion + 0.25 * arousal + 0.2 * max(0, co2 - 0.4), 0.15, 1) - breath_depth) / 3',
            co2: '0.08 * (0.28 + 1.8 * exertion) - 0.08 * (breath_rate / 14) * (breath_depth / 0.4) * co2',
            heart_rate: '(clamp(base_heart_rate + 75 * exertion + 28 * arousal + 14 * cortisol + 10 * fatigue, 15, 600) - heart_rate) / 6',
            stomach: '-k_empty * max(0, stomach) * time_scale',
            gut: '(k_empty * max(0, stomach) - k_absorb * max(0, gut)) * time_scale',
            glucose: '(0.85 * k_absorb * max(0, gut) - (0.00008 + 0.0006 * exertion) * max(0, glucose - 0.12) + 0.00012 * (0.65 - glucose)) * time_scale',
            hydration: '-(0.00003 + 0.00025 * exertion) * max(0, hydration) * time_scale',
            hunger: '(clamp(1 - 0.55 * max(0, stomach) - 0.55 * max(0, glucose), 0, 1) - hunger) / 15 * time_scale',
            fatigue: '(0.012 * exertion * (1 + 0.6 * max(0, 0.5 - glucose)) - 0.004 * (1 - exertion) * (0.5 + 0.5 * glucose) * max(0, fatigue)) * time_scale',
            arousal: '(clamp(0.15 + 0.55 * emotional_arousal + 0.35 * exertion + 0.2 * cortisol, 0, 1) - arousal) / 2.5',
            cortisol: '(clamp(0.1 + 0.5 * emotional_arousal + 0.25 * hunger + 0.2 * fatigue, 0, 1) - cortisol) / 25 * time_scale',
            energy: '(clamp(0.55 * glucose + 0.45 * (1 - fatigue) - 0.15 * max(0, 0.5 - hydration), 0, 1) - energy) / 5',
            exertion: '-exertion / 1.5',
            emotional_arousal: '(0.12 - emotional_arousal) / 8',
        },
    };
}

/** Validate a live `{ verb: 'physiology', unit, set?, eat?, drink?, exert? }` command. Returns problem string or null. */
export function physiologyCommandProblem(cmd) {
    if (!cmd || typeof cmd !== 'object')
        return 'physiology command must be an object';
    for (const k of Object.keys(cmd))
        if (!['verb', 'unit', 'set', 'eat', 'drink', 'exert'].includes(k))
            return `physiology command has no field ${k} (allowed: unit, set, eat, drink, exert)`;
    if (cmd.set === undefined && cmd.eat === undefined && cmd.drink === undefined && cmd.exert === undefined)
        return 'physiology command needs at least one of set, eat, drink, exert';
    if (cmd.set !== undefined) {
        if (!cmd.set || typeof cmd.set !== 'object' || Array.isArray(cmd.set))
            return 'physiology set must be { <state>: number }';
        for (const [k, v] of Object.entries(cmd.set)) {
            if (!PHYS_STATE_KEYS.includes(k))
                return `physiology set.${k}: unknown state variable (allowed: ${PHYS_STATE_KEYS.join(', ')})`;
            const [lo, hi] = PHYSIOLOGY_BOUNDS[k];
            if (!(finite(v) && v >= lo && v <= hi))
                return `physiology set.${k}: must be a number from ${lo} to ${hi}`;
        }
    }
    for (const k of ['eat', 'drink', 'exert'])
        if (cmd[k] !== undefined && !(finite(cmd[k]) && cmd[k] >= 0 && cmd[k] <= 1))
            return `physiology ${k}: must be a number from 0 to 1`;
    return null;
}

// ── 2. Mind (Personality, Emotions, Beliefs, Thoughts, Gaze) ────────────────────────────────────────────────────────

export const PERSONALITY_DEFAULTS = Object.freeze({
    openness: 0.5,
    conscientiousness: 0.5,
    extraversion: 0.5,
    agreeableness: 0.5,
    neuroticism: 0.35,
    expressiveness: 0.6,
    tempo: 0.5,
});

export const EMOTION_DEFAULTS = Object.freeze({
    valence: 0.15,    // -1..1
    arousal: 0.25,    // 0..1
    dominance: 0.55,  // 0..1
    joy: 0.15,
    sadness: 0,
    anger: 0,
    fear: 0,
    surprise: 0,
    disgust: 0,
    curiosity: 0.25,
    warmth: 0.2,
    calm: 0.65,
    focus: 0.3,
    stress: 0.1,
});

export const PERSONALITY_KEYS = Object.freeze(Object.keys(PERSONALITY_DEFAULTS));
export const EMOTION_KEYS = Object.freeze(Object.keys(EMOTION_DEFAULTS));
export const THOUGHT_KINDS = Object.freeze(['observation', 'reflection', 'plan', 'feeling', 'memory']);
export const MAX_THOUGHTS = 32;
export const MAX_BELIEFS = 64;

const beliefProblem = (b, where) => {
    if (typeof b === 'string')
        return b.trim() ? null : `${where}: belief statement cannot be empty`;
    if (!b || typeof b !== 'object' || Array.isArray(b))
        return `${where}: a belief is a string or { id?, statement, confidence?, valence?, about? }`;
    for (const k of Object.keys(b))
        if (!['id', 'statement', 'confidence', 'valence', 'about'].includes(k))
            return `${where}: unknown belief field ${k}`;
    if (typeof b.statement !== 'string' || !b.statement.trim())
        return `${where}: belief.statement must be non-empty text`;
    if (b.id !== undefined && (typeof b.id !== 'string' || !b.id.trim()))
        return `${where}: belief.id must be non-empty text`;
    if (b.confidence !== undefined && !(finite(b.confidence) && b.confidence >= 0 && b.confidence <= 1))
        return `${where}: belief.confidence must be 0 to 1`;
    if (b.valence !== undefined && !(finite(b.valence) && b.valence >= -1 && b.valence <= 1))
        return `${where}: belief.valence must be -1 to 1`;
    if (b.about !== undefined && typeof b.about !== 'string')
        return `${where}: belief.about must be text`;
    return null;
};

const thoughtProblem = (th, where) => {
    if (typeof th === 'string')
        return th.trim() ? null : `${where}: thought text cannot be empty`;
    if (!th || typeof th !== 'object' || Array.isArray(th))
        return `${where}: a thought is a string or { text, kind?, salience?, t? }`;
    for (const k of Object.keys(th))
        if (!['text', 'kind', 'salience', 't'].includes(k))
            return `${where}: unknown thought field ${k}`;
    if (typeof th.text !== 'string' || !th.text.trim())
        return `${where}: thought.text must be non-empty text`;
    if (th.kind !== undefined && !THOUGHT_KINDS.includes(th.kind))
        return `${where}: thought.kind must be one of ${THOUGHT_KINDS.join(', ')}`;
    if (th.salience !== undefined && !(finite(th.salience) && th.salience >= 0 && th.salience <= 1))
        return `${where}: thought.salience must be 0 to 1`;
    if (th.t !== undefined && !finite(th.t))
        return `${where}: thought.t must be a number`;
    return null;
};

const gazeProblem = (g, where) => {
    if (g === null)
        return null;
    if (!g || typeof g !== 'object' || Array.isArray(g))
        return `${where}: gaze is { mode?, at?, target? } or null`;
    for (const k of Object.keys(g))
        if (!['mode', 'at', 'target'].includes(k))
            return `${where}: unknown gaze field ${k}`;
    if (g.mode !== undefined && !['auto', 'fixed', 'avoid'].includes(g.mode))
        return `${where}: gaze.mode is auto, fixed, or avoid`;
    if (g.at !== undefined && !(Array.isArray(g.at) && g.at.length === 3 && g.at.every(finite)))
        return `${where}: gaze.at is [x, y, z] (metres)`;
    if (g.target !== undefined && typeof g.target !== 'string')
        return `${where}: gaze.target names a unit or body`;
    return null;
};

/** Validate a `mind` config on a device or robot placement (`true`, `false`, or `{ personality?, emotions?, beliefs?, thoughts?, gaze? }`). */
export function mindProblems(spec, where = 'mind') {
    if (spec === undefined || spec === null || typeof spec === 'boolean')
        return [];
    if (typeof spec !== 'object' || Array.isArray(spec))
        return [`${where}: mind is true, false, or { personality?, emotions?, beliefs?, thoughts?, gaze? }`];
    const out = [];
    for (const k of Object.keys(spec))
        if (!['personality', 'emotions', 'beliefs', 'thoughts', 'gaze'].includes(k))
            out.push(`${where}: unknown field ${k}`);
    if (spec.personality !== undefined) {
        if (!spec.personality || typeof spec.personality !== 'object' || Array.isArray(spec.personality))
            out.push(`${where}.personality: must be an object`);
        else
            for (const [k, v] of Object.entries(spec.personality)) {
                if (!PERSONALITY_KEYS.includes(k))
                    out.push(`${where}.personality.${k}: unknown trait (allowed: ${PERSONALITY_KEYS.join(', ')})`);
                else if (!(finite(v) && v >= 0 && v <= 1))
                    out.push(`${where}.personality.${k}: must be 0 to 1`);
            }
    }
    if (spec.emotions !== undefined) {
        if (!spec.emotions || typeof spec.emotions !== 'object' || Array.isArray(spec.emotions))
            out.push(`${where}.emotions: must be an object`);
        else
            for (const [k, v] of Object.entries(spec.emotions)) {
                if (!EMOTION_KEYS.includes(k))
                    out.push(`${where}.emotions.${k}: unknown emotion (allowed: ${EMOTION_KEYS.join(', ')})`);
                else {
                    const lo = k === 'valence' ? -1 : 0;
                    if (!(finite(v) && v >= lo && v <= 1))
                        out.push(`${where}.emotions.${k}: must be ${lo} to 1`);
                }
            }
    }
    if (spec.beliefs !== undefined) {
        if (!Array.isArray(spec.beliefs) || spec.beliefs.length > MAX_BELIEFS)
            out.push(`${where}.beliefs: must be a list of at most ${MAX_BELIEFS} beliefs`);
        else
            spec.beliefs.forEach((b, i) => {
                const err = beliefProblem(b, `${where}.beliefs[${i}]`);
                if (err)
                    out.push(err);
            });
    }
    if (spec.thoughts !== undefined) {
        if (!Array.isArray(spec.thoughts) || spec.thoughts.length > MAX_THOUGHTS)
            out.push(`${where}.thoughts: must be a list of at most ${MAX_THOUGHTS} thoughts`);
        else
            spec.thoughts.forEach((th, i) => {
                const err = thoughtProblem(th, `${where}.thoughts[${i}]`);
                if (err)
                    out.push(err);
            });
    }
    if (spec.gaze !== undefined) {
        const err = gazeProblem(spec.gaze, `${where}.gaze`);
        if (err)
            out.push(err);
    }
    return out;
}

const normalizeBelief = (b, idx) => typeof b === 'string'
    ? { id: `b-${idx + 1}`, statement: b.trim(), confidence: 0.8, valence: 0 }
    : {
        id: b.id ?? `b-${idx + 1}`,
        statement: b.statement.trim(),
        confidence: b.confidence ?? 0.8,
        valence: b.valence ?? 0,
        ...(b.about ? { about: b.about } : {}),
    };

const normalizeThought = (th, t = 0) => typeof th === 'string'
    ? { t: round3(t), text: th.trim(), kind: 'reflection', salience: 0.6 }
    : {
        t: round3(th.t ?? t),
        text: th.text.trim(),
        kind: th.kind ?? 'reflection',
        salience: th.salience ?? 0.6,
    };

/** Resolve initial mind state from device defaults + placement overrides. */
export function resolveMind(defMind, entryMind) {
    if (entryMind === false)
        return null;
    const d = defMind && typeof defMind === 'object' ? defMind : {};
    const e = entryMind && typeof entryMind === 'object' ? entryMind : {};
    const personality = { ...PERSONALITY_DEFAULTS, ...(d.personality ?? {}), ...(e.personality ?? {}) };
    // Personality nudges default emotional baseline if caller did not explicitly override emotions.
    const baseEmotions = {
        ...EMOTION_DEFAULTS,
        valence: round3(clamp(0.15 + 0.35 * (personality.extraversion - 0.5) - 0.35 * (personality.neuroticism - 0.35), -1, 1)),
        calm: round3(clamp(0.75 - 0.45 * personality.neuroticism, 0.1, 1)),
        stress: round3(clamp(0.05 + 0.3 * personality.neuroticism, 0, 1)),
        curiosity: round3(clamp(0.15 + 0.55 * personality.openness, 0, 1)),
        warmth: round3(clamp(0.1 + 0.5 * personality.agreeableness, 0, 1)),
        focus: round3(clamp(0.2 + 0.5 * personality.conscientiousness, 0, 1)),
    };
    const emotions = { ...baseEmotions, ...(d.emotions ?? {}), ...(e.emotions ?? {}) };
    const rawBeliefs = e.beliefs ?? d.beliefs ?? [];
    const rawThoughts = e.thoughts ?? d.thoughts ?? [];
    return {
        personality,
        emotions,
        beliefs: rawBeliefs.map(normalizeBelief),
        thoughts: rawThoughts.map(th => normalizeThought(th, 0)),
        gaze: e.gaze !== undefined ? (e.gaze ? { mode: 'auto', ...e.gaze } : null) : (d.gaze ? { mode: 'auto', ...d.gaze } : { mode: 'auto' }),
    };
}

/** Validate a live `{ verb: 'mind', unit, emotions?, personality?, think?, believe?, forget_belief?, gaze? }` command. */
export function mindCommandProblem(cmd) {
    if (!cmd || typeof cmd !== 'object')
        return 'mind command must be an object';
    for (const k of Object.keys(cmd))
        if (!['verb', 'unit', 'emotions', 'personality', 'think', 'believe', 'forget_belief', 'gaze'].includes(k))
            return `mind command has no field ${k}`;
    if (cmd.emotions === undefined && cmd.personality === undefined && cmd.think === undefined && cmd.believe === undefined && cmd.forget_belief === undefined && cmd.gaze === undefined)
        return 'mind command needs at least one of emotions, personality, think, believe, forget_belief, gaze';
    const sub = mindProblems({
        ...(cmd.emotions !== undefined ? { emotions: cmd.emotions } : {}),
        ...(cmd.personality !== undefined ? { personality: cmd.personality } : {}),
        ...(cmd.gaze !== undefined ? { gaze: cmd.gaze } : {}),
    }, 'mind');
    if (sub.length)
        return sub[0];
    if (cmd.think !== undefined) {
        const list = Array.isArray(cmd.think) ? cmd.think : [cmd.think];
        for (const th of list) {
            const err = thoughtProblem(th, 'mind.think');
            if (err)
                return err;
        }
    }
    if (cmd.believe !== undefined) {
        const list = Array.isArray(cmd.believe) ? cmd.believe : [cmd.believe];
        for (const b of list) {
            const err = beliefProblem(b, 'mind.believe');
            if (err)
                return err;
        }
    }
    if (cmd.forget_belief !== undefined && typeof cmd.forget_belief !== 'string')
        return 'mind.forget_belief names a belief id or statement';
    return null;
}

/** Apply a validated `mind` command deterministically to a live mind state at scene time `t`. */
export function applyMindCommand(mind, cmd, t) {
    if (cmd.personality)
        Object.assign(mind.personality, cmd.personality);
    if (cmd.emotions)
        for (const [k, v] of Object.entries(cmd.emotions))
            mind.emotions[k] = clamp(v, k === 'valence' ? -1 : 0, 1);
    if (cmd.think !== undefined) {
        const list = Array.isArray(cmd.think) ? cmd.think : [cmd.think];
        for (const th of list) {
            mind.thoughts.push(normalizeThought(th, t));
            if (mind.thoughts.length > MAX_THOUGHTS)
                mind.thoughts.shift();
        }
    }
    if (cmd.believe !== undefined) {
        const list = Array.isArray(cmd.believe) ? cmd.believe : [cmd.believe];
        for (const b of list) {
            const norm = normalizeBelief(b, mind.beliefs.length);
            const idx = mind.beliefs.findIndex(x => (b.id && x.id === b.id) || x.statement === norm.statement);
            if (idx >= 0)
                mind.beliefs[idx] = { ...mind.beliefs[idx], ...norm };
            else {
                mind.beliefs.push(norm);
                if (mind.beliefs.length > MAX_BELIEFS)
                    mind.beliefs.shift();
            }
        }
    }
    if (cmd.forget_belief !== undefined)
        mind.beliefs = mind.beliefs.filter(b => b.id !== cmd.forget_belief && b.statement !== cmd.forget_belief);
    if (cmd.gaze !== undefined)
        mind.gaze = cmd.gaze ? { mode: 'auto', ...cmd.gaze } : null;
}

/**
 * Advance a unit's mind state by `dt` seconds, coupling physiology (hunger, fatigue, cortisol, energy)
 * into emotional dynamics and returning the unit's current `emotionalArousal` (0..1) for the physiology ODE.
 */
export function stepMind(mind, phys, dt) {
    const p = mind.personality, e = mind.emotions;
    const hunger = phys?.hunger ?? 0.25;
    const fatigue = phys?.fatigue ?? 0.1;
    const cortisol = phys?.cortisol ?? 0.15;
    const energy = phys?.energy ?? 0.8;

    // Personality-anchored equilibrium affected by current body state.
    const bodyDrag = 0.35 * Math.max(0, hunger - 0.45) + 0.45 * Math.max(0, fatigue - 0.4);
    const neuro = 0.5 + p.neuroticism;
    const targetStress = clamp(0.05 + 0.28 * p.neuroticism + 0.4 * cortisol + bodyDrag * neuro, 0, 1);
    const targetValence = clamp(0.15 + 0.3 * (p.extraversion - 0.5) + 0.2 * (energy - 0.5) - 0.5 * bodyDrag - 0.35 * e.stress - 0.3 * e.sadness - 0.3 * e.anger + 0.4 * e.joy + 0.2 * e.warmth, -1, 1);
    const targetCalm = clamp(1 - 0.7 * e.stress - 0.5 * e.fear - 0.5 * e.anger - 0.3 * e.arousal, 0, 1);
    const targetArousal = clamp(0.15 + 0.45 * e.stress + 0.45 * e.fear + 0.5 * e.anger + 0.35 * e.joy + 0.4 * e.surprise - 0.25 * fatigue, 0, 1);

    // Gentle relaxation time constants (emotions persist across seconds/minutes rather than snapping).
    const kSlow = clamp(dt / 30, 0, 0.2);
    const kMed = clamp(dt / 12, 0, 0.2);
    e.stress = clamp(e.stress + (targetStress - e.stress) * kMed, 0, 1);
    e.valence = clamp(e.valence + (targetValence - e.valence) * kMed, -1, 1);
    e.calm = clamp(e.calm + (targetCalm - e.calm) * kMed, 0, 1);
    e.arousal = clamp(e.arousal + (targetArousal - e.arousal) * kMed, 0, 1);

    // Transient peaks decay slowly toward trait baselines.
    e.surprise = clamp(e.surprise * (1 - clamp(dt / 4, 0, 0.5)), 0, 1);
    e.anger = clamp(e.anger + (0 - e.anger) * kSlow, 0, 1);
    e.fear = clamp(e.fear + (0 - e.fear) * kSlow, 0, 1);
    e.disgust = clamp(e.disgust + (0 - e.disgust) * kSlow, 0, 1);
    e.sadness = clamp(e.sadness + (0.08 * bodyDrag - e.sadness) * kSlow, 0, 1);
    e.joy = clamp(e.joy + (clamp(0.15 * p.extraversion * energy, 0, 0.4) - e.joy) * kSlow, 0, 1);
    e.curiosity = clamp(e.curiosity + (clamp(0.15 + 0.5 * p.openness - 0.3 * fatigue, 0, 1) - e.curiosity) * kSlow, 0, 1);
    e.warmth = clamp(e.warmth + (clamp(0.1 + 0.45 * p.agreeableness - 0.25 * e.anger, 0, 1) - e.warmth) * kSlow, 0, 1);
    e.focus = clamp(e.focus + (clamp(0.2 + 0.45 * p.conscientiousness - 0.35 * fatigue, 0, 1) - e.focus) * kSlow, 0, 1);

    // Sympathetic drive fed back to the physiology ODE.
    return clamp(0.12 + 0.5 * e.stress + 0.45 * e.fear + 0.45 * e.anger + 0.3 * e.surprise + 0.2 * e.arousal, 0, 1);
}

// ── 3. Hill-Type Joint Muscle Model ─────────────────────────────────────────────────────────────────────────────────

export const MUSCLE_DEFAULTS = Object.freeze({
    tau_act: 0.015,         // s, neural excitation → muscle activation rise time
    tau_deact: 0.050,       // s, relaxation time constant
    v_max: 8.0,             // rad/s, maximum unloaded shortening angular velocity
    eccentric_max: 1.3,     // eccentric force plateau multiplier
    fatigue_scale: 0.5,     // max torque reduction at fatigue = 1
    co_contraction: 0.2,    // baseline antagonist tone (0..1)
    max_torque_scale: 1.0,  // overall strength multiplier (e.g. scaled by look.muscle)
});

const MUSCLE_KEYS = Object.keys(MUSCLE_DEFAULTS);

/** Validate a `muscles` config (`true`, `false`, or parameter overrides). */
export function muscleProblems(spec, where = 'muscles') {
    if (spec === undefined || spec === null || typeof spec === 'boolean')
        return [];
    if (typeof spec !== 'object' || Array.isArray(spec))
        return [`${where}: muscles is true, false, or { ${MUSCLE_KEYS.join(', ')} }`];
    const out = [];
    for (const [k, v] of Object.entries(spec)) {
        if (!MUSCLE_KEYS.includes(k))
            out.push(`${where}.${k}: unknown muscle parameter (allowed: ${MUSCLE_KEYS.join(', ')})`);
        else if (!(finite(v) && v >= 0 && (k !== 'tau_act' && k !== 'tau_deact' && k !== 'v_max' && k !== 'eccentric_max' && k !== 'max_torque_scale' || v > 0)))
            out.push(`${where}.${k}: invalid value ${v}`);
    }
    return out;
}

export function resolveMuscles(defMuscles, entryMuscles, muscleMacro = 0.5) {
    if (entryMuscles === false)
        return null;
    if (!defMuscles && !entryMuscles)
        return null;
    const base = defMuscles && typeof defMuscles === 'object' ? defMuscles : {};
    const over = entryMuscles && typeof entryMuscles === 'object' ? entryMuscles : {};
    const macroScale = 0.8 + 0.4 * clamp(muscleMacro, 0, 1); // 0.8x..1.2x by MakeHuman muscle slider
    return {
        ...MUSCLE_DEFAULTS,
        max_torque_scale: round3(macroScale),
        ...base,
        ...over,
    };
}

/** Hill force-velocity factor: concentric drop to 0 at v_max, eccentric rise to eccentric_max. */
export function hillForceVelocity(vNorm, eccentricMax = 1.3) {
    // vNorm > 0 means shortening (torque aligned with angular velocity); vNorm < 0 means lengthening (eccentric).
    if (vNorm >= 0) {
        if (vNorm >= 1)
            return 0.05;
        const a = 0.25;
        return clamp((1 - vNorm) / (1 + vNorm / a), 0.05, 1);
    }
    const e = Math.min(-vNorm, 1.5);
    return clamp(1 + (eccentricMax - 1) * (e / (0.15 + e)), 1, eccentricMax);
}

/** Hill force-length envelope across normalized joint ROM position in [-1, 1] (peak at mid-range, gentler at ends). */
export function hillForceLength(q, limits) {
    if (!Array.isArray(limits) || limits.length !== 2 || !(limits[1] > limits[0]))
        return 1;
    const mid = 0.5 * (limits[0] + limits[1]);
    const half = 0.5 * (limits[1] - limits[0]);
    const u = clamp((q - mid) / Math.max(half, 1e-4), -1.2, 1.2);
    return clamp(1 - 0.28 * u * u, 0.55, 1);
}

/**
 * Step one Hill-type agonistic/antagonistic joint muscle actuator by `dt` seconds.
 *
 *   state:   { act: number (-1..1 signed activation), target: number }
 *   meas:    { q, dq, target, kp, kd, maxTorque, limits }
 *   phys:    { fatigue, arousal, stress }
 *   cfg:     resolved MUSCLE_DEFAULTS
 *
 * Returns `{ torque, stiffness, damping, power, act }`:
 *   - `torque`: physiologically capped active + passive torque (N·m)
 *   - `stiffness`, `damping`: effective gains modulated by activation, co-contraction & fatigue (for Rapier motor mode)
 *   - `power`: non-negative metabolic effort proxy (W) feeding back into physiology `exertion`
 */
export function stepHillMuscle(state, meas, phys, cfg, dt) {
    const fatigue = clamp(phys?.fatigue ?? 0.1, 0, 1);
    const arousal = clamp(phys?.arousal ?? 0.2, 0, 1);
    const stress = clamp(phys?.stress ?? 0.1, 0, 1);

    const maxBase = Math.max(1, (meas.maxTorque ?? 120) * cfg.max_torque_scale);
    const coTone = clamp(cfg.co_contraction + 0.35 * arousal + 0.3 * stress - 0.2 * fatigue, 0.05, 1);
    const fatigueFactor = clamp(1 - cfg.fatigue_scale * fatigue, 0.35, 1);

    // Desired neural drive from joint error & velocity error (normalized to [-1, 1]).
    const rawDemand = meas.kp * (meas.target - meas.q) - meas.kd * meas.dq;
    const u = clamp(rawDemand / maxBase, -1, 1);

    // Asymmetric first-order muscle activation lag (faster rise than relaxation).
    const rising = Math.abs(u) > Math.abs(state.act);
    const tau = rising ? cfg.tau_act : cfg.tau_deact;
    const alpha = clamp(dt / Math.max(tau, dt), 0, 1);
    state.act = clamp(state.act + (u - state.act) * alpha, -1, 1);

    // Hill force-length and force-velocity envelopes.
    const fl = hillForceLength(meas.q, meas.limits);
    const dir = Math.sign(state.act || rawDemand || 1);
    const vNorm = (meas.dq * dir) / Math.max(cfg.v_max, 0.5);
    const fv = hillForceVelocity(vNorm, cfg.eccentric_max);

    const cap = maxBase * fl * fv * fatigueFactor;
    const activeTorque = clamp(state.act * maxBase * fl * fv * fatigueFactor, -cap, cap);

    // Effective Rapier stiffness/damping scaled by co-contraction tone, force capacity & fatigue.
    // Smooths target tracking via activation lag without losing balance stability.
    const gainScale = clamp((0.78 + 0.32 * coTone) * fatigueFactor * (0.85 + 0.15 * fl), 0.45, 1.25);
    const stiffness = meas.kp * gainScale;
    const damping = meas.kd * clamp(0.85 + 0.35 * coTone, 0.6, 1.35);

    // Mechanical + isometric activation metabolic cost (W).
    const mechW = Math.abs(activeTorque * meas.dq);
    const isoW = 0.08 * Math.abs(state.act) * maxBase;
    return {
        torque: activeTorque,
        cap,
        stiffness,
        damping,
        power: mechW + isoW,
        act: state.act,
    };
}

// ── 4. Living Reflexes: Emotion → ARKit 52 Blendshapes & Breath/Posture Micro-Motion ───────────────────────────────

/**
 * Compute ARKit 52-blendshape facial weights from live `mind`, `physiology`, `t`, and current `activity` string.
 * Seamlessly blends spontaneous blinks (rate scaled by stress/fatigue), gaze saccades, rich emotion AU patterns,
 * fatigue droop, and speaking articulation.
 */
export function emotionFaceWeights(mind, phys, t, activity = '', faceNames = null) {
    const e = mind?.emotions ?? EMOTION_DEFAULTS;
    const p = mind?.personality ?? PERSONALITY_DEFAULTS;
    const fatigue = phys?.fatigue ?? 0.1;
    const stress = e.stress ?? 0.1;
    const expr = clamp(0.45 + 0.85 * (p.expressiveness ?? 0.6), 0.3, 1.3);

    // Spontaneous blink: faster when stressed, slightly heavier/longer when fatigued.
    const blinkPeriod = clamp(4.2 - 1.6 * stress - 0.8 * (e.arousal ?? 0.2) + 0.6 * (e.focus ?? 0.3), 1.8, 5.5);
    const blinkDur = 0.14 + 0.08 * fatigue;
    const ph = ((t % blinkPeriod) + blinkPeriod) % blinkPeriod;
    const blink = ph < blinkDur ? Math.sin(Math.PI * ph / blinkDur) : 0;

    // Subtle micro-saccades (deterministic pseudo-random gaze shifts every ~2.3 s).
    const gazeMode = mind?.gaze?.mode ?? 'auto';
    let lookL = 0, lookR = 0, lookU = 0, lookD = 0;
    if (gazeMode === 'avoid') {
        lookD = 0.25;
        lookR = 0.2;
    }
    else if (gazeMode === 'auto') {
        const s1 = Math.sin(t * 0.83) * Math.cos(t * 0.37);
        const s2 = Math.sin(t * 0.61 + 1.4);
        const amp = 0.12 + 0.14 * (e.curiosity ?? 0.2) + 0.1 * stress;
        if (s1 > 0.15)
            lookL = clamp((s1 - 0.15) * amp, 0, 0.35);
        else if (s1 < -0.15)
            lookR = clamp((-s1 - 0.15) * amp, 0, 0.35);
        if (s2 > 0.35)
            lookU = clamp((s2 - 0.35) * amp * 0.7, 0, 0.25);
        else if (s2 < -0.35)
            lookD = clamp((-s2 - 0.35) * amp * 0.7, 0, 0.25);
    }

    const w = {
        eyeBlinkLeft: clamp(blink + 0.22 * fatigue, 0, 1),
        eyeBlinkRight: clamp(blink + 0.22 * fatigue, 0, 1),
        eyeLookOutLeft: lookL,
        eyeLookInRight: lookL,
        eyeLookInLeft: lookR,
        eyeLookOutRight: lookR,
        eyeLookUpLeft: lookU,
        eyeLookUpRight: lookU,
        eyeLookDownLeft: lookD,
        eyeLookDownRight: lookD,
    };

    const add = (k, v) => { w[k] = clamp((w[k] ?? 0) + v * expr, 0, 1); };

    // Joy & Warmth → Duchenne smile + cheek squint
    const smile = clamp((e.joy ?? 0) * 0.85 + (e.warmth ?? 0) * 0.35 + Math.max(0, (e.valence ?? 0) - 0.15) * 0.25, 0, 1);
    if (smile > 0.02) {
        add('mouthSmileLeft', smile);
        add('mouthSmileRight', smile);
        add('cheekSquintLeft', smile * 0.55);
        add('cheekSquintRight', smile * 0.55);
        add('mouthDimpleLeft', smile * 0.25);
        add('mouthDimpleRight', smile * 0.25);
    }

    // Sadness → inner brow raise, mouth frown, subtle eye droop
    if ((e.sadness ?? 0) > 0.02) {
        const s = e.sadness;
        add('browInnerUp', s * 0.75);
        add('mouthFrownLeft', s * 0.65);
        add('mouthFrownRight', s * 0.65);
        add('mouthShrugLower', s * 0.25);
    }

    // Anger → brow furrow, squint, nose sneer, pressed lips
    if ((e.anger ?? 0) > 0.02) {
        const a = e.anger;
        add('browDownLeft', a * 0.85);
        add('browDownRight', a * 0.85);
        add('eyeSquintLeft', a * 0.45);
        add('eyeSquintRight', a * 0.45);
        add('noseSneerLeft', a * 0.4);
        add('noseSneerRight', a * 0.4);
        add('mouthPressLeft', a * 0.55);
        add('mouthPressRight', a * 0.55);
        add('jawForward', a * 0.2);
    }

    // Fear & Stress → wide eyes, raised inner/outer brows, lip stretch
    const fear = clamp((e.fear ?? 0) + 0.35 * Math.max(0, stress - 0.4), 0, 1);
    if (fear > 0.02) {
        add('eyeWideLeft', fear * 0.7);
        add('eyeWideRight', fear * 0.7);
        add('browInnerUp', fear * 0.65);
        add('mouthStretchLeft', fear * 0.45);
        add('mouthStretchRight', fear * 0.45);
        add('jawOpen', fear * 0.2);
    }

    // Surprise → brows up, eyes wide, jaw drop
    if ((e.surprise ?? 0) > 0.02) {
        const su = e.surprise;
        add('browInnerUp', su * 0.7);
        add('browOuterUpLeft', su * 0.75);
        add('browOuterUpRight', su * 0.75);
        add('eyeWideLeft', su * 0.75);
        add('eyeWideRight', su * 0.75);
        add('jawOpen', su * 0.45);
    }

    // Disgust → nose sneer, upper lip raise, brow down
    if ((e.disgust ?? 0) > 0.02) {
        const d = e.disgust;
        add('noseSneerLeft', d * 0.8);
        add('noseSneerRight', d * 0.8);
        add('mouthUpperUpLeft', d * 0.5);
        add('mouthUpperUpRight', d * 0.5);
        add('mouthFrownLeft', d * 0.35);
        add('mouthFrownRight', d * 0.35);
    }

    // Focus / typing / reaching → slight brow knit & eye squint
    const focus = clamp((/type|reach|assemble|examine|write/.test(activity) ? 0.55 : 0) + (e.focus ?? 0) * 0.3, 0, 1);
    if (focus > 0.25) {
        const f = focus - 0.25;
        add('browDownLeft', f * 0.45);
        add('browDownRight', f * 0.45);
        add('eyeSquintLeft', f * 0.35);
        add('eyeSquintRight', f * 0.35);
        add('mouthPressLeft', f * 0.22);
        add('mouthPressRight', f * 0.22);
    }

    // Curiosity → subtle asymmetric brow lift
    if ((e.curiosity ?? 0) > 0.35) {
        const c = e.curiosity - 0.35;
        add('browOuterUpLeft', c * 0.45);
        add('browInnerUp', c * 0.2);
    }

    // Talking articulation (syllables + breath modulation; overridden if explicit Audio2Face track drives `face`)
    if (/talk/.test(activity)) {
        const tempo = 0.85 + 0.35 * (p.tempo ?? 0.5);
        const syl = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4.1 * tempo * t);
        const rnd = 0.5 + 0.5 * Math.sin(2 * Math.PI * 1.3 * tempo * t + 1);
        w.jawOpen = clamp((w.jawOpen ?? 0) + 0.35 * syl, 0, 1);
        w.mouthFunnel = clamp((w.mouthFunnel ?? 0) + 0.28 * syl * rnd, 0, 1);
        w.mouthPucker = clamp((w.mouthPucker ?? 0) + 0.14 * (1 - syl) * rnd, 0, 1);
        w.browInnerUp = clamp((w.browInnerUp ?? 0) + 0.12 * rnd, 0, 1);
    }

    // Subtle open mouth when heavily exerted / breathing hard
    if ((phys?.breath_rate ?? 14) > 24) {
        const pant = clamp(((phys.breath_rate - 24) / 20) * (0.5 + 0.5 * Math.sin(phys.breath_phase ?? 0)), 0, 0.35);
        w.jawOpen = clamp((w.jawOpen ?? 0) + pant, 0, 1);
    }

    const out = {};
    for (const [k, v] of Object.entries(w))
        if ((!faceNames || faceNames.has(k)) && v > 0.001)
            out[k] = round3(clamp(v, 0, 1));
    return out;
}

/**
 * Compute subtle physiological & emotional joint target offsets (radians) + style multipliers:
 *   - Respiration chest lift (`spine_upper`, shoulders, subtle head nod)
 *   - Living weight-shift micro-sway (`spine_lower_lean`, `spine_upper_lean`) so standing humans never look frozen
 *   - Affective/fatigue posture bias (slump when fatigued/sad; upright chest when confident/warm; guarded shoulders when stressed)
 *   - Style multipliers: `speedScale`, `gestureScale`
 */
export function breathPostureDelta(phys, mind, t = 0) {
    const breathPhase = phys?.breath_phase ?? (t * 2 * Math.PI * 14 / 60);
    const breathDepth = phys?.breath_depth ?? 0.4;
    const fatigue = phys?.fatigue ?? 0.1;
    const energy = phys?.energy ?? 0.8;
    const e = mind?.emotions ?? EMOTION_DEFAULTS;
    const p = mind?.personality ?? PERSONALITY_DEFAULTS;

    // Smooth inhalation wave (0 at end-exhale, 1 at peak inhale)
    const inhale = 0.5 - 0.5 * Math.cos(breathPhase);
    const breathAmp = 0.014 + 0.028 * breathDepth; // subtle realistic thoracic extension

    // Slow organic postural sway (period ~7.5 s & ~11.3 s)
    const sway = (0.008 + 0.012 * fatigue) * Math.sin(t * 0.84) + 0.006 * Math.cos(t * 0.55);

    // Fatigue & sadness subtly flex the upper spine forward; confidence/warmth straightens it.
    const slump = 0.10 * fatigue + 0.08 * (e.sadness ?? 0) - 0.04 * clamp((e.dominance ?? 0.55) - 0.5, 0, 0.5);
    const tension = clamp((e.stress ?? 0.1) + 0.5 * (e.fear ?? 0) + 0.4 * (e.anger ?? 0), 0, 1);

    return {
        joints: {
            spine_upper: round4(slump - breathAmp * inhale),
            spine_lower_lean: round4(sway),
            spine_upper_lean: round4(-0.4 * sway),
            shoulder_l_abduct: round4(0.025 * breathDepth * inhale + 0.04 * tension),
            shoulder_r_abduct: round4(0.025 * breathDepth * inhale + 0.04 * tension),
            neck_nod: round4(0.06 * fatigue + 0.05 * (e.sadness ?? 0) + 0.012 * breathDepth * inhale),
        },
        speedScale: round3(clamp((0.82 + 0.34 * (p.tempo ?? 0.5)) * (0.72 + 0.35 * energy) * (1 + 0.12 * tension), 0.55, 1.3)),
        gestureScale: round3(clamp((0.55 + 0.85 * (p.extraversion ?? 0.5)) * (0.5 + 0.6 * (p.expressiveness ?? 0.6)) * (0.65 + 0.4 * energy), 0.35, 1.5)),
    };
}
